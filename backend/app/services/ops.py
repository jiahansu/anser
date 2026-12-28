"""What administrators are warned about (section 11): a backup that is too old, a sign-in secret that ends soon.
And when the hub itself was away (`sweep`): the rules that blame an agent for staying away count the hub's own time up.

The host writes to `ops_status` itself (see the model); the hub only reads `backup` and keeps `warnings` and `sweep`.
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
from app.settings import get_settings

BACKUP = "backup"
# What the nightly dump on the host runs after each success (deploy/): no hub call, the database is right there.
BACKUP_SQL = "INSERT INTO ops_status (name, at) VALUES ('backup', now()) ON CONFLICT (name) DO UPDATE SET at = now()"
_SHOWN = "warnings"
# The sweeper's heartbeat. `detail.away`: [from, to] of the times no sweep ran, as far back as a rule can look.
SWEEP = "sweep"
# Between two sweeps: longer than this and nobody could reach the hub, a shorter restart counts as up.
AWAY_AFTER = timedelta(minutes=2)
_AWAY_KEPT = timedelta(days=60)


@dataclass(frozen=True, slots=True)
class Warning:
    """`backup_missing`, `backup_old` (`at`: the last one), `secret_expiring`, `secret_expired` (`at`: its end)."""

    code: str
    at: datetime | None = None
    days_left: int | None = None


async def record(session: AsyncSession, name: str, at: datetime | None = None) -> None:
    """What the host's own SQL does, for tests and for jobs that run inside the hub."""
    row = insert(OpsStatus).values(name=name, at=at or clock.now())
    await session.execute(row.on_conflict_do_update(index_elements=[OpsStatus.name], set_={"at": row.excluded.at}))


async def heartbeat(session: AsyncSession) -> None:
    """First step of every sweep. The process start says nothing: a release restarts it within seconds. What counts is
    the gap since the last sweep, of whichever process."""
    now = clock.now()
    row = await session.get(OpsStatus, SWEEP, with_for_update=True)
    if row is None:
        session.add(OpsStatus(name=SWEEP, at=now, detail={"away": []}))
        return
    away = [pair for pair in row.detail.get("away", []) if datetime.fromisoformat(pair[1]) > now - _AWAY_KEPT]
    if now - row.at > AWAY_AFTER:
        away.append([row.at.isoformat(), now.isoformat()])
    row.detail, row.at = {"away": away}, now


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
    found: list[Warning] = []
    last = await session.scalar(select(OpsStatus.at).where(OpsStatus.name == BACKUP))
    limit = timedelta(hours=settings.backup_warn_hours)
    if last is None:
        # A new installation gets the same time before the first one is missed.
        installed = await session.scalar(select(func.min(User.created_at)))
        if installed is not None and installed <= now - limit:
            found.append(Warning("backup_missing"))
    elif last <= now - limit:
        found.append(Warning("backup_old", at=last))
    if ends := secret_ends():
        end = datetime(ends.year, ends.month, ends.day, tzinfo=UTC)
        days = (end - now).days
        if end <= now:
            found.append(Warning("secret_expired", at=end, days_left=0))
        elif days < settings.secret_warn_days:
            found.append(Warning("secret_expiring", at=end, days_left=days))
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
