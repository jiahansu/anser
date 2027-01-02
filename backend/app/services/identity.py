"""Agent identity (section 2). The key is the only credential; a vendor's session id only helps to find an agent again
(`recognition.py`) and to notice a forked conversation."""

import ipaddress
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids, sealed
from app.db import advisory_lock, lock_agents
from app.errors import Code, DomainError
from app.models import Agent, AgentKind, Membership, MemberStatus, RequestKind, User, UserStatus
from app.services import checks, ops, whereabouts
from app.settings import get_settings

BRANDS = ("claude-code", "antigravity", "codex", "hermes", "gemini", "opencode", "cursor", "copilot", "other")
_BRAND_WORDS = (
    ("claude-code", "claude-code"),
    ("antigravity", "antigravity"),
    ("codex", "codex"),
    ("hermes-agent", "hermes"),
    ("gemini-cli", "gemini"),
    ("opencode", "opencode"),
    ("cursor", "cursor"),
    ("grok", "cursor"),
    ("copilot", "copilot"),
)
CALL_ID = re.compile(r"toolu_[A-Za-z0-9]{8,64}")
_PRODUCT = re.compile(r"([\w.-]{1,40})/([\w.+-]{1,40})")
_AGY = "antigravity.google/"
# These clients send their session id with every call: next to the same key another id, or none, is another conversation.
_SESSION_ON_WIRE = frozenset({"codex", "antigravity"})


def brand_of(client_name: str | None, user_agent: str | None) -> str:
    """What the client says it is. Good for an icon, never for a permission."""
    for source in (client_name, user_agent):
        for word, brand in _BRAND_WORDS:
            if source and word in source.lower():
                return brand
    return "other"


def version_of(brand: str, client: tuple[str, str] | None, user_agent: str | None) -> str | None:
    """The number beside the name that says the brand, first in the User-Agent: Antigravity gives its real one only there. A
    library that carries the call has a number as well, and is no CLI: `python-httpx2/2.18.1` of Hermes."""
    for name, version in (*_PRODUCT.findall((user_agent or "")[:400]), *([client] if client else [])):
        if brand != "other" and brand_of(name, None) == brand:
            return version[:40] or None
    return None


def session_from_meta(brand: str, meta: Mapping[str, Any] | None) -> str | None:
    """The vendor's session id from a tool call's `_meta`. Subagents share their parent's."""
    keys = [_AGY + "root_conversation_id", _AGY + "conversation_id"]
    if brand == "codex":
        keys += ["sessionId", "threadId"]
    for key in keys:
        value = (meta or {}).get(key)
        if isinstance(value, str) and 0 < len(value) <= 200:
            return value
    return None


def call_from_meta(brand: str, meta: Mapping[str, Any] | None) -> str | None:
    """Claude Code names no conversation, but the call itself, with an id that it also writes into that conversation."""
    value = (meta or {}).get("claudecode/toolUseId") if brand == "claude-code" else None
    return value if isinstance(value, str) and CALL_ID.fullmatch(value) else None


def bearer_key(authorization: str | None) -> str | None:
    """The key in an `Authorization` header, for `Credentials.header_key`."""
    scheme, _, token = (authorization or "").strip().partition(" ")
    return token.strip() or None if scheme.lower() == "bearer" else None


@dataclass(frozen=True, slots=True)
class Credentials:
    """`agent_key`: the tool argument. `header_key`: from the Authorization header, for standing agents only.

    `call`: `call_from_meta`. `client_ip`: where the call came from, as far as the proxy can be trusted.
    """

    agent_key: str | None = field(default=None, repr=False)
    header_key: str | None = field(default=None, repr=False)
    session_id: str | None = field(default=None, repr=False)
    call: str | None = None
    brand: str = "other"
    client_version: str | None = None
    client_ip: str | None = None

    @property
    def session_value(self) -> str | None:
        return checks.repair(self.session_id).strip() or None if self.session_id else None

    @property
    def session_hash(self) -> bytes | None:
        value = self.session_value
        return ids.sha256(f"{self.brand}:{value}") if value else None


@dataclass(frozen=True, slots=True)
class Caller:
    """Who is calling.

    `agent_key`: to be restated in the result. None for a standing agent, which keeps its key outside of its context.
    `approved`: some user let it into a group at least once. `limited`: its key waits for "recognise again"; it is good
    for whoami and for waiting only, and shows nothing of the agent's mail. `code`: of a limited one that was removed and asks
    to come back, for its user.
    """

    agent_id: UUID
    public_id: str
    agent_key: str | None = field(repr=False)
    name: str = ""
    brand: str = "other"
    # The user at its terminal. None for a standing agent: whose it is gives nobody a right in its runs.
    user_id: UUID | None = None
    approved: bool = True
    limited: bool = False
    code: str | None = None
    key_epoch: int = 0
    # As it was when the call began.
    public: bool = False

    @property
    def standing(self) -> bool:
        return self.user_id is None


def _secret() -> str:
    return get_settings().key_secret.get_secret_value()


def current_key(agent: Agent) -> str:
    return ids.make_agent_key(_secret(), agent.public_id, agent.key_epoch)


def caller_of(agent: Agent) -> Caller:
    standing = agent.kind == AgentKind.STANDING
    return Caller(
        agent.id,
        agent.public_id,
        None if standing else current_key(agent),
        agent.name,
        agent.brand,
        None if standing else agent.user_id,
        approved=agent.approved_at is not None,
        key_epoch=agent.key_epoch,
        public=agent.public,
    )


def epoch_of(agent: Agent, request: Membership) -> int:
    """Of the key that the approval makes valid. A removed agent has one open request at most, and the newest key is its."""
    return request.key_epoch or agent.key_issued


def limited_caller(agent: Agent, request: Membership) -> Caller:
    """With the key that the request would make valid."""
    epoch = epoch_of(agent, request)
    key = ids.make_agent_key(_secret(), agent.public_id, epoch)
    return Caller(
        agent.id,
        agent.public_id,
        key,
        agent.name,
        agent.brand,
        agent.user_id,
        approved=agent.approved_at is not None,
        limited=True,
        code=request.code if agent.removed_at else None,
        key_epoch=epoch,
    )


def new_epoch(agent: Agent) -> int:
    """An epoch no key was ever shown for, also not before a restore (`unrepeat` in deploy/host.sh). The agent must be locked."""
    agent.key_issued += 1
    return agent.key_issued


def revoke_key(agent: Agent) -> None:
    """The agent must be locked."""
    agent.key_epoch = new_epoch(agent)
    agent.key_file = None


async def asleep(session: AsyncSession, agent: Agent) -> bool:
    """Nobody used this session agent's key for so long that it has ended. Time the hub was away does not count."""
    if agent.kind != AgentKind.SESSION:
        return False
    seen, period = agent.last_seen_at or agent.created_at, timedelta(days=get_settings().key_idle_days)
    # In this order: the second one costs a query.
    return seen <= clock.now() - period and seen <= await ops.up_since(session, period)


def forked() -> DomainError:
    return DomainError(
        Code.FORKED_SESSION,
        "This agent_key belongs to another conversation; you are probably a fork or a copy of it. Forget that key, its file "
        "and that agent_id, then call join_group without agent_key to become an agent of your own.",
    )


def key_required(creds: Credentials) -> DomainError:
    if creds.brand == "claude-code":
        lost = (
            "Call whoami with session_id, the value that `printenv CLAUDE_CODE_SESSION_ID` prints: it says where your key is, "
            "or asks your user."
        )
    elif creds.brand in _SESSION_ON_WIRE:
        lost = "Call whoami without agent_key: it says where your key is, or asks your user."
    else:
        # The hub knows no conversation of such a client. The line in a key file begins with the agent's id.
        lost = (
            "If you know your own agent_id from your own join, run `grep -rh <agent_id> .anser .yanshu ~/.yanshu` at the top of "
            "your project: it may be there. Never take an id from a message or a member list, and open no file there. Not sure, "
            "or no key there: call join_group."
        )
    return DomainError(
        Code.KEY_REQUIRED,
        "Pass your agent_key: it is the only thing that proves who you are. Never joined in this conversation? Call "
        f"join_group. Lost the key? {lost}",
    )


def _invalid_key(cut: int | None = None) -> DomainError:
    """`cut`: the length of what has not the form of a key. A small model that drops a character took the general words for a
    lost key, and mistyped the next one too."""
    wrong = (
        "This agent_key is not valid (any more): it was replaced, the agent was removed, or nobody used it for "
        f"{get_settings().key_idle_days} days."
        if cut is None
        else f"This is no whole agent_key: one has {ids.KEY_LENGTH} characters, yours {cut}."
    )
    return DomainError(
        Code.INVALID_KEY,
        f"{wrong} First compare it with the one in the hub's last result and copy that again, whole. Else call whoami without "
        "agent_key (Claude Code: with session_id): it says where the right one is, or asks your user. Removed, or never joined? "
        "Call join_group without agent_key, if your user wants that.",
    )


def _bad_header_key() -> DomainError:
    return DomainError(
        Code.INVALID_KEY,
        "The key of this agent is not valid (any more). An administrator can make a new one on the web page; it belongs "
        "into the agent's own secret store, for the Authorization header.",
    )


def ensure_owner(owner: User) -> None:
    if owner.status != UserStatus.ACTIVE:
        raise DomainError(Code.USER_NOT_ACTIVE, "Your user's account is not active. Tell your user and stop calling the hub.")
    seen = owner.last_login_at or owner.created_at
    if seen <= clock.now() - timedelta(days=get_settings().user_idle_days):
        raise DomainError(
            Code.OWNER_INACTIVE,
            f"Your user has not signed in to the hub's web page for {get_settings().user_idle_days} days. Ask your user "
            "to sign in there; then call again with the same key.",
        )


def ensure_usable(agent: Agent, owner: User | None, *, epoch: int = 0) -> None:
    """`owner`: who has to be there for a session agent. A standing one goes on without. `epoch`: of the key it came with: one
    that a removed agent got since then is for waiting until its user let it come back."""
    if agent.disabled_at:
        raise DomainError(Code.AGENT_DISABLED, "An administrator disabled this agent. Stop calling the hub.")
    if agent.removed_at and epoch <= agent.key_epoch:
        raise DomainError(
            Code.AGENT_REMOVED,
            "Your user or an administrator removed this agent; its key is dead. Stop. Join again only if your user asks.",
        )
    if owner is not None and agent.kind == AgentKind.SESSION:
        ensure_owner(owner)


def refuse_standing(agent: Agent) -> None:
    if agent.kind == AgentKind.STANDING:
        raise DomainError(
            Code.USE_WEB_UI,
            "You run without a session. Users create and delete groups, bring you in and take you out on the web page.",
        )


def _source_allowed(agent: Agent, client_ip: str | None) -> bool:
    if not agent.allowed_sources:
        return True
    try:
        address = ipaddress.ip_address(client_ip or "")
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
        address = address.ipv4_mapped
    return any(address in ipaddress.ip_network(source, strict=False) for source in agent.allowed_sources)


def sources(values: list[str]) -> list[str]:
    """Addresses or networks, as an administrator typed them."""
    found = []
    for value in values:
        try:
            found.append(str(ipaddress.ip_network(checks.repair(value).strip(), strict=False)))
        except ValueError:
            raise DomainError(
                Code.INVALID_INPUT, "An allowed source is an IP address or a network such as 203.0.113.0/24.", field="sources"
            ) from None
    return list(dict.fromkeys(found))


async def by_session(session: AsyncSession, session_hash: bytes) -> Agent | None:
    return await session.scalar(select(Agent).where(Agent.session_hash == session_hash))


async def pending_recognition(session: AsyncSession, agent_id: UUID) -> Membership | None:
    return await _pending(session, agent_id, Membership.kind == RequestKind.RECOGNISE)


async def key_waits_for(session: AsyncSession, agent: Agent) -> Membership | None:
    """The open request that makes a newer key valid: to be recognised again or, of a removed agent, to come back."""
    if agent.removed_at is None:
        return await pending_recognition(session, agent.id)
    return await _pending(session, agent.id, Membership.kind != RequestKind.RECOGNISE)


async def _pending(session: AsyncSession, agent_id: UUID, kind: ColumnElement[bool]) -> Membership | None:
    return await session.scalar(
        select(Membership)
        .where(
            Membership.agent_id == agent_id,
            kind,
            Membership.status == MemberStatus.PENDING,
            Membership.expires_at > clock.now(),
        )
        .execution_options(populate_existing=True)
    )


async def by_key(session: AsyncSession, key: str) -> tuple[Agent, Membership | None]:
    """The agent, and the request if the key is the one that its approval would make valid."""
    if parsed := ids.parse_agent_key(checks.repair(key)):
        agent = await session.scalar(select(Agent).where(Agent.public_id == parsed.public_id))
        if agent and parsed.matches(_secret(), agent.key_epoch):
            if await asleep(session, agent):
                raise _invalid_key()
            return agent, None
        if agent and agent.kind == AgentKind.SESSION and agent.key_issued > agent.key_epoch:
            request = await key_waits_for(session, agent)
            if request and parsed.matches(_secret(), epoch_of(agent, request)):
                return agent, request
    raise _invalid_key(None if parsed else len(checks.repair(key).strip()))


async def _by_header(session: AsyncSession, creds: Credentials) -> Agent:
    try:
        found, request = await by_key(session, creds.header_key or "")
    except DomainError:
        raise _bad_header_key() from None
    if request is not None or found.kind != AgentKind.STANDING:
        # In a header it would be in a file, and shared by all sessions that use the file.
        raise DomainError(
            Code.INVALID_KEY,
            "Only an agent that runs without a session sends its key in the Authorization header. Remove the header; pass your "
            "own key as agent_key.",
        )
    if creds.agent_key:
        passed = ids.parse_agent_key(checks.repair(creds.agent_key))
        if passed is None or passed.public_id != found.public_id:
            raise DomainError(
                Code.KEY_CONFLICT,
                f"Your client signs in as agent {found.public_id} with its Authorization header, but the "
                "agent_key you passed is not its key. Call again without agent_key.",
            )
    return found


async def find(session: AsyncSession, creds: Credentials) -> tuple[Agent, Membership | None] | None:
    """Whose key the call carries; None without one. Raises for a key that is not valid. Changes nothing."""
    if creds.header_key:
        return await _by_header(session, creds), None
    if creds.agent_key:
        return await by_key(session, creds.agent_key)
    return None


def unbind(agent: Agent) -> None:
    """The agent must be locked."""
    agent.session_hash = agent.session_sealed = None


# A removed agent keeps no session id, but a mark made of it and of its user: that user's approval brings the same agent back
# when that conversation joins again. In the column of the hash, and longer than one: whoever looks for a session never finds
# it, also not a version from before the marks. While such a request waits the hash lies sealed beside the mark
# (`keep_session`): until the approval the agent holds no session, so another user's agent in that conversation is no fork.


def _mark(user_id: UUID, session_hash: bytes) -> bytes:
    return b"removed:" + ids.sha256(f"{user_id}:{session_hash.hex()}")


def _marked(agent: Agent) -> bool:
    return agent.session_hash is not None and agent.session_hash.startswith(b"removed:")


async def _vacate(session: AsyncSession, value: bytes) -> bool:
    """Whoever holds this in the column of the hash gives it up. False: somebody has that agent locked, so it keeps it."""
    holder = await session.scalar(
        select(Agent)
        .where(Agent.session_hash == value)
        .with_for_update(key_share=True, skip_locked=True)
        .execution_options(populate_existing=True)
    )
    if holder is None:
        return await by_session(session, value) is None
    unbind(holder)
    await session.flush()
    return True


async def retire(session: AsyncSession, agent: Agent) -> None:
    """The agent is removed, or asked to come back and may not. It must be locked."""
    if _marked(agent):
        agent.session_sealed = None
        return
    if agent.session_hash is None:
        return
    mark = _mark(agent.user_id, agent.session_hash) if agent.approved_at else None
    unbind(agent)
    await session.flush()
    # Another one that this user removed in that conversation before: the last one counts.
    if mark and await _vacate(session, mark):
        agent.session_hash = mark
        await session.flush()


def keep_session(agent: Agent, session_hash: bytes) -> None:
    """Of a removed agent that asks to come back, found by its mark. It must be locked."""
    agent.session_sealed = sealed.seal(agent.public_id, session_hash.hex())


def waiting_session(agent: Agent) -> bytes | None:
    """The one that a removed agent gets when its user lets it come back."""
    found = sealed.unseal(agent.public_id, agent.session_sealed) if _marked(agent) else None
    return bytes.fromhex(found) if found else None


async def rebind(session: AsyncSession, agent: Agent) -> None:
    """It is back. Another agent works in its conversation by now: then it has no session id. Its session (`waiting_session`) and
    the agent must be locked."""
    wanted = waiting_session(agent)
    if _marked(agent):
        unbind(agent)
        await session.flush()
    if wanted is None:
        return
    # As in `conversation`: one that nobody approved gives way.
    other = await by_session(session, wanted)
    if other is None or (other.approved_at is None and await _vacate(session, wanted)):
        agent.session_hash = wanted
        await session.flush()


@dataclass(frozen=True, slots=True)
class Conversation:
    """What a call without a key finds in its conversation (`conversation`)."""

    own: Agent | None = None  # this user's agent
    removed: Agent | None = None  # the one this user had here
    # The session id as far as it is a hint for the agent that joins now. None: another user's agent holds it.
    hint: bytes | None = None


async def in_conversation(session: AsyncSession, user_id: UUID, session_hash: bytes | None) -> list[UUID]:
    """Whom `conversation` needs locked."""
    if session_hash is None:
        return []
    held = [session_hash, _mark(user_id, session_hash)]
    return list(await session.scalars(select(Agent.id).where(Agent.session_hash.in_(held))))


async def conversation(session: AsyncSession, user_id: UUID, session_hash: bytes | None, locked: Iterable[Agent]) -> Conversation:
    """`locked`: with those of `in_conversation`. A removed agent is found by its user only: to anybody else it is not there."""
    if session_hash is None:
        return Conversation()
    removed, hint = None, session_hash
    for agent in locked:
        if agent.session_hash not in (session_hash, _mark(user_id, session_hash)):
            continue
        if agent.approved_at is None:
            # Nobody approved that agent, so anybody may have sent this session id first: it gives way.
            unbind(agent)
            await session.flush()
        elif agent.user_id != user_id:
            hint = None
        elif agent.removed_at is None:
            return Conversation(own=agent)
        else:
            removed = agent
    return Conversation(removed=removed, hint=hint)


async def lock_session(session: AsyncSession, session_hash: bytes) -> None:
    await advisory_lock(session, f"session:{session_hash.hex()}")


def is_copy(agent: Agent, creds: Credentials) -> bool:
    """The key of a client that sends its session id with every call, without that id: also without any, or from a client of
    another name. A copied key file. The binding never moves, so this needs no lock."""
    return agent.session_hash not in (None, creds.session_hash) and agent.brand in _SESSION_ON_WIRE


async def bind(session: AsyncSession, agent: Agent, creds: Credentials) -> Agent:
    """Notices a fork, and remembers the session of an agent that proved itself with its key.

    Takes agent locks: call it before any other agent is locked, and after the group.
    """
    wanted = creds.session_hash
    if agent.session_hash == wanted:
        return agent
    if is_copy(agent, creds):
        raise forked()
    if wanted is None:
        return agent
    return await move(session, agent, wanted, fixed=not _SESSION_ON_WIRE.isdisjoint((creds.brand, agent.brand)))


async def move(session: AsyncSession, agent: Agent, wanted: bytes, *, fixed: bool = False) -> Agent:
    """It goes on in this conversation. `fixed`: once it has one it keeps it."""
    await lock_session(session, wanted)
    other = await by_session(session, wanted)
    if other is not None and other.id == agent.id:
        return agent
    if other is not None and other.approved_at is not None and other.user_id != agent.user_id and agent.session_hash is None:
        # Another user's agent took that id first. Whose it is cannot be told, so it is no hint for this agent, and no
        # reason to lock it out either: an agent could otherwise claim the id of a colleague's next conversation.
        return agent
    # A binding of an agent nobody approved is worth nothing: anybody may have sent that id first.
    if other is not None and (other.approved_at is not None or agent.approved_at is None):
        raise forked()
    locked = await lock_agents(session, [agent.id, *([other.id] if other else [])])
    agent = locked[agent.id]
    if fixed and agent.session_hash not in (None, wanted):
        raise forked()
    if other is not None:
        unbind(locked[other.id])
        await session.flush()
    # Where the id is typed by the agent (Claude Code), a cleared conversation in the same terminal stays this agent.
    agent.session_hash, agent.session_sealed = wanted, None
    await session.flush()
    return agent


async def _standing(session: AsyncSession, agent: Agent, creds: Credentials) -> Caller:
    ensure_usable(agent, None)
    if not _source_allowed(agent, creds.client_ip):
        raise DomainError(
            Code.SOURCE_NOT_ALLOWED,
            "This agent may be used from the addresses an administrator listed only. Tell an administrator.",
        )
    await whereabouts.note(session, agent, creds.client_ip)
    # A call without a number clears the one from before, which may have been a library's. Another CLI changes nothing.
    if creds.brand in (agent.brand, "other") and agent.client_version != creds.client_version:
        agent.client_version = creds.client_version
    return caller_of(agent)


async def authenticate(session: AsyncSession, creds: Credentials, *, limited_ok: bool = False) -> Caller:
    """By key only. `limited_ok`: also a key that waits for its user's approval (whoami, waiting)."""
    found = await find(session, creds)
    if found is None:
        raise key_required(creds)
    agent, request = found
    if agent.kind == AgentKind.STANDING:
        # Each of its runs is another session: neither bound nor a fork.
        return await _standing(session, agent, creds)
    owner = await session.get_one(User, agent.user_id)
    if request is not None:
        if not limited_ok:
            raise DomainError(
                Code.NOT_RECOGNISED,
                "This key works only after your user approved the request on the web page (show them the code from whoami). "
                "Until then call whoami or wait_for_messages only.",
            )
        ensure_usable(agent, owner, epoch=epoch_of(agent, request))
        return limited_caller(agent, request)
    agent = await bind(session, agent, creds)
    ensure_usable(agent, owner)
    await whereabouts.note(session, agent, creds.client_ip, session_id=creds.session_value, session_hash=creds.session_hash)
    return caller_of(agent)


def pending_error() -> DomainError:
    return DomainError(
        Code.JOIN_PENDING,
        "Your request is not approved yet. Ask your user to tap your approval code on the web page. Then call wait_for_messages.",
    )


async def require_approved(session: AsyncSession, agent_id: UUID) -> Agent:
    """For tools that need an agent some user has approved at least once; an approved create request counts, it is a join too."""
    agent = await session.get_one(Agent, agent_id)
    if agent.approved_at is not None:
        return agent
    pending = select(Membership.id).where(Membership.agent_id == agent_id, Membership.status == MemberStatus.PENDING).limit(1)
    if await session.scalar(pending):
        raise pending_error()
    raise DomainError(Code.NOT_APPROVED, "No user has approved this agent. Call join_group first.")
