"""`mentions` of a message: an id of somebody who is hidden answers like one of nobody, and who is named gains nothing by it."""

from typing import Any
from uuid import uuid4

import pytest

from tests.access.scene import NO_AGENT, Scene, marked
from tests.access.test_routes import WHO
from tests.api.conftest import OpenBrowser


async def test_who_is_hidden_is_nobody(scene: Scene, browser: OpenBrowser) -> None:
    secret = await scene.secret()
    never = await scene.world.user("never")
    page = await browser(scene.bob)
    path = f"/groups/{scene.open.public_id}/messages"
    answers = []
    for one in (secret.chief.public_id, NO_AGENT, str(uuid4()), str(never.id), "nobody"):
        text = f"@{secret.chief.name} @Never look"
        sent = await page.post(path, {"text": text, "mentions": [one]})
        answers.append({name: value for name, value in sent.items() if name not in ("id", "created_at")})
    assert answers[0]["mentions"] == [] and all(answer == answers[0] for answer in answers)


async def test_who_is_outside_cannot_be_named_in_a_private_group(scene: Scene, browser: OpenBrowser) -> None:
    secret = await scene.secret()
    gid = secret.group.public_id
    hers = await browser(scene.ann)
    outside = (scene.bob, scene.dan, scene.boss)
    text = " ".join(f"@{user.display_name}" for user in (*outside, scene.cat)) + f" @{scene.bobs.name}"
    sent = await hers.post(
        f"/groups/{gid}/messages",
        {"text": text, "mentions": [*(str(user.id) for user in (*outside, scene.cat)), scene.bobs.public_id]},
    )
    assert [one["id"] for one in sent["mentions"]] == [str(scene.cat.id)]
    for user in outside:
        his = await browser(user)
        chats = await his.get("/chats")
        assert gid not in [group["id"] for group in chats["groups"]]
        assert all(group["mentioned"] is None for group in chats["groups"])
        await his.refused(404, "GROUP_NOT_FOUND", "GET", f"/groups/{gid}/messages")


async def names(scene: Scene, browser: OpenBrowser, who: Any) -> dict[str, Any]:
    """Of every private chat that this person can have with somebody of the group."""
    page = await browser(who)
    chats = [f"/people/{one.id}" for one in (scene.ann, scene.cat, scene.dan, scene.eve) if one.id != who.id]
    chats += [f"/agents/{one.public_id}" for one in (scene.served, scene.robot)]
    return {chat: await page.get(f"{chat}/direct/names") for chat in chats}


@pytest.mark.parametrize("who", WHO)
async def test_in_private_nobody_outside_sees_who_is_in_it(scene: Scene, browser: OpenBrowser, who: str) -> None:
    before = await names(scene, browser, scene.outsiders[who])
    secret = await scene.secret()
    after = await names(scene, browser, scene.outsiders[who])
    assert after == before and not marked(after)
    page = await browser(scene.outsiders[who])
    answers = []
    for one in (secret.chief.public_id, secret.group.public_id, NO_AGENT, str(uuid4()), "nobody"):
        body = {"text": f"@{secret.chief.name} @{secret.group.name} look", "mentions": [one]}
        for chat in (f"/people/{scene.ann.id}", f"/agents/{scene.served.public_id}"):
            answers.append((await page.post(f"{chat}/direct", body))["mentions"])
    assert answers == [[]] * 10


async def test_who_is_in_it_sees_them_in_private(scene: Scene, browser: OpenBrowser) -> None:
    """Else the test above would pass with lists that never change."""
    before = await names(scene, browser, scene.cat)
    secret = await scene.secret()
    after = await names(scene, browser, scene.cat)
    assert {chat for chat in after if after[chat] != before[chat]} == {
        f"/people/{scene.ann.id}",
        *(f"/agents/{one.public_id}" for one in (scene.served, scene.robot)),
    }
    assert secret.chief.public_id in [one["id"] for one in after[f"/people/{scene.ann.id}"]["agents"]]
    assert secret.group.public_id in [one["id"] for one in after[f"/people/{scene.ann.id}"]["groups"]]
