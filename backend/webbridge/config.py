from dataclasses import dataclass
import os

@dataclass(frozen=True)
class Settings:
    database_url: str
    admin_token: str
    allow_local_ws: bool = False
    extension_origins: tuple[str, ...] = ()

    @classmethod
    def from_env(cls):
        token = os.environ.get("WEBBRIDGE_ADMIN_TOKEN", "")
        if len(token) < 32:
            raise RuntimeError("WEBBRIDGE_ADMIN_TOKEN must contain at least 32 characters")
        return cls(
            os.environ.get("WEBBRIDGE_DATABASE_URL", "sqlite+aiosqlite:///./webbridge.db"),
            token,
            os.environ.get("WEBBRIDGE_ALLOW_LOCAL_WS", "").lower() == "true",
            tuple(x.strip() for x in os.environ.get("WEBBRIDGE_EXTENSION_ORIGINS", "").split(",") if x.strip()),
        )
