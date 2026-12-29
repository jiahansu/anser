"""Accounts: sign-in, approval, admins (section 9).

The rule of the approved e-mail domains is here, where a sign-in makes an account (`_request_account`); the list itself is
kept in domains.py.
"""

from collections.abc import Sequence
from contextlib import suppress
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.db import advisory_lock, lock_accounts, lock_groups_with_members
from app.errors import Code, DomainError
from app.events import HintType, account_changed, send_hint, wake_agents
from app.models import (
    Agent,
    AgentKind,
    ApprovedDomain,
    Membership,
    MemberStatus,
    User,
    UserIdentity,
    UserStatus,
    WebSession,
)
from app.services import access, checks, connect_codes, group_people, members, oplog, public, questions
from app.services.oplog import Action
from app.settings import get_settings

_BLOCKED = {
    UserStatus.PENDING: (Code.ACCOUNT_PENDING, "This account waits for an administrator's approval."),
    UserStatus.REJECTED: (Code.ACCOUNT_REJECTED, "An administrator rejected this account."),
    UserStatus.DISABLED: (Code.ACCOUNT_DISABLED, "An administrator disabled this account."),
}


def require_active(user: User) -> None:
    if user.status in _BLOCKED:
        raise DomainError(*_BLOCKED[UserStatus(user.status)])


async def require_admin(session: AsyncSession, user_id: UUID) -> User:
    if user_id not in await _admin_ids(session):
        raise DomainError(Code.FORBIDDEN, "Only an administrator can do this.")
    return await session.get_one(User, user_id)


async def admin_names(session: AsyncSession) -> list[str]:
    """For the page of an account that waits: nobody is notified, so it says whom to ask."""
    query = select(User.display_name).where(User.is_admin, User.status == UserStatus.ACTIVE).order_by(User.id)
    return list(await session.scalars(query))


async def seed_admin(session: AsyncSession) -> None:
    """At start: the administrator from the settings, once. Later changes by other administrators stay."""
    email = get_settings().admin_email
    if not email:
        return
    await lock_accounts(session)
    user = await _by_email(session, checks.email(email))
    if user is None:
        user = User(email=checks.email(email), display_name=_name_from(email), status=UserStatus.ACTIVE, is_admin=True)
        user.decided_at = clock.now()
        session.add(user)
        await session.flush()
        oplog.record(session, oplog.SYSTEM, Action.USER_ADDED, user_id=user.id, email=user.email)
        await group_people.claim(session, user)
    elif not await _admin_ids(session):
        came = user.status != UserStatus.ACTIVE
        user.status = UserStatus.ACTIVE
        user.is_admin = True
        oplog.record(session, oplog.SYSTEM, Action.ADMIN_GRANTED, user_id=user.id, email=user.email)
        if came:
            await group_people.claim(session, user)


@dataclass(frozen=True, slots=True)
class MicrosoftClaims:
    """From a verified id token."""

    tid: str
    oid: str
    email: str | None  # `email`
    upn: str | None  # `preferred_username` or `upn`
    name: str | None = None
    # Let in by the tenant, made elsewhere: `email` is then what the inviter typed, and no approved domain speaks for it.
    guest: bool = False


async def sign_in_microsoft(session: AsyncSession, claims: MicrosoftClaims) -> User:
    """The user of this identity, whatever its status: the web shows a page for those who are not active."""
    if claims.tid.lower() != (get_settings().auth_microsoft_tenant_id or "").lower():
        raise DomainError(Code.WRONG_TENANT, "This Microsoft account belongs to another organization.")
    await lock_accounts(session)
    email, upn = _usable(claims.email), _usable(claims.upn)
    known = select(UserIdentity).where(UserIdentity.tid == claims.tid.lower(), UserIdentity.oid == claims.oid.lower())
    if identity := await session.scalar(known):
        user = await session.get_one(User, identity.user_id)
        # What agents may call their user by follows the directory.
        identity.email, identity.upn, identity.guest = email or identity.email, upn or identity.upn, claims.guest
    else:
        user = await _bind_identity(session, claims, email, upn)
    return _signed_in(session, user, "microsoft")


async def _bind_identity(session: AsyncSession, claims: MicrosoftClaims, email: str | None, upn: str | None) -> User:
    """Once per Microsoft account: to the row an administrator prepared for one of its addresses, else to a new request.

    A row that has an identity is never bound again: afterwards only tid + oid count.
    """
    addresses = [a for a in dict.fromkeys((email, upn)) if a]
    if not addresses:
        raise DomainError(Code.INVALID_INPUT, "The Microsoft account has no e-mail address.", field="email")
    user = None
    for address in addresses:
        if user := await _by_email(session, address):
            break
    if user and await session.scalar(select(UserIdentity.id).where(UserIdentity.user_id == user.id)):
        raise DomainError(
            Code.IDENTITY_CONFLICT, "Another Microsoft account is already linked to this e-mail address. Ask an administrator."
        )
    new = user is None
    if user is None:
        user = await _request_account(session, addresses[0], claims.name, guest=claims.guest)
    elif claims.name and user.last_login_at is None and user.display_name == _name_from(user.email):
        # Added by an administrator who knew the address only.
        user.display_name = _clean_name(claims.name, user.email)
    session.add(
        UserIdentity(user_id=user.id, tid=claims.tid.lower(), oid=claims.oid.lower(), email=email, upn=upn, guest=claims.guest)
    )
    if new and user.status == UserStatus.ACTIVE:
        # Let in by its domain. Not before: somebody may have been invited by the sign-in name.
        await session.flush()
        await group_people.claim(session, user)
    return user


def _usable(value: str | None) -> str | None:
    with suppress(DomainError):
        return checks.email(value or "")
    return None


async def sign_in_dev(session: AsyncSession, email: str) -> User:
    """Development only: no proof at all."""
    if not get_settings().dev_login:
        raise DomainError(Code.FORBIDDEN, "Development sign-in is off.")
    email = checks.email(email)
    await lock_accounts(session)
    user = await _by_email(session, email)
    if user is None:
        user = await _request_account(session, email, None)
        if user.status == UserStatus.ACTIVE:
            await group_people.claim(session, user)
    return _signed_in(session, user, "dev")


async def add(
    session: AsyncSession, admin_id: UUID, email: str, *, display_name: str | None = None, is_admin: bool = False
) -> User:
    """Approves an e-mail before its owner signs in, or a request that is already there."""
    email = checks.email(email)
    await lock_accounts(session)
    await require_admin(session, admin_id)
    user = await _by_email(session, email)
    if user is None:
        user = User(email=email, display_name=checks.display_name(display_name) if display_name else _name_from(email))
        user.status = UserStatus.ACTIVE
        user.decided_at, user.decided_by_id = clock.now(), admin_id
        session.add(user)
        await session.flush()
        oplog.record(session, oplog.by_user(admin_id), Action.USER_ADDED, user_id=user.id, email=email)
        await group_people.claim(session, user)
    elif user.status in (UserStatus.PENDING, UserStatus.REJECTED):
        await _decide(session, admin_id, user, UserStatus.ACTIVE, Action.USER_APPROVED)
    elif user.status == UserStatus.DISABLED:
        raise DomainError(Code.USER_STATE, "This account is disabled. Enable it instead.", status=user.status)
    if is_admin and not user.is_admin:
        await _grant(session, admin_id, user, True)
    await hint_admins(session)
    return user


# action: (allowed current states, new state, log entry)
_DECISIONS = {
    "approve": ((UserStatus.PENDING, UserStatus.REJECTED), UserStatus.ACTIVE, Action.USER_APPROVED),
    "reject": ((UserStatus.PENDING,), UserStatus.REJECTED, Action.USER_REJECTED),
    "disable": ((UserStatus.ACTIVE,), UserStatus.DISABLED, Action.USER_DISABLED),
    "enable": ((UserStatus.DISABLED,), UserStatus.ACTIVE, Action.USER_ENABLED),
}


async def decide(session: AsyncSession, admin_id: UUID, user_id: UUID, decision: str) -> User:
    """`approve`, `reject`, `disable` or `enable`. Repeating a decision changes nothing."""
    allowed, status, action = _DECISIONS[decision]
    await lock_accounts(session)
    await require_admin(session, admin_id)
    user = await _get(session, user_id)
    if user.status == status:
        return user
    if user.status not in allowed:
        raise DomainError(Code.USER_STATE, f"This is not possible while the account is {user.status}.", status=user.status)
    if status == UserStatus.DISABLED:
        await _keep_an_admin(session, user)
        # Before any row is written (app/db.py): a join that waits for it finds the account disabled.
        await advisory_lock(session, f"joins:{user.id}")
    await _decide(session, admin_id, user, status, action)
    return user


async def set_admin(session: AsyncSession, admin_id: UUID, user_id: UUID, is_admin: bool) -> User:
    await lock_accounts(session)
    await require_admin(session, admin_id)
    user = await _get(session, user_id)
    if user.is_admin == is_admin:
        return user
    if is_admin and user.status != UserStatus.ACTIVE:
        raise DomainError(Code.USER_STATE, "Only an active user can be an administrator.", status=user.status)
    if not is_admin:
        await _keep_an_admin(session, user)
    await _grant(session, admin_id, user, is_admin)
    return user


async def set_display_name(session: AsyncSession, user_id: UUID, name: str) -> User:
    user = await _get(session, user_id)
    user.display_name = checks.display_name(name)
    await send_hint(session, HintType.ME, users=[user_id])
    return user


async def all_users(session: AsyncSession, admin_id: UUID) -> Sequence[User]:
    await require_admin(session, admin_id)
    return (await session.scalars(select(User).order_by(User.id))).all()


async def hint_admins(session: AsyncSession) -> None:
    await send_hint(session, HintType.TODO, users=await _admin_ids(session))


# --- parts ---


async def _by_email(session: AsyncSession, email: str) -> User | None:
    return await session.scalar(select(User).where(User.email == email).execution_options(populate_existing=True))


async def _get(session: AsyncSession, user_id: UUID) -> User:
    user = await session.get(User, user_id, populate_existing=True)
    if user is None:
        raise DomainError(Code.USER_NOT_FOUND, "There is no such user.")
    return user


async def _admin_ids(session: AsyncSession) -> list[UUID]:
    return list(await session.scalars(select(User.id).where(User.is_admin, User.status == UserStatus.ACTIVE)))


async def _keep_an_admin(session: AsyncSession, leaving: User) -> None:
    if await _admin_ids(session) == [leaving.id]:
        raise DomainError(Code.LAST_ADMIN, "This is the last administrator. Make somebody else one first.")


async def _decide(session: AsyncSession, admin_id: UUID, user: User, status: UserStatus, action: Action) -> None:
    user.status = status
    user.decided_at, user.decided_by_id = clock.now(), admin_id
    if status != UserStatus.ACTIVE:
        user.is_admin = False
    oplog.record(session, oplog.by_user(admin_id), action, user_id=user.id, email=user.email)
    await session.flush()
    if status == UserStatus.DISABLED:
        await _clear_out(session, user)
    elif status == UserStatus.ACTIVE:
        await group_people.claim(session, user)
    await account_changed(session, user.id)
    await hint_admins(session)


async def _clear_out(session: AsyncSession, user: User) -> None:
    """A disabled account leaves nothing behind that others would have to tidy up. Enabling restores none of it but its places in
    groups. What agents of others asked this person is closed by the sweeper, which tells them (`questions.expire`)."""
    await connect_codes.end(session, user.id)
    # A public one that runs without a session serves everybody and goes on: administrators have it.
    everybodys = (Agent.kind == AgentKind.STANDING) & Agent.public
    own = list(await session.scalars(select(Agent.id).where(Agent.user_id == user.id, ~everybodys)))
    # All that changes, in one go: its groups, and those its agents are in.
    here = select(Membership.group_id).where(Membership.agent_id.in_(own), Membership.status == MemberStatus.ACTIVE)
    concerned = await group_people.concerned(session, user.id)
    places, _, locked = await lock_groups_with_members(session, {*concerned, *await session.scalars(here.distinct())}, *own)
    watching = {agent_id: await access.watchers_of(session, locked[agent_id]) for agent_id in own}
    agents = await members.end_all(session, own, MemberStatus.KICKED, "owner_disabled", close_requests=True)
    for agent_id in own:
        agent = agents[agent_id]
        await public.end(session, agent)
        if agent.kind == AgentKind.STANDING:
            agent.disabled_at = clock.now()
        await questions.close_all(session, agent)
        await send_hint(session, HintType.AGENT, agent_id=agent.public_id, users=watching[agent_id])
        await send_hint(session, HintType.TODO, users=watching[agent_id])
    await group_people.account_ended(session, user, {i: places[i] for i in concerned})
    await session.execute(delete(WebSession).where(WebSession.user_id == user.id))
    # Their waits look at the account again and end.
    await wake_agents(session, own)


async def _grant(session: AsyncSession, admin_id: UUID, user: User, is_admin: bool) -> None:
    user.is_admin = is_admin
    action = Action.ADMIN_GRANTED if is_admin else Action.ADMIN_REVOKED
    oplog.record(session, oplog.by_user(admin_id), action, user_id=user.id, email=user.email)
    await session.flush()
    await account_changed(session, user.id)


async def _request_account(session: AsyncSession, email: str, name: str | None, *, guest: bool = False) -> User:
    """A first sign-in. The account waits for an administrator, unless the address it is made with has an approved domain.

    A guest of the tenant always waits: an approved domain trusts the directory for the addresses of its own accounts only.
    """
    user = User(email=email, display_name=_clean_name(name, email), status=UserStatus.PENDING)
    session.add(user)
    await session.flush()
    domain = None if guest else rule_domain(email)
    if domain and await session.scalar(select(ApprovedDomain.id).where(ApprovedDomain.domain == domain)):
        _admit(session, user, domain)
    else:
        oplog.record(session, oplog.SYSTEM, Action.USER_REQUESTED, user_id=user.id, email=email)
    # Also when nothing waits: the account lists that administrators have open are out of date.
    await hint_admins(session)
    return user


def rule_domain(email: str) -> str | None:
    """What an approved domain must equal to let this address in: all that follows its `@`, so a subdomain is another domain.

    None for the name Entra gives a guest, `<their address>#EXT#@<tenant>.onmicrosoft.com` (or `_EXT_`, when the registration
    asks for it without hashes): that domain is the tenant's, the person is from outside.
    """
    local, _, domain = email.rpartition("@")
    return None if "#ext#" in local or local.endswith("_ext_") else domain


def _admit(session: AsyncSession, user: User, domain: str) -> None:
    """Active by the rule: no administrator decided, and the log names the domain."""
    user.status = UserStatus.ACTIVE
    user.decided_at, user.decided_by_id = clock.now(), None
    oplog.record(session, oplog.SYSTEM, Action.USER_APPROVED, user_id=user.id, email=user.email, domain=domain)


async def admit_waiting(session: AsyncSession, domain: str) -> int:
    """`domain` was just approved: its accounts that wait are active, as if they signed in now. How many.

    Rejected and disabled accounts stay as an administrator left them, and guests of the tenant keep waiting. With the
    accounts locked.
    """
    guests = select(UserIdentity.user_id).where(UserIdentity.guest)
    waiting = select(User).where(User.status == UserStatus.PENDING, User.id.not_in(guests)).order_by(User.id)
    found = await session.scalars(waiting.execution_options(populate_existing=True))
    admitted = [user for user in found if rule_domain(user.email) == domain]
    await group_people.lock_invited(session, admitted)
    for user in admitted:
        _admit(session, user, domain)
        await session.flush()
        await group_people.claim(session, user)
        await account_changed(session, user.id)
    if admitted:
        await hint_admins(session)
    return len(admitted)


def _signed_in(session: AsyncSession, user: User, method: str) -> User:
    user.last_login_at = clock.now()
    oplog.record(session, oplog.by_user(user.id), Action.SIGNED_IN, user_id=user.id, method=method)
    return user


def _name_from(email: str) -> str:
    return email.partition("@")[0][: checks.MAX_NAME]


def _clean_name(name: str | None, email: str) -> str:
    """Whatever the directory says must not stop a sign-in."""
    try:
        return checks.display_name((name or "")[: checks.MAX_NAME])
    except DomainError:
        return _name_from(email)


async def pending_count(session: AsyncSession) -> int:
    return await session.scalar(select(func.count()).where(User.status == UserStatus.PENDING)) or 0
