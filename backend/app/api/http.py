"""What every route shares: one transaction per request, the CSRF header, errors as JSON, who is signed in."""

import asyncio
import logging
from collections.abc import Awaitable, Callable, Coroutine
from typing import Annotated, Any
from uuid import UUID

from fastapi import Depends, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import ClientDisconnect

from app import file_routes, ids, pictures
from app.api import wording
from app.db import is_unavailable, unavailable
from app.errors import Code, DomainError
from app.models import User
from app.runtime import Runtime
from app.services import access, history, users, web_sessions
from app.settings import Settings

log = logging.getLogger(__name__)

METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]

_STATUS = {
    Code.KEY_REQUIRED: 401,
    Code.INVALID_KEY: 401,
    Code.UNKNOWN_SESSION: 401,
    Code.ACCOUNT_PENDING: 403,
    Code.ACCOUNT_REJECTED: 403,
    Code.ACCOUNT_DISABLED: 403,
    Code.USER_NOT_ACTIVE: 403,
    Code.OWNER_INACTIVE: 403,
    Code.AGENT_DISABLED: 403,
    Code.PERSON_DISABLED: 403,
    Code.SOURCE_NOT_ALLOWED: 403,
    Code.FORBIDDEN: 403,
    Code.WRONG_TENANT: 403,
    Code.GROUP_NOT_FOUND: 404,
    Code.AGENT_NOT_FOUND: 404,
    Code.TARGET_NOT_FOUND: 404,
    Code.MESSAGE_NOT_FOUND: 404,
    Code.QUESTION_NOT_FOUND: 404,
    Code.JOIN_NOT_FOUND: 404,
    Code.USER_NOT_FOUND: 404,
    Code.PERSON_NOT_FOUND: 404,
    Code.DOMAIN_NOT_FOUND: 404,
    Code.LAUNCHER_NOT_FOUND: 404,
    Code.LAUNCH_NOT_FOUND: 404,
    Code.FILE_NOT_FOUND: 404,
    Code.FILE_EXPIRED: 410,
    Code.PICTURE_TOO_LARGE: 413,
    Code.INVALID_PICTURE: 422,
    Code.FILE_TOO_LARGE: 413,
    Code.STORE_FULL: 507,
    Code.LOOKS_LIKE_SECRET: 422,
    Code.INVALID_INPUT: 422,
    Code.SECRET_IN_MESSAGE: 422,
    Code.TOO_LONG: 422,
    Code.RATE_LIMITED: 429,
    Code.TOO_MANY_STREAMS: 429,
    Code.UNAVAILABLE: 503,
}
# The rest says that the request does not fit the current state.
_CONFLICT = 409


def session_cookie(settings: Settings) -> str:
    """`__Host-`: no other site of the domain can plant or read one. Browsers take that prefix over https only."""
    return "__Host-anser_session" if settings.https else "anser_session"


class Problem(Exception):
    """An error that has no meaning below the web layer."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(code)
        self.status, self.code, self.message = status, code, message


def not_signed_in() -> Problem:
    return Problem(401, "AUTH_REQUIRED", "Sign in first.")


def no_such_address() -> Problem:
    return Problem(404, "NOT_FOUND", "There is no such address.")


# Asked anew each time: whoever may see a picture no more gets it no more, not from the browser's cache either.
_PICTURE_HEADERS = file_routes.SAFE_HEADERS | {"Cache-Control": "private, no-cache"}


def picture_answer(request: Request, name: str, image: bytes | None) -> Response:
    """`name`: another one for other bytes, so it also is the `ETag`."""
    if image is None:
        raise no_such_address()
    headers = _PICTURE_HEADERS | {"ETag": f'"{name}"'}
    if headers["ETag"] in request.headers.get("if-none-match", ""):
        return Response(status_code=304, headers=headers)
    return Response(image, media_type=pictures.MEDIA_TYPE, headers=headers)


# The bytes of a picture come from nginx, which has them all by then.
ARRIVE_SECONDS = 30


async def _picture_bytes(request: Request) -> bytes:
    """The body of an upload, and never more of it than a picture may have."""
    found = bytearray()
    try:
        async with asyncio.timeout(ARRIVE_SECONDS):
            async for chunk in request.stream():
                found += chunk
                if len(found) > pictures.MAX_BYTES:
                    raise pictures.too_large()
    except ClientDisconnect:
        raise HTTPException(400) from None
    return bytes(found)


async def picture_sent(request: Request, session: AsyncSession, me: User, admit: Awaitable[None]) -> bytes:
    """The body is the picture itself; here it is as we keep it. What it says of its type is not asked: the bytes tell.
    `admit`: may this user set it, and how many were there this hour."""
    if int(request.headers.get("content-length") or 0) > pictures.MAX_BYTES:
        raise pictures.too_large()
    await admit
    # It counts whatever comes of it; and no connection to the database is held while it arrives and is drawn.
    await session.commit()
    raw = await _picture_bytes(request)
    async with pictures.turn(me.id):
        drawn = await pictures.redraw(raw)
    # Up to a minute has gone by: the account may have been disabled meanwhile.
    users.require_active(await session.get_one(User, me.id, populate_existing=True))
    return drawn


class Route(APIRoute):
    """The transaction is outside of FastAPI's handler: an error rolls it back, and the answer leaves after the commit."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handle = super().get_route_handler()

        async def guarded(request: Request) -> Response:
            try:
                if request.method not in ("GET", "HEAD") and request.headers.get("x-anser") != "1":
                    raise Problem(403, "CSRF", "The X-Anser header is missing.")
                # Takes a connection with its first query only.
                async with runtime_of(request).db.transaction() as session:
                    request.state.session = session
                    response = await handle(request)
                for step in getattr(request.state, "after_commit", ()):
                    step()
            except Exception as error:
                response = answer(error)
            response.headers.setdefault("Cache-Control", "no-store")
            return response

        return guarded


def after_commit(request: Request, step: Callable[[], None]) -> None:
    """For what cannot be taken back, e.g. removing a file from the disk: only once the database agrees."""
    if not hasattr(request.state, "after_commit"):
        request.state.after_commit = []
    request.state.after_commit.append(step)


_MALFORMED = "The request is not in the right form."


def answer(error: Exception) -> Response:
    """`message` is English whoever asks: the page words `code` and the facts itself (wording.py)."""
    if isinstance(error, DomainError):
        return refusal(error)
    if isinstance(error, Problem):
        return _json(error.status, {"code": error.code, "message": error.message})
    if isinstance(error, RequestValidationError):
        # The error's own text repeats the input.
        field = next((str(part) for part in reversed(error.errors()[0]["loc"]) if isinstance(part, str)), "body")
        message = _MALFORMED if field == "body" else f'"{field}" is not in the right form.'
        facts = wording.for_page(Code.INVALID_INPUT, {"field": field})
        return _json(422, {"code": Code.INVALID_INPUT, "message": message, **facts})
    if isinstance(error, HTTPException):
        return _json(error.status_code, {"code": Code.INVALID_INPUT, "message": _MALFORMED})
    if is_unavailable(error):
        return refusal(unavailable())
    log.error("unexpected error in a request", exc_info=error)
    return _json(500, {"code": "INTERNAL", "message": "The server had an error. Try again later."})


def refusal(error: DomainError) -> Response:
    """The service's own sentence, the one agents get, and the facts a browser may learn."""
    facts = wording.facts(error)
    response = _json(_STATUS.get(error.code, _CONFLICT), {"code": error.code, "message": error.message, **facts})
    if "retry_after" in facts:
        response.headers["Retry-After"] = str(facts["retry_after"])
    return response


def _json(status: int, error: dict[str, Any]) -> Response:
    return JSONResponse({"error": error}, status)


class Body(BaseModel):
    """An unknown field is a mistake of the caller, not something to drop silently.

    Half a surrogate pair, which JSON can hold, passes: the services repair every text and id they take.
    """

    model_config = ConfigDict(extra="forbid")


# --- dependencies ---


def runtime_of(request: Request) -> Runtime:
    runtime: Runtime = request.app.state.runtime
    return runtime


def client_ip(request: Request) -> str | None:
    """As uvicorn gives it: the address nginx saw, when the request came through it (docker-entrypoint.sh)."""
    return request.client.host if request.client else None


async def _session(request: Request) -> AsyncSession:
    session: AsyncSession = request.state.session
    return session


Session = Annotated[AsyncSession, Depends(_session)]


async def user_of(session: AsyncSession, request: Request) -> User:
    token = request.cookies.get(session_cookie(runtime_of(request).settings))
    user = await web_sessions.find_user(session, token) if token else None
    if user is None:
        raise not_signed_in()
    return user


async def _signed_in(request: Request, session: Session) -> User:
    return await user_of(session, request)


# Whatever the account's status is.
SignedIn = Annotated[User, Depends(_signed_in)]


async def _active(user: SignedIn) -> User:
    users.require_active(user)
    return user


Me = Annotated[User, Depends(_active)]


async def _admin(user: Me) -> User:
    if not user.is_admin:
        raise DomainError(Code.FORBIDDEN, "Only an administrator can do this.")
    return user


Admin = Annotated[User, Depends(_admin)]


# Public ids only: the services would also take names and rough spellings, which are for agents.


async def _group_id(gid: str) -> str:
    if not ids.GROUP_ID.fullmatch(gid):
        raise access.group_not_found()
    return gid


async def _agent_id(aid: str) -> str:
    return agent_ref(aid)


def agent_ref(value: str) -> str:
    if not ids.AGENT_ID.fullmatch(value):
        raise access.agent_not_found()
    return value


GroupId = Annotated[str, Depends(_group_id)]
AgentId = Annotated[str, Depends(_agent_id)]
# The cursor for older entries: `next` of the page before.
Before = UUID | None
Limit = Annotated[int, Query(ge=1, le=history.MAX_PAGE)]


class Window:
    """Which page of a message list: the newest one, the one `before` or `after` a cursor, or the one `around` a message."""

    def __init__(self, before: Before = None, after: UUID | None = None, around: UUID | None = None, limit: Limit = 50) -> None:
        self.before, self.after, self.around, self.limit = before, after, around, limit

    @property
    def where(self) -> dict[str, Any]:
        """For the page functions of `services/history.py`."""
        return {"before": self.before, "after": self.after, "around": self.around, "limit": self.limit}


Page = Annotated[Window, Depends()]
