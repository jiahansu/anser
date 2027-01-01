"""How far a web user has read (section 8, `/read`)."""

from uuid import UUID

from sqlalchemy import ColumnElement, ScalarSelect, and_, case, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import Code, DomainError
from app.events import HintType, send_hint
from app.models import ActorType, Agent, Group, Message, MessageKind, PersonChat, UserRead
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
        raise _not_here()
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


async def mark_person_chat(session: AsyncSession, user_id: UUID, chat: PersonChat | None, message_id: UUID) -> None:
    """As `mark`. The other one is told: it is the "read" below their messages."""
    here = Message.person_chat_id == (chat.id if chat else None)
    if chat is None or await session.scalar(select(Message.id).where(Message.id == message_id, here)) is None:
        raise _not_here()
    mine = PersonChat.low_read_id if user_id == chat.low_id else PersonChat.high_read_id
    forwards = and_(PersonChat.id == chat.id, or_(mine.is_(None), mine < message_id))
    if await session.scalar(update(PersonChat).where(forwards).values({mine: message_id}).returning(PersonChat.id)):
        await send_hint(session, HintType.CHATS, users=[user_id])
        await send_hint(session, HintType.PERSON, person_id=user_id, users=[chat.other(user_id)])


def _not_here() -> DomainError:
    return DomainError(Code.MESSAGE_NOT_FOUND, "There is no such message in this conversation.")


async def start_anew(session: AsyncSession, user_id: UUID, group: Group) -> None:
    """Somebody was invited: nothing of before counts as unread. Forwards only, as in `mark`."""
    newest = await session.scalar(select(Message.id).where(Message.group_id == group.id).order_by(Message.id.desc()).limit(1))
    if newest:
        await mark(session, user_id, newest, group=group)


async def mentions(session: AsyncSession, user_id: UUID) -> dict[UUID, UUID]:
    """By the id of the group: the newest message that calls this user by name and that they have not read. Only of groups
    that they see now."""
    newest = (
        select(Message.id)
        .where(
            Message.group_id == Group.id,
            Message.mentions.is_not(None),
            Message.mentions.contains([{"type": ActorType.USER, "id": str(user_id)}]),
            Message.id > func.coalesce(UserRead.last_read_id, user_id),
            Message.sender_user_id.is_distinct_from(user_id),
        )
        .order_by(Message.id.desc())
        .limit(1)
        .scalar_subquery()
    )
    query = (
        select(Group.id, newest)
        .outerjoin(UserRead, (UserRead.user_id == user_id) & (UserRead.group_id == Group.id))
        .where(Group.deleted_at.is_(None), access.sees_group(access.Person(user_id)))
    )
    return {group: message for group, message in await session.execute(query) if message}


async def unread_counts(session: AsyncSession, user_id: UUID) -> dict[UUID, int]:
    """By the id of the group, of the agent or of the other person, where there are any, without own and system messages."""

    def unread(place: ColumnElement[bool], read: ColumnElement[UUID | None] = UserRead.last_read_id) -> ScalarSelect[int]:
        # Ids are in order of time, the user's own one too: nothing from before the account existed counts.
        newer = Message.id > func.coalesce(read, user_id)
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
    low = PersonChat.low_id == user_id
    of_people = select(
        case((low, PersonChat.high_id), else_=PersonChat.low_id),
        unread(Message.person_chat_id == PersonChat.id, case((low, PersonChat.low_read_id), else_=PersonChat.high_read_id)),
    ).where(PersonChat.id.in_(access.person_chats(access.Person(user_id))))
    return {place: count for query in (of_groups, of_chats, of_people) for place, count in await session.execute(query) if count}
