"""`GET /events`: what a browser should fetch again, as server-sent events. Never content."""

import asyncio
import contextlib
import json
import math
import time
from collections.abc import AsyncIterator
from contextlib import ExitStack

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse
from starlette.types import Receive, Scope, Send

from app.api.http import Route, SignedIn, runtime_of, session_cookie
from app.errors import Code, DomainError
from app.events import HintStream
from app.models import User, UserStatus
from app.runtime import Runtime
from app.services import web_sessions

router = APIRouter(route_class=Route)

# Below every timeout on the way: nginx, Cloudflare (100 s), the page's own watchdog (60 s).
HEARTBEAT = 15.0
# A session that ran out says nothing; the rest arrives as an event.
RECHECK = 60.0


class EventStream(StreamingResponse):
    media_type = "text/event-stream"

    def __init__(self, body: AsyncIterator[str], subscription: ExitStack) -> None:
        super().__init__(body, headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})
        self._subscription = subscription

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        # Unsubscribes now, not when the garbage collector finds the generator; also when the body never started.
        with self._subscription:
            async with contextlib.aclosing(self.body_iterator):  # type: ignore[type-var]
                await super().__call__(scope, receive, send)


@router.get("/events", response_class=EventStream)
async def events(request: Request, user: SignedIn) -> EventStream:
    """Subscribed before the answer starts: one stream too many is refused with 429, not with a stream that ends."""
    runtime = runtime_of(request)
    subscription = ExitStack()
    hints = subscription.enter_context(runtime.hub.browser(user.id, active=user.status == UserStatus.ACTIVE))
    token = request.cookies[session_cookie(runtime.settings)]
    return EventStream(_frames(runtime, token, user, hints), subscription)


async def _frames(runtime: Runtime, token: str, user: User, hints: HintStream) -> AsyncIterator[str]:
    """Ends when the account or the session changes or the hub stops; the browser comes back with the rights it has then."""
    yield ": open\n\n"
    # The first time at once: something may have changed before the subscription.
    checked = -math.inf
    while True:
        if time.monotonic() - checked >= RECHECK:
            if not await _unchanged(runtime, token, user):
                return
            checked = time.monotonic()
        try:
            async with asyncio.timeout(HEARTBEAT):
                hint = await anext(hints)
        except TimeoutError:
            yield ": keep-alive\n\n"
        except StopAsyncIteration:
            return
        else:
            yield f"event: {hint.type}\ndata: {json.dumps(hint.data)}\n\n"


async def _unchanged(runtime: Runtime, token: str, user: User) -> bool:
    try:
        async with runtime.db.transaction() as session:
            now = await web_sessions.find_user(session, token)
    except DomainError as error:
        if error.code == Code.UNAVAILABLE:
            return False
        raise
    return now is not None and now.status == user.status
