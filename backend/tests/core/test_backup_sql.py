"""What the backup job of the host says to the database and reads there: every statement of deploy/backup_hub.sql, on the
schema of now. A column renamed on one side breaks here and not one night on the host."""

import re
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import asyncpg
import pytest
from sqlalchemy import select, text

from app.models import BackupKind, BackupRun, BackupSettings, BackupState, OpsStatus
from tests.support import BACKUP_HUB, World, host_says

# Whatever a tool prints or a folder is called must arrive as it is and do nothing.
HOSTILE = """it's "bad" \\ \\q \\! :'line' :do ${x} $$; DROP TABLE backup_runs; -- {%s} 備份 é"""
type Says = Callable[..., list[list[str]]]


@pytest.fixture
def says(world: World, database_url: str) -> Says:
    return lambda do, **values: host_says(database_url, do, **values)


def line(*fields: object) -> str:
    return "\t".join(
        "-" if f is None else {True: "t", False: "f"}.get(f, str(f)) if isinstance(f, bool) else str(f) for f in fields
    )


def run(id: UUID, started: int, state: str = "done", kind: str = "scheduled", **more: Any) -> str:
    names = ("target", "generation", "ended", "bytes", "added", "mended", "problem", "asked_by", "detail")
    assert more.keys() <= set(names)
    target, generation, ended, *rest = (more.get(name) for name in names)
    return line(id, kind, state, target, generation, started, ended, *rest)


async def runs(world: World) -> list[BackupRun]:
    async with world.db.transaction() as session:
        return list(await session.scalars(select(BackupRun).order_by(BackupRun.started_at)))


async def stored(world: World) -> BackupSettings | None:
    async with world.db.transaction() as session:
        return await session.get(BackupSettings, 1)


async def save(world: World, **values: Any) -> None:
    async with world.db.transaction() as session:
        await session.merge(BackupSettings(id=1, **values))


async def test_settings(world: World, says: Says) -> None:
    async with world.db.engine.connect() as connection:
        await connection.execute(text("INSERT INTO backup_settings DEFAULT VALUES"))
        defaults = (await connection.execute(text("SELECT * FROM backup_settings"))).mappings().one()
        await connection.rollback()
    names = ("every", "hours", "weekday", "monthday", "at_time", "keep", "target")
    assert says("settings") == [["t", *(str(defaults[name]) for name in names), "-", "-", "-", "f"]]

    ann = await world.user()
    changed = datetime(2026, 12, 27, 3, 30, 1, 70, tzinfo=UTC)
    asked = datetime(2026, 12, 27, 5, 0, 7, 999_999, tzinfo=UTC)
    values = {"every": "hours", "hours": 12, "weekday": 7, "monthday": 31, "at_time": "23:59", "keep": 60, "target": "nas-2"}
    await save(world, enabled=False, asked_at=asked, asked_by_id=ann.id, changed_at=changed, **values)
    assert says("settings") == [
        ["f", *map(str, values.values()), str(int(asked.timestamp())), str(ann.id), "2026-12-27T03:30:01.000070Z", "t"]
    ]


async def test_a_run_goes_on_and_answers_the_request(world: World, says: Says) -> None:
    ann = await world.user()
    now = int(time.time())
    asked = datetime.fromtimestamp(now, UTC) + timedelta(milliseconds=700)
    await save(world, asked_at=asked, asked_by_id=ann.id)
    [[*_, second, by, _changed, _set]] = says("settings")
    mine = uuid4()
    assert says("runs", fresh="f", asked=second, lines=run(mine, now, "running", "manual", target="here", asked_by=by)) == []
    [row] = await runs(world)
    assert (row.id, row.kind, row.state, row.asked_by_id, row.ended_at) == (mine, "manual", "running", ann.id, None)
    settings = await stored(world)
    assert settings and (settings.asked_at, settings.asked_by_id) == (None, None)

    # A request that came after the one that was read stays for the next minute.
    await save(world, asked_at=asked + timedelta(seconds=1), asked_by_id=ann.id)
    done = run(
        mine, now, "failed", "manual", target="nas", generation="000001_x", ended=now + 60, bytes=2**40, added=0, mended=2,
        problem="copy_failed", asked_by=ann.id, detail=HOSTILE,
    )  # fmt: skip
    says("runs", fresh="f", asked=second, lines=done + "\tthe journal keeps more columns\n")
    [row] = await runs(world)
    assert (row.state, row.target, row.generation, row.bytes, row.added, row.mended) == ("failed", "nas", "000001_x", 2**40, 0, 2)
    assert (row.problem, row.detail, row.ended_at) == ("copy_failed", HOSTILE, datetime.fromtimestamp(now + 60, UTC))
    settings = await stored(world)
    assert settings and settings.asked_at


async def test_a_run_that_is_odd_does_not_stop_the_others(world: World, says: Says) -> None:
    now = int(time.time())
    first, second = uuid4(), uuid4()
    lines = [
        run(first, now - 60, "running"),
        run(first, now - 60, "interrupted"),  # its end is not known: now
        run(second, now, "failed", ended=now, asked_by=uuid4(), detail="字" * 600 + "\nsecond line of a message\n"),
    ]
    says("runs", fresh="f", asked="-", lines="\n".join(lines))
    one, two = await runs(world)
    assert (one.id, one.state) == (first, "interrupted") and one.ended_at and abs(one.ended_at.timestamp() - now) < 60
    # Somebody whom this database does not know, after an older dump was loaded.
    assert (two.id, two.asked_by_id, two.detail) == (second, None, "字" * 500)


async def test_as_many_runs_stay_as_in_the_journal(world: World, says: Says) -> None:
    now = int(time.time())
    good, tried, ahead = uuid4(), uuid4(), uuid4()
    kept = {good: run(good, now - 900_000, ended=now), tried: run(tried, now - 800_000, "failed", "test", ended=now)}
    older = [run(uuid4(), now - 950_000, ended=now), run(uuid4(), now - 940_000, "done", "test", ended=now)]
    says("runs", fresh="f", asked="-", lines="\n".join([*older, *kept.values(), run(ahead, now + 9_000_000, ended=now)]))
    failed = [run(uuid4(), now - n, "failed", ended=now) for n in range(210)]
    for part in range(0, 210, 50):
        says("runs", fresh="f", asked="-", lines="\n".join(failed[part : part + 50]))
    left = [row.id for row in await runs(world)]
    assert len(left) == 202 and {*left[:2], left[-1]} == {good, tried, ahead}

    # After a restore this host's journal takes the place of the loaded rows.
    says("runs", fresh="t", asked="-", lines="\n".join(kept.values()))
    assert {row.id for row in await runs(world)} == kept.keys()
    says("runs", fresh="t", asked="-", lines="")
    assert await runs(world) == []


async def test_a_run_of_a_wrong_clock_goes_again(world: World, says: Says) -> None:
    now = int(time.time())
    ahead, good, other = uuid4(), uuid4(), uuid4()
    says("runs", fresh="f", asked="-", lines=f"{run(ahead, now + 9_000_000, ended=now)}\n{run(good, now, ended=now)}")
    # Found out later: the host tells it with the next ones. One that the hub never knew is no fault.
    void = [run(ahead, now + 9_000_000, "void", ended=now), run(other, now + 1, "void")]
    says("runs", fresh="f", asked="-", lines="\n".join(void))
    assert [row.id for row in await runs(world)] == [good]


async def test_a_sign_of_life(world: World, says: Says) -> None:
    await save(world, changed_at=datetime(2026, 12, 27, 3, 30, 1, 70, tzinfo=UTC))
    [[*_, changed, _set]] = says("settings")
    targets = [
        line("here", "here", None, None, True, None, True, True, None, None, 5_000_000_000, 1_798_300_000, 2),
        line("data", "folder", "/srv/nas/" + HOSTILE, "u@m:/home/u", True, None, None, None, None, None, None, None),
        line("nas", "ssh", "k@nas:/v", None, False, "age1abc...xyz", False, False, "ssh-ed25519 AAAA x", True, 1, 0),
    ]
    generations = [
        line("data", "000002_20261227-033004", 1_798_313_404, "scheduled", 88_000_000, 4_000_000, "1a2b3c4", "passed", False),
        line("nas", "000001_20261226-033004", 1_798_227_004, "manual", 1, None, "1a2b3c4", None, True),
        line("data", "000001_20261226-033004", 1_798_227_004, "manual", 2**40, 0, "1a2b3c4", "failed", False),
        line("gone", "000001_20261226-033004", 1, "manual", 1, 1, "x", None, False),
    ]
    given = {"changed": changed, "offset": "+08:00", "next": "1798399800", "waiting": "-"}
    assert says("seen", **given, targets="\n".join(targets), generations="\n".join(generations) + "\n") == []
    async with world.db.transaction() as session:
        row = await session.get(OpsStatus, "backup_host")
    assert row and abs(row.at.timestamp() - time.time()) < 60
    settings = await stored(world)
    assert settings and datetime.fromisoformat(row.detail["changed"]) == settings.changed_at
    here, data, nas = row.detail.pop("targets")
    assert row.detail == {"changed": changed, "offset": "+08:00", "next": "2026-12-27T19:30:00+00:00", "waiting": None}
    assert here == {
        "name": "here", "kind": "here", "place": None, "mounted_from": None, "usable": True, "encrypted_to": None,
        "hard_links": True, "same_disk": True, "public_key": None, "limited": None, "free": 5_000_000_000,
        "checked": "2026-12-26T15:46:40+00:00", "missing": 2, "generations": [],
    }  # fmt: skip
    assert (data["place"], data["hard_links"], data["same_disk"]) == ("/srv/nas/" + HOSTILE, None, None)
    assert data["generations"] == [
        {"name": "000002_20261227-033004", "made": "2026-12-26T19:30:04+00:00", "kind": "scheduled", "bytes": 88_000_000,
         "added": 4_000_000, "release": "1a2b3c4", "trial": "passed", "damaged": False},
        {"name": "000001_20261226-033004", "made": "2026-12-25T19:30:04+00:00", "kind": "manual", "bytes": 2**40,
         "added": 0, "release": "1a2b3c4", "trial": "failed", "damaged": False},
    ]  # fmt: skip
    assert (nas["usable"], nas["limited"], nas["generations"][0]["damaged"]) == (False, True, True)

    nothing = {"changed": "-", "offset": "+00:00", "next": "-", "waiting": "1798313404", "targets": "", "generations": ""}
    says("seen", **nothing)
    async with world.db.transaction() as session:
        row = await session.get(OpsStatus, "backup_host")
    assert row and row.detail == {
        "changed": None, "offset": "+00:00", "next": None, "waiting": "2026-12-26T19:30:04+00:00", "targets": [],
    }  # fmt: skip


async def test_a_sign_of_life_during_a_run(world: World, says: Says) -> None:
    assert says("alive") == []
    long_ago = datetime(2026, 12, 27, tzinfo=UTC)
    async with world.db.transaction() as session:
        assert await session.get(OpsStatus, "backup_host") is None
        session.add_all(OpsStatus(name=name, at=long_ago, detail={"next": "x"}) for name in ("backup_host", "another"))
    says("alive")
    async with world.db.transaction() as session:
        host, another = [await session.get(OpsStatus, name) for name in ("backup_host", "another")]
    assert host and another and another.at == long_ago
    assert abs(host.at.timestamp() - time.time()) < 60 and host.detail == {"next": "x"}


async def test_after_a_dump_was_loaded(world: World, says: Says) -> None:
    ann = await world.user()
    theirs = {"enabled": False, "every": "week", "keep": 9, "changed_at": datetime(2026, 1, 1, tzinfo=UTC)}
    asked = {"asked_at": datetime(2026, 1, 1, tzinfo=UTC), "asked_by_id": ann.id}
    in_use = "here\ndata"
    # Nobody ever set anything, neither here nor there.
    [nobody] = says("settings")
    assert says("restored", line="\t".join(nobody), targets=in_use) == [["none", "-"]] and await stored(world) is None

    # What a person set on this host stands, also where the dump has nothing; the request of that time is over.
    await save(world, every="hours", hours=2, target="data", **asked)
    [mine] = says("settings")
    for before in ({"target": "nas", **theirs, **asked}, None):
        async with world.db.transaction() as session:
            await session.execute(text("DELETE FROM backup_settings"))
        if before:
            await save(world, **before)
        assert says("restored", line="\t".join(mine), targets=in_use) == [["host", "-"]]
        [now] = says("settings")
        assert now == [*mine[:8], "-", "-", mine[10], "t"] and now[7] == "data"

    # Nobody had set anything here: the owner's settings from the dump, but no destination that this host does not know.
    for before in ("\t".join(nobody), "-"):
        await save(world, target="nas", **theirs, **asked)
        assert says("restored", line=before, targets=in_use) == [["dump", "nas"]]
        settings = await stored(world)
        assert settings and (settings.enabled, settings.every, settings.keep, settings.target) == (False, "week", 9, "here")
        assert settings.asked_at is None and settings.changed_at > theirs["changed_at"]


async def test_the_words_are_those_of_the_tables(says: Says) -> None:
    """A state or kind that only one side knows would be refused at night."""
    now = int(time.time())
    for kind in BackupKind:
        for state in BackupState:
            says("runs", fresh="f", asked="-", lines=run(uuid4(), now, state, kind, ended=now))


async def test_a_mistake_is_loud_and_changes_nothing(world: World, says: Says) -> None:
    with pytest.raises(RuntimeError, match="unknown do"):
        says("setings")
    with pytest.raises(RuntimeError, match="syntax error"):
        says("runs", fresh="t", asked="-")
    mine = run(uuid4(), 1)
    says("runs", fresh="t", asked="-", lines=mine)
    with pytest.raises(RuntimeError, match="invalid input syntax"):
        says("runs", fresh="t", asked="-", lines=f"{run(uuid4(), 1)}\n{run(uuid4(), 1, bytes='x')}")
    assert [str(row.id) for row in await runs(world)] == [mine[:36]]


async def test_a_database_from_before_is_left_alone(database_url: str) -> None:
    name = f"{database_url.rsplit('/', 1)[1]}_before"
    connection = await asyncpg.connect(database_url)
    await connection.execute(f'CREATE DATABASE "{name}"')
    try:
        dos = re.findall(r":'do' = '(\w+)'", BACKUP_HUB.read_text(encoding="utf-8"))
        assert dos == ["settings", "runs", "seen", "alive", "restored"]
        for do in dos:
            assert host_says(f"{database_url}_before", do) == []
    finally:
        await connection.execute(f'DROP DATABASE "{name}" WITH (FORCE)')
        await connection.close()
