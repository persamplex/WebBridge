"""Model-local, evidence-backed Rule proposals using existing policy transactions."""
from copy import deepcopy
from .json_bridge import strict_function_tool
from fastapi import HTTPException
from sqlalchemy import text
from .topology import identities
from .providers import destination
from .recovery_engine import observation_plan,rule_matches
from .policies import PolicyUpdate,validate_patch,resolve
import json,time,re

async def evidence(a,p,v):
    if not p:return []
    allowed=set(observation_plan(p,v,a.b.policies.effective(p,v)["effective"]))
    async with a.b.sessions() as db:
        rows=(await db.execute(text("SELECT detail,trace_id,request_id FROM execution_events WHERE stage IN ('recovery.decision','repair.observed_failure') AND model_id=:id ORDER BY timestamp DESC LIMIT 40"),{"id":identities(p,v)["model_id"]})).all()
    out=[];seen=set()
    for raw,trace,request in rows:
        try:d=json.loads(raw)
        except (ValueError,TypeError):continue
        if not isinstance(d,dict) or d.get("scope")!="model":continue
        fingerprint=(trace or request or raw,d.get("reason"),d.get("observation",{}).get("stage") if isinstance(d.get("observation"),dict) else None)
        if fingerprint in seen:continue
        obs=d.get("observation");reason=d.get("reason")
        if not isinstance(obs,dict) or obs.get("stage") not in ("before_send","failure","waiting"):continue
        if reason not in ("send_failed","workflow_failed","service_error","required_missing"):continue
        if d.get("submission_attempted") is not False:continue
        seen.add(fingerprint)
        states=d.get("selectors")
        out.append({"reason":reason,"observation":{k:obs.get(k) for k in ("stage","elapsed_ms","response_received","generating","failure")},"selectors":{k:val for k,val in (states.items() if isinstance(states,dict) else []) if k in allowed and type(val) is bool}})
        if len(out)>=20:break
    return out

def selector_ids(rows):return sorted({k for e in rows for k in e["selectors"]})

def public_evidence(rows):
    selectors=selector_ids(rows)
    return [{**e,"selectors":{"s"+str(selectors.index(k)):val for k,val in e["selectors"].items()}} for e in rows[:8]]

def tool():
    cond={"type":"object","properties":{"kind":{"type":"string","enum":["exists","missing","send_failed","workflow_failed","response_failed","generating","response_received"]},"selector":{"type":"string","maxLength":20},"negate":{"type":"boolean"}},"required":["kind"],"additionalProperties":False}
    group={"type":"object","properties":{"operator":{"type":"string","enum":["and","or"]},"conditions":{"type":"array","minItems":1,"maxItems":4,"items":cond}},"required":["conditions"],"additionalProperties":False}
    rule={"type":"object","properties":{"name":{"type":"string","maxLength":65},"trigger":{"type":"string","enum":["send_failed","workflow_failed","service_error","required_missing"]},"stage":{"type":"string","enum":["before_send","failure"]},"operator":{"type":"string","enum":["and","or"]},"groups":{"type":"array","maxItems":4,"items":group},"actions":{"type":"array","minItems":1,"maxItems":3,"items":{"type":"string","enum":["reload","home","reopen"]}},"max_attempts":{"type":"integer","minimum":1,"maximum":3},"cooldown_seconds":{"type":"integer","minimum":30,"maximum":3600}},"required":["name","trigger","stage","actions","max_attempts","cooldown_seconds"],"additionalProperties":False}
    return strict_function_tool("propose_rule","Create or revise an AI-owned rule for a recorded pre-submission failure. Use observed selector IDs. Non-destructive actions only.",{"diagnosis":{"type":"string","maxLength":2000},"rule":rule},["diagnosis","rule"])

def candidate(raw,rows):
    from .automation import FallbackRule
    raw=deepcopy(raw);selectors=selector_ids(rows)
    for g in raw.get("groups",[]):
        for c in g["conditions"]:
            if c["kind"] in ("exists","missing"):
                ref=c["selector"]
                if not re.fullmatch(r"s[0-9]+",ref):raise ValueError("unobserved selector")
                c["selector"]=selectors[int(ref[1:])]
    raw["name"]="AI repair: "+raw["name"][:65];raw["enabled"]=True;raw["pre_submission_only"]=True
    rule=FallbackRule.model_validate(raw).model_dump()
    if rule["trigger"] not in ("send_failed","workflow_failed","service_error","required_missing") or not set(rule["actions"])<={"reload","home","reopen"} or rule["max_attempts"]>3 or rule["initial_delay_seconds"]>300:raise ValueError("unsupported repair rule")
    hits=[e for e in rows if e["observation"]["stage"]==rule["stage"] and rule_matches(rule,{**e["observation"],"submission_attempted":False},e["selectors"],e["reason"])]
    if not hits:raise ValueError("no matching observation")
    healthy={"stage":rule["stage"],"elapsed_ms":0,"response_received":True,"generating":False,"failure":None,"submission_attempted":False}
    if rule_matches(rule,healthy,{k:False for k in selectors},None):raise ValueError("healthy control matched")
    return rule,len(hits)

async def apply(a,row,p,v,raw,observations):
    from .auto_repair import repair_context
    if row.get("change") and not row.get("rolled_back") or row["count"]<3:return await a.transition(row,"Queued","insufficient_rule_evidence",due=time.time()+300)
    # The selector ID mapping must still refer to the exact evidence the agent saw.
    if observations!=await evidence(a,p,v):return await a.transition(row,"Queued","rule_evidence_changed",due=time.time()+60)
    try:rule,count=candidate(raw,observations)
    except (ValueError,TypeError,KeyError,IndexError):return await a.transition(row,"Failed","rule_failed_evidence_validation")
    revision=a.b.policies.revision;key="model:"+row["scope_id"]
    old=deepcopy(a.b.policies.records.get(key,{}));new=deepcopy(old)
    section=new.setdefault("fallback",{});rules=section.setdefault("rules",[])
    owned=set(row.get("owned_rules",[]));effective=a.b.policies.effective(p,v)["effective"]["fallback"]["rules"]
    if any(r["name"]==rule["name"] for r in effective) and rule["name"] not in owned:return await a.transition(row,"Failed","rule_name_conflict")
    rules[:]=[r for r in rules if r["name"]!=rule["name"]];rules.append(rule);section["enabled"]=True
    try:new=validate_patch("model",new)
    except ValueError:return await a.transition(row,"Failed","rule_schema_invalid")
    records=deepcopy(a.b.policies.records);records[key]=new;policy=resolve(records,p,v)["effective"]
    if len(policy["fallback"]["rules"])>100:return await a.transition(row,"Failed","rule_capacity")
    await a.transition(row,"Validating","rule_observation_replay_passed")
    row["tests"]=(row.get("tests",[])+[{"status":"ready","reason":"recorded_failure_matches_rule","matches":count}])[-12:]
    conn=a.b.registry.items.get(p["client_id"])
    try:combined=tuple(map(int,(getattr(conn,"extension_version","") or "").split(".")))>=(0,7,65)
    except ValueError:combined=False
    if combined:
        test=await a.verify(p,v,policy_override=policy,actions=rule["actions"])
    else:
        marker=repair_context.set(True)
        try:result=await a.b.rpc(destination(p,row["target"]),"rule_health_probe",{"repair_actions":rule["actions"],"session_only":True},timeout=100)
        except HTTPException:result={}
        finally:repair_context.reset(marker)
        if not isinstance(result,dict):result={}
        if result.get("status") in ("deferred","interrupted"):return await a.transition(row,"Waiting for Browser","isolated_action_deferred",due=time.time()+120)
        if result.get("status")!="preparation_completed" or result.get("completed_actions")!=rule["actions"]:return await a.transition(row,"Failed","isolated_action_failed")
        test=await a.verify(p,v,policy_override=policy)
    row["tests"]=(row.get("tests",[])+[test])[-12:]
    if test["status"]=="deferred":return await a.transition(row,"Waiting for Browser",test["reason"],due=time.time()+120)
    if test["status"]!="ready":return await a.transition(row,"Failed","rule_candidate_probe_failed")
    if row.get("pause_requested") or not a.config["enabled"] or a.b.locks[p["name"]].locked() or a.b.policies.revision!=revision or await a.b.get(p["name"])!=p:return await a.transition(row,"Queued","configuration_or_load_changed",due=time.time()+60)
    change={"kind":"rule","before":old,"after":new,"revision":revision,"rule_name":rule["name"],"applied_at":time.time()}
    if combined:change["actions"]=rule["actions"]
    await a.transition(row,"Repairing","applying_verified_rule",change=change,rolled_back=False)
    async with a.b.locks[p["name"]]:
        if row.get("pause_requested") or not a.config["enabled"] or await a.b.get(p["name"])!=p:
            row.pop("change",None);return await a.transition(row,"Queued","configuration_changed_before_apply",due=time.time()+60)
        try:await a.b.policies.save("model",row["scope_id"],PolicyUpdate(revision=revision,overrides=new))
        except HTTPException:
            row.pop("change",None);return await a.transition(row,"Queued","policy_conflict",due=time.time()+60)
    row["owned_rules"]=sorted(owned|{rule["name"]})
    await a.transition(row,"Validating","post_apply_rule_check")
    return await a.reconcile(row,p,v)
