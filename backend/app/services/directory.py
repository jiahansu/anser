"""Who is where: groups, their members and lead, agents (for `group_info`, `list_groups`, `whoami` and the web lists)."""

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, and_, case, exists, func, or_, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.models import Agent, AgentKind, Group, Membership, MemberStatus, Message, OpLog, Presence, RequestKind, User, UserStatus
from app.services import access, checks, groups, identity, names, presence
from app.services.access import Person, Reading, Viewer
from app.services.oplog import Action


@dataclass(frozen=True, slots=True)
class MemberView:
    agent: Agent
    owner: User
    name: str  # in this group
    own_name: str | None  # there, beside an alias
    is_lead: bool
    presence: Presence
    joined_at: datetime
    brought_in: bool  # by another user than its own

    def as_dict(self) -> dict[str, Any]:
        """For agents: whose agent each one is, by name; no addresses."""
        known = {"id": self.agent.public_id, "name": self.name, "brand": self.agent.brand, "presence": self.presence}
        more = {"own_name": self.own_name, "public": self.agent.public, "is_lead": self.is_lead}
        return known | {"owner_name": self.owner.display_name} | {name: value for name, value in more.items() if value}


@dataclass(frozen=True, slots=True)
class GroupView:
    group: Group
    member_count: int
    online_count: int  # not offline
    lead: MemberView | None
    paused_by: User | None  # who paused it by hand
    owner: User | None  # as `leads.owner_of`

    @property
    def lead_offline(self) -> bool:
        """A to-do once it is away for hours, not from the moment it is offline; it leads until it is away for days."""
        return self.lead is not None and presence.is_long_away(self.lead.agent)


@dataclass(frozen=True, slots=True)
class AgentView:
    agent: Agent
    owner: User
    presence: Presence
    groups: list[tuple[Group, str]]  # where it is an active member, and its name there: those that the viewer sees
    in_group: bool = False  # in any, seen or not
    hidden: bool = False  # `chat_partners`
    called: str | None = None  # of a hidden one: then, not now

    @property
    def ended(self) -> bool:
        """A session that is over: removed, or in no group any more. A public one can still be written to and brought in."""
        if self.hidden:
            return True
        if self.agent.kind == AgentKind.STANDING or self.agent.public:
            return False
        return self.agent.removed_at is not None or not self.in_group


@dataclass(frozen=True, slots=True)
class OwnGroup:
    """One line of an agent's own list. `group` is None while a "create and join" request is pending."""

    group: Group | None
    group_name: str
    name: str
    status: MemberStatus
    is_lead: bool
    lead_name: str | None
    lead_id: str | None  # public id
    lead_presence: Presence | None
    code: str | None = None  # of a request that waits: the agent's own, which it was given when it asked


async def members(session: AsyncSession, group_id: UUID) -> list[MemberView]:
    """Active ones: the lead first, then by time of joining."""
    query = (
        select(Membership, Agent, User, Group.lead_agent_id)
        .join(Agent, Agent.id == Membership.agent_id)
        .join(User, User.id == Agent.user_id)
        .join(Group, Group.id == Membership.group_id)
        .where(Membership.group_id == group_id, Membership.status == MemberStatus.ACTIVE)
        .order_by((Agent.id == Group.lead_agent_id).desc().nulls_last(), Membership.joined_at, Membership.id)
    )
    return [_member(m, agent, owner, is_lead=lead_id == agent.id) for m, agent, owner, lead_id in (await session.execute(query))]


def _member(m: Membership, agent: Agent, owner: User, *, is_lead: bool) -> MemberView:
    return MemberView(
        agent=agent,
        owner=owner,
        name=m.name,
        own_name=m.own_name,
        is_lead=is_lead,
        presence=presence.of(agent),
        joined_at=m.joined_at or m.created_at,
        brought_in=m.user_id != agent.user_id,
    )


async def list_groups(
    session: AsyncSession, viewer: Viewer, only: Collection[UUID] | None = None, *, deleted: bool = False
) -> list[GroupView]:
    """Groups that the viewer sees, by name. `deleted`: also those that were deleted, whose record can still be read."""
    query = select(Group).where(access.sees_group(viewer)).order_by(func.lower(Group.name), Group.id)
    if not deleted:
        query = query.where(Group.deleted_at.is_(None))
    if only is not None:
        query = query.where(Group.id.in_(only))
    found = (await session.scalars(query)).all()
    counts = {
        group_id: (total, online)
        for group_id, total, online in await session.execute(
            select(Membership.group_id, func.count(), func.count().filter(~presence.offline_clause()))
            .join(Agent, Agent.id == Membership.agent_id)
            .where(Membership.group_id.in_([g.id for g in found]), Membership.status == MemberStatus.ACTIVE)
            .group_by(Membership.group_id)
        )
    }
    leading = {
        m.group_id: _member(m, agent, owner, is_lead=True)
        for m, agent, owner in (
            await session.execute(
                select(Membership, Agent, User)
                .join(Group, (Group.id == Membership.group_id) & (Group.lead_agent_id == Membership.agent_id))
                .join(Agent, Agent.id == Membership.agent_id)
                .join(User, User.id == Agent.user_id)
                .where(Group.id.in_([g.id for g in found]), Membership.status == MemberStatus.ACTIVE)
            )
        )
    }
    wanted = {i for g in found for i in (g.paused_by_user_id, g.owner_id) if i}
    people = {u.id: u for u in await session.scalars(select(User).where(User.id.in_(wanted)))} if wanted else {}
    owners = {i: user for i, user in people.items() if user.status == UserStatus.ACTIVE}
    return [
        GroupView(
            g,
            *counts.get(g.id, (0, 0)),
            lead=leading.get(g.id),
            paused_by=_get(people, g.paused_by_user_id),
            owner=_get(owners, g.owner_id),
        )
        for g in found
    ]


def _get[T](found: dict[UUID, T], key: UUID | None) -> T | None:
    return found.get(key) if key else None


async def group_view(session: AsyncSession, viewer: Viewer, group_ref: str, *, deleted_ok: bool = False) -> GroupView:
    """`deleted_ok`: for the web, where a deleted group is still shown, read-only (`group.deleted_at`)."""
    group = await access.find_group(session, viewer, group_ref, candidates=True, deleted_ok=deleted_ok)
    found = await list_groups(session, viewer, [group.id], deleted=deleted_ok)
    if not found:  # out of it since the line above
        raise access.group_not_found()
    return found[0]


async def list_groups_for_agent(session: AsyncSession, agent_id: UUID) -> list[tuple[GroupView, MemberStatus | None]]:
    """The agent's own groups with its status in each, and the public ones (None)."""
    await identity.require_approved(session, agent_id)
    mine = {own.group.id: own.status for own in await own_groups(session, agent_id) if own.group}
    return [(view, mine.get(view.group.id)) for view in await list_groups(session, Reading(agent_id))]


async def group_for_agent(session: AsyncSession, agent_id: UUID, group_ref: str) -> tuple[GroupView, list[MemberView] | None]:
    """One of its own, or a public one while it is in some group. The members only for one of its own (None otherwise).

    Owners come without their addresses: `MemberView.owner.email` is not for agents.
    """
    await identity.require_approved(session, agent_id)
    await groups.require_active_somewhere(session, agent_id)
    view = await group_view(session, Reading(agent_id), group_ref)
    mine = await groups.membership(session, view.group.id, agent_id)
    if mine is None or mine.status != MemberStatus.ACTIVE:
        return view, None
    return view, await members(session, view.group.id)


async def own_groups(session: AsyncSession, agent_id: UUID) -> list[OwnGroup]:
    """Active and pending ones, for `whoami` and the results of waits. Without a private one that is closed to the agent now
    (`access.Reading`)."""
    seen = access.visible_groups(Reading(agent_id))
    rows = (
        await session.execute(
            select(Membership, Group)
            .outerjoin(Group, Group.id == Membership.group_id)
            .where(
                Membership.agent_id == agent_id,
                Membership.status.in_(names.OPEN),
                Membership.kind != RequestKind.RECOGNISE,
                or_(and_(Membership.status == MemberStatus.PENDING, access.open_to(agent_id)), Membership.group_id.in_(seen)),
            )
            .order_by(Membership.id)
        )
    ).all()
    lead_query = (
        select(Membership.group_id, Membership.name, Agent)
        .join(Group, (Group.id == Membership.group_id) & (Group.lead_agent_id == Membership.agent_id))
        .join(Agent, Agent.id == Membership.agent_id)
        .where(Group.id.in_([g.id for _, g in rows if g]), Membership.status == MemberStatus.ACTIVE)
    )
    leads = {group_id: (name, agent) for group_id, name, agent in await session.execute(lead_query)}

    def line(m: Membership, group: Group | None) -> OwnGroup:
        name, lead = leads.get(group.id, (None, None)) if group else (None, None)
        return OwnGroup(
            group=group,
            group_name=group.name if group else m.new_group_name or "",
            name=m.name,
            status=MemberStatus(m.status),
            is_lead=bool(group and group.lead_agent_id == agent_id),
            lead_name=name,
            lead_id=lead.public_id if lead else None,
            lead_presence=presence.of(lead) if lead else None,
            code=m.code if m.status == MemberStatus.PENDING else None,
        )

    return [line(m, group) for m, group in rows]


async def list_agents(
    session: AsyncSession,
    viewer: Person,
    *,
    text: str = "",
    state: Presence | None = None,
    kind: AgentKind | None = None,
    ended: bool = False,
    owner_id: UUID | None = None,
    only: Collection[UUID] | None = None,
    managed: bool = False,
) -> list[AgentView]:
    """Those that the viewer sees and that were approved at least once, by name. `managed`: for an administrator all that run
    without a session.

    Without `only`: no disabled ones, and sessions that are over (`AgentView.ended`) only with `ended`. `text`: in the name or the
    agent's own, one of them in a group, what it is for, the id or the owner.
    """
    query = (
        select(Agent, User, _in_a_group())
        .join(User, User.id == Agent.user_id)
        .where(Agent.approved_at.is_not(None))
        .order_by(func.lower(Agent.name), Agent.id)
    )
    seen = access.sees_agent(viewer)
    query = query.where(or_(seen, Agent.kind == AgentKind.STANDING) if managed else seen)
    if only is not None:
        query = query.where(Agent.id.in_(only))
    else:
        query = query.where(Agent.disabled_at.is_(None))
        if not ended:
            query = query.where(_live())
    if text := checks.straight(checks.repair(text).strip()):

        def holds(column: InstrumentedAttribute[str] | InstrumentedAttribute[str | None]) -> ColumnElement[bool]:
            return names.spelled(column).icontains(text, autoescape=True)

        named = select(Membership.agent_id).where(
            Membership.group_id.in_(access.visible_groups(viewer)),
            or_(holds(Membership.name), holds(Membership.own_name)),
        )
        query = query.where(
            or_(
                holds(Agent.name),
                holds(Agent.own_name),
                holds(Agent.purpose),
                Agent.id.in_(named),
                Agent.public_id == text.lower(),
                holds(User.display_name),
                User.email.icontains(text, autoescape=True),
            )
        )
    if state is not None:
        query = query.where(presence.clause() == state.value)
    if kind is not None:
        query = query.where(Agent.kind == kind)
    if owner_id is not None:
        query = query.where(Agent.user_id == owner_id)
    found = (await session.execute(query)).all()
    return await _with_groups(session, viewer, found)


def _in_a_group() -> ColumnElement[bool]:
    """Also in one that the viewer does not see: that it is in one shows, not which."""
    return exists().where(Membership.agent_id == Agent.id, Membership.status == MemberStatus.ACTIVE).correlate(Agent)


def _live() -> ColumnElement[bool]:
    return or_(Agent.kind == AgentKind.STANDING, Agent.public, Agent.removed_at.is_(None) & _in_a_group())


async def offline_members(session: AsyncSession, user_id: UUID) -> tuple[list[AgentView], int]:
    """For the to-do: the user's own agents that are in a group and offline, and how many of other people's are. Of the groups
    that the user sees. One that leads a group is not there before the group itself is (`GroupView.lead_offline`)."""
    found = await list_agents(session, Person(user_id), state=Presence.OFFLINE, kind=AgentKind.SESSION)

    def leads(view: AgentView) -> bool:
        return any(group.lead_agent_id == view.agent.id for group, _ in view.groups)

    offline = [view for view in found if view.groups and (presence.is_long_away(view.agent) or not leads(view))]
    own = [view for view in offline if view.agent.user_id == user_id]
    return own, len(offline) - len(own)


async def list_standing(session: AsyncSession, viewer: Person, *, admin: bool) -> list[AgentView]:
    """That run without a session, also the disabled ones (`agent.disabled_at`): what the viewer sees, an administrator all."""
    ids = (await session.scalars(select(Agent.id).where(Agent.kind == AgentKind.STANDING))).all()
    return await list_agents(session, viewer, only=ids, managed=admin)


async def agent_view(session: AsyncSession, viewer: Person, agent_ref: str, *, managed: bool = False) -> AgentView:
    """`managed`: as in `list_agents`, for an agent that the administrator just made or found that way."""
    agent = await (access.find_standing if managed else access.find_agent)(session, viewer, agent_ref)
    found = await list_agents(session, viewer, only=[agent.id], managed=managed)
    if not found:
        raise access.agent_not_found()
    return found[0]


async def chat_partners(session: AsyncSession, viewer: Person, agent_ids: Collection[UUID]) -> dict[UUID, AgentView]:
    """Of the viewer's private chats. One that the viewer does not see any more (`hidden`) still has its name, brand and user
    there, and nothing of what became of it."""
    seen = {view.agent.id: view for view in await list_agents(session, viewer, only=agent_ids)}
    hidden = set(agent_ids) - set(seen)
    if not hidden:
        return seen
    query = select(Agent, User).join(User, User.id == Agent.user_id)
    gone = await session.execute(query.where(Agent.id.in_(hidden), Agent.approved_at.is_not(None)))
    names = await _chat_names(session, viewer, hidden)
    return seen | {
        agent.id: AgentView(agent, owner, Presence.OFFLINE, [], hidden=True, called=names.get(agent.id, agent.public_id))
        for agent, owner in gone
    }


async def _chat_names(session: AsyncSession, viewer: Person, agent_ids: Collection[UUID]) -> dict[UUID, str]:
    """What each was called when something was last written in the viewer's private chat with it."""
    name = case((Message.sender_agent_id == Message.chat_agent_id, Message.sender_name), else_=Message.to_name)
    of_agent = or_(Message.sender_agent_id == Message.chat_agent_id, Message.to_agent_id == Message.chat_agent_id)
    query = (
        select(Message.chat_agent_id, name)
        .where(Message.chat_user_id == viewer.user_id, Message.chat_agent_id.in_(agent_ids), of_agent)
        .ext(distinct_on(Message.chat_agent_id))
        .order_by(Message.chat_agent_id, Message.id.desc())
    )
    return {agent_id: called for agent_id, called in await session.execute(query) if agent_id and called}


async def names_then(
    session: AsyncSession, viewer: Person, rows: Sequence[OpLog], agents: Mapping[UUID, Agent], *, admin: bool
) -> dict[tuple[UUID, UUID], str]:
    """For rows of the log, by row and agent: what an agent that the viewer does not see any more was called there. The name it
    has now may tell what became of it. `agents`: all of these rows."""
    named = {(row.id, agent_id): row for row in rows for agent_id in (row.agent_id, row.actor_agent_id) if agent_id}
    wanted = {agent_id for _, agent_id in named}
    seen = await access.seen_agents(session, viewer, wanted)
    if admin:
        seen |= {agent_id for agent_id in wanted if agents[agent_id].kind == AgentKind.STANDING}
    hidden = {key: row for key, row in named.items() if key[1] not in seen}
    if not hidden:
        return {}
    ids = {agent_id for _, agent_id in hidden}
    places = {row.group_id for row in hidden.values() if row.group_id}
    # The latest time it was there.
    there = select(Membership.group_id, Membership.agent_id, Membership.name).order_by(Membership.id)
    there = there.where(Membership.agent_id.in_(ids), Membership.group_id.in_(places))
    in_group = {(group_id, agent_id): name for group_id, agent_id, name in await session.execute(there)}
    in_chat = await _chat_names(session, viewer, ids)

    def then(row: OpLog, agent_id: UUID) -> str | None:
        if agent_id == row.agent_id and row.action != Action.GROUP_CREATED and "name" in row.detail:
            return str(row.detail["name"])
        return in_group.get((row.group_id, agent_id)) if row.group_id else in_chat.get(agent_id)

    return {key: then(row, key[1]) or agents[key[1]].public_id for key, row in hidden.items()}


async def _with_groups(session: AsyncSession, viewer: Person, found: Sequence[tuple[Agent, User, bool]]) -> list[AgentView]:
    if not found:
        return []
    query = (
        select(Membership.agent_id, Group, Membership.name)
        .join(Group, Group.id == Membership.group_id)
        .where(Membership.agent_id.in_([a.id for a, *_ in found]), Membership.status == MemberStatus.ACTIVE)
        .where(access.sees_group(viewer))
        .order_by(func.lower(Group.name), Group.id)
    )
    of_agent: dict[UUID, list[tuple[Group, str]]] = {}
    for agent_id, group, name in await session.execute(query):
        of_agent.setdefault(agent_id, []).append((group, name))
    return [AgentView(agent, owner, presence.of(agent), of_agent.get(agent.id, []), in_group) for agent, owner, in_group in found]
