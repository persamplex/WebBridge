import asyncio,json
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
from fastapi import FastAPI,HTTPException
from webbridge.automation import Bridge,ChatInput
from webbridge.topology import normalize
from webbridge.agent_manager import mode_settings
from webbridge.context_manager import compact,size
from webbridge import json_bridge as jb

async def run():
 app=FastAPI()
 async def admin():return True
 b=Bridge(app,None,SimpleNamespace(items={"c":SimpleNamespace(extension_version="0.7.60")}),admin)
 m=normalize(dict(name="fixture",profile="p",client_id="c",url="https://fixture.test/",version=1,status="ready",elements={}),migrating=True)
 b.get=AsyncMock(return_value=m);b.event=AsyncMock()
 shell={"name":"shell","parameters":{"type":"object","properties":{"command":{"type":"string"},"workdir":{"type":"string"},"timeout":{"type":"integer"}},"required":["command"],"additionalProperties":False}}
 defs=[{"type":"function","function":shell}]
 code=r"printf '%s\n' 'a b' | grep -E '\s+b$'"
 raw="```wb-tool\n"+jb.dumps({"name":"shell","argument":"command","arguments":{"workdir":"/fixture","timeout":1200}})+"\n"+code+"\n```"
 rows=[{"role":"user","content":"Original goal: inspect service read-only. Keep all subagent evidence."}]
 for i in range(145):
  rows.extend([{"role":"assistant","content":None,"tool_calls":[{"id":"call_old"+str(i),"type":"function","function":{"name":"shell","arguments":jb.dumps({"command":"read fixture "+str(i)})}}]},{"role":"tool","tool_call_id":"call_old"+str(i),"content":"Fixture evidence "+str(i)+"\n"+"Record entry. "*390}])
 rows.append({"role":"user","content":"Inspect current service status without writes."})
 assert size(jb.dumps(rows))>720000
 calls=[];prompts=[];opened=set();count=0;token=None;cp="a"*64;changed=False
 async def rpc(model,command,args=None,**kw):
  nonlocal count,token,cp
  calls.append((command,args.copy()))
  if command=="conversation_open":
   key=args["conversation"];created=key not in opened
   if args.get("reuse_only"):assert not created
   opened.add(key)
   return {"created":created,"checkpoint":cp if not created else None}
  if command=="chat":
   count+=1;prompts.append(args["prompt"])
   if count==1:return {"answer":raw,"checkpoint":cp}
   if count==2:
    assert args["expected_checkpoint"]=="a"*64
    cp="b"*64
    return {"answer":'{"content":"Verified status","tool_calls":[]}',"checkpoint":cp}
   if count==3:
    assert "expected_checkpoint" not in args
    token=args["turn_token"]
    raise HTTPException(504,"Response extraction timed out")
   return {"answer":'{"content":"Independent response","tool_calls":[]}',"checkpoint":None}
  if command=="recover_response":
   assert args["turn_token"]==token and "prompt" not in args
   return {"answer":'{"content":"Recovered existing response","tool_calls":[]}',"checkpoint":None}
  raise AssertionError(command)
 b.rpc=rpc
 endpoint=next(r.endpoint for r in app.routes if getattr(r,"path","")=="/v1/chat/completions")
 cfg={**mode_settings(),"enabled":True,"dynamic_context":True,"context_default_budget":50000,"compatibility":True}
 async def request(messages,caller="fixture"):
  body={"model":"fixture","messages":messages,"tools":defs,"stream":False,"webbridge":{"conversation_id":"mission"}}
  req=SimpleNamespace(headers={"authorization":"Bearer "+caller},cookies={},json=AsyncMock(return_value=body))
  return (await endpoint(ChatInput.model_validate(body),req,[]))["choices"][0]
 with patch("webbridge.agent_manager.mode_settings",return_value=cfg),patch("webbridge.request_audit.record"):
  one=await request(rows);assert one["finish_reason"]=="tool_calls",one
  assert json.loads(one["message"]["tool_calls"][0]["function"]["arguments"])=={"command":code,"workdir":"/fixture","timeout":1200}
  assert size(prompts[-1])<=50000 and "Original goal" in prompts[-1] and "MISSION EVIDENCE INDEX" in prompts[-1]
  assert jb.dumps(shell) in prompts[-1]
  rows.extend([one["message"],{"role":"tool","tool_call_id":one["message"]["tool_calls"][0]["id"],"content":"Verified actual service result"}])
  two=await request(rows);assert two["message"]["content"]=="Verified status"
  assert "VERIFIED CONTINUATION" in prompts[-1] and "Verified actual service result" in prompts[-1]
  assert len(prompts[-1])<len(prompts[0])//2,(len(prompts[-1]),len(prompts[0]))
  rows.extend([two["message"],{"role":"user","content":"Continue checking the final report."}])
  cp="c"*64
  try:await request(rows)
  except HTTPException as e:assert e.status_code==504,e.detail
  else:raise AssertionError("Expected extraction failure")
  assert "VERIFIED CONTINUATION" not in prompts[-1] and "Original goal" in prompts[-1]
  assert next(iter(b.failed_requests.values()))["state"]=="submitted"
  three=await request(rows);assert three["message"]["content"]=="Recovered existing response"
  assert count==3 and calls[-1][0]=="recover_response" and not b.failed_requests
  first_key=calls[0][1]["conversation"]
  await request(rows,"separate-caller")
  assert calls[-2][1]["conversation"]!=first_key and "VERIFIED CONTINUATION" not in prompts[-1]
  assert b.smart.tool_quality("fixture")["accepted_rate"]==1
  # Different subagent transcript must use separate context, even with no native checkpoint.
  independent=[{"role":"user","content":"Independent subagent task; no parent evidence."}]
  body={"model":"fixture","messages":independent,"tools":defs,"stream":False}
  req=SimpleNamespace(headers={"authorization":"Bearer fixture"},cookies={},json=AsyncMock(return_value=body))
  await endpoint(ChatInput.model_validate(body),req,[])
  assert "Original goal" not in prompts[-1]
 print("PASS API 720k+ mission, exact literal shell, compact evidence, verified incremental context, changed document fallback, no-replay recovery, caller/subagent isolation, quality")
 print("Prompt characters",len(prompts[0]),"->",len(prompts[1]),"; original history",size(jb.dumps(rows)))
if __name__=="__main__":asyncio.run(run())
