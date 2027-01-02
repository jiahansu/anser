"""`/clear` closes an agent (section 17): what waited in its terminal goes quiet, what is for it stays until it is opened again,
and what was opened is no copy of anybody."""

import pytest

from app import launcher_routes
from app.models import Agent
from app.services import calls, inbox, recognition, waits
from app.services.identity import Credentials
from app.services.waits import AlreadyWaiting, TaskView
from tests.api.launcher import Desk, Session, run_by_name
from tests.support import FakeClock, TestAgent, World


@pytest.fixture(autouse=True)
def _short_polls(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(launcher_routes, "HOLD_SECONDS", 0.0)


async def _asks(world: World, agent: TestAgent) -> TaskView | AlreadyWaiting:
    """As Claude Code does it: the call names no conversation."""
    creds = Credentials(agent_key=agent.key, brand="claude-code")
    return await world.do(waits.open_task, await world.do(calls.begin, creds, waiting=True))


async def _waits(world: World, agent: TestAgent) -> str:
    opened = await _asks(world, agent)
    assert isinstance(opened, TaskView)
    return opened.task_id


async def _hears(world: World, task: str) -> tuple[str, list[str]]:
    """What the client of this task is told, and the messages with it."""
    view = await world.do(waits.poll_task, task)
    return view.status, [item.text for item in view.batch.items] if view.batch else []


@pytest.fixture
async def room(desk: Desk, fake_clock: FakeClock) -> Desk:
    """The three are open again, and `api` waits."""
    for one in desk.launcher.sessions:
        one.state = "open"
    await desk.launcher.report()
    fake_clock.advance(seconds=1)
    return desk


async def _seen(desk: Desk) -> tuple[str, str]:
    """By its user, on the page."""
    [entry] = [one for one in (await desk.computer())["agents"] if one["agent"]["name"] == "api"]
    return entry["state"], entry["agent"]["presence"]


async def _message(desk: Desk, clock: FakeClock, text: str) -> None:
    await desk.world.send(desk.agents[1], desk.group, text, to="api")
    clock.advance(seconds=2)


async def test_what_waited_in_a_cleared_terminal_goes_quiet(room: Desk, fake_clock: FakeClock) -> None:
    world, one, api = room.world, room.launcher, room.agents[0]
    was = one.sessions[0]
    old = await _waits(world, api)
    assert await _hears(world, old) == ("working", []) and await _seen(room) == ("open", "listening")
    one.clear(was)
    await one.report()
    assert await _seen(room) == ("closed", "idle")
    await _message(room, fake_clock, "for the one before")
    assert await _hears(world, old) == ("working", []) and await _seen(room) == ("closed", "idle")
    # Its user did that: it is no loss of a reboot, also when the others are one.
    one.boot()
    await one.report()
    await world.go_offline(api)
    [card] = (await room.page.get("/todo"))["cut_off"]
    assert [entry["agent"]["name"] for entry in card["agents"]] == ["docs", "web"] and card["closed"] == []

    await room.restore(api)
    [command] = await one.poll()
    assert (command["do"], command["agent_id"]) == ("resume", api.public_id)
    assert await _hears(world, old) == ("working", [])
    fake_clock.advance(seconds=5)
    new = await _waits(world, api)
    was.cleared = False
    await one.opens(command)
    assert await _hears(world, new) == ("completed", ["for the one before"])
    assert await _hears(world, old) == ("working", []) and (await room.runs())["api"]["listening"]
    await world.do(calls.begin, api.creds, 99)
    # A new key, and the end of its time: that window hears of neither.
    async with world.db.transaction() as session:
        agent = await session.get_one(Agent, api.id, with_for_update=True)
        agent.key_epoch = agent.key_issued = agent.key_issued + 1
        await waits.drop_tasks(session, agent)
    for _ in range(3):
        fake_clock.advance(days=4)
        for _ in range(2):
            assert await _hears(world, old) == ("working", [])
            await world.sweep()
            fake_clock.advance(minutes=50)
    # Nobody asks any more.
    fake_clock.advance(hours=2)
    await world.sweep()
    with pytest.raises(Exception, match="no such task"):
        await _hears(world, old)


async def test_its_end_is_told_once(room: Desk, fake_clock: FakeClock) -> None:
    """The launcher says so with every report until it sees the conversation open. By then it may have waited already."""
    world, one, api = room.world, room.launcher, room.agents[0]
    was = one.sessions[0]
    await _waits(world, api)
    one.clear(was)
    await one.report()
    fake_clock.advance(seconds=5)
    new = await _waits(world, api)
    one.folders = one.folders[:1]
    await one.report()
    await _message(room, fake_clock, "hello")
    assert await _hears(world, new) == ("completed", ["hello"])
    await world.do(calls.begin, api.creds, 99)
    # Cleared once more, and nobody saw it open in between.
    again = await _waits(world, api)
    fake_clock.advance(seconds=5)
    one.clear(was)
    await one.report()
    await _message(room, fake_clock, "later")
    assert await _hears(world, again) == ("working", [])


async def test_back_in_the_same_terminal_it_waits_as_before(room: Desk, fake_clock: FakeClock) -> None:
    """`/clear` by mistake, then `/resume`: the agent still takes its old wait for one, and its client asks for it."""
    world, one, api = room.world, room.launcher, room.agents[0]
    was = one.sessions[0]
    old = await _waits(world, api)
    one.clear(was)
    await one.report()
    await _message(room, fake_clock, "meanwhile")
    assert await _hears(world, old) == ("working", []) and await _seen(room) == ("closed", "idle")
    one.resume(was)
    await one.report()
    assert await _hears(world, old) == ("completed", ["meanwhile"]) and await _seen(room) == ("open", "listening")
    await world.do(calls.begin, api.creds, 99)
    # Said again, it brings nothing back that has ended; and a second time around is one more.
    next_one = await _waits(world, api)
    await one.report(agents=one.state()["agents"])
    assert isinstance(await _asks(world, api), AlreadyWaiting)
    one.clear(was)
    await one.report()
    assert await _hears(world, next_one) == ("working", []) and (await _seen(room))[1] == "idle"
    one.resume(was)
    await one.report()
    await _hears(world, next_one)
    assert isinstance(await _asks(world, api), AlreadyWaiting)


async def test_open_in_another_window_the_old_one_stays_quiet(room: Desk, fake_clock: FakeClock) -> None:
    """Opened again by hand, or by a launcher: what goes on in the first terminal is still not the agent."""
    world, one, api = room.world, room.launcher, room.agents[0]
    was = one.sessions[0]
    old = await _waits(world, api)
    one.clear(was)
    await one.report()
    was.state, was.cleared = "open", False
    await one.report()
    await _message(room, fake_clock, "hello")
    assert await _hears(world, old) == ("working", []) and await _seen(room) == ("open", "idle")
    new = await _waits(world, api)
    # Then its user goes back to it in the first terminal too: it waits already.
    one.resume(was)
    await one.report()
    assert await _hears(world, old) == ("working", []) and await _hears(world, new) == ("completed", ["hello"])


async def test_opened_by_a_launcher_nothing_old_comes_back(room: Desk, fake_clock: FakeClock) -> None:
    world, one, api = room.world, room.launcher, room.agents[0]
    was = one.sessions[0]
    old = await _waits(world, api)
    one.clear(was)
    await one.report()
    await room.restore(api)
    [command] = await one.poll()
    fake_clock.advance(seconds=5)
    one.resume(was)
    await one.opens(command)
    await _message(room, fake_clock, "hello")
    assert await _hears(world, old) == ("working", [])
    assert await _hears(world, await _waits(world, api)) == ("completed", ["hello"])


@pytest.mark.parametrize("state", ["closed", "seen", "crashed"])
async def test_not_seen_is_not_cleared(room: Desk, fake_clock: FakeClock, state: str) -> None:
    """Whoever errs there takes nothing from an agent that is at work."""
    world, one, api = room.world, room.launcher, room.agents[0]
    was = one.sessions[0]
    task = await _waits(world, api)
    was.state = state
    await one.report()
    odd = one.state()
    for entry in odd["agents"]:
        entry["cleared"] = "yes" if state == "closed" else True
    await one.report(agents=odd["agents"])
    await _message(room, fake_clock, "hello")
    assert await _hears(world, task) == ("completed", ["hello"])


async def test_who_goes_on_as_this_agent_by_its_key_is_not_the_cleared_one(room: Desk, fake_clock: FakeClock) -> None:
    """The launcher speaks of the conversation that it had in its list."""
    world, one, api = room.world, room.launcher, room.agents[0]
    now = one.clear(one.sessions[0])
    creds = Credentials(agent_key=api.key, session_id=now.id, brand="claude-code")
    await world.do(recognition.whoami, creds)
    task = await _waits(world, api)
    await one.report()
    await _message(room, fake_clock, "hello")
    assert await _hears(world, task) == ("completed", ["hello"])
    await one.poll()
    await one.report()
    assert one.listed[one.tag(now)] == api.public_id and (await _seen(room))[0] == "open"


async def _old_window(room: Desk, clock: FakeClock) -> tuple[Session, str]:
    """It was cleared, and its launcher, which came later, knows no more than that it is not open."""
    was = room.launcher.sessions[0]
    task = await _waits(room.world, room.agents[0])
    was.state = "seen"
    await room.launcher.report()
    await room.world.go_offline(room.agents[0])
    clock.advance(seconds=5)
    return was, task


async def test_what_is_opened_beside_an_old_window_is_no_copy(room: Desk, fake_clock: FakeClock) -> None:
    world, one, api = room.world, room.launcher, room.agents[0]
    _, old = await _old_window(room, fake_clock)
    await room.restore(api)
    [command] = await one.poll()
    fake_clock.advance(seconds=3)
    await _message(room, fake_clock, "hello")
    # The window asks again and again, and the launcher has not said yet that it is open.
    assert await _hears(world, old) == ("working", [])
    assert not (await room.runs())["api"]["listening"]
    new = await _waits(world, api)
    assert (await room.runs())["api"]["listening"]
    assert [await _hears(world, one) for one in (old, new)] == [("working", []), ("completed", ["hello"])]
    await one.opens(command)
    await world.do(calls.begin, api.creds, 99)
    third = await _waits(world, api)
    fake_clock.advance(seconds=1)
    assert isinstance(await _asks(world, api), AlreadyWaiting)
    await _message(room, fake_clock, "again")
    assert [await _hears(world, one) for one in (old, third)] == [("working", []), ("completed", ["again"])]


async def test_an_opening_that_failed_takes_nothing(room: Desk, fake_clock: FakeClock) -> None:
    world, one, api = room.world, room.launcher, room.agents[0]
    _, old = await _old_window(room, fake_clock)
    await room.restore(api)
    [command] = await one.poll()
    await _message(room, fake_clock, "hello")
    assert await _hears(world, old) == ("working", [])
    await one.says(command["run"], "failed", "ALREADY_OPEN")
    assert await _hears(world, old) == ("completed", ["hello"])


async def test_who_uses_the_key_of_a_cleared_one_is_not_in_its_way(room: Desk, fake_clock: FakeClock) -> None:
    """The new conversation did what the last result said, against its words."""
    world, one, api = room.world, room.launcher, room.agents[0]
    one.clear(one.sessions[0])
    await one.report()
    fake_clock.advance(seconds=5)
    odd = await _waits(world, api)
    assert await _hears(world, odd) == ("working", [])
    await room.restore(api)
    [command] = await one.poll()
    assert command["do"] == "resume" and (await run_by_name(room, "api")).state == "sent"
    fake_clock.advance(seconds=5)
    await _waits(world, api)
    assert await _hears(world, odd) == ("working", [])


async def test_its_client_may_end_such_a_task(room: Desk, fake_clock: FakeClock) -> None:
    world, one, api = room.world, room.launcher, room.agents[0]
    old = await _waits(world, api)
    one.clear(one.sessions[0])
    await one.report()
    fake_clock.advance(seconds=5)
    new = await _waits(world, api)
    assert (await world.do(waits.cancel_task, old)).status == "cancelled" == (await _hears(world, old))[0]
    assert await _hears(world, new) == ("working", [])
    assert (await _seen(room))[1] == "listening"


async def test_what_was_shown_in_the_new_conversation_comes_again(room: Desk, fake_clock: FakeClock) -> None:
    """It came before the launcher looked. Nobody confirmed it."""
    world, one, api = room.world, room.launcher, room.agents[0]
    old = await _waits(world, api)
    one.clear(one.sessions[0])
    await _message(room, fake_clock, "hello")
    assert await _hears(world, old) == ("completed", ["hello"])
    await one.report()
    await room.restore(api)
    await one.poll()
    fake_clock.advance(seconds=5)
    view = await world.do(waits.poll_task, await _waits(world, api))
    assert view.batch and [(item.text, item.again) for item in view.batch.items] == [("hello", True)]
    assert (await world.do(inbox.unread, api.id)).unacked == 1
