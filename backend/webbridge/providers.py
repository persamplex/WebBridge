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
    if ready and (variant.get("status")!="ready" or variant.get("validated_version")!=profile["version"]):
        raise HTTPException(409,"Website model must pass validation")
    return variant

def visible_models(profile,scope):
    if profile["status"]!="ready":return
    if not scope or profile["name"] in scope:yield profile["name"]
    for name,v in profile.get("variants",{}).items():
        full=profile["name"]+"/"+name
        if v.get("status")=="ready" and v.get("validated_version")==profile["version"] and (not scope or full in scope):
            yield full

def activation_steps(raw):
    from .automation import RecordedStep
    if not isinstance(raw,list) or not 1<=len(raw)<=50:
        raise HTTPException(422,"Record model activation and verification")
    steps=[RecordedStep.model_validate(s).clean() for s in raw]
    if steps[-1]["operation"]!="verify":
        raise HTTPException(422,"Finish with a verified selected model indicator")
    return steps
