"""Real SQLite/policies/planner protocol, deterministic browser and model boundaries."""
import asyncio,tempfile,json,time
from types import SimpleNamespace
from unittest.mock import AsyncMock
from fastapi import FastAPI,HTTPException
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.db import Base
from webbridge.automation import Bridge,FallbackRule
from webbridge.topology import normalize,identities
from webbridge.auto_repair import digest,now
from webbridge import dom_repair
from webbridge.recovery_engine import decide,rule_plan
from webbridge.policies import validate_patch

def message(name,args):
 return {"choices":[{"message":{"content":None,"tool_calls":[{"id":"fixture-"+name,"type":"function","function":{"name":name,"arguments":json.dumps(args)}}]}}]}
async def run():
 with tempfile.TemporaryDirectory() as tmp:
    db=create_async_engine("sqlite+aiosqlite:///"+tmp+"/fixture.db")
    async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
    sessions=async_sessionmaker(db,expire_on_commit=False)
    async def admin():return True
    def profile(name,client,url):
        return normalize(dict(name=name,profile=name,client_id=client,url=url,version=1,status="ready",elements={},variants={"default":{"status":"ready","revision":1,"validated_revision":1,"validated_version":1,"activation_mode":"default","steps":[],"workflows":{}}}),migrating=True)
    p=profile("target","a","https://target.test/");agent=profile("agent","b","https://agent.test/")
    b=Bridge(FastAPI(),sessions,SimpleNamespace(items={"a":SimpleNamespace(extension_version="0.7.70"),"b":SimpleNamespace(extension_version="0.7.70")}),admin)
    await b.policies.load();await b.smart.load();await b.auto_repair.load()
    b.get=AsyncMock(side_effect=lambda n:p if n=="target" else agent);b.models=AsyncMock(return_value=[p,agent])
    a=b.auto_repair;aid="model:agent/default";inv=await a.inventory()
    a.config.update(enabled=True,primary=aid);a.agents[aid]={"passed":True,"fingerprint":inv[aid]["fingerprint"],"until":now()+3600}
    ids=identities(p,"default");key=digest(["model",ids["model_id"]])
    row={"id":key,"scope":"model","scope_id":ids["model_id"],"target":"target/default","origin":ids["origin"],"website_id":ids["website_id"],"count":3,"codes":{"request_error":3},"attempts":0,"timeline":[],"created":now(),"updated":now(),"status":"Queued","evidence":[],"agent_calls":0,"successes":[]}
    a.jobs[key]=row
    raw=[{"selector":'div[id="notice"]',"kind":"dialog","tag":"div","action":None,"label":None},{"selector":'button[id="dismiss"]',"kind":"control","tag":"button","action":"dismiss","label":"dismiss"},{"selector":'button[id="bad"]',"kind":"control","tag":"button","action":"delete","label":"delete account"}]
    proposal={"diagnosis":"Blocking dialog; dismiss and verify the composer.","name":"Dismiss blocking dialog","detector":["d0","d1"],"clicks":["d1"]}
    calls=[];fail_after=False
    async def rpc(model,command,args=None,**kw):
        assert command=="rule_health_probe"
        if args.get("repair_inspect"):return {"status":"observed","structure":{"phase":"home","dom_candidates":raw,"controls":[],"mapping":{"input":"unavailable"},"page_signals":{"dialog":True},"private":"never-send"}}
        spec=next(iter(args["recovery_workflows"].values()))
        assert spec["dom_generated"] and len(spec["detector"])==2 and spec["value"]==""
        calls.append(args)
        return {"status":"failed" if fail_after and len(calls)==2 else "ready","answer":args["repair_expected"],"states":{x:False for x in spec["detector"]},"stream_events":1,"completed_actions":args["repair_actions"]}
    b.rpc=rpc
    async def planner(payload):
        roles=[m["role"] for m in payload.messages]
        if "tool" not in roles:return message("inspect_target",{})
        content=json.loads(payload.messages[-1]["content"])
        if "dom_candidates" not in content:return message("inspect_dom",{})
        assert len(content["dom_candidates"])==2 and "selector" not in content["dom_candidates"][0] and "never-send" not in json.dumps(content)
        return message("propose_dom_workflow",proposal)
    a.complete=planner
    await a.process(row)
    assert row["status"]=="Recovered" and row["agent_calls"]==3 and len(calls)==2,row
    assert calls[0]["repair_expected"]!=calls[1]["repair_expected"]
    effective=b.policies.effective(p,"default")["effective"]
    rule=effective["fallback"]["rules"][0]
    assert rule["dom_steps"][0]["target"]["selectors"]==['button[id="dismiss"]']
    assert not b.policies.effective(agent,"default")["effective"]["fallback"]["rules"]
    states={c["selector"]:True for g in rule["groups"] for c in g["conditions"]}
    obs={"stage":"before_send","submission_attempted":False,"elapsed_ms":0,"response_received":False,"generating":False,"failure":None}
    decision=decide(p,"default",effective,obs,states)
    assert decision["actions"]==rule["actions"]
    for state in (True,None):assert not decide(p,"default",effective,{**obs,"submission_attempted":state},states)
    assert not decide(p,"default",effective,obs,{k:None for k in states})
    # Deterministic future rule executes without consulting the AI.
    a.complete=AsyncMock(side_effect=AssertionError("AI must not run again"))
    await b.smart.persist_availability(p,"default","model",decision["reason"])
    await b.smart.schedule_rule_recovery(p,"default","model",decision)
    b.registry.items["a"].extension_version="0.7.69"
    await b.smart.tick_rule_recovery([p,agent])
    assert not b.smart.health_tasks and b.smart.rule_jobs[ids["model_id"]]["attempts"]==0
    b.registry.items["a"].extension_version="0.7.70"
    await b.smart.tick_rule_recovery([p,agent]);await b.smart.health_tasks["target"];b.smart.health_tasks.clear()
    assert b.smart.rule_jobs[ids["model_id"]]["status"]=="success" and not a.complete.called
    # Fresh process sees exactly the same committed rule, then CAS rollback.
    await b.policies.load();assert b.policies.effective(p,"default")["effective"]["fallback"]["rules"]==[rule]
    await a.rollback(row,True)
    assert row["status"]=="Rolled Back" and not b.policies.effective(p,"default")["effective"]["fallback"]["rules"]
    # A failed post-commit verification automatically restores policy.
    row.pop("change",None);row.pop("rolled_back",None);row.pop("planner",None);row["status"]="Queued";row["attempts"]=0
    calls.clear();fail_after=True
    await dom_repair.apply(a,row,p,"default",proposal,dom_repair.sanitize(raw))
    assert row["status"]=="Rolled Back" and not b.policies.effective(p,"default")["effective"]["fallback"]["rules"],row
    for invalid in ({**proposal,"clicks":["d9"]},{**proposal,"detector":["d0"],"clicks":["d1"]}):
        try:dom_repair.candidate(invalid,dom_repair.sanitize(raw),ids["model_id"])
        except (ValueError,KeyError):pass
        else:raise AssertionError("Invalid proposal accepted")
    try:validate_patch("website",{"fallback":{"rules":[rule]}})
    except ValueError:pass
    else:raise AssertionError("Generated rule inherited")
    await db.dispose()
 print("PASS DOM planner, opaque refs, atomic policy save, independent post-check, no-AI recovery, old client guard and rollback")
if __name__=="__main__":asyncio.run(run())
