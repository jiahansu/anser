"""A removed agent comes back with its user's approval, as the same agent (section 3, point 11)."""

from typing import Any

import pytest
from sqlalchemy import select

from app.errors import Code
from app.models import Agent, Group, Membership, MemberStatus, OpLog, User
from app.services import (
    access,
    aliases,
    calls,
    groups,
    history,
    identity,
    invite_facts,
    invites,
    joins,
    members,
    messages,
    oplog,
    recognition,
    waits,
    whereabouts,
)
from app.services.identity import Credentials
from tests.core.test_invites import agreed, come, events_of
from tests.support import FakeClock, TestAgent, World, refused

HERE = Credentials(session_id="session-1", brand="codex")


@pytest.fixture
async def ann(world: World) -> User:
    return await world.user()


@pytest.fixture
async def group(world: World, ann: User) -> Group:
    return await world.group(ann)


@pytest.fixture
async def gone(world: World, ann: User, group: Group) -> TestAgent:
    """Ann wrote to it, it answered, and she removed it."""
    agent = await world.agent(ann, group, session_id=HERE.session_id, brand=HERE.brand)
    await write(world, ann, agent, "the plan is blue")
    await world.drain(agent)
    await world.send(agent, None, "blue it is", to="user")
    await world.do(members.remove_agent, ann.id, agent.public_id)
    return agent


async def write(world: World, user: User, agent: TestAgent, text: str) -> None:
    await world.do(messages.send_directly, user.id, agent.public_id, text)


def holding(result: joins.JoinResult | recognition.WhoAmI, **more: Any) -> TestAgent:
    """The same conversation, now with the key of that answer."""
    caller = result.caller
    assert caller.agent_key
    creds = Credentials(**({"session_id": HERE.session_id, "brand": HERE.brand, "agent_key": caller.agent_key} | more))
    return TestAgent(caller.agent_id, caller.public_id, caller.agent_key, caller.name, creds)


async def back(world: World, user: User, group: Group, name: str = "bot", **more: Any) -> TestAgent:
    asked = await world.request(user, group, name, HERE, **more)
    await world.approve(user.id, await world.join_id(asked))
    return holding(asked)


async def log_of(world: World, agent: TestAgent) -> list[str]:
    async with world.db.transaction() as session:
        return list(await session.scalars(select(OpLog.action).where(OpLog.agent_id == agent.id).order_by(OpLog.id)))


async def test_it_is_the_same_agent(world: World, ann: User, group: Group, gone: TestAgent) -> None:
    other = await world.group(ann, "Beta", private=True)
    peer = await world.agent(ann, other, name="peer")
    agent = await back(world, ann, other, "bot-2")
    assert (agent.id, agent.public_id) == (gone.id, gone.public_id) and agent.key != gone.key
    row = await world.row(agent)
    assert (row.removed_at, row.public, row.name) == (None, False, "bot-2")
    # What its user wrote before is in the chat, and the chat goes on.
    page = await world.do(history.private_page_for_agent, agent.id, "user", before=None, limit=20)
    assert {"the plan is blue", "blue it is"} <= {entry.view.message.body for entry in page.items}
    [joined] = await world.drain(agent)
    assert joined.saves_key and 'approved by "Ann"' in joined.text
    await write(world, ann, agent, "and now?")
    assert [item.text for item in await world.drain(agent)] == ["and now?"]
    # In the group that it asked for, not in the one of before.
    view = await world.agent_view(agent.public_id)
    assert [there.id for there, _ in view.groups] == [other.id]
    async with refused(Code.NOT_A_MEMBER):
        await world.send(agent, group)
    # Nobody else is told that it was away.
    [told] = await world.drain(peer)
    assert "remov" not in told.text and "back" not in told.text
    assert (await log_of(world, agent))[-3:] == ["join_requested", "agent_returned", "join_approved"]
    async with refused(Code.INVALID_KEY):
        await world.begin(gone)


async def test_nothing_of_before_comes_down_on_it(world: World, ann: User, group: Group) -> None:
    """One message it was shown and did not confirm, one it never got, in the chat and in a public group."""
    agent = await world.agent(ann, group, session_id=HERE.session_id, brand=HERE.brand)
    peer = await world.agent(ann, group, name="peer")
    await world.drain(agent)
    await write(world, ann, agent, "shown")
    await world.take(agent)
    await write(world, ann, agent, "never shown")
    await world.send(peer, group, "to all")
    await world.do(members.remove_agent, ann.id, agent.public_id)
    again = await back(world, ann, group)
    assert [item.saves_key for item in await world.drain(again)] == [True]
    await world.send(peer, group, "after that")
    assert [item.text for item in await world.drain(again)] == ["after that"]


async def test_public_and_lead_do_not_come_back(world: World, ann: User, group: Group) -> None:
    agent = await world.agent(ann, group, session_id=HERE.session_id, brand=HERE.brand)
    await world.publish(ann, agent)
    await world.do(groups.set_lead, ann.id, group.public_id, agent.public_id)
    await world.do(members.remove_agent, ann.id, agent.public_id)
    again = await back(world, ann, group)
    assert not (await world.row(again)).public and (await world.reload(group)).lead_agent_id is None
    # Its user asked for it this time.
    await world.do(members.remove_agent, ann.id, agent.public_id)
    again = await back(world, ann, group, code=await world.connect_code(ann, public=True))
    assert (await world.row(again)).public


async def test_the_wait_of_before_and_the_one_for_the_approval(
    world: World, ann: User, group: Group, fake_clock: FakeClock
) -> None:
    """Both are polled at once: the one hears of the removal, the other waits for the approval."""
    agent = await world.agent(ann, group, session_id=HERE.session_id, brand=HERE.brand)
    await world.drain(agent)
    before = await waiting(world, agent)
    await world.do(members.remove_agent, ann.id, agent.public_id)
    asked = await world.request(ann, group, "bot", HERE)
    now = await waiting(world, holding(asked))
    for _ in range(2):
        async with refused(Code.AGENT_REMOVED):
            await world.do(waits.poll_task, before)
        assert (await world.do(waits.poll_task, now)).status == "working"
    await world.approve(ann.id, await world.join_id(asked))
    fake_clock.advance(seconds=5)
    done = await world.do(waits.poll_task, now)
    assert done.status == "completed" and done.batch and 'approved by "Ann"' in done.batch.items[0].text
    # It is no removed agent any more, and the old id learns nothing of it.
    async with refused(Code.UNKNOWN_TASK):
        await world.do(waits.poll_task, before)


async def waiting(world: World, agent: TestAgent) -> str:
    """The id of the task that this key's wait runs as."""
    opened = await world.do(waits.open_task, await world.do(calls.begin, agent.creds, limited_ok=True, waiting=True))
    assert isinstance(opened, waits.TaskView)
    return opened.task_id


async def test_until_the_approval_it_is_removed(world: World, ann: User, group: Group, gone: TestAgent) -> None:
    asked = await world.request(ann, group, "bot", HERE)
    assert asked.caller.limited and asked.caller.code == asked.code and asked.caller.public_id == gone.public_id
    waiting = holding(asked)
    async with refused(Code.NOT_RECOGNISED):
        await world.begin(waiting)
    async with refused(Code.AGENT_REMOVED):
        await write(world, ann, waiting, "are you there?")
    assert (await world.row(gone)).removed_at is not None and (await world.agent_view(gone.public_id)).presence == "offline"
    # Its key may ask who it is, and for the same once more: that is the same request.
    known = await world.do(recognition.whoami, waiting.creds)
    assert isinstance(known, recognition.WhoAmI) and known.code == asked.code and known.caller.limited
    same = await world.request(ann, group, "bot", waiting.creds, code=None)
    assert (same.code, same.caller.agent_key) == (asked.code, waiting.key)
    async with refused(Code.NOT_RECOGNISED):
        await world.request(ann, await world.group(ann, "Beta"), "bot", waiting.creds)
    # The card says what it is; "recognise again" and the old key know of nothing.
    [card] = await world.do(joins.pending_for, ann.id)
    assert (card.removed_before, card.approved_before, card.agent.id) == (True, False, gone.id)
    for creds in (HERE, gone.creds):
        async with refused(Code.UNKNOWN_SESSION):
            await world.ask_again(ann, creds)
    async with refused(Code.INVALID_KEY):
        await world.begin(gone)


@pytest.mark.parametrize("how", ["rejected", "wrong code", "run out", "new connect code", "removed again"])
async def test_without_a_yes_it_stays_removed(
    world: World, fake_clock: FakeClock, ann: User, group: Group, gone: TestAgent, how: str
) -> None:
    asked = await world.request(ann, group, "bot", HERE)
    request, waiting = await world.join_id(asked), holding(asked)
    if how == "rejected":
        await world.do(joins.reject, ann.id, request)
    elif how == "wrong code":
        [card] = await world.do(joins.pending_for, ann.id)
        wrong = next(code for code in card.codes if code != asked.code)
        async with refused(Code.WRONG_CODE):
            await world.do(joins.approve, ann.id, request, wrong)
    elif how == "run out":
        fake_clock.advance(minutes=31)
        await world.sweep()
    elif how == "new connect code":
        await world.do(joins.replace_code, ann.id)
    else:
        await world.do(members.remove_agent, ann.id, gone.public_id)
    async with refused(Code.INVALID_KEY) as got:
        await world.do(waits.recognition, asked.caller)
    assert "did not approve" in got.error.message and "join_group without agent_key" in got.error.message
    async with refused(Code.INVALID_KEY):
        await world.do(calls.begin, waiting.creds, limited_ok=True)
    row = await world.row(gone)
    assert row.removed_at is not None and row.session_hash not in (None, HERE.session_hash) and row.session_sealed is None
    async with refused(Code.JOIN_CLOSED):
        await world.approve(ann.id, request)
    # The next time it is the same agent again, and no key of before works.
    again = await back(world, ann, group)
    assert again.id == gone.id and again.key != waiting.key
    await world.begin(again)
    async with refused(Code.INVALID_KEY):
        await world.begin(waiting)


async def test_it_holds_no_session_while_it_waits(world: World, ann: User, group: Group, gone: TestAgent) -> None:
    """Another user's new agent in that same conversation is no fork of it, and a version from before finds nobody there."""
    asked = await world.request(ann, group, "bot", HERE)
    bob = await world.user("bob")
    of_bob = await world.request(bob, group, "bobs", HERE)
    bobs = holding(of_bob)
    await world.begin(bobs)
    await world.do(recognition.whoami, holding(asked).creds)
    assert HERE.session_hash and (found := await world.do(identity.by_session, HERE.session_hash)) and found.id == bobs.id
    shown = await world.row(gone)
    assert whereabouts.of(shown) == whereabouts.Whereabouts(None, False, shown.last_source)
    # Both are let in. Whoever is first has the session id; the other one works without.
    await world.approve(ann.id, await world.join_id(asked))
    assert (await world.row(gone)).session_hash == HERE.session_hash
    await world.begin(bobs)
    await world.approve(bob.id, await world.join_id(of_bob))
    for agent in (bobs, holding(asked)):
        await world.begin(agent)
    assert (await world.row(bobs)).session_hash is None


async def test_the_other_one_was_let_in_first(world: World, ann: User, group: Group, gone: TestAgent) -> None:
    asked = await world.request(ann, group, "bot", HERE)
    bobs = await back(world, await world.user("bob"), group, "bobs")
    await world.approve(ann.id, await world.join_id(asked))
    assert ((await world.row(bobs)).session_hash, (await world.row(gone)).session_hash) == (HERE.session_hash, None)
    for agent in (bobs, holding(asked)):
        await world.begin(agent)


async def test_it_is_recognised_again_after_its_return(world: World, ann: User, group: Group, gone: TestAgent) -> None:
    """It has its session id from the approval on, also where no later call tells it."""
    agent = await back(world, ann, group)
    row = await world.row(agent)
    assert (row.session_hash, row.session_sealed) == (HERE.session_hash, None)
    assert (await world.ask_again(ann, HERE)).caller.agent_id == gone.id


async def test_the_last_word_about_the_box(world: World, ann: User, group: Group, gone: TestAgent) -> None:
    """The user pasted the text once more, after a change of the box for a public agent."""
    asked = await world.request(ann, group, "bot", HERE)
    waiting = holding(asked)
    for public in (True, False, True):
        again = await world.request(ann, group, "bot", waiting.creds, code=await world.connect_code(ann, public=public))
        assert (again.code, again.caller.agent_key) == (asked.code, waiting.key)
        [card] = await world.do(joins.pending_for, ann.id)
        assert card.public is public
    # Neither no code nor one that proves nothing is a word about it.
    for code in (None, "cc_wrong"):
        await world.request(ann, group, "bot", waiting.creds, code=code)
    await world.approve(ann.id, await world.join_id(asked))
    assert (await world.row(gone)).public


async def test_no_number_of_a_group_in_its_name(world: World, ann: User, gone: TestAgent) -> None:
    """The group has an agent of that name: the number there tells of it, so it stays there."""
    bob = await world.user("bob")
    there = await world.group(bob, "Beta", ann, private=True)
    await world.agent(bob, there, name="worker")
    asked = await world.request(ann, there, "worker", HERE)
    assert asked.name == "worker-2"
    await world.approve(ann.id, await world.join_id(asked))
    assert (await world.row(gone)).name == "worker"


async def test_an_invitation_of_before_gives_out_no_key(world: World, ann: User, group: Group) -> None:
    dev = await world.agent(ann, group, name="dev")
    _, codes = await agreed(world, ann, dev, group, "tests")
    here = Credentials(session_id="session-1", brand="claude-code")
    first = await come(world, codes["tests"], group, session_id="session-1")
    await world.do(members.remove_agent, ann.id, first.caller.public_id)
    asked = await world.request(ann, group, "tests", here)
    await world.approve(ann.id, await world.join_id(asked))
    assert asked.caller.agent_id == first.caller.agent_id
    async with refused(Code.INVALID_CONNECT_CODE):
        await come(world, codes["tests"], group, session_id="session-1")


async def test_asked_twice_without_the_key(world: World, ann: User, group: Group, gone: TestAgent) -> None:
    """The first answer was lost on its way, and with it the key."""
    first = await world.request(ann, group, "bot", HERE)
    lost = await world.join_id(first)
    second = await world.request(ann, group, "bot", HERE)
    assert second.caller.agent_id == gone.id and second.code != first.code and second.caller.agent_key != first.caller.agent_key
    async with refused(Code.JOIN_CLOSED):
        await world.approve(ann.id, lost)
    await world.approve(ann.id, await world.join_id(second))
    await world.begin(holding(second))
    async with refused(Code.INVALID_KEY):
        await world.begin(holding(first))


async def test_a_session_id_is_no_credential(world: World, ann: User, group: Group, gone: TestAgent) -> None:
    """Another user's conversation with the same id is a new agent, and learns nothing of the other one."""
    bob = await world.user("bob")
    bobs = await back(world, bob, group)
    assert bobs.id != gone.id and (await world.row(gone)).removed_at is not None
    page = await world.do(history.private_page_for_agent, bobs.id, "user", before=None, limit=20)
    assert not [entry for entry in page.items if "blue" in entry.view.message.body]
    # Nor does ann's agent take the id from his: it comes back without one, and both work.
    anns = await back(world, ann, group)
    assert anns.id == gone.id and (await world.row(anns)).session_hash is None
    await world.begin(holding_without_session(anns))
    await world.begin(bobs)
    # Each comes back to its own user.
    await world.do(members.remove_agent, bob.id, bobs.public_id)
    assert (await back(world, bob, group)).id == bobs.id


def holding_without_session(agent: TestAgent) -> TestAgent:
    return TestAgent(agent.id, agent.public_id, agent.key, agent.name, Credentials(agent_key=agent.key, brand=HERE.brand))


async def test_each_user_has_a_mark_of_their_own(world: World, ann: User, group: Group, gone: TestAgent) -> None:
    bob = await world.user("bob")
    bobs = await back(world, bob, group)
    await world.do(members.remove_agent, bob.id, bobs.public_id)
    marks = {(await world.row(agent)).session_hash for agent in (gone, bobs)}
    assert len(marks) == 2 and not marks & {None, HERE.session_hash}
    # A version from before looks for the hash alone: nobody holds it.
    assert HERE.session_hash and await world.do(identity.by_session, HERE.session_hash) is None
    assert (await world.row(gone)).session_sealed is None
    assert (await back(world, ann, group)).id == gone.id and (await back(world, bob, group)).id == bobs.id


async def test_another_conversation_is_another_agent(world: World, ann: User, group: Group, gone: TestAgent) -> None:
    for creds in (Credentials(session_id="session-2", brand="codex"), Credentials(session_id="session-1", brand="claude-code")):
        assert (await world.request(ann, group, "bot", creds)).caller.agent_id != gone.id


async def test_its_alias_stays(world: World, ann: User, group: Group) -> None:
    agent = await world.agent(ann, group, session_id=HERE.session_id, brand=HERE.brand)
    await world.do(aliases.set_alias, ann.id, agent.public_id, "Builder")
    await world.do(members.remove_agent, ann.id, agent.public_id)
    again = await back(world, ann, group, "worker")
    row = await world.row(again)
    assert (row.name, row.own_name) == ("Builder", "bot")
    async with world.db.transaction() as session:
        mine = Membership.agent_id == again.id, Membership.status == MemberStatus.ACTIVE
        assert (await session.execute(select(Membership.name, Membership.own_name).where(*mine))).one() == ("Builder", "worker")


async def test_it_asks_to_create_a_group(world: World, ann: User, gone: TestAgent) -> None:
    asked = await world.request(ann, None, "bot", HERE, new_group="Fresh")
    await world.approve(ann.id, await world.join_id(asked))
    assert asked.caller.agent_id == gone.id
    assert [there.name for there, _ in (await world.agent_view(gone.public_id)).groups] == ["Fresh"]


async def test_back_after_months(world: World, fake_clock: FakeClock, ann: User, group: Group, gone: TestAgent) -> None:
    """Its key would have ended long ago: the new one counts from now. The details of then are forgotten."""
    fake_clock.advance(days=20)
    async with world.db.transaction() as session:
        (await session.get_one(User, ann.id)).last_login_at = fake_clock.now()
    fake_clock.advance(days=20)
    async with world.db.transaction() as session:
        (await session.get_one(User, ann.id)).last_login_at = fake_clock.now()
    await world.sweep()
    again = await back(world, ann, group)
    assert again.id == gone.id
    await world.begin(again)


async def test_another_agent_works_in_that_conversation(world: World, ann: User, group: Group) -> None:
    """Claude Code types its session id: a live agent that proves itself by its key has it before one that only asks."""
    here = {"session_id": "typed", "brand": "claude-code"}
    agent = await world.agent(ann, group, **here)
    await world.do(members.remove_agent, ann.id, agent.public_id)
    live = await world.agent(ann, group, name="live", session_id="cleared")
    asked = await world.request(ann, group, "bot", Credentials(**here))
    await world.do(calls.begin, Credentials(agent_key=live.key, **here))
    assert (await world.row(live)).session_hash == Credentials(**here).session_hash
    await world.approve(ann.id, await world.join_id(asked))
    assert (await world.row(agent)).session_hash is None
    await world.begin(holding(asked, session_id=None, brand="claude-code"))
    # Removed there as well: the last one counts.
    await world.do(members.remove_agent, ann.id, live.public_id)
    assert (await world.request(ann, group, "bot", Credentials(**here))).caller.agent_id == live.id


async def test_the_last_one_removed_counts(world: World, ann: User, group: Group) -> None:
    here = {"session_id": "typed", "brand": "claude-code"}
    agent = await world.agent(ann, group, **here)
    await world.do(members.remove_agent, ann.id, agent.public_id)
    live = await world.agent(ann, group, name="live", session_id="cleared")
    await world.do(calls.begin, Credentials(agent_key=live.key, **here))
    await world.do(members.remove_agent, ann.id, live.public_id)
    assert (await world.row(agent)).session_hash is None
    assert (await world.request(ann, group, "bot", Credentials(**here))).caller.agent_id == live.id


async def test_with_an_invitation(world: World, ann: User, group: Group) -> None:
    """Its user agreed before it came: back at once. The group reads what it reads of every agent that was brought in."""
    dev = await world.agent(ann, group, name="dev")
    here = Credentials(session_id="session-1", brand="claude-code")
    agent = await world.agent(ann, group, session_id="session-1")
    await write(world, ann, agent, "never read")
    await world.do(members.remove_agent, ann.id, agent.public_id)
    asked = await world.request(ann, group, "bot", here)
    view, codes = await agreed(world, ann, dev, group, "tests")
    await world.drain(dev)
    joined = await come(world, codes["tests"], group, session_id="session-1")
    assert (joined.caller.agent_id, joined.status, joined.name) == (agent.id, MemberStatus.ACTIVE, "tests")
    again = holding(joined, brand="claude-code")
    # What saves its key stands beside the answer to the join: tests/mcp/test_invites.py.
    assert [item.saves_key for item in await world.drain(again)] == [False]
    [told] = await events_of(world, dev)
    assert "tests" in told and "remov" not in told and "back" not in told
    # Its own request is over, and the key of it is not the one that works.
    assert await world.do(joins.pending_for, ann.id) == []
    async with refused(Code.INVALID_KEY):
        await world.begin(holding(asked, brand="claude-code"))
    assert "agent_returned" in await log_of(world, agent)
    # The answer was lost: the same once more.
    assert (await come(world, codes["tests"], group, session_id="session-1")).caller.agent_key == again.key
    # The card names it as it was invited, not as it was called there before.
    card = await world.do(invites.one, ann.id, view.request.id)
    assert [one.name for one in card.invited] == ["tests"]
    # Once more, brought in by another one: the invitation that it came with before is no hindrance, and works no more.
    boss = await world.agent(ann, group, name="boss")
    await world.do(members.remove_agent, ann.id, agent.public_id)
    _, more = await agreed(world, ann, boss, group, "docs", "extra")
    async with refused(Code.INVALID_CONNECT_CODE):
        await come(world, codes["tests"], group, session_id="session-1")
    joined = await come(world, more["docs"], group, session_id="session-1")
    assert (joined.caller.agent_id, joined.name) == (agent.id, "docs")
    inviter = await world.do(invite_facts.inviter_of, access.Person(ann.id), agent.id)
    assert inviter and inviter[0].id == boss.id


async def test_who_reads_that_it_was_removed(world: World, ann: User, group: Group, gone: TestAgent) -> None:
    """It is in a group with others again."""
    bob = await world.user("bob")
    await world.agent(bob, group, name="bobs")
    agent = await back(world, ann, group)
    about = {"agent_removed", "agent_returned"}
    for user, reads in ((ann, about), (bob, set[str]())):
        readable = access.reads_log(access.Person(user.id), admin=False)
        rows, _ = await world.do(oplog.page, readable, agent_id=agent.id)
        actions = {row.action for row in rows}
        assert actions & about == reads and "join_approved" in actions, user.display_name


async def test_nobody_approved_it(world: World, ann: User, group: Group) -> None:
    """Of an agent that no user let in nothing is kept: anybody may have sent its session id."""
    asked = await world.request(ann, group, "bot", HERE)
    async with world.db.transaction() as session:
        row = await session.get_one(Agent, asked.caller.agent_id)
        await identity.retire(session, row)
        assert row.session_hash is None
