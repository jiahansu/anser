"""What became of a delivered message, changed from outside a batch: confirmed, or never to be given out. Browsers are told."""

from collections.abc import Iterable
from uuid import UUID

from sqlalchemy import ColumnElement, delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app import clock
from app.events import HintType, send_hint
from app.models import Agent, Delivery, DeliveryState, Group, Message, MessageKind
from app.services import leads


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
    unseen = (
        delete(Delivery)
        .where(Delivery.agent_id == agent.id, Delivery.state == DeliveryState.PENDING, Delivery.message_id.in_(theirs))
        .returning(Delivery.message_id)
        .execution_options(synchronize_session=False)
    )
    dropped = list(await session.scalars(unseen))
    await ack(session, agent.id, Delivery.message_id.in_(theirs))
    await hint(session, dropped)


async def hint(session: AsyncSession, message_ids: Iterable[UUID]) -> None:
    """Browsers show who has read what. One hint per conversation, not per message."""
    wanted = list(message_ids)
    if not wanted:
        return
    chat_agent = aliased(Agent)
    query = (
        select(Group.public_id, chat_agent.public_id, Message.chat_user_id)
        .select_from(Message)
        .outerjoin(Group, Group.id == Message.group_id)
        .outerjoin(chat_agent, chat_agent.id == Message.chat_agent_id)
        .where(Message.id.in_(wanted))
        .distinct()
    )
    for group_id, agent_id, user_id in await session.execute(query):
        await send_hint(session, HintType.MESSAGE, group_id=group_id, agent_id=agent_id, users=[user_id] if user_id else None)
