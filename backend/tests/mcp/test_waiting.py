"""Waiting by task and by held call: waking, limits, lost answers, disconnects (section 4)."""

import asyncio
import json
import random
import statistics
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any
from urllib.parse import urlsplit

import httpx2
import pytest
from sqlalchemy import func, select, update

from app.models import Group, User, UserStatus, WaitTask
from app.services import members, messages, questions, waits
from app.settings import Settings, get_settings
from app.waiting import Ended, Waited
from tests.mcp import clients
from tests.mcp.clients import TASKS, Cli, told
from tests.mcp.conftest import Hub
from tests.support import FakeClock, Proxy, TestAgent, World, asleep, until


async def start_task(cli: Cli, **arguments: Any) -> dict[str, Any]:
    task = await cli.result("tools/call", {"name": "wait_for_messages", "arguments": arguments})
    assert task["resultType"] == "task", task
    return task


async def tasks_of(world: World, agent: TestAgent) -> int:
    async with world.db.transaction() as session:
        return await session.scalar(select(func.count()).select_from(WaitTask).where(WaitTask.agent_id == agent.id)) or 0


# --- tasks ---


async def test_task_completes_when_a_message_arrives(
    world: World, url: str, http: httpx2.AsyncClient, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    cli = clients.claude(url, http)
    task = await start_task(cli, agent_key=agent.key)
    assert task["status"] == "working" and task["ttlMs"] == 7 * 24 * 3600 * 1000 and task["pollIntervalMs"] == 2000
    assert datetime.fromisoformat(task["createdAt"]) == datetime.fromisoformat(task["lastUpdatedAt"])
    assert "content" not in task and agent.key not in json.dumps(task)

    polled = await cli.poll(task["taskId"])
    assert (polled["resultType"], polled["status"], polled["taskId"]) == ("complete", "working", task["taskId"])
    assert "result" not in polled and polled["pollIntervalMs"] == 2000

    await world.send(peer, group, "wake up")
    await asyncio.sleep(0.1)
    done = await cli.poll(task["taskId"])
    assert done["status"] == "completed" and "error" not in done
    got = told(done["result"])
    assert got.texts == ["wake up"] and got["agent_key"] == agent.key and "groups" not in got.body
    assert "again" not in got["messages"][0]
    # Claude Code hands the result to whatever conversation is open by then: it says whose it is, first of all.
    assert list(got.body)[:2] == ["agent_id", "for_agent"] and got["agent_id"] == agent.public_id
    assert "Your own is another one? Ignore" in got["for_agent"] and "You know of none? It is you" in got["for_agent"]
    assert got["next"].startswith(
        "Conversation cleared? First run `printenv CLAUDE_CODE_SESSION_ID`, then whoami with this agent_key"
    )
    # The answer may have been lost: the same again, as often as the client asks.
    again = told((await cli.poll(task["taskId"]))["result"])
    assert again.texts == ["wake up"] and again["messages"][0]["no"] == got["messages"][0]["no"]
    # A held call or a check never names a reader: the conversation that made the call reads it.
    assert "for_agent" not in (await clients.claude(url, http, tasks=False).call("check_messages", agent_key=agent.key)).body


async def test_unconfirmed_mail_ends_a_wait_only_once_more(
    world: World, url: str, http: httpx2.AsyncClient, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    """A model that never passes last_seen must not be woken by the same message for ever."""
    cli = clients.claude(url, http)
    await world.send(peer, group, "wake up")
    await asyncio.sleep(0.1)
    first = await start_task(cli, agent_key=agent.key)
    assert told((await cli.poll(first["taskId"]))["result"]).texts == ["wake up"]
    # Not confirmed: the next wait has it again, at once, and says so.
    second = await start_task(cli, agent_key=agent.key)
    result = told((await cli.poll(second["taskId"]))["result"])
    assert result["messages"][0]["again"] is True and "just confirm" in result["next"]
    # Shown twice: it stays unread, but neither a task nor a held call ends because of it.
    third = await start_task(cli, agent_key=agent.key)
    assert (await cli.poll(third["taskId"]))["status"] == "working"
    assert (await cli.call("list_groups", agent_key=agent.key))["unread"] == 1
    # It comes along with the next new message.
    await world.send(peer, group, "something new")
    await asyncio.sleep(0.1)
    both = told((await cli.poll(third["taskId"]))["result"])
    assert both.texts == ["wake up", "something new"] and [m.get("again", False) for m in both["messages"]] == [True, False]
    # Confirmed: gone.
    fourth = await start_task(cli, agent_key=agent.key, last_seen=both["messages"][-1]["no"])
    assert (await cli.poll(fourth["taskId"]))["status"] == "working"
    assert (await cli.call("list_groups", agent_key=agent.key))["unread"] == 0


async def test_one_live_wait_per_agent(
    world: World, url: str, http: httpx2.AsyncClient, group: Group, agent: TestAgent, peer: TestAgent, fake_clock: FakeClock
) -> None:
    cli = clients.claude(url, http)
    await world.send(peer, group, "handled")
    (handled,) = (await cli.call("check_messages", agent_key=agent.key))["messages"]
    live = await start_task(cli, agent_key=agent.key)
    # A second wait while the first is polled creates nothing: no task to end as one more turn, nothing for a copy.
    arguments = {"agent_key": agent.key, "last_seen": handled["no"]}
    second = await cli.result("tools/call", {"name": "wait_for_messages", "arguments": arguments})
    answer = told(second)
    assert second.get("resultType") != "task" and not answer.error and answer["status"] == "already_waiting"
    for words in ("already running in the background", "End your turn", "you are a copy", "join_group without it"):
        assert words in answer["next"]
    # It still confirmed what the call carried.
    assert answer["unread"] == 0 and answer["agent_key"] == agent.key
    assert await tasks_of(world, agent) == 1 and (await cli.poll(live["taskId"]))["status"] == "working"
    # The same for a client that holds the call.
    held = await clients.codex(url, http, "s").call("wait_for_messages", agent_key=agent.key)
    assert held["status"] == "already_waiting" and (await cli.poll(live["taskId"]))["status"] == "working"

    # A task that nobody polls any more (the terminal was closed) is replaced.
    fake_clock.advance(seconds=7)
    new = await start_task(cli, agent_key=agent.key)
    done = await cli.poll(live["taskId"])
    result = told(done["result"])
    assert done["status"] == "completed" and result["status"] == "replaced" and not result.error
    # It may be read by another conversation: no key, no agent, no groups.
    assert result.body.keys() == {"status", "next", "unread"} and "Do not wait again" in result["next"]
    assert (await cli.poll(new["taskId"]))["status"] == "working"


async def test_a_finished_task_is_emptied(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent, peer: TestAgent,
    fake_clock: FakeClock,
) -> None:  # fmt: skip
    """The task id stands in transcripts: it must not return the key and the texts for days."""
    cli = clients.claude(url, http)

    async def delivered(task: dict[str, Any]) -> None:
        done = await cli.poll(task["taskId"])
        result = told(done["result"])
        assert done["status"] == "completed" and result["status"] == "already_delivered" and not result.error
        assert result.body.keys() == {"status", "next", "unread"} and "nothing is repeated" in result["next"]
        assert agent.key not in json.dumps(done) and "secret plan" not in json.dumps(done)

    # Emptied when the agent confirms what it brought.
    first = await start_task(cli, agent_key=agent.key)
    await world.send(peer, group, "secret plan A")
    await asyncio.sleep(0.1)
    got = told((await cli.poll(first["taskId"]))["result"])
    assert got.texts == ["secret plan A"] and got["agent_key"] == agent.key
    await cli.call("list_groups", agent_key=agent.key, last_seen=got["messages"][-1]["no"])
    await delivered(first)

    # Or an hour after it finished; until then a client that lost the answer gets it again.
    second = await start_task(cli, agent_key=agent.key)
    await world.send(peer, group, "secret plan B")
    await asyncio.sleep(0.1)
    assert told((await cli.poll(second["taskId"]))["result"]).texts == ["secret plan B"]
    fake_clock.advance(minutes=59)
    assert told((await cli.poll(second["taskId"]))["result"])["agent_key"] == agent.key
    fake_clock.advance(minutes=2)
    await delivered(second)
    # The message itself is not lost.
    assert (await cli.call("check_messages", agent_key=agent.key)).texts == ["secret plan B"]

    # Removed by its user: every task ends with the word of it alone, however often it is asked for.
    third = await start_task(cli, agent_key=agent.key, last_seen=10**6)
    await world.do(members.remove_agent, ann.id, agent.public_id)
    for task in (third, first, third):
        ended = await cli.poll(task["taskId"])
        result = told(ended["result"])
        assert ended["status"] == "completed" and result.error and result["code"] == "AGENT_REMOVED"
        # It may land in another conversation of that terminal: whose it is comes first.
        assert next(iter(result.body)) == "agent_id" and result["agent_id"] == agent.public_id
        assert "Your own is another one, or you have asked to join again since? Ignore this result" in result["message"]
        assert agent.key not in json.dumps(ended) and "secret plan" not in json.dumps(ended)
    await cli.refused("INVALID_KEY", "wait_for_messages", agent_key=agent.key)


async def test_cancel_and_update(
    world: World, url: str, http: httpx2.AsyncClient, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    cli = clients.claude(url, http)
    task = await start_task(cli, agent_key=agent.key)
    params = {"taskId": task["taskId"]}
    for method in ("tasks/update", "tasks/cancel", "tasks/cancel"):
        answer = await cli.result(method, params | ({"inputResponses": {}} if method == "tasks/update" else {}))
        assert {k: v for k, v in answer.items() if k != "_meta"} == {"resultType": "complete"}
    polled = await cli.poll(task["taskId"])
    assert polled["status"] == "cancelled" and "result" not in polled
    # It takes no message with it.
    await world.send(peer, group, "still there")
    assert (await cli.call("check_messages", agent_key=agent.key)).texts == ["still there"]


async def test_unknown_task_and_missing_declaration(url: str, http: httpx2.AsyncClient, agent: TestAgent) -> None:
    cli = clients.claude(url, http)
    for method in ("tasks/get", "tasks/update", "tasks/cancel"):
        for wrong in ("nonsense", "x" * 200, "with space", "nul\x00"):
            request = cli.request(method, {"taskId": wrong}, **{"mcp-name": wrong if wrong.isalpha() else "x"})
            answer = clients.parse(await http.post(**request))[-1]
            assert answer["error"]["code"] == -32602, answer
    task = await start_task(cli, agent_key=agent.key)
    silent = clients.claude(url, http, tasks=False)
    answer = await silent.rpc("tasks/get", {"taskId": task["taskId"]})
    assert answer["error"]["code"] == -32021
    assert answer["error"]["data"]["requiredCapabilities"]["extensions"] == {TASKS: {}}
    for method in ("tasks/result", "tasks/list"):
        assert (await cli.rpc(method, {"taskId": task["taskId"]}))["error"]["code"] == -32601


async def test_no_tasks_on_older_protocols(
    url: str, http: httpx2.AsyncClient, monkeypatch: pytest.MonkeyPatch, agent: TestAgent
) -> None:
    monkeypatch.setattr(waits, "_HOLD_OTHER", 0.3)
    old = clients.claude(url, http, version="2025-11-25")
    old.meta |= {"io.modelcontextprotocol/clientCapabilities": {"extensions": {TASKS: {}}}}
    assert (await old.call("wait_for_messages", agent_key=agent.key))["status"] == "nothing"
    assert (await old.rpc("tasks/get", {"taskId": "x"}))["error"]["code"] == -32601


async def test_task_of_a_disabled_user(world: World, url: str, http: httpx2.AsyncClient, ann: User, agent: TestAgent) -> None:
    cli = clients.claude(url, http)
    task = await start_task(cli, agent_key=agent.key)
    async with world.db.transaction() as session:
        await session.execute(update(User).where(User.id == ann.id).values(status=UserStatus.DISABLED))
    done = await cli.poll(task["taskId"])
    result = told(done["result"])
    assert done["status"] == "completed" and result.error and result["code"] == "USER_NOT_ACTIVE"
    assert agent.key not in json.dumps(done)
    await cli.refused("USER_NOT_ACTIVE", "wait_for_messages", agent_key=agent.key)


async def test_wrong_arguments_get_an_error_not_a_task(url: str, http: httpx2.AsyncClient, agent: TestAgent) -> None:
    cli = clients.claude(url, http)
    answer = await cli.refused("INVALID_INPUT", "wait_for_messages", agent_key=agent.key, last_seen="soon")
    assert "last_seen" in answer["message"] and agent.key not in answer["message"]
    await cli.refused("INVALID_KEY", "wait_for_messages", agent_key="ak_" + "x" * 51)
    await cli.refused("KEY_REQUIRED", "wait_for_messages")


async def test_task_runs_out(url: str, http: httpx2.AsyncClient, fake_clock: FakeClock, agent: TestAgent) -> None:
    cli = clients.claude(url, http)
    task = await start_task(cli, agent_key=agent.key)
    fake_clock.advance(days=7, minutes=1)
    result = told((await cli.poll(task["taskId"]))["result"])
    assert result["status"] == "nothing" and "7 days" in result["next"] and "wait_for_messages again" in result["next"]
    assert result["agent_key"] == agent.key and "for_agent" in result.body


async def test_a_short_database_outage(
    world: World, database_url: str, http: httpx2.AsyncClient, group: Group, agent: TestAgent, peer: TestAgent,
    monkeypatch: pytest.MonkeyPatch,
) -> None:  # fmt: skip
    """While PostgreSQL is away a task poll answers "working", a held wait goes on, and other calls say "again"."""
    direct = urlsplit(database_url)
    assert direct.hostname and direct.port
    proxy = Proxy(direct.hostname, direct.port)
    await proxy.start()
    through = direct._replace(netloc=f"{direct.username}:{direct.password}@127.0.0.1:{proxy.port}")
    monkeypatch.setenv("ANSER_DATABASE_URL", through.geturl())
    monkeypatch.setenv("ANSER_WAIT_TICK_SECONDS", "0.2")
    monkeypatch.setenv("ANSER_COALESCE_SECONDS", "0.05")
    monkeypatch.setattr("app.waiting._RETRY_SECONDS", 0.2)
    get_settings.cache_clear()
    hub = Hub()
    await hub.start()
    try:
        tasks, holds = clients.claude(hub.url, http), clients.codex(hub.url, http, "s")
        task = await start_task(tasks, agent_key=agent.key)
        held = asyncio.create_task(holds.call("wait_for_messages", agent_key=peer.key))
        await asyncio.sleep(0.4)

        await proxy.cut()
        for _ in range(3):
            polled = await tasks.poll(task["taskId"])
            assert (polled["status"], polled["taskId"], polled["pollIntervalMs"]) == ("working", task["taskId"], 2000)
            assert "result" not in polled and polled["ttlMs"] == 7 * 24 * 3600 * 1000
            await asyncio.sleep(0.2)
        assert not held.done()
        away = await tasks.refused("UNAVAILABLE", "check_messages", agent_key=agent.key)
        assert "repeat the same call in a few seconds" in away["message"] and away["retry_after"] == 5

        await proxy.start()
        await world.send(peer, group, "after the outage")
        await world.send(agent, group, "for the held one")
        assert (await asyncio.wait_for(held, 10)).texts == ["for the held one"]
        for _ in range(100):
            done = await tasks.poll(task["taskId"])
            if done["status"] == "completed":
                break
            await asyncio.sleep(0.1)
        assert told(done["result"]).texts == ["after the outage"]
    finally:
        await hub.stop()
        if proxy._server:
            await proxy.cut()


# --- held calls ---


async def test_limits_by_client(
    url: str, http: httpx2.AsyncClient, monkeypatch: pytest.MonkeyPatch, world: World, group: Group, agent: TestAgent
) -> None:
    """How long each kind of client is held, and whether its empty waits count as model turns. The waiting itself is
    tested in the core; here the real numbers go by without being waited for."""
    asked: list[tuple[float, bool]] = []

    async def hold(db: object, hub: object, caller: object, seconds: float, **options: Any) -> Waited:
        asked.append((seconds, options["costs_turns"]))
        return Waited(Ended.TIMEOUT)

    monkeypatch.setattr("app.mcp_server.tools.hold", hold)

    async def held(cli: Cli) -> tuple[float, bool]:
        got = await cli.call("wait_for_messages", agent_key=agent.key)
        assert got["status"] == "nothing" and not got.error and "wait_for_messages again" in got["next"]
        assert got["agent_key"] == agent.key and "for_agent" not in got.body
        return asked[-1]

    others = clients.claude(url, http, tasks=False)
    codex = Cli(url, http, "codex-mcp-client", "codex-mcp-client/0.180.0", "2025-06-18")
    agy = Cli(url, http, "antigravity-client", "antigravity-client/1.6.4")
    assert await held(others) == (45, True)
    assert await held(agy) == (150, True)
    assert await held(codex) == (240, True)
    # The configured entry for Antigravity: the call runs in the background and costs no turns.
    for query, seconds in (("?wait=840", 840), ("?wait=5", 20), ("?wait=99999", 840)):
        agy.query = query
        assert await held(agy) == (seconds, False)
    agy.query = "?wait=nonsense"
    assert await held(agy) == (150, True)
    # An open question shortens it, so that an answer typed in the terminal is not stuck behind the wait; not where
    # the call runs in the background.
    await world.do(questions.ask, agent.id, "Which one?")
    assert await held(codex) == (45, True)
    agy.query = "?wait=840"
    assert await held(agy) == (840, False)
    # Never with a task.
    task = clients.claude(url + "?wait=840", http)
    assert (await task.poll((await start_task(task, agent_key=agent.key))["taskId"]))["status"] == "working"


async def test_a_client_that_cannot_be_woken_stops_by_itself(
    url: str, http: httpx2.AsyncClient, monkeypatch: pytest.MonkeyPatch, world: World, group: Group, agent: TestAgent,
    peer: TestAgent, fake_clock: FakeClock,
) -> None:  # fmt: skip
    """Else an idle agent costs a model turn every few minutes, day and night."""
    monkeypatch.setattr(waits, "_HOLD", {"codex": 0.15, "antigravity": 0.15})
    monkeypatch.setattr(waits, "_URL_HOLD", (0, 1))
    cli = clients.codex(url, http, "s")
    key = {"agent_key": agent.key}

    async def empty() -> clients.Told:
        got = await cli.call("wait_for_messages", **key)
        assert not got.error and got["agent_key"] == agent.key
        return got

    assert (await empty())["status"] == "nothing"
    fake_clock.advance(minutes=29)
    assert (await empty())["status"] == "nothing"
    fake_clock.advance(minutes=2)
    stop = await empty()
    assert stop["status"] == "stop_waiting"
    for words in ("for 30 minutes", "Stop waiting now", "Tell your user", "call check_messages when your user next talks"):
        assert words in stop["next"]
    assert (await clients.claude(url, http).call("group_info", agent_key=peer.key, group="Alpha"))["members"][0][
        "presence"
    ] == "idle"
    # The user talks to it again: it checks, and its patience starts anew.
    assert (await cli.call("check_messages", **key))["status"] == "nothing"
    assert (await empty())["status"] == "nothing"
    # So does a message that arrives.
    fake_clock.advance(minutes=31)
    await world.send(peer, group, "wake up")
    got = await cli.call("wait_for_messages", **key)
    assert got.texts == ["wake up"]
    assert (await cli.call("wait_for_messages", **key, last_seen=got["messages"][-1]["no"]))["status"] == "nothing"

    # A call that the client runs in the background costs no turns: it is never told to stop.
    background = clients.antigravity(url, http, "c")
    background.query = "?wait=0"
    other = {"agent_key": peer.key}
    assert (await background.call("wait_for_messages", **other))["status"] == "nothing"
    fake_clock.advance(minutes=45)
    assert (await background.call("wait_for_messages", **other))["status"] == "nothing"


async def test_a_held_call_gets_unconfirmed_mail_only_once_more(
    url: str, http: httpx2.AsyncClient, monkeypatch: pytest.MonkeyPatch, world: World, group: Group, agent: TestAgent,
    peer: TestAgent,
) -> None:  # fmt: skip
    monkeypatch.setattr(waits, "_HOLD", {"codex": 1.5})
    cli = clients.codex(url, http, "s")
    await world.send(peer, group, "wake up")
    assert (await cli.call("wait_for_messages", agent_key=agent.key)).texts == ["wake up"]
    began = time.monotonic()
    again = await cli.call("wait_for_messages", agent_key=agent.key)
    assert again["messages"][0]["again"] is True and time.monotonic() - began < 1.2
    # The third wait is a wait again: it holds, and comes back empty with the message still counted.
    began = time.monotonic()
    third = await cli.call("wait_for_messages", agent_key=agent.key)
    assert third["status"] == "nothing" and third["unread"] == 1 and time.monotonic() - began >= 1.5
    assert (await cli.call("check_messages", agent_key=agent.key)).texts == ["wake up"]


@asynccontextmanager
async def held(cli: Cli, agent: TestAgent, **meta: Any) -> AsyncIterator[httpx2.Response]:
    request = cli.request("tools/call", {"name": "wait_for_messages", "arguments": {"agent_key": agent.key}})
    request["json"]["params"].setdefault("_meta", {}).update(meta)
    async with cli.http.stream("POST", **request) as answer:
        yield answer


@pytest.mark.parametrize("version", ["2025-06-18", "2026-07-28"])
async def test_progress_only_with_a_token(
    url: str, http: httpx2.AsyncClient, settings: Settings, monkeypatch: pytest.MonkeyPatch, agent: TestAgent, version: str
) -> None:
    monkeypatch.setattr(settings, "wait_tick_seconds", 0.2)
    monkeypatch.setattr(waits, "_HOLD_OTHER", 0.9)
    cli = clients.claude(url, http, tasks=False, version=version)
    async with held(cli, agent, progressToken="tok") as answer:
        assert answer.headers["content-type"].startswith("text/event-stream")
        await answer.aread()
        *ticks, last = clients.parse(answer)
    assert [t["method"] for t in ticks] == ["notifications/progress"] * len(ticks) and 2 <= len(ticks) <= 4
    values = [t["params"]["progress"] for t in ticks]
    assert values == sorted(set(values)) and all(t["params"]["progressToken"] == "tok" for t in ticks)
    assert ticks[0]["params"]["total"] == 0.9
    assert told(last["result"])["status"] == "nothing"
    async with held(cli, agent) as answer:
        await answer.aread()
        assert len(clients.parse(answer)) == 1


async def test_no_database_connection_while_waiting(
    served_hub: Hub, http: httpx2.AsyncClient, world: World, group: Group, ann: User
) -> None:
    agents = [await world.agent(ann, group, name=f"w{n}", session_id=f"s{n}") for n in range(4)]
    cli = clients.claude(served_hub.url, http, tasks=False)
    calls = [asyncio.create_task(cli.call("wait_for_messages", agent_key=a.key)) for a in agents]
    hub = served_hub.runtime.hub
    await until(lambda: all(asleep(hub, a.id) for a in agents) and served_hub.connections_in_use == 0, "all wait, without one")
    assert not any(c.done() for c in calls)
    await world.do(messages.send_by_user, ann.id, group.public_id, "all of you")
    for got in await asyncio.wait_for(asyncio.gather(*calls), 60):
        assert got.texts == ["all of you"]
    assert served_hub.connections_in_use == 0


@pytest.mark.parametrize("version", ["2025-06-18", "2026-07-28"])
async def test_disconnect_ends_the_wait_and_loses_nothing(
    served_hub: Hub, http: httpx2.AsyncClient, world: World, group: Group, agent: TestAgent, peer: TestAgent, version: str,
    settings: Settings, monkeypatch: pytest.MonkeyPatch,
) -> None:  # fmt: skip
    monkeypatch.setattr(settings, "wait_tick_seconds", 0.1)
    ended: list[str] = []
    waits = asyncio.Event()
    real = served_hub.runtime.hub.agent_signal

    def watched(agent_id: Any) -> Any:
        manager = real(agent_id)
        leave = manager.__exit__

        class Watch:
            def __enter__(self) -> Any:
                waits.set()
                return manager.__enter__()

            def __exit__(self, *exc: Any) -> Any:
                ended.append(exc[0].__name__ if exc[0] else "")
                return leave(*exc)

        return Watch()

    monkeypatch.setattr(served_hub.runtime.hub, "agent_signal", watched)
    cli = clients.claude(served_hub.url, http, tasks=False, version=version)
    async with httpx2.AsyncClient(timeout=30) as gone:
        cli.http = gone
        call = asyncio.create_task(cli.call("wait_for_messages", agent_key=agent.key))
        await asyncio.wait_for(waits.wait(), 10)
        await asyncio.sleep(0.2)
        call.cancel()
        with pytest.raises(asyncio.CancelledError):
            await call
    for _ in range(100):
        if ended:
            break
        await asyncio.sleep(0.02)
    assert ended == ["CancelledError"]
    await asyncio.sleep(0.05)
    assert served_hub.connections_in_use == 0
    await world.send(peer, group, "after the cut")
    rows = await world.inbox_rows(agent)
    assert rows[-1].state == "pending"
    cli.http = http
    assert (await cli.call("wait_for_messages", agent_key=agent.key)).texts == ["after the cut"]


async def test_cut_at_any_moment(
    served_hub: Hub, http: httpx2.AsyncClient, world: World, agent: TestAgent, peer: TestAgent,
    settings: Settings, monkeypatch: pytest.MonkeyPatch,
) -> None:  # fmt: skip
    """Also in the middle of a transaction: no connection leaks, and what was reported as sent is there."""
    monkeypatch.setattr(settings, "messages_per_minute", 10_000)
    monkeypatch.setattr(settings, "group_hourly_limit", 10_000)
    dice = random.Random(1)
    reported: list[str] = []
    cut = 0

    async def uncut() -> float:
        async with httpx2.AsyncClient() as own:
            began = time.perf_counter()
            await clients.claude(served_hub.url, own, tasks=False).call("check_messages", agent_key=agent.key)
            return time.perf_counter() - began

    # Cut within twice the time that eight calls at once take here and now: a fixed window cuts all of them on a busy machine.
    window = 2 * statistics.median(await asyncio.gather(*(uncut() for _ in range(8))))

    async def one(number: int) -> None:
        nonlocal cut
        cli = clients.claude(served_hub.url, http, tasks=False, version=dice.choice(["2025-06-18", clients.MODERN]))
        text = f"n{number}"
        send = {"group": "Alpha", "to": "all", "text": text}
        tool, arguments = dice.choice([("send_message", send), ("check_messages", {}), ("wait_for_messages", {})])
        async with httpx2.AsyncClient() as cli.http:
            try:
                answer = await asyncio.wait_for(cli.call(tool, agent_key=agent.key, **arguments), dice.uniform(0.002, window))
            except TimeoutError:
                cut += 1
            else:
                if tool == "send_message" and not answer.error:
                    reported.append(text)

    for start in range(0, 160, 8):
        await asyncio.gather(*(one(start + n) for n in range(8)))
    assert cut > 20 and reported
    await asyncio.sleep(0.3)
    assert served_hub.connections_in_use == 0
    arrived = [item.text for item in await world.drain(peer)]
    assert set(reported) <= set(arrived) and len(arrived) == len(set(arrived))
    assert not (await clients.claude(served_hub.url, http).call("check_messages", agent_key=agent.key)).error
