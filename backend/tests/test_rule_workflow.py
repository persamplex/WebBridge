import asyncio,json,time
from types import SimpleNamespace
from unittest.mock import AsyncMock
from collections import defaultdict
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.db import Base
from webbridge.smart_engine import Engine
from webbridge.automation import FallbackRule
from webbridge.recovery_engine import decide,rule_plan
from webbridge.policies import resolve,PolicyStore,PolicyUpdate
from webbridge.topology import normalize,identities

async def run():
    steps=[{"operation":"fill","target":{"selectors":["#guest"],"role":"action","tag":"input"}},{"operation":"click","target":{"selectors":["#login"],"role":"action","tag":"button"}}]
    m=normalize(dict(name="fixture",profile="p",client_id="c",url="https://fixture.test/",version=1,status="ready",elements={},variants={"default":{"status":"ready","revision":1,"validated_revision":1,"validated_version":1,"activation_mode":"default","steps":[],"workflows":{"login":steps}},"other":{"status":"ready","revision":1,"validated_revision":1,"validated_version":1,"activation_mode":"default","steps":[],"workflows":{}}}),migrating=True)
    mid=identities(m,"default")["model_id"];sid=identities(m)["website_id"]
    r=FallbackRule(name="Login",trigger="login_required",actions=["reload","run_workflow:login"],workflow_value="fixture-value").model_dump()
    records={"website:"+sid:{"fallback":{"enabled":True,"rules":[r]}}}
    db=create_async_engine("sqlite+aiosqlite:///:memory:")
    async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
    connection=SimpleNamespace(extension_version="0.7.65")
    bridge=SimpleNamespace(sessions=async_sessionmaker(db,expire_on_commit=False),models=AsyncMock(return_value=[m]),get=AsyncMock(return_value=m),registry=SimpleNamespace(items={"c":connection}),event=AsyncMock(),rpc=AsyncMock(),locks=defaultdict(asyncio.Lock))
    store=PolicyStore(bridge);await store.load();bridge.policies=store
    opts=await store.workflow_options("website",sid)
    assert opts==[{"name":"login","destinations":["fixture/default"],"requires_value":True}],opts
    assert not await store.workflow_options("model",identities(m,"other")["model_id"])
    await store.save("website",sid,PolicyUpdate(revision=store.revision,overrides=records["website:"+sid]))
    obs=dict(stage="failure",failure="login_required",elapsed_ms=1,response_received=False,submission_attempted=False,generating=False)
    decision=decide(m,"default",store.effective(m,"default")["effective"],obs,{})
    assert decision["actions"]==["reload","run_workflow:login"]
    assert decide(m,"other",store.effective(m,"other")["effective"],obs,{})["actions"]==[]
    e=Engine(bridge);await e.load();await e.persist_availability(m,"default","model","login_required")
    await e.schedule_rule_recovery(m,"default","model",decision)
    await e.tick_rule_recovery([m])
    assert not e.health_tasks and e.rule_jobs[mid]["attempts"]==0
    connection.extension_version="0.7.67"
    async def probe(dest,command,args=None,**kw):
        assert command=="rule_health_probe" and not args["session_only"]
        assert args["repair_actions"]==["reload","run_workflow:login"]
        assert args["recovery_workflows"]["run_workflow:login"]=={"steps":steps,"value":"fixture-value"}
        return {"status":"ready","answer":args["repair_expected"],"states":{},"stream_events":1,"completed_actions":args["repair_actions"]}
    bridge.rpc.side_effect=probe
    await e.tick_rule_recovery([m]);await e.health_tasks["fixture"];e.health_tasks.clear()
    assert e.rule_jobs[mid]["status"]=="success" and bridge.rpc.await_count==1,e.rule_jobs[mid]
    assert "fixture-value" not in json.dumps(e.rule_jobs) and "fixture-value" not in str(bridge.event.await_args_list)
    await e.persist_availability(m,"default","model","login_required")
    await e.schedule_rule_recovery(m,"default","model",decision)
    bridge.rpc.side_effect=None;bridge.rpc.return_value={"status":"workflow_uncertain","completed_actions":["reload"]}
    await e.tick_rule_recovery([m]);await e.health_tasks["fixture"];e.health_tasks.clear()
    assert e.rule_jobs[mid]["status"]=="failed" and e.rule_jobs[mid]["last_result"]=="workflow_outcome_uncertain"
    await db.dispose()
    print("PASS recorded workflow rule: scope, value, order, version gate, same-tab verification, no value in job/events, uncertain action not replayed")
if __name__=="__main__":asyncio.run(run())
