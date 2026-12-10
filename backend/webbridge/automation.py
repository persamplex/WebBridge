from .streaming import AppendOnly, structured_text_prefix, classify_stream
from . import json_bridge as jb
"""Constrained browser RPC, persistent web models, validation and chat API."""
import asyncio
import hashlib
import json
import re
import secrets
import time
from collections import defaultdict, deque
from datetime import datetime, timezone
from urllib.parse import urlsplit
from uuid import uuid4, uuid5, NAMESPACE_URL

from fastapi import Depends, HTTPException, Request, Header
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, ConfigDict, field_validator, model_validator
from sqlalchemy import text
from .security import digest_key
from .concurrency import ModelGate, ConversationScheduler

class ModelInput(BaseModel):
    name: str = Field(min_length=1, max_length=80, pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.-]*$")
    client_id: str
    url: str = Field(max_length=2048)

class CaptureInput(BaseModel):
    role: str = Field(pattern=r"^(input|send|response|stop|new_chat|completion|private_chat|private_indicator|reasoning)$")

class ApiKeyInput(BaseModel):
    name: str = Field(min_length=1,max_length=120)
    models: list[str] = Field(default_factory=list,max_length=100)

class ElementSignature(BaseModel):
    model_config=ConfigDict(extra="forbid")
    label: str = Field(default="",max_length=120)
    icon: str = Field(default="",max_length=32)
    anchors: list[str] = Field(default_factory=list,max_length=5)
    classes: list[str] = Field(default_factory=list,max_length=6)
    @field_validator("anchors","classes")
    @classmethod
    def bounded_signature(cls,v):
        if any(len(x)>180 for x in v):raise ValueError("Invalid element signature")
        return v

class LocatorHint(BaseModel):
    model_config=ConfigDict(extra="forbid")
    selectors: list[str] = Field(min_length=1,max_length=12)
    tag: str = Field(max_length=60)
    phase: str = Field(default="any",pattern=r"^(any|home|chat)$")
    expected_text: str | None = Field(default=None,max_length=300)
    signature: ElementSignature | None = None
    custom_control: bool = False
    @field_validator("selectors")
    @classmethod
    def bounded(cls,v):
        if any(not x or len(x)>1000 for x in v):raise ValueError("Invalid selector length")
        return v

class Locator(BaseModel):
    model_config=ConfigDict(extra="forbid")
    selectors: list[str] = Field(min_length=1,max_length=12)
    tag: str = Field(max_length=60)
    phase: str = Field(default="any",pattern=r"^(any|home|chat)$")
    expected_text: str | None = Field(default=None,max_length=300)
    signature: ElementSignature | None = None
    custom_control: bool = False
    role: str = Field(max_length=60)
    detection: str = Field(default="strict",pattern=r"^(strict|adaptive|high)$")
    hints: list[LocatorHint] = Field(default_factory=list,max_length=8)
    @field_validator("selectors")
    @classmethod
    def bounded(cls,v):
        if any(not x or len(x)>1000 for x in v):raise ValueError("Invalid selector length")
        return v

class RecordedStep(BaseModel):
    model_config=ConfigDict(extra="forbid")
    operation: str = Field(pattern=r"^(click|fill|key|select|scroll|range|choose|verify)$")
    target: Locator
    value_from: str | None = None
    click_x: float | None = Field(default=None,ge=0,le=1,allow_inf_nan=False)
    click_y: float | None = Field(default=None,ge=0,le=1,allow_inf_nan=False)
    key: str | None = None
    direction: int | None = None
    fixed_value: str | None = Field(default=None,max_length=300)
    check: str | None = Field(default=None,pattern=r"^(text|aria-valuenow|aria-valuetext|aria-checked|aria-selected|aria-pressed|data-state|class)$")

    def clean(self):
        item={"operation":self.operation,"target":self.target.model_dump()}
        if self.click_x is not None or self.click_y is not None:
            if self.operation!="click" or self.click_x is None or self.click_y is None:raise ValueError("Invalid recorded click point")
            item.update(click_x=self.click_x,click_y=self.click_y)
        if self.operation in {"fill","select"}:item["value_from"]="value"
        if self.operation in {"range","choose","verify"}:
            if self.fixed_value is None:raise ValueError("Missing recorded control value")
            if self.operation=="range":
                import math
                if not math.isfinite(float(self.fixed_value)):raise ValueError("Invalid slider value")
            if self.operation=="verify":
                if self.check is None:raise ValueError("Missing verification type")
                item["check"]=self.check
            item["fixed_value"]=self.fixed_value
        if self.operation=="key":
            if self.key not in {"Enter","Escape","Tab","ArrowDown","ArrowUp"}:raise ValueError("Unsupported key")
            item["key"]=self.key
        if self.operation=="scroll":item["direction"]=1 if (self.direction or 1)>0 else -1
        return item

class SessionConfig(BaseModel):
    model_config=ConfigDict(extra="forbid")
    home_url: str = Field(max_length=2048)
    strategy: str = Field(default="current",pattern=r"^(current|home|button|private)$")
    fresh_each_request: bool = False
    quiet_seconds: int = Field(default=6,ge=3,le=20)
    strict_completion: bool = False

def check_session(config,model_url):
    u=urlsplit(config.home_url);base=urlsplit(model_url)
    if u.scheme not in {"http","https"} or not u.hostname or u.username or u.password or (u.scheme,u.netloc)!=(base.scheme,base.netloc):
        raise HTTPException(422,"Home URL must belong to the model website")
    if config.fresh_each_request and config.strategy=="current":raise HTTPException(422,"Choose a fresh-chat strategy before enabling fresh requests")
    return config.model_dump()

class ImportInput(ModelInput):
    elements: dict[str,Locator]
    version: int = Field(default=1,ge=1)
    workflows: dict[str,list[RecordedStep]] = Field(default_factory=dict,max_length=50)
    session: SessionConfig | None = None

class WorkflowInput(BaseModel):
    action: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.-]*$",max_length=60)

class ActionInput(BaseModel):
    value: str = Field(default="",max_length=5000)

class SiteDelete(BaseModel):
    origin: str = Field(max_length=2048)
    models: list[str] = Field(min_length=1,max_length=500)

def website_origin(value):
    try:
        u=urlsplit(value)
        if u.scheme not in {"http","https"} or not u.hostname or u.username or u.password:return None
        port=u.port
        host=u.hostname
        if ":" in host:host="["+host+"]"
        return u.scheme+"://"+host+(":"+str(port) if port and port!={"http":80,"https":443}[u.scheme] else "")
    except ValueError:return None

class ReassignInput(BaseModel):
    client_id: str

class RecoveryPermission(BaseModel):
    enabled: bool

class RecoveryConfig(BaseModel):
    model_config=ConfigDict(extra="forbid")
    enabled: bool = False
    on_send_failure: bool = True
    on_response_failure: bool = True
    no_response_seconds: int = Field(default=55,ge=10,le=90)
    steps: list[str] = Field(default_factory=lambda:["reload"],max_length=3)
    @field_validator("steps")
    @classmethod
    def validate_steps(cls,v):
        if not v or len(set(v))!=len(v) or any(x not in {"reload","home","clear_site_data"} for x in v):
            raise ValueError("Invalid recovery steps")
        return v

class RuleCondition(BaseModel):
    model_config=ConfigDict(extra="forbid")
    kind: str = Field(pattern=r"^(exists|missing|no_response|send_failed|response_failed|workflow_failed|generating|response_received)$")
    selector: str = Field(default="",max_length=1000)
    seconds: int = Field(default=6,ge=1,le=90)
    negate: bool = False
    @field_validator("selector")
    @classmethod
    def selector_safe(cls,v):
        if "\x00" in v:raise ValueError("Invalid selector")
        return v

class RuleGroup(BaseModel):
    model_config=ConfigDict(extra="forbid")
    operator: str = Field(default="and",pattern=r"^(and|or)$")
    negate: bool = False
    conditions: list[RuleCondition] = Field(min_length=1,max_length=8)

class FallbackRule(BaseModel):
    model_config=ConfigDict(extra="forbid")
    name: str = Field(min_length=1,max_length=80)
    enabled: bool = True
    stage: str = Field(default="waiting",pattern=r"^(before_send|waiting|failure)$")
    operator: str = Field(default="and",pattern=r"^(and|or)$")
    groups: list[RuleGroup] = Field(min_length=1,max_length=6)
    actions: list[str] = Field(default_factory=lambda:["error"],min_length=1,max_length=4)
    error: str = Field(default="Fallback rule matched",max_length=300)
    @field_validator("actions")
    @classmethod
    def allowed_actions(cls,v):
        if len(set(v))!=len(v) or any(x not in {"reload","home","clear_site_data","error","stop"} for x in v):
            raise ValueError("Invalid fallback actions")
        return v

class RuleConfig(BaseModel):
    model_config=ConfigDict(extra="forbid")
    enabled: bool = False
    rules: list[FallbackRule] = Field(default_factory=list,max_length=20)
    @model_validator(mode="after")
    def bounded_conditions(self):
        conditions=[c for r in self.rules for g in r.groups for c in g.conditions]
        if len(conditions)>120:raise ValueError("Too many fallback conditions")
        if any(c.kind in {"exists","missing"} and not c.selector.strip() for c in conditions):raise ValueError("Element condition requires a selector")
        return self

class ProfileInput(BaseModel):
    name: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,59}$")
    client_id: str
    account: bool = False

class ChatOptions(BaseModel):
    json_bridge: bool = False
    repair_attempts: int = Field(default=1,ge=0,le=1)
    conversation_id: str | None = Field(default=None,min_length=1,max_length=128,pattern=r"^[a-zA-Z0-9_.:-]+$")
    account: str | None = Field(default=None,max_length=80)
    new_chat: bool = False
    private_chat: bool = False
    history_mode: str = Field(default="transcript",pattern=r"^(transcript|append)$")
    stream_mode: str = Field(default="auto",pattern=r"^(auto|live|buffered)$")
    include_reasoning: bool = False
    activity_summaries: bool | None = None
    actions: dict[str,str] = Field(default_factory=dict,max_length=20)

class ChatInput(BaseModel):
    response_format: dict | None = None
    tools: list[dict] | None = Field(default=None,max_length=128)
    tool_choice: str | dict | None = None
    parallel_tool_calls: bool = True
    n: int = Field(default=1,ge=1,le=1)
    model: str
    reasoning_effort: str | None = Field(default=None,pattern=r"^(none|minimal|low|medium|high|xhigh)$")
    messages: list[dict] = Field(min_length=1, max_length=100)
    stream: bool = False
    webbridge: ChatOptions = Field(default_factory=ChatOptions)

def now():
    return datetime.now(timezone.utc).isoformat()

class Bridge:
    def __init__(self, app, sessions, registry, admin):
        self.sessions, self.registry = sessions, registry
        self.pending = {}
        self.conversation_history = {}
        self.conversation_prefixes = {}
        self.preparation_retries = {}
        self.locks = defaultdict(ModelGate)
        self.scheduler = ConversationScheduler(limit=2)
        self.events = deque(maxlen=1500)
        self.key_rate = defaultdict(deque)
        from .smart_engine import Engine
        self.smart=Engine(self)
        self.smart.register(app,admin)
        self.register(app, admin)

    async def event(self, stage, model=None, request_id=None, detail=None):
        data=dict(id=str(uuid4()),timestamp=now(),stage=stage,model=model,request_id=request_id,detail=detail)
        self.events.appendleft(data)
        try:
            async with self.sessions() as db:
                await db.execute(text("INSERT INTO execution_events(id,timestamp,stage,model,request_id,detail) VALUES (:id,:timestamp,:stage,:model,:request_id,:detail)"),data)
                await db.execute(text("DELETE FROM execution_events WHERE id IN (SELECT id FROM execution_events ORDER BY timestamp DESC OFFSET 5000)") if db.bind.dialect.name!="sqlite" else text("DELETE FROM execution_events WHERE id IN (SELECT id FROM execution_events ORDER BY timestamp DESC LIMIT -1 OFFSET 5000)"))
                await db.commit()
        except Exception:
            import logging
            logging.getLogger("webbridge").exception("Could not persist execution event")

    async def api_access(self,authorization:str=Header(default="")):
        if not authorization.startswith("Bearer wb_api_") or len(authorization)>200:
            raise HTTPException(401,"Use a WebBridge API key")
        digest=digest_key(authorization[7:])
        async with self.sessions() as db:
            row=(await db.execute(text("SELECT id,scope FROM api_keys WHERE digest=:digest AND revoked=:revoked"),{"digest":digest,"revoked":False})).first()
        if not row:raise HTTPException(401,"Invalid or revoked API key")
        timestamp=time.monotonic();q=self.key_rate[row[0]]
        while q and timestamp-q[0]>60:q.popleft()
        if len(q)>=60:raise HTTPException(429,"API key rate limit exceeded")
        q.append(timestamp)
        return json.loads(row[1])

    async def get(self, name):
        async with self.sessions() as db:
            row = (await db.execute(text("SELECT config FROM web_models WHERE name=:name"), {"name": name})).first()
        if not row:
            raise HTTPException(404, "Model not found")
        return json.loads(row[0])

    async def save(self, m):
        async with self.sessions() as db:
            await db.execute(text("INSERT INTO web_models(name,config) VALUES (:name,:config) ON CONFLICT(name) DO UPDATE SET config=excluded.config"), {"name":m["name"],"config":json.dumps(m)})
            await db.commit()

    async def models(self):
        async with self.sessions() as db:
            rows = (await db.execute(text("SELECT config FROM web_models ORDER BY name"))).all()
        return [json.loads(r[0]) for r in rows]

    def receive(self, client_id, connection, msg):
        job = self.pending.get(msg.get("id"))
        if not job or job[0] != client_id or job[1] is not connection:
            return
        if len(job) > 3 and job[3]:
            return
        if job[2].full():
            # A terminal overflow must not be overwritten by later browser frames.
            self.pending[msg["id"]]=(*job[:3],True)
            while not job[2].empty():job[2].get_nowait()
            job[2].put_nowait(("error","Browser stream queue overflow; response incomplete"))
            return
        if msg.get("type") == "rpc_delta":
            content = msg.get("text")
            if isinstance(content,str) and len(content) <= 500000:
                job[2].put_nowait(("delta",content))
        elif msg.get("type") == "rpc_progress":
            reasoning=msg.get("reasoning","")
            phase=msg.get("phase")
            if isinstance(reasoning,str) and len(reasoning)<=100000 and phase in {"thinking","responding","generating","waiting","recovering","sending","workflow","preparing_input","input_ready"}:
                progress={"reasoning":reasoning,"phase":phase,"stop":msg.get("stop") is True}
                if msg.get("send_status") in {"clicked","uncertain","not_clicked","confirmed","unconfirmed"}:
                    progress["send_status"]=msg["send_status"]
                    if msg.get("send_evidence") in {"generation","new_user_turn","new_response","composer_cleared","unchanged","empty","changed","missing"}:
                        progress["send_evidence"]=msg["send_evidence"]
                if msg.get("stream_source") in ("observer+poll","poll"):progress["stream_source"]=msg["stream_source"]
                if msg.get("insert_method") in ("native_value","editor_transaction","document_replace"):progress["insert_method"]=msg["insert_method"]
                if isinstance(msg.get("verification"),dict):
                    diagnostic=json.dumps(msg["verification"],ensure_ascii=True)
                    if len(diagnostic)<=2500:progress["verification"]=diagnostic
                for field in ("elapsed_ms","prepare_ms","paste_ms","snapshot_ms","chars"):
                    if type(msg.get(field)) is int and 0<=msg[field]<=1000000:progress[field]=msg[field]
                if phase=="workflow":
                    if not (isinstance(msg.get("step"),int) and isinstance(msg.get("total"),int) and 1<=msg["step"]<=msg["total"]<=50 and msg.get("status") in {"running","skipped","retrying","done","failed"}):return
                    progress.update(action=str(msg.get("action","workflow"))[:60],step=msg["step"],total=msg["total"],operation=str(msg.get("operation",""))[:20],status=msg["status"])
                job[2].put_nowait(("progress",progress))
        elif msg.get("type") == "rpc_result":
            job[2].put_nowait(("result",msg))
        elif msg.get("type") == "rpc_error":
            job[2].put_nowait(("error",str(msg.get("error","Browser command failed"))[:500]))

    async def start_session(self,model,private=False):
        config=model.get("session") or {"home_url":urlsplit(model["url"]).scheme+"://"+urlsplit(model["url"]).netloc+"/","strategy":"button" if "new_chat" in model["elements"] or "new_chat" in model.get("workflows",{}) else "current"}
        strategy="private" if private else config["strategy"]
        if strategy=="current":strategy="home"
        if strategy=="private" and not ("private_chat" in model["elements"] or "private_chat" in model.get("workflows",{})):
            raise HTTPException(422,"Configure a private-chat control or workflow first; normal chat will not be used")
        if strategy=="button" and not ("new_chat" in model["elements"] or "new_chat" in model.get("workflows",{})):
            strategy="home"
        return await self.rpc(model,"start_session",{"strategy":strategy,"home_url":config["home_url"],"elements":model["elements"],"workflows":model.get("workflows",{})},timeout=35)

    async def rpc(self, model, command, args=None, on_delta=None, timeout=100, on_progress=None):
        client_id = model["client_id"]
        connection = self.registry.items.get(client_id)
        if not connection:
            raise HTTPException(503,f"Model '{model['name']}': browser client offline. Connect the WebBridge extension before retrying.")
        rid = str(uuid4())
        started=time.monotonic()
        queue = asyncio.Queue(maxsize=256)
        self.pending[rid]=(client_id,connection,queue)
        stop_generation=False
        try:
            await self.event(command+".start",model["name"],rid,("action="+str(args.get("action"))[:60]) if args and args.get("action") else None)
            await connection.socket.send_json({"type":"rpc","id":rid,"command":command,"profile":model["profile"],"url":model["url"],"args":{"elements":model.get("elements",{}),**(args or {}),"recovery_data_allowed":model.get("recovery_data_allowed",True),"recovery":model.get("recovery") or {},"fallback":model.get("fallback") or {},"session":model.get("session") or {"home_url":urlsplit(model["url"]).scheme+"://"+urlsplit(model["url"]).netloc+"/","quiet_seconds":6}}})
            async with asyncio.timeout(timeout):
                while True:
                    if self.registry.items.get(client_id) is not connection:
                        raise HTTPException(503,f"Model '{model['name']}': browser disconnected during {command}. Reconnect the extension; check the website before retrying a submission.")
                    try:kind,data=await asyncio.wait_for(queue.get(),2)
                    except TimeoutError:continue
                    if kind=="error":
                        raise HTTPException(409,data)
                    if kind=="delta":
                        if on_delta: await on_delta(data)
                        continue
                    if kind=="progress":
                        if data.get("stream_source"):
                            await self.event("chat.stream_source",model["name"],rid,data["stream_source"])
                        if "verification" in data:
                            await self.event("chat.input_verification."+data["phase"],model["name"],rid,data["verification"])
                        if data.get("phase")=="input_ready":
                            await self.event("chat.input_ready",model["name"],rid," · ".join(f"{key}={data[key]}" for key in ("elapsed_ms","prepare_ms","paste_ms","snapshot_ms","chars","insert_method") if key in data))
                        if data.get("send_status"):
                            await self.event("chat.send_"+data["send_status"],model["name"],rid,data.get("send_evidence"))
                        if data.get("phase")=="waiting" and "elapsed_ms" in data and data.get("send_status") in (None,"confirmed"):await self.event("chat.submitted",model["name"],rid,f'{data["elapsed_ms"]} ms')
                        if data.get("phase")=="recovering":await self.event("recovery.start",model["name"],rid)
                        if data.get("phase")=="workflow":
                            await self.event("workflow.step."+data["status"],model["name"],rid,f'{data["action"]} · {data["step"]}/{data["total"]} · {data["operation"]}')
                        if on_progress:await on_progress(data)
                        continue
                    await self.event(command+".done",model["name"],rid,f"{round((time.monotonic()-started)*1000)} ms")
                    return data.get("result")
        except asyncio.CancelledError:
            stop_generation=command=="chat"
            raise
        except TimeoutError:
            stop_generation=command=="chat"
            await self.event(command+".timeout",model["name"],rid)
            raise HTTPException(504,f"Model '{model['name']}': browser operation {command} timed out after {timeout}s. Check the website and Stop/Completion mapping before retrying.")
        except HTTPException as e:
            stop_generation=command=="chat"
            await self.event(command+".failed",model["name"],rid,str(e.detail))
            raise
        finally:
            self.pending.pop(rid,None)
            try:
                await connection.socket.send_json({"type":"rpc_cancel","id":rid,**({"stop_generation":True} if stop_generation else {})})
            except Exception:
                pass

    def register(self, app, admin):
        auth=[Depends(admin)]
        @app.get("/api/models",dependencies=auth)
        async def list_models():
            return await self.models()

        @app.post("/api/models",dependencies=auth,status_code=201)
        async def create_model(payload:ModelInput):
            try:
                u=urlsplit(payload.url)
                if u.scheme not in ("http","https") or not u.hostname or u.username or u.password:
                    raise ValueError()
            except ValueError:
                raise HTTPException(422,"Use an HTTP(S) website URL without credentials")
            async with self.locks[payload.name]:
                if any(m["name"]==payload.name for m in await self.models()):
                    raise HTTPException(409,"Model name already exists")
                if payload.client_id not in self.registry.items:
                    raise HTTPException(503,"Connect the extension first")
                m={**payload.model_dump(),"profile":str(uuid4()),"elements":{},"status":"draft","version":1,"validation":[]}
                opened=await self.rpc(m,"open",timeout=30)
                m["tab_id"]=opened.get("tab_id")
                await self.save(m)
                return m

        @app.post("/api/models/{name}/profiles",dependencies=auth,status_code=201)
        async def clone_profile(name:str,payload:ProfileInput):
            if name==payload.name:raise HTTPException(409,"Choose a new profile ID")
            async with self.locks[name]:
                source=await self.get(name)
            async with self.locks[payload.name]:
                if any(m["name"]==payload.name for m in await self.models()):raise HTTPException(409,"Model name already exists")
                if payload.client_id not in self.registry.items:raise HTTPException(503,"Connect the target client first")
                if payload.account and any(x["client_id"]==payload.client_id and website_origin(x["url"])==website_origin(source["url"]) for x in await self.models()):
                    raise HTTPException(409,"Choose a separate connected Chrome profile for this account")
                m={"account_profile":payload.account,"name":payload.name,"url":source["url"],"client_id":payload.client_id,"profile":str(uuid4()),"source_model":source.get("source_model") or name,"tab_id":None,"elements":source["elements"],"workflows":source.get("workflows",{}),"session":source.get("session"),"recovery":RecoveryConfig().model_dump(),"fallback":RuleConfig().model_dump(),"status":"draft","version":1,"validation":[]}
                await self.save(m)
                await self.event("profile.create",m["name"],detail="Cloned configuration; browser data not copied")
                return m

        @app.put("/api/models/{name}/recovery-permission",dependencies=auth)
        async def recovery_permission(name:str,payload:RecoveryPermission):
            if self.locks[name].locked():raise HTTPException(409,"Model is busy. Cancel or wait before editing.")
            async with self.locks[name]:
                m=await self.get(name);m["recovery_data_allowed"]=payload.enabled;m["version"]+=1
                await self.save(m)
                return m

        @app.put("/api/models/{name}/recovery",dependencies=auth)
        async def configure_recovery(name:str,payload:RecoveryConfig):
            if self.locks[name].locked():raise HTTPException(409,"Model is busy. Cancel or wait before editing.")
            async with self.locks[name]:
                m=await self.get(name)
                m["recovery"]=payload.model_dump();m["version"]+=1
                await self.save(m)
                await self.event("recovery.configure",name,detail="enabled" if payload.enabled else "disabled")
                return m

        @app.post("/api/models/{name}/open",dependencies=auth)
        async def open_model(name:str):
            async with self.locks[name]:
                m=await self.get(name)
                opened=await self.rpc(m,"open",timeout=30)
                if m.get("tab_id")!=opened.get("tab_id"):
                    m["status"]="draft"
                m["tab_id"]=opened.get("tab_id")
                await self.save(m)
                return m

        @app.post("/api/models/{name}/capture",dependencies=auth)
        async def capture(name:str,payload:CaptureInput):
            async with self.locks[name]:
                m=await self.get(name)
                locator=Locator.model_validate(await self.rpc(m,"capture",{"role":payload.role},timeout=85)).model_dump()
                m["elements"][payload.role]=locator
                m["status"]="draft"
                m["version"]+=1
                await self.save(m)
                return m

        @app.post("/api/models/{name}/validate",dependencies=auth)
        async def validate(name:str):
            async with self.locks[name]:
                m=await self.get(name)
                if not {"input","send","response"} <= m["elements"].keys():
                    raise HTTPException(422,"Capture input, send and response elements first")
                m["status"]="draft"; m["validation"]=[]
                await self.save(m)
                for expected in ("PING-731","PONG-842"):
                    start=now()
                    try:
                        deltas=0
                        async def observe(s):
                            nonlocal deltas
                            deltas+=1
                        result=await self.rpc(m,"chat",{"elements":m["elements"],"prompt":"Reply with exactly: "+expected},on_delta=observe)
                        passed=result.strip()==expected and bool(deltas)
                        m["validation"].append({"expected":expected,"actual":result[:200],"started":start,"ended":now(),"stream_events":deltas,"passed":passed})
                        if not passed: break
                    except HTTPException as e:
                        m["validation"].append({"expected":expected,"started":start,"ended":now(),"passed":False,"error":str(e.detail)})
                        break
                m["status"]="ready" if len(m["validation"])==2 and all(r["passed"] for r in m["validation"]) else "error"
                await self.save(m)
                return m

        @app.get("/api/models/{name}/export",dependencies=auth)
        async def export(name:str):
            m=await self.get(name)
            return {**{k:m[k] for k in ("name","url","elements","version")},"workflows":m.get("workflows",{}), "session":m.get("session")}

        @app.post("/api/models/import",dependencies=auth,status_code=201)
        async def import_model(data:ImportInput):
            allowed={"input","send","response","stop","new_chat","completion","private_chat","private_indicator","reasoning"}
            if not set(data.elements)<=allowed or any(len(selector)>1000 for loc in data.elements.values() for selector in loc.selectors):
                raise HTTPException(422,"Unsupported or oversized locator")
            workflows={}
            try:
                for name,steps in data.workflows.items():
                    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,59}",name) or not 1<=len(steps)<=50:raise ValueError("Invalid action name or step count")
                    workflows[name]=[step.clean() for step in steps]
            except ValueError as e:raise HTTPException(422,str(e))
            u=urlsplit(data.url)
            if u.scheme not in ("http","https") or not u.hostname or u.username or u.password:raise HTTPException(422,"Invalid website")
            async with self.locks[data.name]:
                if any(m["name"]==data.name for m in await self.models()):raise HTTPException(409,"Model name already exists")
                if data.client_id not in self.registry.items:raise HTTPException(503,"Connect the target client first")
                m={"name":data.name,"client_id":data.client_id,"url":data.url,"profile":str(uuid4()),"elements":{k:v.model_dump() for k,v in data.elements.items()},"version":data.version,"status":"draft","validation":[],"workflows":workflows,"session":check_session(data.session,data.url) if data.session else None}
                opened=await self.rpc(m,"open",timeout=30)
                m["tab_id"]=opened.get("tab_id")
                await self.save(m)
                return m

        @app.post("/api/models/{name}/health",dependencies=auth)
        async def model_health(name:str):
            async with self.locks[name]:
                m=await self.get(name)
                result=await self.rpc(m,"health",{"elements":m["elements"]},timeout=20)
                if not {"input","send","response"}<=m["elements"].keys():result["status"]="degraded"
                if result["status"]!="ready":
                    m["status"]="error";await self.save(m)
                return result

        @app.post("/api/models/{name}/close",dependencies=auth)
        async def close_model(name:str):
            async with self.locks[name]:
                m=await self.get(name)
                await self.rpc(m,"close",timeout=20)
                m["status"]="draft";m["tab_id"]=None;await self.save(m);return m

        @app.post("/api/models/{name}/reload",dependencies=auth)
        async def reload_model(name:str):
            async with self.locks[name]:
                m=await self.get(name)
                await self.rpc(m,"reload",timeout=20)
                m["status"]="draft";await self.save(m);return m

        @app.post("/api/models/{name}/reassign",dependencies=auth)
        async def reassign(name:str,data:ReassignInput):
            async with self.locks[name]:
                m=await self.get(name)
                if data.client_id not in self.registry.items:raise HTTPException(503,"Target browser is offline")
                if m.get("account_profile") and any(x["name"]!=name and x["client_id"]==data.client_id and website_origin(x["url"])==website_origin(m["url"]) for x in await self.models()):
                    raise HTTPException(409,"Choose a separate connected Chrome profile for this account")
                if data.client_id==m["client_id"]:raise HTTPException(422,"Choose a different client")
                if m["client_id"] in self.registry.items:
                    try:await self.rpc(m,"close",timeout=10)
                    except HTTPException:pass
                m["client_id"]=data.client_id;m["profile"]=str(uuid4());m["status"]="draft";m["validation"]=[]
                opened=await self.rpc(m,"open",timeout=30)
                m["tab_id"]=opened.get("tab_id");m["version"]+=1
                await self.save(m);return m

        async def remove_model(name):
            if self.locks[name].locked():raise HTTPException(409,"Model is busy. Cancel or wait before deleting.")
            async with self.locks[name]:
                m=await self.get(name)
                tab_closed=False
                if m["client_id"] in self.registry.items:
                    try:
                        await self.rpc(m,"close",timeout=10)
                        tab_closed=True
                    except HTTPException:pass
                async with self.sessions() as db:
                    rows=(await db.execute(text("SELECT id,scope FROM api_keys WHERE revoked=:revoked"),{"revoked":False})).all()
                    revoked=0
                    for row in rows:
                        if any(item==name or item.startswith(name+"/") for item in json.loads(row.scope)):
                            await db.execute(text("UPDATE api_keys SET revoked=:revoked WHERE id=:id"),{"revoked":True,"id":row.id})
                            revoked+=1
                    await db.execute(text("DELETE FROM web_models WHERE name=:name"),{"name":name})
                    await db.commit()
                return {"name":name,"tab_closed":tab_closed,"revoked_keys":revoked}

        @app.delete("/api/models/{name}",dependencies=auth)
        async def delete_model(name:str):
            return {"status":"deleted",**await remove_model(name)}

        @app.post("/api/sites/delete",dependencies=auth)
        async def delete_site(data:SiteDelete):
            origin=website_origin(data.origin)
            if not origin:raise HTTPException(422,"Invalid website origin")
            names=sorted(m["name"] for m in await self.models() if website_origin(m["url"])==origin)
            if not names:raise HTTPException(404,"Website not found")
            if names!=sorted(set(data.models)):raise HTTPException(409,"Website models changed. Refresh and confirm again.")
            if any(self.locks[n].locked() for n in names):raise HTTPException(409,"Model is busy. Cancel or wait before deleting.")
            results=[]
            for name in names:
                try:results.append(await remove_model(name))
                except HTTPException as e:
                    return {"status":"partial","deleted":results,"error":str(e.detail)}
            return {"status":"deleted","deleted":results}

        @app.delete("/api/models/{name}/elements/{role}",dependencies=auth)
        async def delete_element(name:str,role:str):
            if self.locks[name].locked():raise HTTPException(409,"Model is busy. Cancel or wait before deleting.")
            async with self.locks[name]:
                m=await self.get(name)
                if role not in m["elements"]:raise HTTPException(404,"Element not found")
                del m["elements"][role]
                m["status"]="draft";m["validation"]=[];m["version"]+=1
                await self.save(m);return m

        @app.delete("/api/models/{name}/workflows/{action}",dependencies=auth)
        async def delete_workflow(name:str,action:str):
            if self.locks[name].locked():raise HTTPException(409,"Model is busy. Cancel or wait before deleting.")
            async with self.locks[name]:
                m=await self.get(name)
                if action not in m.get("workflows",{}):raise HTTPException(404,"Action not found")
                del m["workflows"][action]
                m["status"]="draft";m["validation"]=[];m["version"]+=1
                await self.save(m);return m

        @app.post("/api/models/{name}/record",dependencies=auth)
        async def record(name:str,data:WorkflowInput):
            async with self.locks[name]:
                m=await self.get(name)
                steps=await self.rpc(m,"record",timeout=85)
                if not isinstance(steps,list) or not steps or len(steps)>50:raise HTTPException(422,"No valid recorded actions")
                cleaned=[]
                for step in steps:
                    if step.get("operation") not in {"click","fill","key","select","scroll"}:raise HTTPException(422,"Unsupported recorded operation")
                    locator=Locator.model_validate(step["target"]).model_dump()
                    item={"operation":step["operation"],"target":locator}
                    if item["operation"] in {"fill","select"}:item["value_from"]="value"
                    if item["operation"]=="key":
                        if step.get("key") not in {"Enter","Escape","Tab","ArrowDown","ArrowUp"}:raise HTTPException(422,"Unsupported key")
                        item["key"]=step["key"]
                    if item["operation"]=="scroll":item["direction"]=1 if step.get("direction",1)>0 else -1
                    cleaned.append(item)
                m.setdefault("workflows",{})[data.action]=cleaned;m["version"]+=1
                m["status"]="draft"
                await self.save(m);return m

        @app.post("/api/models/{name}/actions/{action}",dependencies=auth)
        async def run_action(name:str,action:str,data:ActionInput):
            async with self.locks[name]:
                m=await self.get(name)
                steps=m.get("workflows",{}).get(action)
                if not steps:
                    if action=="new_chat" and "new_chat" in m["elements"]:steps=[{"operation":"click","target":m["elements"]["new_chat"]}]
                    else:raise HTTPException(404,"Action not recorded")
                return await self.rpc(m,"workflow",{"steps":steps,"value":data.value},timeout=60)

        @app.post("/api/events/{request_id}/cancel",dependencies=auth)
        async def cancel_execution(request_id:str):
            job=self.pending.get(request_id)
            if not job:raise HTTPException(404,"Operation is no longer active")
            while job[2].full():job[2].get_nowait()
            job[2].put_nowait(("error","Cancelled by administrator; website submission may already have occurred"))
            return {"status":"cancelling"}

        @app.get("/api/events",dependencies=auth)
        async def events():
            async with self.sessions() as db:
                rows=(await db.execute(text("SELECT timestamp,stage,model,request_id,detail FROM execution_events ORDER BY timestamp DESC LIMIT 200"))).mappings().all()
            return [{**dict(row),"active":row["request_id"] in self.pending} for row in rows]

        @app.get("/api/keys",dependencies=auth)
        async def keys():
            async with self.sessions() as db:
                rows=(await db.execute(text("SELECT id,name,scope,created_at,revoked FROM api_keys ORDER BY created_at DESC"))).mappings().all()
            return [{**dict(row),"models":json.loads(row["scope"])} for row in rows]

        @app.post("/api/keys",dependencies=auth,status_code=201)
        async def create_key(data:ApiKeyInput):
            profiles=await self.models()
            existing={m["name"] for m in profiles}|{m["name"]+"/"+v for m in profiles for v in m.get("variants",{})}
            existing.update("virtual/"+g.id for g in self.smart.config.groups)
            if not set(data.models)<=existing:raise HTTPException(422,"Unknown model scope")
            key="wb_api_"+secrets.token_urlsafe(32)
            item={"id":str(uuid4()),"name":data.name.strip(),"digest":digest_key(key),"scope":json.dumps(data.models),"created_at":now(),"revoked":False}
            if not item["name"]:raise HTTPException(422,"Key name cannot be blank")
            async with self.sessions() as db:
                await db.execute(text("INSERT INTO api_keys(id,name,digest,scope,created_at,revoked) VALUES (:id,:name,:digest,:scope,:created_at,:revoked)"),item)
                await db.commit()
            return {"id":item["id"],"name":item["name"],"key":key,"models":data.models}

        @app.post("/api/keys/{key_id}/revoke",dependencies=auth)
        async def revoke_key(key_id:str):
            async with self.sessions() as db:
                result=await db.execute(text("UPDATE api_keys SET revoked=:revoked WHERE id=:id"),{"revoked":True,"id":key_id})
                await db.commit()
                if not result.rowcount:raise HTTPException(404,"API key not found")
            return {"status":"revoked"}

        @app.delete("/api/keys/{key_id}",dependencies=auth)
        async def delete_key(key_id:str):
            async with self.sessions() as db:
                result=await db.execute(text("DELETE FROM api_keys WHERE id=:id"),{"id":key_id})
                if not result.rowcount:raise HTTPException(404,"API key not found")
                await db.commit()
            self.key_rate.pop(key_id,None)
            return {"status":"deleted"}

        @app.delete("/api/events",dependencies=auth)
        async def clear_events():
            if self.pending:raise HTTPException(409,"Operations are active. Cancel or wait before clearing logs.")
            async with self.sessions() as db:
                result=await db.execute(text("DELETE FROM execution_events"))
                await db.commit()
                return {"status":"deleted","count":result.rowcount}

        @app.get("/v1/models")
        async def api_models(scope=Depends(self.api_access)):
            from .providers import visible_models
            models=await self.models()
            result= {"object":"list","data":[{"id":model_id,"object":"model","owned_by":"webbridge","webbridge":{"reasoning_efforts":[n.removeprefix("reasoning_") for n,steps in m.get("workflows",{}).items() if n in {"reasoning_none","reasoning_minimal","reasoning_low","reasoning_medium","reasoning_high","reasoning_xhigh"} and steps]}} for m in models for model_id in visible_models(m,scope)]}
            result["data"].extend({"id":name,"object":"model","owned_by":"webbridge","webbridge":{"virtual":True,"conversation_id_required":True}} for name in self.smart.virtual_ids(models,scope))
            return result

        @app.post("/v1/chat/completions")
        async def chat(payload:ChatInput,request:Request,scope=Depends(self.api_access)):
            from .agent_manager import mode_settings
            settings=mode_settings()
            if settings["enabled"] or settings["compatibility"]:
                raw=await request.json()
                messages=raw.get("messages",[])
                tools=raw.get("tools",[])
                # Temporary bounded diagnostic; no headers, keys or raw tool results.
                profile={"model":payload.model,"stream":payload.stream,"fields":list(raw),"messages":[{"role":m.get("role"),"chars":len(str(m.get("content",""))),"tool_calls":len(m.get("tool_calls") or [])} for m in messages],"tools":[{"name":t.get("function",{}).get("name"),"description_chars":len(t.get("function",{}).get("description") or ""),"schema_chars":len(json.dumps(t.get("function",{}).get("parameters",{})))} for t in tools or []]}
                await self.event("agent.request_profile",payload.model,detail=json.dumps(profile,ensure_ascii=False)[:24000])
            return await execute_chat(payload,request,scope)

        @app.get("/api/agent-mode",dependencies=auth)
        async def agent_mode():
            from .agent_manager import mode_settings
            return mode_settings()

        @app.put("/api/agent-mode",dependencies=auth)
        async def update_agent_mode(payload:dict):
            from .agent_manager import save_mode
            return save_mode(payload)

        @app.post("/api/playground/chat",dependencies=auth)
        async def playground_chat(payload:ChatInput,request:Request):
            return await execute_chat(payload,request,[],playground=True)

        async def execute_chat(payload:ChatInput,request:Request,scope,playground=False):
            from .providers import split_model, variant_for
            request_started=time.monotonic()
            rid="chatcmpl-"+uuid4().hex
            public_model=payload.model
            route_capacity=None
            route_identity=None
            route_priority=50
            if public_model.startswith("virtual/") and self.smart.group(public_model):
                destination,route_capacity,route_identity,route_priority=await self.smart.resolve(payload,request,scope,rid)
                payload=payload.model_copy(update={"model":destination})
            provider,variant_id=split_model(payload.model)
            if scope and payload.model not in scope:raise HTTPException(403,"API key cannot access this model")
            m=await self.get(provider)
            if variant_id:variant_for(m,variant_id)
            if route_identity is not None and self.smart.identity(m)!=route_identity:raise HTTPException(409,"Routing destination changed; request not submitted")
            if payload.webbridge.account and payload.webbridge.account!="default":
                target=await self.get(payload.webbridge.account)
                if not target.get("account_profile") or (target.get("source_model") or target["name"])!=(m.get("source_model") or m["name"]) or website_origin(target["url"])!=website_origin(m["url"]):
                    raise HTTPException(422,"Account does not belong to this model")
                if scope and target["name"] not in scope:raise HTTPException(403,"API key cannot access this account")
                m=target
            if m["status"]!="ready":
                raise HTTPException(409,f"Model '{m['name']}' is {m.get('status','unknown')}, not ready. Open WebBridge Model Studio, select this model, and run Validate.")
            try:
                payload.messages=jb.normalize_messages(payload.messages)
                from .agent_manager import mode_settings, DEFAULT_INSTRUCTIONS
                agent_mode=mode_settings()
                if agent_mode["enabled"]:
                    payload.messages=[{"role":"system","content":DEFAULT_INSTRUCTIONS+"\n"+agent_mode["instructions"]}]+payload.messages
                    await self.event("agent.intermediate",payload.model,detail="Agent instructions applied")

                protocol=jb.request_config(payload)
                if len(jb.dumps(payload.messages))>200000 or len(jb.dumps(payload.tools or []))>150000:raise jb.ProtocolError("Request exceeds browser prompt budget")
            except (ValueError,RecursionError) as e:
                await self.event("chat.request_rejected",m["name"],detail=str(e)[:200])
                raise HTTPException(422,str(e)[:200])
            structured=protocol["enabled"]
            protocol_context=structured or any(x["role"]=="tool" or x.get("tool_calls") for x in payload.messages)
            # Conversations are isolated by model AND caller credential. No plaintext history is retained.
            caller=hashlib.sha256((request.headers.get("authorization") or request.cookies.get("wb_session") or "").encode()).hexdigest()
            namespace=caller+":"+m["profile"]+(":"+payload.model if variant_id else "")+(":"+public_model if route_capacity is not None else "")
            def history_hash(messages):
                return hashlib.sha256(json.dumps(messages,ensure_ascii=False,separators=(",",":"),sort_keys=True).encode()).hexdigest()
            config=m.get("session") or {}
            private=payload.webbridge.private_chat or (not payload.webbridge.new_chat and config.get("strategy")=="private")
            mode="private" if private else "normal"
            if payload.webbridge.conversation_id:
                conversation=str(uuid5(NAMESPACE_URL,namespace+":"+mode+":"+payload.webbridge.conversation_id))
            else:
                cut=len(payload.messages)-1
                if payload.messages[-1]["role"]=="tool":
                    while cut>0 and payload.messages[cut-1]["role"]=="tool":cut-=1
                previous=self.conversation_history.get((namespace,mode,history_hash(payload.messages[:cut]))) if cut else None
                conversation=previous if isinstance(previous,str) else str(uuid4())
            retry_signature=(namespace,mode,history_hash(payload.messages))
            if not payload.webbridge.conversation_id and not payload.webbridge.new_chat and isinstance(previous,str):
                retry=self.preparation_retries.get(retry_signature)
                if retry and time.monotonic()-retry[1]<180:conversation=retry[0]
            if config.get("fresh_each_request"):
                if payload.webbridge.history_mode=="append":raise HTTPException(422,"Fresh session requires full transcript history")
                conversation=str(uuid4())
            prompt=payload.messages[-1]["content"]
            from .opencode_compat import eligible
            compat_active=agent_mode["compatibility"] and eligible(protocol)
            limit=200000 if compat_active else 50000
            total_chars=sum(len(x["content"] or "") for x in payload.messages)
            if not prompt.strip() or len(prompt)>limit or total_chars>limit:
                await self.event("chat.request_rejected",m["name"],detail=f"last={len(prompt)} · total={total_chars} · limit={limit}")
                raise HTTPException(422,f"Invalid prompt length (last={len(prompt)}, total={total_chars}, limit={limit})")
            created=int(datetime.now(timezone.utc).timestamp())
            include_reasoning=playground or payload.webbridge.include_reasoning
            from .activity import Activity
            activity_enabled=payload.webbridge.activity_summaries if payload.webbridge.activity_summaries is not None else agent_mode["activity_summaries"]
            activity=Activity(payload.messages)

            async def execute(on_delta=None,on_progress=None,get_published=None):
                queued=time.monotonic()
                site=(m["client_id"],website_origin(m["url"]))
                conversation_key=(namespace,mode,conversation)
                if self.scheduler.busy(self.locks[m["name"]],site,conversation_key) and on_progress:await on_progress({"phase":"queued","reasoning":"","stop":False})
                async with self.smart.scheduled(self.locks[m["name"]],site,conversation_key,payload.model,route_capacity,route_priority,exclusive=self.smart.config.recovery_coordination and bool((m.get("recovery") or {}).get("enabled") or (m.get("fallback") or {}).get("enabled"))):
                    await self.event("chat.queue",m["name"],rid,f"{round((time.monotonic()-queued)*1000)} ms")

                    latest=await self.get(m["name"])
                    if route_identity is not None:
                        group=self.smart.group(public_model)
                        if not self.smart.config.routing or not group or not any(x.model==payload.model for x in group.members) or self.smart.identity(latest)!=route_identity or payload.model not in self.smart.safe_models(await self.models(),scope):
                            raise HTTPException(409,"Routing destination or permission changed; request not submitted")
                    if latest["status"]!="ready": raise HTTPException(409,"Model configuration changed")
                    variant=variant_for(await self.get(provider),variant_id) if variant_id else None
                    workflows=latest.get("workflows",{})
                    requested=dict(payload.webbridge.actions)
                    config=latest.get("session") or {}
                    if payload.reasoning_effort is not None:
                        action="reasoning_"+payload.reasoning_effort
                        steps=workflows.get(action)
                        if not steps:
                            raise HTTPException(422,"Record the requested reasoning preset in Studio first: "+action)
                        if any(name.startswith("reasoning_") for name in requested):
                            raise HTTPException(422,"Use reasoning_effort or a reasoning action, not both")
                        requested[action]=""
                    prepared=[]
                    for action,value in requested.items():
                        steps=workflows.get(action)
                        if not steps and action=="new_chat" and "new_chat" in latest["elements"]:steps=[{"operation":"click","target":latest["elements"]["new_chat"]}]
                        if not steps or len(value)>5000:raise HTTPException(422,"Unknown or invalid model action: "+action)
                        prepared.append((steps,value,action))
                    # A new conversation owns a separate browser tab. Initialize only once.
                    if on_progress:await on_progress({"phase":"preparing","reasoning":"","stop":False})
                    open_started=time.monotonic()
                    opened=await self.rpc(latest,"conversation_open",{"conversation":conversation,"private":private,"account_profile":bool(latest.get("account_profile")),"rebuild_expired":len(payload.messages)>1 and payload.webbridge.history_mode!="append","home_url":config.get("home_url") or website_origin(latest["url"])+"/","workflows":workflows},timeout=135)
                    if not opened or not isinstance(opened.get("created"),bool):raise HTTPException(502,"Browser extension must be updated for conversation tabs")
                    if opened["created"]:await self.event("conversation.opened",m["name"],rid,"idle_reused="+str(bool(opened.get("idle_reused"))).lower()+f" · elapsed_ms={round((time.monotonic()-open_started)*1000)}")
                    message=prompt
                    if payload.webbridge.history_mode!="append" and not protocol_context:
                        message=jb.transcript_prompt(payload.messages)
                    if protocol_context:
                        # Keep exact caller tool-result IDs and definitions; never forward credentials.
                        prefix_key=(namespace,mode,conversation)
                        previous=self.conversation_prefixes.get(prefix_key)
                        messages=payload.messages
                        continuation=False
                        if payload.webbridge.history_mode=="append" and not opened["created"] and previous and previous[0]<len(messages) and history_hash(messages[:previous[0]])==previous[1]:
                            suffix=messages[previous[0]:]
                            if all(x["role"] in ("user","tool") for x in suffix):
                                messages=suffix;continuation=True
                        message=jb.prompt(messages,protocol,continuation=continuation)
                        from .opencode_compat import eligible,optimize
                        catalog_hash=history_hash(protocol["definitions"])
                        reuse_count=0
                        if compat_active:
                            original_size=len(message)
                            packed,compact=optimize(messages,protocol)
                            if payload.webbridge.history_mode!="append":packed=messages
                            reuse=bool(continuation and len(previous)>4 and previous[2]==catalog_hash and previous[3] and previous[4]<3)
                            if reuse:
                                compact["reuse_catalog"]=True
                                recent_names=set()
                                for row in payload.messages[-6:]:
                                    for call in row.get("tool_calls",[]):
                                        recent_names.add(call["function"]["name"])
                                compact["recent_tools"]=recent_names
                            candidate=jb.prompt(packed,compact,continuation=continuation)
                            if len(candidate)<original_size:
                                message=candidate
                                reuse_count=previous[4]+1 if reuse else 0
                            else:
                                reuse=False
                            await self.event("agent.compatibility",m["name"],rid,f"before={original_size} · after={len(message)} · tools={len(protocol['definitions'])} · catalog_reused={reuse}")

                        if compat_active and "execute" in protocol["definitions"]:
                            spec=protocol["definitions"]["execute"]
                            params=spec.get("parameters",{})
                            desc=spec.get("description","")
                            await self.event("agent.execute_contract",m["name"],rid,json.dumps({"properties":list(params.get("properties",{})),"required":params.get("required",[]),"mentions_search":bool(re.search(r"\bsearch\b",desc,re.I)),"mentions_discover":bool(re.search(r"\bdiscover\w*",desc,re.I)),"description_chars":len(desc)}))
                        await self.event("chat.prompt_prepared",m["name"],rid,f"chars={len(message)} · turns={len(messages)} · continuation={continuation}")
                        if len(message)>200000:raise HTTPException(422,"Structured request exceeds browser prompt budget")
                    if agent_mode["enabled"] and not protocol_context:
                        if payload.webbridge.history_mode!="append":
                            pass  # Full transcript already contains the agent instructions and current task.
                        else:
                            message="Follow these orchestration instructions: "+DEFAULT_INSTRUCTIONS+"\n"+agent_mode["instructions"]+"\n\nCURRENT USER REQUEST (answer this now):\n"+message
                    from .context_manager import compact as pack_context, choose_budget, ContextOverflow, requested_tools, size as context_size
                    context_budget=choose_budget(agent_mode,payload.model,provider)
                    context_report=None
                    context_source=payload.messages
                    initial_message=message
                    hydrated=set()
                    hydration_count=0
                    if context_budget:
                        try:
                            message,context_report=pack_context(context_source,protocol if protocol_context else None,context_budget,message)
                        except ContextOverflow as e:
                            await self.event("chat.context_overflow",m["name"],rid,str(e))
                            raise HTTPException(422,str(e)) from e
                        await self.event("chat.context_budget",m["name"],rid,jb.dumps(context_report))
                        if context_report["mode"]=="compact" and on_progress:
                            await on_progress({"phase":"compacting_context","reasoning":"","stop":False})
                    if payload.webbridge.history_mode!="append":
                        await self.event("chat.context_layout",m["name"],rid,
                            f"layout=task_user_history_tools_system · current_offset={message.find('CURRENT TASK')} · user_history_offset={message.find('PREVIOUS USER MESSAGES')} · system_offset={message.find('SYSTEM AND DEVELOPER INSTRUCTIONS')} · chars={len(message)}")
                    await self.event("chat.history_forwarded",m["name"],rid,f"mode={payload.webbridge.history_mode} · supplied_turns={len(payload.messages)} · forwarded_turns={len(context_source)-context_report['omitted_turns'] if context_report and context_report['mode']=='compact' else len(messages) if protocol_context else len(payload.messages) if payload.webbridge.history_mode!='append' else 1} · prompt_chars={len(message)}")
                    if len(message)>200000:raise HTTPException(422,"Conversation exceeds browser prompt budget; shorten the supplied history or use a destination with a larger context.")
                    for steps,value,action in prepared:
                        try:
                            await self.rpc(latest,"workflow",{"conversation":conversation,"steps":steps,"value":value,"action":action,"reasoning_preset":action.startswith("reasoning_"),"reasoning_verify":next(iter(workflows.get(action+"_confirm",[])),None) if action.startswith("reasoning_") else None,"allow_recovery":True},timeout=120,on_progress=on_progress)
                        except HTTPException as error:
                            if action.startswith("reasoning_") and "before click" in str(error.detail):
                                self.preparation_retries[retry_signature]=(conversation,time.monotonic())
                                while len(self.preparation_retries)>512:self.preparation_retries.pop(next(iter(self.preparation_retries)))
                            raise
                    if variant and variant["steps"]:
                        await self.rpc(latest,"workflow",{"conversation":conversation,"steps":variant["steps"],"value":"","action":"activate_model","reasoning_preset":True,"allow_recovery":False},timeout=120,on_progress=on_progress)
                    if on_progress:await on_progress({"phase":"preparing_message","reasoning":"","stop":False})
                    async def ask(text,delta=None,progress=None):
                        return await self.rpc(latest,"chat",{"conversation":conversation,"elements":latest["elements"],"prompt":text,"include_reasoning":include_reasoning,"allow_recovery":not bool(variant)},on_delta=delta,on_progress=progress,timeout=220 if (latest.get("recovery") or {}).get("enabled") or (latest.get("fallback") or {}).get("enabled") else 180)
                    stream_stats={"snapshots":0,"max_raw":0,"max_content":0,"mode":"none","attempt":0}
                    sent_prompt=message
                    async def structured_delta(snapshot):
                        if snapshot.strip()==sent_prompt.strip():
                            await self.event("chat.stream_echo_ignored",m["name"],rid,f"chars={len(snapshot)}")
                            return
                        stream_stats["snapshots"]+=1
                        stream_stats["max_raw"]=max(stream_stats["max_raw"],len(snapshot))
                        if protocol["format"]!="text" or not on_delta:return
                        mode,prefix=classify_stream(snapshot)
                        if mode!=stream_stats["mode"]:
                            stream_stats["mode"]=mode
                            await self.event("chat.stream_extract",m["name"],rid,f"attempt={stream_stats['attempt']} · mode={mode} · raw_chars={len(snapshot)} · content_chars={len(prefix)}")
                        stream_stats["max_content"]=max(stream_stats["max_content"],len(prefix))
                        if prefix:await on_delta((mode,prefix))
                    self.preparation_retries.pop(retry_signature,None)
                    answer=await ask(message,structured_delta if protocol_context and on_delta else on_delta,on_progress)
                    if protocol_context:
                        managed_repair=(agent_mode["enabled"] or compat_active) and agent_mode["auto_repair"]
                        # Explicit API opt-out always wins. The panel controls the default retry budget.
                        repair_limit=(min(3,agent_mode["repair_attempts"]) if managed_repair else protocol["repair"]) if protocol["repair"] else 0
                        if (agent_mode["enabled"] or compat_active) and not agent_mode["auto_repair"]:repair_limit=0
                        for attempt in range(repair_limit+1):
                            try:
                                while context_report and context_report["mode"]=="compact":
                                    requested_context=requested_tools(answer,protocol)
                                    if requested_context is None:break
                                    if get_published and get_published():raise jb.ProtocolError("Context request cannot follow published content")
                                    if hydration_count>=2 or set(requested_context)<=set(context_report["available_tools"]):
                                        raise jb.ProtocolError("Context definition request repeated or limit reached; answer using available definitions")
                                    hydrated.update(requested_context)
                                    hydration_count+=1
                                    message,context_report=pack_context(context_source,protocol,context_budget,initial_message,required_tools=hydrated)
                                    await self.event("chat.context_hydrate",m["name"],rid,jb.dumps({"attempt":hydration_count,"requested":requested_context,"report":context_report}))
                                    if on_progress:await on_progress({"phase":"loading_tool_schema","reasoning":"","stop":False})
                                    sent_prompt=message
                                    answer=await ask(message,structured_delta if on_delta else None,on_progress)
                                result,source=jb.normalize_answer(answer,protocol)
                                if context_report and context_report["mode"]=="compact":
                                    missing={c["function"]["name"] for c in result.get("tool_calls",[])}-set(context_report["available_tools"])
                                    if missing:
                                        hydrated.update(missing)
                                        raise jb.ProtocolError("Tool "+sorted(missing)[0]+" definition was deferred; reload its full schema before proposing a call")
                                published=get_published() if get_published else ""
                                if published and not (result.get("content") or "").startswith(published):
                                    raise jb.ProtocolError("Response changed already-streamed content; preserve the exact prefix")
                                await self.event("json_bridge."+("accepted" if not attempt else "repaired"),m["name"],rid,source+f" · attempt={attempt}")
                                break
                            except ContextOverflow as e:
                                await self.event("chat.context_overflow",m["name"],rid,str(e))
                                raise HTTPException(422,str(e)) from e
                            except (jb.ProtocolError,RecursionError) as e:
                                await self.event("json_bridge.rejected",m["name"],rid,f"attempt={attempt} · {str(e)[:160]} · answer_chars={len(answer)}")
                                if attempt>=repair_limit:
                                    self.conversation_prefixes.pop((namespace,mode,conversation),None)
                                    raise HTTPException(502,"Structured response could not be repaired: "+str(e)[:160])
                                published=get_published() if get_published else ""
                                correction=jb.corrective_prompt(protocol,str(e)[:160],agent_mode["repair_instructions"],attempt+1,published,answer) if managed_repair else jb.repair_prompt(protocol,str(e)[:160])
                                if context_budget and (context_report and context_report["mode"]=="compact" or context_size(correction)>context_budget):
                                    if str(e).startswith("Tool "):
                                        tool_name=str(e).split(" ",2)[1]
                                        if tool_name in protocol["definitions"]:hydrated.add(tool_name)
                                    try:
                                        correction,context_report=pack_context(context_source,protocol,context_budget,initial_message,required_tools=hydrated,repair_reason=str(e)[:160],published=published,repair_instructions=agent_mode["repair_instructions"] if managed_repair else None)
                                    except ContextOverflow as overflow:
                                        await self.event("chat.context_overflow",m["name"],rid,str(overflow))
                                        raise HTTPException(422,str(overflow)) from overflow
                                    await self.event("chat.context_repair_budget",m["name"],rid,jb.dumps(context_report))
                                await self.event("json_bridge.repair",m["name"],rid,f"attempt={attempt+1}/{repair_limit} · chars={len(correction)} · reason={str(e)[:160]}")
                                if on_progress:await on_progress({"phase":"repairing","reasoning":"","stop":False})
                                stream_stats["attempt"]=attempt+1
                                sent_prompt=correction
                                answer=await ask(correction,structured_delta if on_delta else None,on_progress)
                                # A failed catalog recall triggers full definitions on the next request.
                                reuse_count=3
                    else:
                        result={"role":"assistant","content":answer,"finish_reason":"stop"}
                    if protocol_context:
                        await self.event("chat.stream_summary",m["name"],rid,f"snapshots={stream_stats['snapshots']} · raw_max={stream_stats['max_raw']} · extracted_max={stream_stats['max_content']} · mode={stream_stats['mode']} · published={len(get_published() if get_published else '')} · final_content={len(result.get('content') or '')} · tools={len(result.get('tool_calls') or [])}")
                    historical={k:v for k,v in result.items() if k not in ("finish_reason","refusal")}
                    if protocol_context:
                        rows=payload.messages+[historical]
                        self.conversation_prefixes[(namespace,mode,conversation)]=(len(rows),history_hash(rows),catalog_hash,compat_active,reuse_count)
                        while len(self.conversation_prefixes)>512:self.conversation_prefixes.pop(next(iter(self.conversation_prefixes)))
                    if not payload.webbridge.conversation_id:
                        signature=(namespace,mode,history_hash(payload.messages+[historical]))
                        previous=self.conversation_history.get(signature)
                        self.conversation_history[signature]=conversation if previous in (None,conversation) and signature not in self.conversation_history else (conversation if previous==conversation else False)
                        while len(self.conversation_history)>512:self.conversation_history.pop(next(iter(self.conversation_history)))
                    return result
            execute_inner=execute
            async def execute(*args,**kwargs):
                outcome="cancelled"
                try:
                    result=await execute_inner(*args,**kwargs)
                    outcome="done"
                    return result
                except asyncio.CancelledError:raise
                except Exception:
                    outcome="error"
                    raise
                finally:
                    await self.event("smart.request."+outcome,public_model,rid,f"{round((time.monotonic()-request_started)*1000)} ms")
            if not payload.stream:
                reasoning=""
                summaries=[activity.incoming(payload.messages)] if activity_enabled else []
                async def observe(progress):
                    nonlocal reasoning
                    reasoning=progress["reasoning"] or reasoning
                    if activity_enabled:summaries.append(activity.phase(progress))
                result=await execute(on_progress=observe)
                finish=result.pop("finish_reason")
                if activity_enabled:summaries.append(activity.calls(result.get("tool_calls",[])))
                combined="".join(summaries)+(reasoning if include_reasoning else "")
                if combined:result["reasoning_content"]=combined
                return {"id":rid,"object":"chat.completion","created":created,"model":public_model if route_capacity is not None else payload.model if variant_id else m["name"],"choices":[{"index":0,"message":result,"finish_reason":finish}]}
            # Live append-only deltas are the default, including reasoning presets.
            # Explicit buffered mode remains available for clients that request it.
            buffered=not playground and payload.webbridge.stream_mode=="buffered"
            async def stream():
                q=asyncio.Queue(maxsize=32)
                structured_live=AppendOnly(stability=0,markdown=False,confirm_first=False)
                first_content=True
                emitted_chunks=0
                emitted_chars=0
                stream_started=time.monotonic()
                first_wire_content=True
                await self.event("chat.stream_open",m["name"],rid,f"structured={protocol_context} · buffered={buffered} · format={protocol['format']}")
                async def delta(s):
                    nonlocal first_content
                    if protocol_context:
                        if buffered:return
                        mode,snapshot=s
                        structured_live.stability=16 if mode=="json_content" else 32
                        part=structured_live.update(snapshot)
                        if part:
                            await q.put(("structured_part",part))
                            if first_content:
                                first_content=False
                                await self.event("chat.stream_content",m["name"],rid,f"first_chars={len(part)} · source={mode} · snapshot_chars={len(snapshot)}")
                    else:await q.put(("delta",s))
                async def progress(s): await q.put(("progress",s))
                async def work():
                    try: await q.put(("done",await execute(delta,progress,lambda:structured_live.sent)))
                    except Exception as e:
                        if isinstance(e,HTTPException):
                            message=str(e.detail)
                            code={409:"browser_error",422:"invalid_request",429:"queue_full",503:"browser_offline",504:"timeout"}.get(e.status_code,"server_error")
                            if message.startswith("Structured response"):code="invalid_model_response"
                        else:
                            import logging
                            logging.getLogger("webbridge").exception("Chat execution failed %s",rid)
                            message="Internal execution failure; see WebBridge Debug Center."
                            code="internal_error"
                        await self.event("chat.api_error",m["name"],rid,f"{code} · {message[:300]}")
                        await q.put(("error",(code,message)))
                task=asyncio.create_task(work())
                sent="";reasoning="";content_stream=AppendOnly(stability=32);reason_stream=AppendOnly(stability=32)
                async def mark_first_wire():
                    nonlocal first_wire_content
                    if first_wire_content:
                        first_wire_content=False
                        await self.event("smart.request.ttft",public_model,rid,f"{round((time.monotonic()-request_started)*1000)} ms")
                def chunk(content=None,finish=None,reason=None,extra=None):
                    d={"reasoning_content":reason} if reason is not None else {"content":content} if content is not None else ({} if finish else {"role":"assistant"})
                    if extra:d.update(extra)
                    return "data: "+json.dumps({"id":rid,"object":"chat.completion.chunk","created":created,"model":public_model if route_capacity is not None else payload.model if variant_id else m["name"],"choices":[{"index":0,"delta":d,"finish_reason":finish}]})+"\n\n"
                try:
                    yield chunk()
                    if activity_enabled and not buffered:
                        line=activity.incoming(payload.messages)
                        if line:yield chunk(reason=line)
                    while True:
                        try: kind,value=await asyncio.wait_for(q.get(),15)
                        except TimeoutError:
                            yield ": heartbeat\n\n"; continue
                        if kind=="error":
                            code,message=value
                            yield "data: "+json.dumps({"error":{"message":f"[{m['name']}] {message} (request {rid})","type":"server_error","code":code,"param":None}})+"\n\n"; break
                        if kind=="structured_part":
                            content_stream.sent+=value
                            emitted_chunks+=1
                            emitted_chars+=len(value)
                            if emitted_chunks==1:
                                await self.event("chat.stream_sse_first",m["name"],rid,f"chars={len(value)} · elapsed_ms={round((time.monotonic()-stream_started)*1000)}")
                            await mark_first_wire()
                            yield chunk(value)
                            continue
                        if kind=="progress":
                            if not playground and not buffered:
                                yield ": webbridge phase="+str(value.get("phase","waiting"))+"\n\n"
                            reasoning=value["reasoning"] or reasoning
                            if activity_enabled and not buffered:
                                line=activity.phase(value)
                                if line:yield chunk(reason=line)
                            if playground:
                                yield "data: "+json.dumps({"webbridge_progress":value})+"\n\n"
                            elif include_reasoning and not buffered and not protocol_context and reasoning:
                                part=reason_stream.update(reasoning)
                                if part:yield chunk(reason=part)
                            continue
                        if kind=="done":
                            result=value
                            if protocol_context:

                                try:
                                    part=content_stream.update(result.get("content") or "",final=True)
                                except ValueError:
                                    yield "data: "+json.dumps({"error":{"message":"Structured content changed after streaming","type":"stream_correction"}})+"\n\n";break
                                if part:await mark_first_wire();yield chunk(part)
                                if result.get("refusal"):yield chunk(extra={"refusal":result["refusal"]})
                                if activity_enabled:
                                    line=activity.calls(result.get("tool_calls",[]))
                                    if line:
                                        await self.event("chat.activity_tools",m["name"],rid,", ".join(c["function"]["name"] for c in result["tool_calls"]))
                                        yield chunk(reason=line)
                                for index,call in enumerate(result.get("tool_calls",[])):
                                    await mark_first_wire()
                                    yield chunk(extra={"tool_calls":[{"index":index,**call}]})
                                yield chunk(finish=result["finish_reason"]);break
                            value=result["content"]
                        if buffered and kind=="delta":continue
                        if protocol_context and kind=="delta":
                            part=content_stream.update(value)
                            if part:await mark_first_wire();yield chunk(part)
                            continue
                        if playground:
                            if not value.startswith(sent):
                                yield "data: "+json.dumps({"webbridge_snapshot":value})+"\n\n"
                                sent=value
                            if len(value)>len(sent):
                                await mark_first_wire();yield chunk(value[len(sent):]);sent=value
                        else:
                            try:
                                if kind=="done" and include_reasoning:
                                    try:part=reason_stream.update(reasoning,final=True)
                                    except ValueError:part=""
                                    if part:yield chunk(reason=part)
                                part=content_stream.update(value,final=kind=="done")
                                if part:await mark_first_wire();yield chunk(part)
                            except ValueError as e:
                                await self.event("stream.correction",m["name"],detail=str(e))
                                yield "data: "+json.dumps({"error":{"message":str(e),"type":"stream_correction"}})+"\n\n";break
                        if kind=="done":
                            yield chunk(finish=result["finish_reason"]);break
                    await self.event("chat.stream_sse_end",m["name"],rid,f"live_chunks={emitted_chunks} · live_chars={emitted_chars} · elapsed_ms={round((time.monotonic()-stream_started)*1000)}")
                    yield "data: [DONE]\n\n"
                finally:
                    task.cancel()
                    await asyncio.gather(task,return_exceptions=True)
            return StreamingResponse(stream(),media_type="text/event-stream",headers={"Cache-Control":"no-cache","X-Accel-Buffering":"no"})
