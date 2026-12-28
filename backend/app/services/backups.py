"""What administrators set for the backups, and "back up now" (section 11). The host carries it out: deploy/backup_hub.sql.

A destination is chosen by the name the host told of; what the name stands for is written on the host only.
"""

import re
from collections.abc import Callable, Mapping
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.db import advisory_lock
from app.errors import Code, DomainError
from app.models import BackupEvery, BackupSettings
from app.services import backup_facts, oplog, users
from app.services.backup_facts import HOURS, KEEP_MAX, KEEP_MIN
from app.services.oplog import Action

_TIME = re.compile(r"([01][0-9]|2[0-3]):[0-5][0-9]")
# Field: what it takes, and in words. The table refuses the rest too, and so does the host.
_RULES: dict[str, tuple[Callable[[Any], bool], str]] = {
    "every": (lambda v: v in tuple(BackupEvery), "hours, day, week or month"),
    "hours": (lambda v: v in HOURS, "one of " + ", ".join(map(str, HOURS))),
    "weekday": (lambda v: 1 <= v <= 7, "1 (Monday) to 7"),
    "monthday": (lambda v: 1 <= v <= 31, "1 to 31"),
    "time": (lambda v: _TIME.fullmatch(v) is not None, "HH:MM"),
    "keep": (lambda v: KEEP_MIN <= v <= KEEP_MAX, f"{KEEP_MIN} to {KEEP_MAX}"),
}
_COLUMNS = {"time": "at_time"}


async def change(session: AsyncSession, admin_id: UUID, values: Mapping[str, Any]) -> None:
    """`values`: any of `enabled`, `target` and the fields of `_RULES`. One log row for each thing that is another one now."""
    row = await _lock(session, admin_id)
    new = {name: value for name, value in values.items() if value != getattr(row, _COLUMNS.get(name, name))}
    if not new:
        return
    for name, value in new.items():
        if name in _RULES and not _RULES[name][0](value):
            raise _refused(name, f'"{name}" must be {_RULES[name][1]}.')
    if "target" in new:
        await _check_target(session, new["target"])
    was_on, before = row.enabled, _logged(row)
    for name, value in new.items():
        setattr(row, _COLUMNS.get(name, name), value)
    row.changed_at = clock.now()
    session.add(row)
    who = oplog.by_user(admin_id)
    if row.enabled != was_on:
        oplog.record(session, who, Action.BACKUP_ON if row.enabled else Action.BACKUP_OFF)
    for what, now in _logged(row).items():
        if now != before[what]:
            oplog.record(session, who, Action.BACKUP_CHANGED, change=what, **{"from": before[what], "to": now})
    await session.flush()
    # Off, or on a worse disk: every administrator sees it at once.
    await users.hint_admins(session)


async def ask(session: AsyncSession, admin_id: UUID) -> None:
    """The host takes it within a minute, also while the schedule is off."""
    row = await _lock(session, admin_id)
    host = await backup_facts.host(session)
    if host is None or not host.alive:
        raise DomainError(Code.BACKUP_HOST_AWAY, "The backup job of the host gives no sign of life, so no backup would begin.")
    if backup_facts.asked_at(row) or await backup_facts.is_running(session):
        raise DomainError(Code.BACKUP_RUNNING, "A backup is running already, or was asked for and begins within a minute.")
    row.asked_at, row.asked_by_id = clock.now(), admin_id
    session.add(row)
    oplog.record(session, oplog.by_user(admin_id), Action.BACKUP_ASKED)


async def _lock(session: AsyncSession, admin_id: UUID) -> BackupSettings:
    """The row, or the defaults, which are stored only when something is set. The host writes no more of it than the request
    it takes."""
    await advisory_lock(session, "backup")  # there may be no row to lock
    await users.require_admin(session, admin_id)
    return await backup_facts.settings(session)


async def _check_target(session: AsyncSession, name: str) -> None:
    host = await backup_facts.host(session)
    target = host.target(name) if host else None
    if target is None:
        raise _refused("target", "The host has told of no such destination. One is added on the host only.")
    if not target.usable:
        raise _refused("target", "That destination is for restoring only.")


def _logged(row: BackupSettings) -> dict[str, str]:
    return {"when": backup_facts.when(row), "keep": str(row.keep), "target": row.target}


def _refused(field: str, message: str) -> DomainError:
    return DomainError(Code.INVALID_INPUT, message, field=field)
