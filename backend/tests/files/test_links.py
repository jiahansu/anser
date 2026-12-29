"""Section 13: the two links. `PUT /files/up/<token>` works once and for exactly what was announced;
`GET /files/dl/<token>` is for the agent that asked. The token is the only credential on both."""

import asyncio
import errno
import logging
from collections.abc import AsyncIterator
from typing import Any

import pytest
from sqlalchemy import select, text

from app import storage
from app.errors import Code
from app.models import File, FileLink, Group, OpLog, User
from app.services import files, joins, members, users
from app.services.identity import Credentials
from app.settings import Settings
from tests.files.conftest import Shell, digest, path_of, stored
from tests.support import FakeClock, TestAgent, World, refused


async def pieces(*parts: bytes) -> AsyncIterator[bytes]:
    """A body without a declared length, as `curl -T -` sends it."""
    for part in parts:
        yield part


def error(answer: Any) -> str:
    assert answer.json().keys() == {"error"} and answer.headers["cache-control"] == "no-store", answer.text
    return answer.json()["error"]["code"]


async def test_exactly_the_announced_size(shell: Shell, world: World, settings: Settings, group: Group, agent: TestAgent) -> None:
    data = b"0123456789" * 100
    shared = await shell.share(agent, group, data)
    upload = path_of(shared.upload_url)
    # A request that says another length is refused before a byte is read.
    for wrong in (data[:-1], data + b"!", b""):
        answer = await shell.put(shared, wrong)
        assert (answer.status_code, error(answer)) == (400, "SIZE_MISMATCH"), wrong
        assert answer.json()["error"]["expected"] == len(data)
    asked = 0

    async def counted() -> AsyncIterator[bytes]:
        nonlocal asked
        for _ in range(10):
            asked += 1
            yield data

    unread = await shell.http.put(upload, content=counted(), headers={"content-length": str(10 * len(data))})
    assert error(unread) == "SIZE_MISMATCH" and "Nothing was read" in unread.text and asked == 0
    # Without a declared length: too few are noticed at the end, too many as soon as they come.
    short = await shell.http.put(upload, content=pieces(data[:500], data[500:-1]))
    assert (short.status_code, error(short)) == (400, "SIZE_MISMATCH") and "999" in short.json()["error"]["message"]
    long = await shell.http.put(upload, content=pieces(data, b"one more", b"and more"))
    assert (long.status_code, error(long)) == (400, "SIZE_MISMATCH")
    # None of them left anything, shared anything or used the link up.
    assert stored(settings) == [] and await shell.messages() == []
    assert (await shell.row(shared.file.public_id)).state == "pending"
    done = await shell.http.put(upload, content=pieces(data[:1], data[1:]))
    assert done.status_code == 201 and done.json()["sha256"] == digest(data)
    assert (settings.file_dir / (await shell.row(shared.file.public_id)).stored_as).read_bytes() == data


async def test_more_than_announced_is_cut_off(shell: Shell, settings: Settings, group: Group, agent: TestAgent) -> None:
    """Too large: a sender that keeps sending is not read to its end, however much it has."""
    shared = await shell.share(agent, group, size=1000)
    asked = 0

    async def endless() -> AsyncIterator[bytes]:
        nonlocal asked
        for _ in range(20_000):  # 20 MB, if anybody took it
            asked += 1
            yield b"x" * 1000

    answer = await shell.http.put(path_of(shared.upload_url), content=endless())
    assert (answer.status_code, error(answer)) == (400, "SIZE_MISMATCH") and "More than the 1,000 bytes" in answer.text
    assert asked < 20 and stored(settings) == [] and await shell.messages() == []


async def test_a_wrong_hash_shares_nothing(
    shell: Shell, world: World, settings: Settings, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    data = b"the real file"
    shared = await shell.share(agent, group, data, sha256=digest(data).upper())
    other = b"the fake file"
    assert len(other) == len(data)
    answer = await shell.put(shared, other)
    assert (answer.status_code, error(answer)) == (422, "HASH_MISMATCH")
    assert digest(other) in answer.json()["error"]["message"] and "dropped" in answer.json()["error"]["message"]
    # Nothing is posted, the bytes are dropped.
    assert stored(settings) == [] and await shell.messages() == [] and not (await world.take(peer)).items
    # The right bytes still get through.
    assert (await shell.put(shared, data)).status_code == 201
    (item,) = (await world.take(peer)).items
    assert item.file and "sha256" not in item.file  # get_file has it
    assert (await shell.row(item.file["file_id"])).sha256 == digest(data)


async def test_a_link_works_once(
    shell: Shell, world: World, settings: Settings, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    shared = await shell.share(agent, group, b"first")
    assert (await shell.put(shared, b"first")).status_code == 201
    for again in (b"first", b"other"):
        answer = await shell.put(shared, again)
        assert (answer.status_code, error(answer)) == (404, "LINK_INVALID") and "share_file again" in answer.json()["error"][
            "message"
        ]
    # Still one message and the first bytes.
    assert len(await shell.messages()) == 1 and len((await world.take(peer)).items) == 1
    file = await shell.row(shared.file.public_id)
    assert stored(settings) == [file.stored_as] and (await shell.fetch(peer, file)).content == b"first"


async def test_two_arrivals_of_one_file(shell: Shell, world: World, group: Group, agent: TestAgent, peer: TestAgent) -> None:
    """Whatever lets two uploads through one link get as far as the end (two processes, say): one of them shares it."""
    shared = await shell.share(agent, group, b"once")
    token = path_of(shared.upload_url).removeprefix("/files/up/")
    outcome = await asyncio.gather(
        *(world.do(files.arrived, token, 4, digest(b"once")) for _ in range(4)), return_exceptions=True
    )
    assert sum(1 for o in outcome if isinstance(o, files.Arrived)) == 1, outcome
    assert {getattr(o, "code", None) for o in outcome if not isinstance(o, files.Arrived)} == {Code.LINK_INVALID}
    assert len(await shell.messages()) == 1 and len((await world.take(peer)).items) == 1


async def test_links_run_out(
    shell: Shell, world: World, settings: Settings, fake_clock: FakeClock, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    assert settings.file_link_minutes == 15
    shared = await shell.share(agent, group, b"late")
    assert (shared.file.upload_until - fake_clock.now()).total_seconds() == pytest.approx(900, abs=5)
    file = await shell.send(agent, group, b"in time")
    link = await shell.link(peer, file)
    fake_clock.advance(minutes=14)
    assert (await shell.http.get(link)).status_code == 200
    fake_clock.advance(minutes=1, seconds=1)
    late = await shell.put(shared, b"late")
    assert (late.status_code, error(late)) == (404, "LINK_INVALID") and "older than 15 minutes" in late.json()["error"]["message"]
    old = await shell.http.get(link)
    assert (old.status_code, error(old)) == (404, "LINK_INVALID") and "get_file again" in old.json()["error"]["message"]
    # A new link for the same file works: only the link was over.
    assert (await shell.fetch(peer, file)).content == b"in time"
    assert stored(settings) == [file.stored_as]


async def test_tokens_are_random_and_stored_hashed(
    shell: Shell, world: World, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    shared = await shell.share(agent, group, b"x")
    await shell.put(shared, b"x")
    download = await shell.link(peer, shared.file.public_id)
    tokens = [path_of(shared.upload_url).removeprefix("/files/up/"), download.removeprefix("/files/dl/")]
    # 256 bits each, as URL-safe text.
    assert all(len(token) == 43 for token in tokens) and len(set(tokens)) == 2
    rows = list(await world.do(lambda s: s.scalars(select(FileLink).order_by(FileLink.id))))
    assert [(row.kind, row.agent_id) for row in rows] == [("upload", agent.id), ("download", peer.id)]
    everything = await world.do(lambda s: s.execute(text("SELECT file_links::text || files::text FROM file_links, files")))
    dump = " ".join(row[0] for row in everything)
    assert all(token not in dump for token in tokens)
    # A link of one kind is nothing on the other address, and a made-up one is nothing anywhere.
    assert error(await shell.http.get(f"/files/dl/{tokens[0]}")) == "LINK_INVALID"
    assert error(await shell.http.put(f"/files/up/{tokens[1]}", content=b"x")) == "LINK_INVALID"
    assert error(await shell.http.get("/files/dl/" + "A" * 43)) == "LINK_INVALID"
    assert error(await shell.http.put("/files/up/" + "A" * 43, content=b"x")) == "LINK_INVALID"
    # Other addresses and methods under /files answer in the same form.
    for method, path in (("POST", f"/files/up/{tokens[0]}"), ("GET", "/files/"), ("GET", "/files/up"), ("DELETE", download)):
        answer = await shell.http.request(method, path)
        assert (answer.status_code, answer.json()["error"]["code"]) == (404, "NOT_FOUND"), (method, path)


async def test_who_may_fetch(shell: Shell, world: World, ann: User, group: Group, agent: TestAgent, peer: TestAgent) -> None:
    other = await world.group(ann, "Other")
    outsider = await world.agent(ann, other, name="outsider")
    file = await shell.send(agent, group, b"for the group")
    # It received it; it sent it; it joined the group afterwards and never got the message.
    for one in (peer, agent, await world.agent(ann, group, name="latecomer")):
        assert (await shell.fetch(one, file)).content == b"for the group"
    # An agent that is not in that group learns nothing, not even that the file exists.
    async with refused(Code.FILE_NOT_FOUND) as unknown:
        await shell.link(outsider, file)
    async with refused(Code.FILE_NOT_FOUND) as made_up:
        await shell.link(outsider, "f-22222222")
    assert unknown.error.message == made_up.error.message
    for nonsense in ("", "report.txt", "f-", "a-22222222", "F-2222222\ud83d"):
        async with refused(Code.FILE_NOT_FOUND):
            await shell.link(peer, nonsense)
    # As typed: case and blanks do not count.
    assert await shell.link(peer, f"  {file.public_id.upper()} ")
    # To one agent of the group: the others of the group may fetch it as well, as users can read it there.
    direct = await shell.send(agent, group, b"for peer", to=peer.public_id)
    assert (await shell.fetch(peer, direct)).status_code == 200
    # In the private chat with its user: nobody but the sender.
    private = await shell.send(agent, None, b"for my user", to="user")
    assert (await shell.fetch(agent, private)).content == b"for my user"
    for one in (peer, outsider):
        async with refused(Code.FILE_NOT_FOUND):
            await shell.link(one, private)
    # Not uploaded yet: nobody can fetch it, and only its sender learns why.
    waiting = await shell.share(agent, group)
    async with refused(Code.FILE_NOT_FOUND) as told:
        await shell.link(agent, waiting.file.public_id)
    assert "have not arrived" in told.error.message
    async with refused(Code.FILE_NOT_FOUND) as told:
        await shell.link(peer, waiting.file.public_id)
    assert told.error.message == made_up.error.message


async def test_a_download_link_is_bound_to_its_agent(
    shell: Shell, world: World, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    third = await world.agent(ann, group, name="third", brand="codex", session_id="thread-3")
    file = await shell.send(agent, group, b"bytes")
    late = await world.agent(ann, group, name="late")
    links = {one.name: await shell.link(one, file) for one in (peer, third, agent, late)}
    assert len(set(links.values())) == 4
    # The log names the agent each link was made for.
    for name in ("peer", "third"):
        assert (await shell.http.get(links[name])).content == b"bytes"
    log = list(await world.do(lambda s: s.scalars(select(OpLog).where(OpLog.action == "file_downloaded").order_by(OpLog.id))))
    assert [row.actor_agent_id for row in log] == [peer.id, third.id]
    # An agent that could fetch it only as a member of the group leaves: its link is dead, the others are not.
    await world.do(members.leave, late.id, group.public_id)
    left = await shell.http.get(links["late"])
    assert (left.status_code, error(left)) == (404, "LINK_INVALID")
    async with refused(Code.FILE_NOT_FOUND):
        await shell.link(late, file)
    assert (await shell.http.get(links["third"])).status_code == 200
    # One that received the message keeps what it was sent, also after it left.
    await world.do(members.leave, peer.id, group.public_id)
    assert (await shell.http.get(links["peer"])).status_code == 200
    # Its agent gets a new key (it lost the old one and was recognised again): links made with the old key die with it.
    asked = await world.ask_again(ann, Credentials(session_id="thread-3", brand="codex"))
    [card] = await world.do(joins.pending_for, ann.id)
    await world.do(joins.approve, ann.id, card.membership.id, asked.code or "")
    assert error(await shell.http.get(links["third"])) == "LINK_INVALID"
    # Its user's account is disabled: the links of that user's agents are dead, and alive again with the account.
    cat = await world.user("cat")
    boss = await world.user("boss", admin=True)
    hers = await world.agent(cat, group, name="hers")
    link = await shell.link(hers, file)
    await world.do(users.decide, boss.id, cat.id, "disable")
    assert error(await shell.http.get(link)) == "LINK_INVALID"
    # The sender is removed by its user: its link dies, and so does an upload link it still holds.
    pending = await shell.share(agent, group, b"never")
    await world.do(members.remove_agent, ann.id, agent.public_id)
    assert error(await shell.http.get(links["sender"])) == "LINK_INVALID"
    assert error(await shell.put(pending, b"never")) == "LINK_INVALID"
    assert await shell.messages() and len(await shell.messages()) == 1


async def test_a_download_is_a_download(shell: Shell, world: World, group: Group, agent: TestAgent, peer: TestAgent) -> None:
    page = b"<html><script>alert(1)</script></html>"
    file = await shell.send(agent, group, page, name="index.html")
    answer = await shell.fetch(peer, file)
    assert answer.content == page
    headers = answer.headers
    assert headers["content-type"] == "application/octet-stream" and headers["content-length"] == str(len(page))
    assert headers["content-disposition"] == 'attachment; filename="index.html"'
    assert headers["x-content-type-options"] == "nosniff" and headers["cache-control"] == "no-store"
    assert "sandbox" in headers["content-security-policy"]
    # A name with other letters, a blank and a quote stays one header value.
    odd = await shell.send(agent, group, b"x", name='結果 "final".csv')
    disposition = (await shell.fetch(peer, odd)).headers["content-disposition"]
    assert disposition.startswith("attachment; filename*=utf-8''") and '"' not in disposition and " " not in disposition[12:]
    # A part of it, for a download that goes on where it broke off.
    part = await shell.http.get(await shell.link(peer, file), headers={"range": "bytes=6-11"})
    assert (part.status_code, part.content, part.headers["content-range"]) == (206, page[6:12], f"bytes 6-11/{len(page)}")


async def test_two_uploads_through_one_link(
    shell: Shell, world: World, settings: Settings, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    data = b"ab" * 5000
    shared = await shell.share(agent, group, data)
    started, go_on = asyncio.Event(), asyncio.Event()

    async def slow() -> AsyncIterator[bytes]:
        yield data[:4000]
        started.set()
        await go_on.wait()
        yield data[4000:]

    first = asyncio.create_task(shell.http.put(path_of(shared.upload_url), content=slow()))
    await asyncio.wait_for(started.wait(), 5)
    while not any(name.endswith(".part") for name in stored(settings)):  # noqa: ASYNC110 - the disk has no event
        await asyncio.sleep(0.01)
    # While the first is on its way a second one is turned away at once, and the first is not disturbed.
    second = await shell.put(shared, data)
    assert (second.status_code, error(second)) == (409, "LINK_BUSY")
    go_on.set()
    assert (await first).status_code == 201
    late = await shell.put(shared, data)
    assert error(late) == "LINK_INVALID"
    file = await shell.row(shared.file.public_id)
    assert stored(settings) == [file.stored_as] and len((await world.take(peer)).items) == 1


async def test_an_upload_that_stops_sending_is_given_up(
    shell: Shell, settings: Settings, monkeypatch: pytest.MonkeyPatch, group: Group, agent: TestAgent
) -> None:
    monkeypatch.setattr(settings, "file_stall_seconds", 0.2)
    data = b"x" * 1000
    shared = await shell.share(agent, group, data)

    async def stalls() -> AsyncIterator[bytes]:
        yield data[:400]
        await asyncio.sleep(5)
        yield data[400:]

    answer = await asyncio.wait_for(shell.http.put(path_of(shared.upload_url), content=stalls()), 3)
    assert (answer.status_code, error(answer)) == (400, "SIZE_MISMATCH") and "stopped sending" in answer.json()["error"][
        "message"
    ]
    assert stored(settings) == [] and await shell.messages() == []
    # The link was not used up.
    assert (await shell.put(shared, data)).status_code == 201


async def test_a_disk_that_does_not_take_it(
    shell: Shell, settings: Settings, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, group: Group,
    agent: TestAgent,
) -> None:  # fmt: skip
    shared = await shell.share(agent, group, b"data")

    def full(self: storage.Incoming, chunk: bytes) -> None:
        raise OSError(errno.ENOSPC, "No space left on device")

    with monkeypatch.context() as patch:
        patch.setattr(storage.Incoming, "write", full)
        with caplog.at_level(logging.ERROR, logger="app.file_routes"):
            answer = await shell.put(shared, b"data")
    assert (answer.status_code, error(answer)) == (507, "STORE_FULL") and "No space left" in caplog.text
    assert stored(settings) == [] and await shell.messages() == []
    assert (await shell.put(shared, b"data")).status_code == 201


async def test_a_ready_file_always_has_its_bytes(
    shell: Shell,
    world: World,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    group: Group,
    agent: TestAgent,
    peer: TestAgent,
) -> None:
    """The database goes away at the very end: the bytes that were already in place are taken back."""
    shared = await shell.share(agent, group, b"data")
    real = files.arrived

    async def arrived_then_lost(session: Any, *args: Any) -> files.Arrived:
        done = await real(session, *args)

        async def lost() -> None:
            await session.rollback()
            raise OSError("the connection to the database is gone")

        session.commit = lost
        return done

    with monkeypatch.context() as patch:
        patch.setattr(files, "arrived", arrived_then_lost)
        answer = await shell.put(shared, b"data")
    assert (answer.status_code, error(answer)) == (503, "UNAVAILABLE")
    assert stored(settings) == [] and await shell.messages() == [] and not (await world.take(peer)).items
    assert (await shell.row(shared.file.public_id)).state == "pending"
    assert (await shell.put(shared, b"data")).status_code == 201


async def test_bytes_that_are_not_there(
    shell: Shell,
    world: World,
    settings: Settings,
    caplog: pytest.LogCaptureFixture,
    group: Group,
    agent: TestAgent,
    peer: TestAgent,
) -> None:
    """A database restored without the file store, or a volume that is not mounted: said plainly, and logged."""
    file = await shell.send(agent, group, b"data")
    (settings.file_dir / file.stored_as).unlink()
    with caplog.at_level(logging.ERROR, logger="app.file_routes"):
        answer = await shell.fetch(peer, file)
    assert (answer.status_code, error(answer)) == (410, "FILE_EXPIRED") and file.public_id in caplog.text
    assert await world.do(lambda s: s.scalar(select(File.state).where(File.id == file.id))) == "ready"
