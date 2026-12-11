from copy import deepcopy
from webbridge.topology import normalize,identities,tree,origin_of

def sample():
    return {"name":"legacy","client_id":"device-a","profile":"profile-a","url":"https://EXAMPLE.test:443/chat",
            "version":3,"status":"ready","elements":{"input":{"selectors":["#input"]}},
            "workflows":{"reasoning_high":[{"operation":"click"}]},
            "variants":{"fast":{"status":"ready","validated_version":3},"heavy":{"status":"draft","revision":2}}}

def test_identity_migration_and_hierarchy():
    old=sample();snapshot=deepcopy(old)
    p=normalize(old,migrating=True)
    assert old==snapshot and normalize(p,migrating=True)==p
    assert {k:p[k] for k in old if k!="variants"}=={k:old[k] for k in old if k!="variants"}
    assert p["variants"]["fast"]["validated_version"]==3
    assert identities(p)["origin"]=="https://example.test"
    assert len({identities(p,v)["model_id"] for v in (None,"fast","heavy")})==3
    other=normalize({**old,"name":"other","profile":"profile-b"},migrating=True)
    remote=normalize({**old,"name":"remote","profile":"profile-c","client_id":"device-b"},migrating=True)
    assert identities(p)["website_id"]==identities(other)["website_id"]
    assert identities(p)["website_id"]!=identities(remote)["website_id"]
    data=tree([p,other,remote],[{"id":"device-a","name":"Laptop","status":"offline"},{"id":"device-b","name":"Desktop","status":"connected"}])
    assert len(data["devices"])==2 and len(data["devices"][0]["websites"])==1
    assert len(data["devices"][0]["websites"][0]["profiles"])==2
    assert data["devices"][0]["websites"][0]["profiles"][0]["models"][1]["api_id"]=="legacy/fast"
    assert origin_of("https://a.test:8443/chat")=="https://a.test:8443"

def test_recreated_variant_and_reassigned_profile():
    p=normalize(sample(),migrating=True)
    old=identities(p,"fast")["model_id"]
    del p["variants"]["fast"]
    p=normalize(p)
    p["variants"]["fast"]={"status":"draft"}
    p=normalize(p)
    assert identities(p,"fast")["model_id"]!=old
    moved=normalize({**p,"client_id":"device-b","profile":"profile-new"},previous=p)
    assert identities(moved)["model_id"]!=identities(p)["model_id"]
    assert identities(moved,"fast")["model_id"]!=identities(p,"fast")["model_id"]
