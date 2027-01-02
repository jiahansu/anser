"""What `restore` and `rollback` do to a dump before it goes live (deploy/host.sh, `unrepeat`): a counter that went back
with the dump gives out no key and no connect code a second time, and a group that was public that day is shut. With real dumps:
deploy/tests/run.sh, groups real and private."""

import asyncio
import re
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import asyncpg
import pytest
from sqlalchemy import func, select, update

from app.errors import Code
from app.models import Agent, Group, KeyLink, OpsStatus, User, UserPicture, WebSession
from app.services import (
    calls,
    connect_codes,
    groups,
    invites,
    key_file,
    members,
    oplog,
    standing,
    user_pictures,
    users,
    web_sessions,
)
from app.services.identity import Credentials
from tests.support import World, refused

HOST = Path(__file__).parents[3] / "deploy/host.sh"
type Load = Callable[[], Awaitable[str | None]]


def block() -> tuple[str, str]:
    """What `host.sh` and the RESTORE.txt of a backup have psql run, without a word for psql alone: what it does, and what it then
    tells whoever runs it."""
    found = re.search(r"^unrepeat_sql\(\) \{.*?<<'SQL'\n(.*?)^SQL$", HOST.read_text(encoding="utf-8"), re.MULTILINE | re.DOTALL)
    assert found
    does, _, says = found[1].partition("END $$;\n")
    assert says and "\\" not in found[1] and "\n)\n" not in found[1]
    return does + "END $$;", says


@pytest.fixture
def dump(world: World) -> Callable[[], Awaitable[Load]]:
    """`load = await dump()`, later `await load()`: the counters, accounts and public groups of that moment, then what `host.sh`
    runs. Gives what that says."""
    does, says = block()

    async def take() -> Load:
        async with world.db.transaction() as session:
            agents = {a.id: {"key_epoch": a.key_epoch, "key_issued": a.key_issued} for a in await session.scalars(select(Agent))}
            people = {
                u.id: {"status": u.status, "connect_epoch": u.connect_epoch, "connect_from": u.connect_from}
                for u in await session.scalars(select(User))
            }
            places = {g.id: {"public": g.public} for g in await session.scalars(select(Group))}

        async def load() -> str | None:
            async with world.db.transaction() as session:
                for model, rows in ((Agent, agents), (User, people), (Group, places)):
                    for key, values in rows.items():
                        await session.execute(update(model).where(model.id == key).values(**values))
            async with world.db.engine.begin() as connection:
                await connection.exec_driver_sql(does)
                return (await connection.exec_driver_sql(says)).scalar()

        return load

    return take


async def test_a_replaced_key_does_not_come_back(world: World, dump: Callable[[], Awaitable[Load]]) -> None:
    ann = await world.user(admin=True)
    helper = await world.standing(ann)
    load = await dump()
    # Replaced twice, the second time because the new one leaked.
    given = [(await world.do(standing.rotate_key, ann.id, helper.public_id))[1] for _ in range(2)]

    await load()
    await world.begin(helper)
    now = (await world.do(standing.rotate_key, ann.id, helper.public_id))[1]
    assert now not in given
    for dead in (helper.key, *given):
        async with refused(Code.INVALID_KEY):
            await world.do(calls.begin, Credentials(header_key=dead, brand="hermes"), None)
    await world.do(calls.begin, Credentials(header_key=now, brand="hermes"), None)

    # The same dump once more, a second later: what was given out since the first time stays dead too.
    await asyncio.sleep(1.1)
    await load()
    assert (await world.do(standing.rotate_key, ann.id, helper.public_id))[1] not in (*given, now)


async def test_a_replaced_connect_code_does_not_come_back(world: World, dump: Callable[[], Awaitable[Load]]) -> None:
    ann = await world.user()
    load = await dump()
    codes = [await world.connect_code(ann)]
    for _ in range(2):
        await world.do(connect_codes.replace, ann.id)
        codes.append(await world.connect_code(ann))

    await load()
    codes.append(await world.connect_code(ann))
    await world.do(connect_codes.replace, ann.id)
    codes.append(await world.connect_code(ann))
    assert len(set(codes)) == 5
    account = await world.reload(ann)
    assert [connect_codes.wish(account, code) for code in codes] == [None, None, None, None, False]


async def test_a_removed_agent_asks_again_to_come_back(world: World, dump: Callable[[], Awaitable[Load]]) -> None:
    """The dump was made while it waited: its approval would make a key valid that nobody was given."""
    ann = await world.user()
    group = await world.group(ann)
    here = Credentials(session_id="session-1", brand="codex")
    agent = await world.agent(ann, group, session_id="session-1", brand="codex")
    await world.do(members.remove_agent, ann.id, agent.public_id)
    waiting = await world.join_id(await world.request(ann, group, "bot", here))
    other = await world.join_id(await world.request(ann, group, "other", Credentials()))
    await (await dump())()
    async with refused(Code.JOIN_CLOSED):
        await world.approve(ann.id, waiting)
    await world.approve(ann.id, other)
    asked = await world.request(ann, group, "bot", here)
    await world.approve(ann.id, await world.join_id(asked))
    assert asked.caller.agent_id == agent.id
    await world.do(calls.begin, Credentials(agent_key=asked.caller.agent_key, session_id="session-1", brand="codex"), None)


async def test_an_invitation_does_not_come_back(world: World, dump: Callable[[], Awaitable[Load]]) -> None:
    """Used, or taken back, after the dump was made: the dump knows nothing of that."""
    ann = await world.user()
    group = await world.group(ann)
    agent = await world.agent(ann, group)
    view = await world.do(invites.ask, agent.id, group.public_id, ["tests"], "to test")
    await world.do(invites.approve, ann.id, view.request.id)
    [told] = await world.drain(agent)
    [code] = re.findall(r"ic_\w{20}", told.fields["new_agents"][0]["paste"])
    load = await dump()
    await world.do(invites.withdraw, ann.id, view.request.id)
    await load()
    async with refused(Code.INVALID_CONNECT_CODE):
        await world.do(invites.join, Credentials(), email=ann.email, code=code, group_ref=group.public_id)


async def test_a_picture_of_a_person_does_not_come_back(world: World, dump: Callable[[], Awaitable[Load]]) -> None:
    """Hidden after the dump was made, maybe: the dump knows nothing of that. So no sign-in brings one by itself, for nobody."""
    ann, bob = await world.user(), await world.user("bob")
    asked = await world.do(user_pictures.ask, ann.id)
    assert await world.do(user_pictures.keep, ann.id, "microsoft", b"x", asked)
    await (await dump())()
    for account in (await world.reload(ann), await world.reload(bob)):
        assert (account.picture, account.picture_from) == (None, None) and account.picture_asked_at
        assert not user_pictures.never_asked(account)
    async with world.db.transaction() as session:
        assert await session.scalar(select(func.count()).select_from(UserPicture)) == 0


async def test_browsers_sign_in_again_and_agents_go_on(world: World, dump: Callable[[], Awaitable[Load]]) -> None:
    boss, ann = await world.user("boss", admin=True), await world.user()
    agent = await world.agent(ann, await world.group(ann), brand="codex", session_id="session-1")
    load = await dump()
    # As in the dump: a browser that is signed in, and a link that fetches a key.
    browser = await world.do(web_sessions.create, ann.id)
    caller = await world.do(calls.begin, agent.creds, None)
    assert await world.do(key_file.offer, caller)
    await world.do(users.decide, boss.id, ann.id, "disable")

    await load()
    assert await world.do(web_sessions.find_user, browser) is None
    async with world.db.transaction() as session:
        for table in (WebSession, KeyLink):
            assert await session.scalar(select(func.count()).select_from(table)) == 0
    # The account is active again, which is why `host.sh` lists what to do again; its agent's key works, and an agent that
    # lost its key still comes back through its user.
    await world.begin(agent)
    assert (await world.ask_again(ann, Credentials(session_id="session-1", brand="codex"))).caller.limited


def note(*ids: str) -> str:
    return (
        f"NOTE: public on the day of this dump, private now: {', '.join(sorted(ids))}. Their owners can make them public again. "
        "Public agents of people who are not in them are out; the owner can bring them in again."
    )


async def shut(world: World) -> dict[str, Any] | None:
    async with world.db.transaction() as session:
        assert not list(await session.scalars(select(Group.id).where(Group.public)))
        row = await session.get(OpsStatus, "groups_shut")
        return row and row.detail


async def test_a_group_that_was_public_that_day_is_shut(world: World, dump: Callable[[], Awaitable[Load]]) -> None:
    """In doubt private. Its people and agents are the first start's work: the row names the groups for it."""
    ann = await world.user()
    one, two = [await world.group(ann, name) for name in ("one", "two")]
    await world.group(ann, "private", private=True)
    load = await dump()
    await world.make_private(ann, one)

    ids = sorted([one.public_id, two.public_id])
    said = note(*ids)
    assert await load() == said
    assert await shut(world) == {"groups": ids}
    # Again before any start, and a dump that holds the row of an earlier restore: each id once, none lost.
    assert await load() == said and await shut(world) == {"groups": ids}
    async with world.db.transaction() as session:
        (await session.get_one(OpsStatus, "groups_shut")).detail = {"groups": ["g-earlier", one.public_id]}
    await load()
    assert await shut(world) == {"groups": sorted(["g-earlier", *ids])}


async def test_a_deleted_group_is_shut_too_and_nobody_is_told_to_open_it(
    world: World, dump: Callable[[], Awaitable[Load]]
) -> None:
    """The next start gives it back who may read its record. Nobody can make it public again."""
    ann = await world.user()
    gone, open_one = [await world.group(ann, name) for name in ("gone", "open")]
    await world.do(groups.delete, oplog.by_user(ann.id), gone.public_id)
    assert await (await dump())() == note(open_one.public_id)
    assert await shut(world) == {"groups": sorted([gone.public_id, open_one.public_id])}

    await world.do(groups.delete, oplog.by_user(ann.id), open_one.public_id)
    assert await (await dump())() is None


async def test_the_row_is_there_without_a_public_group(world: World, dump: Callable[[], Awaitable[Load]]) -> None:
    """The next start takes the time of the restore from it."""
    await world.group(await world.user(), private=True)
    load = await dump()
    assert await load() is None and await shut(world) == {"groups": []}
    async with world.db.transaction() as session:
        row = await session.get_one(OpsStatus, "groups_shut")
        before, row.detail = row.at, {"groups": ["g-earlier"]}
    assert await load() is None and await shut(world) == {"groups": ["g-earlier"]}
    async with world.db.transaction() as session:
        assert (await session.get_one(OpsStatus, "groups_shut")).at > before


@pytest.mark.parametrize("before", ["ALTER TABLE groups DROP COLUMN public", "SET LOCAL search_path TO pg_temp"])
async def test_a_dump_from_before_private_groups_or_of_something_else(database_url: str, before: str) -> None:
    """The first has no such column, the second none of our tables: loaded as they are."""
    connection = await asyncpg.connect(database_url)
    try:
        change = connection.transaction()
        await change.start()
        # What the test before this one left there.
        await connection.execute("DELETE FROM ops_status")
        await connection.execute(before)
        await connection.execute(block()[0])
        assert await connection.fetch(block()[1]) == []
        assert await connection.fetch("SELECT 1 FROM public.ops_status WHERE name = 'groups_shut'") == []
        await change.rollback()
    finally:
        await connection.close()


async def test_a_launcher_that_was_revoked_is_to_be_revoked_again(world: World) -> None:
    """The list of what loading a dump undoes (`undone`): not one that ended its key itself."""
    ann = await world.user()
    async with world.db.transaction() as session:
        for name, why in (("site.local", {}), ("old.local", {"reason": "uninstalled"})):
            oplog.record(session, oplog.by_user(ann.id), oplog.Action.LAUNCHER_REVOKED, user_id=ann.id, name=name, **why)
    found = re.search(
        r"^  (SELECT to_char\(o\.created_at.*?ORDER BY o\.id);$", HOST.read_text(encoding="utf-8"), re.MULTILINE | re.DOTALL
    )
    assert found
    async with world.db.engine.begin() as connection:
        listed = await connection.exec_driver_sql(found[1].replace(":'since'", "'2000-01-01'"))
        assert [line.split("  ")[-1] for line in listed.scalars()] == [f"launcher revoked: site.local (by {ann.email})"]
