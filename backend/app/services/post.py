"""Writes messages and their deliveries. The only place that hands out inbox numbers."""

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import texts
from app.db import lock_agents, lock_group, lock_groups
from app.events import HintType, send_hint, wake_agents
from app.models import (
    QUIET,
    ActorType,
    Agent,
    Audience,
    Delivery,
    Group,
    Membership,
    MemberStatus,
    Message,
    MessageKind,
    User,
)


@dataclass(frozen=True, slots=True)
class Sender:
    type: ActorType
    name: str
    agent_id: UUID | None = None
    user_id: UUID | None = None
    email: str | None = None


HUB = Sender(ActorType.SYSTEM, "Yanshu")


def from_user(user: User) -> Sender:
    """Name and e-mail of the account, never of the text (by design)."""
    return Sender(ActorType.USER, user.display_name, user_id=user.id, email=user.email)


@dataclass(frozen=True, slots=True)
class Chat:
    """The private chat of an agent and one user: its own, or anybody if it is a standing agent."""

    agent: Agent
    user_id: UUID


@dataclass(frozen=True, slots=True)
class Target:
    """The one receiver of a direct message."""

    name: str
    agent_id: UUID | None = None
    user_id: UUID | None = None


async def post(
    session: AsyncSession,
    *,
    place: Group | Chat,
    sender: Sender,
    kind: MessageKind,
    body: str,
    recipients: Iterable[Agent] = (),
    to: Target | None = None,
    event: dict[str, Any] | None = None,
    question_id: UUID | None = None,
    file_id: UUID | None = None,
    client_msg_id: str | None = None,
) -> Message:
    """This transaction must hold the locks of the group and of all recipients."""
    message = Message(
        group_id=place.id if isinstance(place, Group) else None,
        chat_agent_id=place.agent.id if isinstance(place, Chat) else None,
        chat_user_id=place.user_id if isinstance(place, Chat) else None,
        kind=kind,
        audience=Audience.DIRECT if to else Audience.GROUP,
        sender_type=sender.type,
        sender_agent_id=sender.agent_id,
        sender_user_id=sender.user_id,
        sender_name=sender.name,
        sender_email=sender.email,
        to_agent_id=to.agent_id if to else None,
        to_user_id=to.user_id if to else None,
        to_name=to.name if to else None,
        body=body,
        event=event,
        question_id=question_id,
        file_id=file_id,
        client_msg_id=client_msg_id,
    )
    session.add(message)
    await session.flush()
    woken = []
    for agent in recipients:
        agent.inbox_seq += 1
        session.add(Delivery(agent_id=agent.id, inbox_no=agent.inbox_seq, message_id=message.id))
        woken.append(agent.id)
    await session.flush()
    if kind not in QUIET:
        await wake_agents(session, woken)
    await hint_message(session, place, message.id)
    return message


async def hint_message(session: AsyncSession, place: Group | Chat, message_id: UUID) -> None:
    if isinstance(place, Group):
        await send_hint(session, HintType.MESSAGE, id=message_id, group_id=place.public_id)
    else:
        await send_hint(session, HintType.MESSAGE, id=message_id, agent_id=place.agent.public_id, users=[place.user_id])


async def lock_with_members(session: AsyncSession, group_id: UUID, *also: UUID) -> tuple[Group, dict[UUID, Agent]]:
    """The group and all its active agents, plus others. What `announce` needs: they must be locked in one go."""
    group = await lock_group(session, group_id)
    members = await active_agent_ids(session, group_id)
    return group, await lock_agents(session, [*members, *also])


async def lock_all_with_members(
    session: AsyncSession, group_ids: Iterable[UUID], *also: UUID
) -> tuple[dict[UUID, Group], dict[UUID, set[UUID]], dict[UUID, Agent]]:
    """Several groups at once: the groups, the active agents of each, and all those agents (plus others), locked."""
    found = await lock_groups(session, group_ids)
    active = {group_id: set(await active_agent_ids(session, group_id)) for group_id in found}
    return found, active, await lock_agents(session, {*also, *(i for here in active.values() for i in here)})


async def active_agent_ids(session: AsyncSession, group_id: UUID) -> list[UUID]:
    query = select(Membership.agent_id).where(Membership.group_id == group_id, Membership.status == MemberStatus.ACTIVE)
    return list(await session.scalars(query))


async def announce(session: AsyncSession, group: Group, members: Mapping[UUID, Agent], event: dict[str, Any]) -> Message:
    """A system message to the whole group. `members`: locked, exactly the active ones."""
    return await post(
        session,
        place=group,
        sender=HUB,
        kind=MessageKind.SYSTEM,
        body=texts.for_agents(event),
        recipients=members.values(),
        event=event,
    )


async def tell(session: AsyncSession, place: Group | Chat, agent: Agent, name: str, event: dict[str, Any]) -> Message:
    """A system message to one locked agent, which is called `name` there."""
    return await post(
        session,
        place=place,
        sender=HUB,
        kind=MessageKind.SYSTEM,
        body=texts.for_agents(event),
        recipients=[agent],
        to=Target(name, agent_id=agent.id),
        event=event,
    )
