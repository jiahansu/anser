"""`/api/agent/launcher`: the calls of the launcher (section 17). No cookie and no `X-Anser`: its key is the credential, and no
browser has one.

`poll` is held without a connection to the database. Whatever waits for a launcher stands in its rows, so a call that ends early
costs nothing."""

import asyncio
import json
import logging
from collections.abc import Callable, Coroutine
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, ValidationError
from starlette.requests import ClientDisconnect

from app.db import is_unavailable, unavailable
from app.errors import Code, DomainError
from app.events import wake_agents
from app.models import LauncherStatus, User
from app.runtime import Runtime
from app.services import invite_runs, invites, launchers, launches, people
from app.services.identity import bearer_key
from app.services.launcher_words import Hello, Poll, State

log = logging.getLogger(__name__)

_STATUS = {
    Code.LAUNCHER_REVOKED: 401,
    Code.LAUNCHER_UNKNOWN: 401,
    Code.USER_NOT_ACTIVE: 403,
    Code.OWNER_INACTIVE: 403,
    Code.CONNECT_CODE_REQUIRED: 422,
    Code.INVALID_CONNECT_CODE: 422,
    Code.INVALID_INPUT: 422,
    Code.TOO_LONG: 413,
    Code.RATE_LIMITED: 429,
    Code.UNAVAILABLE: 503,
}
_CONFLICT = 409
MAX_BYTES = 256 * 1024
_FACTS = ("retry_after", "limit", "close", "status", "field")
# Below what a proxy in between allows an answer to take.
HOLD_SECONDS = 45.0
# Time alone changes the queue, and no word comes of an agent that is there again.
_LOOK_SOON = 2.0
_LOOK_SELDOM = 10.0


def refusal(error: DomainError) -> Response:
    facts = {key: value for key, value in error.data.items() if key in _FACTS}
    answer = JSONResponse({"error": {"code": error.code, "message": error.message} | facts}, _STATUS.get(error.code, _CONFLICT))
    if "retry_after" in facts:
        answer.headers["Retry-After"] = str(facts["retry_after"])
    return answer


class _Route(APIRoute):
    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handle = super().get_route_handler()

        async def guarded(request: Request) -> Response:
            try:
                response = await handle(request)
            except DomainError as error:
                response = refusal(error)
            except ClientDisconnect:
                response = Response(status_code=400)
            except Exception as error:
                if is_unavailable(error):
                    response = refusal(unavailable())
                else:
                    log.error("unexpected error in a launcher's call", exc_info=error)
                    response = JSONResponse({"error": {"code": "INTERNAL", "message": "The hub had an error."}}, 500)
            response.headers["Cache-Control"] = "no-store"
            return response

        return guarded


async def _said[T: BaseModel](request: Request, form: type[T]) -> T:
    """The body, never more of it than one may have, and none of it without a key."""
    launchers.hash_of(_key(request))
    raw = bytearray()
    async for chunk in request.stream():
        raw += chunk
        if len(raw) > MAX_BYTES:
            raise DomainError(Code.TOO_LONG, f"At most {MAX_BYTES} bytes.", limit=MAX_BYTES)
    try:
        return form.model_validate(json.loads(raw))
    except ValidationError as error:
        # Its own text repeats what was sent.
        field = ".".join(map(str, error.errors()[0]["loc"])) or "body"
        raise DomainError(Code.INVALID_INPUT, f"{field} is not in the right form.", field=field) from None
    except (ValueError, RecursionError):
        raise DomainError(Code.INVALID_INPUT, "The body is no JSON.", field="body") from None


def _key(request: Request) -> str | None:
    return bearer_key(request.headers.get("authorization"))


def build(runtime: Runtime) -> APIRouter:
    router = APIRouter(prefix="/agent/launcher", route_class=_Route)
    db, hub = runtime.db, runtime.hub

    @router.post("/pair")
    async def pair(request: Request) -> dict[str, Any]:
        hello = await _said(request, Hello)
        async with db.transaction() as session:
            launcher = await launchers.pair(session, _key(request), hello, request.client.host if request.client else None)
            return _pairing(launcher)

    @router.get("/pair")
    async def paired(request: Request) -> dict[str, Any]:
        """`account`: so that its terminal can say who may open agents there."""
        async with db.transaction() as session:
            launcher = await launchers.asking(session, _key(request))
            more = {}
            if launcher.status == LauncherStatus.ACTIVE:
                user = await session.get_one(User, launcher.user_id)
                more["account"] = (await people.addresses_of(session, user))[0]
            return _pairing(launcher) | more

    @router.delete("/pair", status_code=204)
    async def leave(request: Request) -> None:
        async with db.transaction() as session:
            await launches.leave(session, _key(request))

    @router.post("/report")
    async def report(request: Request) -> dict[str, Any]:
        state = await _said(request, State)
        async with db.transaction() as session:
            launcher = await launchers.calling(session, _key(request))
            await launchers.called(session, launcher)
            await launches.report(session, launcher, state)
            waiting = await invite_runs.due(session, launcher.id)
        for request_id in waiting:
            await invites.follow(db, request_id)
        moved = False
        for one in state.found:
            async with db.transaction() as session:
                moved |= await launchers.found(session, launcher, one)
        if moved:
            # The list is another one.
            async with db.transaction() as session:
                await wake_agents(session, [launcher.id])
        return {}

    @router.post("/poll")
    async def poll(request: Request) -> dict[str, Any]:
        said = await _said(request, Poll)
        async with db.transaction() as session:
            launcher = await launchers.calling(session, _key(request))
            launchers.check_protocol(said.protocol)
            await launchers.called(session, launcher)
        return await _held(launcher.id, said)

    async def _held(launcher_id: UUID, said: Poll) -> dict[str, Any]:
        loop = asyncio.get_running_loop()
        until = loop.time() + HOLD_SECONDS
        with hub.agent_signal(launcher_id) as signal, hub.sole_wait(launcher_id, launcher_id) as sole:
            while True:
                signal.clear()
                if not sole.current or hub.closing:
                    return {"commands": []}
                async with db.transaction() as session:
                    launcher = await launchers.again(session, launcher_id)
                    given = await launches.give(session, launcher)
                    listed = await launchers.listing(session, launcher)
                    wanted = await launchers.searched(session, launcher)
                answer: dict[str, Any] = {"commands": given.commands}
                if listed.mark != said.list:
                    answer["list"] = {"mark": listed.mark, "agents": listed.agents}
                if wanted.mark != said.find:
                    answer["find"] = {"mark": wanted.mark, "calls": wanted.calls}
                left = until - loop.time()
                if given.commands or len(answer) > 1 or left <= 0:
                    return answer
                try:
                    await asyncio.wait_for(signal.wait(), min(left, _LOOK_SOON if given.busy else _LOOK_SELDOM))
                except TimeoutError:
                    continue

    return router


def _pairing(launcher: launchers.Launcher) -> dict[str, Any]:
    state = launchers.state(launcher)
    answer: dict[str, Any] = {"status": state, "launcher_id": str(launcher.id)}
    if state == LauncherStatus.PENDING and launcher.expires_at:
        answer |= {"approval_code": launcher.code, "expires_at": launcher.expires_at.isoformat(timespec="seconds")}
    return answer
