"""Major item 17 — the backups: settings, "back up now", what the host tells, warnings. Plan: section 4, item 17.

Runs alone: the settings, the host's words and the warnings are one for the whole hub. The host is played by its own
statements (`hub.host_says`, deploy/backup_hub.sql); no backup is made here (deploy/tests/run.sh does that).
"""

import json
import os
import time
import uuid
from datetime import datetime
from typing import Any

from lib import hub
from lib.hub import eq, expect, once

ITEM = "17 Backups"
PHASE = "last"

HOUR, DAY = 3600, 86400
DEFAULTS = {
    "enabled": True, "every": "day", "hours": 6, "weekday": 1, "monthday": 1, "time": "03:30", "keep": 5, "target": "here",
}  # fmt: skip
PLACE, FROM = "/mnt/m17", "keeper@m17:/volume1"


@once
def ann() -> hub.Web:
    """No administrator, but for a while in 17.9."""
    return hub.person("m17-ann", "Ann Seventeen")


# --- the host's side ---


def line(*fields: Any) -> str:
    return "\t".join("-" if f is None else {True: "t", False: "f"}[f] if isinstance(f, bool) else str(f) for f in fields)


def target(
    name: str, kind: str, *, usable: bool = True, same_disk: bool | None = False, key: str | None = None, missing: int = 0
) -> str:
    place, source = (None, None) if kind == "here" else (f"{PLACE}/{name}", FROM)
    return line(name, kind, place, source, usable, None, True, same_disk, key, key and True, 5_000_000_000, 1, missing)


HERE, NAS = target("here", "here", same_disk=True), target("nas", "folder")
OLD_HOST = target("old-host", "folder", usable=False)


def seen(*targets: str, **more: str) -> None:
    """The host looked around just now."""
    told = {"changed": "-", "offset": "+08:00", "next": "-", "waiting": "-", "generations": ""}
    hub.host_says("seen", **told | more, targets="\n".join(targets or (HERE, NAS, OLD_HOST)))


def run(ago: float = 60, state: str = "done", kind: str = "scheduled", *, id: str | None = None, **more: Any) -> str:
    names = ("target", "generation", "ended", "bytes", "added", "mended", "problem", "asked_by", "detail")
    started = int(time.time() - ago)
    fields = {"target": "here", "ended": None if state == "running" else started + 30} | more
    target, generation, ended, *rest = (fields.get(name) for name in names)
    return line(id or uuid.uuid4(), kind, state, target, generation, started, ended, *rest)


def journal(*lines: str, asked: str = "-") -> None:
    hub.host_says("runs", fresh="f", asked=asked, lines="\n".join(lines))


# --- the page's side ---


def shown() -> dict[str, Any]:
    return hub.admin().get("/admin/backup")


def patch(**values: Any) -> None:
    hub.admin().do("PATCH", "/admin/backup", values, 204)


def warnings(who: hub.Web | None = None) -> dict[str, str | None]:
    return {w["kind"]: w["at"] for w in (who or hub.admin()).get("/todo")["warnings"] if w["kind"].startswith("backup")}


def seconds(instant: str) -> float:
    return datetime.fromisoformat(instant).timestamp()


def log(count: int) -> list[tuple[str, dict[str, str]]]:
    return [(row["action"], row["detail"]) for row in hub.admin().get(f"/ops?limit={count}")["items"]]


def t17_1() -> str:
    # On a stack of this run nobody was here before.
    if os.environ.get("API_TEST_FRESH") != "1":
        hub.no_backups()
    eq(
        shown(),
        {
            "settings": DEFAULTS, "limits": {"min": 5, "max": 60, "manual": 3, "days": 5}, "asked_at": None, "taken": True,
            "host": None, "last_good_at": None, "next_at": None, "waiting_at": None, "last_test": None, "targets": [], "runs": [],
        },
        "a new hub",
    )  # fmt: skip
    eq(warnings(), {}, "and nobody is warned of anything yet")
    return "every day at 03:30, 5 generations, `here`; the host was never seen"


def t17_2() -> str:
    nobody = hub.Web("nobody", None)
    for method, path, body in (
        ("GET", "/admin/backup", None), ("PATCH", "/admin/backup", {"enabled": False}), ("POST", "/admin/backup/run", None),
    ):  # fmt: skip
        nobody.refused(method, path, body, 401, "AUTH_REQUIRED")
        ann().refused(method, path, body, 403, "FORBIDDEN")
    eq(shown()["settings"], DEFAULTS, "and nothing changed")
    return "401 signed out, 403 for everybody else, on all three routes"


def t17_3() -> str:
    hub.no_backups()
    seen()
    wanted = dict(DEFAULTS)
    for name, value in (
        ("every", "week"), ("weekday", 7), ("time", "04:15"), ("keep", 7), ("target", "nas"), ("enabled", False),
        ("every", "month"), ("monthday", 31), ("every", "hours"), ("hours", 12), ("enabled", True), ("keep", 60), ("keep", 5),
    ):  # fmt: skip
        patch(**{name: value})
        wanted[name] = value
        eq(shown()["settings"], wanted, f"after {name} = {value}: that one, and the others as they were")
    [[*values, _asked, _by, _changed, by_a_person]] = hub.host_says("settings")
    eq((values, by_a_person), (["t", "hours", "12", "7", "31", "04:15", "5", "nas"], "t"), "what the host reads")
    return "each of the eight fields alone; the host reads the same"


def t17_4() -> str:
    hub.no_backups()
    count = 0
    for name, *values in (
        ("keep", 4, 61, "7", None), ("hours", 5, 0), ("weekday", 0, 8), ("monthday", 0, 32), ("time", "24:00", "3:30", ""),
        ("every", "year"), ("enabled", 1, None),
    ):  # fmt: skip
        for value in values:
            # Together with one that is good: nothing of the request is done.
            error = hub.admin().refused("PATCH", "/admin/backup", {"monthday": 5} | {name: value}, 422, "INVALID_INPUT")
            eq(error.get("field"), name, f"{name} = {value!r} is refused by its name")
            count += 1
    eq(shown()["settings"], DEFAULTS, "and nothing changed")
    return f"{count} values refused, each with its field"


def t17_5() -> str:
    hub.no_backups()
    seen()
    boss = hub.admin()
    for name in ("gone", "old-host", f"{PLACE}/nas", "keeper@m17:/volume1", "NAS", "", "../nas"):
        error = boss.refused("PATCH", "/admin/backup", {"target": name}, 422, "INVALID_INPUT")
        eq(error.get("field"), "target", f"{name!r} is no destination to choose")
        expect(not name or name not in error["message"], f"and the refusal does not repeat it: {error['message']}")
    for name in ("place", "path", "host", "key", "public_key", "mounted_from"):
        error = boss.refused("PATCH", "/admin/backup", {"target": "nas", name: "/mnt/elsewhere"}, 422, "INVALID_INPUT")
        eq(error.get("field"), name, "no field takes a place or a key")
    eq(shown()["settings"], DEFAULTS, "nothing changed")
    patch(target="nas")
    eq(shown()["settings"]["target"], "nas", "one the host told of")
    return "only by a name the host told of, and not one for restoring only"


def t17_6() -> str:
    hub.no_backups()
    boss = hub.admin()
    boss.refused("POST", "/admin/backup/run", None, 409, "BACKUP_HOST_AWAY")
    seen()
    hub.shift("UPDATE ops_status SET at = now() - interval '11 minutes' WHERE name = 'backup_host'")
    eq(shown()["host"]["alive"], False, "silent for 11 minutes")
    boss.refused("POST", "/admin/backup/run", None, 409, "BACKUP_HOST_AWAY")
    seen()
    eq((shown()["host"]["alive"], shown()["host"]["offset"]), (True, "+08:00"), "a sign of life")
    patch(enabled=False)
    boss.do("POST", "/admin/backup/run", None, 202)
    expect(abs(seconds(shown()["asked_at"]) - time.time()) < 60, "taken also while the schedule is off")
    boss.refused("POST", "/admin/backup/run", None, 409, "BACKUP_RUNNING")

    [[*_, asked, by, _changed, _set]] = hub.host_says("settings")
    eq(by, boss.id, "the host reads who asked")
    mine = str(uuid.uuid4())
    journal(run(0, "running", "manual", id=mine, asked_by=by), asked=asked)
    found = shown()
    [row] = found["runs"]
    eq((found["asked_at"], row["id"], row["kind"], row["state"]), (None, mine, "manual", "running"), "the host took it")
    eq((row["asked_by"]["id"], row["asked_by"]["email"], row["ended_at"]), (boss.id, boss.email, None), "with who asked")
    boss.refused("POST", "/admin/backup/run", None, 409, "BACKUP_RUNNING")
    told = shown()["host"]
    hub.shift("UPDATE ops_status SET at = now() - interval '11 minutes' WHERE name = 'backup_host'")
    eq(shown()["host"]["alive"], False, "a run that goes on and on")
    hub.host_says("alive")
    now = shown()["host"]
    eq({**now, "seen_at": None}, {**told, "seen_at": None}, "each minute it says that it is there, and nothing else")
    journal(run(0, "done", "manual", id=mine, asked_by=by))
    boss.do("POST", "/admin/backup/run", None, 202)
    hub.shift("UPDATE backup_settings SET asked_at = asked_at - interval '61 minutes'")
    eq(shown()["asked_at"], None, "one that nobody took within the hour is over")
    boss.do("POST", "/admin/backup/run", None, 202)
    return "409 while the host is away, 202, 409 until the host is done; again after an hour that nobody took it"


def t17_7() -> str:
    hub.no_backups()
    mine, script = str(uuid.uuid4()), "<script>alert(1)</script> it's \"bad\" \\ 備份"
    journal(run(1200, "failed", id=mine, problem="target_away", detail="first look"))
    journal(run(600, "failed", id=mine, problem="target_away", detail=script))
    found = shown()
    [row] = found["runs"]
    eq((row["id"], row["problem"], row["detail"]), (mine, "target_away", script), "one row, as it was written last, as text")
    expect(abs(time.time() - 600 - seconds(row["started_at"])) < 60, "with the newest time")
    eq(found["last_good_at"], None, "a failed one is no good one")
    good = run(300, generation="000001_20261227-033004", bytes=2**40, added=4_000_000)
    journal(good, run(-365 * DAY), run(100, "failed", problem="a_newer_code"))
    found = shown()
    row = next(r for r in found["runs"] if r["id"] == good.split("\t")[0])
    eq((row["generation"], row["bytes"], row["added"]), ("000001_20261227-033004", 2**40, 4_000_000), "names and sizes")
    expect(abs(time.time() - 300 - seconds(found["last_good_at"])) < 60, "a good one a year ahead is not the last good one")
    expect("a_newer_code" in [r["problem"] for r in found["runs"]], "a code that this version does not know is passed on")
    journal(*(run(1000 + n) for n in range(40)))
    times = [r["started_at"] for r in shown()["runs"]]
    eq((len(times), times), (30, sorted(times, reverse=True)), "the newest 30, newest first")
    return "a run is one row however often it is written; the newest 30"


def t17_8() -> str:
    hub.no_backups()
    patch(keep=6)
    eq(shown()["taken"], False, "the host does not have it yet")
    seen(changed=hub.host_says("settings")[0][-2])
    eq(shown()["taken"], True, "now it has")
    patch(keep=6)
    eq(shown()["taken"], True, "the same once more is no change")
    patch(time="05:00")
    eq(shown()["taken"], False, "another change")
    return "`taken` follows the host"


def t17_9() -> str:
    hub.no_backups()
    journal(run())
    boss, second = hub.admin(), ann()
    eq(second.get("/todo")["warnings"], None, "warnings are for administrators only")
    boss.do("PATCH", f"/admin/users/{second.id}", {"is_admin": True}, 204)
    try:
        before = {who.email: who.get("/chats")["todo_count"] for who in (boss, second)}
        patch(enabled=False)
        for who in (boss, second):
            expect(warnings(who).get("backup_off"), f"{who.email} sees that it is off, and since when: {warnings(who)}")
            eq(who.get("/chats")["todo_count"], before[who.email] + 1, "one entry more in the to-do")
        hub.shift("UPDATE backup_runs SET started_at = started_at - interval '40 days'")
        eq(list(warnings()), ["backup_off"], "off says it all: no `backup_old` beside it")
        hub.shift("UPDATE backup_runs SET started_at = started_at + interval '40 days'")
        second.do("PATCH", "/admin/backup", {"enabled": True}, 204)
        eq((warnings(), warnings(second)), ({}, {}), "on again: gone for both")
    finally:
        boss.do("PATCH", f"/admin/users/{second.id}", {"is_admin": False}, 204)
    return "every administrator is warned that the backup is off, nobody else"


def t17_10() -> str:
    hub.no_backups()
    old = run(27 * HOUR)
    journal(old)
    last = seconds(warnings()["backup_old"] or "")
    expect(abs(time.time() - 27 * HOUR - last) < 60, "27 hours: too old for every day, and when it was")
    patch(every="week")
    eq(warnings(), {}, "not for every week")
    patch(every="hours", hours=12)
    eq(list(warnings()), ["backup_old"], "for every 12 hours it is")
    journal(run(60, "failed", problem="no_room"), run(-DAY), run(60, "done", "test"))
    eq(list(warnings()), ["backup_old"], "neither a failed one, nor one from tomorrow, nor a trial restore helps")
    journal(run(60, kind="manual"))
    eq(warnings(), {}, "a good one does")
    return "`backup_old` after the period and two hours"


def t17_11() -> str:
    hub.no_backups()
    journal(run(900))
    made = line("here", "000001_20261227-033004", int(time.time() - 900), "scheduled", 88, None, "1a2b3c4", "failed", False)
    seen(HERE, generations=made)
    for ago, problem, result in ((600, "test_failed", "failed"), (300, "test_not_run", "not_run")):
        journal(run(ago, "failed", "test", problem=problem))
        last = shown()["last_test"]
        eq(last["result"], result, f"after {problem}")
        eq(warnings(), {"backup_untested": last["at"]}, "a warning, with when it was")
    [kept] = shown()["targets"][0]["generations"]
    eq((kept["name"], kept["trial"]), ("000001_20261227-033004", "failed"), "the generation stays in the list, marked")
    journal(run(60, "done", "test"))
    eq((shown()["last_test"]["result"], warnings()), ("passed", {}), "the next one passes: gone")
    return "`backup_untested` whether the trial failed or could not be made"


def t17_12() -> str:
    hub.no_backups()
    journal(run())
    seen(HERE)
    eq(warnings(), {}, "only `here`: every new hub is like that")
    seen(HERE, OLD_HOST)
    eq(warnings(), {}, "one for restoring only is no better place")
    seen(HERE, NAS)
    expect(warnings().get("backup_same_disk"), "a better one is there, and `here` is in use")
    patch(target="nas")
    eq(warnings(), {}, "the better one is in use")
    patch(target="here")
    expect(warnings().get("backup_same_disk"), "back on the database's own disk")
    return "`backup_same_disk` only while a better destination can be used"


def t17_13() -> str:
    hub.no_backups()
    seen()
    patch(enabled=False)
    patch(enabled=True, every="month", monthday=31, keep=9, target="nas")
    patch(enabled=True, keep=9)
    patch(every="hours")
    hub.admin().do("POST", "/admin/backup/run", None, 202)
    eq(
        log(7),
        [
            ("backup_asked", {}),
            ("backup_changed", {"change": "when", "from": "month 31 03:30", "to": "hours 6 03:30"}),
            ("backup_changed", {"change": "target", "from": "here", "to": "nas"}),
            ("backup_changed", {"change": "keep", "from": "5", "to": "9"}),
            ("backup_changed", {"change": "when", "from": "day 0 03:30", "to": "month 31 03:30"}),
            ("backup_on", {}),
            ("backup_off", {}),
        ],
        "one row for each thing that changed, none for what stayed",
    )
    rows = json.dumps(ann().get("/ops?limit=200"))
    expect(PLACE not in rows and FROM not in rows, "everybody reads the log: no row says where a destination is")
    return "seven rows: off, on, when, how many, where to by name, asked for"


def t17_14() -> str:
    hub.no_backups()
    private = "-----BEGIN OPENSSH PRIVATE KEY----- b3BlbnNzaC1rZXktbTE3 -----END OPENSSH PRIVATE KEY-----"
    seen(HERE, target("one", "ssh", key="ssh-ed25519 AAAAm17 yanshu backup"), target("two", "ssh", key=private))
    found = shown()
    _, one, two = found["targets"]
    eq(one["key"], {"public": "ssh-ed25519 AAAAm17 yanshu backup", "limited": True}, "the public half")
    eq(two["key"], None, "a private one, put there by a fault on the host, is not passed on")
    answer = json.dumps(found)
    expect("PRIVATE KEY" not in answer and "b3BlbnNzaC1rZXktbTE3" not in answer, "in no other field either")
    settings = dict(row.split("=", 1) for row in (hub.STATE / "env").read_text().splitlines() if "=" in row)
    for name in ("POSTGRES_PASSWORD", "YANSHU_KEY_SECRET", "YANSHU_AUTH_MICROSOFT_CLIENT_SECRET"):
        expect(settings[name] and settings[name] not in answer, f"{name} is not in it")
    return "the public half of a login key, and nothing else secret"


def t17_15() -> str:
    hub.no_backups()
    try:
        seen()
        patch(target="nas")
        waiting = int(time.time() - 27 * HOUR)
        journal(run(51 * HOUR, target="nas", mended=4), run(60, "failed", problem="target_away", target="nas"))
        made = [
            line("nas", f"00000{n}_x", int(time.time() - n * DAY), "scheduled", 88, 4, "1a2b3c4", None, damaged)
            for n, damaged in ((1, True), (2, False))
        ]
        seen(HERE, NAS, generations="\n".join(made), waiting=str(waiting), next=str(int(time.time()) + HOUR))
        found = shown()
        eq(seconds(found["waiting_at"]), waiting, "the time of the copy that waits on the host")
        expect(seconds(found["next_at"]) > time.time(), "and when the next one comes")
        eq(list(warnings()), ["backup_old"], "it is not where it belongs, so the last one is too old all the same")
        nas = found["targets"][1]
        eq((nas["place"], nas["mounted_from"]), (f"{PLACE}/nas", FROM), "where it is, for administrators")
        kept = [(g["name"], g["damaged"]) for g in nas["generations"]]
        eq(kept, [("000002_x", False), ("000001_x", True)], "newest first; one is damaged")
        eq([r["mended"] for r in found["runs"]], [None, 4], "files that a run repaired")
        journal(run(0, target="nas"))
        seen(HERE, NAS)
        eq((shown()["waiting_at"], shown()["next_at"], warnings()), (None, None, {}), "stored")
    finally:
        hub.no_backups()
    return "`waiting_at`, `damaged`, `mended`"


def t17_16() -> str:
    hub.no_backups()
    good, wrong = run(300), str(uuid.uuid4())
    journal(good, run(200, id=wrong))
    expect(abs(time.time() - 200 - seconds(shown()["last_good_at"])) < 60, "the newest good one")
    journal(run(200, "void", id=wrong), run(100, "void"))
    found = shown()
    eq([r["id"] for r in found["runs"]], [good.split("\t")[0]], "taken back; one that was never told is no fault")
    expect(abs(time.time() - 300 - seconds(found["last_good_at"])) < 60, "it counts for nothing")
    return "the host takes back what a wrong clock noted"


def t17_17() -> str:
    hub.no_backups()
    journal(run(target="nas"))
    seen(HERE, target("nas", "folder", missing=2))
    eq([t["missing"] for t in shown()["targets"]], [0, 2], "of each destination, how many are gone that nobody dropped")
    patch(target="here")
    eq("backup_gone" in warnings(), False, "no warning for one that is not in use")
    patch(target="nas")
    eq(warnings(), {"backup_gone": None}, "of the one in use there is, without a time")
    seen()
    eq(([t["missing"] for t in shown()["targets"]], warnings()), ([0, 0, 0], {}), "until enough new ones are there")
    return "`missing`, `backup_gone`"


STEPS = [
    ("17.1", "A new hub: the defaults", t17_1),
    ("17.2", "For administrators only", t17_2),
    ("17.3", "Each setting comes back, and the host reads it", t17_3),
    ("17.4", "Values that are refused, with the field", t17_4),
    ("17.5", "A destination by its name only", t17_5),
    ("17.6", "Back up now", t17_6),
    ("17.7", "Runs", t17_7),
    ("17.8", "The host works with the settings", t17_8),
    ("17.9", "Off: every administrator is warned", t17_9),
    ("17.10", "Too old, by the period", t17_10),
    ("17.11", "A trial restore that did not pass", t17_11),
    ("17.12", "On the disk of the database", t17_12),
    ("17.13", "The log", t17_13),
    ("17.14", "No secret in the answer", t17_14),
    ("17.15", "A copy that waits, damaged and repaired files", t17_15),
    ("17.16", "Runs of a wrong clock", t17_16),
    ("17.17", "Backups that are gone", t17_17),
]
