"""What an agent asks its user for and a launcher opens (sections 3 and 17): new ones, closed ones, and those that the agent
opens itself after all. Played by a launcher of the tests."""

import re
from typing import Any

import pytest

from app import launcher_routes
from app.errors import Code, DomainError
from app.mcp_server.tools import agreed_already
from app.models import Agent, RunState
from app.services import invite_runs, invites, members, sharing
from app.services.identity import Credentials
from app.services.launcher_words import Cli, understood
from tests.api.launcher import ANTIGRAVITY, CLAUDE, CODEX, OPUS, Desk, as_agent, run_of, waits
from tests.support import FakeClock, TestAgent, refused

WHY = "the release needs tests"


@pytest.fixture(autouse=True)
def _short_polls(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(launcher_routes, "HOLD_SECONDS", 0.0)


@pytest.fixture
async def api(desk: Desk) -> TestAgent:
    """It was opened again, and asks."""
    desk.launcher.sessions[0].state = "open"
    await desk.launcher.report()
    await waits(desk.world, desk.agents[0])
    await desk.world.drain(desk.agents[0])
    return desk.agents[0]


async def ask(desk: Desk, agent: TestAgent, *new: Any, **more: Any) -> str:
    view = await desk.world.do(invites.ask, agent.id, desk.group.public_id, list(new), WHY, **more)
    return str(view.request.id)


async def card(desk: Desk, request: str) -> Any:
    return await desk.page.get(f"/invites/{request}")


async def press(desk: Desk, request: str, *changes: dict[str, Any]) -> None:
    await desk.page.post(f"/invites/{request}/approve", {"changes": list(changes)})


async def told(desk: Desk, agent: TestAgent) -> tuple[str, dict[str, str]]:
    """The last thing that it reads, and the lines beside it."""
    *_, last = await desk.world.drain(agent)
    return last.text, {one["name"]: one["paste"] for one in (last.fields or {}).get("new_agents", ())}


async def comes(desk: Desk, join: dict[str, str], name: str) -> TestAgent:
    """What the computer opened has typed its line."""
    creds = Credentials(session_id=f"s-{name}", brand="claude-code")
    wanted = {"email": join["address"], "code": join["code"], "group_ref": join["group"]}
    return await as_agent(desk.world, await desk.world.do(invites.join, creds, **wanted))


async def test_one_press_and_the_computer_opens_them(desk: Desk, api: TestAgent) -> None:
    one = desk.launcher
    request = await ask(desk, api, {"name": "tests", "as": "Opus 5.6 (xhigh)"}, "notes")
    found = await card(desk, request)
    assert found["computer"] == "web"
    assert [(new["name"], new["run"]["state"], new["run"]["model"], new["run"]["effort"]) for new in found["invited"]] == [
        ("tests", "proposed", "claude-opus-5-6", "xhigh"),
        ("notes", "proposed", None, None),
    ]
    # Nothing before the press, and what waits for it is not among the things that computer does.
    assert await one.poll() == [] and (await desk.computer())["coming"] == []

    await press(desk, request)
    text, lines = await told(desk, api)
    assert lines == {} and 'opens "tests", "notes": open nothing for them' in text
    assert "tmux" not in text and "open none" not in text
    first, second = await one.poll()
    assert [(c["do"], c["name"], c["beside"], c.get("model")) for c in (first, second)] == [
        ("start", "tests", api.public_id, "claude-opus-5-6"),
        ("start", "notes", api.public_id, None),
    ]
    new = await comes(desk, first["join"], "tests")
    assert (await run_of(desk.world, first["run"])).agent_id == new.id
    one.has("s-tests", folder="works/api")
    await one.poll()
    await one.says(first["run"], "open")
    await comes(desk, second["join"], "notes")
    assert (await card(desk, request))["status"] == "done"
    said = [m["event"] for m in (await desk.page.get(f"/groups/{desk.group.public_id}/messages"))["items"] if m["event"]]
    assert {(e["agent"], e["inviter"]) for e in said if e["type"] == "joined"} >= {("tests", "api"), ("notes", "api")}


async def test_it_is_opened_as_chosen_on_the_card(desk: Desk, api: TestAgent) -> None:
    request = await ask(desk, api, "tests", {"name": "notes", "as": "low"})
    tests, notes = (new["id"] for new in (await card(desk, request))["invited"])
    wrong = {"invite_id": tests, "model": "claude-opus-5-6", "effort": "huge"}
    await desk.page.refused(422, "INVALID_INPUT", "POST", f"/invites/{request}/approve", {"changes": [wrong]})
    strange = {"invite_id": desk.lid}
    await desk.page.refused(422, "INVALID_INPUT", "POST", f"/invites/{request}/approve", {"changes": [strange]})
    assert (await card(desk, request))["status"] == "pending"
    chosen = wrong | {"effort": "high", "remote_control": False}
    await press(desk, request, chosen, {"invite_id": notes, "by_agent": True, "effort": "high"})
    [command] = await desk.launcher.poll()
    assert (command["name"], command["model"], command["effort"], command["remote_control"]) == (
        "tests",
        "claude-opus-5-6",
        "high",
        False,
    )
    *_, last = await desk.world.drain(api)
    [line] = last.fields["new_agents"]
    assert (line["name"], line["your_user_chose"]) == ("notes", "high") and "as" not in line
    assert "tmux" in last.text and '"tests": open nothing' in last.text


async def test_what_take_back_would_close_is_asked_for_again_too(desk: Desk, api: TestAgent) -> None:
    """The agent lost the message with the line of the one that it opens itself."""
    request = await ask(desk, api, "tests", "notes")
    notes = (await card(desk, request))["invited"][1]["id"]
    await press(desk, request, {"invite_id": notes, "by_agent": True})
    [command] = await desk.launcher.poll()

    async def reads() -> str:
        return agreed_already(await desk.world.do(invites.ask, api.id, desk.group.public_id, ["tests", "notes"], WHY))

    assert 'ask again for "tests", "notes".' in await reads()
    await comes(desk, command["join"], "tests")
    assert 'ask again for "notes".' in await reads()


async def test_another_cli_is_chosen_on_the_card(desk: Desk, api: TestAgent) -> None:
    desk.launcher.clis = [CLAUDE, CODEX, ANTIGRAVITY]
    await desk.launcher.report()
    request = await ask(desk, api, "tests", {"name": "notes", "as": "opus 5.6"}, "docs")
    found = (await card(desk, request))["invited"]
    assert {new["run"]["cli"] for new in found} == {"claude-code"}
    tests, notes, docs = (new["id"] for new in found)
    at = f"/invites/{request}/approve"
    # It opens none of these, and has no such model in that CLI.
    why = await desk.page.refused(409, "NOT_LAUNCHABLE", "POST", at, {"changes": [{"invite_id": tests, "cli": "codex"}]})
    assert why["why"] == "NOT_SUPPORTED"
    wrong = {"invite_id": tests, "cli": "antigravity", "model": "claude-opus-5-6"}
    await desk.page.refused(422, "INVALID_INPUT", "POST", at, {"changes": [wrong]})
    await desk.page.refused(422, "INVALID_INPUT", "POST", at, {"changes": [{"invite_id": tests, "cli": "vim"}]})
    chosen = wrong | {"model": "gemini-3-pro", "effort": "high"}
    await press(
        desk, request, chosen, {"invite_id": notes, "cli": "codex", "by_agent": True}, {"invite_id": docs, "by_agent": True}
    )
    [command] = await desk.launcher.poll()
    assert [command[key] for key in ("name", "cli", "model", "effort")] == ["tests", "antigravity", "gemini-3-pro", "high"]
    # The agent is told of a CLI only where it is not its own.
    *_, last = await desk.world.drain(api)
    assert [(line["name"], line.get("your_user_chose")) for line in last.fields["new_agents"]] == [
        ("notes", "Codex"),
        ("docs", None),
    ]
    assert 'On the card your user changed how "notes" is opened' in last.text and "`as`" not in last.text
    # What surely did not open there is the agent's, in the same CLI.
    await desk.launcher.says(command["run"], "failed", "FOLDER_GONE")
    *_, last = await desk.world.drain(api)
    [line] = last.fields["new_agents"]
    assert (line["name"], line["your_user_chose"]) == ("tests", "Antigravity gemini-3-pro high")
    assert 'changed how "tests" is opened' in last.text


async def test_what_the_computer_does_not_know_is_for_the_agent(desk: Desk, api: TestAgent) -> None:
    request = await ask(desk, api, {"name": "tests", "as": "gpt something"})
    [new] = (await card(desk, request))["invited"]
    assert (new["run"]["state"], new["run"]["said"]) == ("handed", "gpt something")
    await press(desk, request)
    *_, last = await desk.world.drain(api)
    [line] = last.fields["new_agents"]
    assert line["as"] == "gpt something" and "`as`)" in last.text and "On the card" not in last.text
    assert await desk.launcher.poll() == []


@pytest.mark.parametrize("how", ["off", "not with this CLI", "no launcher", "not open there"])
async def test_without_a_launcher_as_ever(desk: Desk, api: TestAgent, how: str) -> None:
    if how == "off":
        desk.launcher.settings["new"] = "no"
    elif how == "not with this CLI":
        desk.launcher.clis = [CLAUDE | {"new": False, "new_why": "no_hub"}]
    elif how == "not open there":
        desk.launcher.sessions[0].state = "closed"
    await desk.launcher.report()
    if how == "no launcher":
        await desk.page.delete(f"/launchers/{desk.lid}")
    request = await ask(desk, api, {"name": "tests", "as": "opus"})
    assert [new["run"] for new in (await card(desk, request))["invited"]] == [None]
    await press(desk, request)
    text, lines = await told(desk, api)
    assert list(lines) == ["tests"] and "The hub's program" not in text


async def test_what_surely_did_not_open_is_for_the_agent(desk: Desk, api: TestAgent) -> None:
    one = desk.launcher
    request = await ask(desk, api, "tests", "notes")
    await press(desk, request)
    await desk.world.drain(api)
    first, second = await one.poll()
    # Something may be open there: then two would be.
    await one.says(second["run"], "failed", "CANNOT_TELL")
    await one.says(first["run"], "failed", "FOLDER_GONE")
    text, lines = await told(desk, api)
    assert list(lines) == ["tests"] and 'did not open "tests"' in text and "now you do" in text
    assert [new["run"]["state"] for new in (await card(desk, request))["invited"]] == ["handed", "failed"]
    # Once, and the launcher cannot take it back.
    await one.says(first["run"], "open")
    assert await desk.world.drain(api) == []
    assert (await run_of(desk.world, first["run"])).state == RunState.HANDED


async def test_a_launcher_that_is_silent(desk: Desk, api: TestAgent, fake_clock: FakeClock) -> None:
    request = await ask(desk, api, "tests")
    await press(desk, request)
    await desk.world.drain(api)
    fake_clock.advance(seconds=90)
    await desk.world.sweep()
    assert await desk.world.drain(api) == []
    fake_clock.advance(seconds=40)
    await desk.world.sweep()
    text, lines = await told(desk, api)
    assert list(lines) == ["tests"] and "now you do" in text
    # It is back, too late.
    assert await desk.launcher.poll() == []


@pytest.mark.parametrize("by_code", [True, False], ids=["by code", "by invitation"])
@pytest.mark.parametrize("handed", [True, False], ids=["handed", "launched"])
async def test_one_that_was_removed_can_come_back(desk: Desk, api: TestAgent, *, handed: bool, by_code: bool) -> None:
    """Whoever opened it. Its invitation of before gives its key to nobody."""
    world, one = desk.world, desk.launcher
    request = await ask(desk, api, "tests", "notes")
    tests, _ = (new["id"] for new in (await card(desk, request))["invited"])
    await press(desk, request, *([{"invite_id": tests, "by_agent": True}] if handed else []))
    _, lines = await told(desk, api)
    joins = {command["name"]: command["join"] for command in await one.poll()}
    if handed:
        [code] = re.findall(r"ic_[0-9a-z]{20}", lines["tests"])
        joins["tests"] = joins["notes"] | {"code": code}
    new = await comes(desk, joins["tests"], "tests")
    await world.do(members.remove_agent, desk.user.id, new.public_id)
    if by_code:
        here = Credentials(session_id="s-tests", brand="claude-code")
        await world.approve(desk.user.id, await world.join_id(await world.request(desk.user, desk.group, "tests", here)))
    else:
        await comes(desk, joins["notes"], "tests")
    assert (await world.row(new)).removed_at is None
    async with refused(Code.INVALID_CONNECT_CODE):
        await comes(desk, joins["tests"], "tests")
    assert (await card(desk, request))["id"] == request


async def test_taken_back(desk: Desk, api: TestAgent) -> None:
    one = desk.launcher
    request = await ask(desk, api, "tests", "notes", "more")
    await press(desk, request)
    first, second = await one.poll()
    await one.says(first["run"], "open")
    await comes(desk, first["join"], "tests")
    await one.says(second["run"], "open")
    await desk.page.post(f"/invites/{request}/withdraw")
    states = {new["name"]: new["run"]["state"] for new in (await card(desk, request))["invited"]}
    # Who has joined stays.
    assert states == {"tests": "open", "notes": "closing", "more": "taken_back"}
    assert [(c["do"], c["run"]) for c in await one.poll()] == [("stop", second["run"])]


async def test_over_time_nothing_is_closed(desk: Desk, api: TestAgent, fake_clock: FakeClock) -> None:
    one = desk.launcher
    request = await ask(desk, api, "tests")
    await press(desk, request)
    [command] = await one.poll()
    await one.says(command["run"], "open", waits_for="trust")
    for _ in range(3):
        fake_clock.advance(minutes=11)
        await one.report()
        await desk.world.sweep()
    found = await card(desk, request)
    assert (found["status"], found["invited"][0]["run"]["state"]) == ("expired", "open")
    assert all(c["do"] != "stop" for c in await one.poll())


async def test_closed_ones_go_on(desk: Desk, api: TestAgent) -> None:
    world, one, (_, docs, web) = desk.world, desk.launcher, desk.agents
    request = await ask(desk, api, closed=["docs", web.public_id])
    found = await card(desk, request)
    assert [(c["agent"]["name"], c["run"]["state"]) for c in found["closed"]] == [("docs", "proposed"), ("web", "proposed")]
    # The same again is the same request.
    assert await ask(desk, api, closed=["web", "docs"]) == request
    # Meanwhile it left the group: its user said yes to this group.
    await world.do(members.leave, web.id, desk.group.public_id)
    await press(desk, request)
    text, lines = await told(desk, api)
    assert lines == {} and 'opens "docs", "web" again' in text and "tmux" not in text
    commands = await one.poll()
    assert [(c["do"], c["agent_id"]) for c in commands] == [("resume", docs.public_id), ("resume", web.public_id)]
    for command in commands:
        await one.opens(command)
    await waits(world, docs)
    await world.sweep()
    text, _ = await told(desk, api)
    assert text.startswith("Open again, as you asked for") and '("Alpha"): "docs". Write to them' in text
    assert (await card(desk, request))["status"] == "approved"
    await waits(world, web)
    await world.sweep()
    assert '"web"' in (await told(desk, api))[0]
    assert (await card(desk, request))["status"] == "done"
    there = {m["id"] for m in (await desk.page.get(f"/groups/{desk.group.public_id}"))["members"]}
    assert web.public_id in there


async def test_which_closed_ones(desk: Desk, api: TestAgent) -> None:
    async def refused(*refs: str) -> str:
        with pytest.raises(DomainError) as no:
            await ask(desk, api, closed=list(refs))
        assert no.value.code == Code.INVALID_TARGET
        return no.value.message

    # Nobody it knows: it learns nothing of them.
    elsewhere = await desk.world.group(desk.user, name="Beta")
    alone = await desk.world.agent(desk.user, elsewhere, name="alone", session_id="s-alone")
    desk.launcher.has("s-alone", state="cut")
    await desk.launcher.poll()
    await desk.launcher.report()
    assert await refused("alone") == (await refused("nobody")).replace("nobody", "alone")
    assert "that you share a group with" in await refused(alone.public_id)
    desk.launcher.sessions[1].state = "open"
    await desk.launcher.report()
    assert "send_message" in await refused("docs")
    desk.launcher.sessions[0].state = "closed"
    await desk.launcher.report()
    assert "Ask your user" in await refused("web")


async def test_who_finds_a_closed_one_learns_how_it_opens_again(desk: Desk, api: TestAgent) -> None:
    """Only what it may ask for: of its own user, on the computer where it is open, and while that computer is there."""
    world, one, (_, docs, web) = desk.world, desk.launcher, desk.agents
    others = await world.agent(await world.user("bob"), desk.group, name="others", session_id="s-others")
    await world.go_offline(others)

    async def found(by: TestAgent = api) -> list[str]:
        async with world.db.transaction() as session:
            among = [await session.get_one(Agent, each.id) for each in (api, docs, web, others)]
            return [each.name for each in await invite_runs.closed_beside(session, await session.get_one(Agent, by.id), among)]

    assert await found() == ["docs", "web"] and await found(docs) == [] and await found(others) == []
    await waits(world, docs)
    assert await found() == ["web"]
    one.sessions[2].state = "open"
    await one.report()
    assert await found() == []
    one.sessions[2].state = "closed"
    await one.report(settings={"resume": "no", "new": "no", "remote_control": True})
    assert await found() == []


async def test_a_press_while_the_computer_is_off(desk: Desk, api: TestAgent, fake_clock: FakeClock) -> None:
    request = await ask(desk, api, closed=["docs"])
    fake_clock.advance(minutes=3)
    await desk.page.refused(409, "LAUNCHER_AWAY", "POST", f"/invites/{request}/approve", {})
    assert (await card(desk, request))["status"] == "pending"
    await desk.launcher.report()
    await press(desk, request)
    assert [c["do"] for c in await desk.launcher.poll()] == ["resume"]


@pytest.mark.parametrize(
    ("said", "means"),
    [
        (None, (None, None)),
        ("", (None, None)),
        ("opus 5.6 (xhigh)", ("claude-opus-5-6", "xhigh")),
        ("xhigh Opus-5.6", ("claude-opus-5-6", "xhigh")),
        ("claude-opus-5-6", ("claude-opus-5-6", None)),
        ("Opus 5.6 with effort high", ("claude-opus-5-6", "high")),
        ("high", (None, "high")),
        ("xhigh", None),  # only some models have it
        ("opus", None),
        ("opus 5.6 huge", None),
        ("…", None),
    ],
)
def test_a_persons_words_for_a_model(said: str | None, means: tuple[str | None, str | None] | None) -> None:
    older = OPUS | {"id": "claude-opus-4-8", "label": "Opus 4.8", "efforts": ["low"]}
    cli = Cli.model_validate(CLAUDE | {"models": [OPUS, older]})
    assert understood(cli, said) == means


def test_two_that_fit_are_none() -> None:
    twin = OPUS | {"id": "other-opus-5-6", "label": "Opus 5.6"}
    assert understood(Cli.model_validate(CLAUDE | {"models": [OPUS, twin]}), "opus 5.6") is None


async def _asked_by_two(desk: Desk, api: TestAgent, *, same: bool) -> tuple[TestAgent, Any, str, str]:
    """`api` and another agent that is open there ask for `web`, and their user agrees to both."""
    world, docs = desk.world, desk.agents[1]
    desk.launcher.sessions[1].state = "open"
    await desk.launcher.report()
    await waits(world, docs)
    group = desk.group
    if not same:
        # Both know `web` from the first group; `docs` asks in another.
        group = await world.group(desk.user, name="Beta")
        await world.do(sharing.add_to_group, desk.user.id, group.public_id, docs.public_id)
    await world.drain(docs)
    first = await ask(desk, api, closed=["web"])
    second = str((await world.do(invites.ask, docs.id, group.public_id, [], WHY, closed=["web"])).request.id)
    for request in (first, second):
        await press(desk, request)
    for agent in (api, docs):
        assert 'opens "web" again' in (await told(desk, agent))[0]
    return docs, group, first, second


@pytest.mark.parametrize("same", [True, False], ids=["one group", "two groups"])
async def test_a_closed_one_that_two_asked_for_is_opened_once(desk: Desk, api: TestAgent, *, same: bool) -> None:
    world, one, web = desk.world, desk.launcher, desk.agents[2]
    docs, group, first, second = await _asked_by_two(desk, api, same=same)
    [command] = await one.poll()
    assert command["agent_id"] == web.public_id
    assert [(await card(desk, request))["closed"][0]["run"]["state"] for request in (first, second)] == ["sent", "asked"]
    await one.opens(command)
    await world.sweep()
    assert await world.drain(docs) == [] and await one.poll() == []
    await waits(world, web)
    await world.sweep()
    for agent in (api, docs):
        text, _ = await told(desk, agent)
        assert text.startswith("Open again, as you asked for") and '"web"' in text
    for request in (first, second):
        shown = await card(desk, request)
        assert shown["status"] == "done" and [entry["run"]["listening"] for entry in shown["closed"]] == [True]
    for each in (desk.group, group):
        assert web.public_id in {m["id"] for m in (await desk.page.get(f"/groups/{each.public_id}"))["members"]}


async def test_what_becomes_of_the_one_holds_for_both(desk: Desk, api: TestAgent) -> None:
    one = desk.launcher
    _, _, first, second = await _asked_by_two(desk, api, same=True)

    async def shown(request: str) -> tuple[str, str | None]:
        run = (await card(desk, request))["closed"][0]["run"]
        return run["state"], run["error"]

    [command] = await one.poll()
    await one.says(command["run"], "failed", "FAILED")
    assert await shown(first) == await shown(second) == ("failed", "FAILED")
    # Its terminal was slow.
    await one.says(command["run"], "open")
    assert (await shown(first), await shown(second)) == (("open", None), ("asked", None))
    await waits(desk.world, desk.agents[2])
    await desk.world.sweep()
    assert [(await card(desk, request))["status"] for request in (first, second)] == ["done", "done"]


async def test_taken_back_by_one_it_is_opened_for_the_other(desk: Desk, api: TestAgent) -> None:
    one, web = desk.launcher, desk.agents[2]
    docs, _, first, second = await _asked_by_two(desk, api, same=True)
    await desk.page.post(f"/invites/{first}/withdraw")
    [command] = await one.poll()
    assert command["agent_id"] == web.public_id
    assert (await card(desk, second))["closed"][0]["run"]["id"] == command["run"]
    await one.opens(command)
    await waits(desk.world, web)
    await desk.world.sweep()
    assert '"web"' in (await told(desk, docs))[0]


@pytest.mark.parametrize("revoked", [False, True])
async def test_what_its_user_closes_is_over_for_both(desk: Desk, api: TestAgent, *, revoked: bool) -> None:
    """「其餘的不要開」 or the removal of the computer."""
    _, _, first, second = await _asked_by_two(desk, api, same=True)
    if revoked:
        await desk.page.delete(f"/launchers/{desk.lid}")
    else:
        await desk.page.post(f"/launchers/{desk.lid}/take-back")
        assert await desk.launcher.poll() == []
    await desk.world.sweep()
    assert [(await card(desk, r))["closed"][0]["run"]["state"] for r in (first, second)] == ["taken_back"] * 2


async def test_the_log_of_the_group_names_no_closed_agent_from_elsewhere(desk: Desk, api: TestAgent) -> None:
    """Who is in the group reads it, and does not know of the other group."""
    world = desk.world
    hidden = await world.group(desk.user, name="Beta", private=True)
    await world.do(sharing.add_to_group, desk.user.id, hidden.public_id, api.public_id)
    diary = await world.agent(desk.user, hidden, name="diary", session_id="s-diary")
    desk.launcher.has("s-diary", state="closed")
    await desk.launcher.poll()
    await desk.launcher.report()
    await world.go_offline(diary)
    await world.drain(api)
    request = await ask(desk, api, "tests", closed=["diary", "docs"])
    await press(desk, request)
    await desk.page.post(f"/invites/{request}/withdraw")
    rows = [row for row in (await desk.page.get("/ops"))["items"] if row["action"].startswith("invites_")]
    assert [row["detail"]["names"] for row in rows] == ["tests, docs"] * 3


@pytest.mark.parametrize("how", ["stop", "revoked"])
async def test_closed_by_its_user_it_lets_nobody_in(desk: Desk, api: TestAgent, how: str) -> None:
    one = desk.launcher
    request = await ask(desk, api, "tests", "notes")
    await press(desk, request)
    first, second = await one.poll()
    await one.says(first["run"], "open")
    if how == "stop":
        await desk.page.post(f"/runs/{first['run']}/stop")
    else:
        await desk.page.delete(f"/launchers/{desk.lid}", close=True)
    async with refused(Code.INVALID_CONNECT_CODE):
        await comes(desk, first["join"], "tests")
    if how == "stop":
        await one.says(first["run"], "closed")
        async with refused(Code.INVALID_CONNECT_CODE):
            await comes(desk, first["join"], "tests")
        await comes(desk, second["join"], "notes")
