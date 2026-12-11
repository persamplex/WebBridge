"""Stable control-plane identities over the existing profile configuration store.

web_models remains the only source of configuration truth. Website identity is
derived from the device and normalized origin; browser/profile IDs stay intact.
Health is deliberately not stored in configuration records.
"""
from uuid import UUID, uuid5, uuid4
from urllib.parse import urlsplit
from copy import deepcopy

NAMESPACE=UUID("c37c4577-305b-4ee5-95e3-fec7dd1f8d84")

def origin_of(value):
    try:
        u=urlsplit(value)
        if u.scheme not in ("http","https") or not u.hostname or u.username or u.password:return None
        host=u.hostname
        if ":" in host:host="["+host+"]"
        port=u.port
        return u.scheme+"://"+host+(":"+str(port) if port and port!={"http":80,"https":443}[u.scheme] else "")
    except (ValueError,TypeError):return None

def stable_id(kind,*parts):
    import json
    return str(uuid5(NAMESPACE,json.dumps([kind,*parts],separators=(",",":"),ensure_ascii=True)))

def website_id(device,origin):
    return stable_id("website",device,origin)

def identities(profile,variant=None):
    origin=origin_of(profile["url"])
    if not origin:raise ValueError("Invalid website origin")
    device=profile["client_id"];pid=profile["profile"]
    mid=(profile.get("model_id") or stable_id("model",pid,None)) if variant is None else (
        profile["variants"][variant].get("model_id") or stable_id("model",pid,variant))
    return {"device_id":device,"website_id":website_id(device,origin),"profile_id":pid,
            "model_id":mid,"origin":origin}

def normalize(profile, *, migrating=False, previous=None):
    """Add missing IDs without mutating callers or resetting validation."""
    p=deepcopy(profile)
    if previous and previous.get("profile")!=p.get("profile"):
        p.pop("model_id",None)
        for v in p.get("variants",{}).values():v.pop("model_id",None)
    base=identities(p)
    p["website_id"]=base["website_id"]
    p["model_id"]=p.get("model_id") or (base["model_id"] if migrating else str(uuid4()))
    for name,v in p.get("variants",{}).items():
        v["model_id"]=v.get("model_id") or (stable_id("model",p["profile"],name) if migrating else str(uuid4()))
    return p

def tree(profiles,devices):
    from .providers import variant_ready
    nodes={d["id"]:{**d,"websites":[]} for d in devices}
    sites={}
    for p in profiles:
        try:ids=identities(p)
        except (ValueError,KeyError,TypeError):continue
        did=ids["device_id"];sid=ids["website_id"]
        device=nodes.setdefault(did,{"id":did,"name":did,"status":"unregistered","websites":[]})
        if sid not in sites:
            sites[sid]={"id":sid,"device_id":did,"origin":ids["origin"],"profiles":[]}
            device["websites"].append(sites[sid])
        profile={"id":ids["profile_id"],"website_id":sid,"name":p["name"],"configuration_status":p.get("status","unknown"),
                 "version":p.get("version",1),"account_profile":bool(p.get("account_profile")),"models":[]}
        sites[sid]["profiles"].append(profile)
        profile["models"].append({"id":ids["model_id"],"profile_id":ids["profile_id"],"api_id":p["name"],"configuration_status":p.get("status","unknown"),"default":True})
        for name,v in p.get("variants",{}).items():
            profile["models"].append({"id":identities(p,name)["model_id"],"profile_id":ids["profile_id"],
                                      "api_id":p["name"]+"/"+name,"default":False,
                                      "configuration_status":"ready" if variant_ready(p,v) else "error" if v.get("status")=="error" else "draft",
                                      "revision":v.get("revision",0)})
    return {"schema_version":1,"devices":list(nodes.values())}
