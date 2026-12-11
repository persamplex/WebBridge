"""Server-owned decisions. Browser observations never authorize actions."""
import time
from dataclasses import dataclass
from .topology import identities
from .health_engine import evidence,signature
from .indicators import recorded_indicators, observation_key

def tri(operator,values):
    if operator=="or":return True if True in values else None if None in values else False
    return False if False in values else None if None in values else True

def negate(value,flag):
    return not value if flag and value is not None else value

def matches(rule,obs,selectors):
    def condition(c):
        kind=c["kind"];value=None
        if kind in ("exists","missing"):
            value=selectors.get(c.get("selector"))
            if kind=="missing" and value is not None:value=not value
        elif kind=="no_response":
            elapsed=obs.get("elapsed_ms");received=obs.get("response_received")
            value=None if elapsed is None or received is None else elapsed>=1000*c.get("seconds",6) and not received
        elif kind in ("send_failed","response_failed","workflow_failed"):
            value=None if obs.get("manual") and obs.get("failure") is None else obs.get("failure")==kind
        elif kind=="generating":value=obs.get("generating")
        elif kind=="response_received":value=obs["response_received"]
        return negate(value,c.get("negate",False))
    return tri(rule.get("operator","and"),[negate(tri(g.get("operator","and"),[condition(c) for c in g["conditions"]]),g.get("negate",False)) for g in rule["groups"]]) is True

def capture_items(profile,variant):
    # Prefix keys so equal user-selected IDs cannot overwrite sibling evidence.
    return [(scope,{**item,"id":scope+":"+item["id"]}) for scope,v in (("profile",None),("model",variant)) if scope=="profile" or v is not None for item in recorded_indicators(profile,v)]

def observation_plan(profile,variant,policy):
    selectors=[]
    fallback=policy["fallback"]
    if fallback.get("enabled"):
        selectors.extend(c["selector"] for c in fallback.get("fatal_indicators",[]))
        selectors.extend(c["selector"] for r in fallback.get("rules",[]) if r.get("enabled") for g in r["groups"] for c in g["conditions"] if c["kind"] in ("exists","missing"))
    selectors.extend(observation_key(i) for _,i in capture_items(profile,variant))
    return list(dict.fromkeys(selectors))

FAILURES={"blocked","rate_limited","login_required","service_error","required_missing","fatal_indicator","send_failed","response_failed","workflow_failed","no_response"}
SAFE_ACTIONS={"reload","home","hard_reload","clear_cache","reopen","wait","reset_site_data"}
def workflow_action(action):
    return isinstance(action,str) and action.startswith("run_workflow:")

def recovery_action(action):
    return action in SAFE_ACTIONS or workflow_action(action)

def applicable_rule(profile,variant,rule):
    from .providers import model_workflows
    actions=[a for a in rule.get("actions",[]) if workflow_action(a)]
    if not actions:return True
    if rule.get("dom_steps"):
        from .providers import model_session
        return bool(variant and len(actions)==1 and not profile.get("account_profile") and (model_session(profile,variant) or {}).get("strategy")!="private")
    workflows=model_workflows(profile,variant)
    return all(bool(workflows.get(a.split(":",1)[1])) and not a.endswith("_confirm") for a in actions)

def rule_plan(profile,variant,rules):
    """Resolve named, recorded steps on the effective destination only.
    Values and steps stay out of public job records and execution logs."""
    from .providers import model_workflows
    workflows=model_workflows(profile,variant)
    actions=[];selected={}
    for rule in rules:
        if not applicable_rule(profile,variant,rule):continue
        for action in rule["actions"]:
            if not recovery_action(action):continue
            if workflow_action(action):
                name=action.split(":",1)[1]
                spec={"steps":rule["dom_steps"],"value":"","dom_generated":True,"detector":[c["selector"] for g in rule["groups"] for c in g["conditions"]]} if rule.get("dom_steps") else {"steps":workflows[name],"value":rule.get("workflow_value","")}
                if any(step.get("operation") in ("fill","select") for step in spec["steps"]) and not spec["value"].strip():raise ValueError("Recorded workflow requires an input value: "+name)
                if action in selected and selected[action]!=spec:raise ValueError("Conflicting inputs for recovery workflow "+name)
                if action in selected:continue
                selected[action]=spec
            actions.append(action)
    return actions,selected
def rule_matches(rule,obs,selectors,failure=None):
    if not rule.get("enabled"):return False
    if rule.get("pre_submission_only") and (obs.get("submission_attempted") is not False or obs.get("manual") or obs.get("stage")!=rule["stage"]):return False
    trigger=rule.get("trigger","condition")
    if trigger=="condition":
        return (obs.get("manual") or rule["stage"]==obs["stage"]) and bool(rule["groups"]) and matches(rule,obs,selectors)
    return (trigger==failure or trigger=="no_response" and obs["stage"]=="waiting" and obs.get("response_received") is False and obs.get("elapsed_ms") is not None and obs["elapsed_ms"]>=1000*rule.get("trigger_timeout_seconds",60)) and (not rule["groups"] or matches(rule,obs,selectors))

def decide(profile,variant,policy,obs,selectors):
    items=capture_items(profile,variant)
    failure=None;scope="model" if variant else "profile"
    for level in ("profile","model"):
        scoped=[i for s,i in items if s==level]
        failure=evidence(scoped,{i["id"]:selectors.get(observation_key(i)) for i in scoped})
        if failure:scope=level;break
    f=policy["fallback"]
    if not failure and f.get("enabled"):
        if any(selectors.get(i["selector"]) is True for i in f.get("fatal_indicators",[])):
            failure="fatal_indicator";scope="profile"
    if not failure:failure=obs.get("failure")
    found=[]
    if f.get("enabled"):
        for r in f.get("rules",[]):
            if applicable_rule(profile,variant,r) and rule_matches(r,obs,selectors,failure):found.append(r)
    if found:
        if not failure:
            failure=next((r.get("trigger") for r in found if r.get("trigger")=="no_response"),None) or "rule:"+found[0]["name"]
        return {"reason":failure,"scope":scope,"actions":[a for r in found for a in r["actions"]],"rules":[r["name"] for r in found],"attempts":min(r.get("max_attempts",3) for r in found),"cooldown":max(r.get("cooldown_seconds",60) for r in found),"initial_delay":max(r.get("initial_delay_seconds",0) for r in found)}
    if failure in FAILURES and (failure not in {"send_failed","response_failed","workflow_failed"}):
        return {"reason":failure,"scope":scope,"actions":[]}
    rec=policy["recovery"]
    if rec.get("enabled") and obs["stage"]=="failure" and ((failure=="send_failed" and rec.get("on_send_failure")) or (failure=="response_failed" and rec.get("on_response_failure"))):
        return {"reason":failure,"scope":scope,"actions":rec["steps"],"attempts":3,"cooldown":60}
    return None

def manual_decision(profile,variant,policy,states,confirmed_reason=None):
    """Recheck saved rules using fresh DOM evidence and real prior runtime failures.

    A fresh page does not establish a send error, a generation timeout, or
    response completion. Unknown conditions stay unknown, even when negated.
    """
    runtime_failures={"send_failed","response_failed","workflow_failed","no_response"}
    failure=confirmed_reason if confirmed_reason in runtime_failures else None
    obs={"stage":"manual","manual":True,"failure":failure,"elapsed_ms":None,
         "response_received":None,"submission_attempted":False,"generating":None}
    decision=decide(profile,variant,policy,obs,states)
    return decision if decision and decision.get("rules") else None

@dataclass
class Budget:
    attempts:int=0
    due:float=0

class RecoveryEngine:
    def __init__(self,bridge,clock=time.monotonic):
        self.bridge=bridge;self.clock=clock;self.budgets={};self.active=set()
    def reserve(self,key,policy):
        b=self.budgets.setdefault(key,Budget())
        if key in self.active or self.clock()<b.due or b.attempts>=policy.get("max_attempts",5):return False
        b.attempts+=1;b.due=self.clock()+min(3600,policy.get("cooldown_seconds",60)*2**min(6,b.attempts-1))
        self.active.add(key);return True
    def release(self,key):self.active.discard(key)
    def recovered(self,key):
        if key not in self.active:self.budgets.pop(key,None)
    async def evaluate(self,profile,variant,policy,obs,selectors,rid,allow_recovery):
        decision=decide(profile,variant,policy,obs,selectors)
        if not decision:return {"action":"continue"}
        ids=identities(profile,variant);scope=decision["scope"]
        reason=decision["reason"]
        if reason in FAILURES or reason.startswith("rule:"):
            health=policy["health"]
            self.bridge.smart.hierarchy_health.observe(scope,ids[scope+"_id"],"failed",reason,failure_threshold=1,recovery_threshold=health["recovery_threshold"],signature=signature(profile,variant if scope=="model" else None,policy=health))
            await self.bridge.smart.persist_availability(profile,variant,scope,reason)
        if allow_recovery and decision["actions"]:
            await self.bridge.smart.schedule_rule_recovery(profile,variant,scope,decision)
        await self.bridge.event("recovery.decision",profile["name"],rid,__import__("json").dumps({"scope":scope,"reason":reason,"rules":decision.get("rules",[]),"actions":decision["actions"],"submission_attempted":obs["submission_attempted"],"observation":{k:obs.get(k) for k in ("stage","elapsed_ms","response_received","generating","failure")},"selectors":selectors}))
        return {"action":"abort","reason":reason,"steps":[]}
