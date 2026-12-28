"""An agent for everybody: "public" is on or off for any agent, and every active user may bring a public one into a group and
take it out (section 2, "Public agents")."""

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.db import lock_agent
from app.errors import Code, DomainError
from app.events import HintType, send_hint
from app.models import Agent, AgentKind, Membership, MemberStatus, User, UserStatus
from app.services import checks, groups, joins, members, names, oplog, post, public, standing
from app.services.oplog import Action
from app.texts import Event


async def set_public(session: AsyncSession, user_id: UUID, agent_ref: str, wanted: bool) -> Agent:
    """By its own user or an administrator, at once for everybody. Off: it leaves the groups that others brought it into;
    those its own user let it into stay, and so does what was written."""
    await standing.lock(session)
    agent = await _find(session, agent_ref)
    user = await session.get_one(User, user_id)
    if not members.may_manage(user, agent):
        raise DomainError(Code.FORBIDDEN, "Only the agent's own user or an administrator can change this.")
    if agent.approved_at is None:
        raise DomainError(Code.NOT_APPROVED, "Approve one of the agent's requests first.")
    if agent.removed_at:
        raise DomainError(Code.AGENT_REMOVED, "This agent was removed.")
    if wanted:
        agent = await lock_agent(session, agent.id)
    else:
        ended = await members.end_all(session, [agent.id], MemberStatus.KICKED, "taken_out", by=user, brought_in=True)
        agent = ended[agent.id]
    if agent.kind == AgentKind.STANDING:
        await standing.take_over(session, agent, user)
    if agent.public == wanted:
        return agent
    if wanted:
        owner = await session.get_one(User, agent.user_id, populate_existing=True)
        if owner.status != UserStatus.ACTIVE:
            # Its session could never answer.
            raise DomainError(Code.USER_STATE, "The account of this agent's user is not active.", status=owner.status)
        await public.publish(session, agent, user)
    else:
        await public.close(session, agent, user)
    await session.flush()
    await send_hint(session, HintType.AGENT, agent_id=agent.public_id)
    # Whoever has a private chat with it: it can be written to, or no longer.
    await send_hint(session, HintType.CHATS)
    await send_hint(session, HintType.TODO)
    return agent


async def add_to_group(session: AsyncSession, user_id: UUID, group_ref: str, agent_ref: str) -> Membership:
    """A public agent by any user, without an approval; one that runs without a session and is not public by its own user, for
    it cannot ask itself. Adding it again changes nothing."""
    await standing.lock(session)
    agent = await _find(session, agent_ref)
    if not agent.public and not (agent.kind == AgentKind.STANDING and agent.user_id == user_id):
        raise DomainError(Code.INVALID_TARGET, "This agent is not public: it joins a group when its own user tells it to.")
    group, agents = await groups.lock_live_with_members(session, (await groups.resolve(session, group_ref)).id, agent.id)
    if agent.disabled_at:
        raise DomainError(Code.AGENT_DISABLED, "An administrator disabled this agent.")
    if member := await groups.membership(session, group.id, agent.id):
        if member.status == MemberStatus.ACTIVE:
            return member
        # It asked its own user for this very group.
        await joins.withdraw(session, member, group)
        await session.flush()
    if agent.kind == AgentKind.STANDING:
        await standing.take_name(session, group, agents, agent)
        name, own_name = agent.name, None
    else:
        # As at a join: who is there keeps the name.
        name = await names.free(session, agent.name, group.id)
        own_name = await names.free(session, agent.own_name, group.id) if agent.own_name else None
    user = await session.get_one(User, user_id)
    member = Membership(
        group_id=group.id,
        agent_id=agent.id,
        user_id=user.id,
        name=name,
        own_name=own_name,
        status=MemberStatus.ACTIVE,
        joined_at=clock.now(),
    )
    session.add(member)
    await session.flush()
    oplog.record(
        session, oplog.by_user(user_id), Action.MEMBER_ADDED, group_id=group.id, agent_id=agent.id, user_id=user_id, name=name
    )
    # From the hub, with the person as data: as a user's words the group's name would be part of an instruction.
    event = {
        "type": Event.ADDED,
        "group_id": group.public_id,
        "group": group.name,
        "agent_id": agent.public_id,
        "name": name,
        "by": user.display_name,
        "by_email": user.email,
        **await groups.lead_fields(session, group),
    }
    if agent.kind == AgentKind.SESSION:
        event["session"] = True  # `texts.for_agents`
    await post.announce(session, group, agents, event)
    await groups.hint_group(session, group)
    await send_hint(session, HintType.AGENT, agent_id=agent.public_id)
    await send_hint(session, HintType.TODO)
    return member


async def take_out(session: AsyncSession, user_id: UUID, group_ref: str, agent_ref: str) -> Membership:
    """A public agent, by any user, online or not. Any other: `members.kick`."""
    agent = await _find(session, agent_ref)
    if not agent.public and agent.kind != AgentKind.STANDING:
        raise DomainError(Code.INVALID_TARGET, "This agent is not public: its own user removes it, or it leaves itself.")
    return await members.kick(session, user_id, group_ref, agent_ref)


async def _find(session: AsyncSession, agent_ref: str) -> Agent:
    agent = await session.scalar(select(Agent).where(Agent.public_id == checks.ref(agent_ref)))
    if agent is None:
        raise DomainError(Code.AGENT_NOT_FOUND, "There is no such agent.")
    return agent
