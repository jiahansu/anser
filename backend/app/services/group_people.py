"""The people of a group (section 2, "The people of a group"): invited and removed by its owner, handing it over, public or
private, and what an account that comes or goes means for its groups.

What always holds: the user of an active agent of a private group is one of its people, or the agent is public (`outsider`).
"""

import logging
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import ColumnElement, and_, delete, exists, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.db import lock_accounts, lock_agents, lock_group, lock_group_with_members, lock_groups
from app.errors import Code, DomainError
from app.events import EVERYONE, HintType, account_changed, send_hint
from app.models import (
    Agent,
    Delivery,
    DeliveryState,
    Group,
    GroupInvitation,
    GroupPerson,
    Membership,
    MemberStatus,
    Message,
    OpLog,
    OpsStatus,
    RequestKind,
    User,
    UserIdentity,
    UserStatus,
)
from app.services import (
    access,
    checks,
    first_people,
    groups,
    joins,
    limits,
    members,
    oplog,
    people,
    post,
    questions,
    reads,
    receipts,
)
from app.services.access import Person, Right
from app.services.oplog import Action
from app.settings import get_settings
from app.texts import Event

log = logging.getLogger(__name__)

# How long an address stays invited that nobody signs in with, and a private group open that nobody can read any more.
_KEPT = timedelta(days=30)


@dataclass(frozen=True, slots=True)
class PersonView:
    user: User
    is_owner: bool
    since: datetime


@dataclass(frozen=True, slots=True)
class Stay:
    """What the owner of a public group has read of who stays when it turns private."""

    people: Collection[UUID]
    # Public agents of somebody else, and whose each was then.
    guests: Mapping[str, UUID]
    # Open invitations: whoever they are for comes in later. None: a page that does not show them.
    invited: Collection[UUID] | None


# --- who is in it ---


async def of_group(session: AsyncSession, group: Group) -> list[PersonView]:
    """The owner first, then by time. Only active accounts: the others see nothing here."""
    query = (
        select(User, GroupPerson.created_at)
        .join(GroupPerson, GroupPerson.user_id == User.id)
        .where(GroupPerson.group_id == group.id, User.status == UserStatus.ACTIVE)
        .order_by((User.id == group.owner_id).desc(), GroupPerson.created_at, User.id)
    )
    return [PersonView(user, user.id == group.owner_id, since) for user, since in (await session.execute(query)).all()]


async def who_would_stay(session: AsyncSession, group: Group) -> list[PersonView]:
    """If the owner of a public group made it private now."""
    known = {view.user.id: view.since for view in await of_group(session, group)}
    since = (await _planned(session, group)) | known
    users = await session.scalars(select(User).where(User.id.in_(since), User.status == UserStatus.ACTIVE))
    views = [PersonView(user, user.id == group.owner_id, since[user.id]) for user in users]
    return sorted(views, key=lambda view: (not view.is_owner, view.since, view.user.id))


async def _planned(session: AsyncSession, group: Group) -> dict[UUID, datetime]:
    return (await first_people.known_there(session, [group.id])).get(group.id, {})


async def _known(session: AsyncSession, group: Group) -> set[UUID]:
    """Who is in it, or would be, whatever became of the account."""
    rows = await session.scalars(select(GroupPerson.user_id).where(GroupPerson.group_id == group.id))
    return {*rows, *await _planned(session, group)}


async def invited(session: AsyncSession, group: Group) -> list[GroupInvitation]:
    query = select(GroupInvitation).where(GroupInvitation.group_id == group.id)
    return list(await session.scalars(query.order_by(GroupInvitation.id)))


async def find_people(session: AsyncSession, user_id: UUID, text: str) -> list[User]:
    """Active accounts by name or address, for inviting: colleagues on one hub. From two characters on."""
    text = checks.repair(text).strip()
    if len(text) < 2:
        return []
    signs_in = select(UserIdentity.user_id).where(or_(UserIdentity.email == text.lower(), UserIdentity.upn == text.lower()))
    named = or_(User.display_name.icontains(text, autoescape=True), User.email.icontains(text, autoescape=True))
    query = select(User).where(User.status == UserStatus.ACTIVE, User.id != user_id, or_(named, User.id.in_(signs_in)))
    return list(await session.scalars(query.order_by(func.lower(User.display_name), User.id).limit(20)))


# --- the owner decides ---


async def invite(session: AsyncSession, user_id: UUID, group_ref: str, address: str) -> None:
    """An active account is in it at once; any other address when its account becomes active. The caller learns which of the two
    from the lists alone, and never why."""
    viewer = Person(user_id)
    found = await access.find_group(session, viewer, group_ref, right=Right.OWN)
    address = checks.email(address)
    await limits.hit(session, f"invite:{user_id}", get_settings().invitations_per_hour, timedelta(hours=1))
    # Before the group: a first sign-in at this moment would miss the invitation, or this the account.
    await lock_accounts(session)
    group = await access.lock_group(session, viewer, found.id, right=Right.OWN)
    owner = await session.get_one(User, user_id)
    user = await people.by_address(session, address)
    if user is not None and user.status == UserStatus.ACTIVE:
        await _take_in(session, group, user, owner)
        return
    row = insert(GroupInvitation).values(group_id=group.id, email=address, invited_by_id=user_id)
    if await session.scalar(row.on_conflict_do_nothing().returning(GroupInvitation.id)):
        # Without the address: all people of the group read the log, the owner alone sees who is invited.
        oplog.record(session, oplog.by_user(user_id), Action.PERSON_INVITED, group_id=group.id)
        await groups.hint_group(session, group)


async def withdraw(session: AsyncSession, user_id: UUID, group_ref: str, invitation_id: UUID) -> None:
    viewer = Person(user_id)
    found = await access.find_group(session, viewer, group_ref, right=Right.OWN)
    group = await access.lock_group(session, viewer, found.id, right=Right.OWN)
    gone = delete(GroupInvitation).where(GroupInvitation.id == invitation_id, GroupInvitation.group_id == group.id)
    if await session.scalar(gone.returning(GroupInvitation.id)) is None:
        raise DomainError(Code.PERSON_NOT_FOUND, "There is no such invitation (any more).")
    oplog.record(session, oplog.by_user(user_id), Action.INVITATION_WITHDRAWN, group_id=group.id)
    await groups.hint_group(session, group)


async def remove(session: AsyncSession, user_id: UUID, group_ref: str, person_id: UUID) -> None:
    """By the owner, or a person leaves. All agents of that person go as well, also a public one that somebody else brought in:
    it runs on their computer."""
    leaves = person_id == user_id
    viewer, right = Person(user_id), Right.SEE if leaves else Right.OWN
    found = await access.find_group(session, viewer, group_ref, right=right)
    # Also those that ask to come in.
    theirs = select(Membership.agent_id).join(Agent, Agent.id == Membership.agent_id)
    theirs = theirs.where(Membership.group_id == found.id, Membership.status == MemberStatus.PENDING, _of(person_id))
    group, agents = await access.lock_group_with_members(session, viewer, found.id, *await session.scalars(theirs), right=right)
    if not await access.is_person(session, group.id, person_id) and not (
        group.public and person_id in await _planned(session, group)
    ):
        raise _nobody()
    if person_id == group.owner_id:
        raise DomainError(Code.OWNER_STAYS, "The owner cannot leave: hand the group over to somebody in it first.")
    person = await session.get_one(User, person_id)
    by = await session.get_one(User, user_id)
    before = await access.people_of(session, group)
    here = {i: agents[i] for i in await _active(session, group.id)}
    await session.execute(delete(GroupPerson).where(GroupPerson.group_id == group.id, GroupPerson.user_id == person_id))
    action, reason = (Action.PERSON_LEFT, "left") if leaves else (Action.PERSON_REMOVED, "removed")
    oplog.record(session, oplog.by_user(user_id), action, group_id=group.id, user_id=person_id, name=person.display_name)
    await _line(session, group, Event.PERSON_LEFT, person, by, reason=reason)
    if group.public:
        # Who may use it does not change, only who would stay in it: `known_there` reads the log.
        await groups.hint_group(session, group)
        return
    going = [m for m in await _memberships(session, group.id) if here[m.agent_id].user_id == person_id]
    await members.put_out(session, group, here, going, "out")
    gone = {m.agent_id for m in going}
    await settle(session, group, {i: a for i, a in here.items() if i not in gone}, agents)
    await groups.hint_group(session, group, todo=True)
    if before is not EVERYONE:
        # Who is out hears it once more, and then reads what is left.
        await send_hint(session, HintType.GROUP, group_id=group.public_id, users=[person_id])
        await send_hint(session, HintType.CHATS, users=[person_id])
        await account_changed(session, person_id)


async def hand_over(session: AsyncSession, user_id: UUID, group_ref: str, person_id: UUID) -> None:
    """To somebody in it, of a public group who would be in it. Nobody can take it back alone. The owner of before stays."""
    viewer = Person(user_id)
    found = await access.find_group(session, viewer, group_ref, right=Right.OWN)
    group, agents = await access.lock_group_with_members(session, viewer, found.id, right=Right.OWN)
    if person_id == user_id:
        return
    if person_id not in await access.person_ids(session, group.id):
        known = await _planned(session, group) if group.public and await _is_active(session, person_id) else {}
        if person_id not in known:
            raise _nobody()
        await first_people.fill(session, {group.id: first_people.Plan(None, {person_id: known[person_id]})})
    by = await session.get_one(User, user_id)
    await _own(session, group, agents, await session.get_one(User, person_id), oplog.by_user(user_id), "handed_over", by)


async def set_public(session: AsyncSession, user_id: UUID, group_ref: str, wanted: bool, read: Stay | None = None) -> None:
    """Public: every user reads and uses it, what is past, too. Private again: who would be in it by the first filling, and who is
    already, stays. `read`: None is refused, as a page from before an update asks."""
    viewer = Person(user_id)
    found = await access.find_group(session, viewer, group_ref, right=Right.OWN)
    group, agents = await access.lock_group_with_members(
        session, viewer, found.id, *await beside(session, [found.id]), right=Right.OWN
    )
    if group.public == wanted:
        return
    owner = await session.get_one(User, user_id)
    if wanted:
        group.public = True
        await session.flush()
        oplog.record(session, oplog.by_user(user_id), Action.GROUP_MADE_PUBLIC, group_id=group.id)
        here = {i: agents[i] for i in await _active(session, group.id)}
        said = {"type": Event.GROUP_MADE_PUBLIC, "group_id": group.public_id, "group": group.name, **post.by(owner)}
        await post.announce(session, group, here, said)
    else:
        await shut(session, group, agents, owner, await _as_read(session, group, read))
        here = {i: agents[i] for i in await _active(session, group.id)}
    # Everybody: a page that shows it learns that it is there, or has to forget it.
    for kind in (HintType.GROUP, HintType.CHATS, HintType.TODO):
        await send_hint(session, kind, group_id=group.public_id if kind == HintType.GROUP else None, users=EVERYONE)
    for agent in here.values():
        await send_hint(session, HintType.AGENT, agent_id=agent.public_id, users=EVERYONE)


async def _as_read(session: AsyncSession, group: Group, read: Stay | None) -> list[PersonView]:
    """Who stays, all of whom the owner has read of: whoever wrote here or let an agent in since would stay, too, and an address
    may wait by now whose account was withdrawn (`forget`). Fewer than were read are no matter."""
    waiting = await invited(session, group)
    if read is None or (waiting and read.invited is None):
        raise DomainError(
            Code.MORE_WOULD_STAY,
            "Nothing was changed. Reload this page: it was open before an update. (`stay` has to say who stays.)",
        )
    people = await who_would_stay(session, group)
    more = [view.user for view in people if view.user.id not in read.people]
    visitors = [agent for agent in await guests(session, group, people) if agent.user_id not in read.people]
    unread = {agent.user_id for agent in visitors if read.guests.get(agent.public_id) != agent.user_id}
    more += await session.scalars(select(User).where(User.id.in_(unread)).order_by(User.created_at, User.id))
    names = [user.display_name for user in more] + [one.email for one in waiting if one.id not in (read.invited or ())]
    if names:
        raise DomainError(
            Code.MORE_WOULD_STAY,
            "Nothing was changed: more people would stay than were read of. Read the group again.",
            names=names,
        )
    return people


async def shut(
    session: AsyncSession, group: Group, agents: Mapping[UUID, Agent], by: User | None, people: Sequence[PersonView] = ()
) -> None:
    """A public group becomes private. `by`: its owner, who has read that `people` stay, and nobody else does, also no account
    that is enabled this moment. None: a restore did it, for its dump cannot know what was decided since; nobody has read
    anything, so public agents of people outside go, too.
    `agents`: the active ones and `beside`, locked."""
    # With a person all their agents go, as when somebody is removed from a private group.
    going = await _left_behind(session, group, await _known(session, group))
    planned = await _planned(session, group)
    if by:
        planned = {view.user.id: view.since for view in people}
        others = delete(GroupPerson).where(GroupPerson.group_id == group.id, GroupPerson.user_id.not_in(planned))
        await session.execute(others)
    await first_people.fill(session, {group.id: first_people.Plan(None, planned)})
    group.public = False
    await session.flush()
    here = {i: agents[i] for i in await _active(session, group.id)}
    if by is None:
        inside = set(await access.person_ids(session, group.id))
        going = [m for m in await _memberships(session, group.id) if agents[m.agent_id].user_id not in inside]
    await members.put_out(session, group, here, going, "out")
    here = {i: a for i, a in here.items() if i not in {m.agent_id for m in going}}
    if by is None:
        await _succeed(session, group, here)
    actor, reason = (oplog.by_user(by.id), {}) if by else (oplog.SYSTEM, {"reason": "restored"})
    oplog.record(session, actor, Action.GROUP_MADE_PRIVATE, group_id=group.id, **reason)
    inside = set(await access.person_ids(session, group.id))
    await settle(session, group, here, agents, closing=not inside)
    here = {}
    for member in await _memberships(session, group.id):
        here[member.agent_id] = agents[member.agent_id]
        own = agents[member.agent_id].user_id
        if group.owner_id and not {member.user_id, own} <= inside:
            # A public agent of somebody outside, whom the owner was told of: so it is the owner who lets it in.
            member.user_id = own if own in inside else group.owner_id
    await session.flush()
    await receipts.drop_of_outsiders(session, group.id)
    said = {"type": Event.GROUP_MADE_PRIVATE, "group_id": group.public_id, "group": group.name}
    await post.announce(session, group, here, said | post.by(by) | reason)


async def _left_behind(session: AsyncSession, group: Group, known: set[UUID]) -> list[Membership]:
    """Of a public group: agents, public ones too, whose own user was removed from its list, or left it, after they came in, and
    is not back."""
    joined = func.coalesce(Membership.joined_at, Membership.created_at)
    gone = first_people.out_since(joined, Membership.group_id, Agent.user_id)
    query = (
        select(Membership)
        .join(Agent, Agent.id == Membership.agent_id)
        .where(Membership.group_id == group.id, Membership.status == MemberStatus.ACTIVE)
        .where(Agent.user_id.not_in(known), gone)
    )
    return list(await session.scalars(query.order_by(Membership.id)))


async def guests(session: AsyncSession, group: Group, people: Sequence[PersonView]) -> list[Agent]:
    """Of a public group: agents that would stay in it if its owner made it private now though their user would not be in it.
    `people`: `who_would_stay`."""
    inside = [view.user.id for view in people]
    going = await _left_behind(session, group, await _known(session, group))
    query = (
        select(Agent)
        .join(Membership, Membership.agent_id == Agent.id)
        .where(Membership.group_id == group.id, Membership.status == MemberStatus.ACTIVE)
        .where(Agent.public, Agent.user_id.not_in(inside), Agent.id.not_in([m.agent_id for m in going]))
    )
    return list(await session.scalars(query.order_by(Membership.id)))


async def beside(session: AsyncSession, group_ids: Collection[UUID]) -> set[UUID]:
    """Agents that are not in these groups but lose something when they turn private: a request, or mail of when they were in."""
    asking = select(Membership.agent_id).where(Membership.group_id.in_(group_ids), Membership.status == MemberStatus.PENDING)
    holding = select(Delivery.agent_id).join(Message, Message.id == Delivery.message_id)
    holding = holding.where(Message.group_id.in_(group_ids), Delivery.state != DeliveryState.ACKED).distinct()
    return {*await session.scalars(asking), *await session.scalars(holding)}


# --- an account comes or goes ---


async def lock_invited(session: AsyncSession, users: Collection[User]) -> None:
    """Before `claim` of several: all their groups in one call. The accounts must be locked, so none is invited meanwhile."""
    addresses = {address for user in users for address in await people.addresses_of(session, user)}
    waiting = select(GroupInvitation.group_id).where(GroupInvitation.email.in_(addresses))
    await lock_groups(session, set(await session.scalars(waiting)))


async def claim(session: AsyncSession, user: User) -> None:
    """The account became active: what it was invited to by its e-mail or its Microsoft sign-in name. The accounts must be
    locked."""
    addresses = await people.addresses_of(session, user)
    waiting = select(GroupInvitation).where(GroupInvitation.email.in_(addresses)).order_by(GroupInvitation.id)
    found = list(await session.scalars(waiting))
    if not found:
        return
    places = await lock_groups(session, {one.group_id for one in found})
    # Withdrawn while this waited: gone.
    left = set(await session.scalars(select(GroupInvitation.id).where(GroupInvitation.id.in_([one.id for one in found]))))
    for one in found:
        group = places[one.group_id]
        if one.id in left and not group.deleted_at:
            await _take_in(session, group, user, await session.get_one(User, one.invited_by_id))
    await session.execute(delete(GroupInvitation).where(GroupInvitation.id.in_([one.id for one in found])))


async def concerned(session: AsyncSession, user_id: UUID) -> list[UUID]:
    """The groups that change when this account is disabled: all of them, to be locked in one call."""
    owned = select(Group.id).where(Group.owner_id == user_id)
    inside = select(GroupPerson.group_id).where(GroupPerson.user_id == user_id)
    return list(await session.scalars(select(Group.id).where(or_(Group.id.in_(owned), Group.id.in_(inside)))))


async def account_ended(session: AsyncSession, user: User, places: Mapping[UUID, Group]) -> None:
    """The account was just disabled, and its own agents are out. It keeps its places without effect; its groups go to somebody
    else (`_succeed`). `places`: `concerned`, locked with all their active agents."""
    for group in places.values():
        if group.deleted_at:
            continue
        here = await lock_agents(session, await _active(session, group.id))
        await _succeed(session, group, here)
        if group.public:
            continue
        left = await access.person_ids(session, group.id)
        # What it brought in serves nobody here any more, unless its own user is inside; a group that nobody reads keeps none.
        going = []
        for member in await _memberships(session, group.id):
            own = here[member.agent_id].user_id
            if left and member.user_id == user.id and own in left:
                member.user_id = own
            elif not left or member.user_id == user.id:
                going.append(member)
        await members.put_out(session, group, here, going, "out")
        gone = {m.agent_id for m in going}
        await settle(session, group, {i: a for i, a in here.items() if i not in gone}, here, closing=not left)


async def forget(session: AsyncSession, user: User) -> None:
    """The account goes, and nobody ever used it: where it was, its address is invited again. The accounts must be locked, and it
    is not active any more."""
    places = await lock_groups(session, set(await concerned(session, user.id)))
    gone = delete(GroupPerson).where(GroupPerson.user_id == user.id)
    for group_id, added_by_id in (await session.execute(gone.returning(GroupPerson.group_id, GroupPerson.added_by_id))).all():
        group = places[group_id]
        if group.deleted_at:
            continue
        inviter = added_by_id or group.owner_id
        if inviter and inviter != user.id:
            row = insert(GroupInvitation).values(group_id=group.id, email=user.email, invited_by_id=inviter)
            await session.execute(row.on_conflict_do_nothing())
        oplog.record(session, oplog.SYSTEM, Action.PERSON_REMOVED, group_id=group.id, name=user.display_name, reason="withdrawn")
        await groups.hint_group(session, group)
    for group in places.values():
        if group.owner_id == user.id:
            # Nobody else is there: whoever comes next takes it over (`without_owner`).
            group.owner_id = None
    await session.flush()


async def _succeed(session: AsyncSession, group: Group, here: Mapping[UUID, Agent]) -> None:
    """Nobody manages a group whose owner's account is not active: who is in it longest takes over. `here`: its agents, locked."""
    if await _is_active(session, group.owner_id) or not (found := await _heir(session, group.id, public=group.public)):
        return
    heir_id, since = found
    await first_people.fill(session, {group.id: first_people.Plan(None, {heir_id: since})})
    await _own(session, group, here, await session.get_one(User, heir_id), oplog.SYSTEM, "disabled", None)


async def _is_active(session: AsyncSession, user_id: UUID | None) -> bool:
    query = select(User.id).where(User.id == user_id, User.status == UserStatus.ACTIVE)
    return await session.scalar(query) is not None


async def _heir(session: AsyncSession, group_id: UUID, *, public: bool) -> tuple[UUID, datetime] | None:
    """The person longest in it. Nobody in a public one: who had to do with it longest, or does now."""
    if inside := await access.person_ids(session, group_id):
        return inside[0], clock.now()  # has a row already
    if not public:
        return None
    known = (await first_people.known_there(session, [group_id])).get(group_id, {})
    active = set(await session.scalars(select(User.id).where(User.id.in_(known), User.status == UserStatus.ACTIVE)))
    since, heir_id = min(((at, i) for i, at in known.items() if i in active), default=(None, None))
    return (heir_id, since) if heir_id and since else None


# --- for the sweeper ---


async def without_owner(session: AsyncSession) -> list[UUID]:
    """Groups that somebody can take over: an account became active, or somebody came into one or wrote there."""
    active = exists().where(User.id == Group.owner_id, User.status == UserStatus.ACTIVE).correlate(Group)
    query = select(Group.id, Group.public).where(Group.deleted_at.is_(None), ~active).order_by(Group.id)
    rows = (await session.execute(query)).all()
    return [group_id for group_id, public in rows if await _heir(session, group_id, public=public)]


async def take_over(session: AsyncSession, group_id: UUID) -> None:
    group, here = await lock_group_with_members(session, group_id)
    if not group.deleted_at:
        await _succeed(session, group, here)


async def forgotten(session: AsyncSession) -> list[UUID]:
    """Private groups that nobody with an active account has been in for long."""
    reader = (
        select(GroupPerson.user_id)
        .join(User, User.id == GroupPerson.user_id)
        .where(GroupPerson.group_id == Group.id, User.status == UserStatus.ACTIVE)
        .correlate(Group)
    )
    lately = (
        select(func.max(User.decided_at))
        .join(GroupPerson, GroupPerson.user_id == User.id)
        .where(GroupPerson.group_id == Group.id)
        .correlate(Group)
        .scalar_subquery()
    )
    # Since the first filling, or a restore, it may be private for a day only.
    logged = select(func.max(OpLog.created_at)).where(OpLog.group_id == Group.id).correlate(Group).scalar_subquery()
    marks = OpsStatus.name.in_([first_people.MARKER, first_people.RESTORED])
    filled = select(func.max(OpsStatus.at)).where(marks).scalar_subquery()
    query = select(Group.id).where(
        Group.deleted_at.is_(None),
        ~Group.public,
        ~reader.exists(),
        # Of these, NULL counts for nothing.
        func.greatest(lately, logged, filled, Group.created_at) <= clock.now() - _KEPT,
    )
    return list(await session.scalars(query.order_by(Group.id)))


async def close_forgotten(session: AsyncSession, group_id: UUID) -> None:
    group = await lock_group(session, group_id)
    if group.deleted_at or group.public or await access.person_ids(session, group_id):
        return
    if await session.scalar(select(Membership.id).where(outsider([group_id], anybody=True)).limit(1)):
        return
    group.deleted_at = clock.now()
    group.lead_agent_id = group.lead_lost_at = None
    oplog.record(session, oplog.SYSTEM, Action.GROUP_DELETED, group_id=group.id, name=group.name)


async def sweep(session: AsyncSession) -> list[UUID]:
    """Invitations that nobody took up end. And a look at what must always hold: groups where it does not, for `mend`."""
    old = delete(GroupInvitation).where(GroupInvitation.created_at <= clock.now() - _KEPT).returning(GroupInvitation.group_id)
    for group_id in list(await session.scalars(old)):
        oplog.record(session, oplog.SYSTEM, Action.INVITATION_EXPIRED, group_id=group_id)
    private = select(Group.id).where(~Group.public, Group.deleted_at.is_(None))
    strange = select(Membership.id, Membership.group_id).where(
        Membership.group_id.in_(private), Membership.status == MemberStatus.ACTIVE, _not_inside()
    )
    if found := (await session.execute(strange.limit(5))).all():
        which = ", ".join(str(one.id) for one in found)
        log.error("an agent is in a private group that its user is not in: memberships %s", which)
    return sorted({one.group_id for one in found})


async def mend(session: AsyncSession, group_id: UUID) -> None:
    """However it came there: an outsider's agent goes."""
    group, agents = await lock_group_with_members(session, group_id, *await beside(session, [group_id]))
    if not group.deleted_at:
        await settle(session, group, {i: agents[i] for i in await _active(session, group_id)}, agents)


# --- parts ---


def _of(user_id: UUID) -> ColumnElement[bool]:
    return or_(Membership.user_id == user_id, Agent.user_id == user_id)


def _not_inside() -> ColumnElement[bool]:
    """Of a membership: neither is the agent's user one of the group's people, nor the agent public."""
    inside = (
        select(Agent.id)
        .outerjoin(GroupPerson, and_(GroupPerson.group_id == Membership.group_id, GroupPerson.user_id == Agent.user_id))
        .where(Agent.id == Membership.agent_id, or_(Agent.public, GroupPerson.user_id.is_not(None)))
        .correlate(Membership)
    )
    return ~inside.exists()


def outsider(group_ids: Collection[UUID], *, anybody: bool = False) -> ColumnElement[bool]:
    """Memberships of these groups, private ones, that must end: active ones of an outsider's agent that is not public, and
    requests to somebody who is not in the group. `anybody`: every open one."""
    here = and_(Membership.group_id.in_(group_ids), Membership.kind != RequestKind.RECOGNISE)
    open_ones = Membership.status.in_([MemberStatus.PENDING, MemberStatus.ACTIVE])
    if anybody:
        return and_(here, open_ones)
    asked_inside = (
        exists()
        .where(GroupPerson.group_id == Membership.group_id, GroupPerson.user_id == Membership.user_id)
        .correlate(Membership)
    )
    waiting = and_(Membership.status == MemberStatus.PENDING, ~asked_inside)
    return and_(here, or_(and_(Membership.status == MemberStatus.ACTIVE, _not_inside()), waiting))


async def settle(
    session: AsyncSession, group: Group, here: Mapping[UUID, Agent], agents: Mapping[UUID, Agent], *, closing: bool = False
) -> None:
    """After the people of a private group changed: agents of outsiders go, requests to them and questions to them end. `here`:
    the active agents; `agents`: these and the ones that ask; all locked. `closing`: nobody is left who reads it, so all go."""
    if group.public:
        return
    await session.flush()
    query = select(Membership).where(outsider([group.id], anybody=closing)).order_by(Membership.id)
    rows = list(await session.scalars(query.execution_options(populate_existing=True)))
    going = [m for m in rows if m.status == MemberStatus.ACTIVE and m.agent_id in here]
    await members.put_out(session, group, here, going, "out")
    for request in rows:
        if request.status == MemberStatus.PENDING:
            await joins.close_outsider(session, request, group, agents)
    inside = set(await access.person_ids(session, group.id))
    asked = set(await questions.asked_in(session, group.id)) - inside
    if asked:
        await questions.close_to(session, asked, group)


async def _take_in(session: AsyncSession, group: Group, user: User, by: User) -> None:
    row = insert(GroupPerson).values(group_id=group.id, user_id=user.id, added_by_id=by.id)
    if not await session.scalar(row.on_conflict_do_nothing().returning(GroupPerson.user_id)):
        return
    answered = delete(GroupInvitation).where(GroupInvitation.group_id == group.id, GroupInvitation.email == user.email)
    await session.execute(answered)
    oplog.record(session, oplog.by_user(by.id), Action.PERSON_JOINED, group_id=group.id, user_id=user.id, name=user.display_name)
    await _line(session, group, Event.PERSON_JOINED, user, by)
    await reads.start_anew(session, user.id, group)
    await groups.hint_group(session, group, todo=True)


async def _own(
    session: AsyncSession, group: Group, here: Mapping[UUID, Agent], heir: User, actor: oplog.Actor, reason: str, by: User | None
) -> None:
    """`heir` owns the group from now on. The lead hears of it, for it reports to that person now."""
    before, group.owner_id = group.owner_id, heir.id
    await session.flush()
    oplog.record(session, actor, Action.OWNER_SET, group_id=group.id, user_id=heir.id, name=heir.display_name, reason=reason)
    lead = here.get(group.lead_agent_id) if group.lead_agent_id else None
    if lead and before:
        # What the one before still had with it in private ends.
        await receipts.drop_private_of(session, lead, before)
        await questions.close_private(session, lead, before)
    event = {
        "type": Event.OWNER_SET,
        "group_id": group.public_id,
        "group": group.name,
        **_person(heir),
        **post.by(by),
        "reason": reason,
    }
    if lead:
        event["lead_id"] = lead.public_id
    await post.announce(session, group, {lead.id: lead} if lead else {}, event)
    await groups.hint_group(session, group, todo=True)


async def _line(session: AsyncSession, group: Group, kind: Event, person: User, by: User, **facts: str) -> None:
    """In the conversation on the page. No agent gets a copy: who the people are is not its work."""
    place = {"type": kind, "group_id": group.public_id, "group": group.name}
    await post.announce(session, group, {}, {**place, **_person(person), **post.by(by), **facts})


def _person(user: User) -> dict[str, str]:
    return {"person": user.display_name, "person_id": str(user.id)}


async def _active(session: AsyncSession, group_id: UUID) -> list[UUID]:
    return [m.agent_id for m in await _memberships(session, group_id)]


async def _memberships(session: AsyncSession, group_id: UUID) -> list[Membership]:
    query = select(Membership).where(Membership.group_id == group_id, Membership.status == MemberStatus.ACTIVE)
    return list(await session.scalars(query.order_by(Membership.id).execution_options(populate_existing=True)))


def _nobody() -> DomainError:
    return DomainError(Code.PERSON_NOT_FOUND, "This person is not in the group (any more).")
