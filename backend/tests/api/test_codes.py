"""Section 3, point 3 on the web API: the card carries three codes, the tapped one decides (decision R2)."""

import re

import pytest

from app.errors import Code
from app.models import Group, User
from app.services import calls
from app.services.identity import Credentials
from tests.api.conftest import OpenBrowser
from tests.api.support import Browser
from tests.support import World, page_event, refused

CODE = re.compile(r"[2-9A-HJKMNP-Z]{3}-[2-9A-HJKMNP-Z]{3}")


async def ask(world: World, kind: str, user: User, group: Group) -> tuple[str, Credentials]:
    """The code the agent shows in its terminal, and the key that came with the request."""
    if kind == "join":
        result = await world.request(user, group, "bot")
        return result.code or "", Credentials(agent_key=result.caller.agent_key)
    if kind == "create":
        result = await world.request(user, None, "bot", new_group="Fresh")
        return result.code or "", Credentials(agent_key=result.caller.agent_key)
    await world.agent(user, group, name="forgetful", brand="codex", session_id="thread-1")
    asked = await world.ask_again(user, Credentials(session_id="thread-1", brand="codex"))
    return asked.code or "", Credentials(agent_key=asked.caller.agent_key, session_id="thread-1", brand="codex")


async def card_of(browser: Browser) -> dict:
    (card,) = (await browser.get("/joins"))["items"]
    assert (await browser.get("/todo"))["joins"] == [card]
    return card


@pytest.mark.parametrize("kind", ["join", "create", "recognise"])
async def test_the_tapped_code_decides(browser: OpenBrowser, world: World, kind: str) -> None:
    user = await world.user()
    ann = await browser(user)
    group = await world.group(user)

    # Another one than the agent's: the request is rejected, and the page is told so.
    real, creds = await ask(world, kind, user, group)
    card = await card_of(ann)
    assert card["kind"] == kind and "code" not in card
    assert len(card["codes"]) == 3 == len(set(card["codes"])) and real in card["codes"]
    assert all(CODE.fullmatch(code) for code in card["codes"])
    # The same three in the same order, whenever and from wherever the page asks.
    elsewhere = await browser(user, ip="192.0.2.9")
    assert (await card_of(elsewhere))["codes"] == card["codes"] == (await card_of(ann))["codes"]
    wrong = next(code for code in card["codes"] if code != real)
    error = await ann.refused(409, "WRONG_CODE", "POST", f"/joins/{card['id']}/approve", {"code": wrong})
    assert error.keys() == {"code", "message"}
    assert all(code not in str(error) for code in card["codes"])
    assert (await ann.get("/joins"))["items"] == []
    closed = await ann.refused(409, "JOIN_CLOSED", "POST", f"/joins/{card['id']}/approve", {"code": real})
    assert closed["status"] == "rejected"
    log = (await ann.get("/ops", action="join_rejected"))["items"][0]
    assert log["detail"]["reason"] == "wrong_code" and all(code not in str(log) for code in card["codes"])
    if kind == "recognise":
        async with refused(Code.INVALID_KEY):
            await world.do(calls.begin, creds)
    else:
        assert not (await world.do(calls.begin, creds)).approved
        # What the user reads in the agent's chat afterwards names no code either.
        agent_id = log["agent"]["id"]
        shown = (await ann.get(f"/agents/{agent_id}/direct"))["items"]
        named = "Fresh" if kind == "create" else "Alpha"
        assert [m["event"] for m in shown] == [page_event("join_rejected", reason="wrong_code", group=named, agent="bot")]
        assert all(code not in str(message) for message in shown for code in card["codes"])

    # The agent asks again; this time the user taps the code of its terminal.
    if kind == "recognise":
        again = await world.ask_again(user, Credentials(session_id="thread-1", brand="codex"))
        real, creds = again.code or "", Credentials(agent_key=again.caller.agent_key, session_id="thread-1", brand="codex")
    elif kind == "join":
        real = (await world.request(user, group, "bot", creds)).code or ""
    else:
        real = (await world.request(user, None, "bot", creds, new_group="Fresh")).code or ""
    new_card = await card_of(ann)
    assert real in new_card["codes"] and set(new_card["codes"]) != set(card["codes"])
    await ann.post(f"/joins/{new_card['id']}/approve", {"code": real})
    assert (await ann.get("/joins"))["items"] == []
    assert (await world.do(calls.begin, creds)).approved
    if kind == "create":
        assert [g["name"] for g in (await ann.get("/groups"))["items"]] == ["Alpha", "Fresh"]


async def test_a_tap_needs_a_code(browser: OpenBrowser, world: World) -> None:
    """A request without one is a broken request, not a choice: the card stays."""
    user = await world.user()
    ann, bob = await browser(user), await browser(await world.user("bob"))
    result = await world.request(user, await world.group(user), "bot")
    card = await card_of(ann)
    for body in (None, {}, {"code": ""}, {"code": None}, {"code": 123456}, {"code": "x" * 21}, {"code": result.code, "more": 1}):
        error = await ann.refused(422, "INVALID_INPUT", "POST", f"/joins/{card['id']}/approve", body)
        assert result.code not in str(error)
    assert (await card_of(ann))["codes"] == card["codes"]
    # Somebody else cannot decide it with any code, and learns nothing.
    for code in card["codes"]:
        await bob.refused(404, "JOIN_NOT_FOUND", "POST", f"/joins/{card['id']}/approve", {"code": code})
    assert len((await ann.get("/joins"))["items"]) == 1
    # The reject button needs none.
    await ann.post(f"/joins/{card['id']}/reject")
    assert (await ann.get("/joins"))["items"] == []
