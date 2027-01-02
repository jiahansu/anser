"""Section 2: what an agent is for. Its user alone writes it; whoever sees the agent reads it, and so do the agents of its groups.
Who sees no agent: tests/access/."""

from typing import Any

import pytest

from app.mcp_server import results
from app.models import Agent, Group, User
from app.services import directory
from app.services.identity import Caller
from tests.api.conftest import OpenBrowser
from tests.support import World


@pytest.fixture
async def ann(world: World) -> User:
    return await world.user("ann", signed_in=True)


@pytest.fixture
async def group(world: World, ann: User) -> Group:
    return await world.group(ann)


async def test_its_user_writes_changes_and_clears_it(browser: OpenBrowser, world: World, ann: User, group: Group) -> None:
    hers, his = await browser(ann), await browser(await world.user("bob"))
    agent = await world.agent(ann, group, name="api")
    await world.drain(agent)
    path = f"/agents/{agent.public_id}"

    async def read(one: Any = hers) -> Any:
        listed = {found["id"]: found["purpose"] for found in (await one.get("/agents"))["items"]}
        member = {found["id"]: found["purpose"] for found in (await one.get(f"/groups/{group.public_id}"))["members"]}
        found = (await one.get(path))["purpose"]
        assert listed[agent.public_id] == member[agent.public_id] == found
        return found

    assert await read() is None
    # One paragraph, without what nobody sees.
    await hers.patch(path, {"purpose": "  後端 API\n與\u200b資料庫 遷移  "})
    assert await read() == await read(his) == "後端 API 與資料庫 遷移"
    for words in ("資料庫", "API"):
        assert agent.public_id in [found["id"] for found in (await his.get("/agents", q=words))["items"]]
    await hers.patch(path, {"purpose": "x" * 200})
    wrong = await hers.refused(422, "INVALID_INPUT", "PATCH", path, {"purpose": "x" * 201})
    assert (wrong["field"], wrong["limit"]) == ("purpose", 200)
    await hers.refused(422, "SECRET_IN_MESSAGE", "PATCH", path, {"purpose": f"key {agent.key}"})
    await his.refused(403, "FORBIDDEN", "PATCH", path, {"purpose": "mine"})
    boss = await browser(await world.user("boss", admin=True))
    await boss.refused(403, "FORBIDDEN", "PATCH", path, {"purpose": "mine"})
    assert await read() == "x" * 200
    for none in ("  ", None):
        await hers.patch(path, {"purpose": none})
        assert await read() is None
    # The log says that it changed and not to what; the second time nothing did. The agent was told nothing.
    rows = [row for row in (await hers.get("/ops", agent=agent.public_id))["items"] if row["action"] == "agent_purpose_changed"]
    assert len(rows) == 3 and "xxx" not in str(rows)
    assert await world.drain(agent) == []


async def test_agents_read_it_as_far_as_there_is_room(world: World, ann: User, group: Group) -> None:
    async def told(purpose: str | None, number: int) -> Any:
        async def write(session: Any) -> None:
            for agent in agents[:number]:
                (await session.get_one(Agent, agent.id)).purpose = purpose

        await world.do(write)
        views = await world.do(directory.members, group.id)
        return results.with_members({}, views, Caller(agents[0].id, agents[0].public_id, agents[0].key))

    agents = [await world.agent(ann, group, name=f"agent-{number}") for number in range(20)]
    # Nothing at all where nobody wrote one.
    assert not [one for one in (await told(None, 20))["members"] if "purpose" in one]
    assert [one.get("purpose") for one in (await told("文件", 1))["members"]].count("文件") == 1
    short = await told("字" * 200, 12)
    assert {one["purpose"] for one in short["members"] if "purpose" in one} == {"字" * 49 + "…"}
    gone = await told("字" * 200, 20)
    assert len(gone["members"]) == 20 and results.fits(gone)
    assert gone.get("purposes_left_out") is (None if "purpose" in gone["members"][0] else True)
