"""Questions to the user, answered on the web, in the terminal, or in both at once (section 4)."""

import asyncio
import json
from typing import Any

import httpx2
import pytest

from app.errors import DomainError
from app.mcp_server import texts
from app.models import Group, User
from app.services import forms, messages, questions, waits
from app.services.forms import Answer
from app.settings import Settings
from tests.mcp import clients
from tests.support import FakeClock, TestAgent, World

FORM = [
    {
        "question": "Which database?",
        "options": [{"label": "PostgreSQL", "description": "Runs here already."}, {"label": "SQLite"}],
    },
    {"question": "Which checks first?", "template": "pick_several", "options": [{"label": "Unit"}, {"label": "Browser"}]},
    {"question": "Deploy tonight?", "template": "yes_no"},
    {"question": "Which port?", "template": "short_answer", "optional": True},
]
PRINT = """\
Before I deploy 1.4

1. Which database?
   A) PostgreSQL: Runs here already.
   B) SQLite
2. Which checks first? (one or more)
   A) Unit
   B) Browser
3. Deploy tonight?
   A) yes
   B) no
4. Which port? (optional)

Answer here by number, for example "1 A", or on {url}/todo. The first complete answer counts."""


async def test_answered_on_the_web(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    cli = clients.codex(url, http, "s")
    asked = await cli.call("ask_user", agent_key=agent.key, group="Alpha", text="Which one?", options=["A", "B"])
    assert asked["status"] == "open" and asked["asked"] == {"name": "Ann"}
    assert asked["group"] == {"id": group.public_id, "name": "Alpha"}
    # The rules of a question stand in its result: not every client shows the instructions.
    for words in ("terminal as plain text", "wait_for_messages", "question dialog", "twice", "permission prompts"):
        assert words in asked["next"]
    same = await cli.call("ask_user", agent_key=agent.key, group="Alpha", text="Which one?", options=["A", "B"])
    assert same["question_id"] == asked["question_id"]

    wait = asyncio.create_task(cli.call("wait_for_messages", agent_key=agent.key))
    await asyncio.sleep(0.2)
    await world.do(questions.answer_on_web, ann.id, asked["question_id"], "A, please")
    (answer,) = (await asyncio.wait_for(wait, 5))["messages"]
    assert (answer["kind"], answer["text"], answer["question_id"]) == ("answer", "A, please", asked["question_id"])
    assert answer["your_question"] == "Which one?" and answer["from"]["is_your_user"]
    assert answer["note"] == "From the person you asked, signed in." and answer["to"] == "you"
    assert await world.drain(peer) == []

    late = await cli.refused(
        "ALREADY_ANSWERED", "resolve_question", agent_key=agent.key, question_id=asked["question_id"], answer="B"
    )
    assert late["answer"] == "A, please" and late["answered_via"] == "web" and "ask your user" in late["message"]


async def test_answered_in_the_terminal(world: World, url: str, http: httpx2.AsyncClient, ann: User, agent: TestAgent) -> None:
    cli = clients.claude(url, http)
    key = {"agent_key": agent.key}
    first = await cli.call("ask_user", **key, text="Privately?")
    assert first["in"] == "private chat" and "group" not in first.body
    second = await cli.call("ask_user", **key, text="And this?")
    done = await cli.call("resolve_question", **key, question_id=first["question_id"], answer="yes")
    assert done["status"] == "answered"
    assert not (await cli.call("resolve_question", **key, question_id=first["question_id"], answer="yes")).error
    gone = await cli.call("resolve_question", **key, question_id=second["question_id"], withdrawn=True)
    assert gone["status"] == "withdrawn"
    # The question itself is not echoed into the agent's own inbox.
    assert (await cli.call("check_messages", **key))["status"] == "nothing"
    await cli.refused("INVALID_INPUT", "resolve_question", **key, question_id=first["question_id"])
    await cli.refused("QUESTION_NOT_FOUND", "resolve_question", **key, question_id="q-22222222", answer="x")
    for n in range(5):
        assert not (await cli.call("ask_user", **key, text=f"Number {n}?")).error
    full = await cli.refused("TOO_MANY_QUESTIONS", "ask_user", **key, text="One more?")
    assert len(full["open"]) == 5


async def test_race_has_one_winner(world: World, url: str, http: httpx2.AsyncClient, ann: User, agent: TestAgent) -> None:
    cli = clients.claude(url, http)
    winners = set()
    last = 0
    for n in range(12):
        asked = await cli.call("ask_user", agent_key=agent.key, text=f"Race {n}?")

        async def web(question_id: str = asked["question_id"]) -> str | None:
            try:
                await world.do(questions.answer_on_web, ann.id, question_id, "web")
                return "web"
            except DomainError as error:
                assert error.code == "QUESTION_CLOSED" and error.data["answer"] == "terminal"
                return None

        report = cli.call("resolve_question", agent_key=agent.key, question_id=asked["question_id"], answer="terminal")
        # A little head start for one or the other, so that both sides get to win.
        web_first = n % 2 == 0
        order = (web(), report) if web_first else (report, web())
        results = await asyncio.gather(*order)
        on_web, reported = results if web_first else reversed(results)
        assert (on_web is None) == (not reported.error)
        winners.add("web" if on_web else "terminal")
        got = await cli.call("check_messages", agent_key=agent.key, last_seen=last)
        if on_web:
            assert reported["code"] == "ALREADY_ANSWERED" and reported["answer"] == "web" and got.texts == ["web"]
            last = got["messages"][-1]["no"]
        else:
            assert got["status"] == "nothing"
    assert "web" in winners


async def test_asking_a_person_who_wrote(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent
) -> None:
    """A question back goes to the one who asked, not to the agent's own user."""
    bob = await world.user("bob")
    cli = clients.claude(url, http, tasks=False)
    key = {"agent_key": agent.key}
    await cli.refused("TARGET_NOT_FOUND", "ask_user", **key, group="Alpha", to="bob@example.com", text="Which one?")
    await world.do(messages.send_by_user, bob.id, group.public_id, "please deploy", to_agent=agent.public_id)
    asked = await cli.call("ask_user", **key, group="Alpha", to="bob@example.com", text="To which server?")
    assert asked["asked"] == {"name": "Bob"}
    await cli.refused("INVALID_TARGET", "ask_user", **key, group="Alpha", to="peer", text="x?")
    # Bob is not at this terminal: his answer comes from the web page only.
    wrong = await cli.refused("INVALID_TARGET", "resolve_question", **key, question_id=asked["question_id"], answer="prod")
    assert "withdrawn=true" in wrong["message"]
    await world.do(questions.answer_on_web, bob.id, asked["question_id"], "staging")
    got = await cli.call("check_messages", **key)
    answer = got["messages"][-1]
    assert (answer["kind"], answer["text"], answer["from"]["email"]) == ("answer", "staging", "bob@example.com")
    assert answer["from"]["is_your_user"] is False and answer["note"] == "From the person you asked, signed in."


async def test_a_form_answered_on_the_web(
    world: World, url: str, http: httpx2.AsyncClient, settings: Settings, ann: User, group: Group, agent: TestAgent
) -> None:
    cli = clients.codex(url, http, "s")
    key = {"agent_key": agent.key}
    form = {"group": "Alpha", "text": "Before I deploy 1.4", "questions": FORM}
    asked = await cli.call("ask_user", **key, **form)
    # In the order in which it is read: what to print before what to do.
    assert list(asked.body) == ["question_id", "status", "asked", "group", "print", "next", "unread"]
    assert asked["status"] == "open" and asked["asked"] == {"name": "Ann"} and asked["group"]["name"] == "Alpha"
    assert asked["print"] == PRINT.format(url=settings.public_url)
    this = {"question_id": asked["question_id"]}
    assert asked["next"] == texts.asked_form(this["question_id"], 4)
    assert (await cli.call("ask_user", **key, **form)).body == asked.body
    other = await cli.call("ask_user", **key, **form | {"questions": FORM[:2]})
    assert other["question_id"] != this["question_id"] and "3." not in other["print"]

    wait = asyncio.create_task(cli.call("wait_for_messages", **key))
    await asyncio.sleep(0.2)
    given = [
        Answer(picked=["SQLite"], own_words="for now"),
        Answer(picked=["Unit", "Browser"], own_words=None),
        Answer(picked=[], own_words="not before six"),
        Answer(picked=[], own_words=None),
    ]
    await world.do(questions.answer_on_web, ann.id, this["question_id"], given)
    (answer,) = (await asyncio.wait_for(wait, 5))["messages"]
    assert answer["answers"] == [
        {"number": 1, "question": "Which database?", "picked": ["SQLite"], "own_words": "for now"},
        {"number": 2, "question": "Which checks first?", "picked": ["Unit", "Browser"]},
        {"number": 3, "question": "Deploy tonight?", "own_words": "not before six"},
        {"number": 4, "question": "Which port?", "skipped": True},
    ]
    assert "text" not in answer and answer["note"] == forms.NOTE and answer["from"]["is_your_user"]
    assert (answer["kind"], answer["question_id"], answer["to"]) == ("answer", this["question_id"], "you")
    assert answer["your_question"] == "Before I deploy 1.4"

    # The terminal was slower. It hears what counts, whatever is wrong with its report.
    for report in (["A", "A", "A", ""], ["1 B"], ["B", "", "", ""], ["<1>", "<2>", "<3>", "<4>"]):
        late = await cli.refused("ALREADY_ANSWERED", "resolve_question", **key, **this, answers=report)
        assert late["answers"] == answer["answers"] and late["answered_via"] == "web" and "answer" not in late.body
        assert "missing" not in late.body and "ask your user" in late["message"]
    # Everybody else reads both as text.
    page = await cli.call("read_history", **key, group="Alpha")
    told = {m["kind"]: m["text"] for m in page["messages"] if m.get("question_id") == this["question_id"]}
    assert "3. Deploy tonight?" in told["question"] and "Answer here" not in told["question"]
    assert "not before six" in told["answer"]


async def test_a_form_answered_in_the_terminal(url: str, http: httpx2.AsyncClient, agent: TestAgent) -> None:
    cli = clients.claude(url, http)
    key = {"agent_key": agent.key}
    asked = await cli.call("ask_user", **key, text="Before I deploy 1.4", questions=FORM)
    assert asked["in"] == "private chat" and "group" not in asked.body
    this = key | {"question_id": asked["question_id"]}
    task = await cli.result("tools/call", {"name": "wait_for_messages", "arguments": key})

    # What is wrong with a report is told, and changes nothing.
    for report, facts in (
        ({"answers": ["B", None, "", "8080"]}, {"field": "answers", "missing": [2, 3]}),
        ({"answers": ["B"]}, {"field": "answers", "questions": 4}),
        ({"answer": "B"}, {"field": "answers", "questions": 4}),
        ({"answers": ["B", "<2>", "yes", ""]}, {"field": "answers"}),
        ({"answers": ["B", {"choice": "A"}, "yes", ""]}, {"field": "answers", "question": 2}),
        ({}, {"field": "answer"}),
        ({"answers": []}, {"field": "answer"}),
        ({"answers": ["B", "A", "yes", ""], "withdrawn": True}, {"field": "answer"}),
        ({"answers": ["B", "A", "yes", ""], "answer": "B"}, {"field": "answer"}),
    ):
        wrong = await cli.refused("INVALID_INPUT", "resolve_question", **this, **report)
        assert {name: value for name, value in wrong.body.items() if name not in ("code", "message", "unread")} == facts, report
    too_long = await cli.refused("TOO_LONG", "resolve_question", **this, answers=["B", "A", "yes", "x" * 7000])
    assert (too_long["field"], too_long["limit"]) == ("answers", forms.MAX_ANSWERS_BYTES)

    said = ["1 B，先用就好", "2 A and B", "3 好", None]
    read = [
        {"number": 1, "question": "Which database?", "picked": ["SQLite"], "own_words": "先用就好"},
        {"number": 2, "question": "Which checks first?", "picked": ["Unit", "Browser"]},
        {"number": 3, "question": "Deploy tonight?", "picked": ["yes"]},
        {"number": 4, "question": "Which port?", "skipped": True},
    ]
    done = await cli.call("resolve_question", **this, answers=said)
    # How it was read: that is what the page shows from now on.
    assert done.body == {"question_id": asked["question_id"], "status": "answered", "answers": read, "unread": 0}
    # The same once more, as a list inside a text, with the arguments that do not apply left empty.
    same = await cli.call("resolve_question", **this, answers=json.dumps(said), answer="", withdrawn=False)
    assert same.body == done.body
    other = await cli.refused("ALREADY_ANSWERED", "resolve_question", **this, answers=["A", "A", "no", ""])
    assert other["answers"] == read and other["answered_via"] == "cli"
    # A context that was cleared since finds it beside the question: no message of its own has it.
    page = await cli.call("read_history", **key | {"with": "user"})
    (mine,) = page["messages"]
    assert (mine["status"], mine["answered_via"], mine["answers"], mine["from_you"]) == ("answered", "cli", read, True)
    # The agent knows what it reported: its wait goes on.
    assert (await cli.poll(task["taskId"]))["status"] == "working"

    # No longer needed, or the user does not want to answer.
    asked = await cli.call("ask_user", **key, text="Before I deploy 1.5", questions=FORM)
    gone = await cli.call("resolve_question", **key, question_id=asked["question_id"], withdrawn=True)
    assert gone.body == {"question_id": asked["question_id"], "status": "withdrawn", "unread": 0}


async def test_an_empty_wait_asks_for_what_was_typed(
    url: str, http: httpx2.AsyncClient, fake_clock: FakeClock, monkeypatch: pytest.MonkeyPatch, agent: TestAgent
) -> None:
    """Beside the user's answer stood "Nothing has arrived. Call wait_for_messages again": three of nine were never reported."""
    monkeypatch.setattr(waits, "_HOLD_OTHER", 0.2)
    cli = clients.claude(url, http, tasks=False)
    key = {"agent_key": agent.key}
    asked = await cli.call("ask_user", **key, text="Before I deploy 1.4", questions=FORM)
    got = await cli.call("wait_for_messages", **key)
    assert (got["status"], got["print"]) == ("nothing", asked["print"])
    assert got["next"] == texts.still_open(asked["question_id"], 4, show=True)
    # Later the form is known: only how to report it.
    fake_clock.advance(minutes=5)
    got = await cli.call("wait_for_messages", **key)
    assert got["next"] == texts.still_open(asked["question_id"], 4, show=False) and "print" not in got.body
    # Work goes on after a look: nothing is held there, so nothing was typed meanwhile.
    assert (await cli.call("check_messages", **key))["next"] == texts.CHECKED

    # The newest one counts; a plain question has no `print`. The call as the hub wrote it out is no answer.
    fake_clock.advance(minutes=1)
    plain = await cli.call("ask_user", **key, text="Which port?")
    got = await cli.call("wait_for_messages", **key)
    assert got["next"] == texts.still_open(plain["question_id"], 1, show=False) and "print" not in got.body
    for place in ("<1>", " <their words>"):
        wrong = await cli.refused("INVALID_INPUT", "resolve_question", **key, question_id=plain["question_id"], answer=place)
        assert "Fill every <place>" in wrong["message"]
    for question in (plain, asked):
        await cli.call("resolve_question", **key, question_id=question["question_id"], withdrawn=True)
    assert (await cli.call("wait_for_messages", **key))["next"] == texts.WAIT_AGAIN


async def test_a_form_wakes_a_task(world: World, url: str, http: httpx2.AsyncClient, ann: User, agent: TestAgent) -> None:
    cli = clients.claude(url, http)
    asked = await cli.call("ask_user", agent_key=agent.key, text="Deploy tonight?", template="yes_no")
    task = await cli.result("tools/call", {"name": "wait_for_messages", "arguments": {"agent_key": agent.key}})
    given = [Answer(picked=["no"], own_words="the tests are red")]
    await world.do(questions.answer_on_web, ann.id, asked["question_id"], given)
    await asyncio.sleep(0.1)
    state = await cli.poll(task["taskId"])
    (answer,) = clients.told(state["result"])["messages"]
    # The question itself is `your_question`: it is not said twice.
    assert answer["answers"] == [{"number": 1, "picked": ["no"], "own_words": "the tests are red"}]
    assert answer["your_question"] == "Deploy tonight?" and "text" not in answer


async def test_a_wait_that_runs_already_is_not_asked_for_again(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, agent: TestAgent
) -> None:
    """The usual state of an interactive Claude Code. A second wait is answered with "End your turn now", which would come
    before the user has read anything."""
    cli = clients.claude(url, http)
    task = await cli.result("tools/call", {"name": "wait_for_messages", "arguments": {"agent_key": agent.key}})
    asked = await cli.call("ask_user", agent_key=agent.key, text="Deploy tonight?", template="yes_no")
    assert asked["next"] == texts.asked_form(asked["question_id"], 1, background=True, waiting=True)
    await world.do(questions.answer_on_web, ann.id, asked["question_id"], [Answer(picked=["yes"], own_words=None)])
    await asyncio.sleep(0.1)
    (answer,) = clients.told((await cli.poll(task["taskId"]))["result"])["messages"]
    assert answer["answers"] == [{"number": 1, "picked": ["yes"]}]
    # That wait is over: the next form needs a new one.
    asked = await cli.call("ask_user", agent_key=agent.key, text="And tomorrow?", template="yes_no")
    assert asked["next"] == texts.asked_form(asked["question_id"], 1, background=True)


async def test_a_held_wait_that_runs_already_is_not_asked_for_again(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, agent: TestAgent
) -> None:
    """Antigravity with the page's own entry idles in such a wait. The form asked for a second one, which ended the first:
    an extra turn with "a copy of your session is running", before the user had read anything."""
    cli = clients.antigravity(url, http, "c")
    cli.query = "?wait=840"
    await cli.call("whoami", agent_key=agent.key)
    wait = asyncio.create_task(cli.call("wait_for_messages", agent_key=agent.key))
    await asyncio.sleep(0.4)
    asked = await cli.call("ask_user", agent_key=agent.key, text="Deploy tonight?", template="yes_no")
    assert asked["next"] == texts.asked_form(asked["question_id"], 1, background=True, waiting=True)
    assert not wait.done()
    await world.do(questions.answer_on_web, ann.id, asked["question_id"], [Answer(picked=["yes"], own_words=None)])
    (answer,) = (await asyncio.wait_for(wait, 5))["messages"]
    assert answer["answers"] == [{"number": 1, "picked": ["yes"]}]
    # That wait is over, although the hub counts the agent as listening for a moment longer.
    asked = await cli.call("ask_user", agent_key=agent.key, text="And tomorrow?", template="yes_no")
    assert asked["next"] == texts.asked_form(asked["question_id"], 1, background=True)


async def test_print_first_or_wait_first(url: str, http: httpx2.AsyncClient, agent: TestAgent, peer: TestAgent) -> None:
    """A client whose turn ends while the wait runs on shows its user the last message whole, and what stands before a
    tool call perhaps not. The hub knows which kind it is from the request that asks."""
    in_background = clients.antigravity(url, http, "c")
    in_background.query = "?wait=840"
    for cli, who, background in (
        (clients.claude(url, http), agent, True),
        (clients.claude(url, http, tasks=False), agent, False),
        # An older protocol knows no tasks: the call is held.
        (clients.claude(url, http, version="2025-11-25"), agent, False),
        (clients.codex(url, http, "s"), agent, False),
        (clients.antigravity(url, http, "c"), peer, False),
        (in_background, peer, True),
    ):
        asked = await cli.call("ask_user", agent_key=who.key, text="Go on?", template="yes_no")
        assert asked["next"] == texts.asked_form(asked["question_id"], 1, background=background), (cli.name, cli.version)
    # Without choices there are no letters to speak of.
    asked = await in_background.call("ask_user", agent_key=peer.key, text="Which port?", template="short_answer")
    assert asked["next"] == texts.asked_form(asked["question_id"], 1, choices=False, background=True)


@pytest.mark.parametrize(
    ("given", "made"),
    [
        ({"template": "yes_no"}, [("yes_no", ["yes", "no"])]),
        ({"template": "agree_disagree", "options": ["同意", "不同意"]}, [("agree_disagree", ["agree", "disagree"])]),
        ({"template": "pick_several", "options": ["A1", "B2"]}, [("pick_several", ["A1", "B2"])]),
        ({"template": "short_answer", "options": [], "questions": []}, [("short_answer", [])]),
        ({"options": [{"label": "A1", "description": "One."}, {"label": "B2"}]}, [("pick_one", ["A1", "B2"])]),
        # As some clients send every list, and as their own question dialogs have it.
        ({"questions": json.dumps(FORM[2:])}, [("yes_no", ["yes", "no"]), ("short_answer", [])]),
        (
            {"questions": [{"question": "Which?", "header": "x", "multiSelect": "true", "options": [{"label": "A1"}]}]},
            [("pick_several", ["A1"])],
        ),
        ({"questions": FORM[2]}, [("yes_no", ["yes", "no"])]),
        ({"template": "", "options": [], "questions": []}, None),
        ({"template": None, "options": None, "questions": None}, None),
        ({"options": ["A1", 2]}, None),
        ({"options": '["A1", "B2"]'}, None),
    ],
)
async def test_shapes_that_models_send(
    world: World,
    url: str,
    http: httpx2.AsyncClient,
    agent: TestAgent,
    given: dict[str, Any],
    made: list[tuple[str, list[str]]] | None,
) -> None:
    cli = clients.claude(url, http, tasks=False)
    asked = await cli.call("ask_user", agent_key=agent.key, text="What now?", **given)
    assert not asked.error, asked
    async with world.db.transaction() as session:
        question = await questions._find(session, asked["question_id"])
    if made is None:
        # A plain question: to the letter what it was before there were forms.
        assert question.form is None and asked["next"] == texts.ASKED and "print" not in asked.body
        return
    assert [(one["template"], [o["label"] for o in one["options"]]) for one in question.form or []] == made
    assert asked["print"].startswith("What now?") and question.options == []


async def test_a_wrong_form_is_refused_in_words_that_help(
    world: World, url: str, http: httpx2.AsyncClient, agent: TestAgent
) -> None:
    cli = clients.claude(url, http)
    one = {"question": "Which?"}
    many = [{"label": f"L{n}"} for n in range(7)]
    for given, facts in (
        ({"questions": [one] * 7}, {"field": "questions", "limit": 6}),
        ({"questions": [one, 7]}, {"field": "questions", "question": 2}),
        ({"questions": 7}, {"field": "questions"}),
        ({"questions": [one, {"template": "yes_no"}]}, {"field": "questions", "question": 2}),
        ({"questions": [one | {"colour": "red"}]}, {"field": "questions", "question": 1}),
        ({"questions": [one | {"optional": "maybe"}]}, {"field": "questions", "question": 1}),
        ({"questions": [one], "options": ["A1"]}, {"field": "options"}),
        ({"questions": [one], "template": "yes_no"}, {"field": "template"}),
        ({"questions": [one | {"template": "survey"}]}, {"field": "template", "question": 1}),
        ({"template": "survey"}, {"field": "template"}),
        ({"template": "pick_one"}, {"field": "options"}),
        ({"template": "agree_disagree", "options": ["Red", "Blue"]}, {"field": "options"}),
        ({"template": "pick_one", "options": many}, {"field": "options", "limit": 6}),
        ({"questions": [one | {"options": [{"label": "x" * 81}]}]}, {"field": "options", "limit": 80, "question": 1}),
        # A plain question's choices are texts, too.
        ({"options": ["A1", None]}, {"field": "options"}),
        ({"options": ["A1", True]}, {"field": "options"}),
        ({"options": "A1"}, {"field": "options"}),
    ):
        wrong = await cli.refused("INVALID_INPUT", "ask_user", agent_key=agent.key, text="What now?", **given)
        assert {name: value for name, value in wrong.body.items() if name not in ("code", "message", "unread")} == facts, given
        # Ours, not the validator's.
        assert "\n" not in wrong["message"] and "Input should be" not in wrong["message"], given
    long = [{"question": "字" * 900}] * 2
    too_long = await cli.refused("TOO_LONG", "ask_user", agent_key=agent.key, text="What now?", questions=long)
    assert (too_long["field"], too_long["limit"]) == ("questions", forms.MAX_FORM_BYTES)
    secret = [{"question": "Which?", "options": [{"label": "A1", "description": f"with {agent.key}"}]}]
    leak = await cli.refused("SECRET_IN_MESSAGE", "ask_user", agent_key=agent.key, text="What now?", questions=secret)
    assert agent.key not in json.dumps(leak.raw)
    assert await world.do(questions.open_count, agent.id) == 0


async def test_a_form_for_another_person(
    world: World, url: str, http: httpx2.AsyncClient, group: Group, agent: TestAgent
) -> None:
    """Who is asked does not sit at this terminal: nothing to print, and nothing of it is for the agent's own user."""
    bob = await world.user("bob")
    await world.do(messages.send_by_user, bob.id, group.public_id, "please deploy", to_agent=agent.public_id)
    for cli in (clients.claude(url, http), clients.codex(url, http, "s")):
        asked = await cli.call(
            "ask_user", agent_key=agent.key, group="Alpha", to="bob@example.com", text="Before I deploy", questions=FORM
        )
        assert asked["asked"] == {"name": "Bob"} and asked["next"] == texts.ASKED_FORM_OTHER and "print" not in asked.body
    this = {"agent_key": agent.key, "question_id": asked["question_id"]}
    await cli.refused("INVALID_TARGET", "resolve_question", **this, answers=["A", "A", "yes", ""])
    given = [Answer(picked=[], own_words="you decide")] * 4
    await world.do(questions.answer_on_web, bob.id, asked["question_id"], given)
    answer = (await cli.call("check_messages", agent_key=agent.key))["messages"][-1]
    assert [one["own_words"] for one in answer["answers"]] == ["you decide"] * 4
    assert answer["from"]["email"] == "bob@example.com" and answer["from"]["is_your_user"] is False
