"""An agent that lost its key (section 2). Its session id finds the agent, but proves nothing: Codex and Antigravity
send that id to every MCP server their user configured. So the hub only says where the agent saved its key. Where that does
not help, the call needs the user's connect code, and the user decides, with a code as for a join; the key that the decision
makes valid is told once, to the call that opened the request."""

from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.db import advisory_lock, lock_agent
from app.errors import Code, DomainError
from app.models import Agent, AgentKind, Membership, MemberStatus, RequestKind, User
from app.services import calls, connect_codes, identity, joins, key_file, limits, oplog, whereabouts
from app.services.identity import Caller, Credentials
from app.services.oplog import Action
from app.settings import get_settings


@dataclass(frozen=True, slots=True)
class WhoAmI:
    """`code`: set while the caller waits to be recognised again; it shows the code to its user, as for a join.

    Then `caller.agent_key` is the key that the approval will make valid, and `caller.limited` is true.
    """

    caller: Caller
    code: str | None = None
    expires_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class SavedKey:
    """`read_with`: the command that shows the caller the key file of its own conversation. Nothing about the agent."""

    read_with: str


async def whoami(
    session: AsyncSession, creds: Credentials, last_seen: int | None = None, connect_code: str | None = None
) -> WhoAmI | SavedKey:
    """With a valid key: who that is; it counts as a call like any other (`calls.begin`). With the key of a waiting
    request: its code again. Without one, from the session of an agent its user approved: where its key file is; or, with
    that user's connect code, a new request to the user. A call without proof only reads until `joins.refused` counts it."""
    if creds.header_key or creds.agent_key:
        try:
            caller = await calls.begin(session, creds, last_seen, limited_ok=True)
        except DomainError as error:
            # An outdated key next to a known session is a lost key.
            if error.code != Code.INVALID_KEY or creds.header_key or not creds.session_hash:
                raise
        else:
            if not caller.limited:
                return WhoAmI(caller)
            request = await identity.key_waits_for(session, await session.get_one(Agent, caller.agent_id))
            return WhoAmI(caller, request.code if request else None, request.expires_at if request else None)
    if not creds.session_hash:
        raise identity.key_required(creds)
    source = joins.source_of(creds.client_ip)
    if not (connect_code or "").strip():
        saved = await key_file.holder(session, creds)
        if saved is not None and saved.key_file and await _owner_of(session, saved):
            return SavedKey(key_file.read_command(creds, saved.key_file))
        known = await _owner_of(session, await identity.by_session(session, creds.session_hash))
        raise await joins.refused(session, source, connect_codes.refusal_to_recognise(None) if known else _unknown_session())
    # The code first, whatever the session: a wrong one learns nothing about it.
    user = await connect_codes.holder(session, connect_code, None)
    if user is None:
        raise await joins.refused(session, source, connect_codes.refusal_to_recognise(connect_code))
    return await _ask(session, creds, user, connect_code)


def _unknown_session() -> DomainError:
    return DomainError(
        Code.UNKNOWN_SESSION,
        "No agent that a user approved is known for this conversation. Call join_group with the group, your user's e-mail "
        "address and connect code (連接碼, cc_...), and a name. You have no connect code? Ask your user for it.",
    )


async def _owner_of(session: AsyncSession, agent: Agent | None) -> User | None:
    """Whom to ask about this agent; None when it is to be treated like no agent at all: nobody approved it (then its
    caller chose the session id, and it has nothing to recover), it was removed (only a join brings it back), or its user's
    account is not active or idle."""
    if agent is None or agent.kind != AgentKind.SESSION or agent.approved_at is None or agent.removed_at is not None:
        return None
    owner = await session.get_one(User, agent.user_id, populate_existing=True)
    try:
        identity.ensure_owner(owner)
    except DomainError:
        return None
    return owner


async def _ask(session: AsyncSession, creds: Credentials, user: User, connect_code: str | None) -> WhoAmI:
    """`user`: whose connect code came along."""
    settings = get_settings()
    source = joins.source_of(creds.client_ip)
    assert creds.session_hash is not None
    await identity.lock_session(session, creds.session_hash)
    found = await identity.by_session(session, creds.session_hash)
    owner = await _owner_of(session, found)
    if found is None or owner is None or owner.id != user.id:
        # Another account's agent: the same answer as for none.
        raise await joins.refused(session, source, _unknown_session())
    await advisory_lock(session, f"joins:{owner.id}")
    if await _owner_of(session, found) is None:
        # Disabled while this call waited.
        raise await joins.refused(session, source, _unknown_session())
    if connect_codes.wish(owner, connect_code) is None:
        # Replaced while this call waited.
        raise await joins.refused(session, source, connect_codes.refusal_to_recognise(connect_code))
    try:
        agent = await lock_agent(session, found.id)
        identity.ensure_usable(agent, owner)
        if await identity.pending_recognition(session, agent.id):
            # The key that request would make valid went to whoever opened it, and to nobody else: a second caller
            # that knows the session id must not ride the one approval. Nothing of the request is restated here.
            raise DomainError(
                Code.NOT_RECOGNISED,
                "A request to recognise this conversation again already waits for the user's decision. If you opened it, "
                "call whoami or wait_for_messages with the agent_key that whoami gave you then. If you never got that key, "
                'the request is not yours: tell your user to reject the "recognise again" request on the web page, then '
                "call whoami again.",
            )
        await _close_overdue(session, agent.id)
        await limits.hit(session, f"recognise:{agent.id}", settings.recognitions_per_agent, timedelta(hours=1), locked=True)
        await joins.check_pending(session, owner, True, creds.client_ip)
    except DomainError as error:
        error.persist = True
        raise
    request = Membership(
        kind=RequestKind.RECOGNISE,
        agent_id=agent.id,
        user_id=owner.id,
        name=agent.name,
        own_name=agent.own_name,
        status=MemberStatus.PENDING,
        code=await joins.free_code(session),
        expires_at=clock.now() + timedelta(minutes=settings.join_ttl_minutes),
        source_ip=whereabouts.address(creds.client_ip),
        key_epoch=identity.new_epoch(agent),
    )
    session.add(request)
    await session.flush()
    oplog.record(
        session,
        oplog.by_agent(agent.id),
        Action.JOIN_REQUESTED,
        agent_id=agent.id,
        user_id=owner.id,
        name=agent.name,
        kind=RequestKind.RECOGNISE,
    )
    await joins.hint_join(session, request)
    return WhoAmI(identity.limited_caller(agent, request), request.code, request.expires_at)


async def _close_overdue(session: AsyncSession, agent_id: UUID) -> None:
    """One that ran out before the sweeper came by: only one request per agent may wait."""
    stale = select(Membership).where(
        Membership.agent_id == agent_id, Membership.kind == RequestKind.RECOGNISE, Membership.status == MemberStatus.PENDING
    )
    for request in await session.scalars(stale.execution_options(populate_existing=True)):
        request.status, request.ended_at = MemberStatus.EXPIRED, clock.now()
        await joins.hint_join(session, request)
    await session.flush()
