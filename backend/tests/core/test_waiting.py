import asyncio
import time
from collections.abc import AsyncIterator
from datetime import timedelta
from urllib.parse import urlsplit
from uuid import UUID

import pytest
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids
from app.db import Database
from app.errors import Code
from app.events import EventHub
from app.models import Agent, Membership, Presence, User, UserStatus, WaitTask
from app.services import (
    calls,
    identity,
    inbox,
    joins,
    members,
    messages,
    questions,
    users,
    waits,
)
from app.services import presence as presences
from app.services.identity import Caller, Credentials
from app.services.waits import AlreadyWaiting, TaskView
from app.settings import Settings
from app.waiting import Ended, Waited, hold
from tests.support import FakeClock, Proxy, TestAgent, World, asleep, refused, until


async def caller(world: World, agent: TestAgent) -> Caller:
    """As `wait_for_messages` begins."""
    return await world.do(calls.begin, agent.creds, waiting=True)


async def pair(world: World) -> tuple[TestAgent, TestAgent, object]:
    ann = await world.user()
    group = await world.group(ann)
    return await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b"), group


async def held(world: World, hub: EventHub, who: Caller, seconds: float = 10, **options: object) -> asyncio.Task[Waited]:
    """A held wait that has certainly begun."""
    known = set(hub._agents.get(who.agent_id, ()))
    task = asyncio.create_task(hold(world.db, hub, who, seconds, **options))  # type: ignore[arg-type]
    await until(lambda: task.done() or asleep(hub, who.agent_id, known) > 0, "the wait sleeps")
    return task


async def waiting(world: World, hub: EventHub, agent: TestAgent, seconds: float = 10, **options: object) -> asyncio.Task[Waited]:
    return await held(world, hub, await caller(world, agent), seconds, **options)


async def open_task(world: World, who: Caller) -> TaskView:
    opened = await world.do(waits.open_task, who)
    assert isinstance(opened, TaskView)
    return opened


async def presence(world: World, agent: TestAgent) -> Presence:
    return (await world.agent_view(agent.public_id)).presence


def test_hold_limits() -> None:
    limit = waits.hold_seconds
    assert limit("codex", url_wait=None, open_questions=0) == limit("hermes", url_wait=None, open_questions=0) == 240
    assert limit("antigravity", url_wait=None, open_questions=0) == 150
    assert limit("claude-code", url_wait=None, open_questions=0) == limit("other", url_wait=None, open_questions=0) == 45
    assert limit("codex", url_wait=None, open_questions=1) == limit("antigravity", url_wait=None, open_questions=2) == 45
    assert limit("antigravity", url_wait=840, open_questions=1) == 840
    assert [limit("other", url_wait=w, open_questions=0) for w in (0, 20, 300, 9999)] == [20, 20, 300, 840]
    # F47: nobody approved the caller, whatever its URL says.
    assert limit("codex", url_wait=840, open_questions=0, approved=False) == 45


async def test_waiting_mail_comes_at_once(world: World, hub: EventHub, monkeypatch: pytest.MonkeyPatch) -> None:
    a, b, group = await pair(world)
    await world.send(a, group, "there already")
    slept: list[asyncio.Event] = []
    wait = asyncio.Event.wait

    async def watched(event: asyncio.Event) -> bool:
        if any(event in signals for signals in hub._agents.values()):
            slept.append(event)
        return await wait(event)

    monkeypatch.setattr(asyncio.Event, "wait", watched)
    result = await hold(world.db, hub, await caller(world, b), 10)
    assert not slept
    assert result.ended == Ended.MESSAGES and [i.text for i in result.batch.items] == ["there already"]
    # Not confirmed: the next wait does not wait either.
    again = await hold(world.db, hub, await caller(world, b), 10)
    assert [i.again for i in again.batch.items] == [True] and not slept
    # The check itself: an empty wait does sleep.
    await world.do(calls.begin, b.creds, again.batch.last_no)
    task = await waiting(world, hub, b)
    assert slept
    task.cancel()


async def test_unconfirmed_mail_stops_ending_waits(world: World, hub: EventHub, settings: Settings) -> None:
    """F28, F40: an agent that never passes last_seen got the same batch at once, on every wait, for ever."""
    a, b, group = await pair(world)
    await world.send(a, group, "never confirmed")
    for again in (False, True):
        result = await hold(world.db, hub, await caller(world, b), 5)
        assert [(i.text, i.again) for i in result.batch.items] == [("never confirmed", again)]
    # Shown twice: it no longer ends a wait, as a held call or as a task ...
    started = time.monotonic()
    assert (await hold(world.db, hub, await caller(world, b), 0.4)).ended == Ended.TIMEOUT
    assert time.monotonic() - started >= 0.4
    opened = await open_task(world, await caller(world, b))
    assert (await world.do(waits.poll_task, opened.task_id)).status == "working"
    await world.do(waits.cancel_task, opened.task_id)
    # ... it stays unread, and comes with the next new message or when the agent checks.
    assert await world.do(inbox.unread, b.id) == (0, 1)
    task = await waiting(world, hub, b)
    await world.send(a, group, "new")
    assert [(i.text, i.again) for i in (await asyncio.wait_for(task, 4)).batch.items] == [
        ("never confirmed", True),
        ("new", False),
    ]
    assert [i.text for i in (await world.take(b)).items] == ["never confirmed", "new"]


async def test_a_reader_that_never_confirms_still_gets_what_is_new(world: World, hub: EventHub) -> None:
    """F40 again, with more unconfirmed messages than one result holds: the reader got its oldest 20 on every call, each
    wait ended at once on the ones behind them, and those (the user's STOP among them) were never shown."""
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b")
    for n in range(22):
        await world.send(a, group, f"m{n}")
    await world.do(messages.send_by_user, ann.id, group.public_id, "STOP everything")

    seen: list[list[str]] = []
    for _ in range(4):
        started = time.monotonic()
        result = await hold(world.db, hub, await caller(world, b), 5)
        assert result.ended == Ended.MESSAGES and time.monotonic() - started < 2.5
        numbers = [i.no for i in result.batch.items]
        # In the order of the inbox, and the number to confirm with is the highest.
        assert numbers == sorted(numbers) and result.batch.last_no == max(numbers)
        seen.append([i.text for i in result.batch.items])
    oldest = [f"m{n}" for n in range(20)]
    # Twice the oldest, as far as one result holds; then what was never shown goes first and the rest fills the result.
    assert seen[0] == seen[1] == oldest
    assert seen[2] == seen[3] == [*oldest[:17], "m20", "m21", "STOP everything"]
    assert result.batch.more and [i.again for i in result.batch.items][-3:] == [True] * 3
    # Everything was shown twice: waits are quiet again, so the budget of empty waits can run (R5).
    started = time.monotonic()
    assert (await hold(world.db, hub, await caller(world, b), 0.4)).ended == Ended.TIMEOUT
    assert time.monotonic() - started >= 0.4
    assert await world.do(inbox.unread, b.id) == (0, 23)
    # Nothing is lost: the highest number confirms all of it, since all of it was shown.
    await world.begin(b, result.batch.last_no)
    assert await world.do(inbox.unread, b.id) == (0, 0)


async def test_a_burst_wakes_once(world: World, hub: EventHub) -> None:
    a, b, group = await pair(world)
    task = await waiting(world, hub, b)
    started = time.monotonic()
    for n in range(3):
        await world.send(a, group, str(n))
        await asyncio.sleep(0.3)
    result = await task
    assert 1.3 < time.monotonic() - started < 2.2
    assert [i.text for i in result.batch.items] == ["0", "1", "2"]


async def test_nothing_happens(world: World, hub: EventHub, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "wait_tick_seconds", 0.2)
    _, b, _ = await pair(world)
    ticks: list[float] = []

    async def tick(elapsed: float) -> None:
        ticks.append(elapsed)

    result = await hold(world.db, hub, await caller(world, b), 0.9, on_tick=tick)
    assert (result.ended, result.batch.items, result.stop_listening) == (Ended.TIMEOUT, (), False)
    assert len(ticks) in (3, 4) and ticks == sorted(ticks)


async def test_clients_that_cannot_be_woken_stop_by_themselves(
    world: World, hub: EventHub, settings: Settings, fake_clock: FakeClock
) -> None:
    """F18, F32: an idle Codex agent was told to wait again for ever: 360 model turns a day for nothing."""
    a, b, group = await pair(world)

    async def empty_wait(**options: object) -> bool:
        result = await hold(world.db, hub, await caller(world, b), 0.1, **options)  # type: ignore[arg-type]
        assert result.ended == Ended.TIMEOUT
        return result.stop_listening

    assert not await empty_wait()
    fake_clock.advance(minutes=settings.idle_listen_minutes - 1)
    assert not await empty_wait()
    fake_clock.advance(minutes=2)
    assert await empty_wait()
    # Said again as long as it keeps waiting; from then on it is shown as not waiting.
    assert await empty_wait()
    assert await presence(world, b) == Presence.IDLE
    # Its user talks to it and it checks: a new budget.
    await world.take(b)
    assert not await empty_wait()
    # A delivered message is one, too.
    fake_clock.advance(minutes=settings.idle_listen_minutes + 1)
    task = await waiting(world, hub, b, 5)
    await world.send(a, group, "work for you")
    done = await asyncio.wait_for(task, 4)
    assert not await hold_once(world, hub, b, done.batch.last_no)
    # Calls that cost no model turn (Antigravity in the background) never get the notice.
    fake_clock.advance(minutes=settings.idle_listen_minutes + 1)
    assert not await empty_wait(costs_turns=False)
    assert await empty_wait()


async def hold_once(world: World, hub: EventHub, agent: TestAgent, last_seen: int | None) -> bool:
    who = await world.do(calls.begin, agent.creds, last_seen, waiting=True)
    return (await hold(world.db, hub, who, 0.1)).stop_listening


async def test_newer_wait_takes_over(world: World, hub: EventHub) -> None:
    a, b, group = await pair(world)
    old = await waiting(world, hub, b)
    new = await waiting(world, hub, b)
    assert (await asyncio.wait_for(old, 1)).ended == Ended.REPLACED
    await world.send(a, group, "for the new one")
    assert [i.text for i in (await new).batch.items] == ["for the new one"]


async def test_newer_wait_takes_over_in_the_middle_of_a_burst(world: World, hub: EventHub) -> None:
    a, b, group = await pair(world)
    old = await waiting(world, hub, b)
    await world.send(a, group, "arrives")
    await asyncio.sleep(0.5)  # the old wait has seen it and collects what follows
    new = await hold(world.db, hub, await caller(world, b), 10)
    assert [(i.text, i.again) for i in new.batch.items] == [("arrives", False)]
    result = await asyncio.wait_for(old, 3)
    assert (result.ended, result.batch.items) == (Ended.REPLACED, ())


async def test_lost_notification_is_only_late(
    world: World, hub: EventHub, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "wait_tick_seconds", 0.5)
    monkeypatch.setattr(settings, "coalesce_seconds", 0.1)
    a, b, group = await pair(world)
    task = await waiting(world, hub, b)
    monkeypatch.setattr("app.services.post.wake_agents", lambda *_: asyncio.sleep(0))
    await world.send(a, group, "silent")
    assert [i.text for i in (await asyncio.wait_for(task, 3)).batch.items] == ["silent"]


async def test_shutdown_ends_held_waits(world: World, hub: EventHub) -> None:
    a, b, group = await pair(world)
    task = await waiting(world, hub, b)
    hub.begin_shutdown()
    assert (await asyncio.wait_for(task, 1)).ended == Ended.SHUTDOWN
    assert (await asyncio.wait_for(hold(world.db, hub, await caller(world, a), 10), 1)).ended == Ended.SHUTDOWN
    # Mail is still handed out.
    await world.send(a, group, "last words")
    assert (await hold(world.db, hub, await caller(world, b), 10)).batch.items


async def test_pending_agent_hears_of_the_approval(world: World, hub: EventHub) -> None:
    ann = await world.user()
    group = await world.group(ann)
    result = await world.request(ann, group, "new")
    who = await world.do(calls.begin, Credentials(agent_key=result.caller.agent_key), waiting=True)
    assert not who.approved
    task = await held(world, hub, who)
    await world.approve(ann.id, await world.join_id(result))
    assert 'approved by "Ann"' in (await asyncio.wait_for(task, 4)).batch.items[0].text


async def test_one_short_held_call_for_whoever_is_not_approved(
    world: World, hub: EventHub, monkeypatch: pytest.MonkeyPatch
) -> None:
    """F47: one join with any address of an approved domain bought any number of 14-minute held calls."""
    monkeypatch.setattr(waits, "HOLD_UNAPPROVED", 60)
    ann = await world.user()
    group = await world.group(ann)
    pending = await world.request(ann, group, "new")
    who = await world.do(calls.begin, Credentials(agent_key=pending.caller.agent_key), waiting=True)
    tasks = [await held(world, hub, who, 840) for _ in range(5)]
    # Only the newest holds, and not for the 840 s it asked for. The short time counts from here on: on a busy machine
    # the older ones ran out before a newer one came.
    monkeypatch.setattr(waits, "HOLD_UNAPPROVED", 0.2)
    newest = await asyncio.wait_for(hold(world.db, hub, who, 840), 15)
    assert [(await asyncio.wait_for(t, 15)).ended for t in tasks] == [Ended.REPLACED] * 5
    assert newest.ended == Ended.TIMEOUT
    # The same for a key that waits to be recognised.
    agent = await world.agent(ann, group, session_id="s-1", brand="codex")
    asked = await world.ask_again(ann, Credentials(session_id="s-1", brand="codex"))
    limited = await world.do(calls.begin, Credentials(agent_key=asked.caller.agent_key), limited_ok=True, waiting=True)
    own = await waiting(world, hub, agent, 840)
    monkeypatch.setattr(waits, "HOLD_UNAPPROVED", 60)
    tasks = [await held(world, hub, limited, 840) for _ in range(3)]
    monkeypatch.setattr(waits, "HOLD_UNAPPROVED", 0.2)
    newest = await asyncio.wait_for(hold(world.db, hub, limited, 840), 15)
    assert [(await asyncio.wait_for(t, 15)).ended for t in tasks] == [Ended.REPLACED] * 3
    assert newest.ended == Ended.TIMEOUT
    # None of that touched the agent's own wait.
    assert not own.done()
    own.cancel()


async def test_waiting_to_be_recognised(world: World, hub: EventHub, settings: Settings) -> None:
    """The key from whoami waits for the user's click and shows nothing of the agent's mail until then."""
    ann = await world.user()
    group = await world.group(ann)
    agent = await world.agent(ann, group, session_id="s-1", brand="codex")
    peer = await world.agent(ann, group, name="peer")
    lost = Credentials(session_id="s-1", brand="codex")
    asked = await world.ask_again(ann, lost)
    limited = await world.do(calls.begin, Credentials(agent_key=asked.caller.agent_key), limited_ok=True, waiting=True)
    await world.send(peer, group, "not for a stranger")
    task = await held(world, hub, limited)
    await asyncio.sleep(0.3)
    assert not task.done()
    assert await presence(world, agent) == Presence.IDLE  # the stranger's wait is not the agent's presence
    [card] = await world.do(joins.pending_for, ann.id)
    await world.approve(ann.id, card.membership.id)
    done = await asyncio.wait_for(task, 4)
    assert done.ended == Ended.MESSAGES
    assert next(i.text for i in done.batch.items) == "not for a stranger"
    assert "recognised you again" in done.batch.items[-1].text

    # Rejected: the wait ends with what to do next, and nothing was shown.
    again = await world.ask_again(ann, lost)
    limited = await world.do(calls.begin, Credentials(agent_key=again.caller.agent_key), limited_ok=True, waiting=True)
    await world.send(peer, group, "still not")
    task = await held(world, hub, limited)
    [card] = await world.do(joins.pending_for, ann.id)
    await world.do(joins.reject, ann.id, card.membership.id)
    async with refused(Code.INVALID_KEY) as gone:
        await asyncio.wait_for(task, 2)
    assert "did not approve" in gone.error.message and "Do not ask again unless your user tells you" in gone.error.message


@pytest.mark.parametrize("how", ["held", "task"])
async def test_an_approval_between_two_looks_is_no_rejection(
    world: World, fake_clock: FakeClock, monkeypatch: pytest.MonkeyPatch, how: str
) -> None:
    """The agent is read, the user approves, then the request is read, and is gone. The agent heard that its user refused."""
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann), session_id="s-1", brand="codex")
    asked = await world.ask_again(ann, Credentials(session_id="s-1", brand="codex"))
    limited = await world.do(calls.begin, Credentials(agent_key=asked.caller.agent_key), limited_ok=True, waiting=True)
    opened = await open_task(world, limited)
    [card] = await world.do(joins.pending_for, ann.id)
    real = identity.pending_recognition

    async def approved_meanwhile(session: AsyncSession, agent_id: UUID) -> Membership | None:
        monkeypatch.setattr(identity, "pending_recognition", real)
        await world.approve(ann.id, card.membership.id)
        return await real(session, agent_id)

    monkeypatch.setattr(identity, "pending_recognition", approved_meanwhile)
    if how == "held":
        found = await world.do(waits.recognition, limited)
        assert found and (found.agent_id, found.agent_key, found.limited) == (agent.id, asked.caller.agent_key, False)
        return
    seen = await world.do(waits.poll_task, opened.task_id)
    assert (seen.status, seen.caller.limited) == ("working", False)
    fake_clock.advance(seconds=5)
    seen = await world.do(waits.poll_task, opened.task_id)
    assert seen.status == "completed" and seen.batch and "recognised you again" in seen.batch.items[-1].text
    assert seen.caller.agent_key == asked.caller.agent_key


async def test_disabled_user_ends_the_wait(world: World, hub: EventHub) -> None:
    boss = await world.user("boss", admin=True)
    ann = await world.user("ann")
    agent = await world.agent(ann, await world.group(ann))
    task = await waiting(world, hub, agent)
    await world.do(users.decide, boss.id, ann.id, "disable")
    async with refused(Code.USER_NOT_ACTIVE):
        await asyncio.wait_for(task, 2)


async def test_removal_ends_the_wait(world: World, hub: EventHub) -> None:
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann))
    task = await waiting(world, hub, agent)
    opened_by = await caller(world, agent)
    await world.do(members.remove_agent, ann.id, agent.public_id)
    async with refused(Code.AGENT_REMOVED):
        await asyncio.wait_for(task, 2)
    async with refused(Code.AGENT_REMOVED):
        await hold(world.db, hub, opened_by, 1)


async def test_removed_while_mail_is_handed_over(
    world: World, hub: EventHub, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A burst is being collected, or a poll waits for the lock: the word of the removal all the same, no "replaced", no text."""
    monkeypatch.setattr(settings, "coalesce_seconds", 0.5)
    ann = await world.user()
    group = await world.group(ann)
    a, b, c = [await world.agent(ann, group, name=name) for name in "abc"]
    for one in (b, c):
        await world.drain(one)
    task = await waiting(world, hub, b)
    await world.send(a, group, "said before the removal")
    await asyncio.sleep(0.1)
    await world.do(members.remove_agent, ann.id, b.public_id)
    async with refused(Code.AGENT_REMOVED):
        await asyncio.wait_for(task, 3)

    opened = await open_task(world, await caller(world, c))
    await world.send(a, group, "and this one")
    await asyncio.sleep(0.6)
    async with world.db.transaction() as session:
        await members.remove_agent(session, ann.id, c.public_id)
        poll = asyncio.create_task(world.do(waits.poll_task, opened.task_id))
        await asyncio.sleep(0.3)
        assert not poll.done()
    async with refused(Code.AGENT_REMOVED):
        await asyncio.wait_for(poll, 3)


async def test_a_task_hears_of_the_removal(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    """Its client polls on, and is told at the next poll, also days later."""
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b")
    await world.drain(b)
    first = await open_task(world, await caller(world, b))
    await world.send(a, group, "read by nobody any more")
    fake_clock.advance(seconds=5)
    assert (await world.do(waits.poll_task, first.task_id)).batch  # and nobody confirmed it
    second = await open_task(world, await caller(world, b))
    await world.do(members.remove_agent, ann.id, b.public_id)
    # What came is not given out again either.
    for task in (first, second, second):
        async with refused(Code.AGENT_REMOVED) as told:
            await world.do(waits.poll_task, task.task_id)
        assert "join again only if your user asks" in told.error.message and told.error.data == {"agent_id": b.public_id}
    assert await presence(world, b) == Presence.OFFLINE
    fake_clock.advance(days=settings.task_ttl_days, minutes=-1)
    await world.do(waits.sweep_tasks)
    async with refused(Code.AGENT_REMOVED):
        await world.do(waits.poll_task, second.task_id)
    for _ in range(2):  # it runs out, and an hour later it goes
        fake_clock.advance(minutes=settings.task_keep_minutes + 2)
        await world.do(waits.sweep_tasks)
    async with refused(Code.UNKNOWN_TASK):
        await world.do(waits.poll_task, second.task_id)


async def shown_listening(world: World, agent: TestAgent, task: asyncio.Task[Waited]) -> None:
    """Looked for, not at one moment: the wait writes it after it began, and again with every tick."""
    while await presence(world, agent) != Presence.LISTENING:
        assert not task.done(), "the wait ended and was never shown as listening"
        await asyncio.sleep(0.05)


async def test_a_held_wait_is_listening(
    world: World, hub: EventHub, settings: Settings, monkeypatch: pytest.MonkeyPatch, fake_clock: FakeClock
) -> None:
    monkeypatch.setattr(settings, "wait_tick_seconds", 0.4)
    _, b, _ = await pair(world)
    assert await presence(world, b) == Presence.IDLE
    task = await waiting(world, hub, b, 3.0)
    await shown_listening(world, b, task)
    fake_clock.advance(minutes=40)
    await shown_listening(world, b, task)
    row = await world.row(b)
    assert row.last_seen_at and clock.now() - row.last_seen_at < timedelta(seconds=5)
    await task
    # Over: it is at work, or gone; that shows later.
    assert await presence(world, b) == Presence.IDLE
    fake_clock.advance(minutes=31)
    assert await presence(world, b) == Presence.OFFLINE


async def test_reconnects_after_losing_the_connection(world: World, hub: EventHub, settings: Settings) -> None:
    a, b, group = await pair(world)
    task = await waiting(world, hub, b)
    ann = await world.do(lambda s: s.scalar(select(Agent.user_id).where(Agent.id == a.id)))
    with hub.browser(ann, active=True) as stream:
        async with world.db.engine.begin() as connection:
            killed = await connection.execute(
                text(
                    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                    "WHERE datname = current_database() AND pid <> pg_backend_pid() AND query LIKE 'LISTEN%'"
                )
            )
            assert len(killed.all()) == 1
        await asyncio.sleep(0.1)
        await asyncio.wait_for(hub.connected.wait(), 5)
        # Browsers are told to refetch everything they may have missed.
        types = {(await asyncio.wait_for(anext(stream), 1)).type for _ in range(8)}
        assert len(types) == 8
    await world.send(a, group, "after the break")
    assert [i.text for i in (await asyncio.wait_for(task, 4)).batch.items] == ["after the break"]


@pytest.fixture
async def flaky(database_url: str) -> AsyncIterator[tuple[Database, Proxy]]:
    """The same database, reached through a relay that can be cut."""
    url = urlsplit(database_url)
    assert url.hostname and url.port
    proxy = Proxy(url.hostname, url.port)
    await proxy.start()
    through = url._replace(scheme="postgresql+asyncpg", netloc=f"{url.username}:{url.password}@127.0.0.1:{proxy.port}")
    database = Database(through.geturl(), pool_size=5)
    yield database, proxy
    await database.dispose()
    if proxy._server:
        await proxy.cut()


async def test_a_short_database_outage(
    world: World, hub: EventHub, flaky: tuple[Database, Proxy], settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """F72: while PostgreSQL restarted, held waits and task polls ended with a raw driver error."""
    monkeypatch.setattr(settings, "wait_tick_seconds", 0.2)
    monkeypatch.setattr("app.waiting._RETRY_SECONDS", 0.2)
    database, proxy = flaky
    a, b, group = await pair(world)
    opened = await open_task(world, await caller(world, b))
    await world.do(waits.cancel_task, opened.task_id)
    through = World(database)
    task = asyncio.create_task(hold(database, hub, await caller(through, b), 30))
    await asyncio.sleep(0.5)

    await proxy.cut()
    await asyncio.sleep(1.0)
    assert not task.done()
    # Any other call says what it is and that the same call works again in a moment.
    for action in (lambda s: waits.poll_task(s, opened.task_id), lambda s: calls.begin(s, b.creds)):
        async with refused(Code.UNAVAILABLE) as away:
            await through.do(action)
        assert away.error.data["retry_after"] and "repeat the same call" in away.error.message
    # A wait that runs out meanwhile ends as an empty wait, not as an error.
    replaced = asyncio.create_task(hold(database, hub, await caller(world, a), 0.5))
    assert (await asyncio.wait_for(replaced, 3)).ended == Ended.TIMEOUT

    await proxy.start()
    await world.send(a, group, "after the outage")
    done = await asyncio.wait_for(task, 6)
    assert (done.ended, [i.text for i in done.batch.items]) == (Ended.MESSAGES, ["after the outage"])
    assert (await through.do(waits.poll_task, opened.task_id)).status == "cancelled"


# --- tasks ---


async def test_task_life(world: World, fake_clock: FakeClock) -> None:
    a, b, group = await pair(world)
    opened = await open_task(world, await caller(world, b))
    assert opened.status == "working" and opened.batch is None and opened.caller.agent_key is None
    assert (await world.do(waits.poll_task, opened.task_id)).status == "working"
    await world.send(a, group, "one")
    # Not yet: more may follow.
    assert (await world.do(waits.poll_task, opened.task_id)).status == "working"
    await world.send(a, group, "two")
    fake_clock.advance(seconds=1.6)
    done = await world.do(waits.poll_task, opened.task_id)
    assert (done.status, done.reason, done.emptied) == ("completed", "messages", False)
    assert done.batch and [(i.text, i.again) for i in done.batch.items] == [("one", False), ("two", False)]
    assert done.caller.agent_key == b.key  # restated for a compacted context
    # A client that lost the answer gets the same result again, also after more mail arrived.
    await world.send(a, group, "three")
    again = await world.do(waits.poll_task, opened.task_id)
    assert again.batch and [(i.text, i.again) for i in again.batch.items] == [("one", False), ("two", False)]
    assert again.caller.agent_key == b.key


async def test_a_task_id_is_stored_as_a_hash(world: World) -> None:
    """F75: whoever read a database dump could poll every task and was handed the agents' keys."""
    _, b, _ = await pair(world)
    opened = await open_task(world, await caller(world, b))
    [row] = (await world.do(lambda s: s.scalars(select(WaitTask)))).all()
    stored = repr({c.name: getattr(row, c.name) for c in WaitTask.__table__.columns})
    assert opened.task_id not in stored and b.key not in stored
    assert row.task_hash == ids.sha256(opened.task_id) and row.key_epoch == 1
    for made_up in ("made-up", ids.new_token(), row.task_hash.hex(), "half \ud83d"):
        async with refused(Code.UNKNOWN_TASK):
            await world.do(waits.poll_task, made_up)
        async with refused(Code.UNKNOWN_TASK):
            await world.do(waits.cancel_task, made_up)


async def test_a_finished_task_is_emptied(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    """F34: the id is printed in the transcript, and for eight days it returned the texts and the current key."""
    a, b, group = await pair(world)

    async def completed(text: str) -> TaskView:
        opened = await open_task(world, await caller(world, b))
        await world.send(a, group, text)
        fake_clock.advance(seconds=2)
        done = await world.do(waits.poll_task, opened.task_id)
        assert done.batch and done.caller.agent_key == b.key
        return done

    # Once the agent confirmed the batch ...
    first = await completed("confirmed")
    await world.begin(b, first.batch.last_no)
    emptied = await world.do(waits.poll_task, first.task_id)
    assert (emptied.status, emptied.reason, emptied.emptied, emptied.batch) == ("completed", "messages", True, None)
    assert emptied.caller.agent_key is None and "confirmed" not in repr(emptied)
    # ... or an hour after it finished, confirmed or not, also when nobody polls in between.
    second = await completed("never confirmed")
    fake_clock.advance(minutes=settings.task_keep_minutes - 2)
    assert (await world.do(waits.poll_task, second.task_id)).batch
    third = await completed("swept")
    fake_clock.advance(minutes=3)
    late = await world.do(waits.poll_task, second.task_id)
    assert (late.emptied, late.batch, late.caller.agent_key) == (True, None, None)
    assert (await world.do(waits.poll_task, third.task_id)).batch
    fake_clock.advance(minutes=settings.task_keep_minutes)
    await world.sweep()
    rows = (await world.do(lambda s: s.scalars(select(WaitTask).order_by(WaitTask.id)))).all()
    assert [(r.emptied_at is not None, r.inbox_nos) for r in rows] == [(True, None)] * 3
    # The row stays for its seven days, so that a late poll gets an answer and not an error; then it is gone.
    assert (await world.do(waits.poll_task, third.task_id)).emptied
    fake_clock.advance(days=settings.task_ttl_days)
    await world.sweep()
    async with refused(Code.UNKNOWN_TASK):
        await world.do(waits.poll_task, third.task_id)


async def test_a_task_that_ran_its_days_ends_empty_also_when_the_sweeper_sees_it_first(
    world: World, settings: Settings, fake_clock: FakeClock
) -> None:
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann))
    task = await open_task(world, await caller(world, agent))
    fake_clock.advance(days=settings.task_ttl_days)
    await world.sweep()
    ended = await world.do(waits.poll_task, task.task_id)
    assert (ended.status, ended.reason, ended.batch, ended.caller.agent_key) == ("completed", "expired", None, agent.key)
    fake_clock.advance(minutes=settings.task_keep_minutes)
    await world.sweep()
    async with refused(Code.UNKNOWN_TASK):
        await world.do(waits.poll_task, task.task_id)


async def test_a_new_key_ends_the_tasks(world: World, fake_clock: FakeClock) -> None:
    """F81: a task id from a debug log kept returning the key that was valid now, also after the key was replaced."""
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b", session_id="s", brand="codex")
    working = await open_task(world, await caller(world, b))
    await world.send(a, group, "hi")
    fake_clock.advance(seconds=2)
    finished = await world.do(waits.poll_task, working.task_id)
    assert finished.caller.agent_key == b.key
    asked = await world.ask_again(ann, Credentials(session_id="s", brand="codex"))
    # While the request waits, nothing changes for the agent's own tasks.
    assert (await world.do(waits.poll_task, working.task_id)).caller.agent_key == b.key
    [card] = await world.do(joins.pending_for, ann.id)
    await world.approve(ann.id, card.membership.id)
    for call in (waits.poll_task, waits.cancel_task):
        async with refused(Code.UNKNOWN_TASK):
            await world.do(call, working.task_id)
    # With the new key it waits again.
    mine = Credentials(agent_key=asked.caller.agent_key, session_id="s", brand="codex")
    renewed = await world.do(calls.begin, mine, waiting=True)
    opened = await open_task(world, renewed)
    done = await world.do(waits.poll_task, opened.task_id)
    assert done.caller.agent_key == asked.caller.agent_key != b.key
    # A removal: nothing but the word of it (`test_a_task_hears_of_the_removal`).
    await world.do(members.remove_agent, ann.id, b.public_id)
    async with refused(Code.AGENT_REMOVED):
        await world.do(waits.poll_task, opened.task_id)


@pytest.mark.parametrize(
    ("call", "mail", "later"),
    [
        (waits.poll_task, True, 0),
        (waits.poll_task, True, 5),
        (waits.poll_task, False, 5),
        (waits.cancel_task, False, 0),
        (waits.cancel_task, True, 5),
    ],
)
async def test_a_new_key_while_a_poll_waits(
    world: World, fake_clock: FakeClock, settings: Settings, monkeypatch: pytest.MonkeyPatch, call, mail: bool, later: int
) -> None:
    """The approval takes the row away in the middle of it: no such task, and no "Internal server error". `later`: the poll
    would also note when it came."""
    monkeypatch.setattr(settings, "coalesce_seconds", 0)
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b", session_id="s", brand="codex")
    opened = await open_task(world, await caller(world, b))
    await world.ask_again(ann, Credentials(session_id="s", brand="codex"))
    [card] = await world.do(joins.pending_for, ann.id)
    if mail:
        await world.send(a, group, "hi")
    fake_clock.advance(seconds=later)
    async with world.db.transaction() as session:
        code = (await session.get_one(Membership, card.membership.id)).code
        await joins.approve(session, ann.id, card.membership.id, code or "")
        await session.flush()
        asked = asyncio.create_task(world.do(call, opened.task_id))
        await asyncio.sleep(0.3)
        assert not asked.done()
    async with refused(Code.UNKNOWN_TASK):
        await asyncio.wait_for(asked, 3)


async def test_a_task_waits_to_be_recognised(world: World, fake_clock: FakeClock) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b", session_id="s", brand="codex")
    own = await open_task(world, await caller(world, b))
    asked = await world.ask_again(ann, Credentials(session_id="s", brand="codex"))
    limited = await world.do(calls.begin, Credentials(agent_key=asked.caller.agent_key), limited_ok=True, waiting=True)
    first = await open_task(world, limited)
    second = await open_task(world, limited)  # one per key
    async with refused(Code.UNKNOWN_TASK):
        await world.do(waits.poll_task, first.task_id)
    await world.send(a, group, "for the agent")
    fake_clock.advance(seconds=5)
    seen = await world.do(waits.poll_task, second.task_id)
    assert (seen.status, seen.batch, seen.caller.agent_key, seen.caller.limited) == ("working", None, None, True)
    # The agent's own task is not disturbed by it and still delivers.
    assert (await world.do(waits.poll_task, own.task_id)).batch
    [card] = await world.do(joins.pending_for, ann.id)
    await world.approve(ann.id, card.membership.id)
    # The agent's older task died with its key; the new one is an ordinary task from here on.
    async with refused(Code.UNKNOWN_TASK):
        await world.do(waits.poll_task, own.task_id)
    fake_clock.advance(seconds=2)
    done = await world.do(waits.poll_task, second.task_id)
    assert done.status == "completed" and done.caller.agent_key == asked.caller.agent_key
    assert done.batch and next(i.text for i in done.batch.items) == "for the agent"
    assert "recognised you again" in done.batch.items[-1].text


@pytest.mark.parametrize("end", ["rejected", "ran out"])
async def test_a_task_hears_that_the_user_said_no(world: World, fake_clock: FakeClock, end: str) -> None:
    """It was told "no such task", then "ask with the connect code", and put the next card up right after the rejection."""
    ann = await world.user()
    await world.agent(ann, await world.group(ann), session_id="s-1", brand="codex")
    lost = Credentials(session_id="s-1", brand="codex")

    async def waits_as_a_task() -> TaskView:
        asked = await world.ask_again(ann, lost)
        limited = await world.do(calls.begin, Credentials(agent_key=asked.caller.agent_key), limited_ok=True, waiting=True)
        return await open_task(world, limited)

    opened = await waits_as_a_task()
    if end == "rejected":
        [card] = await world.do(joins.pending_for, ann.id)
        await world.do(joins.reject, ann.id, card.membership.id)
    else:
        fake_clock.advance(minutes=31)
    for _ in range(2):  # the answer may get lost
        async with refused(Code.INVALID_KEY) as told:
            await world.do(waits.poll_task, opened.task_id)
        assert "did not approve" in told.error.message and "Do not ask again unless your user tells you" in told.error.message
    # Its user wants it after all: the task of the request before is still that one's, then it is gone with its key.
    again = await waits_as_a_task()
    async with refused(Code.INVALID_KEY):
        await world.do(waits.poll_task, opened.task_id)
    assert (await world.do(waits.poll_task, again.task_id)).status == "working"
    [card] = await world.do(joins.pending_for, ann.id)
    await world.approve(ann.id, card.membership.id)
    async with refused(Code.UNKNOWN_TASK):
        await world.do(waits.poll_task, opened.task_id)


async def test_cancelling_a_wait_to_be_recognised(world: World) -> None:
    """It was refused as unknown, and with that undone: the task went on."""
    ann = await world.user()
    await world.agent(ann, await world.group(ann), session_id="s-1", brand="codex")
    asked = await world.ask_again(ann, Credentials(session_id="s-1", brand="codex"))
    limited = await world.do(calls.begin, Credentials(agent_key=asked.caller.agent_key), limited_ok=True, waiting=True)
    opened = await open_task(world, limited)
    for look in (waits.cancel_task, waits.poll_task, waits.cancel_task):
        seen = await world.do(look, opened.task_id)
        assert (seen.status, seen.reason, seen.batch, seen.caller.agent_key) == ("cancelled", "cancelled", None, None)
    # The request itself waits on.
    assert len(await world.do(joins.pending_for, ann.id)) == 1


async def test_unconfirmed_mail_completes_the_next_task(world: World) -> None:
    a, b, group = await pair(world)
    await world.send(a, group, "lost on the way")
    await world.take(b)
    opened = await open_task(world, await caller(world, b))
    done = await world.do(waits.poll_task, opened.task_id)
    assert done.batch and [i.again for i in done.batch.items] == [True]


async def test_mail_read_by_another_call_does_not_wake_again(world: World, fake_clock: FakeClock) -> None:
    a, b, group = await pair(world)
    opened = await open_task(world, await caller(world, b))
    await world.send(a, group, "read while busy")
    fake_clock.advance(seconds=1)
    await world.take(b)
    fake_clock.advance(seconds=5)
    assert (await world.do(waits.poll_task, opened.task_id)).status == "working"
    await world.send(a, group, "new")
    fake_clock.advance(seconds=5)
    done = await world.do(waits.poll_task, opened.task_id)
    assert done.batch and [i.text for i in done.batch.items] == ["read while busy", "new"]


async def test_one_live_wait(world: World, hub: EventHub, fake_clock: FakeClock, settings: Settings) -> None:
    """F68, F30: every new wait ended the old task as one more model turn, and a forked session took the mail."""
    a, b, group = await pair(world)
    who = await caller(world, b)
    opened = list(await asyncio.gather(*(world.do(waits.open_task, who) for _ in range(5))))
    [live] = [r for r in opened if isinstance(r, TaskView)]
    # The others created nothing and were told since when the agent is waiting.
    assert [r.since for r in opened if isinstance(r, AlreadyWaiting)] == [live.created_at] * 4
    assert len((await world.do(lambda s: s.scalars(select(WaitTask)))).all()) == 1
    # While its client polls it, also a held call is a second wait.
    for _ in range(3):
        fake_clock.advance(seconds=settings.task_poll_ms / 1000)
        assert (await world.do(waits.poll_task, live.task_id)).status == "working"
        assert isinstance(await world.do(waits.open_task, who), AlreadyWaiting)
        assert (await hold(world.db, hub, who, 5)).ended == Ended.ALREADY_WAITING
    # The live task still delivers.
    await world.send(a, group, "to the one that waits")
    fake_clock.advance(seconds=2)
    done = await world.do(waits.poll_task, live.task_id)
    assert done.batch and done.caller.agent_key == b.key

    # A task that nobody polls (the terminal was closed) is replaced, and says nothing of value any more.
    stale = await open_task(world, await world.do(calls.begin, b.creds, done.batch.last_no, waiting=True))
    fake_clock.advance(seconds=3 * settings.task_poll_ms / 1000 + 1)
    fresh = await open_task(world, who)
    replaced = await world.do(waits.poll_task, stale.task_id)
    assert (replaced.status, replaced.reason, replaced.batch, replaced.caller.agent_key) == ("completed", "replaced", None, None)
    # So is a task by a held call, and a held call by a task.
    fake_clock.advance(seconds=60)
    task = await waiting(world, hub, b)
    assert (await world.do(waits.poll_task, fresh.task_id)).reason == "replaced"
    await open_task(world, who)
    assert (await asyncio.wait_for(task, 1)).ended == Ended.REPLACED


async def test_task_expiry_and_cancel(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    _, b, _ = await pair(world)
    who = await caller(world, b)
    cancelled = await open_task(world, who)
    assert await presence(world, b) == Presence.LISTENING
    gone = await world.do(waits.cancel_task, cancelled.task_id)
    assert (gone.status, gone.caller.agent_key) == ("cancelled", None)
    assert (await world.do(waits.poll_task, cancelled.task_id)).status == "cancelled"
    assert await presence(world, b) == Presence.IDLE
    opened = await open_task(world, who)
    fake_clock.advance(days=7, seconds=1)
    async with world.db.transaction() as session:
        await session.execute(update(User).values(last_login_at=fake_clock.now()))
    done = await world.do(waits.poll_task, opened.task_id)
    assert (done.status, done.reason, done.batch) == ("completed", "expired", None)
    assert done.caller.agent_key == b.key  # to wait again it needs its key
    assert (await world.do(waits.cancel_task, opened.task_id)).status == "completed"
    fake_clock.advance(minutes=settings.task_keep_minutes)
    await world.sweep()
    async with refused(Code.UNKNOWN_TASK):
        await world.do(waits.poll_task, opened.task_id)


async def test_a_polled_task_is_listening(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    _, b, _ = await pair(world)
    opened = await open_task(world, await caller(world, b))
    fake_clock.advance(minutes=40)
    await world.do(presences.sweep)
    row = await world.row(b)
    assert (await presence(world, b), row.shown_presence) == (Presence.OFFLINE, "offline")
    await world.do(waits.poll_task, opened.task_id)
    row = await world.row(b)
    assert row.shown_presence == "listening" and row.last_seen_at and clock.now() - row.last_seen_at < timedelta(seconds=5)
    # Three poll intervals without a poll: it stopped waiting, but was here a moment ago.
    fake_clock.advance(seconds=3 * settings.task_poll_ms / 1000 + 0.5)
    assert await presence(world, b) == Presence.IDLE
    assert await world.do(presences.sweep) == 1
    assert (await world.row(b)).shown_presence == "idle"


async def test_disabled_user_and_tasks(world: World, fake_clock: FakeClock) -> None:
    ann = await world.user()
    group = await world.group(ann)
    agent, peer = await world.agent(ann, group), await world.agent(await world.user("bob"), group, name="peer")
    working = await open_task(world, await caller(world, agent))
    await world.send(peer, group, "x")
    fake_clock.advance(seconds=2)
    finished = await world.do(waits.poll_task, working.task_id)
    assert finished.batch
    async with world.db.transaction() as session:
        await session.execute(update(User).where(User.id == ann.id).values(status=UserStatus.DISABLED))
    # F75: also a finished task no longer hands out its texts.
    async with refused(Code.USER_NOT_ACTIVE):
        await world.do(waits.poll_task, working.task_id)


async def test_answer_and_direct_message_wake(
    world: World, hub: EventHub, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "coalesce_seconds", 0.05)
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann))
    question = await world.do(questions.ask, agent.id, "ok?")
    task = await waiting(world, hub, agent)
    await world.do(questions.answer_on_web, ann.id, question.public_id, "ok")
    answer = (await asyncio.wait_for(task, 3)).batch
    assert answer.items[0].kind == "answer"
    await world.begin(agent, answer.last_no)
    task = await waiting(world, hub, agent)
    await world.do(messages.send_directly, ann.id, agent.public_id, "hello")
    assert (await asyncio.wait_for(task, 3)).batch.items[0].text == "hello"
