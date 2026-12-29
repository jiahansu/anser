"""A person replies to one certain message (doc/architecture.md, section 4): what can be answered, what the agent that gets it is
told of the original, and that nobody learns more by it than the conversation shows."""

from typing import Any
from uuid import UUID, uuid4

import pytest

from app.errors import Code, DomainError
from app.models import Group, Message, MessageKind, User
from app.services import attachments, checks, files, history, inbox, messages, questions, replies
from tests.support import TestAgent, World, refused


@pytest.fixture
async def ann(world: World) -> User:
    return await world.user("ann")


@pytest.fixture
async def group(world: World, ann: User) -> Group:
    return await world.group(ann)


@pytest.fixture
async def a(world: World, ann: User, group: Group) -> TestAgent:
    return await world.agent(ann, group, name="a")


@pytest.fixture
async def b(world: World, ann: User, group: Group, a: TestAgent) -> TestAgent:
    agent = await world.agent(ann, group, name="b")
    await world.drain(a)
    await world.drain(agent)
    return agent


async def answer(
    world: World, user: User, group: Group, to: UUID | None, text: str = "Yes.", agent: str | None = None
) -> Message:
    return await world.do(messages.send_by_user, user.id, group.public_id, text, to_agent=agent, reply_to=to)


async def quoted(world: World, agent: TestAgent) -> dict[str, Any] | None:
    """Of the one message that waits for it; confirmed."""
    [item] = await world.drain(agent)
    return item.reply_to


async def read_whole(world: World, agent: TestAgent, facts: dict[str, Any]) -> str:
    """As the agent does it with the arguments it was given: the original alone."""
    asked = facts["whole"]["read_history"]
    read = history.group_page_for_agent if "group" in asked else history.private_page_for_agent
    place = asked.get("group") or asked["with"]
    page = await world.do(read, agent.id, place, before=UUID(asked["before"]), limit=asked["limit"])
    [entry] = page.items
    return entry.view.message.body


async def test_the_agent_is_told_which_message(world: World, ann: User, group: Group, a: TestAgent, b: TestAgent) -> None:
    first = (await world.send(a, group, "41 passed, 2 failed.", to="user")).message
    await world.send(a, group, "Something else.")
    await world.drain(b)
    await answer(world, ann, group, first.id, agent=a.public_id)
    assert await quoted(world, a) == {"from": "you", "sent_at": first.created_at, "text": "41 passed, 2 failed."}
    # Without a reply there is nothing said of one.
    await answer(world, ann, group, None)
    assert await quoted(world, a) is None
    assert await quoted(world, b) is None

    # What a person said, and what another agent said: who that was.
    said = await answer(world, ann, group, None, "Only the tests of refunds, please.")
    await world.drain(a)
    await world.drain(b)
    bob = await world.user("bob")
    await answer(world, bob, group, said.id)
    mine = {"type": "user", "name": "Ann", "email": "ann@example.com", "is_your_user": True}
    assert await quoted(world, a) == {"from": mine, "sent_at": said.created_at, "text": said.body}
    await world.drain(b)
    theirs = (await world.send(b, group, "Done.")).message
    await world.drain(a)
    await answer(world, ann, group, theirs.id)
    assert await quoted(world, a) == {
        "from": {"type": "agent", "id": b.public_id, "name": "b"},
        "sent_at": theirs.created_at,
        "text": "Done.",
    }


async def test_what_can_be_answered(world: World, ann: User, group: Group, a: TestAgent, b: TestAgent) -> None:
    other = await world.group(ann, "Other")
    elsewhere = await answer(world, ann, other, None)
    private = await world.do(messages.send_directly, ann.id, a.public_id, "Between us.")
    system = (await world.do(history.group_page, group.id)).items[-1].message
    assert system.kind == MessageKind.SYSTEM
    await world.do(messages.announce_by_user, ann.id, group.public_id, "Freeze on Friday.", None)
    news = (await world.do(history.group_page, group.id)).items[0].message
    assert news.kind == MessageKind.ANNOUNCEMENT
    before = len((await world.do(history.group_page, group.id)).items)
    for wrong in (elsewhere.id, private.id, system.id, news.id, uuid4()):
        async with refused(Code.MESSAGE_NOT_FOUND):
            await answer(world, ann, group, wrong)
        if wrong != private.id:
            async with refused(Code.MESSAGE_NOT_FOUND):
                await world.do(messages.send_directly, ann.id, a.public_id, "x", reply_to=wrong)
    # The private chat is that of the two: with another agent, or for another person, there is no such message.
    async with refused(Code.MESSAGE_NOT_FOUND):
        await world.do(messages.send_directly, ann.id, b.public_id, "x", reply_to=private.id)
    assert len((await world.do(history.group_page, group.id)).items) == before
    # A reply can be answered, too; of the first one it says nothing.
    one = await answer(world, ann, group, None, "one")
    two = await answer(world, ann, group, one.id, "two")
    await world.drain(a)
    await answer(world, ann, group, two.id, "three")
    facts = await quoted(world, a)
    assert facts and facts["text"] == "two" and "reply_to" not in facts


@pytest.mark.parametrize("text", ["字" * 2500, "a" * 7500, "a" + "\n" * 3000 + "b", '"' * 3000])
async def test_a_long_original_is_cut_and_can_be_read(
    world: World, ann: User, group: Group, a: TestAgent, b: TestAgent, text: str
) -> None:
    said = await answer(world, ann, group, None, text)
    await answer(world, ann, group, None, "later")
    await world.drain(a)
    await world.drain(b)
    await answer(world, ann, group, said.id, "short")
    facts = await quoted(world, a)
    assert facts and facts["text"] == said.body[: replies.MAX_QUOTE] + "…"
    assert await read_whole(world, a, facts) == said.body

    # Beside the longest text there is no room for a quote: where to read it still is.
    await world.drain(b)
    await answer(world, ann, group, said.id, "字" * (checks.MAX_BODY_BYTES // 3))
    batch = await world.take(a)
    [item] = batch.items
    assert item.reply_to and batch.size == inbox.cost(item)
    assert len(item.reply_to.get("text", "")) < replies.MAX_QUOTE // 2
    assert await read_whole(world, a, item.reply_to) == said.body


async def test_words_to_somebody_else_stay_with_them(world: World, ann: User, group: Group, a: TestAgent, b: TestAgent) -> None:
    """`read_history` hides from an agent what was said to one other member; a quote does not get around that."""
    to_a = await answer(world, ann, group, None, "Only for a.", agent=a.public_id)
    to_ann = (await world.send(a, group, "Only for my user.", to="user")).message
    for original, receiver in (
        (to_a, {"type": "agent", "id": a.public_id, "name": "a"}),
        (to_ann, {"type": "user", "name": "Ann"}),
    ):
        await world.drain(a)
        reply = await answer(world, ann, group, original.id)
        facts = await quoted(world, b)
        assert facts and facts["to"] == receiver and facts["text_left_out"] is True and not {"text", "whole"} & facts.keys()
        assert original.body not in str(facts)
        # Those two read it.
        own = await quoted(world, a)
        assert own and own["text"] == original.body
        for agent, sees in ((a, True), (b, False)):
            page = await world.do(history.group_page_for_agent, agent.id, group.public_id)
            entry = next(entry for entry in page.items if entry.view.message.id == reply.id)
            assert entry.reply_to and ("text" in entry.reply_to) is sees


async def test_in_the_private_chat(world: World, ann: User, group: Group, a: TestAgent, b: TestAgent) -> None:
    said = (await world.send(a, None, "字" * 300, to="user")).message
    await world.do(messages.send_directly, ann.id, a.public_id, "Something else.")
    await world.drain(a)
    await world.do(messages.send_directly, ann.id, a.public_id, "Go on.", reply_to=said.id)
    facts = await quoted(world, a)
    assert facts and facts["from"] == "you" and facts["whole"]["read_history"]["with"] == "user"
    assert await read_whole(world, a, facts) == said.body

    # An agent without a session has a chat with each person, whom it knows by the address.
    hermes = await world.standing(await world.user("root", admin=True), group)
    bob = await world.user("bob")
    first = await world.do(messages.send_directly, bob.id, hermes.public_id, "字" * 300)
    await world.drain(hermes)
    await world.do(messages.send_directly, bob.id, hermes.public_id, "This one.", reply_to=first.id)
    facts = await quoted(world, hermes)
    assert facts and facts["from"] == {"type": "user", "name": "Bob", "email": "bob@example.com", "is_your_user": False}
    assert facts["whole"]["read_history"]["with"] == "bob@example.com"
    assert await read_whole(world, hermes, facts) == first.body
    async with refused(Code.MESSAGE_NOT_FOUND):
        await world.do(messages.send_directly, ann.id, hermes.public_id, "x", reply_to=first.id)


async def test_a_question_and_a_file(world: World, ann: User, group: Group, a: TestAgent, b: TestAgent) -> None:
    asked = await world.do(questions.ask, a.id, "Are negative amounts allowed?", group_ref=group.public_id)
    row = (await world.do(history.group_page, group.id)).items[0].message
    assert row.question_id
    await answer(world, ann, group, row.id, "Wait with that.")
    facts = await quoted(world, a)
    assert facts and (facts["from"], facts["question_id"], facts["text"]) == ("you", asked.public_id, row.body)
    # To another agent the number of the question is of no use.
    facts = await quoted(world, b)
    assert facts and "question_id" not in facts

    file = await world.file(a, group, name="log.txt", note="The log.")
    message = (await world.do(history.group_page, group.id)).items[0].message
    await world.drain(b)
    await answer(world, ann, group, message.id)
    facts = await quoted(world, b)
    assert facts and (facts["file"], facts["text"]) == ({"file_id": file.public_id, "name": "log.txt"}, "The log.")
    # Gone: its name is what is left of it.
    await world.do(files.delete_by_user, ann, file.public_id)
    await world.drain(a)
    await answer(world, ann, group, message.id)
    facts = await quoted(world, b)
    assert facts and facts["file"] == {"name": "log.txt", "gone": "deleted"}


async def test_a_file_that_an_agent_without_a_session_was_not_sent(world: World, ann: User, group: Group, b: TestAgent) -> None:
    """It gets files as it gets messages: only what was addressed to it. The quote offers it no other."""
    hermes = await world.standing(await world.user("root", admin=True), group)
    for_all = await world.file(b, group, name="log.txt")
    for_it = await world.file(b, group, name="own.txt", to=hermes.public_id)
    its_own = await world.file(hermes, group, name="answer.txt")
    ids = {row.message.file_id: row.message.id for row in (await world.do(history.group_page, group.id)).items}
    for file, told in (
        (for_all, {"name": "log.txt", "not_sent_to_you": True}),
        (for_it, {"file_id": for_it.public_id, "name": "own.txt"}),
        (its_own, {"file_id": its_own.public_id, "name": "answer.txt"}),
    ):
        await world.drain(hermes)
        reply = await answer(world, ann, group, ids[file.id], agent=hermes.public_id)
        facts = await quoted(world, hermes)
        assert facts and facts["file"] == told
        # What it says is what happens.
        try:
            await world.do(files.link, hermes.id, file.public_id)
        except DomainError as error:
            assert error.code == Code.FILE_NOT_FOUND and "file_id" not in told
        else:
            assert "file_id" in told
        page = await world.do(history.group_page_for_agent, hermes.id, group.public_id)
        entry = next(entry for entry in page.items if entry.view.message.id == reply.id)
        assert entry.reply_to and entry.reply_to["file"] == told
    # A session agent of the group gets each.
    await world.drain(b)
    await answer(world, ann, group, ids[its_own.id], agent=b.public_id)
    facts = await quoted(world, b)
    assert facts and facts["file"]["file_id"] == its_own.public_id


async def test_of_several_files_the_first_is_the_reply(world: World, ann: User, group: Group, a: TestAgent, b: TestAgent) -> None:
    said = (await world.send(a, group, "Show me.")).message
    held = [await world.hold(ann, name=name) for name in ("one.txt", "two.txt")]
    sent = await world.do(attachments.send_to_group, ann, group.public_id, held, "Here.", reply_to=said.id)
    assert [(m.reply_to_id, m.body) for m in sent] == [(said.id, "Here."), (None, "")]
    items = await world.drain(a)
    assert [item.reply_to and item.reply_to["text"] for item in items] == ["Show me.", None]
    # Asked again after a lost answer: the same. As a reply to another message it is another one, and the files are spent.
    again = await world.do(attachments.send_to_group, ann, group.public_id, held, "Here.", reply_to=said.id)
    assert [m.id for m in again] == [m.id for m in sent]
    for other in (None, sent[1].id):
        async with refused(Code.FILE_NOT_FOUND):
            await world.do(attachments.send_to_group, ann, group.public_id, held, "Here.", reply_to=other)
    # A text too long for a note goes first, as the message that answers.
    held = [await world.hold(ann)]
    sent = await world.do(attachments.send_to_group, ann, group.public_id, held, "字" * 700, reply_to=said.id)
    assert [(m.kind, m.reply_to_id) for m in sent] == [("message", said.id), ("file", None)]


async def test_an_agent_that_was_given_the_message_again_has_the_same(
    world: World, ann: User, group: Group, a: TestAgent, b: TestAgent
) -> None:
    said = (await world.send(a, group, "Which one?")).message
    await answer(world, ann, group, said.id)
    first = (await world.take(a)).items
    again = (await world.take(a)).items
    assert first[0].reply_to and again[0].reply_to == first[0].reply_to
    read = await world.do(inbox.reread, a.id, [first[0].no])
    assert read.items[0].reply_to == first[0].reply_to


async def test_a_batch_read_again_stays_within_the_limit(world: World, ann: User, group: Group, b: TestAgent) -> None:
    """The quotes are part of its size, also when more is told of the group by then: to a newcomer, whose client polls again."""
    said = await answer(world, ann, group, None, "字" * 1000)
    asked = await world.request(ann, group, "newcomer")
    await world.approve(ann.id, await world.join_id(asked))
    for number in range(inbox.MAX_ITEMS):
        await answer(world, ann, group, said.id, f"{number} " + "字" * 60)
    first = await world.do(inbox.take, asked.caller.agent_id)
    assert first.more and len(first.items) > 2 and first.items[0].fields and first.items[-1].reply_to
    await world.do(messages.announce_by_user, ann.id, group.public_id, "字" * 500, None)
    read = await world.do(inbox.reread, asked.caller.agent_id, [item.no for item in first.items])
    assert [item.reply_to for item in read.items] == [item.reply_to for item in first.items]
    assert read.size == sum(inbox.cost(item) for item in read.items) <= inbox.MAX_BYTES
