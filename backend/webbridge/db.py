from datetime import datetime, timezone
from sqlalchemy import String, DateTime, Boolean, Integer
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

def utcnow():
    return datetime.now(timezone.utc)

class Base(DeclarativeBase):
    pass

class BrowserClient(Base):
    __tablename__ = "browser_clients"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    key_digest: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    revoked: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    tab_ttl_seconds: Mapped[int] = mapped_column(Integer, default=0, server_default="0",nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_connected_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

from sqlalchemy import Text, Index
class WebModel(Base):
    __tablename__="web_models"
    name: Mapped[str]=mapped_column(String(80),primary_key=True)
    config: Mapped[str]=mapped_column(Text,nullable=False)

class ApiKey(Base):
    __tablename__="api_keys"
    id: Mapped[str]=mapped_column(String(36),primary_key=True)
    name: Mapped[str]=mapped_column(String(120),nullable=False)
    digest: Mapped[str]=mapped_column(String(64),nullable=False,unique=True)
    scope: Mapped[str]=mapped_column(Text,nullable=False)
    created_at: Mapped[str]=mapped_column(String(40),nullable=False)
    revoked: Mapped[bool]=mapped_column(Boolean,nullable=False)

class ExecutionEvent(Base):
    __tablename__="execution_events"
    id: Mapped[str]=mapped_column(String(36),primary_key=True)
    timestamp: Mapped[str]=mapped_column(String(40),nullable=False,index=True)
    stage: Mapped[str]=mapped_column(String(80),nullable=False)
    model: Mapped[str|None]=mapped_column(String(161))
    request_id: Mapped[str|None]=mapped_column(String(80))
    detail: Mapped[str|None]=mapped_column(Text)
    trace_id: Mapped[str|None]=mapped_column(String(80),index=True)
    device_id: Mapped[str|None]=mapped_column(String(80))
    website_id: Mapped[str|None]=mapped_column(String(80))
    profile_id: Mapped[str|None]=mapped_column(String(80))
    model_id: Mapped[str|None]=mapped_column(String(80))

class SmartEngineConfig(Base):
    __tablename__="smart_engine_config"
    id: Mapped[int]=mapped_column(Integer,primary_key=True)
    config: Mapped[str]=mapped_column(Text,nullable=False)

class SmartEngineAffinity(Base):
    __tablename__="smart_engine_affinity"
    id: Mapped[str]=mapped_column(String(64),primary_key=True)
    destination: Mapped[str]=mapped_column(String(161),nullable=False)
    identity: Mapped[str]=mapped_column(String(64),nullable=False)

class PolicySettings(Base):
    __tablename__="policy_settings"
    id: Mapped[int]=mapped_column(Integer,primary_key=True)
    revision: Mapped[int]=mapped_column(Integer,nullable=False)
    config: Mapped[str]=mapped_column(Text,nullable=False)

# Trace metadata is additive; legacy request_id remains the cancellable RPC ID.
