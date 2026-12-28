"""Ends the process when its event loop stands still: Docker restarts a container that exits, never one that hangs."""

import asyncio
import contextlib
import logging
import os
import threading
import time
from collections.abc import Callable

log = logging.getLogger(__name__)

EXIT_CODE = 70  # EX_SOFTWARE


class Watchdog:
    def __init__(self, seconds: float, *, exit: Callable[[int], None] = os._exit) -> None:
        self._seconds = seconds
        self._exit = exit
        self._beat = time.monotonic()
        self._stop = threading.Event()
        self._task: asyncio.Task[None] | None = None
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        """In the loop that is watched."""
        self._beat = time.monotonic()
        self._stop.clear()
        self._task = asyncio.create_task(self._tick(), name="watchdog-beat")
        self._thread = threading.Thread(target=self._watch, name="watchdog", daemon=True)
        self._thread.start()

    async def stop(self) -> None:
        self._stop.set()
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None

    async def _tick(self) -> None:
        while True:
            self._beat = time.monotonic()
            await asyncio.sleep(self._seconds / 10)

    def _watch(self) -> None:
        while not self._stop.wait(self._seconds / 10):
            stood = time.monotonic() - self._beat
            if stood > self._seconds:
                log.critical("the event loop has not run for %.0f s: ending the process so that it is restarted", stood)
                self._exit(EXIT_CODE)
                return
