"""The hub stops and starts again: between calls, during a wait, in order or not."""

import asyncio
import signal
import time

import httpx2
import pytest

from app.models import Group, User
from tests.mcp import clients
from tests.mcp.clients import Cli, Told, at, told
from tests.mcp.conftest import Process
from tests.support import TestAgent, World


async def test_restart(
    world: World, process: Process, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    third = await world.agent(ann, group, name="third")
    tasks, new = clients.claude(process.url, http), clients.claude(process.url, http, tasks=False)
    old = clients.codex(process.url, http, "peer-session")
    task = await tasks.result("tools/call", {"name": "wait_for_messages", "arguments": {"agent_key": agent.key}})

    # SIGTERM: held calls come back at once, on both protocols, and say how long to wait before the next call.
    waits = [
        asyncio.create_task(new.call("wait_for_messages", agent_key=third.key)),
        asyncio.create_task(old.call("wait_for_messages", agent_key=peer.key)),
    ]
    await asyncio.sleep(0.5)
    began = time.monotonic()
    stopping = asyncio.create_task(process.stop(signal.SIGTERM))
    for got in await asyncio.wait_for(asyncio.gather(*waits), 5):
        assert got["status"] == "hub_restarts" and not got.error and got["agent_key"] in (third.key, peer.key)
        # The measured gap of a deployment (ANSER_RESTART_GAP_SECONDS), not "a few seconds".
        assert "Wait 7 seconds, then call wait_for_messages again with the same agent_key" in got["next"]
        assert "Do not join again" in got["next"]
    await asyncio.wait_for(stopping, 5)
    assert time.monotonic() - began < 4
    assert "Traceback" not in process.log and "Application shutdown complete" in process.log

    # Sent while it is down; the same key and the same clients go on as if nothing had happened.
    await world.send(peer, group, "meanwhile")
    await process.start()
    assert (await new.call("check_messages", agent_key=third.key)).texts == ["meanwhile"]
    # The task was open all the while: it brings what came in between.
    done = await tasks.poll(task["taskId"])
    assert done["status"] == "completed" and told(done["result"]).texts == ["meanwhile"]

    # A task that is open while the hub is killed.
    arguments = {"agent_key": agent.key, "last_seen": 10**6}
    task = await tasks.result("tools/call", {"name": "wait_for_messages", "arguments": arguments})
    assert (await tasks.poll(task["taskId"]))["status"] == "working"
    cut = asyncio.create_task(old.call("wait_for_messages", agent_key=peer.key))
    await asyncio.sleep(0.4)
    await process.stop(signal.SIGKILL)
    with pytest.raises(httpx2.TransportError):
        await cut
    await process.start()
    assert (await tasks.poll(task["taskId"]))["status"] == "working"
    await world.send(peer, group, "after the crash")
    for _ in range(50):
        done = await tasks.poll(task["taskId"])
        if done["status"] == "completed":
            break
        await asyncio.sleep(0.05)
    assert told(done["result"]).texts == ["after the crash"]
    await world.send(agent, group, "to the other")
    assert (await old.call("wait_for_messages", agent_key=peer.key)).texts == ["to the other"]

    # A first call with its user's connect code, taken and refused.
    code = await world.connect_code(ann)
    first = {"group": "Alpha", "user_email": ann.email, "agent_name": "new"}
    here = clients.conversation("here")
    joined = await new.call("join_group", **first, connect_code=f"「{code.upper()}」，", session_id=here)
    assert joined["status"] == "pending"
    await new.refused("INVALID_CONNECT_CODE", "join_group", **first | {"user_email": "x@example.com"}, connect_code=code)

    # Its key goes into a file: the result that says so holds a link to it, the way back a session id.
    await clients.approve(world, ann, joined["approval_code"])
    # Of whoami: there it stands within what the dump keeps of a long result.
    link = (await new.call("whoami", agent_key=joined["agent_key"])).key_link
    assert (await http.get(at(process.url, link))).text.endswith(f" agent_key={joined['agent_key']}\n")
    assert here in (await new.call("whoami", session_id=here))["read_with"]

    # The process ran with ANSER_DUMP_MCP=1: what was called, without what would let a reader of the log act.
    await process.stop()
    assert '"method":"tools/call"' in process.log and "ak_[removed]" in process.log
    assert '"connect_code":"[removed]"' in process.log
    for secret in (agent.key, peer.key, third.key, "peer-session", task["taskId"], joined["agent_key"], joined["approval_code"]):
        assert secret not in process.log
    assert here not in process.log and link.rsplit("/", 1)[1] not in process.log
    assert "/files/key/[removed]" in process.log and "grep -qxF '[removed]'" in process.log
    assert code[3:] not in process.log.lower()


async def test_every_wait_hears_of_the_restart(
    world: World, slow_process: Process, http: httpx2.AsyncClient, ann: User, group: Group
) -> None:
    """At every restart and however long its answer takes: nobody else ends the stream before the call has written it."""
    hub = slow_process
    agents = [await world.agent(ann, group, name=f"waits-{n}") for n in range(4)]
    clis = [clients.codex(hub.url, http, f"session-{n}") for n in range(3)] + [clients.claude(hub.url, http, tasks=False)]

    async def waits(cli: Cli, agent: TestAgent) -> tuple[Told, float]:
        got = await cli.call("wait_for_messages", agent_key=agent.key)
        return got, time.monotonic()

    # A stream that is no answer to a call would now hold up the stop.
    for cli in clis:
        assert (await http.get(hub.url, headers=cli.request("ping", {})["headers"])).status_code == 405
    for _ in range(3):
        held = [asyncio.create_task(waits(cli, agent)) for cli, agent in zip(clis, agents, strict=True)]
        await asyncio.sleep(0.7)
        assert not any(call.done() for call in held)
        began = time.monotonic()
        stopping = asyncio.create_task(hub.stop(signal.SIGTERM))
        answers = await asyncio.wait_for(asyncio.gather(*held), 8)
        assert [got["status"] for got, _ in answers] == ["hub_restarts"] * 4
        assert all(at >= began + 1.4 for _, at in answers), "the answers were slow, as this test needs them"
        await asyncio.wait_for(stopping, 5)
        await hub.start()
    assert "Traceback" not in hub.log and "without completing" not in hub.log and "timeout graceful shutdown" not in hub.log
