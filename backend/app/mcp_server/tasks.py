"""The Tasks extension (SEP-2663) for `wait_for_messages`, over the table `wait_tasks`: how an idle client is woken.

Only on protocol 2026-07-28 and only for a request that declares the extension. The task id is the credential for
polling; the hub keeps its hash only, and it dies with the key it was opened with.
"""

from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from mcp.server.context import CallNext, HandlerResult
from mcp.server.extension import Extension, MethodBinding
from mcp.server.mcpserver.server import require_client_extension
from mcp.shared.exceptions import MCPError
from mcp_types import INVALID_PARAMS, CallToolRequestParams, CallToolResult, RequestParams
from pydantic import BaseModel, StringConstraints, ValidationError

from app import clock
from app.errors import Code, DomainError
from app.mcp_server import results
from app.mcp_server.caller import TASK_VERSIONS, TASKS, Request, client_ip, credentials, takes_tasks
from app.mcp_server.tools import DELIVERED, EXPIRED, AgentKey, LastSeen, Tools, guarded
from app.models import TaskStatus
from app.runtime import Runtime
from app.services import calls, waits
from app.services.waits import AlreadyWaiting, TaskView
from app.waiting import Ended

_WORKING = "Waiting for messages"
# How a finished task's reason reads as the outcome of a wait.
_OUTCOMES = {"messages": Ended.MESSAGES, waits.REPLACED: Ended.REPLACED, "expired": EXPIRED}

type Wire = dict[str, Any]


class TaskParams(RequestParams):
    task_id: Annotated[str, StringConstraints(pattern=r"^[!-~]{1,128}$")]


class _WaitArguments(BaseModel):
    agent_key: AgentKey = None
    last_seen: LastSeen = None


class WaitTasks(Extension):
    identifier = TASKS

    def __init__(self, runtime: Runtime, tools: Tools) -> None:
        self.db = runtime.db
        self.limits = runtime.settings
        self.desk = tools

    def methods(self) -> list[MethodBinding]:
        handlers = {"tasks/get": self._get, "tasks/update": self._update, "tasks/cancel": self._cancel}
        return [MethodBinding(name, TaskParams, handler, protocol_versions=TASK_VERSIONS) for name, handler in handlers.items()]

    async def intercept_tool_call(self, params: CallToolRequestParams, ctx: Request, call_next: CallNext) -> HandlerResult:
        if params.name == "wait_for_messages" and takes_tasks(ctx):
            try:
                arguments = _WaitArguments.model_validate(params.arguments or {})
            except ValidationError:
                pass  # the tool itself says what is wrong
            else:
                return await guarded(self._open(ctx, arguments))
        result = await call_next(ctx)
        return results.in_our_form(result) if isinstance(result, CallToolResult) else result

    async def _open(self, ctx: Request, arguments: _WaitArguments) -> Wire | CallToolResult:
        creds = credentials(ctx, arguments.agent_key)
        async with self.db.transaction() as session:
            caller = await calls.begin(session, creds, arguments.last_seen, limited_ok=True, waiting=True)
        async with self.db.transaction() as session:
            opened = await waits.open_task(session, caller)
        if isinstance(opened, AlreadyWaiting):
            # One live wait per agent: a second one creates nothing and is told so at once.
            return await self.desk.waited(caller, Ended.ALREADY_WAITING, None, since=opened.since)
        # Committed: the client may ask for it at once, also after a restart.
        return {"resultType": "task"} | self._task(opened)

    async def _get(self, ctx: Request, params: TaskParams) -> Wire:
        require_client_extension(ctx, self.identifier)
        return await self._poll(params.task_id, client_ip(ctx))

    async def _poll(self, task_id: str, source: str | None) -> Wire:
        try:
            async with self.db.transaction() as session:
                view = await waits.poll_task(session, task_id, source)
        except DomainError as error:
            if error.code == Code.UNKNOWN_TASK:
                raise _unknown(error) from None
            now = clock.now()
            if error.code == Code.UNAVAILABLE:
                # The database is away for a moment: the task is still there, so the client keeps asking.
                times = _times(TaskStatus.WORKING, now, now, now + timedelta(days=self.limits.task_ttl_days))
                return {"resultType": "complete", "taskId": task_id} | times | self._pace()
            # The agent or its user is no longer welcome: what the wait itself would answer.
            ended = _times(TaskStatus.COMPLETED, now, now, now)
            return {"resultType": "complete", "taskId": task_id} | ended | {"result": _wire(results.refusal(error))}
        done = {"resultType": "complete"} | self._task(view)
        if view.status == TaskStatus.COMPLETED:
            # Emptied, or its messages were confirmed a moment ago: nothing is repeated.
            gone = view.batch is None and (view.emptied or view.reason == "messages")
            outcome = DELIVERED if gone else _OUTCOMES.get(view.reason or "", DELIVERED)
            done["result"] = _wire(await self.desk.waited(view.caller, outcome, view.batch, task=True))
        return done

    async def _update(self, ctx: Request, params: TaskParams) -> Wire:
        """No task here ever asks for input, so there is nothing to take over."""
        await self._get(ctx, params)
        return {"resultType": "complete"}

    async def _cancel(self, ctx: Request, params: TaskParams) -> Wire:
        require_client_extension(ctx, self.identifier)
        try:
            async with self.db.transaction() as session:
                await waits.cancel_task(session, params.task_id)
        except DomainError as error:
            if error.code == Code.UNKNOWN_TASK:
                raise _unknown(error) from None
        return {"resultType": "complete"}

    def _pace(self) -> Wire:
        return {"pollIntervalMs": self.limits.task_poll_ms, "statusMessage": _WORKING}

    def _task(self, view: TaskView) -> Wire:
        task = {"taskId": view.task_id} | _times(view.status, view.created_at, view.updated_at, view.expires_at)
        if view.status == TaskStatus.WORKING:
            return task | self._pace()
        return task | ({"statusMessage": "Cancelled by the client"} if view.status == TaskStatus.CANCELLED else {})


def _times(status: TaskStatus, created: datetime, updated: datetime, expires: datetime) -> Wire:
    ttl = (expires - created) // timedelta(milliseconds=1)
    return {"status": status, "createdAt": _iso(created), "lastUpdatedAt": _iso(updated), "ttlMs": ttl}


def _iso(value: datetime) -> str:
    return value.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _wire(result: CallToolResult) -> Wire:
    return result.model_dump(by_alias=True, mode="json", exclude_none=True)


def _unknown(error: DomainError) -> MCPError:
    return MCPError(code=INVALID_PARAMS, message=error.message)
