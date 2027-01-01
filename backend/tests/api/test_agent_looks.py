"""Section 2: what people see an agent by, from its user's choice to every place where the agent stands. Who sees no agent sees no
picture either: tests/access/."""

import hashlib
import json
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AgentPicture, Group, User
from app.services import members, messages, questions
from app.services.identity import Credentials
from app.settings import Settings
from tests.api.conftest import OpenBrowser
from tests.api.support import Browser
from tests.pictures import opened, plain
from tests.support import World


def looks(value: Any, aid: str) -> list[Any]:
    """Every place in an answer where this agent stands."""
    if isinstance(value, list):
        return [found for one in value for found in looks(one, aid)]
    if not isinstance(value, dict):
        return []
    here = [value["look"]] if value.get("id") == aid and "brand" in value else []
    return here + [found for one in value.values() for found in looks(one, aid)]


async def worn(browser: Browser, aid: str, *paths: str) -> Any:
    """The same one wherever it stands."""
    found = []
    for path in paths or (f"/agents/{aid}",):
        path, _, words = path.partition("?q=")
        here = looks(await browser.get(path, **({"q": words} if words else {})), aid)
        assert here, path
        found += here
    assert all(look == found[0] for look in found), found
    return found[0]


async def kept(world: World) -> int:
    async def count(session: AsyncSession) -> int:
        return await session.scalar(select(func.count()).select_from(AgentPicture)) or 0

    return await world.do(count)


@pytest.fixture
async def ann(world: World) -> User:
    return await world.user("ann", signed_in=True)


@pytest.fixture
async def group(world: World, ann: User) -> Group:
    return await world.group(ann)


async def test_an_icon_a_picture_and_the_mark_of_its_cli(browser: OpenBrowser, world: World, ann: User, group: Group) -> None:
    hers = await browser(ann)
    agent = await world.agent(ann, group)
    await world.drain(agent)
    path = f"/agents/{agent.public_id}"
    assert await worn(hers, agent.public_id) is None
    # A tile alone shows nothing yet.
    await hers.patch(path, {"color": "navy"})
    assert await worn(hers, agent.public_id) is None
    await hers.patch(path, {"icon": "rocket"})
    assert await worn(hers, agent.public_id) == {"icon": "rocket", "color": "navy", "picture": None}

    await hers.put(f"{path}/picture", plain("red"))
    look = await worn(hers, agent.public_id)
    address = look["picture"]
    image = (await hers.call("GET", address.removeprefix("/api"))).content
    assert look == {"icon": None, "color": None, "picture": address}
    assert address == f"/api{path}/pictures/{hashlib.sha256(image).hexdigest()[:32]}" and opened(image).size == (256, 256)
    await hers.put(f"{path}/picture", plain("blue"))
    assert await worn(hers, agent.public_id) != look and await kept(world) == 1
    await hers.refused(404, "NOT_FOUND", "GET", address.removeprefix("/api"))

    await hers.patch(path, {"icon": None})
    assert await worn(hers, agent.public_id) is None and await kept(world) == 0
    # The second time nothing changes, and nothing is written down.
    await hers.patch(path, {"icon": None})
    log = [
        row["action"] for row in (await hers.get("/ops", agent=agent.public_id))["items"] if row["action"].startswith("agent_")
    ]
    assert log == ["agent_icon_changed", *["agent_picture_set"] * 2, *["agent_icon_changed"] * 2]
    for wrong in ({"icon": "robot"}, {"color": "pink"}, {"color": None}, {"icon": "rocket", "color": ""}):
        await hers.refused(422, "INVALID_INPUT", "PATCH", path, wrong)
    await hers.refused(422, "INVALID_PICTURE", "PUT", f"{path}/picture", b"no picture")
    # It was told nothing.
    assert await world.drain(agent) == []


async def test_wherever_the_agent_stands(browser: OpenBrowser, world: World, ann: User, group: Group) -> None:
    """Also beside what it wrote before."""
    bob = await world.user("bob", signed_in=True)
    agent, other = await world.agent(ann, group), await world.agent(bob, group, name="other")
    gid = group.public_id
    await world.send(agent, group, "done", to=other.public_id)
    await world.send(other, group, "fine", to=agent.public_id)
    said = await world.do(messages.send_by_user, bob.id, gid, "and now?", to_agent=agent.public_id)
    await world.do(messages.send_by_user, bob.id, gid, "see there", reply_to=said.id)
    asked = await world.do(questions.ask, agent.id, "Which?", group_ref=gid, options=["A", "B"])
    hers, his = await browser(ann), await browser(bob)
    await hers.patch(f"/groups/{gid}", {"lead_agent_id": agent.public_id})
    await hers.put(f"/agents/{agent.public_id}/picture", plain())
    places = (f"/agents/{agent.public_id}", "/agents", "/groups", f"/groups/{gid}", f"/groups/{gid}/messages", "/chats", "/ops")
    look = await worn(his, agent.public_id, *places, "/search?q=done")
    assert look and look == await worn(hers, agent.public_id, *places, "/questions", f"/questions/{asked.public_id}", "/todo")
    assert (await his.call("GET", look["picture"].removeprefix("/api"))).status_code == 200


async def test_its_own_user_alone(browser: OpenBrowser, world: World, ann: User, group: Group) -> None:
    boss, chief = await world.user("boss", admin=True), await world.user("chief", admin=True)
    agent, robot = await world.agent(ann, group), await world.standing(boss, group, name="Robot")
    await world.publish(ann, agent)
    hers, his, other = await browser(ann), await browser(boss), await browser(chief)
    for page, one in ((his, agent), (other, robot), (hers, robot)):
        for method, path, body in (("PATCH", "", {"icon": "code"}), ("PUT", "/picture", plain())):
            await page.refused(403, "FORBIDDEN", method, f"/agents/{one.public_id}{path}", body)
    await his.put(f"/agents/{robot.public_id}/picture", plain())
    # Administrators manage it, in whatever group it is.
    await world.do(members.kick, boss.id, group.public_id, robot.public_id)
    await his.patch(f"/agents/{robot.public_id}", {"public": False})
    look = await worn(other, robot.public_id, "/standing-agents")
    assert look and (await other.call("GET", look["picture"].removeprefix("/api"))).status_code == 200
    await hers.refused(404, "NOT_FOUND", "GET", look["picture"].removeprefix("/api"))


async def test_whoever_sees_it_no_more_gets_the_mark_of_its_cli(browser: OpenBrowser, world: World, ann: User) -> None:
    bob = await world.user("bob", signed_in=True)
    private = await world.group(ann, "Mine", private=True)
    agent = await world.agent(ann, private)
    await world.publish(ann, agent)
    hers, his = await browser(ann), await browser(bob)
    await hers.put(f"/agents/{agent.public_id}/picture", plain())
    await his.post(f"/agents/{agent.public_id}/direct", {"text": "hello"})
    look = await worn(his, agent.public_id, "/chats", f"/agents/{agent.public_id}/direct")
    assert look
    await hers.patch(f"/agents/{agent.public_id}", {"public": False})
    assert await worn(his, agent.public_id, "/chats", f"/agents/{agent.public_id}/direct") is None
    await his.refused(404, "NOT_FOUND", "GET", look["picture"].removeprefix("/api"))
    assert look["picture"].rpartition("/")[2] not in json.dumps([await his.get("/ops"), await his.get("/chats")])


async def test_it_stays_through_a_removal(browser: OpenBrowser, world: World, ann: User, group: Group) -> None:
    here = Credentials(session_id="session-1", brand="codex")
    agent = await world.agent(ann, group, session_id=here.session_id, brand=here.brand)
    hers = await browser(ann)
    await hers.put(f"/agents/{agent.public_id}/picture", plain())
    look = await worn(hers, agent.public_id)
    await world.do(members.remove_agent, ann.id, agent.public_id)
    await hers.refused(409, "AGENT_REMOVED", "PATCH", f"/agents/{agent.public_id}", {"icon": None})
    await hers.refused(409, "AGENT_REMOVED", "PUT", f"/agents/{agent.public_id}/picture", plain())
    asked = await world.request(ann, group, "bot", here)
    await world.approve(ann.id, await world.join_id(asked))
    assert look and await worn(hers, agent.public_id) == look


async def test_one_limit_for_groups_and_agents(
    browser: OpenBrowser, world: World, ann: User, group: Group, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "pictures_per_hour", 2)
    agent = await world.agent(ann, group)
    hers = await browser(ann)
    await hers.put(f"/groups/{group.public_id}/picture", plain())
    await hers.put(f"/agents/{agent.public_id}/picture", plain())
    error = await hers.refused(429, "RATE_LIMITED", "PUT", f"/agents/{agent.public_id}/picture", plain("blue"))
    assert error["retry_after"] > 3500
    # An icon is none.
    await hers.patch(f"/agents/{agent.public_id}", {"icon": "code"})
