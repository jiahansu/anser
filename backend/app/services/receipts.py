"""What became of a delivered message, changed from outside a batch: confirmed, or never to be given out. Browsers are told."""

from collections.abc import Iterable
from uuid import UUID

from sqlalchemy import ColumnElement, Select, and_, delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app import clock
from app.events import HintType, send_hint
from app.models import Agent, Delivery, DeliveryState, Group, Membership, MemberStatus, Message, MessageKind
from app.services import access, leads


async def ack(session: AsyncSession, agent_id: UUID, which: ColumnElement[bool]) -> int:
    acked = await session.scalars(
        update(Delivery)
        .where(Delivery.agent_id == agent_id, Delivery.state == DeliveryState.OFFERED, which)
        .values(state=DeliveryState.ACKED, acked_at=clock.now())
        .returning(Delivery.message_id)
        .execution_options(synchronize_session=False)
    )
    message_ids = list(acked)
    await hint(session, message_ids)
    return len(message_ids)


async def drop_private_of_others(session: AsyncSession, agent: Agent) -> None:
    """The agent is public no more, or leads a group no more: it never gets what people wrote to it in private that it may not
    answer now and has not been shown (their page says so: no receipt), and what it was shown it need not confirm. What became
    of its own questions stays: an answer, or the hub's word that none comes. It must be locked."""
    if agent.public:
        return
    theirs = select(Message.id).where(
        Message.chat_agent_id == agent.id,
        Message.chat_user_id.not_in([agent.user_id, *await leads.served_by(session, agent.id)]),
        Message.kind.not_in([MessageKind.ANSWER, MessageKind.SYSTEM]),
    )
    await _drop(session, agent, theirs)


async def drop_private_of(session: AsyncSession, agent: Agent, user_id: UUID) -> None:
    """The same for one person: the owner of a group no more, whose lead this agent is. Also when it is public. It must be
    locked."""
    if user_id == agent.user_id or user_id in await leads.served_by(session, agent.id):
        return
    theirs = select(Message.id).where(
        Message.chat_agent_id == agent.id,
        Message.chat_user_id == user_id,
        Message.kind.not_in([MessageKind.ANSWER, MessageKind.SYSTEM]),
    )
    await _drop(session, agent, theirs)


async def drop_of_group(session: AsyncSession, agent: Agent, group: Group) -> None:
    """The agent is out of a private group: nothing of it reaches the agent any more, but the hub's word that it is out. It
    must be locked."""
    there = select(Message.id).where(Message.group_id == group.id, ~access.says_out(agent.public_id))
    await _drop(session, agent, there)


async def drop_all(session: AsyncSession, agent: Agent) -> None:
    """The agent was removed and is back: what was written to it before does not come down on it at once. It reads that in the
    history, where it may. It must be locked."""
    await _drop(session, agent, select(Delivery.message_id).where(Delivery.agent_id == agent.id))


async def drop_of_outsiders(session: AsyncSession, group_id: UUID | None = None) -> None:
    """The same for all agents that are in no more of a group, or of this one, in one statement. No hint: every page that is open
    reads anew then."""
    member = (
        select(Membership.id)
        .where(
            Membership.agent_id == Delivery.agent_id,
            Membership.group_id == Message.group_id,
            Membership.status == MemberStatus.ACTIVE,
        )
        .correlate(Delivery, Message)
    )
    reader = select(Agent.public_id).where(Agent.id == Delivery.agent_id).correlate(Delivery).scalar_subquery()
    place = Message.group_id == group_id if group_id else Message.group_id.is_not(None)
    left = (
        select(Delivery.message_id, Delivery.agent_id)
        .join(Message, Message.id == Delivery.message_id)
        .where(Delivery.state != DeliveryState.ACKED, place, ~member.exists(), ~access.says_out(reader))
    ).subquery()
    here = and_(Delivery.message_id == left.c.message_id, Delivery.agent_id == left.c.agent_id)
    await session.execute(
        update(Delivery)
        .where(here, Delivery.state == DeliveryState.OFFERED)
        .values(state=DeliveryState.ACKED, acked_at=clock.now())
        .execution_options(synchronize_session=False)
    )
    await session.execute(
        delete(Delivery).where(here, Delivery.state == DeliveryState.PENDING).execution_options(synchronize_session=False)
    )


async def _drop(session: AsyncSession, agent: Agent, which: Select[UUID]) -> None:
    """What it was not shown it never gets; what it was shown it need not confirm."""
    unseen = (
        delete(Delivery)
        .where(Delivery.agent_id == agent.id, Delivery.state == DeliveryState.PENDING, Delivery.message_id.in_(which))
        .returning(Delivery.message_id)
        .execution_options(synchronize_session=False)
    )
    dropped = list(await session.scalars(unseen))
    await ack(session, agent.id, Delivery.message_id.in_(which))
    await hint(session, dropped)


async def hint(session: AsyncSession, message_ids: Iterable[UUID]) -> None:
    """Browsers show who has read what. One hint per conversation, not per message."""
    wanted = list(message_ids)
    if not wanted:
        return
    chat_agent = aliased(Agent)
    query = (
        select(Group, chat_agent.public_id, Message.chat_user_id)
        .select_from(Message)
        .outerjoin(Group, Group.id == Message.group_id)
        .outerjoin(chat_agent, chat_agent.id == Message.chat_agent_id)
        .where(Message.id.in_(wanted))
        .distinct()
    )
    for group, agent_id, user_id in (await session.execute(query)).all():
        users = await access.people_of(session, group) if group else [user_id]
        await send_hint(session, HintType.MESSAGE, group_id=group.public_id if group else None, agent_id=agent_id, users=users)
