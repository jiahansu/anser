"""A group's announcement: what the group is for and how its members work together (section 4).

Its versions are messages of kind `announcement`, each with its author: the newest one holds, an empty one says that there
is none. Written in messages.py; here: which one holds, and how agents read it.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app import texts
from app.models import Agent, Group, Message, MessageKind, User
from app.services.origin import Origin, origin_of


@dataclass(frozen=True, slots=True)
class Announcement:
    version: UUID  # of the message; what a change must name as the one it replaces
    text: str
    sender: Origin
    changed_at: datetime

    def for_agent(self, *, standing: bool) -> dict[str, Any]:
        """`standing`: an agent without a session reads. The note stands before the text: that is where a text could claim to
        be more."""
        return {
            "version": str(self.version),
            "from": self.sender.as_dict(),
            "changed_at": self.changed_at,
            "note": texts.announcement_note(self.sender.is_your_user, standing=standing),
            "text": self.text,
        }


async def newest(session: AsyncSession, group_id: UUID) -> Message | None:
    """The version that holds, also when it is empty. Reliable for a change only while the group is locked."""
    query = select(Message).where(Message.group_id == group_id, Message.kind == MessageKind.ANNOUNCEMENT)
    return await session.scalar(query.order_by(Message.id.desc()).limit(1))


async def current(session: AsyncSession, group_id: UUID, reader: Agent | None = None) -> Announcement | None:
    """None: the group has none. `reader`: the agent that reads, for `is_your_user`."""
    message = await newest(session, group_id)
    return await _view(session, message, reader) if message and message.body else None


async def writers(session: AsyncSession, group_ids: Sequence[UUID]) -> dict[UUID, UUID | None]:
    """Of these groups the ones that have an announcement, each with the user who wrote it; None: an agent did."""
    query = (
        select(Message.group_id, Message.sender_user_id, Message.body)
        .where(Message.group_id.in_(group_ids), Message.kind == MessageKind.ANNOUNCEMENT)
        .ext(distinct_on(Message.group_id))
        .order_by(Message.group_id, Message.id.desc())
    )
    return {group_id: user_id for group_id, user_id, body in await session.execute(query) if group_id and body}


async def _view(session: AsyncSession, message: Message, reader: Agent | None) -> Announcement:
    group = await session.get(Group, message.group_id)
    sender = await session.get(Agent, message.sender_agent_id) if message.sender_agent_id else None
    owner = await session.get(User, sender.user_id) if sender and sender.user_id else None
    origin = origin_of(message, group, sender, owner, reader.user_id if reader else None)
    return Announcement(message.id, message.body, origin, message.created_at)
