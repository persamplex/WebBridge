import asyncio
from collections import defaultdict
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.db import Base
from webbridge.smart_engine import Engine
from webbridge.recovery_engine import manual_decision
from webbridge.policies import resolve
from webbridge.topology import normalize,identities

def make_rule(name,trigger="condition",conditions=None,actions=None):
    return dict(name=name,enabled=True,stage="waiting",trigger=trigger,
        groups=[] if conditions is None else [{"operator":"and","conditions":conditions}],
        actions=actions or ["reload"],max_attempts=2,cooldown_seconds=30,initial_delay_seconds=0)

async def scenario():
    m=normalize(dict(name="fixture",profile="p",client_id="c",url="https://fixture.test/",version=1,status="ready",elements={},
        variants={"default":{"status":"ready","activation_mode":"default","revision":1,"validated_revision":1,"validated_version":1,"steps":[],"indicators":[{"id":"quota","kind":"rate_limited","name":"Rate limit","selector":"#quota"}]}}),migrating=True)
    ids=identities(m,"default");key=ids["model_id"]
    rules=[make_rule("Rate limit","rate_limited",actions=["reload","home"]),
           make_rule("DOM rule",conditions=[{"kind":"exists","selector":"#blocked"}],actions=["wait"]),
           make_rule("Not generating",conditions=[{"kind":"generating","negate":True}]),
           make_rule("Timed out","no_response")]
    records={"website:"+ids["website_id"]:{"fallback":{"enabled":True,"rules":rules}}}
    db=create_async_engine("sqlite+aiosqlite:///:memory:")
    async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
    connection=SimpleNamespace(extension_version="0.7.55")
    bridge=SimpleNamespace(sessions=async_sessionmaker(db,expire_on_commit=False),models=AsyncMock(return_value=[m]),get=AsyncMock(return_value=m),registry=SimpleNamespace(items={"c":connection}),event=AsyncMock(),rpc=AsyncMock(),locks=defaultdict(asyncio.Lock),policies=SimpleNamespace(revision=1,records=records,effective=lambda p,v=None:resolve(records,p,v)))
    e=Engine(bridge);await e.load()
    app=FastAPI()
    async def admin():return True
    e.register(app,admin)
    start=next(r.endpoint for r in app.routes if r.path=="/api/rule-recovery/scan" and "POST" in r.methods)
    status=next(r.endpoint for r in app.routes if r.path=="/api/rule-recovery/scan" and "GET" in r.methods)
    assert (await status())["status"]=="idle"
    def page(quota=False,blocked=False):
        return {"status":"ready","reason":"ok","observed":{"manual:0":blocked,"manual:1":quota}}
    async def check(result):
        bridge.rpc.return_value=result
        # Both concurrent clicks start one scan, and legacy/default aliases deduplicate.
        a,b=await asyncio.gather(start(),start())
        assert a["id"]==b["id"]
        await e.manual_rule_task
        s=await status();assert s["status"]=="completed" and s["total"]==1 and s["checked"]==1,s
        return s["results"][0]
    row=await check(page());assert row["status"]=="no_match",row
    assert not e.rule_jobs and not e.confirmed_failures
    row=await check(page(True,True));assert row["status"]=="queued" and row["rules"]==["Rate limit","DOM rule"],row
    assert e.rule_jobs[key]["actions"]==["reload","home","wait"] and e.rule_jobs[key]["source"]=="manual"
    assert e.rule_jobs[key]["attempts"]==0 and e.rule_jobs[key]["max_attempts"]==2
    assert e.confirmed_failure({**m,"destination_id":"fixture/default"})=="rate_limited"
    assert bridge.rpc.await_args.args[1]=="site_health_probe"
    row=await check(page(True,True));assert row["status"]=="already_queued" and len(e.rule_jobs)==1
    # Failed jobs are eligible again, but only on fresh matching evidence.
    old=e.rule_jobs[key]
    await e.store_rule_job(key,{**old,"status":"failed","attempts":2})
    assert (await check(page()))["status"]=="no_match"
    assert e.rule_jobs[key]["attempts"]==2
    assert (await check(page(True)))["status"]=="queued"
    assert e.rule_jobs[key]["attempts"]==0 and e.rule_jobs[key]["rules"]==["Rate limit"]
    # Real existing recovery worker executes and verifies, no separate engine.
    bridge.rpc.side_effect=[{"status":"preparation_completed","completed_actions":["reload","home"]},{"status":"ready","answer":"PING-731","states":{"#blocked":False,"#quota":False}}]
    await e.tick_rule_recovery([m]);await e.health_tasks["fixture"];e.health_tasks.clear()
    assert e.rule_jobs[key]["status"]=="success" and e.rule_jobs[key]["health_check"]["response"]=="verified"
    bridge.rpc.side_effect=None
    # Unknown observations do not make negated or missing runtime conditions true.
    row=await check({"status":"ready","reason":"ok","observed":{"manual:1":False}})
    assert row["status"]=="deferred" and row["reason"]=="observation_incomplete",row
    assert not manual_decision(m,"default",resolve(records,m,"default")["effective"],{"#quota":False,"#blocked":False})
    # New-client observation-only path, including recorded activation.
    connection.extension_version="0.7.57"
    m["variants"]["default"]["steps"]=[{"operation":"click"}]
    row=await check({"status":"observed","states":{"#blocked":True,"#quota":False}})
    assert row["status"]=="queued",row
    assert bridge.rpc.await_args.args[1]=="rule_health_probe"
    assert bridge.rpc.await_args.args[2]["observation_only"] is True
    assert bridge.rpc.await_args.args[2]["repair_actions"]==[]
    assert bridge.rpc.await_args.args[2]["activation_steps"]==[{"operation":"click"}]
    # No user action is fabricated while a real browser or profile is unavailable.
    bridge.registry.items.clear()
    scan=await start();await e.manual_rule_task
    assert scan["results"][0]["reason"]=="browser_offline",scan
    await db.dispose()
if __name__=="__main__":
    asyncio.run(scenario())
    print("PASS manual route: fresh evidence, inherited rules, legacy alias dedupe, retry exhausted job, existing action/verification, missing evidence, activation, offline")
