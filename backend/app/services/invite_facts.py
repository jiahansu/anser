"""What a request to bring in new agents is now, and what its invitations are (services/invites.py): read only. Apart from that
module, because an inbox gives the invitations out (`lines`) and joins depend on the inbox."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, NamedTuple
from uuid import UUID

from sqlalchemy import ColumnElement, Row, Select, and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app import clock, ids, texts
from app.models import (
    Agent,
    AgentInvite,
    Group,
    InviteRequest,
    InviteStatus,
    Launcher,
    LaunchRun,
    Membership,
    MemberStatus,
    RunKind,
    RunState,
    User,
    UserStatus,
)
from app.services import access, people
from app.services.access import Person
from app.services.launcher_words import CLIS
from app.settings import get_settings
from app.texts import Event

OPEN = (InviteStatus.PENDING, InviteStatus.APPROVED)
Found = tuple[InviteRequest, Membership, Agent, User, Group]


class Invited(NamedTuple):
    invite: AgentInvite
    agent_id: str | None  # public id of the one that came
    name: str  # which it has, or was asked for
    run: LaunchRun | None = None  # where a launcher is asked to open it, or was

    @property
    def opened(self) -> bool:
        """By a launcher, or nobody: not by the agent that asked."""
        return self.run is not None and self.run.state != RunState.HANDED


class Closed(NamedTuple):
    """An agent that is no session now, to be opened again on the computer of the one that asked."""

    run: LaunchRun
    agent: Agent
    name: str
    member: bool  # of that group, now


@dataclass(frozen=True, slots=True)
class InviteView:
    request: InviteRequest
    status: InviteStatus  # now, whether the sweeper came by or not
    agent: Agent  # that asks
    name: str  # of it in the group
    group: Group
    invited: list[Invited]
    closed: list[Closed]
    computer: str | None  # where a launcher opens some of them

    def called(self, *, missing: bool = False, to_group: bool = False) -> list[str]:
        """Those asked for. `missing`: only who has not come. `to_group`: everybody in the group reads it, so without a closed one
        that is not in it."""
        new = [one.invite.name for one in self.invited if not (missing and one.agent_id)]
        closed = [one for one in self.closed if one.member or not to_group]
        return new + [one.name for one in closed if not (missing and one.run.told_at)]


def requests() -> Select[*Found]:
    return (
        select(InviteRequest, Membership, Agent, User, Group)
        .join(Membership, Membership.id == InviteRequest.membership_id)
        .join(Agent, Agent.id == Membership.agent_id)
        .join(User, User.id == InviteRequest.user_id)
        .join(Group, Group.id == Membership.group_id)
    )


def alive() -> ColumnElement[bool]:
    """Of an open request in `requests`: nothing has ended it but, perhaps, the time. `ended` in SQL."""
    epoch = or_(InviteRequest.status == InviteStatus.PENDING, InviteRequest.connect_epoch == User.connect_epoch)
    return and_(Membership.status == MemberStatus.ACTIVE, ~Agent.public, User.status == UserStatus.ACTIVE, epoch)


def waits() -> ColumnElement[bool]:
    return and_(InviteRequest.status == InviteStatus.PENDING, InviteRequest.expires_at > clock.now(), alive())


def ended(row: Row[*Found]) -> bool:
    """The agent that asked is out of the group or answers strangers now, its user is not active, or has ended the connect
    codes: signed out, or replaced them."""
    request, member, agent, user, _ = row
    epoch = request.status == InviteStatus.PENDING or request.connect_epoch == user.connect_epoch
    return not (member.status == MemberStatus.ACTIVE and not agent.public and user.status == UserStatus.ACTIVE and epoch)


def state(row: Row[*Found]) -> InviteStatus:
    """What the request is now, whether the sweeper came by or not."""
    request = row[0]
    if request.status not in OPEN:
        return InviteStatus(request.status)
    if ended(row):
        return InviteStatus.WITHDRAWN
    return InviteStatus.EXPIRED if request.expires_at <= clock.now() else InviteStatus(request.status)


async def views(session: AsyncSession, rows: Sequence[Row[*Found] | Found]) -> list[InviteView]:
    """One query for all of them."""
    asker = aliased(Membership)
    there = (
        select(Membership.name)
        # It may have been in the group before, and removed since.
        .where(
            Membership.agent_id == Agent.id, Membership.group_id == asker.group_id, Membership.joined_at >= AgentInvite.used_at
        )
        .order_by(Membership.id)
        .limit(1)
        .correlate(Agent, AgentInvite, asker)
    )
    query = (
        select(AgentInvite, Agent.public_id, there.scalar_subquery())
        .join(InviteRequest, InviteRequest.id == AgentInvite.request_id)
        .join(asker, asker.id == InviteRequest.membership_id)
        .outerjoin(Agent, Agent.id == AgentInvite.agent_id)
        .where(AgentInvite.request_id.in_([row[0].id for row in rows]))
        .order_by(AgentInvite.id)
    )
    invited: dict[UUID, list[Invited]] = {row[0].id: [] for row in rows}
    closed: dict[UUID, list[Closed]] = {row[0].id: [] for row in rows}
    computers: dict[UUID, str] = {}
    if rows:
        runs = {}
        for run, computer, closed_one, name in await session.execute(_runs(list(invited))):
            computers[run.request_id] = computer
            if run.kind == RunKind.RESUME:
                closed[run.request_id].append(Closed(run, closed_one, name or closed_one.name, name is not None))
            else:
                runs[run.invite_id] = run
        for invite, public_id, name in await session.execute(query):
            invited[invite.request_id].append(Invited(invite, public_id, name or invite.name, runs.get(invite.id)))
    return [
        InviteView(
            request,  # type: ignore[arg-type]
            state(row),
            agent,
            member.name,
            group,
            invited[request.id],
            closed[request.id],
            computers.get(request.id),
        )
        for row in rows
        for request, member, agent, _, group in (row,)
    ]


def _runs(request_ids: list[UUID]) -> Select[LaunchRun, str, Agent, str]:
    """With the name of a closed one in the group: there it is called so."""
    there = (
        select(Membership.name)
        .where(
            Membership.agent_id == LaunchRun.agent_id,
            Membership.group_id == LaunchRun.group_id,
            Membership.status == MemberStatus.ACTIVE,
        )
        .correlate(LaunchRun)
        .scalar_subquery()
    )
    return (
        select(LaunchRun, Launcher.name, Agent, there)
        .join(Launcher, Launcher.id == LaunchRun.launcher_id)
        .outerjoin(Agent, Agent.id == LaunchRun.agent_id)
        .where(LaunchRun.request_id.in_(request_ids))
        .order_by(LaunchRun.id)
    )


async def view_of(session: AsyncSession, row: Row[*Found] | Found) -> InviteView:
    return (await views(session, [row]))[0]


# --- their codes ---


def derived(tag: str, epoch: int) -> str:
    return ids.make_invite_code(get_settings().key_secret.get_secret_value(), tag, epoch)


def code_of(invite: AgentInvite, request: InviteRequest) -> str:
    assert request.connect_epoch is not None
    return derived(invite.tag, request.connect_epoch)


# --- what goes into each session ---


async def line(session: AsyncSession, invite: AgentInvite, request: InviteRequest, group: Group) -> str:
    user = await session.get_one(User, request.user_id)
    address = (await people.addresses_of(session, user))[0]
    until = f"{request.expires_at:%H:%M}"
    return texts.invitation(group.public_id, address, invite.name, code_of(invite, request), until)


async def lines(session: AsyncSession, agent: Agent, event: dict[str, Any] | None) -> dict[str, Any] | None:
    """Beside the approval, for the agent that asked alone, made anew whenever it is given out. No message, log or history has
    them. Without those that were used or that a launcher opens: two would open the same one. None once they work no more."""
    if not event or event["type"] != Event.INVITES_APPROVED:
        return None
    query = requests().where(InviteRequest.id == UUID(event["request_id"]), Membership.agent_id == agent.id)
    row = (await session.execute(query.execution_options(populate_existing=True))).one_or_none()
    if row is None or state(row) != InviteStatus.APPROVED:
        return {"new_agents": []}
    request, _, _, _, group = row
    # Each message has the lines of those that it speaks of.
    elsewhere = event.get("by_computer", [])
    return {
        "new_agents": [
            {
                "name": one.invite.name,
                "session": "running" if one.invite.running else "new",
                **({"your_user_chose" if chosen(one.run) else "as": words} if (words := said(one.run, agent)) else {}),
                "paste": await line(session, one.invite, request, group),
            }
            for one in (await view_of(session, row)).invited
            if one.agent_id is None and not one.opened and one.invite.name in event["called"] and one.invite.name not in elsewhere
        ]
    }


def said(run: LaunchRun | None, asker: Agent) -> str | None:
    """Model and effort, and the CLI where it is another than that of the agent that asked: as its user had put it, or as chosen
    on the page."""
    if run is None:
        return None
    other = CLIS.get(run.cli or "") if run.cli != asker.brand else None
    return run.said or " ".join(filter(None, (other, run.model, run.effort))) or None


def chosen(run: LaunchRun | None) -> bool:
    """On the page, in place of the words that the agent passed on."""
    return run is not None and run.said is None


# --- who brought it in ---


async def inviter_of(session: AsyncSession, viewer: Person, agent_id: UUID) -> tuple[Agent, str] | None:
    """The agent that brought this one in, and its name there, if the viewer sees it."""
    query = (
        select(Agent, Membership.name)
        .join(Membership, Membership.agent_id == Agent.id)
        .join(InviteRequest, InviteRequest.membership_id == Membership.id)
        .join(AgentInvite, AgentInvite.request_id == InviteRequest.id)
        .where(AgentInvite.agent_id == agent_id, access.sees_agent(viewer))
    )
    row = (await session.execute(query)).one_or_none()
    return (row[0], row[1]) if row else None
