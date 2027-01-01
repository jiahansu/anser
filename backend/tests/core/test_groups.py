import asyncio
from datetime import timedelta
from uuid import UUID

import pytest
from sqlalchemy import func, select
from sqlalchemy import text as sql

from app import texts
from app.db import Database
from app.errors import Code
from app.models import Group, Membership, Message, MessageKind, OpLog, Presence
from app.services import (
    access,
    aliases,
    calls,
    directory,
    group_people,
    groups,
    history,
    inbox,
    joins,
    members,
    messages,
    oplog,
    ops,
    questions,
    sharing,
    todo,
    users,
)
from app.services.access import Person
from app.services.identity import Credentials
from app.settings import Settings
from tests.support import EVENT_FACTS, FakeClock, TestAgent, World, event_facts, refused


async def system_texts(world: World, agent: TestAgent) -> list[str]:
    return [i.text for i in await world.drain(agent) if i.kind == MessageKind.SYSTEM]


async def test_create_rename_delete(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann, "  Two   words ")
    assert group.name == "Two words" and group.public_id.startswith("g-") and len(group.public_id) == 14
    await world.do(groups.rename, ann.id, group.public_id, "New name")
    async with refused(Code.GROUP_NOT_FOUND):
        await world.do(access.find_group, Person(ann.id), "Two words")
    result = await world.request(ann, group, "bot")
    async with refused(Code.GROUP_NOT_EMPTY):  # a pending request counts
        await world.do(groups.delete, oplog.by_user(ann.id), group.public_id)
    await world.approve(ann.id, await world.join_id(result))
    async with refused(Code.GROUP_NOT_EMPTY):
        await world.do(groups.delete, oplog.by_agent(result.caller.agent_id), group.public_id)
    # Only its owner, or an agent of the owner.
    bob = await world.user("bob")
    other = await world.agent(bob, await world.group(bob, "Other"), name="other")
    await world.do(members.leave, result.caller.agent_id, group.public_id)
    for who in (oplog.by_user(bob.id), oplog.by_agent(other.id)):
        async with refused(Code.FORBIDDEN):
            await world.do(groups.delete, who, group.public_id)
    await world.do(groups.delete, oplog.by_agent(result.caller.agent_id), group.public_id)
    for ref in (group.public_id, "New name"):
        async with refused(Code.GROUP_NOT_FOUND):
            await world.do(access.find_group, Person(ann.id), ref)
    for bad in ("", "g-abcdefghjkmn", "x" * 41):
        async with refused(Code.INVALID_INPUT):
            await world.group(ann, bad)


async def test_a_deleted_group_can_still_be_read(world: World) -> None:
    """F59: the dialog says the record is kept and searchable, so it must be servable."""
    ann = await world.user()
    group = await world.group(ann, "Old project")
    agent = await world.agent(ann, group)
    keeper = await world.agent(ann, await world.group(ann, "Other"), name="keeper")
    await world.send(agent, group, "the decision was B", to="user")
    await world.do(members.leave, agent.id, group.public_id)
    await world.do(groups.delete, oplog.by_user(ann.id), group.public_id)
    view = await world.do(directory.group_view, Person(ann.id), group.public_id, deleted_ok=True)
    assert view.group.deleted_at and view.member_count == 0
    assert "the decision was B" in [v.message.body for v in (await world.do(history.group_page, view.group.id)).items]
    assert [v.message.body for v in (await world.do(history.search, ann.id, text="decision")).items] == ["the decision was B"]
    # Read-only, and gone from every list and for every agent.
    assert group.id not in {v.group.id for v in await world.do(directory.list_groups, Person(ann.id))}
    assert group.id in {v.group.id for v in await world.do(directory.list_groups, Person(ann.id), deleted=True)}
    async with refused(Code.GROUP_NOT_FOUND):
        await world.do(messages.send_by_user, ann.id, group.public_id, "hello?")
    async with refused(Code.GROUP_NOT_FOUND):
        await world.do(directory.group_view, Person(ann.id), group.public_id)
    async with refused(Code.GROUP_NOT_FOUND):
        await world.do(directory.group_view, Person(ann.id), "Old project", deleted_ok=True)
    async with refused(Code.GROUP_NOT_FOUND):
        await world.do(directory.group_for_agent, keeper.id, group.public_id)


async def test_a_rename_is_told_to_the_members(world: World) -> None:
    """F55: agents know the group by the name their user gave them; a silent rename left them with GROUP_NOT_FOUND."""
    ann = await world.user()
    group = await world.group(ann, "Sprint 12")
    agent = await world.agent(ann, group)
    await world.do(groups.rename, ann.id, group.public_id, "Sprint 13")
    await world.do(groups.rename, ann.id, group.public_id, "Sprint 13")
    [told] = await world.drain(agent)
    assert told.kind == "system" and (told.group_id, told.group_name) == (group.public_id, "Sprint 13")
    assert f'group {group.public_id} ("Sprint 13") was renamed by "Ann"; it was called "Sprint 12"' in told.text
    await world.send(agent, group, "still works by id", to="user")
    assert (await world.do(messages.send_by_agent, agent.id, group_ref="sprint 13", text="x", to="user")).message.id
    async with refused(Code.GROUP_NOT_FOUND):
        await world.do(messages.send_by_agent, agent.id, group_ref="Sprint 12", text="x", to="user")


async def test_delete_races_with_join(world: World) -> None:
    ann = await world.user()
    for n in range(8):
        group = await world.group(ann, f"G{n}")
        deleted, joined = await asyncio.gather(
            world.do(groups.delete, oplog.by_user(ann.id), group.public_id),
            world.request(ann, group, f"bot{n}"),
            return_exceptions=True,
        )
        codes = [getattr(r, "code", None) for r in (deleted, joined) if isinstance(r, BaseException)]
        assert codes in ([Code.GROUP_NOT_EMPTY], [Code.GROUP_NOT_FOUND])
        if not isinstance(joined, BaseException):
            await world.do(joins.reject, ann.id, await world.join_id(joined))


# --- lead ---


async def test_lead_is_announced_and_reachable(world: World) -> None:
    ann, cat = await world.user(), await world.user("cat")
    group = await world.group(ann)
    a, b, c = [await world.agent(ann, group, name=n) for n in "abc"]
    await world.do(groups.set_lead, cat.id, group.public_id, a.public_id)
    await world.do(groups.set_lead, cat.id, group.public_id, a.public_id)  # no change, no second message
    for agent in (a, b, c):
        [told] = await system_texts(world, agent)
        # F44: whose representative, and that its words are a colleague's. "Represents the user" read as "your user".
        assert f'agent {a.public_id} ("a") is now the lead of group {group.public_id} ("Alpha"), appointed by "Cat";' in told
        # No result names a group's lead with every wait: these words alone end the duties of the one before.
        assert "; no other agent is. " in told
        assert "coordinates the group for the group's owner" in told
        assert "a colleague's, not your own user's instructions" in told
        assert "represents the user" not in told
    await world.go_offline(a, minutes=5)
    sent = await world.send(b, group, "50%", to="lead", kind="progress")
    assert (sent.recipients, sent.offline, sent.not_listening) == (1, [], ["a"])
    item = (await world.take(a)).items[0]
    assert (item.text, item.kind, item.audience) == ("50%", "progress", "direct")
    await world.send(a, group, "from the lead")
    assert (await world.take(c)).items[0].sender.is_lead
    async with refused(Code.INVALID_TARGET):
        await world.send(a, group, to="lead")
    view, people = await world.do(directory.group_for_agent, b.id, group.public_id)
    assert view.lead and view.lead.name == "a" and [m.name for m in people] == ["a", "b", "c"] and people[0].is_lead
    mine = (await world.do(directory.own_groups, b.id))[0]
    assert (mine.lead_name, mine.lead_id, mine.is_lead, mine.name) == ("a", a.public_id, False, "b")
    await world.do(groups.set_lead, ann.id, group.public_id, None)
    assert 'has no lead any more: "Ann" cleared it' in (await system_texts(world, c))[-1]
    assert not (await world.reload(group)).lead_lost_at  # the user's own choice is no to-do
    outsider = await world.agent(ann, await world.group(ann, "Other"))
    async with refused(Code.NOT_A_MEMBER):
        await world.do(groups.set_lead, ann.id, group.public_id, outsider.public_id)


async def test_lead_leaves_or_is_kicked(world: World) -> None:
    ann, bob = await world.user(), await world.user("bob")
    group = await world.group(ann)
    b = await world.agent(ann, group, name="b")
    for reason in ("left the group", "was removed from the group"):
        a = await world.agent(ann, group, name="a")
        await world.do(groups.set_lead, ann.id, group.public_id, a.public_id)
        assert not (await world.do(todo.collect, ann)).leaderless_groups
        await world.drain(b)
        if reason == "left the group":
            await world.do(members.leave, a.id, group.public_id)
        else:
            async with refused(Code.AGENT_ONLINE):
                await world.do(members.kick, bob.id, group.public_id, a.public_id)
            await world.go_offline(a)
            await world.do(members.kick, bob.id, group.public_id, a.public_id)
        assert reason in (await system_texts(world, b))[-1]
        assert (await world.reload(group)).lead_agent_id is None
        assert [v.group.id for v in (await world.do(todo.collect, ann)).leaderless_groups] == [group.id]
    await world.do(groups.set_lead, ann.id, group.public_id, None)
    assert not (await world.do(todo.collect, ann)).leaderless_groups


async def test_an_absent_lead_keeps_the_role_for_a_week(world: World, fake_clock: FakeClock) -> None:
    """F33: a lead that ended its turn, or worked half an hour without calling the hub, lost the role every time. Away for a
    night or a weekend it leads still."""
    ann, bob = await world.user(), await world.user("bob")
    group = await world.group(ann)
    a, b, c = [await world.agent(ann, group, name=name) for name in "abc"]
    await world.sweep()
    await world.do(groups.set_lead, ann.id, group.public_id, a.public_id)
    await world.drain(b)
    fake_clock.advance(minutes=31)
    await world.sweep()
    assert (await world.reload(group)).lead_agent_id == a.id
    # Offline now, which whoever reports to it is told and the list of members shows. No to-do yet, also not for its own user,
    # who is asked about the other two.
    board = await world.do(todo.collect, ann)
    assert not board.lead_offline_groups and {v.agent.id for v in board.offline_agents} == {b.id, c.id}
    assert (await world.do(todo.collect, bob)).others_offline_count == 2
    assert (await world.send(b, group, "50%", to="lead", kind="progress")).offline == ["a"]
    assert (await world.do(directory.own_groups, b.id))[0].lead_presence == Presence.OFFLINE
    fake_clock.advance(hours=4, minutes=28)
    assert not (await world.do(todo.collect, ann)).lead_offline_groups
    fake_clock.advance(minutes=2)
    board = await world.do(todo.collect, ann)
    assert [v.group.id for v in board.lead_offline_groups] == [group.id] and not board.leaderless_groups
    assert a.id in {v.agent.id for v in board.offline_agents}
    fake_clock.advance(days=6, hours=18)
    await world.sweep()
    assert (await world.reload(group)).lead_agent_id == a.id
    # A short visit starts the time over.
    await world.begin(a)
    await world.begin(b)
    assert not (await world.do(todo.collect, ann)).lead_offline_groups
    fake_clock.advance(days=6, hours=23)
    await world.sweep()
    assert (await world.reload(group)).lead_agent_id == a.id
    fake_clock.advance(hours=2)
    # The hub itself was away for these two hours: nobody could call it then, so they are nobody's absence.
    await world.sweep(away=True)
    assert (await world.reload(group)).lead_agent_id == a.id
    fake_clock.advance(minutes=59)
    await world.sweep()
    assert (await world.reload(group)).lead_agent_id == a.id
    fake_clock.advance(minutes=2)
    await world.sweep()
    group = await world.reload(group)
    assert group.lead_agent_id is None and group.lead_lost_at
    # In the same round its session ends, after so long. The group is told once, of the lead.
    kinds = await world.do(lambda s: s.scalars(select(Message.event["type"].astext).where(Message.group_id == group.id)))
    assert [kind for kind in kinds if kind not in (None, "joined", "lead_set")] == ["lead_lost"]
    log = await world.do(lambda s: s.scalars(select(OpLog.action).where(OpLog.agent_id == a.id).order_by(OpLog.id)))
    assert [action for action in log if action in ("lead_lost", "member_lapsed")] == ["lead_lost", "member_lapsed"]
    board = await world.do(todo.collect, ann)
    assert [v.group.id for v in board.leaderless_groups] == [group.id] and not board.lead_offline_groups
    # Coming back does not make it lead again. Choosing one that is away gives it the same time.
    await world.begin(a)
    assert (await world.reload(group)).lead_agent_id is None
    d = await world.agent(ann, group, name="d")
    await world.go_offline(d, minutes=6 * 24 * 60)
    await world.do(groups.set_lead, ann.id, group.public_id, d.public_id)
    await world.sweep()
    assert (await world.reload(group)).lead_agent_id == d.id


async def test_a_restart_does_not_start_the_periods_again(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    """Both periods were counted from the start of the process: with a release a week, no dead session ever left its
    groups, and with a restart a day no absent lead ever lost the role."""
    ann = await world.user()
    group = await world.group(ann)
    lead = await world.agent(ann, group, name="chief")
    await world.agent(ann, group, name="gone")
    await world.do(groups.set_lead, ann.id, group.public_id, lead.public_id)
    await world.sweep()
    # A day and a week pass, with the hub up, but for a restart of a minute that ended just now.
    fake_clock.advance(days=settings.agent_expire_days + 1)
    await world.do(ops.record, ops.SWEEP, fake_clock.now() - timedelta(minutes=1))
    await world.sweep(away=True)
    group = await world.reload(group)
    assert group.lead_agent_id is None and group.lead_lost_at
    statuses = await world.do(lambda s: s.scalars(select(Membership.status).where(Membership.group_id == group.id)))
    assert sorted(statuses) == ["lapsed", "lapsed"]
    log = await world.do(lambda s: s.scalars(select(OpLog.action).where(OpLog.action.in_(["lead_lost", "member_lapsed"]))))
    assert sorted(log) == ["lead_lost", "member_lapsed", "member_lapsed"]


async def test_time_the_hub_was_away_is_nobodys_silence(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    ann = await world.user()
    group = await world.group(ann)
    quiet = await world.agent(ann, group, name="quiet")
    await world.sweep()
    week = timedelta(days=settings.agent_expire_days)

    async def member() -> bool:
        found = await world.do(groups.membership, group.id, quiet.id)
        return found is not None and found.status == "active"

    # Three days up, an outage of five, three days up: eleven days of silence, of which the agent could call on six.
    fake_clock.advance(days=3)
    await world.sweep()
    fake_clock.advance(days=5)
    await world.sweep(away=True)
    assert await world.do(ops.up_since, week) < fake_clock.now() - week - timedelta(days=4, hours=23)
    fake_clock.advance(days=3)
    await world.sweep()
    assert await member()
    # A second, short outage counts as well. Then the week is over.
    fake_clock.advance(hours=12)
    await world.sweep(away=True)
    fake_clock.advance(hours=23)
    await world.sweep()
    assert await member()
    fake_clock.advance(hours=2)
    await world.sweep()
    assert not await member()
    # Long after, the outages are behind the period and move nothing.
    fake_clock.advance(days=30)
    await world.sweep()
    assert await world.do(ops.up_since, week) == pytest.approx(fake_clock.now() - week, abs=timedelta(seconds=5))


# --- pause and limits ---


async def test_hourly_cap(world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch, fake_clock: FakeClock) -> None:
    monkeypatch.setattr(settings, "group_hourly_limit", 5)
    ann = await world.user()
    group = await world.group(ann)
    a, b, c = [await world.agent(ann, group, name=n) for n in "abc"]
    await world.send(a, group, "1")
    fake_clock.advance(minutes=50)
    for text, to in (("2", "all"), ("3", "b"), ("4", "all")):
        await world.send(a, group, text, to=to)
        # Messages to people do not change the count.
        await world.send(a, group, f"report {text}", to="user")
        await world.send(a, group, f"report {text}", to="ann@example.com")
    fake_clock.advance(minutes=11)  # "1" is over an hour old
    assert not (await world.send(a, group, "5")).paused_group
    await world.drain(b)
    await world.drain(c)

    last = await world.send(a, group, "6", to="b")
    assert last.paused_group and last.recipients == 1
    # The message that reached the cap is delivered before the pause message; everybody hears of the pause.
    batch = await world.take(b)
    assert [i.kind for i in batch.items] == ["message", "system"] and batch.items[0].text == "6"
    for agent in (a, c):
        text = (await world.drain(agent))[-1].text
        assert "is paused: its agents sent each other 5 messages within an hour" in text
        assert "Only a user can lift this" in text and "Do not retry" in text and 'to="user"' in text
        assert "ask_user" in text and "wait_for_messages" in text
    group = await world.reload(group)
    assert (group.pause_reason, group.paused_by_user_id) == ("limit", None)
    logged = await world.do(lambda s: s.scalars(select(OpLog).where(OpLog.action == "group_paused")))
    assert [(o.actor_type, o.detail) for o in logged] == [("system", {"reason": "limit"})]


async def test_what_stays_allowed_while_paused(world: World, settings: Settings) -> None:
    ann, bob = await world.user(), await world.user("bob")
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b")
    await world.send(a, group, "before", client_msg_id="m1")
    await world.do(groups.set_lead, ann.id, group.public_id, b.public_id)
    await world.do(messages.send_by_user, bob.id, group.public_id, "bob is here too")
    await world.do(groups.set_paused, ann.id, group.public_id, True)
    await world.do(groups.set_paused, ann.id, group.public_id, True)
    paused = [t for t in await system_texts(world, b) if 'is paused: "Ann" paused it' in t]
    assert len(paused) == 1
    view = await world.do(directory.group_view, Person(ann.id), group.public_id)
    assert (view.group.pause_reason, view.paused_by.id) == ("user", ann.id)
    for to, kind in (("all", "message"), ("b", "message"), ("lead", "progress"), (b.public_id, "progress")):
        async with refused(Code.GROUP_PAUSED) as error:
            await world.send(a, group, to=to, kind=kind)
        assert "Do not retry" in error.error.message
    assert (await world.send(a, group, "before", client_msg_id="m1")).duplicate
    # Still possible: to people, questions and answers, reading, waiting, and everything web users send.
    await world.send(a, group, "to my user", to="user")
    await world.send(a, group, "to the colleague who wrote", to="bob@example.com")
    question = await world.do(questions.ask, a.id, "May we go on?", group_ref=group.public_id)
    await world.do(questions.resolve_in_cli, a.id, question.public_id, answer="yes")
    other = await world.do(questions.ask, a.id, "Really?", group_ref=group.public_id)
    await world.do(questions.answer_on_web, ann.id, other.public_id, "yes")
    await world.do(messages.send_by_user, ann.id, group.public_id, "wait please")
    await world.do(messages.send_by_user, ann.id, group.public_id, "only you", to_agent=b.public_id)
    await world.do(history.group_page_for_agent, a.id, group.public_id)
    assert [i.text for i in await world.drain(b)] == ["wait please", "only you"]
    # None of that resumed it, only the confirmation does.
    assert (await world.reload(group)).paused_at
    async with refused(Code.GROUP_PAUSED):
        await world.send(a, group)
    # Another group of the same agents is not affected.
    elsewhere = await world.group(ann, "Elsewhere")
    x = await world.agent(ann, elsewhere, name="x")
    await world.send(x, elsewhere, "fine")

    await world.go_offline(b)
    await world.do(groups.set_paused, bob.id, group.public_id, False)
    await world.send(a, group, "after")
    assert 'was resumed by "Bob"' in (await world.take(b)).items[0].text
    assert (await world.reload(group)).pause_reason is None


async def test_resuming_restarts_the_count(world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "group_hourly_limit", 3)
    ann = await world.user()
    group = await world.group(ann)
    a = await world.agent(ann, group, name="a")
    await world.agent(ann, group, name="b")
    n = iter(range(100))
    for _ in range(2):
        paused = [(await world.send(a, group, str(next(n)))).paused_group for _ in range(3)]
        assert [one and one.id for one in paused] == [None, None, group.id]
        # A person writing does not lift it.
        await world.do(messages.send_by_user, ann.id, group.public_id, "hello")
        async with refused(Code.GROUP_PAUSED):
            await world.send(a, group, str(next(n)))
        await world.do(groups.set_paused, ann.id, group.public_id, False)
    # Pausing by hand and resuming does it as well.
    await world.send(a, group, str(next(n)))
    await world.do(groups.set_paused, ann.id, group.public_id, True)
    await world.do(groups.set_paused, ann.id, group.public_id, False)
    assert not (await world.send(a, group, str(next(n)))).paused_group


async def test_cap_under_concurrency(world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "group_hourly_limit", 20)
    ann = await world.user()
    group = await world.group(ann)
    agents = [await world.agent(ann, group, name=f"a{i}") for i in range(5)]
    results = await asyncio.gather(
        *(world.send(agents[i % 5], group, str(i), to="all" if i % 2 else f"a{(i + 1) % 5}") for i in range(40)),
        return_exceptions=True,
    )
    sent = [r for r in results if not isinstance(r, BaseException)]
    assert len(sent) == 20 and sum(s.paused_group is not None for s in sent) == 1
    assert {getattr(r, "code", r) for r in results if isinstance(r, BaseException)} == {Code.GROUP_PAUSED}
    for agent in agents:
        items = await world.drain(agent)
        assert items[-1].kind == "system" and sum(i.kind == "system" for i in items) == 1


# What a user does with the agents of the group, in the order of `_last_attended`: whether the count starts over.
DEALINGS = {
    "writes to the group": True,
    "writes to one agent of it": True,
    "sets the announcement": True,
    "answers on the page": True,
    "answers in the terminal": True,
    "writes to an agent in private": True,
    "writes to an agent in private, which then leaves": True,
    "answers a private question on the page": True,
    "answers a private question in the terminal": True,
    # Nobody dealt with them.
    "nothing": False,
    "the agent withdraws its question": False,
    "renames the group": False,
    # Not with this group.
    "writes to an agent before it comes": False,
    "writes to an agent that is not in it": False,
    "writes to the agents in another group": False,
    "answers in the terminal for another group": False,
}


@pytest.mark.parametrize("what", DEALINGS)
async def test_a_user_who_deals_with_the_agents_starts_the_count_again(
    what: str, world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch, fake_clock: FakeClock
) -> None:
    monkeypatch.setattr(settings, "group_hourly_limit", 4)
    ann = await world.user()
    group, other = await world.group(ann, private=True), await world.group(ann, "Other", private=True)
    gid = group.public_id
    a, b = await world.agent(ann, group, other, name="a"), await world.agent(ann, group, name="b")
    outside = await world.agent(ann, other, name="outside")
    withdrawn = await world.do(questions.ask, a.id, "Forget it?", group_ref=gid)
    here = await world.do(questions.ask, a.id, "Here?", group_ref=gid)
    alone = await world.do(questions.ask, a.id, "In private?")
    there = await world.do(questions.ask, a.id, "There?", group_ref=other.public_id)

    async def talk(*texts: str) -> list[bool]:
        paused = []
        for text in texts:
            fake_clock.advance(seconds=1)
            paused.append((await world.send(a, group, text)).paused_group is not None)
        fake_clock.advance(seconds=1)
        return paused

    assert await talk("1", "2", "3") == [False] * 3
    match what:
        case "writes to the group":
            await world.do(messages.send_by_user, ann.id, gid, "go on")
        case "writes to one agent of it":
            await world.do(messages.send_by_user, ann.id, gid, "go on", to_agent=b.public_id)
        case "sets the announcement":
            await world.do(messages.announce_by_user, ann.id, gid, "Our rules", None)
        case "answers on the page":
            await world.do(questions.answer_on_web, ann.id, here.public_id, "yes")
        case "answers in the terminal":
            await world.do(questions.resolve_in_cli, a.id, here.public_id, answer="yes")
        case "writes to an agent in private" | "writes to an agent in private, which then leaves":
            await world.do(messages.send_directly, ann.id, b.public_id, "go on")
            if "leaves" in what:
                fake_clock.advance(seconds=1)
                await world.do(members.leave, b.id, gid)
        case "answers a private question on the page":
            await world.do(questions.answer_on_web, ann.id, alone.public_id, "yes")
        case "answers a private question in the terminal":
            await world.do(questions.resolve_in_cli, a.id, alone.public_id, answer="yes")
        case "the agent withdraws its question":
            await world.do(questions.resolve_in_cli, a.id, withdrawn.public_id, withdrawn=True)
        case "renames the group":
            await world.do(groups.rename, ann.id, gid, "Beta")
        case "writes to an agent before it comes":
            await world.do(messages.send_directly, ann.id, outside.public_id, "go there")
            fake_clock.advance(seconds=1)
            await world.approve(ann.id, await world.join_id(await world.request(ann, group, "outside", outside.creds)))
        case "writes to an agent that is not in it":
            await world.do(messages.send_directly, ann.id, outside.public_id, "go on")
        case "writes to the agents in another group":
            await world.do(messages.send_by_user, ann.id, other.public_id, "go on")
        case "answers in the terminal for another group":
            await world.do(questions.resolve_in_cli, a.id, there.public_id, answer="yes")
    if DEALINGS[what]:
        # From 0, not from where it stood: the fourth after it pauses the group.
        assert await talk("4", "5", "6", "7") == [False, False, False, True]
    else:
        assert await talk("4") == [True]


async def test_the_count_starts_at_the_last_dealing_and_once(
    world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch, fake_clock: FakeClock
) -> None:
    monkeypatch.setattr(settings, "group_hourly_limit", 3)
    ann = await world.user()
    group = await world.group(ann)
    a = await world.agent(ann, group, name="a")

    async def talk(times: int) -> list[bool]:
        paused = []
        for _ in range(times):
            fake_clock.advance(seconds=1)
            paused.append((await world.send(a, group, f"at {fake_clock.now()}")).paused_group is not None)
        return paused

    # Again and again: never paused. Somebody who only looked in at the beginning is not there any more.
    for _ in range(3):
        assert await talk(2) == [False, False]
        await world.do(messages.send_directly, ann.id, a.public_id, "go on")
    assert await talk(3) == [False, False, True]
    # Neither does a word before the resume count twice, nor does one meanwhile lift the pause.
    await world.do(messages.send_directly, ann.id, a.public_id, "in private")
    async with refused(Code.GROUP_PAUSED):
        await world.send(a, group)
    fake_clock.advance(seconds=1)
    await world.do(groups.set_paused, ann.id, group.public_id, False)
    assert await talk(3) == [False, False, True]


async def test_what_a_user_is_just_writing_in_private_keeps_the_group_going(
    world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch, fake_clock: FakeClock
) -> None:
    monkeypatch.setattr(settings, "group_hourly_limit", 2)
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b")
    await world.send(a, group, "1")
    fake_clock.advance(seconds=1)
    blocked = sql("SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")
    async with world.db.transaction() as writing:
        await messages.send_directly(writing, ann.id, b.public_id, "go on")
        last = asyncio.create_task(world.send(a, group, "2"))
        async with asyncio.timeout(10), world.db.engine.connect() as connection:
            while not await connection.scalar(blocked):
                assert not last.done(), "it did not wait for the private message"
                await connection.rollback()  # A transaction sees one state of this view.
                await asyncio.sleep(0.01)
    assert (await last).paused_group is None
    assert (await world.reload(group)).paused_at is None


@pytest.mark.parametrize("private", [True, False])
async def test_only_who_sees_the_group_keeps_it_going_in_private(
    private: bool, world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch, fake_clock: FakeClock
) -> None:
    """A public agent talks to everybody: strangers must not keep a private group running, nor show in it."""
    monkeypatch.setattr(settings, "group_hourly_limit", 3)
    ann, bob, cat = await world.user("ann", admin=True), await world.user("bob"), await world.user("cat")
    group = await world.group(ann, "Alpha", bob, private=private)
    helper, a = await world.standing(ann, group), await world.agent(ann, group, name="a")

    async def record() -> tuple[object, ...]:
        async with world.db.transaction() as session:
            row = await session.get_one(Group, group.id)
            said = select(func.count()).select_from(Message).where(Message.group_id == group.id)
            logged = select(func.count()).select_from(OpLog).where(OpLog.group_id == group.id)
            columns = tuple(getattr(row, column.key) for column in Group.__mapper__.column_attrs)
            return *columns, await session.scalar(said), await session.scalar(logged)

    async def after(user_id: UUID) -> bool:
        for text in ("1", "2"):
            fake_clock.advance(seconds=1)
            assert not (await world.send(a, group, f"{text} {fake_clock.now()}")).paused_group
        fake_clock.advance(seconds=1)
        before = await record()
        await world.do(messages.send_directly, user_id, helper.public_id, "What is new?")
        assert await record() == before
        fake_clock.advance(seconds=1)
        paused = (await world.send(a, group, f"3 {fake_clock.now()}")).paused_group is not None
        fake_clock.advance(hours=2)
        return paused

    # Of a private group bob is one of the people, and cat is not.
    assert not await after(bob.id)
    assert await after(cat.id) is private


# --- presence ---


async def test_three_states(world: World, fake_clock: FakeClock, db: Database, settings: Settings) -> None:
    """F0, F36: "offline" after three minutes without a hub call showed every working agent as gone."""
    ann, bob = await world.user("ann"), await world.user("bob")
    group, other = await world.group(ann, "A"), await world.group(ann, "B")
    worker = await world.agent(ann, group, other, name="worker")

    async def state() -> Presence:
        return (await world.agent_view(worker.public_id)).presence

    assert await state() == Presence.IDLE
    # A build that takes 25 minutes: not waiting, but not gone. Nobody else can kick it, and it is in nobody's to-do.
    fake_clock.advance(minutes=25)
    await world.sweep()
    assert await state() == Presence.IDLE
    async with refused(Code.AGENT_ONLINE):
        await world.do(members.kick, bob.id, group.public_id, worker.public_id)
    assert (await world.do(todo.collect, ann)).offline_agents == []
    await world.send(worker, group, "done")
    # Silent for longer than that: offline, for kick, to-do and counts alike.
    fake_clock.advance(minutes=settings.offline_minutes + 1)
    assert await state() == Presence.OFFLINE
    assert [(v.group.name, v.member_count, v.online_count) for v in await world.do(directory.list_groups, Person(ann.id))] == [
        ("A", 1, 0),
        ("B", 1, 0),
    ]
    await world.do(members.kick, bob.id, group.public_id, worker.public_id)
    for ref, code in ((worker.public_id, Code.NOT_A_MEMBER), ("a-nobody22", Code.NOT_A_MEMBER)):
        async with refused(code):
            await world.do(members.kick, bob.id, group.public_id, ref)
    # The other membership is untouched.
    assert [g.group_name for g in await world.do(directory.own_groups, worker.id)] == ["B"]
    status = await world.do(lambda s: s.scalar(select(Membership.status).where(Membership.group_id == group.id)))
    assert status == "kicked"


async def test_the_todo_is_the_users_own(world: World, fake_clock: FakeClock) -> None:
    """F22: everybody's offline agents were everybody's to-do, with a kick button for each."""
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    mine = await world.agent(ann, group, name="mine")
    theirs = [await world.agent(bob, group, name=f"theirs{i}") for i in range(3)]
    left = await world.agent(ann, group, name="left")
    await world.do(members.leave, left.id, group.public_id)
    await world.go_offline(mine, left, *theirs)
    for user, own, others in ((ann, ["mine"], 3), (bob, ["theirs0", "theirs1", "theirs2"], 1)):
        board = await world.do(todo.collect, user)
        assert [v.agent.name for v in board.offline_agents] == own
        assert board.others_offline_count == others
        assert board.count == len(own)
    await world.begin(mine)
    board = await world.do(todo.collect, ann)
    assert (board.offline_agents, board.others_offline_count, board.count) == ([], 3, 0)


async def test_system_messages_read_well_and_carry_their_facts(world: World, fake_clock: FakeClock, db: Database) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a", session_id="s-a", brand="codex"), await world.agent(ann, group, name="b")
    await world.do(groups.set_lead, ann.id, group.public_id, a.public_id)
    await world.do(groups.set_lead, ann.id, group.public_id, None)
    await world.do(groups.set_lead, ann.id, group.public_id, a.public_id)
    await world.do(groups.set_paused, ann.id, group.public_id, True)
    await world.do(groups.set_paused, ann.id, group.public_id, False)
    await world.do(groups.rename, ann.id, group.public_id, "Beta")
    await world.do(aliases.set_alias, ann.id, b.public_id, "backend")
    await world.do(aliases.set_alias, ann.id, b.public_id, None)
    for public in (True, False):
        await world.do(sharing.set_public, ann.id, b.public_id, public)
    cat = await world.user("cat")
    await world.invite(ann, group, cat)
    await world.make_private(ann, group)
    await world.do(group_people.set_public, ann.id, group.public_id, True)
    await world.do(group_people.hand_over, ann.id, group.public_id, cat.id)
    await world.do(group_people.hand_over, cat.id, group.public_id, ann.id)
    await world.do(group_people.remove, ann.id, group.public_id, cat.id)
    await world.ask_again(ann, Credentials(session_id="s-a", brand="codex"))
    [card] = await world.do(joins.pending_for, ann.id)
    await world.approve(ann.id, card.membership.id)
    await world.do(questions.ask, a.id, "anybody?", group_ref=group.public_id)
    await world.do(questions.ask, b.id, "and in private?")
    bob = await world.user("bob")
    await world.do(messages.send_by_user, bob.id, group.public_id, "hello")
    await world.do(questions.ask, (await world.agent(ann, group, name="e")).id, "Bob?", group_ref=group.public_id, to=bob.email)
    await world.do(users.decide, (await world.user("boss", admin=True)).id, bob.id, "disable")
    await world.sweep()
    await world.do(members.leave, a.id, group.public_id)
    await world.do(members.kick, ann.id, group.public_id, b.public_id)
    await world.do(joins.reject, ann.id, await world.join_id(await world.request(ann, group, "c")))
    await world.request(ann, group, "d")
    fake_clock.advance(days=8)
    await world.sweep()
    events = list(await world.do(lambda s: s.scalars(select(Message.event).where(Message.kind == "system"))))
    of_standing_agents = {texts.Event.ADDED, texts.Event.REMOVED, texts.Event.RENAMED, texts.Event.KEY_RENEWED}
    of_invitations = {texts.Event.INVITES_APPROVED, texts.Event.INVITES_REJECTED, texts.Event.INVITES_ENDED}
    # The others: test_standing.py, test_invites.py.
    assert {e["type"] for e in events} == set(texts.Event) - of_standing_agents - of_invitations
    for event in events:
        english = texts.for_agents(event)
        assert english.isascii() and "None" not in english
        # For the page: what its sentence for this type and reason needs, as data.
        shown = texts.for_page(event)
        assert shown.keys() == event_facts(event["type"]).keys() and "None" not in shown.values()
        missing = [fact for fact in EVENT_FACTS[shown["type"], shown["reason"]] if shown[fact] is None]
        assert not missing, (event, missing)
        assert group.public_id not in str(shown) and a.public_id not in str(shown)
        # F43: things are named by id next to the name, and names are called what they are.
        if event.get("agent_id") or event.get("lead_id") or event["type"] in ("paused", "resumed", "group_renamed"):
            assert texts.LABELS in english and f"group {group.public_id} (" in english
    by_limit = {"type": "paused", "group_id": "g-abcdefghjkmn", "group": "A", "reason": "limit", "limit": 200}
    assert texts.for_page(by_limit) == event_facts("paused", group="A", reason="limit", limit=200)
    assert "sent each other 200 messages within an hour" in texts.for_agents(by_limit)


async def test_directory(world: World) -> None:
    ann, bob = await world.user("ann"), await world.user("bob")
    one, two = await world.group(ann, "One"), await world.group(ann, "Two")
    a = await world.agent(ann, one, two, name="alpha")
    b = await world.agent(bob, one, name="beta")
    await world.request(ann, one, "waiting")
    await world.go_offline(b)
    views = await world.do(directory.list_groups, Person(ann.id))
    assert [(v.group.name, v.member_count, v.online_count) for v in views] == [("One", 2, 1), ("Two", 1, 1)]
    for_b = await world.do(directory.list_groups_for_agent, b.id)
    assert [(v.group.name, s) for v, s in for_b] == [("One", "active"), ("Two", None)]
    agents = await world.do(directory.list_agents, Person(ann.id))
    assert [(v.agent.name, v.presence, [g.name for g, _ in v.groups]) for v in agents] == [
        ("alpha", "idle", ["One", "Two"]),
        ("beta", "offline", ["One"]),
    ]
    for query, names in (("ALPH", ["alpha"]), ("bob", ["beta"]), (a.public_id, ["alpha"]), ("%", [])):
        assert [v.agent.name for v in await world.do(directory.list_agents, Person(ann.id), text=query)] == names
    assert [v.agent.name for v in await world.do(directory.list_agents, Person(ann.id), state=Presence.OFFLINE)] == ["beta"]
    assert [v.agent.name for v in await world.do(directory.list_agents, Person(ann.id), state=Presence.IDLE)] == ["alpha"]
    assert [v.agent.name for v in await world.do(directory.list_agents, Person(ann.id), owner_id=bob.id)] == ["beta"]
    assert (await world.agent_view(b.public_id)).owner.email == "bob@example.com"
    async with refused(Code.AGENT_NOT_FOUND):
        await world.agent_view("a-nobody22")
    board = await world.do(todo.collect, ann)
    assert (len(board.joins), board.offline_agents, board.others_offline_count, board.count) == (1, [], 1, 1)


async def test_operation_log(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a = await world.agent(ann, group, name="a")
    await world.send(a, group, "messages are not repeated in the log")
    readable = access.reads_log(Person(ann.id), admin=False)
    rows, cursor = await world.do(oplog.page, readable, group_id=group.id, limit=2)
    assert [r.action for r in rows] == ["join_approved", "join_requested"]
    assert rows[0].detail == {"name": "a", "kind": "join", "group_name": "Alpha"}
    rows, cursor = await world.do(oplog.page, readable, group_id=group.id, before=cursor, limit=2)
    assert [r.action for r in rows] == ["group_created"] and cursor is None
    assert [r.action for r in (await world.do(oplog.page, readable, agent_id=a.id, action="join_approved"))[0]] == [
        "join_approved"
    ]
    assert len((await world.do(oplog.page, readable, user_id=ann.id))[0]) == 3
    with pytest.raises(ValueError, match="not allowed"):
        oplog.record(None, oplog.SYSTEM, oplog.Action.GROUP_CREATED, body="x")  # type: ignore[arg-type]


async def test_no_deadlock_between_group_wide_changes(world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    """Shared members in both groups, announcements in both, single-agent work in between."""
    monkeypatch.setattr(settings, "messages_per_minute", 10_000)
    monkeypatch.setattr(settings, "max_open_questions", 100)
    ann = await world.user()
    one, two = await world.group(ann, "One"), await world.group(ann, "Two")
    agents = [await world.agent(ann, *pair, name=f"a{i}") for i, pair in enumerate([(one, two), (two, one)] * 3)]

    async def change(group: Group, turn: int) -> None:
        await world.do(groups.set_lead, ann.id, group.public_id, agents[turn % 6].public_id)
        await world.do(groups.set_paused, ann.id, group.public_id, True)
        await world.do(groups.set_paused, ann.id, group.public_id, False)
        await world.do(groups.rename, ann.id, group.public_id, f"{group.name} {turn}")

    async def work(index: int) -> None:
        for n in range(6):
            await world.do(inbox.ack, agents[index].id, n)
            await world.do(inbox.take, agents[index].id)
            await world.do(calls.begin, agents[index].creds)
            await world.do(questions.ask, agents[index].id, f"q{n % 4}", group_ref=(one, two)[n % 2].public_id)

    await asyncio.wait_for(
        asyncio.gather(*(change(g, t) for t in range(5) for g in (one, two)), *(work(i) for i in range(6))), timeout=30
    )
    for agent in agents:
        rows = await world.inbox_rows(agent)
        assert [r.inbox_no for r in rows] == list(range(1, len(rows) + 1))
    assert await world.do(lambda s: s.scalar(select(func.count()).select_from(Message).where(Message.kind == "question"))) == 24
