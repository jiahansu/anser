"""Names of agents: unique in a group, over what each is called and what it calls itself, and never the name of an agent that
runs without a session. So a name finds one agent or none, whichever of the two a sender knows."""

from collections.abc import Sequence
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import Row, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Agent, AgentKind, Membership, MemberStatus
from app.services import checks

OPEN = (MemberStatus.PENDING, MemberStatus.ACTIVE)

# Of an open membership: whose it is, its name and own name, and both as the unique index counts: the database's `lower`
# is not Python's.
_Used = tuple[UUID, str, str | None, str, str | None]


@dataclass(frozen=True, slots=True)
class Holder:
    """Who has a name in a group."""

    agent_id: UUID
    name: str
    own_name: str | None  # beside an alias
    by_alias: bool  # the name is its alias, and not what it calls itself


async def free(session: AsyncSession, name: str, group_id: UUID | None = None) -> str:
    """`name` for a session agent, with a number behind it if it is taken: `-2`, `-3`. The group must be locked.

    Taken is a reserved name whatever its blanks and signs, for that agent speaks to everybody; of the others in the group,
    one that looks the same. A public session counts as the others: its name is worth no more than theirs.
    """
    kept = await reserved(session)
    here: set[str] = set()
    taken: set[str] = set()
    for _, called, own, lower, own_lower in await _used(session, group_id) if group_id else ():
        here |= {checks.look(one) for one in (called, own) if one}
        taken |= {one for one in (lower, own_lower) if one}
    candidate, number = name, 1
    while (
        checks.bare(candidate) in kept
        or checks.look(candidate) in here
        or await session.scalar(select(func.lower(candidate))) in taken
    ):
        number += 1
        suffix = f"-{number}"
        candidate = name[: checks.MAX_NAME - len(suffix)].rstrip() + suffix
    return candidate


async def holder(session: AsyncSession, name: str, group_id: UUID, but: UUID) -> Holder | None:
    """Another agent of the group that has this name, as its name or as its own. The group must be locked.

    `but`: the agent that is to get the name.
    """
    look, lowered = checks.look(name), await session.scalar(select(func.lower(name)))
    for agent_id, called, own, lower, own_lower in await _used(session, group_id):
        if agent_id == but:
            continue
        its_own = own is not None and (checks.look(own) == look or own_lower == lowered)
        if its_own or checks.look(called) == look or lower == lowered:
            return Holder(agent_id, called, own, by_alias=own is not None and not its_own)
    return None


async def own(session: AsyncSession, agent: Agent, given: str) -> str:
    """What an agent calls itself that joins under `given`: that, unless it is a name that a person or the hub gave it. It
    has read that one in a result, and it is no other name of its own; it may be another agent's alias by now."""
    aliased = select(Membership.name).where(Membership.agent_id == agent.id, Membership.own_name.is_not(None))
    had = {*agent.past_aliases, *await session.scalars(aliased), *([agent.name] if agent.own_name else [])}
    if checks.look(given) in map(checks.look, had):
        return agent.own_name or agent.name
    return given


async def reserved(session: AsyncSession) -> set[str]:
    """The names of all agents without a session, which an administrator chose, as `checks.bare` reads them."""
    return {checks.bare(one) for one in await session.scalars(select(Agent.name).where(Agent.kind == AgentKind.STANDING))}


async def _used(session: AsyncSession, group_id: UUID) -> Sequence[Row[*_Used]]:
    query = (
        select(
            Membership.agent_id,
            Membership.name,
            Membership.own_name,
            func.lower(Membership.name),
            func.lower(Membership.own_name),
        )
        .where(Membership.group_id == group_id, Membership.status.in_(OPEN))
        .order_by(Membership.id)
    )
    return (await session.execute(query)).all()
