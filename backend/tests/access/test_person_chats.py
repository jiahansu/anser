"""The private chat of two people, and everybody else: other people, an administrator, and every agent, also those of the two.
Each goes through every route and every tool; what is there answers like what is not, word for word."""

from contextlib import AsyncExitStack
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from sqlalchemy import insert, select

from app.models import Delivery, File, Message, PersonChat, User
from app.services import attachments, files, groups, messages
from tests.access.routes import RULES, Call, Route
from tests.access.scene import MARK, NO_FILE, NO_QUESTION, Scene, marked
from tests.access.test_hints import _all
from tests.access.test_lists import everything
from tests.access.test_routes import WHO, _answer, filled
from tests.access.test_tools import client
from tests.access.tools import TOOLS
from tests.api.conftest import OpenBrowser
from tests.api.test_events import Open, opened
from tests.pictures import plain
from tests.support import TestAgent

__all__ = ["client"]


@dataclass
class Talk:
    message: UUID
    file: str
    drawn: str

    def missing(self) -> "Talk":
        """What is not there. The id of a message of the same moment: that it is older or newer is no secret of the chat."""
        return Talk(UUID(int=self.message.int ^ 1), NO_FILE, NO_FILE)


async def talk(scene: Scene) -> Talk:
    """Ann and cat, with everything that such a chat can hold."""
    world, ann, cat = scene.world, scene.ann, scene.cat
    said = await world.do(messages.send_to_person, ann.id, cat.id, f"{MARK}: lunch?")
    await world.do(messages.send_to_person, cat.id, ann.id, f"{MARK}: yes", reply_to=said.id)
    sent = []
    for data, name in ((MARK.encode(), f"{MARK}.txt"), (plain(), f"{MARK}.png"), (MARK.encode(), f"{MARK}-gone.txt")):
        held = await world.hold(cat, data, name)
        sent += await world.do(attachments.send_to_person, cat, ann.id, [held], f"{MARK}: a file")
    ids = {file.id: file.public_id for file in await world.do(lambda s: s.scalars(select(File)))}
    file, drawn, gone = [ids[message.file_id] for message in sent if message.file_id]
    await world.do(files.delete_by_user, cat, gone)
    return Talk(said.id, file, drawn)


def names(scene: Scene, me: User, found: Talk, other: User) -> dict[str, str]:
    """For the calls of routes.py and tools.py."""
    return {
        **dict.fromkeys(("open", "group"), scene.open.public_id),
        **dict.fromkeys(("served", "roamer", "agent", "worker"), scene.served.public_id),
        "me": str(me.id),
        "person": str(scene.ann.id),
        "somebody": str(other.id),
        "message": str(found.message),
        "file": found.file,
        "drawn": found.drawn,
        **dict.fromkeys(("question", "answered"), NO_QUESTION),
        "look": "0" * 32,
        "face": "0" * 32,
        **dict.fromkeys(("join", "invitation", "bringing", "agreed", "line"), str(uuid4())),
    }


def _names_it(call: Call) -> bool:
    return any(f"{{{word}}}" in str((call.path, call.body, call.query)) for word in ("message", "file", "drawn"))


@pytest.mark.parametrize("who", WHO)
async def test_nobody_else_finds_it_by_any_route(scene: Scene, browser: OpenBrowser, who: str) -> None:
    found = await talk(scene)
    me = scene.outsiders[who]
    page = await browser(me)
    tried, told = 0, []
    for route, calls in RULES.items():
        for call in calls if isinstance(calls, tuple) else ():
            # With each of the two: the one it is in, seen from both ends.
            for other in (scene.ann, scene.cat) if _names_it(call) else ():
                there, nowhere = names(scene, me, found, other), names(scene, me, found.missing(), other)
                answers = [await _answer(page, route, call, one) for one in (there, nowhere)]
                tried += 1
                if answers[0] != answers[1]:
                    told.append((route, call, *answers))
    assert tried > 40 and not told, "\n".join(map(str, told))
    for other in (scene.ann, scene.cat):
        assert (await page.get(f"/people/{other.id}/direct"))["items"] == []
        # Nor that the other one has talked to anybody.
        assert (await page.get(f"/people/{other.id}"))["read_up_to"] is None


async def test_the_two_find_it_by_these_routes(scene: Scene, browser: OpenBrowser) -> None:
    """Else the test above would pass with a wrong id, too."""
    found = await talk(scene)
    for me, other in ((scene.ann, scene.cat), (scene.cat, scene.ann)):
        page = await browser(me)
        differ = set()
        for route, calls in RULES.items():
            for call in calls if isinstance(calls, tuple) else ():
                if route.method == "GET" and _names_it(call):
                    answers = [await _answer(page, route, call, names(scene, me, one, other)) for one in (found, found.missing())]
                    differ |= {route} if answers[0] != answers[1] else set()
        assert differ >= {Route("GET", f"/api/{path}") for path in ("people/{uid}/direct", "files/{fid}", "files/{fid}/picture")}
        assert len((await page.get(f"/people/{other.id}/direct"))["items"]) == 5


@pytest.mark.parametrize("who", WHO)
async def test_every_list_of_the_others_stays_as_it_was(scene: Scene, browser: OpenBrowser, who: str) -> None:
    """Chats, search, log, to-do and all the rest: also of an administrator."""
    page = await browser(scene.outsiders[who])
    before = await everything(page, admin=who == "administrator")
    await talk(scene)
    after = await everything(page, admin=who == "administrator")
    assert {name: answer for name, answer in after.items() if answer != before[name]} == {}


async def test_the_lists_of_the_two_change(scene: Scene, browser: OpenBrowser) -> None:
    # Of a file the log tells whoever sent it, and whoever did something to it.
    for user, more in ((scene.ann, set()), (scene.cat, {"ops"})):
        page = await browser(user)
        before = await everything(page, admin=False)
        await talk(scene)
        after = await everything(page, admin=False)
        changed = {name.split()[0].removeprefix("/api/") for name, answer in after.items() if answer != before[name]}
        assert changed == {"chats", "search"} | more


async def _agents(scene: Scene) -> dict[str, TestAgent]:
    """Those of the two first. Ann's leads a group of hers: a lead has a way of its own to the private chats of its owner."""
    world = scene.world
    own = await world.group(scene.ann, "Hers", private=True)
    hers = await world.agent(scene.ann, own, scene.open, name="hers")
    await world.do(groups.set_lead, scene.ann.id, own.public_id, hers.public_id)
    shared = {"served": scene.served, "robot": scene.robot, "bobs": scene.bobs}
    return {"ann's": hers, "cat's": scene.cats} | shared


async def test_no_agent_finds_it_by_any_tool(scene: Scene, client: Any) -> None:
    agents = await _agents(scene)
    found = await talk(scene)
    tried, told = 0, []
    for who, agent in agents.items():
        cli, key = client(agent)
        await scene.world.drain(agent)
        for tool, calls in TOOLS.items():
            if tool in ("join_group", "leave_group", "delete_group", "invite_agents", "wait_for_messages"):
                continue  # they take nothing that is in a chat; the last one is `check_messages`, held
            for given in calls if isinstance(calls, tuple) else ({},):
                answers = []
                for one in (found, found.missing()):
                    words = names(scene, scene.bob, one, scene.ann) | {
                        "address": scene.ann.email,
                        "agent_name": "hers",
                        "alias": "hers",
                        "email": scene.ann.email,
                    }
                    answers.append(await cli.call(tool, **key, **filled(given, words)))
                tried += 1
                # What it wrote itself has an id and a time of its own; what names the chat must answer the same.
                named = any(f"{{{word}}}" in str(given) for word in ("message", "file", "drawn"))
                if any(marked(a.body) for a in answers) or (named and answers[0].raw != answers[1].raw):
                    told.append((who, tool, given, *(a.body for a in answers)))
    assert tried > 60 and not told, "\n".join(map(str, told))


async def test_no_agent_is_given_it_even_with_a_delivery(scene: Scene, client: Any) -> None:
    """No code makes such a row. If one did, the inbox still would not hand it out."""
    agents = await _agents(scene)
    found = await talk(scene)
    for agent in agents.values():
        await scene.world.drain(agent)
        async with scene.world.db.transaction() as session:
            row = {"agent_id": agent.id, "message_id": found.message, "inbox_no": 10**6, "state": "pending"}
            await session.execute(insert(Delivery).values(row))
        cli, key = client(agent)
        got = await cli.call("check_messages", **key)
        assert not got.get("messages") and got["unread"] == 0 and not marked(got.body)
        assert await scene.world.drain(agent) == []


async def test_no_page_of_others_hears_of_it(scene: Scene, live_app: FastAPI, sessions: Open) -> None:
    async with AsyncExitStack() as stack:
        streams = {}
        for name, user in (scene.outsiders | {"ann": scene.ann, "cat": scene.cat}).items():
            page = await sessions(live_app, user)
            streams[name] = await stack.enter_async_context(page.events())
            await opened(streams[name])
        found = await talk(scene)
        for user, other in ((scene.ann, scene.cat), (scene.cat, scene.ann)):
            await (await sessions(live_app, user)).post(f"/people/{other.id}/direct/read", {"message_id": str(found.message)})
        got = {name: await _all(stream) for name, stream in streams.items()}
    for name, other in (("ann", scene.cat), ("cat", scene.ann)):
        hints = got.pop(name)
        assert {kind for kind, _ in hints} == {"message", "person", "chats"}
        assert {fields["person_id"] for kind, fields in hints if kind != "chats"} == {str(other.id)}
    assert got == {name: [] for name in scene.outsiders}


async def test_the_chat_has_no_id_outside(scene: Scene, browser: OpenBrowser) -> None:
    """It goes by the other person; its own id is in no answer, so nobody can guess at it."""
    await talk(scene)
    [chat] = await scene.world.do(lambda s: s.scalars(select(PersonChat.id)))
    page = await browser(scene.ann)
    for path in (f"/people/{scene.cat.id}", f"/people/{scene.cat.id}/direct", "/chats", "/search"):
        assert str(chat) not in str(await page.get(path, **({"q": MARK} if path == "/search" else {})))
    assert await scene.world.do(lambda s: s.scalar(select(Message.id).where(Message.person_chat_id == chat).limit(1)))
