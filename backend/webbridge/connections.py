from dataclasses import dataclass, field
from fastapi import WebSocket
from datetime import datetime
from .db import utcnow

@dataclass
class Connection:
    socket: WebSocket
    browser_version: str
    extension_version: str
    last_heartbeat: datetime = field(default_factory=utcnow)
    tab_count: int = 0

class ConnectionRegistry:
    def __init__(self):
        self.items: dict[str, Connection] = {}

    async def close(self, client_id: str, code: int = 4003):
        connection = self.items.pop(client_id, None)
        if connection:
            try:
                await connection.socket.close(code=code)
            except (RuntimeError, OSError):
                pass

    def forget(self, client_id: str, connection: Connection):
        if self.items.get(client_id) is connection:
            self.items.pop(client_id, None)
