"""Server-wide request admission settings; never persist request content."""
import json, os, tempfile
from pathlib import Path
from pydantic import BaseModel, ConfigDict, Field

class RequestLimits(BaseModel):
    model_config=ConfigDict(extra="forbid",strict=True)
    max_messages:int=Field(default=1000,ge=100,le=10000)
    max_input_chars:int=Field(default=1000000,ge=200000,le=4000000)
    auto_compact:bool=True
    overflow_budget:int=Field(default=50000,ge=2048,le=200000)

def load():
    p=Path(os.environ.get("WEBBRIDGE_REQUEST_LIMITS","/data/request-limits.json"))
    return RequestLimits.model_validate_json(p.read_text()) if p.exists() else RequestLimits()

def save(cfg):
    p=Path(os.environ.get("WEBBRIDGE_REQUEST_LIMITS","/data/request-limits.json"))
    fd,tmp=tempfile.mkstemp(dir=p.parent)
    try:
        with os.fdopen(fd,"w") as f: f.write(cfg.model_dump_json())
        os.replace(tmp,p)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)
    return cfg
