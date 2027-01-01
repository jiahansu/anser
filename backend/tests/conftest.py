"""Shared by all backend tests: a real PostgreSQL 18, one database per xdist worker, emptied before each test.

The server is a container of this run (tests/compose.yml), or set ANSER_TEST_DATABASE_URL to a server where the user may
create databases.
"""

import asyncio
import gc
import os
import subprocess
from collections.abc import AsyncIterator, Generator, Iterator
from pathlib import Path
from urllib.parse import urlsplit

import asyncpg
import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import insert

from app.db import Database
from app.events import EventHub
from app.models import Base, OpsStatus
from app.services import first_people
from app.settings import Settings, get_settings
from tests.support import FakeClock, World

BACKEND = Path(__file__).parent.parent
_SERVER = "ANSER_TEST_DATABASE_URL"
_PROJECT = f"anser-dev-backend-{os.getpid()}"
_TESTS_PER_COLLECTION = 25
_ran = 0


def _compose(*args: str) -> str:
    call = ["docker", "compose", "-p", _PROJECT, "-f", str(BACKEND / "tests/compose.yml"), *args]
    done = subprocess.run(call, capture_output=True, text=True, check=False)
    if done.returncode:
        raise pytest.UsageError(f"docker compose {args[0]} failed:\n{done.stderr}")
    return done.stdout.strip()


def pytest_configure(config: pytest.Config) -> None:
    if hasattr(config, "workerinput") or config.option.collectonly or _SERVER in os.environ:
        return
    config.add_cleanup(lambda: _compose("down", "--volumes"))
    _compose("up", "--detach", "--wait")
    os.environ[_SERVER] = f"postgresql://anser:test@{_compose('port', 'db', '5432')}/anser"


# Late in a run a worker holds a million objects, and on a slow machine one full collection stops it for seconds, in the middle
# of what a test measures. So none comes by itself: they are made between tests, and what is left is not looked through again.
gc.set_threshold(*gc.get_threshold()[:2], 1 << 30)


@pytest.hookimpl(wrapper=True)
def pytest_runtest_protocol() -> Generator[None, object, object]:
    global _ran
    done = yield
    _ran += 1
    if _ran % _TESTS_PER_COLLECTION == 0:
        gc.collect()
        gc.freeze()
    return done


@pytest.fixture(scope="session")
def database_url(worker_id: str) -> Iterator[str]:
    server = os.environ[_SERVER]
    name = f"test_{os.getpid()}_{worker_id}"

    async def on_server(statement: str) -> None:
        connection = await asyncpg.connect(server)
        await connection.execute(statement)
        await connection.close()

    asyncio.run(on_server(f'CREATE DATABASE "{name}"'))
    url = urlsplit(server)._replace(path=f"/{name}").geturl()
    config = Config(BACKEND / "alembic.ini")
    config.attributes["url"] = url.replace("postgresql://", "postgresql+asyncpg://", 1)
    command.upgrade(config, "head")
    yield url
    asyncio.run(on_server(f'DROP DATABASE "{name}" WITH (FORCE)'))


@pytest.fixture(scope="session", autouse=True)
def _environment(database_url: str, tmp_path_factory: pytest.TempPathFactory) -> None:
    for name in [n for n in os.environ if n.startswith("ANSER_") and n != _SERVER]:
        del os.environ[name]
    os.environ["ANSER_DATABASE_URL"] = database_url
    os.environ["ANSER_KEY_SECRET"] = "only-for-tests-" * 3
    os.environ["ANSER_ADMIN_EMAIL"] = "admin@example.com"
    # The file store of this worker, also of the servers it starts; emptied with the tables.
    os.environ["ANSER_FILE_DIR"] = str(tmp_path_factory.mktemp("files"))


@pytest.fixture
def settings() -> Iterator[Settings]:
    """The live settings. Change them with `monkeypatch.setattr(settings, name, value)`."""
    get_settings.cache_clear()
    yield get_settings()
    get_settings.cache_clear()


@pytest.fixture(scope="session")
async def _database(database_url: str) -> AsyncIterator[Database]:
    database = Database(database_url.replace("postgresql://", "postgresql+asyncpg://", 1), pool_size=20, max_overflow=20)
    yield database
    await database.dispose()


@pytest.fixture
async def db(settings: Settings, _database: Database) -> Database:
    tables = ", ".join(f'"{t.name}"' for t in Base.metadata.sorted_tables)
    async with _database.engine.begin() as connection:
        await connection.exec_driver_sql(f"TRUNCATE {tables}")
        # A server that a test starts finds groups of today, not of the release before (tests/core/test_first_people.py).
        await connection.execute(insert(OpsStatus).values(name=first_people.MARKER))
    for left in settings.file_dir.iterdir():
        left.unlink()
    return _database


@pytest.fixture
async def hub(db: Database, database_url: str) -> AsyncIterator[EventHub]:
    hub = EventHub(database_url)
    await hub.start()
    await asyncio.wait_for(hub.connected.wait(), 10)
    yield hub
    await hub.stop()


@pytest.fixture
def world(db: Database) -> World:
    """Makes users, groups and agents through the real services."""
    return World(db)


@pytest.fixture
def fake_clock(monkeypatch: pytest.MonkeyPatch) -> FakeClock:
    """Runs on, but can be moved: `fake_clock.advance(minutes=31)`."""
    fake = FakeClock()
    monkeypatch.setattr("app.clock.now", fake.now)
    return fake
