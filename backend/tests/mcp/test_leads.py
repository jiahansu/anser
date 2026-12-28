"""What a lead (an agent) is told of the group's owner (a person), where it finds it again, and what comes back (section 5)."""

import json

import httpx2
import pytest

from app import texts as core_texts
from app.mcp_server import results, texts
from app.models import Group, User
from app.services import groups, messages, questions
from tests.mcp import clients
from tests.mcp.clients import Cli
from tests.support import TestAgent, World


@pytest.fixture
async def bob(world: World) -> User:
    return await world.user("bob")


@pytest.fixture
async def chief(world: World, bob: User, group: Group) -> TestAgent:
    """Bob's agent in Ann's group."""
    return await world.agent(bob, group, name="chief")


@pytest.fixture
def cli(url: str, http: httpx2.AsyncClient) -> Cli:
    return clients.claude(url, http, tasks=False)


async def test_told_when_it_is_appointed_and_found_again(
    world: World, cli: Cli, ann: User, group: Group, agent: TestAgent, chief: TestAgent
) -> None:
    await world.do(groups.set_lead, ann.id, group.public_id, chief.public_id)
    (told,) = (await cli.call("check_messages", agent_key=chief.key))["messages"]
    whole = core_texts.lead_duties("ann@example.com", standing=False)
    assert told["text"].endswith(whole)
    # Everybody else's result is as long as before.
    (other,) = (await cli.call("check_messages", agent_key=agent.key))["messages"]
    assert "ann@example.com" not in json.dumps(other) and len(other["text"]) < 420

    assert (await cli.call("group_info", agent_key=chief.key, group="Alpha"))["your_duties"] == whole
    (mine,) = (await cli.call("whoami", agent_key=chief.key))["groups"]
    assert mine["you_are_lead"] and mine["your_duties"] == core_texts.lead_duties_brief("ann@example.com")
    assert 'ask_user(to="ann@example.com")' in mine["your_duties"]
    for result in (
        await cli.call("group_info", agent_key=agent.key, group="Alpha"),
        await cli.call("whoami", agent_key=agent.key),
        await cli.call("list_groups", agent_key=chief.key),
    ):
        assert "your_duties" not in json.dumps(result.body)
    # In a group of its own user's the receiver is `user`.
    await world.do(groups.set_lead, ann.id, group.public_id, agent.public_id)
    assert 'to="user"' in (await cli.call("group_info", agent_key=agent.key, group="Alpha"))["your_duties"]
    assert "your_duties" not in (await cli.call("group_info", agent_key=chief.key, group="Alpha")).body


async def test_a_lead_that_reports_to_the_lead(
    world: World, cli: Cli, ann: User, group: Group, agent: TestAgent, chief: TestAgent
) -> None:
    for leader, to in ((agent, "user"), (chief, "ann@example.com")):
        await world.do(groups.set_lead, ann.id, group.public_id, leader.public_id)
        say = {"agent_key": leader.key, "kind": "progress", "text": f"half done, says {leader.name}"}
        wrong = await cli.refused("INVALID_TARGET", "send_message", **say, group="Alpha", to="lead")
        assert f'to="{to}", no `group`' in wrong["message"]
        # What it is told to do goes through as it stands there.
        sent = await cli.call("send_message", **say, to=to)
        assert sent["to"] == {"type": "user", "name": "Ann"} and not {"group", "agents_reached"} & set(sent.body)


async def test_what_progress_brings_to_the_lead(
    world: World, cli: Cli, ann: User, bob: User, group: Group, agent: TestAgent, chief: TestAgent
) -> None:
    """In `next`, where small models read what to do: the exact call, beside progress alone, to the lead alone."""
    await world.do(groups.set_lead, ann.id, group.public_id, chief.public_id)
    for one in (agent, chief):
        await world.drain(one)
    said = texts.OVERALL.format(to="ann@example.com")
    assert 'send_message(kind="progress", to="ann@example.com"), no `group`' in said

    async def after(reader: TestAgent, **message: str) -> str:
        await cli.call("send_message", agent_key=agent.key if reader is chief else chief.key, group="Alpha", **message)
        got = await cli.call("check_messages", agent_key=reader.key)
        await world.drain(reader)
        return str(got["next"])

    assert said in await after(chief, to="lead", kind="progress", text="the cart is done")
    assert said in await after(chief, to="all", kind="progress", text="the cart is done")
    assert "You lead" not in await after(chief, to="lead", text="which port do we take?")
    assert "You lead" not in await after(agent, to="all", kind="progress", text="the cart is done")
    # Groups of two owners in one result: no address rather than the wrong one.
    other = await world.group(bob, "Beta")
    both = await world.agent(bob, group, other, name="both")
    for owner, one in ((ann, group), (bob, other)):
        await world.do(groups.set_lead, owner.id, one.public_id, both.public_id)
    await world.drain(both)
    third = await world.agent(ann, group, other, name="third")
    await world.drain(both)
    for one in ("Alpha", "Beta"):
        await cli.call("send_message", agent_key=third.key, group=one, to="lead", kind="progress", text="done")
    got = await cli.call("check_messages", agent_key=both.key)
    assert len(got["messages"]) == 2 and "You lead" not in got["next"]


async def test_a_full_batch_goes_before_the_duties(
    world: World, cli: Cli, ann: User, group: Group, agent: TestAgent, chief: TestAgent
) -> None:
    await world.do(groups.set_lead, ann.id, group.public_id, chief.public_id)
    await world.drain(chief)
    told = []
    for length in (7000, 7500):
        await cli.call("send_message", agent_key=agent.key, group="Alpha", to="lead", kind="progress", text="x" * length)
        got = await cli.call("check_messages", agent_key=chief.key)
        assert results.size(got.body) <= results.LIMIT and got["messages"][0]["text"] == "x" * length
        told.append("You lead" in got["next"])
        await world.drain(chief)
    assert told == [True, False]


async def test_a_question_to_the_owner_and_what_comes_back(
    world: World, cli: Cli, ann: User, group: Group, chief: TestAgent
) -> None:
    await world.do(groups.set_lead, ann.id, group.public_id, chief.public_id)
    await world.drain(chief)
    key = {"agent_key": chief.key}
    asked = await cli.call("ask_user", **key, to="ann@example.com", text="Ship it today?")
    # Ann does not sit at this terminal: what is typed there is no answer.
    assert (asked["asked"], asked["in"], asked["next"]) == ({"name": "Ann"}, "private chat", texts.ASKED_OTHER)
    await cli.refused("INVALID_TARGET", "resolve_question", **key, question_id=asked["question_id"], answer="yes")
    await world.do(questions.answer_on_web, ann.id, asked["question_id"], "yes")
    await world.do(messages.send_directly, ann.id, chief.public_id, "And tell me when it is out.")
    got = await cli.call("check_messages", **key)
    answer, message = got["messages"]
    assert (answer["kind"], answer["text"], answer["from"]["is_your_user"]) == ("answer", "yes", False)
    # A colleague's word, and where to answer it.
    assert message["note"] == texts.NOTE_COLLEAGUE and "to=<from.email>, no group" in got["next"]
    assert "no .env" not in got["next"]
    back = await cli.call("read_history", **key, last_seen=message["no"], **{"with": "ann@example.com"})
    assert [m["text"] for m in back["messages"]] == ["Ship it today?", "yes", "And tell me when it is out."]
    # Its own user is asked as before.
    own = await cli.call("ask_user", **key, text="May I install it here?")
    assert own["asked"] == {"name": "Bob"} and own["next"] == texts.ASKED


async def test_a_run_without_a_session_reads_it_every_time(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group
) -> None:
    helper = await world.standing(await world.user("root", admin=True), group)
    run = clients.hermes(url, http, helper.key)
    await world.do(groups.set_lead, ann.id, group.public_id, helper.public_id)
    duties = core_texts.lead_duties("ann@example.com", standing=True)
    told = await run.call("check_messages")
    assert told["your_duties"] == duties and "You lead this group" not in told["messages"][0]["text"]
    await run.call("check_messages", last_seen=told["messages"][0]["no"])
    await world.do(messages.send_by_user, ann.id, group.public_id, "Helper, start with the first one")
    again = await run.call("check_messages")
    assert again["your_duties"] == duties and again["conversation"]["type"] == "group"
    await run.call("send_message", to="ann@example.com", kind="progress", text="started")
    await run.call("check_messages", last_seen=again["messages"][0]["no"])
    # In a private chat it is nobody's lead.
    await world.do(messages.send_directly, ann.id, helper.public_id, "thanks")
    assert "your_duties" not in (await run.call("check_messages")).body
    # A long request matters more.
    await world.do(messages.send_by_user, ann.id, group.public_id, "x" * 7400)
    long = await run.call("check_messages")
    assert results.size(long.body) <= results.LIMIT and long["messages"][0]["text"] == "x" * 7400


async def test_an_agent_that_leads_many_groups(world: World, cli: Cli, ann: User, bob: User, chief: TestAgent) -> None:
    more = [await world.group(ann, f"Group number {n}") for n in range(12)]
    lead = await world.agent(bob, *more, name="busy")
    for group in more:
        await world.do(groups.set_lead, ann.id, group.public_id, lead.public_id)
    whoami = await cli.call("whoami", agent_key=lead.key)
    assert results.size(whoami.body) <= results.LIMIT and all("your_duties" in one for one in whoami["groups"])
    got = await cli.call("check_messages", agent_key=lead.key)
    assert results.size(got.body) <= results.LIMIT and len(got["messages"]) >= 5
