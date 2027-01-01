"""`@name` in what a person writes, in a group or in private (doc/architecture.md, section 4): who can be named, what is kept of
it, what an agent and the page get, and that it changes nothing about who receives a message."""

import json
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest

from app.errors import Code
from app.mcp_server import results
from app.models import Agent, Group, Message, User
from app.services import attachments, files, group_people, groups, history, members, mentions, messages, reads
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


# --- in a private chat ---


async def offered(world: World, user: User, other: User | TestAgent) -> tuple[list[str], list[str], bool]:
    """Names of agents and of people, and whether everybody can be called."""

    async def ask(session: Any) -> tuple[list[str], list[str], bool]:
        partner = other if isinstance(other, User) else await session.get_one(Agent, other.id)
        found = await mentions.beside(session, user.id, partner)
        people = await mentions.people_beside(session, found)
        return [one.name for one in found.agents], [one.display_name for one in people], found.everybody

    return await world.do(ask)


async def test_in_private_who_is_in_a_group_of_both(world: World, ann: User, bob: User, group: Group, a: TestAgent) -> None:
    cat, dan = await world.user("cat", signed_in=True), await world.user("dan", signed_in=True)
    await world.do(group_people.invite, ann.id, group.public_id, cat.email)
    # One group that only ann is in, one that only bob is in, and of bob's agent ann does not see where else it is.
    hers, his = await world.group(ann, "Hers", dan, private=True), await world.group(bob, "His", dan, private=True)
    bobs = await world.agent(bob, group, his, name="bobs")
    far, hidden = await world.agent(ann, hers, name="far"), await world.agent(dan, his, name="hidden")
    assert await offered(world, ann, bob) == (["a", "bobs"], ["Cat"], False)
    assert await offered(world, bob, ann) == (["a", "bobs"], ["Cat"], False)
    assert await offered(world, ann, a) == (["bobs"], ["Bob", "Cat"], False)
    assert await offered(world, ann, dan) == (["far"], [], False)
    assert await offered(world, cat, dan) == ([], [], False)

    text = "@a @bobs @far @hidden @Cat @Dan @Ann @Bob"
    refs = [a.public_id, bobs.public_id, far.public_id, hidden.public_id, str(cat.id), str(dan.id), str(ann.id), str(bob.id)]
    sent = await world.do(messages.send_to_person, ann.id, bob.id, text, names=refs)
    assert called(sent) == [("agent", a.public_id, "a"), ("agent", bobs.public_id, "bobs"), ("user", str(cat.id), "Cat")]
    # Who is called hears nothing of it, and what stands there stays when they go.
    assert await world.do(reads.mentions, cat.id) == {} and await world.drain(a) == []
    await world.do(group_people.remove, ann.id, group.public_id, cat.id)
    assert await offered(world, ann, bob) == (["a", "bobs"], [], False)
    assert called(await world.do(lambda session: session.get_one(Message, sent.id))) == called(sent)


async def test_in_private_the_groups_of_both_too(world: World, ann: User, bob: User, group: Group, a: TestAgent) -> None:
    """A group is a name there and no more; in a group none can be called."""

    async def listed(user: User, other: User | TestAgent) -> list[str]:
        async def ask(session: Any) -> list[str]:
            partner = other if isinstance(other, User) else await session.get_one(Agent, other.id)
            return [one.public_id for one in (await mentions.beside(session, user.id, partner)).groups]

        return await world.do(ask)

    hers, his = await world.group(ann, "Hers", private=True), await world.group(bob, "His", private=True)
    cat = await world.user("cat", signed_in=True)
    open_to_all = await world.group(cat, "a")
    assert await listed(ann, bob) == [group.public_id] == await listed(bob, ann)
    assert await listed(ann, a) == [group.public_id]
    await say(world, bob, open_to_all, "hello")
    assert await listed(ann, bob) == [open_to_all.public_id, group.public_id]

    text = f"@{group.name} @Hers @His @a and @a"
    refs = [group.public_id, hers.public_id, his.public_id, open_to_all.public_id, a.public_id]
    named = [("group", group.public_id, group.name), ("group", open_to_all.public_id, "a"), ("agent", a.public_id, "a")]
    sent = await world.do(messages.send_to_person, ann.id, bob.id, text, names=refs)
    assert called(sent) == named
    turned = await world.do(messages.send_to_person, ann.id, bob.id, text, names=[a.public_id, open_to_all.public_id])
    assert [one[0] for one in called(turned)] == ["agent", "group"]
    # Nothing of it reaches the group, and who has the chat reads on what stood there.
    assert await world.drain(a) == [] and await world.do(reads.mentions, bob.id) == {}
    await world.do(groups.rename, cat.id, open_to_all.public_id, "b")
    await world.do(group_people.remove, ann.id, group.public_id, bob.id)
    assert called(await world.do(lambda session: session.get_one(Message, sent.id))) == named
    assert await listed(ann, bob) == [open_to_all.public_id]

    to_it = await world.do(messages.send_directly, ann.id, a.public_id, f"@{group.name}", names=[group.public_id])
    assert called(to_it) == named[:1]
    [item] = await world.drain(a)
    assert (item.text, item.mentions) == (f"@{group.name}", None)
    assert (await say(world, ann, group, f"@{group.name} @a", group.public_id, a.public_id)).mentions == [
        {"type": "agent", "id": a.public_id, "name": "a"}
    ]


async def test_an_agent_is_not_told_who_is_called_in_private(
    world: World, ann: User, bob: User, group: Group, a: TestAgent, b: TestAgent
) -> None:
    refs = [b.public_id, a.public_id, str(bob.id)]
    sent = await world.do(messages.send_directly, ann.id, a.public_id, "ask @b or @Bob, @a", names=refs)
    assert called(sent) == [("agent", b.public_id, "b"), ("user", str(bob.id), "Bob")]
    [item] = await world.drain(a)
    assert (item.text, item.mentions) == ("ask @b or @Bob, @a", None) and await world.drain(b) == []
    page = await world.do(history.private_page_for_agent, a.id, "user")
    assert page.items[0].mentions is None


async def test_in_private_a_public_group_counts_for_who_is_seen_there(world: World, ann: User, bob: User) -> None:
    cat = await world.user("cat", signed_in=True)
    first, second = await world.group(cat, "First"), await world.group(cat, "Second")
    one, two = await world.agent(cat, first, name="one"), await world.agent(cat, second, name="two")
    assert await offered(world, ann, bob) == ([], [], False)
    assert await offered(world, ann, cat) == (["one", "two"], [], True)
    assert await offered(world, ann, one) == ([], [], True)
    await say(world, bob, second, "hello")
    assert await offered(world, ann, bob) == (["two"], [], True)
    await world.agent(bob, first, name="bobs")
    assert await offered(world, ann, bob) == (["one", "two", "bobs"], [], True)
    never = await world.user("never")
    refs = [str(cat.id), str(never.id), two.public_id]
    sent = await world.do(messages.send_to_person, ann.id, bob.id, "@Cat @Never @two", names=refs)
    assert [one[1] for one in called(sent)] == [str(cat.id), two.public_id]


async def test_in_private_with_files(world: World, ann: User, bob: User, group: Group, a: TestAgent, b: TestAgent) -> None:
    for send, other in ((attachments.send_to_person, bob.id), (attachments.send_to_agent, b.public_id)):
        ids = [await world.hold(ann, name=name) for name in ("one.txt", "two.txt")]
        sent = await world.do(send, ann, other, ids, "@a these", names=[a.public_id])
        assert [called(message) for message in sent] == [[("agent", a.public_id, "a")], []]
