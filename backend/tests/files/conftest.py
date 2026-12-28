import asyncio
import hashlib
import os
import socket
import sys
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from app import file_routes
from app.db import Database
from app.events import EventHub
from app.models import File, Group, Message, User
from app.runtime import Runtime
from app.services import files
from app.services.files import Shared
from app.settings import Settings
from tests.support import TestAgent, World

BACKEND = Path(__file__).parents[2]


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def path_of(url: str) -> str:
    """Of a link the hub gave out: its path, for whatever address the application has in this test."""
    return httpx2.URL(url).raw_path.decode()


@dataclass
class Shell:
    """An agent's shell and curl: bytes go to and come from the links. Here against the application in this process."""

    world: World
    http: httpx2.AsyncClient

    async def share(self, agent: TestAgent, group: Group | None, data: bytes = b"hello", **options: Any) -> Shared:
        """What `share_file` does."""
        wanted = {"name": "report.txt", "size": len(data), "to": "all", "group_ref": group.public_id if group else None}
        return await self.world.do(files.share, agent.id, **(wanted | options))

    async def put(self, shared: Shared, data: bytes, **headers: str) -> httpx2.Response:
        """`curl -T file <upload_url>`"""
        return await self.http.put(path_of(shared.upload_url), content=data, headers=headers)

    async def send(self, agent: TestAgent, group: Group | None, data: bytes = b"hello", **options: Any) -> File:
        """Announced, uploaded, and with that told to the receivers."""
        shared = await self.share(agent, group, data, **options)
        answer = await self.put(shared, data)
        assert answer.status_code == 201, answer.text
        return await self.row(shared.file.public_id)

    async def link(self, agent: TestAgent, file: File | str) -> str:
        """What `get_file` does: the path of a download link."""
        ref = file if isinstance(file, str) else file.public_id
        return path_of((await self.world.do(files.link, agent.id, ref)).url)

    async def fetch(self, agent: TestAgent, file: File | str) -> httpx2.Response:
        return await self.http.get(await self.link(agent, file))

    async def row(self, public_id: str) -> File:
        found = await self.world.do(lambda s: s.scalar(select(File).where(File.public_id == public_id)))
        assert found is not None
        return found

    async def messages(self) -> list[Message]:
        """Those of kind `file`, oldest first."""
        found = await self.world.do(lambda s: s.scalars(select(Message).where(Message.kind == "file").order_by(Message.id)))
        return list(found)


def stored(settings: Settings) -> list[str]:
    """Names of everything that lies in the file store."""
    return sorted(entry.name for entry in settings.file_dir.iterdir())


@pytest.fixture
def links_app(settings: Settings, db: Database, database_url: str) -> FastAPI:
    """As app/main.py mounts it."""
    app = FastAPI()
    app.include_router(file_routes.build(Runtime(settings, db, EventHub(database_url))), prefix="/files")
    return app


@pytest.fixture
async def shell(world: World, links_app: FastAPI) -> AsyncIterator[Shell]:
    transport = httpx2.ASGITransport(links_app)
    async with httpx2.AsyncClient(transport=transport, base_url="http://localhost:8000") as http:
        yield Shell(world, http)


@pytest.fixture
async def ann(world: World) -> User:
    return await world.user()


@pytest.fixture
async def group(world: World, ann: User) -> Group:
    return await world.group(ann)


@pytest.fixture
async def agent(world: World, ann: User, group: Group) -> TestAgent:
    return await world.agent(ann, group, name="sender")


@pytest.fixture
async def peer(world: World, ann: User, group: Group) -> TestAgent:
    return await world.agent(ann, group, name="peer")


class Server:
    """The application in a process of its own, behind a real socket: for what only a real connection shows."""

    def __init__(self) -> None:
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            self.port = probe.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}"

    async def start(self) -> None:
        command = [sys.executable, "-m", "uvicorn", "--factory", "tests.files.served:build", "--port", str(self.port)]
        self.process = await asyncio.create_subprocess_exec(
            *command,
            "--no-access-log",
            cwd=BACKEND,
            env=os.environ | {"YANSHU_PUBLIC_URL": self.url},
            stderr=asyncio.subprocess.PIPE,
        )
        async with httpx2.AsyncClient() as client:
            for _ in range(150):
                try:
                    if (await client.get(f"{self.url}/healthz")).status_code == 200:
                        return
                except httpx2.TransportError:
                    pass
                await asyncio.sleep(0.1)
        raise AssertionError("the server did not start")

    async def stop(self) -> None:
        if self.process.returncode is None:
            self.process.kill()
            await self.process.wait()

    async def memory(self) -> int:
        """Resident memory of the server process, in bytes."""
        ps = await asyncio.create_subprocess_exec("ps", "-o", "rss=", "-p", str(self.process.pid), stdout=asyncio.subprocess.PIPE)
        out, _ = await ps.communicate()
        return int(out.split()[0]) * 1024


@pytest.fixture
async def server(world: World) -> AsyncIterator[Server]:
    server = Server()
    await server.start()
    yield server
    await server.stop()
