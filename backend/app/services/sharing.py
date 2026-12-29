"""An agent for everybody: "public" is on or off for any agent, and people bring a public one into their groups and take it out
(section 2, "Public agents")."""

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.errors import Code, DomainError
from app.events import EVERYONE, HintType, send_hint
from app.models import Agent, AgentKind, Membership, MemberStatus, User, UserStatus
from app.services import access, groups, joins, members, names, oplog, post, public, standing, users
from app.services.oplog import Action
from app.texts import Event


async def set_public(session: AsyncSession, user_id: UUID, agent_ref: str, wanted: bool) -> Agent:
    """A session agent by its own user alone, for it runs on that computer; one without a session also by an administrator. At
    once for everybody. Off: it leaves the groups that others brought it into, and private ones that its user is not in; those
    its own user let it into stay, and so does what was written."""
    user = await session.get_one(User, user_id)
    agent = await _managed(session, user, agent_ref)
    if user.id != agent.user_id and not (user.is_admin and agent.kind == AgentKind.STANDING):
        raise DomainError(Code.FORBIDDEN, "Only the agent's own user can change this.")
    if agent.approved_at is None:
        raise DomainError(Code.NOT_APPROVED, "Approve one of the agent's requests first.")
    if agent.removed_at:
        raise DomainError(Code.AGENT_REMOVED, "This agent was removed.")
    await standing.lock(session)
    in_groups = await standing.lock_groups_of(session, agent, namesakes=wanted)
    agent = await session.get_one(Agent, agent.id)
    if agent.kind == AgentKind.STANDING:
        await standing.take_over(session, agent, user)
    if agent.public == wanted:
        return agent
    if wanted:
        owner = await session.get_one(User, agent.user_id, populate_existing=True)
        if owner.status != UserStatus.ACTIVE:
            # Its session could never answer.
            raise DomainError(Code.USER_STATE, "The account of this agent's user is not active.", status=owner.status)
        await public.publish(session, agent, user, [(group, here) for group, here in in_groups if agent.id in here])
        if agent.kind == AgentKind.STANDING:
            # From now on its name is reserved everywhere.
            await session.flush()
            for group, here in in_groups:
                await standing.take_name(session, group, here, agent)
                await groups.hint_group(session, group)
    else:
        await members.end_all(session, [agent.id], MemberStatus.KICKED, "taken_out", by=user, brought_in=True)
        await public.close(session, agent, user)
    await session.flush()
    # Everybody saw it, or sees it now; whoever has a private chat with it: it can be written to, or no longer.
    await send_hint(session, HintType.AGENT, agent_id=agent.public_id, users=EVERYONE)
    await send_hint(session, HintType.CHATS, users=EVERYONE)
    await send_hint(session, HintType.TODO, users=EVERYONE)
    return agent


async def add_to_group(session: AsyncSession, user_id: UUID, group_ref: str, agent_ref: str) -> Membership:
    """Without a request. One's own agent into every group that one sees: the press is the approval. A public one of somebody else
    by any user into a public group, into a private one by its owner alone, for that person reads along then. Adding it again
    changes nothing."""
    viewer = access.Person(user_id)
    found = await access.find_group(session, viewer, group_ref)
    agent = await access.find_agent(session, viewer, agent_ref)
    await standing.lock(session)
    group, agents = await access.lock_group_with_members(session, viewer, found.id, agent.id)
    # As it is now, under its lock.
    agent = agents[agent.id]
    own = agent.user_id == user_id
    if not own and not agent.public:
        raise DomainError(Code.INVALID_TARGET, "This agent is not public: only its own user brings it into a group.")
    if own:
        # Disabled while this waited for the lock: that ended all places of its agents.
        users.require_active(await session.get_one(User, user_id, populate_existing=True))
    if agent.approved_at is None:
        # Nobody has compared the code yet that says which agent this is.
        raise DomainError(Code.NOT_APPROVED, "Approve one of the agent's requests first.")
    if agent.removed_at:
        raise DomainError(Code.AGENT_REMOVED, "This agent was removed.")
    if not group.public and not own and user_id != group.owner_id:
        raise DomainError(Code.FORBIDDEN, "Only the owner of the group can bring in agents of others.")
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
        # `texts.for_agents`
        event["session"] = True
        if own:
            event["own"] = True
    await post.announce(session, group, agents, event)
    await groups.hint_group(session, group)
    await groups.hint_member(session, group, agent)
    return member


async def take_out(session: AsyncSession, user_id: UUID, group_ref: str, agent_ref: str) -> Membership:
    """A public agent, or one without a session: of a public group by any user, online or not. Any other: `members.kick`."""
    found = await access.find_group(session, access.Person(user_id), group_ref)
    agent = await access.find_member(session, found.id, agent_ref)
    if agent and not agent.public and agent.kind != AgentKind.STANDING:
        raise DomainError(Code.INVALID_TARGET, "This agent is not public: its own user removes it, or it leaves itself.")
    return await members.kick(session, user_id, group_ref, agent_ref)


async def _managed(session: AsyncSession, user: User, agent_ref: str) -> Agent:
    viewer = access.Person(user.id)
    if user.is_admin:
        try:
            return await access.find_standing(session, viewer, agent_ref)
        except DomainError as error:
            if error.code != Code.INVALID_TARGET:
                raise
    return await access.find_agent(session, viewer, agent_ref)
