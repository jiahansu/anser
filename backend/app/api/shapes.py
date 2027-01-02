"""The JSON of section 8 and how it is made from what the services return.

Field for field what `frontend/src/api/types.ts` declares (tests/api/test_shapes.py reads that file): every field is
always there, "nothing" is null. `id` is the public id where there is one.

No answer depends on a language (section 15): what the hub itself says travels as a code or as data, and a text here is
what somebody typed, or the stored English one that agents got too.
"""

from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, texts
from app.errors import Code, DomainError
from app.models import (
    ActorType,
    Agent,
    AgentKind,
    ApprovedDomain,
    FileState,
    Group,
    InviteStatus,
    Launcher,
    LaunchRun,
    Message,
    MessageKind,
    OpLog,
    PersonChat,
    Presence,
    Question,
    QuestionStatus,
    RunState,
    User,
    UserStatus,
)
from app.services import (
    access,
    announcements,
    computers,
    directory,
    file_facts,
    group_people,
    history,
    invite_facts,
    launcher_words,
    launchers,
    leads,
    media,
    mentions,
    post,
    reads,
    user_pictures,
    whereabouts,
)
from app.services import users as accounts
from app.services.directory import AgentView, GroupView, MemberView
from app.services.history import MessageView
from app.services.invite_facts import InviteView
from app.services.joins import JoinView
from app.services.members import may_manage
from app.services.ops import Warning
from app.services.questions import QuestionView
from app.services.todo import Todo

# Characters of a message above the reply to it: the page shows two lines.
_QUOTED = 300
# Messages that no agent is meant to receive, or to act on, carry no receipt.
_NO_RECEIPT = (MessageKind.SYSTEM, MessageKind.QUESTION, MessageKind.ANNOUNCEMENT)
_WARNING_KINDS = {
    "backup_missing": "backup_old",
    "backup_old": "backup_old",
    "backup_off": "backup_off",
    "backup_untested": "backup_untested",
    "backup_same_disk": "backup_same_disk",
    "backup_gone": "backup_gone",
    "secret_expiring": "signin_secret",
    "secret_expired": "signin_secret",
}


class Listing[T](BaseModel):
    items: list[T]
    next: UUID | None = None


class GroupRef(BaseModel):
    id: str
    name: str


class PlaceRef(GroupRef):
    called: str


class Look(BaseModel):
    """What people see an agent by: its own picture, or an icon and the color of its tile. Null in its place: the mark of its
    CLI, also for who reads what it wrote and does not see it."""

    icon: str | None = None
    color: str | None = None
    picture: str | None = None


class AgentRef(BaseModel):
    id: str
    name: str
    brand: str
    look: Look | None


class UserRef(BaseModel):
    id: UUID
    name: str
    email: str
    picture: str | None


class NameableAgent(AgentRef):
    own_name: str | None
    owner: UserRef


class NameableGroup(GroupRef):
    icon: str | None
    color: str
    picture: str | None


class Nameable(BaseModel):
    """In a private chat. `everybody`: also whoever is in the list of people, but the two of the chat; `people` is then empty."""

    groups: list[NameableGroup]
    agents: list[NameableAgent]
    people: list[UserRef]
    everybody: bool


class UserOut(BaseModel):
    id: UUID
    email: str
    display_name: str
    status: str
    is_admin: bool
    created_at: datetime
    last_login_at: datetime | None
    ways: list[str]
    unconfirmed: bool
    withdrawable: bool
    picture: str | None


class MeOut(UserOut):
    admins: list[str] | None
    picture_from: str | None
    picture_ways: list[str]
    news_seen: str | None


class ApprovedDomainOut(BaseModel):
    id: UUID
    domain: str
    added_by: UserRef
    created_at: datetime


class DomainAdded(BaseModel):
    domain: ApprovedDomainOut
    approved: int


class Sender(BaseModel):
    type: str
    id: str | UUID | None = None
    name: str
    brand: str | None = None
    look: Look | None = None
    is_lead: bool = False
    public: bool = False
    email: str | None = None
    picture: str | None = None
    owner: UserRef | None = None


class Receipt(BaseModel):
    acked: int
    offered: int
    unconfirmed: int
    pending: int


class FormOption(BaseModel):
    label: str
    description: str | None


class FormQuestion(BaseModel):
    question: str | None
    template: str
    options: list[FormOption]
    optional: bool


class FormAnswer(BaseModel):
    picked: list[str]
    own_words: str | None


class QuestionOut(BaseModel):
    id: str
    agent: AgentRef
    to: UserRef
    group: GroupRef | None
    text: str
    options: list[str]
    status: str
    answer: str | None
    answered_via: str | None
    answered_at: datetime | None
    created_at: datetime
    can_answer: bool
    form: list[FormQuestion] | None
    answers: list[FormAnswer] | None


class UploadOut(BaseModel):
    id: str
    upload_url: str


class Playable(BaseModel):
    type: str
    seconds: int | None


class FileName(BaseModel):
    name: str


class FileOut(BaseModel):
    id: str
    name: str
    picture: str | None
    play: Playable | None
    size: int
    sha256: str
    state: str
    expires_at: datetime
    deleted_at: datetime | None
    deleted_by: UserRef | None
    can_delete: bool


class SystemEvent(BaseModel):
    """What a system message reports, for the page to word: `texts.for_page`."""

    type: str
    group: str | None
    agent: str | None
    old_name: str | None
    lead: str | None
    by: str | None
    reason: str | None
    limit: int | None
    days: int | None
    person: str | None
    inviter: str | None
    names: str | None
    by_picture: str | None
    person_picture: str | None


class Mention(BaseModel):
    """Called by name in the text, as they were called then: each `@name` of it in its order."""

    type: str
    id: str
    name: str


class QuotedOut(BaseModel):
    """Of the message that a reply answers. `text`: its beginning."""

    id: UUID
    kind: str
    sender: Sender
    mine: bool
    text: str
    question: QuestionOut | None
    file: FileName | None
    mentions: list[Mention]


class MessageOut(BaseModel):
    id: UUID
    group: GroupRef | None
    kind: str
    audience: str
    sender: Sender
    to: AgentRef | UserRef | None
    text: str
    event: SystemEvent | None
    created_at: datetime
    receipt: Receipt | None
    mine: bool
    question: QuestionOut | None
    file: FileOut | None
    reply_to: QuotedOut | None
    mentions: list[Mention]


class MessagePage(Listing[MessageOut]):
    later: UUID | None = None


class GroupOut(BaseModel):
    id: str
    name: str
    public: bool
    owner: UserRef | None  # `leads.owner_of`
    # As stored, also an id that this version does not know: the page draws the letters then.
    icon: str | None
    color: str
    # The address of its own picture, another one for every picture.
    picture: str | None
    paused: bool
    paused_at: datetime | None
    paused_by: UserRef | None
    pause_reason: str | None
    created_at: datetime
    member_count: int
    online_count: int
    lead: AgentRef | None
    lead_offline: bool
    last_message: MessageOut | None
    unread: int
    # The newest message that calls the reader by name and that they have not read.
    mentioned: MessageOut | None
    deleted: bool


class AgentOut(BaseModel):
    id: str
    name: str
    own_name: str | None
    purpose: str | None
    brand: str
    look: Look | None
    kind: str
    public: bool
    client_version: str | None
    owner: UserRef
    presence: str
    last_seen_at: datetime | None
    groups: list[PlaceRef]
    ended: bool
    removed: bool


class Connection(BaseModel):
    """Null: not known."""

    session_id: str | None
    session_linked: bool
    last_source: str | None


class AgentDetail(AgentOut):
    """`GET /agents/{aid}` alone: where it runs (section 2)."""

    host_name: str | None
    connection: Connection | None
    # It leads a group of the caller's: the two may write to each other in private.
    leads_for_you: bool
    # The agent that brought it into the hub, if the caller sees that one.
    invited_by: AgentRef | None


class OwnAgentOut(AgentOut):
    """In the to-do of its own user."""

    session_linked: bool  # as in `Connection`


class MemberOut(AgentOut):
    is_lead: bool
    # Another user than its own brought it in.
    brought_in: bool
    joined_at: datetime


class PersonOut(UserRef):
    is_owner: bool
    writable: bool
    since: datetime


class InvitationOut(BaseModel):
    id: UUID
    email: str
    created_at: datetime


class GroupDetail(GroupOut):
    members: list[MemberOut]
    owner_writable: bool  # as `writable` in `people`, which only the owner of a public group gets
    announcement: MessageOut | None  # of kind `announcement`; its id is the version
    # Of a public group: who would stay if it were made private now, for its owner alone.
    people: list[PersonOut] | None
    # For the owner of a public group: agents that would stay then though their user is none of `people`.
    guests: list[str] | None
    # For its owner alone.
    invited: list[InvitationOut] | None


class StandingOut(AgentOut):
    disabled: bool
    last_source: str | None
    last_source_at: datetime | None
    allowed_sources: list[str] | None


class NewKey(BaseModel):
    agent_key: str


class NewStanding(StandingOut):
    agent_key: str


class JoinOut(BaseModel):
    id: UUID
    kind: str
    codes: list[str]
    agent: AgentRef
    alias: str | None
    group: GroupRef | None
    new_group_name: str | None
    requested_at: datetime
    expires_at: datetime
    same_network: bool | None
    source: str | None
    approved_before: bool
    removed_before: bool
    duplicates: int
    public: bool


class LaunchRunOut(BaseModel):
    id: str
    state: str
    listening: bool
    error: str | None
    waits_for: str | None
    asked_at: datetime
    opened_at: datetime | None


class InvitedRunOut(LaunchRunOut):
    """`proposed` until its user decides; `handed`: the agent that asked opens it."""

    launcher_id: UUID
    folder: str | None
    cli: str | None
    model: str | None
    effort: str | None
    remote_control: bool | None
    # Of model and effort, where the computer knows no such.
    said: str | None


class InvitedOut(BaseModel):
    id: UUID
    name: str
    running: bool  # a session that is open already; else a new one that the agent opens
    agent_id: str | None  # once it came
    run: InvitedRunOut | None  # where a launcher could open it, or does


class ClosedOut(BaseModel):
    """An agent of its user that is to be opened again."""

    agent: AgentRef
    run: InvitedRunOut


class LineOut(BaseModel):
    line: str


class InviteOut(BaseModel):
    """An agent asks to bring in new ones, and what became of that."""

    id: UUID
    agent: AgentRef
    host_name: str | None
    group: GroupRef
    reason: str
    invited: list[InvitedOut]
    closed: list[ClosedOut]
    # Where a launcher opens some of them.
    computer: str | None
    status: str
    requested_at: datetime
    # Of the wait for a decision, then of the invitations.
    expires_at: datetime


class AdminWarning(BaseModel):
    kind: str
    at: datetime | None


class SystemOut(BaseModel):
    os: str
    version: str | None


class PairingOut(BaseModel):
    """A computer that asks to be let in."""

    id: UUID
    computer: str
    system: SystemOut
    codes: list[str]
    requested_at: datetime
    expires_at: datetime
    same_network: bool | None
    source: str | None


class LaunchedAgentOut(BaseModel):
    agent: AgentOut
    state: str
    since: datetime | None
    folder: str | None
    folder_id: str | None
    waits_for: str | None
    barred: str | None
    back: bool
    run: LaunchRunOut | None


class LaunchedNewOut(BaseModel):
    name: str
    cli: str
    group: GroupRef | None
    folder: str | None
    run: LaunchRunOut


class LauncherRef(BaseModel):
    id: UUID
    name: str


class LauncherOut(LauncherRef):
    computer: str
    system: SystemOut
    version: str
    online: bool
    last_seen_at: datetime | None
    created_at: datetime
    clis: list[launcher_words.Cli]
    folders: list[launcher_words.Folder]
    more_folders: bool
    settings: launcher_words.Settings
    agents: list[LaunchedAgentOut]
    coming: list[LaunchedNewOut]
    unknown: list[AgentRef]


class CutOffOut(BaseModel):
    launcher: LauncherRef
    since: datetime
    agents: list[LaunchedAgentOut]
    closed: list[LaunchedAgentOut]


class TodoOut(BaseModel):
    joins: list[JoinOut]
    invites: list[InviteOut]
    questions: list[QuestionOut]
    offline_agents: list[OwnAgentOut]
    others_offline_count: int
    lead_offline_groups: list[GroupOut]
    leaderless_groups: list[GroupOut]
    paused_groups: list[GroupOut]
    # Always empty. A page that was open before the update reads its length; goes with the columns of that name (models.py).
    unattended_groups: list[GroupOut] = []
    users: list[UserOut] | None
    warnings: list[AdminWarning] | None
    launchers: list[PairingOut]
    cut_off: list[CutOffOut]


class DirectChat(BaseModel):
    agent: AgentOut
    # The caller does not see the agent any more: the chat stays readable, and leads nowhere.
    hidden: bool
    last_message: MessageOut
    unread: int


class DirectPerson(BaseModel):
    person: UserRef
    # Nobody can write to them any more: the account is disabled.
    disabled: bool
    last_message: MessageOut
    unread: int


class ChatsOut(BaseModel):
    todo_count: int
    groups: list[GroupOut]
    directs: list[DirectChat]
    people: list[DirectPerson]


class PersonDetail(BaseModel):
    person: UserRef
    disabled: bool
    # The last message that they have read; null without one.
    read_up_to: UUID | None


class OpOut(BaseModel):
    id: UUID
    created_at: datetime
    actor: Sender
    action: str
    group: GroupRef | None
    agent: AgentRef | None
    user: UserRef | None
    detail: dict[str, Any]


# --- references ---


def group_ref(group: Group) -> GroupRef:
    return GroupRef(id=group.public_id, name=group.name)


def _sign(group: Group) -> str | None:
    return f"/api/groups/{group.public_id}/pictures/{group.picture}" if group.picture else None


def agent_ref(agent: Agent, look: Look | None, name: str | None = None) -> AgentRef:
    """`look`: from `looks`, or `_look` of an agent that the viewer sees. `name`: the one in the group, or when the message was
    sent."""
    return AgentRef(id=agent.public_id, name=name or agent.name, brand=agent.brand, look=look)


def _look(agent: Agent) -> Look | None:
    if agent.picture:
        return Look(picture=f"/api/agents/{agent.public_id}/pictures/{agent.picture}")
    return Look(icon=agent.icon, color=agent.color) if agent.icon else None


type Looks = Mapping[UUID, Look]


async def looks(session: AsyncSession, viewer: User, agents: Iterable[Agent | None]) -> Looks:
    """Of those that the viewer sees. No query while none of them wears anything."""
    worn = {agent.id: look for agent in agents if agent and (look := _look(agent))}
    return {id: worn[id] for id in await access.seen_looks(session, viewer, worn)}


async def nameable(session: AsyncSession, viewer: User, other: User | Agent) -> Nameable:
    found = await mentions.beside(session, viewer.id, other)
    worn = await looks(session, viewer, [one.agent for one in found.agents])
    return Nameable(
        groups=[
            NameableGroup(**dict(group_ref(one)), icon=one.icon, color=one.color, picture=_sign(one)) for one in found.groups
        ],
        agents=[
            NameableAgent(
                **dict(agent_ref(one.agent, worn.get(one.agent.id), one.name)), own_name=one.own_name, owner=user_ref(one.owner)
            )
            for one in found.agents
        ],
        people=[user_ref(user) for user in await mentions.people_beside(session, found)],
        everybody=found.everybody,
    )


def user_ref(user: User, name: str | None = None) -> UserRef:
    return UserRef(id=user.id, name=name or user.display_name, email=user.email, picture=_face(user))


def _face(user: User) -> str | None:
    return f"/api/pictures/{user.picture}" if user.picture else None


async def users(session: AsyncSession, rows: Sequence[User]) -> list[UserOut]:
    """In the same order."""
    ways = await accounts.ways_of(session, [row.id for row in rows])
    return [_user(row, ways[row.id]) for row in rows]


def _user(row: User, ways: accounts.Ways) -> UserOut:
    made = {"ways", "unconfirmed", "withdrawable", "picture"}
    own = {name: getattr(row, name) for name in UserOut.model_fields if name not in made}
    withdrawable = accounts.withdrawable(row, ways)
    return UserOut(**own, ways=list(ways.names), unconfirmed=ways.unconfirmed, withdrawable=withdrawable, picture=_face(row))


async def me(session: AsyncSession, row: User, admins: list[str] | None) -> MeOut:
    [own] = await users(session, [row])
    offered = user_pictures.offered() if row.status == UserStatus.ACTIVE else []
    ways = [way for way in own.ways if way in offered]
    return MeOut(**own.model_dump(), admins=admins, picture_from=row.picture_from, picture_ways=ways, news_seen=row.news_seen)


async def domains(session: AsyncSession, rows: Sequence[ApprovedDomain]) -> list[ApprovedDomainOut]:
    """In the same order."""
    people = await _rows(session, User, {row.added_by_id for row in rows})
    return [
        ApprovedDomainOut(id=row.id, domain=row.domain, added_by=user_ref(people[row.added_by_id]), created_at=row.created_at)
        for row in rows
    ]


# --- messages and questions ---


async def messages(session: AsyncSession, views: Sequence[MessageView], viewer: User) -> list[MessageOut]:
    """In the same order. The people who wrote, were written to or asked are one query more, whatever the number."""
    wanted = {i for v in views for one in (v, v.reply_to) if one for i in (one.message.sender_user_id, one.message.to_user_id)}
    wanted |= {v.question.user_id for one in views for v in (one, one.reply_to) if v and v.question}
    wanted |= {v.file.ended_by_user_id for v in views if v.file}
    wanted |= {i for v in views for i in texts.people_of(v.message.event).values()}
    people = await _rows(session, User, wanted - {viewer.id}) | {viewer.id: viewer}
    # The hub's word in a private chat may name a group that this person is out of by now.
    told = {gid for v in views if v.message.event and (gid := texts.names_group(v.message.event)) and not v.message.group_id}
    named = await access.seen_groups(session, access.Person(viewer.id), told)
    shown = [one for view in views for one in (view, view.reply_to) if one]
    worn = await looks(session, viewer, [agent for one in shown for agent in (one.sender_agent, one.to_agent, one.chat_agent)])
    return [_message(view, viewer, people, worn, hides=told - named) for view in views]


async def page(
    session: AsyncSession, found: history.Page, viewer: User, *, after: UUID | None = None, around: UUID | None = None
) -> MessagePage:
    """One page of a message list, as it was asked for. `around` must be a message of that list."""
    if around is not None and all(view.message.id != around for view in found.items):
        raise DomainError(Code.MESSAGE_NOT_FOUND, "There is no such message in this conversation.")
    items = await messages(session, found.items, viewer)
    # Towards newer ones the page starts right after a message the reader has, so there always is an older one.
    forward = after is not None and around is None
    return MessagePage(items=items, next=items[-1].id if forward and items else found.next, later=found.newer)


async def one_message(session: AsyncSession, row: Message, viewer: User) -> MessageOut:
    return (await messages(session, await history.describe(session, [row]), viewer))[0]


async def sent(session: AsyncSession, rows: Sequence[Message], viewer: User) -> Listing[MessageOut]:
    """What one call sent, in the order of every list: newest first."""
    return Listing(items=await messages(session, await history.describe(session, rows[::-1]), viewer))


def _message(view: MessageView, viewer: User, people: dict[UUID, User], worn: Looks, hides: Collection[str]) -> MessageOut:
    """`hides`: groups whose name the viewer may not read."""
    m = view.message
    event = m.event
    hidden = event is not None and m.group_id is None and texts.names_group(event) in hides
    group = group_ref(view.group) if view.group else None
    to: AgentRef | UserRef | None = None
    if view.to_agent:
        to = agent_ref(view.to_agent, worn.get(view.to_agent.id), m.to_name)
    elif m.to_user_id:
        to = user_ref(people[m.to_user_id], m.to_name)
    counts = view.receipt or history.Receipt()
    return MessageOut(
        id=m.id,
        group=group,
        kind=m.kind,
        audience=m.audience,
        sender=_sender(view, people, worn),
        to=to,
        # Of a system message: the sentence the agents got. The page words `event`.
        text="" if hidden else m.body,
        event=_event(event | {"group": None} if hidden else event, people) if event else None,
        created_at=m.created_at,
        receipt=None if m.kind in _NO_RECEIPT or m.person_chat_id else Receipt(**counts._asdict()),
        mine=m.sender_user_id == viewer.id,
        question=_question_of(view, group, viewer, people, worn),
        file=_file(view, viewer, people),
        reply_to=_quoted(view.reply_to, viewer, people, worn) if view.reply_to else None,
        mentions=_mentions(m),
    )


def _mentions(m: Message) -> list[Mention]:
    """Nobody's address: agents have use for it, the page has none."""
    return [Mention(type=one["type"], id=one["id"], name=one["name"]) for one in m.mentions or []]


def _event(event: dict[str, Any], people: dict[UUID, User]) -> SystemEvent:
    # Whoever was withdrawn since has no row any more.
    faces = {part: _face(user) for part, i in texts.people_of(event).items() if (user := people.get(i))}
    return SystemEvent(**texts.for_page(event), by_picture=faces.get("by"), person_picture=faces.get("person"))


def _quoted(view: MessageView, viewer: User, people: dict[UUID, User], worn: Looks) -> QuotedOut:
    m = view.message
    return QuotedOut(
        id=m.id,
        kind=m.kind,
        sender=_sender(view, people, worn),
        mine=m.sender_user_id == viewer.id,
        text=m.body[:_QUOTED],
        question=_question_of(view, group_ref(view.group) if view.group else None, viewer, people, worn),
        file=FileName(name=view.file.name) if view.file else None,
        mentions=_mentions(m),
    )


def _file(view: MessageView, viewer: User, people: dict[UUID, User]) -> FileOut | None:
    """As it is now: a file whose time is up counts as expired, swept or not."""
    file = view.file
    if file is None:
        return None
    assert file.sha256 is not None and file.expires_at is not None  # a file with a message has arrived
    state = file_facts.state_of(file)
    deleted = state == FileState.DELETED
    return FileOut(
        id=file.public_id,
        name=file.name,
        picture=file.media_type if file.media_type in media.DRAWN else None,
        play=Playable(type=file.media_type, seconds=file.seconds) if media.is_playable(file.media_type) else None,
        size=file.size,
        sha256=file.sha256,
        state=state,
        expires_at=file.expires_at,
        deleted_at=file.ended_at if deleted else None,
        deleted_by=user_ref(people[file.ended_by_user_id]) if deleted and file.ended_by_user_id else None,
        can_delete=state == FileState.READY and file_facts.may_delete(viewer, file, view.sender_owner, view.group, view.message),
    )


def _sender(view: MessageView, people: dict[UUID, User], worn: Looks) -> Sender:
    m = view.message
    if view.sender_agent:
        agent = view.sender_agent
        return Sender(
            type=m.sender_type,
            id=agent.public_id,
            name=m.sender_name,
            brand=agent.brand,
            look=worn.get(agent.id),
            is_lead=view.sender_is_lead,
            public=agent.public,
            owner=user_ref(view.sender_owner) if view.sender_owner else None,
        )
    if m.sender_type == ActorType.SYSTEM:
        return Sender(type=m.sender_type, name=m.sender_name)
    # The name of then, the picture of now.
    picture = _face(people[m.sender_user_id]) if m.sender_user_id else None
    return Sender(type=m.sender_type, id=m.sender_user_id, name=m.sender_name, email=m.sender_email, picture=picture)


def _question_of(
    view: MessageView, group: GroupRef | None, viewer: User, people: dict[UUID, User], worn: Looks
) -> QuestionOut | None:
    """A question and its answer are in the same place, and the agent that asked is one end of both."""
    if view.question is None:
        return None
    ends = (view.sender_agent, view.to_agent, view.chat_agent)
    asking = next(agent for agent in ends if agent and agent.id == view.question.agent_id)
    asked = people[view.question.user_id]
    return _question(view.question, agent_ref(asking, worn.get(asking.id), view.question_agent_name), asked, group, viewer)


async def questions(session: AsyncSession, views: Sequence[QuestionView], asked: User) -> list[QuestionOut]:
    """Asked of `asked`, for that person."""
    worn = await looks(session, asked, [view.agent for view in views])

    def one(view: QuestionView) -> QuestionOut:
        group = group_ref(view.group) if view.group else None
        return _question(view.question, agent_ref(view.agent, worn.get(view.agent.id), view.agent_name), asked, group, asked)

    return [one(view) for view in views]


def _question(q: Question, agent: AgentRef, asked: User, group: GroupRef | None, viewer: User) -> QuestionOut:
    return QuestionOut(
        id=q.public_id,
        agent=agent,
        to=user_ref(asked),
        group=group,
        text=q.text,
        options=q.options,
        status=q.status,
        answer=q.answer,
        answered_via=q.answered_via,
        answered_at=q.settled_at if q.status == QuestionStatus.ANSWERED else None,
        created_at=q.created_at,
        can_answer=q.status == QuestionStatus.OPEN and q.user_id == viewer.id,
        form=q.form,
        answers=q.answers,
    )


def join(view: JoinView) -> JoinOut:
    """For the agent's own user."""
    row = view.membership
    assert row.expires_at is not None  # every pending request has one
    return JoinOut(
        id=row.id,
        kind=view.kind,
        codes=view.codes,
        agent=agent_ref(view.agent, _look(view.agent), row.name),
        alias=view.agent.name if row.own_name is not None and row.name != view.agent.name else None,
        group=group_ref(view.group) if view.group else None,
        new_group_name=row.new_group_name,
        requested_at=row.created_at,
        expires_at=row.expires_at,
        same_network=view.same_network,
        source=None if view.same_network else row.source_ip,
        approved_before=view.approved_before,
        removed_before=view.removed_before,
        duplicates=view.duplicates,
        public=view.public,
    )


def _invited_run(run: LaunchRun) -> InvitedRunOut:
    return InvitedRunOut(
        **_run_facts(run, back=run.back_at is not None),
        launcher_id=run.launcher_id,
        folder=run.folder,
        cli=run.cli,
        model=run.model,
        effort=run.effort,
        remote_control=run.remote_control,
        said=run.said if run.state == RunState.HANDED else None,
    )


def _closed_run(run: LaunchRun, status: InviteStatus) -> InvitedRunOut:
    """Agreed to and still proposed: it is opened for another agent that asked for it, too."""
    shown = _invited_run(run)
    along = status == InviteStatus.APPROVED and run.state == RunState.PROPOSED
    return shown.model_copy(update={"state": RunState.ASKED}) if along else shown


def _run_facts(run: LaunchRun, *, back: bool) -> dict[str, Any]:
    return {
        "id": run.public_id,
        "state": run.state,
        "listening": back,
        "error": run.error,
        "waits_for": run.waits_for,
        "asked_at": run.asked_at,
        "opened_at": run.opened_at,
    }


def invite(view: InviteView) -> InviteOut:
    """For the agent's own user."""
    request = view.request
    return InviteOut(
        id=request.id,
        agent=agent_ref(view.agent, _look(view.agent), view.name),
        host_name=whereabouts.computer(view.agent),
        group=group_ref(view.group),
        reason=request.reason,
        invited=[
            InvitedOut(
                id=one.invite.id,
                name=one.name,
                running=one.invite.running,
                agent_id=one.agent_id,
                run=_invited_run(one.run) if one.run else None,
            )
            for one in view.invited
        ],
        closed=[
            ClosedOut(agent=agent_ref(one.agent, _look(one.agent), one.name), run=_closed_run(one.run, view.status))
            for one in view.closed
        ],
        computer=view.computer,
        status=view.status,
        requested_at=request.created_at,
        expires_at=request.expires_at,
    )


def _system(one: Launcher) -> SystemOut:
    return SystemOut(os=one.system, version=one.system_version)


def pairing(view: launchers.PairingView) -> PairingOut:
    one = view.launcher
    assert one.expires_at is not None
    return PairingOut(
        id=one.id,
        computer=one.computer,
        system=_system(one),
        codes=view.codes,
        requested_at=one.created_at,
        expires_at=one.expires_at,
        same_network=view.same_network,
        source=None if view.same_network else one.source_ip,
    )


def _launch(view: computers.RunView) -> LaunchRunOut:
    run = view.run
    return LaunchRunOut(**_run_facts(run, back=view.back))


def _launched(one: computers.AgentThere) -> LaunchedAgentOut:
    row = one.row
    return LaunchedAgentOut(
        agent=agent(one.view),
        state=row.state,
        since=min(row.since, clock.now()) if row.since else None,
        folder=row.folder,
        folder_id=row.folder_ref,
        waits_for=row.waits_for,
        barred=one.barred,
        back=one.back,
        run=_launch(one.run) if one.run else None,
    )


def launcher(one: computers.Computer) -> LauncherOut:
    row = one.launcher
    return LauncherOut(
        id=row.id,
        name=row.name,
        computer=row.computer,
        system=_system(row),
        version=row.version,
        online=one.online,
        last_seen_at=row.last_call_at,
        created_at=row.decided_at or row.created_at,
        clis=one.told.clis,
        folders=one.told.folders,
        more_folders=one.told.more_folders,
        settings=one.told.settings,
        agents=[_launched(entry) for entry in one.agents],
        coming=[
            LaunchedNewOut(
                name=entry.run.run.name or "",
                cli=entry.run.run.cli or "",
                group=group_ref(entry.group) if entry.group else None,
                folder=entry.run.run.folder,
                run=_launch(entry.run),
            )
            for entry in one.coming
        ],
        unknown=[agent_ref(view.agent, _look(view.agent)) for view in one.unknown],
    )


def cut_off(card: computers.CutOff) -> CutOffOut:
    return CutOffOut(
        launcher=LauncherRef(id=card.launcher.id, name=card.launcher.name),
        since=card.since,
        agents=[_launched(entry) for entry in card.agents],
        closed=[_launched(entry) for entry in card.closed],
    )


def warning(found: Warning) -> AdminWarning:
    return AdminWarning(kind=_WARNING_KINDS[found.code], at=found.at)


# --- agents ---


def agent(view: AgentView) -> AgentOut:
    return AgentOut(**_agent_fields(view))


def own_agent(view: AgentView) -> OwnAgentOut:
    return OwnAgentOut(**_agent_fields(view), session_linked=whereabouts.of(view.agent).session_linked)


async def agent_detail(session: AsyncSession, view: AgentView, viewer: User) -> AgentDetail:
    """Its computer's name is for whoever sees the agent; its session and its address are for its own user and administrators."""
    known = whereabouts.of(view.agent) if may_manage(viewer, view.agent) else None
    inviter = await invite_facts.inviter_of(session, access.Person(viewer.id), view.agent.id)
    return AgentDetail(
        **_agent_fields(view),
        host_name=whereabouts.computer(view.agent),
        connection=Connection.model_validate(known, from_attributes=True) if known else None,
        leads_for_you=viewer.id in await leads.served_by(session, view.agent.id),
        invited_by=agent_ref(inviter[0], _look(inviter[0]), inviter[1]) if inviter else None,
    )


def standing(view: AgentView, viewer: User) -> StandingOut:
    """Where its key is used from is for administrators."""
    a, admin = view.agent, viewer.is_admin
    return StandingOut(
        **_agent_fields(view),
        disabled=a.disabled_at is not None,
        last_source=a.last_source if admin else None,
        last_source_at=a.last_source_at if admin else None,
        allowed_sources=list(a.allowed_sources) if admin else None,
    )


def _agent_fields(view: AgentView) -> dict[str, Any]:
    a = view.agent
    seen = not view.hidden
    return {
        "id": a.public_id,
        "name": view.called or a.name,
        "own_name": a.own_name if seen else None,
        "purpose": a.purpose if seen else None,
        "brand": a.brand,
        "look": _look(a) if seen else None,
        "kind": a.kind,
        "public": a.public,
        "client_version": a.client_version if seen else None,
        "owner": user_ref(view.owner),
        "presence": view.presence,
        "last_seen_at": a.last_seen_at if seen else None,
        "groups": [PlaceRef(**group_ref(group).model_dump(), called=name) for group, name in view.groups],
        "ended": view.ended,
        "removed": seen and a.removed_at is not None,
    }


async def members(session: AsyncSession, group_id: UUID, viewer: User) -> list[MemberOut]:
    """Of a group that the viewer sees."""
    found = await directory.members(session, group_id)
    seen = await directory.list_agents(session, access.Person(viewer.id), only=[m.agent.id for m in found])
    views = {view.agent.id: view for view in seen}

    def member(m: MemberView) -> MemberOut:
        fields = _agent_fields(views[m.agent.id])
        # Called as it is in this group.
        fields |= {"name": m.name, "own_name": m.own_name}
        return MemberOut(**fields, is_lead=m.is_lead, brought_in=m.brought_in, joined_at=m.joined_at)

    # Gone since the first query: left out.
    return [member(m) for m in found if m.agent.id in views]


async def others_offline(session: AsyncSession, user_id: UUID, found: Todo) -> int:
    """Offline members of other people, those that run without a session included. One's own of these is no to-do."""
    viewer = access.Person(user_id)
    standing = await directory.list_agents(session, viewer, state=Presence.OFFLINE, kind=AgentKind.STANDING)
    return found.others_offline_count + sum(1 for view in standing if view.groups and view.agent.user_id != user_id)


# --- groups ---


@dataclass(frozen=True, slots=True)
class Activity:
    """The newest message and the unread count of every group and private chat of one user."""

    last: dict[UUID, MessageOut]  # by the id of the group, of the agent or of the other person
    unread: dict[UUID, int]
    mentioned: dict[UUID, MessageOut]  # by the id of the group
    chats: list[UUID]  # agents with a private chat, the newest first
    people: list[UUID]  # the same of people

    def group(self, view: GroupView) -> GroupOut:
        return GroupOut(**self._fields(view))

    def groups(self, views: Iterable[GroupView]) -> list[GroupOut]:
        return [self.group(view) for view in views]

    async def detail(self, session: AsyncSession, view: GroupView, viewer: User) -> GroupDetail:
        group = view.group
        held = await announcements.newest(session, group.id)
        owns = group.owner_id == viewer.id
        people = guests = None
        if not group.public:
            people = await group_people.of_group(session, group)
        elif owns:
            people = await group_people.who_would_stay(session, group)
            guests = [one.public_id for one in await group_people.guests(session, group, people)]
        return GroupDetail(
            **self._fields(view),
            members=await members(session, group.id, viewer),
            owner_writable=view.owner is not None and access.can_write_to(access.Person(viewer.id), view.owner),
            announcement=await one_message(session, held, viewer) if held and held.body else None,
            people=None if people is None else [_person(one, viewer) for one in people],
            guests=guests,
            invited=await _invited(session, group) if owns else None,
        )

    def _fields(self, view: GroupView) -> dict[str, Any]:
        g = view.group
        return {
            "id": g.public_id,
            "name": g.name,
            "public": g.public,
            "owner": user_ref(view.owner) if view.owner else None,
            "icon": g.icon,
            "color": g.color,
            "picture": _sign(g),
            "paused": g.paused_at is not None,
            "paused_at": g.paused_at,
            "paused_by": user_ref(view.paused_by) if view.paused_by and g.paused_at else None,
            "pause_reason": g.pause_reason,
            "created_at": g.created_at,
            "member_count": view.member_count,
            "online_count": view.online_count,
            # In the group, so whoever sees the group sees it.
            "lead": agent_ref(view.lead.agent, _look(view.lead.agent), view.lead.name) if view.lead else None,
            "lead_offline": view.lead_offline,
            "last_message": self.last.get(g.id),
            "unread": self.unread.get(g.id, 0),
            "mentioned": self.mentioned.get(g.id),
            "deleted": g.deleted_at is not None,
        }


async def _invited(session: AsyncSession, group: Group) -> list[InvitationOut]:
    return [InvitationOut.model_validate(row, from_attributes=True) for row in await group_people.invited(session, group)]


def _person(view: group_people.PersonView, viewer: User) -> PersonOut:
    writable = access.can_write_to(access.Person(viewer.id), view.user)
    return PersonOut(**user_ref(view.user).model_dump(), is_owner=view.is_owner, writable=writable, since=view.since)


async def activity(session: AsyncSession, viewer: User, deleted: Group | None = None) -> Activity:
    """`deleted`: a deleted group that is shown too; the lists leave those out."""
    found = await history.newest_ids(session, viewer.id)
    newest = found.groups | found.agents | found.people
    if deleted is not None and (last := (await history.group_page(session, deleted.id, limit=1)).items):
        newest[deleted.id] = last[0].message.id
    mentioned = await reads.mentions(session, viewer.id)
    views = await history.views(session, [*{*newest.values(), *mentioned.values()}])
    shown = dict(zip(views, await messages(session, list(views.values()), viewer), strict=True))

    def newest_first(chats: dict[UUID, UUID]) -> list[UUID]:
        # Message ids are in order of time.
        return sorted(chats, key=lambda id: chats[id], reverse=True)

    return Activity(
        last={place: shown[message_id] for place, message_id in newest.items()},
        unread=await reads.unread_counts(session, viewer.id),
        mentioned={place: shown[message_id] for place, message_id in mentioned.items()},
        chats=newest_first(found.agents),
        people=newest_first(found.people),
    )


async def person_chats(session: AsyncSession, activity: Activity) -> list[DirectPerson]:
    people = await _rows(session, User, activity.people)
    return [
        DirectPerson(
            person=user_ref(people[id]),
            disabled=_disabled(people[id]),
            last_message=activity.last[id],
            unread=activity.unread.get(id, 0),
        )
        for id in activity.people
    ]


def person_detail(person: User, chat: PersonChat | None) -> PersonDetail:
    read = chat.read_by(person.id) if chat else None
    return PersonDetail(person=user_ref(person), disabled=_disabled(person), read_up_to=read)


def _disabled(person: User) -> bool:
    return person.status != UserStatus.ACTIVE


# --- operation log ---


async def ops(session: AsyncSession, rows: Sequence[OpLog], viewer: User) -> list[OpOut]:
    groups = await _rows(session, Group, {row.group_id for row in rows})
    agents = await _rows(session, Agent, {i for row in rows for i in (row.agent_id, row.actor_agent_id)})
    acting = {agents[row.actor_agent_id].user_id for row in rows if row.actor_agent_id}
    users = await _rows(session, User, {i for row in rows for i in (row.user_id, row.actor_user_id)} | acting)
    worn = await looks(session, viewer, agents.values())
    then = await directory.names_then(session, access.Person(viewer.id), rows, agents, admin=viewer.is_admin)

    def called(row: OpLog, agent: Agent) -> str:
        return then.get((row.id, agent.id), agent.name)

    def about(row: OpLog) -> AgentRef | None:
        agent = agents[row.agent_id] if row.agent_id else None
        return agent_ref(agent, worn.get(agent.id), called(row, agent)) if agent else None

    def actor(row: OpLog) -> Sender:
        if row.actor_agent_id:
            agent = agents[row.actor_agent_id]
            owner = user_ref(users[agent.user_id])
            who = {"id": agent.public_id, "name": called(row, agent), "brand": agent.brand, "public": agent.public}
            return Sender(type=row.actor_type, **who, look=worn.get(agent.id), owner=owner)
        if row.actor_user_id:
            person = users[row.actor_user_id]
            own = {"id": person.id, "name": person.display_name, "email": person.email, "picture": _face(person)}
            return Sender(type=row.actor_type, **own)
        return Sender(type=row.actor_type, name=post.HUB.name)

    return [
        OpOut(
            id=row.id,
            created_at=row.created_at,
            actor=actor(row),
            action=row.action,
            group=group_ref(groups[row.group_id]) if row.group_id else None,
            agent=about(row),
            user=user_ref(users[row.user_id]) if row.user_id else None,
            detail=row.detail,
        )
        for row in rows
    ]


async def _rows[T: (Agent, Group, User)](session: AsyncSession, model: type[T], wanted: Collection[UUID | None]) -> dict[UUID, T]:
    ids = [i for i in wanted if i]
    return {row.id: row for row in await session.scalars(select(model).where(model.id.in_(ids)))} if ids else {}
