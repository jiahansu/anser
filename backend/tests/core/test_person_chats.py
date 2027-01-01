"""The private chat of two people (doc/architecture.md, section 4): who can begin one, what goes into it, what it
leaves alone."""

import asyncio
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError

from app.errors import Code, DomainError
from app.events import EventHub, Hint, HintType
from app.models import Delivery, Message, PersonChat, User, UserStatus
from app.services import access, attachments, files, history, messages, people, reads, users
from app.services.access import Person
from app.settings import Settings
from tests.core.test_events import drain
from tests.support import FakeClock, World, refused


@pytest.fixture
async def ann(world: World) -> User:
    return await world.user("ann", signed_in=True)


@pytest.fixture
async def bob(world: World) -> User:
    return await world.user("bob", signed_in=True)


async def say(world: World, sender: User, to: User, said: str = "hello", reply_to: UUID | None = None) -> Message:
    return await world.do(messages.send_to_person, sender.id, to.id, said, reply_to=reply_to)


async def chat_of(world: World, one: User, other: User) -> PersonChat | None:
    return (await world.do(access.find_person, Person(one.id), other.id))[1]


async def read(world: World, me: User, other: User, message: Message) -> None:
    await world.do(reads.mark_person_chat, me.id, await chat_of(world, me, other), message.id)


async def rows(world: World, model: type) -> int:
    return await world.do(lambda s: s.scalar(select(func.count()).select_from(model))) or 0


async def test_two_people_have_one_chat(world: World, ann: User, bob: User) -> None:
    assert await chat_of(world, ann, bob) is None
    first = await say(world, ann, bob, "Lunch?")
    second = await say(world, bob, ann, "At noon.")
    assert first.person_chat_id == second.person_chat_id and await rows(world, PersonChat) == 1
    assert (first.sender_name, first.to_user_id, first.to_name) == ("Ann", bob.id, "Bob")
    for one, other in ((ann, bob), (bob, ann)):
        page = await world.do(history.person_page, await chat_of(world, one, other))
        assert [view.message.body for view in page.items] == ["At noon.", "Lunch?"]
    # Nobody has to do anything about it, and no agent gets it.
    assert await rows(world, Delivery) == 0


async def test_both_begin_it_in_the_same_moment(world: World, ann: User, bob: User) -> None:
    sent = await asyncio.gather(*(say(world, one, other) for one, other in ((ann, bob), (bob, ann)) for _ in range(3)))
    assert len({message.person_chat_id for message in sent}) == 1 == await rows(world, PersonChat)


async def test_whom_one_can_write_to(world: World, ann: User, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    """Everybody who can read it: an active account that somebody has signed in with. The others are not there."""
    never = await world.user("never")
    waiting = [await world.user(s, status=UserStatus(s), signed_in=True) for s in ("pending", "rejected", "disabled")]
    for nobody in (never, *waiting, ann):
        async with refused(Code.USER_NOT_FOUND):
            await say(world, ann, nobody)
    async with refused(Code.USER_NOT_FOUND):
        await world.do(messages.send_to_person, ann.id, uuid4(), "hello")
    assert await rows(world, PersonChat) == 0
    assert await world.do(people.find, ann.id, writable=True) == []
    assert [one.id for one in await world.do(people.find, ann.id)] == [never.id]
    monkeypatch.setattr(settings, "dev_login", True)
    await world.do(users.sign_in_dev, never.email)
    assert [one.id for one in await world.do(people.find, ann.id, writable=True)] == [never.id]
    await say(world, ann, never)


async def test_a_disabled_account_keeps_what_was_said(world: World, ann: User, bob: User) -> None:
    boss = await world.user("boss", admin=True)
    said = await say(world, ann, bob)
    await world.do(users.decide, boss.id, bob.id, "disable")
    async with refused(Code.PERSON_DISABLED):
        await say(world, ann, bob, "Are you there?")
    other, chat = await world.do(access.find_person, Person(ann.id), bob.id)
    assert other.status == "disabled" and [v.message.id for v in (await world.do(history.person_page, chat)).items] == [said.id]
    await world.do(users.decide, boss.id, bob.id, "enable")
    await say(world, ann, bob, "Welcome back.")


async def test_disabled_while_somebody_writes(world: World, ann: User, bob: User) -> None:
    """Looked at again once the chat is held: the account may have ended in between."""
    boss = await world.user("boss", admin=True)
    await say(world, ann, bob)
    async with world.db.transaction() as session:
        await session.execute(select(PersonChat).with_for_update())
        late = asyncio.ensure_future(say(world, ann, bob, "Are you there?"))
        await world.somebody_waits_for_a_lock()
        await world.do(users.decide, boss.id, bob.id, "disable")
    [end] = await asyncio.gather(late, return_exceptions=True)
    assert isinstance(end, DomainError) and end.code == Code.PERSON_DISABLED


async def test_a_new_chat_counts_against_the_limit(
    world: World, ann: User, bob: User, settings: Settings, monkeypatch: pytest.MonkeyPatch, fake_clock: FakeClock
) -> None:
    monkeypatch.setattr(settings, "new_chats_per_hour", 2)
    others = [await world.user(f"other{n}", signed_in=True) for n in range(3)]
    for other in others[:2]:
        await say(world, ann, other)
    async with refused(Code.RATE_LIMITED):
        await say(world, ann, others[2])
    # Not in a chat that is there, not for anybody else, and not for what was refused.
    for _ in range(3):
        await say(world, ann, others[0])
    await say(world, others[2], ann)
    await say(world, ann, others[2])
    async with refused(Code.RATE_LIMITED):
        await say(world, ann, bob)
    fake_clock.advance(minutes=61)
    async with refused(Code.MESSAGE_NOT_FOUND):
        await say(world, ann, bob, reply_to=uuid4())
    for other in (bob, await world.user("late", signed_in=True)):
        await say(world, ann, other)


async def test_one_chat_begun_twice_at_once_counts_once(
    world: World, ann: User, bob: User, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "new_chats_per_hour", 1)
    sent = await asyncio.gather(*(say(world, ann, bob, f"{n}") for n in range(3)))
    assert len({message.person_chat_id for message in sent}) == 1
    cat = await world.user("cat", signed_in=True)
    async with refused(Code.RATE_LIMITED):
        await say(world, ann, cat)
    # Nothing of what was refused is left: whoever begins it now is counted for it.
    async with world.db.transaction() as session:
        assert len((await session.scalars(select(PersonChat))).all()) == 1


async def test_a_reply_answers_a_message_of_the_same_chat(world: World, ann: User, bob: User) -> None:
    cat = await world.user("cat", signed_in=True)
    first = await say(world, ann, bob, "Lunch?")
    assert (await say(world, bob, ann, "Yes.", first.id)).reply_to_id == first.id
    group = await world.group(ann)
    agent = await world.agent(ann, group)
    elsewhere = [
        await say(world, ann, cat),
        await world.do(messages.send_by_user, ann.id, group.public_id, "to all"),
        await world.do(messages.send_directly, ann.id, agent.public_id, "in private"),
    ]
    for message in elsewhere:
        async with refused(Code.MESSAGE_NOT_FOUND):
            await say(world, ann, bob, "?", message.id)
    for send, place in ((messages.send_by_user, group.public_id), (messages.send_directly, agent.public_id)):
        async with refused(Code.MESSAGE_NOT_FOUND):
            await world.do(send, ann.id, place, "?", reply_to=first.id)


async def test_read_up_to_and_unread(world: World, ann: User, bob: User) -> None:
    cat = await world.user("cat", signed_in=True)
    first, second = await say(world, ann, bob, "one"), await say(world, ann, bob, "two")
    await say(world, cat, bob, "three")
    assert await world.do(reads.unread_counts, bob.id) == {ann.id: 2, cat.id: 1}
    assert await world.do(reads.unread_counts, ann.id) == {}
    await read(world, bob, ann, first)
    assert await world.do(reads.unread_counts, bob.id) == {ann.id: 1, cat.id: 1}
    await read(world, bob, ann, second)
    # Forwards only.
    await read(world, bob, ann, first)
    chat = await chat_of(world, ann, bob)
    assert chat and (chat.read_by(bob.id), chat.read_by(ann.id)) == (second.id, None)
    assert await world.do(reads.unread_counts, bob.id) == {cat.id: 1}
    for other, message in ((cat, first), (await world.user("dan", signed_in=True), first)):
        async with refused(Code.MESSAGE_NOT_FOUND):
            await read(world, bob, other, message)


async def test_the_newest_of_each_chat(world: World, ann: User, bob: User) -> None:
    cat = await world.user("cat", signed_in=True)
    await say(world, ann, bob, "one")
    last = await say(world, bob, ann, "two")
    of_cat = await say(world, cat, ann, "three")
    assert (await world.do(history.newest_ids, ann.id)).people == {bob.id: last.id, cat.id: of_cat.id}
    assert (await world.do(history.newest_ids, bob.id)).people == {ann.id: last.id}


async def test_who_is_told(world: World, hub: EventHub, ann: User, bob: User) -> None:
    boss = await world.user("boss", admin=True)
    with (
        hub.browser(ann.id, active=True) as for_ann,
        hub.browser(bob.id, active=True) as for_bob,
        hub.browser(boss.id, active=True) as for_boss,
    ):
        for stream in (for_ann, for_bob, for_boss):
            await drain(stream)
        sent = await say(world, ann, bob)
        # Each by the other one: that is where the page finds the chat.
        assert await drain(for_ann) == [Hint(HintType.MESSAGE, id=str(sent.id), person_id=str(bob.id))]
        assert await drain(for_bob) == [Hint(HintType.MESSAGE, id=str(sent.id), person_id=str(ann.id))]
        for _ in range(2):
            await read(world, bob, ann, sent)
        # Once: the second time nothing moved.
        assert await drain(for_ann) == [Hint(HintType.PERSON, person_id=str(bob.id))]
        assert await drain(for_bob) == [Hint(HintType.CHATS)]
        assert await drain(for_boss) == []


async def test_files_and_who_deletes_them(world: World, ann: User, bob: User) -> None:
    boss = await world.user("boss", admin=True)
    held = [await world.hold(ann, name=name) for name in ("one.txt", "two.txt")]
    sent = await world.do(attachments.send_to_person, ann, bob.id, held, "Both.")
    assert [(m.kind, m.body, m.person_chat_id == sent[0].person_chat_id) for m in sent] == [
        ("file", "Both.", True),
        ("file", "", True),
    ]
    # After a lost answer: the same ones, and not in another chat.
    again = await world.do(attachments.send_to_person, ann, bob.id, held, "Both.")
    assert [m.id for m in again] == [m.id for m in sent]
    cat = await world.user("cat", signed_in=True)
    for other in (cat, bob):
        mine = ann if other is cat else bob
        async with refused(Code.FILE_NOT_FOUND):
            await world.do(attachments.send_to_person, mine, cat.id, held, "Both.")
    for who, code in ((bob, Code.FORBIDDEN), (boss, Code.FILE_NOT_FOUND), (cat, Code.FILE_NOT_FOUND)):
        async with refused(code):
            await world.do(files.delete_by_user, who, held[0])
    await world.do(files.delete_by_user, ann, held[0])


async def test_it_starts_no_groups_hour_anew(
    world: World, ann: User, bob: User, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A person who writes in a group lets its agents go on. This is nowhere."""
    monkeypatch.setattr(settings, "group_hourly_limit", 3)
    group = await world.group(ann)
    agent = await world.agent(ann, group, name="a")
    await world.agent(ann, group, name="b")
    for number in range(2):
        await world.send(agent, group, str(number))
    await say(world, ann, bob)
    await world.send(agent, group, "the third")
    assert (await world.reload(group)).paused_at


PLACES = {
    "an agent writes": "sender_type = 'agent', sender_user_id = NULL, sender_email = NULL",
    "to nobody": "to_user_id = NULL",
    "to oneself": "to_user_id = sender_user_id",
    "to an agent": "to_agent_id = (SELECT id FROM agents)",
    "to all": "audience = 'group'",
    "a question": "kind = 'question'",
    "a notice": "kind = 'system'",
    "in a group too": "group_id = (SELECT id FROM groups)",
    "with an agent too": "chat_agent_id = (SELECT id FROM agents), chat_user_id = sender_user_id",
    "nowhere": "person_chat_id = NULL",
}


@pytest.mark.parametrize("change", PLACES.values(), ids=PLACES)
async def test_the_table_takes_nothing_else(world: World, ann: User, bob: User, change: str) -> None:
    await world.agent(ann, await world.group(ann))
    said = await say(world, ann, bob)
    with pytest.raises(IntegrityError, match=r"ck_messages_(place|between_people)"):
        await world.do(lambda s: s.execute(text(f"UPDATE messages SET {change} WHERE id = '{said.id}'")))


async def test_news_go_forwards_only(world: World, hub: EventHub, ann: User) -> None:
    async def seen() -> str | None:
        return (await world.reload(ann)).news_seen

    assert await seen() is None
    with hub.browser(ann.id, active=True) as for_ann:
        await drain(for_ann)
        for version, after, told in (
            ("1.9.0", "1.9.0", 1),
            ("1.10.0", "1.10.0", 1),
            ("1.9.9", "1.10.0", 0),
            ("1.10.0", "1.10.0", 0),
        ):
            await world.do(users.see_news, ann.id, version)
            assert await seen() == after and len(await drain(for_ann)) == told
    for wrong in ("", "1.3", "v1.3.0", "1.3.0\n", "1.3.0-rc1", "1.99999.0"):
        async with refused(Code.INVALID_INPUT):
            await world.do(users.see_news, ann.id, wrong)


async def test_files_end_as_anywhere(world: World, ann: User, bob: User, fake_clock: FakeClock, settings: Settings) -> None:
    [sent] = await world.do(attachments.send_to_person, ann, bob.id, [await world.hold(ann)], "")
    fake_clock.advance(seconds=timedelta(hours=settings.file_ttl_hours, minutes=1).total_seconds())
    await world.sweep()
    page = await world.do(history.person_page, await chat_of(world, ann, bob))
    assert [(view.message.id, view.file.state) for view in page.items if view.file] == [(sent.id, "expired")]
