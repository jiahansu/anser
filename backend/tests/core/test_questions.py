import asyncio
import json
from dataclasses import replace

import pytest
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError

from app.db import Database, lock_agent, lock_group
from app.errors import Code, DomainError
from app.models import Message, OpLog, Question, User
from app.services import forms, history, inbox, members, messages, questions, todo, users
from app.settings import Settings
from tests.support import FakeClock, TestAgent, World, refused


async def ask(world: World, agent: TestAgent, text: str = "Deploy now?", **options: object) -> Question:
    return await world.do(questions.ask, agent.id, text, **options)


async def test_group_question_answered_on_the_web(world: World) -> None:
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(bob, group, name="b")
    question = await ask(world, a, group_ref=group.public_id, options=["yes", " no ", "yes"])
    assert question.public_id.startswith("q-") and len(question.public_id) == 10
    assert question.options == ["yes", "no"]
    # Visible to everybody who sees the group, delivered to no agent.
    assert not (await world.take(b)).items and not (await world.take(a)).items
    view = (await world.do(history.group_page, group.id, limit=1)).items[0]
    assert view.question and view.question.id == question.id and view.receipt is None and view.message.kind == "question"
    (waiting,) = (await world.do(todo.collect, ann)).questions
    assert (waiting.question.id, waiting.agent_name, waiting.group.id) == (question.id, "a", group.id)
    assert not (await world.do(todo.collect, bob)).questions
    async with refused(Code.QUESTION_NOT_FOUND):
        await world.do(questions.answer_on_web, bob.id, question.public_id, "no")

    await world.do(questions.answer_on_web, ann.id, question.public_id, "yes, but slowly")
    item = (await world.take(a)).items[0]
    assert (item.kind, item.text, item.question_id, item.question_text) == (
        "answer",
        "yes, but slowly",
        question.public_id,
        "Deploy now?",
    )
    assert item.sender.is_your_user and item.sender.email == ann.email and item.group_id == group.public_id
    assert not (await world.take(b)).items
    view = (await world.do(history.group_page, group.id, limit=1)).items[0]
    assert (
        view.question and view.question.answered_via == "web" and view.receipt == (0, 1, 0, 0) and view.question_agent_name == "a"
    )
    async with refused(Code.QUESTION_CLOSED) as closed:
        await world.do(questions.answer_on_web, ann.id, question.public_id, "no")
    assert closed.error.data["answer"] == "yes, but slowly"
    async with refused(Code.ALREADY_ANSWERED) as answered:
        await world.do(questions.resolve_in_cli, a.id, question.public_id, answer="no")
    assert answered.error.data["answer"] == "yes, but slowly"


async def test_private_question_answered_in_the_cli(world: World) -> None:
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    a = await world.agent(ann, group, name="a")
    other = await world.agent(bob, group, name="b")
    question = await ask(world, a)
    assert question.group_id is None
    assert [v.message.kind for v in (await world.do(history.private_page, a.id, ann.id)).items] == ["question"]
    async with refused(Code.QUESTION_NOT_FOUND):
        await world.do(questions.resolve_in_cli, other.id, question.public_id, answer="hm")
    async with refused(Code.INVALID_INPUT):
        await world.do(questions.resolve_in_cli, a.id, question.public_id)
    async with refused(Code.INVALID_INPUT):
        await world.do(questions.resolve_in_cli, a.id, question.public_id, answer="x", withdrawn=True)
    settled = await world.do(questions.resolve_in_cli, a.id, question.public_id.upper(), answer="yes")
    assert (settled.status, settled.answered_via, settled.answer) == ("answered", "cli", "yes")
    # A repeated report is fine, a different one is not.
    await world.do(questions.resolve_in_cli, a.id, question.public_id, answer="yes")
    async with refused(Code.ALREADY_ANSWERED):
        await world.do(questions.resolve_in_cli, a.id, question.public_id, answer="no")
    async with refused(Code.QUESTION_CLOSED) as closed:
        await world.do(questions.answer_on_web, ann.id, question.public_id, "no")
    assert (closed.error.data["answer"], closed.error.data["answered_via"]) == ("yes", "cli")
    assert not (await world.take(a)).items


async def test_withdraw(world: World) -> None:
    ann = await world.user()
    a = await world.agent(ann, await world.group(ann))
    question = await ask(world, a)
    for _ in range(2):
        assert (await world.do(questions.resolve_in_cli, a.id, question.public_id, withdrawn=True)).status == "withdrawn"
    async with refused(Code.QUESTION_CLOSED):
        await world.do(questions.resolve_in_cli, a.id, question.public_id, answer="late")
    async with refused(Code.QUESTION_CLOSED):
        await world.do(questions.answer_on_web, ann.id, question.public_id, "late")


@pytest.mark.parametrize("first", ["web", "cli"])
@pytest.mark.parametrize("in_group", [True, False])
async def test_web_and_cli_at_the_same_moment(world: World, first: str, in_group: bool) -> None:
    """Both answers are under way before either can finish; the database lets them through one after the other."""
    ann = await world.user()
    group = await world.group(ann)
    a = await world.agent(ann, group, name="a")
    question = await ask(world, a, group_ref=group.public_id if in_group else None)
    answers = {
        "web": lambda: world.do(questions.answer_on_web, ann.id, question.public_id, "from the web"),
        "cli": lambda: world.do(questions.resolve_in_cli, a.id, question.public_id, answer="from the cli"),
    }
    running = {}
    async with world.db.transaction() as session:
        await (lock_group(session, group.id) if in_group else lock_agent(session, a.id))
        for who in (first, "cli" if first == "web" else "web"):
            running[who] = asyncio.create_task(answers[who]())
            await asyncio.sleep(0.1)
        assert not any(task.done() for task in running.values())
    await asyncio.gather(*running.values(), return_exceptions=True)

    final = await world.do(lambda s: s.get_one(Question, question.id))
    delivered = [i.text for i in await world.drain(a)]
    assert final.answered_via == first
    if first == "web":
        lost = running["cli"].exception()
        assert isinstance(lost, DomainError) and lost.code == Code.ALREADY_ANSWERED and lost.data["answer"] == "from the web"
        assert final.answer == "from the web" and delivered == ["from the web"]
    else:
        lost = running["web"].exception()
        assert isinstance(lost, DomainError) and lost.code == Code.QUESTION_CLOSED and lost.data["answer"] == "from the cli"
        assert final.answer == "from the cli" and delivered == []


async def test_a_storm_of_answers_has_one_winner(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a = await world.agent(ann, group, name="a")
    question = await ask(world, a, group_ref=group.public_id)
    calls = [world.do(questions.answer_on_web, ann.id, question.public_id, f"web {n}") for n in range(6)]
    calls += [world.do(questions.resolve_in_cli, a.id, question.public_id, answer=f"cli {n}") for n in range(6)]
    done = await asyncio.gather(*calls, return_exceptions=True)
    assert sum(isinstance(d, Question) for d in done) == 1
    assert {d.code for d in done if isinstance(d, DomainError)} <= {Code.ALREADY_ANSWERED, Code.QUESTION_CLOSED}
    final = await world.do(lambda s: s.get_one(Question, question.id))
    assert [i.text for i in await world.drain(a)] == ([final.answer] if final.answered_via == "web" else [])


async def test_limits_and_repeats(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a = await world.agent(ann, group)
    first = await ask(world, a, "same")
    # A repeated call (lost response) does not ask twice; in another place it is another question.
    results = await asyncio.gather(*(ask(world, a, "same") for _ in range(4)))
    assert {q.id for q in results} == {first.id}
    assert (await ask(world, a, "same", group_ref=group.public_id)).id != first.id
    for n in range(3):
        await ask(world, a, str(n))
    async with refused(Code.TOO_MANY_QUESTIONS) as many:
        await ask(world, a, "one more")
    assert len(many.error.data["open"]) == 5
    assert await world.do(questions.open_count, a.id) == 5
    await world.do(questions.resolve_in_cli, a.id, first.public_id, withdrawn=True)
    await ask(world, a, "one more")
    asked = list(await world.do(lambda s: s.scalars(select(Message.id).where(Message.kind == "question"))))
    assert len(asked) == 6


async def test_bad_questions(world: World) -> None:
    ann = await world.user()
    group, other = await world.group(ann), await world.group(ann, "Other")
    a = await world.agent(ann, group)
    for options in (["1", "2", "3", "4", "5", "6", "7"], ["x" * 81], [""]):
        async with refused(Code.INVALID_INPUT):
            await ask(world, a, options=options)
    async with refused(Code.TOO_LONG):
        await ask(world, a, "字" * 2501)
    for text, options in ((f"is {a.key} right?", []), ("ok?", [a.key[:60]])):
        async with refused(Code.SECRET_IN_MESSAGE):
            await ask(world, a, text, options=options)
    async with refused(Code.NOT_A_MEMBER):
        await ask(world, a, group_ref=other.public_id)
    pending = await world.request(ann, group, "new")
    async with refused(Code.JOIN_PENDING):
        await world.do(questions.ask, pending.caller.agent_id, "hello?")


@pytest.mark.parametrize("how", ["leave", "kick"])
async def test_questions_close_when_nobody_could_use_the_answer(world: World, how: str) -> None:
    ann = await world.user()
    one, two = await world.group(ann, "One"), await world.group(ann, "Two")
    a = await world.agent(ann, one, two)
    in_group, private = await ask(world, a, "1", group_ref=one.public_id), await ask(world, a, "2")
    elsewhere = await ask(world, a, "3", group_ref=two.public_id)

    async def end(group: str) -> None:
        if how == "leave":
            await world.do(members.leave, a.id, group)
        else:
            await world.do(members.kick, ann.id, group, a.public_id)

    # What it asked in a group goes with its membership there.
    await end("One")
    assert await world.do(questions.open_count, a.id) == 2
    async with refused(Code.QUESTION_CLOSED) as closed:
        await world.do(questions.answer_on_web, ann.id, in_group.public_id, "too late")
    assert closed.error.data["status"] == "closed"
    # Its private chat does not depend on a group: that question stays until the agent itself is removed.
    await end("Two")
    assert await world.do(questions.open_count, a.id) == 1
    await world.do(members.remove_agent, ann.id, a.public_id)
    for question in (private, elsewhere):
        async with refused(Code.QUESTION_CLOSED) as closed:
            await world.do(questions.answer_on_web, ann.id, question.public_id, "too late")
        assert closed.error.data["status"] == "closed"


async def test_questions_expire(world: World, fake_clock: FakeClock, db: Database, settings: Settings) -> None:
    """F16: nothing ever closed an unanswered question, and five of them stopped an agent from asking at all."""
    ann = await world.user()
    group = await world.group(ann)
    a = await world.agent(ann, group)
    old = await ask(world, a, "still needed?", group_ref=group.public_id)
    fake_clock.advance(days=settings.question_expire_days - 1)
    async with world.db.transaction() as session:
        (await session.get_one(type(ann), ann.id)).last_login_at = fake_clock.now()
    fresh = await ask(world, a, "and this?")
    await world.sweep()
    assert await world.do(questions.open_count, a.id) == 2
    fake_clock.advance(days=1, minutes=1)
    assert await world.do(questions.overdue) == [old.id]
    await world.sweep()
    assert (await world.do(lambda s: s.get_one(Question, old.id))).status == "expired"
    assert (await world.do(lambda s: s.get_one(Question, fresh.id))).status == "open"
    # The agent is told, in the place where it asked, and nobody answers it any more.
    [told] = await world.drain(a)
    assert (told.kind, told.group_id) == ("system", group.public_id)
    assert f"Your question {old.public_id} got no answer within 7 days" in told.text
    async with refused(Code.QUESTION_CLOSED) as closed:
        await world.do(questions.answer_on_web, ann.id, old.public_id, "late")
    assert closed.error.data["status"] == "expired"
    assert not await world.do(questions.expire, old.id)


async def test_nobody_is_left_to_answer(world: World, fake_clock: FakeClock) -> None:
    """The account of the person who was asked was disabled. The question ended without a word, and the agent waited on."""
    boss, ann, bob = await world.user("boss", admin=True), await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    a = await world.agent(ann, group, name="a")
    helper = await world.standing(boss)
    await world.do(messages.send_by_user, bob.id, group.public_id, "please update the staging box", to_agent=a.public_id)
    await world.do(messages.send_directly, bob.id, helper.public_id, "book a room")
    await world.drain(a)
    await world.drain(helper)
    asked = [
        await ask(world, a, "Before I deploy", group_ref=group.public_id, to=bob.email, questions=FORM),
        await ask(world, helper, "Which room?", to=bob.email),
    ]
    await ask(world, a, "And you?")

    # Enabled again before the sweeper came by: they can be answered as before.
    await world.do(users.decide, boss.id, bob.id, "disable")
    due = await world.do(questions.overdue)
    assert due == [q.id for q in asked]
    await world.do(users.decide, boss.id, bob.id, "enable")
    assert [await world.do(questions.expire, one) for one in due] == [False, False]
    assert await world.do(questions.overdue) == []

    await world.do(users.decide, boss.id, bob.id, "disable")
    await world.sweep()
    await world.sweep()  # told once
    for agent, question in ((a, asked[0]), (helper, asked[1])):
        assert (await world.do(lambda s, q=question: s.get_one(Question, q.id))).status == "closed"
        [told] = await world.drain(agent)
        assert (told.kind, told.group_id) == ("system", group.public_id if agent is a else None)
        assert told.text == (
            f"The person you asked {question.public_id} cannot answer any more, and the question is closed. If you still need "
            "the answer, ask somebody else."
        )
        async with refused(Code.QUESTION_CLOSED):
            await world.do(questions.resolve_in_cli, agent.id, question.public_id, withdrawn=True)
    assert await world.do(questions.open_count, a.id) == 1
    logged = await world.do(lambda s: s.scalars(select(OpLog).where(OpLog.action == "question_closed")))
    assert {(row.actor_type, row.detail["question_id"]) for row in logged} == {("system", q.public_id) for q in asked}


async def test_what_was_answered_in_the_terminal_is_found(world: World) -> None:
    """The card on the page shows that answer, and no message holds it."""
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    a = await world.agent(ann, group)
    fixed = [
        {"question": "Is the plan good?", "template": "agree_disagree"},
        {"question": "Which?", "options": ["100% yes", "no_idea"]},
        {"question": "Which port?"},
    ]
    form = await ask(world, a, "Before I deploy", group_ref=group.public_id, questions=fixed)
    plain = await ask(world, a, "Which host?", group_ref=group.public_id)
    secret = await ask(world, a, "In private?")
    on_web = await ask(world, a, "Plan B?", group_ref=group.public_id, template="yes_no")

    async def found(text: str, user: User = ann, **more: object) -> list[str]:
        page = await world.do(history.search, user.id, text=text, **more)
        return [v.message.body.split("\n")[0] for v in page.items]

    assert await found("8443") == await found("host-two") == await found("同意") == []
    await world.do(questions.resolve_in_cli, a.id, form.public_id, answers=["A", "A", "8443 behind the proxy"])
    await world.do(questions.resolve_in_cli, a.id, plain.public_id, answer="host-two")
    await world.do(questions.resolve_in_cli, a.id, secret.public_id, answer="the blue one")
    await world.do(questions.answer_on_web, ann.id, on_web.public_id, [forms.Answer(picked=["yes"], own_words=None)])
    assert await found("8443 BEHIND") == await found("100%") == await found("同意") == await found("agree") == ["Before I deploy"]
    assert await found("host-two") == ["Which host?"] and await found("host-two", kind="answer") == []
    # Answered on the web, the hub's own choice is found by either word too: 是 also stands on no other answer here.
    assert await found("是") == await found("yes", kind="answer") == ["yes / 是"]
    # What only the storage says finds nothing, nor does a word of a choice that was not made.
    for text in ("own_words", "picked", "null", "不同意", "disagree", 'no_idea"', "100%%"):
        assert await found(text) == [], text
    assert await found("blue") == ["In private?"] and await found("blue", bob) == []


async def test_a_history_says_what_became_of_a_question(world: World) -> None:
    """After its context was compacted an agent read its question and asked again: nothing said that it was answered."""
    ann = await world.user()
    group = await world.group(ann)
    a = await world.agent(ann, group)
    form = await ask(world, a, "Before I deploy", group_ref=group.public_id, questions=FORM)
    plain = await ask(world, a, "Which host?", group_ref=group.public_id)
    long = await ask(world, a, "字" * 1200, group_ref=group.public_id)
    gone = await ask(world, a, "Never mind?", group_ref=group.public_id)
    await ask(world, a, "Still there?", group_ref=group.public_id)

    async def became() -> dict[str, dict[str, object] | None]:
        entries: list[history.Entry] = []
        before = None
        while before or not entries:
            page = await world.do(history.group_page_for_agent, a.id, group.public_id, before=before)
            entries += page.items
            before = page.next
        assert all(e.became is None for e in entries if e.view.message.kind != "question")
        return {e.view.message.body[:4]: e.became for e in entries if e.view.message.kind == "question"}

    first = ("Befo", "Whic", "字字字字", "Neve", "Stil")
    assert await became() == {start: {"status": "open"} for start in first}
    await world.do(questions.resolve_in_cli, a.id, form.public_id, answers=SAID)
    await world.do(questions.resolve_in_cli, a.id, plain.public_id, answer="host-two")
    await world.do(questions.resolve_in_cli, a.id, long.public_id, answer="字" * 2400)
    await world.do(questions.resolve_in_cli, a.id, gone.public_id, withdrawn=True)
    seen = await became()
    from_the_terminal = {"status": "answered", "answered_via": "cli"}
    assert seen["Befo"] == from_the_terminal | {"answers": AS_THE_AGENT_GETS_IT}
    assert seen["Whic"] == from_the_terminal | {"answer": "host-two"}
    # Too long for one result beside its question: the agent knows that there is one, and gets it from resolve_question.
    assert seen["字字字字"] == from_the_terminal | {"answer_left_out": True}
    assert (seen["Neve"], seen["Stil"]) == ({"status": "withdrawn"}, {"status": "open"})


async def test_asking_another_person(world: World) -> None:
    """F12: the person who wrote may be asked back; only the own user sits at the CLI."""
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    a = await world.agent(ann, group)
    async with refused(Code.TARGET_NOT_FOUND):
        await ask(world, a, "which one?", group_ref=group.public_id, to="bob@example.com")
    await world.do(messages.send_by_user, bob.id, group.public_id, "please update the staging box", to_agent=a.public_id)
    question = await ask(world, a, "which one, A or B?", group_ref=group.public_id, to="bob@example.com")
    assert question.user_id == bob.id
    assert [q.question.id for q in (await world.do(todo.collect, bob)).questions] == [question.id]
    assert not (await world.do(todo.collect, ann)).questions
    # Not in the private chat, which is with its own user; and no agent can be asked.
    async with refused(Code.INVALID_TARGET):
        await ask(world, a, "which one?", to="bob@example.com")
    async with refused(Code.INVALID_TARGET):
        await ask(world, a, "which one?", group_ref=group.public_id, to="all")
    async with refused(Code.INVALID_TARGET):
        await world.do(questions.resolve_in_cli, a.id, question.public_id, answer="Bob said B in the hallway")
    async with refused(Code.QUESTION_NOT_FOUND):
        await world.do(questions.answer_on_web, ann.id, question.public_id, "B")
    await world.do(questions.answer_on_web, bob.id, question.public_id, "B")
    answer = (await world.drain(a))[-1]
    assert (answer.kind, answer.text, answer.sender.email, answer.sender.is_your_user) == ("answer", "B", bob.email, False)
    # Withdrawing its own question is always possible.
    second = await ask(world, a, "and the port?", group_ref=group.public_id, to="bob@example.com")
    assert (await world.do(questions.resolve_in_cli, a.id, second.public_id, withdrawn=True)).status == "withdrawn"


async def test_offline_agent_gets_the_answer_on_return(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a = await world.agent(ann, group)
    question = await ask(world, a, group_ref=group.public_id)
    await world.go_offline(a)
    await world.do(questions.answer_on_web, ann.id, question.public_id, "go")
    view = (await world.do(history.group_page, group.id, limit=1)).items[0]
    assert view.receipt == (0, 0, 1, 0)
    assert [i.text for i in (await world.take(a)).items] == ["go"]


# --- forms (their rules: test_forms.py) ---

FORM = [
    {"question": "Which database?", "options": ["PostgreSQL", "SQLite"]},
    {"question": "Which checks first?", "template": "pick_several", "options": ["Unit", "Browser"]},
    {"question": "Which port?", "optional": True},
]
GOOD = [
    {"picked": ["SQLite"], "own_words": "for now"},
    {"picked": ["Unit", "Browser"], "own_words": None},
    {"picked": [], "own_words": None},
]
AS_THE_AGENT_GETS_IT = [
    {"number": 1, "question": "Which database?", "picked": ["SQLite"], "own_words": "for now"},
    {"number": 2, "question": "Which checks first?", "picked": ["Unit", "Browser"]},
    {"number": 3, "question": "Which port?", "skipped": True},
]
SAID = ["1 B, for now", "2 A and B", None]
# What a report or a page can get wrong; while the form is open each is told so.
BAD_REPORTS = (
    {"answers": ["B", "", ""]},
    {"answers": ["B"]},
    {"answer": "B"},
    {"answers": ["x" * 9000, "A", ""]},
    {"answers": ["<1>", "<2>", "<3>"]},
    {"answers": ["A", "A", ""]},
)
TOO_LONG = [{"picked": [], "own_words": "x" * 9000}] * 3


async def test_a_form_answered_on_the_web(world: World) -> None:
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    a, b = await world.agent(ann, group, name="a"), await world.agent(bob, group, name="b")
    question = await ask(world, a, "Before I deploy", group_ref=group.public_id, questions=FORM)
    assert (question.text, question.options, question.answer, question.answers) == ("Before I deploy", [], None, None)
    assert question.form and [q["template"] for q in question.form] == ["pick_one", "pick_several", "short_answer"]
    # One question like any other: seen by everybody, delivered to no agent, one line in the to-do.
    assert not (await world.take(a)).items and not (await world.take(b)).items
    view = (await world.do(history.group_page, group.id, limit=1)).items[0]
    assert view.message.kind == "question" and view.message.body == (
        "Before I deploy\n\n1. Which database?\n   A) PostgreSQL\n   B) SQLite\n2. Which checks first?\n   A) Unit\n"
        "   B) Browser\n3. Which port?"
    )
    assert [q.question.id for q in (await world.do(todo.collect, ann)).questions] == [question.id]
    async with refused(Code.QUESTION_NOT_FOUND):
        await world.do(questions.answer_on_web, bob.id, question.public_id, GOOD)

    settled = await world.do(questions.answer_on_web, ann.id, question.public_id, GOOD)
    assert (settled.status, settled.answered_via, settled.answer, settled.answers) == ("answered", "web", None, GOOD)
    (item,) = (await world.take(a)).items
    assert (item.kind, item.question_id, item.question_text) == ("answer", question.public_id, "Before I deploy")
    assert item.answers == AS_THE_AGENT_GETS_IT and item.sender.email == ann.email
    # As text for the search and for whoever reads back.
    assert item.text == "1. Which database?\nSQLite\nfor now\n2. Which checks first?\nUnit; Browser\n3. Which port?\n-"
    # A batch that is read once more carries them too.
    again = await world.do(inbox.reread, a.id, [item.no])
    assert again.items[0].answers == AS_THE_AGENT_GETS_IT


async def test_a_form_answered_in_the_cli(world: World) -> None:
    ann = await world.user()
    a = await world.agent(ann, await world.group(ann))
    question = await ask(world, a, "Before I deploy", questions=FORM)
    # An agent that fills in every argument sends an empty one beside the one it means.
    settled = await world.do(questions.resolve_in_cli, a.id, question.public_id, answer="", answers=SAID)
    assert (settled.status, settled.answered_via, settled.answer, settled.answers) == ("answered", "cli", None, GOOD)
    assert not (await world.take(a)).items
    # The same once more is fine, however it is worded; another one is not.
    for same in (SAID, ["SQLite: for now", ["Unit", "Browser"], ""], GOOD):
        assert (await world.do(questions.resolve_in_cli, a.id, question.public_id, answers=same)).id == question.id
    async with refused(Code.ALREADY_ANSWERED) as answered:
        await world.do(questions.resolve_in_cli, a.id, question.public_id, answers=["A", "A", ""])
    assert answered.error.data == {"answers": AS_THE_AGENT_GETS_IT, "answered_via": "cli"}


async def test_one_question_is_answered_with_either_argument(world: World) -> None:
    ann = await world.user()
    a = await world.agent(ann, await world.group(ann))
    for report in ({"answer": "好，但先通知 QA"}, {"answers": ["好，但先通知 QA"]}, {"answers": "好，但先通知 QA"}):
        form = await ask(world, a, "Deploy?", template="yes_no")
        settled = await world.do(questions.resolve_in_cli, a.id, form.public_id, **report)
        assert (settled.answer, settled.answers) == (None, [{"picked": ["yes"], "own_words": "但先通知 QA"}])
        plain = await ask(world, a, "Deploy?")
        settled = await world.do(questions.resolve_in_cli, a.id, plain.public_id, **report)
        # A plain question keeps what was said as it was said.
        assert (settled.form, settled.answer, settled.answers) == (None, "好，但先通知 QA", None)
    plain = await ask(world, a, "Deploy?")
    for wrong in ({"answers": ["a", "b"]}, {"answers": [None]}, {"answers": {"picked": ["a"]}}):
        async with refused(Code.INVALID_INPUT) as error:
            await world.do(questions.resolve_in_cli, a.id, plain.public_id, **wrong)
        assert error.error.data["field"] == "answer"
    for none_or_two in ({}, {"answers": []}, {"answers": ["x"], "withdrawn": True}, {"answer": "x", "answers": ["x"]}):
        async with refused(Code.INVALID_INPUT) as error:
            await world.do(questions.resolve_in_cli, a.id, plain.public_id, **none_or_two)
        assert error.error.message == "Pass one of answer, answers or withdrawn=true."
    withdrawn = await world.do(questions.resolve_in_cli, a.id, plain.public_id, answer=" ", answers=[], withdrawn=True)
    assert withdrawn.status == "withdrawn"


async def test_an_open_form_says_what_is_wrong(world: World) -> None:
    ann = await world.user()
    a = await world.agent(ann, await world.group(ann))
    form, plain = await ask(world, a, "Before I deploy", questions=FORM), await ask(world, a, "Deploy?")
    facts = [{"missing": [2]}, {"questions": 3}, {"questions": 3}, {"limit": 7000}, {}]
    for report, fact in zip(BAD_REPORTS[:5], facts, strict=True):
        async with refused(Code.TOO_LONG if "limit" in fact else Code.INVALID_INPUT) as error:
            await world.do(questions.resolve_in_cli, a.id, form.public_id, **report)
        assert {"field": "answers"} | fact == {k: v for k, v in error.error.data.items() if k != "size"}
    for question, given, field in ((form, "B", "answers"), (plain, GOOD, "text"), (form, GOOD[:1], "answers")):
        async with refused(Code.INVALID_INPUT) as error:
            await world.do(questions.answer_on_web, ann.id, question.public_id, given)
        assert error.error.data["field"] == field
    async with refused(Code.TOO_LONG):
        await world.do(questions.answer_on_web, ann.id, form.public_id, TOO_LONG)
    # Nothing was stored, nothing was said to the agent, and both can still be answered.
    assert await world.do(questions.open_count, a.id) == 2 and not (await world.take(a)).items
    await world.do(questions.answer_on_web, ann.id, form.public_id, GOOD)
    await world.do(questions.answer_on_web, ann.id, plain.public_id, "yes")


@pytest.mark.parametrize("end", ["web", "cli", "withdrawn", "expired", "closed"])
async def test_a_form_that_has_ended_says_so_first(world: World, end: str) -> None:
    """An agent told "the form is still open, ask again" about one that is answered asks a person twice."""
    ann = await world.user()
    group = await world.group(ann)
    a = await world.agent(ann, group)
    question = await ask(world, a, "Before I deploy", group_ref=group.public_id, questions=FORM)
    if end == "web":
        await world.do(questions.answer_on_web, ann.id, question.public_id, GOOD)
    elif end == "cli":
        await world.do(questions.resolve_in_cli, a.id, question.public_id, answers=SAID)
    elif end == "withdrawn":
        await world.do(questions.resolve_in_cli, a.id, question.public_id, withdrawn=True)
    elif end == "expired":
        await world.expire(question)
    else:
        await world.do(members.kick, ann.id, group.public_id, a.public_id)
    # Also the very answers that count, when they came from the page: the agent then knows who gave them.
    for report in (*BAD_REPORTS, *([{"answers": SAID}] if end != "cli" else [])):
        async with refused(Code.ALREADY_ANSWERED if end in ("web", "cli") else Code.QUESTION_CLOSED) as error:
            await world.do(questions.resolve_in_cli, a.id, question.public_id, **report)
        if end in ("web", "cli"):
            assert error.error.data == {"answers": AS_THE_AGENT_GETS_IT, "answered_via": end}
    for given in (TOO_LONG, GOOD[:1], "text"):
        async with refused(Code.QUESTION_CLOSED) as error:
            await world.do(questions.answer_on_web, ann.id, question.public_id, given)
        assert error.error.data["answer"] is None and error.error.data["status"] == ("answered" if end in ("web", "cli") else end)
    # The answers of a form that nobody answered are SQL NULL, not a JSON null.
    empty = await world.do(lambda s: s.scalar(select(Question.id).where(Question.answers.is_(None))))
    assert empty == (None if end in ("web", "cli") else question.id)


async def test_plain_questions_have_no_form_in_the_database(world: World) -> None:
    ann = await world.user()
    a = await world.agent(ann, await world.group(ann))
    plain = await ask(world, a, options=["a", "b"], questions=[], template="")
    await world.do(questions.answer_on_web, ann.id, plain.public_id, "a")
    row = select(Question.id).where(Question.form.is_(None), Question.answers.is_(None), Question.answer == "a")
    assert await world.do(lambda s: s.scalar(row)) == plain.id
    (item,) = (await world.take(a)).items
    assert (item.text, item.answers) == ("a", None)


async def test_the_database_holds_answers_and_state_together(world: World) -> None:
    """Answered with all its answers or not at all; a plain question has none."""
    ann = await world.user()
    a = await world.agent(ann, await world.group(ann))
    form, plain = await ask(world, a, "Before I deploy", questions=FORM), await ask(world, a, "Deploy?")
    for question, values in (
        (form, {"status": "answered", "answer": "yes"}),
        (form, {"answers": GOOD}),
        (plain, {"status": "answered", "answers": GOOD}),
    ):
        with pytest.raises(IntegrityError, match="form_answers"):
            await world.do(lambda s, q=question, v=values: s.execute(update(Question).where(Question.id == q.id).values(**v)))


async def test_a_form_asked_again(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a = await world.agent(ann, group)
    first = await ask(world, a, "Before I go on", questions=FORM)
    assert {q.id for q in await asyncio.gather(*(ask(world, a, "Before I go on", questions=FORM) for _ in range(4)))} == {
        first.id
    }
    # The same heading with other questions, without them, or elsewhere: another one.
    others = [
        await ask(world, a, "Before I go on", questions=FORM[:2]),
        await ask(world, a, "Before I go on"),
        await ask(world, a, "Before I go on", questions=FORM, group_ref=group.public_id),
    ]
    assert len({first.id, *(q.id for q in others)}) == 4
    # A form counts as one of the five.
    await ask(world, a, "And this?", template="yes_no")
    async with refused(Code.TOO_MANY_QUESTIONS):
        await ask(world, a, "One more", questions=FORM)
    await world.do(questions.resolve_in_cli, a.id, first.public_id, withdrawn=True)
    await ask(world, a, "One more", questions=FORM)


async def test_bad_forms_leave_nothing(world: World) -> None:
    ann = await world.user()
    a = await world.agent(ann, await world.group(ann))
    code = await world.connect_code(ann)
    for given, refusal in (
        ({"questions": FORM * 3}, Code.INVALID_INPUT),
        ({"template": "pick_one"}, Code.INVALID_INPUT),
        ({"questions": [{"question": "字" * 1700}]}, Code.TOO_LONG),
        ({"questions": [{"question": "Which?", "options": [a.key[:60], "b1"]}]}, Code.SECRET_IN_MESSAGE),
        ({"questions": [{"question": "Which?", "options": [{"label": "a1", "description": code}]}]}, Code.SECRET_IN_MESSAGE),
    ):
        async with refused(refusal):
            await ask(world, a, "x", **given)
    form = await ask(world, a, "x", questions=[{"question": "Which?"}])
    for secret in (a.key, code):
        async with refused(Code.SECRET_IN_MESSAGE):
            await world.do(questions.resolve_in_cli, a.id, form.public_id, answers=[secret])
        async with refused(Code.SECRET_IN_MESSAGE):
            await world.do(questions.answer_on_web, ann.id, form.public_id, [{"picked": [], "own_words": secret}])
    assert list(await world.do(lambda s: s.scalars(select(Question.status)))) == ["open"]
    assert len(list(await world.do(lambda s: s.scalars(select(Message.id).where(Message.question_id.is_not(None)))))) == 1


@pytest.mark.parametrize("first", ["web", "cli"])
async def test_a_form_answered_twice_at_the_same_moment(world: World, first: str) -> None:
    ann = await world.user()
    group = await world.group(ann)
    a = await world.agent(ann, group)
    question = await ask(world, a, "Before I deploy", group_ref=group.public_id, questions=FORM)
    calls = {
        "web": lambda: world.do(questions.answer_on_web, ann.id, question.public_id, GOOD),
        "cli": lambda: world.do(questions.resolve_in_cli, a.id, question.public_id, answers=["A", "A", "8080"]),
    }
    running = {}
    async with world.db.transaction() as session:
        await lock_group(session, group.id)
        for who in (first, "cli" if first == "web" else "web"):
            running[who] = asyncio.create_task(calls[who]())
            await asyncio.sleep(0.1)
        assert not any(task.done() for task in running.values())
    await asyncio.gather(*running.values(), return_exceptions=True)
    final = await world.do(lambda s: s.get_one(Question, question.id))
    delivered = [item.answers for item in await world.drain(a)]
    assert final.answered_via == first and final.answers
    if first == "web":
        lost = running["cli"].exception()
        assert isinstance(lost, DomainError) and lost.code == Code.ALREADY_ANSWERED
        assert lost.data["answers"] == AS_THE_AGENT_GETS_IT and delivered == [AS_THE_AGENT_GETS_IT]
    else:
        lost = running["web"].exception()
        assert isinstance(lost, DomainError) and lost.code == Code.QUESTION_CLOSED and lost.data["answered_via"] == "cli"
        assert final.answers[2] == {"picked": [], "own_words": "8080"} and delivered == []


async def test_a_storm_of_answers_to_a_form(world: World) -> None:
    ann = await world.user()
    a = await world.agent(ann, await world.group(ann))
    question = await ask(world, a, "x", questions=[{"question": "Which?"}])

    def said(words: str) -> list[dict[str, object]]:
        return [{"picked": [], "own_words": words}]

    calls = [world.do(questions.answer_on_web, ann.id, question.public_id, said(f"web {n}")) for n in range(6)]
    calls += [world.do(questions.resolve_in_cli, a.id, question.public_id, answers=[f"cli {n}"]) for n in range(6)]
    done = await asyncio.gather(*calls, return_exceptions=True)
    assert sum(isinstance(d, Question) for d in done) == 1
    assert {d.code for d in done if isinstance(d, DomainError)} <= {Code.ALREADY_ANSWERED, Code.QUESTION_CLOSED}
    final = await world.do(lambda s: s.get_one(Question, question.id))
    assert final.answers
    told = [[{"number": 1, "question": "Which?", "own_words": final.answers[0]["own_words"]}]]
    assert [i.answers for i in await world.drain(a)] == (told if final.answered_via == "web" else [])


async def test_a_form_for_another_person(world: World) -> None:
    """Only the own user sits at the terminal: a colleague answers on the page."""
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    a = await world.agent(ann, group)
    await world.do(messages.send_by_user, bob.id, group.public_id, "please update the staging box", to_agent=a.public_id)
    question = await ask(world, a, "Before I do", group_ref=group.public_id, to=bob.email, questions=FORM)
    assert question.user_id == bob.id
    async with refused(Code.INVALID_TARGET):
        await world.do(questions.resolve_in_cli, a.id, question.public_id, answers=SAID)
    await world.do(questions.answer_on_web, bob.id, question.public_id, GOOD)
    item = (await world.drain(a))[-1]
    assert item.answers == AS_THE_AGENT_GETS_IT and (item.sender.email, item.sender.is_your_user) == (bob.email, False)


async def test_what_a_form_costs_in_a_result(world: World) -> None:
    """`cost` holds the results under 9 KB: it counts what the agent gets, not the text of the message."""
    ann = await world.user()
    a = await world.agent(ann, await world.group(ann))
    question = await ask(
        world, a, "字" * 200, questions=[{"question": "字" * 120}] + [{"question": "Which?", "optional": True}] * 5
    )
    given = [{"picked": [], "own_words": "w" * 6000}] + [{"picked": [], "own_words": None}] * 5
    await world.do(questions.answer_on_web, ann.id, question.public_id, given)
    (item,) = (await world.take(a)).items
    # Of a form's texts so much that they are known again.
    assert item.question_text == "字" * 99 + "\u2026" and item.answers
    assert item.answers[0]["question"] == "字" * 99 + "\u2026" and item.answers[5]["skipped"]
    said = len(json.dumps(item.answers, ensure_ascii=False).encode())
    plain = replace(item, answers=None, text="")
    assert inbox.cost(item) - inbox.cost(plain) == said + len(forms.NOTE) - len('""') > inbox.text_size(item.text)
