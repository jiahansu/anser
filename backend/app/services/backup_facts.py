"""The backups as the hub knows them (section 11): what is set, what the host told of itself, how the runs went. Reads only.

The host writes all but the settings (deploy/backup_hub.sql). Nothing of it is believed blindly: what is not in the right form is
left out, and a time ahead is a wrong clock's and counts for nothing, so that it can silence no warning.
"""

import re
from collections.abc import Sequence
from contextlib import suppress
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Literal

from pydantic import AwareDatetime, BaseModel, ValidationError, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.models import BackupEvery, BackupKind, BackupRun, BackupSettings, BackupState, OpsStatus, User

# Held at the destination too: backup_target.sh (tests/core/test_backup.py). `DAYS`: the last one of each of so many days stays.
KEEP_MIN, KEEP_MAX, BY_HAND, DAYS = 5, 60, 3, 5
HOURS = (1, 2, 3, 4, 6, 8, 12)
SHOWN_RUNS = 30

HOST = "backup_host"
_ALIVE = timedelta(minutes=10)
_AHEAD = timedelta(minutes=5)
# An older request the host no longer takes.
_ASKED = timedelta(hours=1)
_OFFSET = re.compile(r"[+-][0-9]{2}:[0-9]{2}")
# One line, what the key may do in front of it.
_PUBLIC_KEY = re.compile(r"(\S.* )?(ssh|ecdsa|sk)-[A-Za-z0-9@.-]+ [A-Za-z0-9+/=]+( .*)?")


class Generation(BaseModel):
    name: str
    made: AwareDatetime
    kind: Literal["scheduled", "manual"]
    bytes: int
    added: int | None = None
    release: str
    trial: Literal["passed", "failed"] | None = None
    damaged: bool | None = None


class Target(BaseModel):
    name: str
    kind: Literal["here", "folder", "ssh"]
    place: str | None = None
    mounted_from: str | None = None
    usable: bool = False
    encrypted_to: str | None = None
    hard_links: bool | None = None
    same_disk: bool | None = None
    public_key: str | None = None
    limited: bool | None = None
    free: int | None = None
    # Of those it would keep: gone from there, and nobody dropped them.
    missing: int | None = None
    generations: list[Generation] = []

    @field_validator("public_key")
    @classmethod
    def _public_half(cls, value: str | None) -> str | None:
        """Whatever a fault on the host puts here: a private key leaves in no answer."""
        return value if value and _PUBLIC_KEY.fullmatch(value) and "PRIVATE KEY" not in value else None

    @field_validator("generations", mode="before")
    @classmethod
    def _newest_first(cls, value: object) -> list[Generation]:
        # The name begins with the number, which no clock can disturb.
        return sorted(_each(Generation, value), key=lambda found: found.name, reverse=True)


@dataclass(frozen=True, slots=True)
class Host:
    seen_at: datetime
    alive: bool
    offset: str
    changed: datetime | None  # `changed_at` of the settings it works with
    next_at: datetime | None
    waiting_at: datetime | None
    targets: list[Target]

    def target(self, name: str) -> Target | None:
        return next((target for target in self.targets if target.name == name), None)


@dataclass(frozen=True, slots=True)
class Trial:
    at: datetime
    result: Literal["passed", "failed", "not_run"]


def defaults() -> BackupSettings:
    """What holds while nobody has set anything: not in the database, and without `changed_at`."""
    columns = BackupSettings.__table__.columns
    return BackupSettings(**{c.name: c.default.arg for c in columns if c.default is not None and c.default.is_scalar})


async def settings(session: AsyncSession) -> BackupSettings:
    return await session.get(BackupSettings, 1) or defaults()


def period(row: BackupSettings) -> timedelta:
    """The longest time between two backups."""
    days = {BackupEvery.DAY: 1, BackupEvery.WEEK: 7, BackupEvery.MONTH: 31}
    return timedelta(hours=row.hours) if row.every == BackupEvery.HOURS else timedelta(days=days[BackupEvery(row.every)])


def when(row: BackupSettings) -> str:
    """For the log; the page words it: `day 0 03:30`, `week 1 03:30`, `month 31 03:30`, `hours 6 03:30`."""
    number = {BackupEvery.HOURS: row.hours, BackupEvery.WEEK: row.weekday, BackupEvery.MONTH: row.monthday}
    return f"{row.every} {number.get(BackupEvery(row.every), 0)} {row.at_time}"


def asked_at(row: BackupSettings) -> datetime | None:
    """Of a request that the host will still take."""
    at = row.asked_at
    return at if at and -_AHEAD < clock.now() - at < _ASKED else None


async def host(session: AsyncSession) -> Host | None:
    """None: it never gave a sign of life."""
    row = await session.get(OpsStatus, HOST, populate_existing=True)
    if row is None or row.at > clock.now() + _AHEAD:
        return None
    told = row.detail if isinstance(row.detail, dict) else {}
    offset = told.get("offset")
    return Host(
        seen_at=row.at,
        alive=clock.now() - row.at < _ALIVE,
        offset=offset if isinstance(offset, str) and _OFFSET.fullmatch(offset) else "+00:00",
        changed=_instant(told.get("changed")),
        next_at=_instant(told.get("next")),
        waiting_at=_instant(told.get("waiting")),
        targets=_each(Target, told.get("targets")),
    )


def taken(row: BackupSettings, told: Host | None) -> bool:
    """The host works with these settings already. Those that nobody has set it has by itself."""
    return row.changed_at is None or (told is not None and told.changed == row.changed_at)


def nearer(row: BackupSettings, told: Host | None) -> bool:
    """The destination in use is on the disk of the database, and one that can be used is not."""
    used = told.target(row.target) if told else None
    return used is not None and used.same_disk is True and any(t.usable and t.same_disk is False for t in told.targets)


def missing(row: BackupSettings, told: Host | None) -> int:
    """How many are gone from the destination in use."""
    used = told.target(row.target) if told else None
    return (used.missing or 0) if used else 0


async def last_good_at(session: AsyncSession) -> datetime | None:
    query = select(BackupRun.started_at).where(BackupRun.kind != BackupKind.TEST, BackupRun.state == BackupState.DONE)
    return await session.scalar(_newest(query))


async def last_trial(session: AsyncSession) -> Trial | None:
    query = select(BackupRun).where(BackupRun.kind == BackupKind.TEST, BackupRun.state != BackupState.RUNNING)
    run = await session.scalar(_newest(query))
    if run is None:
        return None
    if run.state == BackupState.DONE:
        return Trial(run.ended_at or run.started_at, "passed")
    return Trial(run.ended_at or run.started_at, "failed" if run.problem == "test_failed" else "not_run")


async def is_running(session: AsyncSession) -> bool:
    """A backup or a trial restore: the host does one thing at a time."""
    return await session.scalar(select(BackupRun.id).where(BackupRun.state == BackupState.RUNNING).limit(1)) is not None


async def runs(session: AsyncSession) -> Sequence[tuple[BackupRun, User | None]]:
    """The newest, with whoever asked for it."""
    query = select(BackupRun, User).outerjoin(User, User.id == BackupRun.asked_by_id)
    query = query.where(BackupRun.started_at <= clock.now() + _AHEAD)
    rows = await session.execute(query.order_by(BackupRun.started_at.desc(), BackupRun.id.desc()).limit(SHOWN_RUNS))
    return [(run, user) for run, user in rows]


def _newest(query: Any) -> Any:
    return query.where(BackupRun.started_at <= clock.now() + _AHEAD).order_by(BackupRun.started_at.desc()).limit(1)


def _instant(value: object) -> datetime | None:
    with suppress(ValueError):
        if isinstance(value, str) and (at := datetime.fromisoformat(value)).tzinfo:
            return at
    return None


def _each[T: BaseModel](kind: type[T], given: object) -> list[T]:
    """A fault in one entry costs that one, never the page."""
    found: list[T] = []
    for entry in given if isinstance(given, list) else ():
        with suppress(ValidationError):
            found.append(kind.model_validate(entry))
    return found
