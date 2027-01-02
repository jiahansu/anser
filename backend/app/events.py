"""Wake-ups and browser hints over PostgreSQL LISTEN/NOTIFY.

A notification is sent inside the transaction it is about, so it arrives only after commit. It carries no content:
whoever is woken queries the database. A lost one costs time, not data: after a reconnect everybody is woken.
"""

import asyncio
import contextlib
import json
import logging
from collections.abc import AsyncIterator, Collection, Hashable, Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from enum import Enum, StrEnum
from itertools import batched
from typing import Any
from uuid import UUID

import asyncpg
from sqlalchemy import ARRAY, Text, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import Code, DomainError
from app.settings import get_settings

log = logging.getLogger(__name__)

_WAKE = "anser_wake"
_HINT = "anser_hint"
_HEARTBEAT = 30.0
_MAX_PENDING_HINTS = 200
# PostgreSQL refuses a payload of 8,000 bytes, and the message with it: one id takes 39.
_USERS_PER_HINT = 150


class _Everyone(Enum):
    EVERYONE = "*"


# Every active user: a word of its own, for a forgotten argument must not reach them (services/access.py says who else).
EVERYONE = _Everyone.EVERYONE
type Watchers = Collection[UUID] | _Everyone


class HintType(StrEnum):
    CHATS = "chats"
    MESSAGE = "message"
    GROUP = "group"
    AGENT = "agent"
    JOIN = "join"
    QUESTION = "question"
    TODO = "todo"
    # A computer of this user, or what is opened there.
    LAUNCHER = "launcher"
    ME = "me"
    # Somebody has another picture or none any more. `id`: the one that is gone.
    FACE = "face"
    # Of a private chat of two people: how far the other one has read, or that they can be written to or not any more.
    PERSON = "person"


@dataclass(frozen=True, slots=True)
class Hint:
    """What a browser should refetch. Without ids: everything of that type. Ids are the public ones."""

    type: HintType
    id: str | None = None
    group_id: str | None = None
    agent_id: str | None = None
    person_id: str | None = None

    @property
    def data(self) -> dict[str, str]:
        fields = {"id": self.id, "group_id": self.group_id, "agent_id": self.agent_id, "person_id": self.person_id}
        return {k: v for k, v in fields.items() if v is not None}


RESYNC = tuple(Hint(t) for t in HintType)


async def wake_agents(session: AsyncSession, agent_ids: Iterable[UUID]) -> None:
    if ids := [str(i) for i in agent_ids]:
        await session.execute(select(func.pg_notify(_WAKE, func.unnest(cast(ids, ARRAY(Text))))))


async def send_hint(
    session: AsyncSession,
    kind: HintType,
    *,
    users: Watchers,
    id: str | UUID | None = None,
    group_id: str | None = None,
    agent_id: str | None = None,
    person_id: UUID | None = None,
) -> None:
    payload: dict[str, Any] = {"t": kind, "i": str(id) if id else None, "g": group_id, "a": agent_id}
    payload["p"] = str(person_id) if person_id else None
    pieces = ["*"] if users is EVERYONE else batched(sorted(map(str, users)), _USERS_PER_HINT, strict=False)  # type: ignore[arg-type]
    for piece in pieces:
        body = payload | {"u": piece}
        await session.execute(select(func.pg_notify(_HINT, json.dumps(body, separators=(",", ":")))))


async def account_changed(session: AsyncSession, user_id: UUID) -> None:
    """Sends `me` and ends the user's streams: the browser reconnects with the rights it has now."""
    payload = {"t": HintType.ME, "i": None, "g": None, "a": None, "u": [str(user_id)], "end": True}
    await session.execute(select(func.pg_notify(_HINT, json.dumps(payload, separators=(",", ":")))))


class HintStream:
    """One browser. Equal hints merge while they wait, so a slow reader costs little."""

    def __init__(self, user_id: UUID, active: bool) -> None:
        self.user_id = user_id
        self.active = active
        self._pending: dict[Hint, None] = {}
        self._signal = asyncio.Event()
        self._closed = False

    def wants(self, kind: HintType, users: Collection[str]) -> bool:
        """`users`: ids, or `*`."""
        if not self.active and kind != HintType.ME:
            return False
        return self.active if users == "*" else str(self.user_id) in users

    def push(self, *hints: Hint) -> None:
        self._pending.update(dict.fromkeys(hints))
        if len(self._pending) > _MAX_PENDING_HINTS:
            self._pending = dict.fromkeys(RESYNC)
        self._signal.set()

    def close(self) -> None:
        self._closed = True
        self._signal.set()

    def __aiter__(self) -> AsyncIterator[Hint]:
        return self

    async def __anext__(self) -> Hint:
        while not self._pending:
            if self._closed:
                raise StopAsyncIteration
            self._signal.clear()
            await self._signal.wait()
        hint = next(iter(self._pending))
        del self._pending[hint]
        return hint


class Sole:
    """Handed to the one call that may hold a name; `current` turns false when a newer call took it."""

    current = True


class EventHub:
    def __init__(self, dsn: str) -> None:
        self._dsn = dsn
        self._task: asyncio.Task[None] | None = None
        self._agents: dict[UUID, set[asyncio.Event]] = {}
        self._streams: set[HintStream] = set()
        self._soles: dict[Hashable, Sole] = {}
        self.connected = asyncio.Event()
        self.closing = False

    async def start(self) -> None:
        self._task = asyncio.create_task(self._run(), name="event-listener")

    async def stop(self) -> None:
        self.begin_shutdown()
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None

    def begin_shutdown(self) -> None:
        """Ends browser streams and makes held waits return. Safe to call more than once."""
        self.closing = True
        for stream in self._streams:
            stream.close()
        self._wake_all_agents()

    # --- waiting ---

    @contextmanager
    def agent_signal(self, agent_id: UUID) -> Iterator[asyncio.Event]:
        """Set whenever something for this agent was committed. Clear it before each query, not after."""
        signal = asyncio.Event()
        self._agents.setdefault(agent_id, set()).add(signal)
        try:
            yield signal
        finally:
            waiters = self._agents[agent_id]
            waiters.discard(signal)
            if not waiters:
                del self._agents[agent_id]

    def held(self, agent_id: UUID) -> bool:
        """A wait of this agent is held right now (in this process, which is the only one)."""
        return agent_id in self._agents

    @contextmanager
    def sole_wait(self, agent_id: UUID, name: Hashable | None) -> Iterator[Sole]:
        """One held call per `name` (in this process, which is the only one): a newer one ends the older.

        For callers that no approved agent stands behind, so that one of them cannot hold many calls. None: no limit.
        """
        sole = Sole()
        if name is None:
            yield sole
            return
        if older := self._soles.get(name):
            older.current = False
            for signal in self._agents.get(agent_id, ()):
                signal.set()
        self._soles[name] = sole
        try:
            yield sole
        finally:
            if self._soles.get(name) is sole:
                del self._soles[name]

    @contextmanager
    def browser(self, user_id: UUID, *, active: bool) -> Iterator[HintStream]:
        """Subscribed from here on; iterate the stream. A user who is not active gets `me` hints only.

        Raises TOO_MANY_STREAMS: every stream is a connection that stays open.
        """
        limit = get_settings().streams_per_user if active else 1
        if sum(1 for open_one in self._streams if open_one.user_id == user_id) >= limit:
            raise DomainError(Code.TOO_MANY_STREAMS, "Too many open pages of this account. Close one of them.", limit=limit)
        stream = HintStream(user_id, active)
        if self.closing:
            stream.close()
        self._streams.add(stream)
        try:
            yield stream
        finally:
            self._streams.discard(stream)

    # --- the listening connection ---

    async def _run(self) -> None:
        delay = 0.5
        while True:
            try:
                connection = await asyncpg.connect(self._dsn, timeout=10)
            except (OSError, TimeoutError, asyncpg.PostgresError) as error:
                log.warning("event listener cannot connect (%s), retrying in %.1f s", type(error).__name__, delay)
                await asyncio.sleep(delay)
                delay = min(delay * 2, 5.0)
                continue
            delay = 0.5
            try:
                await self._listen(connection)
            except (OSError, TimeoutError, asyncpg.PostgresError, asyncpg.InterfaceError) as error:
                log.warning("event listener lost its connection (%s), reconnecting", type(error).__name__)
            finally:
                self.connected.clear()
                connection.terminate()

    async def _listen(self, connection: asyncpg.Connection) -> None:
        lost = asyncio.Event()
        connection.add_termination_listener(lambda _: lost.set())
        await connection.add_listener(_WAKE, self._on_wake)
        await connection.add_listener(_HINT, self._on_hint)
        self.connected.set()
        # Whatever was notified while nobody listened.
        self._wake_all_agents()
        for stream in self._streams:
            stream.push(*(hint for hint in RESYNC if stream.wants(hint.type, "*") or hint.type == HintType.ME))
        while not lost.is_set():
            try:
                await asyncio.wait_for(lost.wait(), _HEARTBEAT)
            except TimeoutError:
                await connection.execute("SELECT 1", timeout=10)
        raise ConnectionResetError

    def _wake_all_agents(self) -> None:
        for waiters in self._agents.values():
            for signal in waiters:
                signal.set()

    def _on_wake(self, _connection: object, _pid: int, _channel: str, payload: object) -> None:
        for signal in self._agents.get(UUID(str(payload)), ()):
            signal.set()

    def _on_hint(self, _connection: object, _pid: int, _channel: str, payload: object) -> None:
        data = json.loads(str(payload))
        hint = Hint(HintType(data["t"]), data["i"], data["g"], data["a"], data.get("p"))
        for stream in self._streams:
            if stream.wants(hint.type, data["u"]):
                stream.push(hint)
                if data.get("end"):
                    stream.close()
