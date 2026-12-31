import asyncio
import os
import signal
import socket
import sys
import time
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlsplit

import asyncpg
import httpx2
import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from fastapi import APIRouter
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from starlette.applications import Starlette
from starlette.responses import PlainTextResponse
from starlette.routing import Route

from app import pictures
from app.db import Database, is_unavailable
from app.errors import Code, DomainError
from app.main import McpMount, create_app
from app.models import Base, User
from app.runtime import Runtime
from app.services import user_pictures
from app.settings import Settings, get_settings
from app.sweeper import _LOCK, Sweeper
from app.watchdog import EXIT_CODE, Watchdog
from tests.support import World

BACKEND = Path(__file__).parent.parent.parent


async def test_migration_matches_the_models(world: World) -> None:
    async with world.db.engine.connect() as connection:
        diff = await connection.run_sync(lambda c: compare_metadata(MigrationContext.configure(c), Base.metadata))
        assert diff == []
        locale = await connection.execute(
            text("SELECT datlocprovider, datlocale FROM pg_database WHERE datname = current_database()")
        )
        assert tuple(locale.one()) in (("b", "C.UTF-8"), (b"b", "C.UTF-8"))


@pytest.fixture
def core_only(monkeypatch: pytest.MonkeyPatch) -> None:
    """The adapters have their own tests; here the application is the core alone."""
    monkeypatch.setattr("app.main._adapter", lambda _name: None)


async def test_health(settings: Settings, world: World, core_only: None, monkeypatch: pytest.MonkeyPatch) -> None:
    closed: list[bool] = []
    monkeypatch.setattr(pictures, "keep_out", lambda: closed.append(True))
    app = create_app()
    async with app.router.lifespan_context(app):
        transport = httpx2.ASGITransport(app)
        async with httpx2.AsyncClient(transport=transport, base_url="http://test") as client:
            answer = await client.get("/healthz")
            assert (answer.status_code, answer.json()) == (200, {"status": "ok"})
            assert (await client.get("/docs")).status_code == 404
    # Before anybody can send a picture; what it does: test_pictures.py.
    assert closed == [True]
    # The administrator from the settings exists now.
    async with world.db.engine.connect() as connection:
        assert (await connection.execute(text("SELECT email FROM users"))).scalars().all() == ["admin@example.com"]


async def test_a_start_without_people_s_pictures_deletes_them(
    settings: Settings, world: World, core_only: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    ann = await world.user("ann")
    for offered in (True, False):
        monkeypatch.setattr(settings, "profile_pictures", offered)
        asked = await world.do(user_pictures.ask, ann.id)
        if offered:
            assert await world.do(user_pictures.keep, ann.id, "google", b"a picture", asked)
        app = create_app()
        async with app.router.lifespan_context(app):
            async with world.db.engine.connect() as connection:
                kept = (await connection.execute(text("SELECT count(*) FROM user_pictures"))).scalar_one()
        assert kept == (1 if offered else 0)


async def test_health_without_a_database(settings: Settings, monkeypatch: pytest.MonkeyPatch, core_only: None) -> None:
    monkeypatch.setenv("ANSER_DATABASE_URL", "postgresql://nobody:x@127.0.0.1:1/none")
    get_settings.cache_clear()
    app = create_app()
    async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app), base_url="http://test") as client:
        answer = await client.get("/healthz")
    assert answer.status_code == 503 and answer.json()["status"] == "error"


async def test_adapters_plug_in(settings: Settings, world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[object] = []

    @asynccontextmanager
    async def run() -> AsyncIterator[None]:
        seen.append("started")
        yield
        seen.append("stopped")

    def api(runtime: Runtime) -> APIRouter:
        router = APIRouter()
        router.add_api_route("/ping", lambda: {"live": runtime.hub.connected.is_set()})
        return router

    mcp = Starlette(routes=[Route("/mcp", lambda _: PlainTextResponse("mcp"))])
    packages = {
        "app.api": SimpleNamespace(build=api),
        "app.mcp_server": SimpleNamespace(build=lambda _: McpMount(mcp, run)),
    }
    monkeypatch.setattr("app.main._adapter", packages.get)
    app = create_app()
    async with app.router.lifespan_context(app):
        await asyncio.wait_for(app.state.runtime.hub.connected.wait(), 5)
        async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app), base_url="http://test") as client:
            assert (await client.get("/api/ping")).json() == {"live": True}
            assert (await client.get("/mcp")).text == "mcp"
            assert (await client.get("/healthz")).status_code == 200
    assert seen == ["started", "stopped"]


# After a reboot of the host nobody starts the containers in the right order (section 11).


async def migrate(url: str) -> asyncio.subprocess.Process:
    return await asyncio.create_subprocess_exec(
        *(sys.executable, "-m", "alembic", "upgrade", "head"),
        cwd=BACKEND,
        env=os.environ | {"ANSER_DATABASE_URL": url},
        stderr=asyncio.subprocess.PIPE,
    )


async def test_migration_waits_for_the_database(database_url: str) -> None:
    """Nobody answers at first, then a server that still recovers, then the real one."""
    real = urlsplit(database_url)
    late = f"late_{os.getpid()}"
    connection = await asyncpg.connect(database_url)
    await connection.execute(f'CREATE DATABASE "{late}"')
    recovering = True

    async def pump(source: asyncio.StreamReader, target: asyncio.StreamWriter) -> None:
        while data := await source.read(65536):
            target.write(data)
            await target.drain()
        target.close()

    async def serve(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        if recovering:
            await reader.read(8)
            writer.write(b"N")  # no TLS
            await reader.read(1000)
            fields = b"SFATAL\0VFATAL\0C57P03\0Mthe database system is starting up\0\0"
            writer.write(b"E" + (len(fields) + 4).to_bytes(4) + fields)
            await writer.drain()
            writer.close()
            return
        upstream_reader, upstream_writer = await asyncio.open_connection(real.hostname, real.port)
        await asyncio.gather(pump(reader, upstream_writer), pump(upstream_reader, writer))

    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    process = await migrate(f"postgresql://{real.username}:{real.password}@127.0.0.1:{port}/{late}")
    heard = b""
    try:
        # Its start alone takes seconds on a busy machine: it has asked once when it says so.
        assert process.stderr
        while b"not ready yet" not in heard:
            line = await asyncio.wait_for(process.stderr.readline(), 30)
            assert line, heard.decode()
            heard += line
        async with await asyncio.start_server(serve, "127.0.0.1", port):
            await asyncio.sleep(1.5)
            assert process.returncode is None
            recovering = False
            output = (heard + (await asyncio.wait_for(process.communicate(), 30))[1]).decode()
        assert process.returncode == 0, output
        assert output.count("not ready yet") == 1 and "Running upgrade" in output and "Traceback" not in output
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
        await connection.execute(f'DROP DATABASE "{late}" WITH (FORCE)')
        await connection.close()


async def test_migration_does_not_wait_with_wrong_credentials(database_url: str) -> None:
    real = urlsplit(database_url)
    process = await migrate(real._replace(netloc=f"{real.username}:wrong@{real.hostname}:{real.port}").geturl())
    output = (await asyncio.wait_for(process.communicate(), 10))[1].decode()
    assert process.returncode and "not ready yet" not in output and "wrong" not in output


async def test_one_sweeper_per_database(world: World) -> None:
    sweeper = Sweeper(world.db)
    async with world.db.engine.connect() as connection:
        await connection.execute(text(f"SELECT pg_advisory_lock({_LOCK})"))
        assert not await sweeper.sweep()
        await connection.execute(text(f"SELECT pg_advisory_unlock({_LOCK})"))
        await connection.commit()
    assert await sweeper.sweep()
    assert await sweeper.sweep()


class Server:
    def __init__(self) -> None:
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            self.port = probe.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}"

    async def start(self) -> None:
        command = [sys.executable, "-m", "uvicorn", "--factory", "tests.core.held_app:build", "--port", str(self.port)]
        self.process = await asyncio.create_subprocess_exec(
            *command,
            "--no-access-log",
            "--timeout-graceful-shutdown",
            "10",
            cwd=BACKEND,
            env=os.environ,
            stderr=asyncio.subprocess.PIPE,
        )
        async with httpx2.AsyncClient() as client:
            for _ in range(100):
                try:
                    if (await client.get(f"{self.url}/healthz")).status_code == 200:
                        return
                except httpx2.TransportError:
                    pass
                await asyncio.sleep(0.1)
        raise AssertionError("the server did not start")


@pytest.fixture
async def server(world: World) -> AsyncIterator[Server]:
    server = Server()
    await server.start()
    yield server
    if server.process.returncode is None:
        server.process.kill()
        await server.process.wait()


async def test_sigterm_answers_held_calls_and_restart_keeps_everything(world: World, server: Server) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b")
    async with httpx2.AsyncClient(timeout=30) as client:
        call = asyncio.create_task(client.get(f"{server.url}/test-wait", headers={"x-key": b.key}))
        await asyncio.sleep(0.7)
        assert not call.done()
        started = time.monotonic()
        server.process.send_signal(signal.SIGTERM)
        answer = await asyncio.wait_for(call, 5)
        assert (answer.status_code, answer.json()) == (200, {"ended": "shutdown", "texts": []})
        errors = (await server.process.communicate())[1].decode()
        assert time.monotonic() - started < 5
        # Ended by the signal, after a clean shutdown.
        assert server.process.returncode in (0, -signal.SIGTERM)
        assert "Application shutdown complete" in errors and "Traceback" not in errors and "Cancel" not in errors
        assert b.key not in errors

    # Sent while the hub is down (by another process), received by the same agent afterwards.
    await world.send(a, group, "meanwhile")
    await server.start()
    async with httpx2.AsyncClient(timeout=30) as client:
        answer = await client.get(f"{server.url}/test-wait", headers={"x-key": b.key})
        assert answer.json() == {"ended": "messages", "texts": ["meanwhile"]}


async def test_a_hung_backend_ends_itself(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    """F51: Docker restarts a container whose process exits, never one that only stopped answering."""
    monkeypatch.setenv("ANSER_WATCHDOG_SECONDS", "1")
    server = Server()
    await server.start()
    try:
        async with httpx2.AsyncClient(timeout=30) as client:
            await asyncio.sleep(1.5)  # a loop that runs is left alone
            assert server.process.returncode is None
            started = time.monotonic()
            with pytest.raises(httpx2.TransportError):
                await client.get(f"{server.url}/test-hang")
            errors = (await asyncio.wait_for(server.process.communicate(), 10))[1].decode()
        assert server.process.returncode == EXIT_CODE and time.monotonic() - started < 5
        assert "event loop has not run" in errors
    finally:
        if server.process.returncode is None:
            server.process.kill()
            await server.process.wait()


async def test_watchdog_lets_a_running_loop_live() -> None:
    exits: list[int] = []
    dog = Watchdog(0.3, exit=exits.append)
    dog.start()
    await asyncio.sleep(0.7)
    assert exits == []
    time.sleep(0.6)  # noqa: ASYNC251 - the loop stands still
    await asyncio.sleep(0.1)
    assert exits == [EXIT_CODE]
    await dog.stop()
    # Stopped: nothing more happens.
    dog = Watchdog(0.2, exit=exits.append)
    dog.start()
    await dog.stop()
    time.sleep(0.4)  # noqa: ASYNC251
    await asyncio.sleep(0.05)
    assert exits == [EXIT_CODE]


async def test_database_errors_show_no_data(world: World, caplog: pytest.LogCaptureFixture) -> None:
    """Section 10: an error that is logged must not repeat message texts or addresses."""
    ann = await world.user()
    with pytest.raises(DBAPIError) as failed:
        async with world.db.transaction() as session:
            session.add(User(email="Not-Lower@example.com", display_name="TOP-SECRET-NAME"))
    shown = str(failed.value) + repr(failed.value)
    assert "TOP-SECRET-NAME" not in shown and "Not-Lower" not in shown and "email_lower" in shown
    assert ann.email not in shown


async def test_a_database_that_is_away_is_said_so(settings: Settings, caplog: pytest.LogCaptureFixture) -> None:
    """F72: every caller gets one answer that says "again in a moment", and the log has one line, not one per call."""
    nowhere = Database("postgresql+asyncpg://nobody:secret-password@127.0.0.1:1/none")
    with caplog.at_level("WARNING", logger="app.db"):
        for _ in range(3):
            with pytest.raises(DomainError) as away:
                async with nowhere.transaction() as session:
                    await session.execute(text("SELECT 1"))
            assert away.value.code == Code.UNAVAILABLE and away.value.data["retry_after"]
    assert len(caplog.records) == 1 and "secret-password" not in caplog.text
    await nowhere.dispose()
    # What is not about reaching the database stays what it is.
    assert not is_unavailable(ValueError("x")) and is_unavailable(ConnectionResetError())


# --- settings ---


@pytest.fixture
def make(monkeypatch: pytest.MonkeyPatch) -> Iterator[object]:
    def build(**env: str) -> Settings:
        for name, value in env.items():
            monkeypatch.setenv(f"ANSER_{name.upper()}", value)
        return Settings()  # type: ignore[call-arg]

    yield build


def test_a_refused_setting_is_not_repeated(make) -> None:  # type: ignore[no-untyped-def]
    """The error stands in the terminal of a deployment and in the container's log. A secret cut while it was pasted is most
    of the real one."""
    for env, name in (
        ({"key_secret": "cut-off-secret-of-31-characters"}, "key_secret"),
        ({"session_hours": "s3cret"}, "session_hours"),
    ):
        with pytest.raises(ValidationError) as wrong:
            make(**env)
        assert name in str(wrong.value) and env[name] not in str(wrong.value) + repr(wrong.value)


def test_settings(make) -> None:  # type: ignore[no-untyped-def]
    settings = make(group_hourly_limit="", public_url="https://anser.example.com/", admin_email=" Admin@Example.com ")
    assert settings.group_hourly_limit == 200
    # A setting of an earlier version that still stands in `.env`.
    assert make(group_unattended_warn="100").group_hourly_limit == 200
    # The numbers of the contract, by their names there.
    named = {
        "join_ttl_minutes": 30,
        "agent_expire_days": 7,
        "user_idle_days": 30,
        "offline_minutes": 30,
        "lead_remind_hours": 5,
        "lead_absent_hours": 168,
        "idle_listen_minutes": 30,
        "question_expire_days": 7,
        "session_hours": 24,
        "messages_per_minute": 30,
        "max_pending_known": 10,
        "max_pending_new": 5,
        "max_pending_new_all": 25,
        "max_open_questions": 5,
        "standing_open_questions": 2,
        "streams_per_user": 5,
        "task_poll_ms": 2000,
        "task_ttl_days": 7,
        "watchdog_seconds": 60,
    }
    assert {name: getattr(settings, name) for name in named} == named
    assert make(join_ttl_minutes="45", auth_microsoft_secret_expires="2028-03-01").auth_microsoft_secret_expires.year == 2028
    assert settings.public_url == "https://anser.example.com" and settings.admin_email == "admin@example.com"
    assert settings.allowed_hosts[0] == "anser.example.com"
    assert settings.sqlalchemy_url.startswith("postgresql+asyncpg://") and settings.asyncpg_url.startswith("postgresql://")
    assert not settings.microsoft_ready
    assert "only-for-tests" not in repr(settings)
    ready = {"auth_microsoft_tenant_id": "t", "auth_microsoft_client_id": "c"}
    assert make(**ready, auth_microsoft_client_secret_file="/run/anser/secret").microsoft_ready


VIDEO = "dQ-w4_9WgXc"


@pytest.mark.parametrize(
    "given",
    [
        VIDEO,
        f" {VIDEO} ",
        f"https://youtu.be/{VIDEO}",
        f"https://youtu.be/{VIDEO}?si=Ab3dEfGh1jKlMn0p",
        f"youtu.be/{VIDEO}",
        f"HTTPS://YouTu.be/{VIDEO}",
        f"https://www.youtube.com/watch?v={VIDEO}",
        f"https://www.youtube.com/watch?v={VIDEO}&t=42s",
        f"https://m.youtube.com/watch?app=desktop&v={VIDEO}#top",
        f"https://www.youtube.com/embed/{VIDEO}?rel=0",
        f"https://www.youtube-nocookie.com/embed/{VIDEO}",
        f"https://www.youtube.com/shorts/{VIDEO}",
        f"https://studio.youtube.com/video/{VIDEO}/edit",
    ],
)
def test_a_video_of_the_help_page_is_an_id_or_any_link_to_it(make, given: str) -> None:  # type: ignore[no-untyped-def]
    settings = make(help_video_zh=given, help_video_en="")
    assert (settings.help_video_zh, settings.help_video_en) == (VIDEO, None)


@pytest.mark.parametrize(
    "given",
    [
        "later",
        VIDEO[:-1],
        f"{VIDEO}x",
        "https://youtu.be/",
        "https://www.youtube.com/watch?v=",
        "https://www.youtube.com/@channel",
        f"https://vimeo.com/{VIDEO}",
        f"https://youtube.com.example.com/embed/{VIDEO}",
        f"javascript:alert(1)//{VIDEO}",
        f'<iframe src="https://www.youtube.com/embed/{VIDEO}?si=x" title="t"></iframe>',
        f"{VIDEO}\n{VIDEO}",
        " ",
    ],
)
def test_a_wrong_video_stops_the_start(make, given: str) -> None:  # type: ignore[no-untyped-def]
    with pytest.raises(ValidationError, match=r"must be the id of a YouTube video \(11 characters\) or a link to it"):
        make(help_video_en=given)


@pytest.mark.parametrize(
    "env",
    [
        {"key_secret": "short"},
        {"public_url": "anser.example.com"},
        {"public_url": "https://x.example.com", "dev_login": "true"},
    ],
)
def test_refused_settings(make, env: dict[str, str]) -> None:  # type: ignore[no-untyped-def]
    with pytest.raises(ValidationError):
        make(**env)
