"""`@name` in what a person writes in a group (doc/architecture.md, section 4): who can be named, what is kept of it, what an
agent and the page get, and that it changes nothing about who receives a message."""

import json
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest

from app.errors import Code
from app.mcp_server import results
from app.models import Group, Message, User
from app.services import attachments, files, group_people, history, members, mentions, messages, reads
from app.services.identity import Caller
from tests.support import TestAgent, World, refused

SAMPLES = json.loads((Path(__file__).parents[3] / "frontend/tests/unit/mention_samples.json").read_text())


@pytest.mark.parametrize(("name", "text", "marked"), SAMPLES)
def test_where_a_name_is_said(name: str, text: str, marked: str) -> None:
    found, start = "", 0
    while (at := mentions.said(text, name, start)) >= 0:
        end = at + 1 + len(name)
        found += f"{text[start:at]}«{text[at:end]}»"
        start = end
    assert found + text[start:] == marked


def test_an_agent_reads_no_more_than_there_is_room_for() -> None:
    message = Message(mentions=[{"type": "user", "id": "1", "name": "n", "email": f"person-{n}@example.com"} for n in range(20)])
    whole = mentions.for_agent(message, 10_000)
    assert whole is not None and len(whole) == 20 and mentions.for_agent(message, mentions.size_of(whole)) == whole
    cut = mentions.for_agent(message, 200)
    assert cut is not None and cut[-1] == "…" and cut[:-1] == whole[: len(cut) - 1] and mentions.size_of(cut) <= 200
    assert mentions.for_agent(message, 5) is None and mentions.for_agent(Message(), 10_000) is None


@pytest.fixture
async def ann(world: World) -> User:
    return await world.user("ann", signed_in=True)


@pytest.fixture
async def bob(world: World) -> User:
    return await world.user("bob", signed_in=True)


@pytest.fixture
async def group(world: World, ann: User, bob: User) -> Group:
    return await world.group(ann, "Alpha", bob, private=True)


@pytest.fixture
async def a(world: World, ann: User, group: Group) -> TestAgent:
    return await world.agent(ann, group, name="a")


@pytest.fixture
async def b(world: World, ann: User, group: Group, a: TestAgent) -> TestAgent:
    agent = await world.agent(ann, group, name="b")
    await world.drain(a)
    await world.drain(agent)
    return agent


async def say(world: World, user: User, group: Group, text: str, *names: str, to: str | None = None) -> Message:
    return await world.do(messages.send_by_user, user.id, group.public_id, text, to_agent=to, names=names)


def called(message: Message) -> list[tuple[Any, ...]]:
    return [(one["type"], one["id"], one["name"]) for one in message.mentions or []]


async def test_everybody_gets_it_and_reads_who_is_meant(
    world: World, ann: User, bob: User, group: Group, a: TestAgent, b: TestAgent
) -> None:
    sent = await say(world, ann, group, f"@b do it, @{bob.display_name} looks, @b", b.public_id, str(bob.id), b.public_id)
    assert called(sent) == [("agent", b.public_id, "b"), ("user", str(bob.id), bob.display_name), ("agent", b.public_id, "b")]
    for agent in (a, b):
        [item] = await world.drain(agent)
        assert (item.audience, item.to, item.mentions) == ("group", None, [b.public_id, bob.email])
        reader = Caller(agent.id, agent.public_id, None, agent.name, "codex", ann.id)
        shown = results.inbox_message(item, reader)
        assert shown["mentions"] == [b.public_id, bob.email] and shown["text"] == sent.body
        page = await world.do(history.group_page_for_agent, agent.id, group.public_id)
        assert page.items[0].mentions == [b.public_id, bob.email]
        assert results.old_message(page.items[0], reader)["mentions"] == [b.public_id, bob.email]


async def test_without_one_there_is_no_field(world: World, ann: User, group: Group, a: TestAgent, b: TestAgent) -> None:
    sent = await say(world, ann, group, "@b is only typed")
    assert sent.mentions is None
    [item] = await world.drain(a)
    assert item.mentions is None


async def test_the_receiver_is_who_was_chosen(world: World, ann: User, group: Group, a: TestAgent, b: TestAgent) -> None:
    sent = await say(world, ann, group, "@b did this", b.public_id, to=a.public_id)
    [item] = await world.drain(a)
    # The page marks the name; who gets the message could take it for the other's.
    assert called(sent) == [("agent", b.public_id, "b")]
    assert item.mentions is None and await world.drain(b) == []
    page = await world.do(history.group_page_for_agent, a.id, group.public_id)
    assert page.items[0].mentions is None


async def test_who_is_left_out(world: World, ann: User, bob: User, group: Group, a: TestAgent, b: TestAgent) -> None:
    cat = await world.user("cat", signed_in=True)
    elsewhere = await world.agent(cat, await world.group(cat, "Beta", private=True), name="far")
    text = f"@a @b @far @{cat.display_name} @{bob.display_name}"
    # Not in the group, not in the text, nobody, no id at all: the message goes out and says nothing of them.
    refs = [a.public_id, elsewhere.public_id, str(cat.id), str(uuid4()), "nonsense", str(ann.id), str(bob.id)]
    assert called(await say(world, ann, group, text, *refs)) == [
        ("agent", a.public_id, "a"),
        ("user", str(bob.id), bob.display_name),
    ]
    await world.do(group_people.remove, ann.id, group.public_id, bob.id)
    await world.do(members.kick, ann.id, group.public_id, b.public_id)
    assert (await say(world, ann, group, text, str(bob.id), b.public_id)).mentions is None


async def test_in_a_public_group_whoever_was_here_once(world: World, ann: User) -> None:
    group = await world.group(ann, "Open")
    here, never = await world.user("here", signed_in=True), await world.user("never")
    text = f"@{here.display_name} @{never.display_name}"
    assert [one[1] for one in called(await say(world, ann, group, text, str(here.id), str(never.id)))] == [str(here.id)]


async def test_two_of_one_name_in_the_order_of_the_text(world: World, ann: User, bob: User, group: Group, a: TestAgent) -> None:
    async def same(session: Any) -> None:
        (await session.get_one(User, bob.id)).display_name = "a"

    await world.do(same)
    both = [a.public_id, str(bob.id)]
    assert [one[1] for one in called(await say(world, ann, group, "@a and @a", *both))] == both
    assert [one[1] for one in called(await say(world, ann, group, "@a and @a", *reversed(both)))] == both[::-1]
    assert [one[1] for one in called(await say(world, ann, group, "only @a", *both))] == both[:1]


async def test_no_more_than_the_limit(world: World, ann: User, group: Group, a: TestAgent) -> None:
    many = [a.public_id] * (mentions.MAX_MENTIONS + 1)
    async with refused(Code.INVALID_INPUT) as refusal:
        await say(world, ann, group, "@a " * len(many), *many)
    assert refusal.error.data == {"field": "mentions", "limit": mentions.MAX_MENTIONS}
    assert len((await say(world, ann, group, "@a " * len(many), *many[1:])).mentions or []) == mentions.MAX_MENTIONS


async def test_with_files_it_is_the_message_with_the_words(
    world: World, ann: User, group: Group, a: TestAgent, b: TestAgent
) -> None:
    ids = [await world.hold(ann, name=name) for name in ("one.txt", "two.txt")]
    sent = await world.do(attachments.send_to_group, ann, group.public_id, ids, "@b these", names=[b.public_id])
    assert [called(message) for message in sent] == [[("agent", b.public_id, "b")], []]
    first, second = await world.drain(a)
    assert (first.mentions, second.mentions) == ([b.public_id], None)
    long = "@b " + "x" * files.MAX_NOTE_BYTES
    sent = await world.do(
        attachments.send_to_group, ann, group.public_id, [await world.hold(ann, name="three.txt")], long, names=[b.public_id]
    )
    assert [bool(message.mentions) for message in sent] == [True, False]


async def test_until_it_is_read(world: World, ann: User, bob: User, group: Group, a: TestAgent) -> None:
    async def marked(user: User) -> Any:
        return (await world.do(reads.mentions, user.id)).get(group.id)

    first = await say(world, ann, group, f"@{bob.display_name} one", str(bob.id))
    second = await say(world, ann, group, f"@{bob.display_name} two", str(bob.id))
    after = await say(world, ann, group, "to everybody")
    assert (await marked(bob), await marked(ann)) == (second.id, None)
    await world.do(reads.mark, bob.id, first.id, group=group)
    assert await marked(bob) == second.id
    await world.do(reads.mark, bob.id, after.id, group=group)
    assert await marked(bob) is None
    # Oneself is no news.
    await say(world, bob, group, f"I, @{bob.display_name}", str(bob.id))
    assert await marked(bob) is None
    # Out of the group: nothing of it.
    await say(world, ann, group, f"@{bob.display_name} three", str(bob.id))
    assert await marked(bob)
    await world.do(group_people.remove, ann.id, group.public_id, bob.id)
    assert await marked(bob) is None
