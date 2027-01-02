"""Who sees which group, agent, message and log row, and who may change a group (section 2, "Who sees what"). Decided here
and nowhere else: no other module looks up a group or an agent by its public id (`tests/access/`).

The condition stands in the SELECT that looks the thing up. So what is hidden and what never was get one answer, in the same
time, and a hidden namesake makes no visible name ambiguous. Whoever writes asks twice: before any lock or count, and again
under the lock of the group, which a removal takes, too.
"""

from collections.abc import Collection
from dataclasses import dataclass
from datetime import timedelta
from enum import Enum
from uuid import UUID

from sqlalchemy import ColumnElement, Select, and_, case, exists, false, func, literal, or_, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, db, ids
from app.errors import Code, DomainError
from app.events import EVERYONE, Watchers
from app.models import (
    ActorType,
    Agent,
    AgentKind,
    Delivery,
    DeliveryState,
    Group,
    GroupPerson,
    Launcher,
    LaunchRun,
    Membership,
    MemberStatus,
    Message,
    OpLog,
    PersonChat,
    Question,
    RequestKind,
    User,
    UserStatus,
)
from app.services import checks, identity, names
from app.services.names import OPEN
from app.services.oplog import LOG_READERS, LogReaders
from app.texts import ENDS, Event

# From the second offer on a message no longer ends a wait or starts a run: it comes along with the next new one.
LOUD_OFFERS = 2
# Surely longer than one run of an agent without a session.
_LONGEST_RUN = timedelta(hours=2)


@dataclass(frozen=True, slots=True)
class Person:
    """Signed in on the page. Administrators see no more than others."""

    user_id: UUID


@dataclass(frozen=True, slots=True)
class AsAgent:
    """Acts: writes, asks, sets the announcement."""

    agent_id: UUID


@dataclass(frozen=True, slots=True)
class Reading:
    """Reads. A public agent answers strangers: a private group is closed to it while something from outside that group is what
    it was given last or has not confirmed."""

    agent_id: UUID


@dataclass(frozen=True, slots=True)
class Within:
    """The groups that the agent is in, or asks to be in. Not the public ones."""

    agent_id: UUID


@dataclass(frozen=True, slots=True)
class Joining:
    """`user_id`: whose connect code came along. Without one, what the agent sees by itself."""

    user_id: UUID | None
    agent_id: UUID | None


@dataclass(frozen=True, slots=True)
class Clearing:
    """An agent that deletes: also a group of its user that nobody is in or asks for. Any other answer would tell whoever talks to
    it which groups its user has."""

    agent_id: UUID


type Viewer = Person | AsAgent | Reading | Within | Joining | Clearing


class Right(Enum):
    SEE = "see"
    # Of a public group everybody has it, as before there were private ones.
    CHANGE = "change"
    OWN = "own"


# --- conditions ---


def sees_group(viewer: Viewer) -> ColumnElement[bool]:
    match viewer:
        case Person(user_id):
            return or_(Group.public, _has(user_id))
        case AsAgent(agent_id):
            return or_(Group.public, _in(agent_id, MemberStatus.ACTIVE))
        case Reading(agent_id):
            return and_(or_(Group.public, _in(agent_id, MemberStatus.ACTIVE)), open_to(agent_id))
        case Within(agent_id):
            return and_(_in(agent_id, *OPEN), open_to(agent_id))
        case Clearing(agent_id):
            left = ~exists().where(Membership.group_id == Group.id, Membership.status.in_(OPEN)).correlate(Group)
            of_user = Group.owner_id == select(Agent.user_id).where(Agent.id == agent_id).scalar_subquery()
            return or_(Group.public, _in(agent_id, MemberStatus.ACTIVE), and_(of_user, left))
        case Joining(user_id, agent_id):
            return or_(
                Group.public,
                _has(user_id) if user_id else false(),
                and_(_in(agent_id, *OPEN), open_to(agent_id)) if agent_id else false(),
            )


def _has(user_id: UUID) -> ColumnElement[bool]:
    return Group.id.in_(select(GroupPerson.group_id).where(GroupPerson.user_id == user_id))


def _in(agent_id: UUID, *status: MemberStatus) -> ColumnElement[bool]:
    return Group.id.in_(select(Membership.group_id).where(Membership.agent_id == agent_id, Membership.status.in_(status)))


def open_to(agent_id: UUID) -> ColumnElement[bool]:
    """Of the group of the outer query: not closed to a public agent now (`Reading`)."""
    return or_(Group.public, ~_handles_others(agent_id))


def _handles_others(agent_id: UUID) -> ColumnElement[bool]:
    """Of a public agent and the group of the outer query: something from outside is in its hands. Not from outside: its private
    chat with a person of the group, who may read the group anyway. The hub's own notices ask for nothing, but the one that it is
    in a group carries that group's name and announcement. Without a group, for a request to create one: all but its own user.

    In its hands: what it was given last, and what it has not confirmed. A session confirms all of it with its next `last_seen`.
    An agent without one: also a message for which no run starts any more (`inbox.next_conversation`), but only as long as a run
    may still be at work on it, else for ever."""
    itself = select(Agent.public_id).where(Agent.id == agent_id).correlate(None).scalar_subquery()
    came = and_(Message.event["type"].astext.in_((Event.JOINED, Event.ADDED)), Message.event["agent_id"].astext == itself)
    words = or_(Message.sender_type != ActorType.SYSTEM, func.coalesce(came, false()))
    spoken = and_(Delivery.agent_id == agent_id, Delivery.offered_at.is_not(None), words)
    # One update marks a batch, so its rows carry one time.
    last = (
        select(func.max(Delivery.offered_at)).join(Message, Message.id == Delivery.message_id).where(spoken).correlate(None)
    ).scalar_subquery()
    session = select(Agent.id).where(Agent.id == agent_id, Agent.kind == AgentKind.SESSION).correlate(None).exists()
    still = or_(session, Delivery.offers < LOUD_OFFERS, Delivery.offered_at > clock.now() - _LONGEST_RUN)
    of_user = select(Agent.user_id).where(Agent.id == agent_id).correlate(None).scalar_subquery()
    asker_inside = or_(
        exists().where(GroupPerson.group_id == Group.id, GroupPerson.user_id == Message.chat_user_id).correlate(Group, Message),
        and_(Group.id.is_(None), func.coalesce(Message.chat_user_id == of_user, false())),
    )
    given = (
        select(Delivery.inbox_no)
        .join(Message, Message.id == Delivery.message_id)
        .where(
            spoken,
            or_(Delivery.offered_at == last, and_(Delivery.state == DeliveryState.OFFERED, still)),
            or_(Group.id.is_(None), Message.group_id.is_distinct_from(Group.id)),
            ~asker_inside,
        )
        .correlate(Group)
    )
    public = select(Agent.id).where(Agent.id == agent_id, Agent.public).correlate(None)
    return and_(public.exists(), given.exists())


def seen_by(group: Group, user_id: ColumnElement[UUID]) -> ColumnElement[bool]:
    """`sees_group` of a `Person`, the other way round: of this group, for a user of the outer query."""
    return true() if group.public else user_id.in_(select(GroupPerson.user_id).where(GroupPerson.group_id == group.id))


def visible_groups(viewer: Viewer) -> Select[UUID]:
    return select(Group.id).where(sees_group(viewer))


def sees_agent(viewer: Person) -> ColumnElement[bool]:
    """Its user, everybody if it is public, and who shares a group with it now."""
    return or_(Agent.user_id == viewer.user_id, Agent.public, _shares_group(viewer))


def sees_look(viewer: Person, *, admin: bool) -> ColumnElement[bool]:
    """Who gets the picture of an agent: who sees the agent, and administrators who manage it."""
    return or_(sees_agent(viewer), and_(literal(admin), Agent.kind == AgentKind.STANDING))


def _shares_group(viewer: Person) -> ColumnElement[bool]:
    active = and_(Membership.status == MemberStatus.ACTIVE, Membership.group_id.in_(visible_groups(viewer)))
    return Agent.id.in_(select(Membership.agent_id).where(active))


def person_chats(viewer: Person) -> Select[UUID]:
    """The private chats with other people: of these two alone. No administrator and no agent has a way in."""
    return select(PersonChat.id).where(or_(PersonChat.low_id == viewer.user_id, PersonChat.high_id == viewer.user_id))


def writes_to(viewer: Person) -> ColumnElement[bool]:
    """Of a user: anybody may begin a private chat with them. Whoever never signed in would not read it."""
    return and_(User.status == UserStatus.ACTIVE, User.last_login_at.is_not(None), User.id != viewer.user_id)


def named_in(*groups: Group) -> ColumnElement[bool]:
    """Of a user: whoever writes in one of the groups may call them by name. Of a public one whoever is in the list of people."""
    inside = select(GroupPerson.user_id).where(GroupPerson.group_id.in_([group.id for group in groups if not group.public]))
    listed = User.last_login_at.is_not(None) if any(group.public for group in groups) else false()
    return and_(User.status == UserStatus.ACTIVE, or_(User.id.in_(inside), listed))


def shared_with(viewer: Person, other: User | Agent) -> ColumnElement[bool]:
    """Of a group: the viewer sees it, and the other one of their private chat is in it. Who the people of a public one are only
    its owner is told; so there it counts what everybody sees: whose it is, whose agent is there, who wrote there."""
    seen = and_(Group.deleted_at.is_(None), sees_group(viewer))
    if isinstance(other, Agent):
        return and_(seen, _in(other.id, MemberStatus.ACTIVE))
    theirs = (
        select(Membership.group_id)
        .join(Agent, Agent.id == Membership.agent_id)
        .where(Agent.user_id == other.id, Membership.status == MemberStatus.ACTIVE)
    )
    # Not EXISTS: that can read all messages of every public group.
    wrote = select(Message.group_id).where(Message.sender_user_id == other.id, Message.group_id.is_not(None))
    there = or_(Group.owner_id == other.id, Group.id.in_(theirs), Group.id.in_(wrote))
    return and_(seen, case((Group.public, there), else_=_has(other.id)))


def can_write_to(viewer: Person, user: User) -> bool:
    """`writes_to`, of an account that was read already."""
    return user.status == UserStatus.ACTIVE and user.last_login_at is not None and user.id != viewer.user_id


def reads_message(viewer: Person) -> ColumnElement[bool]:
    return or_(
        Message.chat_user_id == viewer.user_id,
        Message.group_id.in_(visible_groups(viewer)),
        Message.person_chat_id.in_(person_chats(viewer)),
    )


def says_out(agent_public_id: str | ColumnElement[str]) -> ColumnElement[bool]:
    """Of a message: the hub's word that this agent is out of the group. It is still read when the group is closed to it."""
    ended = Message.event["type"].astext.in_(ENDS)
    return func.coalesce(and_(ended, Message.event["agent_id"].astext == agent_public_id), false())


def reaches(agent: Agent) -> ColumnElement[bool]:
    """Of a message in an agent's inbox: of a private group nothing once it is out, but that it is. Never one between people."""
    here = _in(agent.id, MemberStatus.ACTIVE)
    hidden = select(Group.id).where(~Group.public, ~here)
    in_group = and_(Message.group_id.is_not(None), Message.group_id.not_in(hidden))
    return or_(Message.chat_agent_id == agent.id, in_group, says_out(agent.public_id))


def reads_question(viewer: Person) -> ColumnElement[bool]:
    """Those to this person, of a group only while in it, and those of the visible groups."""
    in_group = Question.group_id.in_(visible_groups(viewer))
    return or_(and_(Question.group_id.is_(None), Question.user_id == viewer.user_id), in_group)


def reads_log(viewer: Person, *, admin: bool) -> ColumnElement[bool]:
    """Of a group: who sees the group, whoever did it. Without one: by `oplog.LOG_READERS`."""

    def of(who: LogReaders) -> ColumnElement[bool]:
        return OpLog.action.in_([action for action, readers in LOG_READERS.items() if readers == who])

    shared = or_(Agent.user_id == viewer.user_id, _shares_group(viewer), and_(literal(admin), Agent.kind == AgentKind.STANDING))
    about = OpLog.agent_id.in_(select(Agent.id).where(shared))
    did = OpLog.actor_user_id == viewer.user_id
    mine = or_(OpLog.user_id == viewer.user_id, did)
    # What somebody did stays theirs to read, also when it was to remove the agent.
    alone = or_(of(LogReaders.EVERYONE), and_(of(LogReaders.WITH_AGENT), or_(about, did)), and_(of(LogReaders.PERSON), mine))
    return or_(OpLog.group_id.in_(visible_groups(viewer)), and_(OpLog.group_id.is_(None), alone))


# --- looking up ---


def group_not_found() -> DomainError:
    """Hidden, or not there: never say which."""
    return DomainError(
        Code.GROUP_NOT_FOUND,
        "No group that you can use has this id, or its name does not say which one. Do not create one on your own: ask your "
        "user for the group id (g-...), or whether to create it.",
    )


def agent_not_found() -> DomainError:
    return DomainError(Code.AGENT_NOT_FOUND, "There is no such agent.")


async def find_group(
    session: AsyncSession,
    viewer: Viewer,
    ref: str,
    *,
    right: Right = Right.SEE,
    candidates: bool = False,
    deleted_ok: bool = False,
) -> Group:
    """By public id or by name, ignoring case. An agent's own groups win over others of the same name, but not where it asks to
    join one: it may mean the other.

    `candidates`: a name that several visible groups have is answered with these; else only when they are its own.
    `deleted_ok`: by id also a deleted group, for reading its record.
    """
    ref = checks.tidy(ref)
    agent_id = None if isinstance(viewer, Person) else viewer.agent_id
    own = _in(agent_id, *OPEN) if agent_id and not isinstance(viewer, Joining) else false()
    is_open = open_to(agent_id) if agent_id else true()
    query = select(Group, own, is_open).where(sees_group(viewer)).order_by(Group.id).limit(20)
    if ids.GROUP_ID.fullmatch(ref.lower()):
        query = query.where(Group.public_id == ref.lower())
        if not deleted_ok:
            query = query.where(Group.deleted_at.is_(None))
    else:
        query = query.where(names.is_called(Group.name, ref), Group.deleted_at.is_(None))
    rows = (await session.execute(query)).all()
    mine = [group for group, is_own, _ in rows if is_own]
    if len(mine) > 1 and not all(opened for _, is_own, opened in rows if is_own):
        # A closed one is not told of, and what is meant for it goes to no other of its name.
        raise group_not_found()
    found = mine or [group for group, *_ in rows]
    if not found and isinstance(viewer, AsAgent | Reading) and await _asked_for(session, viewer.agent_id, ref):
        raise identity.pending_error()
    if not found or (len(found) > 1 and not candidates and not mine):
        raise group_not_found()
    if len(found) > 1:
        raise await _ambiguous(session, found)
    await _require(session, viewer, found[0], right)
    return found[0]


async def _asked_for(session: AsyncSession, agent_id: UUID, ref: str) -> bool:
    """Its own request waits: it knows that this group is there."""
    query = (
        select(Membership.id)
        .join(Group, Group.id == Membership.group_id)
        .where(
            Membership.agent_id == agent_id,
            Membership.status == MemberStatus.PENDING,
            Membership.kind == RequestKind.JOIN,
            or_(Group.public_id == ref.lower(), names.is_called(Group.name, ref)),
            open_to(agent_id),
        )
    )
    return await session.scalar(query.limit(1)) is not None


async def _ambiguous(session: AsyncSession, found: Collection[Group]) -> DomainError:
    query = (
        select(Membership.group_id, func.count())
        .where(Membership.group_id.in_([g.id for g in found]), Membership.status == MemberStatus.ACTIVE)
        .group_by(Membership.group_id)
    )
    members = dict((await session.execute(query)).all())
    return DomainError(
        Code.AMBIGUOUS_GROUP,
        "Several groups have this name. Ask your user which one is meant and use its id.",
        candidates=[
            {"id": g.public_id, "name": g.name, "members": members.get(g.id, 0), "created_at": g.created_at} for g in found
        ],
    )


def may_change(viewer: Person, group: Group) -> bool:
    """`Right.CHANGE` of a person, in a group this person sees."""
    return group.public or group.owner_id == viewer.user_id


async def _require(session: AsyncSession, viewer: Viewer, group: Group, right: Right) -> None:
    """The viewer sees the group. Of an agent the user counts; the lead of now may change, too."""
    if right == Right.SEE or (right == Right.CHANGE and group.public):
        return
    if isinstance(viewer, Person):
        if group.owner_id != viewer.user_id:
            raise DomainError(Code.FORBIDDEN, "Only the owner of the group can do this.")
        return
    agent_id = viewer.agent_id
    if right == Right.CHANGE and agent_id is not None and group.lead_agent_id == agent_id:
        return
    owner = await session.scalar(select(Agent.user_id).where(Agent.id == agent_id)) if agent_id else None
    if owner is None or group.owner_id != owner:
        who = "the agents of its owner and its lead" if right == Right.CHANGE else "an agent of the group's owner"
        raise DomainError(Code.FORBIDDEN, f"Only {who} can do this here. Nothing was changed: tell your user.")


async def lock_group(session: AsyncSession, viewer: Viewer, group_id: UUID, *, right: Right = Right.SEE) -> Group:
    """For whoever writes, after `find_group`: the lock, then the same question again. A deleted group is not found."""
    group = await db.lock_group(session, group_id)
    await _still(session, viewer, group, right)
    return group


async def lock_group_with_members(
    session: AsyncSession, viewer: Viewer, group_id: UUID, *also: UUID, right: Right = Right.SEE
) -> tuple[Group, dict[UUID, Agent]]:
    """`lock_group`, and all its active agents plus others."""
    group, agents = await db.lock_group_with_members(session, group_id, *also)
    await _still(session, viewer, group, right)
    return group, agents


async def _still(session: AsyncSession, viewer: Viewer, group: Group, right: Right) -> None:
    if group.deleted_at or not await sees(session, viewer, group.id):
        raise group_not_found()
    await _require(session, viewer, group, right)


async def sees(session: AsyncSession, viewer: Viewer, group_id: UUID) -> bool:
    return await session.scalar(visible_groups(viewer).where(Group.id == group_id)) is not None


async def closed(session: AsyncSession, agent_id: UUID, group_id: UUID) -> bool:
    """To a member, for now (`Reading`). What it writes there still arrives; no answer to it names the group or anybody in it."""
    return not await sees(session, Reading(agent_id), group_id)


async def seen_groups(session: AsyncSession, viewer: Viewer, public_ids: Collection[str]) -> set[str]:
    """Of these the ones that the viewer sees."""
    if not public_ids:
        return set()
    return set(await session.scalars(select(Group.public_id).where(Group.public_id.in_(public_ids), sees_group(viewer))))


async def seen_agents(session: AsyncSession, viewer: Person, agent_ids: Collection[UUID]) -> set[UUID]:
    if not agent_ids:
        return set()
    return set(await session.scalars(select(Agent.id).where(Agent.id.in_(agent_ids), sees_agent(viewer))))


async def seen_looks(session: AsyncSession, viewer: User, agent_ids: Collection[UUID]) -> set[UUID]:
    if not agent_ids:
        return set()
    shown = sees_look(Person(viewer.id), admin=viewer.is_admin)
    return set(await session.scalars(select(Agent.id).where(Agent.id.in_(agent_ids), shown)))


async def find_agent(session: AsyncSession, viewer: Person, ref: str) -> Agent:
    """By public id. Whoever does not see it is told that there is none."""
    agent = await session.scalar(select(Agent).where(Agent.public_id == checks.ref(ref), sees_agent(viewer)))
    if agent is None:
        raise agent_not_found()
    return agent


async def own_agents(session: AsyncSession, viewer: Person, refs: Collection[str]) -> list[Agent]:
    """Of these public ids the ones of this user's own agents, in that order; the others are passed over."""
    wanted = [ref for ref in dict.fromkeys(refs) if ids.AGENT_ID.fullmatch(ref)]
    if not wanted:
        return []
    found = await session.scalars(select(Agent).where(Agent.public_id.in_(wanted), Agent.user_id == viewer.user_id))
    known = {agent.public_id: agent for agent in found}
    return [known[ref] for ref in wanted if ref in known]


async def companions(session: AsyncSession, agent: Agent, ref: str) -> list[Agent]:
    """Of its own user's agents those that share a group with this one and have this id or name there: no others does it know."""
    mine = select(Membership.group_id).where(Membership.agent_id == agent.id, Membership.status == MemberStatus.ACTIVE)
    query = (
        select(Agent, Membership.name)
        .join(Membership, Membership.agent_id == Agent.id)
        .where(
            Membership.group_id.in_(mine),
            Membership.status == MemberStatus.ACTIVE,
            Agent.user_id == agent.user_id,
            Agent.id != agent.id,
            Agent.removed_at.is_(None),
        )
        .order_by(Agent.id)
    )
    wanted, look = checks.ref(ref), checks.look(checks.tidy(ref))
    found = {one.id: one for one, name in await session.execute(query) if one.public_id == wanted or checks.look(name) == look}
    return list(found.values())


def launcher_not_found() -> DomainError:
    return DomainError(Code.LAUNCHER_NOT_FOUND, "There is no such computer.")


async def find_launcher(session: AsyncSession, viewer: Person, launcher_id: UUID, *, lock: bool = False) -> Launcher:
    """A computer and what is opened there: for its user alone, no administrator."""
    query = select(Launcher).where(Launcher.id == launcher_id, Launcher.user_id == viewer.user_id)
    if lock:
        query = query.with_for_update(key_share=True).execution_options(populate_existing=True)
    launcher = await session.scalar(query)
    if launcher is None:
        raise launcher_not_found()
    return launcher


async def find_run(session: AsyncSession, viewer: Person, ref: str) -> LaunchRun:
    run = await session.scalar(
        select(LaunchRun).where(LaunchRun.public_id == checks.ref(ref), LaunchRun.user_id == viewer.user_id)
    )
    if run is None:
        raise DomainError(Code.LAUNCH_NOT_FOUND, "There is no such opening.")
    return run


async def find_chat_partner(session: AsyncSession, viewer: Person, ref: str) -> tuple[Agent, bool]:
    """Also an agent that the person does not see any more, for the private chat that is there; and whether it is seen."""
    written = select(Message.id).where(Message.chat_agent_id == Agent.id, Message.chat_user_id == viewer.user_id).exists()
    seen = sees_agent(viewer)
    row = (await session.execute(select(Agent, seen).where(Agent.public_id == checks.ref(ref), or_(seen, written)))).first()
    if row is None:
        raise agent_not_found()
    return row[0], bool(row[1])


async def find_person(session: AsyncSession, viewer: Person, user_id: UUID) -> tuple[User, PersonChat | None]:
    """Somebody to write to in private, or the other one of a chat that is there; and that chat."""
    low, high = sorted((viewer.user_id, user_id))
    theirs = and_(PersonChat.low_id == low, PersonChat.high_id == high)
    query = select(User, PersonChat).outerjoin(PersonChat, theirs)
    query = query.where(User.id == user_id, or_(writes_to(viewer), PersonChat.id.is_not(None)))
    row = (await session.execute(query)).first()
    if row is None:
        raise DomainError(Code.USER_NOT_FOUND, "There is no such user.")
    return row[0], row[1]


async def find_standing(session: AsyncSession, admin: Person, ref: str) -> Agent:
    """Administrators manage all agents without a session, whatever groups they are in."""
    managed = or_(Agent.kind == AgentKind.STANDING, sees_agent(admin))
    agent = await session.scalar(select(Agent).where(Agent.public_id == checks.ref(ref), managed))
    if agent is None:
        raise agent_not_found()
    if agent.kind != AgentKind.STANDING:
        raise DomainError(
            Code.INVALID_TARGET, "This is possible only with an agent that runs without a session: an administrator made it."
        )
    return agent


async def find_member(session: AsyncSession, group_id: UUID, ref: str) -> Agent | None:
    """An active agent of a group that was looked up before."""
    inside = and_(Membership.group_id == group_id, Membership.status == MemberStatus.ACTIVE)
    query = select(Agent).join(Membership, Membership.agent_id == Agent.id).where(inside, Agent.public_id == checks.ref(ref))
    return await session.scalar(query)


async def group_id_of(session: AsyncSession, viewer: Person, ref: str) -> UUID:
    """Of a filter: a group whose record is read, deleted or not."""
    return (await find_group(session, viewer, ref, deleted_ok=True)).id


def user_outside() -> ColumnElement[bool]:
    """Of a membership: the group is private, and the agent's own user is not in it."""
    inside = (
        select(GroupPerson.user_id)
        .join(Agent, Agent.user_id == GroupPerson.user_id)
        .where(GroupPerson.group_id == Membership.group_id, Agent.id == Membership.agent_id)
        .correlate(Membership)
    )
    return and_(Membership.group_id.in_(select(Group.id).where(~Group.public)), ~inside.exists())


# --- who is told ---


async def person_ids(session: AsyncSession, group_id: UUID) -> list[UUID]:
    """With an active account, the longest in it first."""
    query = (
        select(GroupPerson.user_id)
        .join(User, User.id == GroupPerson.user_id)
        .where(GroupPerson.group_id == group_id, User.status == UserStatus.ACTIVE)
        .order_by(GroupPerson.created_at, GroupPerson.user_id)
    )
    return list(await session.scalars(query))


async def is_person(session: AsyncSession, group_id: UUID, user_id: UUID) -> bool:
    query = select(GroupPerson.user_id).where(GroupPerson.group_id == group_id, GroupPerson.user_id == user_id)
    return await session.scalar(query) is not None


async def people_of(session: AsyncSession, group: Group) -> Watchers:
    """Whom a hint about the group reaches. What takes something away asks before the change."""
    return EVERYONE if group.public else await person_ids(session, group.id)


async def watchers_of(session: AsyncSession, agent: Agent) -> Watchers:
    """Who sees the agent, for a hint about itself. That it came to a group or left one is the group's (`people_of`)."""
    if agent.public:
        return EVERYONE
    here = select(Membership.group_id).where(Membership.agent_id == agent.id, Membership.status == MemberStatus.ACTIVE)
    if await session.scalar(select(Group.id).where(Group.id.in_(here), Group.public).limit(1)):
        return EVERYONE
    found = set(await session.scalars(select(GroupPerson.user_id).where(GroupPerson.group_id.in_(here))))
    if agent.kind == AgentKind.STANDING:
        found |= set(await session.scalars(select(User.id).where(User.is_admin, User.status == UserStatus.ACTIVE)))
    return found | {agent.user_id}
