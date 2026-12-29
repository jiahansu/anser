"""Section 13: a person attaches files to a message on the web page. Announced, uploaded to a link and held; sent with the
text all at once or not at all; then a file like any other."""

import asyncio
import contextlib
import hashlib
import struct
from collections.abc import AsyncIterator
from datetime import timedelta
from typing import Any

import httpx2
import pytest
from sqlalchemy import func, select

from app import clock, file_routes
from app.db import lock_group
from app.errors import Code
from app.models import File, FileLink, Group, OpLog, User, UserStatus
from app.services import attachments, files, groups, inbox, users
from app.settings import Settings
from tests.api import contract
from tests.api.conftest import OpenBrowser
from tests.api.support import Browser, Server
from tests.api.test_files import stored
from tests.support import MEDIA, FakeClock, TestAgent, World, refused

PNG = b"\x89PNG\r\n\x1a\n" + bytes(200)
MB = 1024 * 1024


@pytest.fixture
async def ann_user(world: World) -> User:
    return await world.user("ann")


@pytest.fixture
async def ann(browser: OpenBrowser, ann_user: User) -> Browser:
    return await browser(ann_user)


@pytest.fixture
async def group(world: World, ann_user: User) -> Group:
    return await world.group(ann_user)


@pytest.fixture
async def one(world: World, ann_user: User, group: Group) -> TestAgent:
    return await world.agent(ann_user, group, name="one")


@pytest.fixture
async def two(world: World, ann_user: User, group: Group) -> TestAgent:
    return await world.agent(ann_user, group, name="two")


async def attach(browser: Browser, data: bytes = b"hello", name: str = "plan.txt") -> str:
    """As the page does it: the id."""
    upload = await browser.post("/files", {"name": name, "size": len(data)})
    assert upload["upload_url"].startswith("/files/up/")
    # The token alone is the credential: neither the cookie nor the header counts there.
    answer = await browser.http.put(upload["upload_url"], content=data)
    assert answer.status_code == 201, answer.text
    assert answer.json() == {
        "held": True,
        "file_id": upload["id"],
        "name": name,
        "size": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }
    return upload["id"]


async def rows(world: World) -> int:
    return await world.do(lambda s: s.scalar(select(func.count()).select_from(File)))


async def test_files_and_text_to_the_whole_group(
    browser: OpenBrowser,
    world: World,
    settings: Settings,
    ann: Browser,
    ann_user: User,
    group: Group,
    one: TestAgent,
    two: TestAgent,
) -> None:
    bob = await browser(await world.user("bob"))
    first, second = await attach(ann, PNG, "shot.png"), await attach(ann, b"a,b\n1,2\n", "table.csv")
    # Held: nobody hears of them, and nobody gets them, their sender neither.
    assert (await ann.get(f"/groups/{group.public_id}/messages"))["items"][0]["kind"] == "system"
    assert not (await world.take(one)).items
    for who in (ann, bob):
        await who.refused(404, "FILE_NOT_FOUND", "GET", f"/files/{first}")

    sent = (await ann.post(f"/groups/{group.public_id}/files", {"file_ids": [first, second], "text": " Both, please. "}))["items"]
    # Newest first, in the order given: the text is with the first one, so that no agent has a file without it.
    assert [(m["kind"], m["file"]["id"], m["text"]) for m in sent] == [("file", second, ""), ("file", first, "Both, please.")]
    assert all((m["audience"], m["to"], m["sender"]["email"]) == ("group", None, "ann@example.com") for m in sent)
    assert all(m["receipt"] == {"acked": 0, "offered": 0, "unconfirmed": 0, "pending": 2} for m in sent)
    picture = sent[1]["file"]
    assert (picture["name"], picture["picture"], picture["size"], picture["state"]) == (
        "shot.png",
        "image/png",
        len(PNG),
        "ready",
    )
    assert picture["can_delete"] is True and sent[0]["file"]["picture"] is None
    assert (await bob.get(f"/groups/{group.public_id}/messages"))["items"][1]["file"]["can_delete"] is False

    # One batch for each agent: what it is, from whom, and how to get it.
    for agent in (one, two):
        items = (await world.take(agent)).items
        assert [(i.kind, i.text, i.sender.email, i.sender.is_your_user) for i in items] == [
            ("file", "Both, please.", "ann@example.com", True),
            ("file", "", "ann@example.com", True),
        ]
        assert items[0].file and items[0].file["type"] == "image/png" and items[0].file["file_id"] == first
        assert items[1].file and "type" not in items[1].file
        link = await world.do(files.link, agent.id, first)
        assert (await ann.http.get(link.url)).content == PNG

    # A day from now, not from the upload; the bytes stay until then.
    row = await world.do(lambda s: s.scalar(select(File).where(File.public_id == first)))
    assert row.expires_at - clock.now() > timedelta(hours=23, minutes=59) and row.stored_as in stored(settings)
    log = list(await world.do(lambda s: s.scalars(select(OpLog).where(OpLog.action == "file_shared").order_by(OpLog.id))))
    assert [(o.actor_user_id, o.user_id, o.agent_id, o.group_id, o.detail) for o in log] == [
        (ann_user.id, ann_user.id, None, group.id, {"file_id": first, "file_name": "shot.png"}),
        (ann_user.id, ann_user.id, None, group.id, {"file_id": second, "file_name": "table.csv"}),
    ]
    # Found by its name; the token is stored hashed and is in no answer after the first.
    assert [m["file"]["id"] for m in (await bob.get("/search", q="SHOT"))["items"]] == [first]
    assert all(len(link.token_hash) == 32 for link in await world.do(lambda s: s.scalars(select(FileLink))))


async def test_to_one_agent_and_in_a_private_chat(
    browser: OpenBrowser, world: World, ann: Browser, group: Group, one: TestAgent, two: TestAgent
) -> None:
    body = {"file_ids": [await attach(ann)], "to_agent_id": two.public_id}
    [message] = (await ann.post(f"/groups/{group.public_id}/files", body))["items"]
    assert (message["audience"], message["to"]["id"], message["text"]) == ("direct", two.public_id, "")
    assert [i.kind for i in await world.drain(two)] == ["file"] and not (await world.take(one)).items
    # As for a text: an agent that is not in the group, and a group that is not there.
    held = await attach(ann)
    gone = {"file_ids": [held], "to_agent_id": "a-22222222"}
    await ann.refused(404, "TARGET_NOT_FOUND", "POST", f"/groups/{group.public_id}/files", gone)
    await ann.refused(404, "GROUP_NOT_FOUND", "POST", "/groups/g-222222222222/files", {"file_ids": [held]})

    # Refused is not sent: the same file goes to its chat with the agent then.
    [private] = (await ann.post(f"/agents/{one.public_id}/direct/files", {"file_ids": [held], "text": "for you"}))["items"]
    assert (private["group"], private["to"]["id"], private["text"], private["file"]["id"]) == (
        None,
        one.public_id,
        "for you",
        held,
    )
    assert [i.text for i in (await world.take(one)).items] == ["for you"] and not (await world.take(two)).items
    # Nobody else sees that chat: not the file, and nothing in the log, where its name is not even for the two.
    boss = await browser(await world.user("boss", admin=True))
    await boss.refused(404, "FILE_NOT_FOUND", "GET", f"/files/{held}")
    assert (await ann.call("GET", f"/files/{held}")).content == b"hello"
    for action in ("file_shared", "file_downloaded"):
        assert held not in str(await boss.get("/ops", action=action))
        shown = (await ann.get("/ops", action=action))["items"][0]
        assert (shown["user"]["email"], shown["agent"], shown["group"]) == ("ann@example.com", None, None)
        assert "file_name" not in shown["detail"] and shown["detail"]["file_id"] == held
    stranger = await world.user("bob")
    await (await browser(stranger)).refused(
        403, "FORBIDDEN", "POST", f"/agents/{one.public_id}/direct/files", {"file_ids": [held]}
    )


async def test_a_paused_group_and_a_public_agent(
    world: World, ann: Browser, ann_user: User, group: Group, one: TestAgent
) -> None:
    """People write into a paused group, and what a person says to the group reaches its public agents: files too."""
    helper = await world.standing(await world.user("boss", admin=True), group)
    await world.do(groups.set_paused, ann_user.id, group.public_id, True)
    for agent in (one, helper):
        await world.drain(agent)
    await ann.post(f"/groups/{group.public_id}/files", {"file_ids": [await attach(ann)], "text": "Look"})
    for agent in (one, helper):
        [item] = (await world.take(agent)).items
        assert (item.kind, item.text, item.sender.is_your_user) == ("file", "Look", agent is one)
    assert (await ann.get(f"/groups/{group.public_id}"))["paused_at"]


async def test_all_or_nothing_and_once(
    browser: OpenBrowser, world: World, ann: Browser, group: Group, one: TestAgent, two: TestAgent, fake_clock: FakeClock
) -> None:
    path = f"/groups/{group.public_id}/files"
    a, b = await attach(ann, name="a.txt"), await attach(ann, name="b.txt")
    announced = (await ann.post("/files", {"name": "c.txt", "size": 5}))["id"]
    # One that never arrived, one that is unknown, somebody else's: then none is sent.
    bob = await browser(await world.user("bob"))
    theirs = await attach(bob)
    for bad in (announced, "f-22222222", theirs, "nonsense", "", "f-2222222\0"):
        await ann.refused(404, "FILE_NOT_FOUND", "POST", path, {"file_ids": [a, bad, b], "text": "x"})
    half = await ann.http.post(f"/api{path}", content=rb'{"file_ids": ["\ud800"]}', headers={"content-type": "application/json"})
    assert half.status_code == 404, half.text
    for bad in ([], [f"f-2222222{n}" for n in "23456789abc"]):
        error = await ann.refused(422, "INVALID_INPUT", "POST", path, {"file_ids": bad})
        assert (error["field"], error["limit"]) == ("file_ids", attachments.MAX_FILES)
    await ann.refused(422, "SECRET_IN_MESSAGE", "POST", path, {"file_ids": [a], "text": f"take {one.key}"})
    assert not (await world.take(one)).items

    # The answer got lost and the page asks again: the same messages, sent once.
    body = {"file_ids": [a, b], "text": "both"}
    sent = (await ann.post(path, body))["items"]
    assert (await ann.post(path, body))["items"] == sent
    assert len((await world.take(one)).items) == 2
    # Other words or another receiver is another message, and these files are spent.
    for other in ({"text": "else"}, {"to_agent_id": one.public_id}, {"file_ids": [b, a]}):
        await ann.refused(404, "FILE_NOT_FOUND", "POST", path, body | other)
    await ann.refused(404, "FILE_NOT_FOUND", "POST", f"/agents/{one.public_id}/direct/files", body)

    # Not sent within the hour: gone.
    late = await attach(ann)
    fake_clock.advance(minutes=59)
    assert await rows(world) == 5
    fake_clock.advance(minutes=1, seconds=1)
    await ann.refused(404, "FILE_NOT_FOUND", "POST", path, {"file_ids": [late]})


async def test_files_as_a_reply(ann: Browser, group: Group, world: World, one: TestAgent) -> None:
    said = await ann.post(f"/groups/{group.public_id}/messages", {"text": "Show me."})
    body = {"file_ids": [await attach(ann), await attach(ann)], "text": "Here.", "reply_to": said["id"]}
    path = f"/groups/{group.public_id}/files"
    sent = (await ann.post(path, body))["items"]
    assert [m["reply_to"] and m["reply_to"]["text"] for m in sent] == [None, "Show me."]
    assert (await ann.post(path, body))["items"] == sent
    await ann.refused(404, "FILE_NOT_FOUND", "POST", path, body | {"reply_to": None})
    direct = f"/agents/{one.public_id}/direct"
    said = await ann.post(direct, {"text": "In private."})
    held = {"file_ids": [await attach(ann)], "reply_to": said["id"]}
    assert (await ann.post(f"{direct}/files", held))["items"][0]["reply_to"]["text"] == "In private."


async def test_a_long_text_goes_before_the_files(world: World, ann: Browser, group: Group, one: TestAgent) -> None:
    """A note has 2,000 bytes; what a person writes may have 7,500."""
    path = f"/groups/{group.public_id}/files"
    short, long = "字" * 666, "字" * 667
    [message] = (await ann.post(path, {"file_ids": [await attach(ann)], "text": short}))["items"]
    assert (message["kind"], message["text"]) == ("file", short)
    body = {"file_ids": [await attach(ann), await attach(ann)], "text": long}
    sent = (await ann.post(path, body))["items"]
    assert [(m["kind"], m["text"]) for m in sent] == [("file", ""), ("file", ""), ("message", long)]
    assert (await ann.post(path, body))["items"] == sent
    assert [i.kind for i in await world.drain(one)] == ["file", "message", "file", "file"]
    held = await attach(ann)
    error = await ann.refused(422, "TOO_LONG", "POST", path, {"file_ids": [held], "text": "字" * 2501})
    assert (error["field"], error["limit"]) == ("text", 7500)
    # Ten large ones of the longest text and name still reach an agent in results of the usual size.
    ids = [await attach(ann, PNG, f"{number}{'名' * 119}") for number in range(10)]
    await ann.post(path, {"file_ids": ids, "text": short})
    seen, last = [], None
    while (batch := await world.take(one, last)).items:
        assert batch.size <= inbox.MAX_BYTES
        # They come in parts: the words are in the first of them.
        assert batch.more or seen
        seen, last = [*seen, *(item.text for item in batch.items)], batch.last_no
    assert seen == [short, *[""] * 9]


async def test_names(world: World, ann: Browser, group: Group) -> None:
    """A person did not choose the name for us: it is made to fit. What looks like a secret stays out."""
    for given, stored_name in {
        "C:\\Users\\ann\\報告 1.pdf": "報告 1.pdf",
        "../../etc/passwd": "passwd",
        "a\u202egnp.exe\x07": "agnp.exe",
        "..": "file",
        "\u200b": "file",
        "x" * 200 + ".xlsx": "x" * 115 + ".xlsx",
        "很" * 3000: "很" * 120,
        "y" * 118 + "." + "z" * 60: "y" * 118 + "." + "z",
        "<img src=x>.png": "<img src=x>.png",
    }.items():
        await ann.post("/files", {"name": given, "size": 1})
        [row] = await world.do(lambda s: s.scalars(select(File).order_by(File.id.desc()).limit(1)))
        assert row.name == stored_name, given
    for secret in (".env", "id_rsa", "server.PEM", "credentials.json", ".anser.tar.gz"):
        await ann.refused(422, "LOOKS_LIKE_SECRET", "POST", "/files", {"name": secret, "size": 1})


async def test_two_files_of_one_name(ann: Browser, group: Group, one: TestAgent) -> None:
    ids = [await attach(ann, b"1", "image.png"), await attach(ann, b"22", "image.png")]
    sent = (await ann.post(f"/groups/{group.public_id}/files", {"file_ids": ids}))["items"]
    assert [(m["file"]["name"], m["file"]["size"]) for m in sent] == [("image.png", 2), ("image.png", 1)]


async def test_limits(
    browser: OpenBrowser, world: World, ann: Browser, settings: Settings, monkeypatch: pytest.MonkeyPatch, fake_clock: FakeClock
) -> None:
    mb = 1024 * 1024
    await ann.refused(422, "INVALID_INPUT", "POST", "/files", {"name": "empty", "size": 0})
    error = await ann.refused(413, "FILE_TOO_LARGE", "POST", "/files", {"name": "big", "size": 50 * mb + 1})
    assert error["limit"] == 50 * mb
    # Ten of the largest are one message; the eleventh has to wait. Somebody else's room is his own.
    for _ in range(10):
        await ann.post("/files", {"name": "big", "size": 50 * mb})
    error = await ann.refused(409, "FILE_QUOTA", "POST", "/files", {"name": "one more", "size": 1})
    assert error["limit"] == 500 * mb and "used" not in error
    bob = await browser(await world.user("bob"))
    await bob.post("/files", {"name": "small", "size": 1})
    # What is announced and never comes takes no room after the link has ended.
    fake_clock.advance(minutes=16)
    await ann.post("/files", {"name": "again", "size": 50 * mb})
    monkeypatch.setattr(settings, "file_store_max_gb", 0.01)
    await bob.refused(507, "STORE_FULL", "POST", "/files", {"name": "x", "size": 11 * mb})
    monkeypatch.setattr(settings, "file_store_max_gb", 5)
    monkeypatch.setattr(settings, "file_user_uploads_per_hour", 2)
    await bob.post("/files", {"name": "x", "size": 1})
    assert (await bob.refused(429, "RATE_LIMITED", "POST", "/files", {"name": "x", "size": 1}))["retry_after"] > 0


async def test_taken_out_before_it_is_sent(
    browser: OpenBrowser, world: World, settings: Settings, ann: Browser, group: Group, fake_clock: FakeClock
) -> None:
    held = await attach(ann)
    for other in (await browser(await world.user("bob")), await browser(await world.user("boss", admin=True))):
        await other.refused(404, "FILE_NOT_FOUND", "DELETE", f"/files/{held}")
    await ann.delete(f"/files/{held}")
    assert stored(settings) == [] and await rows(world) == 0
    await ann.refused(404, "FILE_NOT_FOUND", "DELETE", f"/files/{held}")
    # Announced only: its link ends with it.
    upload = await ann.post("/files", {"name": "x", "size": 1})
    await ann.delete(f"/files/{upload['id']}")
    answer = await ann.http.put(upload["upload_url"], content=b"x")
    assert (answer.status_code, answer.json()["error"]["code"]) == (404, "LINK_INVALID")
    assert await world.do(lambda s: s.scalar(select(func.count()).select_from(OpLog).where(OpLog.action.like("file%")))) == 0

    # And one that is forgotten: the sweeper takes it when its hour is over, not a sent one.
    sent, left = await attach(ann, name="sent"), await attach(ann, name="left")
    await ann.post(f"/groups/{group.public_id}/files", {"file_ids": [sent]})
    fake_clock.advance(minutes=59)
    await files.sweep(world.db)
    assert await rows(world) == 2 and len(stored(settings)) == 2
    fake_clock.advance(minutes=2)
    await files.sweep(world.db)
    assert await rows(world) == 1
    await ann.refused(404, "FILE_NOT_FOUND", "DELETE", f"/files/{left}")


async def test_taken_out_while_it_is_sent(world: World, settings: Settings, ann: Browser, group: Group) -> None:
    """Whoever comes second waits: the message is there, and its file is deleted as one that was sent."""
    held = await attach(ann)
    path = f"/groups/{group.public_id}"
    async with world.db.transaction() as session:
        await lock_group(session, group.id)
        sending = asyncio.create_task(ann.post(f"{path}/files", {"file_ids": [held]}))
        await world.somebody_waits_for_a_lock()
        taking = asyncio.create_task(ann.call("DELETE", f"/files/{held}"))
        done, _ = await asyncio.wait([taking], timeout=0.5)
        assert not done
    assert (await sending)["items"][0]["file"]["id"] == held
    assert (await taking).status_code == 204 and stored(settings) == []
    assert (await ann.get(f"{path}/messages"))["items"][0]["file"]["state"] == "deleted"


async def test_what_still_arrives_is_counted_and_ends_with_its_file(
    world: World,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    ann: Browser,
    ann_user: User,
    group: Group,
    one: TestAgent,
    fake_clock: FakeClock,
) -> None:
    """A slow upload takes its room as long as it lasts. Taken out, with its account disabled, or an hour past its link it
    is ended: else one person could fill the disk with bytes that nothing counts."""
    monkeypatch.setattr(file_routes, "LOOK_AGAIN_SECONDS", 0)
    monkeypatch.setattr(settings, "file_user_quota_mb", 1)
    more: asyncio.Queue[bytes] = asyncio.Queue()

    async def body() -> AsyncIterator[bytes]:
        while data := await more.get():
            yield data

    async def begin(url: str) -> asyncio.Task[httpx2.Response]:
        more.put_nowait(b"x")
        putting = asyncio.create_task(ann.http.put(url, content=body()))
        while not stored(settings):  # noqa: ASYNC110 - the disk has no event
            await asyncio.sleep(0.01)
        return putting

    async def ended(putting: asyncio.Task[httpx2.Response]) -> None:
        more.put_nowait(b"x")
        answer = await asyncio.wait_for(putting, 5)
        assert (answer.status_code, answer.json()["error"]["code"]) == (404, "LINK_INVALID")
        assert stored(settings) == []

    async def announce(size: int = MB) -> Any:
        return await ann.post("/files", {"name": "film.mp4", "size": size})

    # Taken out while its bytes arrive.
    upload = await announce()
    putting = await begin(upload["upload_url"])
    await ann.delete(f"/files/{upload['id']}")
    await ended(putting)
    # Past the 15 minutes of its link it still counts, and for an hour more it may end well.
    upload = await announce()
    putting = await begin(upload["upload_url"])
    fake_clock.advance(minutes=14)
    more.put_nowait(b"x")
    while more.qsize():  # noqa: ASYNC110
        await asyncio.sleep(0.01)
    await eventually_counted(world, upload["id"], fake_clock)
    fake_clock.advance(minutes=2)
    await ann.refused(409, "FILE_QUOTA", "POST", "/files", {"name": "one more", "size": 1})
    fake_clock.advance(minutes=60)
    await ended(putting)
    fake_clock.advance(minutes=5)
    # An agent's in the same way.
    shared = await world.do(files.share, one.id, name="a.bin", size=MB, to="all", group_ref=group.public_id)
    putting = await begin(httpx2.URL(shared.upload_url).raw_path.decode())
    fake_clock.advance(minutes=76)
    await ended(putting)
    # With its account.
    upload = await announce()
    putting = await begin(upload["upload_url"])
    await world.do(users.decide, (await world.user("boss", admin=True)).id, ann_user.id, "disable")
    await ended(putting)


async def eventually_counted(world: World, fid: str, at: FakeClock) -> None:
    """The last look at this upload said that it goes on."""
    for _ in range(500):
        until = await world.do(lambda s: s.scalar(select(File.upload_until).where(File.public_id == fid)))
        if until > at.now() + timedelta(minutes=2):
            return
        await asyncio.sleep(0.01)
    raise AssertionError("nobody looked")


async def test_deleted_after_it_was_sent(
    browser: OpenBrowser, world: World, settings: Settings, ann: Browser, group: Group
) -> None:
    bob, boss = await browser(await world.user("bob")), await browser(await world.user("boss", admin=True))
    mine, other = await attach(ann, name="mine"), await attach(ann, name="other")
    await ann.post(f"/groups/{group.public_id}/files", {"file_ids": [mine, other]})
    await bob.refused(403, "FORBIDDEN", "DELETE", f"/files/{mine}")
    await ann.delete(f"/files/{mine}")
    await boss.delete(f"/files/{other}")
    assert stored(settings) == []
    shown = [m["file"] for m in (await bob.get(f"/groups/{group.public_id}/messages"))["items"][:2]]
    assert [(f["state"], f["deleted_by"]["email"]) for f in shown] == [
        ("deleted", "boss@example.com"),
        ("deleted", "ann@example.com"),
    ]
    # The answer came too late, somebody deleted one meanwhile: still what was sent.
    again = (await ann.post(f"/groups/{group.public_id}/files", {"file_ids": [mine, other]}))["items"]
    assert [m["file"]["state"] for m in again] == ["deleted", "deleted"]
    assert (await ann.get("/ops", action="file_deleted"))["items"][0]["user"]["email"] == "ann@example.com"


async def test_the_link_is_the_persons(
    world: World, settings: Settings, ann: Browser, ann_user: User, fake_clock: FakeClock
) -> None:
    async def put(url: str, data: bytes) -> tuple[int, str]:
        answer = await ann.http.put(url, content=data)
        return answer.status_code, answer.json()["error"]["code"]

    upload = await ann.post("/files", {"name": "x.txt", "size": 5})
    assert await put(upload["upload_url"], b"1234") == (400, "SIZE_MISMATCH")
    # An agent's key in a small file: nothing stays, the link neither used nor dead.
    keyed = await ann.post("/files", {"name": "note.txt", "size": 60})
    key = b"ak_abcdefgh" + b"x" * 43
    assert await put(keyed["upload_url"], key.ljust(60)) == (422, "SECRET_IN_MESSAGE")
    assert stored(settings) == []
    assert (await ann.http.put(upload["upload_url"], content=b"12345")).status_code == 201
    assert await put(upload["upload_url"], b"12345") == (404, "LINK_INVALID")
    assert len(stored(settings)) == 1
    # It ends after 15 minutes, and with the account.
    late, last = [await ann.post("/files", {"name": "y", "size": 1}) for _ in range(2)]
    boss = await world.user("boss", admin=True)
    await world.do(users.decide, boss.id, ann_user.id, "disable")
    assert await put(last["upload_url"], b"y") == (404, "LINK_INVALID")
    await world.do(users.decide, boss.id, ann_user.id, "enable")
    fake_clock.advance(minutes=15, seconds=1)
    assert await put(late["upload_url"], b"y") == (404, "LINK_INVALID")


async def test_who_may_attach(browser: OpenBrowser, world: World, ann: Browser, group: Group) -> None:
    body = {"name": "x", "size": 1}
    await (await browser(None)).refused(401, "AUTH_REQUIRED", "POST", "/files", body)
    del ann.http.headers["x-anser"]
    for path, wanted in (("/files", body), (f"/groups/{group.public_id}/files", {"file_ids": []})):
        await ann.refused(403, "CSRF", "POST", path, wanted)
    assert await rows(world) == 0
    ann.http.headers["x-anser"] = "1"
    for bad in ({"name": "x"}, {"size": 1}, {"name": "x", "size": "many"}, body | {"to": "all"}):
        await ann.refused(422, "INVALID_INPUT", "POST", "/files", bad)


@pytest.mark.parametrize(
    ("head", "kind"),
    [
        (PNG, "image/png"),
        (b"\xff\xd8\xff\xe0" + bytes(20), "image/jpeg"),
        (b"GIF89a" + bytes(20), "image/gif"),
        (b"RIFF\x10\0\0\0WEBPVP8 ", "image/webp"),
        (b"\0\0\0\x18ftypheic\0\0\0\0mif1heic", "image/heic"),
        (b"RIFF\x10\0\0\0WAVEfmt ", None),
        (b"<svg xmlns='http://www.w3.org/2000/svg'>", None),
        (b"<html>", None),
        (b"\x89P", None),
    ],
)
async def test_a_picture_is_known_by_its_bytes(
    browser: OpenBrowser, world: World, ann: Browser, group: Group, head: bytes, kind: str | None
) -> None:
    """Whatever its name says; of an agent's file, too."""
    fid = await attach(ann, head, "photo.png")
    await ann.refused(404, "FILE_NOT_FOUND", "GET", f"/files/{fid}/picture")
    [message] = (await ann.post(f"/groups/{group.public_id}/files", {"file_ids": [fid]}))["items"]
    assert message["file"]["picture"] == kind
    bob = await browser(await world.user("bob"))
    if kind is None:
        await bob.refused(404, "FILE_NOT_FOUND", "GET", f"/files/{fid}/picture")
        return
    await bob.refused(404, "FILE_NOT_FOUND", "GET", f"/files/{fid}/play")
    answer = await bob.call("GET", f"/files/{fid}/picture")
    # The page draws it: opened as an address it is a download like the other.
    assert answer.content == head and answer.headers["content-type"] == "application/octet-stream"
    assert (
        answer.headers["content-disposition"].startswith("attachment") and answer.headers["x-content-type-options"] == "nosniff"
    )
    assert "sandbox" in answer.headers["content-security-policy"] and answer.headers["cache-control"] == "no-store"
    # Looking is no download.
    assert (await bob.get("/ops", action="file_downloaded"))["items"] == []
    await ann.delete(f"/files/{fid}")
    await bob.refused(410, "FILE_EXPIRED", "GET", f"/files/{fid}/picture")
    assert "`/api/files/${enc(fid)}/picture`" in (contract.FRONTEND_API / "index.ts").read_text()


def held_back(answer: httpx2.Response) -> bool:
    """Nothing a browser would show as a page of this site, and nothing it keeps."""
    headers = answer.headers
    return (
        headers["content-disposition"].startswith("attachment")
        and headers["x-content-type-options"] == "nosniff"
        and headers["content-security-policy"] == "default-src 'none'; sandbox"
        and headers["cache-control"] == "no-store"
    )


async def test_a_video_plays_in_parts(
    browser: OpenBrowser, world: World, fake_clock: FakeClock, ann: Browser, ann_user: User, group: Group, one: TestAgent
) -> None:
    """What a player asks for, of an agent's file and a person's: the size first, then parts, each asked for with the session."""
    film = (MEDIA / "hevc.mp4").read_bytes()
    bob = await browser(await world.user("bob"))
    shared = await world.file(one, group, film, name="film.txt")
    held = await attach(ann, film, "film.mp4")
    play = f"/files/{held}/play"
    await ann.refused(404, "FILE_NOT_FOUND", "GET", play)
    [message] = (await ann.post(f"/groups/{group.public_id}/files", {"file_ids": [held]}))["items"]
    wanted = {"type": 'video/mp4; codecs="hvc1.1.6.L60.B0"', "seconds": 4}
    assert (message["file"]["play"], message["file"]["picture"]) == (wanted, None)
    listed = (await bob.get(f"/groups/{group.public_id}/messages"))["items"]
    assert [m["file"]["play"] for m in listed[:2]] == [wanted, wanted]

    async def part(who: Browser, asked: str | None, fid: str = held) -> httpx2.Response:
        return await who.http.get(f"/api/files/{fid}/play", headers={"range": asked} if asked else {})

    for fid in (held, shared.public_id):
        whole = await part(bob, None, fid)
        assert (whole.status_code, whole.content, whole.headers["accept-ranges"]) == (200, film, "bytes")
        # Without the codecs, which a browser takes from the bytes.
        assert whole.headers["content-type"] == "video/mp4" and held_back(whole)
    size = len(film)
    for asked, begin, end in (
        ("bytes=0-1", 0, 2),
        ("bytes=0-", 0, size),
        (f"bytes={size - 9}-", size - 9, size),
        ("bytes=-5", size - 5, size),
    ):
        answer = await part(bob, asked)
        assert (answer.status_code, answer.content) == (206, film[begin:end]), asked
        assert answer.headers["content-range"] == f"bytes {begin}-{end - 1}/{size}" and held_back(answer)
        assert (answer.headers["content-length"], answer.headers["content-type"]) == (str(end - begin), "video/mp4")
    assert (await part(bob, f"bytes={size}-")).status_code == 416

    # Watching is reading: not in the log. As a picture it is nothing, and the download stays one.
    assert (await bob.get("/ops", action="file_downloaded"))["items"] == []
    await bob.refused(404, "FILE_NOT_FOUND", "GET", f"/files/{held}/picture")
    saved = await bob.call("GET", f"/files/{held}")
    assert saved.headers["content-type"] == "application/octet-stream" and saved.content == film

    # Asked again with every part: the session, the account, the file's time, its deletion.
    nobody = await browser(None)
    await nobody.refused(401, "AUTH_REQUIRED", "GET", play)
    waiting = await browser(await world.user("eve", status=UserStatus.PENDING))
    await waiting.refused(403, "ACCOUNT_PENDING", "GET", play)
    await ann.delete(f"/files/{held}")
    gone = await part(bob, "bytes=100-")
    assert (gone.status_code, gone.json()["error"]["code"], gone.json()["error"]["status"]) == (410, "FILE_EXPIRED", "deleted")
    fake_clock.advance(hours=24)
    late = await browser(await world.user("dan"))
    answer = await part(late, "bytes=100-", shared.public_id)
    assert (answer.status_code, answer.json()["error"]["status"]) == (410, "expired")
    assert "`/api/files/${enc(fid)}/play`" in (contract.FRONTEND_API / "index.ts").read_text()


async def test_what_is_played_and_in_a_private_chat(
    browser: OpenBrowser, world: World, ann: Browser, group: Group, one: TestAgent
) -> None:
    """The short list of types this address ever answers with; everything else is there to save only."""
    wanted = {
        "h264.mp4": "video/mp4",
        "h264.mov": "video/quicktime",
        "vp8.webm": "video/webm",
        "h264.mkv": "video/x-matroska",
        "mpeg4.avi": "video/x-msvideo",
        "sound.mp3": "audio/mpeg",
        "sound.m4a": "audio/mp4",
        "sound.ogg": "audio/ogg",
        "sound.webm": "audio/webm",
        "sound.wav": "audio/wav",
        "sound.flac": "audio/flac",
    }
    chat = f"/agents/{one.public_id}/direct/files"
    boss = await browser(await world.user("boss", admin=True))
    for name, kind in wanted.items():
        fid = await attach(ann, (MEDIA / name).read_bytes(), "x")
        [message] = (await ann.post(chat, {"file_ids": [fid]}))["items"]
        assert message["file"]["play"]["type"].partition(";")[0] == kind
        answer = await ann.call("GET", f"/files/{fid}/play")
        assert answer.headers["content-type"] == kind and held_back(answer), name
        # Between the two alone: an administrator does not find it either.
        await boss.refused(404, "FILE_NOT_FOUND", "GET", f"/files/{fid}/play")
    others = {
        "film.mp4": b"only a text",
        "photo.png": b"<!doctype html><script>alert(1)</script>",
        "drawing.svg": b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
        "sound.mp3": b"%PDF-1.7\n",
        "real.png": PNG,
    }
    for name, data in others.items():
        fid = await attach(ann, data, name)
        [message] = (await ann.post(f"/groups/{group.public_id}/files", {"file_ids": [fid]}))["items"]
        assert message["file"]["play"] is None, name
        await ann.refused(404, "FILE_NOT_FOUND", "GET", f"/files/{fid}/play")
    for unknown in ("f-22222222", "nonsense"):
        await ann.refused(404, "FILE_NOT_FOUND", "GET", f"/files/{unknown}/play")


async def test_players_that_pause(world: World, ann: Browser, ann_user: User, group: Group, one: TestAgent) -> None:
    """A paused player leaves its answer unread. More of them than the database has connections keep nobody else waiting, and
    what is on its way when the file goes is played to its end."""
    film = (MEDIA / "hevc.mp4").read_bytes() + struct.pack(">I4s", 8 * MB, b"free") + bytes(8 * MB - 8)
    file = await world.file(one, group, film, name="film.mp4")
    play = f"/api/files/{file.public_id}/play"
    server = Server()
    await server.start()
    try:
        headers = {"cookie": f"anser_session={ann.http.cookies['anser_session']}", "x-anser": "1"}
        everybody = httpx2.Limits(max_connections=None)
        async with (
            httpx2.AsyncClient(base_url=server.url, headers=headers, timeout=20, limits=everybody) as http,
            contextlib.AsyncExitStack() as players,
        ):
            paused = []
            for _ in range(40):
                answer = await players.enter_async_context(http.stream("GET", play, headers={"range": "bytes=0-"}))
                assert answer.status_code == 206
                bytes_of = answer.aiter_raw()
                paused.append((bytes_of, await anext(bytes_of)))
            async with asyncio.timeout(5):
                assert (await http.get("/api/me")).status_code == 200
                assert (await http.delete(f"/api/files/{file.public_id}")).status_code == 204
            bytes_of, begun = paused[-1]
            assert begun + b"".join([chunk async for chunk in bytes_of]) == film
            assert (await http.get(play, headers={"range": "bytes=9-"})).status_code == 410
    finally:
        await server.stop()


async def test_one_call_twice_at_once(world: World, ann_user: User, group: Group, one: TestAgent) -> None:
    fid = await world.hold(ann_user)

    async def send() -> list[str]:
        async with world.db.transaction() as session:
            sent = await attachments.send_to_group(session, ann_user, group.public_id, [fid], "once")
            return [str(message.id) for message in sent]

    first, second = await asyncio.gather(send(), send())
    assert first == second and len((await world.take(one)).items) == 1
    async with refused(Code.FILE_NOT_FOUND):
        await world.do(attachments.send_to_agent, ann_user, one.public_id, [fid], "once")
