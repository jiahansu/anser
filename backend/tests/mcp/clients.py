"""The CLIs as the hub sees them: raw HTTP with the headers and `_meta` that each one really sends (doc/protocol_survey.md)."""

import json
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from itertools import count
from typing import Any
from uuid import NAMESPACE_OID, uuid5

import httpx2

from app import ids
from app.models import User
from app.services import joins
from tests.support import World

MODERN = "2026-07-28"
TASKS = "io.modelcontextprotocol/tasks"
_ENVELOPE = "io.modelcontextprotocol/"
_ids = count(1)
_FIRST_CALLS = ("join_group", "create_group")


async def _no_page(address: str) -> str | None:
    raise AssertionError("no hub is running: `served_hub` and `process` set this")


# The connect code that the page of this address shows now; None: no account has the address.
read_page: Callable[[str], Awaitable[str | None]] = _no_page


def conversation(name: str) -> str:
    """A session id as Claude Code has them. A made-up word is refused there."""
    return str(uuid5(NAMESPACE_OID, name))


def at(url: str, link: str) -> str:
    """A link the hub gave out, at the address the hub has in this test."""
    return url.removesuffix("/mcp") + httpx2.URL(link).raw_path.decode()


def parse(answer: httpx2.Response) -> list[dict[str, Any]]:
    """All JSON-RPC messages of a response, whether it is JSON or an event stream."""
    if not answer.headers.get("content-type", "").startswith("text/event-stream"):
        return [answer.json()]
    return [json.loads(line[5:]) for line in answer.text.splitlines() if line.startswith("data:") and line[5:].strip()]


@dataclass
class Told:
    """What the model reads."""

    error: bool
    body: dict[str, Any]
    size: int
    raw: dict[str, Any] = field(repr=False)

    def __getitem__(self, name: str) -> Any:
        return self.body[name]

    def get(self, name: str, default: Any = None) -> Any:
        return self.body.get(name, default)

    @property
    def key_link(self) -> str:
        """The one address in `save_with`."""
        (link,) = re.findall(r"'(http[^']+)'", self.body["save_with"])
        return link

    @property
    def texts(self) -> list[str]:
        return [m["text"] for m in self.body["messages"]]


def told(result: dict[str, Any]) -> Told:
    (block,) = result["content"]
    assert block["type"] == "text" and "structuredContent" not in result
    body = json.loads(block["text"])
    # Whatever a test calls: a connect code never comes back, and an invitation in its one place alone.
    given = [one.pop("paste") for item in body.get("messages", ()) for one in item.get("fields", {}).get("new_agents", ())]
    assert not ids.contains_connect_code(json.dumps(body, ensure_ascii=False)), block["text"]
    assert all(line.count("ic_") == 1 for line in given)
    return Told(result.get("isError", False), json.loads(block["text"]), len(block["text"].encode()), result)


@dataclass
class Cli:
    url: str
    http: httpx2.AsyncClient
    name: str
    user_agent: str
    version: str = MODERN
    meta: dict[str, Any] = field(default_factory=dict)
    headers: dict[str, str] = field(default_factory=dict)
    tasks: bool = False
    query: str = ""

    @property
    def brand(self) -> str:
        return self.name.removesuffix("-client").removesuffix("-mcp").removesuffix("-agent")

    @property
    def modern(self) -> bool:
        return self.version == MODERN

    def request(self, method: str, params: dict[str, Any], **headers: str) -> dict[str, Any]:
        """Arguments for `http.post` or `http.stream`."""
        sent = {
            "accept": "application/json, text/event-stream",
            "user-agent": self.user_agent,
            "mcp-protocol-version": self.version,
        }
        meta = dict(self.meta)
        if self.modern:
            sent["mcp-method"] = method
            if name := params.get("name") or params.get("taskId"):
                sent["mcp-name"] = name
            meta |= {
                f"{_ENVELOPE}protocolVersion": self.version,
                f"{_ENVELOPE}clientInfo": {"name": self.name, "version": "1.0"},
                f"{_ENVELOPE}clientCapabilities": {"extensions": {TASKS: {}}} if self.tasks else {},
            }
        body = {"jsonrpc": "2.0", "id": next(_ids), "method": method, "params": params | ({"_meta": meta} if meta else {})}
        return {"url": self.url + self.query, "json": body, "headers": sent | self.headers | headers}

    async def post(self, method: str, params: dict[str, Any] | None = None, **headers: str) -> httpx2.Response:
        return await self.http.post(**self.request(method, params or {}, **headers))

    async def rpc(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        """The final JSON-RPC message."""
        return parse(await self.post(method, params))[-1]

    async def result(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        message = await self.rpc(method, params)
        assert "result" in message, message
        return message["result"]

    async def call(self, tool: str, **arguments: Any) -> Told:
        """A first call brings its user's connect code, as the text from the page does. `connect_code=None`: it has none."""
        if tool in _FIRST_CALLS and "connect_code" not in arguments and (address := arguments.get("user_email")):
            arguments["connect_code"] = await read_page(address)
        if arguments.get("connect_code", "") is None:
            del arguments["connect_code"]
        return told(await self.result("tools/call", {"name": tool, "arguments": arguments}))

    async def refused(self, code: str, tool: str, **arguments: Any) -> Told:
        answer = await self.call(tool, **arguments)
        assert answer.error and answer["code"] == code, answer
        assert answer["message"]
        return answer

    async def poll(self, task_id: str) -> dict[str, Any]:
        return await self.result("tasks/get", {"taskId": task_id})


def claude(url: str, http: httpx2.AsyncClient, *, tasks: bool = True, version: str = MODERN) -> Cli:
    return Cli(url, http, "claude-code", "claude-code/2.1.358 (cli)", version, {"claudecode/toolUseId": "toolu_1"}, tasks=tasks)


def codex(url: str, http: httpx2.AsyncClient, session: str) -> Cli:
    meta = {"sessionId": session, "threadId": f"thread-of-{session}"}
    return Cli(url, http, "codex-mcp-client", "codex-mcp-client/0.180.0 (Mac OS)", "2025-06-18", meta)


def antigravity(url: str, http: httpx2.AsyncClient, conversation: str, *, version: str = MODERN) -> Cli:
    prefix = "antigravity.google/"
    meta = {
        f"{prefix}root_conversation_id": conversation,
        f"{prefix}conversation_id": f"sub-of-{conversation}",
        f"{prefix}workspace": "/Users/someone/private/path",
    }
    return Cli(url, http, "antigravity-client", "antigravity-client/1.6.4 (darwin)", version, meta)


def hermes(url: str, http: httpx2.AsyncClient, key: str) -> Cli:
    """A public agent: the key in the header, an older protocol, no session id."""
    return Cli(url, http, "hermes-agent", "hermes-agent/1.0", "2025-06-18", headers={"authorization": f"Bearer {key}"})


async def approve(world: World, user: User, code: str) -> None:
    """The click on the web page."""
    waiting = {view.membership.code: view.membership.id for view in await world.do(joins.pending_for, user.id)}
    await world.approve(user.id, waiting[code])


async def reject(world: World, user: User, code: str) -> None:
    waiting = {view.membership.code: view.membership.id for view in await world.do(joins.pending_for, user.id)}
    await world.do(joins.reject, user.id, waiting[code])
