from webbridge.health_engine import HealthState,evidence,signature
from webbridge.topology import normalize,identities

def sample(name,device="a"):
    return normalize({"name":name,"profile":name,"client_id":device,"url":"https://example.test/","version":1,"status":"ready","variants":{"fast":{},"heavy":{}}},migrating=True)

def test_scope_and_recovery():
    a,b,c=sample("a"),sample("b"),sample("c","b")
    h=HealthState();ids=identities(a,"fast")
    h.observe("model",ids["model_id"],"failed","rate_limited")
    assert h.exclusion(a,"fast")=="model_unhealthy:rate_limited"
    assert h.exclusion(a,"heavy") is None
    h.observe("profile",ids["profile_id"],"failed","login_required")
    assert h.exclusion(a,"heavy")=="profile_unhealthy:login_required"
    assert h.exclusion(b) is None
    h.observe("website",ids["website_id"],"failed","service_error")
    assert h.exclusion(b)=="website_unhealthy:service_error"
    assert h.exclusion(c) is None
    h.observe("website",ids["website_id"],"ready","ok")
    assert h.exclusion(b) is None
    h.observe("profile",ids["profile_id"],"ready","ok")
    assert h.exclusion(a,"heavy") is None
    assert h.exclusion(a,"fast") is not None

def test_threshold_and_inconclusive():
    h=HealthState()
    assert h.observe("profile","p","failed","missing",failure_threshold=2)["status"]=="unknown"
    assert h.observe("profile","p","failed","missing",failure_threshold=2)["status"]=="failed"
    assert h.observe("profile","p","unavailable","transport")["status"]=="failed"
    assert h.observe("profile","p","ready","ok",recovery_threshold=2)["status"]=="failed"
    assert h.observe("profile","p","ready","ok",recovery_threshold=2)["status"]=="ready"

def test_evidence_and_revision():
    p=sample("a");h=HealthState();ids=identities(p)
    items=[{"id":"x","kind":"blocked"},{"id":"y","kind":"required"}]
    assert evidence(items,{"x":None,"y":None}) is None
    assert evidence(items,{"x":True})=="blocked"
    assert evidence(items,{"y":False})=="required_missing"
    sig=signature(p)
    h.observe("profile",ids["profile_id"],"failed","blocked",signature=sig)
    assert h.exclusion(p,signatures={"profile":sig})
    p["indicator_revision"]=1
    assert h.exclusion(p,signatures={"profile":signature(p)}) is None
