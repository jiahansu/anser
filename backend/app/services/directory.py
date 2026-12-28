"""Who is where: groups, their members and lead, agents (for `group_info`, `list_groups`, `whoami` and the web lists)."""

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import Code, DomainError
from app.models import Agent, AgentKind, Group, Membership, MemberStatus, Presence, RequestKind, User
from app.services import checks, groups, identity, names, presence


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

    @property
    def lead_offline(self) -> bool:
        """A to-do from the moment it is offline; the lead stays until it is absent for much longer."""
        return self.lead is not None and self.lead.presence == Presence.OFFLINE


@dataclass(frozen=True, slots=True)
class AgentView:
    agent: Agent
    owner: User
    presence: Presence
    groups: list[tuple[Group, str]]  # where it is an active member, and its name there

    @property
    def ended(self) -> bool:
        """A session that is over: removed, or in no group any more. A public one can still be written to and brought in."""
        if self.agent.kind == AgentKind.STANDING or self.agent.public:
            return False
        return self.agent.removed_at is not None or not self.groups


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


async def list_groups(session: AsyncSession, only: Collection[UUID] | None = None, *, deleted: bool = False) -> list[GroupView]:
    """Groups by name. `deleted`: also those that were deleted, whose record can still be read."""
    query = select(Group).order_by(func.lower(Group.name), Group.id)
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
    leads = {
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
    pausers = {g.paused_by_user_id for g in found if g.paused_by_user_id}
    paused_by = {u.id: u for u in await session.scalars(select(User).where(User.id.in_(pausers)))} if pausers else {}
    return [
        GroupView(g, *counts.get(g.id, (0, 0)), lead=leads.get(g.id), paused_by=_get(paused_by, g.paused_by_user_id))
        for g in found
    ]


def _get[T](found: dict[UUID, T], key: UUID | None) -> T | None:
    return found.get(key) if key else None


async def group_view(
    session: AsyncSession, group_ref: str, *, member_id: UUID | None = None, deleted_ok: bool = False
) -> GroupView:
    """`deleted_ok`: for the web, where a deleted group is still shown, read-only (`group.deleted_at`)."""
    group = await groups.resolve(session, group_ref, member_id=member_id, deleted_ok=deleted_ok)
    return (await list_groups(session, [group.id], deleted=deleted_ok))[0]


async def list_groups_for_agent(session: AsyncSession, agent_id: UUID) -> list[tuple[GroupView, MemberStatus | None]]:
    """The agent's own groups with its status in each. An agent that is in some group now also sees all others (None)."""
    await identity.require_approved(session, agent_id)
    mine = {own.group.id: own.status for own in await own_groups(session, agent_id) if own.group}
    sees_all = MemberStatus.ACTIVE in mine.values()
    return [(view, mine.get(view.group.id)) for view in await list_groups(session, None if sees_all else list(mine))]


async def group_for_agent(session: AsyncSession, agent_id: UUID, group_ref: str) -> tuple[GroupView, list[MemberView] | None]:
    """For an agent that is in some group now. The members only for one of them (None otherwise).

    Owners come without their addresses: `MemberView.owner.email` is not for agents.
    """
    await identity.require_approved(session, agent_id)
    await groups.require_active_somewhere(session, agent_id)
    view = await group_view(session, group_ref, member_id=agent_id)
    mine = await groups.membership(session, view.group.id, agent_id)
    if mine is None or mine.status != MemberStatus.ACTIVE:
        return view, None
    return view, await members(session, view.group.id)


async def own_groups(session: AsyncSession, agent_id: UUID) -> list[OwnGroup]:
    """Active and pending ones, for `whoami` and the results of waits."""
    rows = (
        await session.execute(
            select(Membership, Group)
            .outerjoin(Group, Group.id == Membership.group_id)
            .where(
                Membership.agent_id == agent_id,
                Membership.status.in_(names.OPEN),
                Membership.kind != RequestKind.RECOGNISE,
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
    *,
    text: str = "",
    state: Presence | None = None,
    kind: AgentKind | None = None,
    ended: bool = False,
    owner_id: UUID | None = None,
    only: Collection[UUID] | None = None,
) -> list[AgentView]:
    """Those that were approved at least once, by name.

    Without `only`: no disabled ones, and sessions that are over (`AgentView.ended`) only with `ended`. `text`: in the name or the
    agent's own, one of them in a group, the id or the owner.
    """
    query = (
        select(Agent, User)
        .join(User, User.id == Agent.user_id)
        .where(Agent.approved_at.is_not(None))
        .order_by(func.lower(Agent.name), Agent.id)
    )
    if only is not None:
        query = query.where(Agent.id.in_(only))
    else:
        query = query.where(Agent.disabled_at.is_(None))
        if not ended:
            query = query.where(_live())
    if text := checks.repair(text).strip():
        named = select(Membership.agent_id).where(
            or_(Membership.name.icontains(text, autoescape=True), Membership.own_name.icontains(text, autoescape=True))
        )
        query = query.where(
            or_(
                Agent.name.icontains(text, autoescape=True),
                Agent.own_name.icontains(text, autoescape=True),
                Agent.id.in_(named),
                Agent.public_id == text.lower(),
                User.display_name.icontains(text, autoescape=True),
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
    return await _with_groups(session, found)


def _live() -> ColumnElement[bool]:
    member = exists().where(Membership.agent_id == Agent.id, Membership.status == MemberStatus.ACTIVE)
    return or_(Agent.kind == AgentKind.STANDING, Agent.public, Agent.removed_at.is_(None) & member)


async def offline_members(session: AsyncSession, user_id: UUID) -> tuple[list[AgentView], int]:
    """For the to-do: the user's own agents that are in a group and offline, and how many of other people's are."""
    offline = [view for view in await list_agents(session, state=Presence.OFFLINE, kind=AgentKind.SESSION) if view.groups]
    own = [view for view in offline if view.agent.user_id == user_id]
    return own, len(offline) - len(own)


async def list_standing(session: AsyncSession) -> list[AgentView]:
    """All that run without a session, also the disabled ones (`agent.disabled_at`)."""
    ids = (await session.scalars(select(Agent.id).where(Agent.kind == AgentKind.STANDING))).all()
    return await list_agents(session, only=ids)


async def agent_view(session: AsyncSession, agent_ref: str) -> AgentView:
    agent_id = await session.scalar(select(Agent.id).where(Agent.public_id == checks.ref(agent_ref)))
    found = await list_agents(session, only=[agent_id]) if agent_id else []
    if not found:
        raise DomainError(Code.AGENT_NOT_FOUND, "There is no such agent.")
    return found[0]


async def _with_groups(session: AsyncSession, found: Sequence[tuple[Agent, User]]) -> list[AgentView]:
    query = (
        select(Membership.agent_id, Group, Membership.name)
        .join(Group, Group.id == Membership.group_id)
        .where(Membership.agent_id.in_([a.id for a, _ in found]), Membership.status == MemberStatus.ACTIVE)
        .order_by(func.lower(Group.name), Group.id)
    )
    of_agent: dict[UUID, list[tuple[Group, str]]] = {}
    for agent_id, group, name in await session.execute(query):
        of_agent.setdefault(agent_id, []).append((group, name))
    return [AgentView(agent, owner, presence.of(agent), of_agent.get(agent.id, [])) for agent, owner in found]
