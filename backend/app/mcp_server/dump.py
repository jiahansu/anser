"""`ANSER_DUMP_MCP=1`: one log line per MCP message, to find out what a client really sends. Off by default.

Agent keys, connect codes, invitations, approval codes, session ids, the tokens of file links and the values of `_meta` never
appear; long texts are cut. The URL and its query string are not logged at all.
"""

import logging
import re
import time
import unicodedata
from typing import Any

from mcp.server.context import CallNext, HandlerResult
from pydantic import BaseModel

from app.mcp_server.caller import Request
from app.mcp_server.results import dumps

log = logging.getLogger(__name__)

_KEY = re.compile(r"ak_[A-Za-z0-9_-]+")
# Also when it was cut, and in capitals: the hub takes those (`ids.parse_connect_code`).
_CONNECT = re.compile(r"([ci]c)_[2-9a-hjkmnp-z]{8,}", re.IGNORECASE)
# An approval code lets whoever reads the log talk a user into a click.
_CODE = re.compile(r"\b[2-9A-HJKMNP-Z]{3}-[2-9A-HJKMNP-Z]{3}\b")
# Whoever has the link has the file, or the key.
_LINK = re.compile(r"(/files/(?:up|dl|key)/)[A-Za-z0-9_-]+")
# Claude Code's `read_with` holds the session id it was asked with (`key_file.read_command`).
_SESSION = re.compile(r"(grep -qxF ')[^']*(?=')")
_MAX = 1000


def redact(value: Any, name: str = "") -> Any:
    match value:
        # A task id is the credential for polling that task.
        case _ if ("session" in name.lower() or name in ("taskId", "connect_code")) and value is not None:
            return "[removed]"
        case dict():
            return {k: sorted(v) if k == "_meta" and isinstance(v, dict) else redact(v, k) for k, v in value.items()}
        case list():
            return [redact(v) for v in value]
        case str():
            text = clean(value)
            return text if len(text) <= _MAX else f"{text[:_MAX]}... ({len(text)})"
    return value


def clean(text: str) -> str:
    plain = unicodedata.normalize("NFKC", text)
    if _CONNECT.search(plain):  # only then: the dump shows what a client really sent
        text = _CONNECT.sub(lambda found: f"{found[1].lower()}_[removed]", plain)
    text = _SESSION.sub(r"\1[removed]", _LINK.sub(r"\1[removed]", _KEY.sub("ak_[removed]", text)))
    return _CODE.sub("[code]", text)


async def dump(ctx: Request, call_next: CallNext) -> HandlerResult:
    began = time.monotonic()
    outcome: Any = "cancelled"
    try:
        result = await call_next(ctx)
        outcome = result.model_dump(by_alias=True, exclude_none=True) if isinstance(result, BaseModel) else result
        return result
    except Exception as error:
        outcome = repr(error)
        raise
    finally:
        entry = {
            "method": ctx.method,
            "params": redact(dict(ctx.params or {})),
            "agent": ctx.request.headers.get("user-agent") if ctx.request else None,
            "protocol": ctx.protocol_version,
            "seconds": round(time.monotonic() - began, 3),
            "result": redact(outcome),
        }
        log.info("%s", clean(dumps(entry)))


def switch_on() -> None:
    if not log.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(asctime)s MCP %(message)s"))
        log.addHandler(handler)
    log.setLevel(logging.INFO)
