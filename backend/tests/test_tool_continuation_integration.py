import asyncio,json
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
from fastapi import FastAPI,HTTPException
from webbridge.automation import Bridge,ChatInput
from webbridge.topology import normalize
from webbridge.agent_manager import mode_settings
from webbridge import json_bridge as jb

async def run():
 app=FastAPI()
 async def admin():return True
 b=Bridge(app,None,SimpleNamespace(items={}),admin)
 m=normalize(dict(name="fixture",profile="p",client_id="c",url="https://fixture.test/",version=1,status="ready",elements={}),migrating=True)
 b.get=AsyncMock(return_value=m);b.event=AsyncMock()
 code='const r = await search({query:"ssh",limit:20});\nreturn r;'
 raw="wb-tool-execute\n\n`"+code+"`"
 responses=iter([raw,raw[:-1],'{"content":"Unrelated final","tool_calls":[]}',raw,'{"content":"Verified fixture result","tool_calls":[]}'])
 prompts=[];opened=set()
 async def rpc(model,command,args=None,**kw):
  if command=="conversation_open":
   key=args["conversation"];created=key not in opened;opened.add(key);return {"created":created}
  if command=="chat":
   prompts.append(args["prompt"])
   return next(responses)
  raise AssertionError(command)
 b.rpc=rpc
 endpoint=next(r.endpoint for r in app.routes if getattr(r,"path","")=="/v1/chat/completions")
 defs=[{"type":"function","function":{"name":"execute","description":"Run JavaScript in a confined Code Mode runtime. Prefer an explicit return; if omitted, the final top-level expression becomes the result. Use search.","parameters":{"type":"object","properties":{"code":{"type":"string"}},"required":["code"]}}}]
 rows=[{"role":"system","content":"The catalog is partial. Use search(...).\n- search(query: string): {items: Array<{path: string}>}\n## Code Mode tools\n"+"Reference docs.\n"*400},{"role":"user","content":"Inspect server RAM."}]
 cfg={**mode_settings(),"enabled":True,"compatibility":True,"auto_repair":True,"repair_attempts":2,"context_default_budget":12000}
 async def request(messages):
  body={"model":"fixture","messages":messages,"tools":defs,"stream":False}
  req=SimpleNamespace(headers={"authorization":"Bearer fixture-only"},cookies={},json=AsyncMock(return_value=body))
  return (await endpoint(ChatInput.model_validate(body),req,[]))["choices"][0]
 with patch("webbridge.agent_manager.mode_settings",return_value=cfg),patch("webbridge.request_audit.record"):
  first=await request(rows);assert first["finish_reason"]=="tool_calls",first
  assert json.loads(first["message"]["tool_calls"][0]["function"]["arguments"])=={"code":code}
  rows+= [first["message"],{"role":"tool","tool_call_id":first["message"]["tool_calls"][0]["id"],"content":"ReferenceError: Unknown identifier 'text'."}]
  second=await request(rows)
  assert second["finish_reason"]=="tool_calls",second
  assert len(prompts)==4,prompts
  assert "use the documented return value instead of text()" in prompts[1]
  assert "repair_requires_tool_proposal" in prompts[2] or "Return a valid authorized tool proposal" in prompts[2]
  assert "Repair must return a valid tool proposal" in prompts[3]
  rows+=[second["message"],{"role":"tool","tool_call_id":second["message"]["tool_calls"][0]["id"],"content":"Verified fixture result"}]
  final=await request(rows);assert final["finish_reason"]=="stop" and final["message"]["content"]=="Verified fixture result",final
 print("PASS actual API: rendered tool, failed tool-result context, incomplete proposal, unrelated repair rejected, corrected tool, final result")
if __name__=="__main__":asyncio.run(run())
