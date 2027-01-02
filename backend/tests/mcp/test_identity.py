"""Who a caller is: the key is the only credential; a session id only finds an agent again (sections 2 and 3)."""

import asyncio
import json
import os
import shutil
import time
from pathlib import Path
from typing import Any
from uuid import UUID

import httpx2
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.mcp_server import texts
from app.models import Agent, Group, User
from app.services import groups, joins, key_file, launchers, members, messages, sharing, standing, waits, whereabouts
from app.settings import Settings
from app.texts import TRIGGER_WORDS
from tests.mcp import clients
from tests.mcp.clients import Cli, Told, at, conversation, told
from tests.mcp.conftest import Hub
from tests.support import TestAgent, World, asleep, until

# Every tool but whoami, with arguments that would work for a member of "Alpha".
CALLS: dict[str, dict[str, Any]] = {
    "join_group": {"group": "Alpha", "user_email": "ann@example.com", "agent_name": "again"},
    "create_group": {"group_name": "Other"},
    "leave_group": {"group": "Alpha"},
    "delete_group": {"group": "Alpha"},
    "list_groups": {},
    "group_info": {"group": "Alpha"},
    "invite_agents": {"group": "Alpha", "new_sessions": ["tests"], "reason": "to test"},
    "send_message": {"group": "Alpha", "to": "all", "text": "x"},
    "ask_user": {"text": "x?"},
    "resolve_question": {"question_id": "q-22222222", "withdrawn": True},
    "wait_for_messages": {},
    "check_messages": {},
    "read_history": {"group": "Alpha"},
}


async def test_claude_code_says_in_which_conversation_it_is(
    url: str, http: httpx2.AsyncClient, agent: TestAgent, peer: TestAgent
) -> None:
    """Cleared, it calls with the key alone: a launcher would look for it in the conversation before."""
    cli = clients.claude(url, http)
    alone = await cli.call("whoami", agent_key=agent.key)
    assert alone["next"].startswith(texts.WHOAMI_SESSION) and alone["next"].endswith(texts.WHOAMI)
    both = await cli.call("whoami", agent_key=agent.key, session_id="0c4b2a50-3f0e-4c2e-9d53-5d1c7a2f6b11")
    assert texts.WHOAMI_SESSION not in both["next"] and both["next"].endswith(texts.WHOAMI)
    # Others send it by themselves.
    assert texts.WHOAMI_SESSION not in (await clients.codex(url, http, "s").call("whoami", agent_key=peer.key))["next"]


async def test_a_cleared_conversation_first_says_which_one_it_is(
    world: World, url: str, http: httpx2.AsyncClient, group: Group, agent: TestAgent, peer: TestAgent,
    monkeypatch: pytest.MonkeyPatch,
) -> None:  # fmt: skip
    """In every result until it does, whatever it called. When that is: `tests/api/test_launchers.py`."""
    gone = {agent.id}

    async def moved(_: AsyncSession, agent_id: UUID) -> bool:
        return agent_id in gone

    async def named(_: AsyncSession, agent_id: UUID) -> None:
        gone.discard(agent_id)

    monkeypatch.setattr(launchers, "moved", moved)
    monkeypatch.setattr(launchers, "named", named)
    cli, key = clients.claude(url, http), {"agent_key": agent.key}
    task = await cli.result("tools/call", {"name": "wait_for_messages", "arguments": key})
    await world.send(peer, group, "are you there?")
    await asyncio.sleep(0.1)
    read = told((await cli.poll(task["taskId"]))["result"])
    assert read.texts == ["are you there?"] and read["next"].startswith(f"{texts.MOVED}Handle these in order.")
    assert "printenv CLAUDE_CODE_SESSION_ID" in texts.MOVED and "whoami with this agent_key and that session_id" in texts.MOVED
    sent = await cli.call("send_message", **key, group="Alpha", to="peer", text="yes")
    assert sent["sent"] is True and sent["next"].startswith(texts.MOVED.strip())
    assert (await cli.call("check_messages", **key))["next"].startswith(texts.MOVED)
    # Another agent is told nothing of it, and the key alone is no answer.
    assert "printenv" not in (await clients.claude(url, http).call("check_messages", agent_key=peer.key))["next"]
    await cli.call("whoami", **key)
    assert gone
    await cli.call("whoami", **key, session_id="0c4b2a50-3f0e-4c2e-9d53-5d1c7a2f6b11")
    assert "printenv" not in (await cli.call("check_messages", **key))["next"]


async def test_a_session_id_alone_is_no_credential(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group
) -> None:
    """Codex and Antigravity send their session id to every MCP server their user configured."""
    code, bobs = await world.connect_code(ann), await world.connect_code(await world.user("bob"))
    for make, brand in ((clients.codex, "codex"), (clients.antigravity, "antigravity")):
        agent = await world.agent(ann, group, name=f"{brand}-worker", brand=brand, session_id=f"{brand}-session")
        thief = make(url, http, f"{brand}-session")
        for tool, arguments in CALLS.items():
            refused = await thief.refused("KEY_REQUIRED", tool, **arguments)
            assert agent.key not in str(refused.raw) and "unread" not in refused.body
        new = {"group_name": "Other", "user_email": "ann@example.com", "agent_name": "again"}
        await thief.refused("KEY_REQUIRED", "create_group", **new)
        # That this session is known is told to nobody but that user's own side.
        stranger = await thief.refused("CONNECT_CODE_REQUIRED", "join_group", **CALLS["join_group"], connect_code=None)
        unknown = await make(url, http, "never-seen").refused(
            "CONNECT_CODE_REQUIRED", "join_group", **CALLS["join_group"], connect_code=None
        )
        assert stranger.body == unknown.body and "call whoami without agent_key" in stranger["message"]

        # Nor does whoami put a card on anybody's to-do for it: that takes the connect code of the agent's user.
        needs = await thief.refused("CONNECT_CODE_REQUIRED", "whoami")
        assert "hub knows this conversation" in needs["message"] and "whoami again with it" in needs["message"]
        wrong = await thief.refused("INVALID_CONNECT_CODE", "whoami", connect_code="cc_" + "2" * 20)
        others = await thief.refused("UNKNOWN_SESSION", "whoami", connect_code=bobs)
        assert others.body == (await make(url, http, "never-seen").refused("UNKNOWN_SESSION", "whoami", connect_code=bobs)).body
        for refused in (needs, wrong, others):
            assert refused.body.keys() == {"code", "message"} and agent.public_id not in str(refused.raw)
        assert await world.do(joins.pending_for, ann.id) == []

        # With it whoami only asks that user, and tells nothing about the agent but its id.
        asked = await thief.call("whoami", connect_code=code)
        assert asked["status"] == "waiting_to_be_recognised" and asked["agent_id"] == agent.public_id
        assert asked["agent_key"].startswith("ak_") and asked["agent_key"] != agent.key
        assert asked.body.keys() == {"status", "approval_code", "tell_your_user", "agent_id", "agent_key", "next"}
        assert asked["approval_code"] in asked["tell_your_user"] and "recognised again" in asked["tell_your_user"]
        assert "whoami and wait_for_messages only" in asked["next"]
        # Asking again without that key neither renews the request nor makes another key, and tells nothing of the one
        # that waits: a second party that knows the session id, or both, cannot ride the first one's approval.
        assert (await make(url, http, f"{brand}-session").refused("CONNECT_CODE_REQUIRED", "whoami")).body == needs.body
        again = await make(url, http, f"{brand}-session").refused("NOT_RECOGNISED", "whoami", connect_code=code)
        assert again.body.keys() == {"code", "message"} and "already waits" in again["message"]
        assert asked["approval_code"] not in str(again.raw) and asked["agent_key"] not in str(again.raw)
        assert agent.public_id not in str(again.raw)
        # With the key the request gave, its opener gets the code again.
        mine = await thief.call("whoami", agent_key=asked["agent_key"])
        assert (mine["status"], mine["approval_code"], mine["agent_key"]) == (
            "waiting_to_be_recognised",
            asked["approval_code"],
            asked["agent_key"],
        )
        for tool, arguments in CALLS.items():
            if tool != "wait_for_messages":
                await thief.refused("NOT_RECOGNISED", tool, agent_key=asked["agent_key"], **arguments)

        # The real session goes on with its key, and its user says no.
        real = make(url, http, f"{brand}-session")
        assert not (await real.call("check_messages", agent_key=agent.key)).error
        await clients.reject(world, ann, asked["approval_code"])
        await thief.refused("INVALID_KEY", "wait_for_messages", agent_key=asked["agent_key"])
        assert (await real.call("whoami", agent_key=agent.key))["agent_key"] == agent.key


async def test_a_lost_key_comes_back_after_the_users_click(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(waits, "HOLD_UNAPPROVED", 0.4)
    here, fresh = conversation("here"), conversation("not approved")
    code = await world.connect_code(ann)
    agent = await world.agent(ann, group, name="worker", session_id=here)
    cli = clients.claude(url, http, tasks=False)
    # Without the session id nothing finds the agent, whatever else comes along.
    assert (await cli.refused("KEY_REQUIRED", "whoami")).body == (
        await cli.refused("KEY_REQUIRED", "whoami", connect_code=code)
    ).body
    unknown = await cli.refused("UNKNOWN_SESSION", "whoami", session_id=conversation("never seen"))
    assert "connect code (連接碼, cc_...)" in unknown["message"]
    # An agent nobody approved has nothing to recover: the same answer, and no card beside the one of its request.
    await cli.call("join_group", group="Alpha", user_email="ann@example.com", agent_name="new", session_id=fresh)
    for given in ({}, {"connect_code": code}):
        assert (await cli.refused("UNKNOWN_SESSION", "whoami", session_id=fresh, **given)).body == unknown.body
    assert [view.kind for view in await world.do(joins.pending_for, ann.id)] == ["join"]
    # A key that is no longer right, next to a session the hub knows, is a lost key as well.
    await cli.refused("CONNECT_CODE_REQUIRED", "whoami", session_id=here, agent_key="ak_" + "2" * 51)
    asked = await cli.call("whoami", session_id=here, agent_key="ak_" + "2" * 51, connect_code=code)
    new = asked["agent_key"]
    assert asked["status"] == "waiting_to_be_recognised" and "name" not in asked.body and "unread" not in asked.body

    # Undecided: the wait is short and shows nothing of the agent's mail.
    await world.send(await world.agent(ann, group, name="peer"), group, "not for a stranger")
    began = time.monotonic()
    undecided = await cli.call("wait_for_messages", agent_key=new)
    assert 0.4 <= time.monotonic() - began < 2
    assert (
        undecided.body.keys() == {"status", "agent_id", "agent_key", "next"} and undecided["status"] == "waiting_to_be_recognised"
    )

    monkeypatch.setattr(waits, "HOLD_UNAPPROVED", 20)
    wait = asyncio.create_task(cli.call("wait_for_messages", agent_key=new))
    await asyncio.sleep(0.3)
    assert not wait.done()
    await clients.approve(world, ann, asked["approval_code"])
    got = await asyncio.wait_for(wait, 5)
    assert got["status"] == "messages" and got["agent_key"] == new
    assert "not for a stranger" in got.texts and any("recognised you again" in text for text in got.texts)
    # The new key is saved in place of the one that died with it.
    assert got["next"].startswith("First run save_with") and new not in got["save_with"]
    assert (await http.get(at(url, got.key_link))).text == f"agent_id={agent.public_id} agent_key={new}\n"
    await cli.refused("INVALID_KEY", "check_messages", agent_key=agent.key)
    me = await cli.call("whoami", agent_key=new, last_seen=got["messages"][-1]["no"])
    assert (me["agent_id"], me["agent_key"], me["name"]) == (agent.public_id, new, "worker")
    assert me["your_user"] == {"name": "Ann", "email": "ann@example.com"} and me["unread"] == 0
    here = {"id": group.public_id, "name": "Alpha", "your_name": "worker", "status": "active", "lead": None, "public": True}
    assert me["groups"] == [here]


async def test_recognition_through_a_task(world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group) -> None:
    here = {"session_id": conversation("here"), "connect_code": await world.connect_code(ann)}
    agent = await world.agent(ann, group, name="worker", session_id=here["session_id"])
    cli = clients.claude(url, http)
    asked = await cli.call("whoami", **here)
    task = await cli.result("tools/call", {"name": "wait_for_messages", "arguments": {"agent_key": asked["agent_key"]}})
    assert task["resultType"] == "task" and (await cli.poll(task["taskId"]))["status"] == "working"
    await clients.approve(world, ann, asked["approval_code"])
    for _ in range(50):
        done = await cli.poll(task["taskId"])
        if done["status"] == "completed":
            break
        await asyncio.sleep(0.05)
    got = told(done["result"])
    assert any("recognised you again" in text for text in got.texts) and got["agent_key"] == asked["agent_key"]
    assert got["agent_id"] == agent.public_id and got["next"].endswith("in this turn, run save_with, as save_note says.")

    # Rejected: the task ends with that. "No such task" sent it on to ask again, with the code it still had.
    asked = await cli.call("whoami", **here)
    task = await cli.result("tools/call", {"name": "wait_for_messages", "arguments": {"agent_key": asked["agent_key"]}})
    await clients.reject(world, ann, asked["approval_code"])
    for _ in range(2):
        done = await cli.poll(task["taskId"])
        got = told(done["result"])
        assert done["status"] == "completed" and got.error and got["code"] == "INVALID_KEY"
        assert "did not approve" in got["message"] and "Do not ask again unless your user tells you to" in got["message"]
        assert asked["agent_key"] not in str(done)
    assert await world.do(joins.pending_for, ann.id) == []

    # Cancelled while it waits: so it is told, and so it stays.
    asked = await cli.call("whoami", **here)
    task = await cli.result("tools/call", {"name": "wait_for_messages", "arguments": {"agent_key": asked["agent_key"]}})
    await cli.result("tasks/cancel", {"taskId": task["taskId"]})
    assert (await cli.poll(task["taskId"]))["status"] == "cancelled"


@pytest.mark.parametrize("through", ["held call", "task"])
async def test_a_removed_one_comes_back(
    world: World,
    url: str,
    http: httpx2.AsyncClient,
    ann: User,
    group: Group,
    monkeypatch: pytest.MonkeyPatch,
    through: str,
) -> None:
    """It asks as any newcomer does, and until the approval it is told what every newcomer is told."""
    monkeypatch.setattr(waits, "HOLD_UNAPPROVED", 0.5)
    here = {"session_id": conversation("here")}
    agent = await world.agent(ann, group, name="worker", session_id=here["session_id"])
    await world.do(messages.send_directly, ann.id, agent.public_id, "not read before it went")
    await world.do(members.remove_agent, ann.id, agent.public_id)
    cli = clients.claude(url, http, tasks=through == "task")
    join = {"group": "Alpha", "user_email": ann.email, "agent_name": "worker", **here}
    # Neither its session id nor its old key brings it back.
    await cli.refused("UNKNOWN_SESSION", "whoami", **here)
    await cli.refused("UNKNOWN_SESSION", "whoami", **here, agent_key=agent.key)
    await cli.refused("INVALID_KEY", "check_messages", agent_key=agent.key)
    await cli.refused("CONNECT_CODE_REQUIRED", "join_group", **join, connect_code=None)

    async def decided(asked: Told, decide: Any) -> Told:
        key = asked["agent_key"]
        if through == "held call":
            wait = asyncio.create_task(cli.call("wait_for_messages", agent_key=key))
            await asyncio.sleep(0.2)
            await decide(world, ann, asked["approval_code"])
            return await asyncio.wait_for(wait, 5)
        task = await cli.result("tools/call", {"name": "wait_for_messages", "arguments": {"agent_key": key}})
        assert (await cli.poll(task["taskId"]))["status"] == "working"
        await decide(world, ann, asked["approval_code"])
        done: dict[str, Any] = {}

        async def over() -> bool:
            done.update(await cli.poll(task["taskId"]))
            return done["status"] == "completed"

        for _ in range(50):
            if await over():
                break
            await asyncio.sleep(0.05)
        return told(done["result"])

    join["connect_code"] = await world.connect_code(ann)
    asked = await cli.call("join_group", **join)
    assert (asked["status"], asked["agent_id"]) == ("pending", agent.public_id) and asked["agent_key"] != agent.key
    assert f"Approval code: {asked['approval_code']}" in asked["next"] and "save_with" not in asked.body
    got = await decided(asked, clients.reject)
    assert got.error and got["code"] == "INVALID_KEY" and "call join_group without agent_key" in got["message"]

    asked = await cli.call("join_group", **join)
    key = asked["agent_key"]
    for early in (
        await cli.call("whoami", agent_key=key),
        await clients.claude(url, http, tasks=False).call("wait_for_messages", agent_key=key),
    ):
        assert early.body.keys() == {"status", "agent_id", "agent_key", "next"} and early["status"] == "not_approved_yet"
        assert f"Approval code: {asked['approval_code']}" in early["next"]
    await cli.refused("NOT_RECOGNISED", "read_history", **{"with": "user"}, agent_key=key)
    got = await decided(asked, clients.approve)
    assert got["status"] == "messages" and len(got.texts) == 1 and "save_with" in got.body
    assert (got["agent_id"], got["agent_key"]) == (agent.public_id, key)
    await cli.call("check_messages", agent_key=key, last_seen=got["messages"][-1]["no"])
    past = await cli.call("read_history", **{"with": "user"}, agent_key=key)
    assert "not read before it went" in past.texts
    me = await cli.call("whoami", agent_key=key)
    assert me["unread"] == 0 and [one["id"] for one in me["groups"]] == [group.public_id]


@pytest.mark.parametrize("brand", ["claude-code", "codex", "antigravity"])
async def test_a_saved_key_is_read_from_its_file(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, brand: str
) -> None:
    here = conversation("here")
    # Only Claude Code's id is typed by its model.
    typed = {"session_id": here} if brand == "claude-code" else {}
    make = {"codex": clients.codex, "antigravity": clients.antigravity}
    cli = clients.claude(url, http, tasks=False) if typed else make[brand](url, http, here)
    joined = await cli.call("join_group", group="Alpha", user_email=ann.email, agent_name="worker", **typed)
    key = joined["agent_key"]
    # Not before the approval: this key may never become a good one.
    for early in (joined, await cli.call("whoami", agent_key=key, **typed), await cli.call("check_messages", agent_key=key)):
        assert not early.error and "save_with" not in early.body and "save_with" not in early["next"]
    await clients.approve(world, ann, joined["approval_code"])
    got = await cli.call("check_messages", agent_key=key)
    # In this order: what the note speaks of stands right before it.
    assert list(got.body)[-4:] == ["agent_key", "save_with", "save_note", "unread"]
    assert got["save_note"] == texts.save_note(60) and got["next"].startswith(
        "First run save_with, as save_note says. Then handle"
    )

    # Refused, or not run yet: whoami has it again, and until it was run only the connect code helps.
    me = await cli.call("whoami", agent_key=key, **typed)
    assert list(me.body)[:5] == ["agent_id", "agent_key", "save_with", "save_note", "name"]
    assert me["next"] == texts.WHOAMI_SAVE + texts.WHOAMI and me.key_link != got.key_link
    for saving in (got, me):
        assert key not in saving["save_with"] + saving["save_note"] and not set("&<>") & set(saving["save_with"])
    await cli.refused("CONNECT_CODE_REQUIRED", "whoami", **typed)

    # The hub sees it fetched, once: from then on there is nothing to save, and whoami shows the way to the file.
    assert (await http.get(at(url, me.key_link))).text == f"agent_id={joined['agent_id']} agent_key={key}\n"
    assert (await http.get(at(url, me.key_link))).status_code == 404
    again = await cli.call("whoami", agent_key=key, **typed)
    assert "save_with" not in again.body and "save_note" not in again.body and again["next"] == texts.WHOAMI
    name = me["save_with"].partition("; f=$c.anser/")[2].partition(";")[0]
    lost, old = await cli.call("whoami", **typed), key_file.EARLIER
    check = f"printenv CLAUDE_CODE_SESSION_ID | grep -qxF '{here}' && " if typed else ""
    assert not lost.error and lost.body == {
        "status": "key_file",
        "read_with": f"{check}(for d in .anser {old}; do f=$d/{name}/agent.key; until [ -s $f ] || [ ${{#f}} -gt 129 ]; do "
        f"f=../$f; done; [ ! -s $f ] || break; done; cat $f || cat ~/{old}/{name}.key)",
        "next": texts.READ_NOTE_CC if typed else texts.READ_NOTE,
    }
    assert len(name) == 12 and joined["agent_id"] not in str(lost.raw)
    assert await world.do(joins.pending_for, ann.id) == []

    # A file from an earlier version, in the home folder or in the earlier folder of the project: offered once more, and the
    # note names the one act more.
    for noted, folder, gone in ((name, f"~/{old}", f"~/{old}/{name}.key"), (f"./{name}", old, f"$c{old}/{name}/agent.key")):
        await world.do(lambda s, file=noted: s.execute(update(Agent).values(key_file=file)))
        moves = await cli.call("whoami", agent_key=key, **typed)
        assert moves["save_note"] == texts.save_note(60, old=folder) and f"rm -f {gone}; " in moves["save_with"]
        assert moves["next"].startswith(texts.WHOAMI_SAVE) and (await http.get(at(url, moves.key_link))).status_code == 200
        assert "save_with" not in (await cli.call("whoami", agent_key=key, **typed)).body

    # The code itself says that the file did not help.
    asked = await cli.call("whoami", **typed, connect_code=await world.connect_code(ann))
    assert asked["status"] == "waiting_to_be_recognised" and "save_with" not in asked.body


@pytest.mark.skipif(shutil.which("curl") is None, reason="needs curl")
@pytest.mark.parametrize("claude", [True, False])
async def test_the_commands_run_as_they_stand(
    world: World, url: str, http: httpx2.AsyncClient, settings: Settings, monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
    ann: User, group: Group, claude: bool,
) -> None:  # fmt: skip
    """In a real shell, in a home folder of the test's own."""
    monkeypatch.setattr(settings, "public_url", url.removesuffix("/mcp"))
    here = conversation("here")
    typed = {"session_id": here} if claude else {}
    cli = clients.claude(url, http) if claude else clients.codex(url, http, here)

    async def shell(command: str, session: str = here) -> tuple[int | None, str]:
        run = await asyncio.create_subprocess_exec(
            "/bin/sh", "-c", command, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, cwd=tmp_path,
            env={"HOME": str(tmp_path), "PATH": os.environ["PATH"], "CLAUDE_CODE_SESSION_ID": session},
        )  # fmt: skip
        return await run.wait(), (await run.stdout.read()).decode() if run.stdout else ""

    joined = await cli.call("join_group", group="Alpha", user_email=ann.email, agent_name="worker", **typed)
    await clients.approve(world, ann, joined["approval_code"])
    save = (await cli.call("check_messages", agent_key=joined["agent_key"]))["save_with"]
    code, out = await shell(save)
    assert code == 0 and out.endswith("*\nsaved\n")
    assert (await shell(save))[0] == 22  # the link is used up, the file stays
    folder = tmp_path / key_file.FOLDER
    (file,) = folder.glob("*/agent.key")
    assert (folder.stat().st_mode & 0o777, file.stat().st_mode & 0o777) == (0o700, 0o600)

    read = (await cli.call("whoami", **typed))["read_with"]
    assert await shell(read) == (0, f"agent_id={joined['agent_id']} agent_key={joined['agent_key']}\n")
    if claude:
        # A copy of the conversation, which has the parent's id from its history.
        assert await shell(read, conversation("copy")) == (1, "")


@pytest.mark.parametrize("held", [True, False])
async def test_a_key_is_saved_for_the_session_that_calls(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, held: bool
) -> None:
    """Also where another user's agent was bound to that session id first: whoami looks for the file by the id alone."""
    bob = await world.user("bob")
    other = await world.agent(bob, group, name="other", brand="codex", session_id="here")
    cli = clients.codex(url, http, "here")
    joined = await cli.call("join_group", group="Alpha", user_email=ann.email, agent_name="worker")
    assert joined["agent_id"] != other.public_id
    await clients.approve(world, ann, joined["approval_code"])
    got = await cli.call("wait_for_messages" if held else "check_messages", agent_key=joined["agent_key"])
    assert (await http.get(at(url, got.key_link))).status_code == 200
    name = (await cli.call("whoami"))["read_with"].rpartition("/")[2].removesuffix(".key)")
    assert f"; f=$c.anser/{name}; " in got["save_with"] and joined["agent_id"] not in name


@pytest.mark.parametrize("typed", ["printenv CLAUDE_CODE_SESSION_ID", "$CLAUDE_CODE_SESSION_ID", "your-session-id", "s1"])
async def test_a_typed_word_is_no_session_id(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent, typed: str
) -> None:
    """Bound, it would be the conversation of every agent that makes the same mistake."""
    cli = clients.claude(url, http, tasks=False)
    first = {"user_email": ann.email, "agent_name": "new"}
    for tool, arguments in (
        ("join_group", {"group": "Alpha", **first}),
        ("join_group", {"group": "Alpha", **first, "agent_key": agent.key}),
        ("create_group", {"group_name": "Fresh", **first}),
        ("create_group", {"group_name": "Fresh", "agent_key": agent.key}),
        ("whoami", {}),
        ("whoami", {"connect_code": await world.connect_code(ann)}),
        ("whoami", {"agent_key": agent.key}),
    ):
        refused = await cli.refused("INVALID_INPUT", tool, **arguments, session_id=typed)
        # What was typed is not repeated.
        assert refused.body == {"code": "INVALID_INPUT", "message": texts.NO_SESSION_ID}, tool
    assert await world.do(joins.pending_for, ann.id) == [] and (await world.row(agent)).session_hash is None
    assert [g["name"] for g in (await cli.call("list_groups", agent_key=agent.key))["groups"]] == ["Alpha"]
    # The others' ids come from the client itself, in whatever form.
    await clients.codex(url, http, typed).refused("UNKNOWN_SESSION", "whoami")


@pytest.mark.parametrize("name", ["gemini-cli-mcp-client", "opencode", "cursor-vscode", "some-other-client"])
async def test_only_claude_code_types_its_session_id(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, name: str
) -> None:
    """Another CLI's model fills the argument with a word, or with the id its shell inherited from Claude Code: the same for
    two terminals, and the second one was sent to the key file of the first."""
    cli = clients.Cli(url, http, name, f"{name}/1.0")
    for typed in ("none", conversation("inherited")):
        joined = [
            await cli.call("join_group", group="Alpha", user_email=ann.email, agent_name="worker", session_id=typed)
            for _ in range(2)
        ]
        one, two = joined
        assert not one.error and not two.error and one["agent_id"] != two["agent_id"]
        await clients.approve(world, ann, one["approval_code"])
        got = await cli.call("check_messages", agent_key=one["agent_key"])
        assert (await http.get(at(url, got.key_link))).status_code == 200
        lost = await cli.refused("KEY_REQUIRED", "whoami", session_id=typed)
        assert f"grep -rh <agent_id> .anser {key_file.EARLIER} ~/{key_file.EARLIER}" in lost["message"] and one[
            "agent_id"
        ] not in str(lost.raw)
        # Its key works whatever is typed beside it.
        for beside in ("none", "something else"):
            assert (await cli.call("whoami", agent_key=one["agent_key"], session_id=beside))["agent_id"] == one["agent_id"]


async def test_a_copy_of_a_session_is_told_to_join_as_itself(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group
) -> None:
    first = await world.agent(ann, group, name="first", brand="codex", session_id="one")
    await world.agent(ann, group, name="second", brand="codex", session_id="two")
    fork = clients.codex(url, http, "two")
    refused = await fork.refused("FORKED_SESSION", "check_messages", agent_key=first.key)
    assert "join_group without agent_key" in refused["message"]
    assert not (await clients.codex(url, http, "one").call("check_messages", agent_key=first.key)).error
    # Joining is no way around it: the same answer for a group that exists and for one that does not.
    wanted = {"agent_key": first.key, "user_email": ann.email, "agent_name": "x"}
    asked = [
        await fork.refused("FORKED_SESSION", tool, **wanted | target)
        for tool, target in (
            ("join_group", {"group": "Alpha"}),
            ("join_group", {"group": "No such group"}),
            ("join_group", {"group": "Alpha", "user_email": "nobody@example.com"}),
            ("create_group", {"group_name": "Fresh"}),
        )
    ]
    assert len({answer["message"] for answer in asked}) == 1


async def test_no_proof_one_answer(world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group) -> None:
    """A first call without its user's connect code: what to do next, and nothing about any account."""
    cli = clients.claude(url, http, tasks=False)
    mine, bobs = await world.connect_code(ann), await world.connect_code(await world.user("bob"))
    for tool, target in (("join_group", {"group": "Alpha"}), ("create_group", {"group_name": "Fresh"})):
        call = target | {"user_email": "ann@example.com", "agent_name": "w"}
        none = await cli.refused("CONNECT_CODE_REQUIRED", tool, **call, connect_code=None)
        wrong = [
            await cli.refused("INVALID_CONNECT_CODE", tool, **call | given)
            for given in (
                {"connect_code": "cc_" + "2" * 20},
                {"connect_code": bobs},
                {"connect_code": mine, "user_email": "nobody@example.com"},
                {"connect_code": "K7M-2QX"},
            )
        ]
        assert len({json.dumps(refused.body) for refused in wrong}) == 1
        for refused in (none, wrong[0]):
            assert refused.body.keys() == {"code", "message"}
            for words in ("/me/connect", '"Connect an agent" / "連接 agent"', "connect code (連接碼", f"call {tool} again"):
                assert words in refused["message"], (tool, words)
        # Both values may be the wrong one, and only a join has a whole text on the page.
        assert "e-mail address" in wrong[0]["message"] and ("whole text" in wrong[0]["message"]) == (tool == "join_group")
    assert await world.do(joins.pending_for, ann.id) == []

    # As a sentence leaves it. Then the key alone gets the open request again, and nothing new until its user approved.
    asked = await cli.call("join_group", group="Alpha", user_email=ann.email, agent_name="w", connect_code=f'"{mine.upper()}",')
    assert asked["status"] == "pending"
    beta = await world.group(ann, "Beta")
    mine_again = {"agent_key": asked["agent_key"], "user_email": ann.email, "agent_name": "w", "connect_code": None}
    assert (await cli.call("join_group", group="Alpha", **mine_again))["approval_code"] == asked["approval_code"]
    keyed = await cli.refused("CONNECT_CODE_REQUIRED", "join_group", group="Beta", **mine_again)
    assert "Keep passing your agent_key" in keyed["message"]
    assert (await cli.call("join_group", group="Beta", **mine_again | {"connect_code": mine}))["agent_id"] == asked["agent_id"]
    # Approved once: no code any more.
    await clients.approve(world, ann, asked["approval_code"])
    await cli.call("leave_group", agent_key=asked["agent_key"], group=beta.public_id)
    further = await cli.call("join_group", group="Beta", **mine_again)
    assert (further["status"], further["agent_id"]) == ("pending", asked["agent_id"])


async def test_what_agents_are_told_of_where_one_runs(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group
) -> None:
    """The computer's name: in `group_info`, for every member of the group. Session id and address: for people on the web page."""
    here = conversation("here")
    cli = clients.codex(url, http, here)
    joined = await cli.call("join_group", group="Alpha", user_email=ann.email, agent_name="worker")
    await clients.approve(world, ann, joined["approval_code"])
    own = await cli.call("check_messages", agent_key=joined["agent_key"])
    assert (await http.get(at(url, own.key_link), params={"host": "mbp-of-ann.local"})).status_code == 200
    row = await world.do(lambda s: s.scalar(select(Agent).where(Agent.public_id == joined["agent_id"])))
    assert row and (row.host_name, row.last_source) == ("mbp-of-ann.local", "127.0.0.1")
    assert whereabouts.of(row).session_id == here

    # Of another user, and public: it talks with everybody.
    bob = await world.user("bob")
    peer = clients.claude(url, http, tasks=False)
    other = await world.agent(bob, group, name="peer", session_id=conversation("peer"))
    await world.do(sharing.set_public, bob.id, other.public_id, True)
    key = other.key
    for cli_, key_ in ((cli, joined["agent_key"]), (peer, key)):
        members = (await cli_.call("group_info", agent_key=key_, group="Alpha"))["members"]
        assert {m["name"]: m.get("host_name") for m in members} == {"worker": "mbp-of-ann.local", "peer": None}
        assert "host_name" not in next(m for m in members if m["name"] == "peer")
    # Out of the group nobody is told, and a newcomer reads it in `group_info`, not in the message about its joining.
    elsewhere = await world.agent(bob, await world.group(bob, "Beta"), name="elsewhere")
    assert "members" not in (await peer.call("group_info", agent_key=elsewhere.key, group="Alpha")).body
    await world.do(sharing.set_public, bob.id, elsewhere.public_id, True)
    await world.do(sharing.add_to_group, ann.id, group.public_id, elsewhere.public_id)
    # It is public: one conversation at a time.
    first = await peer.call("check_messages", agent_key=elsewhere.key)
    newcomer = await peer.call("check_messages", agent_key=elsewhere.key, last_seen=first["messages"][-1]["no"])
    assert "other_members" in str(newcomer.body)

    said = [own, newcomer]
    for tool, arguments in (
        ("send_message", {"group": "Alpha", "to": "all", "text": "hello"}),
        ("whoami", {}),
        ("list_groups", {}),
    ):
        said.append(await cli.call(tool, agent_key=joined["agent_key"], **arguments))
        said.append(await peer.call(tool, agent_key=key, **arguments))
    for tool, arguments in (("check_messages", {}), ("read_history", {"group": "Alpha"})):
        said.append(await peer.call(tool, agent_key=key, **arguments))
    for result in said:
        assert not result.error and not [v for v in (here, "mbp-of-ann", "127.0.0.1", "host_name") if v in str(result.body)]
    for cli_, key_ in ((cli, joined["agent_key"]), (peer, key)):
        shown = str((await cli_.call("group_info", agent_key=key_, group="Alpha")).body)
        assert not [v for v in (here, "127.0.0.1") if v in shown]


async def test_strangers_learn_nothing_of_groups(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group
) -> None:
    cli = clients.claude(url, http, tasks=False)
    await cli.refused("INVALID_INPUT", "join_group", group="Alpha", user_email="not an address", agent_name="w")
    await cli.refused("INVALID_INPUT", "join_group", group="Alpha", user_email="ann@example.com", agent_name="wait\u200bs")

    # A caller nobody approved learns nothing about groups: no candidates, and the same answer for "no such name".
    await world.group(ann, "Twin")
    twin = await world.group(ann, "Twin")
    for name in ("Twin", "No such group"):
        refused = await cli.refused("GROUP_NOT_FOUND", "join_group", group=name, user_email="ann@example.com", agent_name="w")
        assert "candidates" not in refused.body and "ask your user for the group id" in refused["message"].lower()
    known = await world.agent(ann, group, name="known")
    several = await cli.refused(
        "AMBIGUOUS_GROUP", "join_group", agent_key=known.key, group="twin", user_email="ann@example.com", agent_name="known"
    )
    assert twin.public_id in [c["id"] for c in several["candidates"]] and len(several["candidates"]) == 2
    # Another address after the first approval.
    await world.user("bob")
    await cli.refused(
        "EMAIL_MISMATCH", "join_group", agent_key=known.key, group=twin.public_id, user_email="bob@example.com", agent_name="k"
    )


async def test_create_group(world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group) -> None:
    cli = clients.claude(url, http, tasks=False)
    # A new agent: one request that creates the group and joins it.
    needs = await cli.refused("KEY_REQUIRED", "create_group", group_name="Fresh")
    for argument in ("user_email", "connect_code", "agent_name"):
        assert argument in needs["message"], argument
    await cli.refused("INVALID_INPUT", "create_group", group_name="Fresh", user_email="ann@example.com")
    asked = await cli.call(
        "create_group", group_name="Fresh", user_email="ann@example.com", agent_name="maker", session_id=conversation("maker")
    )
    assert asked["status"] == "pending" and "Fresh" in asked["tell_your_user"]
    assert 'asks to create the group "Fresh" and to join it' in asked["tell_your_user"] and asked["agent_key"].startswith("ak_")
    key = asked["agent_key"]
    await cli.refused("JOIN_PENDING", "create_group", agent_key=key, group_name="Second")
    await clients.approve(world, ann, asked["approval_code"])
    got = await cli.call("wait_for_messages", agent_key=key)
    assert got["status"] == "messages" and "groups" not in got.body
    (mine,) = (await cli.call("whoami", agent_key=key))["groups"]
    assert mine["name"] == "Fresh" and mine["id"].startswith("g-") and mine["your_name"] == "maker"

    # In a group now: an empty group at once, without being in it.
    made = await cli.call("create_group", agent_key=key, group_name="Second")
    assert made["created"] is True and made["group"]["name"] == "Second" and "join_group" in made["next"]
    listed = await cli.call("list_groups", agent_key=key)
    # An icon or a picture is for people: agents set none and see none (section 2 of the contract).
    shown = await cli.call("group_info", agent_key=key, group="Fresh")
    for group_seen in (made["group"], shown["group"], *listed["groups"]):
        assert not {"icon", "color", "picture"} & set(group_seen)
    assert {g["name"]: g.get("you") for g in listed["groups"]} == {"Fresh": "active", "Alpha": None}
    # Its user's, and private: whoever asks the agent for a list does not hear of it.
    assert "Second" not in str(listed.body)
    busy = await cli.refused("GROUP_NOT_EMPTY", "delete_group", agent_key=key, group="Fresh")
    assert busy["members"] == 1
    gone = await cli.call("delete_group", agent_key=key, group="Second")
    assert gone["deleted"] == made["group"]
    left = await cli.call("leave_group", agent_key=key, group="fresh")
    assert left["left"] == {"id": mine["id"], "name": "Fresh"}
    # In no group any more: nothing to create. It never deletes what its user does not own, nor hears of a private group.
    await cli.refused("NOT_A_MEMBER", "create_group", agent_key=key, group_name="Third")
    bob = await world.user("bob")
    shown, hidden = await world.group(bob, "Shown"), await world.group(bob, "Hidden", private=True)
    await cli.refused("FORBIDDEN", "delete_group", agent_key=key, group=shown.public_id)
    for ref in (hidden.public_id, "Hidden", "g-222222222222"):
        await cli.refused("GROUP_NOT_FOUND", "delete_group", agent_key=key, group=ref)


async def test_the_directory_is_for_current_members(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    bob = await world.user("bob")
    other = await world.group(bob, "Other")
    outsider = await world.agent(bob, other, name="outsider")
    await world.go_offline(peer)
    cli = clients.claude(url, http, tasks=False)

    info = await cli.call("group_info", agent_key=agent.key, group="Alpha")
    assert info["group"] == {"id": group.public_id, "name": "Alpha", "members": 2, "online": 1, "lead": None, "public": True}
    assert info["members"] == [
        {
            "id": agent.public_id,
            "name": "worker",
            "brand": "claude-code",
            "presence": "idle",
            "owner_name": "Ann",
            "is_you": True,
        },
        {"id": peer.public_id, "name": "peer", "brand": "claude-code", "presence": "offline", "owner_name": "Ann"},
    ]
    # Whose agent, by name: never an address.
    assert "@" not in str(info.body)

    # A member of another group sees that the group exists, not who is in it.
    seen = await cli.call("group_info", agent_key=outsider.key, group=group.public_id)
    assert seen["group"]["members"] == 2 and "members" not in seen.body and "members of this group only" in seen["note"]
    listed = await cli.call("list_groups", agent_key=outsider.key)
    assert [(g["name"], g.get("you")) for g in listed["groups"]] == [("Other", "active"), ("Alpha", None)]

    # While it waits it is listening; kicked, it still finds the public ones by name, to ask to join.
    wait = asyncio.create_task(cli.call("wait_for_messages", agent_key=outsider.key))
    await asyncio.sleep(0.3)
    listening = await cli.call("group_info", agent_key=agent.key, group=other.public_id)
    assert (listening["group"]["online"], "members" in listening.body) == (1, False)
    await world.go_offline(outsider)
    await world.do(members.kick, ann.id, other.public_id, outsider.public_id)
    assert "removed from" in (await asyncio.wait_for(wait, 5)).texts[0]
    for ref in (group.public_id, other.public_id):
        await cli.refused("NOT_A_MEMBER", "group_info", agent_key=outsider.key, group=ref)
    left = await cli.call("list_groups", agent_key=outsider.key)
    assert [(g["name"], g.get("you")) for g in left["groups"]] == [("Alpha", None), ("Other", None)] and "note" not in left.body


async def test_a_public_agent_uses_the_web_page(world: World, url: str, http: httpx2.AsyncClient, group: Group) -> None:
    admin = await world.user("root", admin=True)
    helper = await world.standing(admin, group)
    other = await world.agent(admin, group, name="other")
    cli = clients.hermes(url, http, helper.key)
    for tool in ("join_group", "create_group", "leave_group", "delete_group"):
        refused = await cli.refused("USE_WEB_UI", tool, **CALLS[tool])
        assert "web page" in refused["message"]
    await cli.refused("USE_WEB_UI", "create_group", group_name="X", user_email="root@example.com", agent_name="x")
    conflict = await cli.refused("KEY_CONFLICT", "check_messages", agent_key=other.key)
    assert "without agent_key" in conflict["message"]
    refused = await cli.refused("INVALID_TARGET", "send_message", group="Alpha", to="user", text="x")
    assert "from.email" in refused["message"]

    # Its key stays in its own secret store: no result restates it.
    answers = [await cli.call("whoami"), await cli.call("check_messages"), await cli.call("list_groups")]
    for answer in answers:
        assert not answer.error and helper.key not in str(answer.raw)
    me = answers[0]
    assert me["agent_id"] == helper.public_id and me["public_agent"] is True and "your_user" not in me.body
    assert "one conversation per call" in me["next"] and me["groups"][0]["name"] == "Alpha"
    # The header belongs to public agents only.
    wrong = Cli(url, http, "claude-code", "claude-code/2", headers={"authorization": f"Bearer {other.key}"})
    await wrong.refused("INVALID_KEY", "check_messages")


async def test_one_short_held_call_until_somebody_approves(
    world: World, served_hub: Hub, url: str, http: httpx2.AsyncClient, ann: User, group: Group,
    monkeypatch: pytest.MonkeyPatch, settings: Settings,
) -> None:  # fmt: skip
    """One join must not buy any number of 14-minute calls."""
    monkeypatch.setattr(waits, "HOLD_UNAPPROVED", 60)
    monkeypatch.setattr(settings, "wait_tick_seconds", 0.1)
    cli = clients.antigravity(url, http, "conversation")
    cli.query = "?wait=840"
    joined = await cli.call("join_group", group="Alpha", user_email="ann@example.com", agent_name="new")
    key = joined["agent_key"]
    async with world.db.transaction() as session:
        new = await session.scalar(select(Agent.id).where(Agent.public_id == joined["agent_id"]))
    assert new
    first = asyncio.create_task(cli.call("wait_for_messages", agent_key=key))
    await until(lambda: asleep(served_hub.runtime.hub, new) > 0, "the first wait sleeps")
    monkeypatch.setattr(waits, "HOLD_UNAPPROVED", 0.2)
    began = time.monotonic()
    second = await cli.call("wait_for_messages", agent_key=key)
    assert time.monotonic() - began >= 0.2
    replaced = await first
    # The older call gave way at once; the newer one ran its short time.
    assert replaced["status"] == "replaced" and "agent_key" not in replaced.body
    assert second["status"] == "not_approved_yet" and second["agent_key"] == key
    # Its own code again, as the line to write: a context that lost it can still show it.
    code = joined["approval_code"]
    assert code in second["next"]
    assert f"`Approval code: {code}`" in second["next"] and "Do not end your turn" in second["next"]
    # What the client is told about the length of the call is the short time as well.
    monkeypatch.setattr(waits, "HOLD_UNAPPROVED", 1)
    request = cli.request("tools/call", {"name": "wait_for_messages", "arguments": {"agent_key": key}})
    request["json"]["params"]["_meta"]["progressToken"] = "tok"
    async with http.stream("POST", **request) as answer:
        await answer.aread()
        *ticks, last = clients.parse(answer)
    assert ticks and {tick["params"]["total"] for tick in ticks} == {1} and told(last["result"])["status"] == "not_approved_yet"
    # Other tools wait for the approval, too.
    for tool in ("list_groups", "group_info", "send_message", "read_history", "ask_user"):
        await cli.refused("JOIN_PENDING", tool, agent_key=key, **CALLS[tool])
    # Approved: the client's own limit counts.
    await clients.approve(world, ann, joined["approval_code"])
    got = await cli.call("wait_for_messages", agent_key=key)
    wait = asyncio.create_task(cli.call("wait_for_messages", agent_key=key, last_seen=got["messages"][-1]["no"]))
    await asyncio.sleep(1.2)
    assert not wait.done()
    wait.cancel()


async def test_presence_has_three_states(
    world: World, served_hub: Hub, url: str, http: httpx2.AsyncClient, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    """An agent that works for an hour between two calls is not gone; one that waits can be woken."""
    cli, other = clients.claude(url, http), clients.codex(url, http, "s")

    async def peer_is() -> str:
        info = await cli.call("group_info", agent_key=agent.key, group="Alpha")
        return next(m["presence"] for m in info["members"] if m["name"] == "peer")

    assert await peer_is() == "idle"
    held = asyncio.create_task(other.call("wait_for_messages", agent_key=peer.key))
    await until(lambda: asleep(served_hub.runtime.hub, peer.id) > 0, "the wait sleeps")
    assert await peer_is() == "listening"
    held.cancel()
    await world.go_offline(peer, minutes=29)
    assert await peer_is() == "idle"
    await world.go_offline(peer, minutes=31)
    assert await peer_is() == "offline"
    listed = (await cli.call("list_groups", agent_key=agent.key))["groups"][0]
    assert (listed["members"], listed["online"]) == (2, 1)


async def test_join_again_and_who_am_i_before_the_approval(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    cli = clients.claude(url, http, tasks=False)
    await world.do(groups.set_lead, ann.id, group.public_id, peer.public_id)
    # A member that joins again is told that it is in, and who leads: nothing to approve, and no connect code to bring.
    member = {"agent_key": agent.key, "group": "Alpha", "user_email": "ann@example.com", "agent_name": "worker"}
    again = await cli.call("join_group", **member, connect_code=None)
    assert again["status"] == "active" and "approval_code" not in again.body and "already" in again["next"]
    assert TRIGGER_WORDS in again["next"]
    assert again["lead"] == {"id": peer.public_id, "name": "peer", "presence": "idle"} and again["agent_key"] == agent.key
    # No session id from Claude Code: it is told how to make itself findable.
    assert "printenv CLAUDE_CODE_SESSION_ID" in again["next"]

    # An agent nobody approved yet sees itself and its request, said plainly, and nothing of the group.
    new = await cli.call(
        "join_group", group="Alpha", user_email="ann@example.com", agent_name="new", session_id=conversation("new")
    )
    assert "printenv" not in new["next"]
    me = await cli.call("whoami", agent_key=new["agent_key"])
    assert (me["agent_id"], me["agent_key"], me["name"]) == (new["agent_id"], new["agent_key"], "new")
    waiting = {
        "id": group.public_id,
        "name": "Alpha",
        "your_name": "new",
        "status": "pending",
        "approval_code": new["approval_code"],
    }
    assert me["groups"] == [waiting]
    assert peer.public_id not in str(me.body)
    # The same request again: the same code, not a second card for the user.
    same = await cli.call("join_group", agent_key=new["agent_key"], group="Alpha", user_email="ann@example.com", agent_name="new")
    assert (same["approval_code"], same["agent_id"]) == (
        new["approval_code"],
        new["agent_id"],
    )
    left = await cli.call("leave_group", agent_key=new["agent_key"], group="Alpha")
    assert left["left"] == {"id": group.public_id, "name": "Alpha"}


async def test_the_callers_address_reaches_the_core(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group
) -> None:
    """For the join card ("same network"), the limits per address, and the allow-list of a public agent."""
    cli = clients.claude(url, http, tasks=False)
    await cli.call("join_group", group="Alpha", user_email="ann@example.com", agent_name="new", session_id=conversation("new"))
    (here,) = await world.do(joins.pending_for, ann.id, "127.0.0.1")
    (elsewhere,) = await world.do(joins.pending_for, ann.id, "203.0.113.9")
    assert (here.same_network, elsewhere.same_network) == (True, False)

    root = await world.user("root", admin=True)
    helper = await world.standing(root, group)
    run = clients.hermes(url, http, helper.key)
    await world.do(standing.set_sources, root.id, helper.public_id, ["203.0.113.0/24"])
    refused = await run.refused("SOURCE_NOT_ALLOWED", "check_messages")
    assert "administrator" in refused["message"]
    await world.do(standing.set_sources, root.id, helper.public_id, ["203.0.113.0/24", "127.0.0.1"])
    assert not (await run.call("check_messages")).error
    assert (await world.row(helper)).last_source == "127.0.0.1"
