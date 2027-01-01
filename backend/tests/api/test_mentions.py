"""`@name` as the page sends and gets it (doc/architecture.md, sections 4 and 8): ids go, the names of then come back, and only
who sees the group is told."""

from app.models import Group, User
from tests.api.conftest import OpenBrowser
from tests.support import World


async def test_what_the_page_gets_until_it_is_read(browser: OpenBrowser, world: World) -> None:
    ann, bob, cat = [await world.user(name, signed_in=True) for name in ("ann", "bob", "cat")]
    group: Group = await world.group(ann, "Alpha", bob, private=True)
    agent = await world.agent(ann, group, name="*bot*")
    hers, his, outside = await browser(ann), await browser(bob), await browser(cat)
    path = f"/groups/{group.public_id}"

    async def mentioned(of: User) -> object:
        page = {ann.id: hers, bob.id: his}[of.id]
        [shown] = (await page.get("/chats"))["groups"]
        assert shown["mentioned"] == (await page.get(path))["mentioned"]
        return shown["mentioned"] and shown["mentioned"]["text"]

    text = "@*bot* and @Bob, look"
    sent = await hers.post(f"{path}/messages", {"text": text, "mentions": [agent.public_id, str(bob.id), str(cat.id)]})
    assert sent["text"] == text and sent["mentions"] == [
        {"type": "agent", "id": agent.public_id, "name": "*bot*"},
        {"type": "user", "id": str(bob.id), "name": "Bob"},
    ]
    assert (await his.get(f"{path}/messages"))["items"][0]["mentions"] == sent["mentions"]
    assert (await mentioned(bob), await mentioned(ann)) == (text, None)
    await his.post(f"{path}/read", {"message_id": sent["id"]})
    assert await mentioned(bob) is None

    plain = await hers.post(f"{path}/messages", {"text": "@Bob typed by hand"})
    assert plain["mentions"] == [] and await mentioned(bob) is None
    files = [await world.hold(ann)]
    # Above a reply, too: what stands in a name is no Markdown there either.
    answer = await his.post(f"{path}/messages", {"text": "Yes.", "reply_to": sent["id"]})
    assert answer["reply_to"]["mentions"] == sent["mentions"] and answer["mentions"] == []

    [with_file] = (await hers.post(f"{path}/files", {"file_ids": files, "text": "@Bob this", "mentions": [str(bob.id)]}))["items"]
    assert [one["name"] for one in with_file["mentions"]] == ["Bob"] and await mentioned(bob) == "@Bob this"
    # Named or not: who is not in the group gets nothing of it.
    assert (await outside.get("/chats"))["groups"] == []
    await hers.refused(422, "INVALID_INPUT", "POST", f"{path}/messages", {"text": "@Bob", "mentions": [str(bob.id)] * 21})
