"""Who is calling, read from one MCP request (section 2). Nothing of `_meta` is kept: it carries local paths."""

import re
from typing import Any

from mcp.server.context import ServerRequestContext

from app.services import identity
from app.services.identity import Credentials

type Request = ServerRequestContext[Any, Any]

TASKS = "io.modelcontextprotocol/tasks"
TASK_VERSIONS = frozenset({"2026-07-28"})

_VERSION = re.compile(r"[\w.-]+/(?P<version>[\w.+-]{1,40})")


def credentials(ctx: Request, agent_key: str | None, session_id: str | None = None) -> Credentials:
    headers = ctx.request.headers if ctx.request else {}
    agent = headers.get("user-agent")
    # The older protocols name the client only in `initialize`, which a stateless server has forgotten by now.
    client = ctx.session.client_params.client_info if ctx.session.client_params else None
    brand = identity.brand_of(client.name if client else None, agent)
    version = _VERSION.match(agent or "")
    # What a model types into this argument elsewhere is a filler, or an id that its shell inherited from Claude Code: the
    # same for two conversations, which would become one agent.
    typed = (session_id or "").strip() if brand == "claude-code" else ""
    return Credentials(
        agent_key=(agent_key or "").strip() or None,
        header_key=identity.bearer_key(headers.get("authorization")),
        # What the client itself says is better than what the model typed.
        session_id=identity.session_from_meta(brand, ctx.meta) or typed or None,
        brand=brand,
        # Antigravity gives its real version only in the User-Agent.
        client_version=version["version"] if version else client.version[:40] if client else None,
        client_ip=client_ip(ctx),
    )


def client_ip(ctx: Request) -> str | None:
    """The proxy's word for it (uvicorn --proxy-headers): for rate limits, the join card, a standing agent's allow-list and
    the agent's own user (`services/whereabouts.py`)."""
    return ctx.request.client.host if ctx.request and ctx.request.client else None


def url_wait(ctx: Request) -> int | None:
    """`?wait=` of the MCP URL: how long this client lets a call take, for one that runs the call in the background."""
    value = ctx.request.query_params.get("wait", "") if ctx.request else ""
    return int(value) if value.isascii() and value.isdigit() and len(value) < 6 else None


def takes_tasks(ctx: Request) -> bool:
    """The client says so on each request: its wait becomes a task, and its turn goes on."""
    declared = ctx.session.client_capabilities
    return ctx.protocol_version in TASK_VERSIONS and bool(declared and TASKS in (declared.extensions or {}))


def waits_in_background(ctx: Request) -> bool:
    """The turn ends while the wait runs on: only its last message is sure to reach the user as it was written."""
    return takes_tasks(ctx) or url_wait(ctx) is not None
