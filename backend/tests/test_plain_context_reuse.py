"""Actual API and SQLite context storage; isolated browser RPC fixture."""
import asyncio,tempfile
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.db import Base
from webbridge.automation import Bridge,ChatInput
from webbridge.topology import normalize
from webbridge.agent_manager import mode_settings
async def run():
 with tempfile.TemporaryDirectory() as tmp:
    db=create_async_engine("sqlite+aiosqlite:///"+tmp+"/fixture.db")
    async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
    sessions=async_sessionmaker(db,expire_on_commit=False)
    m=normalize(dict(name="fixture",profile="p",client_id="c",url="https://fixture.test/",version=1,status="ready",elements={}),migrating=True)
    async def admin():return True
    opened=set();calls=[];prompts=[];checkpoint="a"*64
    async def rpc(model,command,args=None,**kw):
        calls.append((command,args.copy()))
        if command=="conversation_open":
            created=args["conversation"] not in opened;opened.add(args["conversation"])
            return {"created":created,"checkpoint":None if created else checkpoint}
        assert command=="chat"
        prompts.append(args["prompt"])
        return {"answer":"Fixture answer "+str(len(prompts)),"checkpoint":checkpoint}
    async def bridge():
        app=FastAPI();b=Bridge(app,sessions,SimpleNamespace(items={"c":SimpleNamespace(extension_version="0.7.69")}),admin)
        b.get=AsyncMock(return_value=m);b.models=AsyncMock(return_value=[m]);b.event=AsyncMock();b.rpc=rpc
        await b.execution_journal.load()
        return next(r.endpoint for r in app.routes if getattr(r,"path","")=="/v1/chat/completions")
    async def run_request(endpoint,rows,key,caller="fixture",**opts):
        body={"model":"fixture","messages":rows,"stream":False,"webbridge":{"conversation_id":"plain","json_bridge":False,**opts}}
        req=SimpleNamespace(headers={"authorization":"Bearer "+caller,"idempotency-key":key},cookies={},json=AsyncMock(return_value=body))
        return (await endpoint(ChatInput.model_validate(body),req,[]))["choices"][0]["message"]
    cfg={**mode_settings(),"enabled":False,"compatibility":False}
    rows=[{"role":"system","content":"Keep the answer concise."},{"role":"user","content":"Historical detail: "+"fixture data "*1200}]
    with patch("webbridge.agent_manager.mode_settings",return_value=cfg),patch("webbridge.request_audit.record"):
        ep=await bridge()
        first=await run_request(ep,rows,"one")
        baseline=len(prompts[-1])
        assert "Historical detail:" in prompts[-1]
        rows.extend([first,{"role":"user","content":"Continue the verified task."}])
        ep=await bridge() # restart with durable context record
        second=await run_request(ep,rows,"two")
        delta=len(prompts[-1])
        assert calls[-1][1]["expected_checkpoint"]=="a"*64
        assert "VERIFIED CONTINUATION" in prompts[-1] and "Keep the answer concise." in prompts[-1] and "Continue the verified task." in prompts[-1] and "Historical detail:" not in prompts[-1]
        assert delta<baseline/2,(delta,baseline)
        rows.extend([second,{"role":"user","content":"Now continue after reload."}])
        checkpoint="b"*64
        await run_request(ep,rows,"three")
        assert "expected_checkpoint" not in calls[-1][1] and "Historical detail:" in prompts[-1] and "VERIFIED CONTINUATION" not in prompts[-1]
        await run_request(ep,rows,"four",caller="other")
        assert "Historical detail:" in prompts[-1] and "expected_checkpoint" not in calls[-1][1]
    await db.dispose()
 print("PASS plain context checkpoint survives restart, changed checkpoint and caller force full transcript:",baseline,"->",delta,"characters")
if __name__=="__main__":asyncio.run(run())
