"""What administrators set for the backups, what they are warned about, and what the hub makes of the host's words."""

import asyncio
import re
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select

from app.errors import Code
from app.models import BackupSettings, OpLog, User
from app.services import backup_facts, backups, ops, todo, users
from tests.support import FakeClock, World, refused

ON_THE_HOST = Path(__file__).parents[3] / "deploy/backup_target.sh"
HERE = {"name": "here", "kind": "here", "usable": True, "same_disk": True}
NAS = {"name": "nas", "kind": "folder", "place": "/mnt/nas", "usable": True, "same_disk": False}
THEIRS = {"name": "old-host", "kind": "folder", "place": "/mnt/old", "usable": False, "same_disk": False}


@pytest.fixture
async def boss(world: World) -> User:
    return await world.user("boss", admin=True)


async def stored(world: World) -> BackupSettings | None:
    async with world.db.transaction() as session:
        return await session.get(BackupSettings, 1)


async def set_(world: World, boss: User, **values: Any) -> None:
    await world.do(backups.change, boss.id, values)


async def logged(world: World) -> list[tuple[str, dict[str, Any]]]:
    async with world.db.transaction() as session:
        rows = await session.scalars(select(OpLog).where(OpLog.action.startswith("backup_")).order_by(OpLog.id))
        return [(row.action, row.detail) for row in rows]


async def warned(world: World, boss: User) -> dict[str, datetime | None]:
    return {w.code: w.at for w in (await world.do(todo.collect, boss)).warnings}


# --- settings ---


async def test_nobody_has_set_anything(world: World, boss: User) -> None:
    row = await world.do(backup_facts.settings)
    assert (row.enabled, row.every, row.hours, row.weekday, row.monthday) == (True, "day", 6, 1, 1)
    assert (row.at_time, row.keep, row.target, row.changed_at) == ("03:30", 5, "here", None)
    assert backup_facts.taken(row, None) and backup_facts.asked_at(row) is None
    # What is as it was is no change: the host still takes them for nobody's.
    await set_(world, boss, enabled=True, every="day", time="03:30", keep=5, target="here")
    await set_(world, boss)
    assert await stored(world) is None and await logged(world) == []


async def test_only_what_is_sent_changes_with_a_row_for_each_thing(world: World, boss: User, fake_clock: FakeClock) -> None:
    await world.host_seen(targets=[HERE, NAS])
    await set_(world, boss, keep=14)
    first = await stored(world)
    assert first and (first.keep, first.every, first.at_time, first.target) == (14, "day", "03:30", "here")
    await set_(world, boss, every="week", weekday=7, time="04:15", target="nas", enabled=False)
    await set_(world, boss, every="hours", hours=12)
    await set_(world, boss, every="month", monthday=31)
    assert await logged(world) == [
        ("backup_changed", {"change": "keep", "from": "5", "to": "14"}),
        ("backup_off", {}),
        ("backup_changed", {"change": "when", "from": "day 0 03:30", "to": "week 7 04:15"}),
        ("backup_changed", {"change": "target", "from": "here", "to": "nas"}),
        ("backup_changed", {"change": "when", "from": "week 7 04:15", "to": "hours 12 04:15"}),
        ("backup_changed", {"change": "when", "from": "hours 12 04:15", "to": "month 31 04:15"}),
    ]
    row = await stored(world)
    assert row and row.changed_at > first.changed_at and row.asked_at is None
    # The same once more, and a field that the period in use does not look at: nothing for the log.
    await set_(world, boss, enabled=False, monthday=31, target="nas")
    same = await stored(world)
    assert same and same.changed_at == row.changed_at
    await set_(world, boss, weekday=2)
    await set_(world, boss, enabled=True)
    assert (await logged(world))[6:] == [("backup_on", {})]


@pytest.mark.parametrize(
    ("field", "good", "bad"),
    [
        ("every", ("hours", "week"), ("", "year", "DAY", "day\n")),
        ("hours", (1, 12), (0, 5, 24, -1, 10**30)),
        ("weekday", (2, 7), (0, 8)),
        ("monthday", (2, 31), (0, 32)),
        ("time", ("00:00", "23:59"), ("", "24:00", "3:30", "03:60", "03:30:00", "03:30\n", "０３:30")),
        ("keep", (60, 5), (4, 61, 0)),
    ],
)
async def test_what_a_field_takes(world: World, boss: User, field: str, good: tuple[Any, ...], bad: tuple[Any, ...]) -> None:
    column = {"time": "at_time"}.get(field, field)
    for value in good:
        await set_(world, boss, **{field: value})
        row = await stored(world)
        assert row and getattr(row, column) == value
    before = await logged(world)
    for value in bad:
        async with refused(Code.INVALID_INPUT) as error:
            # Nothing of the request is done.
            await set_(world, boss, **{field: value}, enabled=False)
        assert error.error.data == {"field": field}
    row = await stored(world)
    assert row and row.enabled and getattr(row, column) == good[-1] and await logged(world) == before


async def test_a_destination_is_one_the_host_told_of(world: World, boss: User) -> None:
    async def no(*names: str) -> None:
        for name in names:
            async with refused(Code.INVALID_INPUT) as error:
                await set_(world, boss, target=name)
            assert error.error.data == {"field": "target"}

    # Before the host ever said anything only what is in use stands.
    await no("nas", "")
    await set_(world, boss, target="here")
    await world.host_seen(targets=[HERE, NAS, THEIRS, {"name": "/mnt/x", "kind": "folder", "usable": None}])
    await no("old-host", "gone", "/mnt/nas", "keeper@nas:/volume1", "NAS", "nas ", "/mnt/x", "-", "\ud83d")
    assert await stored(world) is None
    await set_(world, boss, target="nas")
    row = await stored(world)
    assert row and row.target == "nas"
    # It was removed on the host: everything else can still be set.
    await world.host_seen(targets=[HERE])
    await set_(world, boss, target="nas", keep=6)
    await no("old-host")


async def test_only_administrators(world: World, boss: User) -> None:
    ann = await world.user("ann")
    await world.host_seen()
    for call in (world.do(backups.change, ann.id, {"enabled": False}), world.do(backups.ask, ann.id)):
        async with refused(Code.FORBIDDEN):
            await call
    await world.do(users.set_admin, boss.id, ann.id, True)
    await world.do(backups.ask, ann.id)


async def test_the_numbers_of_the_destination_are_the_pages() -> None:
    [(days, least, by_hand)] = re.findall(
        r"^DAYS=(\d+) LEAST=(\d+) LEAST_BY_HAND=(\d+)$", ON_THE_HOST.read_text(encoding="utf-8"), re.MULTILINE
    )
    assert (int(days), int(least), int(by_hand)) == (backup_facts.DAYS, backup_facts.KEEP_MIN, backup_facts.BY_HAND)


# --- back up now ---


async def test_asked_for_once(world: World, boss: User, fake_clock: FakeClock) -> None:
    async with refused(Code.BACKUP_HOST_AWAY):
        await world.do(backups.ask, boss.id)
    await world.host_seen(fake_clock.now() - timedelta(minutes=9, seconds=50))
    # There is no row yet, so nothing that the three could wait for by itself.
    at_once = await asyncio.gather(*(world.do(backups.ask, boss.id) for _ in range(3)), return_exceptions=True)
    assert sorted(getattr(r, "code", str(r)) for r in at_once) == ["BACKUP_RUNNING", "BACKUP_RUNNING", "None"]
    row = await stored(world)
    assert row and row.asked_by_id == boss.id and backup_facts.asked_at(row) == row.asked_at
    assert [action for action, _ in await logged(world)] == ["backup_asked"]

    fake_clock.advance(minutes=1)
    async with refused(Code.BACKUP_HOST_AWAY):
        await world.do(backups.ask, boss.id)
    # The host takes no request that is older than an hour: another one is taken.
    fake_clock.advance(minutes=60)
    await world.host_seen()
    await set_(world, boss, enabled=False)
    row = await stored(world)
    assert row and row.asked_at and backup_facts.asked_at(row) is None
    await world.do(backups.ask, boss.id)
    again = await stored(world)
    assert again and again.asked_at and again.asked_at > row.asked_at and again.changed_at == row.changed_at


async def test_not_while_one_runs(world: World, boss: User) -> None:
    await world.host_seen()
    for kind in ("scheduled", "test"):
        run = await world.backup_ran(state="running", kind=kind)
        async with refused(Code.BACKUP_RUNNING):
            await world.do(backups.ask, boss.id)
        await world.backup_ran(id=run.id, kind=kind)
    await world.do(backups.ask, boss.id)
    # The first thing anybody did here: from now on these are the settings of a person.
    row = await stored(world)
    assert row and (row.every, row.keep, row.target) == ("day", 5, "here") and row.changed_at


# --- what the host says ---


async def test_a_sign_of_life(world: World, fake_clock: FakeClock) -> None:
    assert await world.do(backup_facts.host) is None
    now = fake_clock.now()
    for ago, alive in ((timedelta(minutes=9, seconds=50), True), (timedelta(minutes=10), False), (timedelta(minutes=-4), True)):
        await world.host_seen(now - ago)
        host = await world.do(backup_facts.host)
        assert host and (host.seen_at, host.alive, host.offset) == (now - ago, alive, "+08:00")
    # From an hour ahead: a wrong clock, and no sign at all.
    await world.host_seen(now + timedelta(hours=1), targets=[HERE])
    assert await world.do(backup_facts.host) is None


async def test_the_host_works_with_the_settings_of_now(world: World, boss: User) -> None:
    async def taken() -> bool:
        async with world.db.transaction() as session:
            return backup_facts.taken(await backup_facts.settings(session), await backup_facts.host(session))

    assert await taken()
    await set_(world, boss, keep=6)
    assert not await taken()
    row = await stored(world)
    assert row
    await world.host_seen(changed=row.changed_at.isoformat())
    assert await taken()
    await set_(world, boss, keep=7)
    assert not await taken()


NOTHING_KNOWN = dict.fromkeys(
    ("place", "mounted_from", "encrypted_to", "hard_links", "same_disk", "public_key", "limited", "free", "missing")
)


async def test_what_is_not_told_is_nothing(world: World) -> None:
    made = {"name": "000002_x", "made": "2026-12-27T03:30:04+08:00", "kind": "manual", "bytes": 5, "release": "1a2b3c4"}
    await world.host_seen(targets=[{"name": "here", "kind": "here", "generations": [made, made | {"name": "000010_x"}]}])
    host = await world.do(backup_facts.host)
    assert host and (host.next_at, host.waiting_at, host.changed) == (None, None, None)
    [target] = host.targets
    told = target.model_dump(exclude={"generations"})
    assert told == {"name": "here", "kind": "here", "usable": False} | NOTHING_KNOWN
    assert [found.name for found in target.generations] == ["000010_x", "000002_x"]
    assert (target.generations[0].added, target.generations[0].trial, target.generations[0].damaged) == (None, None, None)


@pytest.mark.parametrize(
    "detail",
    [
        {"targets": None, "offset": None, "next": 5, "waiting": "soon", "changed": "2026-12-27T03:30:00"},
        {"targets": {"name": "here"}, "offset": "Asia/Taipei", "next": {}, "waiting": "", "changed": []},
        {"targets": ["here", 5, {}, {"name": "x"}, {"name": 5, "kind": "here"}, {"name": "x", "kind": "tape"}], "offset": 8},
    ],
)
async def test_words_that_nobody_understands(world: World, boss: User, detail: dict[str, Any]) -> None:
    await world.host_seen(**detail)
    host = await world.do(backup_facts.host)
    assert host and host.alive and host.offset == "+00:00" and host.targets == []
    assert (host.next_at, host.waiting_at, host.changed) == (None, None, None)
    assert await warned(world, boss) == {}


async def test_one_bad_entry_costs_no_other(world: World) -> None:
    good = {"name": "000001_x", "made": "2026-12-27T03:30:04Z", "kind": "manual", "bytes": 5, "release": "1a2b3c4"}
    odd = [good | {"made": "yesterday"}, good | {"bytes": None}, good | {"kind": "test"}, "000003_x", good]
    await world.host_seen(targets=[{"name": "x", "kind": "tape"}, NAS | {"generations": odd}, HERE | {"generations": "none"}])
    host = await world.do(backup_facts.host)
    assert host and [(t.name, [g.name for g in t.generations]) for t in host.targets] == [("nas", ["000001_x"]), ("here", [])]


@pytest.mark.parametrize(
    ("told", "shown"),
    [
        ("ssh-ed25519 AAAAC3Nz+/= yanshu backup", True),
        ('restrict,command="sh $HOME/x.sh /volume1/y" ecdsa-sha2-nistp256 AAAA', True),
        ("-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\n-----END OPENSSH PRIVATE KEY-----", False),
        ("-----BEGIN OPENSSH PRIVATE KEY----- b3BlbnNzaC1rZXk ssh-ed25519 AAAA", False),
        ("ssh-ed25519 AAAA\nb3BlbnNzaC1rZXk", False),
        ("/home/x/.ssh/id_ed25519", False),
        ("", False),
    ],
)
async def test_only_a_public_key_is_passed_on(world: World, told: str, shown: bool) -> None:
    await world.host_seen(targets=[NAS | {"public_key": told}])
    host = await world.do(backup_facts.host)
    assert host and host.targets[0].public_key == (told if shown else None)


# --- warnings ---


@pytest.mark.parametrize(
    ("values", "hours"),
    [
        ({}, 24),
        ({"every": "hours", "hours": 1}, 1),
        ({"every": "hours", "hours": 12}, 12),
        ({"every": "week"}, 7 * 24),
        ({"every": "month"}, 31 * 24),
    ],
)
async def test_too_old_is_the_period_and_two_hours(
    world: World, boss: User, fake_clock: FakeClock, values: dict[str, Any], hours: int
) -> None:
    await set_(world, boss, **values)
    fake_clock.advance(hours=hours + 1, minutes=59)
    assert await warned(world, boss) == {}
    fake_clock.advance(minutes=2)
    assert await warned(world, boss) == {"backup_missing": None}
    last = await world.backup_ran()
    # Neither a trial restore nor a failure stands in for a backup, nor does a copy that waits on the host.
    fake_clock.advance(hours=hours + 1, minutes=59)
    await world.backup_ran(state="failed", problem="target_away")
    await world.backup_ran(kind="test")
    await world.host_seen(waiting=fake_clock.now().isoformat())
    assert await warned(world, boss) == {}
    fake_clock.advance(minutes=2)
    assert await warned(world, boss) == {"backup_old": last.started_at}
    await world.backup_ran(kind="manual")
    assert await warned(world, boss) == {}


async def test_a_wrong_clock_silences_nothing(world: World, boss: User, fake_clock: FakeClock) -> None:
    fake_clock.advance(days=2)
    await world.backup_ran(fake_clock.now() + timedelta(days=365))
    await world.backup_ran(fake_clock.now() + timedelta(days=365), kind="test")
    assert await warned(world, boss) == {"backup_missing": None}
    assert await world.do(backup_facts.last_trial) is None and await world.do(backup_facts.runs) == []
    last = await world.backup_ran(fake_clock.now() - timedelta(hours=27))
    assert await warned(world, boss) == {"backup_old": last.started_at}


async def test_off_is_said_instead_of_too_old(world: World, boss: User, fake_clock: FakeClock) -> None:
    fake_clock.advance(days=2)
    await set_(world, boss, enabled=False)
    row = await stored(world)
    assert row and await warned(world, boss) == {"backup_off": row.changed_at}
    ann = await world.user("ann")
    assert await warned(world, ann) == {}
    await set_(world, boss, enabled=True)
    assert await warned(world, boss) == {"backup_missing": None}


async def test_a_trial_restore_that_did_not_pass(world: World, boss: User, fake_clock: FakeClock) -> None:
    await world.backup_ran()
    for problem, result in (("test_failed", "failed"), ("test_not_run", "not_run"), ("interrupted", "not_run")):
        fake_clock.advance(minutes=5)
        state = "interrupted" if problem == "interrupted" else "failed"
        run = await world.backup_ran(state=state, kind="test", problem=problem)
        trial = await world.do(backup_facts.last_trial)
        assert trial and (trial.at, trial.result) == (run.ended_at, result)
        assert await warned(world, boss) == {"backup_untested": run.ended_at}
    fake_clock.advance(minutes=5)
    # One that is on says nothing yet.
    run = await world.backup_ran(state="running", kind="test")
    assert "backup_untested" in await warned(world, boss)
    await world.backup_ran(id=run.id, kind="test")
    assert await warned(world, boss) == {}


async def test_on_the_disk_of_the_database_although_there_is_a_better_place(world: World, boss: User) -> None:
    async def told(*targets: dict[str, Any]) -> dict[str, datetime | None]:
        await world.host_seen(targets=list(targets))
        return await warned(world, boss)

    unseen = NAS | {"same_disk": None}
    for targets in ([], [HERE], [HERE, THEIRS], [HERE, unseen], [HERE | {"same_disk": None}, NAS], [NAS]):
        assert await told(*targets) == {}, targets
    # Nobody ever chose: since the installation.
    assert await told(HERE, NAS) == {"backup_same_disk": boss.created_at}
    await set_(world, boss, target="nas")
    assert await warned(world, boss) == {}
    await set_(world, boss, target="here")
    row = await stored(world)
    assert row and await warned(world, boss) == {"backup_same_disk": row.changed_at}


async def test_some_are_gone_and_nobody_dropped_them(world: World, boss: User) -> None:
    for missing, codes in ((None, set()), (0, set()), (2, {"backup_gone"})):
        await world.host_seen(targets=[HERE | {"missing": missing}])
        assert (await warned(world, boss)).keys() == codes, missing
    # Only of the destination in use.
    await world.host_seen(targets=[HERE | {"missing": 0}, THEIRS | {"missing": 3}])
    assert await warned(world, boss) == {}


async def test_the_sweeper_tells_of_a_backup_that_got_too_old(world: World, boss: User, fake_clock: FakeClock) -> None:
    await world.backup_ran()
    assert not await world.do(ops.changed)
    fake_clock.advance(hours=27)
    assert await world.do(ops.changed) and not await world.do(ops.changed)
    await world.backup_ran()
    assert await world.do(ops.changed)
