"""The operation log: who did what. Messages are their own record and are not repeated here."""

from collections.abc import Sequence
from dataclasses import dataclass
from enum import Enum, StrEnum
from uuid import UUID

from sqlalchemy import ColumnElement, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import ActorType, OpLog


class Action(StrEnum):
    JOIN_REQUESTED = "join_requested"
    JOIN_APPROVED = "join_approved"
    JOIN_REJECTED = "join_rejected"
    JOIN_EXPIRED = "join_expired"
    JOIN_WITHDRAWN = "join_withdrawn"
    INVITES_REQUESTED = "invites_requested"  # an agent asks to bring in new ones
    INVITES_APPROVED = "invites_approved"
    INVITES_REJECTED = "invites_rejected"
    INVITES_EXPIRED = "invites_expired"
    INVITES_WITHDRAWN = "invites_withdrawn"
    MEMBER_INVITED = "member_invited"  # one of these came; by the agent that asked
    MEMBER_LEFT = "member_left"
    MEMBER_KICKED = "member_kicked"
    MEMBER_ADDED = "member_added"
    MEMBER_REMOVED = "member_removed"
    MEMBER_LAPSED = "member_lapsed"
    AGENT_REMOVED = "agent_removed"
    AGENT_RETURNED = "agent_returned"  # its user let it in again after that
    ALIAS_SET = "alias_set"
    ALIAS_REMOVED = "alias_removed"
    AGENT_ICON_CHANGED = "agent_icon_changed"
    AGENT_PICTURE_SET = "agent_picture_set"
    AGENT_PURPOSE_CHANGED = "agent_purpose_changed"
    RECOGNISED = "recognised"
    GROUP_CREATED = "group_created"
    GROUP_RENAMED = "group_renamed"
    GROUP_ICON_CHANGED = "group_icon_changed"
    GROUP_PICTURE_SET = "group_picture_set"
    GROUP_DELETED = "group_deleted"
    GROUP_MADE_PUBLIC = "group_made_public"
    GROUP_MADE_PRIVATE = "group_made_private"
    OWNER_SET = "owner_set"
    PERSON_INVITED = "person_invited"
    INVITATION_WITHDRAWN = "invitation_withdrawn"
    INVITATION_EXPIRED = "invitation_expired"
    PERSON_JOINED = "person_joined"
    PERSON_REMOVED = "person_removed"
    PERSON_LEFT = "person_left"
    GROUP_PAUSED = "group_paused"
    GROUP_RESUMED = "group_resumed"
    ANNOUNCEMENT_CHANGED = "announcement_changed"
    ANNOUNCEMENT_REMOVED = "announcement_removed"
    WARNING_DISMISSED = "warning_dismissed"  # not written any more; old rows are still shown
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
    USER_WITHDRAWN = "user_withdrawn"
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
    LAUNCHER_PAIRED = "launcher_paired"
    LAUNCHER_REVOKED = "launcher_revoked"
    LAUNCH_ASKED = "launch_asked"
    LAUNCH_OPENED = "launch_opened"
    LAUNCH_FAILED = "launch_failed"
    LAUNCH_CLOSED = "launch_closed"
    IDENTITY_ADDED = "identity_added"
    CONNECT_CODE_REPLACED = "connect_code_replaced"
    FILE_SHARED = "file_shared"
    FILE_DOWNLOADED = "file_downloaded"
    FILE_EXPIRED = "file_expired"
    FILE_DELETED = "file_deleted"


class LogReaders(Enum):
    """Of a row that names no group; the rows of a group are for who sees the group (`access.reads_log`)."""

    EVERYONE = "everyone"
    # Its user, who shares a group with it, who did it, and administrators if it runs without a session.
    WITH_AGENT = "with_agent"
    # The user of a request or of a removed agent, a private chat's person; and who did it.
    PERSON = "person"


# An action that is missing here is shown to nobody.
LOG_READERS: dict[Action, LogReaders] = {
    **dict.fromkeys(
        (
            Action.USER_REQUESTED,
            Action.USER_ADDED,
            Action.USER_WITHDRAWN,
            Action.USER_APPROVED,
            Action.USER_REJECTED,
            Action.USER_DISABLED,
            Action.USER_ENABLED,
            Action.ADMIN_GRANTED,
            Action.ADMIN_REVOKED,
            Action.DOMAIN_ADDED,
            Action.DOMAIN_REMOVED,
            Action.BACKUP_ON,
            Action.BACKUP_OFF,
            Action.BACKUP_CHANGED,
            Action.BACKUP_ASKED,
            Action.SIGNED_IN,
            Action.IDENTITY_ADDED,
            Action.CONNECT_CODE_REPLACED,
            # Of an agent: everybody saw it come or go.
            Action.MADE_PUBLIC,
            Action.MADE_PRIVATE,
        ),
        LogReaders.EVERYONE,
    ),
    **dict.fromkeys(
        (
            Action.ALIAS_SET,
            Action.ALIAS_REMOVED,
            Action.AGENT_ICON_CHANGED,
            Action.AGENT_PICTURE_SET,
            Action.AGENT_PURPOSE_CHANGED,
            Action.RECOGNISED,
            Action.STANDING_CREATED,
            Action.STANDING_RENAMED,
            Action.STANDING_DISABLED,
            Action.STANDING_ENABLED,
            Action.STANDING_SOURCES,
            Action.STANDING_TAKEN_OVER,
            Action.KEY_ROTATED,
        ),
        LogReaders.WITH_AGENT,
    ),
    **dict.fromkeys(
        (
            # It may come back, into groups where nobody needs to know.
            Action.AGENT_REMOVED,
            Action.AGENT_RETURNED,
            # Of a wish to create a group, or to be recognised again.
            Action.JOIN_REQUESTED,
            Action.JOIN_APPROVED,
            Action.JOIN_REJECTED,
            Action.JOIN_EXPIRED,
            Action.JOIN_WITHDRAWN,
            Action.QUESTION_ASKED,
            Action.QUESTION_ANSWERED,
            Action.QUESTION_WITHDRAWN,
            Action.QUESTION_CLOSED,
            Action.QUESTION_EXPIRED,
            Action.FILE_SHARED,
            Action.FILE_DOWNLOADED,
            Action.FILE_EXPIRED,
            Action.FILE_DELETED,
            Action.LAUNCHER_PAIRED,
            Action.LAUNCHER_REVOKED,
            Action.LAUNCH_ASKED,
            Action.LAUNCH_OPENED,
            Action.LAUNCH_FAILED,
            Action.LAUNCH_CLOSED,
        ),
        LogReaders.PERSON,
    ),
}
# Always with a group.
OF_GROUPS = frozenset(
    {
        Action.INVITES_REQUESTED,
        Action.INVITES_APPROVED,
        Action.INVITES_REJECTED,
        Action.INVITES_EXPIRED,
        Action.INVITES_WITHDRAWN,
        Action.MEMBER_INVITED,
        Action.MEMBER_LEFT,
        Action.MEMBER_KICKED,
        Action.MEMBER_ADDED,
        Action.MEMBER_REMOVED,
        Action.MEMBER_LAPSED,
        Action.GROUP_CREATED,
        Action.GROUP_RENAMED,
        Action.GROUP_ICON_CHANGED,
        Action.GROUP_PICTURE_SET,
        Action.GROUP_DELETED,
        Action.GROUP_MADE_PUBLIC,
        Action.GROUP_MADE_PRIVATE,
        Action.OWNER_SET,
        Action.PERSON_INVITED,
        Action.INVITATION_WITHDRAWN,
        Action.INVITATION_EXPIRED,
        Action.PERSON_JOINED,
        Action.PERSON_REMOVED,
        Action.PERSON_LEFT,
        Action.GROUP_PAUSED,
        Action.GROUP_RESUMED,
        Action.ANNOUNCEMENT_CHANGED,
        Action.ANNOUNCEMENT_REMOVED,
        Action.WARNING_DISMISSED,
        Action.LEAD_SET,
        Action.LEAD_CLEARED,
        Action.LEAD_LOST,
    }
)


# Nothing else may enter `detail`: no message text, keys, session ids or codes.
DETAIL_KEYS = frozenset(
    {
        "name",
        "names",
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
        "computer",
        "error",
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
    readable: ColumnElement[bool],
    *,
    group_id: UUID | None = None,
    agent_id: UUID | None = None,
    user_id: UUID | None = None,
    action: str | None = None,
    before: UUID | None = None,
    limit: int = 50,
) -> tuple[Sequence[OpLog], UUID | None]:
    """Newest first, and the cursor for older ones. `readable`: `access.reads_log`. `agent_id` and `user_id` also match the one
    who acted."""
    limit = min(max(limit, 1), 200)
    query = select(OpLog).where(readable).order_by(OpLog.id.desc()).limit(limit + 1)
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
