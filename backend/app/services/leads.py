"""The owner of a group, a person, and what its lead, an agent, owes them (section 5). Who becomes the lead: groups.py."""

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import texts
from app.models import Agent, AgentKind, Group, User, UserStatus


async def owner_of(session: AsyncSession, group: Group) -> User | None:
    """None: the account of the owner is not active, and there was nobody to take the group over."""
    user = await session.get(User, group.owner_id) if group.owner_id else None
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
