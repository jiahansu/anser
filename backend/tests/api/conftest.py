from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import pytest
from fastapi import FastAPI

from app import file_routes, launcher_routes
from app.api import build
from app.db import Database
from app.events import EventHub
from app.models import User
from app.runtime import Runtime
from app.services import web_sessions
from app.settings import Settings
from tests.api.launcher import Desk, FakeLauncher, NewLauncher
from tests.api.support import Browser
from tests.support import World

type OpenBrowser = Callable[..., Awaitable[Browser]]


def make_app(settings: Settings, db: Database, hub: EventHub) -> FastAPI:
    """As app/main.py does it, but with the database and the hub of the test."""
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.state.runtime = runtime = Runtime(settings, db, hub)
    app.include_router(launcher_routes.build(runtime), prefix="/api")
    app.include_router(build(runtime), prefix="/api")
    app.include_router(file_routes.build(runtime), prefix="/files")
    return app


@pytest.fixture
def app(settings: Settings, db: Database, database_url: str) -> FastAPI:
    return make_app(settings, db, EventHub(database_url))


@pytest.fixture
async def live_app(settings: Settings, db: Database, hub: EventHub) -> FastAPI:
    """With hints: its hub listens."""
    return make_app(settings, db, hub)


@pytest.fixture
async def sessions(world: World) -> AsyncIterator[Callable[..., Awaitable[Browser]]]:
    opened: list[Browser] = []

    async def open_browser(app: FastAPI, user: User | None = None, *, ip: str = "10.0.0.1") -> Browser:
        token = await world.do(web_sessions.create, user.id) if user else None
        browser = Browser(app, token, ip=ip)
        browser.id = user.id if user else None
        opened.append(browser)
        return browser

    yield open_browser
    for browser in opened:
        await browser.http.aclose()


@pytest.fixture
def browser(app: FastAPI, sessions: Callable[..., Awaitable[Browser]]) -> OpenBrowser:
    """`await browser(user)`: signed in as this user; `await browser(None)`: not signed in. `ip=`: where it sits."""
    return lambda user, **where: sessions(app, user, **where)


@pytest.fixture
async def launcher(app: FastAPI) -> AsyncIterator[NewLauncher]:
    made: list[FakeLauncher] = []

    def new(**where: Any) -> FakeLauncher:
        made.append(FakeLauncher(app, **where))
        return made[-1]

    yield new
    for one in made:
        await one.http.aclose()


@pytest.fixture
async def desk(world: World, browser: OpenBrowser, launcher: NewLauncher) -> Desk:
    user = await world.user()
    return await Desk(world, user, await browser(user), launcher()).fill()
