"""Opt-in routing, admission and measured observability for one Bridge process.

Persist configuration and affinity in the existing SQL database. Never replay a
chat RPC or infer non-submission from error strings or a disconnected browser.
"""
import asyncio
import hashlib
import json
import math
import time
from collections import Counter, defaultdict, deque
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Literal
from uuid import uuid4

from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import text

from .providers import visible_models, split_model
from urllib.parse import urlsplit


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Member(Strict):
    model: str = Field(min_length=1, max_length=161)
    weight: int = Field(default=1, ge=1, le=100)
    priority: int = Field(default=0, ge=0, le=100)
    capacity: int = Field(default=2, ge=1, le=20)


class Group(Strict):
    id: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,71}$")
    strategy: Literal["round_robin", "weighted", "least_busy", "lowest_latency", "adaptive"] = "adaptive"
    members: list[Member] = Field(min_length=1, max_length=50)
    min_success_rate: float | None = Field(default=None,ge=0,le=1,allow_inf_nan=False)
    max_latency_ms: int | None = Field(default=None,ge=1,le=300000)
    min_samples: int = Field(default=5,ge=1,le=100)
    require_measured: bool = False

    @model_validator(mode="after")
    def unique(self):
        if len({m.model for m in self.members}) != len(self.members):
            raise ValueError("Duplicate group destination")
        return self


class EngineConfig(Strict):
    routing: bool = False
    circuit_breaker: bool = False
    smart_queue: bool = False
    adaptive_idle: bool = False
    health_monitor: bool = False
    incident_center: bool = False
    failover: bool = False
    resource_manager: bool = False
    recovery_coordination: bool = False
    self_healing: bool = False
    session_monitor: bool = False
    revision: int = Field(default=0,ge=0)
    queue_limit: int = Field(default=32, ge=1, le=500)
    queue_timeout: int = Field(default=30, ge=1, le=300)
    queue_aging_seconds: int = Field(default=5,ge=1,le=60)
    failure_threshold: int = Field(default=3, ge=1, le=20)
    cooldown_seconds: int = Field(default=60, ge=5, le=3600)
    idle_target_limit: int = Field(default=2, ge=0, le=20)
    browser_tab_limit: int = Field(default=20, ge=1, le=200)
    groups: list[Group] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def unique_groups(self):
        if len({g.id for g in self.groups}) != len(self.groups):
            raise ValueError("Duplicate virtual model")
        return self


def percentile(values, p):
    if not values:
        return None
    return round(sorted(values)[max(0, math.ceil(len(values)*p)-1)], 2)


def distribution(values):
    return {"samples": len(values), **{f"p{int(p*100)}": percentile(values, p) for p in (.5,.95,.99)}}


class Engine:
    def __init__(self, bridge):
        self.bridge = bridge
        self.lock = asyncio.Lock()
        self.config = EngineConfig()
        self.active = Counter()
        self.queued = Counter()
        self.samples = defaultdict(lambda: deque(maxlen=100))
        self.breakers = {}
        self.probe_owners={}
        self.demand=defaultdict(lambda:deque(maxlen=200))
        self.turn = Counter()
        self.last_health = {}
        self.monitor_task = None
        self.on_config_change=None

    async def load(self):
        async with self.bridge.sessions() as db:
            row = (await db.execute(text("SELECT config FROM smart_engine_config WHERE id=1"))).first()
        self.config = EngineConfig.model_validate_json(row[0]) if row else EngineConfig()
        return self.config

    @staticmethod
    def safe_models(models,scope):
        def site(m):
            u=urlsplit(m["url"])
            return (m["client_id"],u.scheme,u.hostname,u.port or (443 if u.scheme=="https" else 80))
        accounts=defaultdict(set);profiles=defaultdict(set)
        for m in models:
            profiles[site(m)].add(m["profile"])
            if m.get("account_profile"):accounts[site(m)].add(m["profile"])
        return {name:m for m in models
                if not accounts[site(m)] or accounts[site(m)]=={m["profile"]} and profiles[site(m)]=={m["profile"]}
                for name in visible_models(m,scope)}

    @staticmethod
    def identity(model):
        return hashlib.sha256(json.dumps([model["client_id"],model["profile"],model.get("account_profile"),model.get("source_model"),model.get("url"),(model.get("session") or {}).get("strategy")],sort_keys=True).encode()).hexdigest()

    async def save(self, config):
        models = await self.bridge.models()
        if any(m["name"] == "virtual" for m in models) and config.groups:
            raise HTTPException(409, "Existing provider virtual conflicts with reserved namespace")
        # Explicit account destinations are permitted only on isolated client/origin
        # pairs. Request-side account overrides are prohibited for virtual models.
        registered=self.safe_models(models,[])
        previous={(g.id,m.model) for g in self.config.groups for m in g.members}
        for group in config.groups:
            for member in group.members:
                if member.model not in registered and (group.id,member.model) not in previous:
                    raise HTTPException(422, "Destination must be validated and account-isolated: "+member.model)
        async with self.lock:
            if config.revision!=self.config.revision:raise HTTPException(409,"Smart Engine settings changed; reload")
            config=config.model_copy(update={"revision":config.revision+1})
            async with self.bridge.sessions() as db:
                await db.execute(text("INSERT INTO smart_engine_config(id,config) VALUES (1,:config) ON CONFLICT(id) DO UPDATE SET config=excluded.config"), {"config":config.model_dump_json()})
                await db.commit()
            self.config = config
            self.turn=Counter({k:v for k,v in self.turn.items() if k in {g.id for g in config.groups}})
        if self.on_config_change:await self.on_config_change()
        return config

    def group(self, model):
        return next((g for g in self.config.groups if model == "virtual/"+g.id), None)

    def virtual_ids(self, models, scope):
        if not self.config.routing:
            return []
        if any(m["name"]=="virtual" for m in models):return []
        eligible=self.safe_models(models,scope)
        return ["virtual/"+g.id for g in self.config.groups
                if (not scope or "virtual/"+g.id in scope) and any(m.model in eligible for m in g.members)]

    def breaker_state(self, model):
        failures, opened, probe = self.breakers.get(model,(0,0,False))
        if not self.config.circuit_breaker or failures < self.config.failure_threshold:
            return "closed"
        return "open" if time.monotonic() < opened+self.config.cooldown_seconds or probe else "half-open"

    def record(self, model, success, elapsed, count_failure=True):
        if success or count_failure:self.samples[model].append((success, elapsed))
        self.demand[model].append(time.monotonic())
        failures, opened, probe = self.breakers.get(model,(0,0,False))
        if success:
            self.breakers.pop(model,None)
        elif count_failure:
            failures += 1
            self.breakers[model]=(failures,time.monotonic() if failures>=self.config.failure_threshold else opened,False)
        elif probe:
            self.breakers[model]=(failures,opened,False)

    def stats(self, model):
        samples = self.samples.get(model,())
        times = [elapsed for ok,elapsed in samples if ok]
        return {"success_rate": sum(ok for ok,_ in samples)/len(samples) if samples else None,
                "latency": distribution(times), "samples":len(samples),
                "active":self.active[model], "queued":self.queued[model],
                "circuit":self.breaker_state(model)}

    def choose(self, group, candidates):
        priority = min(m.priority for m in candidates)
        candidates = [m for m in candidates if m.priority==priority]
        strategy=group.strategy
        if strategy in ("round_robin","weighted"):
            weights=[m.weight if strategy=="weighted" else 1 for m in candidates]
            index=self.turn[group.id]%sum(weights)
            self.turn[group.id]+=1
            for member,weight in zip(candidates,weights):
                if index<weight:return member
                index-=weight
        def score(m):
            stat=self.stats(m.model)
            load=(stat["active"]+stat["queued"])/m.capacity
            latency=stat["latency"]["p50"]
            if strategy=="least_busy":return (load, m.model)
            if strategy=="lowest_latency":return (latency is None, latency or 0,load,m.model)
            # Unknown measurement is labelled unknown; exploration is deterministic.
            return (load*2+(latency or 0)/10000+(1-stat["success_rate"])*4
                    if stat["success_rate"] is not None else load*2, m.model)
        return min(candidates,key=score)

    async def resolve(self, payload, request, scope, request_id=None):
        alias=payload.model
        group=self.group(alias)
        if not self.config.routing or not group:
            raise HTTPException(404,"Virtual model is disabled or unknown")
        if scope and alias not in scope:
            raise HTTPException(403,"API key cannot access virtual model")
        if not payload.webbridge.conversation_id:
            raise HTTPException(422,"Virtual model requires webbridge.conversation_id for persistent session affinity")
        if payload.webbridge.account not in (None,"default"):
            raise HTTPException(422,"Use a physical model for explicit account selection")
        caller=hashlib.sha256((request.headers.get("authorization") or request.cookies.get("wb_session") or "").encode()).hexdigest()
        affinity=hashlib.sha256(json.dumps([caller,alias,payload.webbridge.conversation_id,payload.webbridge.private_chat],separators=(",",":")).encode()).hexdigest()
        models=await self.bridge.models()
        if any(m["name"]=="virtual" for m in models):raise HTTPException(409,"Physical provider conflicts with virtual namespace")
        model_map=self.safe_models(models,scope)
        async with self.lock:
            if not self.config.routing or self.group(alias)!=group:raise HTTPException(409,"Routing configuration changed; retry")
            async with self.bridge.sessions() as db:
                row=(await db.execute(text("SELECT destination,identity FROM smart_engine_affinity WHERE id=:id"),{"id":affinity})).first()
                allowed=[m for m in group.members if m.model in model_map]
                def identity(name):
                    return self.identity(model_map[name])
                def exclusion(member):
                    model=model_map[member.model]
                    connection=self.bridge.registry.items.get(model["client_id"])
                    if connection is None:return "offline"
                    heartbeat=getattr(connection,"last_heartbeat",None)
                    if heartbeat and (datetime.now(timezone.utc)-heartbeat).total_seconds()>45:return "stale_heartbeat"
                    if self.breaker_state(member.model)=="open":return "circuit_open"
                    if self.active[member.model]+self.queued[member.model]>=member.capacity:return "capacity"
                    if payload.reasoning_effort and not model.get("workflows",{}).get("reasoning_"+payload.reasoning_effort):return "unsupported_reasoning"
                    if not all(a in model.get("workflows",{}) for a in payload.webbridge.actions):return "unsupported_action"
                    stat=self.stats(member.model)
                    if stat["samples"]<group.min_samples:
                        if group.require_measured:return "insufficient_samples"
                    else:
                        if group.min_success_rate is not None and stat["success_rate"]<group.min_success_rate:return "success_policy"
                        if group.max_latency_ms is not None and stat["latency"]["p50"] is not None and stat["latency"]["p50"]>group.max_latency_ms:return "latency_policy"
                    return None
                excluded={m.model:exclusion(m) for m in allowed}
                def available(member):return excluded[member.model] is None
                if row:
                    member=next((m for m in allowed if m.model==row[0]),None)
                    if not member or row[1]!=identity(row[0]):
                        raise HTTPException(409,"Session affinity destination changed or is no longer authorized; start a new conversation ID")
                    if not available(member):
                        raise HTTPException(503,"Session affinity destination unavailable; automatic replay prohibited")
                    reason="session_affinity"
                else:
                    # Failover is confined to the initial, pre-dispatch priority tier.
                    # Existing affinities never move, even after an explicit not_clicked.
                    compatible=[m for m in allowed if (not payload.reasoning_effort or model_map[m.model].get("workflows",{}).get("reasoning_"+payload.reasoning_effort)) and all(a in model_map[m.model].get("workflows",{}) for a in payload.webbridge.actions)]
                    preferred=min((m.priority for m in compatible),default=0)
                    candidates=[m for m in compatible if available(m)]
                    if not self.config.failover:candidates=[m for m in candidates if m.priority==preferred]
                    if not candidates:
                        raise HTTPException(503,"No eligible virtual model destination")
                    member=self.choose(group,candidates)
                    reason="pre_dispatch_failover" if member.priority>preferred else group.strategy
                    count=(await db.execute(text("SELECT COUNT(*) FROM smart_engine_affinity"))).scalar_one()
                    if count>=100000:raise HTTPException(503,"Affinity store capacity reached")
                    await db.execute(text("INSERT INTO smart_engine_affinity(id,destination,identity) VALUES (:id,:dest,:identity) ON CONFLICT(id) DO NOTHING"),
                        {"id":affinity,"dest":member.model,"identity":identity(member.model)})
                    persisted=(await db.execute(text("SELECT destination,identity FROM smart_engine_affinity WHERE id=:id"),{"id":affinity})).first()
                    if persisted[0]!=member.model or persisted[1]!=identity(member.model):
                        raise HTTPException(409,"Concurrent affinity allocation; retry without resubmitting")
                    await db.commit()
        await self.bridge.event("routing.decision",alias,request_id,detail=json.dumps({"destination":member.model,"reason":reason,"eligible":len(allowed),"capacity":member.capacity,"excluded":{k:v for k,v in excluded.items() if v},"active":self.active[member.model],"queued":self.queued[member.model],"priority":member.priority}))
        if reason=="pre_dispatch_failover":await self.bridge.event("routing.failover",alias,request_id,detail="No browser request dispatched to preferred tier")
        return member.model,member.capacity,identity(member.model),member.priority

    @asynccontextmanager
    async def admission(self, model, capacity=None):
        config=self.config
        owner=object()
        async with self.lock:
            if capacity is not None and self.active[model]+self.queued[model]>=capacity:
                raise HTTPException(429,"Destination capacity reached; request not submitted")
            if config.smart_queue and sum(self.queued.values())>=config.queue_limit:
                raise HTTPException(429,"Smart queue full; request not submitted")
            if capacity is not None and self.breaker_state(model)=="open":
                raise HTTPException(503,"Circuit open; request not submitted")
            if capacity is not None and self.breaker_state(model)=="half-open":
                failures,opened,_=self.breakers[model]
                self.breakers[model]=(failures,opened,True)
                self.probe_owners[model]=owner
            self.queued[model]+=1
        ticket={"queued":True}
        try:
            yield ticket
        finally:
            async with self.lock:
                if ticket["queued"]:
                    self.queued[model]-=1
                    if not self.queued[model]:self.queued.pop(model,None)
                if self.probe_owners.get(model) is owner:
                    self.probe_owners.pop(model,None)
                    if self.breakers.get(model,(0,0,False))[2]:
                        f,o,_=self.breakers[model];self.breakers[model]=(f,o,False)

    @asynccontextmanager
    async def scheduled(self, gate, site, key, model, capacity=None,priority=50,exclusive=False):
        if not (self.config.smart_queue or capacity is not None):
            async with self.bridge.scheduler.run(gate,site,key,exclusive=exclusive):
                self.active[model]+=1
                start=time.monotonic()
                try:yield
                except asyncio.CancelledError:raise
                except Exception as exc:
                    self.record(model,False,(time.monotonic()-start)*1000,getattr(exc,"status_code",500)>=500)
                    raise
                else:self.record(model,True,(time.monotonic()-start)*1000)
                finally:
                    self.active[model]-=1
                    if not self.active[model]:self.active.pop(model,None)
            return
        async with self.admission(model,capacity) as ticket:
            cm=self.bridge.scheduler.run(gate,site,key,priority if self.config.smart_queue else 50,self.config.queue_aging_seconds,exclusive)
            try:
                await asyncio.wait_for(cm.__aenter__(),self.config.queue_timeout)
            except TimeoutError:
                raise HTTPException(429,"Smart queue timeout; request not submitted")
            self.queued[model]-=1
            if not self.queued[model]:self.queued.pop(model,None)
            ticket["queued"]=False
            self.active[model]+=1
            start=time.monotonic()
            try:
                yield
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                status=getattr(exc,"status_code",500)
                self.record(model,False,(time.monotonic()-start)*1000,status>=500 or status==409)
                raise
            else:
                self.record(model,True,(time.monotonic()-start)*1000)
            finally:
                self.active[model]-=1
                if not self.active[model]:self.active.pop(model,None)
                await cm.__aexit__(None,None,None)

    async def monitor(self, drain):
        while True:
            await asyncio.sleep(30)
            if not (self.config.health_monitor or self.config.self_healing or self.config.session_monitor) or drain.draining:
                continue
            try:
                models=await self.bridge.models()
                self.last_health={k:v for k,v in self.last_health.items() if k in {m["name"] for m in models}}
                for model in models:
                    if drain.draining or not (self.config.health_monitor or self.config.self_healing or self.config.session_monitor):break
                    name=model["name"];gate=self.bridge.locks[name]
                    connection=self.bridge.registry.items.get(model["client_id"])
                    if not connection:
                        self.last_health[name]={"status":"offline","checked_at":datetime.now(timezone.utc).isoformat()}
                        continue
                    if gate.locked() or model.get("status")!="ready":continue
                    try:
                        async with gate:
                            if drain.draining:break
                            # Existing profile tab only. The health RPC never submits.
                            latest=await self.bridge.get(name)
                            if self.identity(latest)!=self.identity(model):continue
                            result=await self.bridge.rpc(latest,"health",{"suggest":self.config.self_healing,"session_probe":self.config.session_monitor},timeout=10)
                        self.last_health[name]={"status":"possible_login_required" if result.get("session_status")=="possible_login_required" else result.get("status","unknown"),"elements":result.get("elements",{}),"suggestions":result.get("suggestions",{}),"checked_at":datetime.now(timezone.utc).isoformat()}
                    except HTTPException as exc:
                        self.last_health[name]={"status":"unavailable","checked_at":datetime.now(timezone.utc).isoformat()}
                        await self.bridge.event("smart.health_unavailable",name,detail="Read-only profile health check unavailable")
            except asyncio.CancelledError:raise
            except Exception:
                import logging
                logging.getLogger(__name__).exception("Smart monitor failed")

    async def metrics(self):
        async with self.bridge.sessions() as db:
            rows=(await db.execute(text("SELECT timestamp,stage,model,request_id,detail FROM execution_events ORDER BY timestamp DESC LIMIT 5000"))).mappings().all()
        import re
        buckets=defaultdict(list);counts=Counter();routing=Counter();incidents=[];decisions=[];warm=[];cold=[]
        for row in rows:
            stage=row["stage"];detail=row["detail"] or ""
            counts[stage]+=1
            match=re.search(r"^([0-9]+) ms",detail)
            if match and stage in ("chat.done","chat.queue","conversation_open.done","smart.request.done","smart.request.error","smart.request.ttft"):
                buckets[stage].append(int(match.group(1)))
            if stage=="chat.stream_sse_first":
                match=re.search(r"elapsed_ms=([0-9]+)",detail)
                if match:buckets[stage].append(int(match.group(1)))
            if stage=="conversation.opened":
                elapsed=re.search(r"elapsed_ms=([0-9]+)",detail)
                if elapsed:(warm if "idle_reused=true" in detail else cold).append(int(elapsed.group(1)))
            if stage=="routing.decision":
                try:
                    d=json.loads(detail);routing[d["destination"]]+=1
                    if len(decisions)<50:decisions.append({"timestamp":row["timestamp"],"model":row["model"],"request_id":row["request_id"],**d})
                except (ValueError,KeyError):pass
            if self.config.incident_center and len(incidents)<50 and ("failed" in stage or "error" in stage or "timeout" in stage):
                # Do not expose response content or raw request text.
                lower=detail.lower()
                category=("connection" if "offline" in lower or "disconnect" in lower else "selector" if "element not found" in lower or "locator" in lower else "structured_output" if "json" in lower or "structured" in lower else "submission" if "composer" in lower or "send" in lower else "queue" if "queue" in lower or "capacity" in lower else "timeout" if "timeout" in stage or "timed out" in lower else "execution")
                incidents.append({**{k:row[k] for k in ("timestamp","stage","model","request_id")},"category":category})
        total=counts["chat.done"]+counts["chat.failed"]+counts["chat.timeout"]
        opened=[r for r in rows if r["stage"]=="conversation.opened"]
        hits=sum("idle_reused=true" in (r["detail"] or "") for r in opened)
        duration=0
        if len(rows)>1:
            try:duration=(datetime.fromisoformat(rows[0]["timestamp"])-datetime.fromisoformat(rows[-1]["timestamp"])).total_seconds()
            except ValueError:pass
        models=await self.bridge.models()
        api_total=counts["smart.request.done"]+counts["smart.request.error"]
        model_stats={}
        for m in models:
            connected=m["client_id"] in self.bridge.registry.items
            for name in visible_models(m,[]):
                stat=self.stats(name)
                stat["health_score"]=round(stat["success_rate"]*100,1) if connected and stat["success_rate"] is not None else (0 if not connected else None)
                model_stats[name]=stat
        return {"window_events":len(rows),"window_seconds":duration,
            "browser_rpc_latency_ms":distribution(buckets["chat.done"]),
            "queue_ms":distribution(buckets["chat.queue"]),
            "ttft_ms":distribution(buckets["smart.request.ttft"]),"legacy_structured_ttft_ms":distribution(buckets["chat.stream_sse_first"]),
            "api_execution_latency_ms":distribution(buckets["smart.request.done"]),"api_execution_success_rate":counts["smart.request.done"]/api_total if api_total else None,"api_execution_count":api_total,"api_execution_cancelled":counts["smart.request.cancelled"],"api_execution_throughput_per_min":api_total*60/duration if duration>0 else None,
            "conversation_open_ms":distribution(buckets["conversation_open.done"]),
            "browser_chat_success_rate":counts["chat.done"]/total if total else None,
            "browser_chat_completed":total,"browser_chat_throughput_per_min":total*60/duration if duration>0 else None,
            "idle_hits":hits,"idle_misses":len(opened)-hits,"idle_time_savings_ms":percentile(cold,.5)-percentile(warm,.5) if cold and warm else None,"idle_warm_ms":distribution(warm),"idle_cold_ms":distribution(cold),
            "routing_distribution":dict(routing),"decisions":decisions,"incidents":incidents,
            "failover_rate":counts["routing.failover"]/counts["routing.decision"] if counts["routing.decision"] else None,"models":model_stats,
            "browser_resources":[{"id":cid,"tabs":c.tab_count,"last_heartbeat":c.last_heartbeat.isoformat()} for cid,c in self.bridge.registry.items.items()],
            "health":self.last_health}

    def register(self, app, admin):
        auth=[Depends(admin)]
        @app.get("/api/smart-engine",dependencies=auth)
        async def get_engine():return self.config.model_dump()
        @app.put("/api/smart-engine",dependencies=auth)
        async def update_engine(config:EngineConfig):return (await self.save(config)).model_dump()
        @app.get("/api/smart-engine/metrics",dependencies=auth)
        async def metrics():return await self.metrics()
