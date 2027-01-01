"""An alias of a session agent: one for everybody, in all its groups; it and the own name find that agent and no other."""

import asyncio

import pytest
from sqlalchemy import select

from app import clock
from app.errors import Code, DomainError
from app.events import EventHub
from app.models import Agent, File, Group, Membership, MemberStatus, Message, OpLog, User
from app.services import (
    aliases,
    calls,
    directory,
    files,
    groups,
    history,
    identity,
    inbox,
    joins,
    members,
    messages,
    questions,
    standing,
    waits,
)
from app.services.access import Person
from app.services.identity import Credentials
from app.settings import Settings
from app.texts import Event
from app.waiting import Ended, hold
from tests.support import EVENT_FACTS, FakeClock, TestAgent, World, refused


async def give(world: World, user: User, agent: TestAgent, alias: str | None) -> Agent:
    return await world.do(aliases.set_alias, user.id, agent.public_id, alias)


async def names_in(world: World, group: Group) -> list[tuple[str, str | None]]:
    return [(m.name, m.own_name) for m in await world.do(directory.members, group.id)]


async def open_names(world: World, group: Group) -> list[str]:
    """All that a member or a request goes by, one after the other."""
    here = (Membership.group_id == group.id) & Membership.status.in_([MemberStatus.ACTIVE, MemberStatus.PENDING])
    rows = await world.do(lambda s: s.execute(select(Membership.name, Membership.own_name).where(here)))
    return [one for row in rows for one in row if one]


async def reached(world: World, sender: TestAgent, group: Group, to: str) -> tuple[str | None, str | None]:
    """Who gets a message to that name: the agent's id, and what it is called in the message."""
    message = (await world.send(sender, group, f"to {to} at {clock.now()}", to=to)).message
    agent = await world.do(lambda s: s.get_one(Agent, message.to_agent_id))
    return agent.public_id, message.to_name


async def nobody(world: World, sender: TestAgent, group: Group, to: str) -> None:
    async with refused(Code.TARGET_NOT_FOUND):
        await world.send(sender, group, "hello", to=to)


async def aliased(world: World) -> list[Message]:
    query = select(Message).where(Message.event["type"].astext == Event.ALIASED).order_by(Message.id)
    return list(await world.do(lambda s: s.scalars(query)))


async def test_the_alias_comes_first_and_the_own_name_still_reaches_it(world: World) -> None:
    ann = await world.user()
    one, two = await world.group(ann, "One"), await world.group(ann, "Two")
    api = await world.agent(ann, one, two, name="api-dev")
    web = await world.agent(ann, one, two, name="web")
    await world.do(groups.set_lead, ann.id, one.public_id, api.public_id)
    await world.send(api, one, "before")
    await world.drain(web)

    agent = await give(world, ann, api, "  後端 ")
    assert (agent.name, agent.own_name) == ("後端", "api-dev")
    for group in (one, two):
        assert set(await names_in(world, group)) == {("後端", "api-dev"), ("web", None)}
        for to in ("後端", "api-dev", "API-Dev", api.public_id):
            assert await reached(world, web, group, to) == (api.public_id, "後端")
    assert await reached(world, web, one, "lead") == (api.public_id, "後端")
    # What it writes now carries the alias; what it wrote before keeps the name of then.
    await world.send(api, one, "after")
    said = select(Message.body, Message.sender_name).where(Message.sender_agent_id == api.id).order_by(Message.id)
    assert (await world.do(lambda s: s.execute(said))).all() == [("before", "api-dev"), ("after", "後端")]

    # Each group is told once, as data the page can word.
    told = await aliased(world)
    assert [m.group_id for m in told] == [one.id, two.id] or [m.group_id for m in told] == [two.id, one.id]
    for message in told:
        event = message.event or {}
        assert all(event[{"agent": "name"}.get(fact, fact)] for fact in EVENT_FACTS["aliased", "set"])
        assert (event["name"], event["old_name"], event["own_name"], event["by"]) == ("後端", "api-dev", "api-dev", "Ann")
        assert f'agent {api.public_id} ("後端")' in message.body and f"group {event['group_id']} (" in message.body
    row = await world.do(lambda s: s.scalar(select(OpLog).where(OpLog.action == "alias_set")))
    assert row and (row.detail, row.agent_id, row.actor_user_id) == ({"name": "後端", "old_name": "api-dev"}, api.id, ann.id)
    # Found by both, in lists and in the history.
    for query in ("後端", "api-d"):
        assert [v.agent.public_id for v in await world.do(directory.list_agents, Person(ann.id), text=query)] == [api.public_id]
        found = await world.do(history.search, ann.id, text=query, kind="system")
        assert len([i for i in found.items if (i.message.event or {})["type"] == "aliased"]) == 2

    # The same again changes nothing and tells nobody.
    await give(world, ann, api, "後端")
    assert len(await aliased(world)) == 2


async def test_another_alias_and_none(world: World) -> None:
    """An alias that is gone reaches nobody, and is free at once: the next session can take over a role."""
    ann = await world.user()
    group = await world.group(ann)
    old, new = await world.agent(ann, group, name="claude-1"), await world.agent(ann, group, name="claude-2")
    web = await world.agent(ann, group, name="web")
    await give(world, ann, old, "backend")
    await give(world, ann, old, "archive")
    await nobody(world, web, group, "backend")
    assert await reached(world, web, group, "archive") == (old.public_id, "archive")
    await give(world, ann, new, "backend")
    await world.drain(web)
    assert await reached(world, web, group, "backend") == (new.public_id, "backend")
    # Null, or its own name.
    assert (await give(world, ann, old, None)).own_name is None
    assert (await give(world, ann, new, "claude-2")).own_name is None
    assert await names_in(world, group) == [("claude-1", None), ("claude-2", None), ("web", None)]
    await nobody(world, web, group, "backend")
    told = await aliased(world)
    assert [(m.event or {})["reason"] for m in told] == ["set", "set", "set", "removed", "removed"]
    # A name of its own goes on reaching it, an alias that it had does not: the line says which it was.
    gone = '"backend", which does not reach it any more. Everybody'
    assert [gone in m.body for m in told] == [False, True, False, False, False]
    await give(world, ann, new, None)
    assert len(await aliased(world)) == 5


async def test_a_name_that_went_to_another_agent(world: World) -> None:
    """Whoever has not been told means the one before, or the new one: nothing goes out until it says which, by an id."""
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="api-old"), await world.agent(ann, group, name="api-new")
    web = await world.agent(ann, group, name="web")
    await give(world, ann, a, "backend")
    await world.send(a, group, "Tell me yes and I drop t1", to="web")
    await world.drain(web)
    await give(world, ann, a, None)
    async with refused(Code.TARGET_NOT_FOUND) as nobody_now:
        await world.send(web, group, "Yes, drop t1.", to="Backend")
    assert f'It was the name of {a.public_id} ("api-old")' in nobody_now.error.message
    await give(world, ann, b, "backend")

    def both(error: DomainError) -> bool:
        return f'It is {b.public_id} ("backend"); before, it was {a.public_id} ("api-old").' in error.message

    async with refused(Code.INVALID_TARGET) as refusal:
        await world.send(web, group, "Yes, drop t1.", to="backend")
    assert both(refusal.error)
    async with refused(Code.INVALID_TARGET) as refusal:
        await world.do(files.share, web.id, name="a.txt", size=1, to="backend", group_ref=group.public_id)
    assert both(refusal.error)
    assert [i.text for i in await world.drain(b) if i.kind != "system"] == []
    # The one that lost it is asked back as well, and the one that got it learns that the name means itself.
    async with refused(Code.INVALID_TARGET) as refusal:
        await world.send(a, group, "hello", to="backend")
    assert f'It is {b.public_id} ("backend"); before, it was you.' in refusal.error.message
    # By an id, by the own name and by a name that nobody lost it goes as always.
    assert await reached(world, web, group, a.public_id) == (a.public_id, "api-old")
    assert await reached(world, web, group, "api-new") == (b.public_id, "backend")
    # Once told, the name is enough.
    await world.take(web)
    assert await reached(world, web, group, "backend") == (b.public_id, "backend")

    # Through several hands, one of which is not in the group any more: all of them are named.
    c = await world.agent(ann, group, name="api-three")
    await world.drain(web)
    await give(world, ann, b, "archive")
    await give(world, ann, a, "backend")
    await give(world, ann, a, None)
    await give(world, ann, c, "backend")
    await world.do(members.leave, a.id, group.public_id)
    async with refused(Code.INVALID_TARGET) as refusal:
        await world.send(web, group, "hello", to="backend")
    assert f'was {b.public_id} ("archive"), {a.public_id} (not in this group any more).' in refusal.error.message
    # Back with the one that had it: who had it in between is no matter for the one that comes after.
    newcomer = await world.agent(ann, group, name="late")
    assert await reached(world, newcomer, group, "backend") == (c.public_id, "backend")


@pytest.mark.parametrize("wanted", ["web", "WEB", "wеb", "front", "Front", "waiting"])
async def test_a_name_that_somebody_has_in_one_of_its_groups_is_refused(world: World, wanted: str) -> None:
    """A name, an alias, the own name behind an alias, one that only looks the same, one of a request that waits."""
    ann = await world.user()
    one, two = await world.group(ann, "One"), await world.group(ann, "Two")
    api = await world.agent(ann, one, two, name="api")
    web = await world.agent(ann, two, name="web")
    await give(world, ann, web, "front")
    await world.request(ann, two, "waiting")
    async with refused(Code.NAME_TAKEN) as refusal:
        await give(world, ann, api, wanted)
    facts = refusal.error.data
    if wanted == "waiting":
        # No page shows an agent before its approval.
        assert facts == {"field": "alias", "group": "Two", "agent": "waiting", "own_name": None}
    else:
        way_out = "alias" if wanted.lower() == "front" else "remove"
        expected = {"field": "alias", "group": "Two", "agent": "front", "own_name": "web"}
        assert facts == expected | {"agent_id": web.public_id, "way_out": way_out}
        # A colleague hears who has it, not what to do about it.
        bob = await world.user("bob")
        theirs = await world.agent(bob, two, name="theirs")
        async with refused(Code.NAME_TAKEN) as refusal:
            await give(world, bob, theirs, wanted)
        assert refusal.error.data == expected | {"agent_id": web.public_id}
    # In no group, not in the first one either.
    assert await names_in(world, one) == [("api", None)]
    assert (await world.do(lambda s: s.get_one(Agent, api.id))).own_name is None
    # Elsewhere the same name is nobody's business.
    await world.do(members.leave, api.id, two.public_id)
    assert (await give(world, ann, api, wanted)).name == wanted


async def test_names_no_alias_may_be(world: World) -> None:
    ann, boss = await world.user(), await world.user("boss", admin=True)
    group = await world.group(ann)
    api = await world.agent(ann, group, name="api")
    await world.standing(boss, name="Helper")
    for wanted in ("helper", "H-e-l-p-e-r", "Неlper"):
        async with refused(Code.NAME_TAKEN) as refusal:
            await give(world, ann, api, wanted)
        assert refusal.error.data == {"field": "alias"}
    for wanted in (
        "",
        "all",
        "Lead",
        "user",
        "群主",
        "全群",
        "大家",
        "你",
        "Anser",
        "雁書",
        "管理員",
        "a-7qk2m9xd",
        "x@example.com",
        "a\u200bb",
        "x" * 41,
    ):
        async with refused(Code.INVALID_INPUT) as refusal:
            await give(world, ann, api, wanted)
        assert refusal.error.data["field"] == "alias"
    async with refused(Code.SECRET_IN_MESSAGE):
        await give(world, ann, api, (await world.connect_code(ann)))


async def test_who_may_give_one(world: World) -> None:
    ann, bob, boss = await world.user(), await world.user("bob"), await world.user("boss", admin=True)
    group = await world.group(ann)
    api = await world.agent(ann, group, name="api")
    async with refused(Code.FORBIDDEN):
        await give(world, bob, api, "mine")
    assert (await give(world, boss, api, "by the boss")).name == "by the boss"
    helper = await world.standing(boss, group)
    async with refused(Code.INVALID_TARGET):
        await give(world, boss, helper, "h")
    async with refused(Code.AGENT_NOT_FOUND):
        await world.do(aliases.set_alias, ann.id, "a-nobody22", "x")
    waiting = (await world.request(ann, group, "new")).caller
    async with refused(Code.NOT_APPROVED):
        await world.do(aliases.set_alias, ann.id, waiting.public_id, "x")
    await world.do(members.remove_agent, ann.id, api.public_id)
    async with refused(Code.AGENT_REMOVED):
        await give(world, ann, api, "x")


async def test_a_later_join(world: World) -> None:
    """The alias goes along. Where it is taken it gets a number, like any name: a join is never refused for a name."""
    ann = await world.user()
    one, two = await world.group(ann, "One"), await world.group(ann, "Two")
    api = await world.agent(ann, one, name="api-dev")
    await world.agent(ann, two, name="backend")
    await world.agent(ann, two, name="api-dev")
    await give(world, ann, api, "backend")
    asked = await world.request(ann, two, "api-dev", api.creds)
    assert asked.name == "backend-2"
    [card] = await world.do(joins.pending_for, ann.id)
    assert (card.membership.name, card.membership.own_name) == ("backend-2", "api-dev-2")
    await world.approve(ann.id, card.membership.id)
    web = await world.agent(ann, two, name="web")
    assert (
        await reached(world, web, two, "backend-2") == await reached(world, web, two, "api-dev-2") == (api.public_id, "backend-2")
    )
    # Nobody else gets a name it is found by, in the group where it has it.
    names = [(await world.request(ann, one, wanted)).name for wanted in ("backend", "API-dev", "Backend", "\u0430pi-dev")]
    assert names == ["backend-2", "API-dev-2", "Backend-3", "\u0430pi-dev-3"]


async def test_an_alias_is_no_name_of_its_own(world: World) -> None:
    """An agent joins under what it read that it is called. That made an alias it had lost its name again, beside the agent
    that has the alias now."""
    ann = await world.user()
    one, two = await world.group(ann, "One"), await world.group(ann, "Two")
    old, new = await world.agent(ann, one, name="api-old"), await world.agent(ann, one, name="api-new")
    web = await world.agent(ann, two, name="web")
    await give(world, ann, old, "backend")
    await give(world, ann, old, None)
    await give(world, ann, new, "backend")
    for agent in (old, new):
        await world.approve(ann.id, await world.join_id(await world.request(ann, two, "Backend", agent.creds)))
    assert await names_in(world, two) == [("web", None), ("api-old", None), ("backend", "api-new")]
    assert await reached(world, web, two, "backend") == (new.public_id, "backend")
    assert (await world.do(lambda s: s.get_one(Agent, old.id))).name == "api-old"

    # Nor is the number that a group put behind it, also after the alias is gone.
    three, four = await world.group(ann, "Three"), await world.group(ann, "Four")
    await world.agent(ann, three, name="backend")
    asked = await world.request(ann, three, "api-new", new.creds)
    assert asked.name == "backend-2"
    await world.approve(ann.id, await world.join_id(asked))
    assert (await world.request(ann, four, "backend-2", new.creds)).name == "backend"
    await give(world, ann, new, None)
    five = await world.group(ann, "Five")
    assert (await world.request(ann, five, "backend-2", new.creds)).name == "api-new"
    # Another name is its new own one, as ever.
    assert (await world.request(ann, await world.group(ann, "Six"), "api-newest", new.creds)).name == "api-newest"


async def test_the_own_name_as_an_alias(world: World) -> None:
    """In a group that had put a number behind it, or knows the agent by another name, it is an alias like any other."""
    ann = await world.user()
    one, two = await world.group(ann, "One"), await world.group(ann, "Two")
    other = await world.agent(ann, two, name="api-dev")
    api = await world.agent(ann, one, two, name="api-dev")
    assert await names_in(world, two) == [("api-dev", None), ("api-dev-2", None)]
    async with refused(Code.NAME_TAKEN):
        await give(world, ann, api, "api-dev")
    await world.do(members.leave, other.id, two.public_id)
    agent = await give(world, ann, api, "api-dev")
    assert (agent.name, agent.own_name) == ("api-dev", "api-dev")
    assert await names_in(world, two) == [("api-dev", "api-dev-2")]
    # Only the group where something changed is told, and both names go on there.
    [told] = await aliased(world)
    assert told.group_id == two.id and "does not reach it any more" not in told.body
    row = await world.do(lambda s: s.scalar(select(OpLog).where(OpLog.action == "alias_set")))
    # The log is read by people who do not see that group.
    assert row and row.detail == {"name": "api-dev", "old_name": "api-dev"}
    assert (await give(world, ann, api, None)).own_name is None
    assert await names_in(world, two) == [("api-dev-2", None)]


async def test_other_marks_are_no_other_name(world: World) -> None:
    """The one before still finds it, and nobody reads that it does not."""
    ann = await world.user()
    group = await world.group(ann)
    agent, other = await world.agent(ann, group, name="bot"), await world.agent(ann, group, name="other")
    for alias in ("Ann\u2019s web", "Ann's web"):
        await give(world, ann, agent, alias)
    assert '"Ann\u2019s web". Everybody' in (await aliased(world))[-1].body
    assert (await world.send(other, group, "x", to="Ann\u2019s web")).message.to_agent_id == agent.id
    named = await world.agent(ann, group, name="Bob's web")
    await give(world, ann, named, "Bob\u2019s web")
    await give(world, ann, named, None)
    assert 'removed "Bob\u2019s web". If that is you' in (await aliased(world))[-1].body


async def test_a_limit_an_hour(world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "aliases_per_agent", 2)
    ann = await world.user()
    group = await world.group(ann)
    api, web = await world.agent(ann, group, name="api"), await world.agent(ann, group, name="web")
    for alias in ("one", "one", "two"):  # the same again is none
        await give(world, ann, api, alias)
    async with refused(Code.RATE_LIMITED) as refusal:
        await give(world, ann, api, "three")
    assert refusal.error.data["retry_after"] > 3500
    # It can always be taken away, and others have a count of their own.
    assert (await give(world, ann, api, None)).name == "api"
    assert (await give(world, ann, web, "three")).name == "three"


async def test_an_open_question_is_from_who_it_is_now(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    api = await world.agent(ann, group, name="api-dev")
    for ref in (group.public_id, None):
        await world.do(questions.ask, api.id, group_ref=ref, text="Deploy?", options=[])
    await give(world, ann, api, "後端")
    asked = await world.do(questions.asked, ann.id)
    assert [q.agent_name for q in asked] == ["後端", "後端"]
    # Answered it is part of the record, like the messages of that time.
    for view in asked:
        await world.do(questions.answer_on_web, ann.id, view.question.public_id, "yes")
    assert [q.agent_name for q in await world.do(questions.asked, ann.id, None)] == ["api-dev", "api-dev"]


@pytest.mark.parametrize("called", ["api-dev", "後端", "api-new"])
async def test_leaving_and_joining_again(world: World, called: str) -> None:
    """Whatever it calls itself then: a session that learned its alias may use it as its name."""
    ann = await world.user()
    group = await world.group(ann)
    api = await world.agent(ann, group, name="api-dev")
    await give(world, ann, api, "後端")
    await world.do(members.leave, api.id, group.public_id)
    assert (await world.request(ann, group, called, api.creds)).name == "後端"
    own = "api-new" if called == "api-new" else "api-dev"
    asked = await world.do(lambda s: s.scalar(select(Membership).where(Membership.status == "pending")))
    assert asked and (asked.name, asked.own_name) == ("後端", own)
    # In that group alone: everywhere else it is called as before.
    agent = await world.do(lambda s: s.get_one(Agent, api.id))
    assert (agent.name, agent.own_name) == ("後端", "api-dev")
    # Also with the group it creates, and an alias given while the request waits.
    await world.request(ann, None, called, api.creds, new_group="New")
    await give(world, ann, api, "backend")
    waiting = await world.do(joins.pending_for, ann.id)
    assert [(v.membership.name, v.membership.own_name) for v in waiting] == [("backend", own)] * 2
    for view in waiting:
        await world.approve(ann.id, view.membership.id)
    assert [o.name for o in await world.do(directory.own_groups, api.id)] == ["backend"] * 2


async def test_recognised_again(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    lost = Credentials(session_id="s-1", brand="codex")
    api = await world.agent(ann, group, name="api-dev", session_id="s-1", brand="codex")
    await give(world, ann, api, "後端")
    asked = await world.ask_again(ann, lost)
    assert asked.caller.name == "後端"
    await give(world, ann, api, None)
    [card] = await world.do(joins.pending_for, ann.id)
    assert (card.membership.name, card.membership.own_name) == ("api-dev", None)
    await give(world, ann, api, "backend")
    await world.approve(ann.id, card.membership.id)
    assert await names_in(world, group) == [("backend", "api-dev")]


async def test_a_public_agent_takes_its_name(world: World) -> None:
    """Its name is reserved everywhere, over an alias and over an own name behind one."""
    ann, boss = await world.user(), await world.user("boss", admin=True)
    group = await world.group(ann)
    one, two = await world.agent(ann, group, name="hermes"), await world.agent(ann, group, name="two")
    web = await world.agent(ann, group, name="web")
    await give(world, ann, one, "first")
    await give(world, ann, two, "Helper")
    public = await world.standing(boss, group, name="helper")
    assert await names_in(world, group) == [("first", "hermes"), ("Helper-2", "two"), ("web", None), ("helper", None)]
    assert await reached(world, web, group, "Helper") == (public.public_id, "helper")
    await world.do(standing.rename, boss.id, public.public_id, "Hermes")
    assert (await names_in(world, group))[0] == ("first", "hermes-2")
    # `web` has not read yet that the agent it knew by that name has another one.
    async with refused(Code.INVALID_TARGET):
        await world.send(web, group, "hello", to="hermes")
    await world.drain(web)
    assert await reached(world, web, group, "hermes") == (public.public_id, "Hermes")
    # Without its alias it goes by the name that is left to it there.
    await give(world, ann, one, None)
    assert (await names_in(world, group))[0] == ("hermes-2", None)


async def test_it_wakes_nobody_and_comes_with_the_next_message(world: World, hub: EventHub, fake_clock: FakeClock) -> None:
    ann = await world.user()
    group = await world.group(ann)
    api, web = await world.agent(ann, group, name="api"), await world.agent(ann, group, name="web")
    caller = identity.caller_of(await world.do(lambda s: s.get_one(Agent, web.id)))
    waiting = asyncio.create_task(hold(world.db, hub, caller, 1.5))
    await asyncio.sleep(0.3)
    await give(world, ann, api, "backend")
    assert (await waiting).ended == Ended.TIMEOUT
    assert await world.do(inbox.unread, web.id) == inbox.Unread(0, 0)
    waiting = asyncio.create_task(hold(world.db, hub, caller, 10))
    await asyncio.sleep(0.3)
    await world.send(api, group, "hi", to="web")
    result = await waiting
    assert result.batch and [i.kind for i in result.batch.items] == ["system", "message"]
    assert result.batch.items[1].sender.name == "backend"
    # Shown and not confirmed, the message ends the next wait, and never the notice alone.
    assert (await world.do(waits.look, web.id, clock.now())).again
    await world.begin(web, result.batch.items[1].no)
    await give(world, ann, api, None)
    assert [i.kind for i in (await world.take(web)).items] == ["system"]
    assert not (await world.do(waits.look, web.id, clock.now())).mail


async def test_notices_hold_up_no_message(world: World) -> None:
    """However many wait: the message comes with the first batch, and what finds no room beside it comes with a later one."""
    ann = await world.user()
    group = await world.group(ann)
    web = await world.agent(ann, group, name="web")
    crowd = [await world.agent(ann, group, name=f"agent-{n}") for n in range(8)]
    for n, agent in enumerate(crowd * 3):
        await give(world, ann, agent, f"alias {n}")
    await world.send(crowd[0], group, "x" * 6600, to="web")
    batch = await world.take(web)
    kinds = [i.kind for i in batch.items]
    assert kinds.count("message") == 1 and kinds[-1] == "message" and not batch.more
    assert batch.size <= inbox.MAX_BYTES
    # The next one brings its message at once as well, and the oldest of the rest.
    await world.send(crowd[1], group, "short", to="web")
    after = await world.take(web, batch.last_no)
    assert after.items[-1].text == "short" and len(after.items) > 5 and not after.more
    first = batch.items[0].no
    assert after.items[0].no == first + len(kinds) - 1  # the notices in their order, none left out
    # Messages that find no room are more to fetch.
    for _ in range(3):
        await world.send(crowd[2], group, f"{_}" + "y" * 5000, to="web")
    full = await world.take(web, after.last_no)
    assert full.more and [i.kind for i in full.items].count("message") == 1
    # In the end nothing was lost.
    rest = await world.drain(web)
    numbers = sorted({i.no for i in (*batch.items, *after.items, *full.items, *rest)})
    assert numbers == list(range(first, first + 24 + 5))


async def test_a_notice_of_a_batch_that_was_lost_comes_again(world: World) -> None:
    """The number of the next batch confirms only what is in it."""
    ann = await world.user()
    group = await world.group(ann)
    api, web = await world.agent(ann, group, name="api"), await world.agent(ann, group, name="web")
    await give(world, ann, api, "backend")
    await world.send(api, group, "one", to="web")
    lost = await world.take(web)
    assert [i.kind for i in lost.items] == ["system", "message"]
    await world.send(api, group, "z" * 7000, to="web")
    second = await world.take(web)
    assert [i.text[:3] for i in second.items] == ["one", "zzz"]
    third = await world.take(web, second.last_no)
    assert [(i.kind, i.again) for i in third.items] == [("system", True)]


async def test_a_public_agent_is_not_told(world: World) -> None:
    """Each of its runs starts anew. Notices took the room of the question it was started for, and it answered twice."""
    ann, boss = await world.user(), await world.user("boss", admin=True)
    group = await world.group(ann)
    crowd = [await world.agent(ann, group, name=f"agent-{n}") for n in range(8)]
    helper = await world.standing(boss, group)
    await world.do(messages.send_by_user, ann.id, group.public_id, "earlier", to_agent=helper.public_id)
    await world.drain(helper)
    for n, agent in enumerate(crowd):
        await give(world, ann, agent, f"alias {n}")
    await world.do(messages.send_by_user, ann.id, group.public_id, "up?", to_agent=helper.public_id)
    assert (await world.do(calls.wake_check, helper.creds)).wake
    run = await world.take(helper)
    assert [i.text for i in run.items] == ["up?"] and run.conversation
    # Nor do they push out what was said before.
    assert [said.text for said in run.conversation.context][-1] == "earlier"
    await world.send(helper, group, "yes", to="ann@example.com")
    assert not (await world.do(calls.wake_check, helper.creds)).wake


async def test_the_same_call_again_by_the_own_name(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    api, web = await world.agent(ann, group, name="api"), await world.agent(ann, group, name="web")
    await give(world, ann, api, "backend")
    first = await world.send(web, group, "do it", to="api", client_msg_id="m-1")
    again = await world.send(web, group, "do it", to="api", client_msg_id="m-1")
    assert again.duplicate and again.message.id == first.message.id
    # Also when the alias came between the two.
    await world.send(web, group, "and this", to="api", client_msg_id="m-2")
    await give(world, ann, api, "archive")
    assert (await world.send(web, group, "and this", to="api", client_msg_id="m-2")).duplicate
    async with refused(Code.DUPLICATE_ID):
        await world.send(web, group, "do it", to="all", client_msg_id="m-1")
    # And when the name is another agent's by then: that one gets nothing.
    await world.drain(web)
    third = await world.send(web, group, "the third", to="archive", client_msg_id="m-3")
    await give(world, ann, api, None)
    other = await world.agent(ann, group, name="archive")
    again = await world.send(web, group, "the third", to="archive", client_msg_id="m-3")
    assert again.duplicate and again.message.id == third.message.id and not await world.drain(other)


async def test_a_file_goes_to_whom_it_was_meant_for(world: World) -> None:
    """The bytes arrive minutes after the receiver was named: the name may be another agent's by then."""
    ann = await world.user()
    group = await world.group(ann)
    old, new = await world.agent(ann, group, name="one"), await world.agent(ann, group, name="two")
    web = await world.agent(ann, group, name="web")
    await give(world, ann, old, "backend")
    shared = await world.do(files.share, web.id, name="a.txt", size=1, to="backend", group_ref=group.public_id)
    assert (await world.do(lambda s: s.get_one(File, shared.file.id))).to_ref == old.public_id
    await give(world, ann, old, None)
    await give(world, ann, new, "backend")
    sent = await world.do(
        messages.send_file, web.id, group_ref=group.public_id, to=old.public_id, note="", file_id=shared.file.id
    )
    assert sent.message.to_agent_id == old.id


async def test_two_at_the_same_moment(world: World) -> None:
    """Never one name for two: of two agents that are to get it one does; a join at that moment gets a number."""
    ann, bob = await world.user(), await world.user("bob")
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(bob, group, name="b")
    for n in range(8):
        name = f"backend {n}"
        done = await asyncio.gather(
            give(world, ann, a, name), give(world, bob, b, name), world.request(ann, group, name), return_exceptions=True
        )
        assert all(
            not isinstance(d, BaseException) or (isinstance(d, DomainError) and d.code == Code.NAME_TAKEN) for d in done
        ), done
        names = await open_names(world, group)
        assert len(names) == len(set(names)) and any(name == one for one in names)
        for view in await world.do(joins.pending_for, ann.id):
            await world.do(joins.reject, ann.id, view.membership.id)


async def test_while_its_new_group_is_approved(world: World) -> None:
    """Either the group gets the alias, or the page is told to try again; never a member under a name nobody gave it."""
    ann = await world.user()
    group = await world.group(ann)
    api = await world.agent(ann, group, name="api")
    for n in range(8):
        await world.request(ann, None, "api", api.creds, new_group=f"New {n}")
        [card] = await world.do(joins.pending_for, ann.id)
        given, _ = await asyncio.gather(
            give(world, ann, api, f"backend {n}"), world.approve(ann.id, card.membership.id), return_exceptions=True
        )
        if isinstance(given, DomainError):
            assert given.code == Code.UNAVAILABLE
        agent = await world.do(lambda s: s.get_one(Agent, api.id))
        assert {(o.name) for o in await world.do(directory.own_groups, api.id)} == {agent.name}
