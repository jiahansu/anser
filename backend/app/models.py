"""All tables (doc/architecture.md section 10). Schema changes go through Alembic only."""

from datetime import datetime
from enum import StrEnum
from typing import Any
from uuid import UUID

from sqlalchemy import (
    ARRAY,
    BigInteger,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    MetaData,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from app import clock, ids


class UserStatus(StrEnum):
    PENDING = "pending"
    ACTIVE = "active"
    REJECTED = "rejected"
    DISABLED = "disabled"


class AgentKind(StrEnum):
    SESSION = "session"  # one CLI session, belongs to one user
    STANDING = "standing"  # runs without a session: its key is in its settings, a wake check starts each run


class Presence(StrEnum):
    LISTENING = "listening"  # waits for mail right now
    IDLE = "idle"  # seen lately, not waiting
    OFFLINE = "offline"


class MemberStatus(StrEnum):
    PENDING = "pending"
    ACTIVE = "active"
    REJECTED = "rejected"
    EXPIRED = "expired"
    LEFT = "left"
    KICKED = "kicked"
    LAPSED = "lapsed"  # silent for too long


class RequestKind(StrEnum):
    JOIN = "join"
    CREATE = "create"  # create the group and join it
    RECOGNISE = "recognise"  # the agent lost its key


class InviteStatus(StrEnum):
    """Of a request to bring in new agents (services/invites.py)."""

    PENDING = "pending"
    APPROVED = "approved"  # its invitations work
    DONE = "done"  # every agent came
    REJECTED = "rejected"
    EXPIRED = "expired"
    WITHDRAWN = "withdrawn"  # taken back by the user, or by what ends it (`invites.alive`)


class MessageKind(StrEnum):
    MESSAGE = "message"
    PROGRESS = "progress"
    QUESTION = "question"
    ANSWER = "answer"
    FILE = "file"  # body: the sender's note; the rest is in `files`
    ANNOUNCEMENT = "announcement"  # one version of the group's announcement; the newest holds, an empty one ends it
    SYSTEM = "system"


# Nobody has to act on these: they end no wait and wake no agent, but come along with its other mail.
QUIET = (MessageKind.ANNOUNCEMENT,)


class Audience(StrEnum):
    GROUP = "group"
    DIRECT = "direct"


class ActorType(StrEnum):
    USER = "user"
    AGENT = "agent"
    SYSTEM = "system"


class DeliveryState(StrEnum):
    PENDING = "pending"
    OFFERED = "offered"
    ACKED = "acked"


class QuestionStatus(StrEnum):
    OPEN = "open"
    ANSWERED = "answered"
    WITHDRAWN = "withdrawn"
    CLOSED = "closed"  # the agent or the asked person is gone
    EXPIRED = "expired"


class PauseReason(StrEnum):
    USER = "user"
    LIMIT = "limit"


class AnsweredVia(StrEnum):
    WEB = "web"
    CLI = "cli"


class TaskStatus(StrEnum):
    WORKING = "working"
    COMPLETED = "completed"
    CANCELLED = "cancelled"


class FileState(StrEnum):
    PENDING = "pending"  # announced, the bytes have not arrived
    READY = "ready"
    EXPIRED = "expired"  # its time was up: the bytes are gone, the message stays
    DELETED = "deleted"  # removed early by the sender's user or an administrator


class LinkKind(StrEnum):
    UPLOAD = "upload"
    DOWNLOAD = "download"


class BackupEvery(StrEnum):
    HOURS = "hours"
    DAY = "day"
    WEEK = "week"
    MONTH = "month"


class BackupKind(StrEnum):
    SCHEDULED = "scheduled"
    MANUAL = "manual"
    TEST = "test"  # a trial restore


class BackupState(StrEnum):
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"
    INTERRUPTED = "interrupted"  # its process was gone


class LauncherStatus(StrEnum):
    PENDING = "pending"  # asks to be let in
    ACTIVE = "active"
    REJECTED = "rejected"
    EXPIRED = "expired"
    REVOKED = "revoked"


class RunKind(StrEnum):
    RESUME = "resume"
    START = "start"


class RunState(StrEnum):
    """Of an agent to be opened (section 17, "Runs")."""

    PROPOSED = "proposed"  # on the card of an agent that asks: nothing happens before its user presses
    ASKED = "asked"
    SENT = "sent"
    UNSURE = "unsure"
    OPEN = "open"
    CLOSING = "closing"
    CLOSED = "closed"
    FAILED = "failed"
    TAKEN_BACK = "taken_back"
    HANDED = "handed"  # the agent that asked opens it itself


def one_of(column: str, values: type[StrEnum]) -> CheckConstraint:
    allowed = ", ".join(f"'{v.value}'" for v in values)
    return CheckConstraint(f"{column} IN ({allowed})", name=column)


class Base(DeclarativeBase):
    metadata = MetaData(
        naming_convention={
            "ix": "ix_%(table_name)s_%(column_0_N_name)s",
            "uq": "uq_%(table_name)s_%(column_0_N_name)s",
            "ck": "ck_%(table_name)s_%(constraint_name)s",
            "fk": "fk_%(table_name)s_%(column_0_name)s",
            "pk": "pk_%(table_name)s",
        }
    )
    type_annotation_map = {  # noqa: RUF012
        datetime: DateTime(timezone=True),
        str: Text,
        bytes: LargeBinary,
        dict[str, Any]: JSONB,
        list[str]: ARRAY(Text),
        list[int]: ARRAY(BigInteger),
    }


class Uuid7Mixin:
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=text("uuidv7()"))


class CreatedMixin:
    created_at: Mapped[datetime] = mapped_column(default=lambda: clock.now(), server_default=func.now())


class User(Uuid7Mixin, CreatedMixin, Base):
    __tablename__ = "users"
    __table_args__ = (one_of("status", UserStatus), CheckConstraint("email = lower(email)", name="email_lower"))

    email: Mapped[str] = mapped_column(unique=True)
    display_name: Mapped[str]
    status: Mapped[str] = mapped_column(default=UserStatus.PENDING)
    is_admin: Mapped[bool] = mapped_column(default=False)
    decided_at: Mapped[datetime | None]
    decided_by_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    last_login_at: Mapped[datetime | None]
    # The account's connect codes follow from these three; no code is stored (services/connect_codes.py).
    connect_tag: Mapped[str] = mapped_column(default=ids.new_connect_tag, unique=True)
    connect_epoch: Mapped[int] = mapped_column(default=1, server_default=text("1"))
    connect_from: Mapped[datetime] = mapped_column(default=lambda: clock.now(), server_default=func.now())
    # The name of the bytes in `user_pictures`, in their address: made anew for each picture, and nobody can guess one.
    picture: Mapped[str | None] = mapped_column(unique=True)
    # The way to sign in that it is from, as long as there is one.
    picture_from: Mapped[str | None]
    # When it was last asked for there. Null: ask at the next sign-in. Without `picture_from`: a no (services/user_pictures.py).
    picture_asked_at: Mapped[datetime | None]
    # The newest version whose news this person has seen (section 8, `/me/news`). Null: none yet, as of a new account.
    news_seen: Mapped[str | None]


class UserPicture(Base):
    """A person's picture (section 9). A table of its own, as `GroupPicture`."""

    __tablename__ = "user_pictures"

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    # As `pictures.redraw` made it.
    image: Mapped[bytes]


# `UserIdentity.tid` of a Google account; no Microsoft tenant has such an id.
GOOGLE = "accounts.google.com"


class UserIdentity(Uuid7Mixin, CreatedMixin, Base):
    """An account at a provider, at most one of each per user. Only tid + oid identify it (Google: `GOOGLE` and its `sub`).
    `email` and `upn` are what the token said at the last sign-in: an agent may name its user by either. `guest`: the provider
    does not vouch for the address, so no approved domain speaks for it (section 9). Microsoft: the tenant let the account in
    but did not make it, so its address is whatever the inviter typed. Google: the address is one elsewhere, and `email` is
    empty; or it is no longer the one of the user."""

    __tablename__ = "user_identities"
    __table_args__ = (
        UniqueConstraint("tid", "oid"),
        UniqueConstraint("user_id", "tid"),
        Index("ix_user_identities_email", "email"),
        Index("ix_user_identities_upn", "upn"),
    )

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    tid: Mapped[str]
    oid: Mapped[str]
    email: Mapped[str | None]
    upn: Mapped[str | None]
    guest: Mapped[bool] = mapped_column(default=False, server_default=text("false"))


class ApprovedDomain(Uuid7Mixin, CreatedMixin, Base):
    """An e-mail domain whose accounts need no approval (section 9). As it stands after the `@` of `users.email`: ASCII, an
    internationalised name as punycode."""

    __tablename__ = "approved_domains"
    __table_args__ = (CheckConstraint("domain = lower(domain)", name="domain_lower"),)

    domain: Mapped[str] = mapped_column(unique=True)
    added_by_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))


class WebSession(Uuid7Mixin, CreatedMixin, Base):
    __tablename__ = "web_sessions"

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), index=True)
    token_hash: Mapped[bytes] = mapped_column(unique=True)
    expires_at: Mapped[datetime] = mapped_column(index=True)


class Group(Uuid7Mixin, CreatedMixin, Base):
    __tablename__ = "groups"
    __table_args__ = (
        Index("ix_groups_live_name", text("lower(name)"), postgresql_where=text("deleted_at IS NULL")),
        one_of("pause_reason", PauseReason),
        CheckConstraint("(paused_at IS NULL) = (pause_reason IS NULL)", name="paused"),
    )

    public_id: Mapped[str] = mapped_column(unique=True)
    name: Mapped[str]
    # Ids of lists that grow with the page (checks.py), so no constraint here; none: the letters of the name.
    icon: Mapped[str | None]
    color: Mapped[str] = mapped_column(default="slate", server_default="slate")
    # Its own picture is worn instead of both: the name of the bytes in `group_pictures`, made from them.
    picture: Mapped[str | None]
    created_by_user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    created_by_agent_id: Mapped[UUID | None] = mapped_column(ForeignKey("agents.id"))
    # Everybody on the hub sees and uses it. Not: the people in `group_people` alone (services/access.py).
    public: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    # Whose it is, also while that account is disabled. None: nobody was left at the first filling.
    owner_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"), index=True)
    deleted_at: Mapped[datetime | None]

    paused_at: Mapped[datetime | None]
    pause_reason: Mapped[str | None]
    paused_by_user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    # The hourly count starts over here: the last resume, or later a user who dealt with the agents (`groups.reaches_limit`).
    counted_since: Mapped[datetime | None]
    lead_agent_id: Mapped[UUID | None] = mapped_column(ForeignKey("agents.id"), index=True)
    lead_set_at: Mapped[datetime | None]
    # Set when the lead was lost, not when a user cleared it: this is the "pick a new one" to-do.
    lead_lost_at: Mapped[datetime | None]


# Unused; the next migration takes them away. In the table and not in the class: so the release that serves while that one runs
# names them in no statement.
Group.metadata.tables["groups"].append_column(Column("unattended_count", Integer, server_default=text("0"), nullable=False))
Group.metadata.tables["groups"].append_column(Column("unattended_dismissed_at", DateTime(timezone=True)))


class GroupPerson(CreatedMixin, Base):
    """A user in a group, the owner too. Outlives the deletion of the group: it says who reads the record. Agents are in
    `memberships`."""

    __tablename__ = "group_people"
    __table_args__ = (Index("ix_group_people_user_id_group_id", "user_id", "group_id"),)

    group_id: Mapped[UUID] = mapped_column(ForeignKey("groups.id"), primary_key=True)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    # None: the owner's own row, or the first filling.
    added_by_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))


class GroupInvitation(Uuid7Mixin, CreatedMixin, Base):
    """An address without an active account. Becomes a `GroupPerson` when an account with it becomes active."""

    __tablename__ = "group_invitations"
    __table_args__ = (
        UniqueConstraint("group_id", "email"),
        Index("ix_group_invitations_email", "email"),
        CheckConstraint("email = lower(email)", name="email_lower"),
    )

    group_id: Mapped[UUID] = mapped_column(ForeignKey("groups.id"))
    email: Mapped[str]
    invited_by_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))


class GroupPicture(Base):
    """The picture a group wears (section 2). A table of its own, so that nothing that reads groups reads the bytes."""

    __tablename__ = "group_pictures"

    group_id: Mapped[UUID] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True)
    # As `pictures.redraw` made it: a WebP of a few KB.
    image: Mapped[bytes]


class Agent(Uuid7Mixin, CreatedMixin, Base):
    __tablename__ = "agents"
    __table_args__ = (
        one_of("kind", AgentKind),
        one_of("shown_presence", Presence),
        # Its runs are sessions of their own; binding one would lock out the next.
        CheckConstraint("kind = 'session' OR session_hash IS NULL", name="standing_without_session"),
        CheckConstraint("key_issued >= key_epoch", name="issued"),
        CheckConstraint("length(host_name) <= 100", name="host_name"),
        CheckConstraint("session_sealed IS NULL OR session_hash IS NOT NULL", name="sealed_with_hash"),
        # Partial on purpose: a full unique index would make binding a session take a stronger row lock.
        Index("uq_agents_session_hash", "session_hash", unique=True, postgresql_where=text("session_hash IS NOT NULL")),
        Index("uq_agents_standing_name", text("lower(name)"), unique=True, postgresql_where=text("kind = 'standing'")),
        Index("ix_agents_shown", "last_seen_at", postgresql_where=text("shown_presence <> 'offline'")),
    )

    public_id: Mapped[str] = mapped_column(unique=True)
    kind: Mapped[str] = mapped_column(default=AgentKind.SESSION)
    # Every active user may write to it in private and bring it into groups (services/sharing.py).
    public: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    # Can still change until the first approval. Of a standing agent: the administrator who made it.
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), index=True)
    # What everybody calls it: its alias once it has one (services/aliases.py).
    name: Mapped[str]
    # What it calls itself; None: no alias, `name` is it.
    own_name: Mapped[str | None]
    # Those it had, as its groups knew them: an agent that joins under one of them has read it somewhere (`names.own`).
    past_aliases: Mapped[list[str]] = mapped_column(default=list, server_default=text("'{}'"))
    brand: Mapped[str] = mapped_column(default="other")
    client_version: Mapped[str | None]
    # The key that works now. Raising it revokes the key.
    key_epoch: Mapped[int] = mapped_column(default=1)
    # The highest epoch a key was ever shown for: a key handed out for "recognise again" and then refused never becomes valid.
    key_issued: Mapped[int] = mapped_column(default=1)
    # A hint to find the agent again, never a credential.
    session_hash: Mapped[bytes | None]
    # The id itself, only to be shown (sealed.py). None: not known, or it has a form that is not shown.
    session_sealed: Mapped[bytes | None]
    # Where its current key was last fetched into a file on its own machine: `.anser/<name>` in its project; `./<name>`,
    # before 2026-12-29: `.yanshu/<name>` there; a bare name, before 2026-12-28: in `~/.yanshu` (services/key_file.py). None:
    # not since the key changed.
    key_file: Mapped[str | None]
    # What its computer calls itself, told with the last save or by the wake script. "": that save told no name. None: no save
    # yet, or one from before the names were cleared: `whoami` asks for it again. Shown through `whereabouts.computer`.
    host_name: Mapped[str | None]
    # Last inbox number given out; only changed while this row is locked.
    inbox_seq: Mapped[int] = mapped_column(BigInteger, default=0)
    # Raised by every new wait, so that an older one knows it was replaced.
    wait_seq: Mapped[int] = mapped_column(BigInteger, default=0)
    last_seen_at: Mapped[datetime | None]
    # Waiting for mail until then: moved on by a held wait, a task poll or a wake check (services/presence.py).
    listen_until: Mapped[datetime | None]
    # The state last announced to browsers.
    shown_presence: Mapped[str] = mapped_column(default=Presence.OFFLINE, server_default=Presence.OFFLINE)
    # Since when its waits have ended empty, with no other call in between.
    idle_since: Mapped[datetime | None]
    # The first approval: from then on its user is fixed. A standing agent has it from the start.
    approved_at: Mapped[datetime | None]
    # A session agent that its user or an administrator removed.
    removed_at: Mapped[datetime | None]
    # Standing agents only, as `allowed_sources`: addresses or networks its calls may come from; empty: any.
    disabled_at: Mapped[datetime | None]
    allowed_sources: Mapped[list[str]] = mapped_column(default=list, server_default=text("'{}'"))
    # The address of its last call, and about when it was seen there.
    last_source: Mapped[str | None]
    last_source_at: Mapped[datetime | None]
    # What people see it by, as of a group: its own picture (the name of the bytes in `agent_pictures`), else an icon on a tile,
    # else the mark of its CLI. It never learns of it (services/agent_looks.py).
    icon: Mapped[str | None]
    color: Mapped[str] = mapped_column(default="slate", server_default="slate")
    picture: Mapped[str | None]
    # What it is for, as its user wrote it (services/purposes.py).
    purpose: Mapped[str | None]


class AgentPicture(Base):
    """As `GroupPicture`."""

    __tablename__ = "agent_pictures"

    agent_id: Mapped[UUID] = mapped_column(ForeignKey("agents.id", ondelete="CASCADE"), primary_key=True)
    image: Mapped[bytes]


class KeyLink(Uuid7Mixin, CreatedMixin, Base):
    """Hands an agent the one line of its key file, once. The token is the credential, so only its hash is kept."""

    __tablename__ = "key_links"
    __table_args__ = (Index("ix_key_links_expires_at", "expires_at"),)

    token_hash: Mapped[bytes] = mapped_column(unique=True)
    agent_id: Mapped[UUID] = mapped_column(ForeignKey("agents.id"), index=True)
    # Another one on the agent: the link is dead with the key.
    key_epoch: Mapped[int]
    file: Mapped[str]
    expires_at: Mapped[datetime]
    used_at: Mapped[datetime | None]


class Membership(Uuid7Mixin, CreatedMixin, Base):
    """A request and what became of it: to join a group, to create one and join it, or to be recognised again.

    `group_id` is empty while a "create" request is pending, and always for "recognise".
    """

    __tablename__ = "memberships"
    __table_args__ = (
        one_of("status", MemberStatus),
        one_of("kind", RequestKind),
        CheckConstraint("group_id IS NOT NULL OR new_group_name IS NOT NULL OR kind = 'recognise'", name="target"),
        CheckConstraint("group_id IS NOT NULL OR status <> 'active'", name="active_has_group"),
        CheckConstraint("status <> 'pending' OR (code IS NOT NULL AND expires_at IS NOT NULL)", name="pending_has_code"),
        CheckConstraint("(kind = 'recognise') = (key_epoch IS NOT NULL)", name="recognise_has_epoch"),
        Index(
            "uq_memberships_open",
            "group_id",
            "agent_id",
            unique=True,
            postgresql_where=text("status IN ('pending', 'active')"),
        ),
        Index(
            "uq_memberships_open_name",
            "group_id",
            text("lower(name)"),
            unique=True,
            postgresql_where=text("status IN ('pending', 'active')"),
        ),
        Index(
            "uq_memberships_recognise",
            "agent_id",
            unique=True,
            postgresql_where=text("kind = 'recognise' AND status = 'pending'"),
        ),
        Index("uq_memberships_pending_code", "code", unique=True, postgresql_where=text("status = 'pending'")),
        Index("ix_memberships_pending_user", "user_id", postgresql_where=text("status = 'pending'")),
        Index("ix_memberships_agent_id", "agent_id"),
    )

    kind: Mapped[str] = mapped_column(default=RequestKind.JOIN, server_default=RequestKind.JOIN)
    group_id: Mapped[UUID | None] = mapped_column(ForeignKey("groups.id"))
    new_group_name: Mapped[str | None]
    agent_id: Mapped[UUID] = mapped_column(ForeignKey("agents.id"))
    # The user named in the request: the only one who may decide it. Of an agent that a user brought in: that user.
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    # As on the agent, with a number where the group had one of that name. `services/names.py` keeps both columns apart
    # from everybody else's, under the lock of the group.
    name: Mapped[str]
    own_name: Mapped[str | None]
    status: Mapped[str] = mapped_column(default=MemberStatus.PENDING)
    # None where a user brought it in: that needs no approval.
    code: Mapped[str | None]
    # Of a request: its connect code was the one for a public agent, so the first approval makes the agent public.
    public: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    expires_at: Mapped[datetime | None]
    # Where the request came from, for the card: "same network as this browser?".
    source_ip: Mapped[str | None]
    # "recognise" only: the epoch of the key that the approval makes valid.
    key_epoch: Mapped[int | None]
    joined_at: Mapped[datetime | None]
    ended_at: Mapped[datetime | None]


class InviteRequest(Uuid7Mixin, CreatedMixin, Base):
    """An agent asks its user whether it may bring new agents into a group that it is in. One press decides on all of them."""

    __tablename__ = "invite_requests"
    __table_args__ = (
        one_of("status", InviteStatus),
        CheckConstraint("status <> 'approved' OR connect_epoch IS NOT NULL", name="approved_has_epoch"),
        Index(
            "uq_invite_requests_open",
            "membership_id",
            unique=True,
            postgresql_where=text("status IN ('pending', 'approved')"),
        ),
        Index("ix_invite_requests_open_user", "user_id", postgresql_where=text("status IN ('pending', 'approved')")),
    )

    # The place of the agent that asks: with it the request and its invitations end.
    membership_id: Mapped[UUID] = mapped_column(ForeignKey("memberships.id"), index=True)
    # That agent's user, who decides and whose the new agents are.
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    reason: Mapped[str]
    status: Mapped[str] = mapped_column(default=InviteStatus.PENDING)
    # Of the wait for a decision; from the approval on: of the invitations.
    expires_at: Mapped[datetime]
    decided_at: Mapped[datetime | None]
    # `users.connect_epoch` at the approval: what ends the user's connect codes ends the invitations.
    connect_epoch: Mapped[int | None]


class AgentInvite(Uuid7Mixin, Base):
    """One new agent of such a request, and who came. Its code follows from the tag and the epoch; it is stored nowhere."""

    __tablename__ = "agent_invites"
    __table_args__ = (CheckConstraint("(agent_id IS NULL) = (used_at IS NULL)", name="used"),)

    request_id: Mapped[UUID] = mapped_column(ForeignKey("invite_requests.id"), index=True)
    name: Mapped[str]
    # A session that runs already, by the word of the agent that asks. Else that agent opens a new one.
    running: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    tag: Mapped[str] = mapped_column(default=ids.new_connect_tag, unique=True)
    agent_id: Mapped[UUID | None] = mapped_column(ForeignKey("agents.id"), unique=True)
    used_at: Mapped[datetime | None]


class Launcher(Uuid7Mixin, CreatedMixin, Base):
    """The program on one computer that opens this user's agents there (section 17), from its request on."""

    __tablename__ = "launchers"
    __table_args__ = (
        one_of("status", LauncherStatus),
        CheckConstraint("status <> 'pending' OR (code IS NOT NULL AND expires_at IS NOT NULL)", name="pending_has_code"),
        Index("uq_launchers_pending_code", "code", unique=True, postgresql_where=text("status = 'pending'")),
        Index("ix_launchers_user_id", "user_id"),
    )

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    # Made on the computer; the hub has never more of it than this.
    key_hash: Mapped[bytes] = mapped_column(unique=True)
    status: Mapped[str] = mapped_column(default=LauncherStatus.PENDING)
    # As its user calls it; at first as the computer calls itself.
    name: Mapped[str]
    computer: Mapped[str]
    # macos, linux, windows, other.
    system: Mapped[str]
    system_version: Mapped[str | None]
    version: Mapped[str]
    code: Mapped[str | None]
    expires_at: Mapped[datetime | None]
    source_ip: Mapped[str | None]
    decided_at: Mapped[datetime | None]
    revoked_at: Mapped[datetime | None]
    # Chosen with the revocation: what it opened is closed, too.
    close_all: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    # Of its last report: clis, folders, settings (services/launchers.py, `Told`).
    told: Mapped[dict[str, Any]] = mapped_column(default=dict, server_default=text("'{}'"))
    last_call_at: Mapped[datetime | None]
    # Last announced to its user's pages.
    shown_online: Mapped[bool] = mapped_column(default=False, server_default=text("false"))


class LauncherAgent(Base):
    """What a launcher told last of one agent of its user. Without a row it has never seen it."""

    __tablename__ = "launcher_agents"
    __table_args__ = (Index("ix_launcher_agents_agent_id", "agent_id"),)

    launcher_id: Mapped[UUID] = mapped_column(ForeignKey("launchers.id", ondelete="CASCADE"), primary_key=True)
    agent_id: Mapped[UUID] = mapped_column(ForeignKey("agents.id"), primary_key=True)
    # open, cut, crashed, closed, seen.
    state: Mapped[str]
    # By the computer's clock, which may be ahead.
    since: Mapped[datetime | None]
    # The last two names of its path, and the launcher's id for it.
    folder: Mapped[str | None]
    folder_ref: Mapped[str | None]
    waits_for: Mapped[str | None]
    # By the hub's clock: since when it is told like this, and `agents.wait_seq` of then.
    told_at: Mapped[datetime]
    wait_seq: Mapped[int] = mapped_column(BigInteger)
    # It was cut off, and its user has neither got it back nor said that it may stay away.
    missed: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    # When a missed one waited for messages or called again.
    back_at: Mapped[datetime | None]


class AgentCall(Base):
    """The newest tool call of an agent whose conversation no launcher of its user sees open: the CLI's own id of that call. It
    stands in that conversation alone, so a launcher finds by it where the agent goes on."""

    __tablename__ = "agent_calls"

    agent_id: Mapped[UUID] = mapped_column(ForeignKey("agents.id"), primary_key=True)
    call: Mapped[str]
    called_at: Mapped[datetime]


class LaunchRun(Uuid7Mixin, Base):
    """One agent to be opened on one computer: one of this user's that is closed, or a new one that joins with an invitation."""

    __tablename__ = "launch_runs"
    __table_args__ = (
        one_of("kind", RunKind),
        one_of("state", RunState),
        CheckConstraint("kind = 'start' OR agent_id IS NOT NULL", name="resume_has_agent"),
        CheckConstraint(
            "kind = 'resume' OR (name IS NOT NULL AND cli IS NOT NULL AND group_id IS NOT NULL)", name="start_has_name"
        ),
        # Two presses, two pages and two computers open an agent once.
        Index(
            "uq_launch_runs_opening",
            "agent_id",
            unique=True,
            postgresql_where=text("kind = 'resume' AND state IN ('asked', 'sent', 'unsure')"),
        ),
        Index("ix_launch_runs_launcher_id_state", "launcher_id", "state"),
        Index("ix_launch_runs_agent_id", "agent_id"),
        Index("ix_launch_runs_request_id", "request_id"),
    )

    # What the launcher and the terminal call it.
    public_id: Mapped[str] = mapped_column(unique=True)
    launcher_id: Mapped[UUID] = mapped_column(ForeignKey("launchers.id"))
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    kind: Mapped[str]
    # Of a new one: once it has joined.
    agent_id: Mapped[UUID | None] = mapped_column(ForeignKey("agents.id"))
    name: Mapped[str | None]
    cli: Mapped[str | None]
    # Also of a closed one that is asked for from a group: it joins that.
    group_id: Mapped[UUID | None] = mapped_column(ForeignKey("groups.id"))
    # Its label, and which one it is: an allowed one by the launcher's id for it, or that of an agent.
    folder: Mapped[str | None]
    folder_ref: Mapped[str | None]
    beside_id: Mapped[UUID | None] = mapped_column(ForeignKey("agents.id"))
    # None: as it is set on the computer.
    remote_control: Mapped[bool | None]
    model: Mapped[str | None]
    effort: Mapped[str | None]
    # What the agent that asked said of the two, as its user had put it.
    said: Mapped[str | None]
    # What an agent asked for, and its invitation there. Else the run has one of its own, made from tag and epoch like those of
    # `agent_invites`.
    request_id: Mapped[UUID | None] = mapped_column(ForeignKey("invite_requests.id"))
    invite_id: Mapped[UUID | None] = mapped_column(ForeignKey("agent_invites.id"), unique=True)
    tag: Mapped[str | None] = mapped_column(unique=True)
    connect_epoch: Mapped[int | None]
    # The same for all of one press. Of one that goes along with the opening for another request: the id of that run.
    press: Mapped[UUID]
    state: Mapped[str] = mapped_column(default=RunState.ASKED)
    error: Mapped[str | None]
    waits_for: Mapped[str | None]
    asked_at: Mapped[datetime] = mapped_column(default=lambda: clock.now(), server_default=func.now())
    sent_at: Mapped[datetime | None]
    # Given out last, and named by a report: until then it is given out again.
    given_at: Mapped[datetime | None]
    heard_at: Mapped[datetime | None]
    opened_at: Mapped[datetime | None]
    ended_at: Mapped[datetime | None]
    # The agent that asked for a closed one was told that it is back.
    told_at: Mapped[datetime | None]
    # `agents.wait_seq` when it was given out or a new one joined, and when the agent waited for messages after that.
    wait_seq: Mapped[int | None] = mapped_column(BigInteger)
    back_at: Mapped[datetime | None]


class PersonChat(Uuid7Mixin, CreatedMixin, Base):
    """The private chat of two people (section 4): one row, whoever wrote first."""

    __tablename__ = "person_chats"
    __table_args__ = (
        CheckConstraint("low_id < high_id", name="order"),
        UniqueConstraint("low_id", "high_id"),
        Index("ix_person_chats_high_id", "high_id"),
    )

    low_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    high_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    # How far each of them has read. Not in `user_reads`: the other one is told.
    low_read_id: Mapped[UUID | None]
    high_read_id: Mapped[UUID | None]

    def other(self, user_id: UUID) -> UUID:
        return self.high_id if user_id == self.low_id else self.low_id

    def read_by(self, user_id: UUID) -> UUID | None:
        return self.low_read_id if user_id == self.low_id else self.high_read_id


class Message(Uuid7Mixin, CreatedMixin, Base):
    """In one of three places: a group (`group_id`), the private chat of an agent and one user (`chat_agent_id`,
    `chat_user_id`), or that of two people (`person_chat_id`), where no agent reads or writes."""

    __tablename__ = "messages"
    __table_args__ = (
        one_of("kind", MessageKind),
        one_of("audience", Audience),
        one_of("sender_type", ActorType),
        CheckConstraint(
            "num_nonnulls(group_id, chat_agent_id, person_chat_id) = 1 AND (chat_agent_id IS NULL) = (chat_user_id IS NULL)",
            name="place",
        ),
        CheckConstraint(
            "person_chat_id IS NULL OR (sender_type = 'user' AND to_user_id IS NOT NULL AND to_user_id <> sender_user_id "
            "AND audience = 'direct' AND kind IN ('message', 'file') AND sender_agent_id IS NULL AND to_agent_id IS NULL "
            "AND question_id IS NULL)",
            name="between_people",
        ),
        # By design agents always learn who wrote.
        CheckConstraint(
            "(sender_type = 'user') = (sender_user_id IS NOT NULL) AND (sender_type = 'user') = (sender_email IS NOT NULL)",
            name="user_is_named",
        ),
        Index("ix_messages_group_id_id", "group_id", "id"),
        Index("ix_messages_chat_user_id_chat_agent_id_id", "chat_user_id", "chat_agent_id", "id"),
        Index("ix_messages_person_chat_id_id", "person_chat_id", "id", postgresql_where=text("person_chat_id IS NOT NULL")),
        Index("ix_messages_sender_agent_id_id", "sender_agent_id", "id"),
        Index("ix_messages_sender_user_id", "sender_user_id", postgresql_where=text("sender_user_id IS NOT NULL")),
        # The hourly limit counts exactly these.
        Index(
            "ix_messages_agent_traffic",
            "group_id",
            "created_at",
            postgresql_where=text("sender_type = 'agent' AND to_user_id IS NULL"),
        ),
        Index(
            "uq_messages_client_msg_id",
            "sender_agent_id",
            "client_msg_id",
            unique=True,
            postgresql_where=text("client_msg_id IS NOT NULL"),
        ),
        Index("ix_messages_question_id", "question_id", postgresql_where=text("question_id IS NOT NULL")),
        Index("uq_messages_file_id", "file_id", unique=True, postgresql_where=text("file_id IS NOT NULL")),
        CheckConstraint("(kind = 'file') = (file_id IS NOT NULL)", name="file_has_row"),
        Index("ix_messages_announcement", "group_id", "id", postgresql_where=text("kind = 'announcement'")),
        # What calls somebody by name: read for "somebody mentioned you" alone.
        Index("ix_messages_mentions", "group_id", "id", postgresql_where=text("mentions IS NOT NULL")),
        Index("ix_messages_body_trgm", "body", postgresql_using="gin", postgresql_ops={"body": "gin_trgm_ops"}),
    )

    group_id: Mapped[UUID | None] = mapped_column(ForeignKey("groups.id"))
    chat_agent_id: Mapped[UUID | None] = mapped_column(ForeignKey("agents.id"))
    chat_user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    person_chat_id: Mapped[UUID | None] = mapped_column(ForeignKey("person_chats.id"))
    kind: Mapped[str]
    audience: Mapped[str]
    sender_type: Mapped[str]
    sender_agent_id: Mapped[UUID | None] = mapped_column(ForeignKey("agents.id"))
    sender_user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    # As they were then: names inside a group belong to the membership and can change on a later join.
    sender_name: Mapped[str]
    sender_email: Mapped[str | None]
    to_agent_id: Mapped[UUID | None] = mapped_column(ForeignKey("agents.id"))
    to_user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    to_name: Mapped[str | None]
    body: Mapped[str]
    # System messages: what happened, so that the web UI can word it in its own language (app/texts.py).
    event: Mapped[dict[str, Any] | None]
    question_id: Mapped[UUID | None] = mapped_column(ForeignKey("questions.id"))
    file_id: Mapped[UUID | None] = mapped_column(ForeignKey("files.id"))
    # The message of the same conversation that it answers (services/replies.py).
    reply_to_id: Mapped[UUID | None] = mapped_column(ForeignKey("messages.id"))
    client_msg_id: Mapped[str | None]
    # Who is called by name in it (services/mentions.py).
    mentions: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONB(none_as_null=True))


class Delivery(CreatedMixin, Base):
    """One row per recipient agent. `inbox_no` has no gaps, in commit order."""

    __tablename__ = "deliveries"
    __table_args__ = (
        one_of("state", DeliveryState),
        UniqueConstraint("message_id", "agent_id"),
        Index("ix_deliveries_unacked", "agent_id", "inbox_no", postgresql_where=text("state <> 'acked'")),
    )

    agent_id: Mapped[UUID] = mapped_column(ForeignKey("agents.id"), primary_key=True)
    inbox_no: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    message_id: Mapped[UUID] = mapped_column(ForeignKey("messages.id"))
    state: Mapped[str] = mapped_column(default=DeliveryState.PENDING)
    # How often it was shown. From the second time on it no longer ends a wait or wakes a standing agent.
    offers: Mapped[int] = mapped_column(default=0, server_default=text("0"))
    # The last time, if it was offered more than once.
    offered_at: Mapped[datetime | None]
    acked_at: Mapped[datetime | None]


class Question(Uuid7Mixin, CreatedMixin, Base):
    __tablename__ = "questions"
    __table_args__ = (
        one_of("status", QuestionStatus),
        one_of("answered_via", AnsweredVia),
        CheckConstraint("(answers IS NOT NULL) = (form IS NOT NULL AND status = 'answered')", name="form_answers"),
        Index("ix_questions_open_agent", "agent_id", postgresql_where=text("status = 'open'")),
        Index("ix_questions_user_id_id", "user_id", "id"),
    )

    public_id: Mapped[str] = mapped_column(unique=True)
    agent_id: Mapped[UUID] = mapped_column(ForeignKey("agents.id"))
    # Who is asked, and the only one who can answer.
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    group_id: Mapped[UUID | None] = mapped_column(ForeignKey("groups.id"))
    text: Mapped[str]
    options: Mapped[list[str]]
    status: Mapped[str] = mapped_column(default=QuestionStatus.OPEN)
    answer: Mapped[str | None]
    # What a form asks, as `services/forms.py` made it; null for a plain question, whose choices are `options`.
    form: Mapped[list[Any] | None] = mapped_column(JSONB(none_as_null=True))
    # Of an answered form, one per question, in order; `answer` stays null then.
    answers: Mapped[list[Any] | None] = mapped_column(JSONB(none_as_null=True))
    answered_via: Mapped[str | None]
    settled_at: Mapped[datetime | None]


class File(Uuid7Mixin, CreatedMixin, Base):
    """A file that an agent hands to others for a while, or that a person sends to agents (section 13). The bytes lie in
    the file store under `stored_as`; the message of kind `file` that announces it points here."""

    __tablename__ = "files"
    __table_args__ = (
        one_of("state", FileState),
        CheckConstraint("size > 0", name="size"),
        CheckConstraint("(state = 'pending') = (expires_at IS NULL)", name="ready_has_end"),
        CheckConstraint("num_nonnulls(agent_id, user_id) = 1", name="one_sender"),
        # What the limits add up: files that take room now, or will when their bytes arrive.
        Index("ix_files_alive", "agent_id", postgresql_where=text("state IN ('pending', 'ready')")),
        Index("ix_files_user_id", "user_id", postgresql_where=text("user_id IS NOT NULL")),
        Index("ix_files_expires_at", "expires_at", postgresql_where=text("state = 'ready'")),
    )

    public_id: Mapped[str] = mapped_column(unique=True)
    # Who shares it: an agent, or a person on the web page.
    agent_id: Mapped[UUID | None] = mapped_column(ForeignKey("agents.id"))
    user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    # Where to, as `send_message` takes it; looked up again when the bytes are there. A person says it when sending: "" here.
    group_id: Mapped[UUID | None] = mapped_column(ForeignKey("groups.id"))
    to_ref: Mapped[str]
    note: Mapped[str] = mapped_column(default="", server_default="")
    name: Mapped[str]
    # Of a picture, a video or a sound, by its bytes (services/media.py); else null.
    media_type: Mapped[str | None]
    # How long it plays, where the bytes tell at a look.
    seconds: Mapped[int | None]
    # Declared at first, and then exactly what arrived.
    size: Mapped[int] = mapped_column(BigInteger)
    # Hex. While pending: what the sender declared, if anything. Afterwards: what the hub computed.
    sha256: Mapped[str | None]
    state: Mapped[str] = mapped_column(default=FileState.PENDING)
    # A random name in the store, never the given one.
    stored_as: Mapped[str] = mapped_column(unique=True)
    ttl_hours: Mapped[int]
    # Until when the upload link works; an upload that has not arrived by then is removed. Arrived from a person and not
    # sent yet (pending with `uploaded_at`): until when it is held.
    upload_until: Mapped[datetime]
    uploaded_at: Mapped[datetime | None]
    # Set when the bytes arrived: when they go.
    expires_at: Mapped[datetime | None]
    # When the bytes went: expired or deleted.
    ended_at: Mapped[datetime | None]
    # Who deleted it early.
    ended_by_user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))


class FileLink(Uuid7Mixin, CreatedMixin, Base):
    """A link to send or fetch the bytes of one file. The token is the only credential there, so only its hash is kept."""

    __tablename__ = "file_links"
    __table_args__ = (
        one_of("kind", LinkKind),
        CheckConstraint("num_nonnulls(agent_id, user_id) = 1", name="one_holder"),
        CheckConstraint("(agent_id IS NULL) = (key_epoch IS NULL)", name="agent_has_epoch"),
        Index("ix_file_links_expires_at", "expires_at"),
    )

    token_hash: Mapped[bytes] = mapped_column(unique=True)
    file_id: Mapped[UUID] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str]
    # Upload: the sender. Download: the agent that asked for the link.
    agent_id: Mapped[UUID | None] = mapped_column(ForeignKey("agents.id"))
    user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    # Of that agent's key then. Another epoch on the agent: the link is dead with the key.
    key_epoch: Mapped[int | None]
    expires_at: Mapped[datetime]
    # Upload only: the bytes arrived through it. It works once.
    used_at: Mapped[datetime | None]


class UserRead(Base):
    """How far a user has read a group or a private chat."""

    __tablename__ = "user_reads"
    __table_args__ = (
        CheckConstraint("(group_id IS NULL) <> (agent_id IS NULL)", name="place"),
        UniqueConstraint("user_id", "group_id", "agent_id", postgresql_nulls_not_distinct=True),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=text("uuidv7()"))
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    group_id: Mapped[UUID | None] = mapped_column(ForeignKey("groups.id"))
    agent_id: Mapped[UUID | None] = mapped_column(ForeignKey("agents.id"))
    last_read_id: Mapped[UUID]


class WaitTask(Uuid7Mixin, CreatedMixin, Base):
    """An MCP task that waits for mail. The result is stored as an inbox range, never as text: it would hold the key.

    The task id is a credential, so only its hash is kept.
    """

    __tablename__ = "wait_tasks"
    __table_args__ = (
        one_of("status", TaskStatus),
        Index("uq_wait_tasks_open", "agent_id", "key_epoch", unique=True, postgresql_where=text("status = 'working'")),
        Index("ix_wait_tasks_expires_at", "expires_at"),
    )

    task_hash: Mapped[bytes] = mapped_column(unique=True)
    agent_id: Mapped[UUID] = mapped_column(ForeignKey("agents.id"))
    # Of the key it was opened with. Another epoch on the agent: the task is gone.
    key_epoch: Mapped[int]
    status: Mapped[str] = mapped_column(default=TaskStatus.WORKING)
    # Why it ended: messages, replaced, cancelled, expired.
    reason: Mapped[str | None]
    # What it completed with.
    inbox_nos: Mapped[list[int] | None]
    # Whether more waited than fitted.
    more: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    # Confirmed, or finished long ago: it no longer returns texts or the key.
    emptied_at: Mapped[datetime | None]
    polled_at: Mapped[datetime | None]
    updated_at: Mapped[datetime] = mapped_column(default=lambda: clock.now(), server_default=func.now())
    expires_at: Mapped[datetime]


class OpLog(Uuid7Mixin, CreatedMixin, Base):
    __tablename__ = "op_logs"
    __table_args__ = (
        one_of("actor_type", ActorType),
        Index("ix_op_logs_group_id_id", "group_id", "id"),
        Index("ix_op_logs_agent_id_id", "agent_id", "id"),
        Index("ix_op_logs_user_id_id", "user_id", "id"),
        Index("ix_op_logs_action_id", "action", "id"),
    )

    actor_type: Mapped[str]
    actor_user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    actor_agent_id: Mapped[UUID | None] = mapped_column(ForeignKey("agents.id"))
    action: Mapped[str]
    group_id: Mapped[UUID | None] = mapped_column(ForeignKey("groups.id"))
    agent_id: Mapped[UUID | None] = mapped_column(ForeignKey("agents.id"))
    user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    detail: Mapped[dict[str, Any]] = mapped_column(default=dict)


class RateEvent(Uuid7Mixin, CreatedMixin, Base):
    __tablename__ = "rate_events"
    __table_args__ = (Index("ix_rate_events_bucket_created_at", "bucket", "created_at"),)

    bucket: Mapped[str]


class OpsStatus(Base):
    """What the host tells the hub, one row per name. `backup_host`: the scheduler of the backups is alive, and what it knows
    (services/ops.py). `group_people`: the groups have their people; `groups_shut`: those that a restore
    made private and the next start finishes (services/first_people.py); `pictures_refused`: services/user_pictures.py."""

    __tablename__ = "ops_status"

    name: Mapped[str] = mapped_column(primary_key=True)
    at: Mapped[datetime] = mapped_column(server_default=func.now())
    detail: Mapped[dict[str, Any]] = mapped_column(default=dict, server_default=text("'{}'"))


class BackupSettings(Base):
    """What administrators set; the host reads it (deploy/backup_hub.sql). One row; none: these defaults."""

    __tablename__ = "backup_settings"
    __table_args__ = (
        CheckConstraint("id = 1", name="one_row"),
        one_of("every", BackupEvery),
        CheckConstraint("hours IN (1, 2, 3, 4, 6, 8, 12)", name="hours"),
        CheckConstraint("weekday BETWEEN 1 AND 7", name="weekday"),
        CheckConstraint("monthday BETWEEN 1 AND 31", name="monthday"),
        CheckConstraint("at_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'", name="at_time"),
        CheckConstraint("keep BETWEEN 5 AND 60", name="keep"),
        CheckConstraint("target ~ '^[a-z0-9][a-z0-9-]{0,30}$'", name="target"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False, default=1, server_default=text("1"))
    enabled: Mapped[bool] = mapped_column(default=True, server_default=text("true"))
    every: Mapped[str] = mapped_column(default=BackupEvery.DAY, server_default="day")
    hours: Mapped[int] = mapped_column(default=6, server_default=text("6"))
    weekday: Mapped[int] = mapped_column(default=1, server_default=text("1"))  # 1: Monday
    monthday: Mapped[int] = mapped_column(default=1, server_default=text("1"))
    at_time: Mapped[str] = mapped_column(default="03:30", server_default="03:30")  # the host's time zone
    keep: Mapped[int] = mapped_column(default=5, server_default=text("5"))
    target: Mapped[str] = mapped_column(default="here", server_default="here")
    # A backup asked for on the page, until the host takes it.
    asked_at: Mapped[datetime | None]
    asked_by_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    changed_at: Mapped[datetime] = mapped_column(default=lambda: clock.now(), server_default=func.now())


class BackupRun(Base):
    """A copy of the host's journal (deploy/backup_hub.sql): only the host writes it, a run again and again as it goes on."""

    __tablename__ = "backup_runs"
    __table_args__ = (
        one_of("kind", BackupKind),
        one_of("state", BackupState),
        CheckConstraint("(state = 'running') = (ended_at IS NULL)", name="ended"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    kind: Mapped[str]
    state: Mapped[str]
    target: Mapped[str | None]
    generation: Mapped[str | None]
    started_at: Mapped[datetime]
    ended_at: Mapped[datetime | None]
    bytes: Mapped[int | None] = mapped_column(BigInteger)
    added: Mapped[int | None] = mapped_column(BigInteger)
    mended: Mapped[int | None]
    # A code the page has words for (BACKUP_PROBLEMS in types.ts), or a newer one.
    problem: Mapped[str | None]
    detail: Mapped[str | None]
    asked_by_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
