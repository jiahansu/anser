"""`invite_agents`, and a new agent that joins with the line it was given: the tools as real clients call them."""

import asyncio
import re
from typing import Any

import httpx2
import pytest

from app import texts as core_texts
from app.mcp_server import dump, texts
from app.models import Group, User
from app.services import invites, members, todo
from tests.mcp import clients
from tests.mcp.clients import Cli, conversation
from tests.support import TestAgent, World

CODE = re.compile(r"ic_[2-9a-hjkmnp-z]{20}")
ASK: dict[str, Any] = {"group": "Alpha", "new_sessions": ["tests", "docs"], "reason": "Two things that can be done at once."}


def read(paste: str) -> dict[str, str]:
    """What a new agent takes from the line."""
    told = re.search(r"with group (\S+), user_email (\S+), agent_name (.+?), connect_code (\S+) ", paste)
    assert told
    return dict(zip(("group", "user_email", "agent_name", "connect_code"), told.groups(), strict=True))


async def press(world: World, user: User) -> None:
    [view] = (await world.do(todo.collect, user)).invites
    await world.do(invites.approve, user.id, view.request.id)


NEW: dict[str, Any] = {
    "claude": lambda url, http: clients.claude(url, http, tasks=False),
    "codex": lambda url, http: clients.codex(url, http, "codex-new"),
    "antigravity": lambda url, http: clients.antigravity(url, http, "agy-new"),
}


@pytest.mark.parametrize("make", NEW.values(), ids=NEW)
async def test_ask_press_join(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent, make: Any
) -> None:
    cli = clients.claude(url, http, tasks=False)
    asked = await cli.call("invite_agents", agent_key=agent.key, **ASK)
    assert (asked["status"], asked["requested"]) == ("pending", ["tests", "docs"]) and "expires_at" in asked.body
    assert "press Agree (同意) once" in asked["next"] and "do not ask again" in asked["next"]
    # Nothing to type yet, however it is asked.
    assert "new_agents" not in str((await cli.call("check_messages", agent_key=agent.key)).raw)

    wait = asyncio.create_task(cli.call("wait_for_messages", agent_key=agent.key))
    await asyncio.sleep(0.3)
    assert not wait.done()
    await press(world, ann)
    approved = await asyncio.wait_for(wait, 5)
    [approval] = approved["messages"]
    assert approval["from"]["type"] == "system" and "group" not in approval
    lines = {one["name"]: one["paste"] for one in approval["fields"]["new_agents"]}
    assert "a terminal waits for your user" in approved["next"]
    assert list(lines) == ["tests", "docs"]
    again = await cli.call("invite_agents", agent_key=agent.key, **ASK)
    assert again["status"] == "approved" and not CODE.search(str(again.raw)) and "has a line for each" in again["next"]

    new: Cli = make(url, http)
    given = read(lines["tests"])
    assert given["group"] == group.public_id and given["user_email"] == ann.email
    typed = {"session_id": conversation("new")} if new.name.startswith("claude") else {}
    joined = await new.call("join_group", **given, **typed)
    assert joined["status"] == "active" and joined["group"]["name"] == "Alpha" and joined["next"] == texts.INVITED
    assert "approval_code" not in joined.body and "tell_your_user" not in joined.body and not CODE.search(str(joined.raw))
    if new.name.startswith("codex") or typed:
        assert "save_with" in joined.body and joined["save_note"] == texts.save_note(60)
    hello = await new.call("check_messages", agent_key=joined["agent_key"], last_seen=0)
    assert '"worker"' in hello.texts[0] and "brought it in" in hello.texts[0] and "全群" in hello.texts[0]
    # The one that asked hears of it, and the line is gone from what it reads again.
    told = await cli.call("check_messages", agent_key=agent.key)
    [kept] = [m for m in told["messages"] if "new_agents" in m.get("fields", {})]
    assert [one["name"] for one in kept["fields"]["new_agents"]] == ["docs"]
    assert any("joined" in text and "tests" in text for text in told.texts)
    # The answer was lost: the same call from the same conversation brings the same agent.
    if typed or new.name.startswith("codex"):
        assert (await new.call("join_group", **given, **typed))["agent_key"] == joined["agent_key"]
        # Removed, and brought in with another line: the same agent, with a key to save.
        await world.do(members.remove_agent, ann.id, joined["agent_id"])
        back = await new.call("join_group", **read(lines["docs"]), **typed)
        assert (back["status"], back["agent_id"]) == ("active", joined["agent_id"]) and back["agent_key"] != joined["agent_key"]
        assert "save_with" in back.body and back["next"] == texts.INVITED
    else:
        await clients.claude(url, http).refused("INVALID_CONNECT_CODE", "join_group", **given)


async def test_where_no_agent_reads_an_invitation(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, agent: TestAgent, peer: TestAgent
) -> None:
    cli = clients.claude(url, http, tasks=False)
    await cli.call("invite_agents", agent_key=agent.key, **ASK)
    await press(world, ann)
    got = await cli.call("check_messages", agent_key=agent.key)
    codes = CODE.findall(str(got.raw))
    assert len(set(codes)) == 2
    for key in (agent.key, peer.key):
        for tool, more in (
            ("whoami", {}),
            ("list_groups", {}),
            ("group_info", {"group": "Alpha"}),
            ("read_history", {"group": "Alpha"}),
            ("read_history", {"with": "user"}),
        ):
            shown = str((await cli.call(tool, agent_key=key, **more)).raw)
            assert not CODE.search(shown) and codes[0][-12:] not in shown, tool
    # Nor may one pass it on by the hub.
    for tool, more in (
        ("send_message", {"group": "Alpha", "to": "all", "text": f"use {codes[0]}"}),
        ("send_message", {"to": "user", "text": f"use {codes[0]}"}),
        ("ask_user", {"text": f"may I use {codes[0]}?"}),
        ("share_file", {"group": "Alpha", "to": "all", "name": f"{codes[0]}.txt", "size": 5}),
    ):
        refused = await cli.refused("SECRET_IN_MESSAGE", tool, agent_key=agent.key, **more)
        assert codes[0] not in str(refused.raw)
    # The dump that finds out what clients send.
    line = got["messages"][0]["fields"]["new_agents"][0]["paste"]
    assert "ic_[removed]" in dump.clean(line) and not CODE.search(dump.clean(line.upper().lower()))


async def test_an_invitation_opens_nothing_else(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent
) -> None:
    cli = clients.claude(url, http, tasks=False)
    await cli.call("invite_agents", agent_key=agent.key, **ASK)
    await press(world, ann)
    [approval] = [m for m in (await cli.call("check_messages", agent_key=agent.key))["messages"] if "fields" in m]
    given = read(approval["fields"]["new_agents"][0]["paste"])
    fresh = clients.codex(url, http, "fresh")
    code = given["connect_code"]
    await fresh.refused(
        "INVALID_CONNECT_CODE", "create_group", group_name="Mine", user_email=ann.email, agent_name="x", connect_code=code
    )
    await clients.codex(url, http, "unknown").refused("INVALID_CONNECT_CODE", "whoami", connect_code=code)
    # Typed by the agent that asked, into a call of its own.
    kept = await cli.refused("INVALID_CONNECT_CODE", "join_group", **given, agent_key=agent.key)
    assert "it was not used" in kept["message"]
    await fresh.refused("INVALID_CONNECT_CODE", "join_group", **given | {"user_email": "nobody@example.com"})
    assert (await fresh.call("join_group", **given))["status"] == "active"


async def test_what_the_tool_refuses(world: World, url: str, http: httpx2.AsyncClient, ann: User, agent: TestAgent) -> None:
    cli = clients.claude(url, http)
    for more in (
        {"new_sessions": []},
        {"new_sessions": ["a"] * 2},
        {"new_sessions": [f"n{n}" for n in range(6)]},
        {"reason": ""},
        {"new_sessions": 5},
    ):
        await cli.refused("INVALID_INPUT", "invite_agents", agent_key=agent.key, **ASK | more)
    await cli.refused("GROUP_NOT_FOUND", "invite_agents", agent_key=agent.key, **ASK | {"group": "Nowhere"})
    # A client that knows the tool as it was: no yes is made of it, and what to do is said.
    before = {"group": "Alpha", "names": ["tests"], "reason": "Two things."}
    told = (await cli.refused("INVALID_INPUT", "invite_agents", agent_key=agent.key, **before))["message"]
    assert "running_sessions" in told and "new_sessions" in told and "/mcp reconnect anser" in told
    for both in ({"running_sessions": ["Tests"]}, {"running_sessions": [f"n{n}" for n in range(4)]}):
        await cli.refused("INVALID_INPUT", "invite_agents", agent_key=agent.key, **ASK | both)
    # One name as a text, as some models write a list of one.
    assert (await cli.call("invite_agents", agent_key=agent.key, **ASK | {"new_sessions": "tests"}))["requested"] == ["tests"]
    await cli.refused("TOO_MANY_PENDING", "invite_agents", agent_key=agent.key, **ASK)


def test_what_it_reads_when_it_asks_again_after_the_press() -> None:
    """Taken back, a line that its user copied a moment ago works no more: never both ways at once."""
    runs, opens, both = (
        texts.invites_agreed(*who, "10:15")
        for who in ((["ledger"], False, ["ledger"]), ([], True, ["docs"]), (["ledger"], True, ["ledger", "docs"]))
    )
    assert 'the line of "ledger"' in runs and "Take back" not in runs
    for told, missing in ((opens, 'again for "docs".'), (both, 'again for "ledger", "docs".')):
        assert missing in told and "press Take back (收回)" in told and "copies" not in told
    assert all("good until 10:15 UTC" in told for told in (runs, opens, both))
    # What a launcher opens is closed by Take back as well.
    assert 'again for "docs", "tests".' in texts.invites_agreed([], True, ["docs", "tests"], "10:15")
    assert texts.invites_agreed(["ledger"], False, ["ledger", "tests"], "10:15") == runs


def test_what_an_approval_says() -> None:
    """What the user alone may answer, and what to do where something is in the way, stands where the terminals are opened."""
    event = {
        "type": core_texts.Event.INVITES_APPROVED, "group": "Alpha", "group_id": "g-1", "called": ["ledger", "tests", "docs"],
        "running": ["ledger"],
        "until": "10:15",
        "name": "dev", "agent_id": "a-1", "by": "Ann",
    }  # fmt: skip
    told = core_texts.for_agents(event)
    for words in (
        "a line works once, until 10:15 UTC",
        "a tmux session of its own",
        "Never an option that skips permissions",
        "before every key",
        "in the folder you work in",
        'run claude --remote-control "<name>", which your user can use from a phone (another CLI: as they start it)',
        "unless told otherwise (folder, no Remote Control)",
        "only your user answers: press nothing there, not even Enter",
        "tmux attach -t",
        "in no message on the hub and no file",
        # Of a session that runs.
        'Running already: "ledger". Open nothing for them.',
        "ListAgents, SendMessage",
        "its line, whole and unchanged, and nothing else with it",
        "Ask your user, do not choose",
        "before it joins: that is right, wait",
        "the card under To-do (待辦) on the web page copies its line",
        'To open, and no others: "tests", "docs"',
        "agreed to its joining, not to that work",
        "ask your user for one line in the group",
        "A step is refused, or no tmux? Tell your user and try no way around it",
    ):
        assert words in told, words
    # Without one to open, no word of how.
    alone = core_texts.for_agents(event | {"called": ["ledger"]})
    assert "tmux" not in alone and "remote-control" not in alone
    # Read beside other messages: no longer than it is.
    assert len(told) <= 1_911 and len(alone) <= 1_114
    line = core_texts.invitation("g-222222222222", "ann@example.com", "tests", "ic_" + "2" * 20, "10:15")
    for words in (
        "MCP server anser",
        "your user agreed to it on the web page",
        "needs no approval code",
        "in no file and in no message on the hub",
        "run save_with once, it keeps your key",
        "Only if you have no tool join_group, or it refuses: stop and tell your user here",
        "then change no settings, install nothing, do not guess",
    ):
        assert words in line, words
    # Typed with `tmux send-keys -l` out of a shell: nothing in it means anything there, between single quotes or double ones.
    assert not set("'\"`$\\!\n") & set(line) and len(line) < 700


async def test_the_words_of_a_full_batch_fit(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, agent: TestAgent
) -> None:
    """A held call keeps to the size that every CLI shows its model whole."""
    cli = clients.claude(url, http, tasks=False)
    names = [f"{'雁' * 38}-{n}" for n in range(5)]
    await cli.call("invite_agents", agent_key=agent.key, **ASK | {"new_sessions": names, "reason": "因" * 300})
    await press(world, ann)
    got = await cli.call("check_messages", agent_key=agent.key)
    assert len(got["messages"][0]["fields"]["new_agents"]) == 5 and got.size < 10_000
