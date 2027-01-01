"""What people see an agent by, in place of the mark of its CLI: its own picture, or an icon on a tile, as of a group. Its user
alone changes it. Agents never learn of it; it stays through a removal and a return."""

from collections.abc import Mapping
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import pictures
from app.db import lock_agent
from app.errors import Code, DomainError
from app.events import HintType, send_hint
from app.models import Agent, AgentPicture, User
from app.services import access, checks, groups, oplog
from app.services.access import Person
from app.services.oplog import Action


async def _own(session: AsyncSession, user_id: UUID, agent_ref: str) -> Agent:
    agent = await access.find_agent(session, Person(user_id), agent_ref)
    if agent.user_id != user_id:
        raise DomainError(Code.FORBIDDEN, "Only the agent's own user can change what it looks like.")
    if agent.approved_at is None:
        raise DomainError(Code.NOT_APPROVED, "Approve one of the agent's requests first.")
    if agent.removed_at:
        raise DomainError(Code.AGENT_REMOVED, "This agent was removed.")
    return agent


async def _own_locked(session: AsyncSession, user_id: UUID, agent_ref: str) -> Agent:
    await lock_agent(session, (await _own(session, user_id, agent_ref)).id)
    return await _own(session, user_id, agent_ref)


async def set_look(session: AsyncSession, user_id: UUID, agent_ref: str, changes: Mapping[str, str | None]) -> None:
    """`changes`: `icon` (none: the mark of its CLI) and `color`, only what is to change. An icon or none ends the picture."""
    look: dict[str, str | None] = {}
    if "icon" in changes:
        look["icon"] = None if changes["icon"] is None else checks.group_icon(changes["icon"])
    if changes.get("color") is not None:
        look["color"] = checks.group_color(changes["color"] or "")
    if not look:
        return
    agent = await _own_locked(session, user_id, agent_ref)
    if "icon" in look and agent.picture:
        look["picture"] = None
        await session.execute(delete(AgentPicture).where(AgentPicture.agent_id == agent.id))
    if all(getattr(agent, field) == value for field, value in look.items()):
        return
    await _wear(session, agent, look, Action.AGENT_ICON_CHANGED)


async def admit_picture(session: AsyncSession, user_id: UUID, agent_ref: str) -> None:
    """Before any of its bytes is read."""
    await _own(session, user_id, agent_ref)
    await groups.count_picture(session, user_id)


async def set_picture(session: AsyncSession, user_id: UUID, agent_ref: str, image: bytes) -> None:
    """`image`: from `pictures.redraw`. In place of an icon."""
    agent = await _own_locked(session, user_id, agent_ref)
    name = pictures.name_of(image)
    if agent.picture == name:
        return
    await session.merge(AgentPicture(agent_id=agent.id, image=image))
    await _wear(session, agent, {"picture": name, "icon": None}, Action.AGENT_PICTURE_SET)


async def _wear(session: AsyncSession, agent: Agent, look: Mapping[str, str | None], action: Action) -> None:
    for field, value in look.items():
        setattr(agent, field, value)
    oplog.record(session, oplog.by_user(agent.user_id), action, agent_id=agent.id)
    await session.flush()
    await send_hint(session, HintType.AGENT, agent_id=agent.public_id, users=await access.watchers_of(session, agent))


async def picture(session: AsyncSession, viewer: User, agent_ref: str, name: str) -> bytes | None:
    """Only the one that is worn now, under its name."""
    shown = access.sees_look(Person(viewer.id), admin=viewer.is_admin)
    query = select(AgentPicture.image).join(Agent).where(Agent.public_id == checks.ref(agent_ref), Agent.picture == name, shown)
    return await session.scalar(query)
