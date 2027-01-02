"""The programs on people's computers that open their agents there (section 17): how one is let in, what it is told and what it
tells. What it opens: services/launches.py."""

import hashlib
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, Select, and_, delete, exists, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app import clock, ids
from app.db import advisory_lock, lock_agents
from app.errors import Code, DomainError
from app.events import HintType, send_hint
from app.models import (
    Agent,
    AgentKind,
    Launcher,
    LauncherAgent,
    LauncherStatus,
    LaunchRun,
    RunState,
    User,
    WaitTask,
)
from app.services import access, checks, connect_codes, identity, joins, limits, oplog, waits, whereabouts
from app.services.access import Person
from app.services.launcher_words import CLIS, MAX_AGENTS, AgentSaid, Hello, State, Told
from app.services.oplog import Action
from app.settings import get_settings

# The oldest form of these calls that the hub still takes.
OLDEST_PROTOCOL = 1
# Without a call for this long its computer is off, asleep or away.
AWAY = timedelta(minutes=3)
# And for this long nobody counts on it any more.
GIVEN_UP = timedelta(days=7)
CUT = ("cut", "crashed")
# Runs that are on their way.
OPENING = (RunState.ASKED, RunState.SENT, RunState.UNSURE)
_HOUR = timedelta(hours=1)
# A call is written down this often.
_SEEN_EVERY = timedelta(seconds=30)


@dataclass(frozen=True, slots=True)
class PairingView:
    launcher: Launcher
    codes: list[str]
    same_network: bool | None


@dataclass(frozen=True, slots=True)
class Listed:
    """The agents that it may know, and a mark of them: as long as that is the same, so are they."""

    mark: str
    agents: list[dict[str, str]]


# --- letting it in ---


def check_protocol(number: int) -> None:
    if number < OLDEST_PROTOCOL:
        raise DomainError(Code.LAUNCHER_TOO_OLD, "This launcher is too old for the hub. Install the newest one.")


async def pair(session: AsyncSession, key: str | None, hello: Hello, address: str | None) -> Launcher:
    """The same key again: the same request or the same launcher. Only a request that waits goes to another user with their
    connect code: a setup that was broken off leaves its key on the computer."""
    check_protocol(hello.protocol)
    key_hash = hash_of(key)
    known = await _asked_before(session, key_hash)
    if known is not None and known.status == LauncherStatus.ACTIVE:
        return known
    source = joins.source_of(address)
    user = await connect_codes.holder(session, hello.connect_code, None)
    if known is not None and (user is None or user.id == known.user_id):
        return known
    public = connect_codes.wish(user, hello.connect_code) if user else None
    if user is None or public is None:
        raise await joins.refused(session, source, _code_refused(hello.connect_code))
    if public:
        raise DomainError(
            Code.INVALID_CONNECT_CODE,
            "This connect code is for a public agent. Clear the box for that on the page, and use the code that it shows then.",
        )
    await advisory_lock(session, f"joins:{user.id}")
    known = await _asked_before(session, key_hash)
    if known is not None and (known.status == LauncherStatus.ACTIVE or known.user_id == user.id):
        return known
    settings = get_settings()
    await _room_for_one(session, user.id)
    waiting = _how_many(user.id).where(Launcher.status == LauncherStatus.PENDING, Launcher.expires_at > clock.now())
    if (await session.scalar(waiting) or 0) >= settings.max_pending_new:
        raise DomainError(Code.TOO_MANY_PENDING, "Too many computers wait for this user's approval. Decide on them first.")
    await limits.hit(session, f"pair:{user.id}", settings.joins_per_email, _HOUR, locked=True)
    computer = whereabouts.host_name(hello.computer) or hello.system.os
    await joins.names_no_code(session, user, computer)
    code = await joins.free_code(session)
    # A refused or forgotten one may ask again with its key, also somebody else.
    launcher = await session.scalar(select(Launcher).where(Launcher.key_hash == key_hash).with_for_update())
    if launcher is None:
        launcher = Launcher(key_hash=key_hash, user_id=user.id, name=computer, computer=computer, system="", version="")
        session.add(launcher)
    elif launcher.status == LauncherStatus.PENDING:
        await hint(session, launcher)  # its card goes
    elif launcher.status == LauncherStatus.ACTIVE:
        return launcher  # let in just now
    launcher.user_id, launcher.status = user.id, LauncherStatus.PENDING
    launcher.name, launcher.computer, launcher.source_ip = computer, computer, address
    _is_now(launcher, hello)
    launcher.code = code
    launcher.created_at, launcher.decided_at = clock.now(), None
    launcher.expires_at = launcher.created_at + timedelta(minutes=settings.join_ttl_minutes)
    await session.flush()
    await hint(session, launcher)
    return launcher


def _how_many(user_id: UUID) -> Select[int]:
    return select(func.count()).select_from(Launcher).where(Launcher.user_id == user_id)


async def _room_for_one(session: AsyncSession, user_id: UUID) -> None:
    limit = get_settings().launchers_per_user
    if (await session.scalar(_how_many(user_id).where(Launcher.status == LauncherStatus.ACTIVE)) or 0) >= limit:
        raise DomainError(
            Code.TOO_MANY_LAUNCHERS, f"This account has {limit} computers already. Remove one on the web page first.", limit=limit
        )


def hash_of(key: str | None) -> bytes:
    if key is None or not ids.is_launcher_key(key):
        raise _unknown()
    return ids.sha256(key)


def _unknown() -> DomainError:
    return DomainError(Code.LAUNCHER_UNKNOWN, "The hub knows no launcher with this key. It has to be paired (again).")


def _revoked(launcher: Launcher) -> DomainError:
    return DomainError(Code.LAUNCHER_REVOKED, "This launcher was removed from the account.", close=launcher.close_all)


def _code_refused(code: str) -> DomainError:
    if not code.strip():
        return DomainError(Code.CONNECT_CODE_REQUIRED, "The connect code is missing: it stands on the hub's page.")
    return DomainError(Code.INVALID_CONNECT_CODE, "The hub did not accept this connect code. Take the newest one from its page.")


async def _asked_before(session: AsyncSession, key_hash: bytes) -> Launcher | None:
    """None: it has to ask."""
    launcher = await session.scalar(
        select(Launcher).where(Launcher.key_hash == key_hash).execution_options(populate_existing=True)
    )
    if launcher is None:
        return None
    if launcher.status == LauncherStatus.REVOKED:
        raise _revoked(launcher)
    return launcher if state(launcher) in (LauncherStatus.PENDING, LauncherStatus.ACTIVE) else None


def state(launcher: Launcher) -> LauncherStatus:
    """Whether the sweeper came by or not."""
    if launcher.status == LauncherStatus.PENDING and launcher.expires_at and launcher.expires_at <= clock.now():
        return LauncherStatus.EXPIRED
    return LauncherStatus(launcher.status)


async def asking(session: AsyncSession, key: str | None) -> Launcher:
    """What became of its request."""
    launcher = await session.scalar(select(Launcher).where(Launcher.key_hash == hash_of(key)))
    if launcher is None:
        raise _unknown()
    if launcher.status == LauncherStatus.REVOKED:
        raise _revoked(launcher)
    return launcher


async def calling(session: AsyncSession, key: str | None) -> Launcher:
    """One that was let in, and whose user is there. Locked: whoever changes what it opens does so, too, before anything else of
    these tables."""
    return await _usable(session, Launcher.key_hash == hash_of(key))


async def again(session: AsyncSession, launcher_id: UUID) -> Launcher:
    """`calling`, while its call is held."""
    return await _usable(session, Launcher.id == launcher_id)


async def _usable(session: AsyncSession, which: ColumnElement[bool]) -> Launcher:
    launcher = await session.scalar(
        select(Launcher).where(which).with_for_update(key_share=True).execution_options(populate_existing=True)
    )
    if launcher is not None and launcher.status == LauncherStatus.REVOKED:
        raise _revoked(launcher)
    if launcher is None or launcher.status != LauncherStatus.ACTIVE:
        raise _unknown()
    identity.ensure_owner(await session.get_one(User, launcher.user_id))
    return launcher


async def waiting_for(session: AsyncSession, user_id: UUID, browser_ip: str | None) -> list[PairingView]:
    query = select(Launcher).where(
        Launcher.user_id == user_id, Launcher.status == LauncherStatus.PENDING, Launcher.expires_at > clock.now()
    )
    return [
        PairingView(one, joins.three_codes(one.id, one.code), joins.same_network(one.source_ip, browser_ip))
        for one in await session.scalars(query.order_by(Launcher.id))
    ]


async def approve(session: AsyncSession, user_id: UUID, launcher_id: UUID, code: str) -> None:
    """As with a join: the code that its terminal shows lets it in, any other one of the card turns it away for good."""
    launcher = await _pending(session, user_id, launcher_id)
    right = ids.same_code(code, launcher.code or "")
    if right:
        await _room_for_one(session, user_id)
    await _decide(session, launcher, LauncherStatus.ACTIVE if right else LauncherStatus.REJECTED)
    if not right:
        raise DomainError(
            Code.WRONG_CODE,
            "This is not the code of this request, so the request is rejected. If the computer is yours, start the setup there "
            "again and pick the code that it shows.",
            persist=True,
        )
    launcher.name = await _free_name(session, launcher)
    await session.flush()
    oplog.record(session, oplog.by_user(user_id), Action.LAUNCHER_PAIRED, user_id=user_id, name=launcher.name)


async def reject(session: AsyncSession, user_id: UUID, launcher_id: UUID) -> None:
    await _decide(session, await _pending(session, user_id, launcher_id), LauncherStatus.REJECTED)


async def _pending(session: AsyncSession, user_id: UUID, launcher_id: UUID) -> Launcher:
    await advisory_lock(session, f"joins:{user_id}")
    launcher = await access.find_launcher(session, Person(user_id), launcher_id, lock=True)
    if (now := state(launcher)) != LauncherStatus.PENDING:
        raise DomainError(Code.JOIN_CLOSED, f"This request is already {now}.", status=now)
    return launcher


async def _decide(session: AsyncSession, launcher: Launcher, status: LauncherStatus) -> None:
    launcher.status, launcher.decided_at, launcher.code = status, clock.now(), None
    await session.flush()
    await hint(session, launcher)


async def _free_name(session: AsyncSession, launcher: Launcher) -> str:
    """Two computers of one person may call themselves alike."""
    others = select(Launcher.name).where(
        Launcher.user_id == launcher.user_id, Launcher.status == LauncherStatus.ACTIVE, Launcher.id != launcher.id
    )
    taken = {checks.look(name) for name in await session.scalars(others)}
    name, number = launcher.computer, 2
    while checks.look(name) in taken:
        name, number = f"{launcher.computer} {number}", number + 1
    return name


async def rename(session: AsyncSession, user_id: UUID, launcher_id: UUID, name: str) -> None:
    launcher = await access.find_launcher(session, Person(user_id), launcher_id, lock=True)
    launcher.name = checks.computer_name(name)
    await session.flush()
    await hint(session, launcher)


# --- what it is told: the agents it may know ---


async def listing(session: AsyncSession, launcher: Launcher) -> Listed:
    query = (
        select(Agent.public_id, Agent.brand, Agent.session_hash)
        .where(
            Agent.user_id == launcher.user_id,
            _openable(),
            Agent.session_hash.is_not(None),
        )
        .order_by(Agent.last_seen_at.desc().nulls_last(), Agent.id)
        .limit(MAX_AGENTS)
    )
    found = sorted(
        (agent_id, cli, ids.launcher_tag(launcher.key_hash, session_hash))
        for agent_id, cli, session_hash in await session.execute(query)
    )
    return Listed(_mark(found), [{"agent_id": agent_id, "cli": cli, "tag": tag} for agent_id, cli, tag in found])


def _mark(told: list[tuple[str, ...]]) -> str:
    return hashlib.sha256(repr(told).encode()).hexdigest()[:16]


def _openable() -> ColumnElement[bool]:
    return and_(
        Agent.kind == AgentKind.SESSION,
        Agent.brand.in_(CLIS),
        Agent.approved_at.is_not(None),
        Agent.removed_at.is_(None),
        Agent.disabled_at.is_(None),
    )


# --- what it tells ---


async def waits_of_cleared(session: AsyncSession, key: str | None, said: State) -> None:
    """Who was closed by `/clear` since the last report: what waited in that terminal waits for nobody any more, once for each
    time. Who is open there again waits as before. Before `calling`, which refuses a key that is none: agents are locked before
    launchers."""
    cleared = {one.agent_id: one for one in said.agents if one.cleared and one.state == "closed"}
    returned = {one.agent_id: one for one in said.agents if one.returned and one.state == "open"}
    told = cleared | returned
    launcher = await session.scalar(select(Launcher).where(Launcher.key_hash == hash_of(key))) if told else None
    if launcher is None:
        return
    own = await access.own_agents(session, Person(launcher.user_id), [*told])

    async def new() -> list[UUID]:
        rows = {row.agent_id: row for row in await session.scalars(known.execution_options(populate_existing=True))}
        left = await waits.with_left(session, [one.id for one in own if one.public_id in returned])
        return [
            one.id
            for one in own
            if (
                _is_cleared_anew(launcher, one, rows.get(one.id), cleared[one.public_id])
                if one.public_id in cleared
                else one.id in left and _is_of_its_conversation(launcher, one, returned[one.public_id])
            )
        ]

    known = select(LauncherAgent).where(
        LauncherAgent.launcher_id == launcher.id, LauncherAgent.agent_id.in_([one.id for one in own])
    )
    if ids_now := await new():
        await lock_agents(session, ids_now)
        # Another report may have been faster, or the agent goes on elsewhere by now.
        for agent_id in await new():
            agent = await session.get_one(Agent, agent_id)
            await (waits.leave if agent.public_id in cleared else waits.come_back)(session, agent)


async def called(session: AsyncSession, launcher: Launcher) -> None:
    """Locked. It is there."""
    now = clock.now()
    if launcher.last_call_at is None or launcher.last_call_at <= now - _SEEN_EVERY:
        launcher.last_call_at = now
    if not launcher.shown_online:
        launcher.shown_online = True
        await hint(session, launcher)
    await session.flush()


def is_there(launcher: Launcher) -> bool:
    return launcher.last_call_at is not None and launcher.last_call_at > clock.now() - AWAY


def told(launcher: Launcher) -> Told:
    return Told.model_validate(launcher.told)


def _is_now(launcher: Launcher, said: Hello | State) -> None:
    launcher.system, launcher.system_version = said.system.os, said.system.version
    launcher.version = said.version or "?"


async def take(session: AsyncSession, launcher: Launcher, said: State) -> bool:
    """Its own state and that of the agents; whether anything is new. Locked. Of an agent that is not this user's it tells
    nothing."""
    before = (launcher.told, launcher.system, launcher.system_version, launcher.version, launcher.computer)
    launcher.told = Told.model_validate(said.model_dump(mode="json")).model_dump(mode="json")
    launcher.computer = whereabouts.host_name(said.computer) or launcher.computer
    _is_now(launcher, said)
    changed = before != (launcher.told, launcher.system, launcher.system_version, launcher.version, launcher.computer)
    now = clock.now()
    agents = {
        one.public_id: one
        for one in await access.own_agents(session, Person(launcher.user_id), [one.agent_id for one in said.agents])
    }
    rows = {
        row.agent_id: row
        for row in await session.scalars(select(LauncherAgent).where(LauncherAgent.launcher_id == launcher.id).with_for_update())
    }
    named = set()
    for one in said.agents:
        agent = agents.get(one.agent_id)
        if agent is None or agent.removed_at is not None or agent.id in named:
            continue
        named.add(agent.id)
        changed |= _agent_is_now(session, launcher, agent, rows.get(agent.id), one)
    if gone := rows.keys() - named:
        await session.execute(
            delete(LauncherAgent).where(LauncherAgent.launcher_id == launcher.id, LauncherAgent.agent_id.in_(gone))
        )
        changed = True
    launcher.last_call_at = now
    await session.flush()
    return changed


def _is_of_its_conversation(launcher: Launcher, agent: Agent, said: AgentSaid) -> bool:
    """The agent may have gone on in another one before the launcher had the new list."""
    if agent.session_hash is None:
        return False
    return said.tag in (None, ids.launcher_tag(launcher.key_hash, agent.session_hash))


def _is_cleared(launcher: Launcher, agent: Agent, said: AgentSaid) -> bool:
    return said.cleared and said.state == "closed" and _is_of_its_conversation(launcher, agent, said)


def _is_cleared_anew(launcher: Launcher, agent: Agent, row: LauncherAgent | None, said: AgentSaid) -> bool:
    return _is_cleared(launcher, agent, said) and not (row and row.cleared and row.since == said.since)


def _agent_is_now(session: AsyncSession, launcher: Launcher, agent: Agent, row: LauncherAgent | None, said: AgentSaid) -> bool:
    """One that was cut off is missed until it is back or ends in order, also while it is being opened."""
    facts: dict[str, Any] = {
        "since": said.since,
        "folder": said.folder,
        "folder_ref": said.folder_id,
        "waits_for": said.waits_for,
        "cleared": _is_cleared(launcher, agent, said),
    }
    if row is None:
        row = LauncherAgent(launcher_id=launcher.id, agent_id=agent.id, state="", missed=False)
        session.add(row)
    elif all(getattr(row, name) == value for name, value in facts.items()) and row.state == said.state:
        return False
    # Cut off or cleared once more, and nobody told that it was open in between.
    again = said.state in CUT and row.since != said.since
    anew = row.state != said.state or again or _is_cleared_anew(launcher, agent, row, said)
    for name, value in facts.items():
        setattr(row, name, value)
    if anew and said.state == "open" and row.state in CUT:
        # Opened again: it may have waited before its launcher said so.
        row.state = said.state
    elif anew:
        row.state, row.told_at, row.wait_seq, row.back_at = said.state, clock.now(), agent.wait_seq, None
        if said.state != "open":
            row.missed = said.state in CUT
    return True


# --- who is back ---


def _there() -> ColumnElement[bool]:
    return and_(Launcher.status == LauncherStatus.ACTIVE, Launcher.last_call_at > clock.now() - AWAY)


async def note_call(session: AsyncSession, agent: Agent) -> None:
    """A tool call: it is there, whatever its launcher says. `agents.last_seen_at` moves with a held call of before, too. Nothing
    may be locked after this."""
    row = update(LauncherAgent).where(LauncherAgent.agent_id == agent.id, LauncherAgent.state != "open")
    first = or_(LauncherAgent.called_at.is_(None), LauncherAgent.called_at <= LauncherAgent.told_at)
    await session.execute(row.where(first).values(called_at=clock.now()).execution_options(synchronize_session=False))


def run_waited() -> ColumnElement[bool]:
    """Of `LaunchRun` and its agent: what it opened has waited for messages, if only for a moment. A task of before is polled by
    whatever goes on in the terminal of before."""
    asked = exists().where(WaitTask.agent_id == Agent.id, WaitTask.created_at > LaunchRun.sent_at)
    return or_(Agent.wait_seq > LaunchRun.wait_seq, asked.correlate_except(WaitTask))


def called_since() -> ColumnElement[bool]:
    """Of `LauncherAgent` and its agent: it waited or called since it is told like this, and this was no wait from before. The
    held call of a computer that went off looks alive for minutes: only a newer one counts. A task goes on over an interruption:
    somebody asked for it since."""
    since = LauncherAgent.told_at
    asked = exists().where(WaitTask.agent_id == Agent.id, WaitTask.polled_at > since, waits.is_its_own())
    waited = or_(Agent.wait_seq > LauncherAgent.wait_seq, asked.correlate_except(WaitTask))
    return or_(waited, and_(LauncherAgent.called_at.is_not(None), LauncherAgent.called_at > since))


def open_elsewhere() -> ColumnElement[bool]:
    """Of `LauncherAgent`: by the word of another computer that is there."""
    other = aliased(LauncherAgent)
    found = exists().where(
        other.agent_id == LauncherAgent.agent_id,
        other.launcher_id != LauncherAgent.launcher_id,
        other.state == "open",
        Launcher.id == other.launcher_id,
        _there(),
    )
    return found.correlate_except(other, Launcher)


def is_back() -> ColumnElement[bool]:
    return or_(LauncherAgent.back_at.is_not(None), called_since(), open_elsewhere())


async def settle(session: AsyncSession) -> set[UUID]:
    """Writes down which of the missed ones are back; of whom. Once all are, that is over."""
    back = (
        select(LauncherAgent)
        .join(Agent, Agent.id == LauncherAgent.agent_id)
        .where(LauncherAgent.missed, LauncherAgent.back_at.is_(None), is_back())
    )
    now = clock.now()
    touched = set()
    for row in await session.scalars(back.with_for_update(of=LauncherAgent, skip_locked=True)):
        row.back_at = now
        touched.add(row.launcher_id)
    await session.flush()
    gone = Agent.id.in_(select(Agent.id).where(or_(Agent.removed_at.is_not(None), Agent.disabled_at.is_not(None))))
    still = (
        select(LauncherAgent.launcher_id)
        .join(Agent, Agent.id == LauncherAgent.agent_id)
        .where(LauncherAgent.missed, LauncherAgent.back_at.is_(None), ~gone)
    )
    await session.execute(
        update(LauncherAgent).where(LauncherAgent.missed, LauncherAgent.launcher_id.not_in(still)).values(missed=False)
    )
    return touched


async def let_go(session: AsyncSession, user_id: UUID, launcher_id: UUID, agent_ids: Collection[str]) -> None:
    """「不用了」: among the offline ones again."""
    launcher = await access.find_launcher(session, Person(user_id), launcher_id, lock=True)
    named = [one.id for one in await access.own_agents(session, Person(user_id), agent_ids)]
    await session.execute(
        update(LauncherAgent)
        .where(LauncherAgent.launcher_id == launcher.id, LauncherAgent.agent_id.in_(named))
        .values(missed=False)
    )
    await hint(session, launcher)


# --- for the sweeper ---


async def sweep(session: AsyncSession) -> None:
    """What time alone ends, and nothing else tells. Also from where a computer asked that is in by now, or not."""
    over = (Launcher.status != LauncherStatus.PENDING) & (Launcher.expires_at <= clock.now())
    of_old = select(Launcher.id).where(over, Launcher.source_ip.is_not(None)).with_for_update(key_share=True, skip_locked=True)
    await session.execute(update(Launcher).where(Launcher.id.in_(of_old)).values(source_ip=None))
    late = (Launcher.status == LauncherStatus.PENDING) & (Launcher.expires_at <= clock.now())
    silent = Launcher.shown_online & (Launcher.last_call_at <= clock.now() - AWAY)
    query = select(Launcher).where(or_(late, silent)).order_by(Launcher.id).with_for_update(skip_locked=True)
    for launcher in (await session.scalars(query)).all():
        if launcher.status == LauncherStatus.PENDING:
            launcher.status, launcher.code = LauncherStatus.EXPIRED, None
        launcher.shown_online = False
        await session.flush()
        await hint(session, launcher)
    for launcher_id in await settle(session):
        await hint(session, await session.get_one(Launcher, launcher_id))


async def hint(session: AsyncSession, launcher: Launcher) -> None:
    await send_hint(session, HintType.LAUNCHER, id=launcher.id, users=[launcher.user_id])
    await send_hint(session, HintType.TODO, users=[launcher.user_id])


async def of_user(session: AsyncSession, user_id: UUID) -> Sequence[Launcher]:
    query = select(Launcher).where(Launcher.user_id == user_id, Launcher.status == LauncherStatus.ACTIVE)
    return (await session.scalars(query.order_by(func.lower(Launcher.name), Launcher.id))).all()
