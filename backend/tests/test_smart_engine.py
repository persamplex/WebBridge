import asyncio
import json
from types import SimpleNamespace
from pathlib import Path
from unittest.mock import AsyncMock
import pytest
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.db import Base
from webbridge.smart_engine import Engine,EngineConfig,Group,Member,distribution
from webbridge.concurrency import ConversationScheduler,ModelGate

def fake_bridge(sessions=None):
    rows=[dict(name=n,status="ready",client_id=n,profile=n,url="https://"+n+".test/",version=1,workflows={},session={"strategy":"home"}) for n in ("a","b")]
    return SimpleNamespace(sessions=sessions,models=AsyncMock(return_value=rows),registry=SimpleNamespace(items={"a":object(),"b":object()}),event=AsyncMock(),scheduler=ConversationScheduler(2))

def test_default_flags_and_strategies():
    e=Engine(fake_bridge())
    assert not any([e.config.routing,e.config.smart_queue,e.config.circuit_breaker,e.config.adaptive_idle,e.config.health_monitor,e.config.incident_center])
    members=[Member(model="a",weight=2),Member(model="b",weight=1)]
    for strategy,expected in [("round_robin",["a","b","a"]),("weighted",["a","a","b"])]:
        g=Group(id=strategy,strategy=strategy,members=members)
        assert [e.choose(g,members).model for _ in range(3)]==expected
    e.active["a"]=1
    assert e.choose(Group(id="g",strategy="least_busy",members=members),members).model=="b"
    e.record("a",True,500);e.record("b",True,100)
    assert e.choose(Group(id="g",strategy="lowest_latency",members=members),members).model=="b"
    assert distribution([])=={"samples":0,"p50":None,"p95":None,"p99":None}
    assert distribution([1,2,3,100])["p95"]==100

def test_breaker_and_queue_cancel():
    async def run():
        e=Engine(fake_bridge());e.config=EngineConfig(smart_queue=True,circuit_breaker=True,failure_threshold=2,queue_limit=1,queue_timeout=1)
        e.record("a",False,100);e.record("a",False,100)
        assert e.breaker_state("a")=="open"
        e.breakers["a"]=(2,-100000,False)
        assert e.breaker_state("a")=="half-open"
        async with e.admission("a",2):
            assert e.breaker_state("a")=="open"
        assert e.breaker_state("a")=="half-open"
        e.record("a",True,100)
        assert e.breaker_state("a")=="closed"
        gate=ModelGate()
        async with e.scheduled(gate,"site","same","a"):
            async def waiting():
                async with e.scheduled(gate,"site","same","a"):pass
            task=asyncio.create_task(waiting())
            await asyncio.sleep(.02)
            assert e.queued["a"]==1 and e.active["a"]==1
            with pytest.raises(HTTPException) as exc:
                async with e.scheduled(gate,"site","other","a"):pass
            assert exc.value.status_code==429
            task.cancel()
            await asyncio.gather(task,return_exceptions=True)
            assert not e.queued
        assert not e.active and not e.bridge.scheduler.conversations
    asyncio.run(run())

def test_persistent_affinity_and_scope(tmp_path):
    async def run():
        db=create_async_engine("sqlite+aiosqlite:///"+str(tmp_path/"smart.db"))
        async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
        bridge=fake_bridge(async_sessionmaker(db,expire_on_commit=False))
        e=Engine(bridge)
        await e.load()
        config=EngineConfig(routing=True,groups=[Group(id="pool",strategy="round_robin",members=[Member(model="a"),Member(model="b")])])
        await e.save(config)
        req=SimpleNamespace(headers={"authorization":"caller-one"},cookies={})
        options=SimpleNamespace(conversation_id="conversation",private_chat=False,account=None,actions={})
        payload=SimpleNamespace(model="virtual/pool",webbridge=options,reasoning_effort=None)
        with pytest.raises(HTTPException) as err:await e.resolve(payload,req,["a"])
        assert err.value.status_code==403
        assert (await e.resolve(payload,req,["virtual/pool","a"]))[:2]==("a",2)
        e2=Engine(bridge);await e2.load()
        assert (await e2.resolve(payload,req,[]))[:2]==("a",2)
        del bridge.registry.items["a"]
        with pytest.raises(HTTPException) as err:await e2.resolve(payload,req,[])
        assert err.value.status_code==503
        req.headers["authorization"]="caller-two"
        assert (await e2.resolve(payload,req,[]))[:2]==("b",2)
        options.conversation_id=None
        with pytest.raises(HTTPException) as err:await e2.resolve(payload,req,[])
        assert err.value.status_code==422
        await db.dispose()
    asyncio.run(run())

def test_stress_bounded_scheduler():
    async def run():
        e=Engine(fake_bridge());e.config=EngineConfig(smart_queue=True,queue_limit=20,queue_timeout=2)
        gate=ModelGate()
        peak=0;running=0;completed=0;rejected=0
        async def work(i):
            nonlocal peak,running,completed,rejected
            try:
                async with e.scheduled(gate,"site",str(i),"a"):
                    running+=1;peak=max(peak,running)
                    await asyncio.sleep(.005)
                    running-=1;completed+=1
            except HTTPException as exc:
                assert exc.status_code==429;rejected+=1
        await asyncio.gather(*(work(i) for i in range(100)))
        assert peak<=2 and completed+rejected==100 and rejected>0
        assert not e.active and not e.queued and not e.bridge.scheduler.conversations
    asyncio.run(run())

def test_predispatch_failover_only_for_new_affinity(tmp_path):
    async def run():
        db=create_async_engine("sqlite+aiosqlite:///"+str(tmp_path/"failover.db"))
        async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
        bridge=fake_bridge(async_sessionmaker(db,expire_on_commit=False))
        e=Engine(bridge)
        group=Group(id="pool",members=[Member(model="a",priority=0),Member(model="b",priority=10)])
        cfg=await e.save(EngineConfig(routing=True,groups=[group]))
        req=SimpleNamespace(headers={"authorization":"caller"},cookies={})
        options=SimpleNamespace(conversation_id="first",private_chat=False,account=None,actions={})
        payload=SimpleNamespace(model="virtual/pool",webbridge=options,reasoning_effort=None)
        assert (await e.resolve(payload,req,[]))[0]=="a"
        del bridge.registry.items["a"]
        options.conversation_id="second"
        with pytest.raises(HTTPException):await e.resolve(payload,req,[])
        cfg=await e.save(cfg.model_copy(update={"failover":True}))
        assert (await e.resolve(payload,req,[]))[0]=="b"
        assert any(c.args[0]=="routing.failover" for c in bridge.event.await_args_list)
        options.conversation_id="first"
        with pytest.raises(HTTPException):await e.resolve(payload,req,[])
        with pytest.raises(HTTPException) as ex:await e.save(cfg.model_copy(update={"revision":0}))
        assert ex.value.status_code==409
        await db.dispose()
    asyncio.run(run())

def test_account_isolation():
    b=fake_bridge()
    a=dict(name="a",profile="a",client_id="x",url="https://a.test/",status="ready",account_profile=True)
    other=dict(name="other",profile="other",client_id="x",url="https://a.test/",status="ready")
    assert set(Engine.safe_models([a],[]))=={"a"}
    assert Engine.safe_models([a,other],[])=={}
    other["client_id"]="y"
    assert set(Engine.safe_models([a,other],[]))=={"a","other"}

def test_priority_and_exclusive_recovery():
    async def run():
        e=Engine(fake_bridge());e.config=EngineConfig(smart_queue=True,queue_limit=10,queue_timeout=2)
        gate=ModelGate();order=[];release=asyncio.Event()
        async def work(key,priority,exclusive=False):
            async with e.scheduled(gate,"site",key,"a",priority=priority,exclusive=exclusive):
                order.append(key)
                if key=="hold":await release.wait()
                else:await asyncio.sleep(.01)
        hold=asyncio.create_task(work("hold",50,True));await asyncio.sleep(.02)
        low=asyncio.create_task(work("low",80));await asyncio.sleep(.01)
        high=asyncio.create_task(work("high",0));await asyncio.sleep(.02)
        assert order==["hold"]
        release.set();await asyncio.gather(hold,low,high)
        assert order==["hold","high","low"]
        assert not e.bridge.scheduler.slots
    asyncio.run(run())

def test_api_auth_and_config_metrics(tmp_path):
    from fastapi.testclient import TestClient
    from webbridge.app import create_app
    from webbridge.config import Settings
    from sqlalchemy import text
    token="smart-test-admin-"+"x"*35
    url="sqlite+aiosqlite:///"+str(tmp_path/"api.db")
    async def seed():
        db=create_async_engine(url)
        async with db.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            for name in ("a","b"):
                row={"name":name,"profile":name,"client_id":name,"url":"https://"+name+".test/","status":"ready","version":1,"elements":{},"workflows":{}}
                await conn.execute(text("INSERT INTO web_models(name,config) VALUES (:n,:c)"),{"n":name,"c":json.dumps(row)})
        await db.dispose()
    asyncio.run(seed())
    with TestClient(create_app(Settings(url,token)),base_url="https://testserver") as c:
        admin={"Authorization":"Bearer "+token}
        assert c.get("/api/smart-engine").status_code==401
        cfg=c.get("/api/smart-engine",headers=admin).json()
        cfg["routing"]=True;cfg["groups"]=[{"id":"pool","members":[{"model":"a"},{"model":"b"}]}]
        assert c.put("/api/smart-engine",headers=admin,json=cfg).status_code==200
        key=c.post("/api/keys",headers=admin,json={"name":"Scoped","models":["virtual/pool","a"]}).json()["key"]
        auth={"Authorization":"Bearer "+key}
        ids={m["id"] for m in c.get("/v1/models",headers=auth).json()["data"]}
        assert ids==set()
        assert c.get("/api/smart-engine/metrics",headers=auth).status_code==401
        assert c.post("/v1/chat/completions",headers=auth,json={"model":"b","messages":[{"role":"user","content":"hello"}]}).status_code==403
        assert c.post("/v1/chat/completions",headers=auth,json={"model":"virtual/pool","messages":[{"role":"user","content":"hello"}]}).status_code==422
        metrics=c.get("/api/smart-engine/metrics",headers=admin).json()
        assert metrics["api_execution_latency_ms"]["samples"]==0 and metrics["ttft_ms"]["p99"] is None

def test_ordered_tiers(tmp_path):
    async def run():
        db=create_async_engine("sqlite+aiosqlite:///"+str(tmp_path/"tiers.db"))
        async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
        b=fake_bridge(async_sessionmaker(db,expire_on_commit=False))
        e=Engine(b)
        await e.save(EngineConfig(routing=True,failover=True,groups=[Group(id="fast",members=[Member(model="b"),Member(model="a")]),Group(id="heavy",members=[Member(model="b")])]))
        req=SimpleNamespace(headers={"authorization":"caller"},cookies={})
        opts=SimpleNamespace(conversation_id=None,private_chat=False,account=None,actions={})
        payload=SimpleNamespace(model="fast",webbridge=opts,reasoning_effort=None)
        assert e.virtual_ids(await b.models(),[])==["fast","heavy"]
        assert e.virtual_ids(await b.models(),["fast","a"])==["fast"]
        assert (await e.resolve(payload,req,[]))[0]=="b"
        assert (await e.resolve(payload,req,[],excluded_destinations=["b"]))[0]=="a"
        del b.registry.items["b"]
        assert e.virtual_ids(await b.models(),[])==["fast","heavy"]
        assert (await e.resolve(payload,req,[]))[0]=="a"
        await db.dispose()
    asyncio.run(run())

def test_health_aware_cross_tier(tmp_path):
    from datetime import datetime,timezone,timedelta
    async def run():
        db=create_async_engine("sqlite+aiosqlite:///"+str(tmp_path/"health-tiers.db"))
        async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
        b=fake_bridge(async_sessionmaker(db,expire_on_commit=False))
        rows=await b.models()
        rows.append(dict(name="c",status="ready",client_id="c",profile="c",url="https://c.test/",version=1,workflows={},session={"strategy":"home"}))
        b.registry.items["c"]=object()
        e=Engine(b)
        cfg=await e.save(EngineConfig(routing=True,failover=True,groups=[Group(id="heavy",members=[Member(model="a")]),Group(id="medium",members=[Member(model="b")]),Group(id="fast",members=[Member(model="c")])]))
        req=SimpleNamespace(headers={"authorization":"caller"},cookies={})
        opts=SimpleNamespace(conversation_id=None,private_chat=False,account=None,actions={})
        payload=SimpleNamespace(model="heavy",webbridge=opts,reasoning_effort=None)
        def health(name,status,age=0):
            e.last_health[name]={"status":status,"source":"fresh_tab","reason":"elements_missing" if status=="failed" else "ok","checked_at":(datetime.now(timezone.utc)-timedelta(seconds=age)).isoformat()}
        for name in "abc":health(name,"ready")
        assert (await e.resolve(payload,req,[]))[0]=="a"
        health("a","failed")
        assert (await e.resolve(payload,req,[]))[0]=="b"
        assert e.virtual_ids(rows,[])==["fast","medium","heavy"]
        health("b","failed")
        assert (await e.resolve(payload,req,[]))[0]=="c"
        with pytest.raises(HTTPException) as exc:await e.resolve(payload,req,["heavy","a","b"])
        assert exc.value.status_code==503
        health("c","ready",99999)
        assert e.virtual_ids(rows,[])==[]
        with pytest.raises(HTTPException) as exc:await e.resolve(payload,req,[])
        assert exc.value.status_code==503
        health("a","ready")
        assert (await e.resolve(payload,req,[]))[0]=="a"
        health("c","ready")
        payload.model="fast"
        assert (await e.resolve(payload,req,[]))[0]=="c"
        payload.model="heavy"
        health("a","failed")
        e.config=cfg.model_copy(update={"cross_tier_fallback":False})
        with pytest.raises(HTTPException):await e.resolve(payload,req,[])
        e.config=cfg
        opts.conversation_id="pinned"
        assert (await e.resolve(payload,req,[]))[0]=="c"
        health("a","ready");health("c","failed")
        with pytest.raises(HTTPException):await e.resolve(payload,req,[])
        await db.dispose()
    asyncio.run(run())
