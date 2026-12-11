"""Actual API and durable SQLite; no external model or tool side effects."""
import asyncio,json,tempfile
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
from fastapi import FastAPI,HTTPException
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.db import Base
from webbridge.automation import Bridge,ChatInput
from webbridge.topology import normalize
from webbridge.agent_manager import mode_settings
from webbridge.execution_core import request_key

async def run():
 with tempfile.TemporaryDirectory() as tmp:
    db=create_async_engine("sqlite+aiosqlite:///"+tmp+"/fixture.db")
    async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
    sessions=async_sessionmaker(db,expire_on_commit=False)
    m=normalize(dict(name="fixture",profile="p",client_id="c",url="https://fixture.test/",version=1,status="ready",elements={}),migrating=True)
    async def admin():return True
    async def bridge():
        app=FastAPI();b=Bridge(app,sessions,SimpleNamespace(items={"c":SimpleNamespace(extension_version="0.7.60")}),admin)
        b.get=AsyncMock(return_value=m);b.models=AsyncMock(return_value=[m]);b.event=AsyncMock()
        await b.execution_journal.load()
        endpoint=next(r.endpoint for r in app.routes if getattr(r,"path","")=="/v1/chat/completions")
        return b,endpoint
    b,endpoint=await bridge()
    tools=[{"type":"function","function":{"name":"shell","parameters":{"type":"object","properties":{"command":{"type":"string"}},"required":["command"]}}}]
    body={"model":"fixture","messages":[{"role":"user","content":"Read fixture status."}],"tools":tools,"stream":False,"webbridge":{"conversation_id":"mission"}}
    def req(body,key="first",caller="fixture"):
        h={"authorization":"Bearer "+caller}
        if key:h["idempotency-key"]=key
        return SimpleNamespace(headers=h,cookies={},json=AsyncMock(return_value=body))
    cfg={**mode_settings(),"enabled":True,"compatibility":False}
    calls=[];lost=False;turn=None
    async def rpc(model,command,args=None,**kw):
        nonlocal lost,turn
        calls.append(command)
        if command=="conversation_open":return {"created":not lost}
        if command=="chat":
            if lost:
                turn=args["turn_token"]
                raise HTTPException(504,"Response extraction timed out")
            if kw.get("on_progress"):await kw["on_progress"]({"phase":"waiting","reasoning":"","stop":True,"send_status":"confirmed"})
            if kw.get("on_delta"):await kw["on_delta"]("observed answer")
            return {"answer":'{"content":null,"tool_calls":[{"name":"shell","arguments":{"command":"read status"}}]}',"checkpoint":"a"*64}
        if command=="recover_response":
            assert args["turn_token"]==turn and "prompt" not in args
            return {"answer":'{"content":"Recovered existing response","tool_calls":[]}',"checkpoint":None}
        raise AssertionError(command)
    b.rpc=rpc
    with patch("webbridge.agent_manager.mode_settings",return_value=cfg),patch("webbridge.request_audit.record"):
        first=await endpoint(ChatInput.model_validate(body),req(body),[])
        calls0=list(calls);tool_id=first["choices"][0]["message"]["tool_calls"][0]["id"]
        rows=await b.execution_journal.list()
        assert rows[0]["state"]=="OFFERED" and rows[0]["has_result"]
        states=[x["state"] for x in rows[0]["timeline"]]
        assert all(x in states for x in ("PREPARING","READY_TO_SEND","SUBMITTING","SUBMITTED","RESPONSE_DETECTED","EXTRACTED","VALIDATED","OFFERED")),states
        # Same database, fresh Bridge instance, browser offline.
        b2,endpoint2=await bridge();b2.registry.items.clear();b2.rpc=AsyncMock(side_effect=AssertionError("Browser must not be used"))
        replay=await endpoint2(ChatInput.model_validate(body),req(body),[])
        assert replay["id"]==first["id"] and replay["choices"][0]["message"]["tool_calls"][0]["id"]==tool_id
        streamed={**body,"stream":True}
        response=await endpoint2(ChatInput.model_validate(streamed),req(streamed),[])
        frames=[x async for x in response.body_iterator]
        assert any(tool_id in x for x in frames) and frames[-1]=="data: [DONE]\n\n"
        assert not b2.rpc.called and calls==calls0
        changed={**body,"messages":[{"role":"user","content":"Different request"}]}
        try:await endpoint2(ChatInput.model_validate(changed),req(changed),[])
        except HTTPException as e:assert e.status_code==409,e.detail
        else:raise AssertionError("Idempotency key conflict not blocked")
        # A separate caller must not see the first caller's cached answer.
        try:await endpoint2(ChatInput.model_validate(body),req(body,caller="another"),[])
        except AssertionError:pass
        except HTTPException:pass
        else:raise AssertionError("Caller isolation broken")
        # Simulated loss and server restart: recover exact turn token, never Send.
        lost=True
        try:await endpoint(ChatInput.model_validate(changed),req(changed,"lost"),[])
        except HTTPException as e:assert e.status_code==504
        else:raise AssertionError("Expected extraction failure")
        b3,endpoint3=await bridge();b3.rpc=rpc
        before=calls.count("chat")
        recovered=await endpoint3(ChatInput.model_validate(changed),req(changed,"lost"),[])
        assert recovered["choices"][0]["message"]["content"]=="Recovered existing response"
        assert calls.count("chat")==before and calls[-1]=="recover_response"
        # Crash between RPC result and validation: recover raw locally.
        rawbody={**body,"messages":[{"role":"user","content":"Raw fixture"}]}
        rawkey=request_key(ChatInput.model_validate(rawbody),req(rawbody,"raw"))
        entry=await b3.execution_journal.begin(rawkey,None,"chatcmpl-raw",{"destination":"fixture","profile_name":"fixture","profile_id":"p","client_id":"c","public_model":"fixture","conversation":"raw","protocol_context":True})
        await b3.execution_journal.update(entry,"EXTRACTED",raw='{"content":"Raw complete","tool_calls":[]}',possibly_sent=True)
        await b3.execution_journal.release(entry)
        b4,endpoint4=await bridge();b4.registry.items.clear();b4.rpc=AsyncMock(side_effect=AssertionError("Browser must not be used"))
        raw=await endpoint4(ChatInput.model_validate(rawbody),req(rawbody,"raw"),[])
        assert raw["choices"][0]["message"]["content"]=="Raw complete" and not b4.rpc.called
        # Crash during dispatch is not equivalent to a failed preparation.
        crashbody={**body,"messages":[{"role":"user","content":"Crash fixture"}]}
        key=request_key(ChatInput.model_validate(crashbody),req(crashbody,"crash"))
        entry=await b4.execution_journal.begin(key,None,"chatcmpl-crash",{"destination":"fixture","profile_name":"fixture","profile_id":"p","client_id":"c","public_model":"fixture","conversation":"crash"})
        await b4.execution_journal.update(entry,"SUBMITTING",possibly_sent=True)
        b5,endpoint5=await bridge();b5.rpc=AsyncMock(side_effect=AssertionError("Unsafe replay"))
        assert (await b5.execution_journal.inspect(key))["state"]=="UNCERTAIN"
        try:await endpoint5(ChatInput.model_validate(crashbody),req(crashbody,"crash"),[])
        except HTTPException as e:assert e.status_code==409,e.detail
        else:raise AssertionError("Uncertain send was replayed")
        assert not b5.rpc.called
    # Actual RPC loop: revision changes after dispatch, snapshot remains fixed.
    b6,_=await bridge()
    policy=b6.policies.effective(m,None)["effective"]
    policy["fallback"]["enabled"]=True
    b6.policies.effective=lambda *_:{"effective":policy}
    evaluated=[]
    async def evaluate(model,variant,p,obs,selectors,rid,allow):
        evaluated.append(p["fallback"]["enabled"]);return {"action":"continue"}
    b6.recovery_engine.evaluate=evaluate
    class Socket:
        async def send_json(self,msg):
            if msg["type"]=="rpc":
                b6.policies.revision+=1
                policy["fallback"]["enabled"]=False
                q=b6.pending[msg["id"]][2]
                await q.put(("observation",(1,{"stage":"waiting","states":[],"submission_attempted":True})))
            elif msg["type"]=="rpc_recovery_decision":
                assert msg["decision"]=={"action":"continue"},msg
                await b6.pending[msg["id"]][2].put(("result",{"result":"done"}))
    b6.registry.items["c"]=SimpleNamespace(extension_version="0.7.60",socket=Socket())
    assert await b6.rpc(m,"chat",{"allow_recovery":True},timeout=3)=="done"
    assert evaluated==[True]
    # Real internal repair entrypoint, no user credential. It must still
    # create durable execution evidence before the browser clicks Send.
    from webbridge.auto_repair import repair_context
    b7,_=await bridge()
    b7.registry.items["c"].extension_version="0.7.63"
    commands=[]
    async def internal_rpc(model,command,args=None,**kw):
        commands.append(command)
        if command=="conversation_open":return {"created":True}
        if command=="chat":
            assert args["durable_recovery"] is True and args["recovery_until"]>0
            token=args["turn_token"]
            await kw["on_progress"]({"recovery_sequence":"fixture","recovery_token":token,"recovery_evidence":{"token":token,"before":[]}})
            await kw["on_progress"]({"phase":"waiting","reasoning":"","stop":False,"send_status":"confirmed"})
            answer='{"content":"Repair verified","tool_calls":[]}'
            await kw["on_progress"]({"recovery_sequence":"fixture-final","recovery_token":token,"recovery_evidence":{"token":token,"before":[],"final":{"answer":answer}}})
            return {"answer":answer,"checkpoint":None}
        raise AssertionError(command)
    b7.rpc=internal_rpc
    marker=repair_context.set(True)
    try:
        with patch("webbridge.request_audit.record"):
            result=await b7.auto_repair.complete(ChatInput.model_validate({"model":"fixture","messages":[{"role":"user","content":"Test durable repair turn"}],"webbridge":{"new_chat":True,"conversation_id":"repair-fixture","json_bridge":True}}))
    finally:repair_context.reset(marker)
    assert result["choices"][0]["message"]["content"]=="Repair verified"
    assert commands==["conversation_open","chat"]
    # Same logical stage after a process restart must replay the validated
    # completion, not open another tab or generate a new tool call ID.
    b8,_=await bridge();b8.rpc=AsyncMock(side_effect=AssertionError("Internal stage must not replay"))
    marker=repair_context.set(True)
    try:
        replay=await b8.auto_repair.complete(ChatInput.model_validate({"model":"fixture","messages":[{"role":"user","content":"Test durable repair turn"}],"webbridge":{"new_chat":True,"conversation_id":"repair-fixture","json_bridge":True}}))
    finally:repair_context.reset(marker)
    assert replay["id"]==result["id"] and not b8.rpc.called
    rows=await b7.execution_journal.list()
    assert rows[0]["state"]=="OFFERED" and rows[0]["has_result"]
    # A terminal observation that certifies no click is distinguished from
    # a post-submit failure; the decision must precede optional event writes.
    events=[]
    class FailureSocket:
        def __init__(self,attempted):self.attempted=attempted
        async def send_json(self,msg):
            if msg["type"]=="rpc":
                await b6.pending[msg["id"]][2].put(("observation",(1,{"stage":"failure","states":[],"submission_attempted":self.attempted})))
            elif msg["type"]=="rpc_recovery_decision":
                events.append("decision")
                await b6.pending[msg["id"]][2].put(("error","Server recovery decision timed out; request not replayed"))
    async def log(*args,**kwargs):events.append(args[0])
    async def progress(data):events.append(data["send_status"])
    b6.event=log;policy["fallback"]["enabled"]=True
    for attempted in (False,True):
        events.clear();b6.registry.items["c"].socket=FailureSocket(attempted)
        try:await b6.rpc(m,"chat",{"allow_recovery":True},on_progress=progress,timeout=3)
        except HTTPException as e:assert e.status_code==409
        else:raise AssertionError("Expected failed chat")
        assert ("not_clicked" in events)==(not attempted),events
        assert events.index("decision")<events.index("indicator.observed"),events
    await db.dispose()
 print("PASS durable API: stable tool IDs across restart/offline, SSE replay, caller isolation, exact key conflict, read-only recovery, extracted result recovery, uncertain crash blocked, frozen RPC policy")
if __name__=="__main__":asyncio.run(run())
