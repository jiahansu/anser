"""Signing in and out (section 9). A sign-in with Microsoft is a page load, so its errors go to `/login?error=<code>`."""

import hmac
import logging
import re
from datetime import timedelta
from typing import Any
from urllib.parse import urlencode

from fastapi import APIRouter, Request, Response
from fastapi.responses import RedirectResponse
from joserfc import jwt
from joserfc.errors import JoseError
from joserfc.jwk import OctKey
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids
from app.api.http import Body, Route, Session, client_ip, no_such_address, session_cookie
from app.api.microsoft import Microsoft, SignInFailed, refusal
from app.errors import Code, DomainError
from app.models import User
from app.runtime import Runtime
from app.services import connect_codes, limits, users, web_sessions

log = logging.getLogger(__name__)

# How long a visit to Microsoft's page may take.
_LOGIN_TIME = timedelta(minutes=10)
# Per address; a whole office can share one.
_ATTEMPTS, _WINDOW = 60, timedelta(minutes=10)

# A path on this site: "//host", "/\host" and anything with spaces or control characters can leave it.
_PATH = re.compile(r"/(?![/\\])[^\s\\\x00-\x1f\x7f]{0,499}")
_NOT_A_PAGE = re.compile(r"/(api|login)(?![^/?#])")
# What Microsoft answers to `prompt=none` when it would have to show a page.
_NEEDS_A_CLICK = frozenset({"login_required", "interaction_required", "consent_required", "account_selection_required"})
# Set by Cloudflare on everything that comes through the tunnel.
_TUNNEL_HEADERS = ("cf-ray", "cf-connecting-ip", "cf-visitor", "cdn-loop")


def safe_next(value: str) -> str:
    return value if _PATH.fullmatch(value) and not _NOT_A_PAGE.match(value) else "/"


def from_outside(request: Request) -> bool:
    """Over https or through the tunnel: not a developer's own machine, whatever the settings say."""
    forwarded = request.headers.get("x-forwarded-proto", "").lower()
    return request.url.scheme == "https" or "https" in forwarded or any(name in request.headers for name in _TUNNEL_HEADERS)


class Options(BaseModel):
    microsoft: bool
    dev: bool


class Email(Body):
    email: str


async def _count_attempt(session: AsyncSession, request: Request) -> None:
    await limits.hit(session, f"login:{client_ip(request) or ''}", _ATTEMPTS, _WINDOW)


def build(runtime: Runtime) -> APIRouter:
    router = APIRouter(route_class=Route)
    settings = runtime.settings
    microsoft = Microsoft(settings)
    cookie = session_cookie(settings)
    login_cookie = "__Host-yanshu_login" if settings.https else "yanshu_login"
    login_key = OctKey.import_key(ids.keyed_hash(settings.key_secret.get_secret_value(), "login-cookie"))

    def set_cookie(response: Response, name: str, value: str, age: timedelta) -> None:
        # No Domain: the cookie belongs to this host alone.
        seconds = int(age.total_seconds())
        response.set_cookie(name, value, max_age=seconds, path="/", secure=settings.https, httponly=True, samesite="lax")

    def drop_cookie(response: Response, name: str) -> None:
        response.delete_cookie(name, path="/", secure=settings.https, httponly=True, samesite="lax")

    async def sign_in(session: AsyncSession, request: Request, response: Response, user: User) -> None:
        """Always a new session, so a planted one is worth nothing."""
        if old := request.cookies.get(cookie):
            await web_sessions.end(session, old)
        set_cookie(response, cookie, await web_sessions.create(session, user.id), timedelta(hours=settings.session_hours))

    def sign_in_page(code: str, next: str) -> Response:
        query = {"error": code} | ({"next": next} if next != "/" else {})
        return RedirectResponse(f"/login?{urlencode(query)}", 302)

    def failed(error: Exception, next: str) -> Response:
        if isinstance(error, SignInFailed):
            return sign_in_page(error.code, next)
        if isinstance(error, DomainError):
            if error.code == Code.UNAVAILABLE:
                return sign_in_page("LOGIN_UNAVAILABLE", next)
            return sign_in_page("LOGIN_FAILED" if error.code == Code.INVALID_INPUT else error.code, next)
        log.error("unexpected error in a sign-in", exc_info=error)
        return sign_in_page("LOGIN_FAILED", next)

    @router.get("/auth/options")
    async def options(request: Request) -> Options:
        return Options(microsoft=settings.microsoft_ready, dev=settings.dev_login and not from_outside(request))

    @router.get("/auth/microsoft/start")
    async def start(request: Request, next: str = "/", silent: str = "") -> Response:
        """`silent=1`: Microsoft answers without showing a page, or says that it would have to (`LOGIN_REQUIRED`)."""
        next = safe_next(next)
        quiet = silent == "1"
        if not settings.microsoft_ready:
            return sign_in_page("LOGIN_METHOD_DISABLED", next)
        try:
            async with runtime.db.transaction() as session:
                await _count_attempt(session, request)
        except Exception as error:
            return failed(error, next)
        state, nonce, verifier = ids.new_token(), ids.new_token(), ids.new_token()
        expires = int((clock.now() + _LOGIN_TIME).timestamp())
        pending = {"state": state, "nonce": nonce, "verifier": verifier, "next": next, "silent": quiet, "exp": expires}
        response = RedirectResponse(microsoft.sign_in_url(state, nonce, verifier, silent=quiet), 302)
        set_cookie(response, login_cookie, jwt.encode({"alg": "HS256"}, pending, login_key), _LOGIN_TIME)
        return response

    def read_pending(request: Request, state: str) -> dict[str, Any]:
        """What this browser started, if `state` belongs to it."""
        try:
            pending = jwt.decode(request.cookies.get(login_cookie, ""), login_key, algorithms=["HS256"]).claims
            jwt.JWTClaimsRegistry(now=lambda: int(clock.now().timestamp()), exp={"essential": True}).validate(pending)
        except (JoseError, ValueError):
            raise SignInFailed("LOGIN_EXPIRED") from None
        if not hmac.compare_digest(state.encode(), str(pending["state"]).encode()):
            raise SignInFailed("LOGIN_EXPIRED")
        return pending

    @router.get("/auth/microsoft/callback")
    async def callback(
        request: Request, state: str = "", code: str = "", error: str = "", error_description: str = ""
    ) -> Response:
        if not settings.microsoft_ready:
            return sign_in_page("LOGIN_METHOD_DISABLED", "/")
        try:
            pending = read_pending(request, state)
        except SignInFailed as reason:
            # Keeps the cookie: it may belong to a sign-in that is still open in another tab.
            return failed(reason, "/")
        next = str(pending["next"])
        response: Response = RedirectResponse(next, 302)
        try:
            async with runtime.db.transaction() as session:
                await _use_once(session, state)
            if error or not code:
                if pending.get("silent") and error in _NEEDS_A_CLICK:
                    # Not a failure: the page shows the sign-in button.
                    raise SignInFailed("LOGIN_REQUIRED")
                if error != "access_denied":
                    log.warning("Microsoft sign-in: refused on Microsoft's page (%s)", refusal(error, error_description))
                raise SignInFailed("LOGIN_FAILED")
            claims = await microsoft.claims(code, str(pending["nonce"]), str(pending["verifier"]))
            async with runtime.db.transaction() as session:
                await sign_in(session, request, response, await users.sign_in_microsoft(session, claims))
        except Exception as reason:
            response = failed(reason, next)
        drop_cookie(response, login_cookie)
        return response

    @router.post("/auth/logout", status_code=204)
    async def sign_out(request: Request, session: Session) -> Response:
        if token := request.cookies.get(cookie):
            # First: with the session's row held, waiting for this lock could meet a disable that holds it.
            if user := await web_sessions.find_user(session, token):
                await connect_codes.end(session, user.id)
            await web_sessions.end(session, token)
        response = Response(status_code=204)
        drop_cookie(response, cookie)
        return response

    if settings.dev_login:

        @router.post("/auth/dev", status_code=204)
        async def dev_sign_in(request: Request, body: Email) -> Response:
            if from_outside(request):
                # As if it did not exist. nginx refuses it for the tunnel too; this holds when nginx is not there.
                raise no_such_address()
            async with runtime.db.transaction() as session:
                await _count_attempt(session, request)
            response = Response(status_code=204)
            async with runtime.db.transaction() as session:
                await sign_in(session, request, response, await users.sign_in_dev(session, body.email))
            return response

    return router


async def _use_once(session: AsyncSession, state: str) -> None:
    """The cookie alone cannot tell that it was used: a copy of it would work until it runs out."""
    try:
        await limits.hit(session, f"login-state:{ids.sha256(state).hex()}", 1, 2 * _LOGIN_TIME)
    except DomainError as error:
        if error.code != Code.RATE_LIMITED:
            raise
        raise SignInFailed("LOGIN_EXPIRED") from None
