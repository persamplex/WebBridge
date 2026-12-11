"""Long mission, internal evidence retrieval, subagent isolation, recovery and joining."""
import asyncio,tempfile,json
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
from fastapi import FastAPI,HTTPException
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.db import Base
from webbridge.automation import Bridge,ChatInput
from webbridge.topology import normalize
from webbridge.agent_manager import mode_settings
from webbridge.context_manager import size
from webbridge.execution_core import request_key
from webbridge import json_bridge as jb

async def run():
 with tempfile.TemporaryDirectory() as tmp:
    db=create_async_engine("sqlite+aiosqlite:///"+tmp+"/fixture.db")
    async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
    sessions=async_sessionmaker(db,expire_on_commit=False)
    m=normalize(dict(name="fixture",profile="p",client_id="c",url="https://fixture.test/",version=1,status="ready",elements={}),migrating=True)
    async def admin():return True
    async def bridge():
        app=FastAPI();b=Bridge(app,sessions,SimpleNamespace(items={"c":SimpleNamespace(extension_version="0.7.61")}),admin)
        b.get=AsyncMock(return_value=m);b.models=AsyncMock(return_value=[m]);b.event=AsyncMock()
        await b.execution_journal.load()
        endpoint=next(r.endpoint for r in app.routes if getattr(r,"path","")=="/v1/chat/completions")
        return b,endpoint
    b,endpoint=await bridge()
    tools=[{"type":"function","function":{"name":"shell","parameters":{"type":"object","properties":{"command":{"type":"string"}},"required":["command"]}}}]
    history=[{"role":"user","content":"Original goal: inspect fixture service read-only."}]
    value="0123456789 EXACT-HISTORICAL-EVIDENCE\n"+"data entry. "*600
    for i in range(110):
        history += [{"role":"assistant","content":None,"tool_calls":[{"id":"call_"+str(i),"type":"function","function":{"name":"shell","arguments":jb.dumps({"command":"read fixture "+str(i)})}}]},{"role":"tool","tool_call_id":"call_"+str(i),"content":value if i==0 else "record "+str(i)+"\n"+"data entry. "*600}]
    history.append({"role":"user","content":"Retrieve the exact earlier evidence and finish report."})
    assert size(jb.dumps(history))>720000
    opts={"conversation_id":"shared","mission_id":"mission","agent_id":"parent"}
    body={"model":"fixture","messages":history,"tools":tools,"stream":False,"webbridge":opts}
    def req(body,key="first",caller="fixture"):
        h={"authorization":"Bearer "+caller}
        if key:h["idempotency-key"]=key
        return SimpleNamespace(headers=h,cookies={},json=AsyncMock(return_value=body))
    cfg={**mode_settings(),"enabled":True,"compatibility":False,"dynamic_context":True,"context_default_budget":50000}
    calls=[];prompts=[];opened=set();count=0
    async def rpc(model,command,args=None,**kw):
        nonlocal count
        calls.append((command,args.copy()))
        if command=="conversation_open":
            created=args["conversation"] not in opened;opened.add(args["conversation"])
            return {"created":created,"checkpoint":None if created else "a"*64}
        if command=="chat":
            count+=1;prompts.append(args["prompt"])
            if count==1:return {"answer":jb.dumps({"content":None,"tool_calls":[],"context_request":{"evidence":[{"call_id":"call_0","offset":11,"length":25}]}}),"checkpoint":"a"*64}
            if count==2:
                assert "REQUESTED HISTORICAL EVIDENCE" in args["prompt"]
                assert value[11:36] in args["prompt"]
                assert size(args["prompt"])<=50000
                return {"answer":'{"content":"Verified fixture evidence","tool_calls":[]}',"checkpoint":"a"*64}
            if count==3:
                assert "VERIFIED CONTINUATION" in args["prompt"]
                assert args["expected_checkpoint"]=="a"*64
                return {"answer":'{"content":"Continuation verified","tool_calls":[]}',"checkpoint":"a"*64}
            if count==4:return {"answer":'{"content":"Child result","tool_calls":[]}',"checkpoint":"a"*64}
            if count==5:raise HTTPException(504,"Response extraction timed out")
            raise AssertionError("Unexpected chat")
        if command=="recover_response":return {"answer":'{"content":"Read-back success","tool_calls":[]}',"checkpoint":None}
        raise AssertionError(command)
    b.rpc=rpc
    with patch("webbridge.agent_manager.mode_settings",return_value=cfg),patch("webbridge.request_audit.record"):
        first=await endpoint(ChatInput.model_validate(body),req(body),[])
        assert first["choices"][0]["message"]["content"]=="Verified fixture evidence"
        assert count==2 and size(prompts[0])<=50000
        rows=await b.execution_journal.list();run=rows[0];assert run["archive_count"]==110 and run["archive_chars"]>720000
        import hashlib
        caller=hashlib.sha256(b"Bearer fixture").hexdigest()
        listing=await b.execution_journal.evidence(first["id"],caller,[])
        entry=next(x for x in listing["entries"] if x["call_id"]=="call_0")
        retrieved=await b.execution_journal.evidence(first["id"],caller,[],entry["id"],11,25)
        assert retrieved["content"]==value[11:36]
        try:await b.execution_journal.evidence(first["id"],"wrong-caller",[])
        except HTTPException as e:assert e.status_code==404
        else:raise AssertionError("Evidence scope leaked")
        # Fresh Bridge rehydrates the conversation checkpoint from durable hashes.
        b2,endpoint2=await bridge();b2.rpc=rpc
        continuation={**body,"messages":history+[first["choices"][0]["message"],{"role":"user","content":"Continue"}],"tools":[*tools,{"type":"function","function":{"name":"new_tool","parameters":{"type":"object","properties":{}}}}]}
        second=await endpoint2(ChatInput.model_validate(continuation),req(continuation,"second"),[])
        assert second["choices"][0]["message"]["content"]=="Continuation verified"
        assert len(prompts[-1])<len(prompts[0])//2 and "new_tool" in prompts[-1]
        child={**body,"messages":[{"role":"user","content":"Child independent task"}],"webbridge":{**opts,"agent_id":"child","parent_execution_id":first["id"]}}
        third=await endpoint2(ChatInput.model_validate(child),req(child,"child"),[])
        assert third["choices"][0]["message"]["content"]=="Child result"
        assert calls[-2][1]["conversation"]!=calls[0][1]["conversation"]
        assert "EXACT-HISTORICAL-EVIDENCE" not in prompts[-1]
        lost={**body,"messages":[{"role":"user","content":"Automatic readback test"}],"webbridge":{"conversation_id":"lost"}}
        final=await endpoint2(ChatInput.model_validate(lost),req(lost,"lost"),[])
        assert final["choices"][0]["message"]["content"]=="Read-back success" and calls[-1][0]=="recover_response" and count==5
        # Concurrent callers with identical logical request join one result.
        gate=asyncio.Event();started=asyncio.Event();sends=0
        async def joined_rpc(model,command,args=None,**kw):
            nonlocal sends
            if command=="conversation_open":return {"created":True}
            if command=="chat":
                sends+=1;started.set();await gate.wait()
                return {"answer":'{"content":"One shared response","tool_calls":[]}',"checkpoint":None}
            raise AssertionError(command)
        b2.rpc=joined_rpc
        joined={**lost,"messages":[{"role":"user","content":"Join me"}],"webbridge":{"conversation_id":"join"}}
        one=asyncio.create_task(endpoint2(ChatInput.model_validate(joined),req(joined,"join"),[]))
        await started.wait()
        two=asyncio.create_task(endpoint2(ChatInput.model_validate(joined),req(joined,"join"),[]))
        await asyncio.sleep(.1);gate.set()
        x,y=await asyncio.gather(one,two)
        assert x["id"]==y["id"] and sends==1
    await db.dispose()
 print("PASS 800k+ mission evidence hydration, exact archived range, credential isolation, checkpoint restart with catalog change, explicit child isolation, automatic read-back, concurrent duplicate join")
if __name__=="__main__":asyncio.run(run())
