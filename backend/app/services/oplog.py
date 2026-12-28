"""The operation log: who did what. Messages are their own record and are not repeated here."""

from collections.abc import Sequence
from dataclasses import dataclass
from enum import StrEnum
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import ActorType, OpLog


class Action(StrEnum):
    JOIN_REQUESTED = "join_requested"
    JOIN_APPROVED = "join_approved"
    JOIN_REJECTED = "join_rejected"
    JOIN_EXPIRED = "join_expired"
    JOIN_WITHDRAWN = "join_withdrawn"
    MEMBER_LEFT = "member_left"
    MEMBER_KICKED = "member_kicked"
    MEMBER_ADDED = "member_added"
    MEMBER_REMOVED = "member_removed"
    MEMBER_LAPSED = "member_lapsed"
    AGENT_REMOVED = "agent_removed"
    ALIAS_SET = "alias_set"
    ALIAS_REMOVED = "alias_removed"
    RECOGNISED = "recognised"
    GROUP_CREATED = "group_created"
    GROUP_RENAMED = "group_renamed"
    GROUP_ICON_CHANGED = "group_icon_changed"
    GROUP_PICTURE_SET = "group_picture_set"
    GROUP_DELETED = "group_deleted"
    GROUP_PAUSED = "group_paused"
    GROUP_RESUMED = "group_resumed"
    ANNOUNCEMENT_CHANGED = "announcement_changed"
    ANNOUNCEMENT_REMOVED = "announcement_removed"
    WARNING_DISMISSED = "warning_dismissed"
    LEAD_SET = "lead_set"
    LEAD_CLEARED = "lead_cleared"
    LEAD_LOST = "lead_lost"
    STANDING_CREATED = "standing_created"
    STANDING_RENAMED = "standing_renamed"
    STANDING_DISABLED = "standing_disabled"
    STANDING_ENABLED = "standing_enabled"
    STANDING_SOURCES = "standing_sources"
    STANDING_TAKEN_OVER = "standing_taken_over"
    KEY_ROTATED = "key_rotated"
    MADE_PUBLIC = "made_public"
    MADE_PRIVATE = "made_private"
    QUESTION_ASKED = "question_asked"
    QUESTION_ANSWERED = "question_answered"
    QUESTION_WITHDRAWN = "question_withdrawn"
    QUESTION_CLOSED = "question_closed"
    QUESTION_EXPIRED = "question_expired"
    USER_REQUESTED = "user_requested"
    USER_ADDED = "user_added"
    USER_APPROVED = "user_approved"
    USER_REJECTED = "user_rejected"
    USER_DISABLED = "user_disabled"
    USER_ENABLED = "user_enabled"
    ADMIN_GRANTED = "admin_granted"
    ADMIN_REVOKED = "admin_revoked"
    DOMAIN_ADDED = "domain_added"
    DOMAIN_REMOVED = "domain_removed"
    BACKUP_ON = "backup_on"
    BACKUP_OFF = "backup_off"
    BACKUP_CHANGED = "backup_changed"
    BACKUP_ASKED = "backup_asked"
    SIGNED_IN = "signed_in"
    CONNECT_CODE_REPLACED = "connect_code_replaced"
    FILE_SHARED = "file_shared"
    FILE_DOWNLOADED = "file_downloaded"
    FILE_EXPIRED = "file_expired"
    FILE_DELETED = "file_deleted"


# Nothing else may enter `detail`: no message text, keys, session ids or codes.
DETAIL_KEYS = frozenset(
    {
        "name",
        "old_name",
        "group_name",
        "email",
        "domain",
        "reason",
        "method",
        "via",
        "question_id",
        "kind",
        "file_id",
        "file_name",
        "change",
        "from",
        "to",
    }
)


@dataclass(frozen=True, slots=True)
class Actor:
    type: ActorType
    user_id: UUID | None = None
    agent_id: UUID | None = None


SYSTEM = Actor(ActorType.SYSTEM)


def by_user(user_id: UUID) -> Actor:
    return Actor(ActorType.USER, user_id=user_id)


def by_agent(agent_id: UUID) -> Actor:
    return Actor(ActorType.AGENT, agent_id=agent_id)


def record(
    session: AsyncSession,
    actor: Actor,
    action: Action,
    *,
    group_id: UUID | None = None,
    agent_id: UUID | None = None,
    user_id: UUID | None = None,
    **detail: str,
) -> None:
    if unknown := detail.keys() - DETAIL_KEYS:
        raise ValueError(f"not allowed in the operation log: {sorted(unknown)}")
    session.add(
        OpLog(
            actor_type=actor.type,
            actor_user_id=actor.user_id,
            actor_agent_id=actor.agent_id,
            action=action,
            group_id=group_id,
            agent_id=agent_id,
            user_id=user_id,
            detail=detail,
        )
    )


async def page(
    session: AsyncSession,
    *,
    group_id: UUID | None = None,
    agent_id: UUID | None = None,
    user_id: UUID | None = None,
    action: str | None = None,
    before: UUID | None = None,
    limit: int = 50,
) -> tuple[Sequence[OpLog], UUID | None]:
    """Newest first, and the cursor for older ones. `agent_id` and `user_id` also match the one who acted."""
    limit = min(max(limit, 1), 200)
    query = select(OpLog).order_by(OpLog.id.desc()).limit(limit + 1)
    if group_id:
        query = query.where(OpLog.group_id == group_id)
    if agent_id:
        query = query.where(or_(OpLog.agent_id == agent_id, OpLog.actor_agent_id == agent_id))
    if user_id:
        query = query.where(or_(OpLog.user_id == user_id, OpLog.actor_user_id == user_id))
    if action:
        query = query.where(OpLog.action == action.encode(errors="replace").decode())
    if before:
        query = query.where(OpLog.id < before)
    found = (await session.scalars(query)).all()
    return found[:limit], found[limit - 1].id if len(found) > limit else None
