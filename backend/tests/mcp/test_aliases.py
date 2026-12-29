"""An alias as its agent and the others meet it over MCP: docs in contract section 3 and 7."""

import asyncio

import httpx2

from app.mcp_server import results, texts
from app.mcp_server.results import size
from app.models import Group, User
from app.services import aliases, calls, checks
from app.texts import Event, for_agents
from tests.mcp import clients
from tests.support import TestAgent, World


async def test_an_agent_learns_its_alias_and_is_reached_by_it(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    one, two = clients.claude(url, http), clients.claude(url, http, tasks=False)
    boss = await world.user("boss", admin=True)
    helper = await world.standing(boss, group)
    task = await one.result("tools/call", {"name": "wait_for_messages", "arguments": {"agent_key": agent.key}})
    held = asyncio.create_task(two.call("wait_for_messages", agent_key=peer.key))
    await asyncio.sleep(0.3)
    await world.do(aliases.set_alias, ann.id, agent.public_id, "後端")
    await asyncio.sleep(0.5)
    # Neither kind of wait has ended, and no run of a public agent begins.
    assert (await one.poll(task["taskId"]))["status"] == "working" and not held.done()
    assert not (await world.do(calls.wake_check, helper.creds)).wake

    sent = await clients.claude(url, http).call("send_message", agent_key=peer.key, group="Alpha", to="後端", text="hi")
    assert not sent.error
    await asyncio.sleep(0.1)
    done = clients.told((await one.poll(task["taskId"]))["result"])
    notice, message = done["messages"]
    assert notice["kind"] == "system" and f'agent {agent.public_id} ("後端") has this name in' in notice["text"]
    assert (message["text"], message["audience"]) == ("hi", "direct")
    assert (done["agent_id"], done["for_agent"]) == (agent.public_id, texts.FOR_AGENT)
    assert (await one.call("whoami", agent_key=agent.key))["name"] == "後端"

    # What it calls itself still reaches it; a member sees both, and only where there are two.
    old = await one.call("send_message", agent_key=agent.key, group="Alpha", to="peer", text="yes?")
    assert not old.error
    answered = await asyncio.wait_for(held, 5)
    assert [m["from"]["name"] for m in answered["messages"] if m.get("kind") != "system"] == ["後端"]
    again = await clients.claude(url, http).call(
        "send_message", agent_key=peer.key, group="Alpha", to="worker", text="by the old name"
    )
    assert not again.error
    members = (await two.call("group_info", agent_key=peer.key, group="Alpha"))["members"]
    assert {m["name"]: m.get("own_name") for m in members if "public" not in m} == {"後端": "worker", "peer": None}

    # Handed over while the peer reads nothing: it is asked which one it means, and an id is the answer.
    new = await world.agent(ann, group, name="new")
    await world.do(aliases.set_alias, ann.id, agent.public_id, None)
    await world.do(aliases.set_alias, ann.id, new.public_id, "後端")
    wrong = await two.call("send_message", agent_key=peer.key, group="Alpha", to="後端", text="yes, drop it")
    assert wrong.error and wrong["code"] == "INVALID_TARGET"
    assert f'It is {new.public_id} ("後端"); before, it was {agent.public_id} ("worker").' in wrong["message"]
    right = await two.call("send_message", agent_key=peer.key, group="Alpha", to=agent.public_id, text="yes, drop it")
    assert not right.error and right["to"]["id"] == agent.public_id


def test_the_longest_notices_are_short() -> None:
    """At most a seventh of a result, whatever the names: they come along with other messages."""
    long = [char * checks.MAX_NAME for char in "\U00020000\U00020001\U00020002\U00020003\U00020004"]  # four bytes each
    event = {"type": Event.ALIASED, "group_id": "g-222222222222", "agent_id": "a-33333333"}
    event |= dict(zip(("name", "old_name", "own_name", "group", "by"), long, strict=True))
    for reason in ("set", "removed"):
        assert size({"text": for_agents(event | {"reason": reason})}) < results.LIMIT / 7
