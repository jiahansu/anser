import asyncio
import os
import signal
import socket
import sys
from collections.abc import AsyncIterator, Iterator
from contextlib import contextmanager
from pathlib import Path

import httpx2
import pytest
import uvicorn

from app.models import Group, User
from app.runtime import Runtime
from app.services import people
from app.settings import Settings
from app.sweeper import Sweeper
from tests.mcp import clients, served
from tests.support import TestAgent, World


@pytest.fixture
async def http() -> AsyncIterator[httpx2.AsyncClient]:
    async with httpx2.AsyncClient(timeout=30) as client:
        yield client


@pytest.fixture
async def ann(world: World) -> User:
    return await world.user()


@pytest.fixture
async def group(world: World, ann: User) -> Group:
    return await world.group(ann)


@pytest.fixture
async def agent(world: World, ann: User, group: Group) -> TestAgent:
    return await world.agent(ann, group, name="worker")


@pytest.fixture
async def peer(world: World, ann: User, group: Group) -> TestAgent:
    return await world.agent(ann, group, name="peer")


@pytest.fixture
def _pages(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    """Where the user of a client copies the connect code: read anew for each call."""

    async def read(address: str) -> str | None:
        user = await world.do(people.by_address, address)
        return await world.connect_code(user) if user else None

    monkeypatch.setattr(clients, "read_page", read)


class _Uvicorn(uvicorn.Server):
    @contextmanager
    def capture_signals(self) -> Iterator[None]:
        """pytest keeps its own."""
        yield


class Hub:
    """The hub behind a real socket, inside this process: `settings` can still be changed."""

    def __init__(self) -> None:
        self.app = served.build()
        self.runtime: Runtime = self.app.state.runtime
        config = uvicorn.Config(self.app, port=0, log_config=None, access_log=False, timeout_graceful_shutdown=5)
        self._server = _Uvicorn(config)

    async def start(self) -> None:
        self._task = asyncio.create_task(self._server.serve())
        while not self._server.started:
            assert not self._task.done(), self._task.exception()
            await asyncio.sleep(0.01)
        await asyncio.wait_for(self.runtime.hub.connected.wait(), 10)
        self.port = self._server.servers[0].sockets[0].getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}/mcp"

    async def stop(self) -> None:
        self.runtime.hub.begin_shutdown()
        self._server.should_exit = True
        await asyncio.wait_for(self._task, 15)

    @property
    def connections_in_use(self) -> int:
        return self.runtime.db.engine.pool.checkedout()  # type: ignore[attr-defined]


@pytest.fixture
async def served_hub(settings: Settings, world: World, _pages: None, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Hub]:
    # Bursts are tested in tests/core/test_waiting.py.
    monkeypatch.setattr(settings, "coalesce_seconds", 0.05)
    # Its rounds take connections, too, and some tests count those of the calls. Rounds: `World.sweep`.
    monkeypatch.setattr(Sweeper, "start", lambda _: None)
    hub = Hub()
    await hub.start()
    yield hub
    await hub.stop()


@pytest.fixture
def url(served_hub: Hub) -> str:
    return served_hub.url


class Process:
    """The hub in a process of its own, to be stopped with SIGTERM or killed, and started again on the same port."""

    def __init__(self, **env: str) -> None:
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            self.port = probe.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}/mcp"
        self.env = env
        self.log = ""

    async def start(self) -> None:
        command = [sys.executable, "-m", "uvicorn", "--factory", "tests.mcp.served:build", "--port", str(self.port)]
        self.process = await asyncio.create_subprocess_exec(
            *command,
            "--no-access-log",
            "--timeout-graceful-shutdown",
            "10",
            cwd=Path(__file__).parent.parent.parent,
            env=os.environ | self.env,
            stderr=asyncio.subprocess.PIPE,
        )
        async with httpx2.AsyncClient() as client:
            for _ in range(150):
                try:
                    if (await client.get(f"http://127.0.0.1:{self.port}/healthz")).status_code == 200:
                        return
                except httpx2.TransportError:
                    pass
                await asyncio.sleep(0.1)
        raise AssertionError("the hub did not start")

    async def stop(self, number: int = signal.SIGTERM) -> None:
        if self.process.returncode is None:
            self.process.send_signal(number)
        self.log += (await self.process.communicate())[1].decode()


@pytest.fixture
async def slow_process(world: World, _pages: None) -> AsyncIterator[Process]:
    process = Process(TEST_ANSWER_SECONDS="1.5")
    await process.start()
    yield process
    await process.stop(signal.SIGKILL)


@pytest.fixture
async def process(world: World, _pages: None) -> AsyncIterator[Process]:
    process = Process(ANSER_COALESCE_SECONDS="0.05", ANSER_DUMP_MCP="1", ANSER_RESTART_GAP_SECONDS="7")
    await process.start()
    yield process
    await process.stop(signal.SIGKILL)
