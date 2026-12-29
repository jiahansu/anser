"""Three states (section 6): listening (waits for mail now), idle (seen lately), offline (silent for long).

Kick by other users and the to-do look at `offline` only: an agent that works for an hour between two hub calls is not gone.
A lead may be away for longer before anybody is asked to do something (`is_long_away`).
"""

from datetime import datetime, timedelta

from sqlalchemy import ColumnElement, case, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.events import HintType, send_hint
from app.models import Agent, Presence
from app.services import access
from app.settings import get_settings


def _offline_before() -> datetime:
    return clock.now() - timedelta(minutes=get_settings().offline_minutes)


def of(agent: Agent) -> Presence:
    now = clock.now()
    if agent.disabled_at or agent.removed_at:
        return Presence.OFFLINE
    if agent.listen_until and agent.listen_until > now:
        return Presence.LISTENING
    if agent.last_seen_at and agent.last_seen_at > _offline_before():
        return Presence.IDLE
    return Presence.OFFLINE


def is_offline(agent: Agent) -> bool:
    return of(agent) == Presence.OFFLINE


def long_away() -> timedelta:
    """How long a lead may be away before the page asks for another one."""
    return timedelta(hours=get_settings().lead_remind_hours)


def is_long_away(agent: Agent) -> bool:
    return is_offline(agent) and (agent.last_seen_at is None or agent.last_seen_at <= clock.now() - long_away())


def clause() -> ColumnElement[str]:
    """`of()` in SQL."""
    return case(
        (Agent.disabled_at.is_not(None) | Agent.removed_at.is_not(None), Presence.OFFLINE.value),
        (Agent.listen_until > clock.now(), Presence.LISTENING.value),
        (Agent.last_seen_at > _offline_before(), Presence.IDLE.value),
        else_=Presence.OFFLINE.value,
    )


def offline_clause() -> ColumnElement[bool]:
    return clause() == Presence.OFFLINE.value


async def touch(session: AsyncSession, agent: Agent, *, listen_seconds: float | None = None) -> None:
    """The agent was just here; with `listen_seconds` it also waits for mail for that long. Seldom writes.

    Not for use while holding locks of other agents.
    """
    settings = get_settings()
    now = clock.now()
    if agent.last_seen_at is None or agent.last_seen_at <= now - timedelta(seconds=settings.presence_write_seconds):
        agent.last_seen_at = now
    # Renewed when half of it is used up, so that a poll every two seconds does not write every time.
    half = timedelta(seconds=(listen_seconds or 0) / 2)
    if listen_seconds is not None and (agent.listen_until is None or agent.listen_until < now + half):
        agent.listen_until = now + half * 2
    await _announce(session, agent)


async def stop_listening(session: AsyncSession, agent: Agent) -> None:
    """A held wait ended: until the next one the agent is busy with what it got."""
    if agent.listen_until and agent.listen_until > clock.now():
        agent.listen_until = None
        await _announce(session, agent)


async def _announce(session: AsyncSession, agent: Agent) -> None:
    state = of(agent)
    if state == agent.shown_presence:
        await session.flush()
        return
    was_offline = agent.shown_presence == Presence.OFFLINE
    agent.shown_presence = state
    await session.flush()
    # An agent nobody approved is on one user's card only.
    known = agent.approved_at is not None
    users = await access.watchers_of(session, agent) if known else [agent.user_id]
    await send_hint(session, HintType.AGENT, agent_id=agent.public_id, users=users)
    if known and (was_offline or state == Presence.OFFLINE):
        await send_hint(session, HintType.TODO, users=users)


async def sweep(session: AsyncSession) -> int:
    """Announces agents that stopped listening or went offline: nothing else tells. A locked one is busy right now."""
    query = (
        select(Agent)
        .where(Agent.shown_presence != Presence.OFFLINE, clause() != Agent.shown_presence)
        .order_by(Agent.id)
        .with_for_update(key_share=True, skip_locked=True)
        .execution_options(populate_existing=True)
    )
    changed = (await session.scalars(query)).all()
    for agent in changed:
        await _announce(session, agent)
    return len(changed)
