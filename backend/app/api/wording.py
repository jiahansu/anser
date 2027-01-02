"""What a refusal tells the page besides its sentence: the code, and facts under the names of the request body.

No sentence is made here. The page words the code in its own language (doc/architecture.md section 15); `message` is
the service's English one, a fallback. A fact that only the page needs is added here and not where the error is raised:
agents get all of `DomainError.data` (mcp_server/results.py).
"""

from typing import Any

from app.errors import Code, DomainError
from app.services import checks

# What a browser may learn of `DomainError.data`.
PUBLIC_FACTS = (
    *("status", "answer", "answered_via", "retry_after", "field", "limit"),
    *("group", "agent", "own_name", "agent_id", "way_out", "names", "why"),
)
# Facts that an error always carries, null when there is nothing to say (frontend/src/api/types.ts).
ALWAYS = {Code.QUESTION_CLOSED: ("status", "answer", "answered_via")}
# The services' name of a field, where the request body calls it otherwise.
_FIELDS = {"group name": "name", "display name": "display_name", "sources": "allowed_sources"}
# Fields that hold a name: the page's sentence says how long one may be.
_NAMES = ("name", "display_name", "alias")

# Made by the web layer itself: http.py, __init__.py, auth.py.
OWN_CODES = ("AUTH_REQUIRED", "CSRF", "NOT_FOUND", "INTERNAL")
# Every `Code` that a page can get from `/api`, or from `/files/up` for its own upload. With OWN_CODES and nginx's
# TOO_MANY_CONNECTIONS this is ERROR_CODES of types.ts: the page has a text in each language for every entry, and shows
# `message` for any other code.
PAGE_CODES = (
    Code.ACCOUNT_PENDING,
    Code.ACCOUNT_REJECTED,
    Code.ACCOUNT_DISABLED,
    Code.FORBIDDEN,
    Code.INVALID_INPUT,
    Code.TOO_LONG,
    Code.SECRET_IN_MESSAGE,
    Code.RATE_LIMITED,
    Code.TOO_MANY_STREAMS,
    Code.UNAVAILABLE,
    Code.GROUP_NOT_FOUND,
    Code.GROUP_NOT_EMPTY,
    Code.ANNOUNCEMENT_CHANGED,
    Code.NOT_A_MEMBER,
    Code.AGENT_NOT_FOUND,
    Code.AGENT_ONLINE,
    Code.AGENT_DISABLED,
    Code.AGENT_REMOVED,
    Code.OWNER_STAYS,
    Code.MORE_WOULD_STAY,
    Code.PERSON_NOT_FOUND,
    Code.PERSON_DISABLED,
    Code.TARGET_NOT_FOUND,
    Code.INVALID_TARGET,
    Code.NOT_APPROVED,
    Code.NAME_TAKEN,
    Code.MESSAGE_NOT_FOUND,
    Code.QUESTION_NOT_FOUND,
    Code.QUESTION_CLOSED,
    Code.JOIN_NOT_FOUND,
    Code.JOIN_CLOSED,
    Code.WRONG_CODE,
    Code.FILE_NOT_FOUND,
    Code.FILE_EXPIRED,
    Code.PICTURE_TOO_LARGE,
    Code.INVALID_PICTURE,
    Code.FILE_TOO_LARGE,
    Code.FILE_QUOTA,
    Code.STORE_FULL,
    Code.LOOKS_LIKE_SECRET,
    # Of the upload link, `/files/up`, which the page uses too.
    Code.LINK_INVALID,
    Code.LINK_BUSY,
    Code.SIZE_MISMATCH,
    Code.USER_NOT_FOUND,
    Code.USER_STATE,
    Code.ACCOUNT_USED,
    Code.LAST_ADMIN,
    Code.REQUEST_UNCONFIRMED,
    Code.DOMAIN_EXISTS,
    Code.TOO_MANY_DOMAINS,
    Code.DOMAIN_OF_ANYBODY,
    Code.DOMAIN_NOT_FOUND,
    Code.BACKUP_RUNNING,
    Code.BACKUP_HOST_AWAY,
    Code.LAUNCHER_NOT_FOUND,
    Code.LAUNCHER_AWAY,
    Code.LAUNCH_NOT_FOUND,
    Code.NOT_LAUNCHABLE,
)
# Every other `Code`: no answer of `/api` carries it to a page. Agents and shells get them (MCP, the wake check, `/files`);
# the last five end a sign-in, which the page words from `/login?error=` by a list of its own.
# A new `Code` belongs in one of the two lists: a test holds them against `Code`, so the choice is made on purpose.
NOT_PAGE_CODES = (
    Code.KEY_REQUIRED,
    Code.INVALID_KEY,
    Code.UNKNOWN_SESSION,
    Code.FORKED_SESSION,
    Code.KEY_CONFLICT,
    Code.EMAIL_MISMATCH,
    Code.USER_NOT_ACTIVE,
    Code.OWNER_INACTIVE,
    Code.SOURCE_NOT_ALLOWED,
    Code.JOIN_PENDING,
    Code.NOT_RECOGNISED,
    Code.CONNECT_CODE_REQUIRED,
    Code.INVALID_CONNECT_CODE,
    Code.TOO_MANY_PENDING,
    Code.USE_WEB_UI,
    Code.AMBIGUOUS_GROUP,
    Code.GROUP_PAUSED,
    Code.NO_LEAD,
    Code.DUPLICATE_ID,
    Code.ALREADY_ANSWERED,
    Code.TOO_MANY_QUESTIONS,
    Code.HASH_MISMATCH,
    Code.UNKNOWN_TASK,
    # Of `/api/agent/launcher`.
    Code.LAUNCHER_REVOKED,
    Code.LAUNCHER_UNKNOWN,
    Code.LAUNCHER_TOO_OLD,
    Code.TOO_MANY_LAUNCHERS,
    Code.WRONG_TENANT,
    Code.IDENTITY_CONFLICT,
    Code.EMAIL_NOT_VERIFIED,
    Code.ADDRESS_NOT_PROVEN,
    Code.SIGN_IN_AS_BEFORE,
)


def facts(error: DomainError) -> dict[str, Any]:
    found = {key: error.data[key] for key in PUBLIC_FACTS if error.data.get(key) is not None}
    found |= {key: error.data.get(key) for key in ALWAYS.get(error.code, ())}
    if "field" in found:
        found["field"] = _FIELDS.get(found["field"], found["field"])
    return for_page(error.code, found)


def for_page(code: str, found: dict[str, Any]) -> dict[str, Any]:
    """The number in the page's sentence is the server's, not a catalogue's."""
    if code == Code.INVALID_INPUT and found.get("field") in _NAMES:
        return {"limit": checks.MAX_NAME, **found}
    return found
