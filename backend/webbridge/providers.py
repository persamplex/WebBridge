"""Website profiles retain their legacy IDs; named models share the profile."""
import re
from fastapi import HTTPException

def split_model(value):
    if "/" not in value:return value,None
    provider,variant=value.split("/",1)
    if not provider or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}",variant):
        raise HTTPException(404,"Unknown website model")
    return provider,variant

def variant_for(profile, name, ready=True):
    variant=profile.get("variants",{}).get(name)
    if variant is None:raise HTTPException(404,"Unknown website model")
    if ready and not variant_ready(profile,variant):
        raise HTTPException(409,"Website model must pass validation")
    return variant

def variant_ready(profile, variant):
    return (variant.get("status")=="ready" and variant.get("validated_version")==profile["version"]
            and variant.get("validated_revision",0)==variant.get("revision",0))

def visible_models(profile,scope):
    if profile["status"]=="ready" and (not scope or profile["name"] in scope):yield profile["name"]
    for name,v in profile.get("variants",{}).items():
        full=profile["name"]+"/"+name
        if variant_ready(profile,v) and (not scope or full in scope):
            yield full

def activation_steps(raw):
    from .automation import RecordedStep
    if not isinstance(raw,list) or not 1<=len(raw)<=50:
        raise HTTPException(422,"Record at least one model activation action")
    steps=[RecordedStep.model_validate(s).clean() for s in raw]
    return steps

# Legacy variants retain their recorded activation but do not silently inherit
# another model's thinking controls. Shared DOM mappings are cloned on creation.
def model_workflows(profile, name=None):
    if name is None:return profile.get("workflows",{})
    variant=variant_for(profile,name,ready=False)
    shared={k:v for k,v in profile.get("workflows",{}).items() if k in ("new_chat","private_chat")}
    return {**shared,**variant.get("workflows",{})}

def model_elements(profile,name=None):
    if name is None:return profile.get("elements",{})
    return {**profile.get("elements",{}),**variant_for(profile,name,ready=False).get("elements",{})}

def model_session(profile,name=None):
    return (variant_for(profile,name,ready=False).get("session") if name is not None else None) or profile.get("session")

def destination(profile, name):
    from copy import deepcopy
    from .topology import identities
    _,variant=split_model(name)
    return {**profile,"topology":identities(profile,variant),"elements":deepcopy(model_elements(profile,variant)),
            "workflows":deepcopy(model_workflows(profile,variant)),"session":deepcopy(model_session(profile,variant)),"destination_id":name}

def evidence_variant(profile, destination_name):
    """A bare profile uses the uniquely configured default activation model for evidence."""
    _,variant=split_model(destination_name)
    if variant is not None:return variant
    defaults=[name for name,v in profile.get("variants",{}).items() if v.get("activation_mode")=="default" and variant_ready(profile,v)]
    return defaults[0] if len(defaults)==1 else None
