"""Computers that open agents (section 17), played by a launcher of the tests: letting one in, what it is told and tells, the
press and the queue, new ones, closing, and the end of its key."""

import asyncio
import hashlib
import json
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI
from sqlalchemy import update

from app import clock, ids, launcher_routes
from app.errors import Code, DomainError
from app.models import Agent, Launcher, LaunchRun, User
from app.services import calls, connect_codes, group_people, groups, invites, members, oplog, presence
from app.services import waits as waiting
from app.services.identity import Credentials
from app.settings import Settings
from tests.api.conftest import OpenBrowser
from tests.api.launcher import CLAUDE, Desk, FakeLauncher, NewLauncher, as_agent, let_in, run_by_name, waits
from tests.support import FakeClock, TestAgent, World, refused

INVALID = Code.INVALID_CONNECT_CODE


@pytest.fixture(autouse=True)
def _short_polls(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(launcher_routes, "HOLD_SECONDS", 0.0)


# --- letting it in ---


async def test_a_computer_is_let_in_with_the_code_of_its_terminal(
    world: World, browser: OpenBrowser, launcher: NewLauncher
) -> None:
    user = await world.user()
    ann, bob = await browser(user), await browser(await world.user("bob"))
    boss = await browser(await world.user("boss", admin=True))
    one = launcher(computer="web.local")
    asked = await one.pair(await world.connect_code(user))
    assert (asked["status"], set(asked)) == ("pending", {"status", "launcher_id", "approval_code", "expires_at"})
    lid, code = asked["launcher_id"], asked["approval_code"]
    # Once more, as after a lost answer: no second card.
    assert await one.pair("") == asked == await one.ok("GET", "pair")
    await one.refused(401, "LAUNCHER_UNKNOWN", "POST", "poll", {"protocol": 1})

    [card] = (await ann.get("/todo"))["launchers"]
    assert code in card.pop("codes") and card["same_network"] is True and card["source"] is None
    assert (card["id"], card["computer"], card["system"]) == (lid, "web.local", {"os": "linux", "version": "24.04"})
    assert (await ann.get("/chats"))["todo_count"] == 1 and (await ann.get("/launchers"))["items"] == []
    for other in (bob, boss):
        assert (await other.get("/todo"))["launchers"] == []
        await other.refused(404, "LAUNCHER_NOT_FOUND", "POST", f"/launchers/{lid}/approve", {"code": code})
        await other.refused(404, "LAUNCHER_NOT_FOUND", "POST", f"/launchers/{lid}/reject")

    await ann.post(f"/launchers/{lid}/approve", {"code": code.lower()})
    assert await one.ok("GET", "pair") == {"status": "active", "launcher_id": lid, "account": "ann@example.com"}
    assert (await ann.refused(409, "JOIN_CLOSED", "POST", f"/launchers/{lid}/approve", {"code": code}))["status"] == "active"
    assert await one.poll() == [] and one.mark
    [found] = (await ann.get("/launchers"))["items"]
    assert (found["name"], found["online"], found["agents"]) == ("web.local", True, [])
    for other in (bob, boss):
        assert (await other.get("/launchers"))["items"] == []
        await other.refused(404, "LAUNCHER_NOT_FOUND", "PATCH", f"/launchers/{lid}", {"name": "mine"})
        await other.refused(404, "LAUNCHER_NOT_FOUND", "DELETE", f"/launchers/{lid}")
    await ann.patch(f"/launchers/{lid}", {"name": "The big one"})
    await ann.refused(422, "INVALID_INPUT", "PATCH", f"/launchers/{lid}", {"name": " "})
    # Another computer that calls itself alike is told apart.
    second = launcher(computer="web.local")
    await let_in(world, ann, user, second)
    third = launcher(computer="web.local")
    await let_in(world, ann, user, third)
    assert [one["name"] for one in (await ann.get("/launchers"))["items"]] == ["The big one", "web.local", "web.local 2"]


async def test_a_wrong_tap_or_no_tap_lets_nobody_in(
    world: World, browser: OpenBrowser, launcher: NewLauncher, fake_clock: FakeClock
) -> None:
    user = await world.user()
    ann = await browser(user)
    one = launcher()
    asked = await one.pair(await world.connect_code(user))
    [card] = (await ann.get("/todo"))["launchers"]
    wrong = next(code for code in card["codes"] if code != asked["approval_code"])
    await ann.refused(409, "WRONG_CODE", "POST", f"/launchers/{asked['launcher_id']}/approve", {"code": wrong})
    assert (await one.ok("GET", "pair"))["status"] == "rejected"
    await one.refused(401, "LAUNCHER_UNKNOWN", "POST", "report", one.state())
    # It may ask again with the same key, and is turned away again.
    again = await one.pair(await world.connect_code(user))
    assert again["status"] == "pending" and again["approval_code"] != asked["approval_code"]
    await ann.post(f"/launchers/{again['launcher_id']}/reject")
    assert (await ann.get("/todo"))["launchers"] == [] and (await one.ok("GET", "pair"))["status"] == "rejected"
    last = await one.pair(await world.connect_code(user))
    fake_clock.advance(minutes=31)
    assert (await one.ok("GET", "pair"))["status"] == "expired" and (await ann.get("/todo"))["launchers"] == []
    await ann.refused(409, "JOIN_CLOSED", "POST", f"/launchers/{last['launcher_id']}/approve", {"code": last["approval_code"]})
    await world.sweep()
    assert (await one.ok("GET", "pair"))["status"] == "expired"


async def test_what_is_refused_before_anybody_sees_a_card(
    world: World, browser: OpenBrowser, launcher: NewLauncher, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = await world.user()
    ann, one = await browser(user), launcher()
    await one.refused(422, "CONNECT_CODE_REQUIRED", "POST", "pair", one.hello(""))
    await one.refused(422, "INVALID_CONNECT_CODE", "POST", "pair", one.hello("cc_" + "x" * 30))
    await one.refused(422, "INVALID_CONNECT_CODE", "POST", "pair", one.hello(await world.connect_code(user, public=True)))
    await one.refused(422, "INVALID_INPUT", "POST", "pair", {"connect_code": "x"})
    await one.refused(409, "LAUNCHER_TOO_OLD", "POST", "pair", one.hello("x") | {"protocol": 0})
    for key in ("ak_abc", "lk_short", "none"):
        answer = await one.call("POST", "pair", one.hello("x"), key=key)
        assert (answer.status_code, answer.json()["error"]["code"]) == (401, "LAUNCHER_UNKNOWN")
    too_much = await one.http.post(
        "/api/agent/launcher/pair", content=b"x" * (256 * 1024 + 1), headers={"Authorization": f"Bearer {one.key}"}
    )
    assert too_much.status_code == 413
    assert (await ann.get("/todo"))["launchers"] == []
    monkeypatch.setattr(settings, "launchers_per_user", 1)
    await let_in(world, ann, user, one)
    full = launcher()
    assert (await full.refused(409, "TOO_MANY_LAUNCHERS", "POST", "pair", full.hello(await world.connect_code(user))))[
        "limit"
    ] == 1
    monkeypatch.setattr(settings, "joins_per_ip", 1)
    far = launcher(ip="203.0.113.9")
    await far.refused(422, "INVALID_CONNECT_CODE", "POST", "pair", far.hello("cc_" + "x" * 30))
    assert (await far.refused(429, "RATE_LIMITED", "POST", "pair", far.hello("cc_" + "x" * 30)))["retry_after"] > 0


async def test_a_new_connect_code_turns_away_who_still_waits(world: World, browser: OpenBrowser, launcher: NewLauncher) -> None:
    user = await world.user()
    ann = await browser(user)
    inside, waiting = launcher(), launcher()
    await let_in(world, ann, user, inside)
    await waiting.pair(await world.connect_code(user))
    await ann.post("/connect/code")
    assert (await waiting.ok("GET", "pair"))["status"] == "rejected" and await inside.poll() == []


# --- what it is told and tells ---


async def test_it_is_told_of_its_users_agents_by_a_tag_alone(desk: Desk, browser: OpenBrowser, launcher: NewLauncher) -> None:
    world, one = desk.world, desk.launcher
    bob = await world.user("bob")
    other = await world.agent(bob, desk.group, name="bobs", session_id="s-bobs")
    before = one.mark
    assert set(one.listed.values()) == {agent.public_id for agent in desk.agents}
    assert await one.poll() == [] and one.mark == before
    # What is no agent of this user is not taken, whoever it is said to be.
    said = one.state()
    said["agents"].append({"agent_id": other.public_id, "state": "open", "folder": "secret"})
    await one.ok("POST", "report", said)
    assert [entry["agent"]["name"] for entry in (await desk.computer())["agents"]] == ["api", "docs", "web"]
    # A new one changes the list; a removed one leaves it.
    await world.agent(desk.user, desk.group, name="new", brand="codex", session_id="s-new")
    await one.poll()
    assert one.mark != before and one.tag(one.has("s-new", "codex")) in one.listed
    await world.do(members.remove_agent, desk.user.id, desk.agents[0].public_id)
    await one.poll()
    assert desk.agents[0].public_id not in one.listed.values()
    # Two launchers of one user do not see the same tags.
    second = launcher(computer="laptop")
    await let_in(world, desk.page, desk.user, second)
    assert set(second.listed.values()) == set(one.listed.values()) and not set(second.listed) & set(one.listed)


async def _calls(world: World, agent: TestAgent, number: int) -> str:
    """A tool call, with the id that Claude Code gives it."""
    call = f"toolu_{number:012}"
    await world.do(calls.begin, Credentials(agent_key=agent.key, call=call, brand="claude-code"))
    return call


async def test_a_conversation_is_found_by_the_call_that_stands_in_it(desk: Desk, fake_clock: FakeClock) -> None:
    """After `/clear` the agent goes on in one that the hub does not know, and nobody has to ask it."""
    world, one, api = desk.world, desk.launcher, desk.agents[0]

    async def state() -> str:
        return {e["agent"]["name"]: e["state"] for e in (await desk.computer())["agents"]}["api"]

    was = one.sessions[0]
    was.state = "closed"
    await one.report()
    # A call from before it was seen open is nothing to look for later.
    await _calls(world, api, 9)
    was.state = "open"
    await one.report()
    was.calls.add(await _calls(world, api, 1))
    await one.poll()
    assert one.find == []
    was.state = "closed"
    await one.report()
    await one.poll()
    # It has said nothing since: there is nothing to look for.
    assert one.find == [] and await state() == "closed"
    now = one.has("s-cleared", folder="works/api")
    private = one.has("s-private", folder="works/api")
    fake_clock.advance(seconds=1)
    first = await _calls(world, api, 2)
    await one.poll()
    assert one.find == [{"agent_id": api.public_id, "call": first}]
    # An answer that was lost comes again; one that came does not.
    one.find, one.find_mark = [], None
    await one.poll()
    assert [wanted["call"] for wanted in one.find] == [first]
    assert await one.ok("POST", "poll", {"protocol": 1, "list": one.mark, "find": one.find_mark}) == {"commands": []}
    fake_clock.advance(seconds=1)
    now.calls |= {first, await _calls(world, api, 3)}
    await one.looks()
    assert one.listed[one.tag(now)] == api.public_id and one.tag(private) not in one.listed
    assert await state() == "open" and one.find == []
    # The key was replaced by nobody, and its next call is one like any other.
    await _calls(world, api, 4)
    await one.poll()
    assert one.find == []


async def test_what_is_found_counts_for_the_newest_call_of_ones_own_agent(
    desk: Desk, launcher: NewLauncher, browser: OpenBrowser, fake_clock: FakeClock
) -> None:
    world, one, (api, docs, web) = desk.world, desk.launcher, desk.agents
    strange = launcher(computer="laptop")
    bob = await world.user("bob")
    await let_in(world, await browser(bob), bob, strange)
    for session in one.sessions:
        session.state = "closed"
    await one.report()
    old = await _calls(world, api, 1)
    fake_clock.advance(seconds=1)
    call = await _calls(world, api, 2)
    other = one.has("s-other")
    session = hashlib.sha256(b"claude-code:s-other").hexdigest()
    found = {"agent_id": api.public_id, "call": call, "session": session}
    await strange.report(found=[found])
    await strange.poll()
    assert strange.find == []
    for wrong in ({"call": old}, {"agent_id": "a-nobody1"}, {"agent_id": docs.public_id}):
        await one.report(found=[found | wrong])
    await one.report(found=[found | {"session": "s-other"}, {"agent_id": api.public_id}])
    # Another agent is in that conversation: it stays where it was.
    await one.report(found=[found | {"session": hashlib.sha256(b"claude-code:s-web").hexdigest()}])
    await one.poll()
    assert one.tag(other) not in one.listed and one.listed[one.tag(one.sessions[2])] == web.public_id
    await one.report(found=[found])
    await one.poll()
    assert one.listed[one.tag(other)] == api.public_id


async def test_an_agent_that_the_hub_knew_in_no_conversation_is_found(desk: Desk, fake_clock: FakeClock) -> None:
    """It joined without its session id. Only while a launcher is there to look; one that is open on another computer is not
    looked for, nor is one that is removed."""
    world, one, api = desk.world, desk.launcher, desk.agents[0]
    new = await world.agent(desk.user, desk.group, name="new")
    here = one.has("s-new", folder="works/new")
    fake_clock.advance(minutes=3, seconds=1)
    here.calls.add(await _calls(world, new, 1))
    await one.report()
    await one.poll()
    assert one.find == []
    here.calls.add(await _calls(world, new, 2))
    await one.looks()
    assert one.listed[one.tag(here)] == new.public_id
    one.sessions[0].state = "closed"
    await one.report()
    await _calls(world, api, 3)
    await one.poll()
    assert [wanted["agent_id"] for wanted in one.find] == [api.public_id]
    await desk.page.post(f"/agents/{api.public_id}/remove")
    await one.poll()
    assert one.find == [] and one.find_mark is None


async def test_what_it_tells_is_shown_to_its_user(desk: Desk) -> None:
    desk.launcher.folders.append({"id": "no good", "label": "x"})
    desk.launcher.sessions[0].waits_for = "a new word"
    key = "lk_" + "A" * 43
    desk.launcher.sessions[1].folder = f"works/{key}"
    await desk.launcher.report(more_folders=True, unheard_of=[1])
    found = await desk.computer()
    [claude, codex] = found["clis"]
    assert claude["models"][1] == {"id": "claude-haiku-4-5", "label": "Haiku 4.5", "efforts": [], "older": True}
    assert (claude["new_why"], codex["new_why"]) == (None, "not_supported")
    assert found["folders"] == [{"id": "f-site", "label": "works/site"}, {"id": "f-docs", "label": "works/docs"}]
    assert found["more_folders"] is True and found["settings"]["new"] == "folders"
    api, docs, _ = found["agents"]
    assert (api["state"], api["folder"], api["folder_id"], api["waits_for"]) == ("cut", "works/api", "f-api", "other")
    assert docs["folder"] is None and key not in str(found)
    # One that starts without asking for permissions opens nothing until that was allowed there.
    await desk.launcher.report(clis=[CLAUDE | {"skips_permissions": "refused"}])
    found = await desk.computer()
    assert (found["clis"][0]["new"], found["clis"][0]["new_why"]) == (False, "skips_permissions")
    assert {entry["barred"] for entry in found["agents"]} == {"SKIPS_PERMISSIONS"}
    refusal = await desk.page.refused(
        409, "NOT_LAUNCHABLE", "POST", f"/launchers/{desk.lid}/restore", {"agent_ids": [desk.agents[0].public_id]}
    )
    assert refusal["why"] == "SKIPS_PERMISSIONS"


async def test_agents_that_it_cannot_find_are_named(desk: Desk) -> None:
    world = desk.world
    lost = await world.agent(desk.user, desk.group, name="lost")
    await world.agent(desk.user, desk.group, name="of codex", brand="codex")
    assert [one["name"] for one in (await desk.computer())["unknown"]] == ["lost"]
    async with world.db.transaction() as session:
        await session.execute(update(Agent).where(Agent.id == lost.id).values(host_name="elsewhere"))
    assert (await desk.computer())["unknown"] == []


# --- after a reboot ---


async def test_one_press_brings_back_what_was_cut_off_two_at_a_time(desk: Desk) -> None:
    world, one, page = desk.world, desk.launcher, desk.page
    api, docs, web = desk.agents
    todo = await page.get("/todo")
    [card] = todo["cut_off"]
    assert card["launcher"] == {"id": desk.lid, "name": "web"} and card["closed"] == []
    assert [entry["agent"]["name"] for entry in card["agents"]] == ["api", "docs", "web"]
    # Here, and not among the offline ones as well.
    assert todo["offline_agents"] == [] and (await page.get("/chats"))["todo_count"] == 1

    await desk.restore()
    await desk.restore()  # twice is once
    first = await one.poll()
    assert [(c["do"], c["agent_id"]) for c in first] == [("resume", api.public_id), ("resume", docs.public_id)]
    assert set(first[0]) == {"run", "do", "agent_id"}
    assert await one.poll() == []
    assert {name: run["state"] for name, run in (await desk.runs()).items()} == {"api": "sent", "docs": "sent", "web": "asked"}

    await one.opens(first[0])
    assert await one.poll() == []  # open, and its conversation is still being read
    assert (await desk.runs())["api"]["listening"] is False
    await waits(world, api)
    assert (await desk.runs())["api"]["listening"] is True
    [third] = await one.poll()
    assert third["agent_id"] == web.public_id
    await one.says(first[1]["run"], "failed", "FOLDER_GONE")
    await one.opens(third)
    await waits(world, web)
    assert (await desk.runs())["docs"]["error"] == "FOLDER_GONE"
    [card] = (await page.get("/todo"))["cut_off"]
    assert [(entry["agent"]["name"], entry["run"]["state"]) for entry in card["agents"]] == [
        ("api", "open"),
        ("docs", "failed"),
        ("web", "open"),
    ]
    # The last one is opened by hand.
    one.sessions[1].state = "open"
    await one.report()
    await waits(world, docs)
    assert (await page.get("/todo"))["cut_off"] == []
    await world.sweep()
    await world.go_offline(*desk.agents)
    assert (await page.get("/todo"))["cut_off"] == []


async def test_a_command_is_given_again_until_it_is_named(desk: Desk, fake_clock: FakeClock) -> None:
    await desk.restore(desk.agents[0])
    [command] = await desk.launcher.poll()
    assert await desk.launcher.poll() == []
    fake_clock.advance(seconds=11)
    assert await desk.launcher.poll() == [command]
    await desk.launcher.says(command["run"], "starting")
    fake_clock.advance(seconds=11)
    assert await desk.launcher.poll() == []


async def test_who_is_there_already_is_not_opened(desk: Desk) -> None:
    await desk.restore()
    await waits(desk.world, desk.agents[0], desk.agents[1])
    [command] = await desk.launcher.poll()
    assert command["agent_id"] == desk.agents[2].public_id
    assert (await run_by_name(desk, "api")).error == "ALREADY_OPEN"


async def test_one_that_was_just_closed_is_opened_again_and_waits_anew(desk: Desk, fake_clock: FakeClock) -> None:
    """The last poll of its task is seconds old. It counts neither as a wait from after the end, however long the others there
    have been as they are, nor as one that makes the next wait a second one."""
    world, one, docs = desk.world, desk.launcher, desk.agents[1]

    async def waits_as_a_task() -> object:
        caller = await world.do(calls.begin, Credentials(agent_key=docs.key), waiting=True)
        return await world.do(waiting.open_task, caller)

    for session in one.sessions:
        session.state = "open"
    await one.report()
    fake_clock.advance(minutes=1)
    assert isinstance(await waits_as_a_task(), waiting.TaskView)
    assert isinstance(await waits_as_a_task(), waiting.AlreadyWaiting)
    fake_clock.advance(seconds=1)
    one.sessions[1].state = "closed"
    await one.report()
    await desk.restore(docs)
    [command] = await one.poll()
    assert (command["do"], command["agent_id"]) == ("resume", docs.public_id)
    assert (await desk.runs())["docs"]["state"] == "sent"
    assert isinstance(await waits_as_a_task(), waiting.TaskView)


async def test_the_rest_can_be_taken_back(desk: Desk) -> None:
    await desk.restore()
    await desk.launcher.poll()
    await desk.page.post(f"/launchers/{desk.lid}/take-back")
    states = {name: run and run["state"] for name, run in (await desk.runs()).items()}
    assert states == {"api": "sent", "docs": "sent", "web": None}
    await desk.restore(desk.agents[2])
    assert (await desk.runs())["web"]["state"] == "asked"


async def test_late_is_never(desk: Desk, fake_clock: FakeClock) -> None:
    await desk.restore()
    await desk.launcher.poll()
    fake_clock.advance(minutes=6)
    await desk.world.sweep()
    assert {name: run["state"] for name, run in (await desk.runs()).items()} == {
        "api": "unsure",
        "docs": "unsure",
        "web": "asked",
    }
    fake_clock.advance(minutes=10)
    await desk.world.sweep()
    assert (await run_by_name(desk, "web")).error == "EXPIRED"
    fake_clock.advance(minutes=5)
    await desk.world.sweep()
    lost = await run_by_name(desk, "api")
    assert (lost.state, lost.error) == ("failed", "CANNOT_TELL")
    # A word of it after all.
    await desk.launcher.says(lost.public_id, "open")
    assert (await run_by_name(desk, "api")).state == "open"


async def test_a_computer_that_is_away(desk: Desk, browser: OpenBrowser, fake_clock: FakeClock) -> None:
    page = desk.page
    fake_clock.advance(minutes=4)
    await desk.page.refused(409, "LAUNCHER_AWAY", "POST", f"/launchers/{desk.lid}/restore", {"agent_ids": ["a-22222222"]})
    todo = await page.get("/todo")
    assert todo["cut_off"] == [] and todo["offline_agents"] == [] and (await desk.computer())["online"] is False
    fake_clock.advance(days=7)
    page = await browser(desk.user)  # the cookie of then is too old
    assert len((await page.get("/todo"))["offline_agents"]) == 3


async def test_not_needed_any_more(desk: Desk) -> None:
    api, docs, web = desk.agents
    await desk.page.post(f"/launchers/{desk.lid}/dismiss", {"agent_ids": [api.public_id, docs.public_id]})
    todo = await desk.page.get("/todo")
    assert [entry["agent"]["name"] for entry in todo["cut_off"][0]["agents"]] == ["web"]
    assert sorted(one["name"] for one in todo["offline_agents"]) == ["api", "docs"]
    await desk.page.post(f"/launchers/{desk.lid}/dismiss", {"agent_ids": [web.public_id]})
    assert (await desk.page.get("/todo"))["cut_off"] == []
    # Cut off once more.
    desk.launcher.sessions[0].state = "open"
    await desk.launcher.report()
    desk.launcher.boot()
    await desk.launcher.report()
    [card] = (await desk.page.get("/todo"))["cut_off"]
    assert [entry["agent"]["name"] for entry in card["agents"]] == ["api"]


# --- new ones ---


async def test_a_new_one_joins_with_the_invitation_of_its_run(desk: Desk, browser: OpenBrowser) -> None:
    world, one, page = desk.world, desk.launcher, desk.page
    await desk.start(model="claude-opus-5-6", effort="xhigh", remote_control=False)
    [coming] = (await desk.computer())["coming"]
    group = {"id": desk.group.public_id, "name": "Alpha"}
    assert {name: coming[name] for name in ("name", "cli", "group", "folder")} == {
        "name": "tests",
        "cli": "claude-code",
        "group": group,
        "folder": "works/site",
    }
    [command] = await one.poll()
    join = command.pop("join")
    run = command.pop("run")
    assert command == {
        "do": "start",
        "cli": "claude-code",
        "name": "tests",
        "folder": "f-site",
        "remote_control": False,
        "model": "claude-opus-5-6",
        "effort": "xhigh",
    }
    assert (join["group"], join["address"]) == (desk.group.public_id, "ann@example.com")
    creds = Credentials(session_id="s-tests", brand="claude-code")
    wanted = {"email": join["address"], "code": join["code"], "group_ref": join["group"]}
    new = await world.do(invites.join, creds, **wanted)
    assert new.name == "tests"
    # Its first answer was lost: the same conversation gets it again, and nobody else.
    assert (await world.do(invites.join, creds, **wanted)).caller.agent_id == new.caller.agent_id
    with pytest.raises(DomainError):
        await world.do(invites.join, Credentials(session_id="s-else", brand="claude-code"), **wanted)
    await one.poll()
    one.has("s-tests", folder="works/site")
    await one.says(run, "open")
    await waits(world, await as_agent(world, new))
    found = await desk.computer()
    assert found["coming"] == []
    entry = next(entry for entry in found["agents"] if entry["agent"]["name"] == "tests")
    assert (entry["run"]["listening"], entry["folder_id"]) == (True, "f-site")
    said = [m["event"] for m in (await page.get(f"/groups/{desk.group.public_id}/messages"))["items"] if m["kind"] == "system"]
    assert (said[0]["type"], said[0]["agent"], said[0]["by"], said[0]["inviter"]) == ("joined", "tests", "Ann", None)


async def test_one_that_an_administrator_removed_comes_back_without_its_old_invitation(desk: Desk) -> None:
    """Its run goes on, for its window stays open."""
    world, one = desk.world, desk.launcher
    await desk.start()
    [command] = await one.poll()
    creds = Credentials(session_id="s-tests", brand="claude-code")
    wanted = {"email": "ann@example.com", "code": command["join"]["code"], "group_ref": desk.group.public_id}
    new = await as_agent(world, await world.do(invites.join, creds, **wanted))
    await world.do(members.remove_agent, (await world.user("root", admin=True)).id, new.public_id)
    await world.approve(desk.user.id, await world.join_id(await world.request(desk.user, desk.group, "tests", creds)))
    async with refused(INVALID):
        await world.do(invites.join, creds, **wanted)
    # Not named by a report yet: it is given out again, with a code that is good for nothing.
    async with world.db.transaction() as session:
        await session.execute(update(LaunchRun).values(given_at=None))
    [again] = await one.poll()
    assert again["run"] == command["run"]
    async with refused(INVALID):
        await world.do(invites.join, Credentials(brand="claude-code"), **(wanted | {"code": again["join"]["code"]}))


async def test_what_ends_the_invitation_of_a_run(desk: Desk, fake_clock: FakeClock, settings: Settings) -> None:
    world, one = desk.world, desk.launcher

    async def started(name: str) -> dict[str, Any]:
        await desk.start(name=name)
        [command] = [c for c in await one.poll() if c.get("name") == name]
        join = command["join"]
        return {"run": command["run"], "email": join["address"], "code": join["code"], "group_ref": join["group"]}

    async def joins(what: dict[str, Any]) -> bool:
        try:
            await world.do(invites.join, Credentials(brand="claude-code"), **{k: v for k, v in what.items() if k != "run"})
        except DomainError as error:
            assert error.code == INVALID, error
            return False
        return True

    failed = await started("failed")
    await one.says(failed["run"], "failed", "CLI_MISSING")
    assert not await joins(failed)
    other = await world.group(desk.user, "Beta")
    elsewhere = await started("elsewhere")
    assert not await joins(elsewhere | {"group_ref": other.public_id}) and await joins(elsewhere)
    late = await started("late")
    fake_clock.advance(minutes=settings.agent_invite_minutes + 1)
    assert not await joins(late)
    await one.report()
    renewed = await started("renewed")
    await world.do(connect_codes.replace, desk.user.id)
    assert not await joins(renewed)
    # And one that was not fetched yet is not given out after that.
    await one.says(renewed["run"], "closed")
    await one.says(late["run"], "closed")
    await one.says(elsewhere["run"], "closed")
    await desk.start(name="first")
    await world.do(connect_codes.replace, desk.user.id)
    assert await one.poll() == []
    assert (await desk.computer())["coming"][-1]["run"]["error"] == "EXPIRED"


@pytest.mark.parametrize(("there", "asked", "sent"), [(True, None, True), (True, False, False), (False, True, False)])
async def test_remote_control_is_never_more_than_the_computer_allows(
    desk: Desk, there: bool, asked: bool | None, sent: bool
) -> None:
    await desk.start(remote_control=asked)
    # Also where it is turned off after the press.
    desk.launcher.settings["remote_control"] = there
    await desk.launcher.report()
    [command] = await desk.launcher.poll()
    assert command["remote_control"] is sent


async def test_where_a_new_one_may_be_opened(desk: Desk, browser: OpenBrowser, launcher: NewLauncher) -> None:
    page, api = desk.page, desk.agents[0]
    at = f"/launchers/{desk.lid}/start"
    body: dict[str, Any] = {"group_id": desk.group.public_id, "cli": "claude-code", "name": "tests"}

    async def why(**more: Any) -> str:
        return (await page.refused(409, "NOT_LAUNCHABLE", "POST", at, body | more))["why"]

    await desk.start(folder_id=None, beside_agent_id=api.public_id)
    [command] = await desk.launcher.poll()
    assert command["beside"] == api.public_id and not {"folder", "model", "effort"} & set(command)
    assert command["remote_control"] is True
    assert await why(folder_id="f-none") == "FOLDER_NOT_ALLOWED"
    assert await why(cli="codex", folder_id="f-site") == "NOT_SUPPORTED"
    await page.refused(422, "INVALID_INPUT", "POST", at, body)
    await page.refused(422, "INVALID_INPUT", "POST", at, body | {"folder_id": "f-site", "beside_agent_id": api.public_id})
    await page.refused(422, "INVALID_INPUT", "POST", at, body | {"folder_id": "f-site", "name": "a@example.com"})
    for model, effort in (("claude-haiku-4-5", "high"), ("claude-opus-5-6", "max"), ("gpt", None), (None, "xhigh")):
        words = {k: v for k, v in (("model", model), ("effort", effort)) if v}
        await page.refused(422, "INVALID_INPUT", "POST", at, body | {"folder_id": "f-site"} | words)
    bob = await desk.world.user("bob")
    hidden = await desk.world.group(bob, "Hidden", private=True)
    await page.refused(404, "GROUP_NOT_FOUND", "POST", at, body | {"folder_id": "f-site", "group_id": hidden.public_id})
    theirs = await desk.world.agent(bob, desk.group, name="bobs", session_id="s-bobs")
    assert await why(beside_agent_id=theirs.public_id) == "NOT_SEEN_HERE"
    await (await browser(bob)).refused(404, "LAUNCHER_NOT_FOUND", "POST", at, body | {"folder_id": "f-site"})
    # Of one that is closed only an allowed folder; where it was cut off it was open a moment ago.
    session = desk.launcher.sessions[0]
    for state, folder, barred in (
        ("closed", "works/taxes", True),
        ("closed", "works/site", False),
        ("cut", "works/taxes", False),
    ):
        session.state, session.folder = state, folder
        await desk.launcher.report()
        if barred:
            assert await why(beside_agent_id=api.public_id) == "FOLDER_NOT_ALLOWED"
        else:
            await desk.start(folder_id=None, beside_agent_id=api.public_id)
    desk.launcher.settings["new"] = "same-folder"
    await desk.launcher.report()
    assert await why(folder_id="f-site") == "NOT_ALLOWED_HERE"
    desk.launcher.settings["new"] = "no"
    await desk.launcher.report()
    assert await why(beside_agent_id=api.public_id) == "NOT_ALLOWED_HERE"


async def test_presses_have_a_limit(desk: Desk, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "launches_per_hour", 2)
    await desk.restore()
    await desk.start()
    at = f"/launchers/{desk.lid}/restore"
    assert (await desk.page.refused(429, "RATE_LIMITED", "POST", at, {"agent_ids": [desk.agents[0].public_id]}))["retry_after"]


# --- closing ---


async def test_closing_what_was_opened_and_nothing_else(desk: Desk, browser: OpenBrowser, fake_clock: FakeClock) -> None:
    one, page = desk.launcher, desk.page
    await desk.restore(desk.agents[0], desk.agents[1])
    first, second = await one.poll()
    await one.opens(first)
    await one.opens(second)
    bob = await browser(await desk.world.user("bob"))
    await bob.refused(404, "LAUNCH_NOT_FOUND", "POST", f"/runs/{first['run']}/stop")
    await page.post(f"/runs/{first['run']}/stop")
    await page.post(f"/runs/{first['run']}/stop")
    assert await one.poll() == [{"run": first["run"], "do": "stop"}]
    assert (await desk.runs())["api"]["state"] == "closing"
    fake_clock.advance(seconds=11)
    assert await one.poll() == [{"run": first["run"], "do": "stop"}]
    one.sessions[0].state = "closed"
    await one.says(first["run"], "closed")
    assert (await desk.runs())["api"] is None and await one.poll() == []
    # Its user removes an agent: what was opened of it goes, and says so to nobody else.
    await desk.world.do(members.remove_agent, desk.user.id, desk.agents[1].public_id)
    assert await one.poll() == [{"run": second["run"], "do": "stop"}]


async def test_what_has_ended_may_be_open_after_all(desk: Desk) -> None:
    """After `/clear` the agent goes on in a new conversation; or a terminal was slow."""
    one = desk.launcher
    await desk.restore(desk.agents[0], desk.agents[1])
    first, second = await one.poll()
    await one.says(first["run"], "open")
    await one.says(first["run"], "closed")
    await one.says(second["run"], "failed", "FAILED")
    await one.says(first["run"], "open")
    await one.says(second["run"], "open")
    runs = await desk.runs()
    assert [(runs[name]["state"], runs[name]["error"]) for name in ("api", "docs")] == [("open", None)] * 2
    await desk.page.post(f"/runs/{first['run']}/stop")
    await one.says(first["run"], "open")  # not closed yet
    assert await one.poll() == [{"run": first["run"], "do": "stop"}]
    await one.says(second["run"], "closed")
    await desk.world.do(members.remove_agent, desk.user.id, desk.agents[1].public_id)
    await one.says(second["run"], "open")
    assert {"run": second["run"], "do": "stop"} in await one.poll()


async def test_the_key_ends_with_or_without_what_it_opened(
    desk: Desk, world: World, launcher: NewLauncher, browser: OpenBrowser
) -> None:
    page, one = desk.page, desk.launcher
    await desk.restore()
    [first, _] = await one.poll()
    await one.opens(first)
    await page.delete(f"/launchers/{desk.lid}", close="true")
    for method, path, body in (("POST", "poll", {"protocol": 1}), ("POST", "report", one.state()), ("GET", "pair", None)):
        assert (await one.refused(401, "LAUNCHER_REVOKED", method, path, body))["close"] is True
    await one.refused(401, "LAUNCHER_REVOKED", "POST", "pair", one.hello(await world.connect_code(desk.user)))
    assert (await page.get("/launchers"))["items"] == [] and (await page.get("/todo"))["cut_off"] == []
    assert len((await page.get("/todo"))["offline_agents"]) == 3
    other = launcher()
    lid = await let_in(world, page, desk.user, other)
    assert (await other.call("DELETE", "pair")).status_code == 204
    assert (await other.refused(401, "LAUNCHER_REVOKED", "POST", "poll", {"protocol": 1}))["close"] is False
    await page.refused(404, "LAUNCHER_NOT_FOUND", "DELETE", f"/launchers/{lid}")
    gone = launcher()
    await gone.pair(await world.connect_code(desk.user))
    await gone.ok("DELETE", "pair")
    assert (await page.get("/todo"))["launchers"] == [] and (await gone.ok("GET", "pair"))["status"] == "expired"


async def test_while_its_user_is_disabled_the_key_rests(desk: Desk) -> None:
    async with desk.world.db.transaction() as session:
        await session.execute(update(User).where(User.id == desk.user.id).values(status="disabled"))
    answer = await desk.launcher.call("POST", "poll", {"protocol": 1})
    assert answer.status_code == 403
    async with desk.world.db.transaction() as session:
        await session.execute(update(User).where(User.id == desk.user.id).values(status="active"))
    assert await desk.launcher.poll() == []


# --- the log and the poll ---


async def test_the_log_is_for_its_user_alone(desk: Desk, browser: OpenBrowser) -> None:
    await desk.restore(desk.agents[0])
    await desk.start()
    first, second = await desk.launcher.poll()
    await desk.launcher.opens(first)
    await desk.launcher.says(second["run"], "failed", "LIMIT")
    await desk.page.post(f"/runs/{first['run']}/stop")
    await desk.launcher.says(first["run"], "closed")
    await desk.page.delete(f"/launchers/{desk.lid}")
    rows = [op for op in (await desk.page.get("/ops"))["items"] if op["action"].startswith("launch")]
    assert [(op["action"], op["detail"].get("error")) for op in reversed(rows)] == [
        ("launcher_paired", None),
        ("launch_asked", None),
        ("launch_asked", None),
        ("launch_opened", None),
        ("launch_failed", "LIMIT"),
        ("launch_closed", None),
        ("launcher_revoked", None),
    ]
    assert all(op["group"] is None for op in rows) and "works/" not in str(rows)
    for who in (await desk.world.user("bob"), await desk.world.user("boss", admin=True)):
        assert not [op for op in (await (await browser(who)).get("/ops"))["items"] if op["action"].startswith("launch")]


async def test_a_held_poll_ends_with_a_press_and_a_newer_one_ends_it(
    world: World, live_app: FastAPI, sessions: Callable[..., Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    user = await world.user()
    page = await sessions(live_app, user)
    desk = await Desk(world, user, page, FakeLauncher(live_app)).fill()
    await desk.launcher.poll()
    monkeypatch.setattr(launcher_routes, "HOLD_SECONDS", 30.0)
    monkeypatch.setattr(launcher_routes, "_LOOK_SELDOM", 30.0)
    older = asyncio.create_task(desk.launcher.poll())
    await asyncio.sleep(0.3)
    newer = asyncio.create_task(desk.launcher.poll())
    assert await asyncio.wait_for(older, 5) == [] and not newer.done()
    async with page.events() as stream:
        await desk.restore(desk.agents[0])
        [command] = await asyncio.wait_for(newer, 5)
        assert command["agent_id"] == desk.agents[0].public_id
        assert (await stream.hint())[0] in ("launcher", "todo")
    await desk.launcher.http.aclose()


async def test_a_held_poll_ends_when_one_calls_that_is_to_be_found(
    world: World, live_app: FastAPI, sessions: Callable[..., Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Nothing changes on that computer then, so its launcher reports nothing by itself."""
    user = await world.user()
    desk = await Desk(world, user, await sessions(live_app, user), FakeLauncher(live_app)).fill()
    one, api = desk.launcher, desk.agents[0]
    one.sessions[0].state = "closed"
    await one.report()
    await one.poll()
    monkeypatch.setattr(launcher_routes, "HOLD_SECONDS", 30.0)
    monkeypatch.setattr(launcher_routes, "_LOOK_SELDOM", 30.0)
    held = asyncio.create_task(one.poll())
    await asyncio.sleep(0.3)
    assert not held.done()
    call = await _calls(world, api, 1)
    await asyncio.wait_for(held, 5)
    assert one.find == [{"agent_id": api.public_id, "call": call}]
    # Asked once; the next call is another one to look for.
    held = asyncio.create_task(one.poll())
    await asyncio.sleep(0.3)
    assert not held.done()
    newer = await _calls(world, api, 2)
    await asyncio.wait_for(held, 5)
    assert [wanted["call"] for wanted in one.find] == [newer]
    await one.http.aclose()


async def test_a_group_that_is_gone_gets_nobody(desk: Desk) -> None:
    other = await desk.world.group(desk.user, "Gone")
    await desk.start(group_id=other.public_id)
    await desk.world.do(groups.delete, oplog.by_user(desk.user.id), other.public_id)
    assert await desk.launcher.poll() == []


# --- what the review of 2027-01-02 found ---


async def _waits_held(world: World, agent: TestAgent) -> None:
    """A held call that is over before anybody looks."""
    ticket = await world.do(waiting.start, agent.id)
    assert ticket is not None
    await world.do(waiting.look, agent.id, clock.now(), ticket, listen_seconds=20)
    await world.do(waiting.finish, agent.id, ticket)


async def _waits_as_task(world: World, agent: TestAgent) -> None:
    caller = await world.do(calls.begin, Credentials(agent_key=agent.key), waiting=True)
    task = await world.do(waiting.open_task, caller)
    assert isinstance(task, waiting.TaskView)
    await world.do(waiting.cancel_task, task.task_id)


@pytest.mark.parametrize("wait", [_waits_held, _waits_as_task], ids=["held", "task"])
@pytest.mark.parametrize("order", ["waits first", "open first"])
async def test_who_waited_once_is_back(
    desk: Desk, fake_clock: FakeClock, wait: Callable[[World, TestAgent], Awaitable[None]], order: str
) -> None:
    """Its user opened it in a terminal. Nobody looked while it waited, and by now it is at work."""
    world, one, (api, docs, web) = desk.world, desk.launcher, desk.agents
    fake_clock.advance(seconds=5)
    for agent, session in zip((api, docs), one.sessions, strict=False):
        if order == "waits first":
            await wait(world, agent)
        session.state = "open"
        await one.report()
        if order == "open first":
            await wait(world, agent)
    fake_clock.advance(seconds=5)
    [missing] = (await desk.page.get("/todo"))["cut_off"]
    assert {entry["agent"]["name"]: entry["back"] for entry in missing["agents"]} == {"api": True, "docs": True, "web": False}
    await wait(world, web)
    assert (await desk.page.get("/todo"))["cut_off"] == []
    await world.sweep()
    fake_clock.advance(hours=1)
    assert (await desk.page.get("/todo"))["cut_off"] == []


async def test_who_was_opened_and_waited_once_is_back(desk: Desk, fake_clock: FakeClock) -> None:
    world, one, docs = desk.world, desk.launcher, desk.agents[1]
    await desk.restore(docs)
    [command] = await one.poll()
    await one.opens(command)
    fake_clock.advance(seconds=1)
    assert not (await desk.runs())["docs"]["listening"]
    await _waits_held(world, docs)
    assert (await desk.runs())["docs"]["listening"]


async def test_the_end_of_a_key_is_no_wait(desk: Desk) -> None:
    """A new key ends the held calls of the old one. That brings nobody back."""
    world, docs = desk.world, desk.agents[1]
    async with world.db.transaction() as session:
        agent = await session.get_one(Agent, docs.id, with_for_update=True)
        await waiting.end_held(session, agent)
    [missing] = (await desk.page.get("/todo"))["cut_off"]
    assert [entry["back"] for entry in missing["agents"]] == [False] * 3
    await _waits_held(world, docs)
    [missing] = (await desk.page.get("/todo"))["cut_off"]
    assert [entry["back"] for entry in missing["agents"]] == [False, True, False]


async def test_a_clock_that_is_ahead(desk: Desk, fake_clock: FakeClock) -> None:
    """What its user lets go stays away, whatever the time is there. Nothing is shown as of later than now."""
    one = desk.launcher
    for session in one.sessions:
        session.state, session.since = "cut", (clock.now() + timedelta(minutes=5)).isoformat()
    await one.report()
    assert all(datetime.fromisoformat(entry["since"]) <= clock.now() for entry in (await desk.computer())["agents"])
    await desk.page.post(f"/launchers/{desk.lid}/dismiss", {"agent_ids": [agent.public_id for agent in desk.agents]})
    for _ in range(3):
        fake_clock.advance(minutes=1)
        await one.report()
        assert (await desk.page.get("/todo"))["cut_off"] == []
    one.boot()
    one.sessions[0].since = (clock.now() + timedelta(minutes=9)).isoformat()
    await one.report()
    [missing] = (await desk.page.get("/todo"))["cut_off"]
    assert [entry["agent"]["name"] for entry in missing["agents"]] == ["api"]


async def test_what_another_computer_has_open_is_not_opened(
    desk: Desk, browser: OpenBrowser, launcher: NewLauncher, fake_clock: FakeClock
) -> None:
    """The same folders are on both."""
    docs = desk.agents[1]
    other = launcher(computer="laptop")
    await let_in(desk.world, desk.page, desk.user, other)
    other.has("s-docs", folder="works/docs")
    await desk.restore(docs)
    await other.report()
    [missing] = (await desk.page.get("/todo"))["cut_off"]
    assert {entry["agent"]["name"]: entry["back"] for entry in missing["agents"]} == {"api": False, "docs": True, "web": False}
    assert await desk.launcher.poll() == []
    assert (await run_by_name(desk, "docs")).error == "ALREADY_OPEN"
    # That one is away: nobody knows.
    fake_clock.advance(minutes=4)
    await desk.launcher.report()
    await desk.restore(docs)
    assert [command["do"] for command in await desk.launcher.poll()] == ["resume"]


async def test_who_called_since_is_not_opened(desk: Desk, fake_clock: FakeClock) -> None:
    """It goes on in a conversation that its launcher has not found yet. What is held from before is no call since."""
    world, (api, docs, _) = desk.world, desk.agents
    fake_clock.advance(seconds=5)
    await _calls(world, docs, 1)
    async with world.db.transaction() as session:
        await presence.touch(session, await session.get_one(Agent, api.id), listen_seconds=20)
    await desk.restore(api, docs)
    [command] = await desk.launcher.poll()
    assert command["agent_id"] == api.public_id
    assert (await run_by_name(desk, "docs")).error == "ALREADY_OPEN"
    # It was long ago: whatever it was is over.
    fake_clock.advance(minutes=31)
    await desk.launcher.report()
    await desk.restore(docs)
    assert docs.public_id in [command.get("agent_id") for command in await desk.launcher.poll()]


async def test_a_command_that_got_lost_is_given_again_for_a_quarter_of_an_hour(desk: Desk, fake_clock: FakeClock) -> None:
    await desk.restore(desk.agents[0])
    [command] = await desk.launcher.poll()
    fake_clock.advance(minutes=6)
    await desk.world.sweep()
    assert (await desk.runs())["api"]["state"] == "unsure"
    assert await desk.launcher.poll() == [command]
    assert await desk.launcher.poll() == []
    fake_clock.advance(minutes=10)
    assert await desk.launcher.poll() == []
    await desk.restore(desk.agents[1])
    [second] = await desk.launcher.poll()
    await desk.launcher.says(second["run"], "starting")
    fake_clock.advance(minutes=6)
    await desk.world.sweep()
    # Named once: the launcher has it.
    assert await desk.launcher.poll() == []


async def test_the_log_names_the_first_opening_and_the_first_end(desk: Desk) -> None:
    one = desk.launcher
    await desk.restore(desk.agents[0], desk.agents[1])
    first, second = await one.poll()
    await one.says(second["run"], "failed", "FAILED")
    for _ in range(3):
        for run in (first, second):
            await one.says(run["run"], "open")
            await one.says(run["run"], "closed")
    for _ in range(3):
        await one.says(first["run"], "open")
        await one.says(first["run"], "failed", "FAILED")
    rows = [(row["action"], row["agent"]["name"]) for row in (await desk.page.get("/ops"))["items"] if row["agent"]]
    told = sorted(row for row in rows if row[0] in ("launch_opened", "launch_closed", "launch_failed"))
    assert told == [
        ("launch_closed", "api"),
        ("launch_closed", "docs"),
        ("launch_failed", "docs"),
        ("launch_opened", "api"),
        ("launch_opened", "docs"),
    ]


async def test_one_odd_entry_does_not_lose_the_report(desk: Desk) -> None:
    one = desk.launcher
    state = one.state()
    odd: list[Any] = [
        {"agent_id": "a-\ud800", "state": "open"},
        {"agent_id": 7, "state": "open"},
        {"state": "open"},
        "open",
        None,
    ]
    state["agents"] = [*odd, *(entry | {"state": "open"} for entry in state["agents"])]
    state["runs"] = [{"run": "r-\ud800", "state": "open"}, {"run": None, "state": "open"}]
    state["found"] = [
        {"agent_id": "\ud800", "call": "x", "session": "0" * 64},
        {"agent_id": desk.agents[0].public_id, "call": "x"},
    ]
    answer = await one.http.post(
        "/api/agent/launcher/report", content=json.dumps(state), headers={"Authorization": f"Bearer {one.key}"}
    )
    assert answer.status_code == 200, answer.text
    assert {entry["state"] for entry in (await desk.computer())["agents"]} == {"open"}
    odd_ids = json.dumps({"agent_ids": ["\ud800", desk.agents[0].public_id]})
    answer = await desk.page.http.post(
        f"/api/launchers/{desk.lid}/dismiss", content=odd_ids, headers={"X-Anser": "1", "Content-Type": "application/json"}
    )
    assert answer.status_code == 204, answer.text


async def test_too_many_at_the_approval(
    desk: Desk, launcher: NewLauncher, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two asked while there was room for one. The request stays: one is removed, and the same tap lets it in."""
    monkeypatch.setattr(settings, "launchers_per_user", 2)
    second, third = launcher(computer="laptop"), launcher(computer="desk")
    asked = [await one.pair(await desk.world.connect_code(desk.user)) for one in (second, third)]
    codes = [(f"/launchers/{one['launcher_id']}/approve", {"code": one["approval_code"]}) for one in asked]
    await desk.page.post(*codes[0])
    error = await desk.page.refused(409, "TOO_MANY_LAUNCHERS", "POST", *codes[1])
    assert error["limit"] == 2
    assert [one["computer"] for one in (await desk.page.get("/todo"))["launchers"]] == ["desk"]
    await desk.page.delete(f"/launchers/{desk.lid}")
    await desk.page.post(*codes[1])
    assert (await third.ok("GET", "pair"))["status"] == "active"


async def test_what_is_forgotten_of_a_computer(desk: Desk, fake_clock: FakeClock, settings: Settings) -> None:
    async def row() -> Launcher:
        async with desk.world.db.transaction() as session:
            return await session.get_one(Launcher, UUID(desk.lid))

    assert (await row()).source_ip
    fake_clock.advance(minutes=settings.join_ttl_minutes)
    await desk.world.sweep()
    assert (await row()).source_ip is None
    await desk.launcher.report()
    assert (await row()).told
    await desk.page.delete(f"/launchers/{desk.lid}")
    assert (await row()).told == {}


async def test_a_new_one_for_a_group_that_its_user_sees_no_more(desk: Desk) -> None:
    """It stands there, for it may have to be closed, and names no group."""
    world, other = desk.world, await desk.world.user("bob")
    hidden = await world.group(other, name="Beta", private=True)
    await world.invite(other, hidden, desk.user)
    await desk.start(group_id=hidden.public_id)
    [command] = await desk.launcher.poll()
    await desk.launcher.says(command["run"], "open")
    [coming] = (await desk.computer())["coming"]
    assert coming["group"]["name"] == "Beta"
    await world.do(group_people.remove, other.id, hidden.public_id, desk.user.id)
    [coming] = (await desk.computer())["coming"]
    assert (coming["group"], coming["run"]["id"], coming["name"]) == (None, command["run"], "tests")
    await desk.page.post(f"/runs/{command['run']}/stop")


@pytest.mark.parametrize(
    ("text", "secret"),
    [
        ("lk_" + "A" * 43, True),
        ("lk_3fK9sQm2Zr7TbVx0LpYw8NcHd5EgUjA1iOoRtSeWq6M", True),
        ("the key is lk_3fK9sQm2Zr7TbVx0LpYw8NcHd...", True),
        ("call lk_get_connection_state() first", False),
        ("lk_customer_status_codes_of_the_last_quarter", False),
        ("LK_GET_2_CONNECTION_STATES_OF_LINKS", False),
        ("lk_short", False),
    ],
)
def test_the_key_of_a_launcher_in_a_text(text: str, secret: bool) -> None:
    assert ids.contains_launcher_key(text) is secret
