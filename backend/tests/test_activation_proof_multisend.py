"""Actual API path: length rejection is request-local; no unsafe retry."""
import asyncio,tempfile
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
from fastapi import FastAPI,HTTPException
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.db import Base
from webbridge.automation import Bridge,ChatInput,FallbackRule
from webbridge.topology import normalize
from webbridge.activation_repair import menu_proof_stamp
from webbridge.agent_manager import mode_settings
from webbridge.context_manager import size
from webbridge.policies import PolicyUpdate
async def run():
 with tempfile.TemporaryDirectory() as tmp:
    db=create_async_engine("sqlite+aiosqlite:///"+tmp+"/test.db")
    async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
    sessions=async_sessionmaker(db,expire_on_commit=False)
    m=normalize(dict(name="fixture",profile="p",client_id="c",url="https://fixture.test/",version=1,status="ready",elements={}),migrating=True)
    m["variants"]={"lite":{"status":"ready","revision":0,"validated_revision":0,"validated_version":1,
                           "steps":[{"operation":"click","target":{"selectors":["#fixture-button"],"tag":"button","role":"action"}}]}}
    m=normalize(m,migrating=True)
    m["variants"]["lite"]["activation_menu_proof"]=menu_proof_stamp(m,"lite")
    m["variants"]["lite"]["activation_proof_generation"]=83
    async def admin():return True
    app=FastAPI();b=Bridge(app,sessions,SimpleNamespace(items={"c":SimpleNamespace(extension_version="0.7.83")}),admin)
    b.get=AsyncMock(return_value=m);b.models=AsyncMock(return_value=[m]);b.event=AsyncMock()
    await b.policies.load()
    ep=next(r.endpoint for r in app.routes if getattr(r,"path","")=="/v1/chat/completions")
    history=[{"role":"system","content":"Keep the actual tool schema."},{"role":"user","content":"Original goal: inspect fixture."}]
    for i in range(90):history.extend([{"role":"assistant","content":str(i)+" old evidence "+"data "*300},{"role":"user","content":"Continue"}])
    history.append({"role":"user","content":"Current task: finish fixture review."})
    tools=[{"type":"function","function":{"name":"inspect","parameters":{"type":"object","properties":{"target":{"type":"string"}},"required":["target"]}}}]
    body={"model":"fixture/lite","messages":history,"tools":tools,"stream":False,"webbridge":{"conversation_id":"length-test"}}
    def req(body,key):return SimpleNamespace(headers={"authorization":"Bearer fixture","idempotency-key":key},cookies={},json=AsyncMock(return_value=body))
    cfg={**mode_settings(),"enabled":True,"compatibility":False,"dynamic_context":True,"context_default_budget":50000}
    calls=[]; leases=set(); issued=[];mode="confirmed"
    async def rpc(model,command,args=None,**kw):
        if command=="conversation_open":return {"created":True}
        if command=="workflow":
            assert args["verified_model_menu"] and args["_activation_proof_generation"]==83
            token=args["activation_attempt"]
            assert token not in issued
            issued.append(token);leases.add(token)
            return {"status":"completed","verified":True,"activation_attempt":token}
        if command!="chat":raise AssertionError(command)
        assert args["verified_model_menu"] and args["activation_attempt"] in leases
        leases.remove(args["activation_attempt"])
        calls.append(args)
        if mode=="uncertain":raise HTTPException(409,"message_too_long: rejection_unverified")
        if len(calls)==1 or mode=="disabled" or mode=="twice" and len(calls)<=2:raise HTTPException(409,"message_too_long: confirmed_rejection")
        return {"answer":'{"content":"Verified result","tool_calls":[]}',"checkpoint":None}
    b.rpc=rpc
    with patch("webbridge.agent_manager.mode_settings",return_value=cfg),patch("webbridge.request_audit.record"):
      result=await ep(ChatInput.model_validate(body),req(body,"confirmed"),[])
      assert result["choices"][0]["message"]["content"]=="Verified result"
      assert len(calls)==2 and calls[0]["conversation"]==calls[1]["conversation"]
      assert size(calls[1]["prompt"])<=size(calls[0]["prompt"])*.65
      assert "Current task: finish fixture review." in calls[1]["prompt"] and '"name":"inspect"' in calls[1]["prompt"]
      assert not b.smart.confirmed_failure(m)
      assert any(c.args[0]=="chat.compact_context_recovered" for c in b.event.await_args_list)
      print("Actual API compact retry",size(calls[0]["prompt"]),"->",size(calls[1]["prompt"]))
      calls.clear();mode="twice"
      result=await ep(ChatInput.model_validate({**body,"webbridge":{"conversation_id":"length-multi"}}),req(body,"twice"),[])
      assert result["choices"][0]["message"]["content"]=="Verified result"
      assert len(calls)==3 and len({c["conversation"] for c in calls})==1
      lengths=[size(c["prompt"]) for c in calls]
      assert lengths[2]<lengths[1]<lengths[0]
      assert all("Current task: finish fixture review." in c["prompt"] and '"name":"inspect"' in c["prompt"] for c in calls)
      print("Actual API two compact retries",lengths)
      calls.clear();mode="uncertain"
      try:await ep(ChatInput.model_validate(body),req(body,"uncertain"),[])
      except HTTPException as e:assert e.status_code==422 and "not replayed" in e.detail
      else:raise AssertionError("Uncertain rejection retried")
      assert len(calls)==1 and not b.smart.confirmed_failure(m)
      row=next(x for x in await b.execution_journal.list() if x["state"]=="UNCERTAIN");assert row["possibly_sent"]
      # An explicitly configured error-only rule disables automatic compaction.
      rule=FallbackRule(name="Return length error",trigger="message_too_long",actions=["error"]).model_dump()
      await b.policies.save("global","global",PolicyUpdate(revision=b.policies.revision,overrides={"fallback":{"enabled":True,"rules":[rule]}}))
      calls.clear();mode="disabled";body={**body,"webbridge":{"conversation_id":"length-disabled"}}
      try:await ep(ChatInput.model_validate(body),req(body,"disabled"),[])
      except HTTPException as e:assert e.status_code==422
      else:raise AssertionError("Error-only rule ignored")
      assert len(calls)==1 and len(issued)==7 and not leases
      try:FallbackRule(name="Bad",trigger="no_response",actions=["compact_context_retry"])
      except ValueError:pass
      else:raise AssertionError("Unsafe action pairing accepted")
      assert FallbackRule(name="Good",trigger="message_too_long",actions=["compact_context_retry"]).trigger=="message_too_long"
    await db.dispose()
 print("PASS length retry: exact rejection only, smaller context, same conversation, valid schema, unknown rejection no replay, explicit rule override, no health penalty")
def test_each_confirmed_retry_gets_new_proof_and_unknown_send_never_replays():asyncio.run(run())
