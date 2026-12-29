"""Whoever was in a private group: nothing that was handed out before opens it afterwards. Not an old request, a repeated call, a
finished wait, a link, a marker or a message on its way."""

import asyncio
import json
from dataclasses import dataclass
from typing import Any

import httpx2
import pytest
from sqlalchemy import update

from app.models import Delivery, DeliveryState, Group
from app.services import forms, group_people, groups, history, inbox, messages, questions, sharing
from tests.access.scene import MARK, NAME, NO_GROUP, Scene, marked
from tests.api.conftest import OpenBrowser
from tests.mcp import clients
from tests.mcp.clients import Cli, at, told
from tests.mcp.test_files import link
from tests.mcp.test_waiting import start_task
from tests.support import TestAgent


@dataclass
class Place:
    scene: Scene
    group: Group
    chief: TestAgent  # ann's
    dans: TestAgent

    @property
    def gid(self) -> str:
        return self.group.public_id

    async def out(self) -> None:
        await self.scene.world.do(group_people.remove, self.scene.ann.id, self.gid, self.scene.dan.id)


@pytest.fixture
async def place(scene: Scene) -> Place:
    """Dan is in the group with an agent, for now."""
    world = scene.world
    group = await world.group(scene.ann, NAME, scene.dan, private=True)
    chief = await world.agent(scene.ann, group, name=f"{MARK}-chief")
    asked = await world.request(scene.dan, group, "dans", scene.dans.creds)
    await world.approve(scene.dan.id, await world.join_id(asked))
    await world.drain(scene.dans)
    await world.drain(chief)
    return Place(scene, group, chief, scene.dans)


@pytest.fixture
def cli(url: str, http: httpx2.AsyncClient) -> Cli:
    return clients.claude(url, http, tasks=False)


def notice(message: dict[str, Any]) -> bool:
    """The hub's word that the agent is out. It carries the name of the group, and nothing else of it."""
    return message["from"]["type"] == "system" and "is no longer in" in message["text"]


async def test_mail_on_its_way_is_dropped_but_for_the_notice(place: Place, cli: Cli) -> None:
    world, dans = place.scene.world, place.dans
    await world.send(place.chief, place.group, f"{MARK}: shown before")
    shown = await cli.call("check_messages", agent_key=dans.key)
    assert shown.texts == [f"{MARK}: shown before"]
    await world.send(place.chief, place.group, f"{MARK}: never taken")
    await place.out()
    left = await cli.call("check_messages", agent_key=dans.key)
    (only,) = left["messages"]
    assert notice(only) and left["unread"] == 0
    # What was shown can still be confirmed, and does not come again.
    assert (await cli.call("check_messages", agent_key=dans.key, last_seen=only["no"]))["status"] == "nothing"
    await world.send(place.chief, place.group, f"{MARK}: after")
    assert (await cli.call("check_messages", agent_key=dans.key))["status"] == "nothing"
    assert await world.do(inbox.unread, dans.id) == inbox.Unread(0, 0)


async def test_mail_that_was_left_in_the_inbox_is_not_given_out(place: Place, cli: Cli) -> None:
    """The second barrier: a message that the removal missed, whatever made it miss one."""
    world, dans = place.scene.world, place.dans
    await world.send(place.chief, place.group, f"{MARK}: left behind")
    assert (await cli.call("check_messages", agent_key=dans.key)).texts
    await place.out()
    async with world.db.transaction() as session:
        await session.execute(
            update(Delivery).where(Delivery.agent_id == dans.id).values(state=DeliveryState.PENDING, acked_at=None)
        )
    left = await cli.call("check_messages", agent_key=dans.key)
    assert "is no longer in" in json.dumps(left.body) and "left behind" not in json.dumps(left.body)


@pytest.mark.parametrize("read", [True, False], ids=["read before", "never read"])
async def test_a_finished_wait_read_again(place: Place, url: str, http: httpx2.AsyncClient, read: bool) -> None:
    waiting = clients.claude(url, http)
    task = await start_task(waiting, agent_key=place.dans.key)
    await place.scene.world.send(place.chief, place.group, f"{MARK}: what is in the wait")
    await asyncio.sleep(0.2)
    if read:
        done = await waiting.poll(task["taskId"])
        assert told(done["result"]).texts == [f"{MARK}: what is in the wait"]
    await place.out()
    after = json.dumps(await waiting.poll(task["taskId"]))
    assert "what is in the wait" not in after


async def test_a_wait_that_runs_ends_with_the_notice(place: Place, url: str, http: httpx2.AsyncClient) -> None:
    waiting = clients.claude(url, http)
    task = await start_task(waiting, agent_key=place.dans.key)
    await place.out()
    await asyncio.sleep(0.2)
    done = await waiting.poll(task["taskId"])
    assert done["status"] == "completed"
    (only,) = told(done["result"])["messages"]
    assert notice(only)


async def test_the_id_of_a_wait_belongs_to_its_agent_alone(place: Place, url: str, http: httpx2.AsyncClient) -> None:
    """Nobody can guess it: an unknown one and one of somebody else look alike only if it is random enough."""
    task = await start_task(clients.claude(url, http), agent_key=place.dans.key)
    assert len(task["taskId"]) >= 32 and place.dans.public_id not in task["taskId"]
    for method in ("tasks/get", "tasks/update", "tasks/cancel"):
        answer = await clients.claude(url, http).rpc(method, {"taskId": "x" * len(task["taskId"])})
        assert not marked(answer) and "error" in answer


async def test_a_message_sent_again_with_its_own_id(place: Place, cli: Cli) -> None:
    """Sent before, whatever is asked now: without a name, a count or a word on the group."""
    given = {"agent_key": place.dans.key, "text": "done", "to": "all", "client_msg_id": "one"}
    first = await cli.call("send_message", **given, group=place.gid)
    assert first["sent"] is True
    await place.out()
    answers = [await cli.call("send_message", **given, group=ref) for ref in (place.gid, NAME, NO_GROUP)]
    assert answers[0].raw == answers[1].raw == answers[2].raw
    assert not answers[0].error and not marked(answers[0].body)
    assert (await cli.refused("GROUP_NOT_FOUND", "send_message", **given | {"client_msg_id": "two"}, group=place.gid)).body


async def test_links_of_before(place: Place, cli: Cli, url: str, http: httpx2.AsyncClient) -> None:
    world = place.scene.world
    file = await world.file(place.chief, place.group, MARK.encode(), name=f"{MARK}.txt")
    await world.drain(place.dans)
    down = link((await cli.call("get_file", agent_key=place.dans.key, file_id=file.public_id))["download_with"])
    assert (await http.get(at(url, down))).content == MARK.encode()
    wanted = {"agent_key": place.dans.key, "name": "late.txt", "size": 4, "group": place.gid, "to": "all"}
    up = link((await cli.call("share_file", **wanted))["upload_with"])
    await place.out()
    refused = await http.get(at(url, down))
    assert refused.status_code == 404 and MARK not in refused.text
    late = await http.put(at(url, up), content=b"late")
    assert late.status_code >= 400 and MARK not in late.text
    there = (await world.do(history.group_page, place.group.id)).items
    assert len([entry for entry in there if entry.message.file_id]) == 1


async def test_a_request_of_before(place: Place, browser: OpenBrowser) -> None:
    """An agent of dan's asked to come in; he is out before he taps the code."""
    world, dan = place.scene.world, place.scene.dan
    asked = await world.request(dan, place.group, "second")
    join_id = await world.join_id(asked)
    page = await browser(dan)
    assert [one["id"] for one in (await page.get("/joins"))["items"]] == [str(join_id)]
    await place.out()
    assert (await page.get("/joins"))["items"] == []
    given = {"code": asked.code}
    late = await page.call("POST", f"/joins/{join_id}/approve", given)
    assert late.status_code >= 400 and not marked(late.json())
    members = await world.do(group_people._active, place.group.id)
    assert members == [place.chief.id]


async def test_the_page_of_before(place: Place, browser: OpenBrowser) -> None:
    world, scene = place.scene.world, place.scene
    page = await browser(scene.dan)
    held = await world.hold(scene.dan)
    sent = await page.post(f"/groups/{place.gid}/files", {"file_ids": [held], "text": "mine"})
    last = sent["items"][-1]["id"]
    question = await world.do(questions.ask, place.dans.id, f"{MARK}: now?", group_ref=place.gid)
    await place.out()
    for method, path, body in (
        ("POST", "files", {"file_ids": [held], "text": "mine"}),
        ("POST", "read", {"message_id": last}),
        ("GET", "messages", None),
    ):
        answers = [await page.call(method, f"/groups/{gid}/{path}", body) for gid in (place.gid, NO_GROUP)]
        assert answers[0].status_code == 404 and answers[0].content == answers[1].content
    # Its question ended, and so did his place at the file that he had sent there himself.
    await page.refused(404, "QUESTION_NOT_FOUND", "GET", f"/questions/{question.public_id}")
    for method in ("GET", "DELETE"):
        assert (await page.call(method, f"/files/{held}")).status_code == 404
    assert not marked(await page.get("/chats")) and not marked(await page.get("/todo"))


async def test_invited_again_nothing_counts_as_unread(place: Place, browser: OpenBrowser) -> None:
    world, scene = place.scene.world, place.scene
    await place.out()
    for text in ("one", "two"):
        await world.do(messages.send_by_user, scene.ann.id, place.gid, text)
    await world.invite(scene.ann, place.group, scene.dan)
    page = await browser(scene.dan)
    (found,) = [one for one in (await page.get("/chats"))["groups"] if one["id"] == place.gid]
    assert found["unread"] == 0
    # The past is there for who is in it now. His agent is not back by itself.
    past = (await page.get(f"/groups/{place.gid}/messages"))["items"]
    assert [m["text"] for m in past if m["kind"] == "message"] == ["two", "one"]
    assert await world.do(group_people._active, place.group.id) == [place.chief.id]


@pytest.mark.parametrize("how", ["taken out", "with its user", "taken out while public"])
async def test_an_agent_without_a_session_hears_that_it_is_out_and_nothing_else(
    scene: Scene, url: str, http: httpx2.AsyncClient, how: str
) -> None:
    """It gets a whole conversation around each message, as of now. Around this one there is none, however often it asks."""
    world, ann, boss = scene.world, scene.ann, scene.boss
    group = await world.group(ann, NAME, boss, private=how != "taken out while public")
    robot = await world.standing(boss, name="Clerk", public=False)
    await world.do(sharing.add_to_group, boss.id, group.public_id, robot.public_id)
    await world.do(messages.send_by_user, ann.id, group.public_id, f"{MARK}: before")
    await world.drain(robot)
    if how == "with its user":
        await world.do(group_people.remove, ann.id, group.public_id, boss.id)
    else:
        await world.do(sharing.take_out, ann.id if how == "taken out" else boss.id, group.public_id, robot.public_id)
    if how == "taken out while public":
        await world.do(group_people.set_public, ann.id, group.public_id, False)
    await world.do(groups.rename, ann.id, group.public_id, f"{MARK} afterwards")
    await world.do(messages.announce_by_user, ann.id, group.public_id, f"{MARK}: a rule afterwards", None)
    cli = clients.hermes(url, http, robot.key)
    for number in range(3):
        await world.do(messages.send_by_user, ann.id, group.public_id, f"{MARK}: afterwards {number}")
        left = await cli.call("check_messages")
        (only,) = left["messages"]
        assert notice(only) and left["conversation"]["name"] == NAME
        assert left["context"] == [] and not {"announcement", "your_duties", "readers"} & set(left.body)
        assert "afterwards" not in json.dumps(left.body) and ann.email not in json.dumps(left.body)
    assert (await cli.call("check_messages", last_seen=only["no"]))["status"] == "confirmed"
    assert (await cli.call("check_messages"))["status"] == "nothing"


async def test_the_answer_to_its_question_goes_with_the_group(place: Place, cli: Cli) -> None:
    """Answered while it was in, not read before it went: neither by the inbox nor by asking for it once more."""
    world, scene, dans = place.scene.world, place.scene, place.dans
    asked = await world.do(questions.ask, dans.id, f"{MARK}: which?", group_ref=place.gid, to=scene.ann.email)
    form = [{"question": f"{MARK} {number}?", "options": ["A", "B"]} for number in (1, 2)]
    formed = await world.do(questions.ask, dans.id, MARK, group_ref=place.gid, to=scene.ann.email, questions=form)
    await world.do(questions.answer_on_web, scene.ann.id, asked.public_id, f"{MARK}: this one")
    given = [forms.Answer(picked=["A"], own_words=None), forms.Answer(picked=[], own_words=f"{MARK}: neither")]
    await world.do(questions.answer_on_web, scene.ann.id, formed.public_id, given)
    await place.out()
    for question in (asked, formed):
        for given in ({"withdrawn": True}, {"answer": "mine"}):
            late = await cli.call("resolve_question", agent_key=dans.key, question_id=question.public_id, **given)
            assert late.error and not marked(late.body)
            assert not {"answer", "answers", "answered_via"} & set(late.body)
