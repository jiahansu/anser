"""Signing in and out (section 9). A sign-in with a provider is a page load: its errors go to `/login?error=<code>&by=<name>`."""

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
from app.api.google import ISSUERS, Google
from app.api.http import Body, Route, Session, client_ip, no_such_address, session_cookie
from app.api.microsoft import Microsoft
from app.api.openid import Provider, SignInFailed, refusal
from app.errors import Code, DomainError
from app.models import User
from app.runtime import Runtime
from app.services import connect_codes, limits, users, web_sessions

log = logging.getLogger(__name__)

# How long a visit to the provider's page may take.
_LOGIN_TIME = timedelta(minutes=10)
# Per address; a whole office can share one.
_ATTEMPTS, _WINDOW = 60, timedelta(minutes=10)

# A path on this site: "//host", "/\host" and anything with spaces or control characters can leave it.
_PATH = re.compile(r"/(?![/\\])[^\s\\\x00-\x1f\x7f]{0,499}")
_NOT_A_PAGE = re.compile(r"/(api|login)(?![^/?#])")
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
    google: bool
    dev: bool


class Email(Body):
    email: str


async def _count_attempt(session: AsyncSession, request: Request) -> None:
    await limits.hit(session, f"login:{client_ip(request) or ''}", _ATTEMPTS, _WINDOW)


def build(runtime: Runtime) -> APIRouter:
    router = APIRouter(route_class=Route)
    settings = runtime.settings
    cookie = session_cookie(settings)
    login_cookie = "__Host-anser_login" if settings.https else "anser_login"
    # Per provider that can use it: which of the accounts in this browser it was, for a sign-in without a click.
    account_cookie = "__Host-anser_account" if settings.https else "anser_account"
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

    def sign_in_page(provider: Provider, code: str, next: str, way: str | None = None) -> Response:
        """`way`: the provider that leads to the account."""
        query = {"error": code, "by": provider.name} | ({"way": way} if way else {}) | ({"next": next} if next != "/" else {})
        return RedirectResponse(f"/login?{urlencode(query)}", 302)

    def failed(provider: Provider, error: Exception, next: str) -> Response:
        if isinstance(error, SignInFailed):
            return sign_in_page(provider, error.code, next)
        if isinstance(error, DomainError):
            if error.code == Code.UNAVAILABLE:
                return sign_in_page(provider, "LOGIN_UNAVAILABLE", next)
            code, way = "LOGIN_FAILED" if error.code == Code.INVALID_INPUT else error.code, error.data.get("way")
            if way and not {"microsoft": settings.microsoft_ready, "google": settings.google_ready}[way]:
                # That way is off since: only an administrator can help.
                code, way = Code.ADDRESS_NOT_PROVEN, None
            return sign_in_page(provider, code, next, way)
        log.error("unexpected error in a sign-in", exc_info=error)
        return sign_in_page(provider, "LOGIN_FAILED", next)

    @router.get("/auth/options")
    async def options(request: Request) -> Options:
        dev = settings.dev_login and not from_outside(request)
        return Options(microsoft=settings.microsoft_ready, google=settings.google_ready, dev=dev)

    def read_pending(request: Request, provider: Provider, state: str) -> dict[str, Any]:
        """What this browser started with this provider, if `state` belongs to it."""
        try:
            pending = jwt.decode(request.cookies.get(login_cookie, ""), login_key, algorithms=["HS256"]).claims
            jwt.JWTClaimsRegistry(now=lambda: int(clock.now().timestamp()), exp={"essential": True}).validate(pending)
        except (JoseError, ValueError):
            raise SignInFailed("LOGIN_EXPIRED") from None
        # An answer that one provider gave is worth nothing at the address of another.
        same = pending.get("by") == provider.name
        if not same or not hmac.compare_digest(state.encode(), str(pending["state"]).encode()):
            raise SignInFailed("LOGIN_EXPIRED")
        return pending

    async def start(provider: Provider, request: Request, next: str, silent: bool) -> Response:
        next = safe_next(next)
        if not provider.ready:
            return sign_in_page(provider, "LOGIN_METHOD_DISABLED", next)
        try:
            async with runtime.db.transaction() as session:
                await _count_attempt(session, request)
        except Exception as error:
            return failed(provider, error, next)
        state, nonce, verifier = ids.new_token(), ids.new_token(), ids.new_token()
        expires = int((clock.now() + _LOGIN_TIME).timestamp())
        pending = {"by": provider.name, "state": state, "nonce": nonce, "verifier": verifier, "next": next}
        pending |= {"silent": silent, "exp": expires}
        account = request.cookies.get(account_cookie)
        response = RedirectResponse(provider.sign_in_url(state, nonce, verifier, silent=silent, account=account), 302)
        set_cookie(response, login_cookie, jwt.encode({"alg": "HS256"}, pending, login_key), _LOGIN_TIME)
        return response

    async def callback(provider: Provider, request: Request, state: str, code: str, error: str, description: str) -> Response:
        if not provider.ready:
            return sign_in_page(provider, "LOGIN_METHOD_DISABLED", "/")
        try:
            pending = read_pending(request, provider, state)
        except SignInFailed as reason:
            # Keeps the cookie: it may belong to a sign-in that is still open in another tab.
            return failed(provider, reason, "/")
        next = str(pending["next"])
        response: Response = RedirectResponse(next, 302)
        try:
            async with runtime.db.transaction() as session:
                await _use_once(session, state)
            if error or not code:
                if pending.get("silent") and provider.wants_a_click(error):
                    # Not a failure: the page shows the sign-in button.
                    raise SignInFailed("LOGIN_REQUIRED")
                if error != "access_denied":
                    log.warning("%s sign-in: refused on the provider's page (%s)", provider.title, refusal(error, description))
                raise SignInFailed("LOGIN_FAILED")
            claims = await provider.claims(code, str(pending["nonce"]), str(pending["verifier"]))
            async with runtime.db.transaction() as session:
                await sign_in(session, request, response, await provider.sign_in(session, claims))
            if account := provider.remembered(claims):
                set_cookie(response, account_cookie, account, timedelta(days=settings.user_idle_days))
        except Exception as reason:
            response = failed(provider, reason, next)
        drop_cookie(response, login_cookie)
        return response

    microsoft, google = Microsoft(settings), Google(settings)

    # `silent=1`: the provider answers without showing a page, or says that it would have to (`LOGIN_REQUIRED`).
    @router.get("/auth/microsoft/start")
    async def start_microsoft(request: Request, next: str = "/", silent: str = "") -> Response:
        return await start(microsoft, request, next, silent == "1")

    @router.get("/auth/google/start")
    async def start_google(request: Request, next: str = "/", silent: str = "") -> Response:
        return await start(google, request, next, silent == "1")

    @router.get("/auth/microsoft/callback")
    async def back_from_microsoft(
        request: Request, state: str = "", code: str = "", error: str = "", error_description: str = ""
    ) -> Response:
        return await callback(microsoft, request, state, code, error, error_description)

    @router.get("/auth/google/callback")
    async def back_from_google(request: Request, state: str = "", code: str = "", error: str = "", iss: str = "") -> Response:
        # RFC 9207: who answers, if it says so.
        if iss and iss not in ISSUERS:
            return sign_in_page(google, "LOGIN_FAILED", "/")
        return await callback(google, request, state, code, error, "")

    @router.post("/auth/logout", status_code=204)
    async def sign_out(request: Request, session: Session) -> Response:
        if token := request.cookies.get(cookie):
            # First: with the session's row held, waiting for this lock could meet a disable that holds it.
            if user := await web_sessions.find_user(session, token):
                await connect_codes.end(session, user.id)
            await web_sessions.end(session, token)
        response = Response(status_code=204)
        drop_cookie(response, cookie)
        drop_cookie(response, account_cookie)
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
