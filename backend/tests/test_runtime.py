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

def test_browser_studio_ownership_hints_and_ping(tmp_path):
    url=f"sqlite+aiosqlite:///{tmp_path/'studio.db'}"
    async def setup():
        engine=create_async_engine(url)
        async with engine.begin() as conn:await conn.run_sync(Base.metadata.create_all)
        await engine.dispose()
    asyncio.run(setup())
    origin={"origin":"chrome-extension://test"}
    with TestClient(create_app(Settings(url,TOKEN,extension_origins=(origin["origin"],))),base_url="https://testserver") as c:
        admin={"Authorization":"Bearer "+TOKEN}
        one=c.post("/api/clients",headers=admin,json={"name":"One"}).json()
        two=c.post("/api/clients",headers=admin,json={"name":"Two"}).json()
        with c.websocket_connect("wss://testserver/ws/browser",headers=origin) as ws:
            ws.send_json({"type":"auth","key":one["key"]})
            assert ws.receive_json()["type"]=="auth_ok"
            ws.send_json({"type":"ping","nonce":"ping-test"})
            assert ws.receive_json()=={"type":"pong","nonce":"ping-test"}
            def studio(op,data):
                ws.send_json({"type":"studio_request","id":op,"operation":op,"data":data})
                result=ws.receive_json()
                assert result["type"]=="studio_result"
                return result
            m=studio("create",{"name":"new-model","url":"https://example.com/","tab_id":4})["result"]
            locator={"role":"input","tag":"textarea","selectors":["#primary"],"hints":[{"tag":"textarea","selectors":["#alternate"],"phase":"chat"}],"phase":"home"}
            data={"name":m["name"],"version":m["version"],"role":"input","locator":locator}
            saved=studio("element",data)["result"]
            assert saved["elements"]["input"]["hints"][0]["selectors"]==["#alternate"]
            assert saved["version"]==m["version"]+1
            assert "changed" in studio("element",data)["error"]
            exported=c.get("/api/models/new-model/export",headers=admin).json()
            assert exported["elements"]["input"]["hints"][0]["selectors"]==locator["hints"][0]["selectors"]
            assert exported["elements"]["input"]["hints"][0]["phase"]=="chat"
            invalid=studio("session",{"name":m["name"],"version":saved["version"],"session":{"home_url":"https://other.example/","strategy":"home"}})
            assert "Home URL" in invalid["error"]
            configured=studio("session",{"name":m["name"],"version":saved["version"],"session":{"home_url":"https://example.com/","strategy":"home","quiet_seconds":4}})
            assert configured["result"]["session"]["strategy"]=="home"
            assert configured["result"]["elements"]["input"]["phase"]=="home"
        with c.websocket_connect("wss://testserver/ws/browser",headers=origin) as ws2:
            ws2.send_json({"type":"auth","key":two["key"]})
            assert ws2.receive_json()["type"]=="auth_ok"
            ws2.send_json({"type":"studio_request","id":"list","operation":"list","data":{}})
            assert ws2.receive_json()["result"]==[]
            ws2.send_json({"type":"studio_request","id":"bind","operation":"bind","data":{"name":"new-model","tab_id":6}})
            assert "another browser" in ws2.receive_json()["error"]

def test_management_deletion_and_scope_safety(client):
    import json
    from uuid import uuid4
    from webbridge.automation import website_origin
    admin={"Authorization":"Bearer "+TOKEN}
    c=client.post("/api/clients",headers=admin,json={"name":"Deletion test"}).json()
    other=client.post("/api/clients",headers=admin,json={"name":"Other"}).json()
    assert website_origin("https://example.com:443/a")=="https://example.com"
    assert website_origin("https://user@example.com/") is None
    # Studio import is tested through a real websocket elsewhere. Seed via the database
    # in this fixture so deletion tests do not depend on a connected browser.
    assert client.delete("/api/clients/"+other["id"]).status_code==401
    assert client.delete("/api/clients/"+other["id"],headers=admin).status_code==200
    assert client.get("/api/clients",headers=admin).json()[0]["id"]==c["id"]
    key=client.post("/api/keys",headers=admin,json={"name":"Key"}).json()
    assert client.delete("/api/keys/"+key["id"]).status_code==401
    assert client.delete("/api/keys/"+key["id"],headers=admin).status_code==200
    assert client.get("/v1/models",headers={"Authorization":"Bearer "+key["key"]}).status_code==401
    assert client.delete("/api/events",headers=admin).status_code==200

def test_site_group_deletion_revokes_scoped_keys(tmp_path):
    url=f"sqlite+aiosqlite:///{tmp_path/'delete.db'}"
    async def setup():
        engine=create_async_engine(url)
        async with engine.begin() as conn:await conn.run_sync(Base.metadata.create_all)
        await engine.dispose()
    asyncio.run(setup())
    origin={"origin":"chrome-extension://test"}
    with TestClient(create_app(Settings(url,TOKEN,extension_origins=(origin["origin"],))),base_url="https://testserver") as c:
        admin={"Authorization":"Bearer "+TOKEN}
        one=c.post("/api/clients",headers=admin,json={"name":"One"}).json()
        with c.websocket_connect("wss://testserver/ws/browser",headers=origin) as ws:
            ws.send_json({"type":"auth","key":one["key"]});assert ws.receive_json()["type"]=="auth_ok"
            for name,url in [("model-one","https://example.com/"),("model-two","https://example.com/chat"),("keep-model","https://other.example/")]:
                ws.send_json({"type":"studio_request","id":name,"operation":"create","data":{"name":name,"url":url,"tab_id":4}})
                assert ws.receive_json()["result"]["name"]==name
        assert c.delete("/api/clients/"+one["id"],headers=admin).status_code==409
        scoped=c.post("/api/keys",headers=admin,json={"name":"Limited","models":["model-one","keep-model"]}).json()
        allkey=c.post("/api/keys",headers=admin,json={"name":"All"}).json()
        assert c.post("/api/sites/delete",headers=admin,json={"origin":"https://example.com","models":["model-one"]}).status_code==409
        assert c.post("/api/sites/delete",json={"origin":"https://example.com","models":["model-one","model-two"]}).status_code==401
        result=c.post("/api/sites/delete",headers=admin,json={"origin":"https://example.com","models":["model-one","model-two"]})
        assert result.status_code==200,result.text
        assert result.json()["status"]=="deleted"
        assert [x["name"] for x in c.get("/api/models",headers=admin).json()]==["keep-model"]
        assert c.get("/v1/models",headers={"Authorization":"Bearer "+scoped["key"]}).status_code==401
        assert c.get("/v1/models",headers={"Authorization":"Bearer "+allkey["key"]}).status_code==200
        assert c.delete("/api/models/keep-model",headers=admin).status_code==200
        assert c.delete("/api/clients/"+one["id"],headers=admin).status_code==200


def test_profile_recovery_configuration(tmp_path):
    url=f"sqlite+aiosqlite:///{tmp_path/'recovery.db'}"
    async def setup():
        engine=create_async_engine(url)
        async with engine.begin() as conn:await conn.run_sync(Base.metadata.create_all)
        await engine.dispose()
    asyncio.run(setup())
    origin={"origin":"chrome-extension://test"}
    with TestClient(create_app(Settings(url,TOKEN,extension_origins=(origin["origin"],))),base_url="https://testserver") as c:
        admin={"Authorization":"Bearer "+TOKEN}
        one=c.post("/api/clients",headers=admin,json={"name":"One"}).json()
        with c.websocket_connect("wss://testserver/ws/browser",headers=origin) as ws:
            ws.send_json({"type":"auth","key":one["key"]})
            assert ws.receive_json()["type"]=="auth_ok"
            ws.send_json({"type":"studio_request","id":"create","operation":"create","data":{"name":"new-model","url":"https://example.com/","tab_id":4}})
            m=ws.receive_json()["result"]
            policy={"enabled":True,"steps":["clear_site_data","reload"],"no_response_seconds":10}
            assert c.put("/api/models/new-model/recovery",json=policy).status_code==401
            assert c.put("/api/models/new-model/recovery",headers=admin,json={"enabled":True,"steps":["arbitrary"]}).status_code==422
            saved_policy=c.put("/api/models/new-model/recovery",headers=admin,json=policy)
            assert saved_policy.status_code==200,saved_policy.text
            assert saved_policy.json()["recovery"]["steps"]==policy["steps"]
            clone=c.post("/api/models/new-model/profiles",headers=admin,json={"name":"new-profile","client_id":one["id"]})
            assert clone.status_code==201,clone.text
            cloned=clone.json()
            assert cloned["profile"]!=m["profile"] and cloned["elements"]==m["elements"]
            assert cloned["status"]=="draft" and cloned["tab_id"] is None and not cloned["recovery"]["enabled"]
            assert cloned["source_model"]=="new-model"

