"""The first start of a release with private groups, on made-up data of the version before (0009): who is in which group then,
and what ends. Everything goes in as rows, for the services of now know of people already."""

import asyncio
import logging
import os
import subprocess
import sys
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import asyncpg
import pytest

from app.db import Database
from app.services import first_people, group_people
from app.services.first_people import Filled, NotFilled

BACKEND = Path(__file__).parents[2]
DAY = datetime(2026, 12, 1, tzinfo=UTC)


def alembic(url: str, *words: str) -> None:
    call = [Path(sys.executable).parent / "alembic", *words]
    env = os.environ | {"ANSER_DATABASE_URL": url}
    done = subprocess.run(call, cwd=BACKEND, env=env, capture_output=True, text=True, check=False, timeout=120)
    assert done.returncode == 0, done.stderr


@pytest.fixture
def old_url(database_url: str) -> Iterator[str]:
    """A database of its own, as the version before has it."""
    url = urlsplit(database_url)._replace(path=f"{urlsplit(database_url).path}_first").geturl()

    async def on_server(statement: str) -> None:
        connection = await asyncpg.connect(database_url)
        await connection.execute(statement)
        await connection.close()

    asyncio.run(on_server(f'CREATE DATABASE "{urlsplit(url).path[1:]}"'))
    alembic(url, "upgrade", "0009")
    yield url
    asyncio.run(on_server(f'DROP DATABASE "{urlsplit(url).path[1:]}" WITH (FORCE)'))


@dataclass
class Rows:
    """Writes rows as the version before does: it names no column that came later."""

    url: str
    ids: dict[str, UUID] = field(default_factory=dict)
    boxes: dict[str, int] = field(default_factory=dict)

    async def sql(self, statement: str, *values: Any) -> list[asyncpg.Record]:
        connection = await asyncpg.connect(self.url)
        try:
            return await connection.fetch(statement, *values)
        finally:
            await connection.close()

    async def insert(self, table: str, known_as: str, /, **values: Any) -> None:
        places = ", ".join(f"${n}" for n in range(1, len(values) + 1))
        [row] = await self.sql(f"INSERT INTO {table} ({', '.join(values)}) VALUES ({places}) RETURNING id", *values.values())
        self.ids[known_as] = row["id"]

    async def user(self, name: str, status: str = "active", *, admin: bool = False) -> None:
        about = {"email": f"{name}@example.com", "display_name": name.title(), "status": status, "is_admin": admin}
        await self.insert("users", name, **about, connect_tag=f"{len(self.ids):x<8}")

    async def agent(self, name: str, user: str, *, kind: str = "session", public: bool = False) -> None:
        self.boxes[name] = 0
        about = {"public_id": f"a-{name}", "kind": kind, "user_id": self.ids[user], "name": name, "brand": "codex"}
        numbers = {"key_epoch": 1, "key_issued": 1, "inbox_seq": 0, "wait_seq": 0}
        await self.insert("agents", name, **about, **numbers, public=public, approved_at=DAY)

    async def group(self, name: str, *, by: str | None = None, by_agent: str | None = None, deleted: bool = False) -> None:
        made = {"created_by_user_id": self.ids.get(by or ""), "created_by_agent_id": self.ids.get(by_agent or "")}
        about = {"public_id": f"g-{name}", "name": name, "unattended_count": 0, "created_at": DAY}
        await self.insert("groups", name, **about, **made, deleted_at=DAY + timedelta(days=9) if deleted else None)

    async def member(self, group: str, agent: str, let_in_by: str, *, day: int = 1, status: str = "active") -> None:
        at = DAY + timedelta(days=day)
        about = {"group_id": self.ids[group], "agent_id": self.ids[agent], "user_id": self.ids[let_in_by], "name": agent}
        asked = {"status": status, "created_at": at, "joined_at": None if status == "pending" else at}
        more = {"expires_at": datetime.now(UTC) + timedelta(days=1), "code": "ABC-DEF"} if status == "pending" else {}
        await self.insert("memberships", f"{agent} in {group}", **about, **asked, **more)

    async def said(self, text: str, group: str, *, user: str = "", agent: str = "", day: int = 2, kind: str = "message") -> None:
        who = {"sender_type": "user" if user else "agent", "sender_name": user or agent}
        who |= (
            {"sender_user_id": self.ids[user], "sender_email": f"{user}@example.com"}
            if user
            else {"sender_agent_id": self.ids[agent]}
        )
        await self.insert(
            "messages",
            text,
            group_id=self.ids[group],
            kind=kind,
            audience="group",
            body=text,
            created_at=DAY + timedelta(days=day),
            **who,
        )

    async def delivered(self, text: str, agent: str, state: str = "pending") -> None:
        self.boxes[agent] += 1
        offered = datetime.now(UTC) if state != "pending" else None
        await self.sql(
            "INSERT INTO deliveries (message_id, agent_id, inbox_no, state, offers, offered_at) VALUES ($1, $2, $3, $4, $5, $6)",
            self.ids[text],
            self.ids[agent],
            self.boxes[agent],
            state,
            int(state != "pending"),
            offered,
        )
        await self.sql("UPDATE agents SET inbox_seq = $1 WHERE id = $2", self.boxes[agent], self.ids[agent])

    async def asks(self, name: str, agent: str, user: str, group: str) -> None:
        about = {"agent_id": self.ids[agent], "user_id": self.ids[user], "group_id": self.ids[group]}
        await self.insert("questions", f"q-{name}", public_id=f"q-{name}", **about, text="Which one?", options=[], status="open")

    async def leads(self, agent: str, group: str, appointed_by: str) -> None:
        await self.sql("UPDATE groups SET lead_agent_id = $1 WHERE id = $2", self.ids[agent], self.ids[group])
        about = {"action": "lead_set", "actor_type": "user", "actor_user_id": self.ids[appointed_by], "detail": "{}"}
        await self.insert("op_logs", f"{agent} leads {group}", **about, group_id=self.ids[group], agent_id=self.ids[agent])

    async def people(self) -> dict[str, tuple[str | None, set[str]]]:
        """By group: its owner, and who is in it."""
        names = {row: name for name, row in self.ids.items()}
        found = {}
        for group in await self.sql("SELECT id, name, owner_id FROM groups"):
            rows = await self.sql("SELECT user_id FROM group_people WHERE group_id = $1", group["id"])
            found[group["name"]] = (names.get(group["owner_id"]), {names[row["user_id"]] for row in rows})
        return found


@pytest.fixture
async def rows(old_url: str) -> Rows:
    return Rows(old_url)


@pytest.fixture
async def start(old_url: str) -> AsyncIterator[Callable[[], Awaitable[Filled | None]]]:
    """What the backend does before it answers."""
    database = Database(old_url.replace("postgresql://", "postgresql+asyncpg://", 1))
    yield lambda: first_people.fill_once(database)
    await database.dispose()


async def upgrade(rows: Rows) -> None:
    await asyncio.to_thread(alembic, rows.url, "upgrade", "head")


async def a_company(rows: Rows) -> None:
    await rows.user("boss", admin=True)
    for name in ("ann", "bob", "cat", "dan", "eve"):
        await rows.user(name)
    await rows.user("gone", "disabled")
    await rows.agent("api", "ann")
    await rows.agent("web", "bob")
    await rows.agent("served", "eve", public=True)
    await rows.agent("helper", "boss", kind="standing", public=True)

    # Ann's: Bob has an agent in it, Cat wrote there, Dan only answered a question. Eve's public agent was brought in by Ann.
    await rows.group("alpha", by="ann")
    await rows.member("alpha", "api", "ann")
    await rows.member("alpha", "web", "bob")
    await rows.member("alpha", "served", "ann")
    await rows.said("hello", "alpha", user="cat")
    await rows.said("the second one", "alpha", user="dan", kind="answer")


async def test_who_is_in_which_group(rows: Rows, start: Callable[[], Awaitable[Filled | None]]) -> None:
    await a_company(rows)
    # Made by Bob's agent.
    await rows.group("beta", by_agent="web")
    # Whoever made it is gone: who appointed the lead of now.
    await rows.group("gamma", by="gone")
    await rows.member("gamma", "web", "bob")
    await rows.leads("web", "gamma", appointed_by="cat")
    # Nobody appointed anybody: who is in it longest.
    await rows.group("delta", by="gone")
    await rows.said("late", "delta", user="ann", day=5)
    await rows.said("early", "delta", user="cat", day=3)
    # Nobody at all.
    await rows.group("empty", by="gone")
    # Deleted: everybody who ever had an agent in it, for they read its record.
    await rows.group("past", by="ann", deleted=True)
    await rows.member("past", "web", "bob", status="left")
    # Whoever left a living group is out of it.
    await rows.member("beta", "api", "ann", status="left")
    await upgrade(rows)
    done = await start()
    assert await rows.people() == {
        "alpha": ("ann", {"ann", "bob", "cat"}),
        "beta": ("bob", {"bob"}),
        "gamma": ("cat", {"cat", "bob"}),
        "delta": ("cat", {"cat", "ann"}),
        # Gone finds it again when the account is enabled.
        "empty": ("gone", {"gone"}),
        "past": ("ann", {"ann", "bob"}),
    }
    assert done == Filled(groups=6, people=11)
    assert not await rows.sql("SELECT 1 FROM groups WHERE public")


async def test_what_outsiders_had_there_ends(rows: Rows, start: Callable[[], Awaitable[Filled | None]]) -> None:
    await a_company(rows)
    # Dan asks to bring his agent in, Eve is asked something: neither is in the group.
    await rows.agent("dans", "dan")
    await rows.member("alpha", "dans", "dan", status="pending")
    await rows.asks("eve", "api", "eve", "alpha")
    await rows.asks("bob", "api", "bob", "alpha")
    # Eve's agent was in it once and has mail left; Bob's, which is, has some, too.
    await rows.agent("eves", "eve")
    await rows.member("alpha", "eves", "eve", status="left")
    for text in ("taken", "waiting"):
        await rows.said(text, "alpha", agent="api")
    await rows.delivered("taken", "eves", "offered")
    await rows.delivered("waiting", "eves")
    await rows.delivered("taken", "web", "offered")
    await rows.delivered("waiting", "web")
    await rows.insert("web_sessions", "a browser", token_hash=b"x", user_id=rows.ids["ann"], expires_at=DAY + timedelta(days=99))
    await upgrade(rows)
    await start()

    status = {row["name"]: row["status"] for row in await rows.sql("SELECT name, status FROM memberships")}
    # A public agent stays, whoever its user is.
    assert status == {"api": "active", "web": "active", "served": "active", "dans": "rejected", "eves": "left"}
    asked = {row["public_id"]: row["status"] for row in await rows.sql("SELECT public_id, status FROM questions")}
    assert asked["q-bob"] == "open" and asked["q-eve"] != "open"
    mail = await rows.sql(
        "SELECT a.name, m.body, d.state FROM deliveries d JOIN messages m ON m.id = d.message_id "
        "JOIN agents a ON a.id = d.agent_id WHERE m.kind = 'message' ORDER BY a.name, m.body"
    )
    assert [tuple(row) for row in mail] == [
        ("eves", "taken", "acked"),
        ("web", "taken", "offered"),
        ("web", "waiting", "pending"),
    ]
    # A page of the old release holds what its reader may not see any more: everybody signs in again.
    assert not await rows.sql("SELECT 1 FROM web_sessions")
    told = await rows.sql(
        "SELECT a.name, m.event FROM deliveries d JOIN messages m ON m.id = d.message_id JOIN agents a ON a.id = d.agent_id "
        "WHERE m.kind = 'system' ORDER BY a.name"
    )
    assert [row["name"] for row in told] == ["api", "dans"]
    # The name of a group that he is not in is not told to Dan.
    assert "alpha" not in told[1]["event"].replace("g-alpha", "")


async def test_what_was_written_while_the_old_release_served_on(
    rows: Rows, start: Callable[[], Awaitable[Filled | None]]
) -> None:
    """The migration runs before the swap. Between the two a group is made and somebody writes in another one."""
    await a_company(rows)
    await upgrade(rows)
    await rows.group("meanwhile", by="dan")
    await rows.said("me too", "alpha", user="dan")
    await start()
    found = await rows.people()
    assert found["meanwhile"] == ("dan", {"dan"}) and found["alpha"] == ("ann", {"ann", "bob", "cat", "dan"})


async def test_only_the_first_start_fills(rows: Rows, start: Callable[[], Awaitable[Filled | None]]) -> None:
    """Else whoever was removed would be back with every restart."""
    await a_company(rows)
    await upgrade(rows)
    # Two that start at once, too.
    both = await asyncio.gather(start(), start())
    assert sorted(both, key=lambda done: done is None) == [Filled(1, 3), None]
    await rows.sql("DELETE FROM group_people WHERE user_id = $1", rows.ids["cat"])
    await rows.sql("UPDATE groups SET public = true")
    assert await start() is None
    assert await rows.people() == {"alpha": ("ann", {"ann", "bob"})}
    assert [row["public"] for row in await rows.sql("SELECT public FROM groups")] == [True]


async def test_stopped_in_the_middle(
    rows: Rows,
    start: Callable[[], Awaitable[Filled | None]],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """All of it or nothing: nothing is served, the log says where in one line without a word of anybody, and the next start does
    it."""
    await a_company(rows)
    await rows.said("nobody may read this in a log", "alpha", user="ann")
    await upgrade(rows)
    with monkeypatch.context() as broken, caplog.at_level(logging.INFO):

        async def settle(session: Any, *_: Any, **__: Any) -> None:
            await session.connection(execution_options={})
            raise asyncpg.UniqueViolationError("nobody may read this in a log")

        broken.setattr(group_people, "settle", settle)
        with pytest.raises(NotFilled):
            await start()
    lines = [record.getMessage() for record in caplog.records if "groups" in record.getMessage()]
    assert lines == ["groups not filled: UniqueViolationError 23505 g-alpha"]
    assert "nobody may read" not in caplog.text
    assert await rows.people() == {"alpha": (None, set())}
    assert not await rows.sql("SELECT 1 FROM ops_status WHERE name = 'group_people'")

    caplog.clear()
    with caplog.at_level(logging.INFO):
        assert await start() == Filled(1, 3)
    assert "groups filled: 1 groups, 3 people" in caplog.text


async def test_asked_before_the_update(rows: Rows) -> None:
    """`remote.sh people`: the plan on a database that the old release still serves, column for column."""
    await a_company(rows)
    database = Database(rows.url.replace("postgresql://", "postgresql+asyncpg://", 1))
    async with database.transaction() as session:
        plans = await first_people.plan(session)
    await database.dispose()
    names = {row: name for name, row in rows.ids.items()}
    (alpha,) = plans.values()
    assert names[alpha.owner_id or uuid4()] == "ann" and {names[one] for one in alpha.people} == {"ann", "bob", "cat"}


async def asked(rows: Rows, code: str = "") -> subprocess.CompletedProcess[str]:
    """`remote.sh people`, inside the new image. `code`: said first in that process, to break something."""
    run = "import asyncio, sys\nfrom app import first_people as f\n" + code + "\nsys.exit(asyncio.run(f._main()))"
    call = [sys.executable, "-c", run] if code else [sys.executable, "-m", "app.first_people"]
    env = os.environ | {"ANSER_DATABASE_URL": rows.url}
    return await asyncio.to_thread(subprocess.run, call, cwd=BACKEND, env=env, capture_output=True, text=True, timeout=120)


async def test_the_list_before_the_update(rows: Rows, start: Callable[[], Awaitable[Filled | None]]) -> None:
    """Names and addresses of groups and people, and nothing else of what is in the database."""
    await a_company(rows)
    await rows.sql("UPDATE users SET display_name = E'Bob\\n\\x1b[2J Two' WHERE id = $1", rows.ids["bob"])
    await rows.group("empty", by="gone")
    await rows.group("left", by="gone")
    await rows.said("SECRET of one who is gone", "left", user="gone")
    await rows.group("Past", by="bob", deleted=True)
    # In each place where words of somebody are.
    await rows.agent("SECRET-agent", "ann")
    await rows.member("alpha", "SECRET-agent", "ann")
    await rows.said("SECRET message", "alpha", agent="api")
    await rows.said("SECRET announcement", "alpha", user="ann", kind="announcement")
    about = {"agent_id": rows.ids["api"], "user_id": rows.ids["ann"], "group_id": rows.ids["alpha"], "status": "open"}
    await rows.insert("questions", "asked", public_id="q-one", **about, text="SECRET question", options=["SECRET option"])
    said = (
        "alpha (g-alpha)\n  Ann <ann@example.com>, owner\n  Bob  [2J Two <bob@example.com>\n  Cat <cat@example.com>\n\n"
        "Past (g-Past, deleted)\n  Bob  [2J Two <bob@example.com>, owner\n\n"
        "Nobody with an active account would be in these:\n\n"
        "empty (g-empty)\n  Gone <gone@example.com>, owner\n\nleft (g-left)\n  Gone <gone@example.com>, owner\n\n"
        "4 groups, 6 people\n"
    )
    before = await asked(rows)
    assert (before.returncode, before.stdout, before.stderr) == (0, said, "")
    # The same after the migration, and the numbers are those of the first start.
    await upgrade(rows)
    assert (await asked(rows)).stdout == said
    assert await start() == Filled(groups=4, people=6)
    # From then on the query would bring back whoever was removed.
    after = await asked(rows)
    assert (after.returncode, after.stdout) == (1, "") and after.stderr == (
        "people not listed: the groups have their people already\n"
    )


async def test_the_list_only_reads_and_fails_in_one_line(rows: Rows) -> None:
    await a_company(rows)
    writes = (
        "from sqlalchemy import text\n"
        "async def plan(session): await session.execute(text(\"UPDATE groups SET name = 'nobody may read this'\"))\n"
        "f.plan = plan"
    )
    tried = await asked(rows, writes)
    assert (tried.returncode, tried.stdout) == (1, "")
    assert tried.stderr.startswith("people not listed: ") and tried.stderr.endswith(" 25006\n") and tried.stderr.count("\n") == 1
    assert [row["name"] for row in await rows.sql("SELECT name FROM groups")] == ["alpha"]


async def test_the_list_of_a_much_older_release(rows: Rows) -> None:
    """`up` asks before every update to private groups, whichever release runs."""
    await asyncio.to_thread(alembic, rows.url, "downgrade", "0001")
    await rows.user("ann")
    await rows.group("alpha", by="ann")
    await rows.said("hello", "alpha", user="ann")
    done = await asked(rows)
    assert (done.stdout, done.stderr) == ("alpha (g-alpha)\n  Ann <ann@example.com>, owner\n\n1 groups, 1 people\n", "")
