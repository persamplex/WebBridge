"""DOM-evidenced, model-local generated workflows using the existing Rule engine.

The planner chooses observed opaque references. No arbitrary selectors, scripts,
credentials, text entry, navigation or unrestricted page text are AI inputs.
A detector and its workflow live in one existing policy transaction.
"""
import re,time
from copy import deepcopy
from .json_bridge import strict_function_tool
from fastapi import HTTPException
from .topology import identities
from .policies import PolicyUpdate,validate_patch,resolve
from .providers import destination,variant_ready
from .recovery_engine import rule_plan

LABELS={"close":"dismiss","dismiss":"dismiss","not now":"dismiss","skip":"dismiss","cancel":"dismiss","try again":"retry","retry":"retry","continue":"continue","continue to chat":"continue","back to chat":"continue","open chat":"continue","بستن":"dismiss","لغو":"dismiss","فعلاً نه":"dismiss","تلاش مجدد":"retry","ادامه":"continue"}
SELECTOR=re.compile(r'([a-z][a-z0-9-]{0,30})\[(?:id|data-testid|data-test)="([A-Za-z][A-Za-z0-9_-]{0,63})"\]')
def valid_selector(s):
    m=SELECTOR.fullmatch(s) if isinstance(s,str) else None
    return bool(m and not re.search(r"[0-9a-f]{12,}",m[2],re.I))
def sanitize(raw):
    out=[]
    for item in raw[:24] if isinstance(raw,list) else []:
        if not isinstance(item,dict) or not valid_selector(item.get("selector")):continue
        tag=SELECTOR.fullmatch(item["selector"])[1]
        kind=item.get("kind")
        if kind not in ("login_form","dialog","alert","control"):continue
        label=item.get("label")
        action=LABELS.get(label) if isinstance(label,str) else None
        if action!=item.get("action") or not action or tag not in ("button","div","span"):label=action=None
        if kind=="control" and not action:continue
        if any(x["selector"]==item["selector"] for x in out):continue
        out.append({"ref":"d"+str(len(out)),"selector":item["selector"],"tag":tag,"kind":kind,"action":action,"label":label})
    return out

def observation(raw):
    if not isinstance(raw,dict):return {}
    signals=raw.get("page_signals") if isinstance(raw.get("page_signals"),dict) else {}
    mapping=raw.get("mapping") if isinstance(raw.get("mapping"),dict) else {}
    return {"page_signals":{k:signals.get(k) is True for k in ("password_field","account_field","one_time_code_field","dialog","alert")},
            "mapping":{k:"available" if mapping[k]=="available" else "unavailable" for k in ("input","send","response","stop") if k in mapping},
            "dom_candidates":sanitize(raw.get("dom_candidates"))}

def public(items):
    return [{k:x[k] for k in ("ref","kind","tag","action","label")} for x in items]

def tool():
    ref={"type":"string","pattern":"^d[0-9]{1,2}$"}
    return strict_function_tool("propose_dom_workflow","Build a model-local DOM detector and recovery workflow from the latest inspect_dom evidence. Only click refs with a safe action. Every detector ref must disappear after recovery. No credentials, guessed selectors, or scripts.",{"diagnosis":{"type":"string","maxLength":2000},"name":{"type":"string","minLength":1,"maxLength":50},"detector":{"type":"array","minItems":1,"maxItems":4,"items":ref},"clicks":{"type":"array","minItems":1,"maxItems":3,"items":ref}},["diagnosis","name","detector","clicks"])

def validate_generated(rule):
    """Also enforce this on policy load/save and manual editing."""
    if not rule.pre_submission_only or rule.trigger!="condition" or rule.stage!="before_send" or rule.operator!="and" or rule.max_attempts!=1 or rule.workflow_value or not rule.dom_steps or len(rule.actions)!=1 or not re.fullmatch(r"run_workflow:ai-dom-[a-f0-9]{16}",rule.actions[0]):
        raise ValueError("Invalid generated DOM workflow boundary")
    if len(rule.groups)!=1 or rule.groups[0].operator!="and" or rule.groups[0].negate:raise ValueError("Generated detector requires one positive group")
    conditions=rule.groups[0].conditions
    if not 1<=len(conditions)<=4 or any(c.kind!="exists" or c.negate or not valid_selector(c.selector) for c in conditions):raise ValueError("Invalid generated detector")
    detectors={c.selector for c in conditions}
    for step in rule.dom_steps:
        loc=step.target
        if step.operation!="click" or step.click_x is not None or step.click_y is not None or loc.role!="action" or loc.detection!="strict" or loc.hints or len(loc.selectors)!=1 or loc.selectors[0] not in detectors or loc.expected_text not in LABELS or loc.tag!=SELECTOR.fullmatch(loc.selectors[0])[1]:
            raise ValueError("Invalid generated DOM step")
    if len({s.target.selectors[0] for s in rule.dom_steps})!=len(rule.dom_steps):raise ValueError("Duplicate generated clicks")

def candidate(raw,items,mid):
    from .automation import FallbackRule
    from .auto_repair import digest
    if not isinstance(raw,dict):raise ValueError("Invalid proposal")
    refs={x["ref"]:x for x in items}
    detector=raw["detector"];clicks=raw["clicks"]
    if not 1<=len(detector)<=4 or not 1<=len(clicks)<=3 or len(set(detector))!=len(detector) or len(set(clicks))!=len(clicks) or not set(clicks)<=set(detector):raise ValueError("Clicks must belong to detector")
    selected=[refs[k] for k in detector]
    if any(not refs[k]["action"] for k in clicks):raise ValueError("Unapproved action")
    if any(x["kind"]=="login_form" for x in selected):raise ValueError("Login credentials require a user-authorized recorded workflow")
    name="ai-dom-"+digest([mid,sorted(x["selector"] for x in selected)])[:16]
    # Stable name makes updates replace only this incident's own rule.
    rule={"name":"AI DOM: "+name,"enabled":True,"pre_submission_only":True,"trigger":"condition","stage":"before_send","operator":"and","groups":[{"operator":"and","conditions":[{"kind":"exists","selector":x["selector"]} for x in selected]}],"actions":["run_workflow:"+name],"max_attempts":1,"cooldown_seconds":60,"dom_steps":[{"operation":"click","target":{"selectors":[refs[k]["selector"]],"tag":refs[k]["tag"],"role":"action","phase":"any","detection":"strict","expected_text":refs[k]["label"]}} for k in clicks]}
    return FallbackRule.model_validate(rule).model_dump()

async def apply(a,row,p,v,raw,items):
    from .auto_repair import digest
    if p.get("account_profile") or (destination(p,row["target"]).get("session") or {}).get("strategy")=="private" or not v or not variant_ready(p,p["variants"][v]):
        return await a.transition(row,"Human Action Needed","dom_repair_requires_validated_nonprivate_variant")
    if row["count"]<3 and not row.get("manual"):return await a.transition(row,"Queued","insufficient_dom_evidence",due=time.time()+180)
    if row.get("change") and not row.get("rolled_back"):return await a.transition(row,"Human Action Needed","previous_change_requires_reconciliation")
    try:rule=candidate(raw,items,row["scope_id"])
    except (ValueError,TypeError,KeyError,IndexError):return await a.transition(row,"Failed","dom_proposal_invalid")
    if a.b.locks[p["name"]].locked():return await a.transition(row,"Waiting for Resources","active_requests",due=time.time()+60)
    rev=a.b.policies.revision;key="model:"+row["scope_id"]
    old=deepcopy(a.b.policies.records.get(key,{}));new=deepcopy(old)
    rules=new.setdefault("fallback",{}).setdefault("rules",[])
    owned=set(row.get("owned_rules",[]))
    effective=a.b.policies.effective(p,v)["effective"]["fallback"]["rules"]
    if any(r["name"]==rule["name"] for r in effective) and rule["name"] not in owned:return await a.transition(row,"Failed","rule_name_conflict")
    rules[:]=[r for r in rules if r["name"]!=rule["name"]];rules.append(rule);new["fallback"]["enabled"]=True
    try:new=validate_patch("model",new)
    except ValueError:return await a.transition(row,"Failed","dom_rule_schema_invalid")
    records=deepcopy(a.b.policies.records);records[key]=new;policy=resolve(records,p,v)["effective"]
    if len(policy["fallback"]["rules"])>100:return await a.transition(row,"Failed","rule_capacity")
    await a.transition(row,"Validating","dom_detector_and_workflow_test")
    test=await a.verify(p,v,policy_override=policy,actions=rule["actions"],dom_rule=rule)
    row["tests"]=(row.get("tests",[])+[test])[-12:]
    if test["status"]=="deferred":return await a.transition(row,"Waiting for Browser",test["reason"],due=time.time()+120)
    if test["status"]!="ready":return await a.transition(row,"Failed","dom_workflow_candidate_failed")
    if row.get("pause_requested") or not a.config["enabled"] or a.b.locks[p["name"]].locked() or a.b.policies.revision!=rev or await a.b.get(p["name"])!=p:return await a.transition(row,"Queued","configuration_or_load_changed",due=time.time()+60)
    change={"kind":"rule","before":old,"after":new,"revision":rev,"rule_name":rule["name"],"actions":rule["actions"],"dom_generated":True,"applied_at":time.time()}
    await a.transition(row,"Repairing","applying_verified_dom_workflow",change=change,rolled_back=False)
    async with a.b.locks[p["name"]]:
        if row.get("pause_requested") or not a.config["enabled"] or await a.b.get(p["name"])!=p:
            row.pop("change",None);return await a.transition(row,"Queued","configuration_changed_before_apply",due=time.time()+60)
        try:await a.b.policies.save("model",row["scope_id"],PolicyUpdate(revision=rev,overrides=new))
        except HTTPException:
            row.pop("change",None);return await a.transition(row,"Queued","policy_conflict",due=time.time()+60)
    row["owned_rules"]=sorted(owned|{rule["name"]})
    await a.transition(row,"Validating","post_apply_dom_workflow_check")
    return await a.reconcile(row,p,v)
