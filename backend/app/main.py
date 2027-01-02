"""The FastAPI application: `uvicorn app.main:app`, one worker (held calls are woken inside the process).

`/files` (app/file_routes.py) and `/healthz` are always there. The adapters plug in when their package exists:
- `app.api`: `build(runtime: Runtime) -> APIRouter`, included under `/api`.
- `app.mcp_server`: `build(runtime: Runtime) -> McpMount`; its app is mounted last, at the root, and answers `/mcp`.
"""

import asyncio
import importlib
import importlib.util
import logging
import signal
import threading
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import AbstractAsyncContextManager, asynccontextmanager, contextmanager, nullcontext
from types import FrameType
from typing import Any, NamedTuple

from fastapi import FastAPI, Response
from sqlalchemy import text
from starlette.types import ASGIApp

from app import file_routes, launcher_routes, pictures, storage
from app.db import Database
from app.events import EventHub
from app.runtime import Runtime
from app.services import first_people, user_pictures, users
from app.settings import get_settings
from app.sweeper import Sweeper
from app.watchdog import Watchdog

log = logging.getLogger(__name__)


class McpMount(NamedTuple):
    app: ASGIApp
    # Runs as long as the application, e.g. `server.session_manager.run`.
    run: Callable[[], AbstractAsyncContextManager[Any]]


def _adapter(name: str) -> Any | None:
    """A missing package is fine, a broken one is not."""
    spec = importlib.util.find_spec(name)
    return importlib.import_module(name) if spec and spec.origin else None


def create_app() -> FastAPI:
    settings = get_settings()
    runtime = Runtime(settings, Database(settings.sqlalchemy_url), EventHub(settings.asyncpg_url))
    api = _adapter("app.api")
    mcp_package = _adapter("app.mcp_server")
    mcp: McpMount | None = mcp_package.build(runtime) if mcp_package else None

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        pictures.keep_out()
        sweeper = Sweeper(runtime.db)
        watchdog = Watchdog(settings.watchdog_seconds) if settings.watchdog_seconds else None
        async with runtime.db.transaction() as session:
            await users.seed_admin(session)
            await user_pictures.tidy(session)
        # Without its people a group would be open to all: raises, and nothing is served.
        await first_people.fill_once(runtime.db)
        await first_people.finish_restore(runtime.db)
        if not await asyncio.to_thread(storage.store().usable):
            # Everything else works; `share_file` answers STORE_FULL until the folder is there and writable.
            log.warning("the file store %s cannot be written: agents cannot share files", settings.file_dir)
        await runtime.hub.start()
        sweeper.start()
        if watchdog:
            watchdog.start()
        try:
            with _finish_waits_on_signal(runtime.hub):
                async with mcp.run() if mcp else nullcontext():
                    yield
                    runtime.hub.begin_shutdown()
        finally:
            if watchdog:
                await watchdog.stop()
            await sweeper.stop()
            await runtime.hub.stop()
            await runtime.db.dispose()

    app = FastAPI(title="Anser", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.runtime = runtime

    @app.get("/healthz")
    async def healthz(response: Response) -> dict[str, str]:
        try:
            async with asyncio.timeout(3), runtime.db.engine.connect() as connection:
                await connection.execute(text("SELECT 1"))
        except Exception as error:
            response.status_code = 503
            return {"status": "error", "database": type(error).__name__}
        return {"status": "ok"}

    app.include_router(file_routes.build(runtime), prefix="/files")
    # Before `/api`, which answers every other address below it.
    app.include_router(launcher_routes.build(runtime), prefix="/api")
    if api:
        app.include_router(api.build(runtime), prefix="/api")
    if mcp:
        app.mount("/", mcp.app)
    return app


@contextmanager
def _finish_waits_on_signal(hub: EventHub) -> Iterator[None]:
    """uvicorn ends the lifespan only after all responses are done, so held calls must hear of SIGTERM earlier."""
    if threading.current_thread() is not threading.main_thread():
        yield
        return
    loop = asyncio.get_running_loop()
    previous = {number: signal.getsignal(number) for number in (signal.SIGTERM, signal.SIGINT)}

    def handle(number: int, frame: FrameType | None) -> None:
        loop.call_soon_threadsafe(hub.begin_shutdown)
        if callable(handler := previous[signal.Signals(number)]):
            handler(number, frame)

    for number, handler in previous.items():
        # Without a server's own handler the default one must keep ending the process.
        if callable(handler):
            signal.signal(number, handle)
    try:
        yield
    finally:
        for number, handler in previous.items():
            if signal.getsignal(number) is handle:
                signal.signal(number, handler)


def __getattr__(name: str) -> FastAPI:
    """`app` is made on first use, so that importing this module needs no settings."""
    if name != "app":
        raise AttributeError(name)
    globals()["app"] = created = create_app()
    return created
