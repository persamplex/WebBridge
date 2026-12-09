import asyncio
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import create_async_engine
from webbridge.app import create_app
from webbridge.config import Settings
from webbridge.db import Base

TOKEN="persistent-admin-test-"+"x"*35

@pytest.fixture
def client(tmp_path):
    url=f"sqlite+aiosqlite:///{tmp_path/'runtime.db'}"
    async def setup():
        engine=create_async_engine(url)
        async with engine.begin() as conn:await conn.run_sync(Base.metadata.create_all)
        await engine.dispose()
    asyncio.run(setup())
    with TestClient(create_app(Settings(url,TOKEN)),base_url="https://testserver") as c:
        yield c

def test_login_session_and_csrf(client):
    assert not client.get("/api/auth/session").json()["authenticated"]
    assert client.post("/api/auth/login",json={"password":"bad"}).status_code==401
    r=client.post("/api/auth/login",json={"password":TOKEN})
    assert r.status_code==200 and "HttpOnly" in r.headers["set-cookie"] and "Secure" in r.headers["set-cookie"]
    assert client.get("/api/auth/session").json()["authenticated"]
    assert client.get("/api/clients").status_code==200
    assert client.post("/api/clients",json={"name":"Test"}).status_code==403
    assert client.post("/api/clients",json={"name":"Test"},headers={"Origin":"https://testserver"}).status_code==201
    assert client.post("/api/auth/logout").status_code==200
    assert client.get("/api/clients").status_code==401

def test_api_key_separation_and_revoke(client):
    admin={"Authorization":"Bearer "+TOKEN}
    assert client.get("/v1/models",headers=admin).status_code==401
    r=client.post("/api/keys",headers=admin,json={"name":"App"})
    assert r.status_code==201
    key=r.json()
    auth={"Authorization":"Bearer "+key["key"]}
    assert client.get("/v1/models",headers=auth).json()["data"]==[]
    assert client.get("/api/clients",headers=auth).status_code==401
    assert "key" not in client.get("/api/keys",headers=admin).json()[0]
    assert client.post(f"/api/keys/{key['id']}/revoke",headers=admin).status_code==200
    assert client.get("/v1/models",headers=auth).status_code==401

def test_import_rejects_bad_workflow(client):
    admin={"Authorization":"Bearer "+TOKEN}
    r=client.post("/api/models/import",headers=admin,json={"name":"imported","url":"https://example.com","client_id":"test","elements":{},"workflows":{"bad":[{"operation":"eval","target":{"selectors":["#x"],"tag":"div","role":"action"}}]}})
    assert r.status_code==422
