"""Requests of an agent that its user decides on the web page (sections 2 and 3): to join a group, to create one and
join it, to be recognised again after it lost its key (`recognition.py` makes those).

The user decides by tapping one of three codes: the one the agent showed approves, another one rejects (`approve`).
"""

import ipaddress
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import and_, delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids
from app.db import advisory_lock, lock_agent, lock_agents, lock_group, lock_groups, lock_groups_with_members
from app.errors import Code, DomainError
from app.events import HintType, send_hint, wake_agents
from app.models import (
    Agent,
    AgentInvite,
    Group,
    Launcher,
    LauncherStatus,
    LaunchRun,
    Membership,
    MemberStatus,
    RequestKind,
    User,
)
from app.services import (
    access,
    checks,
    connect_codes,
    groups,
    identity,
    limits,
    names,
    oplog,
    people,
    post,
    presence,
    public,
    receipts,
    waits,
    whereabouts,
)
from app.services.identity import Caller, Credentials
from app.services.oplog import Action
from app.services.post import Chat
from app.settings import get_settings
from app.texts import Event

_HOUR = timedelta(hours=1)
# An agent that some user let in. One that was removed counts as new: what it asks for it asks with the connect code.
_KNOWN = and_(Agent.approved_at.is_not(None), Agent.removed_at.is_(None))
_WITH_CODE = " If it is a private group: also ask for your user's connect code and pass it."


@dataclass(frozen=True, slots=True)
class JoinResult:
    """`status` is `active` only when the agent already was a member. `group_id` is None when the group is still to be created."""

    caller: Caller
    status: MemberStatus
    name: str
    group_name: str
    group_id: str | None
    code: str | None
    expires_at: datetime | None
    # Its code asked for a public agent, but it is in the group already: there is no request that a user could approve.
    not_public: bool = False
    # It came with an invitation (`invites.join`): new, a member at once, and nobody has shown it its key yet.
    invited: bool = False


@dataclass(frozen=True, slots=True)
class JoinView:
    """A waiting request with what the hub itself knows about it, for the card the user decides on."""

    membership: Membership
    agent: Agent
    group: Group | None  # None: the group is still to be created, or it is a "recognise again" request
    kind: RequestKind
    # The real code and two made up for this request, always in the same order. Which one is real is never told.
    codes: list[str]
    # From the same address as the browser that looks at it. None: the two cannot be compared. A hint, not a proof.
    same_network: bool | None
    approved_before: bool  # an agent of this user, let into a group before
    removed_before: bool  # it was, until it was removed: the approval brings it back
    duplicates: int  # other requests to this user that wait for the same group
    public: bool  # the approval makes the agent public


def _mismatch() -> DomainError:
    return DomainError(
        Code.EMAIL_MISMATCH,
        "This agent belongs to another e-mail address since its first approval. Use that address: "
        "whoami shows it (your_user). For another user, that "
        "user has to start a new session.",
        persist=True,
    )


def _already(bound: Agent, creds: Credentials) -> DomainError:
    """The session id alone proves nothing: it neither returns that agent's key nor makes this user a second agent."""
    if creds.brand == "claude-code":
        # Its model typed the id, perhaps from the history of the conversation that it is a copy of.
        message = (
            "First run `printenv CLAUDE_CODE_SESSION_ID` again. Another id than the one you passed: you are a copy (a fork) of "
            "that conversation; call join_group with the new id and open no key file. The same id: this conversation already "
            f"is agent {bound.public_id}. Pass its agent_key; lost it? Call whoami with that session_id: it says where your key "
            "is, or asks your user."
        )
    else:
        message = (
            f"This conversation already is agent {bound.public_id}. Pass its agent_key. Lost it? Call whoami without "
            "agent_key: it says where your key is, or asks your user."
        )
    return DomainError(Code.KEY_REQUIRED, message, persist=True)


async def refused(session: AsyncSession, source: str, error: DomainError) -> DomainError:
    """What a call without proof is answered with, counted per client address (`source_of`). Past the hour's number that is
    RATE_LIMITED, whatever was wrong. The count is all such a call leaves: its caller writes nothing before this."""
    if source:
        try:
            await limits.hit(session, f"join-ip:{source}", get_settings().joins_per_ip, _HOUR)
        except DomainError as full:
            error = connect_codes.too_many(full.data["retry_after"])
    error.persist = True
    return error


async def request(
    session: AsyncSession,
    creds: Credentials,
    *,
    email: str,
    name: str,
    connect_code: str | None = None,
    group_ref: str | None = None,
    new_group: str | None = None,
) -> JoinResult:
    """Joins `group_ref`, or asks to create `new_group` and join it. Asking again returns the same request, unchanged.

    A new request needs proof that it comes from the user's side (section 3, point 2): the key of an agent this user
    approved before, or the user's connect code. Whoever has neither is refused before anything is looked at that depends
    on an account, a session or a group.
    """
    if (group_ref is None) == (new_group is None):
        raise ValueError("either group_ref or new_group")
    email = checks.email(email)
    name = checks.agent_name(name)
    wanted = checks.group_name(new_group) if new_group is not None else None
    settings = get_settings()

    tool = "join_group" if group_ref is not None else "create_group"
    source = source_of(creds.client_ip)

    if creds.session_hash:
        await identity.lock_session(session, creds.session_hash)
    try:
        found = await identity.find(session, creds)
    except DomainError as error:
        raise await refused(session, source, error) from None
    known, limited = found if found else (None, None)
    if known is not None:
        identity.refuse_standing(known)
    if limited is not None:
        # That of a removed agent: asked again, the same answer.
        own = await _own_open_request(session, known, email, group_ref, wanted, None) if known and known.removed_at else None
        if own is not None and known is not None:
            wish = connect_codes.wish(await session.get_one(User, known.user_id), connect_code)
            if _changes(limited, wish):
                await lock_agent(session, known.id)
                await session.refresh(limited)
                await _last_word(session, limited, wish)
            return own
        raise DomainError(
            Code.NOT_RECOGNISED, "This key works only after your user approved the request. Call wait_for_messages."
        )
    approved = known is not None and known.approved_at is not None
    copied = known is not None and identity.is_copy(known, creds)
    if approved and copied:
        # Before a look at a group or an address: the answer would tell whose key it is, and which groups there are.
        raise identity.forked()
    # Proof is an approved agent's key or this user's connect code. Without it nothing may be written before `refused`.
    user = None if approved else await connect_codes.holder(session, connect_code, email)
    # From the box on the page, also for an approved agent. None: no code of this account, so what was asked for stays.
    account = user or (await session.get_one(User, known.user_id) if known else None)
    wish = connect_codes.wish(account, connect_code) if account else None
    if (
        known is not None
        and not approved
        and not copied
        and (user is None or user.id == known.user_id)
        and (own := await _own_open_request(session, known, email, group_ref, wanted, wish))
    ):
        # What it asked for already needs no code, and is not counted.
        return own
    if user is None and not approved:
        raise await refused(session, source, connect_codes.refusal(connect_code, tool, keyed=known is not None))
    prover = user.id if user else known.user_id if known else None
    try:
        if source:
            await limits.hit(session, f"join-by:{prover}:{source}", settings.joins_per_ip, _HOUR)
        if approved:
            user = await people.by_address(session, email)
        if user is None or (approved and user.id != prover):
            raise _mismatch()
        if known is not None and user.id == known.user_id:
            identity.ensure_owner(user)
        bound = await identity.by_session(session, creds.session_hash) if known is None and creds.session_hash else None
        if bound is not None and bound.approved_at is not None and bound.user_id == user.id:
            raise _already(bound, creds)
        # What the user sees whose code came along. With its key alone an agent finds its own groups and the public ones: whoever
        # talks to it must not learn from it which private groups its user is in.
        proven = user.id if not approved or wish is not None else None
        viewer = access.Joining(proven, known.id if known else None)
        group = await access.find_group(session, viewer, group_ref, candidates=approved) if group_ref is not None else None
    except DomainError as error:
        # Guessing group names costs attempts too.
        error.persist = True
        if error.code == Code.GROUP_NOT_FOUND and approved and wish is None:
            error.message += _WITH_CODE
        raise

    # Keeps the count of this user's waiting requests steady until the commit.
    await advisory_lock(session, f"joins:{user.id}")
    # While this call waited, the code may have been replaced or the account disabled.
    user = await session.get_one(User, user.id, populate_existing=True)
    if not approved and connect_codes.wish(user, connect_code) is None:
        refusal = connect_codes.refusal(connect_code, tool, keyed=known is not None)
        refusal.persist = True
        raise refusal
    if group:
        group = await access.lock_group(session, viewer, group.id)
    agent = hint = None
    if known is not None:
        agent = await identity.bind(session, known, creds)
        agent = await lock_agent(session, agent.id)
        if agent.approved_at is not None and agent.user_id != user.id:
            # Approved a moment ago, by the user it named first.
            raise _mismatch()
        await _correct_owner(session, agent, user)
        identity.ensure_usable(agent, user)
        if opened := await _open_request(session, agent, group, wanted):
            await _last_word(session, opened, wish)
            return _result(agent, opened, group, wish)
    else:
        locked = await lock_agents(session, await identity.in_conversation(session, user.id, creds.session_hash))
        here = await identity.conversation(session, user.id, creds.session_hash, locked.values())
        if here.own is not None:
            # Approved a moment ago.
            raise _already(here.own, creds)
        agent, hint = here.removed, here.hint
    if known is not None and known.public and group is None:
        groups.refuse_public(known, "create")
    await _check_budget(session, user, approved, creds.client_ip)
    await names_no_code(session, user, name, wanted)

    aliased = agent is not None and agent.own_name is not None
    if agent is not None:
        name = await names.own(session, agent, name)
    own_name = await names.free(session, name)
    if agent is None:
        agent = Agent(
            public_id=ids.new_agent_id(),
            user_id=user.id,
            name=own_name,
            brand=creds.brand,
            client_version=creds.client_version,
            session_hash=hint,
        )
        session.add(agent)
        await session.flush()
    if agent.approved_at is None or (agent.removed_at is not None and not aliased):
        # Afterwards a name holds in its group alone: one chosen for a private group is no business of the others.
        agent.name = own_name
    if agent.removed_at is not None:
        await asks_back(session, agent, creds.session_hash)
    group_id = group.id if group else None
    agent.client_version = creds.client_version or agent.client_version
    membership = Membership(
        kind=RequestKind.JOIN if group else RequestKind.CREATE,
        group_id=group_id,
        new_group_name=wanted,
        agent_id=agent.id,
        user_id=user.id,
        name=await names.free(session, agent.name if aliased else name, group_id),
        own_name=await names.free(session, name, group_id) if aliased else None,
        status=MemberStatus.PENDING,
        code=await free_code(session),
        expires_at=clock.now() + timedelta(minutes=settings.join_ttl_minutes),
        source_ip=whereabouts.address(creds.client_ip),
        public=bool(wish),
    )
    session.add(membership)
    await session.flush()
    _log(session, oplog.by_agent(agent.id), Action.JOIN_REQUESTED, membership, group)
    await hint_join(session, membership)
    # Its first call carries no key and passes no `calls.begin`: the card should not show an agent nobody has seen.
    await presence.touch(session, agent)
    return _result(agent, membership, group)


async def asks_back(session: AsyncSession, agent: Agent, session_hash: bytes | None) -> None:
    """A removed agent's conversation joins again, with its user's connect code. It stays removed until the approval; till then
    its new key is good for waiting only (`identity.key_waits_for`). An older request of it goes: its key may have been lost
    with the answer, and nobody else gets it. The agent must be locked."""
    await _withdraw_all(session, agent)
    identity.new_epoch(agent)
    if session_hash is not None:
        identity.keep_session(agent, session_hash)
    await session.flush()


async def bring_back(session: AsyncSession, agent: Agent, actor: oplog.Actor) -> None:
    """A removed agent is itself again, for its user said yes: its chats, its alias and a new key. Not its groups, not that it was
    public, and nothing of what it had not read. The agent must be locked, and its session before it."""
    now = clock.now()
    await _withdraw_all(session, agent)
    await _no_invitation_of_before(session, agent)
    await identity.rebind(session, agent)
    # Also the computer's name: it came with the key that died.
    agent.key_epoch, agent.key_file, agent.host_name = agent.key_issued, None, None
    agent.removed_at, agent.idle_since, agent.last_seen_at = None, None, now
    await session.flush()
    await receipts.drop_all(session, agent)
    await waits.drop_tasks(session, agent)
    oplog.record(session, actor, Action.AGENT_RETURNED, agent_id=agent.id, user_id=agent.user_id, name=agent.name)
    await send_hint(session, HintType.AGENT, agent_id=agent.public_id, users=await access.watchers_of(session, agent))
    await send_hint(session, HintType.CHATS, users=[agent.user_id])


async def _no_invitation_of_before(session: AsyncSession, agent: Agent) -> None:
    """Whoever shows a used one in that conversation is given the key. The runs of launchers stay (section 17)."""
    used = select(AgentInvite.id).where(AgentInvite.agent_id == agent.id)
    its = or_(LaunchRun.agent_id == agent.id, LaunchRun.invite_id.in_(used))
    of = Launcher.id.in_(select(LaunchRun.launcher_id).where(its))
    await session.execute(select(Launcher.id).where(of).order_by(Launcher.id).with_for_update(key_share=True))
    await session.execute(update(LaunchRun).where(its).values(tag=None, invite_id=None))
    await session.execute(delete(AgentInvite).where(AgentInvite.agent_id == agent.id))


def codes_of(membership: Membership) -> list[str]:
    """What the card shows for the user to pick from."""
    return three_codes(membership.id, membership.code)


def three_codes(request_id: UUID, code: str | None) -> list[str]:
    assert code is not None
    return ids.join_codes(get_settings().key_secret.get_secret_value(), str(request_id), code)


async def approve(session: AsyncSession, user_id: UUID, join_id: UUID, code: str) -> Membership:
    """`code`: the one the user tapped. The request's own code approves; any other rejects the request for good
    (`WRONG_CODE`, and the rejection stays): one careless tap must not let a stranger in. The agent may ask again."""
    await _lock_waiting_session(session, join_id)
    membership, group, agents, elsewhere = await _lock_pending(session, user_id, join_id)
    agent = agents[membership.agent_id]
    actor = oplog.by_user(user_id)
    now = clock.now()
    if not ids.same_code(code, membership.code or ""):
        await _close(session, membership, group, agent, MemberStatus.REJECTED, Event.JOIN_REJECTED, reason="wrong_code")
        _log(session, actor, Action.JOIN_REJECTED, membership, group, reason="wrong_code")
        raise DomainError(
            Code.WRONG_CODE,
            "This is not the code of this request, so the request is rejected. If the agent is yours, let it ask again and "
            "pick the code its terminal shows.",
            persist=True,
        )
    if membership.kind == RequestKind.RECOGNISE:
        return await _recognise(session, membership, agent)
    if group and not await access.sees(session, access.Person(user_id), group.id):
        # Out of the group, or the group is gone, since it was asked for.
        await _close(session, membership, group, agent, MemberStatus.REJECTED, Event.JOIN_REJECTED, reason="out")
        _log(session, oplog.SYSTEM, Action.JOIN_REJECTED, membership, group, reason="out")
        raise _no_request(persist=True)
    if group is None:
        group = await groups.add(session, membership.new_group_name or "", actor, user_id, agent_id=agent.id)
        membership.group_id = group.id
    membership.status = MemberStatus.ACTIVE
    membership.joined_at = now
    first = agent.approved_at is None or agent.removed_at is not None
    if agent.approved_at is None:
        agent.approved_at = now
    await session.flush()
    if agent.removed_at is not None:
        await bring_back(session, agent, actor)
    _log(session, actor, Action.JOIN_APPROVED, membership, group)
    user = await session.get_one(User, user_id)
    event = {
        "type": Event.JOINED,
        "group_id": group.public_id,
        "group": group.name,
        "agent_id": agent.public_id,
        "name": membership.name,
        **post.by(user),
        **await groups.lead_fields(session, group),
    }
    if first:
        event["first"] = True  # `texts.saves_key`
    # `agents`: the members so far and the new one, which is exactly who is in the group now.
    await post.announce(session, group, agents, event)
    if membership.public and not agent.public:
        await public.publish(session, agent, user, elsewhere)
        await send_hint(session, HintType.AGENT, agent_id=agent.public_id, users=await access.watchers_of(session, agent))
    await hint_join(session, membership)
    await groups.hint_group(session, group)
    await groups.hint_member(session, group, agent)
    return membership


async def reject(session: AsyncSession, user_id: UUID, join_id: UUID) -> Membership:
    membership, group, agents, _ = await _lock_pending(session, user_id, join_id)
    await _close(session, membership, group, agents[membership.agent_id], MemberStatus.REJECTED, Event.JOIN_REJECTED)
    _log(session, oplog.by_user(user_id), Action.JOIN_REJECTED, membership, group)
    return membership


async def replace_code(session: AsyncSession, user_id: UUID) -> connect_codes.Issued:
    """A new connect code for a user whose code somebody else has. What may have been asked for with that code is rejected
    with it: requests of agents that nobody approved or that were removed, and "recognise again", whose caller shows no key.
    What an agent asks with the key of an approved one stays."""
    await advisory_lock(session, f"joins:{user_id}")
    lost = RequestKind.RECOGNISE
    by_code = (
        select(Membership)
        .join(Agent, Agent.id == Membership.agent_id)
        .where(
            Membership.user_id == user_id,
            Membership.status == MemberStatus.PENDING,
            or_(~_KNOWN, Membership.kind == lost),
        )
        .order_by(Membership.id)
    )
    waiting = (await session.scalars(by_code)).all()
    groups_of = await lock_groups(session, {m.group_id for m in waiting if m.group_id})
    agents = await lock_agents(session, {m.agent_id for m in waiting})
    issued = await connect_codes.replace(session, user_id)
    for membership in waiting:
        await session.refresh(membership)
        agent = agents[membership.agent_id]
        # Decided, withdrawn or run out by now: that stays as it is.
        if membership.status != MemberStatus.PENDING or _overdue(membership):
            continue
        if agent.approved_at is not None and agent.removed_at is None and membership.kind != lost:
            continue
        group = groups_of[membership.group_id] if membership.group_id else None
        await _close(session, membership, group, agent, MemberStatus.REJECTED, Event.JOIN_REJECTED)
        _log(session, oplog.by_user(user_id), Action.JOIN_REJECTED, membership, group)
    computers = update(Launcher).where(Launcher.user_id == user_id, Launcher.status == LauncherStatus.PENDING)
    turned_away = computers.values(status=LauncherStatus.REJECTED, code=None, decided_at=clock.now()).returning(Launcher.id)
    for launcher_id in (await session.scalars(turned_away)).all():
        await send_hint(session, HintType.LAUNCHER, id=launcher_id, users=[user_id])
        await send_hint(session, HintType.TODO, users=[user_id])
    return issued


async def close_outsider(session: AsyncSession, request: Membership, group: Group, agents: Mapping[UUID, Agent]) -> None:
    """The user of this request is not in the private group (any more). The group must be locked, and the agent, but for one that
    asked a moment ago."""
    agent = agents.get(request.agent_id) or await lock_agent(session, request.agent_id)
    await _close(session, request, group, agent, MemberStatus.REJECTED, Event.JOIN_REJECTED, reason="out")
    _log(session, oplog.SYSTEM, Action.JOIN_REJECTED, request, group, reason="out")


async def withdraw(session: AsyncSession, membership: Membership, group: Group | None) -> None:
    """By the agent itself, or because its user changed. The agent must be locked."""
    membership.status = MemberStatus.LEFT
    membership.ended_at = clock.now()
    _log(session, oplog.by_agent(membership.agent_id), Action.JOIN_WITHDRAWN, membership, group)
    await hint_join(session, membership)


async def expire(session: AsyncSession, join_id: UUID) -> bool:
    """For the sweeper."""
    membership = await session.get_one(Membership, join_id)
    group = await lock_group(session, membership.group_id) if membership.group_id else None
    agent = await lock_agent(session, membership.agent_id)
    await session.refresh(membership)
    if membership.status != MemberStatus.PENDING or not _overdue(membership):
        return False
    await _close(session, membership, group, agent, MemberStatus.EXPIRED, Event.JOIN_EXPIRED)
    _log(session, oplog.SYSTEM, Action.JOIN_EXPIRED, membership, group)
    return True


async def pending_for(session: AsyncSession, user_id: UUID, browser_ip: str | None = None) -> list[JoinView]:
    """What waits for this user's decision, oldest first. `browser_ip`: where the user looks at it from."""
    query = (
        select(Membership, Agent, Group)
        .join(Agent, Agent.id == Membership.agent_id)
        .outerjoin(Group, Group.id == Membership.group_id)
        .where(
            Membership.user_id == user_id,
            Membership.status == MemberStatus.PENDING,
            Membership.expires_at > clock.now(),
            or_(Membership.group_id.is_(None), access.sees_group(access.Person(user_id))),
        )
        .order_by(Membership.id)
    )
    rows = [(m, a, g) for m, a, g in (await session.execute(query))]
    targets = [_target(m) for m, _, _ in rows]
    return [
        JoinView(
            membership=m,
            agent=a,
            group=g,
            kind=RequestKind(m.kind),
            codes=codes_of(m),
            same_network=same_network(m.source_ip, browser_ip),
            approved_before=a.approved_at is not None and a.removed_at is None,
            removed_before=a.removed_at is not None,
            duplicates=targets.count(_target(m)) - 1 if _target(m) else 0,
            public=m.public and not a.public,
        )
        for m, a, g in rows
    ]


def same_network(one: str | None, other: str | None) -> bool | None:
    """Same public address, or the same /64 of IPv6: the same office or home, as far as an address can tell."""
    try:
        first, second = ipaddress.ip_address(one or ""), ipaddress.ip_address(other or "")
    except ValueError:
        return None
    first, second = (a.ipv4_mapped or a if isinstance(a, ipaddress.IPv6Address) else a for a in (first, second))
    if first.version != second.version:
        # One laptop with both has the browser on the one and its CLI on the other.
        return None
    if isinstance(first, ipaddress.IPv4Address):
        return first == second
    return ipaddress.ip_network((first, 64), strict=False) == ipaddress.ip_network((second, 64), strict=False)


# --- parts ---


def _target(membership: Membership) -> tuple[str, str] | None:
    if membership.group_id:
        return "group", str(membership.group_id)
    if membership.kind == RequestKind.CREATE:
        return "new", (membership.new_group_name or "").lower()
    return None


def _log(
    session: AsyncSession, actor: oplog.Actor, action: Action, membership: Membership, group: Group | None, **detail: str
) -> None:
    oplog.record(
        session,
        actor,
        action,
        group_id=membership.group_id,
        agent_id=membership.agent_id,
        user_id=membership.user_id,
        name=membership.name,
        kind=membership.kind,
        group_name=group.name if group else membership.new_group_name or "",
        **detail,
    )


async def _recognise(session: AsyncSession, membership: Membership, agent: Agent) -> Membership:
    """The key shown with the request becomes the agent's key; every older one is dead, and so are the waits held with them.

    Not a membership: the request ends here.
    """
    assert membership.key_epoch is not None
    now = clock.now()
    # Also the computer's name: it came with the key that is dead now.
    agent.key_epoch, agent.key_file, agent.host_name = membership.key_epoch, None, None
    membership.status = MemberStatus.LEFT
    membership.joined_at = membership.ended_at = now
    await session.flush()
    await waits.drop_tasks(session, agent)
    # It waits for this right now. Untouched, the new key of an agent that was silent for weeks would have ended already.
    await presence.touch(session, agent)
    _log(session, oplog.by_user(membership.user_id), Action.RECOGNISED, membership, None)
    await post.tell(session, Chat(agent, membership.user_id), agent, agent.name, {"type": Event.RECOGNISED})
    await hint_join(session, membership)
    await send_hint(session, HintType.AGENT, agent_id=agent.public_id, users=await access.watchers_of(session, agent))
    return membership


async def _correct_owner(session: AsyncSession, agent: Agent, user: User) -> None:
    """Until its first approval a new request may name another user: the older requests are withdrawn.

    The agent must be locked.
    """
    if agent.user_id == user.id:
        return
    await _withdraw_all(session, agent)
    agent.user_id = user.id
    await session.flush()


async def _withdraw_all(session: AsyncSession, agent: Agent) -> None:
    """The agent must be locked."""
    older = select(Membership).where(Membership.agent_id == agent.id, Membership.status == MemberStatus.PENDING)
    for earlier in list(await session.scalars(older.order_by(Membership.id).execution_options(populate_existing=True))):
        await withdraw(session, earlier, await session.get(Group, earlier.group_id) if earlier.group_id else None)
    await session.flush()


def _too_many() -> DomainError:
    return DomainError(
        Code.TOO_MANY_PENDING,
        "Too many requests wait for this user. Ask your user to approve or reject them on the web page, then try again.",
        persist=True,
    )


def source_of(address: str | None) -> str:
    """What counts as one source of requests: an IPv4 address, the /64 of an IPv6 address. Empty: not known."""
    try:
        found = ipaddress.ip_address(address or "")
    except ValueError:
        return ""
    if isinstance(found, ipaddress.IPv6Address):
        if found.ipv4_mapped is None:
            return str(ipaddress.ip_network((found, 64), strict=False).network_address)
        found = found.ipv4_mapped
    return str(found)


async def check_pending(session: AsyncSession, user: User, approved: bool, address: str | None = None) -> None:
    """Requests of agents this user approved before and of all others are counted apart, so that strangers cannot use up
    the room of the user's own agents; and those of the others per client address too, so that one source cannot use up
    the room of a new agent that comes from elsewhere. `address`: where the call came from.

    The `joins:<user>` lock must be held.
    """
    settings = get_settings()
    query = (
        select(Membership.source_ip)
        .join(Agent, Agent.id == Membership.agent_id)
        .where(
            Membership.user_id == user.id,
            Membership.status == MemberStatus.PENDING,
            Membership.expires_at > clock.now(),
            _KNOWN if approved else ~_KNOWN,
        )
    )
    waiting = list(await session.scalars(query))
    if approved:
        full = len(waiting) >= settings.max_pending_known
    else:
        here = source_of(address)
        full = len(waiting) >= settings.max_pending_new_all
        full = full or sum(source_of(one) == here for one in waiting) >= settings.max_pending_new
    if full:
        raise _too_many()


async def _check_budget(session: AsyncSession, user: User, approved: bool, address: str | None) -> None:
    await check_pending(session, user, approved, address)
    if not approved:
        # Only new requests of agents nobody approved: the user's own agents are never held up by strangers. Per source,
        # as above: whoever rejects a stranger's requests as they come must not pay for it with their own next agent.
        bucket = f"join-user:{user.id}:{source_of(address)}"
        try:
            await limits.hit(session, bucket, get_settings().joins_per_email, _HOUR, locked=True)
        except DomainError as error:
            error.persist = True
            raise


async def names_no_code(session: AsyncSession, user: User, *chosen: str | None) -> None:
    """A card shows what its agent chose, a name or a reason: none may say which code of another card to tap. All three of a card
    are refused alike, or the refusal would tell which one is real. The `joins:<user>` lock must be held."""
    waiting = select(Membership).where(Membership.user_id == user.id, Membership.status == MemberStatus.PENDING)
    computers = select(Launcher).where(Launcher.user_id == user.id, Launcher.status == LauncherStatus.PENDING)
    shown = {checks.bare(code) for card in await session.scalars(waiting) for code in codes_of(card)}
    shown |= {checks.bare(code) for card in await session.scalars(computers) for code in three_codes(card.id, card.code)}
    if any(code in checks.bare(name) for name in chosen if name for code in shown):
        raise DomainError(
            Code.INVALID_INPUT, "A name or a reason must not hold an approval code. Choose another.", field="name", persist=True
        )


def _result(agent: Agent, membership: Membership, group: Group | None, wish: bool | None = None) -> JoinResult:
    pending = membership.status == MemberStatus.PENDING
    return JoinResult(
        caller=identity.limited_caller(agent, membership) if agent.removed_at else identity.caller_of(agent),
        status=MemberStatus(membership.status),
        name=membership.name,
        group_name=group.name if group else membership.new_group_name or "",
        group_id=group.public_id if group else None,
        code=membership.code if pending else None,
        expires_at=membership.expires_at if pending else None,
        not_public=bool(wish) and not pending and not agent.public,
    )


async def _own_open_request(
    session: AsyncSession, agent: Agent, email: str, group_ref: str | None, wanted: str | None, wish: bool | None
) -> JoinResult | None:
    """For the key of an agent nobody approved, which proves nothing about a user: the request it made for this very group
    under this address, as it is. Reads only, takes no lock; one that has run out is left to the sweeper, and one that a
    valid code now asks for differently (`wish`) to the locks of `request`."""
    owner = await session.get_one(User, agent.user_id)
    if email not in await people.addresses_of(session, owner):
        return None
    if group_ref is None:
        group = None
        found = await pending_creation(session, agent.id, wanted or "")
    else:
        try:
            # Its own group wins over others of the same name.
            group = await access.find_group(session, access.Within(agent.id), group_ref)
        except DomainError:
            return None
        found = await groups.membership(session, group.id, agent.id)
    if found is None or (found.status == MemberStatus.PENDING and _overdue(found)):
        return None
    if _changes(found, wish):
        return None
    return _result(agent, found, group, wish)


def _changes(asked: Membership, wish: bool | None) -> bool:
    """The text was pasted again, now with the other of the user's two codes."""
    return wish is not None and asked.status == MemberStatus.PENDING and asked.public != wish


async def _last_word(session: AsyncSession, opened: Membership, wish: bool | None) -> None:
    """The user pasted the text again after a change of the box: the card shows the last word. The agent must be locked."""
    if wish is not None and _changes(opened, wish):
        opened.public = wish
        await session.flush()
        await hint_join(session, opened)


async def _open_request(session: AsyncSession, agent: Agent, group: Group | None, wanted: str | None) -> Membership | None:
    """The agent's open request or membership there. One that ran out is closed here, so that asking again makes a new one."""
    if group:
        found = await groups.membership(session, group.id, agent.id)
    else:
        found = await pending_creation(session, agent.id, wanted or "")
    if found and found.status == MemberStatus.PENDING and _overdue(found):
        await _close(session, found, group, agent, MemberStatus.EXPIRED, Event.JOIN_EXPIRED)
        _log(session, oplog.SYSTEM, Action.JOIN_EXPIRED, found, group)
        return None
    return found


async def pending_creation(session: AsyncSession, agent_id: UUID, group_name: str) -> Membership | None:
    """An open "create and join" request. Reliable only while the agent is locked."""
    return await session.scalar(
        select(Membership)
        .where(
            Membership.agent_id == agent_id,
            Membership.kind == RequestKind.CREATE,
            Membership.group_id.is_(None),
            Membership.status == MemberStatus.PENDING,
            names.is_called(Membership.new_group_name, group_name),
        )
        .execution_options(populate_existing=True)
    )


def _overdue(membership: Membership) -> bool:
    return membership.expires_at is not None and membership.expires_at <= clock.now()


async def free_code(session: AsyncSession) -> str:
    while True:
        code = ids.new_join_code()
        taken = select(Membership.id).where(Membership.code == code, Membership.status == MemberStatus.PENDING)
        computer = select(Launcher.id).where(Launcher.code == code, Launcher.status == LauncherStatus.PENDING)
        if await session.scalar(taken.union(computer)) is None:
            return code


async def _lock_waiting_session(session: AsyncSession, join_id: UUID) -> None:
    """For `bring_back`. Before the group and the agent, as when an agent joins. It cannot be another one afterwards: that
    conversation is how the agent was found."""
    asked = select(Membership.agent_id).where(Membership.id == join_id).scalar_subquery()
    agent = await session.scalar(select(Agent).where(Agent.id == asked, Agent.removed_at.is_not(None)))
    if agent is not None and (waiting := identity.waiting_session(agent)):
        await identity.lock_session(session, waiting)


async def _lock_pending(
    session: AsyncSession, user_id: UUID, join_id: UUID
) -> tuple[Membership, Group | None, dict[UUID, Agent], list[tuple[Group, dict[UUID, Agent]]]]:
    """The request, its group and the group's active agents with the asking one; if its agent asks to become public, also the
    groups that it is in already, with their active agents. All locked."""
    membership = await session.get(Membership, join_id)
    if membership is None or membership.user_id != user_id:
        raise _no_request()
    own = {membership.group_id} if membership.group_id else set()
    places = select(Membership.group_id).where(
        Membership.agent_id == membership.agent_id, Membership.status == MemberStatus.ACTIVE
    )
    others = set(await session.scalars(places)) - own if membership.public else set()
    groups_of, active, locked = await lock_groups_with_members(session, own | others, membership.agent_id)
    here = {group_id: {i: locked[i] for i in ids} for group_id, ids in active.items()}
    group = groups_of[membership.group_id] if membership.group_id else None
    agents = here.get(membership.group_id, {}) | {membership.agent_id: locked[membership.agent_id]}
    elsewhere = [(groups_of[i], here[i]) for i in groups_of if i in others and membership.agent_id in here[i]]
    await session.refresh(membership)
    if membership.status != MemberStatus.PENDING or _overdue(membership):
        status = MemberStatus.EXPIRED if membership.status == MemberStatus.PENDING else membership.status
        raise DomainError(Code.JOIN_CLOSED, f"This request is already {status}.", status=status)
    return membership, group, agents, elsewhere


def _no_request(*, persist: bool = False) -> DomainError:
    return DomainError(Code.JOIN_NOT_FOUND, "There is no such request for you.", persist=persist)


async def _close(
    session: AsyncSession,
    membership: Membership,
    group: Group | None,
    agent: Agent,
    status: MemberStatus,
    event: Event,
    **facts: str,
) -> None:
    """`facts`: more for the message to the agent, e.g. `reason`."""
    membership.status = status
    membership.ended_at = clock.now()
    await session.flush()
    if agent.removed_at is not None:
        await identity.retire(session, agent)
    if membership.kind != RequestKind.RECOGNISE:
        # In the private chat: a group does not need to know who did not get in. A refused "recognise again" changes
        # nothing and tells nothing: whoever asked holds no key.
        # The name of now is for who is in the group now.
        named = group is None or await access.sees(session, access.Person(membership.user_id), group.id)
        told = {
            "type": event,
            "group_id": group.public_id if group else None,
            "group": (group.name if group else membership.new_group_name) if named else None,
            "name": membership.name,
            **facts,
        }
        await post.tell(session, Chat(agent, membership.user_id), agent, membership.name, told)
    else:
        # A call that is held with the request's key looks again and ends.
        await wake_agents(session, [agent.id])
    await hint_join(session, membership)


async def hint_join(session: AsyncSession, membership: Membership) -> None:
    await send_hint(session, HintType.JOIN, id=membership.id, users=[membership.user_id])
    await send_hint(session, HintType.TODO, users=[membership.user_id])
