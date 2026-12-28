"""The only source of time for stored timestamps and rules. Tests patch `now`."""

from datetime import UTC, datetime


def now() -> datetime:
    return datetime.now(UTC)
