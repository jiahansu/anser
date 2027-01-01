"""The people of a private group: who is in it, who decides, and what follows for agents, questions and requests."""

import asyncio
import logging
from collections.abc import AsyncIterator
from typing import Any

import pytest
from sqlalchemy import select, update

from app import db
from app.errors import Code
from app.models import Group, GroupInvitation, GroupPerson, Membership, Message, Question, User, UserIdentity, UserStatus
from app.services import (
    access,
    announcements,
    directory,
    domains,
    group_people,
    groups,
    inbox,
    members,
    messages,
    oplog,
    questions,
    sharing,
    upkeep,
    users,
)
from app.settings import Settings
from tests.api.conftest import OpenBrowser
from tests.api.support import Browser
from tests.pictures import plain
from tests.support import FakeClock, TestAgent, World, page_event, refused


@pytest.fixture(autouse=True)
async def _always(world: World, caplog: pytest.LogCaptureFixture) -> AsyncIterator[None]:
    """Whatever a test did: every agent of a private group is public or belongs to somebody in it."""
    yield
    caplog.clear()
    with caplog.at_level(logging.ERROR):
        await world.do(group_people.sweep)
    assert "its user is not in" not in caplog.text


@pytest.fixture
async def ann(world: World) -> User:
    return await world.user("ann")


@pytest.fixture
async def cat(world: World) -> User:
    return await world.user("cat")


@pytest.fixture
async def group(world: World, ann: User, cat: User) -> Group:
    """Ann's, and Cat is in it."""
    return await world.group(ann, "Plans", cat, private=True)


async def names(page: Browser, group: Group) -> list[str]:
    return [one["name"] for one in (await page.get(f"/groups/{group.public_id}"))["people"]]


async def events(page: Browser, group: Group) -> list[dict[str, Any]]:
    """What the hub said in the conversation, the oldest first."""
    items = (await page.get(f"/groups/{group.public_id}/messages"))["items"]
    return [one["event"] for one in reversed(items) if one["event"]]


async def here(world: World, group: Group) -> set[str]:
    async with world.db.transaction() as session:
        query = select(Membership.name).where(Membership.group_id == group.id, Membership.status == "active")
        return set(await session.scalars(query))


async def told(world: World, agent: TestAgent) -> list[tuple[str, str | None]]:
    """What the hub said to this agent since it last read: type and reason."""
    ids = [item.message_id for item in await world.drain(agent) if item.kind == "system"]
    async with world.db.transaction() as session:
        said = await session.scalars(select(Message.event).where(Message.id.in_(ids)).order_by(Message.id))
        return [(event["type"], event.get("reason")) for event in said if event]


async def test_a_new_group_is_seen_by_who_made_it(browser: OpenBrowser, world: World, ann: User) -> None:
    mine, bobs = await browser(ann), await browser(await world.user("bob"))
    made = await mine.post("/groups", {"name": "Plans"})
    assert (made["public"], made["owner"]["name"]) == (False, "Ann")
    found = await mine.get(f"/groups/{made['id']}")
    (person,) = found["people"]
    assert (person["id"], person["is_owner"], found["invited"]) == (str(ann.id), True, [])
    assert (await bobs.get("/groups"))["items"] == [] and (await bobs.get("/chats"))["groups"] == []
    await bobs.refused(404, "GROUP_NOT_FOUND", "GET", f"/groups/{made['id']}")
    # The name is not taken for him, and nothing says that there is another.
    assert (await bobs.post("/groups", {"name": "Plans"}))["name"] == "Plans"


async def test_inviting_a_colleague(browser: OpenBrowser, world: World, ann: User, group: Group) -> None:
    bob = await world.user("bob")
    mine, bobs = await browser(ann), await browser(bob)
    gid = group.public_id
    await mine.post(f"/groups/{gid}/messages", {"text": "from before"})
    assert await mine.call("POST", f"/groups/{gid}/people", {"email": "BOB@example.com"})
    assert await names(mine, group) == ["Ann", "Cat", "Bob"]
    # All of the past is there, and nothing of it is unread.
    (seen,) = (await bobs.get("/chats"))["groups"]
    assert (seen["id"], seen["unread"], seen["owner"]["name"]) == (gid, 0, "Ann")
    texts = [one["text"] for one in (await bobs.get(f"/groups/{gid}/messages"))["items"] if one["kind"] == "message"]
    assert texts == ["from before"]
    assert (await events(bobs, group))[-1] == page_event("person_joined", group="Plans", person="Bob", by="Ann")
    # Once more changes nothing.
    await mine.post(f"/groups/{gid}/people", {"email": "bob@example.com"})
    assert len([one for one in await events(mine, group) if one["type"] == "person_joined"]) == 1
    (row,) = (await bobs.get("/ops", action="person_joined"))["items"]
    assert (row["actor"]["name"], row["group"]["id"]) == ("Ann", gid)


async def test_inviting_somebody_who_has_no_account_yet(
    browser: OpenBrowser, world: World, ann: User, cat: User, group: Group, fake_clock: FakeClock
) -> None:
    """The same answer as for a colleague. Who is waited for only the owner sees; nobody gets a mail."""
    boss = await world.user("boss", admin=True)
    mine, cats = await browser(ann), await browser(cat)
    gid = group.public_id
    for address in ("dora@example.com", "ed@example.com", "gone@example.com"):
        await mine.post(f"/groups/{gid}/people", {"email": address})
    found = await mine.get(f"/groups/{gid}")
    assert [one["email"] for one in found["invited"]] == ["dora@example.com", "ed@example.com", "gone@example.com"]
    assert (await cats.get(f"/groups/{gid}"))["invited"] is None
    # The log says that somebody was invited, not who.
    assert "dora" not in str(await cats.get("/ops"))
    await mine.delete(f"/groups/{gid}/invitations/{found['invited'][1]['id']}")
    await mine.refused(404, "PERSON_NOT_FOUND", "DELETE", f"/groups/{gid}/invitations/{found['invited'][1]['id']}")

    async def begins(address: str, upn: str | None = None) -> User:
        user = await world.user(address, status=UserStatus.PENDING)
        if upn:
            async with world.db.transaction() as session:
                session.add(UserIdentity(user_id=user.id, tid="t", oid=address, upn=upn))
        await world.do(users.decide, boss.id, user.id, "approve")
        return user

    dora = await browser(await begins("dora"))
    assert [one["id"] for one in (await dora.get("/groups"))["items"]] == [gid]
    ed = await browser(await begins("ed"))
    assert (await ed.get("/groups"))["items"] == []
    # Invited by the name that somebody signs in with at Microsoft.
    await mine.post(f"/groups/{gid}/people", {"email": "f.lo@corp.example.com"})
    flo = await browser(await begins("flo", upn="f.lo@corp.example.com"))
    assert [one["id"] for one in (await flo.get("/groups"))["items"]] == [gid]
    assert [one["email"] for one in (await mine.get(f"/groups/{gid}"))["invited"]] == ["gone@example.com"]
    # Nobody comes for a month.
    fake_clock.advance(days=31)
    await world.do(group_people.sweep)
    mine = await browser(ann)
    assert (await mine.get(f"/groups/{gid}"))["invited"] == []
    assert len((await mine.get("/ops", action="invitation_expired"))["items"]) == 1


async def test_invitations_have_a_limit(
    browser: OpenBrowser, ann: User, group: Group, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "invitations_per_hour", 2)
    mine = await browser(ann)
    path = f"/groups/{group.public_id}/people"
    await mine.refused(422, "INVALID_INPUT", "POST", path, {"email": "not an address"})
    for number in range(2):
        await mine.post(path, {"email": f"new{number}@example.com"})
    await mine.refused(429, "RATE_LIMITED", "POST", path, {"email": "new2@example.com"})


async def test_finding_a_colleague(browser: OpenBrowser, world: World, ann: User) -> None:
    """By name or address: colleagues of one company."""
    await world.user("bob", signed_in=True)
    for name, status in (("bobby", "active"), ("bobo", "disabled"), ("bobina", "pending"), ("rob", "rejected")):
        await world.user(name, status=UserStatus(status))
    await world.user("carl", signed_in=True)
    page = await browser(ann)

    async def found(text: str, **more: object) -> list[str]:
        return [one["name"] for one in (await page.get("/people", q=text, **more))["items"]]

    assert await found("bo") == ["Bob", "Bobby"] and await found("BOBBY@") == ["Bobby"]
    # Nothing: everybody. Oneself, a wildcard: nobody.
    assert [await found(text) for text in ("", " b ", "ann", "%%")] == [["Bob", "Bobby", "Carl"], ["Bob", "Bobby"], [], []]
    assert await found("", limit=2) == ["Bob", "Bobby"]
    # To write to in private: who never signed in would not read it.
    assert await found("", writable=True) == ["Bob", "Carl"] and await found("bo", writable=True) == ["Bob"]
    # Full width or not, also of letters, as the page compares them.
    dan = await world.user("dan")
    await world.do(lambda s: s.execute(update(User).where(User.id == dan.id).values(display_name="陳大文（業務）Ａ1")))
    for text in ("大文（業", "大文(業", "）a", ")Ａ１"):
        assert await found(text) == ["陳大文（業務）Ａ1"], text
    await (await browser(None)).refused(401, "AUTH_REQUIRED", "GET", "/people", q="bo")


# What only the owner of a private group does: method, path under the group, body.
OWNERS = [
    ("PATCH", "", {"name": "Mine"}),
    ("PATCH", "", {"icon": "code"}),
    ("PATCH", "", {"color": "navy"}),
    ("PATCH", "", {"lead_agent_id": "{agent}"}),
    ("PATCH", "", {"lead_agent_id": None}),
    ("PATCH", "", {"paused": True}),
    ("PATCH", "", {"paused": False}),
    ("PATCH", "", {"public": True}),
    ("PATCH", "", {"owner_id": "{cat}"}),
    ("PUT", "/announcement", {"text": "my rules", "replaces": None}),
    ("PUT", "/picture", plain()),
    ("DELETE", "", None),
    ("POST", "/people", {"email": "bob@example.com"}),
    ("DELETE", "/people/{ann}", None),
    ("DELETE", "/people/{bob}", None),
    ("DELETE", "/invitations/{ann}", None),
    ("POST", "/members", {"agent_id": "{guest}"}),
    ("POST", "/members/{agent}/kick", None),
    ("DELETE", "/members/{inside}", None),
]


async def test_what_only_the_owner_does(browser: OpenBrowser, world: World, ann: User, cat: User, group: Group) -> None:
    bob = await world.user("bob")
    await world.invite(ann, group, bob)
    elsewhere = await world.group(bob, "Open")
    agent = await world.agent(ann, group, name="hers")
    known = {"ann": str(ann.id), "bob": str(bob.id), "cat": str(cat.id), "agent": agent.public_id}
    for name in ("guest", "inside"):
        one = await world.agent(bob, elsewhere, name=name)
        await world.publish(bob, one)
        known[name] = one.public_id
    await world.do(sharing.add_to_group, ann.id, group.public_id, known["inside"])
    # An administrator who is in the group is one of its people, no more.
    async with world.db.transaction() as session:
        await session.execute(update(User).where(User.id == cat.id).values(is_admin=True))
    mine, cats = await browser(ann), await browser(cat)
    gid = group.public_id

    async def state() -> Any:
        return [await mine.get(f"/groups/{gid}"), await mine.get("/ops", group=gid)]

    before = await state()
    for method, path, body in OWNERS:
        sent = {k: v.format(**known) if isinstance(v, str) else v for k, v in body.items()} if isinstance(body, dict) else body
        await cats.refused(403, "FORBIDDEN", method, f"/groups/{gid}{path.format(**known)}", sent)
    assert await state() == before


async def test_what_everybody_in_it_does(browser: OpenBrowser, world: World, ann: User, cat: User, group: Group) -> None:
    cats, gid = await browser(cat), group.public_id
    lead = await world.agent(ann, group, name="chief")
    await world.do(groups.set_lead, ann.id, gid, lead.public_id)
    await world.do(messages.announce_by_user, ann.id, gid, "The rules", None)
    # Reads who leads and what is announced, writes, sends a file and takes it back.
    found = await cats.get(f"/groups/{gid}")
    assert (found["lead"]["name"], found["announcement"]["text"], found["owner"]["name"]) == ("chief", "The rules", "Ann")
    await cats.post(f"/groups/{gid}/messages", {"text": "hello", "to_agent_id": lead.public_id})
    held = await world.hold(cat)
    await cats.post(f"/groups/{gid}/files", {"file_ids": [held], "text": ""})
    await cats.delete(f"/files/{held}")
    # Lets the own agent in and takes it out, answers what it asks.
    agent = await world.agent(cat, group, name="cats")
    question = await world.do(questions.ask, agent.id, "Which?", group_ref=gid)
    await cats.post(f"/questions/{question.public_id}/answer", {"text": "this"})
    await cats.post(f"/groups/{gid}/members/{agent.public_id}/kick")
    assert await here(world, group) == {"chief"}
    await cats.delete(f"/groups/{gid}/people/{cat.id}")
    await cats.refused(404, "GROUP_NOT_FOUND", "GET", f"/groups/{gid}")
    assert (await events(await browser(ann), group))[-1] == page_event(
        "person_left", group="Plans", person="Cat", by="Cat", reason="left"
    )


async def test_after_the_automatic_pause_the_owner_resumes(
    browser: OpenBrowser, world: World, ann: User, cat: User, group: Group, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "group_hourly_limit", 1)
    agent = await world.agent(cat, group, name="cats")
    await world.agent(ann, group, name="anns")
    await world.send(agent, group, "chatter")
    mine, cats = await browser(ann), await browser(cat)
    path = f"/groups/{group.public_id}"
    found = await cats.get(path)
    # The page says whom to ask.
    assert (found["paused"], found["pause_reason"], found["owner"]["name"]) == (True, "limit", "Ann")
    await cats.refused(403, "FORBIDDEN", "PATCH", path, {"paused": False})
    # A to-do of whoever can do it.
    assert [g["id"] for g in (await mine.get("/todo"))["paused_groups"]] == [group.public_id]
    assert (await cats.get("/todo"))["paused_groups"] == []
    await mine.patch(path, {"public": True})
    assert [g["id"] for g in (await cats.get("/todo"))["paused_groups"]] == [group.public_id]
    await mine.make_private(group.public_id)
    await mine.patch(path, {"paused": False})
    assert not (await cats.get(path))["paused"]


async def test_with_a_person_go_their_agents(browser: OpenBrowser, world: World, ann: User, cat: User, group: Group) -> None:
    """Also a public one that somebody else brought in. A public one of others that the person brought in stays."""
    bob = await world.user("bob")
    gid, elsewhere = group.public_id, await world.group(bob, "Open")
    first, second = [await world.agent(cat, group, name=name) for name in ("first", "second")]
    guest = await world.agent(bob, elsewhere, name="guest")
    await world.publish(bob, guest)
    async with world.db.transaction() as session:
        await session.execute(update(User).where(User.id == cat.id).values(is_admin=True))
    helper = await world.standing(cat, name="Helper", public=False)
    await world.do(sharing.add_to_group, cat.id, gid, helper.public_id)
    await world.do(sharing.add_to_group, ann.id, gid, guest.public_id)
    async with world.db.transaction() as session:
        # As if she had brought it in: before the group was private she could.
        await session.execute(update(Membership).where(Membership.agent_id == guest.id).values(user_id=cat.id))
    stays = await world.agent(ann, group, name="anns")
    await world.do(groups.set_lead, ann.id, gid, first.public_id)
    asked = await world.do(questions.ask, second.id, "Which?", group_ref=gid)
    waiting = await world.request(cat, group, "third")
    for one in (first, second, guest, helper, stays):
        await world.drain(one)

    await (await browser(ann)).delete(f"/groups/{gid}/people/{cat.id}")
    assert await here(world, group) == {"guest", "anns"}
    assert (await world.reload(group)).lead_agent_id is None
    async with world.db.transaction() as session:
        assert (await session.get_one(Question, asked.id)).status != "open"
        assert (await session.get_one(Membership, await world.join_id(waiting))).status not in ("pending", "active")
    # Each of hers is told once, and nothing else of the group reaches it.
    for one in (first, second, helper):
        assert await told(world, one) == [("kicked", "out")]
    # Whom she let in is not told to those that stay as her doing; that she is gone stands on the page alone.
    kinds = {kind for kind, _ in await told(world, stays)}
    assert "person_left" not in kinds and "kicked" in kinds


async def test_the_owner_hands_over_before_leaving(
    browser: OpenBrowser, world: World, ann: User, cat: User, group: Group
) -> None:
    bob = await world.user("bob")
    lead = await world.agent(ann, group, name="chief")
    await world.do(groups.set_lead, ann.id, group.public_id, lead.public_id)
    await world.drain(lead)
    mine, cats = await browser(ann), await browser(cat)
    path = f"/groups/{group.public_id}"
    await mine.refused(409, "OWNER_STAYS", "DELETE", f"{path}/people/{ann.id}")
    await mine.refused(404, "PERSON_NOT_FOUND", "PATCH", path, {"owner_id": str(bob.id)})
    await mine.patch(path, {"owner_id": str(cat.id)})
    assert [(one["name"], one["is_owner"]) for one in (await mine.get(path))["people"]] == [("Cat", True), ("Ann", False)]
    assert (await events(mine, group))[-1] == page_event("owner_set", group="Plans", person="Cat", by="Ann", reason="handed_over")
    # The lead hears whom it reports to now. Nobody takes it back alone.
    assert await told(world, lead) == [("owner_set", "handed_over")]
    await mine.refused(403, "FORBIDDEN", "PATCH", path, {"owner_id": str(ann.id)})
    assert (await mine.get(path))["invited"] is None and (await cats.get(path))["invited"] == []
    await mine.delete(f"{path}/people/{ann.id}")
    assert await names(cats, group) == ["Cat"] and await here(world, group) == set()


async def test_public_and_private_again(browser: OpenBrowser, world: World, ann: User, cat: User, group: Group) -> None:
    bob, dan, eve = [await world.user(name) for name in ("bob", "dan", "eve")]
    mine, bobs, dans, eves = [await browser(user) for user in (ann, bob, dan, eve)]
    path = f"/groups/{group.public_id}"
    agent = await world.agent(ann, group, name="anns")
    await mine.post(f"{path}/messages", {"text": "said in private"})
    await world.drain(agent)
    await mine.patch(path, {"public": True})
    # The past is open from now on, and so is the group.
    assert "said in private" in str(await dans.get(f"{path}/messages"))
    assert (await dans.get(path))["people"] is None and (await dans.get(path))["public"]
    assert await told(world, agent) == [("group_made_public", None)]
    await bobs.post(f"{path}/messages", {"text": "I write here"})
    eves_agent = await world.agent(eve, group, name="eves")
    dans_public = await world.agent(dan, await world.group(dan, "Open"), name="dans")
    await world.publish(dan, dans_public)
    await dans.post(f"{path}/members", {"agent_id": dans_public.public_id})
    await bobs.patch(path, {"name": "Open plans"})
    for method, body in (("PATCH", {"public": False}), ("PATCH", {"owner_id": str(bob.id)}), ("DELETE", None)):
        await bobs.refused(403, "FORBIDDEN", method, path, body)
    # Its owner sees who would stay: who was in it, wrote there, or let an agent in.
    found = await mine.get(path)
    assert found["people"][0]["name"] == "Ann"
    assert {one["name"] for one in found["people"]} == {"Ann", "Cat", "Bob", "Dan", "Eve"}
    flo = await browser(await world.user("flo"))
    asked = await world.do(questions.ask, dans_public.id, "Which?", group_ref=group.public_id, to="flo@example.com")
    await mine.make_private(group.public_id)
    assert set(await names(mine, group)) == {"Ann", "Cat", "Bob", "Dan", "Eve"}
    assert await here(world, group) == {"anns", "eves", "dans"} and eves_agent
    # Its agents are told what one is told that joins a private group.
    (said,) = [item.text for item in await world.drain(agent) if 'is private from now on: "Ann" set it' in item.text]
    assert "This group is private: elsewhere tell nothing of it" in said
    await flo.refused(404, "GROUP_NOT_FOUND", "GET", path)
    # She was only asked something there: that question ends, and she is not in it.
    await flo.refused(404, "QUESTION_NOT_FOUND", "GET", f"/questions/{asked.public_id}")
    assert (await eves.get(path))["owner"]["name"] == "Ann"
    kinds = [event["type"] for event in await events(mine, group)]
    assert kinds.count("group_made_public") == kinds.count("group_made_private") == 1


async def test_the_account_of_the_owner_ends(browser: OpenBrowser, world: World, ann: User, cat: User, group: Group) -> None:
    """Who is in it longest owns it then, and no notice names the administrator. Alone in it: the group waits for that account."""
    boss = await world.user("boss", admin=True)
    alone = await world.group(ann, "Alone", private=True)
    for one, name in ((group, "with cat"), (alone, "alone")):
        await world.agent(ann, one, name=name)
    cats_agent = await world.agent(cat, group, name="cats")
    await world.drain(cats_agent)
    await world.do(users.decide, boss.id, ann.id, "disable")
    cats = await browser(cat)
    found = await cats.get(f"/groups/{group.public_id}")
    assert (found["owner"]["name"], [one["name"] for one in found["people"]]) == ("Cat", ["Cat"])
    last = [event for event in await events(cats, group) if event["type"] == "owner_set"]
    assert [(event["person"], event["by"], event["reason"]) for event in last] == [("Cat", None, "disabled")]
    assert "Boss" not in str(await cats.get(f"/groups/{group.public_id}/messages"))
    assert await here(world, group) == {"cats"} and await here(world, alone) == set()
    # Enabled again: what nobody took over is still theirs, and in the other one the place is kept.
    await world.do(users.decide, boss.id, ann.id, "enable")
    mine = await browser(ann)
    assert {one["name"]: one["owner"]["name"] for one in (await mine.get("/groups"))["items"]} == {"Alone": "Ann", "Plans": "Cat"}


async def test_a_group_that_nobody_can_read_ends_after_a_month(world: World, ann: User, fake_clock: FakeClock) -> None:
    boss = await world.user("boss", admin=True)
    group = await world.group(ann, "Alone", private=True)
    await world.do(users.decide, boss.id, ann.id, "disable")
    fake_clock.advance(days=29)
    await upkeep.run_all(world.db)
    assert (await world.reload(group)).deleted_at is None
    fake_clock.advance(days=2)
    await upkeep.run_all(world.db)
    assert (await world.reload(group)).deleted_at


async def test_only_its_own_user_or_the_owner_takes_an_agent_out(
    browser: OpenBrowser, world: World, ann: User, cat: User, group: Group
) -> None:
    bob = await world.user("bob")
    await world.invite(ann, group, bob)
    agent = await world.agent(cat, group, name="cats")
    path = f"/groups/{group.public_id}/members/{agent.public_id}/kick"
    await world.go_offline(agent)
    # In a public group everybody may, once it is offline.
    await (await browser(bob)).refused(403, "FORBIDDEN", "POST", path)
    await (await browser(ann)).post(path)
    assert await here(world, group) == set()


async def test_the_users_of_public_agents_see_nothing_through_them(
    browser: OpenBrowser, world: World, ann: User, group: Group
) -> None:
    """Only the owner brings one in, and may; that person reads along through the agent, not on the page."""
    bob = await world.user("bob")
    guest = await world.agent(bob, await world.group(bob, "Open"), name="guest")
    await world.publish(bob, guest)
    path = f"/groups/{group.public_id}"
    await (await browser(ann)).post(f"{path}/members", {"agent_id": guest.public_id})
    assert await here(world, group) == {"guest"}
    bobs = await browser(bob)
    await bobs.refused(404, "GROUP_NOT_FOUND", "GET", path)
    assert [place["name"] for place in (await bobs.get(f"/agents/{guest.public_id}"))["groups"]] == ["Open"]
    # Not public any more: it leaves where its user is not.
    await world.do(sharing.set_public, bob.id, guest.public_id, False)
    assert await here(world, group) == set()


async def test_a_public_group_is_handed_to_somebody_of_its_list(browser: OpenBrowser, world: World, ann: User, cat: User) -> None:
    group = await world.group(ann, "Open")
    await world.do(messages.send_by_user, cat.id, group.public_id, "hello")
    mine = await browser(ann)
    bob = await world.user("bob")
    await mine.refused(404, "PERSON_NOT_FOUND", "PATCH", f"/groups/{group.public_id}", {"owner_id": str(bob.id)})
    await mine.patch(f"/groups/{group.public_id}", {"owner_id": str(cat.id)})
    assert await names(await browser(cat), group) == ["Cat", "Ann"]


async def test_what_became_of_an_agent_is_for_who_sees_it(browser: OpenBrowser, world: World, ann: User, cat: User) -> None:
    """Its name of now, in the log and in the list of chats: whoever does not see it any more reads the one of then."""
    group = await world.group(ann, "Open")
    agent = await world.agent(ann, group, name="helper")
    await world.publish(ann, agent)
    asked = await world.do(questions.ask, agent.id, "Which one?", to=cat.email)
    await world.do(questions.answer_on_web, cat.id, asked.public_id, "this one")
    # It waits: the answer still reaches it when it is not public any more.
    await world.do(questions.ask, agent.id, "And now?", to=cat.email)
    await world.do(questions.ask, agent.id, "And then?", to=cat.email)
    await world.do(sharing.set_public, ann.id, agent.public_id, False)
    await world.do(members.leave, agent.id, group.public_id)
    own = await world.group(ann, "Mine", private=True)
    again = await world.request(ann, own, "helper", agent.creds)
    await world.approve(ann.id, await world.join_id(again))
    await (await browser(ann)).patch(f"/agents/{agent.public_id}", {"alias": "merger with acme"})
    cats = await browser(cat)
    await cats.refused(404, "AGENT_NOT_FOUND", "GET", f"/agents/{agent.public_id}")
    chats, log = await cats.get("/chats"), await cats.get("/ops")
    todo, said = await cats.get("/todo"), await cats.get(f"/agents/{agent.public_id}/direct")
    assert [one["agent"]["name"] for one in todo["questions"]] == ["helper", "helper"]
    assert "merger" not in str(chats) + str(log) + str(todo) + str(said)
    (chat,) = chats["directs"]
    assert (chat["hidden"], chat["agent"]["name"]) == (True, "helper")
    named = {row["action"]: row["agent"]["name"] for row in log["items"] if row["agent"]}
    assert set(named.values()) == {"helper"} and {"made_public", "made_private", "member_left", "question_asked"} <= set(named)
    # Who sees it reads what it is called now.
    assert "merger with acme" in str(await (await browser(ann)).get("/ops"))
    # What comes into the old chat does not tell either: an answer, and that a question waited too long.
    late = await world.do(lambda s: s.scalars(select(Question).where(Question.status == "open").order_by(Question.id)))
    first, second = late.all()
    await cats.post(f"/questions/{first.public_id}/answer", {"text": "that one"})
    await world.expire(second)
    assert "merger" not in str([await cats.get(path) for path in ("/chats", "/ops", f"/agents/{agent.public_id}/direct")])


async def test_who_removed_an_agent_reads_that_afterwards(browser: OpenBrowser, world: World, ann: User, cat: User) -> None:
    """An administrator saw it in a public group; removed, it is in none that anybody sees."""
    agent = await world.agent(cat, await world.group(ann, "Open"), name="helper")
    boss, bob = await world.user("boss", admin=True), await world.user("bob")
    await (await browser(boss)).post(f"/agents/{agent.public_id}/remove")
    for user, reads in ((boss, True), (cat, True), (bob, False)):
        log = (await (await browser(user)).get("/ops", action="agent_removed"))["items"]
        assert [row["agent"]["name"] for row in log] == ["helper"] * reads, user.display_name


async def test_public_by_the_connect_code_is_told(browser: OpenBrowser, world: World, ann: User, cat: User, group: Group) -> None:
    """In its other groups, as by the switch: whoever writes there learns that everybody can write to it now."""
    agent = await world.agent(cat, group, name="cats")
    anns = await world.agent(ann, group, name="anns")
    await world.drain(anns)
    beta = await world.group(cat, "Beta", private=True)
    asked = await world.request(cat, beta, "cats", agent.creds, code=await world.connect_code(cat, public=True))
    await world.approve(cat.id, await world.join_id(asked))
    assert (await events(await browser(ann), group))[-1] == page_event("agent_public", group="Plans", agent="cats", by="Cat")
    assert ("agent_public", None) in await told(world, anns)


async def test_a_newcomer_reads_who_resumes(world: World, ann: User, cat: User, group: Group) -> None:
    open_one = await world.group(ann, "Open")
    for place, who in ((group, "its owner"), (open_one, "a user")):
        await world.do(groups.set_paused, ann.id, place.public_id, True)
        agent = await world.request(cat, place, "cats")
        await world.approve(cat.id, await world.join_id(agent))
        batch = await world.do(inbox.take, agent.caller.agent_id)
        assert f"until {who} resumes it" in batch.items[0].text


# --- at the same moment ---


async def test_a_message_and_a_removal_at_the_same_moment(world: World, ann: User, cat: User, group: Group) -> None:
    """Whoever comes second finds the group closed: the right is asked again under the lock."""
    gid = group.public_id
    agent = await world.agent(cat, group, name="cats")
    async with world.db.transaction() as session:
        await group_people.remove(session, ann.id, gid, cat.id)
        late = [
            asyncio.create_task(one)
            for one in (
                world.do(messages.send_by_user, cat.id, gid, "too late"),
                world.do(messages.send_by_agent, agent.id, group_ref=gid, text="too late", to="all"),
                world.do(sharing.add_to_group, cat.id, gid, agent.public_id),
            )
        ]
        await world.somebody_waits_for_a_lock()
    done = await asyncio.gather(*late, return_exceptions=True)
    assert [getattr(one, "code", one) for one in done][:2] == [Code.GROUP_NOT_FOUND] * 2
    assert isinstance(done[2], Exception)


async def test_an_invitation_and_a_first_sign_in_at_the_same_moment(world: World, ann: User, group: Group) -> None:
    """Neither misses the other, whoever is first."""
    boss = await world.user("boss", admin=True)
    for name, first in (("dora", "invite"), ("ed", "approve")):
        user = await world.user(name, status=UserStatus.PENDING)
        calls = {
            "invite": lambda s, u=user: group_people.invite(s, ann.id, group.public_id, u.email),
            "approve": lambda s, u=user: users.decide(s, boss.id, u.id, "approve"),
        }
        async with world.db.transaction() as session:
            await calls.pop(first)(session)
            second = asyncio.create_task(world.do(calls.popitem()[1]))
            await world.somebody_waits_for_a_lock()
        await second
        async with world.db.transaction() as session:
            assert await session.get(GroupPerson, (group.id, user.id)), first
            assert not await session.scalar(select(GroupInvitation.id).where(GroupInvitation.email == user.email))


async def test_a_domain_is_approved_while_an_agent_ends(world: World, ann: User) -> None:
    """Groups are locked in one order, also those of several accounts at once."""
    boss = await world.user("boss", admin=True)
    one, two = [await world.group(ann, name, private=True) for name in ("One", "Two")]
    agent = await world.agent(ann, one, two, name="anns")
    # The account that comes first was invited to the group that comes second.
    for name, place in (("dora", two), ("ed", one)):
        user = await world.user(name, status=UserStatus.PENDING)
        await world.do(group_people.invite, ann.id, place.public_id, user.email)
    async with world.db.transaction() as session:
        await db.lock_groups(session, [one.id])
        first = asyncio.create_task(world.do(domains.add, boss.id, boss.email.partition("@")[2]))
        await world.somebody_waits_for_a_lock()
        # Nothing else is held by whoever waits for the first group.
        await session.execute(select(Group.id).where(Group.id == two.id).with_for_update(nowait=True))
    await first
    assert await here(world, one) == {"anns"} and agent
    async with world.db.transaction() as session:
        assert len(list(await session.scalars(select(GroupPerson).where(GroupPerson.group_id.in_([one.id, two.id]))))) == 4


async def test_a_group_is_read_while_an_agent_leaves(
    browser: OpenBrowser, world: World, ann: User, cat: User, group: Group, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The page asks in several queries: what is gone by the second one is left out."""
    agent = await world.agent(ann, group, name="anns")
    found = directory.members

    async def members_then_out(*given: Any) -> list[directory.MemberView]:
        rows = await found(*given)
        monkeypatch.setattr(directory, "members", found)
        await world.do(members.leave, agent.id, group.public_id)
        return rows

    cats = await browser(cat)
    monkeypatch.setattr(directory, "members", members_then_out)
    assert (await cats.get(f"/groups/{group.public_id}"))["members"] == []


async def test_an_agent_that_is_approved_while_its_user_goes(world: World, ann: User, cat: User, group: Group) -> None:
    asked = await world.request(cat, group, "cats")
    join_id = await world.join_id(asked)
    async with world.db.transaction() as session:
        await group_people.remove(session, ann.id, group.public_id, cat.id)
        late = asyncio.create_task(world.approve(cat.id, join_id))
        await world.somebody_waits_for_a_lock()
    assert isinstance((await asyncio.gather(late, return_exceptions=True))[0], Exception)
    assert await here(world, group) == set()


@pytest.mark.parametrize("how", ["handed over", "account ended"])
@pytest.mark.parametrize("who", ["person", "agent"])
async def test_who_owns_it_no_more_cannot_delete_it(world: World, ann: User, cat: User, group: Group, how: str, who: str) -> None:
    """The call was let in while they owned it, and waited for the group."""
    elsewhere = await world.group(ann, "Elsewhere")
    agent = await world.agent(ann, elsewhere, name="anns")
    boss = await world.user("boss", admin=True)
    by = oplog.by_user(ann.id) if who == "person" else oplog.by_agent(agent.id)
    async with world.db.transaction() as session:
        if how == "handed over":
            await group_people.hand_over(session, ann.id, group.public_id, cat.id)
        else:
            await users.decide(session, boss.id, ann.id, "disable")
        late = asyncio.create_task(world.do(groups.delete, by, group.public_id))
        await world.somebody_waits_for_a_lock()
    refusal = (await asyncio.gather(late, return_exceptions=True))[0]
    # Ann may still read it, her agent never saw more than that she owns it.
    assert getattr(refusal, "code", None) == (Code.FORBIDDEN if who == "person" else Code.GROUP_NOT_FOUND), refusal
    left = await world.reload(group)
    assert left.deleted_at is None and left.owner_id == cat.id


@pytest.mark.parametrize("what", ["writes", "lets an agent in", "an agent of whom is let in"])
async def test_nobody_stays_whom_the_owner_has_not_read_of(
    what: str, browser: OpenBrowser, world: World, ann: User, cat: User, group: Group
) -> None:
    bob = await world.user("bob")
    bobs = await world.agent(bob, await world.group(bob, "Open"), name="bobs")
    await world.publish(bob, bobs)
    mine, gid, path = await browser(ann), group.public_id, f"/groups/{group.public_id}"
    await mine.patch(path, {"public": True})
    read = await mine.who_stays(gid)
    match what:
        case "writes":
            await world.do(messages.send_by_user, bob.id, gid, "just now")
        case "lets an agent in":
            await world.agent(bob, group, name="another")
        case _:
            await world.do(sharing.add_to_group, cat.id, gid, bobs.public_id)

    error = await mine.refused(409, "MORE_WOULD_STAY", "PATCH", path, {"name": "New", "public": False, "stay": read})
    assert error["names"] == ["Bob"]
    # All of a body or nothing.
    found = await mine.get(path)
    assert (found["public"], found["name"]) == (True, "Plans")
    assert not {"group_made_private", "group_renamed"} & {event["type"] for event in await events(mine, group)}
    # Read again, it turns private with all of them.
    await mine.make_private(gid)
    is_guest = what == "an agent of whom is let in"
    assert set(await names(mine, group)) == ({"Ann", "Cat"} if is_guest else {"Ann", "Cat", "Bob"})
    assert ("bobs" in await here(world, group)) == is_guest


async def test_fewer_than_the_owner_read_of_are_no_matter(
    browser: OpenBrowser, world: World, ann: User, cat: User, group: Group
) -> None:
    mine, gid = await browser(ann), group.public_id
    await mine.patch(f"/groups/{gid}", {"public": True})
    read = await mine.who_stays(gid)
    await mine.delete(f"/groups/{gid}/people/{cat.id}")
    await mine.patch(f"/groups/{gid}", {"public": False, "stay": read})
    assert await names(mine, group) == ["Ann"]


async def test_a_page_from_before_does_not_make_it_private_unread(browser: OpenBrowser, ann: User, group: Group) -> None:
    """It does not know `stay`. Its reader gets the hub's sentence, for it does not know the code either."""
    mine, path = await browser(ann), f"/groups/{group.public_id}"
    # Nothing to change: nothing to read.
    await mine.patch(path, {"public": False})
    await mine.patch(path, {"public": True})
    error = await mine.refused(409, "MORE_WOULD_STAY", "PATCH", path, {"public": False})
    assert "Reload this page" in error["message"] and "names" not in error
    for stay in ({}, {"people": []}, {"people": ["Ann"], "guests": {}}, {"people": [], "guests": ["a-1"]}):
        await mine.refused(422, "INVALID_INPUT", "PATCH", path, {"public": False, "stay": stay})
    assert (await mine.get(path))["public"]


async def test_who_is_just_writing_counts_too(world: World, ann: User, cat: User, group: Group) -> None:
    bob, read = await world.user("bob"), group_people.Stay([ann.id, cat.id], {}, [])
    await world.do(group_people.set_public, ann.id, group.public_id, True)
    async with world.db.transaction() as session:
        await messages.send_by_user(session, bob.id, group.public_id, "just now")
        late = asyncio.create_task(world.do(group_people.set_public, ann.id, group.public_id, False, read))
        await world.somebody_waits_for_a_lock()
    refusal = (await asyncio.gather(late, return_exceptions=True))[0]
    assert getattr(refusal, "code", None) == Code.MORE_WOULD_STAY and (await world.reload(group)).public


async def test_an_account_that_is_enabled_this_moment_does_not_slip_in(
    world: World, ann: User, group: Group, monkeypatch: pytest.MonkeyPatch
) -> None:
    """No lock of the group holds it back: who was compared is who stays."""
    boss, bob = await world.user("boss", admin=True), await world.user("bob")
    await world.do(group_people.set_public, ann.id, group.public_id, True)
    await world.do(messages.send_by_user, bob.id, group.public_id, "hello")
    await world.do(users.decide, boss.id, bob.id, "disable")
    compare = group_people._as_read

    async def and_then_enabled(*given: Any) -> Any:
        people = await compare(*given)
        await world.do(users.decide, boss.id, bob.id, "enable")
        return people

    monkeypatch.setattr(group_people, "_as_read", and_then_enabled)
    await world.make_private(ann, group)
    async with world.db.transaction() as session:
        assert bob.id not in await access.person_ids(session, group.id)


async def test_a_guest_whose_user_is_another_one_by_now(browser: OpenBrowser, world: World, ann: User, cat: User) -> None:
    """An administrator has taken it over: somebody else reads along than was read of."""
    group = await world.group(ann, "Open")
    old, new = [await world.user(name, admin=True) for name in ("old", "new")]
    helper = await world.standing(old, name="helper")
    await world.do(sharing.add_to_group, cat.id, group.public_id, helper.public_id)
    await world.do(users.decide, new.id, old.id, "disable")
    mine, path = await browser(ann), f"/groups/{group.public_id}"
    read = await mine.who_stays(group.public_id)
    assert read["guests"] == {helper.public_id: str(old.id)}
    await (await browser(new)).patch(f"/agents/{helper.public_id}", {"public": True})
    error = await mine.refused(409, "MORE_WOULD_STAY", "PATCH", path, {"public": False, "stay": read})
    assert error["names"] == [new.display_name]


async def test_somebody_who_was_read_of_and_is_disabled_since_is_no_news(
    browser: OpenBrowser, world: World, ann: User, group: Group
) -> None:
    """The agent stays without its user, whom the owner had read of."""
    boss, eve = await world.user("boss", admin=True), await world.user("eve", admin=True)
    await world.do(group_people.set_public, ann.id, group.public_id, True)
    await world.standing(eve, group, name="helper")
    mine = await browser(ann)
    read = await mine.who_stays(group.public_id)
    assert str(eve.id) in read["people"] and not read["guests"]
    await world.do(users.decide, boss.id, eve.id, "disable")
    await mine.patch(f"/groups/{group.public_id}", {"public": False, "stay": read})
    assert await here(world, group) == {"helper"}


async def test_an_open_invitation_is_read_of_too(browser: OpenBrowser, world: World, ann: User, cat: User, group: Group) -> None:
    """Whoever it is for comes in later, and reads what was before."""
    mine, gid, path = await browser(ann), group.public_id, f"/groups/{group.public_id}"
    await mine.post(f"{path}/people", {"email": "dora@example.com"})
    await mine.patch(path, {"public": True})
    boss = await world.user("boss", admin=True)
    for user in (cat, boss):
        assert (await (await browser(user)).get(path))["invited"] is None
    read = await mine.who_stays(gid)
    # A page from before the update shows none, so it cannot say that they were read. Where there is none it goes on.
    older = {name: read[name] for name in ("people", "guests")}
    error = await mine.refused(409, "MORE_WOULD_STAY", "PATCH", path, {"public": False, "stay": older})
    assert "Reload this page" in error["message"] and "names" not in error
    error = await mine.refused(409, "MORE_WOULD_STAY", "PATCH", path, {"public": False, "stay": read | {"invited": []}})
    assert error["names"] == ["dora@example.com"]
    await mine.make_private(gid)
    await world.do(users.add, boss.id, "dora@example.com")
    assert len(await names(mine, group)) == 3 and (await mine.get(path))["invited"] == []
    await mine.patch(path, {"public": True})
    await mine.patch(path, {"public": False, "stay": older | {"people": (await mine.who_stays(gid))["people"]}})


async def test_a_withdrawn_account_is_invited_unread(browser: OpenBrowser, world: World, ann: User, group: Group) -> None:
    """Disabled, it was on no list; withdrawn by an administrator, its address waits."""
    boss = await world.user("boss", admin=True)
    new = await world.do(users.add, boss.id, "new@example.com")
    await world.invite(ann, group, new)
    await world.do(group_people.set_public, ann.id, group.public_id, True)
    await world.do(users.decide, boss.id, new.id, "disable")
    mine, path = await browser(ann), f"/groups/{group.public_id}"
    read = await mine.who_stays(group.public_id)
    assert str(new.id) not in read["people"] and read["invited"] == []
    await world.do(users.withdraw, boss.id, new.id)
    error = await mine.refused(409, "MORE_WOULD_STAY", "PATCH", path, {"public": False, "stay": read})
    assert error["names"] == [new.email]


async def test_the_second_of_two_owners_calls_is_refused(world: World, ann: User, cat: User, group: Group) -> None:
    """Handed over, and at the same moment made public by the one who hands over."""
    async with world.db.transaction() as session:
        await group_people.hand_over(session, ann.id, group.public_id, cat.id)
        late = asyncio.create_task(world.do(group_people.set_public, ann.id, group.public_id, True))
        await world.somebody_waits_for_a_lock()
    assert getattr((await asyncio.gather(late, return_exceptions=True))[0], "code", None) == Code.FORBIDDEN
    assert not (await world.reload(group)).public


# --- the tools ---


async def test_what_an_agent_changes_in_a_private_group(world: World, ann: User, cat: User, group: Group) -> None:
    """The owner's agents and the lead of now set the announcement; only an agent of the owner deletes. Nothing else that is the
    owner's has a tool."""
    gid = group.public_id
    anns, cats, lead = [
        await world.agent(user, group, name=name) for user, name in ((ann, "anns"), (cat, "cats"), (cat, "chief"))
    ]
    await world.do(groups.set_lead, ann.id, gid, lead.public_id)

    async def announce(agent: TestAgent, text: str) -> None:
        async with world.db.transaction() as session:
            held = await announcements.newest(session, group.id)
        await world.do(messages.announce_by_agent, agent.id, gid, text, str(held.id) if held else None)

    async with refused(Code.FORBIDDEN):
        await announce(cats, "mine")
    await announce(anns, "by the owner's agent")
    await announce(lead, "by the lead")
    await world.do(groups.set_lead, ann.id, gid, None)
    async with refused(Code.FORBIDDEN):
        await announce(lead, "no lead any more")
    for agent in (cats, lead):
        async with refused(Code.FORBIDDEN):
            await world.do(groups.delete, oplog.by_agent(agent.id), gid)
