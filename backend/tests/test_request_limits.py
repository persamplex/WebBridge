import json
from webbridge.automation import ChatInput
from webbridge.request_limits import RequestLimits,load,save
from webbridge.context_manager import compact,size
from webbridge import json_bridge as jb
import pytest

def test_long_messages_and_settings(tmp_path,monkeypatch):
    monkeypatch.setenv("WEBBRIDGE_REQUEST_LIMITS",str(tmp_path/"limits.json"))
    rows=[{"role":"user","content":"test"}]*102
    assert len(ChatInput(model="test",messages=rows).messages)==102
    assert load().max_messages==1000
    save(RequestLimits(max_messages=2000,auto_compact=False))
    assert load().max_messages==2000 and not load().auto_compact
    with pytest.raises(ValueError):RequestLimits(max_messages=10001)

def test_atomic_tool_history():
    call={"id":"unique","type":"function","function":{"name":"lookup","arguments":"{}"}}
    rows=[{"role":"user","content":"Old task "+str(i)+"x"*1000} for i in range(110)]
    rows += [{"role":"assistant","content":None,"tool_calls":[call]},{"role":"tool","tool_call_id":"unique","content":"result"}]
    original=jb.transcript_prompt(rows)
    packed,stats=compact(rows,None,10000,original)
    assert size(packed)<=10000 and stats["mode"]=="compact"
    assert '"tool_call_id":"unique"' in packed and '"id":"unique"' in packed

def test_api_settings_auth_and_count(tmp_path,monkeypatch):
    from fastapi.testclient import TestClient
    from webbridge.app import create_app
    from webbridge.config import Settings
    from webbridge.db import Base
    from sqlalchemy.ext.asyncio import create_async_engine
    import asyncio
    url="sqlite+aiosqlite:///"+str(tmp_path/"test.db")
    monkeypatch.setenv("WEBBRIDGE_REQUEST_LIMITS",str(tmp_path/"limits.json"))
    async def init():
        e=create_async_engine(url)
        async with e.begin() as conn:await conn.run_sync(Base.metadata.create_all)
        await e.dispose()
    asyncio.run(init())
    token="test-admin-"+"a"*40
    with TestClient(create_app(Settings(url,token)),base_url="https://testserver") as c:
        h={"Authorization":"Bearer "+token}
        assert c.get("/api/settings/request-limits").status_code==401
        assert c.get("/api/settings/request-limits",headers=h).json()["max_messages"]==1000
        cfg=RequestLimits(max_messages=2000).model_dump()
        assert c.put("/api/settings/request-limits",headers=h,json=cfg).status_code==200
        assert c.get("/api/settings/request-limits",headers=h).json()==cfg
        assert c.put("/api/settings/request-limits",headers=h,json={**cfg,"max_messages":1}).status_code==422
        r=c.post("/api/playground/chat",headers=h,json={"model":"nonexistent","messages":[{"role":"user","content":"secret-marker"}]*102})
        assert r.status_code==404,r.text
        r=c.post("/api/playground/chat",headers=h,json={"model":"nonexistent","messages":[{"role":"user","content":"secret-marker"}]*10001})
        assert r.status_code==422 and "secret-marker" not in r.text
