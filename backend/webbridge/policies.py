"""Validated, revisioned policy inheritance without duplicating DOM mappings."""
import asyncio
import json
from copy import deepcopy
from typing import Literal
from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator
from sqlalchemy import text
from .topology import identities

SCOPES=("global","device","website","profile","model")
SECTIONS=("health","recovery","failover","fallback","idle_tabs","execution","autonomous")
class FailoverPolicy(BaseModel):
    model_config=ConfigDict(extra="forbid")
    enabled:bool=True
    cross_tier:bool=True
    allow_unknown_health:bool=True
    max_attempts:int=Field(default=5,ge=1,le=50)
    cooldown_seconds:int=Field(default=60,ge=15,le=3600)

class HealthPolicy(BaseModel):
    model_config=ConfigDict(extra="forbid")
    enabled:bool|None=None
    interval_seconds:int|None=Field(default=None,ge=30,le=86400)
    timeout_seconds:int|None=Field(default=None,ge=5,le=120)
    require_send:bool=False
    failure_threshold:int=Field(default=1,ge=1,le=20)
    recovery_threshold:int=Field(default=1,ge=1,le=20)

class IdleTabsPolicy(BaseModel):
    model_config=ConfigDict(extra="forbid")
    ttl_seconds:int=Field(default=0,ge=0,le=86400,strict=True)

class AutonomousPolicy(BaseModel):
    model_config=ConfigDict(extra="forbid",strict=True)
    enabled:bool=True
    optimization:bool=True

class ExecutionPolicy(BaseModel):
    model_config=ConfigDict(extra="forbid",strict=True)
    context_budget_chars:int=0
    reuse_page_context:bool=True
    context_refresh_turns:int=Field(default=4,ge=1,le=50)
    auto_repair:bool=True
    repair_attempts:int=Field(default=2,ge=1,le=3)
    activity_summaries:bool=True

    @field_validator("context_budget_chars")
    @classmethod
    def budget_range(cls,v):
        if v!=0 and not 2048<=v<=200000:raise ValueError("Use 0 (automatic) or 2048–200000 characters")
        return v

def execution_defaults(settings=None):
    if settings is None:
        from .agent_manager import mode_settings
        settings=mode_settings()
    return ExecutionPolicy(context_budget_chars=settings["context_default_budget"] if settings["dynamic_context"] else 0,
        auto_repair=settings["auto_repair"],repair_attempts=settings["repair_attempts"],activity_summaries=settings["activity_summaries"]).model_dump()

def resolve_execution(records,profile=None,variant=None,until="model",settings=None,device=None):
    """Existing agent-mode config is a compatibility fallback, never a competing override."""
    if settings is None:
        from .agent_manager import mode_settings
        settings=mode_settings()
    effective=execution_defaults(settings)
    sources={k:"default" for k in effective}
    if profile is not None:
        ids=identities(profile,variant)
        budgets=settings.get("context_budgets",{}) if settings.get("dynamic_context",True) else {}
        name=profile["name"]
        if until in ("profile","model") and name in budgets:
            effective["context_budget_chars"]=budgets[name];sources["context_budget_chars"]="legacy_agent"
        if until=="model" and variant is not None and name+"/"+variant in budgets:
            effective["context_budget_chars"]=budgets[name+"/"+variant];sources["context_budget_chars"]="legacy_agent"
        chain=[("global","global"),("device",ids["device_id"]),("website",ids["website_id"]),("profile",ids["profile_id"]),("model",ids["model_id"])]
    else:
        chain=[("global","global"),("device",device)]
    for scope,key in chain:
        for field,value in records.get(scope+":"+str(key),{}).get("execution",{}).items():
            effective[field]=value;sources[field]=scope
        if scope==until:break
    return effective,sources

class PolicyUpdate(BaseModel):
    model_config=ConfigDict(extra="forbid")
    revision:int=Field(ge=0)
    overrides:dict=Field(default_factory=dict,max_length=7)

def schemas():
    from .automation import RecoveryConfig,RuleConfig
    return {"health":HealthPolicy,"recovery":RecoveryConfig,"failover":FailoverPolicy,"fallback":RuleConfig,"idle_tabs":IdleTabsPolicy,"execution":ExecutionPolicy,"autonomous":AutonomousPolicy}

def defaults():
    result={k:v().model_dump() for k,v in schemas().items()}
    # Health has its own single canonical section.
    result["fallback"].pop("site_health",None)
    result["execution"]=execution_defaults()
    return result

def validate_patch(scope,patch):
    if not isinstance(patch,dict) or not set(patch)<=set(SECTIONS):
        raise ValueError("Invalid policy sections")
    for section,fields in patch.items():
        if not isinstance(fields,dict):raise ValueError("Policy section must be an object")
        if section=="fallback" and "site_health" in fields:raise ValueError("Use the health section")
        if scope in ("global","device") and section=="fallback" and (fields.get("fatal_indicators") or any(c.get("kind") in ("exists","missing") for r in fields.get("rules",[]) for g in r.get("groups",[]) for c in g.get("conditions",[]))):
            raise ValueError("DOM-specific conditions belong to a website, profile or model")
        if section=="fallback" and scope!="model" and any(r.get("dom_steps") is not None for r in fields.get("rules",[])):
            raise ValueError("Generated DOM workflows belong to a single model")
        model=schemas()[section]
        # Validate partial fields by filling in schema defaults; keep only supplied keys.
        validated=model.model_validate(fields).model_dump()
        patch[section]={k:validated[k] for k in fields}
        if section=="fallback" and fields.get("rules") and "enabled" not in fields:patch[section]["enabled"]=True
    return patch

def legacy_patch(profile):
    """Existing per-profile settings are explicit overrides; never discard them."""
    result={}
    if profile.get("recovery"):result["recovery"]=deepcopy(profile["recovery"])
    if profile.get("fallback"):
        fallback=deepcopy(profile["fallback"])
        health=fallback.pop("site_health",{})
        # None was the legacy inherit marker.
        result["health"]={k:v for k,v in health.items() if k in HealthPolicy.model_fields and v is not None}
        result["fallback"]=fallback
    return result

def resolve(records,profile,variant=None,until="model"):
    ids=identities(profile,variant)
    effective=defaults();sources={s:{k:"default" for k in values} for s,values in effective.items()}
    def apply(patch,source):
        for section,fields in patch.items():
            for field,value in fields.items():
                if section=="fallback" and field in ("rules","fatal_indicators"):
                    if fields.get("enabled",True):
                        effective[section][field].extend(deepcopy(value))
                elif section=="fallback" and field=="enabled":
                    effective[section][field]=effective[section][field] or value
                else:effective[section][field]=deepcopy(value)
                sources[section][field]=source
    for scope,key in (("global","global"),("device",ids["device_id"]),("website",ids["website_id"]),("profile",ids["profile_id"]),("model",ids["model_id"])):
        entry=records.get(scope+":"+key)
        if scope=="profile" and entry is None:apply(legacy_patch(profile),"legacy_profile")
        if entry is not None:apply(entry,scope)
        if scope==until:break
    effective["execution"],sources["execution"]=resolve_execution(records,profile,variant,until)
    return {"identity":ids,"effective":effective,"sources":sources}

class PolicyStore:
    def __init__(self,bridge):
        self.bridge=bridge;self.records={};self.revision=0;self.lock=asyncio.Lock();self.on_change=None
    async def load(self):
        async with self.bridge.sessions() as db:
            row=(await db.execute(text("SELECT revision,config FROM policy_settings WHERE id=1"))).first()
        self.revision=row[0] if row else 0
        self.records=json.loads(row[1]) if row else {}
        # Migrate old per-browser TTL once, retaining the existing value.
        # Clear the legacy column in the same transaction so Reset to parent
        # does not resurrect it after a restart.
        async with self.bridge.sessions() as db:
            legacy=(await db.execute(text("SELECT id,tab_ttl_seconds FROM browser_clients WHERE tab_ttl_seconds>0"))).all()
            if legacy:
                for key,value in legacy:
                    self.records.setdefault("device:"+key,{}).setdefault("idle_tabs",{}).setdefault("ttl_seconds",value)
                self.revision+=1
                await db.execute(text("INSERT INTO policy_settings(id,revision,config) VALUES (1,:revision,:config) ON CONFLICT(id) DO UPDATE SET revision=:revision,config=:config"),{"revision":self.revision,"config":json.dumps(self.records)})
                await db.execute(text("UPDATE browser_clients SET tab_ttl_seconds=0 WHERE tab_ttl_seconds>0"))
                await db.commit()
        for patch in self.records.values():
            patch.get("health",{}).pop("authorized_session_selector",None)
    async def prune_orphans(self):
        """Startup only, before accepting requests. Preserve every reachable
        scope including offline devices, drafts and inactive variants.
        Journal, incidents and their rollback evidence are untouched."""
        from uuid import UUID
        async with self.lock:
            async with self.bridge.sessions() as db:
                profiles=[json.loads(raw) for (raw,) in (await db.execute(text("SELECT config FROM web_models"))).all()]
                valid={"global:global"}|{"device:"+x for (x,) in (await db.execute(text("SELECT id FROM browser_clients"))).all()}
                for p in profiles:
                    for v in [None,*p.get("variants",{})]:
                        ids=identities(p,v)
                        valid.update(k+":"+ids[k+"_id"] for k in ("device","website","profile","model"))
                orphan=[]
                for key in self.records:
                    scope,sep,identifier=key.partition(":")
                    if not sep or scope not in ("device","website","profile","model") or key in valid:continue
                    try:UUID(identifier)
                    except (ValueError,TypeError):continue
                    orphan.append(key)
                if not orphan:return []
                records={k:deepcopy(v) for k,v in self.records.items() if k not in orphan}
                result=await db.execute(text("UPDATE policy_settings SET revision=:new,config=:config WHERE id=1 AND revision=:old"),{"new":self.revision+1,"old":self.revision,"config":json.dumps(records)})
                if not result.rowcount:raise HTTPException(409,"Policy revision changed during startup cleanup")
                await db.commit()
                self.records=records;self.revision+=1
                return sorted(orphan)

    def effective(self,profile,variant=None):
        return resolve(self.records,profile,variant)
    async def target(self,scope,key):
        if scope=="global" and key=="global":return None,None
        if scope=="device":
            async with self.bridge.sessions() as db:
                row=(await db.execute(text("SELECT id FROM browser_clients WHERE id=:id"),{"id":key})).first()
            if row:return None,None
        for p in await self.bridge.models():
            ids=identities(p)
            if ids.get(scope+"_id")==key:return p,None
            if scope=="model":
                for v in p.get("variants",{}):
                    if identities(p,v)["model_id"]==key:return p,v
        raise HTTPException(404,"Unknown policy target")
    async def workflow_options(self,scope,key):
        if scope not in ("website","profile","model"):return []
        from .providers import model_workflows
        found={}
        for p in await self.bridge.models():
            for v in [None,*p.get("variants",{})]:
                ids=identities(p,v)
                if scope!="global" and ids.get(scope+"_id")!=key:continue
                for name,steps in model_workflows(p,v).items():
                    if not steps or name.endswith("_confirm"):continue
                    item=found.setdefault(name,{"name":name,"destinations":[],"requires_value":False})
                    item["destinations"].append(p["name"]+("/"+v if v else ""))
                    item["requires_value"]|=any(step.get("operation") in ("fill","select") for step in steps)
        return sorted(found.values(),key=lambda x:x["name"])

    async def save(self,scope,key,payload):
        async with self.lock:
            await self.target(scope,key)
            if payload.revision!=self.revision:raise HTTPException(409,"Policy changed; reload settings")
            try:patch=validate_patch(scope,deepcopy(payload.overrides))
            except (ValueError,ValidationError) as exc:raise HTTPException(422,"Invalid policy override: "+str(exc).splitlines()[0]) from exc
            if patch.get("fallback",{}).get("rules"):
                from .recovery_engine import workflow_action
                rules=patch["fallback"]["rules"]
                names={a.split(":",1)[1] for r in rules for a in r["actions"] if workflow_action(a)}
                if names:
                    options={x["name"]:x for x in await self.workflow_options(scope,key)}
                    # Existing dangling references remain editable/removable.
                    old_rules=self.records.get(scope+":"+key,{}).get("fallback",{}).get("rules",[])
                    for r in rules:
                        if r in old_rules or r.get("dom_steps"):continue
                        for a in r["actions"]:
                            if not workflow_action(a):continue
                            name=a.split(":",1)[1]
                            if name not in options:raise HTTPException(422,"Recorded workflow not found in this scope: "+name)
                            if options[name]["requires_value"] and not r.get("workflow_value"):raise HTTPException(422,"Workflow requires an input value: "+name)
            records=deepcopy(self.records)
            # An empty profile override explicitly resets legacy profile policy.
            if patch or scope=="profile":records[scope+":"+key]=patch
            else:records.pop(scope+":"+key,None)
            revision=self.revision+1
            async with self.bridge.sessions() as db:
                result=await db.execute(text("UPDATE policy_settings SET revision=:new,config=:config WHERE id=1 AND revision=:old"),
                    {"new":revision,"old":self.revision,"config":json.dumps(records)})
                if not result.rowcount:
                    if self.revision!=0:raise HTTPException(409,"Policy changed; reload settings")
                    result=await db.execute(text("INSERT INTO policy_settings(id,revision,config) VALUES (1,:new,:config) ON CONFLICT(id) DO NOTHING"),
                        {"new":revision,"config":json.dumps(records)})
                    if not result.rowcount:raise HTTPException(409,"Policy changed; reload settings")
                await db.commit()
            self.records=records;self.revision=revision
            if self.on_change:await self.on_change()
            return {"revision":revision,"overrides":deepcopy(patch)}
    def register(self,app,admin):
        auth=[Depends(admin)]
        @app.get("/api/policies",dependencies=auth)
        async def list_policies():
            return {"revision":self.revision,"defaults":defaults(),"overrides":deepcopy(self.records)}
        @app.get("/api/policies/{scope}/{key}",dependencies=auth)
        async def get_policy(scope:Literal["global","device","website","profile","model"],key:str):
            p,v=await self.target(scope,key)
            result={"revision":self.revision,"overrides":deepcopy(self.records.get(scope+":"+key,legacy_patch(p) if scope=="profile" and p else {}))}
            if p:result.update(resolve(self.records,p,v,until=scope))
            else:
                effective=defaults();sources={s:{k:"default" for k in fields} for s,fields in effective.items()}
                for level,target in (("global","global"),("device",key)):
                    for section,fields in self.records.get(level+":"+target,{}).items():
                        for field,value in fields.items():
                            if section=="fallback" and field in ("rules","fatal_indicators"):
                                if fields.get("enabled",True):effective[section][field].extend(deepcopy(value))
                            elif section=="fallback" and field=="enabled":effective[section][field]=effective[section][field] or value
                            else:effective[section][field]=deepcopy(value)
                            sources[section][field]=level
                    if level==scope:break
                result.update(effective=effective,sources=sources)
            if p is None:
                result["effective"]["execution"],result["sources"]["execution"]=resolve_execution(self.records,until=scope,device=key)
            parent_records={k:v for k,v in self.records.items() if k!=scope+":"+key}
            inherited,inherit_sources=resolve_execution(parent_records,p,v,scope,device=key)
            from .request_limits import load
            limits=load()
            result["execution_inherited"]=inherited
            result["execution_inherited_sources"]=inherit_sources
            result["workflow_options"]=await self.workflow_options(scope,key)
            result["execution_limits"]={"automatic_budget":limits.overflow_budget if limits.auto_compact else 0,"browser_limit":200000,"max_input_chars":limits.max_input_chars,"max_messages":limits.max_messages}
            return result
        @app.post("/api/policies/test-rule",dependencies=auth)
        async def test_rule(payload:dict):
            """Match against recorded real failure evidence; never submit or mutate a site."""
            from .automation import FallbackRule,RuleConfig
            from .recovery_engine import rule_matches
            from .providers import visible_models,evidence_variant
            try:
                rule=FallbackRule.model_validate(payload.get("rule"))
                RuleConfig(rules=[rule])
                scope=payload.get("scope","global");key=payload.get("key","global")
                if scope not in SCOPES or not isinstance(key,str):raise ValueError("Invalid scope")
            except (ValueError,TypeError) as exc:raise HTTPException(422,"Invalid test: "+str(exc).splitlines()[0])
            await self.target(scope,key)
            out=[];seen=set()
            for model in await self.bridge.models():
                for dest in visible_models(model,[]):
                    variant=evidence_variant(model,dest)
                    ids=identities(model,variant)
                    alias=identities(model)
                    target=ids.get(scope+"_id")
                    if scope!="global" and target!=key and not (scope=="model" and dest==model["name"] and alias["model_id"]==key):continue
                    if ids["model_id"] in seen:continue
                    seen.add(ids["model_id"])
                    reason=self.bridge.smart.confirmed_failure({**model,"destination_id":dest})
                    record=None;obs=None;states={}
                    if reason:
                        # Old traces for a default-model alias use the base identity.
                        model_ids=[ids["model_id"]]
                        if variant and evidence_variant(model,model["name"])==variant:model_ids.append(alias["model_id"])
                        async with self.bridge.sessions() as db:
                            rows=(await db.execute(text("SELECT timestamp,request_id,detail FROM execution_events WHERE stage='recovery.decision' AND profile_id=:p AND device_id=:d AND (model_id=:m OR model_id=:alias) ORDER BY timestamp DESC LIMIT 20"),{"p":ids["profile_id"],"d":ids["device_id"],"m":model_ids[0],"alias":model_ids[-1]})).all()
                            for ts,rid,raw in rows:
                                try:detail=json.loads(raw)
                                except (ValueError,TypeError):continue
                                if detail.get("reason")!=reason:continue
                                record={"timestamp":ts,"request_id":rid}
                                if isinstance(detail.get("observation"),dict):
                                    obs=detail["observation"];states=detail.get("selectors",{});break
                                row=(await db.execute(text("SELECT detail FROM execution_events WHERE stage='indicator.observed' AND request_id=:rid AND timestamp<=:ts ORDER BY timestamp DESC LIMIT 1"),{"rid":rid,"ts":ts})).first()
                                if row:
                                    try:
                                        rawobs=json.loads(row[0]);states={i["selector"]:True if i["status"]=="found" else False if i["status"]=="missing" else None for i in rawobs["states"]}
                                        # Old observations did not persist timing or response flags.
                                        obs={"stage":rawobs["stage"],"elapsed_ms":None,"response_received":None,"generating":None,"failure":reason}
                                    except (ValueError,KeyError,TypeError):pass
                                break
                    if rule.trigger=="message_too_long":
                        async with self.bridge.sessions() as db:
                            length=(await db.execute(text("SELECT timestamp,request_id,detail FROM execution_events WHERE stage='chat.message_too_long' AND model_id=:id ORDER BY timestamp DESC LIMIT 1"),{"id":ids["model_id"]})).first()
                        reason=None;obs=None;states={}
                        if length and json.loads(length[2]).get("confirmed_rejection") is True:
                            reason="message_too_long";record={"timestamp":length[0],"request_id":length[1]}
                            obs={"stage":"failure","failure":reason,"elapsed_ms":None,"response_received":False,"generating":False}
                    if not rule.enabled:matched=False;detail="rule_disabled"
                    elif rule.trigger!="condition" and not rule.groups:matched=rule.trigger==reason;detail="recorded_failure" if reason else "no_recorded_failure"
                    elif not obs:matched=None;detail="no_condition_evidence"
                    else:
                        conditions=[c for g in rule.groups for c in g.conditions]
                        unknown=any((c.kind in ("exists","missing") and states.get(c.selector) is None) or (c.kind=="no_response" and (obs.get("elapsed_ms") is None or obs.get("response_received") is None)) or (c.kind=="response_received" and obs.get("response_received") is None) or (c.kind=="generating" and obs.get("generating") is None) for c in conditions)
                        if unknown:matched=None;detail="incomplete_condition_evidence"
                        else:matched=rule_matches(rule.model_dump(),obs,states,reason);detail="recorded_observation"
                    out.append({"destination":model["name"]+("/"+variant if variant else ""),"reason":reason,"matched":matched,"detail":detail,"observed_at":record["timestamp"] if record else None,"actions":rule.actions if matched else []})
            return {"mode":"recorded_evidence","matched":True if any(x["matched"] is True for x in out) else None if not out or any(x["matched"] is None for x in out) else False,"destinations":out,"changed_site":False}
        @app.put("/api/policies/{scope}/{key}",dependencies=auth)
        async def put_policy(scope:Literal["global","device","website","profile","model"],key:str,payload:PolicyUpdate):
            return await self.save(scope,key,payload)
