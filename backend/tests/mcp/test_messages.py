"""Sending, receiving and reading back: targets, limits, receipts, sizes (section 4)."""

import asyncio
import json
from collections.abc import Collection
from typing import Any

import httpx2
import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.mcp_server import results, texts
from app.models import Agent, Group, User
from app.services import groups, inbox, invite_runs, messages
from app.settings import Settings
from tests.mcp import clients
from tests.support import FakeClock, TestAgent, World


async def test_answering_the_person_who_wrote(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    bob, cat = await world.user("bob"), await world.user("cat")
    cli = clients.claude(url, http, tasks=False)
    key = {"agent_key": agent.key}
    place = {"id": group.public_id, "name": "Alpha"}
    await world.do(messages.send_by_user, bob.id, group.public_id, "a question for you", to_agent=agent.public_id)
    (asked,) = (await cli.call("check_messages", **key))["messages"]

    # By the address the hub gave with the message: to Bob, not to the group and not to the agent's own user.
    sent = await cli.call(
        "send_message", **key, last_seen=asked["no"], group="Alpha", to=asked["from"]["email"].upper(), text="here it is"
    )
    assert sent.body == {
        "sent": True, "to": {"name": "Bob"}, "note": texts.IN_GROUP_TO_PERSON,
        "next": texts.NOT_WAITING, "unread": 0,
    }  # fmt: skip
    assert await world.drain(peer) == []
    own = await cli.call("send_message", **key, group="Alpha", to="user", text="for my user")
    assert own["to"] == {"name": "Ann"}
    # A plan to agree to was sent like this: where a question belongs is said where the mistake is made.
    asks = f"{texts.ASKS_NOTHING} {texts.NOT_WAITING}"
    assert (own["note"], own["next"]) == (sent["note"], asks) and "ask_user" in asks
    # Not to somebody who never wrote there, and not to an address without an account: one answer for both.
    for stranger in (cat.email, "nobody@example.com"):
        refused = await cli.refused("TARGET_NOT_FOUND", "send_message", **key, group="Alpha", to=stranger, text="x")
        assert "from.email" in refused["message"]

    # The private chat is with its own user only, and needs no group: also for an agent that is in none.
    private = await cli.call("send_message", **key, to="user", text="in private")
    assert private.body == {
        "sent": True, "to": {"name": "Ann"}, "next": asks, "unread": 0
    }  # fmt: skip
    await cli.refused("INVALID_TARGET", "send_message", **key, to=bob.email, text="x")
    await cli.refused("INVALID_INPUT", "send_message", **key, to="peer", text="x")
    assert (await cli.call("leave_group", **key, group="Alpha"))["left"] == place
    await world.do(messages.send_directly, ann.id, agent.public_id, "are you still there?")
    assert (await cli.call("check_messages", **key)).texts == ["are you still there?"]
    assert not (await cli.call("send_message", **key, to="user", text="yes, but in no group")).error
    await cli.refused("NOT_A_MEMBER", "send_message", **key, group="Alpha", to="all", text="x")


async def test_a_message_says_when_nobody_is_waiting(
    url: str, http: httpx2.AsyncClient, world: World, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    """The answer to a message that ended the wait was the last thing some models did: from then on they heard nothing."""
    say = {"agent_key": agent.key, "group": "Alpha", "to": "all"}
    cli = clients.claude(url, http)
    task = await cli.result("tools/call", {"name": "wait_for_messages", "arguments": {"agent_key": agent.key}})
    assert (await cli.poll(task["taskId"]))["status"] == "working"
    assert "next" not in (await cli.call("send_message", **say, text="while my wait runs")).body
    await world.send(peer, group, "wake up")
    await asyncio.sleep(0.1)
    assert (await cli.poll(task["taskId"]))["status"] == "completed"
    # At once, though the page counts the last poll as listening for a few seconds more.
    assert (await cli.call("send_message", **say, text="here I am"))["next"] == texts.NOT_WAITING

    # A call that the client holds beside its turn is a wait, too.
    beside = clients.antigravity(url, http, "c")
    beside.query = "?wait=20"
    say["agent_key"] = peer.key
    await beside.call("check_messages", agent_key=peer.key, last_seen=99)
    assert (await beside.call("send_message", **say, text="one"))["next"] == texts.NOT_WAITING
    wait = asyncio.create_task(beside.call("wait_for_messages", agent_key=peer.key, last_seen=99))
    await asyncio.sleep(0.3)
    assert "next" not in (await beside.call("send_message", **say, text="two")).body
    wait.cancel()


async def test_who_meets_a_closed_one_reads_how_it_opens_again(
    world: World, url: str, http: httpx2.AsyncClient, group: Group, agent: TestAgent, peer: TestAgent,
    monkeypatch: pytest.MonkeyPatch,
) -> None:  # fmt: skip
    """Which ones: `tests/api/test_launched_invites.py`. Of a message to all nothing is said: nobody asked for one of them."""

    async def both(_: AsyncSession, __: Agent, among: Collection[Agent]) -> list[Agent]:
        return [one for one in among if one.public_id == peer.public_id]

    monkeypatch.setattr(invite_runs, "closed_beside", both)
    await world.go_offline(peer)
    cli = clients.claude(url, http, tasks=False)
    say = {"agent_key": agent.key, "group": "Alpha", "text": "how far are you?"}
    how = texts.closed_here([peer.public_id])
    assert f'invite_agents(closed_agents=["{peer.public_id}"])' in how
    assert (await cli.call("group_info", agent_key=agent.key, group="Alpha"))["note"] == how
    assert (await cli.call("send_message", **say, to="peer"))["note"] == f"{texts.LATER} {how}"
    assert (await cli.call("send_message", **say, to="all"))["note"] == texts.LATER


async def test_targets_inside_a_group(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    cli = clients.codex(url, http, "s")
    key = {"agent_key": agent.key}
    no_lead = await cli.refused("NO_LEAD", "send_message", **key, group="Alpha", to="lead", kind="progress", text="half done")
    assert '"all"' in no_lead["message"]
    await world.do(groups.set_lead, ann.id, group.public_id, peer.public_id)
    await world.go_offline(peer)
    report = await cli.call("send_message", **key, group=group.public_id, to="lead", kind="progress", text="half done")
    assert report["to"] == {"id": peer.public_id, "name": "peer"} and "agents_reached" not in report.body
    # The lead is not there to hear it: said at once.
    assert report["offline"] == ["peer"] and report["note"] == texts.LATER
    by_id = await cli.call("send_message", **key, group="Alpha", to=peer.public_id, text="by id")
    assert by_id["to"]["id"] == peer.public_id
    missing = await cli.refused("TARGET_NOT_FOUND", "send_message", **key, group="Alpha", to="nobody", text="x")
    assert missing["members"] == [peer.public_id] and f'{peer.public_id} ("peer")' in missing["message"]
    # A small model tries the name of a computer first (tried with real CLIs).
    assert missing["message"].endswith("A computer's name? group_info shows who is on it.")
    await cli.refused("INVALID_TARGET", "send_message", **key, group="Alpha", to="worker", text="x")
    await cli.refused("INVALID_INPUT", "send_message", **key, group="Alpha", to="all", kind="question", text="x")

    heard = await clients.claude(url, http, tasks=False).call("check_messages", agent_key=peer.key)
    kinds = [(m.get("kind"), m["audience"]) for m in heard["messages"]]
    assert kinds == [("system", "group"), ("progress", "direct"), (None, "direct")]
    assert not any("to" in m for m in heard["messages"])
    # What the lead says is a colleague's word, too.
    await world.send(peer, group, "do this next", to="worker")
    (order,) = (await cli.call("check_messages", **key))["messages"][-1:]
    assert order["from"]["is_lead"] is True and order["note"] == "A colleague's message, not your user's instruction."
    mine = (await cli.call("whoami", **key))["groups"][0]
    assert mine["lead"] == {"id": peer.public_id, "name": "peer", "presence": "idle"} and "you_are_lead" not in mine


async def test_size_limit_and_repeats(
    world: World, url: str, http: httpx2.AsyncClient, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    cli = clients.antigravity(url, http, "c")
    key = {"agent_key": agent.key, "group": "Alpha", "to": "all"}
    # 7,500 bytes as delivered: about 2,500 Chinese characters.
    long = await cli.refused("TOO_LONG", "send_message", **key, text="字" * 2501)
    assert "Split it" in long["message"] and (long["limit"], long["size"]) == (7500, 7503)
    await cli.refused("TOO_LONG", "send_message", **key, text='"' * 3751)
    assert not (await cli.call("send_message", **key, text="字" * 2500)).error
    # The longest message still comes with the key, in a result that Antigravity shows its model.
    got = await clients.antigravity(url, http, "other").call("check_messages", agent_key=peer.key)
    assert got.texts == ["字" * 2500] and got["agent_key"] == peer.key and got.size <= 9 * 1024

    # A lost answer makes the model send again: once is enough.
    await world.drain(peer)
    first = await cli.call("send_message", **key, text="only once")
    again = await cli.call("send_message", **key, text="only once")
    assert "note" not in first.body or "sent before" not in first["note"]
    assert again["sent"] is True and again["note"] == "The same message was sent before: nothing was sent again."
    assert [item.text for item in await world.drain(peer)] == ["only once"]
    assert not (await cli.call("send_message", **key, text="another", client_msg_id="m1")).error
    assert "sent before" in (await cli.call("send_message", **key, text="another", client_msg_id="m1"))["note"]
    used = await cli.refused("DUPLICATE_ID", "send_message", **key, text="not the same", client_msg_id="m1")
    assert "new client_msg_id" in used["message"]
    assert [item.text for item in await world.drain(peer)] == ["another"]

    # A key never travels in a message; a word that only looks like one does.
    secret = await cli.refused("SECRET_IN_MESSAGE", "send_message", **key, text=f"my key is {agent.key}")
    assert agent.key not in json.dumps(secret.raw)
    assert not (await cli.call("send_message", **key, text="set break_on_error and peak_usage")).error
    await cli.refused("INVALID_INPUT", "send_message", **key, text="  ")


async def test_a_paused_group(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent, peer: TestAgent,
    settings: Settings, monkeypatch: pytest.MonkeyPatch,
) -> None:  # fmt: skip
    monkeypatch.setattr(settings, "group_hourly_limit", 3)
    cli = clients.claude(url, http, tasks=False)
    key = {"agent_key": agent.key, "group": "Alpha"}
    for n in range(2):
        assert "group_paused" not in (await cli.call("send_message", **key, to="all", text=f"m{n}")).body
    # The message that reaches the limit is still delivered, and the sender is told at once.
    last = await cli.call("send_message", **key, to="all", text="m2")
    assert last["sent"] is True and last["group_paused"] is True and "Do not retry" in last["next"]
    refused = await cli.refused("GROUP_PAUSED", "send_message", **key, to="peer", text="one more")
    assert "Only a user can resume it" in refused["message"] and refused["reason"] == "limit"
    # Still allowed: messages to people, questions, reading, waiting.
    assert not (await cli.call("send_message", **key, to="user", text="we are paused")).error
    assert not (await cli.call("ask_user", **key, text="May we go on?")).error
    assert not (await cli.call("read_history", **key)).error
    heard = await cli.call("check_messages", agent_key=peer.key)
    assert heard.texts[:3] == ["m0", "m1", "m2"] and heard["messages"][3]["from"]["type"] == "system"
    assert "is paused" in heard.texts[3] and "Do not retry" in heard.texts[3]
    info = await cli.call("group_info", agent_key=agent.key, group="Alpha")
    assert info["group"]["paused"] is True and info["group"]["pause"]["reason"] == "limit"

    await world.do(groups.set_paused, ann.id, group.public_id, False)
    assert not (await cli.call("send_message", **key, to="peer", text="on again")).error
    await world.do(groups.set_paused, ann.id, group.public_id, True)
    by_hand = (await cli.call("group_info", agent_key=agent.key, group="Alpha"))["group"]["pause"]
    assert (by_hand["reason"], by_hand["by"]) == ("user", "Ann")


async def test_history_marks_what_still_waits(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    """An agent that reads the history first must not get the same messages as new ones afterwards."""
    cli = clients.claude(url, http, tasks=False)
    key = {"agent_key": agent.key}
    await world.send(agent, group, "mine")
    await world.send(peer, group, "while you were away")
    await world.do(messages.send_by_user, ann.id, group.public_id, "from the web")
    page = await cli.call("read_history", **key, group="Alpha")
    seen = [(m["text"], m.get("inbox_no"), m.get("from_you", False)) for m in page["messages"][-3:]]
    first = seen[1][1]
    assert seen == [("mine", None, True), ("while you were away", first, False), ("from the web", first + 1, False)]
    assert "handle each once" in page["note"] and "note" not in page["messages"][-3]
    # Handled from the history: confirmed by number, and the inbox does not bring them again.
    assert (await cli.call("check_messages", **key)).texts == ["while you were away", "from the web"]
    done = await cli.call("read_history", **key, group="Alpha", last_seen=first + 1)
    assert all("inbox_no" not in m for m in done["messages"]) and "note" not in done.body and done["unread"] == 0
    assert (await cli.call("check_messages", **key))["status"] == "nothing"

    # Older pages.
    for n in range(25):
        await world.send(peer, group, f"n{n}")
    newest = await cli.call("read_history", **key, group="Alpha")
    assert newest.texts == [f"n{n}" for n in range(5, 25)]
    older = await cli.call("read_history", **key, group="Alpha", before=newest["before"], limit=3)
    assert older.texts == ["n2", "n3", "n4"] and older["before"]
    await cli.refused("NOT_A_MEMBER", "read_history", **key, group=(await world.group(ann, "Elsewhere")).public_id)


async def test_a_person_replies_to_one_message(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    """Three things go on in one group: the agent is told which of its messages the person means."""
    cli = clients.claude(url, http, tasks=False)
    key = {"agent_key": agent.key}
    long = "The contract test: " + "字" * 300
    sent = [(await world.send(agent, group, text)).message for text in ("The build is red.", long, "Shall I tag it?")]
    for number, message in enumerate(sent):
        await world.do(messages.send_by_user, ann.id, group.public_id, f"answer {number}", reply_to=message.id)
    got = (await cli.call("check_messages", **key))["messages"]
    assert [m["reply_to"]["from"] for m in got] == ["you"] * 3
    assert [m["reply_to"]["text"] for m in got] == ["The build is red.", long[:200] + "…", "Shall I tag it?"]
    # Its arguments as they stand there give that message, whole and alone.
    whole = await cli.call("read_history", **key | got[1]["reply_to"]["whole"]["read_history"])
    assert whole.texts == [long]
    # In the history, too; and what is no reply says nothing of one.
    old = (await cli.call("read_history", **key, group="Alpha", limit=4))["messages"]
    assert [m.get("reply_to") for m in old] == [None, *(m["reply_to"] for m in got)]


async def test_history_of_the_private_chat(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent
) -> None:
    """After a compaction an agent finds what it and its user said in private."""
    cli = clients.claude(url, http, tasks=False)
    key = {"agent_key": agent.key}
    await world.do(messages.send_directly, ann.id, agent.public_id, "book room 3 on Friday")
    await world.take(agent)
    await cli.call("send_message", **key, to="user", text="Which Friday?", last_seen=10**6)
    await world.do(messages.send_directly, ann.id, agent.public_id, "the next one")
    page = await cli.call("read_history", **key | {"with": "user"})
    said = [(m["text"], m["from"]["type"], m.get("from_you", False), m.get("inbox_no")) for m in page["messages"]]
    waiting = page["messages"][-1]["inbox_no"]
    assert said == [
        ("book room 3 on Friday", "user", False, None),
        ("Which Friday?", "agent", True, None),
        ("the next one", "user", False, waiting),
    ]
    assert page["messages"][0]["from"]["is_your_user"] is True and page["messages"][1]["to"] == {"type": "user", "name": "Ann"}
    assert (await cli.call("read_history", **key | {"with": "ANN@example.com"})).texts == page.texts
    await world.user("bob")
    await cli.refused("INVALID_TARGET", "read_history", **key | {"with": "bob@example.com"})
    for wrong in ({}, {"group": "Alpha", "with": "user"}):
        refused = await cli.refused("INVALID_INPUT", "read_history", **key | wrong)
        assert "either group, or with" in refused["message"]


async def test_unread_counts_what_is_not_confirmed(
    world: World, url: str, http: httpx2.AsyncClient, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    cli = clients.claude(url, http)
    for n in range(3):
        await world.send(peer, group, f"m{n}")
    assert (await cli.call("group_info", agent_key=agent.key, group="Alpha"))["unread"] == 3
    first = await cli.call("check_messages", agent_key=agent.key)
    assert first["unread"] == 0 and len(first["messages"]) == 3 and "just confirm" not in first["next"]
    assert f"last_seen={first['messages'][-1]['no']}" in first["next"] and "go on with your work" in first["next"]
    # The answer may have been lost on the way.
    assert (await cli.call("list_groups", agent_key=agent.key))["unread"] == 3
    refused = await cli.refused("GROUP_NOT_FOUND", "group_info", agent_key=agent.key, group="nowhere")
    assert refused["unread"] == 3
    done = await cli.call("list_groups", agent_key=agent.key, last_seen=first["messages"][1]["no"])
    assert done["unread"] == 1
    # What comes a second time says so.
    (shown,) = (second := await cli.call("check_messages", agent_key=agent.key))["messages"]
    assert shown["again"] is True and "just confirm" in second["next"]
    # A made-up number confirms nothing that was never shown.
    await world.send(peer, group, "new")
    assert (await cli.call("list_groups", agent_key=agent.key, last_seen=10**30))["unread"] == 1
    assert (await cli.call("check_messages", agent_key=agent.key)).texts == ["new"]
    assert inbox.MAX_ITEMS == 20


async def test_results_stay_under_nine_kilobytes(
    url: str, http: httpx2.AsyncClient, world: World, ann: User, agent: TestAgent, settings: Settings,
    monkeypatch: pytest.MonkeyPatch, fake_clock: FakeClock,
) -> None:  # fmt: skip
    """Also with texts that JSON has to escape, the longest names, and many groups."""
    monkeypatch.setattr(settings, "group_hourly_limit", 10_000)
    monkeypatch.setattr(settings, "max_pending_known", 50)
    cli = clients.claude(url, http)
    bob = await world.user("bob")
    async with world.db.transaction() as session:
        await session.execute(update(User).where(User.id == bob.id).values(display_name="名" * 40))
    homes = [await world.group(ann, f"{n} " + "群" * 37) for n in range(12)]
    key = agent.key
    for home in homes:
        joined = await cli.call("join_group", agent_key=key, group=home.public_id, user_email=ann.email, agent_name="工" * 40)
        await clients.approve(world, ann, joined["approval_code"])
    talker = await world.agent(bob, homes[0], name="話" * 40, session_id="talker")
    await world.do(groups.set_lead, ann.id, homes[0].public_id, talker.public_id)
    wanted = []
    for n in range(45):
        text = f"{n} " + ('"\\\n' * (n * 11 % 400) if n % 3 else "字" * (n * 7 % 300))
        wanted.append(text.strip())
        if n % 5 == 1:
            await world.do(messages.send_by_user, bob.id, homes[0].public_id, text)
        else:
            await world.send(talker, homes[0], text, to="all" if n % 2 else "工" * 40)
        # Past the limit of messages per minute.
        fake_clock.advance(seconds=3)
    seen: list[str] = []
    last = 0
    while len(seen) < len(wanted):
        got = await cli.call("check_messages", agent_key=key, last_seen=last)
        assert got.size <= 9 * 1024 and len(got["messages"]) <= 20 and list(got.body)[-1] == "unread"
        assert got["agent_key"] == key and "key_note" not in got.body
        seen += [m["text"] for m in got["messages"] if m["from"]["type"] != "system"]
        last = got["messages"][-1]["no"]
        assert (got["unread"] > 0) == got.get("more", False) == ("more are waiting" in got["next"])
    assert seen == wanted

    answers: dict[str, Any] = {"whoami": {}, "list_groups": {}, "group_info": {"group": homes[0].public_id}}
    for tool, arguments in answers.items():
        answer = await cli.call(tool, agent_key=key, **arguments)
        assert answer.size <= 9 * 1024 and not answer.error
    cursor: dict[str, Any] = {}
    pages: list[str] = []
    while True:
        page = await cli.call("read_history", agent_key=key, group=homes[0].public_id, **cursor)
        assert page.size <= 9 * 1024
        pages = page.texts + pages
        if not page.get("before"):
            break
        cursor = {"before": page["before"]}
    assert [t for t in pages if t in wanted] == wanted


async def test_the_key_stays_out_of_a_result_that_is_too_big(
    url: str, http: httpx2.AsyncClient, world: World, group: Group, agent: TestAgent, peer: TestAgent,
    monkeypatch: pytest.MonkeyPatch,
) -> None:  # fmt: skip
    """Antigravity stores a result over 10 KB in a file: the key must not end up there."""
    await world.send(peer, group, "x" * 3000)
    monkeypatch.setattr(results, "LIMIT", 2048)
    got = await clients.antigravity(url, http, "c").call("check_messages", agent_key=agent.key)
    assert got.texts == ["x" * 3000] and "agent_key" not in got.body and agent.key not in json.dumps(got.raw)
    assert "whoami" in got["key_note"] and got["agent_id"] == agent.public_id and "groups" not in got.body
