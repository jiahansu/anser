"""The alias of a session agent: a name that its user or an administrator gives it on the web page (section 2).

One for everybody and in all its groups. From then on it is `name` of the agent and of its memberships, which every reader
shows and every sender finds; what the agent calls itself stays beside it as `own_name` and still finds it.
"""

from datetime import timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import advisory_lock, lock_groups_with_members, unavailable
from app.errors import Code, DomainError
from app.events import HintType, send_hint
from app.models import Agent, AgentKind, Group, Membership, MemberStatus, User
from app.services import access, checks, groups, joins, limits, members, names, oplog, post
from app.services.oplog import Action
from app.settings import get_settings
from app.texts import Event, quoted

_HOUR = timedelta(hours=1)


async def set_alias(session: AsyncSession, user_id: UUID, agent_ref: str, alias: str | None) -> Agent:
    """`alias` None: it has none any more. So does what it calls itself, where it is called that in all its groups; where a
    group had put a number behind it, that name is an alias like any other.

    Refused when it is taken in one of the agent's groups: a person chose it, so no number is put behind it. A group that
    the agent joins later may number it, like any name there. So does a group that this user does not see: neither a refusal,
    nor whether anything changes, nor what is counted or logged may tell of it.
    """
    wanted = checks.agent_name(alias, "alias") if alias is not None else None
    viewer = access.Person(user_id)
    found = await access.find_agent(session, viewer, agent_ref)
    if found.kind == AgentKind.STANDING:
        raise DomainError(Code.INVALID_TARGET, "An agent without a session has one name everywhere: an administrator renames it.")
    if found.approved_at is None:
        raise DomainError(Code.NOT_APPROVED, "Approve one of the agent's requests before you give it an alias.")
    if found.removed_at is not None:
        raise DomainError(Code.AGENT_REMOVED, "This agent was removed: nobody reaches it any more.")
    user = await session.get_one(User, user_id)
    if not members.may_manage(user, found):
        raise DomainError(Code.FORBIDDEN, "Only the agent's own user or an administrator can give it an alias.")

    # No new request of this agent, and no new reserved name, until the commit.
    await advisory_lock(session, f"joins:{found.user_id}")
    await advisory_lock(session, "standing")
    open_here = (Membership.agent_id == found.id) & Membership.status.in_(names.OPEN)
    places = select(Membership.group_id).where(open_here, Membership.group_id.is_not(None))
    in_groups, active, agents = await lock_groups_with_members(session, await session.scalars(places), found.id)
    agent = agents[found.id]
    query = select(Membership).where(open_here).order_by(Membership.group_id, Membership.id)
    mine = (await session.scalars(query.execution_options(populate_existing=True))).all()
    if any(m.group_id and m.group_id not in in_groups for m in mine):
        # The group it asked to create was approved a moment ago; locking it now would break the order of the locks.
        raise unavailable()

    visible = set(await session.scalars(access.visible_groups(viewer).where(Group.id.in_(in_groups))))
    hidden = {m.id for m in mine if m.group_id and m.group_id not in visible}
    rows = (agent, *mine)
    seen = [row for row in rows if row.id not in hidden]
    if {row.own_name or row.name for row in seen} == {wanted}:
        wanted = None
    if wanted:
        if checks.bare(wanted) in await names.reserved(session):
            raise DomainError(Code.NAME_TAKEN, "An agent without a session has this name.", field="alias")
        for m in mine:
            if m.group_id in visible and (holder := await names.holder(session, wanted, m.group_id, agent.id)):
                raise await _taken(session, user, in_groups[m.group_id].name, holder)

    before = {row.id: (row.name, row.own_name) for row in rows}
    after = {row.id: (wanted, row.own_name or row.name) if wanted else (row.own_name or row.name, None) for row in rows}
    if all(after[row.id] == before[row.id] for row in seen):
        return agent
    for m in mine:
        if wanted and m.id in hidden and await names.holder(session, wanted, m.group_id, agent.id):
            after[m.id] = (await names.free(session, wanted, m.group_id), after[m.id][1])
    if wanted:
        await limits.hit(session, f"alias:{agent.id}", get_settings().aliases_per_agent, _HOUR, locked=True)
    had = [row.name for row in seen if row.own_name is not None and row.name != after[row.id][0]]
    agent.past_aliases = list(dict.fromkeys([*agent.past_aliases, *had]))
    for row in rows:
        row.name, row.own_name = after[row.id]
    await session.flush()
    renamed = [row for row in rows if row.name != before[row.id][0]]
    reason = "set" if wanted else "removed"
    for m in mine:
        if m not in renamed or m.status != MemberStatus.ACTIVE or m.group_id is None:
            continue
        group = in_groups[m.group_id]
        event = {
            "type": Event.ALIASED,
            "group_id": group.public_id,
            "group": group.name,
            "agent_id": agent.public_id,
            "name": m.name,
            "old_name": before[m.id][0],
            "own_name": m.own_name,
            **post.by(user),
            "reason": reason,
        }
        # Not to one without a session: each of its runs starts with nothing in mind and is given the names of now.
        told = {i: agents[i] for i in active[group.id] if agents[i].kind == AgentKind.SESSION}
        await post.announce(session, group, told, event)
        await groups.hint_group(session, group)
    for m in mine:
        if m.status == MemberStatus.PENDING:
            await joins.hint_join(session, m)
    oplog.record(
        session,
        oplog.by_user(user_id),
        Action.ALIAS_SET if wanted else Action.ALIAS_REMOVED,
        agent_id=agent.id,
        user_id=agent.user_id,
        name=agent.name,
        old_name=before[agent.id][0],  # not one of a group: its readers may be outside
    )
    await send_hint(session, HintType.AGENT, agent_id=agent.public_id, users=await access.watchers_of(session, agent))
    return agent


async def _taken(session: AsyncSession, user: User, group: str, holder: names.Holder) -> DomainError:
    """With what the page needs to say who has it, and to a user who may take it away there how: `way_out` is `alias` where
    that is enough, else `remove`."""
    other = await session.get_one(Agent, holder.agent_id)
    facts: dict[str, Any] = {"group": group, "agent": holder.name, "own_name": holder.own_name}
    if other.approved_at is not None:  # before that no page shows it
        facts["agent_id"] = other.public_id
        if members.may_manage(user, other):
            facts["way_out"] = "alias" if holder.by_alias else "remove"
    return DomainError(
        Code.NAME_TAKEN,
        f"In group {quoted(group)} this name belongs to agent {quoted(holder.name)}. Choose another.",
        field="alias",
        **facts,
    )
