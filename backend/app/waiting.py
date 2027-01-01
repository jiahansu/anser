"""`wait_for_messages` that holds the call. No database connection is kept while it waits."""

import asyncio
import contextlib
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum

from app import clock
from app.db import Database
from app.errors import Code, DomainError
from app.events import EventHub
from app.services import waits
from app.services.identity import Caller
from app.services.inbox import Batch
from app.settings import get_settings

# How soon a wait looks again while the database is away.
_RETRY_SECONDS = 2.0


class Ended(StrEnum):
    MESSAGES = "messages"
    TIMEOUT = "timeout"  # nothing came: call again
    REPLACED = "replaced"  # a newer wait of the same agent took over
    ALREADY_WAITING = "already_waiting"  # a task of this agent is being polled: this call is a second wait
    SHUTDOWN = "shutdown"  # the hub restarts: call again


@dataclass(frozen=True, slots=True)
class Waited:
    ended: Ended
    batch: Batch = field(default_factory=Batch)
    # Only with TIMEOUT: waits have been empty for so long that the agent should stop and tell its user.
    stop_listening: bool = False


async def hold(
    db: Database,
    hub: EventHub,
    caller: Caller,
    seconds: float,
    *,
    on_tick: Callable[[float], Awaitable[None]] | None = None,
    costs_turns: bool = True,
) -> Waited:
    """Returns at once when mail is waiting, else as soon as some arrives.

    `on_tick(elapsed)` runs about every 20 s, for progress notifications; if it raises, the wait ends with that error.
    `costs_turns`: false for a call that its client runs in the background; only waits that cost a model turn each
    count towards the limit of empty waits. While the database is away the wait goes on.
    """
    settings = get_settings()
    if caller.limited or not caller.approved:
        seconds = min(seconds, waits.HOLD_UNAPPROVED)
    loop = asyncio.get_running_loop()
    started = loop.time()
    since = clock.now()
    listen = settings.wait_tick_seconds * 2
    name = (caller.agent_id, caller.key_epoch) if caller.limited else None
    with hub.agent_signal(caller.agent_id) as signal, hub.sole_wait(caller.agent_id, name) as sole:
        ticket: int | None = None
        first = True
        next_tick = started + settings.wait_tick_seconds
        while True:
            signal.clear()
            retry = None
            try:
                if caller.limited:
                    if not sole.current:
                        return Waited(Ended.REPLACED)
                    async with db.transaction() as session:
                        recognised = await waits.recognition(session, caller)
                    if recognised is not None:
                        # The user approved: from here on it is an ordinary wait with the key that is valid now.
                        caller = recognised
                        continue
                else:
                    if ticket is None:
                        async with db.transaction() as session:
                            ticket = await waits.start(session, caller.agent_id)
                        if ticket is None:
                            return Waited(Ended.ALREADY_WAITING)
                    async with db.transaction() as session:
                        seen = await waits.look(session, caller.agent_id, since, ticket, listen_seconds=listen)
                    if not seen.current:
                        return Waited(Ended.REPLACED)
                    # The call ends now in any case: what waits quietly goes out with it instead of costing a turn of its own.
                    if seen.mail or (seen.quiet and loop.time() >= started + seconds):
                        if not first and seen.oldest_new:
                            age = (clock.now() - seen.oldest_new).total_seconds()
                            await _coalesce(hub, signal, min(settings.coalesce_seconds, settings.coalesce_seconds - age))
                        async with db.transaction() as session:
                            batch = await waits.collect(session, caller.agent_id, ticket)
                        if batch is None:
                            continue  # the look says why: a newer wait, or the agent was removed
                        if batch.items:
                            await _finish(db, caller, ticket)
                            return Waited(Ended.MESSAGES, batch)
            except DomainError as error:
                if error.code != Code.UNAVAILABLE:
                    raise
                retry = loop.time() + _RETRY_SECONDS
            if hub.closing:
                return Waited(Ended.SHUTDOWN)
            first = False
            now = loop.time()
            if now >= started + seconds:
                stop = await _finish(db, caller, ticket, since if costs_turns else None)
                return Waited(Ended.TIMEOUT, stop_listening=stop)
            if now >= next_tick:
                next_tick = now + settings.wait_tick_seconds
                if on_tick:
                    await on_tick(now - started)
            # Also looks without being woken: a notification can get lost.
            until = min(next_tick, started + seconds, retry or next_tick)
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(signal.wait(), max(0, until - loop.time()))


async def _finish(db: Database, caller: Caller, ticket: int | None, empty_since: datetime | None = None) -> bool:
    """Best effort: the answer matters more than the bookkeeping."""
    if ticket is None:
        return False
    try:
        async with db.transaction() as session:
            return await waits.finish(session, caller.agent_id, ticket, empty_since=empty_since)
    except DomainError as error:
        if error.code != Code.UNAVAILABLE:
            raise
        return False


async def _coalesce(hub: EventHub, signal: asyncio.Event, seconds: float) -> None:
    """Lets a burst arrive together."""
    until = asyncio.get_running_loop().time() + seconds
    while not hub.closing and (left := until - asyncio.get_running_loop().time()) > 0:
        signal.clear()
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(signal.wait(), left)
