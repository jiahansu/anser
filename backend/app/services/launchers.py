"""The programs on people's computers that open their agents there (section 17): how one is let in, what it is told and what it
tells. What it opens: services/launches.py."""

import hashlib
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, Select, and_, delete, exists, func, literal, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app import clock, ids
from app.db import advisory_lock
from app.errors import Code, DomainError
from app.events import HintType, send_hint, wake_agents
from app.models import (
    Agent,
    AgentCall,
    AgentKind,
    Launcher,
    LauncherAgent,
    LauncherStatus,
    RunState,
    User,
    WaitTask,
)
from app.services import access, checks, connect_codes, identity, joins, limits, oplog, whereabouts
from app.services.access import Person
from app.services.launcher_words import CLIS, FIND_AT_ONCE, MAX_AGENTS, AgentSaid, Found, Hello, State, Told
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


@dataclass(frozen=True, slots=True)
class Wanted:
    """The calls that it is to look for, with a mark as above. None: no mark."""

    mark: str | None
    calls: list[dict[str, str]]


# --- letting it in ---


def check_protocol(number: int) -> None:
    if number < OLDEST_PROTOCOL:
        raise DomainError(Code.LAUNCHER_TOO_OLD, "This launcher is too old for the hub. Install the newest one.")


async def pair(session: AsyncSession, key: str | None, hello: Hello, address: str | None) -> Launcher:
    """The same key again: the same request or the same launcher."""
    check_protocol(hello.protocol)
    key_hash = hash_of(key)
    if (known := await _asked_before(session, key_hash)) is not None:
        return known
    source = joins.source_of(address)
    user = await connect_codes.holder(session, hello.connect_code, None)
    public = connect_codes.wish(user, hello.connect_code) if user else None
    if user is None or public is None:
        raise await joins.refused(session, source, _code_refused(hello.connect_code))
    if public:
        raise DomainError(
            Code.INVALID_CONNECT_CODE,
            "This connect code is for a public agent. Clear the box for that on the page, and use the code that it shows then.",
        )
    await advisory_lock(session, f"joins:{user.id}")
    if (known := await _asked_before(session, key_hash)) is not None:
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
    seen: list[UUID] = []
    for one in said.agents:
        agent = agents.get(one.agent_id)
        if agent is None or agent.removed_at is not None or agent.id in named:
            continue
        named.add(agent.id)
        if _agent_is_now(session, launcher, agent, rows.get(agent.id), one):
            changed = True
            if one.state == "open":
                seen.append(agent.id)
    if gone := rows.keys() - named:
        await session.execute(
            delete(LauncherAgent).where(LauncherAgent.launcher_id == launcher.id, LauncherAgent.agent_id.in_(gone))
        )
        changed = True
    if seen:
        # Nobody looks for their calls of before, also once they have ended.
        await session.execute(delete(AgentCall).where(AgentCall.agent_id.in_(seen)))
    launcher.last_call_at = now
    await session.flush()
    return changed


def _agent_is_now(session: AsyncSession, launcher: Launcher, agent: Agent, row: LauncherAgent | None, said: AgentSaid) -> bool:
    """One that was cut off is missed until it is back or ends in order, also while it is being opened."""
    facts: dict[str, Any] = {
        "since": said.since,
        "folder": said.folder,
        "folder_ref": said.folder_id,
        "waits_for": said.waits_for,
    }
    if row is None:
        row = LauncherAgent(launcher_id=launcher.id, agent_id=agent.id, state="", missed=False)
        session.add(row)
    elif all(getattr(row, name) == value for name, value in facts.items()) and row.state == said.state:
        return False
    # Cut off once more, and nobody told that it was open in between.
    anew = row.state != said.state or (said.state in CUT and row.since != said.since)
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


# --- who goes on in another conversation ---


# Claude Code alone: the others name their conversation with every call (`identity.session_from_meta`), and it never changes.
_FOUND_BY_CALL = "claude-code"


def _there() -> ColumnElement[bool]:
    return and_(Launcher.status == LauncherStatus.ACTIVE, Launcher.last_call_at > clock.now() - AWAY)


def _seen_open(agent_id: ColumnElement[UUID]) -> ColumnElement[bool]:
    """A launcher sees the conversation that the hub knows."""
    rows = exists().where(LauncherAgent.agent_id == agent_id, LauncherAgent.state == "open")
    return rows.where(Launcher.id == LauncherAgent.launcher_id, _there())


async def note_call(session: AsyncSession, agent: Agent, call: str) -> None:
    """It calls, and no launcher sees its conversation open: cleared, or the hub never knew which one it is. Noted only while
    there is somebody to look for it, who is told at once: nothing else may happen on that computer."""
    if agent.brand != _FOUND_BY_CALL or agent.approved_at is None:
        return
    looks = select(Launcher.id).where(Launcher.user_id == agent.user_id, _there(), ~_seen_open(literal(agent.id)))
    if not (there := (await session.scalars(looks)).all()):
        return
    new = insert(AgentCall).values(agent_id=agent.id, call=call, called_at=clock.now())
    await session.execute(
        new.on_conflict_do_update(
            index_elements=[AgentCall.agent_id], set_={"call": new.excluded.call, "called_at": new.excluded.called_at}
        )
    )
    await wake_agents(session, there)


async def searched(session: AsyncSession, launcher: Launcher) -> Wanted:
    """Whose conversation it is to look for, by the newest call of each."""
    query = (
        select(Agent.public_id, AgentCall.call)
        .join(AgentCall, AgentCall.agent_id == Agent.id)
        .where(Agent.user_id == launcher.user_id, Agent.brand == _FOUND_BY_CALL, _openable(), ~_seen_open(Agent.id))
        .order_by(AgentCall.called_at.desc(), Agent.id)
        .limit(FIND_AT_ONCE)
    )
    calls = sorted((agent_id, call) for agent_id, call in await session.execute(query))
    return Wanted(_mark(calls) if calls else None, [{"agent_id": agent_id, "call": call} for agent_id, call in calls])


async def found(session: AsyncSession, launcher: Launcher, said: Found) -> bool:
    """The agent goes on in that conversation: from now on the hub knows it by that one. For its newest call alone: an older one
    may stand where it was before. Takes agent locks: in a transaction of its own."""
    [agent] = await access.own_agents(session, Person(launcher.user_id), [said.agent_id]) or [None]
    asked = agent and await session.scalar(select(AgentCall.call).where(AgentCall.agent_id == agent.id))
    if (
        agent is None
        or asked is None
        or said.session is None
        or asked != said.call
        or agent.brand != _FOUND_BY_CALL
        or agent.removed_at is not None
    ):
        return False
    try:
        await identity.move(session, agent, bytes.fromhex(said.session))
    except DomainError:
        # Another agent is in that conversation.
        return False
    await session.execute(delete(AgentCall).where(AgentCall.agent_id == agent.id))
    return True


# --- who is back ---


def waited_since(seq: ColumnElement[int], since: ColumnElement[Any]) -> ColumnElement[bool]:
    """Of an agent: it has waited for messages, if only for a moment, and this was no wait from before. The held call of a
    computer that went off looks alive for minutes: only a newer one counts. A task goes on over an interruption: somebody asked
    for it since."""
    asked = exists().where(WaitTask.agent_id == Agent.id, WaitTask.polled_at > since)
    return or_(Agent.wait_seq > seq, asked.correlate_except(WaitTask))


def called_since() -> ColumnElement[bool]:
    """Of `LauncherAgent` and its agent: it waited or called since it is told like this. Of a call from a conversation that no
    launcher sees: `last_seen_at` moves with a held call of before, too."""
    calls = exists().where(AgentCall.agent_id == LauncherAgent.agent_id, AgentCall.called_at > LauncherAgent.told_at)
    return or_(waited_since(LauncherAgent.wait_seq, LauncherAgent.told_at), calls.correlate_except(AgentCall))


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
