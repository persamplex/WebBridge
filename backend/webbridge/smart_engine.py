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

from .providers import visible_models, split_model, destination
from urllib.parse import urlsplit


TIERS=("fast","medium","heavy")

class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Member(Strict):
    model: str = Field(min_length=1, max_length=161)
    reasoning_effort: Literal["none","minimal","low","medium","high","xhigh"] | None = None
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
    # Same-tier retry after preparation failed; does not change initial
    # selection, enable global health failover, or cross tiers.
    preparation_failover: bool = False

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
    health_interval_seconds: int = Field(default=300,ge=30,le=86400)
    health_timeout_seconds: int = Field(default=30,ge=5,le=120)
    incident_center: bool = False
    failover: bool = False
    health_aware_routing: bool = True
    cross_tier_fallback: bool = True
    health_stale_seconds: int = Field(default=900,ge=30,le=86400)
    unhealthy_retry_seconds: int = Field(default=60,ge=15,le=3600)
    allow_unknown_health: bool = True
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
        self.tool_samples=defaultdict(lambda:deque(maxlen=100))
        self.breakers = {}
        self.probe_owners={}
        self.demand=defaultdict(lambda:deque(maxlen=200))
        self.turn = Counter()
        self.last_health = {}
        from .health_engine import HealthState
        self.hierarchy_health=HealthState()
        self.confirmed_failures = {}
        self.rule_jobs = {}
        self.rule_schedule_lock = asyncio.Lock()
        self.manual_rule_scan = None
        self.manual_rule_task = None
        self.monitor_drain = None
        self.health_due = {}
        self.health_config_keys = {}
        self.health_deferred = {}
        self.health_tasks = {}
        self.profile_health = {}
        self.monitor_task = None
        self.on_config_change=None

    async def load(self):
        async with self.bridge.sessions() as db:
            row = (await db.execute(text("SELECT config FROM smart_engine_config WHERE id=1"))).first()
        self.config = EngineConfig.model_validate_json(row[0]) if row else EngineConfig()
        async with self.bridge.sessions() as db:
            await db.execute(text("CREATE TABLE IF NOT EXISTS rule_recovery_jobs(id TEXT PRIMARY KEY, config TEXT NOT NULL)"))
            jobs=(await db.execute(text("SELECT id,config FROM rule_recovery_jobs"))).all()
            self.rule_jobs={key:json.loads(raw) for key,raw in jobs}
            await db.execute(text("CREATE TABLE IF NOT EXISTS availability_failures(scope TEXT NOT NULL,identity TEXT NOT NULL,profile_id TEXT NOT NULL,client_id TEXT NOT NULL,reason TEXT NOT NULL,PRIMARY KEY(scope,identity))"))
            rows=(await db.execute(text("SELECT scope,identity,reason FROM availability_failures"))).all()
            await db.commit()
        self.confirmed_failures={(scope,key):{"status":"failed","reason":reason} for scope,key,reason in rows}

        # Restore only verified fresh probe observations tied to the current
        # model identity/version. Never treat generic RPC failures as outages.
        models={m["name"]:m for m in await self.bridge.models()}
        async with self.lock:
            async with self.bridge.sessions() as db:
                config=await self.prune_config(db,list(models.values()))
                await db.commit()
                self.install_config(config)
        await self.merge_rule_jobs(models)
        async with self.bridge.sessions() as db:
            recent=(await db.execute(text("SELECT model,detail FROM execution_events WHERE stage IN ('site.health_ready','site.health_failed','site.health_offline','site.health_unavailable') ORDER BY timestamp DESC LIMIT 1000"))).all()
        for name,detail in recent:
            if name in self.last_health or name not in models:continue
            try:observation=json.loads(detail or "{}")
            except (ValueError,TypeError):continue
            if observation.get("identity")!=self.identity(models[name]) or observation.get("version")!=models[name].get("version"):continue
            if observation.get("status") in ("ready","failed","offline"):self.last_health[name]=observation
        async with self.bridge.sessions() as db:
            quality_rows=(await db.execute(text("SELECT model,detail FROM execution_events WHERE stage='smart.tool_quality' ORDER BY timestamp DESC LIMIT 2000"))).all()
        current=self.safe_models(list(models.values()),[])
        for name,detail in reversed(quality_rows):
            if name not in current:continue
            try:sample=json.loads(detail or "{}")
            except (ValueError,TypeError):continue
            if sample.get("identity")!=self.identity(current[name]) or type(sample.get("accepted")) is not bool or type(sample.get("repair")) is not bool:continue
            self.record_tool_outcome(name,sample["accepted"],sample["repair"])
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
        return {name:destination(m,name) for m in models
                if not accounts[site(m)] or accounts[site(m)]=={m["profile"]} and profiles[site(m)]=={m["profile"]}
                for name in visible_models(m,scope)}

    @staticmethod
    def identity(model):
        # Keep the historical identity for default models so existing affinity
        # records remain valid. Named variants additionally bind their stable ID.
        from .providers import split_model
        from .topology import identities
        parts=[model["client_id"],model["profile"],model.get("account_profile"),model.get("source_model"),model.get("url"),(model.get("session") or {}).get("strategy")]
        variant=split_model(model.get("destination_id",model["name"]))[1]
        if variant is not None:parts.extend([identities(model,variant)["model_id"],variant])
        return hashlib.sha256(json.dumps(parts,sort_keys=True).encode()).hexdigest()

    def destination_policy(self,model):
        from .providers import split_model
        policies=getattr(self.bridge,"policies",None)
        if policies is None:return None
        variant=split_model(model.get("destination_id",model["name"]))[1]
        return policies.effective(model,variant)["effective"]

    def failover_policy(self,model):
        policy=self.destination_policy(model)
        return policy["failover"] if policy else {"enabled":True,"cross_tier":True,"allow_unknown_health":self.config.allow_unknown_health,"max_attempts":50}


    @staticmethod
    def registered_ids(models):
        # Existence, not readiness. Keep offline, invalidated and draft
        # destinations, including legacy bare-profile aliases.
        return {name for p in models for name in [p["name"],*(p["name"]+"/"+v for v in p.get("variants",{}))]}

    async def prune_config(self,db,models):
        """Caller holds self.lock; persist within the model transaction.
        Leave affinity and execution history intact: removing an old binding
        would allow an established conversation to silently change destination.
        """
        registered=self.registered_ids(models)
        groups=[]
        for g in self.config.groups:
            members=[m for m in g.members if m.model in registered]
            if not members:continue
            if len(members)!=len(g.members) and g.id in TIERS:
                members=[m.model_copy(update={"priority":i}) for i,m in enumerate(members)]
            groups.append(g.model_copy(update={"members":members}))
        if groups==self.config.groups:return self.config
        config=self.config.model_copy(update={"groups":groups,"revision":self.config.revision+1})
        await db.execute(text("INSERT INTO smart_engine_config(id,config) VALUES (1,:config) ON CONFLICT(id) DO UPDATE SET config=excluded.config"),{"config":config.model_dump_json()})
        return config

    def install_config(self,config):
        self.config=config
        self.turn=Counter({k:v for k,v in self.turn.items() if k in {g.id for g in config.groups}})

    async def save(self, config):
        async with self.lock:
            return_config=await self._save_locked(config)
        if self.on_config_change:await self.on_config_change()
        return return_config

    async def _save_locked(self, config):
        models = await self.bridge.models()
        if config.revision!=self.config.revision:raise HTTPException(409,"Smart Engine settings changed; reload")
        existing=self.registered_ids(models)
        if config.routing and any(m["name"] in TIERS for m in models):raise HTTPException(409,"Physical model conflicts with reserved tier ID")
        config=config.model_copy(update={"groups":[g.model_copy(update={"members":[m.model_copy(update={"priority":i}) for i,m in enumerate(g.members)]}) if g.id in TIERS else g for g in config.groups]})
        if any(m["name"] == "virtual" for m in models) and config.groups:
            raise HTTPException(409, "Existing provider virtual conflicts with reserved namespace")
        # Explicit account destinations are permitted only on isolated client/origin
        # pairs. Request-side account overrides are prohibited for virtual models.
        registered=self.safe_models(models,[])
        previous={(g.id,m.model,m.reasoning_effort) for g in self.config.groups for m in g.members}
        for group in config.groups:
            for member in group.members:
                if member.model not in existing:
                    raise HTTPException(422,"Destination was deleted; reload settings: "+member.model)
                if member.model not in registered and (group.id,member.model,member.reasoning_effort) not in previous:
                    raise HTTPException(422, "Destination must be validated and account-isolated: "+member.model)
                if member.reasoning_effort is not None and member.model in registered and not registered[member.model].get("workflows",{}).get("reasoning_"+member.reasoning_effort):
                    raise HTTPException(422,"Destination does not have the requested Thinking preset: "+member.model)
        config=config.model_copy(update={"revision":config.revision+1})
        async with self.bridge.sessions() as db:
            await db.execute(text("INSERT INTO smart_engine_config(id,config) VALUES (1,:config) ON CONFLICT(id) DO UPDATE SET config=excluded.config"), {"config":config.model_dump_json()})
            await db.commit()
        self.install_config(config)
        return config

    def group(self, model):
        return next((g for g in self.config.groups if model == "virtual/"+g.id or (model in TIERS and model==g.id)), None)

    def preparation_failover_mode(self, alias):
        if not self.config.routing or alias not in TIERS:return None
        if self.config.failover:return "global"
        group=self.group(alias)
        if group is not None and group.preparation_failover:return "group"
        return None

    def route_groups(self, alias, scope=()):
        primary=self.group(alias)
        if alias not in TIERS:return [primary] if primary else []
        ids=[alias]
        if self.config.failover and self.config.cross_tier_fallback:
            ids=list(reversed(TIERS[:TIERS.index(alias)+1]))
        # The requested alias and each physical destination must be authorized.
        # Lower-tier aliases are not independently invoked.
        return [g for tier in ids for g in self.config.groups if g.id==tier]

    def confirmed_failure(self, model):
        from .providers import evidence_variant
        from .topology import identities
        variant=evidence_variant(model,model.get("destination_id",model["name"]))
        ids=identities(model,variant)
        unverified=False
        for scope in ("website","profile","model"):
            row=self.confirmed_failures.get((scope,ids[scope+"_id"]),{})
            if row.get("status")=="failed" and row.get("reason"):
                if row["reason"]=="health_unverified":unverified=True
                else:return row["reason"]
        job=self.rule_jobs.get(ids["model_id"])
        if job and job.get("version")==model.get("version") and job.get("client")==model.get("client_id") and job.get("status")!="success":return job.get("reason") or "health_unverified"
        return "health_unverified" if unverified else None

    def availability(self, model, name=None):
        from .providers import split_model,variant_ready
        name=name or model["name"]
        _,variant=split_model(name)
        raw=model if variant is None else model.get("variants",{}).get(variant,{})
        status=raw.get("status","draft")
        failure=self.confirmed_failure({**model,"destination_id":name})
        if failure:return failure
        if status!="ready" or (variant is not None and not variant_ready(model,raw)):return status if status!="ready" else "draft"
        live=self.bridge.registry.items.get(model["client_id"])
        if not live:return "offline"
        heartbeat=getattr(live,"last_heartbeat",None)
        if heartbeat and (datetime.now(timezone.utc)-heartbeat).total_seconds()>45:return "offline"
        reason=self.health_exclusion({**model,"destination_id":name})
        if reason:return reason.split(":")[-1] if ":" in reason else "unavailable"
        if self.breaker_state(name)=="open":return "unavailable"
        return "ready"

    def public_model(self, model, *, studio=False):
        from copy import deepcopy
        out=deepcopy(model)
        out["availability"]=self.availability(model)
        out["validation_status"]=model.get("status")
        if not studio:out["status"]=out["availability"]
        for name,v in out.get("variants",{}).items():
            v["availability"]=self.availability(model,model["name"]+"/"+name)
            v["validation_status"]=v.get("status")
            if not studio:v["status"]=v["availability"]
        return out

    async def persist_availability(self, model, variant, scope, reason):
        from .topology import identities
        ids=identities(model,variant)
        key=ids[scope+"_id"]
        self.confirmed_failures[(scope,key)]={"status":"failed","reason":reason}
        async with self.bridge.sessions() as db:
            await db.execute(text("INSERT INTO availability_failures(scope,identity,profile_id,client_id,reason) VALUES (:scope,:identity,:profile,:client,:reason) ON CONFLICT(scope,identity) DO UPDATE SET reason=excluded.reason,profile_id=excluded.profile_id,client_id=excluded.client_id"),dict(scope=scope,identity=key,profile=model["profile"],client=model["client_id"],reason=reason))
            await db.commit()

    async def clear_availability(self, model, variant=None, *, model_only=False):
        from .topology import identities
        from .providers import evidence_variant
        variant=variant if variant is not None else evidence_variant(model,model["name"])
        ids=identities(model,variant)
        # Only a successful real validation can clear a confirmed failure.
        for scope in (("model",) if model_only else ("profile","model")):
            self.hierarchy_health.rows.pop((scope,ids[scope+"_id"]),None)
            self.confirmed_failures.pop((scope,ids[scope+"_id"]),None)
        async with self.bridge.sessions() as db:
            await db.execute(text("DELETE FROM availability_failures WHERE profile_id=:profile AND client_id=:client AND ((scope='profile' AND :profile_clear=1) OR (scope='model' AND identity=:model))"),dict(profile=model["profile"],client=model["client_id"],model=ids["model_id"],profile_clear=int(not model_only)))
            await db.commit()
        self.last_health.pop(model["name"],None)
        for key,job in list(self.rule_jobs.items()):
            if job.get("status") in ("waiting","failed","waiting_external","actions_completed","actions_incomplete","health_pending","health_checking","health_checked","health_failed") and job["name"]==model["name"] and job.get("variant")==variant and not any((scope,ids[scope+"_id"]) in self.confirmed_failures for scope in ("website","profile","model")):
                await self.store_rule_job(key,{**job,"status":"success","last_result":"verified","health_check":{"connection":"ok","page":"ready","response":"verified","reason":"ok","checked_at":datetime.now(timezone.utc).isoformat()},"finished_at":time.time()})
        await self.bridge.event("availability.recovered",model["name"],detail="Real validation succeeded")

    def health_exclusion(self, model):
        confirmed=self.confirmed_failure(model)
        if confirmed:return "confirmed_unhealthy:"+confirmed
        if not self.config.health_aware_routing:return None
        from .health_engine import signature
        from .providers import evidence_variant
        variant=evidence_variant(model,model.get("destination_id",model["name"]))
        policies=getattr(self.bridge,"policies",None)
        from .policies import resolve
        # The ancestor's signature uses only its own inherited policy.
        profile_policy=resolve(policies.records,model,until="profile")["effective"]["health"] if policies else None
        model_policy=self.destination_policy({**model,"destination_id":model["name"]+"/"+variant} if variant else model)
        policy=model_policy["health"] if model_policy else None
        sigs={"profile":signature(model,policy=profile_policy),"model":signature(model,variant,policy=policy)}
        allow_unknown=self.config.allow_unknown_health and self.failover_policy(model)["allow_unknown_health"]
        reason=self.hierarchy_health.exclusion(model,variant,signatures=sigs,stale_seconds=self.config.health_stale_seconds)
        if reason:return reason
        row=self.last_health.get(model["name"])
        # Existing-tab diagnostics cannot prove a website outage.
        if not row or row.get("source") not in ("fresh_tab","manual_fresh_tab"):
            return None if allow_unknown else "health_unknown"
        if row.get("profile_identity") is not None:
            if row["profile_identity"]!=[model["client_id"],model["profile"],model["url"]]:return None if allow_unknown else "health_unknown"
        elif row.get("identity") and row["identity"]!=self.identity({**model,"destination_id":model["name"]}):
            return None if allow_unknown else "health_unknown"
        if row.get("version") is not None and row["version"]!=model.get("version"):
            return None if allow_unknown else "health_unknown"
        status=row.get("status")
        if status=="failed":return "site_unhealthy:"+str(row.get("reason","unknown"))
        if status=="offline":
            # A cached offline observation is not a permanent outage after
            # reconnection. Request a fresh probe and honor unknown-health policy.
            if model["client_id"] in self.bridge.registry.items:
                self.health_due[model["name"]]=0
                return None if allow_unknown else "health_unknown"
            return "site_offline"
        if status!="ready":return None if allow_unknown else "health_unknown"
        try:
            age=(datetime.now(timezone.utc)-datetime.fromisoformat(row["checked_at"])).total_seconds()
        except (ValueError,TypeError,KeyError):return "health_stale"
        if age>self.config.health_stale_seconds:return "health_stale"
        return None

    def tier_live(self, model, name):
        connection=self.bridge.registry.items.get(model["client_id"])
        if connection is None or self.breaker_state(name)=="open" or self.health_exclusion(model):return False
        heartbeat=getattr(connection,"last_heartbeat",None)
        return not heartbeat or (datetime.now(timezone.utc)-heartbeat).total_seconds()<=45

    def virtual_ids(self, models, scope):
        if not self.config.routing:return []
        if any(m["name"] in TIERS for m in models):return []
        eligible=self.safe_models(models,scope)
        return [tier for tier in TIERS if self.group(tier) and (not scope or tier in scope) and
                any(m.model in eligible and self.member_effort_supported(m,eligible[m.model]) and self.tier_live(eligible[m.model],m.model)
                    for g in self.route_groups(tier,scope) for m in g.members)]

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

    def record_tool_outcome(self,model,accepted,repaired):
        self.tool_samples[model].append((bool(accepted),bool(repaired)))

    def tool_quality(self,model):
        rows=self.tool_samples.get(model,())
        return {"samples":len(rows),"accepted_rate":sum(ok for ok,_ in rows)/len(rows) if rows else None,
                "first_pass_rate":sum(ok and not repair for ok,repair in rows)/len(rows) if rows else None}

    def stats(self, model):
        samples = self.samples.get(model,())
        times = [elapsed for ok,elapsed in samples if ok]
        return {"success_rate": sum(ok for ok,_ in samples)/len(samples) if samples else None,
                "latency": distribution(times), "samples":len(samples), "tool_quality":self.tool_quality(model),
                "active":self.active[model], "queued":self.queued[model],
                "circuit":self.breaker_state(model)}

    def choose(self, group, candidates, tool_task=False):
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
            # Use observed protocol quality only when enough tool proposals
            # have been seen. Unknown is not failure; preserve exploration.
            quality=stat["tool_quality"]
            penalty=(1-quality["accepted_rate"])*5+(1-quality["first_pass_rate"])*2 if tool_task and quality["samples"]>=group.min_samples else 0
            return ((load*2+(latency or 0)/10000+(1-stat["success_rate"])*4
                    if stat["success_rate"] is not None else load*2)+penalty, m.model)
        return min(candidates,key=score)

    @staticmethod
    def member_effort_supported(member, model, requested=None, actions=None):
        configured=member.reasoning_effort
        if configured is not None and requested is not None and configured!=requested:return False
        if configured is not None and any(a.startswith("reasoning_") for a in (actions or {})):return False
        effort=configured if configured is not None else requested
        return effort is None or bool(model.get("workflows",{}).get("reasoning_"+effort))

    async def resolve(self, payload, request, scope, request_id=None, excluded_destinations=(), required_destination=None, preparation_retry=False):
        alias=payload.model
        def permitted_groups():
            if not preparation_retry:return self.route_groups(alias,scope)
            opts=payload.webbridge
            # Recheck mode under the route lock as well as before discovery.
            if (self.preparation_failover_mode(alias)!="group" or opts.private_chat or opts.conversation_id
                    or opts.history_mode=="append" or opts.actions or required_destination or not excluded_destinations):
                raise HTTPException(409,"Scoped preparation retry no longer permitted")
            return [self.group(alias)]
        groups=permitted_groups()
        if not self.config.routing or not groups:
            raise HTTPException(404,"Virtual model is disabled or unknown")
        if scope and alias not in scope:
            raise HTTPException(403,"API key cannot access virtual model")
        if not payload.webbridge.conversation_id and alias not in TIERS:
            raise HTTPException(422,"Virtual model requires webbridge.conversation_id for persistent session affinity")
        if payload.webbridge.account not in (None,"default"):
            raise HTTPException(422,"Use a physical model for explicit account selection")
        caller=hashlib.sha256((request.headers.get("authorization") or request.cookies.get("wb_session") or "").encode()).hexdigest()
        affinity_parts=[caller,alias,payload.webbridge.conversation_id,payload.webbridge.private_chat]
        if payload.webbridge.mission_id:affinity_parts.extend([payload.webbridge.mission_id,payload.webbridge.agent_id])
        affinity=hashlib.sha256(json.dumps(affinity_parts,separators=(",",":")).encode()).hexdigest() if payload.webbridge.conversation_id else None
        models=await self.bridge.models()
        if any(m["name"] in TIERS for m in models) and alias in TIERS:raise HTTPException(409,"Physical provider conflicts with tier namespace")
        model_map=self.safe_models(models,scope)
        async with self.lock:
            if not self.config.routing or permitted_groups()!=groups:raise HTTPException(409,"Routing configuration changed; retry")
            async with self.bridge.sessions() as db:
                row=(await db.execute(text("SELECT destination,identity FROM smart_engine_affinity WHERE id=:id"),{"id":affinity})).first() if affinity else None
                # Deduplicate destinations across tiers, preferring the highest
                # requested tier. Each candidate retains its own group's policies.
                allowed=[];owners={};incompatible={}
                for g in groups:
                    for m in g.members:
                        if m.model in owners:continue
                        if m.model not in model_map:
                            if not scope or m.model in scope:incompatible[m.model]="configuration_not_ready"
                            continue
                        if not self.member_effort_supported(m,model_map[m.model],payload.reasoning_effort,payload.webbridge.actions):
                            incompatible[m.model]="unsupported_reasoning";continue
                        incompatible.pop(m.model,None)
                        allowed.append(m);owners[m.model]=g
                def identity(name):
                    return self.identity(model_map[name])
                def exclusion(member):
                    if member.model in excluded_destinations:return "previous_attempt_not_dispatched"
                    policy=self.failover_policy(model_map[member.model])
                    if excluded_destinations and (not policy["enabled"] or len(excluded_destinations)>=policy["max_attempts"]):return "destination_failover_disabled_or_budget"
                    if alias in TIERS and owners[member.model].id!=alias and (not policy["enabled"] or not policy["cross_tier"]):return "destination_cross_tier_disabled"
                    model=model_map[member.model]
                    group=owners[member.model]
                    connection=self.bridge.registry.items.get(model["client_id"])
                    if connection is None:return "offline"
                    heartbeat=getattr(connection,"last_heartbeat",None)
                    if heartbeat and (datetime.now(timezone.utc)-heartbeat).total_seconds()>45:return "stale_heartbeat"
                    if self.breaker_state(member.model)=="open":return "circuit_open"
                    health=self.health_exclusion(model)
                    if health:return health
                    if self.active[member.model]+self.queued[member.model]>=member.capacity:return "capacity"
                    if not self.member_effort_supported(member,model,payload.reasoning_effort,payload.webbridge.actions):return "unsupported_reasoning"
                    if not all(a in model.get("workflows",{}) for a in payload.webbridge.actions):return "unsupported_action"
                    stat=self.stats(member.model)
                    if stat["samples"]<group.min_samples:
                        if group.require_measured:return "insufficient_samples"
                    else:
                        if group.min_success_rate is not None and stat["success_rate"]<group.min_success_rate:return "success_policy"
                        if group.max_latency_ms is not None and stat["latency"]["p50"] is not None and stat["latency"]["p50"]>group.max_latency_ms:return "latency_policy"
                    return None
                excluded={**incompatible,**{m.model:exclusion(m) for m in allowed}}
                def available(member):return excluded[member.model] is None
                if row:
                    if required_destination and row[0]!=required_destination:raise HTTPException(409,"Retry destination conflicts with session affinity; message not replayed")
                    member=next((m for m in allowed if m.model==row[0]),None)
                    if not member or row[1]!=identity(row[0]):
                        raise HTTPException(409,"Session affinity destination changed or is no longer authorized; start a new conversation ID")
                    if not available(member):
                        raise HTTPException(503,"Session affinity destination unavailable; automatic replay prohibited")
                    reason="session_affinity"
                elif required_destination:
                    member=next((m for m in allowed if m.model==required_destination),None)
                    if not member or not available(member):
                        raise HTTPException(503,"Original retry destination unavailable; automatic replay prohibited")
                    reason="retry_affinity"
                else:
                    member=None;preferred=0
                    for group in groups:
                        compatible=[m for m in allowed if owners[m.model]==group and self.member_effort_supported(m,model_map[m.model],payload.reasoning_effort,payload.webbridge.actions) and all(a in model_map[m.model].get("workflows",{}) for a in payload.webbridge.actions)]
                        preferred=min((m.priority for m in compatible),default=0)
                        candidates=[m for m in compatible if available(m)]
                        if not self.config.failover and not preparation_retry:candidates=[m for m in candidates if m.priority==preferred]
                        else:candidates=[m for m in candidates if m.priority==preferred or self.failover_policy(model_map[m.model])["enabled"]]
                        if candidates:
                            # Ordered tier priorities are user policy; tool quality
                            # may rank equal-priority members in adaptive groups.
                            tool_task=bool(payload.tools and payload.tool_choice!="none")
                            measured=any(self.tool_quality(m.model)["samples"]>=group.min_samples for m in candidates)
                            member=self.choose(group,candidates,tool_task=tool_task) if alias not in TIERS or tool_task and measured and group.strategy=="adaptive" else next(m for m in group.members if m in candidates)
                            break
                    if member is None:
                        await self.bridge.event("routing.decision",alias,request_id,detail=json.dumps({"destination":None,"reason":"no_healthy_route","excluded":{k:v for k,v in excluded.items() if v},"tiers":[g.id for g in groups]}))
                        reasons=sorted(set(v.split(":")[-1] for v in excluded.values() if v))
                        if reasons==["rate_limited"]:raise HTTPException(429,"Definite website error [rate_limited]; no healthy route available")
                        raise HTTPException(503,"No healthy route available"+(": "+", ".join(reasons) if reasons else ""))
                    reason="cross_tier_fallback" if alias in TIERS and owners[member.model].id!=alias else "pre_dispatch_failover" if member.priority>preferred else ("ordered" if alias in TIERS else group.strategy)
                    if affinity:
                        count=(await db.execute(text("SELECT COUNT(*) FROM smart_engine_affinity"))).scalar_one()
                        if count>=100000:raise HTTPException(503,"Affinity store capacity reached")
                        await db.execute(text("INSERT INTO smart_engine_affinity(id,destination,identity) VALUES (:id,:dest,:identity) ON CONFLICT(id) DO NOTHING"),
                            {"id":affinity,"dest":member.model,"identity":identity(member.model)})
                        persisted=(await db.execute(text("SELECT destination,identity FROM smart_engine_affinity WHERE id=:id"),{"id":affinity})).first()
                        if persisted[0]!=member.model or persisted[1]!=identity(member.model):
                            raise HTTPException(409,"Concurrent affinity allocation; retry without resubmitting")
                        await db.commit()
        await self.bridge.event("routing.decision",alias,request_id,detail=json.dumps({"destination":member.model,"reason":reason,"eligible":len(allowed),"capacity":member.capacity,"excluded":{k:v for k,v in excluded.items() if v},"active":self.active[member.model],"queued":self.queued[member.model],"priority":member.priority,"requested_tier":alias,"selected_tier":owners[member.model].id,"reasoning_effort":member.reasoning_effort if member.reasoning_effort is not None else payload.reasoning_effort,"tiers":[g.id for g in groups]}))
        if reason in ("pre_dispatch_failover","cross_tier_fallback"):await self.bridge.event("routing.failover",alias,request_id,detail=json.dumps({"requested":alias,"selected":owners[member.model].id,"destination":member.model,"reason":reason}))
        return member.model,member.capacity,identity(member.model),member.priority,member.reasoning_effort,owners[member.model].id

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

    def effective_site_health(self, model, force=False):
        from .automation import RuleConfig
        raw=model.get("fallback") or {}
        policies=getattr(self.bridge,"policies",None)
        if policies is not None:
            from .policies import resolve
            effective=resolve(policies.records,model,until="profile")["effective"]
            health={k:v for k,v in effective["health"].items() if k not in ("failure_threshold","recovery_threshold")}
            health["indicators"]=(raw.get("site_health") or {}).get("indicators",[])
            raw={**effective["fallback"],"rules":[],"fatal_indicators":effective["fallback"]["fatal_indicators"][:20],"site_health":health}
        fallback=RuleConfig.model_validate(raw)
        cfg=fallback.site_health
        enabled=self.config.health_monitor if cfg.enabled is None else cfg.enabled
        if not enabled and not force:return None
        effective=cfg.model_copy(update={"enabled":True,
            "interval_seconds":cfg.interval_seconds or self.config.health_interval_seconds,
            "timeout_seconds":cfg.timeout_seconds or self.config.health_timeout_seconds})
        return fallback.model_copy(update={"site_health":effective}).model_dump()

    @staticmethod
    def health_probe_destination(model):
        """A draft legacy profile may have a validated default variant.
        Probe its actual mapping without promoting the legacy profile to ready."""
        if model.get("status")=="ready":return model
        from .providers import variant_ready
        choices=[name for name,v in model.get("variants",{}).items() if variant_ready(model,v) and v.get("activation_mode")=="default" and not v.get("steps")]
        if len(choices)==1:return destination(model,model["name"]+"/"+choices[0])
        return None

    async def probe_site(self, model, fallback, drain, manual=False):
        name=model["name"]
        interval=fallback["site_health"]["interval_seconds"]
        next_delay=interval
        try:
            if drain.draining:return {"status":"deferred","reason":"maintenance"}
            if model["client_id"] not in self.bridge.registry.items:
                result={"status":"offline","reason":"browser_offline","elements":{}}
            else:
                # A fresh probe does not acquire a chat slot or hold a model edit lock.
                # Browser preempts this read-only operation when an actual request arrives.
                try:
                    from .indicators import recorded_indicators
                    probe_model=self.health_probe_destination(model)
                    if probe_model is None:return {"status":"deferred","reason":"configuration_changed"}
                    result=await self.bridge.rpc({**probe_model,"fallback":fallback},"site_health_probe",{"recorded_indicators":recorded_indicators(model)},
                        timeout=fallback["site_health"]["timeout_seconds"]+10)
                    if not isinstance(result,dict):raise ValueError("Invalid probe result")
                except HTTPException as e:
                    result={"status":"unavailable","reason":"rpc_unavailable","elements":{}}
                except ValueError:
                    result={"status":"unavailable","reason":"invalid_result","elements":{}}
            status=result.get("status")
            if not isinstance(status,str) or status not in {"ready","failed","offline","unavailable","deferred"}:status="unavailable"
            reason=result.get("reason")
            if not isinstance(reason,str) or reason not in {"ok","loading","fatal_indicator","invalid_selector","elements_missing","possible_login_required","permission_missing","site_busy","preempted","tab_closed","user_took_tab","outside_origin","agent_unavailable","browser_offline","rpc_unavailable","invalid_result","resource_limit"}:reason="unknown"
            if status=="deferred":
                next_delay=min(interval,15)
                prev=self.health_deferred.get(name)
                if manual or not prev or prev[0]!=reason or time.monotonic()-prev[1]>=60:
                    self.health_deferred[name]=(reason,time.monotonic())
                    await self.bridge.event("site.health_deferred",name,detail=reason)
                return {"status":"deferred","reason":reason}
            checked={k:v for k,v in (result.get("elements") or {}).items() if isinstance(k,str) and (k in {"input","send"} or (k.startswith("indicator_") and k[10:].isdigit() and 1<=int(k[10:])<=12)) and isinstance(v,str) and v in {"available","missing","disabled","invalid_selector"}} if isinstance(result.get("elements"),dict) else {}
            indicator=result.get("indicator")
            indicator=indicator if isinstance(indicator,str) and indicator in {c["name"] for c in fallback["fatal_indicators"]} else None
            elapsed=result.get("elapsed_ms")
            elapsed=elapsed if type(elapsed) is int and 0<=elapsed<=150000 else None
            # A mapping edit or a reassigned client invalidates a probe in progress.
            latest=await self.bridge.get(name)
            if latest.get("version")!=model.get("version") or latest.get("indicator_revision",0)!=model.get("indicator_revision",0) or self.identity(latest)!=self.identity(model) or self.health_probe_destination(latest)!=self.health_probe_destination(model) or self.effective_site_health(latest,force=manual)!=fallback:
                next_delay=1
                return {"status":"deferred","reason":"configuration_changed"}
            from .health_engine import evidence,signature
            from .topology import identities
            from .indicators import recorded_indicators
            items=recorded_indicators(latest)
            observed=result.get("observed",{})
            observed={i["id"]:observed.get(i["id"]) for i in items if type(observed.get(i["id"])) is bool} if isinstance(observed,dict) else {}
            captured=evidence(items,observed)
            if captured and status in ("ready","failed"):
                status="failed";reason=captured
            # Loading/transport/invalid mapping cannot establish a definite outage.
            if status=="failed" and reason in ("loading","agent_unavailable","invalid_selector","outside_origin"):
                status="unavailable"
            policies=getattr(self.bridge,"policies",None)
            policy=__import__("webbridge.policies",fromlist=["resolve"]).resolve(policies.records,latest,until="profile")["effective"]["health"] if policies else {}
            if status in ("ready","failed"):
                state=self.hierarchy_health.observe("profile",identities(latest)["profile_id"],status,reason,
                    failure_threshold=policy.get("failure_threshold",1),recovery_threshold=policy.get("recovery_threshold",1),
                    signature=signature(latest,policy=policy or None))
                status=state["status"] if state["status"] in ("ready","failed") else "unavailable"
                reason=state["reason"]
            self.health_deferred.pop(name,None)
            row={"status":status,"reason":reason,"elements":checked,"indicator_names":{"indicator_"+str(i+1):c["name"] for i,c in enumerate(fallback["site_health"]["indicators"])},"indicator":indicator,"elapsed_ms":elapsed,
                 "checked_at":datetime.now(timezone.utc).isoformat(),"source":"manual_fresh_tab" if manual else "fresh_tab","interval_seconds":interval}
            row.update(identity=self.identity(model),version=model.get("version"),
                       profile_identity=[model["client_id"],model["profile"],model["url"]])
            previous=self.last_health.get(name,{})
            if status=="unavailable" and previous.get("status")=="failed" and previous.get("identity")==row["identity"] and previous.get("version")==row["version"]:
                row=previous
            self.last_health[name]=row
            if status in ("failed","offline","unavailable"):next_delay=min(interval,self.config.unhealthy_retry_seconds)
            await self.bridge.event("site.health_"+status,name,detail=json.dumps(row,ensure_ascii=False)[:2000])
            return row
        except asyncio.CancelledError:raise
        except Exception:
            import logging
            logging.getLogger(__name__).exception("Site health check failed for %s",name)
            return {"status":"unavailable","reason":"probe_error"}
        finally:
            self.health_due[name]=time.monotonic()+next_delay

    async def store_rule_job(self,key,job):
        async with self.bridge.sessions() as db:
            if job is None:await db.execute(text("DELETE FROM rule_recovery_jobs WHERE id=:id"),{"id":key})
            else:await db.execute(text("INSERT INTO rule_recovery_jobs(id,config) VALUES (:id,:config) ON CONFLICT(id) DO UPDATE SET config=excluded.config"),{"id":key,"config":json.dumps(job)})
            await db.commit()
        if job is None:self.rule_jobs.pop(key,None)
        else:self.rule_jobs[key]=job

    async def merge_rule_jobs(self,models):
        from .topology import identities
        from .providers import evidence_variant
        grouped={}
        for oldkey,job in self.rule_jobs.items():
            m=models.get(job["name"])
            if not m or job.get("client")!=m["client_id"] or job.get("version")!=m["version"]:continue
            variant=job.get("variant")
            if variant is not None and variant not in m.get("variants",{}):continue
            variant=evidence_variant(m,m["name"]+("/"+variant if variant else ""))
            key=identities(m,variant)["model_id"]
            grouped.setdefault(key,[]).append({**job,"variant":variant,"identity":key})
        merged={}
        for key,jobs in grouped.items():
            ranked=sorted(jobs,key=lambda j:(j.get("status") in ("success","actions_completed","health_checked","health_failed"),j.get("finished_at",0),j.get("attempts",0)),reverse=True)
            job=ranked[0]
            if len(jobs)>1:
                actions=list(dict.fromkeys(a for j in jobs for a in j["actions"]))
                done=list(dict.fromkeys(a for j in jobs for a in j.get("completed_actions",[])))
                job={**job,"actions":actions,"completed_actions":done,"rules":list(dict.fromkeys(r for j in jobs for r in j.get("rules",[]))),"attempts":max(j["attempts"] for j in jobs),"merged_jobs":sum(j.get("merged_jobs",1) for j in jobs)}
                # Completed operations must never be replayed because of a legacy duplicate.
                if set(actions)<=set(done) and job["status"]!="success":job["status"]="actions_completed"
            if job.get("status") in ("actions_completed","health_checking"):
                job={**job,"status":"health_pending","due":time.time(),"health_attempts":job.get("health_attempts",0)}
            merged[key]=job
        if merged!=self.rule_jobs:
            async with self.bridge.sessions() as db:
                await db.execute(text("DELETE FROM rule_recovery_jobs"))
                for key,job in merged.items():
                    await db.execute(text("INSERT INTO rule_recovery_jobs(id,config) VALUES (:id,:config)"),{"id":key,"config":json.dumps(job)})
                await db.commit()
            self.rule_jobs=merged

    async def schedule_rule_recovery(self,model,variant,scope,decision,*,manual=False):
        from .topology import identities
        from .recovery_engine import recovery_action,workflow_action
        key=identities(model,variant)["model_id"]
        actions=[]
        for a in decision["actions"]:
            if recovery_action(a) and (not workflow_action(a) or a not in actions):actions.append(a)
        # stop/error terminate the original request, not the recovery lifecycle.
        async with self.rule_schedule_lock:
            old=self.rule_jobs.get(key)
            if old and old.get("version")==model["version"] and old.get("client")==model["client_id"]:
                if old.get("status") in ("waiting","running","health_pending","health_checking","waiting_external","actions_incomplete") or manual and old.get("status") in ("actions_completed","health_checked","health_failed"):return "already_queued"
                if not manual and old.get("revision")==self.bridge.policies.revision and old.get("status")!="success":return "already_queued"
            job={"name":model["name"],"variant":variant,"scope":scope,"identity":key,"client":model["client_id"],"version":model["version"],"reason":decision["reason"],"actions":actions,"rules":decision.get("rules",[]),"revision":self.bridge.policies.revision,"attempts":0,"max_attempts":decision["attempts"],"cooldown":decision["cooldown"],"initial_delay":decision.get("initial_delay",0),"due":time.time()+decision.get("initial_delay",0),"status":"waiting","last_result":None,"completed_actions":[],"health_attempts":0,"schedule_version":6}
            if any(workflow_action(a) for a in actions):
                job["variant_revision"]=model.get("variants",{}).get(variant,{}).get("revision") if variant else None
            job["source"]="manual" if manual else "automatic"
            await self.store_rule_job(key,job)
            await self.bridge.event("rule.recovery_queued",model["name"],detail=json.dumps({"reason":job["reason"],"actions":actions,"cooldown":job["cooldown"],"source":job["source"]}))
            return "queued"

    async def manual_rule_probe(self,model,variant,revision):
        from .recovery_engine import observation_plan,manual_decision,recovery_action
        from .topology import identities
        from .providers import variant_ready
        name=model["name"];destname=name+("/"+variant if variant else "")
        def row(status,reason=None,**extra):return {"name":destname,"status":status,"reason":reason,**extra}
        latest=await self.bridge.get(name)
        if latest["version"]!=model["version"] or self.identity(latest)!=self.identity(model) or revision!=self.bridge.policies.revision:
            return row("deferred","configuration_changed")
        if variant is not None and (variant not in latest.get("variants",{}) or not variant_ready(latest,latest["variants"][variant])):return row("deferred","configuration_changed")
        if variant is None and latest.get("status")!="ready":return row("deferred","configuration_changed")
        policy=self.bridge.policies.effective(latest,variant)["effective"]
        if not policy["fallback"]["enabled"] or not any(r.get("enabled") for r in policy["fallback"]["rules"]):return row("skipped","no_enabled_rules")
        connection=self.bridge.registry.items.get(latest["client_id"])
        if not connection:return row("deferred","browser_offline")
        try:version=tuple(int(x) for x in (getattr(connection,"extension_version","") or "").split("."))
        except ValueError:version=()
        if version<(0,7,48):return row("deferred","extension_update_required")
        selectors=observation_plan(latest,variant,policy)
        if len(selectors)>256:return row("deferred","too_many_inherited_selectors")
        dest=destination(latest,destname)
        steps=latest.get("variants",{}).get(variant,{}).get("steps",[])
        timeout=policy["health"].get("timeout_seconds") or self.config.health_timeout_seconds
        # The new extension can activate a recorded variant and collect all
        # selector states in one snapshot, without sending a test message.
        # Existing clients support the same check for default models via the
        # read-only fresh-page health probe (up to 64 recorded indicators).
        if version>=(0,7,57) and (steps or len(selectors)>64):
            result=await self.bridge.rpc(dest,"rule_health_probe",{"observation_only":True,"observation_selectors":selectors,"activation_steps":steps,"repair_actions":[],"observation_timeout_seconds":timeout},timeout=timeout+90)
            if not isinstance(result,dict) or result.get("status")!="observed":return row("deferred",str(result.get("reason","invalid_result") if isinstance(result,dict) else "invalid_result")[:150])
            observed=result.get("states",{})
            states={s:observed.get(s) for s in selectors if isinstance(observed,dict) and type(observed.get(s)) is bool}
        else:
            if steps or len(selectors)>64:return row("deferred","extension_update_required")
            items=[]
            for i,selector in enumerate(selectors):
                item={"id":"manual:"+str(i),"selector":selector}
                if selector.startswith("wb-text:"):
                    try:item["text"]=json.loads(selector[8:])
                    except (ValueError,TypeError):return row("deferred","invalid_selector")
                items.append(item)
            fallback={"enabled":False,"fatal_indicators":[],"rules":[],"site_health":{"timeout_seconds":timeout,"require_send":False,"indicators":[]}}
            result=await self.bridge.rpc({**dest,"fallback":fallback},"site_health_probe",{"recorded_indicators":items},timeout=timeout+10)
            if not isinstance(result,dict) or result.get("status") not in ("ready","failed") or result.get("reason") in ("loading","agent_unavailable","outside_origin","invalid_result"):
                return row("deferred",str(result.get("reason","invalid_result") if isinstance(result,dict) else "invalid_result")[:150])
            observed=result.get("observed",{})
            states={s:observed["manual:"+str(i)] for i,s in enumerate(selectors) if isinstance(observed,dict) and type(observed.get("manual:"+str(i))) is bool}
        # Never schedule against an edited mapping or policy after a slow probe.
        fresh=await self.bridge.get(name)
        if fresh!=latest or revision!=self.bridge.policies.revision:
            return row("deferred","configuration_changed")
        decision=manual_decision(latest,variant,policy,states,self.confirmed_failure({**latest,"destination_id":destname}))
        if not decision:
            return row("no_match" if len(states)==len(selectors) else "deferred","conditions_not_matched" if len(states)==len(selectors) else "observation_incomplete")
        actions=[a for a in decision["actions"] if recovery_action(a)]
        extra={"rules":decision["rules"],"actions":actions}
        if not actions:
            # There is no live request to stop or return an error to.
            return row("matched_no_actions",decision["reason"],**extra)
        # Match once, use the existing recovery lifecycle and retry settings.
        # Do not duplicate an already pending origin-wide site-data reset.
        if any(j["name"]==name and j["client"]==latest["client_id"] and j["version"]==latest["version"] and j.get("variant")!=variant and "reset_site_data" in j["actions"] and j.get("status") not in ("failed","success") for j in self.rule_jobs.values()):
            return row("already_queued",decision["reason"],**extra)
        status=await self.schedule_rule_recovery(latest,variant,decision["scope"],decision,manual=True)
        if status=="queued":
            await self.persist_availability(latest,variant,decision["scope"],decision["reason"])
        return row(status,decision["reason"],**extra)

    async def run_manual_rules(self,scan,targets):
        try:
            for model,variant in targets:
                destname=model["name"]+("/"+variant if variant else "")
                scan["current"]=destname
                name=model["name"]
                def deferred(reason):return {"name":destname,"status":"deferred","reason":reason}
                if self.monitor_drain and self.monitor_drain.draining:
                    result=deferred("maintenance")
                elif scan["revision"]!=self.bridge.policies.revision:
                    result=deferred("configuration_changed")
                elif self.bridge.locks[name].locked() or name in self.health_tasks and not self.health_tasks[name].done():
                    result=deferred("site_busy")
                else:
                    # Use the same ownership table and profile lock as normal
                    # health/recovery work. A concurrent monitor tick cannot
                    # start another job for this profile while scanning.
                    async def probe():
                        async with self.bridge.locks[name]:
                            return await self.manual_rule_probe(model,variant,scan["revision"])
                    task=asyncio.create_task(probe())
                    self.health_tasks[name]=task
                    try:result=await task
                    except asyncio.CancelledError:raise
                    except Exception as exc:result=deferred(str(getattr(exc,"detail",exc))[:150])
                    finally:
                        if self.health_tasks.get(name) is task:self.health_tasks.pop(name,None)
                scan["results"].append(result)
                scan["checked"]+=1
                await self.bridge.event("rule.manual_checked",model["name"],detail=json.dumps(result,ensure_ascii=False))
            scan["status"]="completed"
        except asyncio.CancelledError:
            scan["status"]="cancelled";raise
        except Exception as exc:
            scan["status"]="failed";scan["error"]=str(exc)[:150]
        finally:
            scan["current"]=None;scan["finished_at"]=time.time()

    async def start_manual_rules(self):
        from .providers import evidence_variant
        from .topology import identities
        if self.manual_rule_task and not self.manual_rule_task.done():return self.manual_rule_scan
        # Serialize starts before awaiting model inventory.
        async with self.rule_schedule_lock:
            if self.manual_rule_task and not self.manual_rule_task.done():return self.manual_rule_scan
            targets=[];seen=set()
            for model in await self.bridge.models():
                for destname in visible_models(model,[]):
                    variant=evidence_variant(model,destname)
                    key=identities(model,variant)["model_id"]
                    if key in seen:continue
                    seen.add(key);targets.append((model,variant))
            scan={"id":str(uuid4()),"status":"running","revision":self.bridge.policies.revision,"total":len(targets),"checked":0,"current":None,"results":[],"started_at":time.time()}
            self.manual_rule_scan=scan
            self.manual_rule_task=asyncio.create_task(self.run_manual_rules(scan,targets))
            return scan

    async def rule_retry(self,key,job,name,reason,check=None):
        more=job["attempts"]<job["max_attempts"]
        update={**job,"status":("health_pending" if check is not None and job.get("completed_actions",[])==job["actions"] else "waiting") if more else "failed","due":time.time()+job["cooldown"],"last_result":reason}
        if check is not None:update["health_check"]=check
        if not more:update["finished_at"]=time.time()
        await self.store_rule_job(key,update)
        await self.bridge.event("rule.recovery_retry" if more else "rule.recovery_failed",name,detail=json.dumps({"reason":reason,"attempt":job["attempts"],"next_attempt":update["due"] if more else None}))

    async def rule_recovery_probe(self,key,job,model):
        from .providers import destination
        from .topology import identities
        from .recovery_engine import observation_plan,capture_items,matches,decide,recovery_action,workflow_action,rule_plan
        from .indicators import observation_key
        variant=job["variant"];name=model["name"]
        try:
            async with self.bridge.locks[name]:
                current=self.rule_jobs.get(key)
                if current is None or current!=job:return
                latest=await self.bridge.get(name)
                if latest["version"]!=job["version"] or latest["client_id"]!=job["client"] or identities(latest,variant)["model_id"]!=key:return
                if job["revision"]!=self.bridge.policies.revision:return
                if not self.confirmed_failure({**latest,"destination_id":name+("/"+variant if variant else "")}):return
                policy=self.bridge.policies.effective(latest,variant)["effective"]
                dest=destination(latest,name+("/"+variant if variant else ""))
                selectors=observation_plan(latest,variant,policy)
                checks=[{"selector":observation_key(i),"expected":i["kind"]=="required"} for _,i in capture_items(latest,variant) if i["kind"] in ("required","blocked","rate_limited","login_required","service_error")]
                checks.extend({"selector":i["selector"],"expected":False} for i in policy["fallback"]["fatal_indicators"] if policy["fallback"]["enabled"])
                if len(selectors)>256:raise ValueError("Too many inherited selectors")
                timeout=policy["health"].get("timeout_seconds") or self.config.health_timeout_seconds
                steps=latest.get("variants",{}).get(variant,{}).get("steps",[])
                args={"observation_selectors":selectors,"indicator_checks":checks,"activation_steps":steps,"expected":"PING-731"}
                combined=any(workflow_action(a) for a in job["actions"])
                if combined:
                    if job.get("variant_revision")!=(latest.get("variants",{}).get(variant,{}).get("revision") if variant else None):
                        await self.store_rule_job(key,{**job,"status":"failed","last_result":"workflow_configuration_changed","finished_at":time.time()});return
                    # Only registered, current destination-local workflows can
                    # execute. Never persist user-provided values in job logs.
                    rules=[r for r in policy["fallback"]["rules"] if r.get("enabled") and r["name"] in job.get("rules",[])]
                    _,workflows=rule_plan(latest,variant,rules)
                    if any(a not in workflows for a in job["actions"] if workflow_action(a)):
                        await self.store_rule_job(key,{**job,"status":"failed","last_result":"recorded_workflow_missing","finished_at":time.time()});return
                    args["recovery_workflows"]={a:workflows[a] for a in job["actions"] if workflow_action(a)}
                    # Generated actions must not be sent to a pre-guard
                    # client even if this method is invoked directly.
                    if any(w.get("dom_generated") for w in args["recovery_workflows"].values()):
                        conn=self.bridge.registry.items.get(latest["client_id"])
                        try:supported=tuple(map(int,(getattr(conn,"extension_version","") or "").split(".")))>=(0,7,70)
                        except ValueError:supported=False
                        if not supported:
                            await self.store_rule_job(key,{**job,"status":"waiting","last_result":"extension_update_required","due":time.time()+60});return
                        for spec in args["recovery_workflows"].values():
                            if spec.get("dom_generated"):checks.extend({"selector":s,"expected":False} for s in spec["detector"])

                    # Workflow may change only this tab's session. Validate
                    # on the very same tab, not on a newly opened page.
                    args["repair_expected"]="MODEL-"+__import__("secrets").token_hex(4).upper()
                    args["expected"]=args["repair_expected"]
                if combined or job.get("status") not in ("health_pending","health_checking"):
                    if job["attempts"]>=job["max_attempts"]:
                        await self.store_rule_job(key,{**job,"status":"failed","last_result":"attempts_exhausted","finished_at":time.time()});return
                    job={**job,"attempts":job["attempts"]+1,"status":"running","last_result":None,"completed_actions":[],"health_check":None}
                    await self.store_rule_job(key,job)
                    await self.bridge.event("rule.recovery_start",name,detail=json.dumps({"attempt":job["attempts"],"actions":job["actions"]}))
                    result=await self.bridge.rpc(dest,"rule_health_probe",{**args,"repair_actions":job["actions"],"session_only":not combined},timeout=max(240,timeout+policy["recovery"]["no_response_seconds"]) if combined else timeout+policy["recovery"]["no_response_seconds"])
                    if not isinstance(result,dict):raise ValueError("Invalid action result")
                    done=result.get("completed_actions",[])
                    job={**job,"completed_actions":done if isinstance(done,list) else []}
                    if result.get("status")=="deferred" and not job["completed_actions"]:
                        await self.store_rule_job(key,{**job,"attempts":job["attempts"]-1,"status":"waiting","due":time.time()+job["cooldown"],"last_result":result.get("reason","busy")});return
                    if combined:
                        if result.get("status")=="workflow_uncertain":
                            await self.store_rule_job(key,{**job,"status":"failed","last_result":"workflow_outcome_uncertain","finished_at":time.time()});return
                        if job["completed_actions"]!=job["actions"]:
                            await self.rule_retry(key,job,name,str(result.get("reason","actions_incomplete"))[:150]);return
                    else:
                        if result.get("status") not in ("preparation_completed","reset_completed") or job["completed_actions"]!=job["actions"]:
                            await self.rule_retry(key,job,name,str(result.get("reason","actions_incomplete"))[:150]);return
                        job={**job,"status":"health_pending","due":time.time(),"last_result":"actions_completed"}
                        await self.store_rule_job(key,job)
                if not combined and job.get("status")=="health_pending" and job.get("last_result") not in ("actions_completed","health_deferred") and job.get("completed_actions",[])==job["actions"]:
                    job={**job,"attempts":job["attempts"]+1}
                job={**job,"status":"health_checking","health_attempts":job.get("health_attempts",0)+1}
                await self.store_rule_job(key,job)
                await self.bridge.event("rule.health_start",name)
                if not combined:result=await self.bridge.rpc(dest,"rule_health_probe",{**args,"repair_actions":[],"session_only":False},timeout=timeout+policy["recovery"]["no_response_seconds"])
                if not isinstance(result,dict):raise ValueError("Invalid health result")
                states=result.get("states",{})
                still_matches=not isinstance(states,dict) or any(r.get("trigger","condition")=="condition" and r["name"] in job.get("rules",[]) and any(c["kind"] in ("exists","missing") for g in r["groups"] for c in g["conditions"]) and matches(r,{"stage":r["stage"],"elapsed_ms":0,"response_received":True,"failure":None,"generating":False},states) for r in policy["fallback"]["rules"])
                verified=result.get("status")=="ready" and result.get("answer")==args["expected"] and (not combined or type(result.get("stream_events")) is int and result["stream_events"]>0) and not still_matches and all(states.get(c["selector"]) is c["expected"] for c in checks)
                reason="ok" if verified else str(result.get("reason","verification_failed"))[:150]
                check={"connection":"ok","page":"ready" if result.get("status")=="ready" else "unverified","response":"verified" if verified else "not_verified","reason":reason,"checked_at":datetime.now(timezone.utc).isoformat()}
                if result.get("status")=="deferred":
                    if combined:
                        await self.store_rule_job(key,{**job,"status":"failed","health_check":check,"last_result":"workflow_validation_deferred","finished_at":time.time()});return
                    await self.store_rule_job(key,{**job,"status":"health_pending","health_attempts":job["health_attempts"]-1,"due":time.time()+job["cooldown"],"health_check":check,"last_result":"health_deferred"});return
                fresh=await self.bridge.get(name)
                if fresh["version"]!=job["version"] or fresh["client_id"]!=job["client"] or job["revision"]!=self.bridge.policies.revision:
                    await self.store_rule_job(key,{**job,"status":"failed","last_result":"configuration_changed"});return
                if verified:
                    await self.clear_availability(fresh,variant)
                    self.breakers.pop(name,None)
                    if variant:self.breakers.pop(name+"/"+variant,None)
                    await self.store_rule_job(key,{**job,"status":"success","health_check":check,"last_result":"verified","finished_at":time.time()})
                    await self.bridge.event("rule.recovered",name,detail="Fresh test response verified")
                else:
                    # Older browser clients may return only a failure message.
                    # Obtain fresh, read-only evidence to identify a new configured trigger.
                    items=capture_items(latest,variant)
                    if items and not states:
                        fallback={"enabled":policy["fallback"]["enabled"],"fatal_indicators":policy["fallback"]["fatal_indicators"],"rules":[],"site_health":{"timeout_seconds":timeout,"require_send":policy["health"]["require_send"],"indicators":[]}}
                        try:
                            page=await self.bridge.rpc({**dest,"fallback":fallback},"site_health_probe",{"recorded_indicators":[i for _,i in items]},timeout=timeout+10)
                            observed=page.get("observed",{}) if isinstance(page,dict) else {}
                            if isinstance(observed,dict):
                                # A non-activated page cannot prove absent model indicators;
                                # positive indicators can identify a newly visible error.
                                states={observation_key(i):observed[i["id"]] for _,i in items if observed.get(i["id"]) is True}
                        except Exception:pass
                    if isinstance(states,dict) and states:
                        obs={"stage":"failure","failure":None,"elapsed_ms":0,"response_received":False,"submission_attempted":False,"generating":False}
                        decision=decide(latest,variant,policy,obs,states)
                        if decision and decision["reason"]!=job["reason"]:
                            new_reason=decision["reason"]
                            await self.persist_availability(latest,variant,decision["scope"],new_reason)
                            check={**check,"reason":new_reason}
                            await self.bridge.event("rule.health_trigger",name,detail=json.dumps({"previous":job["reason"],"reason":new_reason,"rules":decision.get("rules",[])}))
                            if decision.get("rules") and job["attempts"]<job["max_attempts"]:
                                actions=[a for a in decision["actions"] if recovery_action(a)]
                                job={**job,"reason":new_reason,"scope":decision["scope"],"rules":decision["rules"],"actions":actions,"completed_actions":[],"max_attempts":min(job["max_attempts"],job["attempts"]+decision["attempts"]),"cooldown":decision["cooldown"]}
                                await self.store_rule_job(key,{**job,"status":"waiting","due":time.time()+max(decision["cooldown"],decision.get("initial_delay",0)),"health_check":check,"last_result":new_reason})
                                return
                            reason=new_reason
                    if combined:
                        # A fresh tab needs its workflow, but never repeat a
                        # possibly executed click after a lost RPC response.
                        await self.rule_retry(key,{**job,"completed_actions":[]},name,reason,check)
                    else:await self.rule_retry(key,job,name,reason,check)
        except asyncio.CancelledError:raise
        except Exception as exc:
            if key in self.rule_jobs:
                reason=str(getattr(exc,"detail",exc))[:150]
                if any(a.startswith("run_workflow:") for a in job["actions"]) and job.get("status") in ("running","health_checking"):
                    await self.store_rule_job(key,{**job,"status":"failed","last_result":"workflow_outcome_uncertain","finished_at":time.time()})
                elif job.get("status") in ("running","health_checking"):
                    await self.rule_retry(key,job,name,reason,{"connection":"unverified","page":"unverified","response":"not_verified","reason":"rpc_error","checked_at":datetime.now(timezone.utc).isoformat()})
                else:
                    await self.store_rule_job(key,{**job,"status":"failed","last_result":reason,"finished_at":time.time()})

    async def tick_rule_recovery(self,models):
        from .providers import evidence_variant,visible_models
        from .topology import identities
        from .recovery_engine import decide
        # A newly saved trigger-only rule may recover a previously unhealthy destination.
        for model in models:
            for destname in visible_models(model,[]):
                variant=evidence_variant(model,destname)
                ids=identities(model,variant)
                reason=self.confirmed_failure({**model,"destination_id":destname})
                if not reason or reason=="health_unverified":continue
                scope=next((s for s in ("profile","model") if (s,ids[s+"_id"]) in self.confirmed_failures),None)
                if not scope:continue
                key=ids["model_id"]
                if any(j["name"]==model["name"] and j["client"]==model["client_id"] and j["version"]==model["version"] and (j.get("variant")==variant or scope=="profile" and "reset_site_data" in j["actions"]) and j.get("status") in ("waiting","running","actions_completed","actions_incomplete","health_pending","health_checking","health_checked","health_failed") for j in self.rule_jobs.values()):continue
                old=self.rule_jobs.get(key)
                if old and old["revision"]==self.bridge.policies.revision and old.get("status")!="success" :continue
                policy=self.bridge.policies.effective(model,variant)["effective"]
                rules=[r for r in policy["fallback"]["rules"] if r.get("enabled") and r.get("trigger")==reason and not r.get("groups") and not r.get("pre_submission_only")]
                from .recovery_engine import applicable_rule
                rules=[r for r in rules if applicable_rule(model,variant,r)]
                if policy["fallback"].get("enabled") and rules:
                    await self.schedule_rule_recovery(model,variant,scope,{"reason":reason,"actions":[a for r in rules for a in r["actions"]],"attempts":min(r.get("max_attempts",3) for r in rules),"cooldown":max(r.get("cooldown_seconds",60) for r in rules),"initial_delay":max(r.get("initial_delay_seconds",0) for r in rules),"rules":[r["name"] for r in rules]})
        byname={m["name"]:m for m in models}
        for key,job in list(self.rule_jobs.items()):
            m=byname.get(job["name"])
            if m and m["name"] in self.health_tasks:continue
            if not m or job["revision"]!=self.bridge.policies.revision or m["version"]!=job["version"] or m["client_id"]!=job["client"] or (job["variant"] is not None and job["variant"] not in m.get("variants",{})):
                await self.store_rule_job(key,None);continue
            status=job.get("status")
            if job.get("schedule_version",0)<6 and status=="waiting_external":
                done=job.get("completed_actions",[])
                status="health_pending" if done==job["actions"] and job["attempts"]>0 else "waiting"
                job={**job,"status":status,"schedule_version":6,"due":time.time(),"last_result":"actions_completed" if status=="health_pending" else "legacy_job_resumed"}
                await self.store_rule_job(key,job)
            if status in ("success","failed","waiting_external","actions_incomplete"):continue
            if status in ("actions_completed","health_checked","health_failed","health_checking"):
                if m["name"] in self.health_tasks:continue
                if any(a.startswith("run_workflow:") for a in job["actions"]):
                    await self.store_rule_job(key,{**job,"status":"failed","last_result":"workflow_outcome_uncertain","finished_at":time.time()});continue
                job={**job,"status":"health_pending","due":time.time()}
                await self.store_rule_job(key,job)
            if status=="running" and m["name"] not in self.health_tasks:
                if any(a.startswith("run_workflow:") for a in job["actions"]):
                    await self.store_rule_job(key,{**job,"status":"failed","last_result":"workflow_outcome_uncertain","finished_at":time.time()});continue
                await self.rule_retry(key,job,m["name"],"interrupted_previous_execution");continue
            if job["due"]>time.time():continue
            if job.get("status")!="health_pending" and job["attempts"]>=job["max_attempts"]:
                await self.store_rule_job(key,{**job,"status":"failed"});continue
            name=m["name"]
            if (m.get("account_profile") or "reset_site_data" in job["actions"]) and any(x["name"]!=name and x["client_id"]==m["client_id"] and urlsplit(x["url"]).hostname==urlsplit(m["url"]).hostname for x in models):continue # account identity must be isolated
            connection=self.bridge.registry.items.get(m["client_id"])
            try:supported=tuple(int(x) for x in (getattr(connection,"extension_version","") or "").split(".")) >= ((0,7,70) if any(a.startswith("run_workflow:ai-dom-") for a in job["actions"]) else (0,7,67) if any(a.startswith("run_workflow:") for a in job["actions"]) else (0,7,48))
            except ValueError:supported=False
            if not supported:continue
            if m["client_id"] not in self.bridge.registry.items or name in self.health_tasks or self.bridge.locks[name].locked() or len(self.health_tasks)>=3:continue
            if any(other["name"] in self.health_tasks and other["client_id"]==m["client_id"] and urlsplit(other["url"]).netloc==urlsplit(m["url"]).netloc for other in models):continue
            self.health_tasks[name]=asyncio.create_task(self.rule_recovery_probe(key,job,m))

    async def monitor(self, drain):
        # Poll configuration cheaply, while bounding concurrent independent probe tabs.
        self.monitor_drain=drain
        try:
            while True:
                await asyncio.sleep(5)
                for name,task in list(self.health_tasks.items()):
                    if task.done():
                        self.health_tasks.pop(name,None)
                        if not task.cancelled():task.exception()
                if drain.draining:continue
                try:
                    models=await self.bridge.models()
                    self.hierarchy_health.prune(models)
                    await self.tick_rule_recovery(models)
                    known={m["name"] for m in models}
                    self.last_health={k:v for k,v in self.last_health.items() if k in known}
                    self.health_due={k:v for k,v in self.health_due.items() if k in known}
                    self.health_config_keys={k:v for k,v in self.health_config_keys.items() if k in known}
                    self.health_deferred={k:v for k,v in self.health_deferred.items() if k in known}
                    for model in models:
                        if drain.draining:break
                        name=model["name"]
                        if self.health_probe_destination(model) is None or model.get("account_profile"):continue
                        try:fallback=self.effective_site_health(model)
                        except ValueError:continue
                        if fallback is None:
                            self.health_due.pop(name,None)
                            self.health_config_keys.pop(name,None)
                            if self.last_health.get(name,{}).get("source") in ("fresh_tab","manual_fresh_tab"):self.last_health.pop(name,None)
                            continue
                        fingerprint=json.dumps([self.identity(model),model.get("version"),fallback],sort_keys=True)
                        if self.health_config_keys.get(name)!=fingerprint:
                            self.health_config_keys[name]=fingerprint
                            self.health_due.pop(name,None)
                            old=self.last_health.get(name,{})
                            if old.get("identity") and (old["identity"]!=self.identity(model) or old.get("version")!=model.get("version")):self.last_health.pop(name,None)
                        if name in self.health_tasks or time.monotonic()<self.health_due.get(name,0):continue
                        if len(self.health_tasks)>=3:break
                        if self.bridge.locks[name].locked():continue
                        if any(other["name"] in self.health_tasks and other["client_id"]==model["client_id"] and urlsplit(other["url"]).netloc==urlsplit(model["url"]).netloc for other in models):continue
                        self.health_tasks[name]=asyncio.create_task(self.probe_site(model,fallback,drain))
                    # Existing profile diagnostics remain independent from fresh-page checks.
                    if self.config.self_healing or self.config.session_monitor:
                        for model in models:
                            if drain.draining:break
                            name=model["name"];gate=self.bridge.locks[name]
                            if gate.locked() or name in self.health_tasks or model.get("status")!="ready" or model["client_id"] not in self.bridge.registry.items:continue
                            if time.monotonic()<self.profile_health.get(name,0):continue
                            self.profile_health[name]=time.monotonic()+30
                            try:
                                async with gate:
                                    latest=await self.bridge.get(name)
                                    if self.identity(latest)!=self.identity(model):continue
                                    result=await self.bridge.rpc(latest,"health",{"suggest":self.config.self_healing,"session_probe":self.config.session_monitor},timeout=10)
                                row={"status":"possible_login_required" if result.get("session_status")=="possible_login_required" else result.get("status","unknown"),"elements":result.get("elements",{}),"suggestions":result.get("suggestions",{}),"checked_at":datetime.now(timezone.utc).isoformat(),"source":"existing_tab"}
                                if self.effective_site_health(model) is None:self.last_health[name]=row
                                elif name in self.last_health:self.last_health[name]["suggestions"]=row["suggestions"]
                            except HTTPException:
                                if self.effective_site_health(model) is None:self.last_health[name]={"status":"unavailable","checked_at":datetime.now(timezone.utc).isoformat(),"source":"existing_tab"}
                except asyncio.CancelledError:raise
                except Exception:
                    import logging
                    logging.getLogger(__name__).exception("Smart monitor failed")
        finally:
            tasks=list(self.health_tasks.values())
            if self.manual_rule_task and not self.manual_rule_task.done():tasks.append(self.manual_rule_task)
            for task in tasks:task.cancel()
            await asyncio.gather(*tasks,return_exceptions=True)
            self.health_tasks.clear()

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
            "health":self.last_health,"hierarchy_health":self.hierarchy_health.view()}

    def register(self, app, admin):
        @app.post("/api/rule-recovery/scan",dependencies=[Depends(admin)])
        async def run_rules_now():return await self.start_manual_rules()
        @app.get("/api/rule-recovery/scan",dependencies=[Depends(admin)])
        async def manual_rule_status():return self.manual_rule_scan or {"status":"idle","total":0,"checked":0,"results":[]}
        @app.get("/api/rule-recovery",dependencies=[Depends(admin)])
        async def recovery_status():
            from .topology import identities
            models={m["name"]:m for m in await self.bridge.models()}
            out=[]
            for key,job in self.rule_jobs.items():
                m=models.get(job["name"])
                if not m or job.get("variant") is not None and job["variant"] not in m.get("variants",{}):continue
                ids=identities(m,job.get("variant"))
                status=job.get("status","waiting")
                if status=="running" and m["name"] not in self.health_tasks:status="waiting"
                if status=="waiting" and job["attempts"]>=job["max_attempts"]:status="failed"
                if status=="waiting" and m["client_id"] not in self.bridge.registry.items:status="offline"
                if status=="waiting":
                    connection=self.bridge.registry.items.get(m["client_id"])
                    try:supported=tuple(int(x) for x in (getattr(connection,"extension_version","") or "").split(".")) >= ((0,7,70) if any(a.startswith("run_workflow:ai-dom-") for a in job["actions"]) else (0,7,67) if any(a.startswith("run_workflow:") for a in job["actions"]) else (0,7,48))
                    except ValueError:supported=False
                    if not supported:status="extension_update_required"
                    elif (m.get("account_profile") or "reset_site_data" in job["actions"]) and any(x["name"]!=m["name"] and x["client_id"]==m["client_id"] and urlsplit(x["url"]).hostname==urlsplit(m["url"]).hostname for x in models.values()):status="shared_account"
                    elif self.bridge.locks[m["name"]].locked():status="busy"
                out.append({**{k:job.get(k) for k in ("name","variant","reason","actions","rules","attempts","max_attempts","cooldown","initial_delay","last_result","completed_actions","health_check","health_attempts","merged_jobs","source")},"id":key,"status":status,"retry_count":max(0,job["attempts"]-1),"due":job.get("due") if status in ("waiting","offline","health_pending","busy","extension_update_required") else None,"scopes":["global:global"]+[s+":"+ids[s+"_id"] for s in ("device","website","profile","model")]})
            return out
        auth=[Depends(admin)]
        @app.get("/api/smart-engine",dependencies=auth)
        async def get_engine():return self.config.model_dump()
        @app.put("/api/smart-engine",dependencies=auth)
        async def update_engine(config:EngineConfig):return (await self.save(config)).model_dump()
        @app.get("/api/smart-engine/metrics",dependencies=auth)
        async def metrics():return await self.metrics()
