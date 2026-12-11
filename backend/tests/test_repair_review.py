"""Real DB, actual planner protocol, provider CRUD and protected generated rules."""
import asyncio,tempfile,os,json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch,AsyncMock
from fastapi import FastAPI,HTTPException
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from sqlalchemy import text
from webbridge.db import Base
from webbridge.automation import Bridge
from webbridge.topology import normalize,identities
from webbridge.auto_repair import digest,now
from webbridge import repair_rules,repair_providers
from webbridge.recovery_engine import rule_matches
from webbridge.policies import PolicyUpdate
def message(content=None,calls=None):return {"choices":[{"message":{"content":content,"tool_calls":calls or []}}]}
def tool_call(name,args):return {"id":"fixture","type":"function","function":{"name":name,"arguments":json.dumps(args)}}
async def run():
 with tempfile.TemporaryDirectory() as tmp,patch.dict(os.environ,{"WEBBRIDGE_MANAGED_REPAIR_PROVIDERS":tmp+"/managed.json","WEBBRIDGE_REPAIR_PROVIDERS":tmp+"/legacy.json"}):
    db=create_async_engine("sqlite+aiosqlite:///"+tmp+"/test.db")
    async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
    async def admin():return True
    app=FastAPI();b=Bridge(app,async_sessionmaker(db,expire_on_commit=False),SimpleNamespace(items={"a":SimpleNamespace(extension_version="0.7.63"),"b":SimpleNamespace(extension_version="0.7.63")}),admin)
    await b.policies.load();await b.auto_repair.load()
    p=normalize(dict(name="target",profile="p",client_id="a",url="https://target.test/",version=1,status="ready",elements={}),migrating=True)
    agent=normalize(dict(name="agent",profile="p2",client_id="b",url="https://agent.test/",version=1,status="ready",elements={},variants={"default":{"status":"ready","revision":0,"validated_version":1,"validated_revision":0,"activation_mode":"default","steps":[]}}),migrating=True)
    b.get=AsyncMock(side_effect=lambda n:p if n=="target" else agent);b.models=AsyncMock(return_value=[p,agent])
    a=b.auto_repair
    inv=await a.inventory();assert "model:agent/default" in inv and "model:agent" not in inv
    endpoint=lambda path,method:next(r.endpoint for r in app.routes if r.path==path and method in r.methods)
    put=endpoint("/api/auto-repair/providers/{name}","PUT")
    delete=endpoint("/api/auto-repair/providers/{name}","DELETE")
    values={"url":"https://provider.example/v1/chat/completions","model":"test-model","token":"test-secret-credential","context_chars":50000}
    with patch.object(repair_providers,"resolve_public",return_value="8.8.8.8"):
        result=await put("independent",values)
        assert result["providers"][0]["has_token"] and values["token"] not in json.dumps(result)
        assert Path(tmp+"/managed.json").stat().st_mode & 0o777==0o600
        await put("independent",{k:v for k,v in values.items() if k!="token"})
        assert repair_providers.load()["independent"]["token"]==values["token"]
        await delete("independent");assert not repair_providers.load()
    for url in ("http://localhost/v1/chat/completions","https://user:pass@provider.example/","https://provider.example:444/","https://provider.example/?token=foo"):
        try:repair_providers.validate({**values,"name":"x","url":url})
        except HTTPException:pass
        else:raise AssertionError(url)
    with patch.object(repair_providers.socket,"getaddrinfo",return_value=[(2,1,6,"",("127.0.0.1",443))]):
        try:repair_providers.resolve_public("provider.example")
        except ValueError:pass
        else:raise AssertionError("private address accepted")
    # Four distinct readiness outcomes; real normalization of proposals.
    failure="connection"
    session_ids=[]
    async def complete(payload):
        session_ids.append(payload.webbridge.conversation_id)
        if failure=="connection":raise HTTPException(503,"offline")
        if payload.messages[-1]["role"]=="tool":
            if failure=="tool_result":raise HTTPException(504,"timeout")
            return message("wrong" if failure=="response_validation" else payload.messages[-1]["content"])
        if failure=="tool_calling":return message("plain text")
        nonce=payload.tools[0]["function"]["parameters"]["properties"]["nonce"]["const"]
        return message(calls=[tool_call("repair_probe",{"nonce":nonce})])
    a.complete=complete;aid="model:agent/default"
    for failure in ("connection","tool_calling","tool_result","response_validation","pass"):
        a.agents.setdefault(aid,{})["next_test"]=0
        session_ids.clear()
        record=await a.test(aid)
        assert len(set(session_ids))==1 and session_ids[0].startswith("repair-"),session_ids
        if failure=="pass":assert record["passed"] and len(record["stages"])==4
        else:assert record["stages"][failure]["status"]=="failed",record
    a.config.update(enabled=True,primary=aid)
    ids=identities(p);key=digest(["model",ids["model_id"]])
    row={"id":key,"scope":"model","scope_id":ids["model_id"],"target":"target","count":3,"codes":{"locator_missing":3},"attempts":1,"timeline":[],"created":now(),"status":"Queued","evidence":[],"agent_calls":0,"successes":[]}
    a.jobs[key]=row
    raw={"scope":"model","reason":"send_failed","submission_attempted":False,"observation":{"stage":"failure","elapsed_ms":500,"response_received":False,"generating":False,"failure":"send_failed"},"selectors":{}}
    async with b.sessions() as session:
        await session.execute(text("INSERT INTO execution_events(id,timestamp,stage,model,model_id,detail) VALUES ('evt','2026-12-11T00:00:00','recovery.decision','target',:mid,:detail)"),{"mid":ids["model_id"],"detail":json.dumps(raw)});await session.commit()
    proposal={"name":"Composer failure","trigger":"send_failed","stage":"failure","actions":["reload"],"max_attempts":2,"cooldown_seconds":60}
    observed=await repair_rules.evidence(a,p,None)
    assert len(observed)==1
    rule,_=repair_rules.candidate(proposal,observed)
    assert rule_matches(rule,{**raw["observation"],"submission_attempted":False},{}, "send_failed")
    for attempted in (True,None):
        assert not rule_matches(rule,{**raw["observation"],"submission_attempted":attempted},{}, "send_failed")
    async def planner(payload):
        if payload.messages[-1]["role"]=="tool":
            assert "recorded_failures" in payload.messages[-1]["content"]
            return message(calls=[tool_call("propose_rule",{"diagnosis":"Recorded failure before send","rule":proposal})])
        return message(calls=[tool_call("inspect_target",{})])
    a.complete=planner
    calls=[]
    async def rpc(model,command,args=None,**kw):
        assert command=="rule_health_probe"
        calls.append(args)
        if args.get("session_only"):return {"status":"preparation_completed","completed_actions":args["repair_actions"]}
        return {"status":"ready","answer":"PING-731","states":{}}
    b.rpc=rpc
    await a.process(row)
    assert row["status"]=="Waiting for Rules" and row["change"]["kind"]=="rule",row
    assert len(calls)==3
    saved=b.policies.effective(p)["effective"]["fallback"]["rules"]
    assert len(saved)==1 and saved[0]["pre_submission_only"]
    assert not b.policies.effective(agent,"default")["effective"]["fallback"]["rules"]
    b.smart.rule_jobs[ids["model_id"]]={"status":"success","rules":[saved[0]["name"]],"finished_at":now()+1}
    await a.process(row);assert row["status"]=="Recovered"
    await a.rollback(row,True)
    assert row["status"]=="Rolled Back" and not b.policies.effective(p)["effective"]["fallback"]["rules"]
    # New failure observation works even when no recovery rule existed.
    async with b.sessions() as session:
        await session.execute(text("INSERT INTO execution_events(id,timestamp,stage,model,model_id,detail,trace_id) VALUES ('evt2','2026-12-11T00:00:01','repair.observed_failure','target',:mid,:detail,'trace-2')"),{"mid":ids["model_id"],"detail":json.dumps(raw)})
        await session.commit()
    assert len(await repair_rules.evidence(a,p,None))==2
    b.registry.items["a"].extension_version="0.7.65"
    row.pop("change",None);row.pop("rolled_back",None);row.pop("planner",None)
    row["status"]="Queued";row["attempts"]=0
    calls.clear()
    async def combined(model,command,args=None,**kw):
        assert command=="rule_health_probe"
        calls.append(args)
        if args.get("repair_inspect"):
            return {"status":"observed","structure":{"phase":"home","controls":[{"tag":"textarea","kind":"composer","label":"secret-fixture-text","width":150,"height":40,"value":"secret-value"},{"tag":"button","label":"send","disabled":True}],"mapping":{"input":"available","send":"secret","secret-role":"secret"},"private":"secret-cookie"}}
        assert args["repair_actions"]==["reload"] and not args.get("session_only")
        return {"status":"ready","answer":args["repair_expected"],"stream_events":1,"states":{},"completed_actions":args["repair_actions"]}
    b.rpc=combined
    dom=await a.inspect_dom(row,p,None)
    assert dom["status"]=="observed" and dom["controls"][0]["label"] is None and "secret" not in json.dumps(dom)
    assert dom["mapping"]=={"input":"available","send":"unavailable"}
    calls.clear()
    await repair_rules.apply(a,row,p,None,proposal,await repair_rules.evidence(a,p,None))
    assert row["status"]=="Waiting for Rules" and len(calls)==2,row
    assert calls[0]["repair_expected"]!=calls[1]["repair_expected"]
    await a.rollback(row,True)
    await db.dispose()
 print("PASS provider CRUD/secret redaction/private network rejection, alias dedup, 4 readiness stages, actual Agent-generated rule, evidence match, isolated action, pre-send guard, policy commit, actual recovery evidence and rollback")
if __name__=="__main__":asyncio.run(run())
