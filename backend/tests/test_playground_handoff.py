"""Isolated Playground handoff, real routing + SQLite; no external site calls."""
import asyncio,json,tempfile,uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
from fastapi import FastAPI,HTTPException
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.automation import Bridge,PlaygroundHandoff
from webbridge.db import Base
from webbridge.topology import normalize
from webbridge.agent_manager import mode_settings

async def run():
 with tempfile.TemporaryDirectory() as tmp:
    db=create_async_engine("sqlite+aiosqlite:///"+tmp+"/fixture.db")
    async with db.begin() as con:await con.run_sync(Base.metadata.create_all)
    sessions=async_sessionmaker(db,expire_on_commit=False)
    m=normalize(dict(name="nextsite",profile="p",client_id="c",url="https://fixture.test/",version=1,status="ready",elements={}),migrating=True)
    async def admin():return True
    app=FastAPI(); b=Bridge(app,sessions,SimpleNamespace(items={"c":SimpleNamespace(extension_version="0.7.73")}),admin)
    await b.policies.load()
    b.get=AsyncMock(return_value=m);b.models=AsyncMock(return_value=[m]);b.event=AsyncMock()
    b.smart.confirmed_failure=lambda *_:None
    endpoint=next(r.endpoint for r in app.routes if getattr(r,"path","")=="/api/playground/handoff")
    notes=[];calls=[];fail=False
    def req(caller):return SimpleNamespace(headers={},cookies={"wb_session":caller})
    async def rpc(model,command,args=None,**kw):
        calls.append(command)
        if command=="conversation_open":return {"created":True}
        if command=="chat":
            notes.append(args["prompt"])
            if fail:raise HTTPException(504,"Response extraction timed out")
            if kw.get("on_progress"):await kw["on_progress"]({"phase":"waiting","reasoning":"","stop":True,"send_status":"confirmed"})
            if kw.get("on_delta"):await kw["on_delta"]("fixture reply")
            return {"answer":"fixture reply","checkpoint":None}
        if command=="recover_response":return {"answer":"recovered", "checkpoint":None}
        raise AssertionError(command)
    b.rpc=rpc
    async def consume(resp):
        return "".join([x async for x in resp.body_iterator])
    data={"source_model":"oldsite","model":"nextsite","destination_origin":"https://fixture.test","conversation_id":str(uuid.uuid4()),"note":"CHECKED NOTE","prompt":"FRESH REQUEST"}
    built=PlaygroundHandoff(**data).chat()
    assert len(built.messages)==1 and built.messages[0]["role"]=="user" and built.webbridge.history_mode=="append"
    assert built.webbridge.new_chat and not built.webbridge.private_chat
    for extra in ({"private_chat":True},{"messages":[{"role":"user","content":"older"}]},{"note":"x"*1601},{"note":"   "}):
        try:PlaygroundHandoff(**{**data,**extra})
        except ValidationError:pass
        else:raise AssertionError("Unsafe or excessive input accepted")
    try:PlaygroundHandoff(**{**data,"note":"Bearer synthetic-token-not-real"})
    except HTTPException as e:assert e.status_code==422 and "synthetic-token" not in e.detail
    else:raise AssertionError("Recognizable credential accepted")
    with patch("webbridge.agent_manager.mode_settings",return_value={**mode_settings(),"enabled":False,"compatibility":False}),patch("webbridge.request_audit.record"):
        for bad in ("oldsite","virtual/pool"):
            try:await endpoint(PlaygroundHandoff(**{**data,"model":bad}),req("caller-1"))
            except HTTPException as e:assert e.status_code==422
            else:raise AssertionError("Unreviewed route accepted")
        try:await endpoint(PlaygroundHandoff(**{**data,"destination_origin":"https://changed.invalid"}),req("caller-1"))
        except HTTPException as e:assert e.status_code==409 and not calls
        else:raise AssertionError("Changed destination origin not blocked")
        r=await consume(await endpoint(PlaygroundHandoff(**data),req("caller-1")))
        assert "fixture reply" in r,r
        assert calls.count("chat")==1 and "CHECKED NOTE" in notes[0] and "FRESH REQUEST" in notes[0]
        r=await consume(await endpoint(PlaygroundHandoff(**data),req("caller-1")))
        assert "fixture reply" in r and calls.count("chat")==1
        try:await endpoint(PlaygroundHandoff(**{**data,"note":"changed"}),req("caller-1"))
        except HTTPException as e:assert e.status_code==409
        else:raise AssertionError("Changed payload reused the operation")
        r=await consume(await endpoint(PlaygroundHandoff(**{**data,"note":"CALLER TWO"}),req("caller-2")))
        assert "fixture reply" in r and calls.count("chat")==2 and "CALLER TWO" in notes[1] and "CHECKED NOTE" not in notes[1]
        r=await consume(await endpoint(PlaygroundHandoff(**{**data,"conversation_id":str(uuid.uuid4()),"note":"CONVERSATION TWO"}),req("caller-1")))
        assert "fixture reply" in r and calls.count("chat")==3 and "CHECKED NOTE" not in notes[2] and "CONVERSATION TWO" in notes[2]
        fail=True
        unknown=PlaygroundHandoff(**{**data,"conversation_id":str(uuid.uuid4()),"note":"AMBIGUOUS"})
        await consume(await endpoint(unknown,req("caller-1")))
        count=calls.count("chat")
        try:await consume(await endpoint(unknown,req("caller-1")))
        except HTTPException as e:assert e.status_code==409
        assert calls.count("chat")==count,"Uncertain request was sent again"
    await db.dispose()
 print("PASS bounded quoted note, exact destination, idempotency, caller/conversation isolation, and no uncertain replay on real Playground endpoint")

if __name__=="__main__":asyncio.run(run())
