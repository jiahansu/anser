"""The owner of a group, a person, and what its lead, an agent, may and has to do for them (section 5)."""

import pytest
from sqlalchemy import select

from app import texts
from app.errors import Code
from app.models import Agent, Group, OpLog, User
from app.services import attachments, groups, history, leads, members, messages, questions, sharing, users
from app.settings import Settings
from tests.support import TestAgent, World, refused


async def owner(world: World, group: Group) -> str | None:
    async with world.db.transaction() as session:
        found = await leads.owner_of(session, await session.get_one(Group, group.id))
        return found.email if found else None


async def disable(world: World, *who: User) -> None:
    boss = await world.user(f"boss-{who[0].display_name.lower()}", admin=True)
    for user in who:
        await world.do(users.decide, boss.id, user.id, "disable")


@pytest.fixture
async def ann(world: World) -> User:
    return await world.user()


@pytest.fixture
async def bob(world: World) -> User:
    return await world.user("bob")


@pytest.fixture
async def group(world: World, ann: User) -> Group:
    """Ann's."""
    return await world.group(ann)


@pytest.fixture
async def chief(world: World, ann: User, bob: User, group: Group) -> TestAgent:
    """Bob's agent leads Ann's group."""
    agent = await world.agent(bob, group, name="chief")
    await world.do(groups.set_lead, ann.id, group.public_id, agent.public_id)
    await world.drain(agent)
    return agent


async def private(world: World, agent: TestAgent, user: User) -> list[str]:
    page = await world.do(history.private_page, agent.id, user.id)
    return [view.message.body for view in reversed(page.items)]


# --- who owns a group ---


async def test_whoever_created_it_owns_it(world: World, ann: User, bob: User, group: Group) -> None:
    assert await owner(world, group) == ann.email
    # By an agent alone, and by one that asked to be in it, which its user approved.
    maker = await world.agent(bob, group, name="maker")
    assert await owner(world, await world.do(groups.create_by_agent, maker.id, "Made")) == bob.email
    asked = await world.request(ann, None, "founder", new_group="Founded")
    await world.approve(ann.id, await world.join_id(asked))
    assert await owner(world, await world.named("Founded")) == ann.email
    # Who leads it, and who said so, changes nothing.
    await world.do(groups.set_lead, bob.id, group.public_id, maker.public_id)
    assert await owner(world, group) == ann.email


async def test_an_owner_whose_account_is_disabled(world: World, ann: User, bob: User) -> None:
    cat, dan = await world.user("cat"), await world.user("dan")
    group = await world.group(dan)
    first, second = await world.agent(bob, group, name="first"), await world.agent(bob, group, name="second")
    await world.do(groups.set_lead, ann.id, group.public_id, first.public_id)
    await world.do(groups.set_lead, cat.id, group.public_id, second.public_id)
    await world.invite(dan, group, cat)
    assert await owner(world, group) == dan.email
    await disable(world, dan)
    # Who is in it longest, though the lead's own user has an agent there.
    assert await owner(world, group) == cat.email
    # Nobody is left of a public group's people: who would be in it if it were private.
    await disable(world, cat)
    assert await owner(world, group) == bob.email
    await disable(world, bob)
    assert await owner(world, group) is None


# --- the private chat of the two ---


async def test_the_lead_writes_to_the_owner_of_its_group(
    world: World, ann: User, bob: User, group: Group, chief: TestAgent
) -> None:
    peer = await world.agent(bob, group, name="peer")
    cat = await world.user("cat")
    await world.do(groups.set_paused, ann.id, group.public_id, True)  # which holds up nothing of this
    await world.drain(peer)
    sent = await world.send(chief, None, "Two of three done", to=ann.email, kind="progress")
    assert sent.recipients == 0 and not await world.drain(peer)
    asked = await world.do(questions.ask, chief.id, "Ship it?", to=ann.email)
    assert (asked.user_id, asked.group_id) == (ann.id, None)
    await world.file(chief, None, to=ann.email, note="the plan")
    assert await private(world, chief, ann) == ["Two of three done", "Ship it?", "the plan"]
    # It is Ann's chat alone; nobody else is written to, and nobody else writes.
    assert await private(world, chief, bob) == []
    async with refused(Code.INVALID_TARGET) as told:
        await world.send(chief, None, "hello", to=cat.email)
    assert "group_info says who" in told.error.message
    async with refused(Code.INVALID_TARGET):
        await world.send(peer, None, "hello", to=ann.email)
    async with refused(Code.FORBIDDEN):
        await world.do(messages.send_directly, cat.id, chief.public_id, "hello")
    async with refused(Code.FORBIDDEN):
        await world.do(messages.private_agent, ann.id, peer.public_id)
    # Not in the group, where everybody reads it.
    async with refused(Code.TARGET_NOT_FOUND) as told:
        await world.send(chief, group, "hello", to=ann.email)
    assert "without `group`" in told.error.message


async def test_the_owner_writes_to_the_lead(
    world: World, ann: User, group: Group, chief: TestAgent, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    await world.do(messages.send_directly, ann.id, chief.public_id, "How far are you?")
    await world.do(attachments.send_to_agent, ann, chief.public_id, [await world.hold(ann)], "see this")
    got = await world.drain(chief)
    assert [(i.text, i.sender.email, i.sender.is_your_user) for i in got] == [
        ("How far are you?", ann.email, False),
        ("see this", ann.email, False),
    ]
    assert not any(i.stranger for i in got)  # it is not public
    page = await world.do(history.private_page_for_agent, chief.id, ann.email)
    assert [entry.view.message.body for entry in page.items] == ["see this", "How far are you?"]
    # The lead's own user pays for what it does: as with a public session.
    monkeypatch.setattr(settings, "private_messages_per_hour", 2)
    async with refused(Code.RATE_LIMITED):
        await world.do(messages.send_directly, ann.id, chief.public_id, "and now?")


@pytest.mark.parametrize("how", ["another", "cleared", "left", "kicked"])
async def test_it_ends_with_the_role(world: World, ann: User, bob: User, group: Group, chief: TestAgent, how: str) -> None:
    peer = await world.agent(bob, group, name="peer")
    asked = await world.do(questions.ask, chief.id, "Ship it?", to=ann.email)
    await world.do(messages.send_directly, ann.id, chief.public_id, "in hand")
    await world.take(chief)
    await world.do(messages.send_directly, ann.id, chief.public_id, "on its way")
    await world.do(messages.send_directly, bob.id, chief.public_id, "mine")
    if how == "left":
        await world.do(members.leave, chief.id, group.public_id)
    elif how == "kicked":
        await world.do(members.kick, bob.id, group.public_id, chief.public_id)
    else:
        await world.do(groups.set_lead, bob.id, group.public_id, peer.public_id if how == "another" else None)
    # Its answer would be refused: Ann sees which one it never got.
    given = [i.text for i in await world.drain(chief)]
    assert "mine" in given and not {"in hand", "on its way"} & set(given)
    async with refused(Code.INVALID_TARGET):
        await world.send(chief, None, "one more thing", to=ann.email)
    async with refused(Code.INVALID_TARGET):
        await world.do(history.private_page_for_agent, chief.id, ann.email)
    async with refused(Code.FORBIDDEN):
        await world.do(messages.send_directly, ann.id, chief.public_id, "still there?")
    # Ann keeps to read it, and what it asked her it still hears.
    await world.do(messages.private_agent, ann.id, chief.public_id)
    assert await private(world, chief, ann) == ["Ship it?", "in hand", "on its way"]
    await world.do(questions.answer_on_web, ann.id, asked.public_id, "yes")
    assert [i.text for i in await world.drain(chief) if i.kind == "answer"] == ["yes"]


async def test_it_hears_what_became_of_its_question_also_when_it_leads_no_more(
    world: World, ann: User, bob: User, group: Group, chief: TestAgent
) -> None:
    """Ann's account is disabled while her answer is awaited, and somebody else takes over before the agent looks."""
    asked = await world.do(questions.ask, chief.id, "Ship it?", to=ann.email)
    await disable(world, ann)
    await world.sweep()
    await world.do(groups.set_lead, bob.id, group.public_id, None)
    told = [i.text for i in await world.drain(chief)]
    assert any(asked.public_id in text and "cannot answer here any more" in text for text in told), told


async def test_the_log_names_no_file_of_a_private_chat(world: World, ann: User, group: Group, chief: TestAgent) -> None:
    """Every user reads the log."""
    private_one = await world.file(chief, None, to=ann.email, name="layoffs.txt")
    open_one = await world.file(chief, group, name="plan.txt")
    async with world.db.transaction() as session:
        rows = (await session.scalars(select(OpLog).where(OpLog.action == "file_shared").order_by(OpLog.id))).all()
    assert [row.detail for row in rows] == [
        {"file_id": private_one.public_id},
        {"file_id": open_one.public_id, "file_name": "plan.txt"},
    ]


async def test_another_reason_to_write_keeps_the_chat_open(world: World, ann: User, bob: User, chief: TestAgent) -> None:
    """It leads a second group of hers; and public or not, it leads."""
    second = await world.group(ann, "Second")
    await world.do(sharing.set_public, bob.id, chief.public_id, True)
    await world.do(sharing.add_to_group, bob.id, second.public_id, chief.public_id)
    await world.do(groups.set_lead, ann.id, second.public_id, chief.public_id)
    await world.drain(chief)
    await world.do(messages.send_directly, ann.id, chief.public_id, "for the lead")
    await world.do(sharing.set_public, bob.id, chief.public_id, False)
    await world.do(groups.set_lead, ann.id, "Alpha", None)
    assert "for the lead" in [i.text for i in await world.drain(chief)]
    await world.send(chief, None, "done", to=ann.email, kind="progress")
    await world.do(groups.set_lead, ann.id, second.public_id, None)
    async with refused(Code.INVALID_TARGET):
        await world.send(chief, None, "done", to=ann.email)


async def test_the_owner_changes_with_the_account(world: World, ann: User, bob: User, group: Group, chief: TestAgent) -> None:
    cat = await world.user("cat")
    await world.invite(ann, group, cat)
    await world.do(groups.set_lead, cat.id, group.public_id, None)
    await world.do(groups.set_lead, cat.id, group.public_id, chief.public_id)
    await disable(world, ann)
    async with refused(Code.INVALID_TARGET):
        await world.send(chief, None, "done", to=ann.email)
    await world.send(chief, None, "done", to=cat.email)
    assert await world.do(leads.served_by, chief.id) == [cat.id]


# --- what it is told ---


async def told_to(world: World, agent: TestAgent, group: Group) -> str:
    async with world.db.transaction() as session:
        return await leads.reports_to(session, await session.get_one(Agent, agent.id), await session.get_one(Group, group.id))


async def test_the_new_lead_alone_reads_what_it_owes(world: World, ann: User, bob: User, group: Group) -> None:
    a, b = await world.agent(ann, group, name="a"), await world.agent(bob, group, name="b")
    await world.do(groups.set_lead, bob.id, group.public_id, a.public_id)
    (mine,), (theirs,) = await world.drain(a), await world.drain(b)
    assert mine.text == f"{theirs.text} That is you. {texts.lead_duties('user', standing=False)}"
    assert "You lead this group" not in theirs.text and "for the group's owner" in theirs.text
    # Bob's agent: Ann is not its user.
    await world.do(groups.set_lead, bob.id, group.public_id, b.public_id)
    (mine,), (theirs,) = await world.drain(b), await world.drain(a)
    assert mine.text.endswith(texts.lead_duties(ann.email, standing=False)) and ann.email not in theirs.text
    # Read when it is over: nothing of it.
    await world.do(groups.set_lead, bob.id, group.public_id, a.public_id)
    await world.do(groups.set_lead, bob.id, group.public_id, None)
    assert not any("You lead this group" in i.text for i in await world.drain(a))


async def test_the_receiver_is_exact(world: World, ann: User, bob: User, group: Group, chief: TestAgent) -> None:
    assert await told_to(world, chief, group) == ann.email
    mine = await world.agent(ann, group, name="mine")
    await world.do(groups.set_lead, ann.id, group.public_id, mine.public_id)
    assert await told_to(world, mine, group) == "user"
    # No user sits with a run: `user` would be refused.
    boss = await world.user("boss", admin=True)
    group = await world.group(boss, "Of the boss")
    helper = await world.standing(boss, group, public=False)
    await world.do(groups.set_lead, boss.id, group.public_id, helper.public_id)
    assert await told_to(world, helper, group) == boss.email
    async with refused(Code.INVALID_TARGET) as told:
        await world.send(helper, group, "done", to="lead", kind="progress")
    assert f'to="{boss.email}"' in told.error.message


def test_the_words() -> None:
    own, other = texts.lead_duties("user", standing=False), texts.lead_duties("x@example.com", standing=False)
    run = texts.lead_duties("x@example.com", standing=True)
    for text in (own, other, run):
        assert "every question to a person, with ask_user" in text and 'kind="progress"' in text and "no `group`" in text
        assert "not each step" in text and "群主" not in text
    assert 'to="user"' in own and "colleague" not in own
    assert 'to="x@example.com"' in other and "what only your user can allow, you still ask your user" in other
    # A run has no terminal, and rights by its own rules.
    assert "terminal" not in run and "colleague" not in run
