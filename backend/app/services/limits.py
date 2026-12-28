"""Sliding-window limits over `rate_events`."""

from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.db import advisory_lock
from app.errors import Code, DomainError
from app.models import RateEvent

# No window is longer; older events are swept away.
LONGEST = timedelta(hours=24)


async def hit(session: AsyncSession, bucket: str, limit: int, window: timedelta, *, locked: bool = False) -> None:
    """Counts one event, or raises RATE_LIMITED without counting it.

    `locked`: the caller already holds a lock that serialises this bucket.
    """
    if not locked:
        await advisory_lock(session, f"rate:{bucket}")
    now = clock.now()
    # The event that has to leave the window before one more fits in.
    blocking = await session.scalar(
        select(RateEvent.created_at)
        .where(RateEvent.bucket == bucket, RateEvent.created_at > now - window)
        .order_by(RateEvent.created_at.desc())
        .offset(limit - 1)
        .limit(1)
    )
    if blocking is not None:
        wait = max(1, int((blocking + window - now).total_seconds()) + 1)
        raise DomainError(Code.RATE_LIMITED, f"Too many requests. Try again in {wait} seconds.", retry_after=wait)
    session.add(RateEvent(bucket=bucket, created_at=now))
    await session.flush()
