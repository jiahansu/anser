"""Who is in a group that had no people so far (section 2, "The people of a group"): all groups at the first start of a release
that has private groups, one group when its owner makes it private again, and those that a restore made private.

`plan` reads only what the version before had already: `python -m app.first_people` asks it before the update
(deploy/remote.sh people).
"""

import logging
from collections.abc import Collection
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, and_, delete, func, or_, select, update
from sqlalchemy.dialects.postgresql import distinct_on, insert
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.db import Database, advisory_lock, lock_groups_with_members
from app.models import (
    ActorType,
    Agent,
    Group,
    GroupPerson,
    Membership,
    MemberStatus,
    Message,
    MessageKind,
    OpLog,
    OpsStatus,
    RequestKind,
    User,
    UserStatus,
    WebSession,
)
from app.services import group_people, receipts
from app.services.oplog import Action

# The server's own: a line that all is well shows, too.
log = logging.getLogger("uvicorn.error")

# In `ops_status`: the groups have their people. Never a second time, or whoever was removed would be back.
MARKER = "group_people"
# There too: the groups that a restore made private (deploy/host.sh, `unrepeat`), until a start has done what belongs to it.
SHUT = "groups_shut"
# And when that was, for what counts days (`group_people.forgotten`).
RESTORED = "restored"
_OUT = (Action.PERSON_REMOVED, Action.PERSON_LEFT)


@dataclass(frozen=True, slots=True)
class Plan:
    owner_id: UUID | None
    people: dict[UUID, datetime] = field(default_factory=dict)  # since when; the owner is one of them
    idle: bool = False  # nobody of them has an active account


async def known_there(session: AsyncSession, only: Collection[UUID] | None = None) -> dict[UUID, dict[UUID, datetime]]:
    """By group id, deleted ones too: who let an agent in that is there (of a deleted group: ever was), and who wrote there, since
    when. Not who only answered a question, and not the user of an agent that somebody else let in. Of who was removed, or left,
    only what came after."""
    since: dict[UUID, dict[UUID, datetime]] = {}

    joined = func.coalesce(Membership.joined_at, Membership.created_at)
    let_in = (
        select(Membership.group_id, Membership.user_id, func.min(joined))
        .join(Group, Group.id == Membership.group_id)
        .where(
            Membership.kind != RequestKind.RECOGNISE,
            Membership.joined_at.is_not(None),
            or_(Membership.status == MemberStatus.ACTIVE, Group.deleted_at.is_not(None)),
            ~out_since(joined, Membership.group_id, Membership.user_id),
        )
        .group_by(Membership.group_id, Membership.user_id)
    )
    wrote = (
        select(Message.group_id, Message.sender_user_id, func.min(Message.created_at))
        .where(
            Message.group_id.is_not(None),
            Message.sender_type == ActorType.USER,
            Message.sender_user_id.is_not(None),
            Message.kind != MessageKind.ANSWER,
            ~out_since(Message.created_at, Message.group_id, Message.sender_user_id),
        )
        .group_by(Message.group_id, Message.sender_user_id)
    )
    if only is not None:
        let_in, wrote = let_in.where(Membership.group_id.in_(only)), wrote.where(Message.group_id.in_(only))
    for query in (let_in, wrote):
        for group_id, user_id, at in (await session.execute(query)).all():
            here = since.setdefault(group_id, {})
            here[user_id] = min(at, here.get(user_id, at))
    return since


def out_since(at: ColumnElement[Any], group_id: ColumnElement[Any], user_id: ColumnElement[Any]) -> ColumnElement[bool]:
    """Of a row of the outer query: that person left the group then or later, or was removed."""
    here = and_(OpLog.group_id == group_id, OpLog.user_id == user_id, OpLog.created_at >= at)
    return select(OpLog.id).where(OpLog.action.in_(_OUT), here).correlate(Membership, Message, Agent).exists()


async def plan(session: AsyncSession) -> dict[UUID, Plan]:
    """For all groups. In it: `known_there`, and the owner: who created the group, the user of the agent that did, who appointed
    the lead of now, who let that lead in: the first whose account is active, else the active person longest in it. Nobody active:
    the first of them all the same, who finds it again when the account is enabled."""
    active = set(await session.scalars(select(User.id).where(User.status == UserStatus.ACTIVE)))
    since = await known_there(session)
    appointed = (
        select(OpLog.group_id, OpLog.actor_user_id)
        .where(OpLog.group_id.is_not(None), OpLog.action == Action.LEAD_SET)
        .ext(distinct_on(OpLog.group_id))
        .order_by(OpLog.group_id, OpLog.id.desc())
    )
    appointer = dict((await session.execute(appointed)).all())
    lead = and_(
        Membership.group_id == Group.id, Membership.agent_id == Group.lead_agent_id, Membership.status == MemberStatus.ACTIVE
    )
    rows = await session.execute(
        select(Group.id, Group.created_at, Group.created_by_user_id, Agent.user_id, Group.lead_agent_id, Membership.user_id)
        .outerjoin(Agent, Agent.id == Group.created_by_agent_id)
        .outerjoin(Membership, lead)
        .order_by(Group.id)
    )
    found: dict[UUID, Plan] = {}
    for group_id, created_at, creator, creating_agents_user, lead_id, lead_let_in_by in rows.all():
        here = since.get(group_id, {})
        longest = sorted((user_id for user_id in here if user_id in active), key=lambda one: (here[one], one))
        order = (creator or creating_agents_user, appointer.get(group_id) if lead_id else None, lead_let_in_by, *longest)
        order = (*order, *sorted(here, key=lambda one: (here[one], one)))
        owner = next((one for one in order if one in active), None) or next((one for one in order if one), None)
        if owner:
            here.setdefault(owner, created_at)
        found[group_id] = Plan(owner, here, idle=active.isdisjoint(here))
    return found


async def fill(session: AsyncSession, plans: dict[UUID, Plan]) -> None:
    """The rows of these people. Whoever is in it already stays, since the day of then."""
    rows = [
        {"group_id": group_id, "user_id": user_id, "created_at": at}
        for group_id, one in plans.items()
        for user_id, at in one.people.items()
    ]
    for start in range(0, len(rows), 1000):
        await session.execute(insert(GroupPerson).values(rows[start : start + 1000]).on_conflict_do_nothing())


@dataclass(frozen=True, slots=True)
class Filled:
    groups: int
    people: int


async def fill_once(db: Database) -> Filled | None:
    """At start, before anything is served, and only the first time. All of it or nothing. None: it was done before.

    With it ends what outsiders still had there, and every session in a browser: a page of the old release has loaded what is
    not its reader's any more."""
    at = "the plan"
    try:
        async with db.transaction() as session:
            await advisory_lock(session, MARKER)
            if await session.get(OpsStatus, MARKER):
                return None
            plans = await plan(session)
            await fill(session, plans)
            for group_id, one in plans.items():
                await session.execute(update(Group).where(Group.id == group_id).values(owner_id=one.owner_id, public=False))
            live = list(await session.scalars(select(Group.id).where(Group.deleted_at.is_(None)).order_by(Group.id)))
            asking = select(Membership.agent_id).where(Membership.group_id.in_(live), Membership.status == MemberStatus.PENDING)
            groups, active, agents = await lock_groups_with_members(session, live, *await session.scalars(asking))
            for group_id, group in groups.items():
                at = group.public_id
                # A public agent, too, serves nobody in a group that nobody reads.
                here = {i: agents[i] for i in active[group_id]}
                await group_people.settle(session, group, here, agents, closing=plans[group_id].idle)
            at = "the mail"
            await receipts.drop_of_outsiders(session)
            at = "the end"
            await session.execute(delete(WebSession))
            done = Filled(len(plans), sum(len(one.people) for one in plans.values()))
            session.add(OpsStatus(name=MARKER, at=clock.now(), detail={"groups": done.groups, "people": done.people}))
    except Exception as error:
        # One line for whoever runs the host: no name, no text, and no traceback that could quote a row.
        log.error("groups not filled: %s %s", " ".join(what(error)), at)
        raise NotFilled from None
    log.info("groups filled: %d groups, %d people", done.groups, done.people)
    return done


async def finish_restore(db: Database) -> int:
    """At start, too: a restore only sets that its groups are private, which shuts out people and not agents."""
    at = "the list"
    try:
        async with db.transaction() as session:
            await advisory_lock(session, SHUT)
            left = await session.get(OpsStatus, SHUT)
            if left is None:
                return 0
            shut = select(Group.id, Group.deleted_at).where(Group.public_id.in_(left.detail["groups"]))
            listed = (await session.execute(shut)).all()
            # Of a deleted one the record is left to read, for the same people.
            gone = await known_there(session, [group_id for group_id, deleted_at in listed if deleted_at])
            await fill(session, {group_id: Plan(None, here) for group_id, here in gone.items()})
            shut_ids = [group_id for group_id, deleted_at in listed if not deleted_at]
            beside = await group_people.beside(session, shut_ids)
            groups, _, agents = await lock_groups_with_members(session, shut_ids, *beside)
            for group in groups.values():
                at = group.public_id
                await group_people.shut(session, group, agents, None)
            # Also of the deleted ones, as at the first filling.
            await receipts.drop_of_outsiders(session)
            await session.merge(OpsStatus(name=RESTORED, at=left.at, detail={}))
            await session.delete(left)
    except Exception as error:
        log.error("groups not shut after a restore: %s %s", " ".join(what(error)), at)
        raise NotFilled from None
    log.info("groups shut after a restore: %d", len(groups))
    return len(groups)


def what(error: BaseException) -> tuple[str, str]:
    """The class of an error, and the code that the database gave it."""
    seen: BaseException | None = error
    while seen is not None:
        if code := getattr(seen, "sqlstate", None):
            return type(seen).__name__, str(code)
        seen = getattr(seen, "orig", None) or seen.__cause__
    return type(error).__name__, "-"


class NotFilled(Exception):
    """Nothing may be served: without its people a group would be open to all, or to nobody."""
