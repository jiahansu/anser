"""Groups, their messages and members, unread counts, public agents in groups, questions."""

from uuid import uuid4

import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import DomainError
from app.models import Group, MessageKind
from app.services import checks, members, messages, questions, users
from app.settings import Settings
from tests.api.conftest import OpenBrowser
from tests.support import FakeClock, World, has_no_han, page_event


async def test_a_group_from_start_to_end(browser: OpenBrowser, world: World) -> None:
    ann_user, bob_user = await world.user("ann"), await world.user("bob")
    ann, bob = await browser(ann_user), await browser(bob_user)
    created = await ann.post("/groups", {"name": " Alpha "})
    gid = created["id"]
    empty = {"paused": False, "member_count": 0, "online_count": 0, "lead": None, "last_message": None, "unread": 0}
    assert {k: created[k] for k in empty} == empty and created["name"] == "Alpha"
    assert (created["paused_at"], created["paused_by"], created["pause_reason"]) == (None, None, None)
    assert (created["lead_offline"], created["deleted"]) == (False, False)
    assert (await ann.call("POST", "/groups", {"name": "Alpha"})).status_code == 201
    # Her own, and nobody else's before she says so.
    assert (created["public"], created["owner"]["email"]) == (False, "ann@example.com")
    assert (await bob.get("/groups"))["items"] == []
    await ann.patch(f"/groups/{gid}", {"public": True})
    assert [(g["id"], g["public"]) for g in (await bob.get("/groups"))["items"]] == [(gid, True)]

    group = await world.named(gid)
    lead = await world.agent(ann_user, group, name="chief", brand="codex")
    other = await world.agent(bob_user, group, name="other")
    # Anybody may change a public group. A change answers nothing; the page reads the group again.
    answer = await bob.call("PATCH", f"/groups/{gid}", {"name": "Beta", "lead_agent_id": lead.public_id, "paused": True})
    assert (answer.status_code, answer.content) == (204, b"")
    await world.go_offline(other)

    detail = await ann.get(f"/groups/{gid}")
    assert (detail["name"], detail["paused"], detail["pause_reason"]) == ("Beta", True, "user")
    assert detail["paused_by"] == {"id": str(bob_user.id), "name": "Bob", "email": "bob@example.com"} and detail["paused_at"]
    assert detail["lead"] == {"id": lead.public_id, "name": "chief", "brand": "codex"} and not detail["lead_offline"]
    assert (detail["member_count"], detail["online_count"]) == (2, 1)
    first, second = detail["members"]
    assert (first["id"], first["is_lead"], first["presence"]) == (lead.public_id, True, "idle")
    assert (second["id"], second["is_lead"], second["presence"]) == (other.public_id, False, "offline")
    assert first["owner"] == {"id": str(ann_user.id), "name": "Ann", "email": "ann@example.com"}
    assert first["groups"] == [{"id": gid, "name": "Beta", "called": "chief"}] and first["joined_at"]
    # Clearing the lead is null; leaving it out changes nothing.
    await ann.patch(f"/groups/{gid}", {"paused": False})
    resumed = await ann.get(f"/groups/{gid}")
    assert resumed["lead"] and (resumed["paused"], resumed["paused_at"], resumed["paused_by"]) == (False, None, None)
    await ann.patch(f"/groups/{gid}", {"lead_agent_id": None})
    assert (await ann.get(f"/groups/{gid}"))["lead"] is None

    await ann.refused(409, "GROUP_NOT_EMPTY", "DELETE", f"/groups/{gid}")
    await ann.post(f"/groups/{gid}/members/{other.public_id}/kick")
    await ann.refused(409, "NOT_A_MEMBER", "POST", f"/groups/{gid}/members/{other.public_id}/kick")
    await world.do(members.leave, lead.id, gid)
    # But not delete it.
    await bob.refused(403, "FORBIDDEN", "DELETE", f"/groups/{gid}")
    await ann.delete(f"/groups/{gid}")
    assert len((await ann.get("/groups"))["items"]) == 1


async def test_the_announcement_is_written_replaced_and_removed(browser: OpenBrowser, world: World) -> None:
    user, other = await world.user(), await world.user("bob")
    ann, bob = await browser(user), await browser(other)
    group = await world.group(user)
    gid = group.public_id
    where = f"/groups/{gid}/announcement"
    agent = await world.agent(user, group)
    assert (await ann.get(f"/groups/{gid}"))["announcement"] is None

    await ann.put(where, {"text": "  Release 2.\r\nDocs: docs/  ", "replaces": None})
    first = (await bob.get(f"/groups/{gid}"))["announcement"]
    assert (first["kind"], first["text"], first["sender"]["name"], first["receipt"], first["mine"]) == (
        "announcement",
        "Release 2.\nDocs: docs/",
        "Ann",
        None,
        False,
    )
    # Any active user, also while the group is paused.
    await ann.patch(f"/groups/{gid}", {"paused": True})
    await bob.put(where, {"text": "Release 3.", "replaces": first["id"]})
    second = (await ann.get(f"/groups/{gid}"))["announcement"]
    assert (second["text"], second["sender"]["name"]) == ("Release 3.", "Bob")
    # Ann had the dialog open all the time.
    for stale in (first["id"], None):
        await ann.refused(409, "ANNOUNCEMENT_CHANGED", "PUT", where, {"text": "Release 2, corrected.", "replaces": stale})
    await bob.put(where, {"text": "Release 3.", "replaces": first["id"]})  # Bob's own call again, its answer was lost.
    assert (await ann.get(f"/groups/{gid}"))["announcement"]["id"] == second["id"]
    # In her own name Ann has to see it first; then the same words are a new version.
    await ann.refused(409, "ANNOUNCEMENT_CHANGED", "PUT", where, {"text": "Release 3.", "replaces": first["id"]})
    await ann.put(where, {"text": "Release 3.", "replaces": second["id"]})
    third = (await bob.get(f"/groups/{gid}"))["announcement"]
    assert (third["text"], third["sender"]["name"]) == ("Release 3.", "Ann")

    await ann.put(where, {"text": "", "replaces": third["id"]})
    assert (await ann.get(f"/groups/{gid}"))["announcement"] is None
    versions = (await ann.get("/search", group=gid, kind="announcement"))["items"]
    assert [(one["text"], one["sender"]["name"]) for one in versions] == [
        ("", "Ann"),
        ("Release 3.", "Ann"),
        ("Release 3.", "Bob"),
        ("Release 2.\nDocs: docs/", "Ann"),
    ]
    logged = (await ann.get("/ops", group=gid))["items"]
    assert [op["action"] for op in logged if op["action"].startswith("announcement")] == [
        "announcement_removed",
        "announcement_changed",
        "announcement_changed",
        "announcement_changed",
    ]
    assert "Release" not in str(logged)
    assert agent.public_id  # A member all along: what it gets is in tests/core/test_announcements.py.


async def test_what_an_announcement_may_not_be(browser: OpenBrowser, world: World) -> None:
    user = await world.user()
    ann = await browser(user)
    gid = (await world.group(user)).public_id
    where = f"/groups/{gid}/announcement"
    long = await ann.refused(422, "TOO_LONG", "PUT", where, {"text": "\u5b57" * 501, "replaces": None})
    assert (long["limit"], long["field"]) == (1500, "text")
    await ann.put(where, {"text": "\u5b57" * 500, "replaces": None})
    await ann.refused(422, "SECRET_IN_MESSAGE", "PUT", where, {"text": "use ak_" + "a" * 32, "replaces": None})
    await ann.refused(404, "GROUP_NOT_FOUND", "PUT", "/groups/g-222222222222/announcement", {"text": "x", "replaces": None})
    await ann.refused(422, "INVALID_INPUT", "PUT", where, {"text": "x", "replaces": "newest"})
    await ann.delete(f"/groups/{gid}")
    await ann.refused(404, "GROUP_NOT_FOUND", "PUT", where, {"text": "x", "replaces": None})
    assert (await ann.get(f"/groups/{gid}"))["announcement"]["text"] == "\u5b57" * 500


async def test_a_group_wears_what_people_give_it(browser: OpenBrowser, world: World) -> None:
    ann_user = await world.user("ann")
    ann, bob = await browser(ann_user), await browser(await world.user("bob"))

    def look(group: dict[str, object]) -> tuple[object, object]:
        return group["icon"], group["color"]

    plain = await ann.post("/groups", {"name": "Plain"})
    made = await ann.post("/groups", {"name": "Made", "icon": "rocket", "color": "graphite"})
    gid = made["id"]
    assert (look(plain), look(made)) == ((None, "slate"), ("rocket", "graphite"))
    await ann.patch(f"/groups/{gid}", {"public": True})
    group = await world.named(gid)
    agent = await world.agent(ann_user, group)

    async def change(body: dict[str, object], expected: tuple[object, object]) -> None:
        answer = await bob.call("PATCH", f"/groups/{gid}", body)
        assert (answer.status_code, answer.content) == (204, b"")
        assert look(await ann.get(f"/groups/{gid}")) == expected
        assert expected in [look(g) for g in (await ann.get("/groups"))["items"]]
        assert expected in [look(g) for g in (await ann.get("/chats"))["groups"]]

    # Anybody may, one of the two or both, also while it is paused; null: the letters again.
    await change({"icon": "moon"}, ("moon", "graphite"))
    await change({"color": "white"}, ("moon", "white"))
    await change({"icon": None, "paused": True}, (None, "white"))
    await change({"icon": "bug", "color": "navy"}, ("bug", "navy"))
    # Nothing new, nothing sent, or no color: nothing happens.
    for same in ({"icon": "bug"}, {"icon": "bug", "color": "navy"}, {"color": None}, {}):
        await change(same, ("bug", "navy"))
    rows = (await ann.get("/ops", action="group_icon_changed"))["items"]
    assert len(rows) == 4 and {(r["actor"]["name"], r["group"]["id"]) for r in rows} == {("Bob", gid)}
    assert (await ann.get("/ops", action="group_created"))["items"][0]["group"]["id"] == gid
    # Agents see nothing of it, and nobody is told.
    assert [m["event"]["type"] for m in (await ann.get(f"/groups/{gid}/messages"))["items"] if m["event"]] == [
        "paused",
        "joined",
        "group_made_public",
    ]

    for field, wrong in (("icon", "whale"), ("icon", ""), ("icon", "Rocket"), ("color", "pink"), ("color", "#ff0000")):
        for method, path in (("POST", "/groups"), ("PATCH", f"/groups/{gid}")):
            error = await ann.refused(422, "INVALID_INPUT", method, path, {"name": "Other", field: wrong})
            assert error["field"] == field
    assert (await ann.get(f"/groups/{gid}"))["name"] == "Made" and len((await ann.get("/groups"))["items"]) == 2

    # What a later version stored is given as it is, not refused: this version reads such a database after a roll-back.
    async def wear(session: AsyncSession) -> None:
        await session.execute(update(Group).where(Group.public_id == gid).values(icon="whale", color="ultraviolet"))

    await world.do(wear)
    await change({"name": "Still"}, ("whale", "ultraviolet"))

    await world.do(members.leave, agent.id, gid)
    await ann.delete(f"/groups/{gid}")
    assert look(await ann.get(f"/groups/{gid}")) == ("whale", "ultraviolet")
    await ann.refused(404, "GROUP_NOT_FOUND", "PATCH", f"/groups/{gid}", {"icon": "moon"})


async def test_a_deleted_group_can_still_be_read(browser: OpenBrowser, world: World) -> None:
    """The dialog says that the record is kept: a search hit must open."""
    user = await world.user()
    ann = await browser(user)
    group = await world.group(user)
    gid = group.public_id
    agent = await world.agent(user, group)
    await world.send(agent, group, "the last word")
    await ann.post(f"/groups/{gid}/messages", {"text": "kept for the record"})
    await world.do(members.leave, agent.id, gid)
    await ann.delete(f"/groups/{gid}")

    assert (await ann.get("/groups"))["items"] == [] and (await ann.get("/chats"))["groups"] == []
    detail = await ann.get(f"/groups/{gid}")
    assert (detail["deleted"], detail["members"], detail["member_count"], detail["lead"]) == (True, [], 0, None)
    assert detail["last_message"]["kind"] == "system" and detail["unread"] == 0
    (hit,) = (await ann.get("/search", q="for the record"))["items"]
    window = await ann.get(f"/groups/{gid}/messages", around=hit["id"])
    assert "kept for the record" in [m["text"] for m in window["items"]] and hit["group"] == {"id": gid, "name": "Alpha"}
    await ann.post(f"/groups/{gid}/read", {"message_id": hit["id"]})
    # Reading only.
    await ann.refused(404, "GROUP_NOT_FOUND", "POST", f"/groups/{gid}/messages", {"text": "too late"})
    await ann.refused(404, "GROUP_NOT_FOUND", "PATCH", f"/groups/{gid}", {"name": "Back"})
    await ann.refused(404, "GROUP_NOT_FOUND", "PATCH", f"/groups/{gid}", {"paused": True})
    await ann.refused(404, "GROUP_NOT_FOUND", "DELETE", f"/groups/{gid}")
    await ann.refused(404, "GROUP_NOT_FOUND", "POST", f"/groups/{gid}/dismiss-warning")
    await ann.refused(404, "GROUP_NOT_FOUND", "GET", "/groups/g-222222222222")
    await ann.refused(404, "GROUP_NOT_FOUND", "GET", "/groups/g-222222222222/messages")


async def test_a_member_is_called_as_in_the_group(browser: OpenBrowser, world: World) -> None:
    user = await world.user()
    ann = await browser(user)
    one, two = await world.group(user, "One"), await world.group(user, "Two")
    await world.agent(user, two, name="worker")
    agent = await world.agent(user, one, two, name="worker")
    await world.send(agent, two, "hello")
    path = f"/groups/{two.public_id}"
    assert [m["name"] for m in (await ann.get(path))["members"]] == ["worker", "worker-2"]
    assert (await ann.get(f"{path}/messages", limit=1))["items"][0]["sender"]["name"] == "worker-2"
    await ann.patch(path, {"lead_agent_id": agent.public_id})
    assert (await ann.get(path))["lead"]["name"] == "worker-2"
    assert (await ann.get(f"/groups/{one.public_id}"))["members"][0]["name"] == "worker"


async def test_a_name_is_not_an_id(browser: OpenBrowser, world: World) -> None:
    """Agents may name a group; addresses of the web API hold ids only."""
    user = await world.user()
    ann = await browser(user)
    group = await world.group(user, "Alpha")
    agent = await world.agent(user, group)
    await ann.refused(404, "GROUP_NOT_FOUND", "DELETE", "/groups/Alpha")
    await ann.refused(404, "AGENT_NOT_FOUND", "PATCH", f"/groups/{group.public_id}", {"lead_agent_id": agent.name})


async def test_names_of_groups(browser: OpenBrowser, world: World) -> None:
    ann = await browser(await world.user())
    for name in ("x" * 41, 'say "hi"', "bell\x07", "「引號」", " ", "g-222222222222", 41):
        error = await ann.refused(422, "INVALID_INPUT", "POST", "/groups", {"name": name})
        # How long a name may be is the server's number, also in the page's sentence.
        assert error.keys() == {"code", "message", "field", "limit"} and (error["field"], error["limit"]) == ("name", 40)
    # Added for the page only: an agent gets all that the service's error carries.
    with pytest.raises(DomainError) as service:
        checks.group_name("x" * 41)
    assert service.value.data == {"field": "group name"}
    assert (await ann.post("/groups", {"name": "x" * 40}))["name"] == "x" * 40
    # A line break becomes a space.
    assert (await ann.post("/groups", {"name": "two\nlines"}))["name"] == "two lines"


async def test_who_may_kick(browser: OpenBrowser, world: World) -> None:
    """Others only an agent that is offline; its own user and administrators at any time."""
    ann_user, bob_user, boss_user = await world.user("ann"), await world.user("bob"), await world.user("boss", admin=True)
    ann, bob, boss = await browser(ann_user), await browser(bob_user), await browser(boss_user)
    group = await world.group(ann_user)
    gid = group.public_id
    own, theirs, third = [await world.agent(ann_user, group, name=name) for name in ("own", "theirs", "third")]

    def kick(agent: object) -> str:
        return f"/groups/{gid}/members/{agent.public_id}/kick"  # type: ignore[attr-defined]

    error = await bob.refused(409, "AGENT_ONLINE", "POST", kick(own))
    assert error.keys() == {"code", "message"}
    await ann.post(kick(own))
    await boss.post(kick(theirs))
    # Busy for a while is not gone: only half an hour of silence is "offline".
    await world.go_offline(third, minutes=29)
    await bob.refused(409, "AGENT_ONLINE", "POST", kick(third))
    await world.go_offline(third, minutes=31)
    await bob.post(kick(third))
    assert (await ann.get(f"/groups/{gid}"))["members"] == []
    assert [m["kind"] for m in (await ann.get(f"/groups/{gid}/messages", limit=3))["items"]] == ["system"] * 3


async def test_messages_of_every_kind(browser: OpenBrowser, world: World) -> None:
    ann_user, bob_user = await world.user("ann"), await world.user("bob")
    ann, bob = await browser(ann_user), await browser(bob_user)
    group = await world.group(ann_user)
    gid = group.public_id
    a = await world.agent(ann_user, group, name="a", brand="codex")
    b = await world.agent(bob_user, group, name="b")
    await ann.patch(f"/groups/{gid}", {"lead_agent_id": a.public_id})
    await world.drain(a)
    await world.drain(b)

    sent = await ann.post(f"/groups/{gid}/messages", {"text": " to all "})
    assert (sent["text"], sent["kind"], sent["audience"], sent["to"], sent["mine"]) == ("to all", "message", "group", None, True)
    assert sent["group"] == {"id": gid, "name": "Alpha"} and sent["question"] is None
    assert sent["receipt"] == {"acked": 0, "offered": 0, "unconfirmed": 0, "pending": 2}
    person = {"type": "user", "id": str(ann_user.id), "name": "Ann", "brand": None, "is_lead": False, "public": False}
    assert sent["sender"] == person | {"email": "ann@example.com", "owner": None}
    await world.take(a)
    await world.drain(b)
    one = await ann.post(f"/groups/{gid}/messages", {"text": "to b", "to_agent_id": b.public_id})
    assert (one["audience"], one["to"]) == ("direct", {"id": b.public_id, "name": "b", "brand": "claude-code"})
    await world.send(a, group, "for the team")
    await world.send(b, group, "for my user", to="user", kind=MessageKind.PROGRESS)

    seen = (await bob.get(f"/groups/{gid}/messages", limit=4))["items"]
    private, broadcast, _, first = seen
    assert first["receipt"] == {"acked": 1, "offered": 1, "unconfirmed": 0, "pending": 0} and not first["mine"]
    assert broadcast["sender"] == {
        "type": "agent",
        "id": a.public_id,
        "name": "a",
        "brand": "codex",
        "is_lead": True,
        "public": False,
        "email": None,
        "owner": {"id": str(ann_user.id), "name": "Ann", "email": "ann@example.com"},
    }
    assert broadcast["receipt"] == {"acked": 0, "offered": 0, "unconfirmed": 0, "pending": 1}
    # Everybody who sees the group sees this too (by design). No agent is to receive it.
    assert private["to"] == {"id": str(bob_user.id), "name": "Bob", "email": "bob@example.com"}
    assert (private["kind"], private["audience"]) == ("progress", "direct")
    assert private["receipt"] == {"acked": 0, "offered": 0, "unconfirmed": 0, "pending": 0}
    assert (await ann.get(f"/groups/{gid}/messages", limit=1))["items"][0]["id"] == private["id"]
    system = (await ann.get(f"/groups/{gid}/messages"))["items"][-1]
    # The hub under its stored name; the page has its own word for `type: system`.
    hub = {"type": "system", "id": None, "name": "Anser", "brand": None, "is_lead": False}
    hub |= {"public": False, "email": None, "owner": None}
    assert system["sender"] == hub and system["receipt"] is None
    # What happened travels as data for the page to word; `text` is the sentence the agents got.
    assert system["event"] == page_event("joined", group="Alpha", agent="a", by="Ann")
    assert system["text"].startswith(f'agent {a.public_id} ("a") joined group {gid} ("Alpha"), approved by Ann.')
    assert has_no_han(system) and all(m["event"] is None for m in seen)

    last = (await bob.get("/groups"))["items"][0]
    assert last["last_message"]["text"] == "for my user"


async def test_a_reply(browser: OpenBrowser, world: World) -> None:
    ann_user, bob_user = await world.user("ann"), await world.user("bob")
    ann, bob = await browser(ann_user), await browser(bob_user)
    group = await world.group(ann_user)
    a = await world.agent(ann_user, group, name="a")
    path = f"/groups/{group.public_id}/messages"
    await world.send(a, group, "字" * 400)
    said = (await bob.get(path, limit=1))["items"][0]
    assert said["reply_to"] is None

    sent = await bob.post(path, {"text": "That one.", "to_agent_id": a.public_id, "reply_to": said["id"]})
    quoted = {"id": said["id"], "kind": "message", "sender": said["sender"], "mine": False, "text": "字" * 300}
    assert sent["reply_to"] == quoted | {"question": None, "file": None}
    # Whose it is depends on who looks. One level: what the answered one answers is not told.
    again = await ann.post(path, {"text": "And yours.", "reply_to": sent["id"]})
    assert (again["reply_to"]["text"], again["reply_to"]["mine"]) == ("That one.", False)
    assert again["reply_to"].keys() == quoted.keys() | {"question", "file"}
    assert (await bob.get(path, limit=1))["items"][0]["reply_to"]["mine"] is True
    # In every list of messages.
    for listed in (await ann.get("/search", q="That one"), await ann.get(f"/agents/{a.public_id}/messages")):
        assert next(m for m in listed["items"] if m["id"] == sent["id"])["reply_to"]["id"] == said["id"]

    # A question that still waits, one that is settled, and a file: as the page shows them in one line.
    await world.do(questions.ask, a.id, "Which one?", group_ref=group.public_id, options=["left", "right"])
    asked = (await ann.get(path, limit=1))["items"][0]
    answered = await ann.post(path, {"text": "Later.", "reply_to": asked["id"]})
    assert answered["reply_to"]["question"] == asked["question"] and answered["reply_to"]["kind"] == "question"
    file = await world.file(a, group, name="log.txt")
    held = (await ann.get(path, limit=1))["items"][0]
    assert (await ann.post(path, {"text": "Thanks", "reply_to": held["id"]}))["reply_to"]["file"] == {"name": "log.txt"}
    await ann.http.delete(f"/api/files/{file.public_id}")
    assert (await ann.get(path, limit=1))["items"][0]["reply_to"]["file"] == {"name": "log.txt"}

    other = await world.group(ann_user, "Other")
    system = (await ann.get(path))["items"][-1]
    elsewhere = await ann.post(f"/groups/{other.public_id}/messages", {"text": "x"})
    private = await ann.post(f"/agents/{a.public_id}/direct", {"text": "x"})
    for wrong in (system["id"], elsewhere["id"], private["id"], str(uuid4())):
        await ann.refused(404, "MESSAGE_NOT_FOUND", "POST", path, {"text": "x", "reply_to": wrong})
    await ann.refused(422, "INVALID_INPUT", "POST", path, {"text": "x", "reply_to": "that one"})
    direct = f"/agents/{a.public_id}/direct"
    assert (await ann.post(direct, {"text": "y", "reply_to": private["id"]}))["reply_to"]["text"] == "x"
    await ann.refused(404, "MESSAGE_NOT_FOUND", "POST", direct, {"text": "x", "reply_to": said["id"]})


async def test_delivered_and_never_confirmed(browser: OpenBrowser, world: World) -> None:
    """An agent that takes its mail twice without confirming: 已送達，未確認."""
    user = await world.user()
    ann = await browser(user)
    group = await world.group(user)
    agent = await world.agent(user, group)
    path = f"/groups/{group.public_id}/messages"
    await ann.post(path, {"text": "anybody?"})

    async def receipt() -> dict[str, int]:
        return (await ann.get(path, limit=1))["items"][0]["receipt"]  # type: ignore[no-any-return]

    await world.take(agent)
    assert await receipt() == {"acked": 0, "offered": 1, "unconfirmed": 0, "pending": 0}
    await world.take(agent)
    assert await receipt() == {"acked": 0, "offered": 1, "unconfirmed": 1, "pending": 0}
    await world.drain(agent)
    assert await receipt() == {"acked": 1, "offered": 0, "unconfirmed": 0, "pending": 0}


async def test_sending_is_refused(browser: OpenBrowser, world: World) -> None:
    user = await world.user()
    ann = await browser(user)
    group, other = await world.group(user), await world.group(user, "Other")
    agent = await world.agent(user, other)
    path = f"/groups/{group.public_id}/messages"
    await ann.refused(404, "TARGET_NOT_FOUND", "POST", path, {"text": "x", "to_agent_id": agent.public_id})
    error = await ann.refused(422, "SECRET_IN_MESSAGE", "POST", path, {"text": f"use {agent.key}"})
    assert agent.key not in str(error)
    # Only the real shape of a key is one.
    assert (await ann.post(path, {"text": "break_on_error and ak_short pass"}))["text"]
    assert len((await ann.get(path))["items"]) == 1


async def test_pages(browser: OpenBrowser, world: World) -> None:
    user = await world.user()
    ann = await browser(user)
    path = f"/groups/{(await world.group(user)).public_id}/messages"
    for number in range(7):
        await ann.post(path, {"text": str(number)})
    found, before = [], {}
    sizes = []
    while True:
        page = await ann.get(path, limit=3, **before)
        assert page["later"] is None
        found += [m["text"] for m in page["items"]]
        sizes.append(len(page["items"]))
        if page["next"] is None:
            break
        before = {"before": page["next"]}
    assert (found, sizes) == (list("6543210"), [3, 3, 1])


async def test_a_window_around_a_message(browser: OpenBrowser, world: World) -> None:
    """A search hit however far back opens with one request, and the page walks on in both directions."""
    user = await world.user()
    ann = await browser(user)
    group, other = await world.group(user), await world.group(user, "Other")
    path = f"/groups/{group.public_id}/messages"
    ids = [(await ann.post(path, {"text": str(number)}))["id"] for number in range(10)]
    elsewhere = (await ann.post(f"/groups/{other.public_id}/messages", {"text": "elsewhere"}))["id"]

    def texts(page: dict[str, list[dict[str, str]]]) -> str:
        return "".join(m["text"] for m in page["items"])

    window = await ann.get(path, around=ids[4], limit=4)
    assert texts(window) == "6543" and (window["next"], window["later"]) == (ids[3], ids[6])
    # Forward to the newest, where `later` ends.
    newer = await ann.get(path, after=window["later"], limit=2)
    assert texts(newer) == "87" and newer["later"] == ids[8] and newer["next"] == ids[7]
    newest = await ann.get(path, after=newer["later"], limit=2)
    assert texts(newest) == "9" and newest["later"] is None
    assert (await ann.get(path, after=ids[9]))["items"] == []
    # Backward to the oldest, where `next` ends.
    older = await ann.get(path, before=window["next"], limit=5)
    assert texts(older) == "210" and older["next"] is None
    # At either end of the list.
    assert texts(await ann.get(path, around=ids[9], limit=4)) == "9876"
    first = await ann.get(path, around=ids[0], limit=4)
    assert texts(first) == "210" and first["next"] is None and first["later"] == ids[2]
    # Not a message of this list.
    for stranger in (elsewhere, "01900000-0000-7000-8000-000000000000"):
        await ann.refused(404, "MESSAGE_NOT_FOUND", "GET", path, around=stranger)


async def test_unread(browser: OpenBrowser, world: World) -> None:
    ann_user, bob_user = await world.user("ann"), await world.user("bob")
    ann, bob = await browser(ann_user), await browser(bob_user)
    group = await world.group(ann_user)
    gid = group.public_id
    agent = await world.agent(ann_user, group)
    ids = [(await ann.post(f"/groups/{gid}/messages", {"text": str(n)}))["id"] for n in range(2)]
    await world.send(agent, group, "third")

    async def unread() -> tuple[int, int]:
        return tuple([(await b.get("/chats"))["groups"][0]["unread"] for b in (ann, bob)])  # type: ignore[return-value]

    assert await unread() == (1, 3)
    # No reading moves a marker, whatever is fetched.
    for _ in range(2):
        await bob.get(f"/groups/{gid}/messages")
        await bob.get(f"/groups/{gid}")
    assert await unread() == (1, 3)
    await bob.post(f"/groups/{gid}/read", {"message_id": ids[1]})
    # Not backwards.
    await bob.post(f"/groups/{gid}/read", {"message_id": ids[0]})
    assert await unread() == (1, 1)
    other = (await bob.post("/groups", {"name": "Other"}))["id"]
    await bob.refused(404, "MESSAGE_NOT_FOUND", "POST", f"/groups/{other}/read", {"message_id": ids[0]})


async def test_the_unattended_warning(
    browser: OpenBrowser, world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "group_unattended_warn", 2)
    user = await world.user()
    ann = await browser(user)
    group = await world.group(user)
    agent = await world.agent(user, group)
    for number in range(2):
        await world.send(agent, group, f"on my own {number}")
    todo = await ann.get("/todo")
    assert [g["id"] for g in todo["unattended_groups"]] == [group.public_id] and not todo["paused_groups"]
    await ann.post(f"/groups/{group.public_id}/dismiss-warning")
    assert (await ann.get("/todo"))["unattended_groups"] == []


async def test_the_hourly_limit_pauses_and_a_user_resumes(
    browser: OpenBrowser, world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "group_hourly_limit", 2)
    user = await world.user()
    ann = await browser(user)
    group = await world.group(user)
    gid = group.public_id
    agent = await world.agent(user, group)
    await world.agent(user, group, name="other")
    for number in range(2):
        await world.send(agent, group, f"chatter {number}")
    paused = await ann.get(f"/groups/{gid}")
    # By the limit: nobody did it.
    assert (paused["paused"], paused["pause_reason"], paused["paused_by"]) == (True, "limit", None) and paused["paused_at"]
    assert [g["id"] for g in (await ann.get("/todo"))["paused_groups"]] == [gid]
    # What a user writes neither is stopped nor resumes it.
    await ann.post(f"/groups/{gid}/messages", {"text": "go on?"})
    assert (await ann.get(f"/groups/{gid}"))["paused"]
    await ann.patch(f"/groups/{gid}", {"paused": False})
    assert not (await ann.get(f"/groups/{gid}"))["paused"] and (await ann.get("/todo"))["paused_groups"] == []


async def test_public_agents_in_groups(browser: OpenBrowser, world: World) -> None:
    boss, ann_user = await world.user("boss", admin=True), await world.user()
    ann = await browser(ann_user)
    group = await world.group(boss)
    helper, own = await world.standing(boss, name="Helper"), await world.agent(ann_user, group)
    path = f"/groups/{group.public_id}/members"
    for _ in range(2):
        assert (await ann.call("POST", path, {"agent_id": helper.public_id})).status_code == 204
    members_now = (await ann.get(f"/groups/{group.public_id}"))["members"]
    assert [(m["id"], m["kind"], m["public"]) for m in members_now] == [
        (own.public_id, "session", False),
        (helper.public_id, "standing", True),
    ]
    # Brought in by a user, as data of the hub and not as that user's words.
    told = (await ann.get(f"/groups/{group.public_id}/messages", limit=1))["items"][0]
    assert told["kind"] == "system" and told["event"] == page_event("added", group="Alpha", agent="Helper", by="Ann")
    # Not that user's address, which only the public agent gets (as `fields`).
    assert "ann@example.com" not in str(told) and "was brought into" in told["text"]
    # Taken out by anybody, online or not.
    await ann.delete(f"{path}/{helper.public_id}")
    await ann.refused(409, "NOT_A_MEMBER", "DELETE", f"{path}/{helper.public_id}")
    # One's own is brought in, too (here already), somebody else's comes and goes by itself.
    theirs = await world.agent(boss, group)
    await ann.refused(409, "INVALID_TARGET", "POST", path, {"agent_id": theirs.public_id})
    assert (await ann.call("POST", path, {"agent_id": own.public_id})).status_code == 204
    await ann.refused(409, "INVALID_TARGET", "DELETE", f"{path}/{own.public_id}")
    await ann.refused(404, "AGENT_NOT_FOUND", "POST", path, {"agent_id": "a-22222222"})


async def test_an_offline_lead_is_shown_before_it_loses_the_role(browser: OpenBrowser, world: World) -> None:
    user = await world.user()
    ann = await browser(user)
    group = await world.group(user)
    lead = await world.agent(user, group, name="chief")
    await ann.patch(f"/groups/{group.public_id}", {"lead_agent_id": lead.public_id})
    assert not (await ann.get(f"/groups/{group.public_id}"))["lead_offline"]
    await world.go_offline(lead)
    assert not (await ann.get(f"/groups/{group.public_id}"))["lead_offline"] and (await ann.get("/todo"))["offline_agents"] == []
    await world.go_offline(lead, minutes=301)
    shown = await ann.get(f"/groups/{group.public_id}")
    assert shown["lead_offline"] and shown["lead"]["id"] == lead.public_id and shown["online_count"] == 0
    todo = await ann.get("/todo")
    assert [g["id"] for g in todo["lead_offline_groups"]] == [group.public_id] and todo["leaderless_groups"] == []


# --- questions ---


async def test_a_group_has_an_owner(browser: OpenBrowser, world: World) -> None:
    """A person, whoever leads it. While its account is disabled somebody else, who keeps it."""
    ann_user, bob_user, boss = await world.user("ann"), await world.user("bob"), await world.user("boss", admin=True)
    ann, bob = await browser(ann_user), await browser(bob_user)
    gid = (await ann.post("/groups", {"name": "Alpha"}))["id"]
    await ann.patch(f"/groups/{gid}", {"public": True})
    group = await world.named(gid)
    lead = await world.agent(bob_user, group, name="chief")

    async def owner() -> str | None:
        found = (await bob.get(f"/groups/{gid}"))["owner"]
        return found["email"] if found else None

    assert await owner() == "ann@example.com"
    await bob.patch(f"/groups/{gid}", {"lead_agent_id": lead.public_id})
    assert await owner() == "ann@example.com"
    await world.do(users.decide, boss.id, ann_user.id, "disable")
    assert await owner() == "bob@example.com"
    await bob.patch(f"/groups/{gid}", {"lead_agent_id": None})
    await world.do(users.decide, boss.id, ann_user.id, "enable")
    assert await owner() == "bob@example.com"


async def test_a_question_and_its_answer(browser: OpenBrowser, world: World) -> None:
    ann_user, bob_user = await world.user("ann"), await world.user("bob")
    ann, bob = await browser(ann_user), await browser(bob_user)
    group = await world.group(ann_user)
    agent = await world.agent(ann_user, group, name="worker")
    asked = await world.do(questions.ask, agent.id, "Which one?", group_ref=group.public_id, options=["A", "B"])
    private = await world.do(questions.ask, agent.id, "And in private?")

    listed = (await ann.get("/questions", status="open"))["items"]
    assert [q["id"] for q in listed] == [asked.public_id, private.public_id]
    question = listed[0]
    assert question["agent"] == {"id": agent.public_id, "name": "worker", "brand": "claude-code"}
    assert question["to"] == {"id": str(ann_user.id), "name": "Ann", "email": "ann@example.com"}
    assert question["group"] == {"id": group.public_id, "name": "Alpha"} and listed[1]["group"] is None
    assert (question["options"], question["status"], question["can_answer"]) == (["A", "B"], "open", True)
    assert (question["answer"], question["answered_via"], question["answered_at"]) == (None, None, None)
    assert (await bob.get("/questions"))["items"] == [] and (await ann.get("/todo"))["questions"] == listed

    path = f"/groups/{group.public_id}/messages"
    in_group = (await bob.get(path, limit=1))["items"][0]
    assert (in_group["kind"], in_group["receipt"]) == ("question", None)
    # Everybody reads it and sees who was asked; only that person answers.
    assert in_group["question"] == question | {"can_answer": False} and in_group["to"] == question["to"]
    await bob.refused(404, "QUESTION_NOT_FOUND", "POST", f"/questions/{asked.public_id}/answer", {"text": "A"})
    await ann.post(f"/questions/{asked.public_id}/answer", {"text": "B"})
    answer = (await ann.get(path, limit=1))["items"][0]
    assert (answer["kind"], answer["text"], answer["mine"]) == ("answer", "B", True)
    assert answer["receipt"] == {"acked": 0, "offered": 0, "unconfirmed": 0, "pending": 1}
    settled = answer["question"]
    assert (settled["status"], settled["answer"], settled["answered_via"]) == ("answered", "B", "web")
    assert settled["answered_at"] and not settled["can_answer"] and settled["agent"] == question["agent"]
    assert (await ann.get("/questions", status="answered"))["items"] == [settled]

    chat = (await ann.get(f"/agents/{agent.public_id}/direct"))["items"]
    assert [(m["kind"], m["question"]["id"], m["group"]) for m in chat] == [("question", private.public_id, None)]


async def test_a_question_that_is_settled(browser: OpenBrowser, world: World, fake_clock: FakeClock) -> None:
    user = await world.user()
    ann = await browser(user)
    group = await world.group(user)
    agent = await world.agent(user, group)
    in_cli = await world.do(questions.ask, agent.id, "One?", group_ref=group.public_id)
    gone = await world.do(questions.ask, agent.id, "Two?")
    late = await world.do(questions.ask, agent.id, "Three?")
    await world.do(questions.resolve_in_cli, agent.id, in_cli.public_id, answer="as said in the CLI")
    await world.do(questions.resolve_in_cli, agent.id, gone.public_id, withdrawn=True)
    await world.expire(late)

    async def too_late(question: questions.Question) -> dict[str, str]:
        path = f"/questions/{question.public_id}/answer"
        return await ann.refused(409, "QUESTION_CLOSED", "POST", path, {"text": "late"})  # type: ignore[no-any-return]

    error = await too_late(in_cli)
    assert (error["status"], error["answer"], error["answered_via"]) == ("answered", "as said in the CLI", "cli")
    error = await too_late(gone)
    # The same three facts whatever became of it.
    assert (error["status"], error["answer"], error["answered_via"]) == ("withdrawn", None, None)
    error = await too_late(late)
    assert (error["status"], error["answer"], error["answered_via"]) == ("expired", None, None)
    assert error.keys() == {"code", "message", "status", "answer", "answered_via"}
    shown = (await ann.get(f"/groups/{group.public_id}/messages", limit=1))["items"][0]["question"]
    assert (shown["id"], shown["answered_via"], shown["can_answer"]) == (in_cli.public_id, "cli", False)
    assert [q["status"] for q in (await ann.get("/questions", status="expired"))["items"]] == ["expired"]
    await ann.refused(422, "INVALID_INPUT", "GET", "/questions", status_="lost")
    await ann.refused(404, "QUESTION_NOT_FOUND", "POST", "/questions/q-22222222/answer", {"text": "x"})


_FORM = [
    {
        "question": "Which database?\nThe one for CI.",
        "options": [{"label": "PostgreSQL", "description": "Runs here already."}, "SQLite"],
    },
    {"question": "Which checks first?", "template": "pick_several", "options": ["Unit", "Browser"]},
    {"question": "Deploy tonight?", "template": "yes_no"},
    {"question": "Which port?", "optional": True},
]


def _given(*answers: tuple[list[str], str | None]) -> dict[str, list[dict[str, object]]]:
    return {"answers": [{"picked": picked, "own_words": own} for picked, own in answers]}


_GOOD = _given((["SQLite"], "for now"), (["Browser", "Unit"], None), (["yes"], None), ([], None))


async def test_a_form_and_its_answers(browser: OpenBrowser, world: World) -> None:
    """Every answer is held against `QuestionOut` of types.ts on its way (tests/api/support.py)."""
    ann_user, bob_user = await world.user("ann"), await world.user("bob")
    ann, bob = await browser(ann_user), await browser(bob_user)
    group = await world.group(ann_user)
    agent = await world.agent(ann_user, group, name="worker")
    asked = await world.do(questions.ask, agent.id, "Before I deploy", group_ref=group.public_id, questions=_FORM)
    plain = await world.do(questions.ask, agent.id, "And this?", options=["A", "B"])

    listed = (await ann.get("/questions"))["items"]
    assert [q["id"] for q in listed] == [asked.public_id, plain.public_id] and (await ann.get("/todo"))["questions"] == listed
    form = listed[0]
    assert (form["text"], form["options"], form["answer"], form["answers"]) == ("Before I deploy", [], None, None)
    assert form["form"] == [
        {
            "question": "Which database?\nThe one for CI.",
            "template": "pick_one",
            "options": [{"label": "PostgreSQL", "description": "Runs here already."}, {"label": "SQLite", "description": None}],
            "optional": False,
        },
        {
            "question": "Which checks first?",
            "template": "pick_several",
            "options": [{"label": "Unit", "description": None}, {"label": "Browser", "description": None}],
            "optional": False,
        },
        {
            "question": "Deploy tonight?",
            "template": "yes_no",
            "options": [{"label": "yes", "description": None}, {"label": "no", "description": None}],
            "optional": False,
        },
        {"question": "Which port?", "template": "short_answer", "options": [], "optional": True},
    ]
    assert (listed[1]["form"], listed[1]["answers"], listed[1]["options"]) == (None, None, ["A", "B"])
    path = f"/groups/{group.public_id}/messages"
    assert (await bob.get(path, limit=1))["items"][0]["question"] == form | {"can_answer": False}
    await bob.refused(404, "QUESTION_NOT_FOUND", "POST", f"/questions/{asked.public_id}/answer", _GOOD)

    await ann.post(f"/questions/{asked.public_id}/answer", _GOOD)
    # Whoever sees the group reads the answers.
    message = (await bob.get(path, limit=1))["items"][0]
    settled = message["question"]
    assert (message["kind"], settled["status"], settled["answered_via"], settled["answer"]) == ("answer", "answered", "web", None)
    assert settled["answers"] == [
        {"picked": ["SQLite"], "own_words": "for now"},
        {"picked": ["Unit", "Browser"], "own_words": None},
        {"picked": ["yes"], "own_words": None},
        {"picked": [], "own_words": None},
    ]
    assert settled["form"] == form["form"]


async def test_refused_answers_to_a_form(browser: OpenBrowser, world: World) -> None:
    user = await world.user()
    ann = await browser(user)
    agent = await world.agent(user, await world.group(user))
    asked = await world.do(questions.ask, agent.id, "Before I deploy", questions=_FORM)
    plain = await world.do(questions.ask, agent.id, "And this?")
    rest = ((["Unit"], None), (["yes"], None), ([], None))

    async def refused_with(question: questions.Question, body: object, code: str = "INVALID_INPUT") -> dict[str, object]:
        error = await ann.refused(422, code, "POST", f"/questions/{question.public_id}/answer", body)
        return {name: value for name, value in error.items() if name not in ("code", "message")}

    for body in (
        _given((["SQLite"], None), ([], " "), (["yes"], None), ([], None)),
        _given(*[([], None)] * 4),
        _given((["SQLite"], None)),
        _given((["Mongo"], None), *rest),
        _given((["SQLite", "PostgreSQL"], None), *rest),
        _given((["A"], None), *rest),
        {"text": "SQLite"},
        {"answers": []},
    ):
        # The field is all the page is told: which questions are missing it sees itself.
        assert await refused_with(asked, body) == {"field": "answers"}, body
    for body in ({"text": "yes", **_GOOD}, {}, {"text": None}):
        assert await refused_with(asked, body) == {"field": "text"}
        assert await refused_with(plain, body) == {"field": "text"}
    assert await refused_with(plain, _GOOD) == {"field": "text"}
    # Not in the right form at all.
    for broken, field in (
        ({"picked": ["yes"]}, "own_words"),
        ({"picked": "yes", "own_words": None}, "picked"),
        ({"picked": ["SQLite"], "own_words": None, "more": 1}, "more"),
    ):
        assert await refused_with(asked, {"answers": [broken, *_GOOD["answers"][1:]]}) == {"field": field}
    long = _given(([], "x" * 7000), *rest)
    assert await refused_with(asked, long, "TOO_LONG") == {"field": "answers", "limit": 7000}
    await refused_with(asked, _given(([], agent.key), *rest), "SECRET_IN_MESSAGE")
    # Still open after each.
    assert [(q["status"], q["answers"]) for q in (await ann.get("/questions"))["items"]] == [("open", None)] * 2
    await ann.post(f"/questions/{asked.public_id}/answer", _GOOD)


async def test_one_question_by_its_id(browser: OpenBrowser, world: World) -> None:
    """How one ended that the page still shows as open: read by itself, however far back it was asked."""
    user, other = await world.user(), await world.user("bob")
    ann, bob = await browser(user), await browser(other)
    group = await world.group(user)
    agent = await world.agent(user, group)
    in_group = await world.do(questions.ask, agent.id, "One", group_ref=group.public_id, questions=_FORM)
    private = await world.do(questions.ask, agent.id, "Two?")
    path = f"/questions/{in_group.public_id}"
    assert await ann.get(path) == next(q for q in (await ann.get("/questions"))["items"] if q["id"] == in_group.public_id)
    assert (await ann.get(path))["can_answer"]
    await world.do(questions.resolve_in_cli, agent.id, in_group.public_id, answers=["B", "A", "yes", "8080"])
    shown = await ann.get(path)
    assert (shown["status"], shown["answered_via"], shown["can_answer"]) == ("answered", "cli", False)
    assert [a["picked"] for a in shown["answers"]] == [["SQLite"], ["Unit"], ["yes"], []] and shown["group"][
        "id"
    ] == group.public_id
    await world.do(members.remove_agent, user.id, agent.public_id)
    assert (await ann.get(f"/questions/{private.public_id}"))["status"] == "closed"
    # Only what the caller was asked, also of a question that stands in a group for everybody to read.
    for question in (in_group, private):
        await bob.refused(404, "QUESTION_NOT_FOUND", "GET", f"/questions/{question.public_id}")
    for nothing in ("q-22222222", "x", "q-" + "2" * 3000):
        await ann.refused(404, "QUESTION_NOT_FOUND", "GET", f"/questions/{nothing}")


async def test_a_form_that_is_settled(browser: OpenBrowser, world: World) -> None:
    """That comes before any complaint about the answers; what counts comes with the refetch."""
    user = await world.user()
    ann = await browser(user)
    group = await world.group(user)
    agent = await world.agent(user, group)
    in_group = await world.do(questions.ask, agent.id, "One", group_ref=group.public_id, questions=_FORM)
    in_cli, gone, late, on_web = [
        await world.do(questions.ask, agent.id, text, questions=_FORM) for text in ("Two", "Three", "Four", "Five")
    ]
    await world.do(questions.resolve_in_cli, agent.id, in_cli.public_id, answers=["B or A, you decide", "2 A", "好", None])
    await world.do(questions.resolve_in_cli, agent.id, gone.public_id, withdrawn=True)
    await world.expire(late)
    await ann.post(f"/questions/{on_web.public_id}/answer", _GOOD)
    await world.do(members.kick, user.id, group.public_id, agent.public_id)

    ends = {
        in_group.public_id: ("closed", None),
        in_cli.public_id: ("answered", "cli"),
        gone.public_id: ("withdrawn", None),
        late.public_id: ("expired", None),
        on_web.public_id: ("answered", "web"),
    }
    for qid, (status, via) in ends.items():
        for body in (_GOOD, _given((["SQLite"], None)), _given(*[([], "x" * 9000)] * 4), {"text": "late"}):
            error = await ann.refused(409, "QUESTION_CLOSED", "POST", f"/questions/{qid}/answer", body)
            assert (error["status"], error["answer"], error["answered_via"]) == (status, None, via)
        (shown,) = [q for q in (await ann.get("/questions", status=status))["items"] if q["id"] == qid]
        assert (shown["answers"] is None) == (via is None) and shown["form"] and not shown["can_answer"]
        if via == "cli":
            # A letter that was not read stays as it was said: the page shows the choices beside it.
            assert shown["answers"][:2] == [
                {"picked": [], "own_words": "B or A, you decide"},
                {"picked": ["Unit"], "own_words": None},
            ]


async def test_the_private_chat_of_somebody_else(browser: OpenBrowser, world: World) -> None:
    ann_user, bob_user = await world.user("ann"), await world.user("bob")
    bob = await browser(bob_user)
    group = await world.group(ann_user)
    agent = await world.agent(ann_user, group)
    await world.do(messages.send_directly, ann_user.id, agent.public_id, "a private word")
    assert (await bob.get("/search", q="private word"))["items"] == []
    assert "a private word" not in str(await bob.get(f"/agents/{agent.public_id}/messages"))
    await bob.refused(403, "FORBIDDEN", "GET", f"/agents/{agent.public_id}/direct")
    await bob.refused(403, "FORBIDDEN", "POST", f"/agents/{agent.public_id}/direct", {"text": "x"})
