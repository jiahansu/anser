"""Chats, to-do, search, the operation log, and how many queries the lists take."""

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date, datetime, timedelta

import pytest
from sqlalchemy import event, select

from app import clock
from app.models import Group, MessageKind, User, UserStatus
from app.services import files, invites, members, oplog, questions
from app.settings import Settings
from tests.api.conftest import OpenBrowser
from tests.api.support import Browser
from tests.support import FakeClock, TestAgent, World


async def test_chats(browser: OpenBrowser, world: World) -> None:
    ann_user = await world.user("ann")
    ann = await browser(ann_user)
    assert await ann.get("/chats") == {"todo_count": 0, "groups": [], "directs": [], "people": []}
    one, two = await world.group(ann_user, "One"), await world.group(ann_user, "Two")
    first, second = await world.agent(ann_user, one, name="first"), await world.agent(ann_user, two, name="second")
    await world.send(first, one, "in one")
    await ann.post(f"/agents/{first.public_id}/direct", {"text": "older"})
    await ann.post(f"/agents/{second.public_id}/direct", {"text": "newer"})
    await world.request(ann_user, two, "waiting")
    chats = await ann.get("/chats")
    assert chats["todo_count"] == 1
    assert [(g["name"], g["last_message"]["kind"], g["unread"]) for g in chats["groups"]] == [
        ("One", "message", 1),
        ("Two", "system", 0),
    ]
    assert [(d["agent"]["name"], d["last_message"]["text"]) for d in chats["directs"]] == [
        ("second", "newer"),
        ("first", "older"),
    ]


async def test_todo(browser: OpenBrowser, world: World) -> None:
    ann_user, boss_user = await world.user("ann"), await world.user("boss", admin=True)
    await world.user("pat", status=UserStatus.PENDING)
    ann, boss = await browser(ann_user), await browser(boss_user)
    group = await world.group(ann_user)
    lead = await world.agent(ann_user, group, name="chief")
    gone = await world.agent(ann_user, group, name="gone")
    await ann.patch(f"/groups/{group.public_id}", {"lead_agent_id": lead.public_id, "paused": True})
    await world.request(ann_user, group, "waiting")
    await world.do(questions.ask, lead.id, "Which one?")
    await world.do(members.leave, lead.id, group.public_id)
    await world.go_offline(gone)
    await world.do(invites.ask, gone.id, group.public_id, ["tests", "docs"], "to test")
    todo = await ann.get("/todo")
    lists = ["joins", "invites", "questions", "offline_agents", "lead_offline_groups", "leaderless_groups", "paused_groups"]
    assert set(todo) == {*lists, "unattended_groups", "others_offline_count", "users", "warnings", "launchers", "cut_off"}
    # A question in the private chat stays open when the agent leaves a group: its user can still answer it.
    assert [len(todo[part]) for part in lists] == [1, 1, 1, 1, 0, 1, 1]
    # Not an administrator: no accounts to approve and no warnings, which is not the same as none.
    assert (todo["others_offline_count"], todo["unattended_groups"], todo["users"], todo["warnings"]) == (0, [], None, None)
    # Whether it could come back once it is removed: what the page says before that.
    [offline] = todo["offline_agents"]
    assert (offline["name"], offline["session_linked"]) == ("gone", False) and todo["paused_groups"][0]["paused"]
    assert (await ann.get("/chats"))["todo_count"] == 6
    of_boss = await boss.get("/todo")
    assert [u["email"] for u in of_boss["users"]] == ["pat@example.com"] and of_boss["joins"] == []
    assert of_boss["warnings"] == [] and of_boss["offline_agents"] == []


async def test_the_to_do_lists_only_the_users_own_offline_agents(browser: OpenBrowser, world: World) -> None:
    """Other people's are a number: nothing to tidy up, and nothing that counts as "waits for you"."""
    ann_user, bob_user, boss = await world.user("ann"), await world.user("bob"), await world.user("boss", admin=True)
    ann, bob = await browser(ann_user), await browser(bob_user)
    group = await world.group(ann_user)
    own = await world.agent(ann_user, group, name="own", session_id="here")
    busy = await world.agent(ann_user, group, name="busy")
    theirs = [await world.agent(bob_user, group, name=f"theirs-{n}") for n in range(2)]
    public = await world.standing(boss, group, name="Helper")
    idle_public = await world.standing(boss, name="Unused")
    left = await world.agent(ann_user, group, name="left")
    await world.do(members.leave, left.id, group.public_id)
    # 29 minutes without a call is work, not absence.
    await world.go_offline(busy, minutes=29)
    await world.go_offline(own, *theirs, public, idle_public, left)

    todo = await ann.get("/todo")
    assert [(a["name"], a["session_linked"]) for a in todo["offline_agents"]] == [("own", True)]
    # Two of Bob's and the public one. An agent in no group is nobody's to-do.
    assert todo["others_offline_count"] == 3
    assert (await ann.get("/chats"))["todo_count"] == 1
    of_bob = await bob.get("/todo")
    assert [a["name"] for a in of_bob["offline_agents"]] == ["theirs-0", "theirs-1"] and of_bob["others_offline_count"] == 2
    assert (await bob.get("/chats"))["todo_count"] == 2
    # The administrator's own runs without a session: its page and the agent list show that it is offline.
    of_boss = await (await browser(boss)).get("/todo")
    assert of_boss["offline_agents"] == [] and of_boss["others_offline_count"] == 3


async def test_administrators_are_warned(
    browser: OpenBrowser, world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch, fake_clock: FakeClock
) -> None:
    """A backup that is too old or was never made, and a sign-in secret that ends soon."""
    boss_user, ann_user = await world.user("boss", admin=True), await world.user("ann")
    boss, ann = await browser(boss_user), await browser(ann_user)
    assert (await boss.get("/todo"))["warnings"] == [] and (await boss.get("/chats"))["todo_count"] == 0

    monkeypatch.setattr(settings, "session_hours", 24 * 30)
    fake_clock.advance(hours=27)
    boss, ann = await browser(boss_user), await browser(ann_user)
    assert (await boss.get("/todo"))["warnings"] == [{"kind": "backup_old", "at": None}]
    made = clock.now() - timedelta(hours=27)
    await world.backup_ran(made)
    (old,) = (await boss.get("/todo"))["warnings"]
    assert old["kind"] == "backup_old" and datetime.fromisoformat(old["at"]) == made
    await world.backup_ran(clock.now() - timedelta(hours=25))
    assert (await boss.get("/todo"))["warnings"] == []

    ends = clock.now().date() + timedelta(days=29)
    monkeypatch.setattr(settings, "auth_microsoft_secret_expires", ends)
    (secret,) = (await boss.get("/todo"))["warnings"]
    assert secret["kind"] == "signin_secret" and datetime.fromisoformat(secret["at"]).date() == ends
    assert (await boss.get("/chats"))["todo_count"] == 1
    # Nobody else is bothered.
    assert (await ann.get("/todo"))["warnings"] is None and (await ann.get("/chats"))["todo_count"] == 0
    monkeypatch.setattr(settings, "auth_microsoft_secret_expires", date(2000, 1, 1))
    assert [w["kind"] for w in (await boss.get("/todo"))["warnings"]] == ["signin_secret"]
    monkeypatch.setattr(settings, "auth_microsoft_secret_expires", clock.now().date() + timedelta(days=31))
    assert (await boss.get("/todo"))["warnings"] == []


async def test_search(browser: OpenBrowser, world: World, fake_clock: FakeClock) -> None:
    ann_user = await world.user("ann")
    ann = await browser(ann_user)
    one, two = await world.group(ann_user, "One"), await world.group(ann_user, "Two")
    agent = await world.agent(ann_user, one, two)
    await world.send(agent, one, "The build is green")
    await ann.post(f"/groups/{two.public_id}/messages", {"text": "Is the BUILD done? 100%"})
    fake_clock.advance(hours=20)
    await world.send(agent, one, "New build started", kind=MessageKind.PROGRESS)
    await ann.post(f"/agents/{agent.public_id}/direct", {"text": "build in private"})

    async def texts(**query: object) -> list[str]:
        return [m["text"] for m in (await ann.get("/search", **query))["items"]]

    everything = ["build in private", "New build started", "Is the BUILD done? 100%", "The build is green"]
    assert await texts(q="build") == everything
    assert await texts(q="build", group=one.public_id) == [everything[1], everything[3]]
    assert await texts(q="build", kind="progress") == [everything[1]]
    assert await texts(q="100%") == [everything[2]] and await texts(q="10_%") == []
    assert set(await texts(agent=agent.public_id, kind="message")) == {everything[0], everything[2], everything[3]}
    exact = (await ann.get("/search", q="green"))["items"][0]["created_at"]
    middle = (datetime.fromisoformat(exact) + timedelta(hours=10)).isoformat()
    assert await texts(q="build", from_=middle) == everything[:2] and await texts(q="build", to=middle) == everything[2:]
    # Without a zone it is UTC; the end is not included.
    assert exact.endswith("Z")
    assert await texts(q="green", to=exact) == [] and await texts(q="green", from_=exact) == [everything[3]]
    later = (datetime.fromisoformat(exact) + timedelta(hours=1)).replace(tzinfo=None).isoformat()
    assert await texts(q="green", to=later) == [everything[3]] and await texts(q="green", from_=later) == []
    page = await ann.get("/search", q="build", limit=3)
    assert len(page["items"]) == 3 and await texts(q="build", before=page["next"]) == everything[3:]

    # A system message is found by the names in its event, which the page shows, never by the English sentence that
    # agents got: "labels", "group" and "renamed" stand in every such sentence and on no screen.
    await ann.patch(f"/groups/{one.public_id}", {"name": "Uno"})

    async def events(**query: object) -> list[tuple[str, str]]:
        return [(m["kind"], m["event"]["type"]) for m in (await ann.get("/search", **query))["items"]]

    renamed = (await ann.get("/search", kind="system", group=one.public_id))["items"][0]
    assert renamed["event"]["type"] == "group_renamed" and "labels" in renamed["text"] and "renamed" in renamed["text"]
    assert await events(q="labels") == [] and await events(q="renamed") == [] and await events(q=one.public_id) == []
    # Its new name, who did it, and its old name: the agent joined the group under that one.
    found = [("system", "group_renamed")]
    assert await events(q="Uno") == found and found[0] in await events(q=ann_user.display_name, kind="system")
    assert await events(q="One", kind="system") == [*found, ("system", "joined")]
    # A member's name finds the lines about it: it joined two groups.
    assert await events(q="bot", kind="system") == [("system", "joined")] * 2

    await ann.refused(404, "GROUP_NOT_FOUND", "GET", "/search", group="One")
    await ann.refused(404, "GROUP_NOT_FOUND", "GET", "/search", group="g-222222222222")
    await ann.refused(404, "AGENT_NOT_FOUND", "GET", "/search", agent="a-22222222")
    assert (await ann.refused(422, "INVALID_INPUT", "GET", "/search", from_="yesterday"))["field"] == "from"
    assert (await ann.refused(422, "INVALID_INPUT", "GET", "/search", kind="poem"))["field"] == "kind"


async def test_a_hit_carries_its_whole_text(browser: OpenBrowser, world: World) -> None:
    ann = await browser(await world.user())
    group = (await ann.post("/groups", {"name": "Alpha"}))["id"]
    long = "前言" * 1200 + " needle " + "後記" * 30
    await ann.post(f"/groups/{group}/messages", {"text": long})
    (hit,) = (await ann.get("/search", q="needle"))["items"]
    assert hit["text"] == long


async def test_search_finds_the_words_of_a_form(browser: OpenBrowser, world: World) -> None:
    user = await world.user()
    ann = await browser(user)
    agent = await world.agent(user, await world.group(user))
    asked = [
        {"question": "Which database?", "options": [{"label": "PostgreSQL", "description": "Runs here already."}, "SQLite"]},
        {"question": "Deploy tonight?", "template": "yes_no"},
        {"question": "Which colour?"},
    ]
    form = await world.do(questions.ask, agent.id, "Before I go on", questions=asked)
    answers = [("SQLite", "for now"), ("yes", None), (None, "turquoise")]
    given = [{"picked": [picked] if picked else [], "own_words": own} for picked, own in answers]
    await ann.post(f"/questions/{form.public_id}/answer", {"answers": given})

    async def hits(q: str) -> list[tuple[str, str]]:
        return [(m["kind"], m["question"]["id"]) for m in (await ann.get("/search", q=q))["items"]]

    asked_by, answered_by = ("question", form.public_id), ("answer", form.public_id)
    assert await hits("Runs here already") == [asked_by] and await hits("turquoise") == [answered_by]
    # The answer repeats its questions.
    assert await hits("colour") == [answered_by, asked_by]
    # None of the hub's own words is in either.
    for word in ("optional", "Answer here", "yes_no"):
        assert await hits(word) == [], word


async def test_the_operation_log(browser: OpenBrowser, world: World) -> None:
    ann_user, boss_user = await world.user("ann"), await world.user("boss", admin=True)
    ann, boss = await browser(ann_user), await browser(boss_user)
    gid = (await ann.post("/groups", {"name": "Alpha"}))["id"]
    group = (await ann.get(f"/groups/{gid}"))["id"]
    agent = await world.agent(ann_user, await world.group(ann_user, "Other"), name="worker", brand="codex")
    await ann.patch(f"/groups/{group}", {"name": "Beta"})
    await ann.delete(f"/groups/{group}")
    await boss.post("/admin/users", {"email": "new@example.com"})

    # A deleted group keeps its history, for the people who were in it.
    await boss.refused(404, "GROUP_NOT_FOUND", "GET", "/ops", group=gid)
    of_group = await ann.get("/ops", group=gid)
    assert [o["action"] for o in of_group["items"]] == ["group_deleted", "group_renamed", "group_created"]
    renamed = of_group["items"][1]
    person = {"type": "user", "id": str(ann_user.id), "name": "Ann", "brand": None, "is_lead": False, "public": False}
    assert renamed["actor"] == person | {"email": "ann@example.com", "owner": None, "picture": None, "look": None}
    assert renamed["group"] == {"id": gid, "name": "Beta"} and renamed["detail"]["old_name"] == "Alpha"

    of_agent = (await ann.get("/ops", agent=agent.public_id))["items"]
    assert [o["action"] for o in of_agent] == ["join_approved", "join_requested"]
    asking = of_agent[1]["actor"]
    assert (asking["type"], asking["id"], asking["brand"], asking["email"]) == ("agent", agent.public_id, "codex", None)
    assert asking["owner"] == {"id": str(ann_user.id), "name": "Ann", "email": "ann@example.com", "picture": None}
    assert of_agent[0]["agent"] == {"id": agent.public_id, "name": "worker", "brand": "codex", "look": None}
    assert of_agent[0]["detail"]["kind"] == "join"
    added = (await ann.get("/ops", action="user_added"))["items"]
    assert [(o["user"]["email"], o["actor"]["name"]) for o in added] == [("new@example.com", "Boss")]
    assert {o["action"] for o in (await ann.get("/ops", user=boss_user.id))["items"]} == {"user_added"}
    everything = await ann.get("/ops")
    page = await ann.get("/ops", limit=2)
    rest = await ann.get("/ops", before=page["next"])
    assert page["items"] + rest["items"] == everything["items"] and rest["next"] is None
    await ann.refused(422, "INVALID_INPUT", "GET", "/ops", action="nothing")
    await ann.refused(404, "GROUP_NOT_FOUND", "GET", "/ops", group="Beta")

    # What only an earlier version wrote stays readable.
    async with world.db.transaction() as session:
        row = await session.scalar(select(Group.id).where(Group.public_id == gid))
        oplog.record(session, oplog.by_user(ann_user.id), oplog.Action.WARNING_DISMISSED, group_id=row)
    (old,) = (await ann.get("/ops", action="warning_dismissed"))["items"]
    assert (old["actor"]["name"], old["group"]["id"]) == ("Ann", gid)


# --- queries ---


@contextmanager
def counted(world: World) -> Iterator[list[str]]:
    seen: list[str] = []

    def note(_c: object, _cursor: object, statement: str, *_: object) -> None:
        seen.append(statement)

    engine = world.db.engine.sync_engine
    event.listen(engine, "before_cursor_execute", note)
    try:
        yield seen
    finally:
        event.remove(engine, "before_cursor_execute", note)


async def fill(world: World, ann: User, boss: User, browser: Browser, round: int) -> TestAgent:
    """More of everything that the lists show."""
    group = await world.group(ann, f"Group {round}")
    other = await world.user(f"other{round}", signed_in=True)
    agent = await world.agent(ann, group, name="worker")
    await world.agent(other, group, name="helper")
    await world.standing(boss, group, name=f"Public {round}")
    await browser.patch(f"/groups/{group.public_id}", {"lead_agent_id": agent.public_id, "paused": round % 2 == 0})
    await world.do(questions.ask, agent.id, f"Question {round}?", group_ref=group.public_id)
    await world.request(ann, group, "waiting")
    await world.do(invites.ask, agent.id, group.public_id, ["tests", "docs"], "to test")
    await browser.post(f"/groups/{group.public_id}/messages", {"text": "to one", "to_agent_id": agent.public_id})
    await browser.post(f"/agents/{agent.public_id}/direct", {"text": "in private"})
    await browser.post(f"/people/{other.id}/direct", {"text": "to a person"})
    await world.send(agent, group, "to my user", to="user")
    # Files, one of them deleted by a user: who did it is shown with the message.
    await world.file(agent, group, b"kept", to="user", name=f"kept{round}.txt")
    for where, by in ((group, boss), (None, ann)):
        gone = await world.file(agent, where, b"gone", to="user", name=f"gone{round}.txt")
        await world.do(files.delete_by_user, by, gone.public_id)
    await world.user(f"new{round}", status=UserStatus.PENDING)
    await world.go_offline(agent)
    return agent


async def test_lists_take_a_fixed_number_of_queries(browser: OpenBrowser, world: World) -> None:
    """Not one per row."""
    ann, boss = await world.user("ann", admin=True), await world.user("boss", admin=True)
    client = await browser(ann)
    agent = await fill(world, ann, boss, client, 0)
    group = agent and (await client.get("/groups"))["items"][0]["id"]
    paths = [
        *("/chats", "/todo", "/groups", "/agents", "/standing-agents", "/joins", "/questions", "/admin/users", "/search", "/ops"),
        *(f"/groups/{group}", f"/groups/{group}/messages", f"/agents/{agent.public_id}", f"/agents/{agent.public_id}/messages"),
        f"/agents/{agent.public_id}/direct",
    ]

    async def queries() -> dict[str, int]:
        numbers = {}
        for path in paths:
            await client.get(path)
            with counted(world) as seen:
                await client.get(path)
            numbers[path] = len(seen)
        return numbers

    few = await queries()
    for round in range(1, 5):
        await fill(world, ann, boss, client, round)
    # More rows in the lists of one group and one agent as well.
    for number in range(5):
        await client.post(f"/groups/{group}/messages", {"text": str(number)})
        await client.post(f"/agents/{agent.public_id}/direct", {"text": str(number)})
        for where in (group, None):
            gone = await world.file(agent, where and await world.named(where), b"x", to="user")
            await world.do(files.delete_by_user, boss if where else ann, gone.public_id)
    assert len((await client.get("/chats"))["groups"]) == 5 and len((await client.get("/todo"))["joins"]) == 5
    assert await queries() == few
    assert max(few.values()) <= 40, few
