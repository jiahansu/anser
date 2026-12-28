"""Groups: finding, creating, renaming, their looks, pausing, deleting, and the lead (sections 2 to 5)."""

import hashlib
from collections.abc import Mapping
from datetime import timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import delete as sql_delete
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids
from app.db import lock_group
from app.errors import Code, DomainError
from app.events import HintType, send_hint
from app.models import ActorType, Agent, Group, GroupPicture, Membership, MemberStatus, Message, PauseReason, RequestKind, User
from app.services import checks, identity, limits, oplog, post, receipts
from app.services.names import OPEN
from app.services.oplog import Action, Actor
from app.settings import get_settings
from app.texts import Event


def not_found() -> DomainError:
    return DomainError(
        Code.GROUP_NOT_FOUND,
        "There is no such group, or its name does not say which one. Do not create one on your own: ask your user for the "
        "group id (g-...), or whether to create it.",
    )


async def resolve(
    session: AsyncSession, ref: str, *, member_id: UUID | None = None, candidates: bool = True, deleted_ok: bool = False
) -> Group:
    """By public id or by name, ignoring case. `member_id`: this agent's own groups win over others of the same name.

    `candidates=False`: the caller may learn nothing about groups it is not in, so a name that several of them have is
    simply not found. `deleted_ok`: by id also a deleted group, for reading its record.
    """
    ref = checks.tidy(ref)
    if ids.GROUP_ID.fullmatch(ref.lower()):
        by_id = select(Group).where(Group.public_id == ref.lower())
        group = await session.scalar(by_id if deleted_ok else by_id.where(Group.deleted_at.is_(None)))
        if group is None:
            raise not_found()
        return group
    named = select(Group).where(func.lower(Group.name) == func.lower(ref), Group.deleted_at.is_(None)).order_by(Group.id)
    found: list[Group] = []
    if member_id:
        mine = select(Membership.group_id).where(Membership.agent_id == member_id, Membership.status.in_(OPEN))
        found = list(await session.scalars(named.where(Group.id.in_(mine))))
    own = bool(found)
    found = found or list(await session.scalars(named.limit(20)))
    if not found or (len(found) > 1 and not candidates and not own):
        raise not_found()
    if len(found) > 1:
        members = dict(
            (
                await session.execute(
                    select(Membership.group_id, func.count())
                    .where(Membership.group_id.in_([g.id for g in found]), Membership.status == MemberStatus.ACTIVE)
                    .group_by(Membership.group_id)
                )
            ).all()
        )
        raise DomainError(
            Code.AMBIGUOUS_GROUP,
            "Several groups have this name. Ask your user which one is meant and use its id.",
            candidates=[
                {"id": g.public_id, "name": g.name, "members": members.get(g.id, 0), "created_at": g.created_at} for g in found
            ],
        )
    return found[0]


async def lock_live(session: AsyncSession, group_id: UUID) -> Group:
    group = await lock_group(session, group_id)
    if group.deleted_at:
        raise not_found()
    return group


async def lock_live_with_members(session: AsyncSession, group_id: UUID, *also: UUID) -> tuple[Group, dict[UUID, Agent]]:
    group, agents = await post.lock_with_members(session, group_id, *also)
    if group.deleted_at:
        raise not_found()
    return group, agents


async def membership(session: AsyncSession, group_id: UUID, agent_id: UUID) -> Membership | None:
    """The open (pending or active) membership. Reliable only while the group is locked."""
    return await session.scalar(
        select(Membership)
        .where(Membership.group_id == group_id, Membership.agent_id == agent_id, Membership.status.in_(OPEN))
        .execution_options(populate_existing=True)
    )


def _not_a_member(what: str) -> DomainError:
    return DomainError(
        Code.NOT_A_MEMBER,
        f"You are not in {what} (any more). Call join_group; your user has to approve it. (Without a session: a user adds you "
        "on the web page.)",
    )


async def require_member(session: AsyncSession, group_id: UUID, agent_id: UUID) -> Membership:
    found = await membership(session, group_id, agent_id)
    if found is None:
        raise _not_a_member("this group")
    if found.status == MemberStatus.PENDING:
        raise identity.pending_error()
    return found


async def require_active_somewhere(session: AsyncSession, agent_id: UUID) -> None:
    """For what only a current member of some group may do: see all groups, create or delete one."""
    query = select(Membership.status).where(
        Membership.agent_id == agent_id, Membership.status.in_(OPEN), Membership.kind != RequestKind.RECOGNISE
    )
    statuses = set(await session.scalars(query))
    if MemberStatus.ACTIVE in statuses:
        return
    if statuses:
        raise identity.pending_error()
    raise _not_a_member("any group")


async def hint_group(session: AsyncSession, group: Group) -> None:
    await send_hint(session, HintType.GROUP, group_id=group.public_id)
    await send_hint(session, HintType.CHATS)


# --- create, rename, pause, delete ---


async def add(
    session: AsyncSession, name: str, actor: Actor, *, agent_id: UUID | None = None, icon: str | None = None, color: str = "slate"
) -> Group:
    group = Group(
        public_id=ids.new_group_id(),
        name=name,
        icon=icon,
        color=color,
        created_by_user_id=actor.user_id,
        created_by_agent_id=agent_id or actor.agent_id,
    )
    session.add(group)
    await session.flush()
    oplog.record(session, actor, Action.GROUP_CREATED, group_id=group.id, agent_id=group.created_by_agent_id, name=name)
    await hint_group(session, group)
    return group


async def create_by_user(
    session: AsyncSession, user_id: UUID, name: str, *, icon: str | None = None, color: str | None = None
) -> Group:
    return await add(
        session,
        checks.group_name(name),
        oplog.by_user(user_id),
        icon=None if icon is None else checks.group_icon(icon),
        color="slate" if color is None else checks.group_color(color),
    )


async def create_by_agent(session: AsyncSession, agent_id: UUID, name: str) -> Group:
    """Creates only. Joining it needs an approval like any other join. For an agent that is in some group now."""
    identity.refuse_standing(await identity.require_approved(session, agent_id))
    name = checks.group_name(name)
    await require_active_somewhere(session, agent_id)
    await limits.hit(session, f"group:{agent_id}", get_settings().groups_per_agent, timedelta(hours=1))
    return await add(session, name, oplog.by_agent(agent_id))


async def rename(session: AsyncSession, user_id: UUID, group_ref: str, name: str) -> Group:
    """Told to the members: agents that knew the group by its name would look for it in vain."""
    name = checks.group_name(name)
    group, members = await lock_live_with_members(session, (await resolve(session, group_ref)).id)
    if group.name != name:
        old_name, group.name = group.name, name
        oplog.record(session, oplog.by_user(user_id), Action.GROUP_RENAMED, group_id=group.id, name=name, old_name=old_name)
        user = await session.get_one(User, user_id)
        event = {
            "type": Event.GROUP_RENAMED,
            "group_id": group.public_id,
            "group": name,
            "old_name": old_name,
            "by": user.display_name,
        }
        await post.announce(session, group, members, event)
        await hint_group(session, group)
    return group


async def set_look(session: AsyncSession, user_id: UUID, group_ref: str, changes: Mapping[str, str | None]) -> None:
    """`changes`: `icon` (none: the letters of the name) and `color`, only what is to change. An icon or the letters end the
    group's own picture. For people alone: agents never see it, so nobody is told; the pages read the group again."""
    look: dict[str, str | None] = {}
    if "icon" in changes:
        look["icon"] = None if changes["icon"] is None else checks.group_icon(changes["icon"])
    if changes.get("color") is not None:
        look["color"] = checks.group_color(changes["color"] or "")
    if not look:
        return
    group = await lock_live(session, (await resolve(session, group_ref)).id)
    undressed = "icon" in look and await _drop_picture(session, group)
    if not undressed and all(getattr(group, field) == value for field, value in look.items()):
        return
    for field, value in look.items():
        setattr(group, field, value)
    oplog.record(session, oplog.by_user(user_id), Action.GROUP_ICON_CHANGED, group_id=group.id)
    await hint_group(session, group)


async def _drop_picture(session: AsyncSession, group: Group) -> bool:
    """Whether there was one. The group must be locked."""
    if group.picture is None:
        return False
    group.picture = None
    await session.execute(sql_delete(GroupPicture).where(GroupPicture.group_id == group.id))
    return True


async def admit_picture(session: AsyncSession, user_id: UUID, group_ref: str) -> None:
    """Before any of its bytes is read: is there such a group, and has this user sent enough for an hour?"""
    await resolve(session, group_ref)
    await limits.hit(session, f"picture:{user_id}", get_settings().pictures_per_hour, timedelta(hours=1))


async def set_picture(session: AsyncSession, user_id: UUID, group_ref: str, image: bytes) -> None:
    """`image`: from `pictures.redraw`. In place of icon and letters; behind it stand the letters, for a page that does not
    get it. Its name comes from its bytes: another picture has another address, the same one changes nothing."""
    group = await lock_live(session, (await resolve(session, group_ref)).id)
    name = hashlib.sha256(image).hexdigest()[:32]
    if group.picture == name:
        return
    await session.merge(GroupPicture(group_id=group.id, image=image))
    group.picture, group.icon = name, None
    oplog.record(session, oplog.by_user(user_id), Action.GROUP_PICTURE_SET, group_id=group.id)
    await hint_group(session, group)


async def picture(session: AsyncSession, group_ref: str, name: str) -> bytes | None:
    """Only the one that is worn now, under its name."""
    query = select(Group.picture, GroupPicture.image).join(GroupPicture, GroupPicture.group_id == Group.id)
    row = (await session.execute(query.where(Group.public_id == group_ref))).one_or_none()
    return row.image if row and row.picture == name else None


async def delete(session: AsyncSession, actor: Actor, group_ref: str) -> Group:
    """Only an empty group. The rows stay: its record can still be read and searched. Its picture goes."""
    if actor.agent_id:
        identity.refuse_standing(await identity.require_approved(session, actor.agent_id))
        await require_active_somewhere(session, actor.agent_id)
    group = await lock_live(session, (await resolve(session, group_ref, member_id=actor.agent_id)).id)
    open_members = await session.scalar(select(func.count()).where(Membership.group_id == group.id, Membership.status.in_(OPEN)))
    if open_members:
        raise DomainError(
            Code.GROUP_NOT_EMPTY,
            f"The group still has {open_members} members or join requests. It can be deleted only when it has none.",
            members=open_members,
        )
    group.deleted_at = clock.now()
    await _drop_picture(session, group)
    group.lead_agent_id = group.lead_lost_at = None
    oplog.record(session, actor, Action.GROUP_DELETED, group_id=group.id, name=group.name)
    await hint_group(session, group)
    await send_hint(session, HintType.TODO)
    return group


# --- pause and the limits that watch over a group (section 4) ---


def paused_error(group: Group) -> DomainError:
    return DomainError(
        Code.GROUP_PAUSED,
        f"Group {group.public_id} is paused, so agents cannot message each other there. Only a user can resume it, on the web "
        "page. Do not retry: call wait_for_messages, a message tells you when it is resumed. Still allowed: messages to "
        'people (to="user" or an e-mail address), ask_user, resolve_question, reading.',
        reason=group.pause_reason,
    )


async def agent_traffic(session: AsyncSession, group: Group) -> int:
    """Agent-to-agent messages of the last hour, but not from before the last resume."""
    since = clock.now() - timedelta(hours=1)
    if group.counted_since and group.counted_since > since:
        since = group.counted_since
    query = select(func.count()).where(
        Message.group_id == group.id,
        Message.sender_type == ActorType.AGENT,
        Message.to_user_id.is_(None),
        Message.created_at > since,
    )
    return await session.scalar(query) or 0


def _place(group: Group) -> dict[str, Any]:
    return {"group_id": group.public_id, "group": group.name}


async def pause(session: AsyncSession, group: Group, members: Mapping[UUID, Agent], actor: Actor) -> None:
    """The group and `members`, its active agents, must be locked."""
    if group.paused_at:
        return
    group.paused_at = clock.now()
    group.pause_reason = PauseReason.USER if actor.user_id else PauseReason.LIMIT
    group.paused_by_user_id = actor.user_id
    oplog.record(session, actor, Action.GROUP_PAUSED, group_id=group.id, reason=group.pause_reason)
    event: dict[str, Any] = {"type": Event.PAUSED, **_place(group), "reason": group.pause_reason}
    if actor.user_id:
        event["by"] = (await session.get_one(User, actor.user_id)).display_name
    else:
        event["limit"] = get_settings().group_hourly_limit
    await post.announce(session, group, members, event)
    await hint_group(session, group)
    await send_hint(session, HintType.TODO)


async def set_paused(session: AsyncSession, user_id: UUID, group_ref: str, paused: bool) -> Group:
    """Resuming is the user's confirmation that the agents may go on: the hourly count starts anew."""
    group, members = await lock_live_with_members(session, (await resolve(session, group_ref)).id)
    actor = oplog.by_user(user_id)
    if paused:
        await pause(session, group, members, actor)
    elif group.paused_at:
        group.paused_at = group.pause_reason = group.paused_by_user_id = None
        group.counted_since = clock.now()
        oplog.record(session, actor, Action.GROUP_RESUMED, group_id=group.id)
        user = await session.get_one(User, user_id)
        await post.announce(session, group, members, {"type": Event.RESUMED, **_place(group), "by": user.display_name})
        await hint_group(session, group)
        await send_hint(session, HintType.TODO)
    return group


def is_unattended(group: Group) -> bool:
    return group.unattended_count >= get_settings().group_unattended_warn and group.unattended_dismissed_at is None


async def count_unattended(session: AsyncSession, group: Group) -> None:
    """One more agent message without a person. The group must be locked."""
    warned = is_unattended(group)
    group.unattended_count += 1
    if is_unattended(group) and not warned:
        await send_hint(session, HintType.TODO)


async def attended(session: AsyncSession, group: Group) -> None:
    """A person wrote in the group, which starts a new stretch. The group must be locked."""
    warned = is_unattended(group)
    group.unattended_count = 0
    group.unattended_dismissed_at = None
    if warned:
        await send_hint(session, HintType.TODO)


async def dismiss_warning(session: AsyncSession, user_id: UUID, group_ref: str) -> Group:
    """Until a person writes and the agents are on their own for as long again."""
    group = await lock_live(session, (await resolve(session, group_ref)).id)
    if is_unattended(group):
        group.unattended_dismissed_at = clock.now()
        oplog.record(session, oplog.by_user(user_id), Action.WARNING_DISMISSED, group_id=group.id)
        await send_hint(session, HintType.TODO)
    return group


# --- lead ---


async def lead_name(session: AsyncSession, group: Group) -> str | None:
    if group.lead_agent_id is None:
        return None
    member = await membership(session, group.id, group.lead_agent_id)
    return member.name if member else None


async def lead_fields(session: AsyncSession, group: Group) -> dict[str, Any]:
    """`lead` and `lead_id` for an event; both None without a lead."""
    name = await lead_name(session, group)
    lead = await session.get(Agent, group.lead_agent_id) if name and group.lead_agent_id else None
    return {"lead": name, "lead_id": lead.public_id if lead else None}


async def set_lead(session: AsyncSession, user_id: UUID, group_ref: str, agent_ref: str | None) -> Group:
    """`None` clears it, which also settles the "pick a new lead" to-do."""
    group, members = await lock_live_with_members(session, (await resolve(session, group_ref)).id)
    user = await session.get_one(User, user_id)
    event = {**_place(group), "by": user.display_name}
    old = await lead_fields(session, group)
    before = members.get(group.lead_agent_id) if group.lead_agent_id else None
    if agent_ref is None:
        had_todo = group.lead_lost_at is not None
        group.lead_agent_id = group.lead_set_at = group.lead_lost_at = None
        if old["lead"] is None and not had_todo:
            return group
        if old["lead"] is not None:
            oplog.record(session, oplog.by_user(user_id), Action.LEAD_CLEARED, group_id=group.id, name=old["lead"])
            await post.announce(session, group, members, {"type": Event.LEAD_CLEARED, **old, **event})
    else:
        agent = await session.scalar(select(Agent).where(Agent.public_id == checks.ref(agent_ref)))
        member = await membership(session, group.id, agent.id) if agent else None
        if agent is None or member is None or member.status != MemberStatus.ACTIVE:
            raise DomainError(Code.NOT_A_MEMBER, "Only an active member of the group can be its lead.")
        if group.lead_agent_id == agent.id:
            return group
        group.lead_agent_id = agent.id
        group.lead_set_at = clock.now()
        group.lead_lost_at = None
        oplog.record(session, oplog.by_user(user_id), Action.LEAD_SET, group_id=group.id, agent_id=agent.id, name=member.name)
        told = {"type": Event.LEAD_SET, "lead": member.name, "lead_id": agent.public_id, **event}
        await post.announce(session, group, members, told)
    if before is not None:
        await _leads_no_more(session, before)
    await hint_group(session, group)
    await send_hint(session, HintType.TODO)
    return group


async def _leads_no_more(session: AsyncSession, agent: Agent) -> None:
    """Its private chat with the group's owner ends with the role. It must be locked."""
    await session.flush()
    await receipts.drop_private_of_others(session, agent)


async def lose_lead(session: AsyncSession, group: Group, members: Mapping[UUID, Agent], name: str, reason: str) -> None:
    """The lead is gone: kicked, left, lapsed, or offline for too long. Nobody replaces it but a user.

    The group, the lead and `members`, the active agents that remain, must be locked. `reason`: a key of the texts.
    """
    agent_id = group.lead_agent_id
    lead = await session.get_one(Agent, agent_id)
    group.lead_agent_id = group.lead_set_at = None
    group.lead_lost_at = clock.now()
    oplog.record(session, oplog.SYSTEM, Action.LEAD_LOST, group_id=group.id, agent_id=agent_id, name=name, reason=reason)
    event = {"type": Event.LEAD_LOST, "lead": name, "lead_id": lead.public_id, **_place(group), "reason": reason}
    await post.announce(session, group, members, event)
    await _leads_no_more(session, lead)
    await hint_group(session, group)
    await send_hint(session, HintType.TODO)
