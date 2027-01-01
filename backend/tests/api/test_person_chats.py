"""`/api/people/{uid}/...`, the chats of two people in `/api/chats`, and the news that a person has seen."""

from uuid import uuid4

import pytest

from app.models import User, UserStatus
from app.services import users
from tests.api.conftest import OpenBrowser
from tests.support import World


@pytest.fixture
async def ann(world: World) -> User:
    return await world.user("ann", signed_in=True)


@pytest.fixture
async def bob(world: World) -> User:
    return await world.user("bob", signed_in=True)


async def test_a_chat_from_both_ends(browser: OpenBrowser, world: World, ann: User, bob: User) -> None:
    hers, his = await browser(ann), await browser(bob)
    of_bob, of_ann = f"/people/{bob.id}", f"/people/{ann.id}"
    assert await hers.get(f"{of_bob}/direct") == {"items": [], "next": None, "later": None}
    assert (await hers.get("/chats"))["people"] == []
    asked = await hers.post(f"{of_bob}/direct", {"text": "Lunch?"})
    assert (asked["group"], asked["sender"]["name"], asked["to"]["id"], asked["mine"]) == (None, "Ann", str(bob.id), True)
    # No agent is to receive it: nothing says "waiting" or "delivered" below it.
    assert asked["receipt"] is None and not asked["sender"].get("is_lead")
    answer = await his.post(f"{of_ann}/direct", {"text": "At noon.", "reply_to": asked["id"]})
    assert answer["reply_to"]["id"] == asked["id"]

    [chat] = (await hers.get("/chats"))["people"]
    assert (chat["person"]["name"], chat["disabled"], chat["unread"], chat["last_message"]["id"]) == (
        "Bob",
        False,
        1,
        answer["id"],
    )
    assert await hers.get(of_bob) == {"person": chat["person"], "disabled": False, "read_up_to": None}
    await hers.post(f"{of_bob}/direct/read", {"message_id": answer["id"]})
    assert (await his.get(of_ann))["read_up_to"] == answer["id"]
    assert [one["unread"] for one in (await hers.get("/chats"))["people"]] == [0]

    page = await his.get(f"{of_ann}/direct", around=asked["id"])
    assert sorted((m["text"], m["mine"]) for m in page["items"]) == [("At noon.", True), ("Lunch?", False)]
    found = (await his.get("/search", q="lunch"))["items"]
    assert [(m["id"], m["group"], m["sender"]["id"], m["to"]["id"]) for m in found] == [
        (asked["id"], None, str(ann.id), str(bob.id))
    ]


async def test_who_is_not_there(browser: OpenBrowser, world: World, ann: User) -> None:
    page = await browser(ann)
    never = await world.user("never")
    for uid in (never.id, ann.id, uuid4()):
        for method, path, body in (
            ("GET", "", None),
            ("GET", "/direct", None),
            ("POST", "/direct", {"text": "hello"}),
            ("POST", "/direct/files", {"file_ids": ["f-22222222"], "text": ""}),
            ("POST", "/direct/read", {"message_id": str(uuid4())}),
        ):
            await page.refused(404, "USER_NOT_FOUND", method, f"/people/{uid}{path}", body)
    await page.refused(422, "INVALID_INPUT", "GET", "/people/ann")
    await (await browser(None)).refused(401, "AUTH_REQUIRED", "GET", f"/people/{never.id}")


async def test_who_of_a_group_can_be_written_to(browser: OpenBrowser, world: World, ann: User, bob: User) -> None:
    group = await world.group(ann, "Plans", bob, await world.user("never"), private=True)
    for reader, other in ((ann, "Bob"), (bob, "Ann")):
        found = await (await browser(reader)).get(f"/groups/{group.public_id}")
        assert {one["name"]: one["writable"] for one in found["people"]} == {
            name: name == other for name in ("Ann", "Bob", "Never")
        }
        assert found["owner_writable"] == (reader is bob)
    # Of a public group everybody reads whether its owner can be written to, and only the owner who else can.
    opened = await world.group(ann, "Open", bob)
    for reader, writable in ((ann, False), (bob, True)):
        found = await (await browser(reader)).get(f"/groups/{opened.public_id}")
        assert (found["owner_writable"], found["people"] is None) == (writable, reader is bob)


async def test_a_disabled_account_can_be_read(browser: OpenBrowser, world: World, ann: User, bob: User) -> None:
    boss = await world.user("boss", admin=True)
    page = await browser(ann)
    await page.post(f"/people/{bob.id}/direct", {"text": "Lunch?"})
    await world.do(users.decide, boss.id, bob.id, "disable")
    await page.refused(403, "PERSON_DISABLED", "POST", f"/people/{bob.id}/direct", {"text": "Hello?"})
    assert [one["disabled"] for one in (await page.get("/chats"))["people"]] == [True]
    assert (await page.get(f"/people/{bob.id}"))["disabled"] and len((await page.get(f"/people/{bob.id}/direct"))["items"]) == 1


async def test_files_of_a_chat(browser: OpenBrowser, world: World, ann: User, bob: User) -> None:
    hers, his = await browser(ann), await browser(bob)
    held = await world.hold(ann, b"the plan", "plan.txt")
    [sent] = (await hers.post(f"/people/{bob.id}/direct/files", {"file_ids": [held], "text": "Here."}))["items"]
    assert (sent["text"], sent["file"]["id"], sent["file"]["can_delete"]) == ("Here.", held, True)
    [seen] = (await his.get(f"/people/{ann.id}/direct"))["items"]
    assert not seen["file"]["can_delete"]
    assert (await his.call("GET", f"/files/{held}")).content == b"the plan"
    await his.refused(403, "FORBIDDEN", "DELETE", f"/files/{held}")
    # The log: a file of a private chat goes by its id alone.
    for page in (hers, his):
        rows = [row for row in (await page.get("/ops"))["items"] if row["action"] == "file_downloaded"]
        assert len(rows) == 1 and "plan.txt" not in str(rows)
    await hers.delete(f"/files/{held}")
    [seen] = (await his.get(f"/people/{ann.id}/direct"))["items"]
    assert seen["file"]["state"] == "deleted"


async def test_which_news_are_seen(browser: OpenBrowser, world: World, ann: User) -> None:
    page = await browser(ann)
    assert (await page.get("/me"))["news_seen"] is None
    for version, seen in (("1.3.0", "1.3.0"), ("1.2.2", "1.3.0"), ("1.10.0", "1.10.0")):
        await page.put("/me/news", {"version": version})
        assert (await page.get("/me"))["news_seen"] == seen
    await page.refused(422, "INVALID_INPUT", "PUT", "/me/news", {"version": "soon"})
    waiting = await browser(await world.user("pat", status=UserStatus.PENDING))
    await waiting.refused(403, "ACCOUNT_PENDING", "PUT", "/me/news", {"version": "1.3.0"})
