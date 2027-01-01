"""Agents, where they run, private chats, removal, requests to join, public agents and their keys, the wake check."""

import json
from dataclasses import replace
from typing import Any

from sqlalchemy import select, update

from app.errors import Code
from app.models import Agent, OpLog
from app.services import calls, members, messages
from app.services.identity import Credentials
from tests.api.conftest import OpenBrowser
from tests.api.support import Browser
from tests.support import FakeClock, World, refused


async def test_finding_agents(browser: OpenBrowser, world: World) -> None:
    ann_user, bob_user, boss = await world.user("ann"), await world.user("bob"), await world.user("boss", admin=True)
    ann = await browser(ann_user)
    group = await world.group(ann_user)
    writer = await world.agent(ann_user, group, name="writer", brand="codex")
    tester = await world.agent(bob_user, group, name="tester")
    waiting = await world.standing(boss, group, name="Helper")
    await world.request(bob_user, group, "not approved")
    await world.go_offline(tester)
    await world.do(calls.wake_check, waiting.creds)

    async def names(**query: str) -> list[str]:
        return [a["name"] for a in (await ann.get("/agents", **query))["items"]]

    assert await names() == ["Helper", "tester", "writer"]
    assert await names(q="WRIT") == await names(q=writer.public_id) == await names(presence="idle") == ["writer"]
    assert await names(q="bob@example.com") == await names(presence="offline") == ["tester"]
    assert await names(presence="listening") == await names(kind="standing") == ["Helper"]
    assert await names(kind="session") == ["tester", "writer"]
    assert await names(q="e", presence="offline") == ["tester"] and await names(q="%") == []
    for query in ({"presence": "online"}, {"kind": "robot"}, {"ended": "maybe"}):
        await ann.refused(422, "INVALID_INPUT", "GET", "/agents", **query)

    one = await ann.get(f"/agents/{tester.public_id}")
    assert (one["brand"], one["kind"], one["presence"], one["ended"]) == ("claude-code", "session", "offline", False)
    assert (
        one["owner"] == {"id": str(bob_user.id), "name": "Bob", "email": "bob@example.com", "picture": None}
        and one["last_seen_at"]
    )
    assert one["groups"] == [{"id": group.public_id, "name": "Alpha", "called": "tester"}]
    public = await ann.get(f"/agents/{waiting.public_id}")
    assert (public["kind"], public["public"], public["presence"], public["ended"]) == ("standing", True, "listening", False)
    assert public["owner"]["id"] == str(boss.id) and not one["public"]
    await ann.refused(404, "AGENT_NOT_FOUND", "GET", "/agents/a-22222222")


async def test_where_an_agent_runs(browser: OpenBrowser, world: World) -> None:
    """The computer's name for everybody; session id and address for its own user and administrators only."""
    ann_user, bob_user, boss_user = await world.user("ann"), await world.user("bob"), await world.user("boss", admin=True)
    ann, bob, boss = [await browser(user) for user in (ann_user, bob_user, boss_user)]
    group = await world.group(ann_user)
    agent = await world.agent(ann_user, group, name="worker", brand="codex", session_id="0199b2c4-7d1e-7a53")
    helper = await world.standing(boss_user, group)

    async def shown(reader: Browser, of: str = agent.public_id) -> tuple[str | None, Any]:
        found = await reader.get(f"/agents/{of}")
        return found["host_name"], found["connection"]

    facts = {"session_id": "0199b2c4-7d1e-7a53", "session_linked": True, "last_source": None}
    assert await shown(ann) == await shown(boss) == (None, facts) and await shown(bob) == (None, None)
    await world.do(calls.begin, replace(agent.creds, client_ip="::ffff:203.0.113.7"))
    host = "mbp-of-ann.local"
    facts |= {"last_source": "203.0.113.7"}
    for noted, told in (("", None), (host, host)):  # "": a save told no name
        await world.do(lambda s, n=noted: s.execute(update(Agent).where(Agent.id == agent.id).values(host_name=n)))
        assert await shown(ann) == (told, facts)
    assert await shown(ann) == await shown(boss) == (host, facts) and await shown(bob) == (host, None)

    # One without a session: its user is the administrator who made it. That everybody may use it changes nothing.
    await wake(ann, helper.key, "198.51.100.77", host="orion")
    of_helper = {"session_id": None, "session_linked": False, "last_source": "198.51.100.77"}
    assert await shown(boss, helper.public_id) == ("orion", of_helper)
    assert await shown(ann, helper.public_id) == await shown(bob, helper.public_id) == ("orion", None)
    await ann.patch(f"/agents/{agent.public_id}", {"public": True})
    assert await shown(bob) == (host, None)

    # Nowhere else on the page, not even for those who may see it here.
    await world.do(messages.send_by_agent, agent.id, group_ref=group.public_id, text="hello", to="all")
    await ann.post(f"/agents/{agent.public_id}/remove")
    for reader in (ann, bob, boss):
        for path in (
            *("/agents?ended=true", "/chats", "/todo", "/groups", "/joins", "/search?q=worker", "/ops", "/connect"),
            *("/agents?ended=true&q=mbp-of", "/search?q=mbp-of", "/standing-agents"),
            *(f"/groups/{group.public_id}", f"/groups/{group.public_id}/messages", f"/agents/{agent.public_id}/messages"),
        ):
            text = (await reader.http.get(f"/api{path}")).text
            for value in ("0199b2c4", "mbp-of-ann", "203.0.113.7", "connection", "session_id", "host_name"):
                assert value not in text, (path, value)
    # A removal takes the id at once. Where it ran stays for a while: whoever removed it may want to know.
    assert await shown(ann) == (host, facts | {"session_id": None, "session_linked": False})
    # Out of every group: only its user finds it.
    for reader in (bob, boss):
        await reader.refused(404, "AGENT_NOT_FOUND", "GET", f"/agents/{agent.public_id}")


async def test_sessions_that_are_over_are_listed_on_request_only(browser: OpenBrowser, world: World) -> None:
    """Every CLI session is an agent: the lists would grow for ever."""
    user = await world.user()
    ann = await browser(user)
    group = await world.group(user)
    stays, goes = await world.agent(user, group, name="stays"), await world.agent(user, group, name="goes")
    await world.do(members.leave, goes.id, group.public_id)

    assert [a["name"] for a in (await ann.get("/agents"))["items"]] == ["stays"]
    everyone = {a["name"]: a["ended"] for a in (await ann.get("/agents", ended="true"))["items"]}
    assert everyone == {"goes": True, "stays": False}
    # Its page and what it said stay.
    gone = await ann.get(f"/agents/{goes.public_id}")
    assert (gone["ended"], gone["groups"]) == (True, []) and stays.public_id != gone["id"]
    assert (await ann.get(f"/agents/{goes.public_id}/messages"))["items"]


async def test_everything_an_agent_said_and_heard(browser: OpenBrowser, world: World) -> None:
    ann_user, bob_user = await world.user("ann"), await world.user("bob")
    ann, bob = await browser(ann_user), await browser(bob_user)
    one, two = await world.group(ann_user, "One"), await world.group(ann_user, "Two")
    agent = await world.agent(ann_user, one, two)
    other = await world.agent(bob_user, one, name="other")
    await world.send(agent, one, "said in one")
    await world.send(agent, two, "said in two")
    await world.send(other, one, "heard in one")
    await ann.post(f"/agents/{agent.public_id}/direct", {"text": "in private"})
    path = f"/agents/{agent.public_id}/messages"

    def texts(page: dict[str, list[dict[str, str]]]) -> list[str]:
        return [m["text"] for m in page["items"] if m["kind"] != "system"]

    everything = ["in private", "heard in one", "said in two", "said in one"]
    assert texts(await ann.get(path)) == everything
    # The private chat is its user's alone.
    assert texts(await bob.get(path)) == everything[1:]
    first = await ann.get(path, limit=2)
    assert texts(first) + texts(await ann.get(path, before=first["next"], limit=2)) == everything
    middle = next(m["id"] for m in (await ann.get(path))["items"] if m["text"] == "said in two")
    window = await ann.get(path, around=middle, limit=2)
    assert texts(window) == ["heard in one", "said in two"] and window["next"] and window["later"]
    private = (await ann.get(path))["items"][0]["id"]
    await bob.refused(404, "MESSAGE_NOT_FOUND", "GET", path, around=private)
    await ann.refused(404, "AGENT_NOT_FOUND", "GET", "/agents/a-22222222/messages")


# --- the private chat ---


async def test_a_private_chat(browser: OpenBrowser, world: World) -> None:
    user = await world.user()
    ann = await browser(user)
    group = await world.group(user)
    agent = await world.agent(user, group)
    path = f"/agents/{agent.public_id}/direct"
    assert (await ann.get(path))["items"] == [] and (await ann.get("/chats"))["directs"] == []
    sent = await ann.post(path, {"text": "hello"})
    assert (sent["group"], sent["audience"], sent["to"]["id"], sent["mine"]) == (None, "direct", agent.public_id, True)
    assert sent["receipt"] == {"acked": 0, "offered": 0, "unconfirmed": 0, "pending": 1}
    await world.send(agent, None, "hi", to="user")

    chat = (await ann.get("/chats"))["directs"]
    assert [(c["agent"]["id"], c["last_message"]["text"], c["unread"]) for c in chat] == [(agent.public_id, "hi", 1)]
    reply = chat[0]["last_message"]
    assert reply["to"] == {"id": str(user.id), "name": "Ann", "email": "ann@example.com", "picture": None} and not reply["mine"]
    # Nobody but the person is to receive it.
    assert reply["sender"]["owner"] == reply["to"] and set(reply["receipt"].values()) == {0}
    older = await ann.get(path, before=(await ann.get(path))["items"][0]["id"])
    assert [m["text"] for m in older["items"]] == ["hello"]
    # The same window around a message as in a group, and on from there.
    window = await ann.get(path, around=sent["id"], limit=1)
    assert [m["text"] for m in window["items"]] == ["hello"] and (window["next"], window["later"]) == (None, sent["id"])
    assert [m["text"] for m in (await ann.get(path, after=window["later"]))["items"]] == ["hi"]


async def test_the_private_chat_with_the_lead_of_ones_group(browser: OpenBrowser, world: World) -> None:
    ann_user, bob_user, cat_user = await world.user("ann"), await world.user("bob"), await world.user("cat")
    ann, bob, cat = [await browser(user) for user in (ann_user, bob_user, cat_user)]
    group = await world.group(ann_user)
    lead = await world.agent(bob_user, group, name="chief")
    path = f"/agents/{lead.public_id}"

    async def leads_for() -> list[bool]:
        return [(await reader.get(path))["leads_for_you"] for reader in (ann, bob, cat)]

    assert await leads_for() == [False, False, False]
    await ann.refused(403, "FORBIDDEN", "POST", f"{path}/direct", {"text": "how is it going?"})
    await bob.patch(f"/groups/{group.public_id}", {"lead_agent_id": lead.public_id})
    assert await leads_for() == [True, False, False]
    await world.do(messages.send_by_agent, lead.id, group_ref=None, to="ann@example.com", text="half done", kind="progress")
    late = await ann.post(f"{path}/direct", {"text": "and the rest?"})
    told = (await ann.get(f"{path}/direct"))["items"]
    assert sorted(item["text"] for item in told) == ["and the rest?", "half done"]
    assert [chat["agent"]["id"] for chat in (await ann.get("/chats"))["directs"]] == [lead.public_id]
    # Not even its own user reads it on the page.
    assert (await bob.get(f"{path}/direct"))["items"] == [] == (await bob.get("/chats"))["directs"]
    await cat.refused(403, "FORBIDDEN", "GET", f"{path}/direct")

    # With the role goes the right to write, not what was written.
    await bob.patch(f"/groups/{group.public_id}", {"lead_agent_id": None})
    assert await leads_for() == [False, False, False]
    await ann.refused(403, "FORBIDDEN", "POST", f"{path}/direct", {"text": "still there?"})
    kept = {item["id"]: item for item in (await ann.get(f"{path}/direct"))["items"]}
    assert len(kept) == 2 and kept[late["id"]]["receipt"] == {"acked": 0, "offered": 0, "unconfirmed": 0, "pending": 0}


async def test_reading_a_private_chat_moves_no_marker(browser: OpenBrowser, world: World) -> None:
    """The page refetches open chats in the background: an answer nobody looked at must stay unread."""
    ann_user, bob_user = await world.user("ann"), await world.user("bob")
    ann, bob = await browser(ann_user), await browser(bob_user)
    agent = await world.agent(ann_user, await world.group(ann_user))
    path = f"/agents/{agent.public_id}/direct"
    await world.send(agent, None, "first", to="user")
    await world.send(agent, None, "second", to="user")

    async def unread() -> int:
        return int((await ann.get("/chats"))["directs"][0]["unread"])

    second, first = [m["id"] for m in (await ann.get(path))["items"]]
    for _ in range(2):
        await ann.get(path)
        await ann.get(path, around=first)
    assert await unread() == 2
    await ann.post(f"{path}/read", {"message_id": first})
    assert await unread() == 1
    await ann.post(f"{path}/read", {"message_id": second})
    # Not backwards.
    await ann.post(f"{path}/read", {"message_id": first})
    assert await unread() == 0

    in_group = (await ann.post(f"/groups/{(await ann.get('/groups'))['items'][0]['id']}/messages", {"text": "x"}))["id"]
    await ann.refused(404, "MESSAGE_NOT_FOUND", "POST", f"{path}/read", {"message_id": in_group})
    await bob.refused(403, "FORBIDDEN", "POST", f"{path}/read", {"message_id": first})
    await ann.refused(422, "INVALID_INPUT", "POST", f"{path}/read", {"message_id": "first"})


async def test_an_alias(browser: OpenBrowser, world: World) -> None:
    ann_user, bob_user, boss_user = await world.user("ann"), await world.user("bob"), await world.user("boss", admin=True)
    ann, bob, boss = await browser(ann_user), await browser(bob_user), await browser(boss_user)
    group = await world.group(ann_user)
    agent = await world.agent(ann_user, group, name="api-dev")
    other = await world.agent(bob_user, group, name="web")
    helper = await world.standing(boss_user, group, name="Helper")
    path = f"/agents/{agent.public_id}"
    assert (await ann.get(path))["own_name"] is None

    await ann.patch(path, {"alias": "後端"})
    for one in (
        await bob.get(path),
        (await bob.get("/agents", q="API-DEV"))["items"][0],
        (await bob.get("/agents", q="後"))["items"][0],
    ):
        assert (one["id"], one["name"], one["own_name"]) == (agent.public_id, "後端", "api-dev")
    members = (await bob.get(f"/groups/{group.public_id}"))["members"]
    assert {(m["name"], m["own_name"]) for m in members} == {("後端", "api-dev"), ("web", None), ("Helper", None)}
    told = (await bob.get(f"/groups/{group.public_id}/messages"))["items"][0]["event"]
    assert (told["type"], told["reason"], told["agent"], told["old_name"], told["by"]) == (
        "aliased",
        "set",
        "後端",
        "api-dev",
        "Ann",
    )
    # The page addresses by id; the message shows the alias.
    await bob.post(f"/groups/{group.public_id}/messages", {"text": "hello", "to_agent_id": agent.public_id})
    assert (await bob.get(f"/groups/{group.public_id}/messages"))["items"][0]["to"]["name"] == "後端"

    error = await ann.refused(409, "NAME_TAKEN", "PATCH", path, {"alias": "Web"})
    assert {k: error[k] for k in error if k not in ("code", "message")} == {
        "field": "alias",
        "group": "Alpha",
        "agent": "web",
        "agent_id": other.public_id,
    }
    # Who may take it away there is told how: by an administrator, and once that is its alias.
    await bob.patch(f"/agents/{other.public_id}", {"alias": "front"})
    for wanted, way_out in (("web", "remove"), ("front", "alias")):
        error = await boss.refused(409, "NAME_TAKEN", "PATCH", path, {"alias": wanted})
        assert (error["agent"], error["own_name"], error["way_out"]) == ("front", "web", way_out)
    error = await ann.refused(409, "NAME_TAKEN", "PATCH", path, {"alias": "helper"})
    assert error["field"] == "alias" and "group" not in error
    error = await ann.refused(422, "INVALID_INPUT", "PATCH", path, {"alias": "all"})
    assert (error["field"], error["limit"]) == ("alias", 40)
    await ann.refused(422, "INVALID_INPUT", "PATCH", path, {})
    await ann.refused(403, "FORBIDDEN", "PATCH", f"/agents/{other.public_id}", {"alias": "mine"})
    await boss.refused(409, "INVALID_TARGET", "PATCH", f"/agents/{helper.public_id}", {"alias": "H"})

    # Where somebody has the name that it brings along: the card says so, and its details do.
    later = await world.group(bob_user, "Later")
    await world.agent(bob_user, later, name="後端")
    asked = await world.request(ann_user, later, "api-dev", agent.creds)
    [card] = (await ann.get("/todo"))["joins"]
    assert (card["agent"]["name"], card["alias"]) == ("後端-2", "後端")
    await ann.post(f"/joins/{card['id']}/approve", {"code": asked.code})
    called = {g["name"]: g["called"] for g in (await ann.get(path))["groups"]}
    assert called == {"Alpha": "後端", "Later": "後端-2"}
    await world.request(ann_user, await world.group(ann_user, "Free"), "api-dev", agent.creds)
    assert [j["alias"] for j in (await ann.get("/todo"))["joins"]] == [None]

    await boss.patch(path, {"alias": None})
    now = await ann.get(path)
    assert (now["name"], now["own_name"]) == ("api-dev", None)
    logged = [o["action"] for o in (await ann.get("/ops", agent=agent.public_id))["items"]]
    assert [action for action in logged if action.startswith("alias")] == ["alias_removed", "alias_set"]


async def test_an_agent_that_was_never_approved(browser: OpenBrowser, world: World) -> None:
    user = await world.user()
    ann = await browser(user)
    pending = await world.request(user, await world.group(user), "new")
    path = f"/agents/{pending.caller.public_id}/direct"
    await ann.refused(409, "NOT_APPROVED", "POST", path, {"text": "x"})
    # After the rejection its chat holds the hub's notice only: no conversation for the list, and no agent to show.
    await ann.post(f"/joins/{await world.join_id(pending)}/reject")
    assert [m["kind"] for m in (await ann.get(path))["items"]] == ["system"]
    assert (await ann.get("/chats"))["directs"] == []
    await ann.refused(404, "AGENT_NOT_FOUND", "GET", f"/agents/{pending.caller.public_id}")


# --- removal ---


async def test_its_user_removes_an_agent_that_is_online(browser: OpenBrowser, world: World) -> None:
    """A wrongly approved agent that keeps waiting must not be able to stay."""
    ann_user, bob_user = await world.user("ann"), await world.user("bob")
    ann, bob = await browser(ann_user), await browser(bob_user)
    one, two = await world.group(ann_user, "One"), await world.group(ann_user, "Two")
    agent = await world.agent(ann_user, one, two, name="intruder")
    aid = agent.public_id
    assert (await ann.get(f"/agents/{aid}"))["presence"] != "offline"

    await bob.refused(403, "FORBIDDEN", "POST", f"/agents/{aid}/remove")
    await ann.post(f"/agents/{aid}/remove")
    now = await ann.get(f"/agents/{aid}")
    assert (now["groups"], now["ended"], now["presence"]) == ([], True, "offline")
    assert [g["member_count"] for g in (await ann.get("/groups"))["items"]] == [0, 0]
    # Its key is dead, whatever it tries.
    async with refused(Code.INVALID_KEY):
        await world.begin(agent)
    await ann.refused(409, "AGENT_REMOVED", "POST", f"/agents/{aid}/direct", {"text": "still there?"})
    # Asking again changes nothing.
    await ann.post(f"/agents/{aid}/remove")
    assert "agent_removed" in [o["action"] for o in (await ann.get("/ops", agent=aid))["items"]]


async def test_its_user_lets_a_removed_agent_come_back(browser: OpenBrowser, world: World) -> None:
    """The card says what it is, and the old chat is written in again."""
    user, bob_user = await world.user("ann"), await world.user("bob")
    ann, bob = await browser(user), await browser(bob_user)
    group = await world.group(user, "One")
    await world.agent(bob_user, group, name="bobs")
    agent = await world.agent(user, group, name="worker", session_id="here")
    aid = agent.public_id
    await ann.post(f"/agents/{aid}/direct", {"text": "before"})
    await ann.post(f"/agents/{aid}/remove")
    assert not (await ann.get(f"/agents/{aid}"))["connection"]["session_linked"]
    asked = await world.request(user, group, "worker", Credentials(session_id="here", brand="claude-code"))
    [card] = (await ann.get("/joins"))["items"]
    assert (card["agent"]["id"], card["approved_before"], card["removed_before"]) == (aid, False, True)
    assert (await ann.get(f"/agents/{aid}"))["removed"]
    await ann.post(f"/joins/{card['id']}/approve", {"code": asked.code})
    now = await ann.get(f"/agents/{aid}")
    assert (now["removed"], now["ended"], [place["name"] for place in now["groups"]]) == (False, False, ["One"])
    await ann.post(f"/agents/{aid}/direct", {"text": "after"})
    said = [m["text"] for m in (await ann.get(f"/agents/{aid}/direct"))["items"]]
    assert {"before", "after"} <= set(said)
    assert [chat["agent"]["id"] for chat in (await ann.get("/chats"))["directs"]] == [aid]
    # In a group with others again: that it was away is not for them.
    about = {"agent_removed", "agent_returned"}
    for reader, reads in ((ann, about), (bob, set[str]())):
        assert about & {row["action"] for row in (await reader.get("/ops", agent=aid))["items"]} == reads


async def test_an_agent_in_no_group_is_removed_too(browser: OpenBrowser, world: World, fake_clock: FakeClock) -> None:
    """The laptop is stolen: the sessions of last week lapsed, and the keys in their files still work until they are removed."""
    user, root = await world.user(), await world.user("root", admin=True)
    group = await world.group(user)
    left, kicked, lapsed = [await world.agent(user, group, name=name) for name in ("left", "kicked", "lapsed")]
    await world.do(members.leave, left.id, group.public_id)
    await world.do(members.kick, user.id, group.public_id, kicked.public_id)
    fake_clock.advance(days=8)
    await world.sweep()
    ann, boss = await browser(user), await browser(root)
    for agent in (left, kicked, lapsed):
        before = await ann.get(f"/agents/{agent.public_id}")
        assert (before["groups"], before["ended"], before["removed"]) == ([], True, False)
        await world.begin(agent)  # its key is as good as ever
        # An administrator finds only what is in a group that they see.
        await boss.refused(404, "AGENT_NOT_FOUND", "POST", f"/agents/{agent.public_id}/remove")
        await ann.post(f"/agents/{agent.public_id}/remove")
        after = await ann.get(f"/agents/{agent.public_id}")
        assert (after["ended"], after["removed"]) == (True, True)
        async with refused(Code.INVALID_KEY):
            await world.begin(agent)
    listed = (await ann.get("/agents", ended="true"))["items"]
    assert {a["name"]: a["removed"] for a in listed} == {"left": True, "kicked": True, "lapsed": True}


async def test_the_runbook_for_a_lost_computer(browser: OpenBrowser, world: World) -> None:
    """deploy/OPERATIONS.md, "A user's computer is lost": whoever has it is signed in there and holds the keys of its agents."""
    user, root = await world.user(), await world.user("root", admin=True)
    group = await world.group(user)
    in_use, ended = await world.agent(user, group, name="in-use"), await world.agent(user, group, name="ended")
    await world.do(members.leave, ended.id, group.public_id)
    lost, boss = await browser(user), await browser(root)
    seen = (await lost.get("/connect/code"))["connect_code"]

    await boss.post(f"/admin/users/{user.id}/disable")
    await lost.refused(401, "AUTH_REQUIRED", "GET", "/connect/code")
    for agent in (in_use, ended):
        async with refused(Code.USER_NOT_ACTIVE):
            await world.begin(agent)
    # They are in no group now: with the account their keys work again, for nothing but that user's own chat.
    await boss.post(f"/admin/users/{user.id}/enable")
    await lost.refused(401, "AUTH_REQUIRED", "GET", "/connect/code")
    async with refused(Code.NOT_A_MEMBER):
        await world.send(in_use, group)

    # On another computer the user finds all of them, and takes each away.
    again = await browser(user)
    found = [a for a in (await again.get("/agents", ended="true"))["items"] if a["owner"]["id"] == str(user.id)]
    assert {(a["name"], a["ended"], a["removed"]) for a in found} == {("in-use", True, False), ("ended", True, False)}
    for agent in found:
        await again.post(f"/agents/{agent['id']}/remove")
    for agent in (in_use, ended):
        async with refused(Code.INVALID_KEY):
            await world.begin(agent)
    async with refused(Code.INVALID_CONNECT_CODE):
        await world.request(user, group, "thief", code=seen)
    assert (await again.get("/connect/code"))["connect_code"] != seen


async def test_an_administrator_removes_any_session_agent(browser: OpenBrowser, world: World) -> None:
    boss_user, ann_user = await world.user("boss", admin=True), await world.user("ann")
    boss = await browser(boss_user)
    group = await world.group(ann_user)
    agent = await world.agent(ann_user, group)
    helper = await world.standing(boss_user, group)
    await boss.post(f"/agents/{agent.public_id}/remove")
    assert [m["id"] for m in (await boss.get(f"/groups/{group.public_id}"))["members"]] == [helper.public_id]
    # A public agent is disabled, not removed.
    await boss.refused(409, "INVALID_TARGET", "POST", f"/agents/{helper.public_id}/remove")
    await boss.refused(404, "AGENT_NOT_FOUND", "POST", "/agents/a-22222222/remove")


# --- requests to join ---


async def test_the_card_of_a_request(browser: OpenBrowser, world: World, fake_clock: FakeClock) -> None:
    """What the hub itself knows stands next to what the requester chose."""
    ann_user, bob_user = await world.user("ann"), await world.user("bob")
    ann, bob = await browser(ann_user, ip="203.0.113.7"), await browser(bob_user)
    group, other = await world.group(ann_user), await world.group(ann_user, "Other")
    known = await world.agent(ann_user, other, name="worker", brand="codex")
    creds = Credentials(agent_key=known.key, brand="codex", client_ip="203.0.113.7")
    result = await world.request(ann_user, group, "worker", creds)
    await world.request(ann_user, group, "worker", Credentials(brand="codex", client_ip="198.51.100.1"))
    await world.request(ann_user, other, "worker", Credentials())

    cards = (await ann.get("/joins", status="pending"))["items"]
    assert (await ann.get("/todo"))["joins"] == cards and len(cards) == 3
    own, stranger, unknown = cards
    assert result.code in own["codes"] and own["agent"] == {
        "id": known.public_id,
        "name": "worker",
        "brand": "codex",
        "look": None,
    }
    assert (own["kind"], own["group"], own["new_group_name"]) == ("join", {"id": group.public_id, "name": "Alpha"}, None)
    assert [(c["same_network"], c["approved_before"], c["duplicates"]) for c in cards] == [
        (True, True, 1),
        (False, False, 1),
        (None, False, 0),
    ]
    # The name is taken in that group, so the look-alike got a number.
    assert stranger["agent"]["name"] == "worker-2" and unknown["agent"]["name"] == "worker-2"
    # Unless it is the same network: where it came from, as far as the hub knows. A person may know that address.
    assert [c["source"] for c in cards] == [None, "198.51.100.1", None]
    # From somewhere else the same request is no longer "the same network".
    elsewhere = await browser(ann_user, ip="192.0.2.1")
    seen = [(c["same_network"], c["source"]) for c in (await elsewhere.get("/joins"))["items"]]
    assert seen == [(False, "203.0.113.7"), (False, "198.51.100.1"), (None, None)]
    # A browser with IPv6 and a CLI with IPv4 may well be one computer, or a stranger who picked the other kind on purpose.
    for browser_ip in ("2001:db8::7", ""):
        seen = [(c["same_network"], c["source"]) for c in (await (await browser(ann_user, ip=browser_ip)).get("/joins"))["items"]]
        assert seen == [(None, "203.0.113.7"), (None, "198.51.100.1"), (None, None)]
    # It lives for half an hour.
    fake_clock.advance(minutes=29)
    assert len((await ann.get("/joins"))["items"]) == 3

    assert (await bob.get("/joins"))["items"] == []
    await bob.refused(404, "JOIN_NOT_FOUND", "POST", f"/joins/{own['id']}/approve", {"code": result.code})
    await ann.post(f"/joins/{own['id']}/approve", {"code": result.code})
    assert [c["duplicates"] for c in (await ann.get("/joins"))["items"]] == [0, 0]
    error = await ann.refused(409, "JOIN_CLOSED", "POST", f"/joins/{own['id']}/reject")
    assert error.keys() == {"code", "message", "status"} and error["status"] == "active"
    await ann.post(f"/joins/{stranger['id']}/reject")
    tapped = {"code": stranger["codes"][0]}
    assert (await ann.refused(409, "JOIN_CLOSED", "POST", f"/joins/{stranger['id']}/approve", tapped))["status"] == "rejected"
    fake_clock.advance(minutes=2)
    assert (await ann.get("/joins"))["items"] == []
    tapped = {"code": unknown["codes"][0]}
    assert (await ann.refused(409, "JOIN_CLOSED", "POST", f"/joins/{unknown['id']}/approve", tapped))["status"] == "expired"
    await ann.refused(422, "INVALID_INPUT", "GET", "/joins", status_="approved")


async def test_joining_a_group_that_does_not_exist_yet(browser: OpenBrowser, world: World) -> None:
    user = await world.user()
    ann = await browser(user)
    asked = [await world.request(user, None, name, new_group="Fresh") for name in ("founder", "second")]
    first, second = (await ann.get("/joins"))["items"]
    assert (first["kind"], first["group"], first["new_group_name"]) == ("create", None, "Fresh")
    # Two requests for the same new name: approving both makes two groups.
    assert (first["duplicates"], second["duplicates"]) == (1, 1)
    await ann.post(f"/joins/{first['id']}/approve", {"code": asked[0].code})
    assert [g["name"] for g in (await ann.get("/groups"))["items"]] == ["Fresh"]


async def test_an_agent_that_lost_its_key_asks_to_be_recognised(browser: OpenBrowser, world: World) -> None:
    ann_user, bob_user = await world.user("ann"), await world.user("bob")
    ann, bob = await browser(ann_user), await browser(bob_user)
    group = await world.group(ann_user)
    agent = await world.agent(ann_user, group, name="forgetful", brand="codex", session_id="thread-1")
    lost = Credentials(session_id="thread-1", brand="codex", client_ip="10.0.0.1")
    asked = await world.ask_again(ann_user, lost)

    (card,) = (await ann.get("/joins"))["items"]
    assert (card["kind"], card["group"], card["new_group_name"]) == ("recognise", None, None) and asked.code in card["codes"]
    assert card["agent"] == {"id": agent.public_id, "name": "forgetful", "brand": "codex", "look": None}
    assert (card["same_network"], card["approved_before"], card["duplicates"]) == (True, True, 0)
    assert (await bob.get("/joins"))["items"] == []
    await bob.refused(404, "JOIN_NOT_FOUND", "POST", f"/joins/{card['id']}/approve", {"code": asked.code})

    # Until the click the old key is the agent, and the new one is good for waiting only.
    await world.begin(agent)
    new = Credentials(agent_key=asked.caller.agent_key, session_id="thread-1", brand="codex")
    async with refused(Code.NOT_RECOGNISED):
        await world.do(calls.begin, new)
    await ann.post(f"/joins/{card['id']}/approve", {"code": asked.code})
    await world.do(calls.begin, new)
    async with refused(Code.INVALID_KEY):
        await world.begin(agent)
    assert (await ann.get("/joins"))["items"] == [] and (await ann.get(f"/groups/{group.public_id}"))["member_count"] == 1
    assert (await ann.get("/ops", action="recognised"))["items"][0]["agent"]["id"] == agent.public_id


# --- public agents ---


async def wake(browser: Browser, key: str, ip: str | None = None, **query: str) -> Any:
    """What the script on the agent's machine does: no cookie, no X-Anser header."""
    headers = {"authorization": f"Bearer {key}"}
    client = Browser(browser.app, ip=ip) if ip else browser
    answer = await client.http.get("/api/agent/wake", headers=headers, params=query)
    assert answer.headers["cache-control"] == "no-store" and key not in answer.text
    return answer.status_code, answer.json()


async def test_administration_of_public_agents(browser: OpenBrowser, world: World) -> None:
    boss, ann = await browser(await world.user("boss", admin=True)), await browser(await world.user())
    created = await boss.post("/admin/standing-agents", {"name": "Helper", "brand": "hermes", "public": True})
    assert (created["kind"], created["public"], created["disabled"], created["presence"]) == ("standing", True, False, "offline")
    assert created["owner"]["name"] == "Boss"
    assert (created["last_source"], created["last_source_at"], created["allowed_sources"]) == (None, None, [])
    key, aid = created["agent_key"], created["id"]
    assert key.startswith("ak_")
    listed = await ann.get("/standing-agents")
    assert key not in json.dumps(listed) and [a["id"] for a in listed["items"]] == [aid]
    taken = await boss.refused(409, "NAME_TAKEN", "POST", "/admin/standing-agents", {"name": "helper", "brand": "hermes"})
    assert taken.keys() == {"code", "message", "field"} and taken["field"] == "name"
    error = await boss.refused(422, "INVALID_INPUT", "POST", "/admin/standing-agents", {"name": "X", "brand": "toaster"})
    assert error.keys() == {"code", "message", "field"} and error["field"] == "brand"
    error = await boss.refused(422, "INVALID_INPUT", "POST", "/admin/standing-agents", {"name": "all", "brand": "hermes"})
    assert (error["field"], error["limit"]) == ("name", 40)

    await boss.patch(f"/admin/standing-agents/{aid}", {"name": "Hermes", "disabled": True})
    (changed,) = (await ann.get("/standing-agents"))["items"]
    assert (changed["name"], changed["disabled"]) == ("Hermes", True) and (await ann.get("/agents"))["items"] == []
    assert (await wake(ann, key))[0] == 403
    group = (await ann.post("/groups", {"name": "Alpha"}))["id"]
    await ann.refused(403, "AGENT_DISABLED", "POST", f"/groups/{group}/members", {"agent_id": aid})
    await boss.patch(f"/admin/standing-agents/{aid}", {"disabled": False})
    assert (await wake(ann, key))[0] == 200
    rotated = await boss.post(f"/admin/standing-agents/{aid}/rotate-key")
    assert set(rotated) == {"agent_key"} and rotated["agent_key"] != key
    assert ((await wake(ann, key))[0], (await wake(ann, rotated["agent_key"]))[0]) == (401, 200)


async def test_where_the_key_of_a_public_agent_may_come_from(browser: OpenBrowser, world: World) -> None:
    """The key lies in a file on a server; a copy of that file should be worth nothing elsewhere."""
    boss, ann = await browser(await world.user("boss", admin=True)), await browser(await world.user())
    created = await boss.post("/admin/standing-agents", {"name": "Helper", "brand": "hermes", "public": True})
    key, path = created["agent_key"], f"/admin/standing-agents/{created['id']}"
    assert (await wake(ann, key, "203.0.113.7"))[0] == 200

    async def shown(reader: Browser) -> tuple[Any, Any, Any]:
        (agent,) = (await reader.get("/standing-agents"))["items"]
        return agent["last_source"], agent["last_source_at"] is not None, agent["allowed_sources"]

    # Administrators see where its calls come from; nobody else does.
    assert await shown(boss) == ("203.0.113.7", True, []) and await shown(ann) == (None, False, None)
    await boss.patch(path, {"allowed_sources": ["203.0.113.7", "2001:db8::/32", "198.51.100.77/24"]})
    assert (await shown(boss))[2] == ["203.0.113.7/32", "2001:db8::/32", "198.51.100.0/24"]
    assert [(await wake(ann, key, ip))[0] for ip in ("203.0.113.7", "2001:db8::1", "198.51.100.9")] == [200] * 3
    status, answer = await wake(ann, key, "192.0.2.50")
    assert (status, answer["error"]["code"]) == (403, "SOURCE_NOT_ALLOWED") and answer["error"]["message"].isascii()
    # The refused call is not "its last call".
    assert (await shown(boss))[0] == "198.51.100.9"
    error = await boss.refused(422, "INVALID_INPUT", "PATCH", path, {"allowed_sources": ["the office"]})
    assert error["field"] == "allowed_sources"
    await ann.refused(403, "FORBIDDEN", "PATCH", path, {"allowed_sources": []})
    await boss.patch(path, {"allowed_sources": []})
    assert (await wake(ann, key, "192.0.2.50"))[0] == 200
    assert "standing_sources" in [o["action"] for o in (await boss.get("/ops", agent=created["id"]))["items"]]


async def test_the_key_of_a_public_agent_is_not_kept(browser: OpenBrowser, world: World) -> None:
    boss = await browser(await world.user("boss", admin=True))
    key = (await boss.post("/admin/standing-agents", {"name": "Helper", "brand": "hermes"}))["agent_key"]
    async with world.db.transaction() as session:
        rows = (await session.scalars(select(OpLog))).all()
    assert rows and not [row for row in rows if key in str(row.detail)]
    assert key not in str(await boss.get("/ops")) and key not in str(await boss.get("/standing-agents"))


async def test_everybody_has_a_private_chat_with_a_public_agent(browser: OpenBrowser, world: World) -> None:
    boss, ann_user, bob_user = await world.user("boss", admin=True), await world.user("ann"), await world.user("bob")
    ann, bob = await browser(ann_user), await browser(bob_user)
    helper = await world.standing(boss)
    path = f"/agents/{helper.public_id}/direct"
    sent = await ann.post(path, {"text": "from ann"})
    assert (await bob.get(path))["items"] == [] and (await bob.get("/chats"))["directs"] == []
    assert [m["text"] for m in (await ann.get(path))["items"]] == ["from ann"]
    await bob.refused(404, "MESSAGE_NOT_FOUND", "POST", f"{path}/read", {"message_id": sent["id"]})


# --- public or not ---


async def test_the_switch(browser: OpenBrowser, world: World) -> None:
    ann_user, bob_user = await world.user("ann"), await world.user("bob")
    ann, bob = await browser(ann_user), await browser(bob_user)
    group = await world.group(bob_user, "Bobs")
    tester = await world.agent(ann_user, await world.group(ann_user), name="tester")
    path, direct = f"/agents/{tester.public_id}", f"/agents/{tester.public_id}/direct"
    assert (await bob.get(path))["public"] is False
    await bob.refused(403, "FORBIDDEN", "PATCH", path, {"public": True})
    await bob.refused(403, "FORBIDDEN", "POST", direct, {"text": "hello"})
    await bob.refused(409, "INVALID_TARGET", "POST", f"/groups/{group.public_id}/members", {"agent_id": tester.public_id})
    for body in ({}, {"public": "yes, please"}, {"public": None}):
        await ann.refused(422, "INVALID_INPUT", "PATCH", path, body)

    assert await ann.patch(path, {"public": True}) is None
    seen = await bob.get(path)
    assert (seen["public"], seen["kind"], seen["owner"]["name"]) == (True, "session", "Ann")
    # What runs without a session is another list: this one is an ordinary session.
    assert (await bob.get("/standing-agents"))["items"] == []
    await bob.post(direct, {"text": "hello"})
    await bob.post(f"/groups/{group.public_id}/members", {"agent_id": tester.public_id})
    (member,) = (await bob.get(f"/groups/{group.public_id}"))["members"]
    assert (member["id"], member["public"]) == (tester.public_id, True)
    await world.send(tester, group, "here I am")
    said = (await bob.get(f"/groups/{group.public_id}/messages"))["items"][0]
    assert said["sender"]["public"] and said["sender"]["owner"]["name"] == "Ann"

    await ann.patch(path, {"public": False})
    assert (await bob.get(f"/groups/{group.public_id}"))["members"] == []
    # What he and it wrote stays in his list, to be read.
    assert [chat["agent"]["id"] for chat in (await bob.get("/chats"))["directs"]] == [tester.public_id]
    assert "hello" in [m["text"] for m in (await bob.get(direct))["items"]]
    await bob.refused(403, "FORBIDDEN", "POST", direct, {"text": "still there?"})
    log = (await ann.get("/ops"))["items"]
    assert [row["action"] for row in log if row["action"].startswith("made_")] == ["made_private", "made_public"]

    # Beside the alias, in one request; each alone leaves the other as it is.
    async def named() -> tuple[str, str | None, bool]:
        seen = await bob.get(path)
        return seen["name"], seen["own_name"], seen["public"]

    await ann.patch(path, {"alias": "checker", "public": True})
    assert await named() == ("checker", "tester", True)
    await ann.patch(path, {"alias": None})
    assert await named() == ("tester", None, True)
    await ann.patch(path, {"public": False})
    assert await named() == ("tester", None, False)


async def test_the_card_says_that_it_makes_a_public_agent(browser: OpenBrowser, world: World) -> None:
    ann_user = await world.user("ann")
    ann = await browser(ann_user)
    group = await world.group(ann_user)
    codes = await ann.get("/connect/code")
    await world.request(ann_user, group, "tester", code=codes["public_connect_code"])
    await world.request(ann_user, group, "worker", code=codes["connect_code"])
    cards = (await ann.get("/joins", status="pending"))["items"]
    assert [(card["agent"]["name"], card["public"]) for card in cards] == [("tester", True), ("worker", False)]


async def test_one_without_a_session_starts_as_the_box_says(browser: OpenBrowser, world: World) -> None:
    boss = await browser(await world.user("boss", admin=True))
    for body, public in (({}, False), ({"public": True}, True)):
        made = await boss.post("/admin/standing-agents", {"name": f"Helper {public}", "brand": "hermes"} | body)
        assert (made["public"], made["owner"]["name"], made["ended"]) == (public, "Boss", False)


# --- the wake check ---


async def test_wake(browser: OpenBrowser, world: World, fake_clock: FakeClock) -> None:
    boss_user = await world.user("boss", admin=True)
    boss = await browser(boss_user)
    group = await world.group(boss_user)
    helper = await world.standing(boss_user, group)
    await world.go_offline(helper)
    visitor = await browser(None)
    del visitor.http.headers["x-anser"]

    assert await wake(visitor, helper.key) == (200, {"wake": False, "unread": 0, "next": None})
    # Asking counts as being there.
    assert (await boss.get(f"/agents/{helper.public_id}"))["presence"] == "listening"
    await boss.post(f"/groups/{group.public_id}/messages", {"text": "hello"})
    asking = {"type": "user", "name": "Boss", "email": "boss@example.com", "is_your_user": False}
    waiting = {"conversation": {"type": "group", "id": group.public_id, "name": "Alpha"}, "from": asking}
    assert await wake(visitor, helper.key) == (200, {"wake": True, "unread": 1, "next": waiting})
    # Asking again offers nothing and confirms nothing.
    assert await wake(visitor, helper.key) == (200, {"wake": True, "unread": 1, "next": waiting})
    await world.take(helper)
    # A run is at work on it: no second one for the same conversation.
    assert await wake(visitor, helper.key) == (200, {"wake": False, "unread": 1, "next": None})
    fake_clock.advance(minutes=11)
    assert await wake(visitor, helper.key) == (200, {"wake": True, "unread": 1, "next": waiting})


async def test_wake_tells_what_the_computer_is_called(browser: OpenBrowser, world: World) -> None:
    helper = await world.standing(await world.user("boss", admin=True))
    visitor = await browser(None)

    async def told(**query: str) -> str | None:
        assert (await wake(visitor, helper.key, **query))[0] == 200
        return (await world.row(helper)).host_name

    assert await told() is None and await told(host="orion.example.com.") == "orion.example.com"
    # A script from before, or something that is no name: the last one stays, and the answer is the same.
    for odd in ({}, {"host": ""}, {"host": "$(hostname)"}, {"host": "localhost"}, {"host": "x" * 5000}):
        assert await told(**odd) == "orion.example.com"
    assert await told(host="other") == "other"
    # Without its key nobody names it.
    assert (await wake(visitor, "ak_22222222" + "x" * 43, host="evil"))[0] == 401
    assert (await world.row(helper)).host_name == "other"


async def test_wake_names_one_conversation_at_a_time(browser: OpenBrowser, world: World) -> None:
    """One person's request must not share an unattended run with another's."""
    boss, ann_user = await world.user("boss", admin=True), await world.user("ann")
    group = await world.group(boss)
    helper = await world.standing(boss, group)
    agent = await world.agent(ann_user, group, name="worker", brand="codex")
    visitor = await browser(None)

    # What agents tell the whole group neither reaches it nor starts a run.
    await world.send(agent, group, "to everybody")
    assert await wake(visitor, helper.key) == (200, {"wake": False, "unread": 0, "next": None})

    await world.send(agent, group, "to the public agent", to=helper.public_id)
    await world.do(messages.send_directly, ann_user.id, helper.public_id, "in private")
    _, first = await wake(visitor, helper.key)
    assert (first["wake"], first["unread"]) == (True, 2)
    assert first["next"]["conversation"] == {"type": "group", "id": group.public_id, "name": "Alpha"}
    # An agent's request: who owns it is a name, never an address.
    assert first["next"]["from"] == {
        "type": "agent",
        "id": agent.public_id,
        "name": "worker",
        "brand": "codex",
        "is_lead": False,
        "owner_name": "Ann",
    }
    await world.take(helper)
    _, second = await wake(visitor, helper.key)
    assert second["next"]["conversation"] == {"type": "private", "with": "ann@example.com"}
    assert second["next"]["from"] == {"type": "user", "name": "Ann", "email": "ann@example.com", "is_your_user": False}
    assert second["wake"] is True


async def test_the_script_reads_the_beginning_of_the_answer(browser: OpenBrowser, world: World) -> None:
    """`wake` comes first, so that no name in the rest can be taken for it."""
    boss = await world.user("boss", admin=True)
    helper = await world.standing(boss)
    visitor = await browser(None)
    headers = {"authorization": f"Bearer {helper.key}"}
    assert (await visitor.http.get("/api/agent/wake", headers=headers)).text.startswith('{"wake":false,')
    await world.do(messages.send_directly, boss.id, helper.public_id, 'so I said {"wake":true')
    assert (await visitor.http.get("/api/agent/wake", headers=headers)).text.startswith('{"wake":true,')


async def test_wake_is_refused(browser: OpenBrowser, world: World) -> None:
    user = await world.user()
    agent = await world.agent(user, await world.group(user))
    visitor = await browser(None)
    for header, code in (
        (None, "KEY_REQUIRED"),
        ("Basic abc", "KEY_REQUIRED"),
        ("Bearer ", "KEY_REQUIRED"),
        ("Bearer nonsense", "INVALID_KEY"),
        ("Bearer ak_22222222" + "x" * 43, "INVALID_KEY"),
        # The key of a session belongs into its context, not into a file.
        (f"Bearer {agent.key}", "INVALID_KEY"),
    ):
        answer = await visitor.http.get("/api/agent/wake", headers={"authorization": header} if header else {})
        assert (answer.status_code, answer.json()["error"]["code"]) == (401, code)
        # For an agent: in English.
        assert answer.json()["error"]["message"].isascii()
        assert agent.key not in answer.text
