import asyncio
import contextlib
from uuid import uuid4

import pytest
from sqlalchemy import update

from app import clock
from app.errors import Code, DomainError
from app.events import EventHub, Hint, HintStream, HintType
from app.models import Agent, UserStatus
from app.services import calls, groups, joins, messages, presence, questions, upkeep, users, web_sessions
from app.services.identity import Credentials
from app.settings import Settings
from tests.support import FakeClock, World


async def drain(stream: HintStream, seconds: float = 0.3) -> list[Hint]:
    """What arrived; the stream may end."""
    found: list[Hint] = []
    while True:
        try:
            found.append(await asyncio.wait_for(anext(stream), seconds))
        except (TimeoutError, StopAsyncIteration):
            return found


def types(hints: list[Hint]) -> set[str]:
    return {h.type for h in hints}


async def test_hints_reach_who_they_should(world: World, hub: EventHub) -> None:
    ann, bob = await world.user("ann"), await world.user("bob")
    waiting = await world.user("waiting", status=UserStatus.PENDING)
    group = await world.group(ann)
    agent = await world.agent(ann, group)
    with (
        hub.browser(ann.id, active=True) as for_ann,
        hub.browser(bob.id, active=True) as for_bob,
        hub.browser(waiting.id, active=False) as for_waiting,
    ):
        await drain(for_ann), await drain(for_bob)
        sent = await world.send(agent, group, "hello")
        expected = Hint(HintType.MESSAGE, id=str(sent.message.id), group_id=group.public_id)
        assert await drain(for_ann) == [expected] == await drain(for_bob)
        assert expected.data == {"id": str(sent.message.id), "group_id": group.public_id}

        private = await world.do(messages.send_directly, ann.id, agent.public_id, "psst")
        assert await drain(for_ann) == [Hint(HintType.MESSAGE, id=str(private.id), agent_id=agent.public_id)]
        assert await drain(for_bob) == []

        # Of an agent nobody approved only the named user hears, also that it was seen.
        await world.request(ann, group, "new")
        assert types(await drain(for_ann)) == {"join", "todo", "agent"} and await drain(for_bob) == []

        question = await world.do(questions.ask, agent.id, "ok?")
        assert Hint(HintType.QUESTION, id=question.public_id) in await drain(for_ann)
        assert await drain(for_bob) == []

        await world.do(groups.set_paused, bob.id, group.public_id, True)
        assert types(await drain(for_bob)) == {"message", "group", "chats", "todo"}
        assert await drain(for_waiting) == []


async def test_receipts_and_presence_give_hints(world: World, hub: EventHub, fake_clock: FakeClock) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b")
    await world.send(a, group, "1")
    await world.send(a, group, "2")
    with hub.browser(ann.id, active=True) as stream:
        await drain(stream)
        batch = await world.take(b)
        assert await drain(stream) == [Hint(HintType.MESSAGE, group_id=group.public_id)]
        # Taken a second time without a confirmation: the page now says "not confirmed". A third time changes nothing.
        assert (await world.take(b)).last_no == batch.last_no
        assert await drain(stream) == [Hint(HintType.MESSAGE, group_id=group.public_id)]
        await world.take(b)
        assert await drain(stream) == []
        await world.begin(b, batch.last_no)
        assert await drain(stream) == [Hint(HintType.MESSAGE, group_id=group.public_id)]
        await world.begin(b)
        assert await drain(stream) == []
        # Quiet for a while is no news; gone for half an hour is, once.
        fake_clock.advance(minutes=4)
        assert await world.do(presence.sweep) == 0 and await drain(stream) == []
        fake_clock.advance(minutes=27)
        assert await world.do(presence.sweep) == 2
        hints = await drain(stream)
        assert {h.agent_id for h in hints if h.type == "agent"} == {a.public_id, b.public_id} and "todo" in types(hints)
        assert await world.do(presence.sweep) == 0
        assert await drain(stream) == []
        await world.begin(a)
        assert await drain(stream) == [Hint(HintType.AGENT, agent_id=a.public_id), Hint(HintType.TODO)]
        # Starting and ending to wait shows as well, without touching anybody's to-do.
        async with world.db.transaction() as session:
            await presence.touch(session, await session.get_one(Agent, a.id), listen_seconds=40)
        assert await drain(stream) == [Hint(HintType.AGENT, agent_id=a.public_id)]
        async with world.db.transaction() as session:
            await presence.stop_listening(session, await session.get_one(Agent, a.id))
        assert await drain(stream) == [Hint(HintType.AGENT, agent_id=a.public_id)]


async def test_approval_and_sign_out_end_streams(world: World, hub: EventHub) -> None:
    boss = await world.user("boss", admin=True)
    ann = await world.user("ann", status=UserStatus.PENDING)
    token = await world.do(web_sessions.create, ann.id)
    with hub.browser(ann.id, active=False) as stream, hub.browser(boss.id, active=True) as for_boss:
        await world.do(users.decide, boss.id, ann.id, "approve")
        assert [h.type async for h in stream] == ["me"]
        assert types(await drain(for_boss)) == {"todo"}
    with hub.browser(ann.id, active=True) as stream:
        await world.do(web_sessions.end, token)
        assert [h.type async for h in stream] == ["me"]


async def test_slow_browser(hub: EventHub) -> None:
    with hub.browser(uuid4(), active=True) as stream:
        for _ in range(3):
            stream.push(Hint(HintType.CHATS))
        assert len(await drain(stream, 0.05)) == 1
        for n in range(500):
            stream.push(Hint(HintType.MESSAGE, id=str(n)))
        assert len(await drain(stream, 0.05)) <= 200
        hub.begin_shutdown()
        assert [h async for h in stream] == []


async def test_nothing_is_announced_before_the_commit(world: World, hub: EventHub) -> None:
    ann = await world.user()
    with hub.browser(ann.id, active=True) as stream:
        try:
            async with world.db.transaction() as session:
                await groups.create_by_user(session, ann.id, "Never")
                assert await drain(stream, 0.1) == []
                raise RuntimeError
        except RuntimeError:
            pass
        assert await drain(stream, 0.1) == []


async def test_presence_is_written_seldom(world: World, fake_clock: FakeClock) -> None:
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann))

    async def last_seen() -> object:
        return (await world.do(lambda s: s.get_one(Agent, agent.id))).last_seen_at

    async with world.db.transaction() as session:
        await session.execute(update(Agent).values(last_seen_at=clock.now()))
    before = await last_seen()
    fake_clock.advance(seconds=10)
    await world.begin(agent)
    assert await last_seen() == before
    fake_clock.advance(seconds=6)
    await world.begin(agent)
    assert await last_seen() != before


async def test_pending_agent_is_seen_too(world: World) -> None:
    ann = await world.user()
    result = await world.request(ann, await world.group(ann), "new")
    await world.do(calls.begin, Credentials(agent_key=result.caller.agent_key))
    [card] = await world.do(joins.pending_for, ann.id)
    assert presence.of(card.agent) == "idle" and card.agent.shown_presence == "idle"


async def test_streams_are_limited(world: World, hub: EventHub, settings: Settings) -> None:
    """F47: every stream is a connection that stays open, and an account that waits for approval may open one, too."""
    ann = await world.user()
    waiting = await world.user("waiting", status=UserStatus.PENDING)
    with contextlib.ExitStack() as stack:
        for _ in range(settings.streams_per_user):
            stack.enter_context(hub.browser(ann.id, active=True))
        with pytest.raises(DomainError) as refused, hub.browser(ann.id, active=True):
            pass
        assert refused.value.code == Code.TOO_MANY_STREAMS
        # Somebody else is not affected; an account that is not active gets one.
        with hub.browser(waiting.id, active=False):
            with pytest.raises(DomainError), hub.browser(waiting.id, active=False):
                pass
    # A closed page frees its place.
    with hub.browser(ann.id, active=True), hub.browser(waiting.id, active=False):
        pass


async def test_open_pages_hear_when_a_lead_has_been_away_for_hours(world: World, fake_clock: FakeClock, hub: EventHub) -> None:
    """Nobody does anything at that moment. Once, to the people of the group."""
    ann, bob = await world.user(), await world.user("bob")
    group = await world.group(ann, private=True)
    lead = await world.agent(ann, group, name="chief")
    await world.do(groups.set_lead, ann.id, group.public_id, lead.public_id)
    await world.sweep()
    fake_clock.advance(hours=4, minutes=59)
    await world.sweep()
    with hub.browser(ann.id, active=True) as page, hub.browser(bob.id, active=True) as other:
        for minutes, told in ((0.5, set()), (1, {"group", "chats", "todo"}), (0.5, set()), (60, set())):
            fake_clock.advance(minutes=minutes)
            await upkeep.run_all(world.db)
            assert types(await drain(page)) == told, minutes
        assert await drain(other) == []
