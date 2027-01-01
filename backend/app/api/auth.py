"""Signing in and out (section 9). A sign-in with a provider is a page load: its errors go to `/login?error=<code>&by=<name>`."""

import hmac
import logging
import re
from contextlib import suppress
from datetime import datetime, timedelta
from typing import Any, Literal
from urllib.parse import urlencode
from uuid import UUID

import httpx2
from fastapi import APIRouter, Request, Response
from fastapi.responses import RedirectResponse
from joserfc import jwt
from joserfc.errors import JoseError
from joserfc.jwk import OctKey
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.background import BackgroundTask

from app import clock, ids, pictures
from app.api.google import ISSUERS, Google
from app.api.http import Body, Me, Route, Session, client_ip, no_such_address, session_cookie
from app.api.microsoft import Microsoft
from app.api.openid import Provider, SignInFailed, Visitor, refusal
from app.errors import Code, DomainError
from app.models import User
from app.runtime import Runtime
from app.services import connect_codes, limits, user_pictures, users, web_sessions

log = logging.getLogger(__name__)

# How long a visit to the provider's page may take.
_LOGIN_TIME = timedelta(minutes=10)
# Per address; a whole office can share one.
_ATTEMPTS, _WINDOW = 60, timedelta(minutes=10)
# Per person: clicks for a picture keep nobody else from signing in.
_CLICKS = 20

# A path on this site: "//host", "/\host" and anything with spaces or control characters can leave it.
_PATH = re.compile(r"/(?![/\\])[^\s\\\x00-\x1f\x7f]{0,499}")
_NOT_A_PAGE = re.compile(r"/(api|login)(?![^/?#])")
# The start of a `state` that is a visit for the person's picture: whatever becomes of it, it never ends at the sign-in page.
# `quiet`: after a sign-in, shows nothing. `offered`: after that, the provider's question, once. `asked`: from the page of the
# account, which then says what came of it.
_PICTURE = _QUIET, _OFFERED, _ASKED = "picture-quiet.", "picture-offered.", "picture-asked."
# So many at once in one browser. One that never came back leaves its cookie, and too many of them would be too long a request.
_VISITS = 4
_PROFILE = "/me/profile"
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


class PictureWish(Body):
    way: Literal["microsoft", "google"]


class Leaving(BaseModel):
    to: str


async def _count_attempt(session: AsyncSession, request: Request) -> None:
    await limits.hit(session, f"login:{client_ip(request) or ''}", _ATTEMPTS, _WINDOW)


def build(runtime: Runtime) -> APIRouter:
    router = APIRouter(route_class=Route)
    settings = runtime.settings
    cookie = session_cookie(settings)
    login_cookie = "__Host-anser_login" if settings.https else "anser_login"
    # The start of a name, one for each visit: neither a sign-in nor another visit, in another tab, ends it.
    picture_cookie = "__Host-anser_picture_" if settings.https else "anser_picture_"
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

    def held_in(state: str) -> str:
        return picture_cookie + state.rpartition(".")[2][:8] if state.startswith(_PICTURE) else login_cookie

    def leave(response: Response, pending: dict[str, Any], age: timedelta = _LOGIN_TIME) -> tuple[str, str, str]:
        """To a provider's page: `state`, `nonce` and the verifier, which only this browser's cookie holds, for `age`."""
        state, nonce, verifier = pending.pop("kind", "") + ids.new_token(), ids.new_token(), ids.new_token()
        expires = int((clock.now() + _LOGIN_TIME).timestamp())
        held = pending | {"state": state, "nonce": nonce, "verifier": verifier, "exp": expires}
        set_cookie(response, held_in(state), jwt.encode({"alg": "HS256"}, held, login_key), age)
        return state, nonce, verifier

    def read_pending(request: Request, provider: Provider, state: str) -> dict[str, Any]:
        """What this browser started with this provider, if `state` belongs to it."""
        try:
            pending = jwt.decode(request.cookies.get(held_in(state), ""), login_key, algorithms=["HS256"]).claims
        except (JoseError, ValueError):
            raise SignInFailed("LOGIN_EXPIRED") from None
        # An answer that one provider gave is worth nothing at the address of another.
        same = pending.get("by") == provider.name
        if not same or not hmac.compare_digest(state.encode(), str(pending["state"]).encode()):
            raise SignInFailed("LOGIN_EXPIRED")
        return pending

    def in_time(pending: dict[str, Any]) -> bool:
        return int(pending["exp"]) > clock.now().timestamp()

    async def start(provider: Provider, request: Request, next: str, silent: bool) -> Response:
        next = safe_next(next)
        if not provider.ready:
            return sign_in_page(provider, "LOGIN_METHOD_DISABLED", next)
        try:
            async with runtime.db.transaction() as session:
                await _count_attempt(session, request)
        except Exception as error:
            return failed(provider, error, next)
        # It carries the cookie; where it leads is set below.
        response = RedirectResponse("/", 302)
        visit = leave(response, {"by": provider.name, "next": next, "silent": silent})
        account = request.cookies.get(account_cookie)
        response.headers["location"] = provider.sign_in_url(*visit, silent=silent, account=account)
        return response

    async def callback(provider: Provider, request: Request, state: str, code: str, error: str, description: str) -> Response:
        if not provider.ready:
            return sign_in_page(provider, "LOGIN_METHOD_DISABLED", "/")
        try:
            pending = read_pending(request, provider, state)
            if not in_time(pending):
                raise SignInFailed("LOGIN_EXPIRED")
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
                user = await provider.sign_in(session, claims)
                await sign_in(session, request, response, user)
                first = settings.profile_pictures and user_pictures.never_asked(user)
                asked = user_pictures.due(user, provider.name) if settings.profile_pictures else None
                known = await user_pictures.identity(session, user.id, provider.name) if first or asked else None
            if remembered := provider.remembered(claims):
                set_cookie(response, account_cookie, remembered, timedelta(days=settings.user_idle_days))
            # From here on the person is signed in: this answer carries the session's cookie.
            if known and provider is google:
                # Google does not promise to name a picture each time: unsaid is not deleted.
                if (visitor := google.visitor(claims)).lead:
                    response.background = BackgroundTask(take_picture, google, user.id, visitor, asked)
            elif known:
                # A page only after a press of theirs: not after a renewal by itself.
                offer = first and not pending.get("silent")
                visit = leave_for_picture(request, response, provider, _QUIET, next, user, asked, offer)
                response.headers["location"] = provider.picture_url(*visit, silent=True, account=provider.known_as(known))
        except Exception as reason:
            response = failed(provider, reason, next)
        drop_cookie(response, login_cookie)
        return response

    microsoft, google = Microsoft(settings), Google(settings)

    # --- the person's picture ---

    def leave_for_picture(
        request: Request,
        response: Response,
        provider: Provider,
        kind: str,
        next: str,
        user: User,
        asked: datetime | None,
        offer: bool = False,
    ) -> tuple[str, str, str]:
        # A browser sends the oldest first.
        for old in [name for name in request.cookies if name.startswith(picture_cookie)][: 1 - _VISITS]:
            drop_cookie(response, old)
        about = {"kind": kind, "by": provider.name, "next": next, "user": str(user.id), "offer": offer}
        about["asked"] = asked.isoformat() if asked else None
        # Longer than the visit counts: back too late, it still says which page was asked for.
        return leave(response, about, timedelta(days=1))

    async def take_picture(provider: Provider, user_id: UUID, visitor: Visitor, asked: datetime | None) -> str:
        """What came of it, in a word for the page of the account. Never raises: nothing depends on a picture."""
        try:
            async with runtime.db.transaction() as session:
                if not await user_pictures.is_theirs(session, user_id, visitor.tid, visitor.oid):
                    return "other"
            found = await provider.picture(visitor)
            if found is None:
                async with runtime.db.transaction() as session:
                    await user_pictures.gone(session, user_id, provider.name, asked)
                return "none"
            async with pictures.turn(user_id):
                drawn = await pictures.redraw(found)
            async with runtime.db.transaction() as session:
                kept = await user_pictures.keep(session, user_id, provider.name, drawn, asked)
            return "done" if kept else "failed"
        except Exception as error:
            return await no_picture(provider, user_id, error, asked)

    async def visit_ended(provider: Provider, user_id: UUID, pending: dict[str, Any], code: str) -> str:
        asked = datetime.fromisoformat(pending["asked"]) if pending["asked"] else None
        try:
            visitor = await provider.came_back(code, str(pending["nonce"]), str(pending["verifier"]))
        except Exception as error:
            if isinstance(error, SignInFailed) and error.code == "WRONG_TENANT":
                return "other"
            return await no_picture(provider, user_id, error, asked)
        return await take_picture(provider, user_id, visitor, asked)

    async def no_picture(provider: Provider, user_id: UUID, error: Exception, asked: datetime | None) -> str:
        # The kind alone: an address, or what a provider says, can name the person.
        status = f" {error.response.status_code}" if isinstance(error, httpx2.HTTPStatusError) else ""
        log.warning("a picture from %s did not come (%s%s)", provider.title, type(error).__name__, status)
        with suppress(Exception):
            async with runtime.db.transaction() as session:
                await user_pictures.ask_again(session, user_id, asked)
        return "failed"

    async def ask_the_person(request: Request, provider: Provider, user: User, next: str) -> Response | None:
        """To the page where the provider asks the person. Once: closed, refused or left alone, it does not come again."""
        try:
            async with runtime.db.transaction() as session:
                known = await user_pictures.identity(session, user.id, provider.name)
                asked = await user_pictures.ask_once(session, user.id) if known else None
        except Exception as error:
            log.warning("nobody was asked for a picture (%s)", type(error).__name__)
            return None
        if known is None or asked is None:
            return None
        response = RedirectResponse("/", 302)
        visit = leave_for_picture(request, response, provider, _OFFERED, next, user, asked)
        response.headers["location"] = provider.picture_url(*visit, silent=False, account=provider.known_as(known))
        return response

    async def back_with_picture(
        provider: Provider, request: Request, state: str, code: str, error: str, description: str
    ) -> Response:
        chosen = state.startswith(_ASKED)

        def end(next: str, word: str) -> RedirectResponse:
            return RedirectResponse(f"{_PROFILE}?{urlencode({'picture': word, 'by': provider.name})}" if chosen else next, 302)

        try:
            pending = read_pending(request, provider, state)
        except SignInFailed:
            return end("/", "failed")
        next = str(pending["next"])
        user = None
        response: Response
        try:
            async with runtime.db.transaction() as session:
                await _use_once(session, state)
                user = await web_sessions.find_user(session, request.cookies.get(cookie, ""))
        except Exception as reason:
            log.warning("a visit for a picture ended early (%s)", type(reason).__name__)
        if user is None or str(user.id) != pending["user"] or not in_time(pending) or not settings.profile_pictures:
            response = end(next, "failed")
        elif (
            pending.get("offer")
            and provider.wants_consent(error, description)
            and (page := await ask_the_person(request, provider, user, next))
        ):
            response = page
        elif error or not code:
            if error != "access_denied" and not provider.wants_a_click(error):
                log.warning("%s: no visit for a picture (%s)", provider.title, refusal(error, description))
            response = end(next, "refused" if error == "access_denied" else "failed")
        elif chosen:
            response = end(next, await visit_ended(provider, user.id, pending, code))
        else:
            response = end(next, "")
            response.background = BackgroundTask(visit_ended, provider, user.id, pending, code)
        drop_cookie(response, held_in(state))
        return response

    # Not a link: a page elsewhere, or a message here, could send people to it, and their face would be shown unasked.
    @router.post("/me/picture")
    async def ask_for_picture(wish: PictureWish, me: Me, session: Session, request: Request, response: Response) -> Leaving:
        """The person's click on the page of the account: where the page goes now."""
        await limits.hit(session, f"face:{me.id}", _CLICKS, _WINDOW)
        provider: Provider = {"microsoft": microsoft, "google": google}[wish.way]
        known = await user_pictures.identity(session, me.id, wish.way) if wish.way in user_pictures.offered() else None
        if known is None:
            raise DomainError(Code.INVALID_INPUT, "There is no picture for you to take over there.", field="way")
        asked = await user_pictures.ask(session, me.id)
        visit = leave_for_picture(request, response, provider, _ASKED, _PROFILE, me, asked)
        return Leaving(to=provider.picture_url(*visit, silent=False, account=provider.known_as(known)))

    # --- the ways in ---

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
        if state.startswith(_PICTURE):
            return await back_with_picture(microsoft, request, state, code, error, error_description)
        return await callback(microsoft, request, state, code, error, error_description)

    @router.get("/auth/google/callback")
    async def back_from_google(request: Request, state: str = "", code: str = "", error: str = "", iss: str = "") -> Response:
        # RFC 9207: who answers, if it says so.
        if iss and iss not in ISSUERS:
            return sign_in_page(google, "LOGIN_FAILED", "/")
        if state.startswith(_PICTURE):
            return await back_with_picture(google, request, state, code, error, "")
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
