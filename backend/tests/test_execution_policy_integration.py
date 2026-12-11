"""Policy persistence, exact destination budget, and legacy TTL compatibility."""
import asyncio,tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
from fastapi import FastAPI,HTTPException
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from sqlalchemy import text
from webbridge.db import Base,BrowserClient
from webbridge.policies import PolicyStore,PolicyUpdate,resolve_execution,validate_patch
from webbridge.automation import Bridge,ChatInput
from webbridge.topology import normalize,identities
from webbridge.agent_manager import mode_settings
from webbridge.context_manager import size

async def run():
 with tempfile.TemporaryDirectory() as tmp:
    db=create_async_engine("sqlite+aiosqlite:///"+tmp+"/test.db")
    async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
    sessions=async_sessionmaker(db,expire_on_commit=False)
    async with sessions() as session:
        session.add(BrowserClient(id="device",name="fixture",key_digest="fixture-only",tab_ttl_seconds=300))
        await session.commit()
    async def admin():return True
    app=FastAPI()
    b=Bridge(app,sessions,SimpleNamespace(items={}),admin)
    profile=normalize(dict(name="site",profile="p",client_id="device",url="https://fixture.test/",version=1,status="ready",elements={},variants={
      "light":{"status":"ready","validated_version":1,"revision":0,"validated_revision":0,"activation_mode":"default","steps":[]},
      "strong":{"status":"ready","validated_version":1,"revision":0,"validated_revision":0,"activation_mode":"default","steps":[]}}),migrating=True)
    b.get=AsyncMock(return_value=profile);b.models=AsyncMock(return_value=[profile]);b.event=AsyncMock()
    settings={**mode_settings(),"enabled":True,"dynamic_context":True,"context_default_budget":0,"context_budgets":{"site":12000,"site/strong":150000},"compatibility":False}
    async def save(scope,key,patch):
        await b.policies.save(scope,key,PolicyUpdate(revision=b.policies.revision,overrides=patch))
    with patch("webbridge.agent_manager.mode_settings",return_value=settings),patch("webbridge.request_audit.record"):
      await b.policies.load()
      assert b.policies.records["device:device"]["idle_tabs"]["ttl_seconds"]==300
      async with sessions() as session:
        assert (await session.execute(text("select tab_ttl_seconds from browser_clients where id='device'"))).scalar_one()==0
      assert resolve_execution(b.policies.records,profile,"strong")[0]["context_budget_chars"]==150000
      await save("global","global",{"execution":{"context_budget_chars":50000}})
      mid=identities(profile,"strong")["model_id"]
      await save("model",mid,{"execution":{"context_budget_chars":200000,"reuse_page_context":False,"auto_repair":False}})
      assert resolve_execution(b.policies.records,profile,"light")[0]["context_budget_chars"]==50000
      assert resolve_execution(b.policies.records,profile,"strong")[0]["context_budget_chars"]==200000
      assert b.policies.effective(profile,"light")["effective"]["idle_tabs"]["ttl_seconds"]==300
      endpoint=next(r.endpoint for r in app.routes if getattr(r,"path","")=="/api/policies/{scope}/{key}" and "GET" in r.methods)
      info=await endpoint("model",mid)
      assert info["effective"]["execution"]["context_budget_chars"]==200000
      assert info["execution_inherited"]["context_budget_chars"]==50000
      assert info["sources"]["execution"]["context_budget_chars"]=="model"
      assert info["execution_inherited_sources"]["context_budget_chars"]=="global"
      payload=[{"role":"user","content":"Original task"}]
      for i in range(110):
        payload.extend([{"role":"assistant","content":f"Evidence {i}: "+"example text "*85},{"role":"user","content":"Continue"}])
      payload.append({"role":"user","content":"Give final report."})
      prompts=[]
      async def rpc(model,command,args=None,**kw):
        if command=="conversation_open":return {"created":True}
        if command=="chat":prompts.append(args["prompt"]);return "verified"
        raise AssertionError(command)
      b.rpc=rpc
      complete=next(r.endpoint for r in app.routes if getattr(r,"path","")=="/api/playground/chat")
      for model in ["site/light","site/strong"]:
        req=SimpleNamespace(headers={},cookies={})
        response=await complete(ChatInput.model_validate({"model":model,"messages":payload,"stream":False}),req)
        assert response["choices"][0]["message"]["content"]=="verified"
      assert size(prompts[0])<=50000 and 100000<size(prompts[1])<=200000,(size(prompts[0]),size(prompts[1]))
      print("Actual API compiled prompt lengths:",size(prompts[0]),size(prompts[1]))
      await save("model",mid,{})
      restored=PolicyStore(b);await restored.load()
      assert resolve_execution(restored.records,profile,"strong")[0]["context_budget_chars"]==50000
      assert restored.effective(profile,"strong")["effective"]["idle_tabs"]["ttl_seconds"]==300
      for value in [True,1,200001,-1,1.5,None]:
        try:validate_patch("model",{"execution":{"context_budget_chars":value}})
        except ValueError:pass
        else:raise AssertionError(value)
      await save("device","device",{})
      restored=PolicyStore(b);await restored.load()
      assert restored.effective(profile,"strong")["effective"]["idle_tabs"]["ttl_seconds"]==0
    # Cleanup runs against persistent topology, retaining inactive variants,
    # offline devices, global/parent policies and unrelated records.
    from uuid import uuid4
    from webbridge.db import WebModel
    profile["client_id"]="device"
    orphan="model:"+str(uuid4())
    valid="model:"+identities(profile,"strong")["model_id"]
    async with sessions() as session:
        session.add(WebModel(name=profile["name"],config=__import__("json").dumps(profile)))
        await session.commit()
    store=PolicyStore(b);await store.load()
    store.records.update({orphan:{"execution":{"context_budget_chars":30000}},valid:{"execution":{"context_budget_chars":60000}}})
    async with sessions() as session:
        await session.execute(text("UPDATE policy_settings SET config=:config WHERE id=1"),{"config":__import__("json").dumps(store.records)})
        await session.commit()
    assert await store.prune_orphans()==[orphan]
    assert valid in store.records and "global:global" in store.records
    await db.dispose()
 print("PASS per-model settings: strict bounds, real API budgets, inheritance, reset, persistence, legacy TTL migration")
if __name__=="__main__":asyncio.run(run())
