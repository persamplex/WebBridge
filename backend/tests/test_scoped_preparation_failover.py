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
async def scenario(*, scoped=False, global_enabled=False, stage="activation", alias="medium", conversation_id=None, private=False, stream=False, cross_only=False):
 with tempfile.TemporaryDirectory() as tmp:
    db=create_async_engine("sqlite+aiosqlite:///"+tmp+"/test.db")
    async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
    async def admin():return True
    app=FastAPI()
    x=SimpleNamespace(extension_version="0.7.77")
    b=Bridge(app,async_sessionmaker(db,expire_on_commit=False),SimpleNamespace(items={"aa":x,"bb":x}),admin)
    step={"operation":"click","target":{"selectors":["#variant"],"tag":"button","role":"action"}}
    def model(name,client,steps):
     return normalize(dict(name=name,profile=name,client_id=client,url=f"https://{name}.invalid/",version=1,status="draft",elements={},variants={"model":{"status":"ready","validated_version":1,"revision":0,"validated_revision":0,"steps":steps,"activation_mode":"default","session":{"strategy":"home","home_url":f"https://{name}.invalid/"}}}),migrating=True)
    models={n:model(n,c,ss) for n,c,ss in (("primary","aa",[step]),("backup","bb",[]))}
    b.get=AsyncMock(side_effect=lambda n:models[n]);b.models=AsyncMock(return_value=list(models.values()));b.event=AsyncMock()
    primary=Member(model="primary/model",priority=0)
    backup=Member(model="backup/model",priority=1)
    b.smart.config=EngineConfig(routing=True,failover=global_enabled,groups=[
        Group(id="medium",preparation_failover=scoped,members=[primary] if cross_only else [primary,backup]),
        Group(id="fast",members=[backup] if cross_only else [primary,backup])])
    assert not EngineConfig.model_validate_json('{"groups":[{"id":"medium","members":[{"model":"primary/model"}]}]}').groups[0].preparation_failover
    calls=[]
    async def rpc(model,command,args=None,**kw):
     name=model["name"];calls.append((name,command))
     if command=="conversation_open":return {"created":True}
     if command=="workflow":
      if name=="primary" and stage=="manual":raise HTTPException(409,"manual_control: test hold")
      if name=="primary" and stage=="activation":raise HTTPException(409,"Ambiguous locator")
      return {"status":"completed"}
     if command=="chat":
      if name=="primary" and stage=="not_clicked":
       if kw.get("on_progress"):await kw["on_progress"]({"phase":"sending","reasoning":"","stop":False,"send_status":"not_clicked"})
       raise HTTPException(409,"Synthetic send not clicked")
      if name=="primary" and stage in ("after_send","uncertain"):
       send_status="confirmed" if stage=="after_send" else "uncertain"
       if kw.get("on_progress"):await kw["on_progress"]({"phase":"waiting","reasoning":"","stop":True,"send_status":send_status})
       raise HTTPException(504,"Response extraction timed out")
      return "reply from "+name
     if command=="recover_response":raise HTTPException(409,"No verified response")
     raise AssertionError(command)
    b.rpc=rpc
    endpoint=next(r.endpoint for r in app.routes if getattr(r,"path","")=="/api/playground/chat")
    request=SimpleNamespace(headers={"authorization":"Bearer synthetic"},cookies={})
    body={"model":alias,"messages":[{"role":"user","content":"Synthetic routing fixture"}],"stream":stream,"webbridge":{"conversation_id":conversation_id,"private_chat":private}}
    try:
     with patch("webbridge.agent_manager.mode_settings",return_value={**mode_settings(),"enabled":False,"compatibility":False}),patch("webbridge.request_audit.record"):
      try:
       result=await endpoint(ChatInput.model_validate(body),request)
      except HTTPException as e:result=e
     desired=(global_enabled or scoped and alias=="medium") and stage=="activation" and not conversation_id and not private and not cross_only
     if stream and not isinstance(result,HTTPException):
      frames=[x async for x in result.body_iterator]
      rendered="".join(frames)
      if desired:assert "reply from backup" in rendered and '"error"' not in rendered and rendered.count("data: [DONE]")==1,rendered
      else: assert '"error"' in rendered,rendered
     elif desired:
      assert not isinstance(result,HTTPException),getattr(result,"detail",None)
      assert result["choices"][0]["message"]["content"]=="reply from backup"
     else:assert isinstance(result,HTTPException)
     if desired:assert ("primary","chat") not in calls and calls.count(("backup","chat"))==1
     else:assert not any(n=="backup" for n,_ in calls)
     if stage in ("after_send","uncertain","not_clicked"):assert calls.count(("primary","chat"))==1
     if stage=="manual":assert not any(c=="chat" for _,c in calls)
     print("PASS", scoped, global_enabled, stage, alias, bool(conversation_id), private, stream, cross_only, calls,flush=True)
    finally:await db.dispose()

async def main():
 for kwargs in (
    {}, dict(scoped=True), dict(global_enabled=True), dict(scoped=True,stream=True),
    dict(scoped=True,alias="fast"),dict(scoped=True,cross_only=True),
    dict(scoped=True,stage="after_send"),dict(scoped=True,stage="uncertain"),
    dict(scoped=True,stage="not_clicked"),dict(scoped=True,stage="manual"),
    dict(scoped=True,private=True),dict(scoped=True,conversation_id="existing-fixture"),
 ):
    await scenario(**kwargs)

if __name__=="__main__":asyncio.run(main())
