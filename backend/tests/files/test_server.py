"""Section 13 behind a real socket: what only a real connection shows. The application runs in a process of its own."""

import asyncio
import contextlib
import hashlib
import os
import shutil
from collections.abc import AsyncIterator, Callable
from pathlib import Path

import httpx2
import pytest

from app.models import Group
from app.settings import Settings
from tests.files.conftest import Server, Shell, digest, path_of, stored
from tests.support import TestAgent, World

MB = 1024 * 1024


async def until(condition: Callable[[], bool], seconds: float = 10) -> None:
    async with asyncio.timeout(seconds):
        while not condition():  # noqa: ASYNC110 - the disk has no event
            await asyncio.sleep(0.02)


async def test_fifty_megabytes_without_the_memory_growing(
    shell: Shell, world: World, settings: Settings, server: Server, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    """Never a whole file in memory: 50 MB go up, come down and go up again, and the server's memory stays far below
    the size of one of them. (What it does grow by is the allocator settling in; it does not follow the file's size.)"""
    size = settings.file_max_mb * MB
    assert size == 50 * MB
    block = os.urandom(MB)
    sent = hashlib.sha256()
    for _ in range(50):
        sent.update(block)
    peak = 0
    watching = True

    async def watch() -> None:
        nonlocal peak
        while watching:
            peak = max(peak, await server.memory())
            await asyncio.sleep(0.02)

    async def body() -> AsyncIterator[bytes]:
        for _ in range(50):
            yield block

    async def upload(http: httpx2.AsyncClient) -> str:
        shared = await shell.share(agent, group, size=size, name="big.bin", sha256=sent.hexdigest())
        answer = await http.put(server.url + path_of(shared.upload_url), content=body(), headers={"content-length": str(size)})
        assert answer.status_code == 201, answer.text
        assert (answer.json()["size"], answer.json()["sha256"]) == (size, sent.hexdigest())
        return shared.file.public_id

    async with httpx2.AsyncClient(timeout=120) as http:
        # Something small first, so that everything is loaded before the measuring starts.
        warm = await shell.share(agent, group, b"warm up")
        assert (await http.put(server.url + path_of(warm.upload_url), content=b"warm up")).status_code == 201
        assert (await http.get(server.url + await shell.link(peer, warm.file.public_id))).content == b"warm up"
        before = await server.memory()
        watcher = asyncio.create_task(watch())
        first = await upload(http)
        received = hashlib.sha256()
        count = 0
        async with http.stream("GET", server.url + await shell.link(peer, first)) as download:
            assert download.status_code == 200 and download.headers["content-length"] == str(size)
            async for chunk in download.aiter_bytes():
                received.update(chunk)
                count += len(chunk)
        assert (count, received.hexdigest()) == (size, sent.hexdigest())
        await upload(http)
        watching = False
        await watcher
    grown = (peak - before) / MB
    assert grown < 25, f"the server grew by {grown:.1f} MB while 150 MB of 50 MB files passed through"
    file = await shell.row(first)
    assert (settings.file_dir / file.stored_as).stat().st_size == size


async def test_a_connection_that_stops_midway_leaves_nothing(
    shell: Shell, world: World, settings: Settings, server: Server, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    data = os.urandom(3 * MB)
    shared = await shell.share(agent, group, data)
    path = path_of(shared.upload_url)
    reader, writer = await asyncio.open_connection("127.0.0.1", server.port)
    head = f"PUT {path} HTTP/1.1\r\nHost: 127.0.0.1:{server.port}\r\nContent-Length: {len(data)}\r\n\r\n"
    writer.write(head.encode() + data[: 2 * MB])
    await writer.drain()
    # The server is writing what has come so far ...
    await until(
        lambda: any(name.endswith(".part") and (settings.file_dir / name).stat().st_size > MB for name in stored(settings))
    )
    # ... and the line goes dead.
    writer.transport.abort()
    await until(lambda: stored(settings) == [])
    assert await shell.messages() == [] and not (await world.take(peer)).items
    assert (await shell.row(shared.file.public_id)).state == "pending"
    # Nothing is half done: the sender can simply send it again.
    async with httpx2.AsyncClient(timeout=60) as http:
        again = await http.put(server.url + path, content=data)
    assert again.status_code == 201 and again.json()["sha256"] == digest(data)
    assert len(stored(settings)) == 1 and len((await world.take(peer)).items) == 1
    del reader


async def test_two_uploads_at_once(
    shell: Shell, world: World, settings: Settings, server: Server, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    """Two agents send at the same time, chunk by chunk in turn: each file arrives whole and as its own."""
    blocks = {"one": os.urandom(64 * 1024), "two": os.urandom(64 * 1024)}
    rounds = 40
    senders = {"one": agent, "two": peer}
    shared = {
        name: await shell.share(senders[name], group, size=rounds * 64 * 1024, name=f"{name}.bin", sha256=digest(block * rounds))
        for name, block in blocks.items()
    }
    turn = {"one": asyncio.Event(), "two": asyncio.Event()}
    order: list[str] = []

    async def body(name: str, other: str) -> AsyncIterator[bytes]:
        for _ in range(rounds):
            order.append(name)
            yield blocks[name]
            turn[other].set()
            turn[name].clear()
            # Until the other one has sent its piece, or is done.
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(turn[name].wait(), 0.5)

    async with httpx2.AsyncClient(timeout=60) as http:
        answers = await asyncio.gather(
            http.put(server.url + path_of(shared["one"].upload_url), content=body("one", "two")),
            http.put(server.url + path_of(shared["two"].upload_url), content=body("two", "one")),
        )
        assert [a.status_code for a in answers] == [201, 201], [a.text for a in answers]
        # They really ran side by side.
        assert order[:6].count("one") >= 2 and order[:6].count("two") >= 2, order[:10]
        for name, getter in (("one", peer), ("two", agent)):
            got = await http.get(server.url + await shell.link(getter, shared[name].file.public_id))
            assert got.content == blocks[name] * rounds
    assert len(stored(settings)) == 2 and not any(name.endswith(".part") for name in stored(settings))
    assert [m.sender_agent_id for m in await shell.messages()] in ([agent.id, peer.id], [peer.id, agent.id])
    assert [i.file and i.file["name"] for i in (await world.take(peer)).items] == ["one.bin"]
    assert [i.file and i.file["name"] for i in (await world.take(agent)).items] == ["two.bin"]


@pytest.mark.skipif(shutil.which("curl") is None, reason="curl is not installed")
async def test_with_curl_itself(
    shell: Shell,
    world: World,
    settings: Settings,
    server: Server,
    tmp_path: Path,
    group: Group,
    agent: TestAgent,
    peer: TestAgent,
) -> None:
    """The commands the tools hand out, with a file large enough for curl to send `Expect: 100-continue` first."""
    data = os.urandom(3 * MB + 17)
    source, target = tmp_path / "source file.bin", tmp_path / "saved.bin"
    source.write_bytes(data)
    shared = await shell.share(agent, group, data, name="source file.bin")

    async def curl(*arguments: str) -> tuple[int, str]:
        process = await asyncio.create_subprocess_exec(
            "curl", "-sS", *arguments, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT
        )
        out, _ = await process.communicate()
        return process.returncode or 0, out.decode()

    code, said = await curl("-T", str(source), server.url + path_of(shared.upload_url))
    assert code == 0 and '"shared":true' in said and digest(data) in said, said
    # The same command once more: the answer says what is wrong, in words an agent can act on.
    code, said = await curl("-T", str(source), server.url + path_of(shared.upload_url))
    assert code == 0 and "LINK_INVALID" in said and "share_file again" in said, said
    code, said = await curl("-o", str(target), server.url + await shell.link(peer, shared.file.public_id))
    assert code == 0 and said == "" and target.read_bytes() == data
