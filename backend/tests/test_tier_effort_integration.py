import asyncio,tempfile
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
from fastapi import FastAPI,HTTPException
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.db import Base
from webbridge.automation import Bridge,ChatInput
from webbridge.smart_engine import EngineConfig,Group,Member
from webbridge.topology import normalize
from webbridge.agent_manager import mode_settings
async def run():
 with tempfile.TemporaryDirectory() as tmp:
    db=create_async_engine("sqlite+aiosqlite:///"+tmp+"/test.db")
    async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
    async def admin():return True
    app=FastAPI()
    b=Bridge(app,async_sessionmaker(db,expire_on_commit=False),SimpleNamespace(items={"c":object()}),admin)
    steps=[{"operation":"click","target":{"selectors":["#mode"],"tag":"button","role":"action"}}]
    confirm=[{"operation":"verify","target":{"selectors":["#mode"],"tag":"button","role":"condition"},"check":"text","fixed_value":"High"}]
    m=normalize(dict(name="site",profile="p",client_id="c",url="https://fixture.test/",version=1,status="draft",elements={},variants={"model":{"status":"ready","validated_version":1,"revision":0,"validated_revision":0,"steps":[],"activation_mode":"default","session":{"strategy":"home","home_url":"https://fixture.test/"},"workflows":{"reasoning_medium":steps,"reasoning_high":steps,"reasoning_high_confirm":confirm}}}),migrating=True)
    b.get=AsyncMock(return_value=m);b.models=AsyncMock(return_value=[m]);b.event=AsyncMock()
    b.smart.config=EngineConfig(routing=True,groups=[Group(id="medium",members=[Member(model="site/model",reasoning_effort="medium")]),Group(id="heavy",members=[Member(model="site/model",reasoning_effort="high")])])
    calls=[]
    async def rpc(model,command,args=None,**kw):
        calls.append((command,args))
        if command=="conversation_open":return {"created":True}
        if command=="workflow":return {"status":"completed"}
        if command=="chat":return "verified"
        raise AssertionError(command)
    b.rpc=rpc
    endpoint=next(r.endpoint for r in app.routes if getattr(r,"path","")=="/api/playground/chat")
    request=SimpleNamespace(headers={},cookies={})
    with patch("webbridge.agent_manager.mode_settings",return_value={**mode_settings(),"enabled":False,"compatibility":False}),patch("webbridge.request_audit.record"):
        for tier,effort in (("medium","medium"),("heavy","high")):
            calls.clear()
            body={"model":tier,"messages":[{"role":"user","content":"Test "+tier}],"stream":False}
            result=await endpoint(ChatInput.model_validate(body),request)
            assert result["model"]==tier
            assert result["choices"][0]["message"]["content"]=="verified"
            assert [c for c,a in calls]==["conversation_open","workflow","chat"],calls
            assert calls[1][1]["action"]=="reasoning_"+effort
            if effort=="high":assert calls[1][1]["reasoning_verify"]==confirm[0]
        calls.clear()
        try:await endpoint(ChatInput.model_validate({**body,"reasoning_effort":"medium"}),request)
        except HTTPException as e:assert e.status_code==503,e.detail
        else:raise AssertionError("Conflicting effort accepted")
        assert not calls
    assert b.smart.public_model(m)["variants"]["model"]["status"]=="ready"
    assert b.smart.public_model(m)["status"]=="draft"
    bad=EngineConfig(routing=True,groups=[Group(id="fast",members=[Member(model="site/model",reasoning_effort="low")])])
    try:await b.smart.save(bad)
    except HTTPException as e:assert e.status_code==422
    else:raise AssertionError("Unrecorded effort accepted")
    await db.dispose()
 print("PASS: actual API routes validated variant under draft profile; medium/high workflow, confirmation, conflicting and unsupported effort")
if __name__=="__main__":asyncio.run(run())
