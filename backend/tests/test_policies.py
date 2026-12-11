import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.db import Base
from webbridge.policies import resolve,validate_patch,PolicyStore,PolicyUpdate
from webbridge.topology import normalize,identities

def sample():
    return normalize({"name":"site","profile":"profile-a","client_id":"device-a","url":"https://example.test/","status":"ready","version":1,"variants":{"fast":{"status":"draft"}}},migrating=True)

def test_inheritance():
    p=sample();ids=identities(p,"fast")
    rows={"global:global":{"health":{"timeout_seconds":45}},"device:device-a":{"health":{"interval_seconds":120}},
          "website:"+ids["website_id"]:{"health":{"timeout_seconds":60}},"profile:profile-a":{"health":{"require_send":True}},
          "model:"+ids["model_id"]:{"health":{"timeout_seconds":10}}}
    r=resolve(rows,p,"fast")
    assert r["effective"]["health"]["timeout_seconds"]==10
    assert r["sources"]["health"]["timeout_seconds"]=="model"
    assert r["effective"]["health"]["interval_seconds"]==120
    assert r["effective"]["health"]["require_send"] is True
    assert resolve(rows,p)["effective"]["health"]["timeout_seconds"]==60
    assert validate_patch("global",{"health":{"enabled":False}})=={"health":{"enabled":False}}
    for patch in ({"health":{"timeout_seconds":0}},{"fallback":{"rules":[]}},{"bad":{}}):
        try:validate_patch("global",patch)
        except ValueError:pass
        else:raise AssertionError("Invalid override accepted")

def test_legacy_and_reset():
    p=sample();p["recovery"]={"enabled":True,"steps":["reload"]}
    assert resolve({},p)["effective"]["recovery"]["enabled"]
    assert not resolve({"profile:profile-a":{}},p)["effective"]["recovery"]["enabled"]

def test_policy_persistence(tmp_path):
    async def run():
        db=create_async_engine("sqlite+aiosqlite:///"+str(tmp_path/"policy.db"))
        async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
        b=SimpleNamespace(sessions=async_sessionmaker(db,expire_on_commit=False),models=AsyncMock(return_value=[sample()]))
        store=PolicyStore(b);await store.load()
        await store.save("global","global",PolicyUpdate(revision=0,overrides={"health":{"timeout_seconds":50}}))
        await store.save("profile","profile-a",PolicyUpdate(revision=1,overrides={"health":{"timeout_seconds":10}}))
        assert store.effective(sample())["effective"]["health"]["timeout_seconds"]==10
        new=PolicyStore(b);await new.load();assert new.revision==2
        try:await new.save("global","global",PolicyUpdate(revision=0))
        except HTTPException as e:assert e.status_code==409
        else:raise AssertionError("Stale revision accepted")
        await new.save("profile","profile-a",PolicyUpdate(revision=2))
        assert new.effective(sample())["effective"]["health"]["timeout_seconds"]==50
        await db.dispose()
    asyncio.run(run())
