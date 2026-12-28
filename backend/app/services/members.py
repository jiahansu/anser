"""The end of a membership: leaving, being kicked, being removed, falling silent (sections 2, 3 and 5)."""

from collections.abc import Collection, Mapping
from datetime import datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.db import lock_agent
from app.errors import Code, DomainError
from app.events import HintType, send_hint
from app.models import Agent, AgentKind, Group, Membership, MemberStatus, User, UserStatus
from app.services import checks, groups, identity, joins, oplog, post, presence, public, questions, waits
from app.services.oplog import Action
from app.texts import REASONS, Event


async def leave(session: AsyncSession, agent_id: UUID, group_ref: str) -> str:
    """Also withdraws a request that is still pending. Returns the group's name."""
    identity.refuse_standing(await session.get_one(Agent, agent_id))
    try:
        found = await groups.resolve(session, group_ref, member_id=agent_id, candidates=False)
    except DomainError as error:
        if error.code != Code.GROUP_NOT_FOUND:
            raise
        await lock_agent(session, agent_id)
        request = await joins.pending_creation(session, agent_id, checks.tidy(group_ref))
        if request is None:
            raise
        await joins.withdraw(session, request, None)
        return request.new_group_name or ""
    group, agents = await groups.lock_live_with_members(session, found.id, agent_id)
    member = await groups.membership(session, group.id, agent_id)
    if member is None:
        raise DomainError(Code.NOT_A_MEMBER, "You are not in this group.")
    if member.status == MemberStatus.PENDING:
        await joins.withdraw(session, member, group)
        return group.name
    member.status = MemberStatus.LEFT
    oplog.record(
        session,
        oplog.by_agent(agent_id),
        Action.MEMBER_LEFT,
        group_id=group.id,
        agent_id=agent_id,
        user_id=member.user_id,
        name=member.name,
    )
    rest = {i: a for i, a in agents.items() if i != agent_id}
    await post.announce(session, group, rest, {"type": Event.LEFT, **_who(group, agents[agent_id], member)})
    await _end(session, group, rest, agents[agent_id], member, "left")
    return group.name


async def kick(session: AsyncSession, user_id: UUID, group_ref: str, agent_ref: str) -> Membership:
    """Out of one group. A public agent that another user than its own brought in, and any public one without a session: by any
    user, any time. Any other: by any user while it is offline; by its own user or an administrator also while it is online.

    An agent that comes back at the same moment is either seen here, or finds itself removed.
    """
    agent_id = await session.scalar(select(Agent.id).where(Agent.public_id == checks.ref(agent_ref)))
    if agent_id is None:
        raise DomainError(Code.AGENT_NOT_FOUND, "There is no such agent.")
    group, agents = await groups.lock_live_with_members(session, (await groups.resolve(session, group_ref)).id, agent_id)
    member = await groups.membership(session, group.id, agent_id)
    if member is None or member.status != MemberStatus.ACTIVE:
        raise DomainError(Code.NOT_A_MEMBER, "The agent is not in this group.")
    agent = agents[agent_id]
    user = await session.get_one(User, user_id)
    # Who was brought in without an approval may be brought in again: none is lost.
    out = agent.kind == AgentKind.STANDING or member.user_id != agent.user_id
    if not (out and agent.public) and not presence.is_offline(agent) and not may_manage(user, agent):
        raise DomainError(
            Code.AGENT_ONLINE,
            "Others can kick this agent only while it is offline. Its own user or an administrator can remove it any time.",
        )
    member.status = MemberStatus.KICKED
    oplog.record(
        session,
        oplog.by_user(user_id),
        Action.MEMBER_REMOVED if out else Action.MEMBER_KICKED,
        group_id=group.id,
        agent_id=agent.id,
        user_id=member.user_id,
        name=member.name,
    )
    event = {
        "type": Event.REMOVED if out else Event.KICKED,
        **_who(group, agent, member),
        "by": user.display_name,
        "reason": "taken_out" if out else "kicked",
    }
    # Also to the one that goes: it reads on its return why its messages are refused.
    await post.announce(session, group, agents, event)
    await _end(session, group, {i: a for i, a in agents.items() if i != agent_id}, agent, member, "kicked")
    return member


async def remove_agent(session: AsyncSession, user_id: UUID, agent_ref: str) -> Agent:
    """A session agent, by its own user or an administrator, also while it is online: every membership ends, its key
    dies, and so do its session binding, its waits and its questions. A wrongly approved agent is gone at once."""
    found = await session.scalar(select(Agent).where(Agent.public_id == checks.ref(agent_ref)))
    if found is None:
        raise DomainError(Code.AGENT_NOT_FOUND, "There is no such agent.")
    if found.kind == AgentKind.STANDING:
        raise DomainError(
            Code.INVALID_TARGET, "An agent that runs without a session is disabled by an administrator, not removed."
        )
    user = await session.get_one(User, user_id)
    if not may_manage(user, found):
        raise DomainError(Code.FORBIDDEN, "Only the agent's own user or an administrator can remove it.")
    agents = await end_all(session, [found.id], MemberStatus.KICKED, "removed", by=user, close_requests=True)
    agent = agents[found.id]
    if agent.removed_at is None:
        agent.removed_at = clock.now()
        identity.unbind(agent)
        await public.end(session, agent)
        identity.revoke_key(agent)
        await waits.drop_tasks(session, agent)
        await presence.stop_listening(session, agent)
        await questions.close_all(session, agent)
        oplog.record(
            session, oplog.by_user(user_id), Action.AGENT_REMOVED, agent_id=agent.id, user_id=agent.user_id, name=agent.name
        )
        await send_hint(session, HintType.AGENT, agent_id=agent.public_id)
        await send_hint(session, HintType.CHATS, users=[agent.user_id])
        await send_hint(session, HintType.TODO)
    return agent


async def end_all(
    session: AsyncSession,
    agent_ids: Collection[UUID],
    status: MemberStatus,
    reason: str,
    *,
    by: User | None = None,
    close_requests: bool = False,
    told: bool = True,
    silent_before: datetime | None = None,
    brought_in: bool = False,
) -> dict[UUID, Agent]:
    """Ends every membership of these agents, in all their groups at once. Returns the agents, locked.

    `reason`: `removed`, `owner_disabled`, `disabled` (without a session), `taken_out` (no longer public) or `lapsed`. `told`:
    the groups get a system message. `close_requests`: what the agents still ask for is refused, too. `silent_before`: only
    agents that were not seen since then; the others are returned untouched. `brought_in`: only where another user than its
    own brought it in.
    """
    active_ones = [Membership.agent_id.in_(agent_ids), Membership.status == MemberStatus.ACTIVE]
    if brought_in:
        active_ones.append(Membership.user_id != select(Agent.user_id).where(Agent.id == Membership.agent_id).scalar_subquery())
    in_groups = select(Membership.group_id).where(*active_ones)
    found, active, agents = await post.lock_all_with_members(session, await session.scalars(in_groups.distinct()), *agent_ids)
    if silent_before is not None:
        agent_ids = [i for i in agent_ids if not ((seen := agents[i].last_seen_at) and seen > silent_before)]
        active_ones[0] = Membership.agent_id.in_(agent_ids)
    out = reason in REASONS[Event.REMOVED]
    actor = oplog.by_user(by.id) if by else oplog.SYSTEM
    for group in found.values():
        going = select(Membership).where(Membership.group_id == group.id, *active_ones)
        leaving = list(await session.scalars(going.order_by(Membership.id).execution_options(populate_existing=True)))
        rest = {i: agents[i] for i in active[group.id] if i not in agent_ids}
        for member in leaving:
            agent = agents[member.agent_id]
            member.status = status
            oplog.record(
                session,
                actor,
                _ENDED[status, out],
                group_id=group.id,
                agent_id=agent.id,
                user_id=member.user_id,
                name=member.name,
                reason=reason,
            )
            if told and not group.deleted_at:
                event = {
                    "type": Event.REMOVED if out else Event.KICKED,
                    **_who(group, agent, member),
                    "by": by.display_name if by else None,
                    "reason": reason,
                }
                await post.announce(session, group, rest, event)
            await _end(session, group, rest, agent, member, "lapsed" if status == MemberStatus.LAPSED else "kicked")
    if close_requests:
        waiting = select(Membership).where(Membership.agent_id.in_(agent_ids), Membership.status == MemberStatus.PENDING)
        for request in list(await session.scalars(waiting.order_by(Membership.id).execution_options(populate_existing=True))):
            request.status = MemberStatus.REJECTED
            request.ended_at = clock.now()
            await joins.hint_join(session, request)
    await session.flush()
    return agents


async def lapse(session: AsyncSession, agent_id: UUID, silent_before: datetime) -> bool:
    """For the sweeper: a session that fell silent for days leaves its groups, and is public no more: nobody should write to a
    closed terminal. Log rows, no message to the groups."""
    agents = await end_all(session, [agent_id], MemberStatus.LAPSED, "lapsed", told=False, silent_before=silent_before)
    agent = agents[agent_id]
    if agent.last_seen_at and agent.last_seen_at > silent_before:
        return False
    if agent.public:
        await public.end(session, agent)
        oplog.record(
            session, oplog.SYSTEM, Action.MADE_PRIVATE, agent_id=agent.id, user_id=agent.user_id, name=agent.name, reason="lapsed"
        )
        await session.flush()
        await send_hint(session, HintType.AGENT, agent_id=agent.public_id)
    return True


# --- parts ---

_ENDED = {
    (MemberStatus.KICKED, False): Action.MEMBER_KICKED,
    (MemberStatus.KICKED, True): Action.MEMBER_REMOVED,
    (MemberStatus.LAPSED, False): Action.MEMBER_LAPSED,
    (MemberStatus.LAPSED, True): Action.MEMBER_LAPSED,
}


def may_manage(user: User, agent: Agent) -> bool:
    """Its own user or an administrator: remove it, make it public or not."""
    return agent.user_id == user.id or (user.is_admin and user.status == UserStatus.ACTIVE)


def _who(group: Group, agent: Agent, member: Membership) -> dict[str, str]:
    return {"group_id": group.public_id, "group": group.name, "agent_id": agent.public_id, "name": member.name}


async def _end(
    session: AsyncSession, group: Group, rest: Mapping[UUID, Agent], agent: Agent, member: Membership, lead_reason: str
) -> None:
    """The status is set. `rest`: the locked members that stay. `agent`: the one that goes, locked."""
    member.ended_at = clock.now()
    await session.flush()
    if group.lead_agent_id == agent.id:
        await groups.lose_lead(session, group, rest, member.name, lead_reason)
    # What it asked in this group can no longer be answered to a member.
    await questions.close_all(session, agent, group.id)
    await groups.hint_group(session, group)
    await send_hint(session, HintType.AGENT, agent_id=agent.public_id)
    await send_hint(session, HintType.TODO)
