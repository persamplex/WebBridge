import asyncio
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock
from collections import defaultdict
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.db import Base
from webbridge.smart_engine import Engine
from webbridge.recovery_engine import decide
from webbridge.policies import resolve
from webbridge.topology import normalize,identities

def test_full_lifecycle():
    async def run():
        m=normalize(dict(name="fixture",profile="p",client_id="c",url="https://fixture.test/",version=1,status="ready",elements={}),migrating=True)
        ids=identities(m)
        rules=[dict(name="parent",enabled=True,trigger="service_error",groups=[],actions=["reload"],max_attempts=2,cooldown_seconds=30),dict(name="local",enabled=True,trigger="service_error",groups=[],actions=["home","reload"],max_attempts=3,cooldown_seconds=45)]
        records={"global:global":{"fallback":{"enabled":True,"rules":[rules[0]]}},"model:"+ids["model_id"]:{"fallback":{"enabled":True,"rules":[rules[1]]}}}
        policy=resolve(records,m)["effective"]
        obs=dict(stage="failure",failure="service_error",elapsed_ms=1,response_received=False,submission_attempted=False,generating=False)
        decision=decide(m,None,policy,obs,{})
        assert decision["actions"]==["reload","home","reload"]
        assert decision["rules"]==["parent","local"] and decision["attempts"]==2 and decision["cooldown"]==45
        db=create_async_engine("sqlite+aiosqlite:///:memory:")
        async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
        bridge=SimpleNamespace(sessions=async_sessionmaker(db,expire_on_commit=False),models=AsyncMock(return_value=[m]),get=AsyncMock(return_value=m),registry=SimpleNamespace(items={"c":SimpleNamespace(extension_version="0.7.48")}),event=AsyncMock(),rpc=AsyncMock(),locks=defaultdict(asyncio.Lock),policies=SimpleNamespace(revision=1,records=records,effective=lambda *a:{"effective":policy}))
        e=Engine(bridge);await e.load()
        await e.persist_availability(m,None,"model","service_error")
        await asyncio.gather(*(e.schedule_rule_recovery(m,None,"model",decision) for _ in range(10)))
        key=ids["model_id"];assert len(e.rule_jobs)==1
        assert e.availability(m)!="ready"
        actions={"status":"preparation_completed","completed_actions":decision["actions"]}
        bridge.rpc.side_effect=[actions,{"status":"ready","answer":"WRONG"},{"status":"ready","answer":"PING-731","states":{}}]
        await e.tick_rule_recovery([m])
        await e.tick_rule_recovery([m])
        await e.health_tasks["fixture"]
        e.health_tasks.clear()
        j=e.rule_jobs[key]
        assert j["status"]=="health_pending" and j["attempts"]==1 and j["due"]>time.time()+40
        assert j["health_check"]["response"]=="not_verified" and e.availability(m)!="ready"
        assert bridge.rpc.await_count==2
        await e.tick_rule_recovery([m]);assert not e.health_tasks
        await e.store_rule_job(key,{**j,"due":time.time()-1})
        await e.tick_rule_recovery([m]);await e.health_tasks["fixture"];e.health_tasks.clear()
        assert e.rule_jobs[key]["status"]=="success" and e.rule_jobs[key]["attempts"]==2
        assert e.rule_jobs[key]["health_check"]["response"]=="verified" and e.availability(m)=="ready"
        assert bridge.rpc.await_count==3
        e2=Engine(bridge);await e2.load();assert e2.rule_jobs[key]["status"]=="success"
        # Identical action -> health flow for every trigger label.
        for label in ("rate_limited","blocked","login_required","required_missing","fatal_indicator","send_failed","response_failed","workflow_failed","no_response","rule:synthetic"):
            await e.persist_availability(m,None,"model",label)
            await e.schedule_rule_recovery(m,None,"model",{**decision,"reason":label})
            assert e.rule_jobs[key]["status"]=="waiting",label
            before=bridge.rpc.await_count
            bridge.rpc.side_effect=[actions,{"status":"ready","answer":"PING-731","states":{}}]
            await e.tick_rule_recovery([m]);await e.health_tasks["fixture"];e.health_tasks.clear()
            assert e.rule_jobs[key]["status"]=="success",label
            assert bridge.rpc.await_count==before+2,label
        # Resume previously paused jobs instead of leaving them stuck by label.
        await e.persist_availability(m,None,"model","rate_limited")
        await e.schedule_rule_recovery(m,None,"model",{**decision,"reason":"rate_limited"})
        await e.store_rule_job(key,{**e.rule_jobs[key],"status":"waiting_external","schedule_version":4})
        bridge.rpc.side_effect=[actions,{"status":"ready","answer":"PING-731","states":{}}]
        await e.tick_rule_recovery([m]);await e.health_tasks["fixture"];e.health_tasks.clear()
        assert e.rule_jobs[key]["status"]=="success" and e.rule_jobs[key]["schedule_version"]==6
        # Every completed action sequence uses the same response validation.
        reset={"status":"reset_completed","completed_actions":["reload","reset_site_data","home"]}
        for label in ("rate_limited","service_error","login_required"):
            await e.persist_availability(m,None,"model",label)
            await e.schedule_rule_recovery(m,None,"model",{**decision,"reason":label,"actions":reset["completed_actions"]})
            bridge.rpc.side_effect=[reset,{"status":"ready","answer":"PING-731","states":{}}]
            await e.tick_rule_recovery([m]);await e.health_tasks["fixture"];e.health_tasks.clear()
            assert e.rule_jobs[key]["status"]=="success"
            assert e.rule_jobs[key]["completed_actions"]==reset["completed_actions"]
            assert bridge.rpc.await_args.args[1]=="rule_health_probe"
            assert bridge.rpc.await_args.args[2]["session_only"] is False
        # A new mapped error triggers a new rule plan inside the same job.
        m["indicators"]=[{"id":"signin","kind":"login_required","name":"Login","selector":"#login"}]
        policy["fallback"]["rules"].append(dict(name="login-rule",enabled=True,trigger="login_required",groups=[],actions=["home"],max_attempts=3,cooldown_seconds=45))
        await e.persist_availability(m,None,"model","service_error")
        await e.schedule_rule_recovery(m,None,"model",{**decision,"actions":["reload"],"attempts":3})
        bridge.rpc.side_effect=[{"status":"preparation_completed","completed_actions":["reload"]},{"status":"failed","reason":"Health indicator not satisfied"},{"status":"failed","observed":{"profile:signin":True}}]
        await e.tick_rule_recovery([m]);await e.health_tasks["fixture"];e.health_tasks.clear()
        j=e.rule_jobs[key]
        assert j["status"]=="waiting" and j["reason"]=="login_required" and j["actions"]==["home"]
        assert j["rules"]==["login-rule"] and j["attempts"]==1 and len(e.rule_jobs)==1
        await e.store_rule_job(key,{**j,"due":time.time()-1})
        bridge.rpc.side_effect=[{"status":"preparation_completed","completed_actions":["home"]},{"status":"ready","answer":"PING-731","states":{"#login":False}}]
        await e.tick_rule_recovery([m]);await e.health_tasks["fixture"];e.health_tasks.clear()
        assert e.rule_jobs[key]["status"]=="success"
        m["indicators"]=[]
        await e.persist_availability(m,None,"model","service_error")
        await e.schedule_rule_recovery(m,None,"model",{**decision,"attempts":1})
        bridge.rpc.side_effect=[{"status":"deferred","reason":"busy"},actions,{"status":"ready","answer":"WRONG"}]
        await e.tick_rule_recovery([m]);await e.health_tasks["fixture"];e.health_tasks.clear()
        assert e.rule_jobs[key]["attempts"]==0 and e.rule_jobs[key]["status"]=="waiting"
        await e.store_rule_job(key,{**e.rule_jobs[key],"due":time.time()-1})
        await e.tick_rule_recovery([m]);await e.health_tasks["fixture"];e.health_tasks.clear()
        assert e.rule_jobs[key]["attempts"]==1 and e.rule_jobs[key]["status"]=="failed"
        assert e.availability(m)!="ready"
        await e.tick_rule_recovery([m]);assert not e.health_tasks
        await db.dispose()
    asyncio.run(run())

if __name__=="__main__":
    test_full_lifecycle()
    print("PASS: inherited rules, duplicate scheduling, ordered actions, wrong response, retry interval, verified ready, persistence, identical trigger lifecycle, legacy resume, generic post-action validation, new configured error")
