import asyncio
import os
from alembic import context
from sqlalchemy.ext.asyncio import create_async_engine
from webbridge.db import Base

url = os.environ.get("WEBBRIDGE_DATABASE_URL", "sqlite+aiosqlite:///./webbridge.db")
def migrate(connection):
    context.configure(connection=connection, target_metadata=Base.metadata)
    with context.begin_transaction():
        context.run_migrations()

async def run():
    engine = create_async_engine(url)
    async with engine.connect() as conn:
        await conn.run_sync(migrate)
    await engine.dispose()

if context.is_offline_mode():
    context.configure(url=url, target_metadata=Base.metadata, literal_binds=True)
    with context.begin_transaction():
        context.run_migrations()
else:
    asyncio.run(run())
