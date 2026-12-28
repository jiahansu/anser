"""With the official client, on both kinds of protocol: what we send must be what a strict client accepts."""

import asyncio
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from typing import Any, Literal

import anyio
import httpx2
import pytest
from mcp.client.client import Client
from mcp.client.extension import ClaimContext, ClientExtension, ResultClaim
from mcp.client.streamable_http import streamable_http_client
from mcp_types import CallToolResult, Implementation, RequestParams, Result
from mcp_types import Request as McpRequest

from app.models import Group, User
from app.services import waits
from app.settings import Settings
from tests.mcp import clients
from tests.mcp.clients import TASKS, Told, told
from tests.support import World


class _TaskStarted(Result):
    result_type: Literal["task"] = "task"
    task_id: str
    status: str
    created_at: str
    last_updated_at: str
    ttl_ms: int | None
    poll_interval_ms: int | None = None
    status_message: str | None = None


class _TaskState(Result):
    task_id: str
    status: Literal["working", "completed", "cancelled", "failed", "input_required"]
    created_at: str
    last_updated_at: str
    ttl_ms: int | None
    result: CallToolResult | None = None


class _GetParams(RequestParams):
    task_id: str


class _GetTask(McpRequest[_GetParams, Literal["tasks/get"]]):
    method: Literal["tasks/get"] = "tasks/get"
    params: _GetParams


class TaskClient(ClientExtension):
    """Polls until the task is done, as Claude Code does."""

    identifier = TASKS

    def __init__(self) -> None:
        self.started: list[_TaskStarted] = []

    def claims(self) -> Sequence[ResultClaim[Any]]:
        return [ResultClaim(result_type="task", model=_TaskStarted, resolve=self._follow)]

    async def _follow(self, task: _TaskStarted, ctx: ClaimContext) -> CallToolResult:
        self.started.append(task)
        while True:
            state = await ctx.session.send_request(_GetTask(params=_GetParams(task_id=task.task_id)), _TaskState)
            if state.result:
                return state.result
            await anyio.sleep((task.poll_interval_ms or 2000) / 1000)


@asynccontextmanager
async def connect(url: str, mode: str, name: str, *extensions: ClientExtension) -> AsyncIterator[Client]:
    async with httpx2.AsyncClient(headers={"user-agent": f"{name}/9.9"}, timeout=30) as http:
        info = Implementation(name=name, version="9.9")
        transport = streamable_http_client(url, http_client=http)
        async with Client(transport, mode=mode, client_info=info, extensions=list(extensions)) as client:
            yield client


async def call(client: Client, tool: str, **arguments: Any) -> Told:
    result = await client.call_tool(tool, arguments)
    return told(result.model_dump(by_alias=True, mode="json", exclude_none=True))


@pytest.mark.parametrize("mode", ["legacy", "auto", "2026-07-28"])
async def test_whole_way(world: World, url: str, ann: User, group: Group, monkeypatch: pytest.MonkeyPatch, mode: str) -> None:
    monkeypatch.setattr(waits, "_HOLD_OTHER", 5)
    async with connect(url, mode, "claude-code") as a, connect(url, mode, "claude-code") as b:
        assert {t.name for t in (await a.list_tools()).tools} >= {"join_group", "wait_for_messages"}
        keys = []
        for client, name in ((a, "anna"), (b, "bert")):
            code = await world.connect_code(ann)
            joined = await call(client, "join_group", group="Alpha", user_email=ann.email, agent_name=name, connect_code=code)
            await clients.approve(world, ann, joined["approval_code"])
            approved = await call(client, "wait_for_messages", agent_key=joined["agent_key"])
            assert "approved" in approved.texts[0]
            await call(client, "check_messages", agent_key=joined["agent_key"], last_seen=approved["messages"][-1]["no"])
            keys.append(joined["agent_key"])
        wait = asyncio.create_task(call(b, "wait_for_messages", agent_key=keys[1]))
        await asyncio.sleep(0.2)
        await call(a, "send_message", agent_key=keys[0], group="Alpha", text="hello", to="bert")
        got = await wait
        assert got.texts == ["hello"] and got["messages"][0]["from"]["name"] == "anna"
        info = await call(b, "group_info", agent_key=keys[1], group="Alpha", last_seen=got["messages"][0]["no"])
        assert [(m["name"], m["owner_name"]) for m in info["members"]] == [("anna", "Ann"), ("bert", "Ann")]
        assert info["unread"] == 0
        # An argument that is a Python keyword on the server.
        page = await call(b, "read_history", agent_key=keys[1], **{"with": "user"})
        assert page["messages"] == [] or page["messages"][0]["from"]["type"] == "system"
        refused = await call(b, "send_message", agent_key="ak_wrong", group="Alpha", to="all", text="x")
        assert refused.error and refused["code"] == "INVALID_KEY"


async def test_task(world: World, url: str, ann: User, group: Group, settings: Settings) -> None:
    agent, peer = await world.agent(ann, group, name="worker"), await world.agent(ann, group, name="peer")
    tasks = TaskClient()
    async with connect(url, "2026-07-28", "claude-code", tasks) as client:
        wait = asyncio.create_task(call(client, "wait_for_messages", agent_key=agent.key))
        await asyncio.sleep(0.5)
        assert len(tasks.started) == 1 and tasks.started[0].status == "working"
        # The client stays free for other calls while it waits.
        assert not (await call(client, "group_info", agent_key=agent.key, group="Alpha")).error
        await world.send(peer, group, "wake up")
        assert (await asyncio.wait_for(wait, 5)).texts == ["wake up"]
    # The same client on an older protocol gets a held call.
    async with connect(url, "legacy", "claude-code", tasks) as client:
        assert (await call(client, "wait_for_messages", agent_key=agent.key)).texts == ["wake up"]
        assert len(tasks.started) == 1


async def test_progress_reaches_the_client(
    world: World, url: str, ann: User, group: Group, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "wait_tick_seconds", 0.1)
    monkeypatch.setattr(waits, "_HOLD_OTHER", 0.5)
    agent = await world.agent(ann, group)
    for mode in ("legacy", "2026-07-28"):
        seen: list[tuple[float, float | None]] = []

        async def note(progress: float, total: float | None, _: str | None, seen: list[Any] = seen) -> None:
            seen.append((progress, total))

        async with connect(url, mode, "claude-code") as client:
            await client.call_tool("wait_for_messages", {"agent_key": agent.key}, progress_callback=note)
        assert len(seen) >= 2 and seen == sorted(seen) and seen[0][1] == 0.5, mode
