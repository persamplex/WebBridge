"""Exercise the actual API request loop without browser or external execution."""
import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from fastapi import FastAPI,HTTPException
from webbridge.automation import Bridge,ChatInput
from webbridge.topology import normalize
from webbridge.agent_manager import mode_settings

async def run():
    app=FastAPI()
    async def admin():return True
    b=Bridge(app,None,SimpleNamespace(items={}),admin)
    m=normalize(dict(name="fixture",profile="p",client_id="c",url="https://fixture.test/",version=1,status="ready",elements={}),migrating=True)
    b.get=AsyncMock(return_value=m)
    b.event=AsyncMock()
    bad='{"content":null,"tool_calls":[{"name":"lookup","arguments":{"value":"say "hi""}}]}'
    good=json.dumps({"content":None,"tool_calls":[{"name":"lookup","arguments":{"value":"hello"}}]})
    prompts=[];conversations=[];opened=set()
    responses=iter([bad,'{"content":"Unrelated answer","tool_calls":[]}',good])
    async def rpc(model,command,args=None,**kw):
        if command=="conversation_open":
            key=args["conversation"];conversations.append(key);created=key not in opened;opened.add(key)
            return {"created":created}
        if command=="chat":
            prompts.append(args["prompt"])
            return next(responses)
        raise AssertionError(command)
    b.rpc=rpc
    endpoint=next(r.endpoint for r in app.routes if getattr(r,"path","")=="/v1/chat/completions")
    body={"model":"fixture","messages":[{"role":"user","content":"Find the requested record."}],"tools":[{"type":"function","function":{"name":"lookup","parameters":{"type":"object","properties":{"value":{"type":"string"}},"required":["value"]}}}],"stream":False}
    request=SimpleNamespace(headers={"authorization":"Bearer fixture-only"},cookies={},json=AsyncMock(return_value=body))
    cfg={**mode_settings(),"enabled":True,"compatibility":True,"auto_repair":True,"repair_attempts":1}
    with patch("webbridge.agent_manager.mode_settings",return_value=cfg),patch("webbridge.request_audit.record"):
        try:await endpoint(ChatInput.model_validate(body),request,[])
        except HTTPException as e:assert e.status_code==502,e.detail
        else:raise AssertionError("Invalid response must fail")
        old=next(iter(b.failed_requests.values()))
        assert old["state"]=="response_failed"
        assert len(prompts)==2 and len(conversations)==1
        result=await endpoint(ChatInput.model_validate(body),request,[])
        assert result["choices"][0]["finish_reason"]=="tool_calls"
        assert len(prompts)==3 and conversations[0]==conversations[1]
        assert "rejected_answer" in prompts[2] and "Mandatory response protocol" in prompts[2]
        assert "CURRENT TASK" not in prompts[2]
        assert not b.failed_requests
        # A transport failure may have submitted a prompt; it is NOT replayable.
        async def uncertain(model,command,args=None,**kw):
            if command=="conversation_open":return {"created":False}
            raise HTTPException(504,"Unknown submission outcome")
        b.rpc=uncertain
        body2={**body,"messages":[{"role":"user","content":"Another request"}]}
        request.json=AsyncMock(return_value=body2)
        try:await endpoint(ChatInput.model_validate(body2),request,[])
        except HTTPException as e:assert e.status_code==504
        else:raise AssertionError("Expected transport failure")
        assert next(iter(b.failed_requests.values()))["state"]=="submitted"
        try:await endpoint(ChatInput.model_validate(body2),request,[])
        except HTTPException as e:assert e.status_code==409
        else:raise AssertionError("Uncertain send must remain protected")
    print("PASS: actual API repair continuation; same tab; no original replay; uncertain submission blocked")
if __name__=="__main__":asyncio.run(run())
