"""What administrators are warned about (section 11): backups, a sign-in secret that ends soon.
And when the hub itself was away (`sweep`): the rules that blame an agent for staying away count the hub's own time up.

In `ops_status` the hub keeps `warnings` and `sweep`; `backup_host` is the host's (backup_facts.py).
"""

from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from functools import lru_cache
from pathlib import Path

from cryptography import x509
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.models import OpsStatus, User
from app.services import backup_facts
from app.settings import get_settings

# A backup is too old an hour after the third try for it failed.
BACKUP_LATE = timedelta(hours=2)
_SHOWN = "warnings"
# The sweeper's heartbeat. `detail.away`: [from, to] of the times no sweep ran, as far back as a rule can look.
SWEEP = "sweep"
# Between two sweeps: longer than this and nobody could reach the hub, a shorter restart counts as up.
AWAY_AFTER = timedelta(minutes=2)
_AWAY_KEPT = timedelta(days=60)


@dataclass(frozen=True, slots=True)
class Warning:
    """`backup_missing`, `backup_old` (`at`: the last good one), `backup_off`, `backup_same_disk` (since when), `backup_untested`
    (when the trial restore ended), `backup_gone`, `secret_expiring`, `secret_expired` (`at`: its end)."""

    code: str
    at: datetime | None = None
    days_left: int | None = None


async def record(session: AsyncSession, name: str, at: datetime | None = None) -> None:
    """For tests, which move the heartbeat."""
    row = insert(OpsStatus).values(name=name, at=at or clock.now())
    await session.execute(row.on_conflict_do_update(index_elements=[OpsStatus.name], set_={"at": row.excluded.at}))


async def heartbeat(session: AsyncSession) -> datetime:
    """First step of every sweep. The process start says nothing: a release restarts it within seconds. What counts is
    the gap since the last sweep, of whichever process. Returns when that was."""
    now = clock.now()
    row = await session.get(OpsStatus, SWEEP, with_for_update=True)
    if row is None:
        session.add(OpsStatus(name=SWEEP, at=now, detail={"away": []}))
        return now
    away = [pair for pair in row.detail.get("away", []) if datetime.fromisoformat(pair[1]) > now - _AWAY_KEPT]
    before = row.at
    if now - before > AWAY_AFTER:
        away.append([before.isoformat(), now.isoformat()])
    row.detail, row.at = {"away": away}, now
    return before


async def up_since(session: AsyncSession, period: timedelta) -> datetime:
    """The moment since which the hub has been up for `period`: `period` ago, moved back by the times it was away.

    An agent that was not seen since then stayed away although it could have called.
    """
    row = await session.get(OpsStatus, SWEEP)
    at, left = clock.now(), period
    gaps = sorted((datetime.fromisoformat(a), datetime.fromisoformat(b)) for a, b in (row.detail.get("away", []) if row else []))
    for start, end in reversed(gaps):
        up = max(at - end, timedelta())
        if up >= left:
            break
        left -= up
        at = min(at, start)
    return at - left


@lru_cache(maxsize=4)
def _certificate_end(path: Path, _changed: float) -> date | None:
    try:
        return x509.load_pem_x509_certificate(path.read_bytes()).not_valid_after_utc.date()
    except (OSError, ValueError):
        return None


def secret_ends() -> date | None:
    """A certificate says it itself; for a secret only the setting knows."""
    settings = get_settings()
    path = settings.auth_microsoft_certificate_file
    if path is not None:
        try:
            return _certificate_end(path, path.stat().st_mtime) or settings.auth_microsoft_secret_expires
        except OSError:
            return settings.auth_microsoft_secret_expires
    return settings.auth_microsoft_secret_expires


async def warnings(session: AsyncSession) -> list[Warning]:
    settings = get_settings()
    now = clock.now()
    found = await _of_backups(session)
    if ends := secret_ends():
        end = datetime(ends.year, ends.month, ends.day, tzinfo=UTC)
        days = (end - now).days
        if end <= now:
            found.append(Warning("secret_expired", at=end, days_left=0))
        elif days < settings.secret_warn_days:
            found.append(Warning("secret_expiring", at=end, days_left=days))
    return found


async def _of_backups(session: AsyncSession) -> list[Warning]:
    found: list[Warning] = []
    settings = await backup_facts.settings(session)
    installed = await session.scalar(select(func.min(User.created_at)))
    if not settings.enabled:
        found.append(Warning("backup_off", at=settings.changed_at))
    else:
        late = clock.now() - backup_facts.period(settings) - BACKUP_LATE
        last = await backup_facts.last_good_at(session)
        if last is not None and last <= late:
            found.append(Warning("backup_old", at=last))
        # A new installation gets the same time before the first one is missed.
        elif last is None and installed is not None and installed <= late:
            found.append(Warning("backup_missing"))
    trial = await backup_facts.last_trial(session)
    if trial and trial.result != "passed":
        found.append(Warning("backup_untested", at=trial.at))
    host = await backup_facts.host(session)
    if backup_facts.missing(settings, host):
        found.append(Warning("backup_gone"))
    if backup_facts.nearer(settings, host):
        # Settings that nobody ever changed hold since the installation.
        found.append(Warning("backup_same_disk", at=settings.changed_at or installed))
    return found


async def changed(session: AsyncSession) -> bool:
    """For the sweeper: true when the set of warnings is another one than the last time, which is then remembered."""
    codes = sorted(w.code for w in await warnings(session))
    shown = await session.get(OpsStatus, _SHOWN)
    if shown is None:
        session.add(OpsStatus(name=_SHOWN, at=clock.now(), detail={"codes": codes}))
        return bool(codes)
    if shown.detail.get("codes") == codes:
        return False
    shown.detail, shown.at = {"codes": codes}, clock.now()
    return True
