"""Recorded evidence only. A capture does not authorize a recovery action."""
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

class Indicator(BaseModel):
    model_config=ConfigDict(extra="forbid")
    id:str=Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$")
    name:str=Field(min_length=1,max_length=80)
    kind:Literal["blocked","rate_limited","login_required","service_error","required","other"]
    selector:str=Field(min_length=1,max_length=1000)
    text:str|None=Field(default=None,max_length=300)
    @field_validator("selector")
    @classmethod
    def validate_selector(cls,v):
        if not v.strip() or "\x00" in v:raise ValueError("Invalid selector")
        return v

class IndicatorCapture(BaseModel):
    model_config=ConfigDict(extra="forbid")
    name:str=Field(min_length=1,max_length=80)
    version:int=Field(ge=1)
    revision:int=Field(ge=0)
    variant:str|None=None
    items:list[Indicator]=Field(max_length=32)
    @model_validator(mode="after")
    def unique(self):
        if len({x.id for x in self.items})!=len(self.items):raise ValueError("Duplicate indicator ID")
        return self

def recorded_indicators(profile,variant=None):
    if variant is None:return profile.get("indicators",[])
    return profile.get("variants",{}).get(variant,{}).get("indicators",[])


def observation_key(item):
    # Text evidence is independent of ephemeral DOM IDs.
    import json
    if item.get("text"):
        return "wb-text:"+json.dumps(item["text"],ensure_ascii=False)
    return item["selector"]
