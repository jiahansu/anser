"""The owner of a group, a person, and what its lead, an agent, owes them (section 5). Who becomes the lead: groups.py."""

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import texts
from app.models import Agent, AgentKind, Group, OpLog, User, UserStatus
from app.services.oplog import Action


async def owner_of(session: AsyncSession, group: Group) -> User | None:
    """Whoever created it, else who appointed the lead of now, else that lead's own user: the first whose account is active.
    Nothing of it is stored."""
    creator = group.created_by_user_id
    if creator is None and group.created_by_agent_id:
        creator = (await session.get_one(Agent, group.created_by_agent_id)).user_id
    if user := await _active(session, creator):
        return user
    if group.lead_agent_id is None:
        return None
    # The log is the only place that knows, and no row of it is ever deleted.
    query = select(OpLog.actor_user_id).where(OpLog.group_id == group.id, OpLog.action == Action.LEAD_SET)
    if user := await _active(session, await session.scalar(query.order_by(OpLog.id.desc()).limit(1))):
        return user
    return await _active(session, (await session.get_one(Agent, group.lead_agent_id)).user_id)


async def _active(session: AsyncSession, user_id: UUID | None) -> User | None:
    user = await session.get(User, user_id) if user_id else None
    return user if user and user.status == UserStatus.ACTIVE else None


async def served_by(session: AsyncSession, agent_id: UUID) -> Sequence[UUID]:
    """The owners of the groups that this agent leads now: whom it may write to in private, and who may write to it."""
    led = await session.scalars(select(Group).where(Group.lead_agent_id == agent_id, Group.deleted_at.is_(None)))
    owners = [await owner_of(session, group) for group in led.all()]
    return [owner.id for owner in owners if owner]


async def reports_to(session: AsyncSession, lead: Agent, group: Group) -> str:
    """The `to` that the lead passes for what belongs to the group's owner."""
    owner = await owner_of(session, group)
    if lead.kind == AgentKind.SESSION and (owner is None or owner.id == lead.user_id):
        return "user"
    return (owner or await session.get_one(User, lead.user_id)).email


async def duties(session: AsyncSession, agent: Agent, group: Group, *, brief: bool = False) -> str | None:
    """What this agent reads of its part in the group; None: it does not lead it."""
    if group.lead_agent_id != agent.id:
        return None
    to = await reports_to(session, agent, group)
    return texts.lead_duties_brief(to) if brief else texts.lead_duties(to, standing=agent.kind == AgentKind.STANDING)
