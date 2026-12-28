"""What `restore` and `rollback` do to a dump before it goes live (deploy/host.sh, `unrepeat`): a counter that went back
with the dump gives out no key and no connect code a second time. With real dumps: deploy/tests/run.sh, group real."""

import asyncio
import re
from collections.abc import Awaitable, Callable
from pathlib import Path

import pytest
from sqlalchemy import func, select, update

from app.errors import Code
from app.models import Agent, KeyLink, User, WebSession
from app.services import calls, connect_codes, key_file, standing, users, web_sessions
from app.services.identity import Credentials
from tests.support import World, refused

HOST = Path(__file__).parents[3] / "deploy/host.sh"
type Load = Callable[[], Awaitable[None]]


@pytest.fixture
def dump(world: World) -> Callable[[], Awaitable[Load]]:
    """`load = await dump()`, later `await load()`: the counters and accounts of that moment, then what `host.sh` runs."""
    found = re.search(r"^unrepeat\(\) \{.*?<<'SQL'\n(.*?)^SQL$", HOST.read_text(encoding="utf-8"), re.MULTILINE | re.DOTALL)
    assert found

    async def take() -> Load:
        async with world.db.transaction() as session:
            agents = {a.id: {"key_epoch": a.key_epoch, "key_issued": a.key_issued} for a in await session.scalars(select(Agent))}
            people = {
                u.id: {"status": u.status, "connect_epoch": u.connect_epoch, "connect_from": u.connect_from}
                for u in await session.scalars(select(User))
            }

        async def load() -> None:
            async with world.db.transaction() as session:
                for model, rows in ((Agent, agents), (User, people)):
                    for key, values in rows.items():
                        await session.execute(update(model).where(model.id == key).values(**values))
            async with world.db.engine.begin() as connection:
                await connection.exec_driver_sql(found[1])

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
