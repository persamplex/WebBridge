import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock
from pathlib import Path
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.db import Base
from webbridge.smart_engine import Engine,EngineConfig,Group,Member
from webbridge.topology import normalize,identities
from webbridge.providers import destination
from webbridge.policies import PolicyStore
from webbridge.health_engine import signature

def test_variant_route(tmp_path):
    async def run():
        db=create_async_engine("sqlite+aiosqlite:///"+str(tmp_path/"routes.db"))
        async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
        p=normalize(dict(name="site",profile="p",client_id="d",url="https://example.test/",version=1,status="ready",variants={k:{"status":"ready","validated_version":1,"workflows":{"reasoning_high":[{}]}} for k in ("heavy","medium","fast")}),migrating=True)
        b=SimpleNamespace(sessions=async_sessionmaker(db,expire_on_commit=False),models=AsyncMock(return_value=[p]),registry=SimpleNamespace(items={"d":object()}),event=AsyncMock())
        b.policies=PolicyStore(b)
        e=Engine(b)
        e.config=EngineConfig(routing=True,failover=True,cross_tier_fallback=True,groups=[Group(id=k,members=[Member(model="site/"+k)]) for k in ("fast","medium","heavy")])
        r=SimpleNamespace(headers={},cookies={})
        o=SimpleNamespace(conversation_id=None,private_chat=False,account=None,actions={})
        payload=SimpleNamespace(model="heavy",webbridge=o,reasoning_effort="high")
        assert (await e.resolve(payload,r,[]))[0]=="site/heavy"
        ids=identities(p,"heavy");policy=b.policies.effective(p,"heavy")["effective"]["health"]
        e.hierarchy_health.observe("model",ids["model_id"],"failed","rate_limited",signature=signature(p,"heavy",policy))
        assert (await e.resolve(payload,r,[]))[0]=="site/medium"
        b.policies.records["model:"+identities(p,"medium")["model_id"]]={"failover":{"cross_tier":False}}
        assert (await e.resolve(payload,r,[]))[0]=="site/fast"
        assert e.identity(destination(p,"site/heavy"))!=e.identity(destination(p,"site/medium"))
        try:await e.resolve(payload,r,["heavy","site/heavy"])
        except Exception as exc:assert exc.status_code==503
        else:raise AssertionError("Scoped route escaped authorization")
        await db.dispose()
    asyncio.run(run())
