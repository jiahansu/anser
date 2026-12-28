"""Half an emoji in a request: a lone surrogate, as a model's output leaves it when it is cut inside one.

The SDK's JSON parser refuses the whole request for it, the same on every retry. Here it becomes a replacement
character before the SDK reads the body, as the services do with every other input (section 4).
"""

import json
import re
from typing import Any

import pydantic_core
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.services import checks

_SURROGATE = re.compile(rb"\\u[dD][89a-fA-F]")
# More than any call needs; a larger body is passed on as it comes.
_MAX_BYTES = 1 << 20


def mend(body: bytes) -> bytes:
    """The same request with every lone surrogate replaced; untouched when there is none or the body is no JSON to read."""
    if not _SURROGATE.search(body):
        return body
    try:
        pydantic_core.from_json(body)
        return body  # only whole pairs
    except ValueError:
        pass
    try:
        value = _mended(json.loads(body))
        return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()
    except (ValueError, RecursionError):
        return body  # no JSON, or nested without end: the SDK refuses it


def _mended(value: Any) -> Any:
    match value:
        case str():
            return checks.repair(value)
        case list():
            return [_mended(item) for item in value]
        case dict():
            return {checks.repair(name): _mended(item) for name, item in value.items()}
    return value


class RepairedBodies:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] != "POST":
            await self.app(scope, receive, send)
            return
        body = b""
        more = True
        other: Message | None = None
        while more and len(body) <= _MAX_BYTES:
            message = await receive()
            if message["type"] != "http.request":
                other = message  # the client went away
                break
            body += message.get("body", b"")
            more = message.get("more_body", False)
        if not more and other is None and (mended := mend(body)) is not body:
            body = mended
            scope = dict(scope)
            MutableHeaders(scope=scope)["content-length"] = str(len(body))
        replay: list[Message] = [{"type": "http.request", "body": body, "more_body": more}]
        if other is not None:
            replay.append(other)

        async def again() -> Message:
            return replay.pop(0) if replay else await receive()

        await self.app(scope, again, send)
