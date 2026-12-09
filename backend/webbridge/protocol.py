from typing import Literal
from pydantic import BaseModel, ConfigDict, Field

class AuthMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["auth"]
    key: str = Field(min_length=20, max_length=128)
    extension_version: str = Field(max_length=32, default="unknown")
    browser_version: str = Field(max_length=200, default="unknown")

class Heartbeat(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["heartbeat"]
    tab_count: int = Field(ge=0, le=100000, default=0)
