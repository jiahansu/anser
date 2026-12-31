"""The routes of the backups. The rules are in tests/core/test_backup.py; here the host speaks in its own words, through
deploy/backup_hub.sql, and with the database's own clock."""

import json
import time
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest
from fastapi import FastAPI

from app import clock
from app.models import User
from app.settings import Settings
from tests.api.conftest import OpenBrowser
from tests.api.support import Browser
from tests.support import FakeClock, World, host_says

type Says = Callable[..., list[list[str]]]
DEFAULTS = {
    "enabled": True, "every": "day", "hours": 6, "weekday": 1, "monthday": 1, "time": "03:30", "keep": 5, "target": "here",
}  # fmt: skip
HERE = "here\there\t-\t-\tt\t-\tt\tt\t-\t-\t5000000000\t1798300000\t2"
NAS = "nas\tfolder\t/mnt/nas\tkeeper@nas:/volume1\tt\tage1abc...xyz\tf\tf\tssh-ed25519 AAAA x\tt\t-\t-\t0"
THEIRS = "old-host\tfolder\t/mnt/old\t-\tf\t-\t-\t-\t-\t-\t-\t-"
MADE = (
    "nas\t000001_20261226-033004\t1798227004\tmanual\t1\t-\t1a2b3c4\t-\tt\n"
    "nas\t000002_20261227-033004\t1798313404\tscheduled\t88\t4\t1a2b3c4\tfailed\tf"
)


@pytest.fixture
def says(world: World, database_url: str) -> Says:
    return lambda do, **values: host_says(database_url, do, **values)


@pytest.fixture
def seen(says: Says) -> Callable[..., None]:
    def look(*targets: str, **more: str) -> None:
        told = {"changed": "-", "offset": "+08:00", "next": "-", "waiting": "-", "generations": ""} | more
        says("seen", **told, targets="\n".join(targets))

    return look


@pytest.fixture
async def boss_user(world: World) -> User:
    return await world.user("boss", admin=True)


@pytest.fixture
async def boss(browser: OpenBrowser, boss_user: User) -> Browser:
    return await browser(boss_user)


async def test_a_new_hub(boss: Browser) -> None:
    assert await boss.get("/admin/backup") == {
        "settings": DEFAULTS, "limits": {"min": 5, "max": 60, "manual": 3, "days": 5}, "asked_at": None, "taken": True,
        "host": None, "last_good_at": None, "next_at": None, "waiting_at": None, "last_test": None, "targets": [], "runs": [],
    }  # fmt: skip


async def test_for_administrators_only(browser: OpenBrowser, world: World) -> None:
    ann, nobody = await browser(await world.user("ann")), await browser(None)
    for method, path, body in (
        ("GET", "/admin/backup", None), ("PATCH", "/admin/backup", {"enabled": False}), ("POST", "/admin/backup/run", None),
    ):  # fmt: skip
        await ann.refused(403, "FORBIDDEN", method, path, body)
        await nobody.refused(401, "AUTH_REQUIRED", method, path, body)


async def test_the_settings_and_the_host_that_takes_them(boss: Browser, says: Says, seen: Callable[..., None]) -> None:
    seen(HERE, NAS, THEIRS)
    given = {"every": "week", "weekday": 7, "time": "04:15", "keep": 7, "target": "nas"}
    await boss.patch("/admin/backup", given)
    found = await boss.get("/admin/backup")
    assert found["settings"] == DEFAULTS | given and not found["taken"]
    [[*values, _asked, _by, changed, by_a_person]] = says("settings")
    assert values == ["t", "week", "6", "7", "1", "04:15", "7", "nas"] and by_a_person == "t"
    seen(HERE, NAS, THEIRS, changed=changed)
    assert (await boss.get("/admin/backup"))["taken"]
    await boss.patch("/admin/backup", {})
    assert (await boss.get("/admin/backup"))["taken"]


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"keep": 4}, "keep"),
        ({"keep": "7"}, "keep"),
        ({"keep": 7.0}, "keep"),
        ({"keep": None}, "keep"),
        ({"hours": True}, "hours"),
        ({"weekday": 8}, "weekday"),
        ({"monthday": 32}, "monthday"),
        ({"time": "3:30"}, "time"),
        ({"time": 330}, "time"),
        ({"every": "year"}, "every"),
        ({"enabled": 1}, "enabled"),
        ({"enabled": None}, "enabled"),
        ({"target": "nas"}, "target"),
        ({"target": "keeper@nas:/volume1"}, "target"),
        # A place is given to the host only.
        *(({"keep": 7, name: "/mnt/x"}, name) for name in ("place", "path", "host", "key", "public_key", "mounted_from")),
        ({"at": "04:15"}, "at"),
        ({"asked_at": "2026-12-27T03:30:00Z"}, "asked_at"),
        ({"id": 2}, "id"),
        ({"changed_at": None}, "changed_at"),
        ([], "body"),
    ],
)
async def test_what_is_refused_names_its_field(boss: Browser, body: object, field: str) -> None:
    assert (await boss.refused(422, "INVALID_INPUT", "PATCH", "/admin/backup", body))["field"] == field
    assert (await boss.get("/admin/backup"))["settings"] == DEFAULTS


async def test_what_the_host_tells(boss: Browser, seen: Callable[..., None]) -> None:
    seen(HERE, NAS, THEIRS, generations=MADE, next="1798399800", waiting="1798313404")
    found = await boss.get("/admin/backup")
    assert found["host"]["alive"] and found["host"]["offset"] == "+08:00"
    assert datetime.fromisoformat(found["next_at"]).timestamp() == 1798399800
    assert datetime.fromisoformat(found["waiting_at"]).timestamp() == 1798313404
    here, nas, theirs = found["targets"]
    assert here == {
        "name": "here", "kind": "here", "place": None, "mounted_from": None, "usable": True, "encrypted_to": None,
        "hard_links": True, "same_disk": True, "key": None, "free": 5_000_000_000, "missing": 2,
        "generations": [],
    }  # fmt: skip
    assert (nas["place"], nas["mounted_from"], nas["encrypted_to"]) == ("/mnt/nas", "keeper@nas:/volume1", "age1abc...xyz")
    assert nas["key"] == {"public": "ssh-ed25519 AAAA x", "limited": True} and nas["free"] is None
    assert (nas["missing"], theirs["missing"]) == (0, 0)
    newest, older = nas["generations"]
    assert (newest["name"], newest["added"], newest["trial"], newest["damaged"]) == ("000002_20261227-033004", 4, "failed", False)
    assert (older["kind"], older["added"], older["trial"], older["damaged"]) == ("manual", None, None, True)
    assert not theirs["usable"] and theirs["hard_links"] is None


async def test_asked_for_begun_and_done(
    boss: Browser, boss_user: User, browser: OpenBrowser, world: World, says: Says, seen: Callable[..., None]
) -> None:
    await boss.refused(409, "BACKUP_HOST_AWAY", "POST", "/admin/backup/run")
    seen(HERE)
    await boss.post("/admin/backup/run")
    asked = (await boss.get("/admin/backup"))["asked_at"]
    assert abs(datetime.fromisoformat(asked) - clock.now()) < timedelta(minutes=1)
    other = await browser(await world.user("second", admin=True))
    await other.refused(409, "BACKUP_RUNNING", "POST", "/admin/backup/run")

    [[*_, second, by, _changed, _set]] = says("settings")
    run, now = uuid4(), int(time.time())
    says("runs", fresh="f", asked=second, lines=f"{run}\tmanual\trunning\there\t-\t{now}\t-\t-\t-\t-\t-\t{by}\t-")
    found = await boss.get("/admin/backup")
    [row] = found["runs"]
    assert found["asked_at"] is None and found["last_good_at"] is None
    assert (row["id"], row["state"], row["ended_at"]) == (str(run), "running", None)
    assert row["asked_by"] == {"id": str(boss_user.id), "name": "Boss", "email": "boss@example.com", "picture": None}
    await other.refused(409, "BACKUP_RUNNING", "POST", "/admin/backup/run")

    done = f"{run}\tmanual\tdone\there\t000001_x\t{now}\t{now + 9}\t88\t4\t2\t-\t{by}\t-"
    failed = f"{uuid4()}\tscheduled\tfailed\there\t-\t{now - 60}\t{now}\t-\t-\t-\tno_room\t-\t<script>alert(1)</script>"
    says("runs", fresh="f", asked="-", lines=f"{done}\n{failed}")
    found = await boss.get("/admin/backup")
    row, other_row = found["runs"]
    assert (row["state"], row["generation"], row["bytes"], row["added"], row["mended"]) == ("done", "000001_x", 88, 4, 2)
    assert datetime.fromisoformat(found["last_good_at"]).timestamp() == now
    assert (other_row["problem"], other_row["detail"], other_row["asked_by"]) == ("no_room", "<script>alert(1)</script>", None)


async def test_the_newest_thirty_runs(boss: Browser, world: World) -> None:
    now = clock.now()
    for n in range(32):
        await world.backup_ran(now - timedelta(minutes=n), detail=str(n))
    assert [run["detail"] for run in (await boss.get("/admin/backup"))["runs"]] == [str(n) for n in range(30)]


async def test_the_last_trial_restore(boss: Browser, world: World, fake_clock: FakeClock) -> None:
    for state, problem, result in (
        ("failed", "test_failed", "failed"),
        ("failed", "test_not_run", "not_run"),
        ("done", None, "passed"),
    ):
        fake_clock.advance(minutes=1)
        run = await world.backup_ran(state=state, kind="test", problem=problem)
        last = (await boss.get("/admin/backup"))["last_test"]
        assert last["result"] == result and datetime.fromisoformat(last["at"]) == run.ended_at


async def test_every_administrator_is_warned_at_once(
    live_app: FastAPI, sessions: Callable[..., Any], world: World, boss_user: User, seen: Callable[..., None]
) -> None:
    boss = await sessions(live_app, boss_user)
    second, ann = [await sessions(live_app, await world.user(name, admin=name == "second")) for name in ("second", "ann")]
    seen(HERE, NAS)
    before = (await second.get("/chats"))["todo_count"]
    async with second.events() as stream, ann.events() as of_ann:
        while not await stream.quiet():
            pass
        while not await of_ann.quiet():
            pass
        await boss.patch("/admin/backup", {"enabled": False})
        assert await stream.hint() == ("todo", {})
        assert await of_ann.quiet()
    kinds = {w["kind"] for w in (await second.get("/todo"))["warnings"]}
    assert kinds == {"backup_off", "backup_same_disk", "backup_gone"} and (await second.get("/chats"))["todo_count"] == before + 1
    assert (await ann.get("/todo"))["warnings"] is None


async def test_the_log_names_no_place(boss: Browser, seen: Callable[..., None]) -> None:
    seen(HERE, NAS)
    await boss.patch("/admin/backup", {"enabled": False, "every": "hours", "keep": 9, "target": "nas"})
    await boss.patch("/admin/backup", {"enabled": True})
    await boss.post("/admin/backup/run")
    rows = (await boss.get("/ops"))["items"]
    assert [(row["action"], row["detail"]) for row in rows] == [
        ("backup_asked", {}),
        ("backup_on", {}),
        ("backup_changed", {"change": "target", "from": "here", "to": "nas"}),
        ("backup_changed", {"change": "keep", "from": "5", "to": "9"}),
        ("backup_changed", {"change": "when", "from": "day 0 03:30", "to": "hours 6 03:30"}),
        ("backup_off", {}),
    ]
    assert "/mnt" not in json.dumps(rows) and "keeper" not in json.dumps(rows)


async def test_no_answer_holds_a_secret(boss: Browser, seen: Callable[..., None], settings: Settings) -> None:
    """Whatever a fault on the host puts where the public key belongs."""
    private = "-----BEGIN OPENSSH PRIVATE KEY----- b3BlbnNzaC1rZXktdjEAAAA -----END OPENSSH PRIVATE KEY-----"
    seen(HERE, NAS.replace("ssh-ed25519 AAAA x", private))
    answer = json.dumps(await boss.get("/admin/backup"))
    assert "PRIVATE KEY" not in answer and "b3BlbnNzaC1rZXktdjEAAAA" not in answer
    assert settings.key_secret.get_secret_value() not in answer
