"""Builders for tests. Everything goes through the services, as in production."""

import asyncio
import contextlib
import subprocess
from collections.abc import Awaitable, Callable, Collection
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Concatenate
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import pytest
from sqlalchemy import or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, storage
from app.db import Database
from app.errors import Code, DomainError
from app.events import EventHub
from app.models import (
    Agent,
    BackupKind,
    BackupRun,
    BackupState,
    Delivery,
    DeliveryState,
    File,
    Group,
    GroupPerson,
    Membership,
    Message,
    OpsStatus,
    Question,
    User,
    UserStatus,
)
from app.services import (
    attachments,
    calls,
    connect_codes,
    directory,
    files,
    group_people,
    groups,
    inbox,
    joins,
    media,
    messages,
    ops,
    questions,
    recognition,
    sharing,
    standing,
    upkeep,
)
from app.services.access import Person
from app.services.identity import Credentials
from app.services.inbox import Batch
from app.services.messages import Sent

# Small real files of every kind that the page shows or plays; the page's tests use them, too.
MEDIA = Path(__file__).parents[2] / "frontend/tests/media"
BACKUP_HUB = Path(__file__).parents[2] / "deploy/backup_hub.sql"


def host_says(url: str, do: str, **values: str) -> list[list[str]]:
    """Plays the backup job of the host: `deploy/backup_hub.sql` through psql as it runs it. The lines printed, in fields."""
    server = urlsplit(url)
    found = subprocess.run(
        ["docker", "ps", "-q", "--filter", f"publish={server.port}"], capture_output=True, text=True, check=True
    ).stdout.split()
    psql = ["docker", "exec", "-i", found[0], "psql", "-U", "anser", "-d", server.path[1:]] if found else ["psql", url]
    given = [word for name, value in {"do": do, **values}.items() for word in ("-v", f"{name}={value}")]
    done = subprocess.run([*psql, "-qX", *given], input=BACKUP_HUB.read_bytes(), capture_output=True, check=False)
    if done.returncode:
        raise RuntimeError(done.stderr.decode())
    return [line.split("\t") for line in done.stdout.decode().splitlines()]


# What the page's sentence for a system message needs, by type and reason (frontend/src/locales, `events`).
EVENT_FACTS: dict[tuple[str, str | None], tuple[str, ...]] = {
    ("joined", None): ("agent", "group", "by"),
    ("join_rejected", None): ("group",),
    ("join_rejected", "wrong_code"): ("group",),
    ("join_expired", None): ("group",),
    ("invites_approved", None): ("names", "group", "by"),
    ("invites_approved", "handed"): ("names", "group"),
    ("invites_rejected", None): ("names", "group"),
    ("invites_ended", "undecided"): ("names", "group"),
    ("invites_ended", "late"): ("names", "group"),
    ("invites_ended", "withdrawn"): ("names", "group"),
    ("invites_ended", "opened"): ("names", "group"),
    ("recognised", None): (),
    ("left", None): ("agent", "group"),
    ("kicked", "kicked"): ("agent", "by", "group"),
    ("kicked", "removed"): ("agent", "by", "group"),
    ("kicked", "owner_disabled"): ("agent", "group"),
    ("added", None): ("agent", "by", "group"),
    ("removed", "taken_out"): ("agent", "by", "group"),
    ("removed", "disabled"): ("agent", "group"),
    ("renamed", None): ("old_name", "group", "agent"),
    ("aliased", "set"): ("by", "old_name", "agent"),
    ("aliased", "removed"): ("by", "old_name", "agent"),
    ("group_renamed", None): ("by", "old_name", "group"),
    ("lead_set", None): ("by", "lead"),
    ("lead_cleared", None): ("by",),
    ("lead_lost", "kicked"): ("lead",),
    ("lead_lost", "left"): ("lead",),
    ("lead_lost", "lapsed"): ("lead",),
    ("lead_lost", "offline"): ("lead",),
    ("paused", "limit"): ("limit",),
    ("paused", "user"): ("by",),
    ("resumed", None): ("by",),
    ("question_expired", None): ("days",),
    ("question_closed", None): (),
    ("question_closed", "out"): (),
    ("join_rejected", "out"): (),
    ("kicked", "out"): ("agent", "group"),
    ("made_public", None): ("by", "agent"),
    ("made_private", None): ("by", "agent"),
    ("agent_public", None): ("agent", "by"),
    ("key_renewed", None): ("agent", "by"),
    ("group_made_public", None): ("by",),
    ("group_made_private", None): ("by",),
    ("group_made_private", "restored"): (),
    ("person_joined", None): ("person", "by"),
    ("person_left", "left"): ("person",),
    ("person_left", "removed"): ("person", "by"),
    ("owner_set", "handed_over"): ("person", "by"),
    ("owner_set", "disabled"): ("person",),
}


def event_facts(kind: str, **facts: object) -> dict[str, object]:
    """A system message in facts (`texts.for_page`): these, null for the rest."""
    parts = ("group", "agent", "old_name", "lead", "by", "reason", "limit", "days", "person", "inviter", "names")
    return dict.fromkeys(parts) | {"type": kind, **facts}


def page_event(kind: str, **facts: object) -> dict[str, object]:
    """The same as a page gets it: with the pictures of the people it names."""
    return event_facts(kind) | {"by_picture": None, "person_picture": None, **facts}


def has_no_han(value: object) -> bool:
    """Nothing in Chinese in it: Han characters, their punctuation, full-width forms."""
    return not any("\u3400" <= c <= "\u9fff" or "\u3000" <= c <= "\u303f" or "\uff00" <= c <= "\uffef" for c in str(value))


# For `code=`: the user's own connect code, as the text of their page carries it.
THEIR_OWN = "their own"


async def until(true: Callable[[], bool], what: str) -> None:
    """For what comes by itself: as long as it takes here and now. The limit is met only when something is wrong."""
    try:
        async with asyncio.timeout(60):
            while not true():  # noqa: ASYNC110
                await asyncio.sleep(0.01)
    except TimeoutError:
        raise AssertionError(f"never happened: {what}") from None


def asleep(hub: EventHub, agent_id: UUID, besides: Collection[asyncio.Event] = ()) -> int:
    """How many held waits of this agent have taken their turn, looked, and now sleep until something happens."""
    return sum(bool(s._waiters) and not s.is_set() for s in hub._agents.get(agent_id, ()) if s not in besides)  # type: ignore[attr-defined]


class FakeClock:
    def __init__(self) -> None:
        self.offset = timedelta()

    def now(self) -> datetime:
        return datetime.now(UTC) + self.offset

    def advance(self, **by: float) -> None:
        self.offset += timedelta(**by)


@dataclass(frozen=True)
class TestAgent:
    __test__ = False
    id: UUID
    public_id: str
    key: str
    name: str
    creds: Credentials


@dataclass(frozen=True)
class World:
    db: Database

    async def do[**P, T](
        self, action: Callable[Concatenate[AsyncSession, P], Awaitable[T]], /, *args: P.args, **kwargs: P.kwargs
    ) -> T:
        """One service call in its own transaction."""
        async with self.db.transaction() as session:
            return await action(session, *args, **kwargs)

    async def sweep(self, *, away: bool = False) -> None:
        """One round of the sweeper. The time a test let pass since the round before: the hub was up, or `away`."""
        if not away:
            await self.do(ops.record, ops.SWEEP)
        await upkeep.run_all(self.db)

    async def backup_ran(self, at: datetime | None = None, state: str = BackupState.DONE, **more: Any) -> BackupRun:
        """As the host writes it into its copy of the journal, at a time of the test's own clock."""
        at = at or clock.now()
        row = {"id": uuid4(), "kind": BackupKind.SCHEDULED, "state": state, "started_at": at}
        row["ended_at"] = None if state == BackupState.RUNNING else at + timedelta(minutes=1)
        async with self.db.transaction() as session:
            run = await session.merge(BackupRun(**row | more))
        return run

    async def host_seen(self, at: datetime | None = None, **detail: Any) -> None:
        """The backup job of the host looked around: `detail` of the row `backup_host`."""
        async with self.db.transaction() as session:
            await session.merge(OpsStatus(name="backup_host", at=at or clock.now(), detail={"offset": "+08:00"} | detail))

    async def user(
        self, name: str = "ann", *, status: UserStatus = UserStatus.ACTIVE, admin: bool = False, signed_in: bool = False
    ) -> User:
        """`signed_in`: once at least, so that others can write to them in private."""
        async with self.db.transaction() as session:
            user = User(email=f"{name}@example.com", display_name=name.title(), status=status, is_admin=admin)
            if admin or signed_in:
                # Of an administrator: else the start of the hub takes it for a mistyped one (`users.seed_admin`).
                user.last_login_at = clock.now()
            session.add(user)
        return user

    async def group(self, user: User, name: str = "Alpha", *others: User, private: bool = False) -> Group:
        """A public one, which every user sees and uses, or with `private` one of `user`, its owner, and `others`."""
        group = await self.do(groups.create_by_user, user.id, name)
        async with self.db.transaction() as session:
            if private:
                session.add_all(GroupPerson(group_id=group.id, user_id=one.id) for one in others)
            else:
                # Not by the switch: a test's first message is the first thing in the group.
                (await session.get_one(Group, group.id)).public = True
        return await self.reload(group)

    async def named(self, ref: str) -> Group:
        """By name or id, whoever may see it."""
        async with self.db.transaction() as session:
            return (await session.scalars(select(Group).where(or_(Group.public_id == ref, Group.name == ref)))).one()

    async def agent_view(self, public_id: str) -> directory.AgentView:
        """As its own user sees it."""
        async with self.db.transaction() as session:
            user_id = await session.scalar(select(Agent.user_id).where(Agent.public_id == public_id))
            return await directory.agent_view(session, Person(user_id or uuid4()), public_id)

    async def invite(self, owner: User, group: Group, person: User) -> None:
        await self.do(group_people.invite, owner.id, group.public_id, person.email)

    async def make_private(self, owner: User, group: Group) -> None:
        """Its owner reads who stays, and confirms it."""
        async with self.db.transaction() as session:
            people = await group_people.who_would_stay(session, group)
            guests = {agent.public_id: agent.user_id for agent in await group_people.guests(session, group, people)}
            waiting = [one.id for one in await group_people.invited(session, group)]
            read = group_people.Stay([view.user.id for view in people], guests, waiting)
        await self.do(group_people.set_public, owner.id, group.public_id, False, read)

    async def connect_code(self, user: User, *, public: bool = False) -> str:
        """The one the user's page shows now; with the box ticked: `public`."""
        issued = connect_codes.issue(await self.reload(user))
        return issued.public_code if public else issued.code

    async def request(
        self,
        user: User,
        group: Group | None,
        name: str,
        creds: Credentials | None = None,
        *,
        code: str | None = THEIR_OWN,
        **more: Any,
    ) -> joins.JoinResult:
        """A join; without a group and with `new_group=` a "create and join". `code=None`: no connect code."""
        wanted = {"email": user.email, "group_ref": group.public_id if group else None} | more
        code = await self.connect_code(user) if code == THEIR_OWN else code
        return await self.do(joins.request, creds or Credentials(), name=name, connect_code=code, **wanted)

    async def ask_again(self, user: User, lost: Credentials) -> recognition.WhoAmI:
        """An agent without its key asks to be recognised again, with its user's connect code."""
        asked = await self.do(recognition.whoami, lost, None, await self.connect_code(user))
        assert isinstance(asked, recognition.WhoAmI)
        return asked

    async def approve(self, user_id: UUID, join_id: UUID) -> Membership:
        """The user taps, of the card's three codes, the one the agent showed."""
        async with self.db.transaction() as session:
            code = (await session.get_one(Membership, join_id)).code
            return await joins.approve(session, user_id, join_id, code or "")

    async def join_id(self, result: joins.JoinResult) -> UUID:
        async with self.db.transaction() as session:
            found = await session.scalar(
                select(Membership.id).where(Membership.code == result.code).order_by(Membership.id.desc())
            )
        assert found
        return found

    async def agent(
        self, user: User, *in_groups: Group, name: str = "bot", brand: str = "claude-code", session_id: str | None = None
    ) -> TestAgent:
        """Joined, approved, seen just now, and with an empty inbox. The others have read that it came."""
        creds = Credentials(session_id=session_id, brand=brand)
        for group in in_groups:
            result = await self.request(user, group, name, creds)
            await self.approve(user.id, await self.join_id(result))
            creds = Credentials(agent_key=result.caller.agent_key, session_id=session_id, brand=brand)
        assert result.caller.agent_key
        agent = TestAgent(result.caller.agent_id, result.caller.public_id, result.caller.agent_key, result.name, creds)
        await self.drain(agent)
        await self._others_know(agent.id)
        return agent

    async def publish(self, user: User, agent: TestAgent) -> None:
        """The switch in its details is on, and it has read so."""
        await self.do(sharing.set_public, user.id, agent.public_id, True)
        await self.drain(agent)

    async def standing(
        self, admin: User, *in_groups: Group, name: str = "Helper", brand: str = "hermes", public: bool = True
    ) -> TestAgent:
        """An agent without a session, which signs in with the header; public, added to the groups by `admin`; empty inbox."""
        row, key = await self.do(standing.create, admin.id, name, brand, public)
        agent = TestAgent(row.id, row.public_id, key, name, Credentials(header_key=key, brand=brand))
        for group in in_groups:
            await self.do(sharing.add_to_group, admin.id, group.public_id, agent.public_id)
        await self.drain(agent)
        await self._others_know(agent.id)
        return agent

    async def _others_know(self, newcomer: UUID) -> None:
        """So that a test's first message is the first thing in every inbox. Nothing else is touched."""
        came = select(Message.id).where(Message.event["type"].astext.in_(["joined", "added"]))
        async with self.db.transaction() as session:
            await session.execute(
                update(Delivery)
                .where(Delivery.agent_id != newcomer, Delivery.state != DeliveryState.ACKED, Delivery.message_id.in_(came))
                .values(state=DeliveryState.ACKED, acked_at=clock.now(), offers=1)
            )

    async def begin(self, agent: TestAgent, last_seen: int | None = None) -> None:
        await self.do(calls.begin, agent.creds, last_seen)

    async def take(self, agent: TestAgent, last_seen: int | None = None, **limits: Any) -> Batch:
        """What `check_messages(last_seen)` does."""
        await self.begin(agent, last_seen)
        return await self.do(inbox.take, agent.id, **limits)

    async def drain(self, agent: TestAgent) -> list[inbox.Item]:
        """Reads and confirms everything."""
        items: list[inbox.Item] = []
        while (batch := await self.take(agent, items[-1].no if items else None)).items:
            items += batch.items
        return items

    async def send(self, agent: TestAgent, group: Group | None, text: str = "hello", to: str = "all", **options: Any) -> Sent:
        ref = group.public_id if group else None
        return await self.do(messages.send_by_agent, agent.id, group_ref=ref, text=text, to=to, **options)

    async def file(self, agent: TestAgent, group: Group | None, data: bytes = b"hello", **options: Any) -> File:
        """Announced and uploaded, as `share_file` and the upload link do it (app/file_routes.py): its receivers are told."""
        wanted = {"name": "report.txt", "size": len(data), "to": "all", "group_ref": group.public_id if group else None}
        shared = await self.do(files.share, agent.id, **(wanted | options))
        incoming = storage.store().receive(shared.file.stored_as)
        incoming.write(data)
        incoming.sync()
        async with self.db.transaction() as session:
            seen = media.look(incoming.path)
            done = await files.arrived(session, shared.upload_url.rsplit("/", 1)[1], incoming.size, incoming.sha256, seen)
            incoming.keep()
        return done.file

    async def hold(self, user: User, data: bytes = b"hello", name: str = "report.txt") -> str:
        """Attached on the page and uploaded, not sent yet: its public id."""
        file, path = await self.do(attachments.announce, user, name=name, size=len(data))
        incoming = storage.store().receive(file.stored_as)
        incoming.write(data)
        incoming.sync()
        async with self.db.transaction() as session:
            seen = media.look(incoming.path)
            await files.arrived(session, path.rsplit("/", 1)[1], incoming.size, incoming.sha256, seen)
            incoming.keep()
        return file.public_id

    async def expire(self, question: Question) -> None:
        """Its days are over and the sweeper comes to it."""
        async with self.db.transaction() as session:
            await session.execute(
                update(Question).where(Question.id == question.id).values(created_at=clock.now() - timedelta(days=8))
            )
        assert await self.do(questions.expire, question.id)

    async def somebody_waits_for_a_lock(self) -> None:
        """Until another transaction on this database stands still for one."""
        # `pg_locks` names no database where a row is waited for.
        waiting = "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()"
        for _ in range(500):
            if await self.do(lambda s: s.scalar(text(waiting))):
                return
            await asyncio.sleep(0.01)
        raise AssertionError("nobody waits")

    async def go_offline(self, *agents: TestAgent, minutes: float = 31) -> None:
        """Not heard of for that long: offline after 30 minutes."""
        async with self.db.transaction() as session:
            gone = update(Agent).where(Agent.id.in_([a.id for a in agents]))
            await session.execute(gone.values(last_seen_at=clock.now() - timedelta(minutes=minutes), listen_until=None))

    async def inbox_rows(self, agent: TestAgent) -> list[Delivery]:
        async with self.db.transaction() as session:
            return list(await session.scalars(select(Delivery).where(Delivery.agent_id == agent.id).order_by(Delivery.inbox_no)))

    async def reload[T: (Agent, Group, Membership, User)](self, row: T) -> T:
        async with self.db.transaction() as session:
            return await session.get_one(type(row), row.id)

    async def row(self, agent: TestAgent) -> Agent:
        async with self.db.transaction() as session:
            return await session.get_one(Agent, agent.id)


class Proxy:
    """A TCP relay in front of the database that can be cut and restored, as a restart of PostgreSQL does."""

    def __init__(self, host: str, port: int) -> None:
        self._target = (host, port)
        self._server: asyncio.Server | None = None
        self._open: set[asyncio.StreamWriter] = set()
        self.port = 0

    async def start(self) -> None:
        self._server = await asyncio.start_server(self._relay, "127.0.0.1", self.port)
        self.port = self._server.sockets[0].getsockname()[1]

    async def cut(self) -> None:
        """Refuses new connections and drops the open ones."""
        assert self._server
        self._server.close()
        for writer in list(self._open):
            writer.close()
        await self._server.wait_closed()
        self._server = None

    async def _relay(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            up_reader, up_writer = await asyncio.open_connection(*self._target)
        except OSError:
            writer.close()
            return
        self._open |= {writer, up_writer}

        async def pump(source: asyncio.StreamReader, sink: asyncio.StreamWriter) -> None:
            with contextlib.suppress(OSError):
                while data := await source.read(65536):
                    sink.write(data)
                    await sink.drain()
            sink.close()

        try:
            await asyncio.gather(pump(reader, up_writer), pump(up_reader, writer))
        finally:
            self._open -= {writer, up_writer}


class refused:
    """`async with refused(Code.X) as error:` and then `error.data`."""

    def __init__(self, code: Code) -> None:
        self.code = code
        self._raises = pytest.raises(DomainError)

    async def __aenter__(self) -> "refused":
        self._info = self._raises.__enter__()
        return self

    async def __aexit__(self, *exc: Any) -> bool | None:
        handled = self._raises.__exit__(*exc)
        assert self._info.value.code == self.code, self._info.value
        return handled

    @property
    def error(self) -> DomainError:
        return self._info.value
