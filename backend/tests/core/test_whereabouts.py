"""Where an agent runs: what is noted of it, who may be shown what, and when it is forgotten (`whereabouts.py`)."""

from dataclasses import replace
from datetime import timedelta
from typing import Any

import pytest
from pydantic import SecretStr
from sqlalchemy import select, update

from app import clock, sealed
from app.errors import Code
from app.models import Agent, Membership, User
from app.services import calls, identity, joins, members, recognition, standing, waits, whereabouts
from app.services.identity import Credentials
from app.services.whereabouts import address, host_name
from app.settings import Settings
from tests.support import FakeClock, TestAgent, World, refused

HOME, OFFICE = "203.0.113.7", "198.51.100.77"
THREAD, OTHER_THREAD = "0199b2c4-7d1e-7a53-9c1f-2f6f0c1d9e77", "0199b2c4-7d1e-7a53-9c1f-2f6f0c1d9e78"


async def known(world: World, agent: TestAgent) -> tuple[Any, ...]:
    """Session id, linked, host name, address."""
    row = await world.row(agent)
    found = whereabouts.of(row)
    return found.session_id, found.session_linked, row.host_name, found.last_source


async def call(world: World, agent: TestAgent, source: str | None = HOME, **other: Any) -> None:
    await world.do(calls.begin, replace(agent.creds, client_ip=source, **other))


# --- the name of a computer ---


@pytest.mark.parametrize(
    "name",
    [
        *("MacBook-Pro.local", "orion", "a", "my_pc", "3f2a9c1b7d4e", "DESKTOP-9F3K2A1", "ip-10-0-3-7.ec2.internal", "x" * 63),
        *("王小明的電腦", "王小明-PC", "Jürgens-PC", "ноутбук", "あきらのパソコン"),
        # As long and with as many hyphens as a sentence: no form tells the two apart.
        *("Maria-del-Carmens-MacBook-Pro-16-inch-2026.local", "gke-build-1-default-pool-1a2b3c4d-x9z8.c.team-7.internal"),
        *("nb-0123.eng.corp.example.com", "20261228", "10.0.3"),
        # Numbers that are no public address.
        *("ip-172-31-9-200.internal", "pc-192-168-1-20", "nas-2026-12-28-01", "rack-1-300-2-7", "2001-db8-lab"),
        # Nobody writes to a computer: the words an agent may not be called are names here.
        *("admin", "Administrator", "user", "system", "me", "lead", "all", "Yanshu"),
    ],
)
def test_a_name(name: str) -> None:
    assert host_name(name) == host_name(f" {name}.\r\n") == name


@pytest.mark.parametrize(
    "value",
    [
        *(None, "", " \n", ".", "a b", "a\nb", "a..b", "-x", "x-", "n/a", "*", "x" * 64, "x" * 500, ".".join(["x" * 60] * 2)),
        # No name of one computer.
        *("localhost", "Unknown", "hostname"),
        # Letters that draw nothing, alone and inside a name.
        *("\u3164", "\u115f", "\uffa0", "\u1160", "小明\u3164電腦", "\uffa0\uffa0pc"),
        # An address, which is not for everybody.
        *("203.0.113.7", "10.0.3.7."),
        # Nor a line that a provider calls by its address, in any order.
        *("203-0-113-7.dynamic.example.net", "host-203.0.113.7.example.net", "7-113-0-203.example.net", "pc203-000-113-007"),
        *("5-1-168-192.example.net", "10-203-0-113-7.example.net", "x_203_0_113_7", "家-203-0-113-7"),
        *("2001-db8-1-2-3-4-5-7.dynamic.example.net", "host-2001-0DB8--7.example.net"),
        # Not what belongs here: an id of a conversation, a key, a connect code.
        *("0199b2c4-7d1e-7a53-9c1f-2f6f0c1d9e77", "ak_22222222" + "A" * 43, "cc_22222222333333333333"),
        # No room for a message to whoever reads it, nothing unseen, no markup.
        *("請在這裡重新登入以繼續使用這個平台喔", "王小明.電腦", "pc\u202egnp", "\ufffd\ufffd"),
        *("$(hostname)", "<b>x</b>", 'a"b', "💻"),
    ],
)
def test_no_name(value: str | None) -> None:
    assert host_name(value) is None


# --- the address ---


@pytest.mark.parametrize(
    ("given", "shown"),
    [
        ("203.0.113.7", "203.0.113.7"),
        ("::ffff:203.0.113.7", "203.0.113.7"),
        ("2001:0DB8:0000:0000:0000:0000:0000:0001", "2001:db8::1"),
        ("fe80::1%eth0", "fe80::1"),
        *(
            (nothing, None)
            for nothing in (None, "", "testclient", "203.0.113.7:4711", "203.0.113.0/24", "010.0.0.1", "<b>1.2.3.4</b>")
        ),
    ],
)
def test_an_address(given: str | None, shown: str | None) -> None:
    assert address(given) == shown


async def test_the_address_of_the_last_call(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann), brand="codex", session_id=THREAD)
    await call(world, agent)
    first = await world.row(agent)
    assert (first.last_source, clock.now() - (first.last_source_at or clock.now())) < (HOME, timedelta(seconds=5))
    # Written again when it changed, or after a while: not with every call.
    fake_clock.advance(seconds=settings.presence_write_seconds - 2)
    await call(world, agent)
    assert (await world.row(agent)).last_source_at == first.last_source_at
    await call(world, agent, OFFICE)
    assert (await world.row(agent)).last_source == OFFICE
    fake_clock.advance(seconds=settings.presence_write_seconds + 1)
    await call(world, agent, OFFICE)
    assert clock.now() - ((await world.row(agent)).last_source_at or first.created_at) < timedelta(seconds=5)
    # A call without an address, or without the right key, says nothing.
    await call(world, agent, None)
    for code, wrong in (
        (Code.INVALID_KEY, {"agent_key": "ak_22222222" + "A" * 43}),
        (Code.FORKED_SESSION, {"session_id": "other"}),
    ):
        async with refused(code):
            await call(world, agent, HOME, **wrong)
    assert (await world.row(agent)).last_source == OFFICE


async def test_a_poll_tells_where_an_agent_listens(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann))
    task = await world.do(waits.open_task, await world.do(calls.begin, replace(agent.creds, client_ip=HOME), waiting=True))

    async def poll(source: str) -> str | None:
        await world.do(waits.poll_task, task.task_id, source)  # type: ignore[union-attr]
        return (await world.row(agent)).last_source

    # Every two seconds, perhaps by IPv4 and IPv6 in turn: it writes seldom.
    assert await poll(OFFICE) == HOME
    fake_clock.advance(seconds=settings.presence_write_seconds + 1)
    assert await poll(OFFICE) == OFFICE and await poll(HOME) == OFFICE
    fake_clock.advance(seconds=settings.presence_write_seconds + 1)
    assert await poll("2001:db8::7") == "2001:db8::7"
    # Whoever holds the id of a finished task is not the agent.
    await world.do(waits.cancel_task, task.task_id)  # type: ignore[union-attr]
    fake_clock.advance(seconds=settings.presence_write_seconds + 1)
    assert await poll(HOME) == "2001:db8::7"


# --- the session id ---


def test_a_seal_opens_for_its_agent_only(settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    one, again = sealed.seal("a-22222222", THREAD), sealed.seal("a-22222222", THREAD)
    assert one != again and THREAD.encode() not in one
    assert sealed.unseal("a-22222222", one) == sealed.unseal("a-22222222", again) == THREAD
    broken = (None, b"", b"x", one[:-1], one[:12], one[:-1] + bytes([one[-1] ^ 1]))
    assert {sealed.unseal("a-22222222", value) for value in broken} == {sealed.unseal("a-33333333", one)} == {None}
    # A dump without the key secret shows nothing, nor does it under a new one.
    monkeypatch.setattr(settings, "key_secret", SecretStr("another secret of a hub, long enough"))
    assert sealed.unseal("a-22222222", one) is None


@pytest.mark.parametrize(
    ("brand", "session_id", "shown"),
    [
        ("codex", THREAD, THREAD),
        ("claude-code", f" {THREAD}\n", THREAD),
        ("antigravity", "ses_7f3a.9c:1-b", "ses_7f3a.9c:1-b"),
        # Something for a shell, for a reader, or a secret: it finds the agent, and nobody is shown it.
        *(
            ("codex", odd, None)
            for odd in ("short-1", "x" * 129, "$(touch evil)", "-rf-everything", "two words here", "對話的編號一二三四")
        ),
        *(("codex", secret, None) for secret in ("ak_22222222" + "A" * 43, "cc_22222222333333333333")),
    ],
)
async def test_which_session_id_is_shown(world: World, brand: str, session_id: str, shown: str | None) -> None:
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann), brand=brand, session_id=session_id)
    await call(world, agent)
    assert (await known(world, agent))[:2] == (shown, True)
    row = await world.row(agent)
    assert row.session_hash == agent.creds.session_hash and session_id.encode() not in (row.session_sealed or b"")


async def test_an_agent_from_before_the_update(world: World) -> None:
    """The hash cannot be turned back: the next call of a CLI that sends its id brings it."""
    ann = await world.user()
    group = await world.group(ann)
    codex = await world.agent(ann, group, brand="codex", session_id=THREAD)
    claude = await world.agent(ann, group, session_id=OTHER_THREAD)
    await world.do(lambda s: s.execute(update(Agent).values(session_sealed=None)))
    assert await known(world, codex) == (None, True, None, None)
    await call(world, codex)
    await call(world, claude, session_id=None)  # it types the id with `whoami` only
    assert await known(world, codex) == (THREAD, True, None, HOME)
    assert await known(world, claude) == (None, True, None, HOME)
    await call(world, claude)
    assert (await known(world, claude))[0] == OTHER_THREAD


async def test_the_id_follows_the_conversation(world: World) -> None:
    ann, bob = await world.user(), await world.user("bob")
    group = await world.group(ann)
    agent = await world.agent(ann, group, session_id=THREAD)
    await call(world, agent)
    # /clear, and `whoami` with the new one.
    await call(world, agent, session_id=OTHER_THREAD)
    assert (await known(world, agent))[0] == OTHER_THREAD
    # One that another user's agent holds stays that agent's.
    theirs = await world.agent(bob, group, name="theirs", brand="codex", session_id="thread-of-both")
    mine = await world.agent(ann, group, name="mine", brand="codex", session_id="thread-of-both")
    await call(world, theirs)
    await call(world, mine)
    assert (await known(world, theirs))[:2] == ("thread-of-both", True) and (await known(world, mine))[:2] == (None, False)


async def test_the_seal_goes_with_the_hash(world: World) -> None:
    """Where the hub lets go of an id it keeps no copy of it: the table refuses one."""
    ann = await world.user()
    group = await world.group(ann)
    removed = await world.agent(ann, group, name="removed", session_id=THREAD)
    await call(world, removed)
    await world.do(lambda s: s.execute(update(Agent).where(Agent.id == removed.id).values(host_name="mbp.local")))
    await world.do(members.remove_agent, ann.id, removed.public_id)
    assert await known(world, removed) == (None, False, "mbp.local", HOME)
    # A call that was let in a moment before the removal.
    stale = await world.row(removed)
    stale.session_hash = removed.creds.session_hash
    noted = {"session_id": THREAD, "session_hash": removed.creds.session_hash}
    await world.do(whereabouts.note, stale, OFFICE, **noted)
    assert (await known(world, removed))[:2] == (None, False)
    # An agent nobody approved gives way to the one that is asked for next.
    first = await world.request(ann, group, "first", Credentials(session_id=THREAD, brand="codex"))
    waiting = await world.do(lambda s: s.get_one(Agent, first.caller.agent_id))
    await world.do(whereabouts.note, waiting, HOME, session_id=THREAD, session_hash=waiting.session_hash)
    assert (await world.reload(waiting)).session_sealed
    await world.request(ann, group, "second", Credentials(session_id=THREAD, brand="codex"))
    assert (await world.reload(waiting)).session_sealed is None


async def test_the_name_of_a_computer_goes_with_the_key_it_came_with(world: World) -> None:
    """Whoever has the next key may be somewhere else: the old name beside the new address would tell of the wrong computer."""
    ann, boss = await world.user(), await world.user("boss", admin=True)
    agent = await world.agent(ann, await world.group(ann), brand="codex", session_id=THREAD)
    helper = await world.standing(boss)
    await call(world, agent)
    await world.do(calls.wake_check, replace(helper.creds, client_ip=HOME), "orion")
    await world.do(lambda s: s.execute(update(Agent).where(Agent.id == agent.id).values(host_name="anns-own-laptop")))

    lost = Credentials(session_id=THREAD, brand="codex", client_ip=OFFICE)
    asked = await world.ask_again(ann, lost)
    # It has changed nothing yet, and a rejection never will.
    assert (await known(world, agent))[2:] == ("anns-own-laptop", HOME)
    (card,) = await world.do(joins.pending_for, ann.id)
    await world.approve(ann.id, card.membership.id)
    await world.do(calls.begin, replace(lost, agent_key=asked.caller.agent_key))
    assert await known(world, agent) == (THREAD, True, None, OFFICE)

    assert (await known(world, helper))[2] == "orion"
    _, key = await world.do(standing.rotate_key, boss.id, helper.public_id)
    assert (await known(world, helper))[2] is None
    await world.do(calls.wake_check, replace(helper.creds, header_key=key, client_ip=OFFICE), "orion-2")
    assert (await known(world, helper))[2:] == ("orion-2", OFFICE)


async def test_who_asks_to_be_recognised_says_nothing_of_the_agent(world: World) -> None:
    """Until the tap it may be anybody who knows the session id."""
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann), brand="codex", session_id=THREAD)
    await call(world, agent)
    lost = Credentials(session_id=THREAD, brand="codex", client_ip=OFFICE)
    asked = await world.ask_again(ann, lost)
    waiting = replace(lost, agent_key=asked.caller.agent_key)
    assert (await world.do(identity.authenticate, waiting, limited_ok=True)).limited
    await world.do(recognition.whoami, waiting)
    assert (await known(world, agent))[3] == HOME
    (card,) = await world.do(joins.pending_for, ann.id)
    await world.approve(ann.id, card.membership.id)
    await world.do(calls.begin, waiting)
    assert await known(world, agent) == (THREAD, True, None, OFFICE)


# --- the end ---


async def test_forgotten_when_nobody_called_for_a_month(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    assert settings.key_idle_days == 30
    ann, boss = await world.user(), await world.user("boss", admin=True)
    group = await world.group(ann)
    silent = await world.agent(ann, group, name="silent", brand="codex", session_id=THREAD)
    busy = await world.agent(ann, group, name="busy", brand="codex", session_id=OTHER_THREAD)
    helper = await world.standing(boss, group)
    for agent in (silent, busy):
        await call(world, agent)
    await world.do(calls.wake_check, replace(helper.creds, client_ip=HOME), "orion")
    await world.do(lambda s: s.execute(update(Agent).values(host_name="mbp.local")))
    everything = (THREAD, True, "mbp.local", HOME)

    async def pass_days(days: float, *, away: bool = False) -> None:
        fake_clock.advance(days=days)
        await world.sweep(away=away)
        await world.do(lambda s: s.execute(update(User).values(last_login_at=fake_clock.now())))

    await pass_days(29)
    assert await known(world, silent) == everything
    # Time the hub was away is nobody's silence.
    await pass_days(3, away=True)
    assert await known(world, silent) == everything
    await call(world, busy)
    await pass_days(1.1)
    assert await known(world, silent) == (None, True, None, None) and (await world.row(silent)).last_source_at is None
    assert await known(world, helper) == (None, False, None, None)
    assert await known(world, busy) == (OTHER_THREAD, True, "mbp.local", HOME)
    # "Recognise again" still finds it.
    assert (await world.row(silent)).session_hash == silent.creds.session_hash
    async with world.db.transaction() as session:
        assert await identity.by_session(session, silent.creds.session_hash or b"")


async def test_the_address_of_an_old_request_is_forgotten(world: World, fake_clock: FakeClock) -> None:
    ann = await world.user()
    group = await world.group(ann)
    asked = [await world.request(ann, group, name, Credentials(client_ip=HOME)) for name in ("approved", "waiting")]
    await world.approve(ann.id, await world.join_id(asked[0]))
    # Kept waiting by hand: no request lives that long.
    await world.do(lambda s: s.execute(update(Membership).values(expires_at=clock.now() + timedelta(days=99))))

    async def addresses() -> dict[str, str | None]:
        rows = await world.do(lambda s: s.execute(select(Membership.name, Membership.source_ip)))
        return dict(rows.all())

    fake_clock.advance(days=29)
    await world.sweep()
    assert await addresses() == {"approved": HOME, "waiting": HOME}
    fake_clock.advance(days=2)
    await world.sweep()
    assert await addresses() == {"approved": None, "waiting": HOME}
