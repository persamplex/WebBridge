"""Hierarchical health observations, separate from configuration.

A missing composer is a profile observation, never evidence of a device or
whole-site outage. Model-specific evidence must come from an activated model.
"""
from datetime import datetime,timezone
from copy import deepcopy
from .topology import identities

NEGATIVE={"failed","offline"}
def stamp():return datetime.now(timezone.utc).isoformat()

class HealthState:
    def __init__(self):
        self.rows={}
    def observe(self,scope,key,status,reason,*,failure_threshold=1,recovery_threshold=1,signature=None):
        if scope not in ("website","profile","model"):raise ValueError("Invalid observation scope")
        if status not in ("ready","failed","unavailable","deferred"):raise ValueError("Invalid health status")
        k=(scope,key);old=self.rows.get(k,{})
        if old.get("signature")!=signature:old={}
        if status in ("deferred","unavailable"):
            return old or {"status":"unknown","reason":reason}
        failures=old.get("failures",0)+1 if status=="failed" else 0
        successes=old.get("successes",0)+1 if status=="ready" else 0
        current=old.get("status","unknown")
        if status=="failed" and failures>=failure_threshold:current="failed"
        if status=="ready" and successes>=recovery_threshold:current="ready"
        # Keep the effective diagnosis while hysteresis is waiting for enough
        # contrary observations; retain the latest observation separately.
        effective_reason=old.get("reason",reason) if current not in ("unknown",status) else reason
        row={"status":current,"reason":effective_reason,"observed_status":status,"observed_reason":reason,"checked_at":stamp(),
             "failures":failures,"successes":successes,"signature":signature}
        self.rows[k]=row
        return row
    def exclusion(self,profile,variant=None,*,signatures=None,stale_seconds=900):
        ids=identities(profile,variant)
        for scope in ("website","profile","model"):
            row=self.rows.get((scope,ids[scope+"_id"]))
            if not row:continue
            if signatures is not None and row.get("signature")!=signatures.get(scope):continue
            if row["status"]=="failed":return scope+"_unhealthy:"+row["reason"]
            if row["status"]=="ready":
                try:age=(datetime.now(timezone.utc)-datetime.fromisoformat(row["checked_at"])).total_seconds()
                except (ValueError,TypeError):age=stale_seconds+1
                if age>stale_seconds and scope=="profile":return "profile_health_stale"
        return None
    def prune(self,profiles):
        keys=set()
        for p in profiles:
            ids=identities(p)
            keys.update((s,ids[s+"_id"]) for s in ("website","profile","model"))
            keys.update(("model",identities(p,v)["model_id"]) for v in p.get("variants",{}))
        self.rows={k:v for k,v in self.rows.items() if k in keys}
    def view(self):
        return {s+":"+k:deepcopy(v) for (s,k),v in self.rows.items()}

def evidence(items,states):
    """Only explicit visible/absent observations count; invalid CSS is unknown."""
    for item in items:
        state=states.get(item["id"])
        if item["kind"]=="required" and state is False:return "required_missing"
        if item["kind"] in ("blocked","rate_limited","login_required","service_error") and state is True:return item["kind"]
    return None

def signature(profile,variant=None,policy=None):
    import hashlib,json
    from .indicators import recorded_indicators
    v=profile.get("variants",{}).get(variant,{}) if variant is not None else profile
    data=[profile["profile"],profile["client_id"],profile.get("version"),v.get("revision",0),v.get("indicator_revision",0),recorded_indicators(profile,variant),policy]
    return hashlib.sha256(json.dumps(data,sort_keys=True).encode()).hexdigest()
