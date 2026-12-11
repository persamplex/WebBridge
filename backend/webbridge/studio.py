"""Client-owned model editing protocol. Browser keys cannot edit other clients."""
import asyncio
import time
import re
from urllib.parse import urlsplit
from uuid import uuid4
from fastapi import HTTPException
from pydantic import BaseModel, Field, ValidationError
from .automation import Locator, RecordedStep, SessionConfig, RuleConfig, check_session, now
from copy import deepcopy

ROLES={"input","send","response","stop","new_chat","completion","private_chat","private_indicator","reasoning"}

class Create(BaseModel):
    name: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$")
    url: str = Field(max_length=2048)
    tab_id: int = Field(ge=0)

class Edit(BaseModel):
    name: str
    version: int = Field(ge=1)
    role: str
    locator: Locator | None = None

class Validate(BaseModel):
    name: str
    version: int = Field(ge=1)
    results: list[dict] = Field(min_length=2,max_length=2)

class Studio:
    def __init__(self, bridge):
        self.bridge=bridge
        self.tasks=set()
        self.validations={}

    async def validate_profile(self,b,m,client_id,name):
        key=(client_id,name)
        self.validations[key]=asyncio.current_task()
        m["status"]="validating";m["validation"]=[];m["validation_stage"]="Preparing"
        try:
            await b.save(m)
            config=m.get("session") or {}
            if config.get("strategy","current")!="current":
                await b.start_session(m)
            for expected in ("PING-731","PONG-842"):
                start=now();started=time.monotonic();first_ms=None;m["validation_stage"]="Waiting for "+expected;await b.save(m)
                count=0
                async def observe(s):
                    nonlocal count,first_ms
                    if first_ms is None:first_ms=round((time.monotonic()-started)*1000)
                    count+=1
                result=await b.rpc(m,"chat",{"elements":m["elements"],"prompt":"Reply with exactly: "+expected,"validation_expected":expected},on_delta=observe)
                passed=isinstance(result,str) and result.strip()==expected and count>0
                m["validation"].append({"expected":expected,"actual":str(result)[:200],"started":start,"ended":now(),"stream_events":count,"first_ms":first_ms,"duration_ms":round((time.monotonic()-started)*1000),"passed":passed})
                await b.save(m)
                if not passed:break
            m["status"]="ready" if len(m["validation"])==2 and all(r["passed"] for r in m["validation"]) else "error"
        except asyncio.CancelledError:
            m["status"]="draft";m["validation"].append({"expected":"Cancelled","passed":False,"error":"Validation cancelled. Website generation may continue."})
        except Exception as e:
            m["status"]="error";m["validation"].append({"expected":m["validation_stage"],"passed":False,"error":str(e.detail) if isinstance(e,HTTPException) else str(e)[:350]})
        finally:
            self.validations.pop(key,None);m.pop("validation_stage",None);await b.save(m)
        if m["status"]=="ready":await b.smart.clear_availability(m)
        return m

    def schedule(self, client_id, connection, raw):
        if len(self.tasks)>=100:
            rid=raw.get("id")
            if isinstance(rid,str) and len(rid)<=80:
                asyncio.create_task(connection.socket.send_json({"type":"studio_result","id":rid,"error":"Studio is busy. Retry shortly."}))
            return
        task=asyncio.create_task(self.handle(client_id,connection,raw))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def handle(self, client_id, connection, raw):
        rid=raw.get("id")
        if not isinstance(rid,str) or len(rid)>80:return
        try:
            if self.bridge.registry.items.get(client_id) is not connection:
                raise HTTPException(401,"Browser disconnected")
            operation=raw.get("operation")
            data=raw.get("data") or {}
            started=time.monotonic()
            await self.bridge.event("studio.request",detail=f"browser={client_id[:8]} · operation={str(operation)[:60]} · id={rid}")
            result=await self.dispatch(client_id,connection,operation,data)
            if self.bridge.registry.items.get(client_id) is connection:
                await connection.socket.send_json({"type":"studio_result","id":rid,"result":result})
                await self.bridge.event("studio.response",detail=f"operation={str(operation)[:60]} · id={rid} · elapsed_ms={round((time.monotonic()-started)*1000)}")
        except Exception as e:
            if isinstance(e,ValidationError):
                errors=e.errors(include_input=False,include_url=False,include_context=False)
                first=errors[0] if errors else {}
                field=".".join(str(x) for x in first.get("loc",()))
                if "selectors" in first.get("loc",()):
                    message="Element selector is invalid or too long. Capture a more specific element or its stable parent."
                else:
                    message="Invalid Studio configuration: "+field+" ("+first.get("msg","Invalid value")+")"
            else:message=str(e.detail) if isinstance(e,HTTPException) else str(e)[:350]
            try:await self.bridge.event("studio.error",detail=f"id={rid} · {message[:200]}")
            except Exception:pass
            try:await connection.socket.send_json({"type":"studio_result","id":rid,"error":message})
            except Exception:pass

    async def dispatch(self,client_id,connection,op,data):
        b=self.bridge
        if op=="list":
            return [b.smart.public_model(m,studio=True) for m in await b.models() if m["client_id"]==client_id]
        if op=="create":
            d=Create.model_validate(data)
            u=urlsplit(d.url)
            if u.scheme not in {"http","https"} or not u.hostname or u.username or u.password:
                raise HTTPException(422,"Unsupported website URL")
            async with b.locks[d.name]:
                existing=await b.models()
                if any(m["name"]==d.name for m in existing):
                    raise HTTPException(409,"Model ID already exists")
                from .automation import website_origin
                if data.get("provider_mode") is True and any(m["client_id"]==client_id and not m.get("account_profile") and website_origin(m["url"])==website_origin(d.url) for m in existing):
                    raise HTTPException(409,"Website profile already exists")
                m={"name":d.name,"url":d.url,"client_id":client_id,"profile":str(uuid4()),"tab_id":d.tab_id,"elements":{},"workflows":{},"status":"draft","version":1,"validation":[]}
                await b.save(m)
                await b.event("studio.create",m["name"])
                return m
        if op=="import":
            from .automation import ImportInput
            d=ImportInput.model_validate({**data,"client_id":client_id})
            u=urlsplit(d.url)
            if u.scheme not in {"http","https"} or not u.hostname or u.username or u.password or not set(d.elements)<=ROLES:
                raise HTTPException(422,"Invalid import")
            if any(not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,59}",k) or not 1<=len(v)<=50 for k,v in d.workflows.items()):
                raise HTTPException(422,"Invalid workflow")
            async with b.locks[d.name]:
                if any(m["name"]==d.name for m in await b.models()):raise HTTPException(409,"Model ID already exists")
                m={"name":d.name,"url":d.url,"client_id":client_id,"profile":str(uuid4()),"tab_id":int(data["tab_id"]),"elements":{k:v.model_dump() for k,v in d.elements.items()},"workflows":{k:[s.clean() for s in v] for k,v in d.workflows.items()},"session":check_session(d.session,d.url) if d.session else None,"status":"draft","version":1,"validation":[]}
                await b.save(m);return m
        name=data.get("name")
        if not isinstance(name,str) or len(name)>80:raise HTTPException(422,"Invalid model")
        if op=="site_health_now":
            m=await b.get(name)
            if m["client_id"]!=client_id:raise HTTPException(403,"Model belongs to another browser")
            if b.registry.items.get(client_id) is not connection:raise HTTPException(401,"Browser disconnected")
            if m.get("version")!=data.get("version"):raise HTTPException(409,"Model changed. Reload the studio.")
            if m.get("status")!="ready" or m.get("account_profile"):raise HTTPException(409,"Validate a normal website profile first")
            if b.locks[name].locked() or name in b.smart.health_tasks:raise HTTPException(409,"Website is busy; try again after the current check or request")
            fallback=b.smart.effective_site_health(m,force=True)
            from types import SimpleNamespace
            return await b.smart.probe_site(m,fallback,SimpleNamespace(draining=False),manual=True)
        if op=="cancel_validation":
            task=self.validations.get((client_id,name))
            if task and not task.cancelling():task.cancel()
            return {"cancelled":bool(task)}
        # Never leave Studio edits queued behind a long-running chat.
        m=await b.get(name)
        if m["client_id"]!=client_id:raise HTTPException(403,"Model belongs to another browser")
        if b.locks[name].locked():raise HTTPException(409,"Model is busy. Cancel or wait before editing.")
        async with b.locks[name]:
            m=await b.get(name)
            if m["client_id"]!=client_id:raise HTTPException(403,"Model belongs to another browser")
            if b.registry.items.get(client_id) is not connection:raise HTTPException(401,"Browser disconnected")
            if op=="bind":
                m["tab_id"]=int(data["tab_id"])
                if data.get("provider_mode") is not True:
                    m["status"]="draft";m["validation"]=[];m["version"]+=1
                await b.save(m);return m
            if data.get("version")!=m["version"]:raise HTTPException(409,"Model changed. Reload the studio.")
            if op=="indicator_capture":
                from .indicators import IndicatorCapture
                from .providers import variant_for
                d=IndicatorCapture.model_validate(data)
                target=variant_for(m,d.variant,ready=False) if d.variant is not None else m
                if d.revision!=target.get("indicator_revision",0):raise HTTPException(409,"Indicator mapping changed; reload Studio")
                target["indicators"]=[i.model_dump() for i in d.items]
                target["indicator_revision"]=d.revision+1
                await b.save(m)
                await b.event("studio.indicators_saved",name,detail="count="+str(len(d.items))+"; model="+str(d.variant or "default"))
                return m
            if op in {"variant_save","variant_delete","variant_validate","variant_workflow","variant_element","variant_session","variant_duplicate","variant_policy_get","variant_policy_save"}:
                from .providers import activation_steps,variant_for
                variant_id=data.get("variant","")
                if not isinstance(variant_id,str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}",variant_id):
                    raise HTTPException(422,"Invalid website model ID")
                variants=m.setdefault("variants",{})
                prior=variants.get(variant_id,{})
                if op!="variant_delete" and "variant_revision" in data and data["variant_revision"]!=prior.get("revision",0):
                    raise HTTPException(409,"Website model changed; reload Studio")
                if op=="variant_save":
                    if len(variants)>=100 and variant_id not in variants:raise HTTPException(422,"Too many website models")
                    default=data.get("activation_mode")=="default"
                    if default and data.get("steps"):raise HTTPException(422,"Default model must not have activation steps")
                    variants[variant_id]={**prior,"elements":prior.get("elements",{}),"workflows":prior.get("workflows",{}),"steps":[] if default else activation_steps(data.get("steps")),"activation_mode":"default" if default else "workflow","status":"draft","revision":prior.get("revision",0)+1}
                elif op=="variant_duplicate":
                    if variant_id in variants:raise HTTPException(409,"Model already exists")
                    if len(variants)>=100:raise HTTPException(422,"Too many website models")
                    source=variant_for(m,data.get("source",""),ready=False)
                    if source.get("revision",0)!=data.get("source_revision"):raise HTTPException(409,"Source model changed")
                    variants[variant_id]={k:deepcopy(v) for k,v in source.items() if k not in {"model_id","validated_version","validated_revision","status","revision"}}
                    variants[variant_id].update(status="draft",revision=1)
                elif op=="variant_session":
                    variant=variant_for(m,variant_id,ready=False)
                    if data.get("session") is None:variant.pop("session",None)
                    else:variant["session"]=check_session(SessionConfig.model_validate(data["session"]),m["url"])
                    variant.update(status="draft",revision=variant.get("revision",0)+1)
                elif op in {"variant_policy_get","variant_policy_save"}:
                    variant_for(m,variant_id,ready=False)
                    from .topology import identities
                    from .policies import PolicyUpdate
                    key=identities(m,variant_id)["model_id"]
                    if op=="variant_policy_save":
                        await b.policies.save("model",key,PolicyUpdate.model_validate({"revision":data.get("policy_revision"),"overrides":data.get("overrides")}))
                    return {"revision":b.policies.revision,"overrides":deepcopy(b.policies.records.get("model:"+key,{})),**b.policies.effective(m,variant_id)}
                elif op=="variant_workflow":
                    variant=variant_for(m,variant_id,ready=False)
                    action=data.get("action","")
                    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,59}",action):raise HTTPException(422,"Invalid model action")
                    steps=data.get("steps",[])
                    if not isinstance(steps,list) or len(steps)>50:raise HTTPException(422,"Invalid workflow")
                    workflows=variant.setdefault("workflows",{})
                    if steps:
                        if action not in workflows and len(workflows)>=50:raise HTTPException(422,"Too many model workflows")
                        workflows[action]=[RecordedStep.model_validate(step).clean() for step in steps]
                    else:workflows.pop(action,None)
                    variant["status"]="draft";variant["revision"]=variant.get("revision",0)+1
                elif op=="variant_element":
                    variant=variant_for(m,variant_id,ready=False)
                    role=data.get("role")
                    if role not in ROLES:raise HTTPException(422,"Invalid element role")
                    elements=variant.setdefault("elements",{})
                    if data.get("locator"):
                        loc=Locator.model_validate(data["locator"])
                        if loc.role!=role:raise HTTPException(422,"Locator role mismatch")
                        elements[role]=loc.model_dump()
                    else:elements.pop(role,None)
                    variant["status"]="draft";variant["revision"]=variant.get("revision",0)+1
                elif op=="variant_delete":
                    variants.pop(variant_id,None)
                    from sqlalchemy import text
                    async with b.sessions() as db:
                        rows=(await db.execute(text("SELECT id,scope FROM api_keys WHERE revoked=:revoked"),{"revoked":False})).all()
                        import json
                        for row in rows:
                            if name+"/"+variant_id in json.loads(row.scope):
                                await db.execute(text("UPDATE api_keys SET revoked=:revoked WHERE id=:id"),{"revoked":True,"id":row.id})
                        await db.commit()
                else:
                    variant=variant_for(m,variant_id,ready=False)
                    effective={**m["elements"],**variant.get("elements",{})}
                    if not {"input","send","response"}<=effective.keys():raise HTTPException(422,"Capture all required elements")
                    variant.update(status="validating",validation_stage="Preparing",validation=[])
                    from .providers import destination
                    key=(client_id,name)
                    self.validations[key]=asyncio.current_task()
                    async def stage(label):
                        nonlocal variant
                        variant["validation_stage"]=label
                        await b.save(m)
                        variant=m["variants"][variant_id]
                    try:
                        async with asyncio.timeout(240):
                            await stage("Preparing")
                            dest=destination(m,name+"/"+variant_id)
                            if variant["steps"]:
                                await stage("Activating model")
                                await b.rpc(dest,"workflow",{"steps":variant["steps"],"value":"","action":"activate_model","reasoning_preset":True,"allow_recovery":False},timeout=120)
                            for action,steps in list(variant.get("workflows",{}).items()):
                                if action.startswith("reasoning_") and not action.endswith("_confirm") and steps:
                                    await stage("Testing "+action)
                                    await b.rpc(dest,"workflow",{"steps":steps,"value":"","action":action,"reasoning_preset":True,"reasoning_verify":next(iter(variant["workflows"].get(action+"_confirm",[])),None),"allow_recovery":False},timeout=120)
                            # Unique token prevents a previous validation response from
                            # being mistaken for the new response in the same Studio tab.
                            version=getattr(connection,"extension_version","") or ""
                            try:modern=tuple(int(x) for x in version.split(".")) >= (0,7,51)
                            except ValueError:modern=False
                            expected="MODEL-"+uuid4().hex[:8].upper() if modern else "MODEL-731"
                            await stage("Waiting for "+expected)
                            count=0
                            async def observe(s):
                                nonlocal count
                                count+=1
                                if count==1:await stage("Checking response")
                            result=await b.rpc(dest,"chat",{"elements":effective,"prompt":"Reply with exactly: "+expected,"validation_expected":expected,"allow_recovery":False},on_delta=observe)
                            passed=isinstance(result,str) and result.strip()==expected and count>0
                            variant["validation"]=[{"expected":expected,"actual":str(result)[:200],"passed":passed,"stream_events":count}]
                            if not passed:raise HTTPException(409,"Website model validation failed: expected "+expected)
                            variant.update(status="ready",validated_version=m["version"],validated_revision=variant.get("revision",0))
                    except asyncio.CancelledError:
                        variant.update(status="draft",validation=[{"passed":False,"error":"Validation cancelled"}])
                    except TimeoutError:
                        variant.update(status="error",validation=[{"passed":False,"error":"Validation timed out during "+variant.get("validation_stage","response check")}])
                    except Exception as exc:
                        details=variant.get("validation") or [{"passed":False}]
                        details[-1]["error"]=str(exc.detail if isinstance(exc,HTTPException) else exc)[:350]
                        variant.update(status="error",validation=details)
                    finally:
                        variant.pop("validation_stage",None)
                        self.validations.pop(key,None)
                await b.save(m)
                if op=="variant_validate" and variant.get("status")=="ready":await b.smart.clear_availability(m,variant_id)
                if op=="variant_validate" and variant.get("status")=="ready" and m.get("status")!="ready" and {"input","send","response"} <= m["elements"].keys():
                    await self.validate_profile(b,m,client_id,name)
                return m
            if op=="fallback":
                config=RuleConfig.model_validate(data["fallback"])
                for rule in config.rules:
                    for group in rule.groups:
                        for condition in group.conditions:
                            if condition.kind in {"exists","missing"} and not condition.selector.strip():raise HTTPException(422,"Element condition requires a selector")
                m["fallback"]=config.model_dump();m["version"]+=1
                await b.save(m);await b.event("fallback.configure",name);return m
            if op=="session":
                m["session"]=check_session(SessionConfig.model_validate(data["session"]),m["url"])
                m["version"]+=1;m["status"]="draft";m["validation"]=[]
                await b.save(m);return m
            if op=="element":
                d=Edit.model_validate(data)
                if d.role not in ROLES:raise HTTPException(422,"Invalid element role")
                if d.locator:
                    if d.locator.role!=d.role:raise HTTPException(422,"Locator role mismatch")
                    m["elements"][d.role]=d.locator.model_dump()
                else:m["elements"].pop(d.role,None)
                m["version"]+=1;m["status"]="draft";m["validation"]=[]
                await b.save(m);await b.event("studio.element",name,detail=d.role);return m
            if op=="workflow":
                action=data.get("action","")
                if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,59}",action):raise HTTPException(422,"Invalid action name")
                steps=data.get("steps")
                if not isinstance(steps,list) or not 1<=len(steps)<=50:raise HTTPException(422,"Invalid action steps")
                m.setdefault("workflows",{})[action]=[RecordedStep.model_validate(s).clean() for s in steps]
                m["version"]+=1;m["status"]="draft";m["validation"]=[]
                await b.save(m);return m
            if op=="validate":
                if not {"input","send","response"}<=m["elements"].keys():raise HTTPException(422,"Capture all required elements")
                return await self.validate_profile(b,m,client_id,name)
            raise HTTPException(422,"Unknown studio operation")
