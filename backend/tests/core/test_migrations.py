"""The rule on migrations (backend/AGENTS.md) and what holds it: here before a release, in `migrate` on the host."""

import asyncio
import hashlib
import json
import os
import re
import subprocess
import sys
from collections.abc import Callable, Iterator
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

import asyncpg
import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError

from app.db import Database
from app.models import Base, User
from app.services import user_pictures
from tests.core.test_restore import block

BACKEND = Path(__file__).parents[2]
VERSIONS = BACKEND / "migrations/versions"
CONTRACT = BACKEND.parent / "doc/architecture.md"

# Migrations that are published, so a host may have them: file name, SHA-256. Every release that brings a new one adds its line. A
# line here is never changed.
INSTALLED: dict[str, str] = {
    "0001_initial_schema.py": "a522324e7154f75561b97d9b6a76cff35b7b8e6d192f5ef71d8c1b904a4e6338",
    "0002_agent_alias.py": "1f36ba1b114ead74b0c040c95ac2f3abf16b77a681082f8b2ad3f8528eb58ba2",
    "0003_group_look.py": "1a784838e72f058af5475d12ebc0c21e9fa90a8a3154adb0daa66ff1762499f5",
    "0004_public_agents.py": "d71cff1b6062585d400fb9e24e32b52afe7cf9d5680fdcc70613fcfff6c10c92",
    "0005_files_from_people.py": "1bcd2caf5ebcc66e9b18c738805a60ccf41696d5af6e0cc037bd4ced738b9464",
    "0006_announcement.py": "bf687ed364673850d6281ea02b1351a0172a2d29fce2f8e851ad6631bea26531",
    "0007_agent_details.py": "06a0def50ac01d1b5e2030e9ae4c7c30c40dd289499115a30bcd246e722efd71",
    "0008_host_names_told_before.py": "b2a28db87a0c9543b728b4b8326d903be3aa8b6e74f0aa9156854fbe4f5060cd",
    "0009_backup.py": "bbd7f32844c81d6374aa0453a0a36b2227b16cc860fd95a783fd38ba25d2d0fa",
    "0010_group_people.py": "a77f30d3ff6ff4774d1bb2a93f3ee31c9a807b92e7826f63b40cd2833c974543",
    "0011_reply_to.py": "0cdd10fe4819b9e210a364aae7202ff0b9768d34a753f5fe8350731cdb047735",
    "0012_second_identity.py": "94f46a4cd547dbd467ec4faf10c93e20761a80f6ecbcb8f5f8fc2e82f78f5cf8",
    "0013_agent_invites.py": "dbf5c2ab9e45ca5ddc191ba668620fcd065d5eb16ab5ae4784ceba47b8d1e2d6",
    "0014_user_pictures.py": "c609206e1b214f44aef969125a08cf6d663a528daf90fab1cfe8b022d9eac2d0",
    "0015_person_chats.py": "4142335d39cfdbfccb21fc67e63c5aca9d7fe41c8c93ddc6bd63dd22f418dd19",
    "0016_messages_of_people.py": "4dc5facf1e2aa14d1e7a1579bf3f26bfeb46ed99534826c4851984e61248a1d6",
    "0017_messages_looked_at.py": "c0d6b329f95ac163f42f78ce785fd18664fc65835c1b233cee0cb2899cbef867",
    "0018_agent_looks.py": "a5beaf16dc1da7b978ed73d4be5c99e86ea790b555fef953061dd68c24f69cbd",
    "0019_sessions_that_run.py": "2fbb76a76f6bac7ff3eb0a5163c3e11bf55a0d818bfc9e5bcf400022a5c90df5",
    "0020_launchers.py": "27041f11755e3ddc1e4e58b7c6af79d7499e3de2be314ab7d1ced4efdbf0b632",
    "0021_agent_purpose.py": "5c348695be5f4de0f9e954d77d9382591ff8b34db3185ea527cbc4e94f37f141",
}

# One line for each step that "rollback" takes back; deploy/host.sh reads it with sed.
LINES = (BACKEND / "migrations/downgrades.txt").read_text(encoding="utf-8").splitlines()
TAKEN_BACK = [line.split(" ", 1) for line in LINES if not line.startswith("#")]

# What 0018 and 0021 give an agent that was there.
PLAIN = {"icon": None, "color": "slate", "picture": None, "purpose": None}

type Migrate = Callable[..., subprocess.CompletedProcess[str]]


def test_a_published_migration_is_never_edited() -> None:
    assert {name: hashlib.sha256((VERSIONS / name).read_bytes()).hexdigest() for name in INSTALLED} == INSTALLED


def test_a_step_that_is_taken_back_exists_and_says_what_goes() -> None:
    named = [revision for revision, _ in TAKEN_BACK]
    assert named == sorted(set(named)) and set(named) <= {name[:4] for name in INSTALLED}
    for revision, goes in TAKEN_BACK:
        [file] = VERSIONS.glob(f"{revision}_*.py")
        # The two lines that the host looks for.
        assert re.search(rf'^revision: str = "{revision}"$', file.read_text(), re.MULTILINE)
        assert re.search(r'^down_revision: str \| None = "\d{4}"$', file.read_text(), re.MULTILINE)
        assert "DELETE FROM messages" not in file.read_text() and goes == goes.strip() != ""


def test_every_migration_is_listed() -> None:
    assert {file.name for file in VERSIONS.glob("*.py")} == set(INSTALLED)


def test_the_contract_names_every_table() -> None:
    section = re.search(r"^## 10 Tables$(.*?)^## ", CONTRACT.read_text(encoding="utf-8"), re.MULTILINE | re.DOTALL)
    assert section
    assert set(Base.metadata.tables) - set(re.findall(r"`(\w+)`", section[1])) == set()


async def _run(url: str, statement: str) -> None:
    connection = await asyncpg.connect(url)
    await connection.execute(statement)
    await connection.close()


@pytest.fixture
def migrate(database_url: str) -> Iterator[tuple[str, Migrate]]:
    """An empty database, and what `remote.sh up` runs on it: `docker-entrypoint.sh migrate`."""
    url = urlsplit(database_url)._replace(path=f"{urlsplit(database_url).path}_migrate").geturl()
    name = urlsplit(url).path[1:]
    asyncio.run(_run(database_url, f'CREATE DATABASE "{name}"'))

    def run(**more: str) -> subprocess.CompletedProcess[str]:
        tools = f"{Path(sys.executable).parent}{os.pathsep}{os.environ['PATH']}"
        env = os.environ | {"PATH": tools, "ANSER_DATABASE_URL": url} | more
        call = ["sh", "docker-entrypoint.sh", "migrate"]
        return subprocess.run(call, cwd=BACKEND, env=env, capture_output=True, text=True, check=False, timeout=120)

    yield url, run
    asyncio.run(_run(database_url, f'DROP DATABASE "{name}" WITH (FORCE)'))


def test_migrate_notices_an_edited_migration(migrate: tuple[str, Migrate]) -> None:
    """The database has the revision already, so `alembic upgrade head` does nothing and says that all is well."""
    url, run = migrate
    first = run()
    assert first.returncode == 0, first.stderr
    again = run()
    assert again.returncode == 0, again.stderr
    # As if 0001 had been generated anew with one more column, after this database was made.
    asyncio.run(_run(url, "ALTER TABLE users DROP COLUMN display_name"))
    edited = run()
    assert edited.returncode != 0
    assert "New upgrade operations detected" in edited.stdout + edited.stderr


async def _with_hermes(url: str) -> dict[str, object]:
    """As version 0003 left it: a public agent that belongs to nobody, in a group, beside somebody's own agent."""
    connection = await asyncpg.connect(url)
    ids = {name: uuid4() for name in ("first", "boss", "ann", "hermes", "lost", "own", "group")}
    people = (("first", True), ("boss", True), ("ann", False))
    for name, admin in people:
        await connection.execute(
            "INSERT INTO users (id, email, display_name, status, is_admin, connect_tag) VALUES ($1, $2, $3, 'active', $4, $5)",
            ids[name],
            f"{name}@example.com",
            name.title(),
            admin,
            f"{name:2<8}",
        )
    for name, kind, owner in (("hermes", "standing", None), ("lost", "standing", None), ("own", "session", "ann")):
        await connection.execute(
            "INSERT INTO agents (id, public_id, kind, user_id, name, brand, key_epoch, key_issued, inbox_seq, wait_seq) "
            "VALUES ($1, $2, $3, $4, $2, 'hermes', 3, 4, 17, 0)",
            ids[name],
            f"a-{name}",
            kind,
            ids[owner] if owner else None,
        )
    await connection.execute(
        "INSERT INTO groups (id, public_id, name, unattended_count) VALUES ($1, 'g-1', 'Alpha', 0)", ids["group"]
    )
    await connection.execute(
        "INSERT INTO memberships (id, group_id, agent_id, user_id, name, status) VALUES ($1, $2, $3, $4, 'a-hermes', 'active')",
        uuid4(),
        ids["group"],
        ids["hermes"],
        ids["ann"],
    )
    # Who made it stands in the log; of the other one nothing is known.
    await connection.execute(
        "INSERT INTO op_logs (id, action, actor_type, actor_user_id, agent_id, detail) VALUES "
        "($1, 'standing_created', 'user', $2, $3, '{}')",
        uuid4(),
        ids["boss"],
        ids["hermes"],
    )
    await connection.close()
    return dict(ids)


async def _agents(url: str) -> dict[str, asyncpg.Record]:
    connection = await asyncpg.connect(url)
    rows = await connection.fetch("SELECT * FROM agents")
    await connection.close()
    return {row["public_id"].removeprefix("a-"): row for row in rows}


def test_a_hermes_of_the_first_version_goes_on(migrate: tuple[str, Migrate], monkeypatch: pytest.MonkeyPatch) -> None:
    """0004: what was public stays so with the same key, and now belongs to the administrator who made it."""
    url, run = migrate
    tools = f"{Path(sys.executable).parent}{os.pathsep}{os.environ['PATH']}"
    env = os.environ | {"PATH": tools, "ANSER_DATABASE_URL": url}

    def alembic(*words: str) -> None:
        subprocess.run(["alembic", *words], cwd=BACKEND, env=env, check=True, capture_output=True, timeout=120)

    alembic("upgrade", "0003")
    ids = asyncio.run(_with_hermes(url))
    before = asyncio.run(_agents(url))
    done = run()
    assert done.returncode == 0, done.stderr
    after = asyncio.run(_agents(url))
    assert {name: (row["public"], row["user_id"]) for name, row in after.items()} == {
        "hermes": (True, ids["boss"]),
        "lost": (True, min(ids["first"], ids["boss"])),
        "own": (False, ids["ann"]),
    }
    # The key is made of the id and the epoch: neither changes, so nothing has to be set up again on its machine.
    for name, row in after.items():
        same = ("id", "public_id", "key_epoch", "key_issued", "name", "kind", "inbox_seq")
        assert [row[column] for column in same] == [before[name][column] for column in same]
    assert after["hermes"]["approved_at"] == after["hermes"]["created_at"] and after["own"]["approved_at"] is None
    # And back, for a release that has to be taken back.
    alembic("downgrade", "0003")
    assert {name: row["user_id"] for name, row in asyncio.run(_agents(url)).items()} == {
        "hermes": None,
        "lost": None,
        "own": ids["ann"],
    }


def test_announcements_come_and_go_without_losing_words(migrate: tuple[str, Migrate]) -> None:
    """0006 on a database in use, and back."""
    url, _ = migrate

    def alembic(*call: str) -> None:
        env = os.environ | {"ANSER_DATABASE_URL": url}
        done = subprocess.run(
            [sys.executable, "-m", "alembic", *call],
            cwd=BACKEND,
            env=env,
            capture_output=True,
            text=True,
            check=False,
            timeout=120,
        )
        assert done.returncode == 0, done.stderr

    def said(kind: str, body: str) -> str:
        return (
            "INSERT INTO messages (group_id, kind, audience, sender_type, sender_name, body) "
            f"SELECT id, '{kind}', 'group', 'system', 'Ann', '{body}' FROM groups"
        )

    async def bodies() -> list[tuple[str, str]]:
        connection = await asyncpg.connect(url)
        rows = await connection.fetch("SELECT kind, body FROM messages ORDER BY id")
        await connection.close()
        return [(row["kind"], row["body"]) for row in rows]

    alembic("upgrade", "0005")
    asyncio.run(_run(url, "INSERT INTO groups (public_id, name, unattended_count) VALUES ('g-222222222222', 'Alpha', 0)"))
    asyncio.run(_run(url, said("system", "before")))
    alembic("upgrade", "head")
    for body in ("the plan", ""):
        asyncio.run(_run(url, said("announcement", body)))
    alembic("check")
    alembic("downgrade", "0005")
    assert asyncio.run(bodies()) == [("system", "before"), ("message", "the plan"), ("message", "(announcement removed)")]
    alembic("upgrade", "head")


def test_migrate_names_a_refused_setting_once(migrate: tuple[str, Migrate]) -> None:
    refused = migrate[1](ANSER_KEY_IDLE_DAYS="90")
    assert refused.returncode != 0
    assert refused.stderr.count("validation error for Settings") == 1 and "key_idle_days" in refused.stderr


def _alembic(url: str, *words: str) -> None:
    call = [Path(sys.executable).parent / "alembic", *words]
    env = os.environ | {"ANSER_DATABASE_URL": url}
    done = subprocess.run(call, cwd=BACKEND, env=env, capture_output=True, text=True, check=False, timeout=120)
    assert done.returncode == 0, done.stderr


def _down(url: str, to: str) -> None:
    _alembic(url, "downgrade", to)


def test_an_agent_from_before_the_aliases_has_none(migrate: tuple[str, Migrate]) -> None:
    """Also one that the version before this one makes while `migrate` runs: it does not know the column."""
    url, run = migrate
    old = (
        "INSERT INTO agents (public_id, kind, user_id, name, brand, key_epoch, key_issued, inbox_seq, wait_seq) "
        "SELECT 'a-{0}', 'session', id, '{0}', 'codex', 1, 1, 0, 0 FROM users"
    )
    user = (
        "INSERT INTO users (email, display_name, status, is_admin, connect_tag) "
        "VALUES ('a@example.com', 'Ann', 'active', false, 'tag')"
    )

    async def agents() -> list[tuple[str, str | None]]:
        connection = await asyncpg.connect(url)
        rows = await connection.fetch("SELECT name, own_name FROM agents ORDER BY name")
        await connection.close()
        return [tuple(row) for row in rows]

    assert run().returncode == 0
    asyncio.run(_run(url, f"{user}; {old.format('alias')}; UPDATE agents SET own_name = 'own'"))
    _down(url, "0001")
    asyncio.run(_run(url, old.format("before")))
    again = run()
    assert again.returncode == 0, again.stderr
    asyncio.run(_run(url, old.format("meanwhile")))
    assert asyncio.run(agents()) == [("before", None), ("meanwhile", None), ("own", None)]


def test_a_group_from_before_the_icons_keeps_its_letters(migrate: tuple[str, Migrate]) -> None:
    """Also one that the version before this one makes while `migrate` runs. Going back takes icons and pictures away only."""
    url, run = migrate

    async def groups() -> list[tuple[str, str | None, str, str | None, bytes | None]]:
        connection = await asyncpg.connect(url)
        rows = await connection.fetch(
            "SELECT name, icon, color, picture, image FROM groups LEFT JOIN group_pictures ON group_id = groups.id ORDER BY name"
        )
        await connection.close()
        return [tuple(row) for row in rows]

    old = "INSERT INTO groups (public_id, name, unattended_count) VALUES ('g-{0}', '{0}', 0)"
    assert run().returncode == 0
    asyncio.run(_run(url, old.format("dressed") + "; UPDATE groups SET color = 'navy', picture = 'p'"))
    asyncio.run(_run(url, "INSERT INTO group_pictures (group_id, image) SELECT id, 'x' FROM groups"))
    _down(url, "0002")
    asyncio.run(_run(url, old.format("before")))
    after = run()
    assert after.returncode == 0, after.stderr
    asyncio.run(_run(url, old.format("meanwhile")))
    plain = (None, "slate", None, None)
    assert asyncio.run(groups()) == [("before", *plain), ("dressed", *plain), ("meanwhile", *plain)]


def test_a_person_from_before_the_pictures_has_none(migrate: tuple[str, Migrate]) -> None:
    """Also one that the version before this one makes while `migrate` runs. Going back takes the pictures away, and nobody."""
    url, run = migrate

    async def people() -> list[tuple[object, ...]]:
        connection = await asyncpg.connect(url)
        rows = await connection.fetch(
            "SELECT display_name, picture, picture_from, picture_asked_at, image FROM users "
            "LEFT JOIN user_pictures ON user_id = users.id ORDER BY display_name"
        )
        await connection.close()
        return [tuple(row) for row in rows]

    old = (
        "INSERT INTO users (email, display_name, status, is_admin, connect_tag) "
        "VALUES ('{0}@example.com', '{0}', 'active', false, '{0}')"
    )
    assert run().returncode == 0
    asyncio.run(
        _run(url, old.format("ann") + "; UPDATE users SET picture = 'p', picture_from = 'google', picture_asked_at = now()")
    )
    asyncio.run(_run(url, "INSERT INTO user_pictures (user_id, image) SELECT id, 'x' FROM users"))
    _down(url, "0013")
    asyncio.run(_run(url, old.format("bob")))
    after = run()
    assert after.returncode == 0, after.stderr
    asyncio.run(_run(url, old.format("cid")))
    assert asyncio.run(people()) == [(name, None, None, None, None) for name in ("ann", "bob", "cid")]


def test_a_dump_from_before_the_pictures_counts_as_a_no(migrate: tuple[str, Migrate]) -> None:
    """It has no column for a no, so whoever said one since would get their picture back by themselves. Also where a version from
    before the pictures runs on it for a while; who comes then was never asked."""
    url, run = migrate
    old = (
        "INSERT INTO users (email, display_name, status, is_admin, connect_tag) "
        "VALUES ('{0}@example.com', '{0}', 'active', false, '{0}')"
    )

    async def start() -> dict[str, bool]:
        db = Database(url.replace("postgresql://", "postgresql+asyncpg://", 1))
        async with db.transaction() as session:
            await user_pictures.tidy(session)
        async with db.transaction() as session:
            asked = {user.display_name: user_pictures.never_asked(user) for user in await session.scalars(select(User))}
        await db.engine.dispose()
        return asked

    assert run().returncode == 0
    asyncio.run(_run(url, old.format("ann") + "; UPDATE users SET picture_asked_at = now()"))
    _down(url, "0013")
    asyncio.run(_run(url, block()[0]))
    asyncio.run(_run(url, old.format("bob")))
    after = run()
    assert after.returncode == 0, after.stderr
    assert asyncio.run(start()) == {"ann": False, "bob": True}
    # Once: who comes later is looked for like anybody.
    asyncio.run(_run(url, old.format("cid")))
    assert asyncio.run(start()) == {"ann": False, "bob": True, "cid": True}


def test_files_of_people_and_the_way_back(migrate: tuple[str, Migrate]) -> None:
    """What the version before writes while `migrate` runs fits, and going back keeps the messages of people's files as text."""
    url, run = migrate
    assert run().returncode == 0
    made = """
        INSERT INTO users (email, display_name, status, is_admin, connect_tag)
            VALUES ('ann@example.com', 'Ann', 'active', false, 'abcdefgh');
        INSERT INTO agents (public_id, kind, name, brand, user_id, key_epoch, key_issued, inbox_seq, wait_seq)
            SELECT 'a-one', 'standing', 'one', 'hermes', id, 1, 1, 0, 0 FROM users;
        INSERT INTO files (public_id, agent_id, to_ref, name, size, state, stored_as, ttl_hours, upload_until, expires_at)
            SELECT 'f-agents', id, 'all', 'a.txt', 1, 'ready', 'x', 24, now(), now() FROM agents;
        INSERT INTO file_links (token_hash, file_id, kind, agent_id, key_epoch, expires_at)
            SELECT 'h', f.id, 'upload', f.agent_id, 1, now() FROM files f;
        INSERT INTO files (public_id, user_id, to_ref, name, size, state, stored_as, ttl_hours, upload_until, expires_at)
            SELECT 'f-anns', id, '', 'b.txt', 1, 'ready', 'y', 24, now(), now() FROM users;
        INSERT INTO messages (chat_agent_id, chat_user_id, kind, audience, sender_type, sender_user_id, sender_name,
                              sender_email, body, file_id)
            SELECT a.id, u.id, 'file', 'direct', 'user', u.id, 'Ann', u.email, 'look', f.id FROM agents a, users u, files f;
    """
    asyncio.run(_run(url, made))
    neither = "INSERT INTO files (public_id, to_ref, name, size, state, stored_as, ttl_hours, upload_until) "
    with pytest.raises(asyncpg.CheckViolationError, match="one_sender"):
        asyncio.run(_run(url, neither + "VALUES ('f-none', '', 'c', 1, 'pending', 'z', 24, now())"))
    _down(url, "0004")

    async def left() -> tuple[list[tuple[str, str]], list[str]]:
        connection = await asyncpg.connect(url)
        messages = await connection.fetch("SELECT kind, body FROM messages ORDER BY body")
        files = await connection.fetch("SELECT public_id FROM files")
        await connection.close()
        return [tuple(row) for row in messages], [row[0] for row in files]

    assert asyncio.run(left()) == ([("message", "[b.txt] look"), ("file", "look")], ["f-agents"])
    again = run()
    assert again.returncode == 0, again.stderr


async def _everything(url: str) -> dict[str, list[str]]:
    """Every row of every table."""
    connection = await asyncpg.connect(url)
    tables = [row[0] for row in await connection.fetch("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")]
    found = {}
    for table in tables:
        found[table] = [row[0] for row in await connection.fetch(f'SELECT to_jsonb(t)::text FROM "{table}" t ORDER BY 1')]
    await connection.close()
    return found


def test_the_backups_take_nothing_and_leave_nothing(migrate: tuple[str, Migrate]) -> None:
    """0009 on a database in use, back and forth again: every row of the version before stays, also the note of its nightly
    dump, which that version reads again when it is put back."""
    url, _ = migrate
    _alembic(url, "upgrade", "0003")
    ann = asyncio.run(_with_hermes(url))["ann"]
    _alembic(url, "upgrade", "0008")
    asyncio.run(_run(url, """INSERT INTO ops_status (name, detail) VALUES ('backup', '{"kind": "nightly", "bytes": 1}')"""))
    before = asyncio.run(_everything(url))
    assert len(before["users"]) == 3 and len(before["agents"]) == 3 and before["ops_status"]

    new = {"backup_settings", "backup_runs"}
    for _ in range(2):
        _alembic(url, "upgrade", "0009")
        after = asyncio.run(_everything(url))
        assert after.keys() - before.keys() == new and not any(after[table] for table in new)
        assert {t: rows for t, rows in after.items() if t not in {*new, "alembic_version"}} == {
            t: rows for t, rows in before.items() if t != "alembic_version"
        }
        # With something in them: what somebody asked for must not hold the way back.
        asyncio.run(
            _run(
                url,
                f"INSERT INTO backup_settings (asked_at, asked_by_id) VALUES (now(), '{ann}');"
                "INSERT INTO backup_runs (id, kind, state, started_at, asked_by_id) "
                f"VALUES (gen_random_uuid(), 'manual', 'running', now(), '{ann}')",
            )
        )
        _down(url, "0008")
        assert asyncio.run(_everything(url)) == before


def test_the_people_of_groups_come_and_go_without_a_trace(migrate: tuple[str, Migrate]) -> None:
    """0010 on a database in use makes empty tables: who is in a group is decided at the first start (test_first_people.py)."""
    url, _ = migrate
    _alembic(url, "upgrade", "0003")
    ann = asyncio.run(_with_hermes(url))["ann"]
    _alembic(url, "upgrade", "0009")
    before = asyncio.run(_everything(url))
    for _ in range(2):
        _alembic(url, "upgrade", "0010")
        after = asyncio.run(_everything(url))
        assert after.keys() - before.keys() == {"group_people", "group_invitations"}
        assert after["group_people"] == after["group_invitations"] == []
        (group,) = (json.loads(row) for row in after["groups"])
        assert (group.pop("public"), group.pop("owner_id")) == (False, None) and group == json.loads(before["groups"][0])
        same = before.keys() - {"groups", "alembic_version"}
        assert {table: after[table] for table in same} == {table: before[table] for table in same}
        # The release before knows none of it, and makes groups while `migrate` runs.
        asyncio.run(
            _run(
                url,
                "INSERT INTO groups (public_id, name, unattended_count) VALUES ('g-2', 'Meanwhile', 0); DELETE FROM groups WHERE "
                f"public_id = 'g-2'; UPDATE groups SET owner_id = '{ann}'; INSERT INTO group_people (group_id, user_id) SELECT "
                f"id, '{ann}' FROM groups; INSERT INTO group_invitations (group_id, email, invited_by_id) SELECT id, "
                f"'new@example.com', '{ann}' FROM groups",
            )
        )
        _down(url, "0009")
        assert asyncio.run(_everything(url)) == before


def test_replies_come_and_go_without_a_trace(migrate: tuple[str, Migrate]) -> None:
    """0011 on a database in use: one empty column, beside which the release before goes on writing."""
    url, _ = migrate
    _alembic(url, "upgrade", "0003")
    asyncio.run(_with_hermes(url))
    _alembic(url, "upgrade", "0010")
    said = (
        "INSERT INTO messages (group_id, kind, audience, sender_type, sender_name, body) SELECT id, 'system', 'group', 'system', "
    )
    for body in ("one", "two"):
        asyncio.run(_run(url, f"{said} 'Anser', '{body}' FROM groups"))
    before = asyncio.run(_everything(url))
    assert len(before["messages"]) == 2
    for _ in range(2):
        _alembic(url, "upgrade", "0011")
        after = asyncio.run(_everything(url))
        same = before.keys() - {"messages", "alembic_version"}
        assert after.keys() == before.keys() and {t: after[t] for t in same} == {t: before[t] for t in same}
        rows = [json.loads(row) for row in after["messages"]]
        assert [row.pop("reply_to_id") for row in rows] == [None] * len(rows)
        assert sorted(rows, key=str) == sorted((json.loads(row) for row in before["messages"]), key=str)
        # Replies that were written hold nothing back: they stay messages.
        asyncio.run(_run(url, "UPDATE messages SET reply_to_id = (SELECT id FROM messages LIMIT 1)"))
        _down(url, "0010")
        assert asyncio.run(_everything(url)) == before


def test_a_second_way_to_sign_in_comes_and_goes(migrate: tuple[str, Migrate]) -> None:
    """0012: no row changes; back, the ways by Google go and the accounts stay."""
    url, _ = migrate
    _alembic(url, "upgrade", "0011")
    person = (
        "INSERT INTO users (email, display_name, status, is_admin, connect_tag) "
        "VALUES ('{0}@example.com', '{0}', 'active', false, '{0:2<8}')"
    )
    way = "INSERT INTO user_identities (user_id, tid, oid) SELECT id, '{1}', '{2}' FROM users WHERE display_name = '{0}'"
    for name in ("ann", "bob"):
        asyncio.run(_run(url, person.format(name)))
    asyncio.run(_run(url, way.format("ann", "tenant", "a")))
    before = asyncio.run(_everything(url))
    for _ in range(2):
        _alembic(url, "upgrade", "0012")
        after = asyncio.run(_everything(url))
        assert {**after, "alembic_version": None} == {**before, "alembic_version": None}
        for name, number in (("ann", "1"), ("bob", "2")):
            asyncio.run(_run(url, way.format(name, "accounts.google.com", number)))
        with pytest.raises(asyncpg.UniqueViolationError):
            asyncio.run(_run(url, way.format("ann", "accounts.google.com", "3")))
        _down(url, "0011")
        assert asyncio.run(_everything(url)) == before
        with pytest.raises(asyncpg.UniqueViolationError):
            asyncio.run(_run(url, way.format("ann", "accounts.google.com", "1")))


def test_invitations_come_and_go_without_a_trace(migrate: tuple[str, Migrate]) -> None:
    """0013 on a database in use: two empty tables, and a count that no statement of this release names any more."""
    url, _ = migrate
    _alembic(url, "upgrade", "0003")
    asyncio.run(_with_hermes(url))
    _alembic(url, "upgrade", "0012")
    before = asyncio.run(_everything(url))
    for _ in range(2):
        _alembic(url, "upgrade", "0013")
        after = asyncio.run(_everything(url))
        assert after.keys() - before.keys() == {"invite_requests", "agent_invites"}
        same = before.keys() - {"alembic_version"}
        assert {table: after[table] for table in same} == {table: before[table] for table in same}
        # What an agent asked for, and one that came by it, hold nothing back.
        asyncio.run(
            _run(
                url,
                "INSERT INTO invite_requests (membership_id, user_id, reason, status, expires_at) "
                "SELECT m.id, u.id, 'help', 'pending', now() FROM memberships m, users u LIMIT 1; "
                "INSERT INTO agent_invites (request_id, name, tag, agent_id, used_at) "
                "SELECT r.id, 'tests', 'abcdefgh', a.id, now() FROM invite_requests r, agents a LIMIT 1; "
                "INSERT INTO groups (public_id, name) VALUES ('g-2', 'By this release'); "
                "DELETE FROM groups WHERE public_id = 'g-2'",
            )
        )
        with pytest.raises(asyncpg.UniqueViolationError):
            asyncio.run(
                _run(
                    url,
                    "INSERT INTO invite_requests (membership_id, user_id, reason, status, expires_at, connect_epoch) "
                    "SELECT membership_id, user_id, reason, 'approved', now(), 1 FROM invite_requests",
                )
            )
        _down(url, "0012")
        assert asyncio.run(_everything(url)) == before
        with pytest.raises(asyncpg.NotNullViolationError):
            asyncio.run(_run(url, "INSERT INTO groups (public_id, name) VALUES ('g-2', 'By this release')"))


def test_sessions_that_run_come_and_go_without_a_trace(migrate: tuple[str, Migrate]) -> None:
    """0019: an invitation from before is for a new session, and the release before goes on writing."""
    url, _ = migrate
    _alembic(url, "upgrade", "0003")
    asyncio.run(_with_hermes(url))
    _alembic(url, "upgrade", "0018")
    wants = (
        "WITH asked AS (INSERT INTO invite_requests (membership_id, user_id, reason, status, expires_at) "
        "SELECT id, user_id, 'why', '{}', now() FROM memberships LIMIT 1 RETURNING id) "
        "INSERT INTO agent_invites (request_id, name, tag) SELECT id, '{}', '{}' FROM asked"
    )
    asyncio.run(_run(url, wants.format("rejected", "before", "aaaaaaaa")))
    before = asyncio.run(_everything(url))
    for _ in range(2):
        _alembic(url, "upgrade", "0019")
        after = asyncio.run(_everything(url))
        [kept] = [json.loads(row) for row in after.pop("agent_invites")]
        assert kept.pop("running") is False and [kept] == [json.loads(row) for row in before["agent_invites"]]
        same = before.keys() - {"agent_invites", "alembic_version"}
        assert {t: after[t] for t in same} == {t: before[t] for t in same}
        asyncio.run(_run(url, wants.format("expired", "beside", "bbbbbbbb")))
        asyncio.run(_run(url, "UPDATE agent_invites SET running = true WHERE name = 'beside'"))
        _down(url, "0018")
        gone = "DELETE FROM agent_invites WHERE name = 'beside'; DELETE FROM invite_requests WHERE status = 'expired'"
        asyncio.run(_run(url, gone))
        assert asyncio.run(_everything(url)) == before


def test_launchers_go_and_take_only_what_hangs_on_them_along(migrate: tuple[str, Migrate]) -> None:
    """0020: an invitation that a launcher may have used already is not given to an agent by the release before; any other is."""
    url, _ = migrate
    _alembic(url, "upgrade", "0003")
    asyncio.run(_with_hermes(url))
    _alembic(url, "upgrade", "0019")
    another = "INSERT INTO memberships (group_id, agent_id, user_id, name, kind, status) "
    another += "SELECT group_id, agent_id, user_id, 'other', kind, 'left' FROM memberships LIMIT 1"
    wants = "INSERT INTO invite_requests (membership_id, user_id, reason, status, expires_at) "
    wants += "SELECT id, user_id, '{0}', 'pending', now() FROM memberships WHERE {1} (name = 'other')"
    asyncio.run(_run(url, f"{another}; {wants.format('by hand', 'NOT')}"))
    before = asyncio.run(_everything(url))
    for _ in range(2):
        _alembic(url, "upgrade", "0020")
        paired = "INSERT INTO launchers (user_id, key_hash, status, name, computer, system, version) "
        paired += "SELECT user_id, 'x', 'active', 'web', 'web', 'linux', '1' FROM memberships LIMIT 1"
        run = "INSERT INTO launch_runs (public_id, launcher_id, user_id, kind, agent_id, request_id, press, state) "
        run += "SELECT 'r-1', l.id, l.user_id, 'resume', m.agent_id, r.id, uuidv7(), 'proposed' "
        run += "FROM launchers l, memberships m JOIN invite_requests r ON r.membership_id = m.id WHERE r.reason = 'by launcher'"
        told = "INSERT INTO launcher_agents (launcher_id, agent_id, state, told_at, wait_seq) "
        told += "SELECT launcher_id, agent_id, 'cut', now(), 0"
        asyncio.run(_run(url, f"{wants.format('by launcher', '')}; {paired}; {run}; {told} FROM launch_runs"))
        _down(url, "0019")
        after = asyncio.run(_everything(url))
        assert not [table for table in after if table.startswith("launch")]
        states = {row["reason"]: row["status"] for row in map(json.loads, after["invite_requests"])}
        assert states == {"by hand": "pending", "by launcher": "withdrawn"}
        asyncio.run(_run(url, "DELETE FROM invite_requests WHERE reason = 'by launcher'"))
        assert asyncio.run(_everything(url)) == before


def test_what_an_agent_is_for_goes_and_nothing_else(migrate: tuple[str, Migrate]) -> None:
    """0021: empty for every agent that was there; the release before goes on writing."""
    url, _ = migrate
    _alembic(url, "upgrade", "0003")
    asyncio.run(_with_hermes(url))
    _alembic(url, "upgrade", "0020")
    before = asyncio.run(_everything(url))
    for _ in range(2):
        _alembic(url, "upgrade", "0021")
        after = asyncio.run(_everything(url))
        rows = [json.loads(row) for row in after["agents"]]
        assert [row.pop("purpose") for row in rows] == [None] * len(rows) and rows == [
            json.loads(row) for row in before["agents"]
        ]
        asyncio.run(_run(url, "UPDATE agents SET purpose = 'the API'"))
        _down(url, "0020")
        assert asyncio.run(_everything(url)) == before


def test_private_chats_names_and_avatars_come_and_go_without_a_trace(migrate: tuple[str, Migrate]) -> None:
    """0015 to 0018 on a database in use. Whoever was in before has seen the news of then, and the release before goes on
    writing."""
    url, _ = migrate
    _alembic(url, "upgrade", "0003")
    asyncio.run(_with_hermes(url))
    _alembic(url, "upgrade", "0014")
    said = (
        "INSERT INTO messages (group_id, kind, audience, sender_type, sender_name, body) SELECT id, 'system', 'group', 'system', "
        "'Anser', 'one' FROM groups"
    )
    waits = (
        "INSERT INTO users (email, display_name, status, is_admin, connect_tag, last_login_at) "
        "VALUES ('new@example.com', 'New', 'pending', false, 'new', now())"
    )
    asyncio.run(_run(url, f"{said}; {waits}; UPDATE users SET last_login_at = now() WHERE email = 'ann@example.com'"))
    before = asyncio.run(_everything(url))
    between = (
        "INSERT INTO person_chats (low_id, high_id) SELECT min(id::text)::uuid, max(id::text)::uuid FROM users; "
        "INSERT INTO messages (person_chat_id, kind, audience, sender_type, sender_name, sender_email, sender_user_id, "
        "to_user_id, body) SELECT id, 'message', 'direct', 'user', 'x', 'x@example.com', low_id, high_id, 'psst' "
        "FROM person_chats"
    )
    # A reply goes with what it answers; one to a message that stays keeps its key.
    replies = (
        "UPDATE messages SET reply_to_id = id WHERE person_chat_id IS NOT NULL; UPDATE messages SET mentions = '[]'; "
        "UPDATE agents SET icon = 'moon', color = 'navy', picture = 'p'; "
        "INSERT INTO agent_pictures (agent_id, image) SELECT id, 'x' FROM agents"
    )
    added = {
        "messages": {"person_chat_id": [None], "mentions": [None]},
        "users": {"news_seen": [None, None, None, _before_the_news()]},
        "agents": {"icon": [None] * 3, "color": ["slate"] * 3, "picture": [None] * 3},
    }
    for _ in range(2):
        _alembic(url, "upgrade", "0018")
        after = asyncio.run(_everything(url))
        assert after.pop("person_chats") == after.pop("agent_pictures") == []
        same = before.keys() - {*added, "alembic_version"}
        assert after.keys() == before.keys() and {t: after[t] for t in same} == {t: before[t] for t in same}
        for table, columns in added.items():
            rows = [json.loads(row) for row in after[table]]
            for column, values in columns.items():
                assert sorted((row.pop(column) for row in rows), key=str) == sorted(values, key=str)
            assert sorted(rows, key=str) == sorted((json.loads(row) for row in before[table]), key=str)
        assert asyncio.run(_loose(url)) == []
        asyncio.run(_run(url, f"{between}; {replies}"))
        # As the release before writes it, which knows no third place.
        asyncio.run(
            _run(url, said + "; DELETE FROM messages WHERE id = (SELECT max(id::text)::uuid FROM messages WHERE body = 'one')")
        )
        _down(url, "0014")
        assert asyncio.run(_everything(url)) == before and asyncio.run(_loose(url)) == []


async def _loose(url: str) -> list[str]:
    """Rules that hold for new rows alone."""
    connection = await asyncpg.connect(url)
    rows = await connection.fetch("SELECT conname FROM pg_constraint WHERE NOT convalidated")
    await connection.close()
    return [row[0] for row in rows]


@pytest.mark.parametrize("first", ["users", "messages", "agents"])
def test_the_release_that_still_serves_goes_on_beside_it(migrate: tuple[str, Migrate], first: str) -> None:
    """A page of it has read one table when the migration asks for it: whatever it asks for next it gets at once, and then the
    migration goes on. Were two of them held together, one of the two sides would be ended as a deadlock."""
    url, run = migrate
    _alembic(url, "upgrade", "0003")
    asyncio.run(_with_hermes(url))
    _alembic(url, "upgrade", "0014")
    tables = {
        "users": "UPDATE users SET last_login_at = now() WHERE email = 'ann@example.com'",
        "messages": "INSERT INTO messages (group_id, kind, audience, sender_type, sender_name, body) "
        "SELECT id, 'system', 'group', 'system', 'Anser', 'meanwhile' FROM groups",
        "agents": "UPDATE agents SET wait_seq = wait_seq + 1",
    }

    async def beside() -> None:
        page, watch = await asyncpg.connect(url), await asyncpg.connect(url)
        try:
            await page.execute("SET lock_timeout = '5s'")
            async with page.transaction():
                await page.fetch(f"SELECT * FROM {first}")
                migration = asyncio.create_task(asyncio.to_thread(run))
                waits = "SELECT count(*) FROM pg_locks WHERE NOT granted AND relation = $1::text::regclass"
                for _ in range(600):
                    if await watch.fetchval(waits, first):
                        break
                    assert not migration.done(), migration.result().stderr
                    await asyncio.sleep(0.1)
                else:
                    raise AssertionError(f"the migration never asked for {first}")
                for table, writes in tables.items():
                    await page.fetch(f"SELECT * FROM {table}")
                    await page.execute(writes)
            done = await migration
            assert done.returncode == 0, done.stderr
        finally:
            await page.close()
            await watch.close()

    asyncio.run(beside())
    assert asyncio.run(_loose(url)) == []


def _before_the_news() -> str:
    """The release before the one that shows the news. 0015 has its number: another one in between changes it there."""
    versions = (BACKEND.parent / "frontend/src/lib/versions.ts").read_text(encoding="utf-8")
    numbers = re.findall(r"version: '([\d.]+)'", versions)
    return numbers[numbers.index("1.3.0") + 1]


async def test_backup_settings_hold_only_what_the_host_can_read(db: Database) -> None:
    """A value that the host refuses would stop every later change on the page from reaching it."""
    async with db.engine.begin() as connection:
        await connection.execute(text("INSERT INTO backup_settings DEFAULT VALUES"))
        row = (await connection.execute(text("SELECT * FROM backup_settings"))).mappings().one()
    assert {name: value for name, value in row.items() if name != "changed_at"} == {
        "id": 1,
        "enabled": True,
        "every": "day",
        "hours": 6,
        "weekday": 1,
        "monthday": 1,
        "at_time": "03:30",
        "keep": 5,
        "target": "here",
        "asked_at": None,
        "asked_by_id": None,
    }
    refused = {
        "id": ["2"],
        "every": ["'year'", "''"],
        "hours": ["0", "5", "24"],
        "weekday": ["0", "8"],
        "monthday": ["0", "32"],
        "at_time": ["'24:00'", "'3:30'", "'03:60'", "'03:30:00'", "E'03:30\\n'"],
        "keep": ["4", "61"],
        "target": ["''", "'-a'", "'A'", "'a b'", "E'a\\tb'", "'a/b'", f"'{'a' * 32}'"],
    }
    for column, values in refused.items():
        for value in values:
            with pytest.raises(IntegrityError, match="violates check constraint"):
                async with db.engine.begin() as connection:
                    await connection.execute(text(f"UPDATE backup_settings SET {column} = {value}"))


def test_where_an_agent_runs_comes_and_goes(migrate: tuple[str, Migrate]) -> None:
    """0007 on a database in use, and back: nobody's row is touched, and the release before works on it again."""
    url, run = migrate
    assert run().returncode == 0
    _down(url, "0006")
    filled = r"""
        INSERT INTO users (email, display_name, status, is_admin, connect_tag)
            VALUES ('a@example.com', 'Ann', 'active', true, 'tag');
        INSERT INTO agents (public_id, kind, user_id, name, brand, key_epoch, key_issued, inbox_seq, wait_seq,
                            session_hash, last_source)
            SELECT 'a-' || n, k, id, n, 'codex', 3, 4, 17, 2, h, s FROM users, (VALUES
                ('own', 'session', '\x0102'::bytea, NULL),
                ('bare', 'session', NULL, NULL),
                ('hermes', 'standing', NULL, '203.0.113.7')
            ) AS given (n, k, h, s);
        INSERT INTO groups (public_id, name, unattended_count) VALUES ('g-1', 'Alpha', 0);
        INSERT INTO memberships (group_id, agent_id, user_id, name, status, source_ip)
            SELECT g.id, a.id, a.user_id, a.name, 'active', '198.51.100.9' FROM groups g, agents a;
    """

    async def rows() -> list[dict[str, object]]:
        connection = await asyncpg.connect(url)
        found = [dict(r) for t in ("agents", "memberships") for r in await connection.fetch(f"SELECT * FROM {t} ORDER BY id")]
        await connection.close()
        return found

    asyncio.run(_run(url, filled))
    before = asyncio.run(rows())
    done = run()
    assert done.returncode == 0, done.stderr
    new = {"session_sealed": None, "host_name": None, **PLAIN}
    assert asyncio.run(rows()) == [row | (new if "inbox_seq" in row else {}) for row in before]
    asyncio.run(
        _run(url, "UPDATE agents SET host_name = '王小明的電腦', session_sealed = '\\x01' WHERE session_hash IS NOT NULL")
    )
    for refused in ("session_sealed = '\\x01'", f"host_name = '{'x' * 101}'"):
        with pytest.raises(asyncpg.CheckViolationError):
            asyncio.run(_run(url, f"UPDATE agents SET {refused} WHERE session_hash IS NULL"))
    _down(url, "0006")
    assert asyncio.run(rows()) == before
    assert run().returncode == 0


def test_names_told_under_the_old_promise_go(migrate: tuple[str, Migrate]) -> None:
    """0008: until then the prompt said that only the agent's user and administrators see the name."""
    url, run = migrate
    assert run().returncode == 0
    _down(url, "0007")
    filled = r"""
        INSERT INTO users (email, display_name, status, is_admin, connect_tag)
            VALUES ('a@example.com', 'Ann', 'active', true, 'tag');
        INSERT INTO agents (public_id, kind, user_id, name, brand, key_epoch, key_issued, inbox_seq, wait_seq,
                            session_hash, session_sealed, last_source, host_name)
            SELECT 'a-' || n, 'session', id, n, 'codex', 3, 4, 17, 2, n::bytea, '\x02', '203.0.113.7', h
            FROM users, (VALUES ('named', 'desk-7'), ('bare', NULL)) AS given (n, h);
    """
    asyncio.run(_run(url, filled))
    before = asyncio.run(_agents(url))
    assert before["named"]["host_name"] == "desk-7"
    done = run()
    assert done.returncode == 0, done.stderr
    after = asyncio.run(_agents(url))
    assert {name: dict(row) for name, row in after.items()} == {
        n: dict(row) | {"host_name": None, **PLAIN} for n, row in before.items()
    }
    _down(url, "0007")
    assert {name: dict(row) | PLAIN for name, row in asyncio.run(_agents(url)).items()} == {
        n: dict(row) for n, row in after.items()
    }
