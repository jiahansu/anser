"""Connect codes (section 3): what a first request, and that of an agent that lost its key, carries as proof that it comes
from its user's side.

There are two of them at a time, alike in form and worth: one also says that the new agent is to be public (the box on the
connect page). So the wish needs no word in the text that the user pastes, and no agent can make it up.

Derived from the account's tag, its epoch and the time; never stored, logged or told to an agent again. In SQL only the
tag. The tag finds the account: the address that a caller names is never looked up, so neither an answer nor its timing
tells whether an address has an account.
"""

import hmac
import math
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids
from app.db import advisory_lock
from app.errors import Code, DomainError
from app.events import HintType, send_hint
from app.models import User, UserStatus
from app.services import oplog, people
from app.services.oplog import Action
from app.settings import get_settings

_NAME = "connect code (連接碼, cc_...)"
# For a code whose tag nobody has: the same hashes are made. No account has epoch 0.
_NOBODY = ("22222222", 0)


@dataclass(frozen=True, slots=True)
class Issued:
    code: str = field(repr=False)
    public_code: str = field(repr=False)  # for an agent that is to be public
    expires_at: datetime
    renew_after: int  # seconds until a newer one is given, at least 1


def _code(tag: str, epoch: int, window: int, *, public: bool = False) -> str:
    settings = get_settings()
    secret = settings.key_secret.get_secret_value()
    return ids.make_connect_code(secret, tag, epoch, settings.connect_code_minutes, window, public=public)


def _elapsed(start: datetime) -> tuple[int, float]:
    """The number of the window that runs, counted from the account's own start, and the seconds since that start."""
    elapsed = max(0.0, (clock.now() - start).total_seconds())
    return int(elapsed // (get_settings().connect_code_minutes * 60)), elapsed


def issue(user: User) -> Issued:
    """The newest code. Changes nothing."""
    length = get_settings().connect_code_minutes * 60
    window, elapsed = _elapsed(user.connect_from)
    return Issued(
        code=_code(user.connect_tag, user.connect_epoch, window),
        public_code=_code(user.connect_tag, user.connect_epoch, window, public=True),
        expires_at=user.connect_from + timedelta(seconds=(window + 2) * length),
        renew_after=max(1, math.ceil((window + 1) * length - elapsed)),
    )


async def end(session: AsyncSession, user_id: UUID) -> User:
    """Every code given so far is dead at once: a sign-out by hand, a disabled account, `replace`.

    Takes `joins:<user>`: whoever waits for it in `joins.request` sees the new epoch. A restored dump goes past every epoch
    given before (`unrepeat` in deploy/host.sh).
    """
    await advisory_lock(session, f"joins:{user_id}")
    ended = (
        update(User)
        .where(User.id == user_id)
        .values(connect_epoch=User.connect_epoch + 1, connect_from=clock.now())
        .returning(User)
        .execution_options(synchronize_session=False, populate_existing=True)
    )
    return (await session.scalars(ended)).one()


async def replace(session: AsyncSession, user_id: UUID) -> Issued:
    """A part of `joins.replace_code`, which also rejects what was asked for with the earlier codes."""
    user = await end(session, user_id)
    oplog.record(session, oplog.by_user(user_id), Action.CONNECT_CODE_REPLACED, user_id=user_id)
    await send_hint(session, HintType.ME, users=[user_id])
    return issue(user)


def _matches(user: User | None, parsed: ids.ParsedConnectCode | None) -> bool | None:
    """The codes of the window that runs or of the one before. None: none of them. Else whether it is one for a public agent.
    The same work whatever is found: no early exit."""
    tag, epoch = (user.connect_tag, user.connect_epoch) if user else _NOBODY
    window = _elapsed(user.connect_from)[0] if user else 1
    given = parsed.raw if parsed else ""
    windows = (window, max(window - 1, 0))
    own, public = (
        sum(hmac.compare_digest(given, _code(tag, epoch, one, public=wish)) for one in windows) for wish in (False, True)
    )
    if user is None or not (own or public) or user.status != UserStatus.ACTIVE:
        return None
    return bool(public)


def wish(user: User, code: str | None) -> bool | None:
    """None: it proves nothing, for it is not this account's, or the account is not active. Else whether it asks for a public
    agent."""
    return _matches(user, ids.parse_connect_code(code or ""))


async def holder(session: AsyncSession, code: str | None, address: str | None) -> User | None:
    """The account this code belongs to, when it signs in with `address`. One answer for everything else.

    `address`: None where the call names none (`whoami`); then the code alone counts.
    """
    parsed = ids.parse_connect_code(code or "")
    user = await session.scalar(select(User).where(User.connect_tag == parsed.tag)) if parsed else None
    if _matches(user, parsed) is None or user is None:
        return None
    if address is None:
        return user
    return user if address.lower() in await people.addresses_of(session, user) else None


# --- refusals: worded by the call alone. None says anything about an account (contract section 3) ---


def _page() -> str:
    """Where the user finds the code, by both names of the page (`common.page.connect` of the catalogues)."""
    return f'{get_settings().public_url}/me/connect ("Connect an agent" / "連接 agent")'


def refusal(code: str | None, tool: str, *, keyed: bool) -> DomainError:
    """`tool`: which one was called. `keyed`: with the valid key of an agent nobody approved, which it must keep."""
    if not (code or "").strip():
        if keyed:
            message = (
                f"Keep passing your agent_key: it is right, but no user has approved it yet, so {tool} also needs your user's "
                f"{_NAME}, and this call has none. If your user's message has one, call {tool} again with your agent_key and "
                f"that connect_code. If not, ask your user to open {_page()} and paste you the connect code shown there. Never "
                "guess one."
            )
        else:
            message = (
                f"Until your user has approved you once, {tool} needs your user's {_NAME}, and this call has none. 1. If your "
                f"user's message has one, call {tool} again with it as connect_code. 2. If this conversation joined before, "
                "pass its agent_key; if you lost that, call whoami without agent_key (Claude Code: with session_id). 3. "
                f"Otherwise ask your user to open {_page()} and paste you the connect code shown there, then call {tool} again "
                "with it. Never guess one."
            )
        return DomainError(Code.CONNECT_CODE_REQUIRED, message)
    keep = (
        "Keep passing your agent_key: it is right, but no user has approved it yet, so this call needs a connect code beside it. "
    )
    # The page has no text to copy for a new group.
    whole = ", or the whole text from that page again" if tool == "join_group" else ""
    return DomainError(
        Code.INVALID_CONNECT_CODE,
        f"The hub did not accept this connect_code together with this user_email. {keep if keyed else ''}1. Compare both with "
        f"your user's message. If you changed anything, call {tool} once more with exactly what stands there. 2. If not, do not "
        "try other codes or addresses. Tell your user that the hub did not accept the connect code (連接碼) with this address, "
        f"and ask them to open {_page()} and paste you the connect code and the e-mail address shown there{whole}; then call "
        f"{tool} again with both{' and your agent_key' if keyed else ''} (they give you only a code: use it with the address "
        "you have). A connect code works for a limited time and ends when your user replaces it or signs out.",
    )


def refusal_to_recognise(code: str | None) -> DomainError:
    """Of `whoami` for an agent that lost its key."""
    if not (code or "").strip():
        return DomainError(
            Code.CONNECT_CODE_REQUIRED,
            "The hub knows this conversation, but has no key file for it that helps, so your user has to recognise you again. "
            f"Ask your user for their {_NAME}, shown at {_page()}, and call whoami again with it as connect_code (Claude Code: "
            "and session_id). Never guess one.",
        )
    return DomainError(
        Code.INVALID_CONNECT_CODE,
        "The hub did not accept this connect_code. Compare it with your user's message; if you changed anything, call whoami "
        f"once more with exactly what stands there. If not, ask your user to open {_page()} and paste you the connect code "
        "(連接碼) shown there.",
    )


def too_many(wait: int) -> DomainError:
    """For a call without proof, past the hour's number of its client address."""
    return DomainError(
        Code.RATE_LIMITED,
        f"Too many calls without a valid connect code or key came from this address. With a valid {_NAME} a join goes through "
        f"at once: ask your user for the one shown at {_page()}. Otherwise try again in {wait} seconds.",
        retry_after=wait,
    )
