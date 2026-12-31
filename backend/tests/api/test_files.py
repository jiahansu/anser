"""Section 13 on the web page: a file message, its download by a user, early deletion. Attaching one: test_attachments.py."""

import hashlib

import pytest
from fastapi import FastAPI
from sqlalchemy import select

from app import storage
from app.models import OpLog
from app.services import files
from app.settings import Settings
from tests.api import contract
from tests.api.conftest import OpenBrowser
from tests.api.test_events import Open, opened
from tests.support import FakeClock, World


def stored(settings: Settings) -> list[str]:
    return sorted(entry.name for entry in settings.file_dir.iterdir())


async def test_a_file_message_and_its_download(browser: OpenBrowser, world: World, settings: Settings) -> None:
    ann_user, bob_user = await world.user("ann"), await world.user("bob")
    ann, bob = await browser(ann_user), await browser(bob_user)
    group = await world.group(ann_user)
    agent = await world.agent(ann_user, group, name="sender")
    await world.agent(bob_user, group, name="receiver")
    data = b"<html>not a page</html>" * 50
    file = await world.file(agent, group, data, name="結果 final.html", note="The result.")

    # In every list that shows the message: what it is, how large, from whom, until when.
    for found in (
        (await bob.get(f"/groups/{group.public_id}/messages"))["items"][0],
        (await bob.get(f"/agents/{agent.public_id}/messages"))["items"][0],
        (await bob.get("/search", q="result"))["items"][0],
        (await bob.get("/chats"))["groups"][0]["last_message"],
    ):
        assert (found["kind"], found["audience"], found["text"], found["to"]) == ("file", "group", "The result.", None)
        assert found["sender"]["id"] == agent.public_id and found["sender"]["owner"]["email"] == "ann@example.com"
        assert found["receipt"] == {"acked": 0, "offered": 0, "unconfirmed": 0, "pending": 1}
        assert found["file"] == {
            "id": file.public_id,
            "name": "結果 final.html",
            "picture": None,
            "play": None,
            "size": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
            "state": "ready",
            "expires_at": found["file"]["expires_at"],
            "deleted_at": None,
            "deleted_by": None,
            "can_delete": False,
        }
    # The sending agent's user may delete it, and an admin; nobody else. Other messages carry no file.
    assert (await ann.get(f"/groups/{group.public_id}/messages"))["items"][0]["file"]["can_delete"] is True
    assert all(m["file"] is None for m in (await bob.get(f"/groups/{group.public_id}/messages"))["items"][1:])

    # Every user who sees the group downloads it: as a file to save, never as a page.
    answer = await bob.call("GET", f"/files/{file.public_id}")
    assert answer.status_code == 200 and answer.content == data
    headers = answer.headers
    assert headers["content-type"] == "application/octet-stream" and headers["content-length"] == str(len(data))
    assert headers["content-disposition"].startswith("attachment; filename*=utf-8''") and headers["cache-control"] == "no-store"
    assert headers["x-content-type-options"] == "nosniff" and "sandbox" in headers["content-security-policy"]
    # It is in the log with the person, not with an agent.
    [row] = list(await world.do(lambda s: s.scalars(select(OpLog).where(OpLog.action == "file_downloaded"))))
    assert (row.actor_user_id, row.agent_id, row.detail) == (
        bob_user.id,
        agent.id,
        {"file_id": file.public_id, "file_name": "結果 final.html", "via": "web"},
    )
    shown = (await ann.get("/ops", action="file_downloaded"))["items"][0]
    assert (shown["actor"]["email"], shown["agent"]["id"], shown["group"]["id"]) == (
        "bob@example.com",
        agent.public_id,
        group.public_id,
    )
    assert (await ann.get("/ops", action="file_shared"))["items"][0]["actor"]["id"] == agent.public_id

    # Found by its name, and by its kind.
    assert [m["id"] for m in (await ann.get("/search", q="FINAL.html"))["items"]] == [found["id"]]
    assert [m["file"]["id"] for m in (await ann.get("/search", kind="file"))["items"]] == [file.public_id]
    assert (await ann.get("/search", q="no such file"))["items"] == []

    # The page opens it as a link of exactly this form (index.ts), since a fetch could not save 50 MB.
    assert "`/api/files/${enc(fid)}`" in (contract.FRONTEND_API / "index.ts").read_text()
    for unknown in ("f-22222222", "nonsense", file.public_id.upper()):
        await bob.refused(404, "FILE_NOT_FOUND", "GET", f"/files/{unknown}")
    # It has no preview, and bytes are no business of `/api`: they go to an upload link.
    await bob.refused(404, "FILE_NOT_FOUND", "GET", f"/files/{file.public_id}/picture")
    for method in ("POST", "PUT", "PATCH"):
        assert (await ann.call(method, f"/files/{file.public_id}", {})).status_code == 404
    for method in ("PUT", "PATCH"):
        assert (await ann.call(method, "/files", {})).status_code == 404


async def test_a_file_in_a_private_chat_is_for_its_user(browser: OpenBrowser, world: World) -> None:
    ann_user, bob_user, boss_user = await world.user("ann"), await world.user("bob"), await world.user("boss", admin=True)
    ann, bob, boss = await browser(ann_user), await browser(bob_user), await browser(boss_user)
    agent = await world.agent(ann_user, await world.group(ann_user), name="mine")
    file = await world.file(agent, None, b"for ann only", to="user", name="private.txt")
    [message] = (await ann.get(f"/agents/{agent.public_id}/direct"))["items"]
    assert (message["kind"], message["group"], message["file"]["name"]) == ("file", None, "private.txt")
    assert message["to"]["email"] == "ann@example.com" and message["file"]["can_delete"] is True
    assert (await ann.call("GET", f"/files/{file.public_id}")).content == b"for ann only"
    # Not for another user, and not for an admin: only the chat's user sees that chat.
    for other in (bob, boss):
        await other.refused(404, "FILE_NOT_FOUND", "GET", f"/files/{file.public_id}")
    assert (await ann.get("/chats"))["directs"][0]["last_message"]["file"]["id"] == file.public_id
    # Who is not let into the hub gets no file.
    visitor = await browser(None)
    assert (await visitor.call("GET", f"/files/{file.public_id}")).status_code == 401


async def test_deleted_early_on_the_page(browser: OpenBrowser, world: World, settings: Settings) -> None:
    ann_user, bob_user, boss_user = await world.user("ann"), await world.user("bob"), await world.user("boss", admin=True)
    ann, bob, boss = await browser(ann_user), await browser(bob_user), await browser(boss_user)
    group = await world.group(ann_user)
    agent = await world.agent(ann_user, group, name="sender")
    one = await world.file(agent, group, b"one", name="one.txt")
    two = await world.file(agent, group, b"two", name="two.txt")
    assert len(stored(settings)) == 2

    # The sending agent's user and admins see that they may; somebody else may not.
    def may(listed: dict) -> list[bool]:
        return [m["file"]["can_delete"] for m in listed["items"] if m["file"]]

    assert may(await ann.get(f"/groups/{group.public_id}/messages")) == [True, True]
    assert may(await boss.get(f"/groups/{group.public_id}/messages")) == [True, True]
    assert may(await bob.get(f"/groups/{group.public_id}/messages")) == [False, False]
    await bob.refused(403, "FORBIDDEN", "DELETE", f"/files/{one.public_id}")
    await bob.refused(404, "FILE_NOT_FOUND", "DELETE", "/files/f-22222222")
    assert len(stored(settings)) == 2

    # The bytes go at once, the message stays and says who did it.
    await ann.delete(f"/files/{one.public_id}")
    assert stored(settings) == [two.stored_as]
    newest, older = (await bob.get(f"/groups/{group.public_id}/messages"))["items"][:2]
    assert (newest["file"]["state"], newest["file"]["deleted_at"], newest["file"]["deleted_by"]) == ("ready", None, None)
    gone = older["file"]
    assert (gone["state"], gone["can_delete"], gone["name"], gone["size"]) == ("deleted", False, "one.txt", 3)
    assert gone["deleted_at"] and gone["deleted_by"] == {
        "id": str(ann_user.id),
        "name": "Ann",
        "email": "ann@example.com",
        "picture": None,
    }
    error = await bob.refused(410, "FILE_EXPIRED", "GET", f"/files/{one.public_id}")
    assert error.keys() == {"code", "message", "status"} and error["status"] == "deleted"
    await ann.refused(410, "FILE_EXPIRED", "DELETE", f"/files/{one.public_id}")
    # An admin deletes anybody's.
    await boss.delete(f"/files/{two.public_id}")
    assert stored(settings) == []
    assert [o["actor"]["email"] for o in (await ann.get("/ops", action="file_deleted"))["items"]] == [
        "boss@example.com",
        "ann@example.com",
    ]
    detail = (await ann.get("/ops", action="file_deleted"))["items"][0]["detail"]
    assert detail == {"file_id": two.public_id, "file_name": "two.txt"}


async def test_deleted_also_when_the_disk_refuses(
    browser: OpenBrowser, world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Deleted is what the user asked for: nobody gets the file any more, and the sweeper takes the bytes later."""
    user = await world.user()
    ann = await browser(user)
    group = await world.group(user)
    agent = await world.agent(user, group, name="sender")
    file = await world.file(agent, group, b"x")

    def refuse(self: storage.FileStore, name: str) -> None:
        raise PermissionError(13, "Permission denied")

    with monkeypatch.context() as patch:
        patch.setattr(storage.FileStore, "remove", refuse)
        await ann.delete(f"/files/{file.public_id}")
    assert stored(settings) == [file.stored_as]
    await ann.refused(410, "FILE_EXPIRED", "GET", f"/files/{file.public_id}")
    await files.sweep(world.db)
    assert stored(settings) == []


async def test_a_file_past_its_time_on_the_page(
    browser: OpenBrowser, world: World, settings: Settings, fake_clock: FakeClock
) -> None:
    user = await world.user()
    ann = await browser(user)
    group = await world.group(user)
    agent = await world.agent(user, group, name="sender")
    file = await world.file(agent, group, b"soon gone", ttl_hours=1)
    fake_clock.advance(minutes=61)
    # Its time is up: the page shows it as expired and gets nothing, swept or not.
    for swept in (False, True):
        if swept:
            await files.sweep(world.db)
            assert stored(settings) == []
        [message] = [m for m in (await ann.get(f"/groups/{group.public_id}/messages"))["items"] if m["file"]]
        assert (message["file"]["state"], message["file"]["can_delete"], message["file"]["deleted_at"]) == (
            "expired",
            False,
            None,
        )
        error = await ann.refused(410, "FILE_EXPIRED", "GET", f"/files/{file.public_id}")
        assert error.keys() == {"code", "message", "status"} and error["status"] == "expired"
        await ann.refused(410, "FILE_EXPIRED", "DELETE", f"/files/{file.public_id}")


async def test_the_page_hears_when_a_file_changes(live_app: FastAPI, sessions: Open, world: World, fake_clock: FakeClock) -> None:
    """The message looks different then: a hint with its id, as for a new one."""
    user = await world.user()
    ann = await sessions(live_app, user)
    group = await world.group(user)
    agent = await world.agent(user, group, name="sender")
    async with ann.events() as stream:
        await opened(stream)
        short = await world.file(agent, group, b"one", ttl_hours=1)
        kind, hint = await stream.hint()  # type: ignore[misc]
        assert (kind, hint["group_id"]) == ("message", group.public_id)
        message_id = hint["id"]
        long = await world.file(agent, group, b"two")
        other = (await stream.hint())[1]["id"]  # type: ignore[index]
        await ann.delete(f"/files/{long.public_id}")
        assert await stream.hint() == ("message", {"id": other, "group_id": group.public_id})
        fake_clock.advance(minutes=61)
        await files.sweep(world.db)
        assert await stream.hint() == ("message", {"id": message_id, "group_id": group.public_id})
        assert await stream.quiet()
    assert short.public_id != long.public_id
