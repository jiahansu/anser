"""An agent brings in new ones, on the web API: the card, the one press, who came, and where the invitation is not."""

import re

from app.models import Group
from app.services import invites, messages
from app.services.identity import Credentials
from tests.api.conftest import OpenBrowser
from tests.support import FakeClock, TestAgent, World, page_event

CODE = re.compile(r"ic_[2-9a-hjkmnp-z]{20}")
WHY = "The tests take an hour, the texts another."


async def asked(world: World, agent: TestAgent, group: Group, *names: str) -> str:
    view = await world.do(invites.ask, agent.id, group.public_id, list(names or ("tests", "docs")), WHY)
    return str(view.request.id)


async def codes_of(world: World, agent: TestAgent) -> list[str]:
    return [
        code
        for item in await world.drain(agent)
        for one in item.fields.get("new_agents", ())
        for code in CODE.findall(one["paste"])
    ]


async def test_the_card_from_the_request_to_the_last_one(browser: OpenBrowser, world: World) -> None:
    user = await world.user()
    ann, bob = await browser(user), await browser(await world.user("bob"))
    group = await world.group(user)
    dev = await world.agent(user, group, name="dev")
    request = await asked(world, dev, group)
    [card] = (await ann.get("/todo"))["invites"]
    ref = {"id": dev.public_id, "name": "dev", "brand": "claude-code", "look": None}
    assert {name: card[name] for name in ("id", "agent", "host_name", "group", "reason", "invited", "status")} == {
        "id": request,
        "agent": ref,
        "host_name": None,
        "group": {"id": group.public_id, "name": "Alpha"},
        "reason": WHY,
        "invited": [
            {"id": one["id"], "name": one["name"], "running": False, "agent_id": None, "run": None} for one in card["invited"]
        ],
        "status": "pending",
    }
    assert [one["name"] for one in card["invited"]] == ["tests", "docs"]
    assert (await ann.get("/chats"))["todo_count"] == 1
    # Of a public group, too: the card is its user's alone.
    assert (await bob.get("/todo"))["invites"] == []
    await bob.refused(404, "JOIN_NOT_FOUND", "POST", f"/invites/{request}/approve")

    assert (await ann.call("POST", f"/invites/{request}/approve")).status_code == 204
    closed = await ann.refused(409, "JOIN_CLOSED", "POST", f"/invites/{request}/approve")
    assert closed["status"] == "approved"
    codes = await codes_of(world, dev)
    assert (await ann.get("/chats"))["todo_count"] == 0
    joined = [
        await world.do(invites.join, Credentials(brand="codex"), email=user.email, code=code, group_ref=group.public_id)
        for code in codes[:1]
    ]
    new = joined[0].caller.public_id
    [card] = (await ann.get("/todo"))["invites"]
    assert (card["status"], [(one["name"], one["agent_id"]) for one in card["invited"]]) == (
        "approved",
        [("tests", new), ("docs", None)],
    )
    assert (await ann.get(f"/agents/{new}"))["invited_by"] == ref == (await bob.get(f"/agents/{new}"))["invited_by"]
    assert (await ann.get(f"/agents/{dev.public_id}"))["invited_by"] is None

    assert (await ann.call("POST", f"/invites/{request}/withdraw")).status_code == 204
    assert (await ann.get("/todo"))["invites"] == []
    assert (await ann.get(f"/invites/{request}"))["status"] == "withdrawn"
    # What stays: a line in the group, two in the private chat, the log.
    said = [m["event"] for m in (await ann.get(f"/groups/{group.public_id}/messages"))["items"] if m["kind"] == "system"]
    assert said[0] == page_event("joined", group="Alpha", agent="tests", by="Ann", inviter="dev")
    chat = (await ann.get(f"/agents/{dev.public_id}/direct"))["items"]
    assert sorted((m["event"]["type"], m["event"]["names"], m["event"]["group"]) for m in chat) == [
        ("invites_approved", "tests, docs", "Alpha"),
        ("invites_ended", "docs", "Alpha"),
    ]
    log = [(row["action"], row["actor"]["name"], row["detail"]) for row in (await ann.get("/ops"))["items"]][:4]
    assert log == [
        ("invites_withdrawn", "Ann", {"name": "dev", "names": "docs"}),
        ("member_invited", "dev", {"name": "tests"}),
        ("invites_approved", "Ann", {"name": "dev", "names": "tests, docs"}),
        ("invites_requested", "dev", {"name": "dev", "names": "tests, docs"}),
    ]


async def test_the_line_of_a_session_that_runs(browser: OpenBrowser, world: World) -> None:
    """For the copy button of the one card, and for nobody but who agreed."""
    user = await world.user()
    ann, bob = await browser(user), await browser(await world.user("bob", admin=True))
    group = await world.group(user)
    dev = await world.agent(user, group, name="dev")
    view = await world.do(invites.ask, dev.id, group.public_id, ["tests"], WHY, running=["ledger"])
    request = str(view.request.id)
    runs, opens = (one["id"] for one in (await ann.get(f"/invites/{request}"))["invited"])
    await ann.refused(404, "JOIN_NOT_FOUND", "GET", f"/invites/{request}/lines/{runs}")
    await ann.post(f"/invites/{request}/approve")
    got = await ann.call("GET", f"/invites/{request}/lines/{runs}")
    [code] = CODE.findall(got.json()["line"])
    assert code in await codes_of(world, dev) and got.headers["cache-control"] == "no-store"
    await ann.refused(404, "JOIN_NOT_FOUND", "GET", f"/invites/{request}/lines/{opens}")
    await bob.refused(404, "JOIN_NOT_FOUND", "GET", f"/invites/{request}/lines/{runs}")
    for path in ("/todo", f"/invites/{request}", f"/agents/{dev.public_id}/direct", "/ops"):
        assert not CODE.search(str(await ann.get(path))), path
    await world.do(invites.join, Credentials(brand="codex"), email=user.email, code=code, group_ref=group.public_id)
    await ann.refused(404, "JOIN_NOT_FOUND", "GET", f"/invites/{request}/lines/{runs}")


async def test_no_page_shows_an_invitation(browser: OpenBrowser, world: World) -> None:
    """Whoever has one is in the group: none stands where it could be photographed or read aloud."""
    user = await world.user()
    ann = await browser(user)
    group = await world.group(user)
    dev = await world.agent(user, group, name="dev")
    request = await asked(world, dev, group)
    await ann.post(f"/invites/{request}/approve")
    codes = await codes_of(world, dev)
    assert len(codes) == 2
    shown = [
        await ann.get(path)
        for path in (
            *("/todo", "/chats", "/ops", "/questions", f"/invites/{request}", f"/agents/{dev.public_id}"),
            *(f"/agents/{dev.public_id}/direct", f"/agents/{dev.public_id}/messages", f"/groups/{group.public_id}/messages"),
        )
    ]
    shown += [await ann.get("/search", q=word) for word in ("ic_", codes[0], "tests")]
    assert "tests" in str(shown) and not CODE.search(str(shown)) and codes[0][-12:] not in str(shown)
    # Nor can anybody pass one on.
    await ann.refused(422, "SECRET_IN_MESSAGE", "POST", f"/groups/{group.public_id}/messages", {"text": f"use {codes[0]}"})


async def test_how_one_ended_is_read_from_the_page_that_showed_it(
    browser: OpenBrowser, world: World, fake_clock: FakeClock
) -> None:
    user = await world.user()
    ann = await browser(user)
    group = await world.group(user)
    dev = await world.agent(user, group, name="dev")
    late, refused = await asked(world, dev, group), ""
    fake_clock.advance(minutes=31)
    assert (await ann.get("/todo"))["invites"] == []
    assert (await ann.get(f"/invites/{late}"))["status"] == "expired"
    refused = await asked(world, dev, group)
    await ann.post(f"/invites/{refused}/reject")
    assert (await ann.get(f"/invites/{refused}"))["status"] == "rejected"
    await world.do(messages.send_directly, user.id, dev.public_id, "Not now.")
    assert [item.text for item in await world.drain(dev)][-1] == "Not now."
