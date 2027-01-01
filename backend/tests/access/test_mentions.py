"""`mentions` of a message: an id of somebody who is hidden answers like one of nobody, and who is named gains nothing by it."""

from uuid import uuid4

from tests.access.scene import NO_AGENT, Scene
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
