"""How far a web user has read (section 8, `/read`)."""

from uuid import UUID

from sqlalchemy import ColumnElement, ScalarSelect, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import Code, DomainError
from app.events import HintType, send_hint
from app.models import Agent, Group, Message, MessageKind, UserRead
from app.services import access


async def mark(
    session: AsyncSession, user_id: UUID, message_id: UUID, *, group: Group | None = None, agent: Agent | None = None
) -> None:
    """Moves the marker of a group, or of the private chat with `agent`, forwards only."""
    message = await session.get(Message, message_id)
    if (
        message is None
        or message.group_id != (group.id if group else None)
        or message.chat_agent_id != (agent.id if agent else None)
        or message.chat_user_id not in (None, user_id)
    ):
        raise DomainError(Code.MESSAGE_NOT_FOUND, "There is no such message in this conversation.")
    row = insert(UserRead).values(
        user_id=user_id, group_id=group.id if group else None, agent_id=agent.id if agent else None, last_read_id=message_id
    )
    moved = await session.scalar(
        row.on_conflict_do_update(
            index_elements=[UserRead.user_id, UserRead.group_id, UserRead.agent_id],
            set_={"last_read_id": row.excluded.last_read_id},
            where=UserRead.last_read_id < row.excluded.last_read_id,
        ).returning(UserRead.id)
    )
    if moved:
        # The user's other browsers.
        await send_hint(session, HintType.CHATS, users=[user_id])


async def start_anew(session: AsyncSession, user_id: UUID, group: Group) -> None:
    """Somebody was invited: nothing of before counts as unread. Forwards only, as in `mark`."""
    newest = await session.scalar(select(Message.id).where(Message.group_id == group.id).order_by(Message.id.desc()).limit(1))
    if newest:
        await mark(session, user_id, newest, group=group)


async def unread_counts(session: AsyncSession, user_id: UUID) -> tuple[dict[UUID, int], dict[UUID, int]]:
    """`(by group id, by agent id)` where there are any, without own and system messages."""

    def unread(place: ColumnElement[bool]) -> ScalarSelect[int]:
        # Ids are in order of time, the user's own one too: nothing from before the account existed counts.
        newer = Message.id > func.coalesce(UserRead.last_read_id, user_id)
        by_others = Message.sender_user_id.is_distinct_from(user_id)
        return select(func.count()).where(place, newer, by_others, Message.kind != MessageKind.SYSTEM).scalar_subquery()

    of_groups = (
        select(Group.id, unread(Message.group_id == Group.id))
        .outerjoin(UserRead, (UserRead.user_id == user_id) & (UserRead.group_id == Group.id))
        .where(Group.deleted_at.is_(None), access.sees_group(access.Person(user_id)))
    )
    # Whoever has a chat keeps it, also with an agent that is no longer public.
    chats_of_user = select(Message.chat_agent_id).where(Message.chat_user_id == user_id)
    of_chats = (
        select(Agent.id, unread((Message.chat_agent_id == Agent.id) & (Message.chat_user_id == user_id)))
        .outerjoin(UserRead, (UserRead.user_id == user_id) & (UserRead.agent_id == Agent.id))
        .where(Agent.id.in_(chats_of_user))
    )
    groups = {place: count for place, count in await session.execute(of_groups) if count}
    chats = {place: count for place, count in await session.execute(of_chats) if count}
    return groups, chats
