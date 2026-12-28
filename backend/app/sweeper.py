"""Runs the upkeep every few seconds, in one process per database."""

import asyncio
import contextlib
import logging

from sqlalchemy import text

from app.db import Database
from app.services import upkeep
from app.settings import get_settings

log = logging.getLogger(__name__)

_LOCK = 0x79616E73  # "yans"


class Sweeper:
    def __init__(self, db: Database) -> None:
        self._db = db
        self._task: asyncio.Task[None] | None = None

    def start(self) -> None:
        self._task = asyncio.create_task(self._run(), name="sweeper")

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None

    async def sweep(self) -> bool:
        """False: another process is at it."""
        async with self._db.engine.connect() as connection:
            connection = await connection.execution_options(isolation_level="AUTOCOMMIT")
            if not await connection.scalar(text("SELECT pg_try_advisory_lock(:key)"), {"key": _LOCK}):
                return False
            try:
                await upkeep.run_all(self._db)
            finally:
                await connection.execute(text("SELECT pg_advisory_unlock(:key)"), {"key": _LOCK})
        return True

    async def _run(self) -> None:
        failing = False
        while True:
            try:
                await self.sweep()
                failing = False
            except Exception as error:
                # Once per outage, not every few seconds.
                if not failing:
                    log.exception("sweep failed (%s), will keep trying", type(error).__name__)
                failing = True
            await asyncio.sleep(get_settings().sweep_seconds)
