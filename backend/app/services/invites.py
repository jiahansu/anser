"""An agent brings others into a group that it is in (section 3): sessions that run already, or new ones. It asks, its user
decides once on all of them, and each joins with an invitation of its own, without a request. The hub starts no program: the
agent that asked opens the new ones, and only those.

Whether an invitation works is asked when it is used (`invite_facts.state`). So what ends a place, an account or its connect
codes ends the invitations too and has to know nothing of them; the sweeper only writes down what is over and tells the agent
that asked."""

import contextlib
import hmac
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, NamedTuple
from uuid import UUID

from sqlalchemy import Row, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids
from app.db import Database, active_agent_ids, advisory_lock, lock_agent, lock_group, lock_group_with_members
from app.errors import Code, DomainError
from app.events import HintType, send_hint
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
    RunState,
    User,
    UserStatus,
)
from app.services import (
    access,
    checks,
    groups,
    identity,
    invite_facts,
    invite_runs,
    joins,
    limits,
    names,
    oplog,
    people,
    post,
    sharing,
)
from app.services.access import AsAgent, Person
from app.services.identity import Credentials
from app.services.invite_facts import OPEN, Found, InviteView
from app.services.joins import JoinResult
from app.services.oplog import Action
from app.services.post import Chat
from app.settings import get_settings
from app.texts import Event, brought, plain_address

MAX_AGENTS = 5
MAX_REASON = 300
_HOUR = timedelta(hours=1)
# For a code whose tag nobody has: the same hash is made. No account has epoch 0.
_NOBODY = ("22222222", 0)
# The way that always works first: with its key alone an agent finds no private group that it is not in.
_AS_YOU_ARE = (
    "Your user adds you on the web page, or you call join_group with your agent_key (a private group: your user's connect code "
    "too)."
)


# --- asking ---


async def ask(
    session: AsyncSession, agent_id: UUID, group_ref: str, new: Any, reason: str, *, running: Any = None, closed: Any = None
) -> InviteView:
    """`new`: for each a session would be opened. `closed`: agents of its user to be opened again. Asking for the same again
    returns the same request, unchanged."""
    called, refs = _names(running, new, closed)
    reason = _reason(reason)
    agent = await session.get_one(Agent, agent_id)
    identity.refuse_standing(agent)
    viewer = AsAgent(agent_id)
    found = await access.find_group(session, viewer, group_ref)
    await advisory_lock(session, f"joins:{agent.user_id}")
    group = await access.lock_group(session, viewer, found.id)
    agent = await lock_agent(session, agent_id)
    member = await groups.require_member(session, group.id, agent_id)
    # Strangers write to it, and what it brings in would work with its user's rights.
    groups.refuse_public(agent, "bring new agents into")
    user = await session.get_one(User, agent.user_id, populate_existing=True)
    if earlier := await _open_of(session, member.id):
        if invite_facts.state(earlier) in OPEN:
            view = await invite_facts.view_of(session, earlier)
            asked = {(checks.look(one.invite.name), one.invite.running) for one in view.invited}
            again = {checks.look(ref) for ref in refs}
            same = len(again) == len(view.closed) and all(
                again & {one.agent.public_id, checks.look(one.name)} for one in view.closed
            )
            if same and asked == {(checks.look(one.name), one.running) for one in called}:
                return view
            raise _one_at_a_time(view)
        await _finish(session, earlier)
        await session.flush()
    computer, again = await invite_runs.closed_ones(session, agent, refs) if refs else (None, [])
    settings = get_settings()
    waiting = select(func.count()).select_from(
        invite_facts.requests().where(InviteRequest.user_id == user.id, invite_facts.waits()).subquery()
    )
    if (await session.scalar(waiting) or 0) >= settings.agent_invites_pending:
        raise DomainError(
            Code.TOO_MANY_PENDING,
            "Too many requests to bring in agents wait for your user. Ask your user to decide on them on the web page first.",
        )
    await limits.hit(session, f"invite:{agent.id}:{group.id}", settings.agent_invites_per_agent, _HOUR, locked=True)
    await limits.hit(session, f"invite-user:{user.id}", settings.agent_invites_per_hour, _HOUR, locked=True)
    await joins.names_no_code(session, user, *(text for one in called for text in (one.name, one.said) if text), reason)
    request = InviteRequest(
        membership_id=member.id,
        user_id=user.id,
        reason=reason,
        expires_at=clock.now() + timedelta(minutes=settings.join_ttl_minutes),
    )
    session.add(request)
    await session.flush()
    new_ones = []
    for one in called:
        invite = AgentInvite(request_id=request.id, name=one.name, running=one.running)
        session.add(invite)
        # One by one: their ids keep the order in which they were named.
        await session.flush()
        if not one.running:
            new_ones.append((invite, one.said))
    await invite_runs.propose_new(session, request, agent, group, new_ones)
    if computer:
        await invite_runs.propose_closed(session, request, group, computer, again)
    view = await invite_facts.view_of(session, (request, member, agent, user, group))
    _log(session, oplog.by_agent(agent.id), Action.INVITES_REQUESTED, view)
    await _hint(session, request)
    return view


class _Wanted(NamedTuple):
    name: str
    running: bool
    said: str | None  # model and effort, in the words of its user


def _names(running: Any, new: Any, closed: Any) -> tuple[list[_Wanted], list[str]]:
    """Whatever a model made of three lists: who shall join, and the closed agents by id or name."""
    called: list[_Wanted] = []
    refs: list[str] = []
    for field, given in (("running_sessions", running), ("new_sessions", new), ("closed_agents", closed)):
        given = [] if given in (None, "", [""]) else [given] if isinstance(given, str | dict) else given
        entries = [_entry(one) if field == "new_sessions" else (one, None) for one in given] if isinstance(given, list) else None
        if entries is None or not all(isinstance(name, str) for name, _ in entries):
            raise DomainError(Code.INVALID_INPUT, f'{field} is a list of texts: ["tests", "docs"].', field=field)
        if len(entries) > MAX_AGENTS:
            # Before a name is looked at: that takes time, and a call may hold very many.
            raise _too_many()
        if field == "closed_agents":
            refs += [checks.tidy(checks.bounded(name)) for name, _ in entries]
        else:
            called += [_Wanted(_name(name, field), field == "running_sessions", _said(said)) for name, said in entries]
    if not called and not refs:
        # Also what a client sends that knows the tool as it was, with `names`.
        raise DomainError(
            Code.INVALID_INPUT,
            f"Name 1 to {MAX_AGENTS} agents: in running_sessions those that are open already, in new_sessions those that you "
            "would open. Look for one that is open first; you do not find it? Ask your user. This tool was changed, there is no "
            "`names` any more: if your CLI cannot send the two, your user loads the tools again (Claude Code: /mcp reconnect "
            "anser).",
            field="running_sessions",
        )
    if len(called) + len(refs) > MAX_AGENTS:
        raise _too_many()
    if len({checks.look(one.name) for one in called}) < len(called):
        raise DomainError(
            Code.INVALID_INPUT, "Two of the names look the same. Give each agent another one.", field="new_sessions"
        )
    return called, refs


def _entry(given: Any) -> tuple[Any, Any]:
    """`"tests"` or `{"name": "tests", "as": "opus 5.6 xhigh"}`."""
    return (given.get("name"), given.get("as")) if isinstance(given, dict) else (given, None)


def _said(value: Any) -> str | None:
    """One line, shown to its user and given back to the agent."""
    if value in (None, ""):
        return None
    if not isinstance(value, str):
        raise DomainError(Code.INVALID_INPUT, '`as` is a text: "opus 5.6 xhigh".', field="new_sessions")
    return checks.short(" ".join(checks.visible(checks.repair(value)).split()), "new_sessions", checks.MAX_NAME) or None


def _too_many() -> DomainError:
    return DomainError(Code.INVALID_INPUT, f"At most {MAX_AGENTS} agents at a time.", field="new_sessions", limit=MAX_AGENTS)


def _name(value: str, field: str) -> str:
    """Sessions have longer titles than agents may have names."""
    if len(title := checks.tidy(value)) > checks.MAX_NAME:
        raise DomainError(
            Code.INVALID_INPUT,
            f"A name in {field} has {len(title)} characters; the limit is {checks.MAX_NAME}: give a shorter one that your user "
            "recognises.",
            field=field,
        )
    return checks.agent_name(value, field)


def _reason(value: str) -> str:
    """One line without what nobody sees: the card shows all of it."""
    return checks.short(" ".join(checks.visible(checks.repair(value)).split()), "reason", MAX_REASON)


def _one_at_a_time(view: InviteView) -> DomainError:
    asked = brought([(one.invite.name, one.invite.running) for one in view.invited], [one.name for one in view.closed])
    if view.status == InviteStatus.PENDING:
        message = (
            f"Your user has not decided yet on what you asked for here: {asked}. Wait for that; to change it, ask them to press "
            "Reject (拒絕) on that card, then ask again."
        )
    else:
        message = (
            f"Your user let you bring in {asked} until {view.request.expires_at:%H:%M} UTC, and not all have come. Bring those "
            "in; to change it, ask them to press Take back (收回) on that card, then ask again."
        )
    return DomainError(Code.TOO_MANY_PENDING, message)


# --- deciding, on the web page ---


async def for_user(session: AsyncSession, user_id: UUID) -> list[InviteView]:
    """What waits for this user's decision, and what the user agreed to and still works. Oldest first."""
    open_ones = InviteRequest.status.in_(OPEN)
    query = invite_facts.requests().where(
        InviteRequest.user_id == user_id, open_ones, InviteRequest.expires_at > clock.now(), invite_facts.alive()
    )
    return await invite_facts.views(session, (await session.execute(query.order_by(InviteRequest.id))).all())


async def one(session: AsyncSession, user_id: UUID, request_id: UUID) -> InviteView:
    """In whatever state."""
    row = (
        await session.execute(invite_facts.requests().where(InviteRequest.id == request_id, InviteRequest.user_id == user_id))
    ).one_or_none()
    if row is None:
        raise _not_found()
    return await invite_facts.view_of(session, row)


async def line(session: AsyncSession, user_id: UUID, request_id: UUID, invite_id: UUID) -> str:
    """For the user who agreed, alone: what they can paste themselves into a session that runs, where the agent that asked does
    not reach it. Of a new one there is none: that agent opens it."""
    view = await one(session, user_id, request_id)
    found = next((one for one in view.invited if one.invite.id == invite_id), None)
    if view.status != InviteStatus.APPROVED or found is None or found.agent_id or not found.invite.running:
        raise _not_found()
    return await invite_facts.line(session, found.invite, view.request, view.group)


async def approve(session: AsyncSession, user_id: UUID, request_id: UUID, changes: Sequence[invite_runs.Change] = ()) -> None:
    """`changes`: what its user chose on the card for those that a launcher can open."""
    row = await _locked(session, user_id, request_id, InviteStatus.PENDING)
    request, _, agent, user, group = row
    now = clock.now()
    request.status, request.decided_at = InviteStatus.APPROVED, now
    request.expires_at = now + timedelta(minutes=get_settings().agent_invite_minutes)
    request.connect_epoch = user.connect_epoch
    await session.flush()
    await invite_runs.press(session, request, user, changes)
    view = await invite_facts.view_of(session, row)
    _log(session, oplog.by_user(user_id), Action.INVITES_APPROVED, view)
    # The codes are not in it: `lines` makes them for that agent when it reads this.
    facts = {
        "request_id": str(request.id),
        "until": f"{request.expires_at:%H:%M}",
        "running": [one.invite.name for one in view.invited if one.invite.running],
        "by_computer": [one.invite.name for one in view.invited if one.opened],
        "closed": [one.name for one in view.closed],
        **_as_what([one for one in view.invited if not one.opened], agent),
        **post.by(user),
    }
    await _tell(session, view, agent, group, Event.INVITES_APPROVED, **facts)
    await _hint(session, request)


async def reject(session: AsyncSession, user_id: UUID, request_id: UUID) -> None:
    row = await _locked(session, user_id, request_id, InviteStatus.PENDING)
    await _close(session, row, InviteStatus.REJECTED, Action.INVITES_REJECTED, by=user_id)


async def withdraw(session: AsyncSession, user_id: UUID, request_id: UUID) -> None:
    """What nobody has used yet works no more. Who came stays."""
    row = await _locked(session, user_id, request_id, InviteStatus.APPROVED)
    await _close(session, row, InviteStatus.WITHDRAWN, Action.INVITES_WITHDRAWN, "withdrawn", by=user_id)


async def _locked(session: AsyncSession, user_id: UUID, request_id: UUID, wanted: InviteStatus) -> Row[*Found]:
    found = await one(session, user_id, request_id)
    row = await _lock(session, found.request)
    status = invite_facts.state(row)
    if status != wanted:
        raise DomainError(Code.JOIN_CLOSED, f"This request is already {status}.", status=status)
    return row


def _not_found() -> DomainError:
    return DomainError(Code.JOIN_NOT_FOUND, "There is no such request for you.")


# --- what is over: for the sweeper ---


async def overdue(session: AsyncSession) -> list[UUID]:
    query = invite_facts.requests().where(
        InviteRequest.status.in_(OPEN), or_(InviteRequest.expires_at <= clock.now(), ~invite_facts.alive())
    )
    return [row[0].id for row in await session.execute(query.order_by(InviteRequest.id))]


async def finish(session: AsyncSession, request_id: UUID) -> bool:
    row = await _lock(session, await session.get_one(InviteRequest, request_id))
    if row[0].status not in OPEN or invite_facts.state(row) in OPEN:
        return False
    await _finish(session, row)
    return True


async def _finish(session: AsyncSession, row: Row[*Found]) -> None:
    """The group and the agent that asked must be locked."""
    if invite_facts.state(row) == InviteStatus.WITHDRAWN:
        await _close(session, row, InviteStatus.WITHDRAWN, Action.INVITES_WITHDRAWN, "withdrawn")
    else:
        reason = "undecided" if row[0].status == InviteStatus.PENDING else "late"
        await _close(session, row, InviteStatus.EXPIRED, Action.INVITES_EXPIRED, reason)


# --- what became of those that a launcher opens ---


async def follow(db: Database, request_id: UUID) -> None:
    """A closed one that is back comes into the group, as its user agreed. One that surely did not open is now for the agent that
    asked, which is told so in the same moment: never two open the same one."""
    async with db.transaction() as session:
        outside = await invite_runs.outside(session, request_id)
    for user_id, group, agent in outside:
        async with db.transaction() as session:
            # Gone since, or its user left the group: then it is not brought in, and its agent is told that it is open.
            with contextlib.suppress(DomainError):
                await sharing.add_to_group(session, user_id, group, agent)
    async with db.transaction() as session:
        row = await _lock(session, await session.get_one(InviteRequest, request_id))
        if invite_facts.state(row) != InviteStatus.APPROVED:
            return
        request, _, agent, user, group = row
        became = await invite_runs.look(session, request)
        view = await invite_facts.view_of(session, row)
        facts = {"request_id": str(request.id), "until": f"{request.expires_at:%H:%M}", **post.by(user)}
        facts |= _as_what(view.invited, agent)
        if became.handed:
            await _tell(session, view, agent, group, Event.INVITES_APPROVED, called=became.handed, reason="handed", **facts)
        if became.opened:
            names = [one.name for one in view.closed if one.run in became.opened]
            await _tell(session, view, agent, group, Event.INVITES_ENDED, called=names, reason="opened")
        await _done(session, request, view)
        await _hint(session, request)


async def _done(session: AsyncSession, request: InviteRequest, view: InviteView) -> None:
    if not view.called(missing=True):
        request.status = InviteStatus.DONE
        await session.flush()


# --- joining with an invitation ---


@dataclass(frozen=True, slots=True)
class _Behind:
    """What a code stands for: the invitation of an agent's request, or a run that its user started on the page (section 17)."""

    invite: AgentInvite | LaunchRun
    user: User
    group: Group
    row: Row[*Found] | None


async def join(session: AsyncSession, creds: Credentials, *, email: str, code: str, group_ref: str) -> JoinResult:
    """In at once: its user agreed before it was there. The name is the invitation's, whatever the call says. An agent that this
    user removed comes back with it, as with an approved request."""
    email = checks.email(email)
    source = joins.source_of(creds.client_ip)
    if creds.agent_key or creds.header_key:
        raise await joins.refused(session, source, _for_new_agents())
    if creds.session_hash:
        await identity.lock_session(session, creds.session_hash)
    known = await _by_code(session, code)
    if known is None or not await _fits(session, known, email, group_ref):
        raise await joins.refused(session, source, _not_accepted())
    user, group = known.user, known.group
    await advisory_lock(session, f"joins:{user.id}")
    held = await identity.in_conversation(session, user.id, creds.session_hash)
    group, locked = await lock_group_with_members(session, group.id, *held)
    if known.row is None:
        await session.get_one(Launcher, known.invite.launcher_id, with_for_update={"key_share": True})
    # As it is now: withdrawn, used or replaced while this call waited.
    known = await _by_code(session, code)
    if known is None:
        raise await joins.refused(session, source, _not_accepted())
    invite, user = known.invite, known.user
    if invite.agent_id is not None:
        # The answer that carried its key was lost: the same conversation gets it again.
        member = await groups.membership(session, group.id, invite.agent_id)
        bound = next((a for i, a in locked.items() if i in held and a.session_hash == creds.session_hash), None)
        if bound is None or bound.id != invite.agent_id or member is None or member.status != MemberStatus.ACTIVE:
            raise await joins.refused(session, source, _not_accepted())
        return _result(bound, member, group)
    talk = await identity.conversation(session, user.id, creds.session_hash, [locked[i] for i in held])
    if talk.own is not None:
        raise await joins.refused(session, source, _is_one_already(talk.own))
    now = clock.now()
    called = invite.name
    agent = talk.removed
    if agent is not None:
        called = await names.own(session, agent, called)
        if agent.own_name is None:
            agent.name = await names.free(session, called)
        await joins.asks_back(session, agent, creds.session_hash)
        await joins.bring_back(session, agent, oplog.by_user(user.id))
        agent.client_version = creds.client_version or agent.client_version
    else:
        agent = Agent(
            public_id=ids.new_agent_id(),
            user_id=user.id,
            name=await names.free(session, called),
            brand=creds.brand,
            client_version=creds.client_version,
            session_hash=talk.hint,
            approved_at=now,
        )
        session.add(agent)
    await session.flush()
    aliased = agent.own_name is not None
    member = Membership(
        group_id=group.id,
        agent_id=agent.id,
        user_id=user.id,
        name=await names.free(session, agent.name if aliased else called, group.id),
        own_name=await names.free(session, called, group.id) if aliased else None,
        status=MemberStatus.ACTIVE,
        joined_at=now,
    )
    session.add(member)
    invite.agent_id = agent.id
    if isinstance(invite, AgentInvite):
        invite.used_at = now
    else:
        invite.wait_seq = agent.wait_seq
    await session.flush()
    if isinstance(invite, AgentInvite):
        await invite_runs.joined(session, invite, agent)
    brought_by, actor = await _came(session, known)
    oplog.record(
        session,
        actor,
        Action.MEMBER_INVITED,
        group_id=group.id,
        agent_id=agent.id,
        user_id=user.id,
        name=member.name,
    )
    event = {
        "type": Event.JOINED,
        "group_id": group.public_id,
        "group": group.name,
        "agent_id": agent.public_id,
        "name": member.name,
        **post.by(user),
        **brought_by,
        **await groups.lead_fields(session, group),
    }
    here = await active_agent_ids(session, group.id)
    await post.announce(session, group, {i: a for i, a in (locked | {agent.id: agent}).items() if i in here}, event)
    await send_hint(session, HintType.TODO, users=[user.id])
    await groups.hint_group(session, group)
    await groups.hint_member(session, group, agent)
    return _result(agent, member, group)


async def _came(session: AsyncSession, known: _Behind) -> tuple[dict[str, str], oplog.Actor]:
    """Who brought it in: the facts for the group, and for the log. After the last one the request is done."""
    if known.row is None:
        await send_hint(session, HintType.LAUNCHER, users=[known.user.id])
        return {}, oplog.by_user(known.user.id)
    view = await invite_facts.view_of(session, known.row)
    await _done(session, known.row[0], view)
    return {"inviter": view.name, "inviter_id": view.agent.public_id}, oplog.by_agent(view.agent.id)


async def _by_code(session: AsyncSession, code: str) -> _Behind | None:
    """An invitation that works, or was used and would still work. The same work whatever is found."""
    parsed = ids.parse_invite_code(code)
    fresh = {"populate_existing": True}
    invite = row = None
    if parsed:
        invite = await session.scalar(select(AgentInvite).where(AgentInvite.tag == parsed.tag).execution_options(**fresh))
        if invite is None and (run := await _started(session, parsed.tag)):
            right = invite_facts.derived(run.invite.tag or "", run.invite.connect_epoch or 0)
            return run if hmac.compare_digest(parsed.raw, right) else None
    if invite:
        row = (
            await session.execute(invite_facts.requests().where(InviteRequest.id == invite.request_id).execution_options(**fresh))
        ).one()
    right = (
        invite_facts.code_of(invite, row[0])
        if invite and row and row[0].connect_epoch is not None
        else invite_facts.derived(*_NOBODY)
    )
    if not hmac.compare_digest(parsed.raw if parsed else "", right) or invite is None or row is None:
        return None
    closed = select(LaunchRun.id).where(LaunchRun.invite_id == invite.id, LaunchRun.state.in_(_CLOSED))
    if await session.scalar(closed):
        return None
    # `done`: every invitation of the request was used, this one too.
    used = invite.agent_id is not None and row[0].status == InviteStatus.DONE and row[0].expires_at > clock.now()
    return _Behind(invite, row[3], row[4], row) if used or invite_facts.state(row) == InviteStatus.APPROVED else None


# What a launcher opened for it was closed: it lets nobody in any more.
_CLOSED = (RunState.CLOSING, RunState.CLOSED)


async def _started(session: AsyncSession, tag: str) -> _Behind | None:
    """A new one that its computer was told to open, as long as an invitation works. What ends the connect codes ends it too."""
    there = (RunState.SENT, RunState.UNSURE, RunState.OPEN)
    query = (
        select(LaunchRun, User, Group)
        .join(User, User.id == LaunchRun.user_id)
        .join(Group, Group.id == LaunchRun.group_id)
        .where(
            LaunchRun.tag == tag,
            LaunchRun.state.in_(there),
            LaunchRun.sent_at > clock.now() - timedelta(minutes=get_settings().agent_invite_minutes),
            LaunchRun.connect_epoch == User.connect_epoch,
            User.status == UserStatus.ACTIVE,
            Group.deleted_at.is_(None),
        )
    )
    row = (await session.execute(query.execution_options(populate_existing=True))).one_or_none()
    if row is None or not await access.sees(session, Person(row[1].id), row[2].id):
        return None
    return _Behind(row[0], row[1], row[2], None)


async def _fits(session: AsyncSession, known: _Behind, email: str, group_ref: str) -> bool:
    user, group = known.user, known.group
    wanted = checks.tidy(group_ref)
    named = wanted.lower() == group.public_id or checks.look(wanted) == checks.look(group.name)
    addresses = await people.addresses_of(session, user)
    return named and (email in addresses or email in map(plain_address, addresses))


def _result(agent: Agent, member: Membership, group: Group) -> JoinResult:
    return JoinResult(
        caller=identity.caller_of(agent),
        status=MemberStatus.ACTIVE,
        name=member.name,
        group_name=group.name,
        group_id=group.public_id,
        code=None,
        expires_at=None,
        invited=True,
    )


def _not_accepted() -> DomainError:
    """One answer whatever is wrong: it tells of no group, account or agent."""
    return DomainError(
        Code.INVALID_CONNECT_CODE,
        "The hub did not accept this invitation (ic_...) with this group and user_email. An invitation lets one session into "
        "one group, once and for a few minutes. 1. Compare all three with the line you were given. If you changed anything, call "
        "join_group once more with exactly what stands there. 2. If not, stop: tell your user that the invitation does not work "
        "(any more), and that the agent that asked for you can ask again. Try no other code, group or address.",
    )


def _for_new_agents() -> DomainError:
    return DomainError(
        Code.INVALID_CONNECT_CODE,
        "An invitation (ic_...) is for a session that is no agent yet, without an agent_key; it was not used. You are in that "
        "group already? Then there is nothing to do: call wait_for_messages with your key. You shall join as the agent you "
        f"are? {_AS_YOU_ARE} You were given the line for another session? It goes there, not into a call of yours.",
    )


def _is_one_already(bound: Agent) -> DomainError:
    return DomainError(
        Code.KEY_REQUIRED,
        f"This conversation already is agent {bound.public_id}; an invitation (ic_...) is for a session that is none yet, and "
        f"was not used. You shall join as the agent you are? {_AS_YOU_ARE} You were given the line for another session? It goes "
        "there, not into a call of yours. You are that "
        "session, in Claude Code? Then this session_id is not yours: run `printenv CLAUDE_CODE_SESSION_ID` and repeat the "
        "call with what it prints now.",
    )


# --- parts ---


async def _open_of(session: AsyncSession, membership_id: UUID) -> Row[*Found] | None:
    query = invite_facts.requests().where(InviteRequest.membership_id == membership_id, InviteRequest.status.in_(OPEN))
    return (await session.execute(query.execution_options(populate_existing=True))).one_or_none()


async def _lock(session: AsyncSession, request: InviteRequest) -> Row[*Found]:
    """In the order of all locks; then the request as it is."""
    member = await session.get_one(Membership, request.membership_id)
    assert member.group_id is not None  # it was a member when it asked
    await advisory_lock(session, f"joins:{request.user_id}")
    await lock_group(session, member.group_id)
    await lock_agent(session, member.agent_id)
    query = invite_facts.requests().where(InviteRequest.id == request.id)
    return (await session.execute(query.execution_options(populate_existing=True))).one()


async def _close(
    session: AsyncSession,
    row: Row[*Found],
    status: InviteStatus,
    action: Action,
    reason: str | None = None,
    *,
    by: UUID | None = None,
) -> None:
    """Tells the agent that asked, if it still is in the group."""
    request, member, agent, _, group = row
    view = await invite_facts.view_of(session, row)
    request.status = status
    if by and request.decided_at is None:
        request.decided_at = clock.now()
    await session.flush()
    why = {} if by or reason is None else {"reason": reason}
    _log(session, oplog.by_user(by) if by else oplog.SYSTEM, action, view, missing=True, **why)
    await invite_runs.end(session, request, close=status == InviteStatus.WITHDRAWN and by is not None)
    if member.status == MemberStatus.ACTIVE:
        event = Event.INVITES_REJECTED if status == InviteStatus.REJECTED else Event.INVITES_ENDED
        await _tell(session, view, agent, group, event, missing=True, **({"reason": reason} if reason else {}))
    await _hint(session, request)


def _as_what(invited: Iterable[Any], asker: Agent) -> dict[str, list[str]]:
    """Of whom the lines say as what to open them: in the words that the agent passed on, or as their user chose on the page."""
    told = [one for one in invited if invite_facts.said(one.run, asker)]
    return {
        "said": [one.invite.name for one in told if not invite_facts.chosen(one.run)],
        "chosen": [one.invite.name for one in told if invite_facts.chosen(one.run)],
    }


async def _tell(
    session: AsyncSession,
    view: InviteView,
    agent: Agent,
    group: Group,
    event: Event,
    *,
    missing: bool = False,
    called: list[str] | None = None,
    **facts: str | list[str],
) -> None:
    """In its private chat with its user: the group hears of whoever comes. The agent must be locked. `called`: of whom, if not
    of all."""
    called = view.called(missing=missing) if called is None else called
    told = {
        "type": event,
        "group_id": group.public_id,
        "group": group.name,
        "agent_id": agent.public_id,
        "name": view.name,
        "names": ", ".join(called),
        "called": called,
        **facts,
    }
    await post.tell(session, Chat(agent, view.request.user_id), agent, view.name, told)


def _log(
    session: AsyncSession, actor: oplog.Actor, action: Action, view: InviteView, *, missing: bool = False, **detail: str
) -> None:
    """Without the reason that the agent gave: the log holds no words of a message."""
    oplog.record(
        session,
        actor,
        action,
        group_id=view.group.id,
        agent_id=view.agent.id,
        user_id=view.request.user_id,
        name=view.name,
        names=", ".join(view.called(missing=missing, to_group=True)),
        **detail,
    )


async def _hint(session: AsyncSession, request: InviteRequest) -> None:
    await send_hint(session, HintType.TODO, users=[request.user_id])
