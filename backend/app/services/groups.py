"""Groups: creating, renaming, their looks, pausing, deleting, and the lead (sections 2 to 5). Who may: access.py; the people
of a group: group_people.py."""

from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, and_, exists, func, or_, select
from sqlalchemy import delete as sql_delete
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids, pictures
from app.errors import Code, DomainError
from app.events import HintType, send_hint
from app.models import (
    ActorType,
    Agent,
    AgentKind,
    AnsweredVia,
    Group,
    GroupPerson,
    GroupPicture,
    Membership,
    MemberStatus,
    Message,
    PauseReason,
    Question,
    RequestKind,
    User,
)
from app.services import access, checks, identity, limits, oplog, post, receipts
from app.services.access import Person, Right
from app.services.names import OPEN
from app.services.oplog import Action, Actor
from app.settings import get_settings
from app.texts import Event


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


async def hint_group(session: AsyncSession, group: Group, *, todo: bool = False) -> None:
    users = await access.people_of(session, group)
    await send_hint(session, HintType.GROUP, group_id=group.public_id, users=users)
    await send_hint(session, HintType.CHATS, users=users)
    if todo:
        await hint_todo(session, group)


async def hint_todo(session: AsyncSession, group: Group) -> None:
    await send_hint(session, HintType.TODO, users=await access.people_of(session, group))


async def hint_member(session: AsyncSession, group: Group, agent: Agent) -> None:
    """It came to the group or left it, which is the business of that group alone."""
    users = await access.people_of(session, group)
    await send_hint(session, HintType.AGENT, agent_id=agent.public_id, users=users)
    await send_hint(session, HintType.TODO, users=users)


# --- create, rename, pause, delete ---


async def add(
    session: AsyncSession,
    name: str,
    actor: Actor,
    owner_id: UUID,
    *,
    agent_id: UUID | None = None,
    icon: str | None = None,
    color: str = "slate",
) -> Group:
    """Private, with its owner as the only person."""
    group = Group(
        public_id=ids.new_group_id(),
        owner_id=owner_id,
        name=name,
        icon=icon,
        color=color,
        created_by_user_id=actor.user_id,
        created_by_agent_id=agent_id or actor.agent_id,
    )
    session.add(group)
    await session.flush()
    session.add(GroupPerson(group_id=group.id, user_id=owner_id))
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
        user_id,
        icon=None if icon is None else checks.group_icon(icon),
        color="slate" if color is None else checks.group_color(color),
    )


async def create_by_agent(session: AsyncSession, agent_id: UUID, name: str) -> Group:
    """Creates only, for its user. Joining it needs an approval like any other join. For an agent that is in some group now."""
    agent = await identity.require_approved(session, agent_id)
    identity.refuse_standing(agent)
    refuse_public(agent, "create")
    name = checks.group_name(name)
    await require_active_somewhere(session, agent_id)
    await limits.hit(session, f"group:{agent_id}", get_settings().groups_per_agent, timedelta(hours=1))
    return await add(session, name, oplog.by_agent(agent_id), agent.user_id)


def refuse_public(agent: Agent, what: str) -> None:
    """It does what strangers ask, and its user would own, or lose, what they wanted."""
    if agent.public and agent.kind == AgentKind.SESSION:
        raise DomainError(
            Code.USE_WEB_UI, f"You are a public agent, which does not {what} groups. Whoever asks you does that on the web page."
        )


async def _open(
    session: AsyncSession, user_id: UUID, group_ref: str, right: Right = Right.CHANGE
) -> tuple[Group, dict[UUID, Agent]]:
    """The group, which this user may change, and its active agents, locked."""
    viewer = Person(user_id)
    found = await access.find_group(session, viewer, group_ref, right=right)
    return await access.lock_group_with_members(session, viewer, found.id, right=right)


async def _open_alone(session: AsyncSession, user_id: UUID, group_ref: str) -> Group:
    viewer = Person(user_id)
    found = await access.find_group(session, viewer, group_ref, right=Right.CHANGE)
    return await access.lock_group(session, viewer, found.id, right=Right.CHANGE)


async def rename(session: AsyncSession, user_id: UUID, group_ref: str, name: str) -> Group:
    """Told to the members: agents that knew the group by its name would look for it in vain."""
    name = checks.group_name(name)
    group, members = await _open(session, user_id, group_ref)
    if group.name != name:
        old_name, group.name = group.name, name
        oplog.record(session, oplog.by_user(user_id), Action.GROUP_RENAMED, group_id=group.id, name=name, old_name=old_name)
        user = await session.get_one(User, user_id)
        event = {
            "type": Event.GROUP_RENAMED,
            "group_id": group.public_id,
            "group": name,
            "old_name": old_name,
            **post.by(user),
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
    group = await _open_alone(session, user_id, group_ref)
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
    await access.find_group(session, Person(user_id), group_ref, right=Right.CHANGE)
    await count_picture(session, user_id)


async def count_picture(session: AsyncSession, user_id: UUID) -> None:
    """Those for groups and for agents together."""
    await limits.hit(session, f"picture:{user_id}", get_settings().pictures_per_hour, timedelta(hours=1))


async def set_picture(session: AsyncSession, user_id: UUID, group_ref: str, image: bytes) -> None:
    """`image`: from `pictures.redraw`. In place of icon and letters; behind it stand the letters, for a page that does not
    get it."""
    group = await _open_alone(session, user_id, group_ref)
    name = pictures.name_of(image)
    if group.picture == name:
        return
    await session.merge(GroupPicture(group_id=group.id, image=image))
    group.picture, group.icon = name, None
    oplog.record(session, oplog.by_user(user_id), Action.GROUP_PICTURE_SET, group_id=group.id)
    await hint_group(session, group)


async def picture(session: AsyncSession, user_id: UUID, group_ref: str, name: str) -> bytes | None:
    """Only the one that is worn now, under its name."""
    group = await access.find_group(session, Person(user_id), group_ref, deleted_ok=True)
    if group.picture != name:
        return None
    return await session.scalar(select(GroupPicture.image).where(GroupPicture.group_id == group.id))


async def delete(session: AsyncSession, actor: Actor, group_ref: str) -> Group:
    """By its owner, or an agent of the owner. Only a group without agents. The rows stay: its people can still read and search
    its record. Its picture goes."""
    viewer: access.Viewer
    if actor.agent_id:
        agent = await identity.require_approved(session, actor.agent_id)
        identity.refuse_standing(agent)
        refuse_public(agent, "delete")
        viewer = access.Clearing(agent.id)
    else:
        assert actor.user_id is not None
        viewer = Person(actor.user_id)
    found = await access.find_group(session, viewer, group_ref, right=Right.OWN)
    group = await access.lock_group(session, viewer, found.id, right=Right.OWN)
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
    await hint_group(session, group, todo=True)
    return group


# --- pause and the limits that watch over a group (section 4) ---


def paused_error(group: Group, *, closed: bool = False) -> DomainError:
    """`closed`: `access.closed`."""
    who = "a user" if group.public else "its owner"
    which = "This group" if closed else f"Group {group.public_id}"
    return DomainError(
        Code.GROUP_PAUSED,
        f"{which} is paused, so agents cannot message each other there. Only {who} can resume it, on the web "
        "page. Do not retry: call wait_for_messages, a message tells you when it is resumed. Still allowed: messages to "
        'people (to="user" or an e-mail address), ask_user, resolve_question, reading.',
        reason=group.pause_reason,
    )


async def reaches_limit(session: AsyncSession, group: Group) -> bool:
    """Whether one more agent-to-agent message fills the hour and no user dealt with the agents meanwhile: else the count starts
    there. The group must be locked.

    Looked up here, at the limit, and not noted when a user writes: a private chat takes no lock of the groups of its agent and
    leaves nothing in them."""
    limit = get_settings().group_hourly_limit
    since = clock.now() - timedelta(hours=1)
    if group.counted_since and group.counted_since > since:
        since = group.counted_since
    if await _agent_traffic(session, group, since) + 1 < limit:
        return False
    attended = await _last_attended(session, group, since)
    if attended is None:
        return True
    group.counted_since = attended
    return await _agent_traffic(session, group, attended) + 1 >= limit


async def _agent_traffic(session: AsyncSession, group: Group, since: datetime) -> int:
    query = select(func.count()).where(
        Message.group_id == group.id,
        Message.sender_type == ActorType.AGENT,
        Message.to_user_id.is_(None),
        Message.created_at > since,
    )
    return await session.scalar(query) or 0


async def _last_attended(session: AsyncSession, group: Group, since: datetime) -> datetime | None:
    """When a user last dealt with the agents of the group: wrote there, answered a question there, also in the CLI, or did so in
    the private chat with an agent that was in it. That only of somebody who sees the group: others who talk to a public agent
    would keep a group they do not know of from ever pausing."""

    def member_at(agent_id: ColumnElement[Any], at: ColumnElement[Any]) -> ColumnElement[bool]:
        return exists().where(
            Membership.group_id == group.id,
            Membership.agent_id == agent_id,
            Membership.joined_at <= at,
            or_(Membership.ended_at.is_(None), Membership.ended_at >= at),
        )

    written = select(func.max(Message.created_at)).where(Message.sender_type == ActorType.USER, Message.created_at > since)
    here = written.where(Message.group_id == group.id)
    privately = written.where(access.seen_by(group, Message.chat_user_id), member_at(Message.chat_agent_id, Message.created_at))
    in_cli = select(func.max(Question.settled_at)).where(
        Question.answered_via == AnsweredVia.CLI,
        Question.settled_at > since,
        or_(
            Question.group_id == group.id,
            and_(
                Question.group_id.is_(None),
                access.seen_by(group, Question.user_id),
                member_at(Question.agent_id, Question.settled_at),
            ),
        ),
    )
    # GREATEST passes over NULLs.
    return await session.scalar(select(func.greatest(*(q.scalar_subquery() for q in (here, privately, in_cli)))))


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
        event |= post.by(await session.get_one(User, actor.user_id))
    else:
        event["limit"] = get_settings().group_hourly_limit
    if not group.public:
        event["private"] = True  # `texts.for_agents`
    await post.announce(session, group, members, event)
    await hint_group(session, group, todo=True)


async def set_paused(session: AsyncSession, user_id: UUID, group_ref: str, paused: bool) -> Group:
    """Resuming is the user's confirmation that the agents may go on: the hourly count starts anew. Nothing else resumes."""
    group, members = await _open(session, user_id, group_ref)
    actor = oplog.by_user(user_id)
    if paused:
        await pause(session, group, members, actor)
    elif group.paused_at:
        group.paused_at = group.pause_reason = group.paused_by_user_id = None
        group.counted_since = clock.now()
        oplog.record(session, actor, Action.GROUP_RESUMED, group_id=group.id)
        user = await session.get_one(User, user_id)
        await post.announce(session, group, members, {"type": Event.RESUMED, **_place(group), **post.by(user)})
        await hint_group(session, group, todo=True)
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
    group, members = await _open(session, user_id, group_ref)
    user = await session.get_one(User, user_id)
    event = {**_place(group), **post.by(user)}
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
        agent = await access.find_member(session, group.id, agent_ref)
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
    await hint_group(session, group, todo=True)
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
    await hint_group(session, group, todo=True)
