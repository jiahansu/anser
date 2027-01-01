"""Writes messages and their deliveries. The only place that hands out inbox numbers."""

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app import texts
from app.events import HintType, send_hint, wake_agents
from app.models import (
    QUIET,
    ActorType,
    Agent,
    Audience,
    Delivery,
    Group,
    Message,
    MessageKind,
    PersonChat,
    User,
)
from app.services import access


@dataclass(frozen=True, slots=True)
class Sender:
    type: ActorType
    name: str
    agent_id: UUID | None = None
    user_id: UUID | None = None
    email: str | None = None


HUB = Sender(ActorType.SYSTEM, "Anser")


def from_user(user: User) -> Sender:
    """Name and e-mail of the account, never of the text (by design)."""
    return Sender(ActorType.USER, user.display_name, user_id=user.id, email=user.email)


@dataclass(frozen=True, slots=True)
class Chat:
    """The private chat of an agent and one user: its own, or anybody if it is a standing agent."""

    agent: Agent
    user_id: UUID


type Place = Group | Chat | PersonChat


@dataclass(frozen=True, slots=True)
class Target:
    """The one receiver of a direct message."""

    name: str
    agent_id: UUID | None = None
    user_id: UUID | None = None


async def post(
    session: AsyncSession,
    *,
    place: Place,
    sender: Sender,
    kind: MessageKind,
    body: str,
    recipients: Iterable[Agent] = (),
    to: Target | None = None,
    event: dict[str, Any] | None = None,
    question_id: UUID | None = None,
    file_id: UUID | None = None,
    reply_to_id: UUID | None = None,
    client_msg_id: str | None = None,
    mentions: list[dict[str, Any]] | None = None,
) -> Message:
    """This transaction must hold the locks of the group and of all recipients."""
    message = Message(
        group_id=place.id if isinstance(place, Group) else None,
        chat_agent_id=place.agent.id if isinstance(place, Chat) else None,
        chat_user_id=place.user_id if isinstance(place, Chat) else None,
        person_chat_id=place.id if isinstance(place, PersonChat) else None,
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
        reply_to_id=reply_to_id,
        client_msg_id=client_msg_id,
        mentions=mentions,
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


async def hint_message(session: AsyncSession, place: Place, message_id: UUID) -> None:
    match place:
        case Group():
            watching = await access.people_of(session, place)
            await send_hint(session, HintType.MESSAGE, id=message_id, group_id=place.public_id, users=watching)
        case Chat():
            await send_hint(session, HintType.MESSAGE, id=message_id, agent_id=place.agent.public_id, users=[place.user_id])
        case PersonChat():
            for one in (place.low_id, place.high_id):
                await send_hint(session, HintType.MESSAGE, id=message_id, person_id=place.other(one), users=[one])


def by(user: User | None) -> dict[str, str | None]:
    """Who did it, for an event: the name of then for everybody, the id for the page's picture of now."""
    return {"by": user.display_name, "by_id": str(user.id)} if user else {"by": None}


async def announce(session: AsyncSession, group: Group, members: Mapping[UUID, Agent], event: dict[str, Any]) -> Message:
    """A system message to the whole group. `members`: locked, exactly the active ones; none: a line for the page alone."""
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
