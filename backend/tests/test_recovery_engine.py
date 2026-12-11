import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock
from webbridge.recovery_engine import matches,decide,RecoveryEngine,observation_plan
from webbridge.policies import resolve
from webbridge.topology import normalize
from webbridge.health_engine import HealthState

def profile():
    return normalize({"name":"site","client_id":"device","profile":"profile","url":"https://example.test/","version":1,"status":"ready","variants":{"fast":{"indicators":[{"id":"limit","kind":"rate_limited","name":"Limit","selector":"#limit"}]}}},migrating=True)

def obs(**changes):
    return {"stage":"failure","failure":"send_failed","elapsed_ms":1000,"response_received":False,"submission_attempted":False,"generating":False,**changes}

def test_recovery_scope_and_no_replay():
    async def run():
        p=profile();policy=resolve({"global:global":{"recovery":{"enabled":True}}},p,"fast")["effective"]
        b=SimpleNamespace(event=AsyncMock(),smart=SimpleNamespace(hierarchy_health=HealthState()))
        engine=RecoveryEngine(b,clock=lambda:100)
        assert observation_plan(p,"fast",policy)==["#limit"]
        d=await engine.evaluate(p,"fast",policy,obs(),{"#limit":True},"r",True)
        assert d["action"]=="abort" and not d["steps"]
        assert b.smart.hierarchy_health.exclusion(p,"fast")=="model_unhealthy:rate_limited"
        assert b.smart.hierarchy_health.exclusion(p) is None
        d=await engine.evaluate(p,"fast",policy,obs(submission_attempted=True,failure="response_failed"),{},"r",True)
        assert not d["steps"]
        d=await engine.evaluate(p,"fast",policy,obs(),{},"r",True)
        assert d["steps"]==["reload"]
        engine.release(d["reservation"])
        assert not (await engine.evaluate(p,"fast",policy,obs(),{},"r",True))["steps"]
    asyncio.run(run())

def test_budget_backoff():
    now=[0];e=RecoveryEngine(None,clock=lambda:now[0]);p={"max_attempts":2,"cooldown_seconds":60}
    assert e.reserve("site",p);e.release("site")
    assert not e.reserve("site",p)
    now[0]=60;assert e.reserve("site",p);e.release("site")
    now[0]=1000;assert not e.reserve("site",p)
    e.recovered("site");assert e.reserve("site",p)

def test_unknown_rule_condition():
    rule={"groups":[{"conditions":[{"kind":"missing","selector":"#x","negate":True}]}]}
    assert not matches(rule,obs(),{})
    assert matches(rule,obs(),{"#x":True})
