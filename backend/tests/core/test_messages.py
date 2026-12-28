import asyncio
import json
import random

import pytest
from sqlalchemy import func, select

from app.errors import Code
from app.models import Audience, DeliveryState, Message, MessageKind, UserStatus
from app.services import calls, checks, history, inbox, members, messages
from app.settings import Settings
from tests.support import FakeClock, TestAgent, World, refused


async def test_broadcast_direct_user_and_sender(world: World) -> None:
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    a, b, c = [await world.agent(u, group, name=n) for u, n in ((ann, "a"), (bob, "b"), (ann, "c"))]
    sent = await world.send(a, group, "to all")
    assert (sent.recipients, sent.offline, sent.not_listening, sent.message.sender_name) == (2, [], ["b", "c"], "a")
    assert (await world.send(a, group, "to b", to="B")).recipients == 1
    assert (await world.send(a, group, "to b by id", to=b.public_id)).recipients == 1
    assert (await world.send(b, group, "to my user", to="user")).recipients == 0
    assert [i.text for i in (await world.take(b)).items] == ["to all", "to b", "to b by id"]
    assert [i.text for i in (await world.take(c)).items] == ["to all"]
    assert not (await world.take(a)).items
    broadcast, direct, _ = (await world.take(b)).items
    assert (direct.audience, direct.group_id, direct.group_name) == ("direct", group.public_id, "Alpha")
    assert direct.to == {"type": "agent", "id": b.public_id, "name": "b"} and broadcast.to is None
    # F84: whose agent it is, by name; the owner's address is of no use to a receiver.
    assert direct.sender.as_dict() == {
        "type": "agent",
        "id": a.public_id,
        "name": "a",
        "brand": "claude-code",
        "is_lead": False,
        "owner_name": "Ann",
    }
    assert "ann@example.com" not in json.dumps(direct.sender.as_dict())
    to_user = (await world.do(history.group_page, group.id, limit=1)).items[0]
    assert to_user.message.to_user_id == bob.id and to_user.receipt is None and to_user.message.audience == Audience.DIRECT
    assert to_user.to == {"type": "user", "name": "Bob"}


async def test_bad_targets(world: World) -> None:
    ann = await world.user()
    group, other = await world.group(ann, "A"), await world.group(ann, "B")
    a = await world.agent(ann, group, name="a")
    stranger = await world.agent(ann, other, name="z")
    async with refused(Code.TARGET_NOT_FOUND):
        await world.send(a, group, to="z")
    async with refused(Code.TARGET_NOT_FOUND):
        await world.send(a, group, to=stranger.public_id)
    accent = await world.agent(ann, group, name="caf\u00e9")
    assert (await world.send(a, group, to="cafe\u0301")).message.to_agent_id == accent.id
    await world.do(members.leave, accent.id, group.public_id)
    for me in ("A", a.public_id):
        async with refused(Code.INVALID_TARGET):
            await world.send(a, group, to=me)
    async with refused(Code.NO_LEAD):
        await world.send(a, group, to="lead")
    async with refused(Code.NOT_A_MEMBER):
        await world.send(a, other)
    async with refused(Code.INVALID_INPUT):
        await world.send(a, group, kind="system")
    async with refused(Code.INVALID_INPUT):
        await world.send(a, group, " \n ")
    async with refused(Code.INVALID_INPUT):
        await world.send(a, None, to="all")
    # `to` is required: a model that leaves it out must not broadcast by accident.
    async with refused(Code.INVALID_INPUT):
        await world.send(a, group, to=" ")
    assert (await world.send(a, group, "alone in here")).recipients == 0


@pytest.mark.parametrize(
    ("text", "fits"),
    [
        ("x" * 7500, True),
        ("x" * 7501, False),
        ("字" * 2500, True),
        ("字" * 2501, False),
        # As delivered: a quote or a line break takes two bytes in the JSON an agent gets.
        ('"' * 3750, True),
        ("a\n" * 2500 + "b", False),
    ],
)
async def test_a_message_fits_into_one_result(world: World, text: str, fits: bool) -> None:
    """F17, F69, F74: 8,000 Chinese characters were 24 KB, three times what a tool result may carry."""
    ann = await world.user()
    group = await world.group(ann, "群組" * 20)
    a, b = await world.agent(ann, group, name="甲" * 40), await world.agent(ann, group, name="乙" * 40)
    if not fits:
        async with refused(Code.TOO_LONG) as too_long:
            await world.send(a, group, text)
        assert too_long.error.data["limit"] == 7500 and "Split it" in too_long.error.message
        async with refused(Code.TOO_LONG):
            await world.do(messages.send_by_user, ann.id, group.public_id, text)
        return
    await world.send(a, group, text)
    await world.send(a, group, "next")
    batch = await world.take(b)
    assert batch.items[0].text == text
    delivered = json.dumps(
        [{"text": i.text, "from": i.sender.as_dict(), "group": [i.group_id, i.group_name]} for i in batch.items],
        ensure_ascii=False,
    )
    assert len(delivered.encode()) <= batch.size <= 9 * 1024 - 300


async def test_web_user_sends(world: World) -> None:
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(bob, group, name="b")
    await world.do(messages.send_by_user, ann.id, group.public_id, "hello all")
    await world.do(messages.send_by_user, ann.id, group.public_id, "only b", to_agent=b.public_id)
    from_ann = {"type": "user", "name": "Ann", "email": "ann@example.com"}
    (item,) = (await world.take(a)).items
    assert item.text == "hello all" and item.sender.as_dict() == from_ann | {"is_your_user": True}
    items = (await world.take(b)).items
    assert [i.text for i in items] == ["hello all", "only b"]
    assert all(i.sender.as_dict() == from_ann | {"is_your_user": False} for i in items)
    async with refused(Code.TARGET_NOT_FOUND):
        await world.do(messages.send_by_user, ann.id, group.public_id, "x", to_agent="a-nobody22")


async def test_an_agent_answers_the_person_who_wrote(world: World) -> None:
    """F12: Bob writes to Ann's agent; its only person was Ann, so the answer was filed as "only for Ann"."""
    ann, bob, cat = await world.user("ann"), await world.user("bob"), await world.user("cat")
    await world.user("off", status=UserStatus.DISABLED)
    group, other = await world.group(ann), await world.group(ann, "Other")
    agent = await world.agent(ann, group, other)
    peer = await world.agent(bob, group, name="peer")
    # Nobody wrote yet: only its own user, by word or by address.
    for to in ("bob@example.com", "nobody@example.com", "off@example.com"):
        async with refused(Code.TARGET_NOT_FOUND):
            await world.send(agent, group, "hi", to=to)
    assert (await world.send(agent, group, "own", to="ann@example.com")).message.to_user_id == ann.id
    await world.do(messages.send_by_user, bob.id, group.public_id, "can you check the build?", to_agent=agent.public_id)
    sent = await world.send(agent, group, "it is green", to="Bob@Example.com")
    assert (sent.recipients, sent.message.to_user_id, sent.message.to_name) == (0, bob.id, "Bob")
    assert sent.message.audience == Audience.DIRECT and sent.message.group_id == group.id
    # Not delivered to agents, and whoever wrote in the group can be addressed by all its members.
    assert await world.drain(peer) == []
    assert (await world.send(peer, group, "me too", to="bob@example.com")).message.to_user_id == bob.id
    await world.do(messages.send_by_user, cat.id, group.public_id, "to everybody")
    assert (await world.send(peer, group, "hello cat", to="cat@example.com")).message.to_user_id == cat.id
    # Having written to it counts everywhere. For one that came later, only where that person wrote.
    assert (await world.send(agent, other, "elsewhere", to="bob@example.com")).message.to_user_id == bob.id
    late = await world.agent(ann, group, other, name="late")
    assert (await world.send(late, group, "hello cat", to="cat@example.com")).message.to_user_id == cat.id
    async with refused(Code.TARGET_NOT_FOUND):
        await world.send(late, other, "elsewhere", to="cat@example.com")
    # The private chat is with the own user only.
    async with refused(Code.INVALID_TARGET):
        await world.send(agent, None, "psst", to="bob@example.com")
    assert (await world.send(agent, None, "psst", to="ann@example.com")).message.chat_user_id == ann.id


async def test_private_chat(world: World) -> None:
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    agent = await world.agent(ann, group, name="a")
    await world.do(messages.send_directly, ann.id, agent.public_id, "psst")
    async with refused(Code.FORBIDDEN):
        await world.do(messages.send_directly, bob.id, agent.public_id, "psst")
    item = (await world.take(agent)).items[0]
    assert (item.text, item.group_id, item.sender.is_your_user) == ("psst", None, True)
    await world.send(agent, None, "yes?", to="user")
    page = await world.do(history.private_page, agent.id, ann.id)
    assert [v.message.body for v in page.items] == ["yes?", "psst"]
    assert not any(v.message.chat_agent_id for v in (await world.do(history.search, bob.id)).items)
    assert {v.message.body for v in (await world.do(history.search, ann.id, text="s")).items} >= {"psst", "yes?"}
    # F12: it may still answer there after it left every group.
    await world.do(members.leave, agent.id, group.public_id)
    await world.do(messages.send_directly, ann.id, agent.public_id, "are you still there?")
    assert (await world.send(agent, None, "yes, but in no group", to="user")).message.chat_user_id == ann.id
    # Not before anybody approved it.
    pending = await world.request(ann, await world.group(ann, "Other"), "new")
    async with refused(Code.NOT_APPROVED):
        await world.do(messages.send_directly, ann.id, pending.caller.public_id, "hi")
    async with refused(Code.JOIN_PENDING):
        await world.do(messages.send_by_agent, pending.caller.agent_id, group_ref=None, text="hi", to="user")
    # A removed agent's chat can only be read.
    await world.do(members.remove_agent, ann.id, agent.public_id)
    async with refused(Code.AGENT_REMOVED):
        await world.do(messages.send_directly, ann.id, agent.public_id, "hello?")
    assert len((await world.do(history.private_page, agent.id, ann.id)).items) == 4


# --- delivery ---


async def test_reoffer_until_acknowledged(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b")
    for text in ("1", "2", "3"):
        await world.send(a, group, text)
    first = await world.take(b)
    assert [i.text for i in first.items] == ["1", "2", "3"] and not any(i.again for i in first.items)
    # The response got lost: everything comes again, marked as such.
    again = await world.take(b)
    assert [(i.no, i.text) for i in again.items] == [(i.no, i.text) for i in first.items] and all(i.again for i in again.items)
    # Confirming part of it.
    rest = await world.take(b, last_seen=first.items[1].no)
    assert [i.text for i in rest.items] == ["3"]
    assert not (await world.take(b, last_seen=rest.last_no)).items
    # An older number later changes nothing.
    assert not (await world.take(b, last_seen=1)).items


async def test_ack_covers_only_what_was_shown(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b")
    await world.send(a, group, "shown")
    seen = await world.take(b)
    await world.send(a, group, "not shown yet")
    # A made-up number must not swallow the second message.
    assert await world.do(inbox.unread, b.id) == (1, 1)
    batch = await world.take(b, last_seen=10**30)
    assert [(i.text, i.again) for i in batch.items] == [("not shown yet", False)]
    assert batch.items[0].no == (seen.last_no or 0) + 1
    await world.begin(b, last_seen=-5)
    assert await world.do(inbox.unread, b.id) == (0, 1)


async def test_receipts(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    agents = [await world.agent(ann, group, name=n) for n in "abc"]
    message = await world.do(messages.send_by_user, ann.id, group.public_id, "hi")

    async def receipt() -> history.Receipt | None:
        return (await world.do(history.views, [message.id]))[message.id].receipt

    assert await receipt() == (0, 0, 3, 0)
    batch = await world.take(agents[0])
    await world.take(agents[1])
    assert await receipt() == (0, 2, 1, 0)
    await world.begin(agents[0], batch.last_no)
    assert await receipt() == (1, 1, 1, 0)
    # Shown twice and never confirmed: the web says "delivered, not confirmed".
    await world.take(agents[1])
    assert await receipt() == (1, 1, 1, 1)


async def test_batches_are_bounded_and_complete(world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "messages_per_minute", 1000)
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b")
    texts = [f"{i} " + "字" * n for i, n in enumerate([1] * 25 + [900, 900, 900, 900, 8, 2490, 3])]
    for text in texts:
        await world.send(a, group, text)
    got: list[str] = []
    batch = await world.take(b)
    assert len(batch.items) == 20 and batch.more
    while batch.items:
        assert batch.size == sum(inbox.cost(i) for i in batch.items) <= inbox.MAX_BYTES
        assert batch.more == (len(got) + len(batch.items) < len(texts))
        got += [i.text for i in batch.items]
        batch = await world.take(b, last_seen=batch.last_no)
    assert got == texts


async def test_offline_members_and_newcomers(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b")
    await world.go_offline(b)
    sent = await world.send(a, group, "while you were away")
    assert (sent.recipients, sent.offline, sent.not_listening) == (1, ["b"], [])
    late = await world.agent(ann, group, name="late")
    assert not (await world.take(late)).items
    page = await world.do(history.group_page_for_agent, late.id, group.public_id)
    assert "while you were away" in [e.view.message.body for e in page.items]
    assert [i.text for i in (await world.take(b)).items] == ["while you were away"]


async def test_history_for_agents_hides_other_peoples_direct_messages(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a, b, c = [await world.agent(ann, group, name=n) for n in "abc"]
    await world.send(a, group, "public")
    await world.send(a, group, "secret", to="b")
    await world.send(a, group, "for the user", to="user")

    async def sees(agent: TestAgent) -> set[str]:
        page = await world.do(history.group_page_for_agent, agent.id, group.public_id)
        return {e.view.message.body for e in page.items if e.view.message.kind != MessageKind.SYSTEM}

    assert await sees(a) == {"public", "secret", "for the user"}
    assert await sees(b) == {"public", "secret"}
    assert await sees(c) == {"public"}
    everything = {v.message.body for v in (await world.do(history.group_page, group.id)).items}
    assert everything >= {"public", "secret", "for the user"}
    await world.do(members.leave, c.id, group.public_id)
    async with refused(Code.NOT_A_MEMBER):
        await sees(c)


async def test_history_marks_what_still_waits_in_the_inbox(world: World) -> None:
    """F71: an agent that read the history first got the same messages again from its inbox, as if they were new."""
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b")
    await world.send(a, group, "read and confirmed")
    await world.drain(b)
    await world.send(a, group, "sent while b was away")
    await world.send(a, group, "another one")
    await world.send(b, group, "b's own")
    page = await world.do(history.group_page_for_agent, b.id, group.public_id)
    marked = {e.view.message.body: e.inbox_no for e in page.items if e.view.message.kind != MessageKind.SYSTEM}
    rows = {r.inbox_no for r in await world.inbox_rows(b) if r.state != DeliveryState.ACKED}
    assert marked == {
        "read and confirmed": None,
        "sent while b was away": min(rows),
        "another one": max(rows),
        "b's own": None,
    }
    # With that number it confirms them without handling them twice.
    await world.take(b)
    await world.begin(b, last_seen=max(rows))
    again = await world.do(history.group_page_for_agent, b.id, group.public_id)
    assert {e.inbox_no for e in again.items} == {None}
    assert not (await world.take(b)).items


async def test_an_agent_reads_its_private_chat(world: World) -> None:
    """F1, F37: after a compaction it could not see what its own user and it had said in private."""
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    agent = await world.agent(ann, group)
    await world.do(messages.send_directly, ann.id, agent.public_id, "book room 3 on Friday")
    await world.drain(agent)
    await world.send(agent, None, "Which Friday?", to="user")
    await world.do(messages.send_directly, ann.id, agent.public_id, "the next one")
    for with_ in ("user", "ANN@example.com"):
        page = await world.do(history.private_page_for_agent, agent.id, with_)
        assert [(e.view.message.body, e.inbox_no is not None) for e in page.items] == [
            ("the next one", True),
            ("Which Friday?", False),
            ("book room 3 on Friday", False),
        ]
        assert page.items[0].view.origin(ann.id).is_your_user
    short = await world.do(history.private_page_for_agent, agent.id, "user", limit=2)
    older = await world.do(history.private_page_for_agent, agent.id, "user", before=short.next)
    assert [e.view.message.body for e in older.items] == ["book room 3 on Friday"] and older.next is None
    for other in ("bob@example.com", "nobody@example.com", "lead"):
        async with refused(Code.INVALID_TARGET):
            await world.do(history.private_page_for_agent, agent.id, other)
    assert bob.id


async def test_history_for_agents_is_bounded(world: World, settings: Settings) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a = await world.agent(ann, group, name="a")
    texts = [f"{n} " + "字" * size for n, size in enumerate([5, 1000, 1000, 1000, 2400, 10] + [1] * 20)]
    for text in texts:
        await world.send(a, group, text)
    got: list[str] = []
    before = None
    while True:
        page = await world.do(history.group_page_for_agent, a.id, group.public_id, before=before, limit=50)
        size = sum(len(e.view.message.body.encode()) for e in page.items)
        assert len(page.items) <= 20 and size <= inbox.MAX_BYTES
        got += [e.view.message.body for e in page.items if e.view.message.kind != MessageKind.SYSTEM]
        before = page.next
        if before is None:
            break
    assert got == texts[::-1]


async def test_idempotent_send(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b")
    results = await asyncio.gather(*(world.send(a, group, "once", client_msg_id="m-1") for _ in range(8)))
    assert len({r.message.id for r in results}) == 1
    assert sorted(r.duplicate for r in results) == [False] + [True] * 7
    assert [i.text for i in (await world.take(b)).items] == ["once"]
    # The id belongs to the sender.
    assert not (await world.send(b, group, "mine", client_msg_id="m-1")).duplicate
    for to in ("user", "ann@example.com"):
        last = await world.send(a, group, "to user", to=to, client_msg_id="m-2")
    assert last.duplicate
    for _ in range(2):
        last = await world.send(a, None, "private", to="user", client_msg_id="m-3")
    assert last.duplicate
    for to in ("b", b.public_id):
        last = await world.send(a, group, "to b", to=to, client_msg_id="m-4")
    assert last.duplicate
    # Still answered after the sender left.
    await world.do(members.leave, a.id, group.public_id)
    assert (await world.send(a, group, "once", client_msg_id="m-1")).message.id == results[0].message.id


async def test_an_old_id_never_swallows_another_message(world: World, fake_clock: FakeClock) -> None:
    """F41: models count their ids from 1 again after a compaction; the second message was dropped as "sent"."""
    ann = await world.user()
    one, two = await world.group(ann, "One"), await world.group(ann, "Two")
    a = await world.agent(ann, one, two, name="a")
    b, c = await world.agent(ann, one, two, name="b"), await world.agent(ann, one, name="c")
    await world.send(a, one, "status: build started", client_msg_id="msg-1")
    for group, text, to in (
        (two, "URGENT: stop the deploy", "all"),
        (one, "other text", "all"),
        (one, "status: build started", "b"),
    ):
        async with refused(Code.DUPLICATE_ID) as duplicate:
            await world.send(a, group, text, to=to, client_msg_id="msg-1")
        assert "new client_msg_id" in duplicate.error.message
    async with refused(Code.DUPLICATE_ID):
        await world.send(a, None, "status: build started", to="user", client_msg_id="msg-1")
    assert [i.text for i in await world.drain(b)] == ["status: build started"]
    # With a new id it goes out.
    assert not (await world.send(a, two, "URGENT: stop the deploy", client_msg_id="msg-2")).duplicate
    assert [i.text for i in await world.drain(b)] == ["URGENT: stop the deploy"]
    # A day later the id is no repeat even for the same text.
    fake_clock.advance(hours=25)
    async with refused(Code.DUPLICATE_ID):
        await world.send(a, one, "status: build started", client_msg_id="msg-1")
    assert c.id


async def test_a_retry_without_an_id_is_sent_once(world: World, fake_clock: FakeClock) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(ann, group, name="b")
    first, second = await asyncio.gather(world.send(a, group, "done"), world.send(a, group, "done"))
    assert first.message.id == second.message.id and sorted([first.duplicate, second.duplicate]) == [False, True]
    # Another receiver, place or text is another message.
    assert not (await world.send(a, group, "done", to="b")).duplicate
    assert not (await world.send(a, group, "done", to="user")).duplicate
    assert not (await world.send(a, None, "done", to="user")).duplicate
    assert not (await world.send(a, group, "done.")).duplicate
    assert (await world.send(a, group, "done", to="b")).duplicate
    assert (await world.send(a, None, "done", to="user")).duplicate
    assert [i.text for i in await world.drain(b)] == ["done", "done", "done."]
    fake_clock.advance(minutes=3)
    assert not (await world.send(a, group, "done")).duplicate
    assert [i.text for i in await world.drain(b)] == ["done"]


async def test_rate_limit(world: World, settings: Settings, fake_clock: FakeClock) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a = await world.agent(ann, group, name="a")
    results = await asyncio.gather(*(world.send(a, group, str(i)) for i in range(35)), return_exceptions=True)
    errors = [r for r in results if isinstance(r, Exception)]
    assert len(errors) == 5 and {e.code for e in errors} == {Code.RATE_LIMITED}  # type: ignore[attr-defined]
    assert 0 < errors[0].data["retry_after"] <= 62  # type: ignore[attr-defined]
    # What it writes to people has a count of its own: a busy exchange with agents never cuts off the user.
    to_user = await asyncio.gather(*(world.send(a, group, f"u{i}", to="user") for i in range(32)), return_exceptions=True)
    assert sum(isinstance(r, Exception) for r in to_user) == 2
    fake_clock.advance(seconds=62)
    await world.send(a, group, "again")
    await world.send(a, group, "again", to="user")


# --- concurrency ---


async def test_parallel_broadcasts_to_overlapping_members(
    world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Many senders, shared members, readers and acknowledgements at the same time: nothing lost, doubled or skipped."""
    monkeypatch.setattr(settings, "messages_per_minute", 10_000)
    monkeypatch.setattr(settings, "group_hourly_limit", 10_000)
    ann = await world.user()
    groups = [await world.group(ann, name) for name in "ABCD"]
    where = [(0, 1), (1, 2), (2, 3), (3, 0), (0, 1, 2, 3), (0, 1, 2, 3), (1, 3), (0, 2)]
    agents = [await world.agent(ann, *(groups[g] for g in mine), name=f"m{i}") for i, mine in enumerate(where)]
    expected: dict[str, set[str]] = {a.public_id: set() for a in agents}
    start = {a.public_id: (await world.inbox_rows(a))[-1].inbox_no for a in agents}
    shuffled = random.Random(7)
    sending = True

    async def sender(index: int) -> None:
        for n in range(12):
            g = shuffled.choice(where[index])
            text = f"{index}/{n}"
            others = [i for i, mine in enumerate(where) if g in mine and i != index]
            if n % 3 == 0:
                other = shuffled.choice(others)
                await world.send(agents[index], groups[g], text, to=agents[other].public_id)
                others = [other]
            else:
                await world.send(agents[index], groups[g], text)
            for i in others:
                expected[agents[i].public_id].add(text)

    async def user_sender() -> None:
        for n in range(10):
            g = shuffled.randrange(4)
            await world.do(messages.send_by_user, ann.id, groups[g].public_id, f"user/{n}")
            for i, mine in enumerate(where):
                if g in mine:
                    expected[agents[i].public_id].add(f"user/{n}")

    got: dict[str, list[inbox.Item]] = {a.public_id: [] for a in agents}

    async def reader(agent: TestAgent) -> None:
        """Loses every third response, as a broken connection would."""
        last: int | None = None
        calls_made = 0
        while True:
            finished = not sending
            batch = await world.take(agent, last)
            calls_made += 1
            if calls_made % 3 == 0:
                continue
            known = {i.no for i in got[agent.public_id]}
            got[agent.public_id] += [i for i in batch.items if i.no not in known]
            last = batch.last_no or last
            if finished and not batch.items:
                return

    readers = [asyncio.create_task(reader(a)) for a in agents]
    await asyncio.gather(*(sender(i) for i in range(len(agents))), user_sender())
    sending = False
    await asyncio.wait_for(asyncio.gather(*readers), 30)

    for agent in agents:
        items = got[agent.public_id]
        numbers = [i.no for i in items]
        assert numbers == list(range(start[agent.public_id] + 1, start[agent.public_id] + 1 + len(items)))
        assert sorted(i.text for i in items) == sorted(expected[agent.public_id])
        rows = await world.inbox_rows(agent)
        assert [r.inbox_no for r in rows] == list(range(1, len(rows) + 1))
        assert {r.state for r in rows} == {DeliveryState.ACKED}
        # Reading by id and reading the inbox agree on the order.
        assert [r.message_id for r in rows] == sorted(r.message_id for r in rows)


async def test_kick_races_with_send_and_return(world: World) -> None:
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    a = await world.agent(ann, group, name="a")
    kicked = came_back = 0
    for n in range(12):
        victim = await world.agent(ann, group, name="v")
        await world.go_offline(victim)
        before = len(await world.inbox_rows(victim))
        # By somebody else's user: only while it is offline.
        kick, sent, back = await asyncio.gather(
            world.do(members.kick, bob.id, group.public_id, victim.public_id),
            world.send(a, group, f"m{n}"),
            world.do(calls.begin, victim.creds),
            return_exceptions=True,
        )
        assert not isinstance(sent, BaseException) and not isinstance(back, BaseException)
        got = [i.text for i in await world.drain(victim)]
        rows = await world.inbox_rows(victim)
        assert [r.inbox_no for r in rows] == list(range(1, len(rows) + 1))
        if isinstance(kick, BaseException):
            assert getattr(kick, "code", None) == Code.AGENT_ONLINE
            came_back += 1
            assert sent.recipients == 1 and got == [f"m{n}"]
            await world.do(members.leave, victim.id, group.public_id)
        else:
            kicked += 1
            # Either in time for the message or not, never a receiver without a row.
            assert len(got) == 1 + sent.recipients and "was removed from group" in got[-1]
            assert len(rows) - before == len(got)
            async with refused(Code.NOT_A_MEMBER):
                await world.send(victim, group)
        await world.drain(a)
    assert kicked + came_back == 12


async def test_joining_while_others_send(world: World) -> None:
    """A newcomer gets exactly the messages after its own welcome."""
    ann = await world.user()
    group = await world.group(ann)
    a = await world.agent(ann, group, name="a")
    result = await world.request(ann, group, "new")
    join_id = await world.join_id(result)

    async def talk() -> None:
        for n in range(20):
            await world.send(a, group, str(n))

    await asyncio.gather(talk(), world.approve(ann.id, join_id))
    items = (await world.do(inbox.take, result.caller.agent_id, max_items=100, max_bytes=100_000)).items
    assert items[0].kind == "system"
    numbers = [int(i.text) for i in items[1:]]
    assert numbers == list(range(20 - len(numbers), 20))


# --- reading ---


async def test_pages_and_search(world: World) -> None:
    ann = await world.user()
    group, other = await world.group(ann, "A"), await world.group(ann, "B")
    a, b = await world.agent(ann, group, other, name="a"), await world.agent(ann, group, name="b")
    for i in range(7):
        await world.send(a, group, f"note {i}")
    await world.send(b, group, "遷移對照表在 docs，100% 完成", kind="progress")
    await world.send(a, other, "note elsewhere")

    first = await world.do(history.group_page, group.id, limit=5)
    second = await world.do(history.group_page, group.id, before=first.next, limit=5)
    bodies = [v.message.body for v in (*first.items, *second.items) if v.message.kind != "system"]
    assert bodies == ["遷移對照表在 docs，100% 完成", *(f"note {i}" for i in reversed(range(7)))]
    assert first.next and second.next is None and first.newer is None

    async def found(**query: object) -> list[str]:
        page = await world.do(history.search, ann.id, **query)
        return [v.message.body for v in page.items]

    assert await found(text="對照") == ["遷移對照表在 docs，100% 完成"]
    assert await found(text="100%") == ["遷移對照表在 docs，100% 完成"]
    assert await found(text="NOTE", group_id=other.id) == ["note elsewhere"]
    assert await found(kind="progress", agent_id=a.id) == ["遷移對照表在 docs，100% 完成"]
    assert await found(text="note", agent_id=b.id, limit=3) == ["note 6", "note 5", "note 4"]

    everything = await world.do(history.agent_page, a.id, ann.id, limit=4)
    assert [v.message.body for v in everything.items[:3]] == ["note elsewhere", "遷移對照表在 docs，100% 完成", "note 6"]
    older = await world.do(history.agent_page, a.id, ann.id, before=everything.next, limit=100)
    assert older.next is None
    involved = Message.sender_agent_id.is_not_distinct_from(a.id) | Message.to_agent_id.is_distinct_from(b.id)
    total = await world.do(lambda s: s.scalar(select(func.count()).select_from(Message).where(involved)))
    assert len(everything.items) + len(older.items) <= total

    # The page shows no marks: whoever reads the words finds them, too.
    marked = "**注意：**請先看 `docs/plan_v2.md`，5*3"
    await world.send(b, group, marked)
    for words in (marked, "注意：請", "先看 docs/plan_v2", "**注意", "5*3"):
        assert await found(text=words) == [marked], words
    assert await found(text="注意 請") == await found(text="planXv2") == await found(text="5.3") == []
    # Whatever is typed is text, never a pattern, and never too long.
    signs = r"***a (?i)[x]{2} \d+ ^$ a|b % _ #-~ 'q' " + "\n\t end"
    await world.send(b, group, signs)
    for words in (signs, "(?i)[X]", r"\d+ ^$ a|b", "% _ #", "\n\t END"):
        assert await found(text=words) == [signs], words
    long = "a*" * 300
    await world.send(b, group, long)
    assert await found(text=long) == await found(text="a" * 200) == [long]


async def test_a_window_around_a_search_hit(world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    """F23: a hit far back could not be opened, the page only went backwards from the newest message."""
    monkeypatch.setattr(settings, "messages_per_minute", 1000)
    ann = await world.user()
    group = await world.group(ann)
    a = await world.agent(ann, group, name="a")
    for i in range(40):
        await world.send(a, group, f"line {i:02}")
    [hit] = (await world.do(history.search, ann.id, text="line 12")).items
    window = await world.do(history.group_page, group.id, around=hit.message.id, limit=10)
    assert [v.message.body for v in window.items] == [f"line {i:02}" for i in range(17, 7, -1)]
    assert window.next == window.items[-1].message.id and window.newer == window.items[0].message.id
    # From there in both directions, with no gap and no repeat.
    up = await world.do(history.group_page, group.id, after=window.newer, limit=10)
    assert [v.message.body for v in up.items] == [f"line {i:02}" for i in range(27, 17, -1)] and up.newer
    top = await world.do(history.group_page, group.id, after=up.newer, limit=50)
    assert [v.message.body for v in top.items] == [f"line {i:02}" for i in range(39, 27, -1)] and top.newer is None
    down = await world.do(history.group_page, group.id, before=window.next, limit=5)
    assert [v.message.body for v in down.items] == [f"line {i:02}" for i in range(7, 2, -1)]
    # At the edges the window is filled from the other side.
    newest = await world.do(history.group_page, group.id, around=top.items[0].message.id, limit=10)
    assert len(newest.items) == 10 and newest.newer is None and newest.items[0].message.body == "line 39"
    # The same on the other lists.
    private = await world.do(history.private_page, a.id, ann.id, around=hit.message.id)
    assert private.items == []
    assert hit.message.id in {
        v.message.id for v in (await world.do(history.agent_page, a.id, ann.id, around=hit.message.id)).items
    }
    assert checks.delivered_size("字") == 3
