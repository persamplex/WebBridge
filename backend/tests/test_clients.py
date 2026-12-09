import asyncio
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect
from sqlalchemy.ext.asyncio import create_async_engine
from webbridge.app import create_app
from webbridge.config import Settings
from webbridge.db import Base

TOKEN = "test-admin-token-" + "x" * 32
HEADERS = {"Authorization": "Bearer " + TOKEN}
ORIGIN = {"origin": "chrome-extension://test"}

@pytest.fixture
def client(tmp_path):
    url = f"sqlite+aiosqlite:///{tmp_path / 'test.db'}"
    async def setup():
        engine = create_async_engine(url)
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        await engine.dispose()
    asyncio.run(setup())
    app = create_app(Settings(url, TOKEN, extension_origins=(ORIGIN["origin"],)))
    with TestClient(app, base_url="https://testserver") as c:
        yield c

def create(c):
    response = c.post("/api/clients", json={"name": "Chrome"}, headers=HEADERS)
    assert response.status_code == 201
    return response.json()

def test_auth_and_rotation(client):
    assert client.get("/api/clients").status_code == 401
    first = create(client)
    rows = client.get("/api/clients", headers=HEADERS).json()
    assert "key" not in rows[0] and "key_digest" not in rows[0]
    rotated = client.post(f"/api/clients/{first['id']}/rotate", headers=HEADERS).json()
    assert first["key"] != rotated["key"]
    with client.websocket_connect("wss://testserver/ws/browser", headers=ORIGIN) as ws:
        ws.send_json({"type": "auth", "key": first["key"]})
        with pytest.raises(WebSocketDisconnect) as error:
            ws.receive_json()
        assert error.value.code == 4003
    with client.websocket_connect("wss://testserver/ws/browser", headers=ORIGIN) as ws:
        ws.send_json({"type": "auth", "key": rotated["key"]})
        assert ws.receive_json()["type"] == "auth_ok"
        ws.send_json({"type": "heartbeat", "tab_count": 2})
        assert ws.receive_json()["type"] == "heartbeat_ack"
        row = client.get("/api/clients", headers=HEADERS).json()[0]
        assert row["status"] == "connected" and row["tab_count"] == 2
        assert client.post(f"/api/clients/{first['id']}/revoke", headers=HEADERS).json()["status"] == "revoked"
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()

def test_reject_origin_and_plain_ws(client):
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("wss://testserver/ws/browser", headers={"origin": "https://evil.example"}):
            pass
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("ws://testserver/ws/browser", headers=ORIGIN):
            pass
