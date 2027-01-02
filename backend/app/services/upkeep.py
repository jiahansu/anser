"""The sweeper's steps (section 6). Each finds candidates without locks and checks them again under the locks."""

from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import delete, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.db import Database, lock_group_with_members
from app.models import Agent, AgentKind, Group, Membership, MemberStatus, RateEvent
from app.services import (
    files,
    group_people,
    groups,
    invite_runs,
    invites,
    joins,
    key_file,
    launchers,
    launches,
    limits,
    members,
    ops,
    presence,
    questions,
    users,
    waits,
    web_sessions,
    whereabouts,
)
from app.settings import get_settings


async def run_all(db: Database) -> None:
    async with db.transaction() as session:
        # Together: a round that breaks off here comes again, with the same `before`.
        before = await ops.heartbeat(session)
        await hint_leads_long_away(session, before)
    async with db.transaction() as session:
        await presence.sweep(session)
    async with db.transaction() as session:
        absent = await groups_with_absent_lead(session)
    for group_id in absent:
        async with db.transaction() as session:
            await drop_absent_lead(session, group_id)
    async with db.transaction() as session:
        overdue = await overdue_joins(session)
    for join_id in overdue:
        async with db.transaction() as session:
            await joins.expire(session, join_id)
    async with db.transaction() as session:
        over = await invites.overdue(session)
    for request_id in over:
        async with db.transaction() as session:
            await invites.finish(session, request_id)
    async with db.transaction() as session:
        await launchers.sweep(session)
        opening = await launches.overdue(session)
    for launcher_id in opening:
        async with db.transaction() as session:
            await launches.look_after(session, launcher_id)
    async with db.transaction() as session:
        changed = await invite_runs.due(session)
    for request_id in changed:
        await invites.follow(db, request_id)
    async with db.transaction() as session:
        unanswered = await questions.overdue(session)
    for question_id in unanswered:
        async with db.transaction() as session:
            await questions.expire(session, question_id)
    async with db.transaction() as session:
        silent = await silent_agents(session)
    for agent_id in silent:
        async with db.transaction() as session:
            await members.lapse(session, agent_id, await silent_before(session))
    async with db.transaction() as session:
        await waits.sweep_tasks(session)
        await key_file.sweep(session)
        await web_sessions.sweep(session)
        strange = await group_people.sweep(session)
        await session.execute(delete(RateEvent).where(RateEvent.created_at <= clock.now() - limits.LONGEST))
        if await ops.changed(session):
            await users.hint_admins(session)
    for group_id in strange:
        async with db.transaction() as session:
            await group_people.mend(session, group_id)
    async with db.transaction() as session:
        ownerless = await group_people.without_owner(session)
    for group_id in ownerless:
        async with db.transaction() as session:
            await group_people.take_over(session, group_id)
    async with db.transaction() as session:
        forgotten = await group_people.forgotten(session)
    for group_id in forgotten:
        async with db.transaction() as session:
            await group_people.close_forgotten(session, group_id)
    async with db.transaction() as session:
        await whereabouts.forget(session)
    await files.sweep(db)


async def hint_leads_long_away(session: AsyncSession, before: datetime) -> None:
    """A lead that is away becomes a to-do by time alone: open pages are told in the first round after that moment. `before`: the
    last round."""
    period = presence.long_away()
    query = (
        select(Group)
        .join(Agent, Agent.id == Group.lead_agent_id)
        .where(Group.deleted_at.is_(None), Agent.last_seen_at <= clock.now() - period, Agent.last_seen_at > before - period)
        .order_by(Group.id)
    )
    for group in (await session.scalars(query)).all():
        await groups.hint_group(session, group, todo=True)


async def absent_before(session: AsyncSession) -> datetime:
    """A lead not seen since then stayed away for too long. Time the hub itself was away is nobody's absence."""
    return await ops.up_since(session, timedelta(hours=get_settings().lead_absent_hours))


async def groups_with_absent_lead(session: AsyncSession) -> list[UUID]:
    """The lead keeps its role through a long piece of work or a night; it loses it only when it stays away."""
    cutoff = await absent_before(session)
    # An agent that was away when it was made lead gets the same time.
    query = (
        select(Group.id)
        .join(Agent, Agent.id == Group.lead_agent_id)
        .where(func.greatest(Agent.last_seen_at, Group.lead_set_at) <= cutoff, Group.deleted_at.is_(None))
        .order_by(Group.id)
    )
    return list(await session.scalars(query))


async def drop_absent_lead(session: AsyncSession, group_id: UUID) -> bool:
    cutoff = await absent_before(session)
    group, agents = await lock_group_with_members(session, group_id)
    lead = agents.get(group.lead_agent_id) if group.lead_agent_id else None
    if lead is None:
        return False
    if max(t for t in (lead.last_seen_at, group.lead_set_at, group.created_at) if t) > cutoff:
        return False
    name = await groups.lead_name(session, group)
    await groups.lose_lead(session, group, agents, name or lead.name, "offline")
    return True


async def overdue_joins(session: AsyncSession) -> list[UUID]:
    query = select(Membership.id).where(Membership.status == MemberStatus.PENDING, Membership.expires_at <= clock.now())
    return list(await session.scalars(query.order_by(Membership.id)))


async def silent_before(session: AsyncSession) -> datetime:
    return await ops.up_since(session, timedelta(days=get_settings().agent_expire_days))


async def silent_agents(session: AsyncSession) -> list[UUID]:
    """Session agents, public or in some group for as long, that nobody heard of for days: their terminal is closed, and nothing
    else tells."""
    cutoff = await silent_before(session)
    member = exists().where(
        Membership.agent_id == Agent.id, Membership.status == MemberStatus.ACTIVE, Membership.joined_at <= cutoff
    )
    query = select(Agent.id).where(
        Agent.kind == AgentKind.SESSION,
        func.coalesce(Agent.last_seen_at, Agent.created_at) <= cutoff,
        or_(member, Agent.public),
    )
    return list(await session.scalars(query.order_by(Agent.id)))
