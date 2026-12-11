"""Real SQLite, actual Bridge deletion and variant save, startup repair and stale writes."""
import asyncio,json,tempfile
from types import SimpleNamespace
from unittest.mock import AsyncMock
from fastapi import FastAPI,HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.db import Base
from webbridge.automation import Bridge
from webbridge.smart_engine import EngineConfig,Group,Member
from webbridge.topology import normalize

async def run():
 with tempfile.TemporaryDirectory() as tmp:
    db=create_async_engine("sqlite+aiosqlite:///"+tmp+"/test.db")
    async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
    async def admin():return True
    app=FastAPI();b=Bridge(app,async_sessionmaker(db,expire_on_commit=False),SimpleNamespace(items={}),admin)
    def model(name,variants=()):
        return normalize(dict(name=name,profile=name,client_id=name,url="https://"+name+".test/",version=1,status="ready",elements={},variants={v:{"status":"ready","revision":1,"validated_revision":1,"validated_version":1,"activation_mode":"default","steps":[],"workflows":{}} for v in variants}),migrating=True)
    await b.save(model("keep",("one","two")));await b.save(model("delete",("default",)))
    await b.smart.load()
    cfg=EngineConfig(routing=True,groups=[Group(id="fast",members=[Member(model="delete/default"),Member(model="keep/one",capacity=7),Member(model="keep/two",weight=3)]),Group(id="medium",members=[Member(model="delete"),Member(model="keep/one")]),Group(id="heavy",members=[Member(model="delete/default")]),Group(id="pool",members=[Member(model="keep/two",priority=9),Member(model="delete",priority=12)])])
    saved=await b.smart.save(cfg)
    # A legacy affinity for a deleted destination must remain a fail-closed binding.
    async with b.sessions() as session:
        await session.execute(text("INSERT INTO smart_engine_affinity(id,destination,identity) VALUES ('old','delete/default','old-identity')"));await session.commit()
    # Temporary draft / offline state is not deletion.
    p=await b.get("keep");p["variants"]["one"]["status"]="draft";await b.save(p)
    assert b.smart.config==saved
    delete=next(r.endpoint for r in app.routes if r.path=="/api/models/{name}" and "DELETE" in r.methods)
    await delete("delete")
    current=b.smart.config
    assert current.revision==saved.revision+1
    assert [(g.id,[(m.model,m.priority) for m in g.members]) for g in current.groups]==[("fast",[("keep/one",0),("keep/two",1)]),("medium",[("keep/one",0)]),("pool",[("keep/two",9)])]
    assert current.groups[0].members[0].capacity==7 and current.groups[0].members[1].weight==3
    try:await b.smart.save(saved)
    except HTTPException as e:assert e.status_code==409
    else:raise AssertionError("Stale revision accepted")
    stale=saved.model_copy(update={"revision":current.revision})
    try:await b.smart.save(stale)
    except HTTPException as e:assert e.status_code==422
    else:raise AssertionError("Deleted destination resurrected")
    # Variant deletion uses the same atomic model save path as Studio.
    p=await b.get("keep");p["variants"].pop("two");await b.save(p)
    assert [(g.id,[m.model for m in g.members]) for g in b.smart.config.groups]==[("fast",["keep/one"]),("medium",["keep/one"])]
    # Simulate persisted stale members from an old release; startup cleanup
    # repairs once, leaves live settings and affinity intact.
    old=b.smart.config.model_copy(update={"groups":[*b.smart.config.groups,Group(id="heavy",members=[Member(model="gone"),Member(model="keep/two")])]})
    async with b.sessions() as session:
        await session.execute(text("UPDATE smart_engine_config SET config=:c WHERE id=1"),{"c":old.model_dump_json()});await session.commit()
    await b.smart.load()
    assert b.smart.config.revision==old.revision+1 and not b.smart.group("heavy")
    fixed=b.smart.config
    await b.smart.load();assert b.smart.config==fixed
    async with b.sessions() as session:
        assert (await session.execute(text("SELECT destination FROM smart_engine_affinity WHERE id='old'"))).scalar_one()=="delete/default"
        assert EngineConfig.model_validate_json((await session.execute(text("SELECT config FROM smart_engine_config WHERE id=1"))).scalar_one())==fixed
    await db.dispose()
 print("PASS deleted profiles and variants removed atomically, draft/offline retained, tier order and custom priority preserved, stale saves rejected, startup cleanup idempotent, affinity preserved")
if __name__=="__main__":asyncio.run(run())
