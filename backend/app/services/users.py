"""Accounts: sign-in, approval, admins (section 9).

The rule of the approved e-mail domains is here, where a sign-in makes an account (`_admit_or_wait`); the list itself is
kept in domains.py.
"""

import re
from collections.abc import Collection, Sequence
from contextlib import suppress
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.db import advisory_lock, lock_accounts, lock_groups_with_members
from app.errors import Code, DomainError
from app.events import EVERYONE, HintType, account_changed, send_hint, wake_agents
from app.models import (
    GOOGLE,
    Agent,
    AgentKind,
    ApprovedDomain,
    Membership,
    MemberStatus,
    OpLog,
    User,
    UserIdentity,
    UserRead,
    UserStatus,
    WebSession,
)
from app.services import access, checks, connect_codes, group_people, members, oplog, public, questions, user_pictures
from app.services.oplog import Action
from app.settings import get_settings

_VERSION = re.compile(r"[0-9]{1,4}(\.[0-9]{1,4}){2}")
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
    """At start: the administrator from the settings, once. Later changes by other administrators stay.

    One that an earlier setting made and as whom nobody ever signed in was a wrong address: it ends, and does not count."""
    if not get_settings().admin_email:
        return
    email = checks.email(get_settings().admin_email)
    await lock_accounts(session)
    mistyped = User.is_admin, User.email != email, User.last_login_at.is_(None), User.decided_by_id.is_(None)
    for user in (await session.scalars(select(User).where(*mistyped))).all():
        user.status, user.is_admin = UserStatus.DISABLED, False
        oplog.record(session, oplog.SYSTEM, Action.USER_DISABLED, user_id=user.id, email=user.email)
        await session.flush()
        await _clear_out(session, user)
    user = await _by_email(session, email)
    if user is None:
        user = User(email=email, display_name=_name_from(email), status=UserStatus.ACTIVE, is_admin=True)
        user.decided_at = clock.now()
        session.add(user)
        await session.flush()
        oplog.record(session, oplog.SYSTEM, Action.USER_ADDED, user_id=user.id, email=user.email)
        await group_people.claim(session, user)
    elif not await _admin_ids(session):
        came = user.status != UserStatus.ACTIVE
        if came and await _unconfirmed(session, user):
            # Somebody waits with this address, and nothing shows that it is theirs: the account is for whoever proves it.
            await _put_out(session, user)
            user.display_name = _name_from(email)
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


@dataclass(frozen=True, slots=True)
class GoogleClaims:
    """From a verified id token."""

    sub: str
    email: str | None
    verified: bool  # `email_verified`: once, by a code sent there
    workspace: str | None = None  # `hd`
    name: str | None = None


async def sign_in_microsoft(session: AsyncSession, claims: MicrosoftClaims) -> User:
    """The user of this identity, whatever its status: the web shows a page for those who are not active."""
    if claims.tid.lower() != (get_settings().auth_microsoft_tenant_id or "").lower():
        raise DomainError(Code.WRONG_TENANT, "This Microsoft account belongs to another organization.")
    await lock_accounts(session)
    email, upn = _usable(claims.email), _usable(claims.upn)
    if identity := await _known(session, claims.tid.lower(), claims.oid.lower()):
        user = await session.get_one(User, identity.user_id)
        # Also what it no longer says: an address that the directory took away is somebody else's one day (`_vouches`).
        identity.email, identity.upn, identity.guest = email, upn, claims.guest
    else:
        addresses = [a for a in dict.fromkeys((email, upn)) if a]
        if not addresses:
            raise DomainError(Code.INVALID_INPUT, "The Microsoft account has no e-mail address.", field="email")
        new = UserIdentity(tid=claims.tid.lower(), oid=claims.oid.lower(), email=email, upn=upn, guest=claims.guest)
        user = await _bind_identity(session, new, addresses, claims.name, by_domain=not claims.guest)
    return await _signed_in(session, user, "microsoft")


async def sign_in_google(session: AsyncSession, claims: GoogleClaims) -> User:
    """The same for a Google account.

    Anybody can make one with an address elsewhere, and its owner may have changed since. So Google vouches for an address only
    at `gmail.com`, or at the very domain of the account's Workspace; an approved domain speaks for the latter alone.
    Google's guide "Verify the Google ID token on your server side".
    """
    await lock_accounts(session)
    email = _usable(claims.email) if claims.verified else None
    domain = email.rpartition("@")[2] if email else ""
    of_workspace = bool(domain) and domain == (claims.workspace or "").lower()
    vouched = of_workspace or domain == "gmail.com"
    if identity := await _known(session, GOOGLE, claims.sub):
        user = await session.get_one(User, identity.user_id)
        # The address moved on, or is not confirmed any more: then nothing vouches for the one of the account.
        identity.email, identity.guest = email if vouched else None, not (vouched and email == user.email)
    elif email is None:
        raise DomainError(Code.EMAIL_NOT_VERIFIED, "Google has not confirmed the e-mail address of this account.")
    else:
        new = UserIdentity(tid=GOOGLE, oid=claims.sub, email=email if vouched else None, guest=not vouched)
        user = await _bind_identity(session, new, [email], claims.name, by_domain=of_workspace)
    return await _signed_in(session, user, "google")


async def _known(session: AsyncSession, tid: str, oid: str) -> UserIdentity | None:
    return await session.scalar(select(UserIdentity).where(UserIdentity.tid == tid, UserIdentity.oid == oid))


async def _bind_identity(
    session: AsyncSession, new: UserIdentity, addresses: list[str], name: str | None, *, by_domain: bool
) -> User:
    """Once per account of a provider: to the row that has one of its addresses, else to a new request. Afterwards only
    tid + oid count.

    `by_domain`: an approved domain may let it in."""
    user = None
    for address in addresses:
        if user := await _by_email(session, address):
            break
    fresh = user is None
    if user is None:
        user = await _request_account(session, addresses[0], name, guest=not by_domain)
    elif there := list(await session.scalars(select(UserIdentity).where(UserIdentity.user_id == user.id))):
        if await _may_join(session, user, there, new):
            oplog.record(session, oplog.by_user(user.id), Action.IDENTITY_ADDED, user_id=user.id, method=way(new.tid))
        else:
            await _start_over(session, user, name, guest=not by_domain)
        fresh = True
    elif new.tid == GOOGLE and not await _vouches(session, new, user.email):
        # Prepared for one person. Microsoft's tenant is trusted for that, guests included (decision).
        raise _unproven()
    elif name and user.last_login_at is None and user.display_name == _name_from(user.email):
        # Added by an administrator who knew the address only.
        user.display_name = _clean_name(name, user.email)
    new.user_id = user.id
    session.add(new)
    if fresh and user.status == UserStatus.ACTIVE:
        # Let in by its domain, or it has one more address. Not before: somebody may have been invited by the sign-in name.
        await session.flush()
        await group_people.claim(session, user)
    return user


def way(tid: str) -> str:
    """The provider of an identity, as the page and the log name it."""
    return "google" if tid == GOOGLE else "microsoft"


@dataclass(frozen=True, slots=True)
class Ways:
    """How somebody signs in."""

    names: tuple[str, ...] = ()
    # Google did not vouch for the address: whoever lets this account in has to know that it may be somebody else's.
    unconfirmed: bool = False


async def ways_of(session: AsyncSession, user_ids: Collection[UUID]) -> dict[UUID, Ways]:
    """Microsoft first; nothing for whoever never signed in."""
    there: dict[UUID, list[UserIdentity]] = {user_id: [] for user_id in user_ids}
    for one in await session.scalars(select(UserIdentity).where(UserIdentity.user_id.in_(user_ids))):
        there[one.user_id].append(one)
    return {
        user_id: Ways(
            tuple(sorted((way(one.tid) for one in found), reverse=True)), any(one.tid == GOOGLE and one.guest for one in found)
        )
        for user_id, found in there.items()
    }


async def _unconfirmed(session: AsyncSession, user: User) -> bool:
    return (await ways_of(session, [user.id]))[user.id].unconfirmed


async def _may_join(session: AsyncSession, user: User, there: Sequence[UserIdentity], new: UserIdentity) -> bool:
    """Whether this second way leads to the account of a first one: both sides must vouch that its address is this person's
    (decision). An address alone is no proof, on either side.

    False: whoever made the request could not prove the address and was never let in, and this one can: it is theirs."""
    if way(new.tid) in {way(one.tid) for one in there}:
        raise DomainError(
            Code.IDENTITY_CONFLICT,
            f"Another {way(new.tid).title()} account is already linked to this e-mail address. Ask an administrator.",
        )
    proven = [one for one in there if await _vouches(session, one, user.email)]
    if not await _vouches(session, new, user.email):
        if proven:
            first = way(proven[0].tid)
            raise DomainError(Code.SIGN_IN_AS_BEFORE, f"Sign in with {first.title()}, as before.", way=first)
        raise _unproven()
    if not proven and user.status not in (UserStatus.PENDING, UserStatus.REJECTED):
        raise _unproven()
    return bool(proven)


async def _vouches(session: AsyncSession, identity: UserIdentity, address: str) -> bool:
    """Whether this provider says, now, that the address is this person's.

    A Microsoft tenant can write anything into `email`; the domain of a sign-in name is its own. So the address is the sign-in
    name, or at its domain, or at an approved one."""
    if identity.guest:
        return False
    if identity.tid == GOOGLE:
        return identity.email == address
    own = rule_domain(identity.upn) if identity.upn else None
    if identity.upn and own is None:
        return False  # the name of a guest
    if identity.upn == address:
        return True
    domain = rule_domain(address)
    return identity.email == address and domain is not None and (domain == own or await _is_approved(session, domain))


def _unproven() -> DomainError:
    return DomainError(
        Code.ADDRESS_NOT_PROVEN,
        "There is an account with this e-mail address, and nothing shows that it is yours. Ask an administrator.",
    )


async def _put_out(session: AsyncSession, user: User) -> None:
    """Whoever made this request: nothing of theirs stays, for it was never let in. The row does."""
    await session.execute(delete(UserIdentity).where(UserIdentity.user_id == user.id))
    await session.execute(delete(WebSession).where(WebSession.user_id == user.id))
    await user_pictures.drop(session, user.id)
    await connect_codes.end(session, user.id)
    user.last_login_at = user.news_seen = None


async def _start_over(session: AsyncSession, user: User, name: str | None, *, guest: bool) -> None:
    await _put_out(session, user)
    user.display_name, user.status = _clean_name(name, user.email), UserStatus.PENDING
    user.decided_at = user.decided_by_id = None
    await _admit_or_wait(session, user, guest=guest)
    await account_changed(session, user.id)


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
    return await _signed_in(session, user, "dev")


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
        if await _unconfirmed(session, user):
            # The account may be meant for another person than the one who asked. Their entry in the list says so.
            raise DomainError(
                Code.REQUEST_UNCONFIRMED,
                "Somebody asked with this address, and Google does not confirm that it is theirs. Decide on that request.",
            )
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


def withdrawable(user: User, ways: Ways) -> bool:
    """An administrator prepared it, and nobody came. The one of the settings would be there again at the next start."""
    settings = get_settings().admin_email
    named = bool(settings) and user.email == _usable(settings)
    return user.last_login_at is None and not ways.names and user.decided_by_id is not None and not named


async def withdraw(session: AsyncSession, admin_id: UUID, user_id: UUID) -> None:
    """Deletes an account that nobody used, as though it had not been prepared: who signs in with its address asks for one, or is
    let in where its domain is approved. The log keeps the address, and what groups invited it to waits for the address again."""
    await lock_accounts(session)
    await require_admin(session, admin_id)
    user = await _get(session, user_id)
    ways = (await ways_of(session, [user.id]))[user.id]
    if user.last_login_at or ways.names:
        raise _used()
    if not withdrawable(user, ways):
        raise DomainError(Code.FORBIDDEN, "The settings of the hub made this account. Disable it instead.")
    if user.status == UserStatus.ACTIVE:
        # Its groups go to somebody else first.
        await advisory_lock(session, f"joins:{user.id}")
        user.status = UserStatus.DISABLED
        await session.flush()
        await _clear_out(session, user)
    await group_people.forget(session, user)
    await session.execute(delete(UserRead).where(UserRead.user_id == user.id))
    await session.execute(update(OpLog).where(OpLog.user_id == user.id).values(user_id=None))
    oplog.record(session, oplog.by_user(admin_id), Action.USER_WITHDRAWN, email=user.email)
    await session.flush()
    try:
        await session.execute(delete(User).where(User.id == user.id))
    except IntegrityError:
        # A message, a question, a file: whatever else names it stays, and so does the account.
        raise _used() from None
    await hint_admins(session)


def _used() -> DomainError:
    return DomainError(Code.ACCOUNT_USED, "Somebody signed in with this account, or wrote to it. Disable it instead.")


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


async def see_news(session: AsyncSession, user_id: UUID, version: str) -> None:
    """Forwards only: a page of an older release that is still open takes nothing back."""
    if not _VERSION.fullmatch(version):
        raise DomainError(Code.INVALID_INPUT, "version is three numbers, as in 1.3.0.", field="version")
    user = await session.get_one(User, user_id, populate_existing=True, with_for_update={"key_share": True})
    if user.news_seen is None or _numbers(user.news_seen) < _numbers(version):
        user.news_seen = version
        # The other open pages close theirs.
        await send_hint(session, HintType.ME, users=[user_id])


def _numbers(version: str) -> list[int]:
    return [int(number) for number in version.split(".")]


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
    if status in (UserStatus.ACTIVE, UserStatus.DISABLED) and user.last_login_at:
        await _hint_person(session, user)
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
    await user_pictures.drop(session, user.id)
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
    """A first sign-in."""
    user = User(email=email, display_name=_clean_name(name, email), status=UserStatus.PENDING)
    session.add(user)
    await session.flush()
    await _admit_or_wait(session, user, guest=guest)
    return user


async def _admit_or_wait(session: AsyncSession, user: User, *, guest: bool) -> None:
    """The account waits for an administrator, unless the address it is made with has an approved domain.

    A guest of the tenant always waits: an approved domain trusts the directory for the addresses of its own accounts only.
    """
    domain = None if guest else rule_domain(user.email)
    if domain and await _is_approved(session, domain):
        _admit(session, user, domain)
    else:
        oplog.record(session, oplog.SYSTEM, Action.USER_REQUESTED, user_id=user.id, email=user.email)
    # Also when nothing waits: the account lists that administrators have open are out of date.
    await hint_admins(session)


async def _is_approved(session: AsyncSession, domain: str) -> bool:
    return await session.scalar(select(ApprovedDomain.id).where(ApprovedDomain.domain == domain)) is not None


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
        await _hint_person(session, user)
        await account_changed(session, user.id)
    if admitted:
        await hint_admins(session)
    return len(admitted)


async def _signed_in(session: AsyncSession, user: User, method: str) -> User:
    if user.last_login_at is None and user.status == UserStatus.ACTIVE:
        await _hint_person(session, user)
    user.last_login_at = clock.now()
    oplog.record(session, oplog.by_user(user.id), Action.SIGNED_IN, user_id=user.id, method=method)
    return user


async def _hint_person(session: AsyncSession, user: User) -> None:
    """People can write to them from now on, or not any more (`access.writes_to`). Everybody sees the active accounts."""
    await send_hint(session, HintType.PERSON, person_id=user.id, users=EVERYONE)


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
