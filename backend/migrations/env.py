"""Alembic environment. The database comes from the settings, or from `config.attributes["url"]` in tests."""

import asyncio
import logging
from logging.config import fileConfig

from alembic import context
from sqlalchemy import Connection, pool
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine

from app.models import Base
from app.settings import get_settings

config = context.config
url: str = config.attributes.get("url") or get_settings().sqlalchemy_url
if "url" not in config.attributes and config.config_file_name:
    fileConfig(config.config_file_name, disable_existing_loggers=False)

# After a reboot of the host all containers start at once, and the database may have to recover first.
_PATIENCE = 180.0


def _not_ready(error: Exception) -> bool:
    # 08: connection lost; 57P03: starting up or recovering. A wrong password must fail at once.
    state = str(getattr(getattr(error, "orig", None), "sqlstate", None) or "")
    return isinstance(error, OSError) or state.startswith("08") or state == "57P03"


async def connect(engine: AsyncEngine) -> AsyncConnection:
    loop = asyncio.get_running_loop()
    until = loop.time() + _PATIENCE
    told = False
    while True:
        try:
            return await engine.connect()
        except (OSError, DBAPIError) as error:
            if not _not_ready(error) or loop.time() > until:
                raise
            if not told:
                logging.getLogger("alembic.env").warning("the database is not ready yet, waiting for it")
                told = True
            await asyncio.sleep(1)


def run(connection: Connection) -> None:
    # Each commits before the next begins: the release that still serves waits for one table at a time.
    context.configure(connection=connection, target_metadata=Base.metadata, transaction_per_migration=True)
    with context.begin_transaction():
        context.run_migrations()


async def main() -> None:
    engine = create_async_engine(url, poolclass=pool.NullPool)
    connection = await connect(engine)
    try:
        await connection.run_sync(run)
    finally:
        await connection.close()
        await engine.dispose()


if context.is_offline_mode():
    raise SystemExit("Offline mode is not supported.")
asyncio.run(main())
