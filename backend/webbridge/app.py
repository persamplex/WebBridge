from copy import deepcopy
import asyncio
import logging
from contextlib import asynccontextmanager
from uuid import uuid4

from fastapi import Request, FastAPI, Depends, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import http_exception_handler, request_validation_exception_handler
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker

from .config import Settings
from .connections import Connection, ConnectionRegistry
from .db import BrowserClient, utcnow
from .protocol import AuthMessage, Heartbeat
from .security import digest_key, matches, new_client_key

log = logging.getLogger("webbridge")

class ClientCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)

class IdlePageSettings(BaseModel):
    enabled: bool

class ClientSettings(BaseModel):
    tab_ttl_seconds: int = Field(default=0,ge=0,le=86400)

def create_app(settings: Settings | None = None):
    settings = settings or Settings.from_env()
    if len(settings.admin_token) < 32:
        raise RuntimeError("Administrator token is too short")
    engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    registry = ConnectionRegistry()
    auth_lock = asyncio.Lock()

    @asynccontextmanager
    async def lifespan(app):
        await bridge.policies.load()
        removed=await bridge.policies.prune_orphans()
        if removed:await bridge.event("policy.orphans_pruned",detail="count="+str(len(removed)))
        await bridge.smart.load()
        await bridge.execution_journal.load()
        await bridge.execution_journal.prune()
        # A process restart cannot resume a website submission. Clear stale validation locks.
        for model in await bridge.models():
            if model.get("status")=="validating":
                model["status"]="error";model.pop("validation_stage",None)
                model.setdefault("validation",[]).append({"expected":"Interrupted","passed":False,"error":"Server restarted. Check the website before running validation again."})
                await bridge.save(model)
        monitor=asyncio.create_task(bridge.smart.monitor(drain))
        async def journal_maintenance():
            while True:
                await asyncio.sleep(3600)
                try:await bridge.execution_journal.prune()
                except Exception:
                    import logging
                    logging.getLogger("webbridge").exception("Execution journal maintenance failed")
        maintenance=asyncio.create_task(journal_maintenance())
        try:yield
        finally:
            monitor.cancel();maintenance.cancel()
            await asyncio.gather(monitor,maintenance,return_exceptions=True)
            for client_id in list(registry.items):
                await registry.close(client_id, 1001)
            await engine.dispose()

    app = FastAPI(title="WebBridge", version="0.1.0", lifespan=lifespan)
    from .maintenance import Drain, DrainMiddleware
    drain=Drain()
    app.add_middleware(DrainMiddleware,gate=drain)

    # Derive the available extension version from the actual distributed ZIP.
    from pathlib import Path as ReleasePath
    import os as release_os, zipfile, json as release_json
    try:
        with zipfile.ZipFile(ReleasePath(release_os.environ.get("WEBBRIDGE_STATIC_ROOT","/app/static"))/"downloads/webbridge-extension.zip") as release:
            extension_version=release_json.loads(release.read("manifest.json"))["version"]
    except (OSError,ValueError,KeyError,zipfile.BadZipFile):
        extension_version=None


    @app.exception_handler(StarletteHTTPException)
    async def api_error(request:Request,exc:StarletteHTTPException):
        if not request.url.path.startswith("/v1/"):
            return await http_exception_handler(request,exc)
        message=str(exc.detail)
        code="model_not_validated" if "not ready. Open WebBridge Model Studio" in message else "invalid_model_response" if message.startswith("Structured response") else {401:"invalid_api_key",403:"access_denied",404:"model_not_found",429:"rate_limit_exceeded",422:"invalid_request",409:"browser_error",503:"browser_offline",504:"timeout"}.get(exc.status_code,"server_error")
        if message.startswith("Definite website error ["):code=message.split("[",1)[1].split("]",1)[0]
        elif message.startswith("No healthy route available"):code="no_healthy_route"
        return JSONResponse(status_code=exc.status_code,headers=exc.headers,content={"error":{"message":message,"type":"invalid_request_error" if exc.status_code<500 else "server_error","param":None,"code":code},"detail":message})

    @app.exception_handler(RequestValidationError)
    async def invalid_api_request(request:Request,exc:RequestValidationError):
        if not request.url.path.startswith("/v1/"):
            return JSONResponse(status_code=422,content={"detail":[{"type":e["type"],"loc":e["loc"],"msg":e["msg"]} for e in exc.errors()]})
        first=exc.errors()[0];param=".".join(str(x) for x in first.get("loc",()) if x!="body")
        return JSONResponse(status_code=400,content={"error":{"message":first["msg"],"type":"invalid_request_error","param":param or None,"code":"invalid_request"}})

    from .auth import AdminAuth
    auth = AdminAuth(app, settings)
    admin = auth.require
    from .request_limits import RequestLimits,load as load_request_limits,save as save_request_limits
    @app.get("/api/settings/request-limits",dependencies=[Depends(admin)])
    async def get_request_limits():return load_request_limits()
    @app.put("/api/settings/request-limits",dependencies=[Depends(admin)])
    async def put_request_limits(payload:RequestLimits):return save_request_limits(payload)


    def view(client):
        live = registry.items.get(client.id)
        return {
            "id": client.id, "name": client.name,
            "status": "revoked" if client.revoked else ("connected" if live else "offline"),
            "created_at": client.created_at, "last_connected_at": client.last_connected_at,
            "last_heartbeat": live.last_heartbeat if live else None,
            "browser_version": live.browser_version if live else None,
            "extension_version": live.extension_version if live else None,
            "tab_count": live.tab_count if live else 0,
            "tab_ttl_seconds":bridge.policies.records.get("device:"+client.id,{}).get("idle_tabs",{}).get("ttl_seconds",bridge.policies.records.get("global:global",{}).get("idle_tabs",{}).get("ttl_seconds",0)),
        }

    @app.get("/health")
    async def health():
        async with sessions() as db:
            from sqlalchemy import text
            await db.execute(text("SELECT 1"))
        return {"status": "online"}

    @app.get("/api/clients", dependencies=[Depends(admin)])
    async def list_clients():
        async with sessions() as db:
            rows = await db.scalars(select(BrowserClient).order_by(BrowserClient.created_at))
            return [view(row) for row in rows]

    @app.post("/api/clients", status_code=201, dependencies=[Depends(admin)])
    async def create_client(payload: ClientCreate):
        name = payload.name.strip()
        if not name:
            raise HTTPException(422, "Client name cannot be blank")
        key = new_client_key()
        client = BrowserClient(id=str(uuid4()), name=name, key_digest=digest_key(key), revoked=False)
        async with sessions() as db:
            db.add(client)
            await db.commit()
        return {**view(client), "key": key}

    @app.put("/api/clients/{client_id}/settings", dependencies=[Depends(admin)])
    async def client_settings(client_id:str,payload:ClientSettings):
        from .policies import PolicyUpdate
        async with sessions() as db:
            client=await db.get(BrowserClient,client_id)
            if not client:raise HTTPException(404,"Client not found")
            store=bridge.policies
            overrides=deepcopy(store.records.get("device:"+client_id,{}))
            overrides["idle_tabs"]={"ttl_seconds":payload.tab_ttl_seconds}
            await store.save("device",client_id,PolicyUpdate(revision=store.revision,overrides=overrides))
            return {**view(client),"tab_ttl_seconds":payload.tab_ttl_seconds}

    @app.post("/api/clients/{client_id}/rotate", dependencies=[Depends(admin)])
    async def rotate(client_id: str):
        async with auth_lock, sessions() as db:
            client = await db.get(BrowserClient, client_id)
            if not client:
                raise HTTPException(404, "Client not found")
            key = new_client_key()
            client.key_digest = digest_key(key)
            client.revoked = False
            await db.commit()
            await registry.close(client_id)
            return {**view(client), "key": key}

    @app.post("/api/clients/{client_id}/revoke", dependencies=[Depends(admin)])
    async def revoke(client_id: str):
        async with auth_lock, sessions() as db:
            client = await db.get(BrowserClient, client_id)
            if not client:
                raise HTTPException(404, "Client not found")
            client.revoked = True
            await db.commit()
            await registry.close(client_id)
            return view(client)

    @app.delete("/api/clients/{client_id}",dependencies=[Depends(admin)])
    async def delete_client(client_id:str):
        async with auth_lock, sessions() as db:
            client=await db.get(BrowserClient,client_id)
            if not client:raise HTTPException(404,"Client not found")
            if any(m["client_id"]==client_id for m in await bridge.models()):
                raise HTTPException(409,"Client still has models. Delete or move them first.")
            client.revoked=True
            await db.commit()
            await registry.close(client_id)
            # Check again after closing the authenticated connection.
            if any(m["client_id"]==client_id for m in await bridge.models()):
                raise HTTPException(409,"Client still has models. Delete or move them first.")
            await db.delete(client)
            await db.commit()
        return {"status":"deleted"}

    from .automation import Bridge
    bridge = Bridge(app, sessions, registry, admin)
    from .studio import Studio
    studio=Studio(bridge)
    import os, json
    from pathlib import Path
    from urllib.parse import urlsplit
    idle_path=Path(os.environ.get("WEBBRIDGE_IDLE_CONFIG","/data/idle-page.json"))
    def idle_enabled():
        try:return json.loads(idle_path.read_text()).get("enabled") is True
        except (OSError,ValueError,AttributeError):return False
    async def idle_config(client_id):
        enabled=idle_enabled() and not drain.draining
        from .idle import idle_targets
        targets=idle_targets(await bridge.models(),client_id,eligible=lambda m:not bridge.smart.confirmed_failure(m)) if enabled else []
        cfg=bridge.smart.config
        if enabled and cfg.adaptive_idle:
            live=registry.items.get(client_id)
            budget=min(cfg.idle_target_limit,cfg.browser_tab_limit) if cfg.resource_manager else cfg.idle_target_limit
            # Rank real demand using measured execution samples, preserve one target per origin.
            model_names={m["profile"]:m["name"] for m in await bridge.models()}
            clock=asyncio.get_running_loop().time()
            def demand(t):
                name=model_names.get(t["profile"],"")
                return sum(1 for model,events in bridge.smart.demand.items() if model==name or model.startswith(name+"/") for ts in events if clock-ts<900)
            targets=sorted(targets,key=lambda t:(-demand(t),t["profile"]))
            chosen=[]; origins=set()
            for target in targets:
                origin=urlsplit(target["url"]).netloc
                if origin not in origins and len(chosen)<budget:chosen.append(target);origins.add(origin)
            targets=chosen
        from .topology import identities
        from .policies import resolve
        records=bridge.policies.records
        device_ttl=records.get("device:"+client_id,{}).get("idle_tabs",{}).get("ttl_seconds",records.get("global:global",{}).get("idle_tabs",{}).get("ttl_seconds",0))
        ttl_profiles={};ttl_models={}
        for model in await bridge.models():
            if model["client_id"]!=client_id:continue
            ids=identities(model)
            ttl_profiles[ids["profile_id"]]=resolve(records,model,until="profile")["effective"]["idle_tabs"]["ttl_seconds"]
            for variant in [None,*model.get("variants",{})]:
                ttl_models[identities(model,variant)["model_id"]]=resolve(records,model,variant)["effective"]["idle_tabs"]["ttl_seconds"]
        return {"tab_ttl_seconds":device_ttl,"ttl_policy":{"device":device_ttl,"profiles":ttl_profiles,"models":ttl_models},"idle_page":enabled,"idle_targets":targets,"smart_tab_limit":cfg.browser_tab_limit if cfg.resource_manager else 0}
    async def broadcast_idle():
        for client_id,connection in list(registry.items.items()):
            try:await connection.socket.send_json({"type":"idle_settings",**await idle_config(client_id)})
            except (RuntimeError,OSError):pass
    bridge.smart.on_config_change=broadcast_idle
    bridge.policies.on_change=broadcast_idle
    @app.get("/api/settings/idle-page",dependencies=[Depends(admin)])
    async def get_idle_page():
        return {"enabled":idle_enabled()}
    @app.put("/api/settings/idle-page",dependencies=[Depends(admin)])
    async def set_idle_page(payload:IdlePageSettings):
        async with auth_lock:
            tmp=idle_path.with_suffix(".tmp")
            tmp.write_text(json.dumps({"enabled":payload.enabled}))
            os.replace(tmp,idle_path)
        await broadcast_idle()
        return {"enabled":payload.enabled}


    @app.get("/api/maintenance/status",dependencies=[Depends(admin)])
    async def maintenance_status():
        return drain.status(bridge,studio)

    @app.post("/api/maintenance/drain",dependencies=[Depends(admin)])
    async def maintenance_drain():
        drain.begin()
        await broadcast_idle()
        await bridge.event("maintenance.drain_started",detail="New operations paused; existing requests continue")
        return drain.status(bridge,studio)

    @app.post("/api/maintenance/resume",dependencies=[Depends(admin)])
    async def maintenance_resume():
        drain.cancel()
        await broadcast_idle()
        await bridge.event("maintenance.resumed",detail="New operations accepted")
        return drain.status(bridge,studio)


    @app.websocket("/ws/browser")
    async def browser_socket(ws: WebSocket):
        local = settings.allow_local_ws and ws.client and ws.client.host in {"127.0.0.1", "::1"}
        origin = ws.headers.get("origin", "")
        origin_ok = origin in settings.extension_origins or (
            local and origin.startswith("chrome-extension://")
        )
        if (ws.url.scheme != "wss" and not local) or not origin_ok:
            await ws.close(code=1008)
            return
        await ws.accept()
        client_id = None
        connection = None
        try:
            auth = AuthMessage.model_validate(await asyncio.wait_for(ws.receive_json(), 10))
            async with auth_lock, sessions() as db:
                client = await db.scalar(select(BrowserClient).where(
                    BrowserClient.key_digest == digest_key(auth.key), BrowserClient.revoked.is_(False)
                ))
                if not client:
                    await ws.close(code=4003)
                    return
                client_id = client.id
                replaced=client_id in registry.items
                await registry.close(client_id, 4001)
                client.last_connected_at = utcnow()
                await db.commit()
                connection = Connection(ws, auth.browser_version, auth.extension_version)
                registry.items[client_id] = connection
                await ws.send_json({"type": "auth_ok", "client_id": client_id, "client_name": client.name, "heartbeat_interval": 15,"tab_ttl_seconds":client.tab_ttl_seconds,"extension_version":extension_version,**await idle_config(client_id)})
            log.info("browser_connected client_id=%s", client_id)
            idle_event_times=[]
            diagnostic_times=[]
            last_wire=asyncio.get_running_loop().time()
            last_kind="auth"
            last_heartbeat_log=0.0
            disconnect_reason="handler_exit"
            await bridge.event("browser.connected",detail=f"browser={client_id[:8]} · extension={str(auth.extension_version)[:40]} · replaced={replaced}")
            while True:
                raw = await asyncio.wait_for(ws.receive_json(), 45)
                last_wire=asyncio.get_running_loop().time()
                last_kind=str(raw.get("type","unknown"))[:40] if isinstance(raw,dict) else "invalid"
                if isinstance(raw,dict) and raw.get("type")=="connection_diagnostics":
                    diagnostic_times=[t for t in diagnostic_times if last_wire-t<60]
                    entries=raw.get("entries")
                    if isinstance(entries,list):
                        for entry in entries[:30]:
                            if len(diagnostic_times)>=60:break
                            if not isinstance(entry,dict) or entry.get("event") not in {"connect","open","auth","close","error","ping_timeout","heartbeat","heartbeat_ack","heartbeat_error","reconnect","local_stop","ownership_error"}:continue
                            clean={k:v for k,v in entry.items() if k in {"event","at","code","clean","reason","attempt","delay_ms","rtt_ms","gap_ms","jobs","tabs","pong_age_ms","ack_age_ms","version"} and type(v) in (str,int,float,bool)}
                            clean={k:(v[:100] if isinstance(v,str) else v) for k,v in clean.items()}
                            diagnostic_times.append(last_wire)
                            await bridge.event("browser.client_diagnostic",detail=f"browser={client_id[:8]} · "+__import__("json").dumps(clean,ensure_ascii=False))
                    continue
                if isinstance(raw,dict) and raw.get("type") in {"rpc_result","rpc_delta","rpc_error","rpc_progress","rpc_observation","rpc_recovery_result"}:
                    bridge.receive(client_id, connection, raw)
                    continue
                if isinstance(raw,dict) and raw.get("type")=="studio_request":
                    if drain.draining and raw.get("operation") not in {"list","get","validate_finish","validate_abort"}:
                        await ws.send_json({"type":"studio_result","id":raw.get("id"),"error":"WebBridge maintenance: new Studio operations paused. Retry shortly."})
                    else:
                        studio.schedule(client_id,connection,raw)
                    continue
                if isinstance(raw,dict) and raw.get("type")=="ping":
                    nonce=raw.get("nonce")
                    if isinstance(nonce,str) and len(nonce)<=80:
                        await ws.send_json({"type":"pong","nonce":nonce})
                    continue
                if isinstance(raw,dict) and raw.get("type")=="ttl_status":
                    reason=raw.get("reason")
                    if reason=="binding_reconciled":
                        await bridge.event("conversation.ttl_reconciled",detail=f"browser={client_id[:8]} · stale metadata removed")
                    elif reason in {"active","audible","pinned","loading","studio","busy","idle_owned","lease","binding_changed","origin_changed","close_failed"}:
                        now_event=asyncio.get_running_loop().time()
                        idle_event_times=[t for t in idle_event_times if now_event-t<60]
                        if len(idle_event_times)<40:
                            idle_event_times.append(now_event)
                            await bridge.event("conversation.ttl_deferred",detail=f"browser={client_id[:8]} · reason={reason}")
                    continue
                if isinstance(raw,dict) and raw.get("type")=="tab_expired":
                    await bridge.event("conversation.expired",detail="Idle managed tab closed by browser "+client_id[:8])
                    continue
                if isinstance(raw,dict) and raw.get("type")=="idle_status":
                    stage=raw.get("stage"); reason=raw.get("reason"); profile=raw.get("profile")
                    stages={"creating","loading","preparing","ready","allocated","replacing","waiting","disabled","failed","miss"}
                    reasons={"","restored","maintenance_error","permission_busy_or_backoff","no_eligible_target","loading","composer_not_ready","home_url_mismatch","tab_ineligible","agent_unavailable","create_or_storage_error","no_spare","preparing","ineligible_target","identity_or_age","input_missing","input_disabled","generation_active","existing_response","not_home","draft_present","private_active","spare_retained_or_cooldown"}
                    now_event=asyncio.get_running_loop().time()
                    idle_event_times=[t for t in idle_event_times if now_event-t<60]
                    if len(idle_event_times)<40 and isinstance(stage,str) and stage in stages and isinstance(reason,str) and reason in reasons:
                        idle_event_times.append(now_event)
                        model=next((m["name"] for m in await bridge.models() if m.get("client_id")==client_id and m.get("profile")==profile),None)
                        await bridge.event("idle."+stage,model,detail=f"browser={client_id[:8]} · reason={reason or 'ok'}")
                    continue
                msg = Heartbeat.model_validate(raw)
                connection.last_heartbeat = utcnow()
                connection.tab_count = msg.tab_count
                if last_wire-last_heartbeat_log>=60:
                    last_heartbeat_log=last_wire
                    await bridge.event("browser.heartbeat",detail=f"browser={client_id[:8]} · tabs={msg.tab_count}")
                async with sessions() as db:
                    current=await db.get(BrowserClient,client_id)
                    ttl=current.tab_ttl_seconds if current else 0
                await ws.send_json({"type": "heartbeat_ack","tab_ttl_seconds":ttl,"extension_version":extension_version,**await idle_config(client_id)})
        except WebSocketDisconnect as exc:
            disconnect_reason=f"peer_close code={exc.code}"
        except (ValidationError, ValueError, asyncio.TimeoutError) as exc:
            disconnect_reason="receive_timeout" if isinstance(exc,asyncio.TimeoutError) else "invalid_message"
            try:
                await ws.close(code=1008)
            except (RuntimeError, OSError):
                pass
        finally:
            if client_id and connection:
                registry.forget(client_id, connection)
                log.info("browser_disconnected client_id=%s", client_id)
                now=asyncio.get_running_loop().time()
                await bridge.event("browser.disconnected",detail=f"browser={client_id[:8]} · {locals().get('disconnect_reason','auth_failure')} · last_message={locals().get('last_kind','auth')} · silence_ms={round((now-locals().get('last_wire',now))*1000)} · heartbeat_age_ms={round((utcnow()-connection.last_heartbeat).total_seconds()*1000)}")

    from pathlib import Path
    from fastapi.staticfiles import StaticFiles
    from fastapi.responses import FileResponse
    import os
    static_root = Path(os.environ.get("WEBBRIDGE_STATIC_ROOT", "/app/static"))
    if static_root.is_dir():
        @app.get("/downloads/webbridge-extension.zip", include_in_schema=False)
        async def download_extension():
            return FileResponse(static_root / "downloads/webbridge-extension.zip", media_type="application/zip", filename="webbridge-extension.zip")
        class DashboardStatic(StaticFiles):
            async def get_response(self,path,scope):
                response=await super().get_response(path,scope)
                if path in ("",".","index.html") or response.headers.get("content-type","").startswith("text/html"):
                    response.headers["Cache-Control"]="no-store, max-age=0"
                return response
        app.mount("/", DashboardStatic(directory=static_root, html=True), name="dashboard")
    return app
