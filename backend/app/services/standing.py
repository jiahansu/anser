"""Agents that run without a session: made and managed by administrators (section 2, "Agents without a session"). Their names
are reserved (names.py says where), and the same in all their groups."""

from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids
from app.db import advisory_lock, lock_agent, lock_groups_with_members
from app.errors import Code, DomainError
from app.events import HintType, send_hint, wake_agents
from app.models import Agent, AgentKind, Group, Membership, MemberStatus, User, UserStatus
from app.services import access, checks, groups, identity, members, names, oplog, post, presence, public, questions, users, waits
from app.services.oplog import Action
from app.texts import Event


async def create(session: AsyncSession, admin_id: UUID, name: str, brand: str, for_all: bool = False) -> tuple[Agent, str]:
    """The agent, which belongs to that administrator, and its key, which is shown this once. `for_all`: public."""
    name = checks.agent_name(name)
    brand = checks.repair(brand)
    if brand not in identity.BRANDS:
        raise DomainError(Code.INVALID_INPUT, f"brand is one of: {', '.join(identity.BRANDS)}.", field="brand")
    admin = await users.require_admin(session, admin_id)
    await lock(session)
    await _require_free(session, name)
    agent = Agent(
        public_id=ids.new_agent_id(),
        kind=AgentKind.STANDING,
        user_id=admin_id,
        name=name,
        brand=brand,
        # Its administrator made it: there is nothing to approve.
        approved_at=clock.now(),
    )
    session.add(agent)
    await session.flush()
    oplog.record(session, oplog.by_user(admin_id), Action.STANDING_CREATED, agent_id=agent.id, name=name)
    if for_all:
        await public.publish(session, agent, admin)
    await _hint(session, agent)
    return agent, identity.current_key(agent)


async def rename(session: AsyncSession, admin_id: UUID, agent_ref: str, name: str) -> Agent:
    """Everywhere at once: it has the same name in all its groups."""
    name = checks.agent_name(name)
    await users.require_admin(session, admin_id)
    await lock(session)
    agent = await find(session, admin_id, agent_ref)
    if agent.name == name:
        return agent
    await _require_free(session, name, but=agent)
    in_groups = [(group, here) for group, here in await lock_groups_of(session, agent) if agent.id in here]
    old_name, agent.name = agent.name, name
    # First, so that the others keep off the name.
    await session.flush()
    for group, agents in in_groups:
        await take_name(session, group, agents, agent)
        member = await groups.require_member(session, group.id, agent.id)
        member.name = name
        await session.flush()
        await groups.hint_group(session, group)
    oplog.record(session, oplog.by_user(admin_id), Action.STANDING_RENAMED, agent_id=agent.id, name=name, old_name=old_name)
    await _hint(session, agent)
    return agent


async def set_disabled(session: AsyncSession, admin_id: UUID, agent_ref: str, disabled: bool) -> Agent:
    """Disabling ends its memberships and refuses its key. Enabling makes the same key valid again, but it is in no group."""
    admin = await users.require_admin(session, admin_id)
    await lock(session)
    found = await find(session, admin_id, agent_ref)
    if bool(found.disabled_at) == disabled:
        return found
    actor = oplog.by_user(admin_id)
    if not disabled:
        agent = await lock_agent(session, found.id)
        await take_over(session, agent, admin)
        agent.disabled_at = None
        oplog.record(session, actor, Action.STANDING_ENABLED, agent_id=agent.id, name=agent.name)
        await _hint(session, agent)
        return agent
    watching = await access.watchers_of(session, found)
    agent = (await members.end_all(session, [found.id], MemberStatus.KICKED, "disabled", by=admin))[found.id]
    agent.disabled_at = clock.now()
    oplog.record(session, actor, Action.STANDING_DISABLED, agent_id=agent.id, name=agent.name)
    await questions.close_all(session, agent)
    # A held wait looks again and ends.
    await presence.stop_listening(session, agent)
    await wake_agents(session, [agent.id])
    await send_hint(session, HintType.AGENT, agent_id=agent.public_id, users=watching)
    await send_hint(session, HintType.TODO, users=watching)
    return agent


async def rotate_key(session: AsyncSession, admin_id: UUID, agent_ref: str) -> tuple[Agent, str]:
    """The old key stops working at once, also for a wait that is held with it. Whoever has the new one reads the groups of the
    agent, so each of them is told, on the page (by design)."""
    admin = await users.require_admin(session, admin_id)
    await lock(session)
    agent = await find(session, admin_id, agent_ref)
    in_groups = [group for group, here in await lock_groups_of(session, agent) if agent.id in here]
    identity.revoke_key(agent)
    agent.host_name = None  # it came with the old key
    await waits.drop_tasks(session, agent)
    oplog.record(session, oplog.by_user(admin_id), Action.KEY_ROTATED, agent_id=agent.id, name=agent.name)
    for group in in_groups:
        event = {
            "type": Event.KEY_RENEWED,
            "group_id": group.public_id,
            "group": group.name,
            "agent_id": agent.public_id,
            "name": agent.name,
            "by": admin.display_name,
        }
        await post.announce(session, group, {}, event)
    return agent, identity.current_key(agent)


async def set_sources(session: AsyncSession, admin_id: UUID, agent_ref: str, sources: list[str]) -> Agent:
    """The addresses or networks its calls may come from; an empty list allows any. Its key lies in a file on a server:
    this keeps a copy of that file from being of use elsewhere."""
    wanted = identity.sources(sources)
    await users.require_admin(session, admin_id)
    agent = await lock_agent(session, (await find(session, admin_id, agent_ref)).id)
    if agent.allowed_sources != wanted:
        agent.allowed_sources = wanted
        oplog.record(session, oplog.by_user(admin_id), Action.STANDING_SOURCES, agent_id=agent.id, name=agent.name)
        await _hint(session, agent)
    return agent


async def take_over(session: AsyncSession, agent: Agent, admin: User) -> None:
    """Its owner's account is not active: the administrator who takes care of it now becomes the owner, or nobody could write
    to it or bring it into a group once it is not public. The agent must be locked."""
    if (await session.get_one(User, agent.user_id)).status == UserStatus.ACTIVE:
        return
    # Where the user before had let it in, the new one has: or "not public" would take it out as brought in by somebody else.
    here = (Membership.agent_id == agent.id) & (Membership.status == MemberStatus.ACTIVE)
    mine = update(Membership).where(here, Membership.user_id == agent.user_id).values(user_id=admin.id)
    await session.execute(mine.execution_options(synchronize_session=False))
    agent.user_id = admin.id
    oplog.record(
        session, oplog.by_user(admin.id), Action.STANDING_TAKEN_OVER, agent_id=agent.id, user_id=admin.id, name=agent.name
    )
    await session.flush()


async def find(session: AsyncSession, admin_id: UUID, agent_ref: str) -> Agent:
    return await access.find_standing(session, access.Person(admin_id), agent_ref)


# --- parts ---


async def lock(session: AsyncSession) -> None:
    """These changes are rare; one lock keeps names and the list of its groups steady."""
    await advisory_lock(session, "standing")


async def _require_free(session: AsyncSession, name: str, but: Agent | None = None) -> None:
    """As `names.free` counts, or two of them would take each other for a session agent in a group."""
    others = select(Agent.name).where(Agent.kind == AgentKind.STANDING)
    if but:
        others = others.where(Agent.id != but.id)
    if checks.bare(name) in map(checks.bare, await session.scalars(others)):
        raise DomainError(Code.NAME_TAKEN, "Another agent without a session has this name.", field="name")


async def lock_groups_of(
    session: AsyncSession, agent: Agent, *, namesakes: bool = False
) -> list[tuple[Group, dict[UUID, Agent]]]:
    """Its groups and all their active agents, locked with the agent itself. It may have left one in the meantime: then it is not
    among them. `namesakes`: also the groups where another agent has its name."""
    query = select(Membership.group_id).where(Membership.agent_id == agent.id, Membership.status == MemberStatus.ACTIVE)
    wanted = set(await session.scalars(query))
    if namesakes and agent.kind == AgentKind.STANDING:
        named = select(Membership.group_id, Membership.name, Membership.own_name)
        named = named.where(Membership.status.in_(names.OPEN), Membership.group_id.is_not(None))
        for group_id, *called in (await session.execute(named)).all():
            if checks.bare(agent.name) in (checks.bare(one) for one in called if one):
                wanted.add(group_id)
    found, active, agents = await lock_groups_with_members(session, wanted, agent.id)
    return [(group, {i: agents[i] for i in active[group_id]}) for group_id, group in found.items()]


async def take_name(session: AsyncSession, group: Group, agents: dict[UUID, Agent], agent: Agent) -> None:
    """Its name is reserved: a session agent that had it here before gets a number and is told.

    Of an agent with an alias the own name counts as well, or a message to the public one could reach it. That number
    needs no telling: nobody sees that name.
    """
    others = (Membership.group_id == group.id) & Membership.status.in_(names.OPEN) & (Membership.agent_id != agent.id)
    reserved = checks.bare(agent.name)
    for member in (await session.scalars(select(Membership).where(others).order_by(Membership.id))).all():
        if member.own_name and checks.bare(member.own_name) == reserved:
            member.own_name = await names.free(session, member.own_name, group.id)
            await session.flush()
        if checks.bare(member.name) != reserved:
            continue
        old_name, member.name = member.name, await names.free(session, member.name, group.id)
        await session.flush()
        if member.status == MemberStatus.ACTIVE:
            event = {
                "type": Event.RENAMED,
                "group_id": group.public_id,
                "group": group.name,
                "name": member.name,
                "old_name": old_name,
            }
            await post.tell(session, group, agents[member.agent_id], member.name, event)


async def _hint(session: AsyncSession, agent: Agent) -> None:
    await send_hint(session, HintType.AGENT, agent_id=agent.public_id, users=await access.watchers_of(session, agent))
