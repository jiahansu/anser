"""Major item 09 — questions to a person (architecture section 4, "Questions to a person"). Plan: item 09."""

import json
import re
import threading
import time

from lib import hub, mcp
from lib.hub import BASE, eq, expect, once, spawn, wait_for
from lib.mcp import Agent

ITEM = "09 Questions to a person"

QUESTION_ID = re.compile(r"q-[2-9a-hjkmnp-z]{8}")


@once
def ann() -> hub.Web:
    return hub.person("m09-ann", "Ann Nine")


@once
def bob() -> hub.Web:
    return hub.person("m09-bob", "Bob Nine")


@once
def group() -> dict:
    return mcp.new_group(ann(), "m09-questions")


@once
def asker() -> Agent:
    return mcp.member(ann(), group()["id"], "asker")


@once
def other() -> Agent:
    return mcp.member(bob(), group()["id"], "other", "codex")


def of(user: hub.Web, qid: str, status: str = "open") -> dict | None:
    return next((q for q in user.get(f"/questions?status={status}")["items"] if q["id"] == qid), None)


def settle(agent: Agent) -> None:
    """Withdraws whatever the agent still has open: five at once is the limit."""
    for question in agent.ok("whoami") and ann().get("/questions?status=open")["items"]:
        if question["agent"]["id"] == agent.id:
            agent.ok("resolve_question", question_id=question["id"], withdrawn=True)


def t9_1() -> str:
    agent = asker()
    other()
    asked = agent.ok("ask_user", text="9.1 Which branch shall I use?")
    qid = asked["question_id"]
    expect(QUESTION_ID.fullmatch(qid), f"question id: {qid}")
    eq((asked["status"], asked["asked"], asked["in"]), ("open", {"name": "Ann Nine"}, "private chat"), "the result")
    for words in ("print the same question", "terminal", "question dialog", "resolve_question", "twice", "permission prompts"):
        expect(words in asked["next"], f"the result says: {words}")
    seen = of(ann(), qid)
    eq((seen["text"], seen["to"]["email"], seen["group"], seen["options"], seen["status"], seen["can_answer"]),
       ("9.1 Which branch shall I use?", ann().email, None, [], "open", True), "GET /questions of the asked person")  # fmt: skip
    eq(seen["agent"], {"id": agent.id, "name": "asker", "brand": "claude-code"}, "who asks")
    expect(qid in [q["id"] for q in ann().get("/todo")["questions"]], "in her to-do")
    eq(of(bob(), qid), None, "nobody else is asked")
    message = next(m for m in ann().get(f"/agents/{agent.id}/direct")["items"] if m["kind"] == "question")
    eq(
        (message["text"], message["question"]["id"], message["receipt"], message["group"]),
        ("9.1 Which branch shall I use?", qid, None, None),
        "the question stands in the private chat",
    )
    bob().refused("GET", f"/agents/{agent.id}/direct", None, 403, "FORBIDDEN")
    eq(other().ok("check_messages").texts.count("9.1 Which branch shall I use?"), 0, "no agent gets a question")
    eq(
        agent.ok("ask_user", text="9.1 Which branch shall I use?")["question_id"],
        qid,
        "asking the same thing again returns the open question",
    )
    agent.ok("resolve_question", question_id=qid, withdrawn=True)
    return f"{qid}: asked privately, shown to its user only, delivered to no agent"


def t9_2() -> str:
    agent, gid = asker(), group()["id"]
    options = ["main", "release", "main", "  a   new   one  "]
    asked = agent.ok("ask_user", text="9.2 Which branch, everybody can see this?", group=gid, options=options)
    qid = asked["question_id"]
    eq(asked["group"], {"id": gid, "name": group()["name"]}, "asked in the group")
    seen = of(ann(), qid)
    eq((seen["options"], seen["group"]["id"]), (["main", "release", "a new one"], gid), "options: tidied, doubles dropped")
    message = next(m for m in bob().get(f"/groups/{gid}/messages")["items"] if m["kind"] == "question")
    eq(
        (message["question"]["id"], message["question"]["can_answer"], message["to"]["email"]),
        (qid, False, ann().email),
        "every user reads it in the group, only the asked one can answer",
    )
    eq(other().ok("check_messages").texts.count("9.2 Which branch, everybody can see this?"), 0, "delivered to no agent")
    agent.refused("INVALID_INPUT", "ask_user", text="9.2 too many", options=[f"option {n}" for n in range(7)])
    agent.refused("INVALID_INPUT", "ask_user", text="9.2 too long", options=["x" * 81])
    eq(
        len(
            of(ann(), agent.ok("ask_user", text="9.2 six are fine", options=[f"option {n}" for n in range(6)])["question_id"])[
                "options"
            ]
        ),
        6,
        "six options are fine",
    )
    agent.refused("INVALID_INPUT", "ask_user", text="   ")
    settle(agent)
    return "a group question is public to users; up to 6 options of at most 80 characters"


def t9_3() -> str:
    agent = asker()
    mcp.drain(agent)
    qid = agent.ok("ask_user", text="9.3 Deploy now? " + "context " * 40)["question_id"]
    ann().do("POST", f"/questions/{qid}/answer", {"text": "9.3 Yes, deploy."}, 204)
    got = agent.ok("check_messages")
    answer = got["messages"][0]
    eq(
        (answer["kind"], answer["text"], answer["question_id"], answer["audience"], answer["to"]),
        ("answer", "9.3 Yes, deploy.", qid, "direct", "you"),
        "the answer arrives in the agent's inbox",
    )
    eq(
        answer["from"],
        {"type": "user", "name": "Ann Nine", "email": ann().email, "is_your_user": True},
        "from the signed-in account",
    )
    eq(answer["note"], "From the person you asked, signed in.", "the wrapper says who answered")
    expect(
        answer["your_question"].startswith("9.3 Deploy now?") and len(answer["your_question"]) <= 200,
        "with the beginning of the question it belongs to",
    )
    done = of(ann(), qid, "answered")
    eq(
        (done["status"], done["answer"], done["answered_via"], done["can_answer"]),
        ("answered", "9.3 Yes, deploy.", "web", False),
        "answered on the web",
    )
    expect(done["answered_at"], "when")
    eq(of(ann(), qid), None, "no longer open")
    log = ann().get(f"/ops?agent={agent.id}&action=question_answered")["items"][0]
    eq(
        (log["actor"]["type"], log["detail"].get("via"), log["detail"].get("question_id")),
        ("user", "web", qid),
        "logged with who and how, without the text",
    )
    expect("Yes, deploy" not in json.dumps(log), "the log holds no text")
    agent.ok("check_messages", last_seen=got.last_no)
    return "a web answer reaches the agent as kind answer, from the signed-in person"


def t9_4() -> str:
    agent, gid = asker(), group()["id"]
    qid = agent.ok("ask_user", text="9.4 Only Ann may answer this", group=gid)["question_id"]
    bob().refused("POST", f"/questions/{qid}/answer", {"text": "let me"}, 403, "FORBIDDEN")
    hub.admin().refused("POST", f"/questions/{qid}/answer", {"text": "as admin"}, 403, "FORBIDDEN")
    eq(of(ann(), qid)["status"], "open", "still open")
    ann().refused("POST", "/questions/q-23456789/answer", {"text": "x"}, 404, "QUESTION_NOT_FOUND")
    ann().refused("POST", "/questions/not-an-id/answer", {"text": "x"}, 404, "QUESTION_NOT_FOUND")
    ann().refused("POST", f"/questions/{qid}/answer", {"text": "  "}, 422, "INVALID_INPUT")
    ann().refused("POST", f"/questions/{qid}/answer", {}, 422, "INVALID_INPUT")
    ann().refused("GET", "/questions?status=whatever", None, 422, "INVALID_INPUT")
    other().refused("QUESTION_NOT_FOUND", "resolve_question", question_id=qid, withdrawn=True)
    agent.refused("QUESTION_NOT_FOUND", "resolve_question", question_id="q-23456789", withdrawn=True)
    agent.ok("resolve_question", question_id=qid, withdrawn=True)
    return "only the asked person answers on the web; only the asking agent resolves"


def t9_5() -> str:
    agent = asker()
    qid = agent.ok("ask_user", text="9.5 Answered in the terminal")["question_id"]
    agent.refused("INVALID_INPUT", "resolve_question", question_id=qid)
    agent.refused("INVALID_INPUT", "resolve_question", question_id=qid, answer="yes", withdrawn=True)
    done = agent.ok("resolve_question", question_id=qid, answer="9.5 she said yes")
    eq((done["question_id"], done["status"]), (qid, "answered"), "resolve_question with the answer")
    seen = of(ann(), qid, "answered")
    eq((seen["answer"], seen["answered_via"]), ("9.5 she said yes", "cli"), "the web shows it as reported by the agent")
    eq(
        agent.ok("resolve_question", question_id=qid, answer="9.5 she said yes")["status"],
        "answered",
        "repeating the same report is fine",
    )
    refused = agent.refused("ALREADY_ANSWERED", "resolve_question", question_id=qid, answer="9.5 something else")
    eq((refused["answer"], refused["answered_via"]), ("9.5 she said yes", "cli"), "another report is refused, with the first")

    gone = agent.ok("ask_user", text="9.5 No longer needed")["question_id"]
    eq(agent.ok("resolve_question", question_id=gone, withdrawn=True)["status"], "withdrawn", "withdrawn")
    eq(agent.ok("resolve_question", question_id=gone, withdrawn=True)["status"], "withdrawn", "again: fine")
    closed = ann().refused("POST", f"/questions/{gone}/answer", {"text": "too late"}, 409, "QUESTION_CLOSED")
    eq(
        (closed["status"], closed["answer"], closed["answered_via"]),
        ("withdrawn", None, None),
        "the web learns that it was withdrawn",
    )
    eq(of(ann(), gone, "withdrawn")["status"], "withdrawn", "GET /questions?status=withdrawn")
    return "resolve_question reports the CLI answer (answered_via cli) or withdraws"


def t9_6() -> str:
    agent = asker()
    web_first = agent.ok("ask_user", text="9.6 Web first")["question_id"]
    ann().do("POST", f"/questions/{web_first}/answer", {"text": "9.6 from the web"}, 204)
    refused = agent.refused("ALREADY_ANSWERED", "resolve_question", question_id=web_first, answer="9.6 from the terminal")
    eq((refused["answer"], refused["answered_via"]), ("9.6 from the web", "web"), "the agent gets the web answer")
    expect("ask your user there which one counts" in refused["message"], "and is told to ask when the two differ")
    eq(of(ann(), web_first, "answered")["answer"], "9.6 from the web", "the first answer stays")

    cli_first = agent.ok("ask_user", text="9.6 CLI first")["question_id"]
    agent.ok("resolve_question", question_id=cli_first, answer="9.6 from the terminal")
    closed = ann().refused("POST", f"/questions/{cli_first}/answer", {"text": "9.6 from the web"}, 409, "QUESTION_CLOSED")
    eq(
        (closed["status"], closed["answer"], closed["answered_via"]),
        ("answered", "9.6 from the terminal", "cli"),
        "the web gets 409 with the reported answer",
    )
    eq(of(ann(), cli_first, "answered")["answered_via"], "cli", "first answer wins")
    mcp.drain(agent)
    return "first answer wins: ALREADY_ANSWERED for the agent, 409 QUESTION_CLOSED for the web, each with the answer"


def t9_7() -> str:
    agent = asker()
    settle(agent)
    open_ones = [agent.ok("ask_user", text=f"9.7 question {n}")["question_id"] for n in range(5)]
    refused = agent.refused("TOO_MANY_QUESTIONS", "ask_user", text="9.7 question 5")
    eq(sorted(refused["open"]), sorted(open_ones), "the sixth is refused, with the open ones")
    eq(agent.ok("ask_user", text="9.7 question 2")["question_id"], open_ones[2], "repeating an open one is not a sixth")
    agent.ok("resolve_question", question_id=open_ones[0], withdrawn=True)
    sixth = agent.ok("ask_user", text="9.7 question 5")["question_id"]
    expect(sixth not in open_ones, "once one is settled there is room again")
    eq(other().ok("ask_user", text="9.7 another agent asks")["status"], "open", "another agent has its own five")
    settle(agent)
    other().ok("resolve_question", question_id=bob().get("/questions")["items"][0]["id"], withdrawn=True)
    return "five open questions per session agent; the sixth TOO_MANY_QUESTIONS"


def t9_8() -> str:
    agent = asker()
    mcp.drain(agent)
    qid = agent.ok("ask_user", text="9.8 Nobody answers this")["question_id"]
    hub.shift(f"UPDATE questions SET created_at = now() - interval '6 days 23 hours' WHERE public_id = '{qid}'")
    time.sleep(4)
    eq(of(ann(), qid)["status"], "open", "after 6 days and 23 hours: still open")
    hub.shift(f"UPDATE questions SET created_at = now() - interval '7 days 1 minute' WHERE public_id = '{qid}'")
    wait_for(lambda: of(ann(), qid, "expired"), "the sweeper lets a question expire after 7 days", 15)
    told = agent.ok("check_messages")
    expect(
        len(told.texts) == 1 and qid in told.texts[0] and "7 days" in told.texts[0],
        f"the agent is told, so that it does not wait for ever: {told.texts}",
    )
    eq(told["messages"][0]["kind"], "system", "by the hub")
    closed = ann().refused("POST", f"/questions/{qid}/answer", {"text": "sorry, late"}, 409, "QUESTION_CLOSED")
    eq(closed["status"], "expired", "and the web says that it is too late")
    agent.refused("QUESTION_CLOSED", "resolve_question", question_id=qid, answer="late")
    eq(ann().get(f"/ops?agent={agent.id}&action=question_expired")["items"][0]["actor"]["type"], "system", "logged")
    mcp.drain(agent)
    return "an open question expires after 7 days with a system message to the agent"


def t9_9() -> str:
    gid = group()["id"]
    leaver = mcp.member(ann(), gid, "leaver")
    in_group = leaver.ok("ask_user", text="9.9 asked in the group", group=gid)["question_id"]
    private = leaver.ok("ask_user", text="9.9 asked privately")["question_id"]
    leaver.ok("leave_group", group=gid)
    eq(of(ann(), in_group, "closed")["status"], "closed", "what it asked in the group it left is closed")
    eq(of(ann(), private)["status"], "open", "its private question stays")
    closed = ann().refused("POST", f"/questions/{in_group}/answer", {"text": "x"}, 409, "QUESTION_CLOSED")
    eq(closed["status"], "closed", "the web is told")
    ann().do("POST", f"/agents/{leaver.id}/remove", None, 204)
    eq(of(ann(), private, "closed")["status"], "closed", "removing the agent closes the rest")
    return "questions close when the asking agent leaves that group or is removed"


def t9_10() -> str:
    agent, gid = asker(), group()["id"]
    agent.refused("TARGET_NOT_FOUND", "ask_user", text="9.10 for Bob", group=gid, to=hub.address("m09-nobody"))
    agent.refused("INVALID_TARGET", "ask_user", text="9.10 for an agent", group=gid, to=other().id)
    agent.refused("INVALID_TARGET", "ask_user", text="9.10 for Bob, privately", to=bob().email)
    bob().do("POST", f"/groups/{gid}/messages", {"text": "9.10 Bob writes in the group"}, 201)
    qid = agent.ok("ask_user", text="9.10 Bob, which region?", group=gid, to=bob().email)["question_id"]
    eq((of(bob(), qid)["can_answer"], of(ann(), qid)), (True, None), "a person who wrote in the group can be asked there")
    refused = agent.refused("INVALID_TARGET", "resolve_question", question_id=qid, answer="Bob told me")
    expect("own user" in refused["message"], "an agent reports CLI answers of its own user only")
    ann().refused("POST", f"/questions/{qid}/answer", {"text": "for Bob"}, 403, "FORBIDDEN")
    mcp.drain(agent)
    bob().do("POST", f"/questions/{qid}/answer", {"text": "9.10 eu-west"}, 204)
    answer = agent.ok("check_messages")["messages"][-1]
    eq(
        (answer["kind"], answer["from"]["email"], answer["from"]["is_your_user"]),
        ("answer", bob().email, False),
        "the answer says that it is not from its own user",
    )
    eq(answer["note"], "From the person you asked, signed in.", "but from the person it asked")
    mcp.drain(agent)
    mcp.drain(other())
    return "a question to another person: only in a group where that person wrote; answered on the web only"


# --- forms: several questions in one call, or one from a template ---


def option(label: str, description: str | None = None) -> dict:
    return {"label": label, "description": description}


def entry(question: str | None, template: str, *options: str | dict, optional: bool = False) -> dict:
    """One question of a form as the web API gives it (`FormQuestion` of types.ts)."""
    options = [option(one) if isinstance(one, str) else one for one in options]
    return {"question": question, "template": template, "options": options, "optional": optional}


def said(*picked: str, words: str | None = None) -> dict:
    """One answer as the page sends and shows it (`FormAnswer`)."""
    return {"picked": list(picked), "own_words": words}


def told(number: int, question: str | None, *picked: str, words: str | None = None) -> dict:
    """The same as the agent gets it: what does not apply is absent."""
    found = {"number": number} | ({"question": question} if question else {})
    found |= ({"picked": list(picked)} if picked else {}) | ({"own_words": words} if words else {})
    return found if picked or words else found | {"skipped": True}


# Every kind of question, the last one optional: as an agent asks, as the web shows it, as its message reads.
FOUR = [
    {"question": "Which database?", "options": [option("PostgreSQL", "Runs here already."), {"label": "SQLite"}]},
    {
        "question": "Which checks first?",
        "template": "pick_several",
        "options": [option("Unit"), option("Browser"), option("Lint")],
    },
    {"question": "Deploy tonight?", "template": "yes_no"},
    {"question": "Which port?", "template": "short_answer", "optional": True},
]
FORM = [
    entry("Which database?", "pick_one", option("PostgreSQL", "Runs here already."), "SQLite"),
    entry("Which checks first?", "pick_several", "Unit", "Browser", "Lint"),
    entry("Deploy tonight?", "yes_no", "yes", "no"),
    entry("Which port?", "short_answer", optional=True),
]
LINES = [
    "1. Which database?",
    "   A) PostgreSQL: Runs here already.",
    "   B) SQLite",
    "2. Which checks first?",
    "   A) Unit",
    "   B) Browser",
    "   C) Lint",
    "3. Deploy tonight?",
    "4. Which port?",
]
# A complete answer from the page, and what the agent reads of it.
GIVEN = [said("SQLite", words="but only for now"), said("Unit", "Lint"), said("yes"), said()]
READ = [
    told(1, "Which database?", "SQLite", words="but only for now"),
    told(2, "Which checks first?", "Unit", "Lint"),
    told(3, "Deploy tonight?", "yes"),
    told(4, "Which port?"),
]
LIMIT = 9 * 1024


def form_agent(name: str, kind: str = "claude", **options) -> Agent:
    """Of one sub-item: 30 messages a minute and five open questions are limits per agent."""
    agent = mcp.member(ann(), group()["id"], name, kind, **options)
    mcp.drain(agent)
    return agent


def printed(asked: mcp.Told, lines: list[str]) -> str:
    """`print` holds exactly these lines, a blank one, and how to answer with the page's address. "…" at the end of a line:
    there the hub adds a word of its own. Returns the last line."""
    shown = asked["print"].split("\n")
    eq(len(shown), len(lines) + 2, f"the lines of `print`: {shown}")
    for line, wanted in zip(shown, lines, strict=False):
        more = wanted.endswith("…") and line.startswith(wanted[:-1]) and len(line) > len(wanted)
        expect(more or line == wanted, f"a line of `print`: expected {wanted!r}, got {line!r}")
    eq(shown[-2], "", "a blank line before how to answer")
    expect(f"{BASE}/todo" in shown[-1], f"where else to answer: {shown[-1]!r}")
    return shown[-1]


def first_step(asked: mcp.Told) -> str:
    """What the result tells the agent to do first: write `print` to its user, or wait."""
    at = [asked["next"].find(words) for words in ("`print`", "wait_for_messages")]
    expect(min(at) >= 0, f"`next` names both: {asked['next']}")
    return "print" if at[0] < at[1] else "wait"


def in_place(user: hub.Web, place: str, qid: str, kind: str = "question") -> list[dict]:
    """The messages of this question in a conversation."""
    return [m for m in user.get(place)["items"] if m["kind"] == kind and m["question"]["id"] == qid]


def of_agent(agent: Agent, status: str = "open") -> list[dict]:
    return [q for q in ann().get(f"/questions?status={status}")["items"] if q["agent"]["id"] == agent.id]


def received(agent: Agent) -> list[dict]:
    """Everything that waits for the agent, each message once, confirmed."""
    found, last = [], None
    while messages := agent.ok("check_messages", last_seen=last).get("messages"):
        found += messages
        last = messages[-1]["no"]
    return found


def secret_refused(agent: Agent, what: str, tool: str, **call) -> None:
    """Neither the refusal nor a failure of this check repeats the secret: what the hub answers to such a call goes nowhere."""
    got = agent.call(tool, **call)
    expect(got.code == "SECRET_IN_MESSAGE", f"a secret in {what}: SECRET_IN_MESSAGE, not {got.code or 'taken'}")
    hub.asserted("SECRET_IN_MESSAGE")
    hub.no_connect_code(got.body, f"the refusal of {what}")
    expect(agent.key not in json.dumps(got.body), f"no key in the refusal of {what}")


def expire(qid: str) -> None:
    hub.shift(f"UPDATE questions SET created_at = now() - interval '7 days 1 minute' WHERE public_id = '{qid}'")
    wait_for(lambda: of(ann(), qid, "expired"), "the sweeper lets the form expire", 15)


def t9_11() -> str:
    gid, place = group()["id"], f"/groups/{group()['id']}/messages"
    codex, heading = form_agent("form-codex", "codex"), "9.11 Before I deploy 1.4"
    asked = codex.ok("ask_user", text=heading, group=gid, questions=FOUR)
    qid = asked["question_id"]
    expect(QUESTION_ID.fullmatch(qid), f"a form has the id of a question: {qid}")
    eq(
        (asked["status"], asked["asked"], asked["group"]),
        ("open", {"name": "Ann Nine"}, {"id": gid, "name": group()["name"]}),
        "the result",
    )
    seen = of(ann(), qid)
    eq(seen["form"], FORM, "four questions in order, fixed choices as codes, descriptions apart")
    eq(
        (seen["text"], seen["options"], seen["answer"], seen["answers"], seen["can_answer"]),
        (heading, [], None, None, True),
        "`text` is the heading; the fields of a plain question are empty",
    )
    mine = [q["id"] for q in ann().get("/todo")["questions"] if q["agent"]["id"] == codex.id]
    eq(mine, [qid], "one entry in the to-do, not four")

    lines = [heading, "", *LINES]
    message = in_place(bob(), place, qid)
    eq([m["text"] for m in message], ["\n".join(lines)], "one message: every question with its letters, and no word of the hub's")
    eq((message[0]["question"]["form"], message[0]["question"]["can_answer"]), (FORM, False), "a colleague reads the form")
    eq([m for m in other().ok("check_messages")["messages"] if heading in m["text"]], [], "no agent gets it")
    shown = [heading, "", *LINES[:3], "2. Which checks first?…", *LINES[4:8], "   A) yes", "   B) no", "4. Which port?…"]
    printed(asked, shown)
    expect(asked["print"].isascii(), "an English form: the hub's words in it are English")

    eq(first_step(asked), "print", "Codex holds its wait: first `print`, then wait")
    for words in (
        f'question_id="{qid}", answers=["<1>", "<2>", "<3>", "<4>"]',
        "withdrawn=true",
        "question dialog",
        "exactly as it is",
    ):
        expect(words in asked["next"], f"`next` says: {words}")
    again = codex.ok("ask_user", text=heading, group=gid, questions=FOUR)
    eq((again["question_id"], again["print"]), (qid, asked["print"]), "the same form again is the open one")
    eq(len(in_place(bob(), place, qid)), 1, "and posts nothing")
    less = codex.ok("ask_user", text=heading, group=gid, questions=FOUR[:3])["question_id"]
    eq((less != qid, of(ann(), less)["form"]), (True, FORM[:3]), "the same heading over other questions is another form")

    claude = form_agent("form-claude", tasks=True)
    background = claude.ok("ask_user", text=heading, group=gid, questions=FOUR)
    eq(first_step(background), "wait", "Claude Code takes tasks, its wait runs on: first wait, `print` as the last message")
    eq(background["print"], asked["print"], "the same text for both")
    # The usual state of such a client: its wait runs already. A second one would be told to end the turn.
    task = claude.start_task()["taskId"]
    waiting = claude.ok("ask_user", text=heading, group=gid, questions=FOUR)
    eq((waiting["question_id"], waiting["print"]), (background["question_id"], asked["print"]), "still the same form")
    expect("do not call wait_for_messages again" in waiting["next"], f"its wait runs: no second one: {waiting['next']}")
    expect("last message of your turn" in waiting["next"], "and `print` is the last message of the turn")
    claude.rpc("tasks/cancel", {"taskId": task})
    codex.wait = 840
    eq(first_step(codex.ok("ask_user", text=heading, group=gid, questions=FOUR)), "wait", "so does a client whose URL has ?wait=")
    codex.wait = None

    chinese = claude.ok(
        "ask_user",
        text="9.11 部署 1.4 之前要先確認",
        questions=[
            {"question": "用哪個資料庫？", "options": [option("PostgreSQL", "這裡已經有。"), "SQLite"]},
            {"question": "今晚部署嗎？", "template": "yes_no"},
        ],
    )
    last = printed(
        chinese,
        [
            "9.11 部署 1.4 之前要先確認",
            "",
            "1. 用哪個資料庫？",
            "   A) PostgreSQL：這裡已經有。",
            "   B) SQLite",
            "2. 今晚部署嗎？",
            "   A) 是",
            "   B) 否",
        ],
    )
    expect(re.search("[\u4e00-\u9fff]", last), f"a Chinese form: the hub's words in it are Chinese: {last!r}")
    eq(
        [o["label"] for o in of(ann(), chinese["question_id"])["form"][1]["options"]],
        ["yes", "no"],
        "the codes stay: the page words them",
    )

    # Somebody else does not sit at this terminal.
    bob().do("POST", place, {"text": "9.11 Bob writes in the group"}, 201)
    for_bob = claude.ok("ask_user", text=heading, group=gid, questions=FOUR, to=bob().email)
    expect(
        "print" not in for_bob and "resolve_question" not in for_bob["next"],
        f"asked of a colleague: nothing to print: {for_bob.body}",
    )
    eq(of(bob(), for_bob["question_id"])["form"], FORM, "he has it on his page")
    for agent, qids in (
        (codex, (qid, less)),
        (claude, (background["question_id"], chinese["question_id"], for_bob["question_id"])),
    ):
        for one in qids:
            agent.ok("resolve_question", question_id=one, withdrawn=True)
    return f"{qid}: four questions, one id, one message, one to-do entry; `print` in the form's language, in the client's order"


def t9_12() -> str:
    agent = form_agent("form-templates")
    direct = f"/agents/{agent.id}/direct"

    def tried(**call) -> tuple[mcp.Told, dict]:
        """Asked, looked at on the page, withdrawn."""
        asked = agent.ok("ask_user", **call)
        seen = of(ann(), asked["question_id"])
        agent.ok("resolve_question", question_id=asked["question_id"], withdrawn=True)
        return asked, seen

    # Each alone: (template, options, the choices, does the hub add a word to the question?)
    for template, options, choices, adds in (
        ("yes_no", None, ("yes", "no"), False),
        ("agree_disagree", None, ("agree", "disagree"), True),
        ("pick_one", ["Blue-green", "In place"], ("Blue-green", "In place"), False),
        ("pick_several", ["Unit", "Browser", "Load"], ("Unit", "Browser", "Load"), True),
        ("short_answer", None, (), False),
    ):
        text = f"9.12 {template} alone"
        asked, seen = tried(text=text, template=template, options=options)
        eq(
            (seen["text"], seen["options"], seen["form"]),
            (text, [], [entry(None, template, *choices)]),
            f"{template}: `text` is the question",
        )
        lettered = [f"{letter}) {choice}" for letter, choice in zip("ABC", choices, strict=False)]
        printed(asked, [text + ("…" if adds else ""), *lettered])
        expect(
            'answer="<1>"' in asked["next"] and "answers=" not in asked["next"],
            f"{template}: one question is reported with `answer`",
        )
        stands = in_place(ann(), direct, asked["question_id"])[0]["text"]
        eq(stands, "\n".join([text, *(lettered if options else [])]), f"{template}: its message, without the hub's words")
    asked, seen = tried(
        text="9.12 One decision",
        questions=[
            {
                "question": "Which way?",
                "options": [option("Blue-green", "No downtime."), option("In place", "Two minutes of it.")],
            }
        ],
    )
    eq(
        seen["form"],
        [entry("Which way?", "pick_one", option("Blue-green", "No downtime."), option("In place", "Two minutes of it."))],
        "choices with a description each: one entry of `questions`",
    )
    printed(
        asked, ["9.12 One decision", "", "1. Which way?", "   A) Blue-green: No downtime.", "   B) In place: Two minutes of it."]
    )

    # Options beside a template that brings its own two.
    for template, options, codes in (
        ("agree_disagree", ["同意", "不同意"], ("agree", "disagree")),
        ("agree_disagree", ["核准", "拒絕"], ("agree", "disagree")),
        ("yes_no", ["是", "否"], ("yes", "no")),
    ):
        _, seen = tried(text=f"9.12 {options[0]}?", template=template, options=options)
        eq(
            seen["form"],
            [entry(None, template, *codes)],
            f"{template} with {options}: its own two in other words, the codes stay",
        )
    _, seen = tried(text="9.12 now or later?", template="yes_no", options=["now", "later"])
    eq(seen["form"], [entry(None, "pick_one", "now", "later")], "yes_no with two others is a pick_one")
    refused = agent.refused("INVALID_INPUT", "ask_user", text="9.12 plan", template="agree_disagree", options=["Ship it", "Wait"])
    eq(refused["field"], "options", "agree_disagree with two others: refused")
    expect("pick_one" in refused["message"], f"with the way out: {refused['message']}")

    # As models write it before they have read the schema: the shapes of the CLIs' own dialogs.
    asked, seen = tried(
        text="9.12 Other shapes",
        questions=[
            {
                "question": "Which plan?",
                "header": "Plan",
                "id": "plan",
                "multiSelect": False,
                "options": [option("Small", "One day."), {"label": "Large", "description": ""}],
            },
            {"question": "Which hours?", "multiSelect": "true", "options": [20, "22"]},
            {"text": "Which port?", "required": False},
            {"question": "Anything else?", "optional": "true"},
        ],
    )
    eq(
        seen["form"],
        [
            entry("Which plan?", "pick_one", option("Small", "One day."), "Large"),
            entry("Which hours?", "pick_several", "20", "22"),
            entry("Which port?", "short_answer", optional=True),
            entry("Anything else?", "short_answer", optional=True),
        ],
        "header and id ignored; multiSelect, text, required, numbers and flags as text understood",
    )
    # Its own numbers, letters and "Other" beside the hub's.
    asked, seen = tried(
        text="9.12 Marked by hand",
        questions=[
            {"question": "1. Which way?", "options": ["A) Train", "B) Bus", "C) Other"]},
            {"question": "2. Version 1.4.0 tonight?", "template": "yes_no"},
        ],
    )
    eq(
        seen["form"],
        [entry("Which way?", "pick_one", "Train", "Bus"), entry("Version 1.4.0 tonight?", "yes_no", "yes", "no")],
        "numbered and lettered once, by the hub; own words are possible without a choice for them",
    )
    printed(
        asked,
        [
            "9.12 Marked by hand",
            "",
            "1. Which way?",
            "   A) Train",
            "   B) Bus",
            "2. Version 1.4.0 tonight?",
            "   A) yes",
            "   B) no",
        ],
    )
    _, seen = tried(text="9.12 A list as text", questions=json.dumps(FOUR))
    eq(seen["form"], FORM, "the list as a JSON string")
    _, seen = tried(text="9.12 One entry, no list", questions=FOUR[0])
    eq(seen["form"], FORM[:1], "one entry without a list around it")

    # A plain question stays what it was, also from an agent that fills in every argument.
    asked, seen = tried(text="9.12 plain", options=["main", 20], questions=[], template="")
    eq((seen["form"], seen["answers"], seen["options"]), (None, None, ["main", "20"]), "a plain question has no form")
    eq(sorted(asked.body), sorted(["question_id", "status", "asked", "in", "next", "unread"]), "and the result it always had")
    expect("print the same question" in asked["next"], "with the same `next`")
    for wrong in (None, True, ["x"]):
        refused = agent.refused("INVALID_INPUT", "ask_user", text="9.12 no choice", options=["main", wrong])
        eq(refused["field"], "options", f"{wrong!r} is no choice")
    eq(of_agent(agent), [], "nothing left open by a refused call")
    return "five templates, the ways models write them, and the plain question beside them"


def t9_13() -> str:
    agent = form_agent("form-wrong")
    code = hub.connect_code(ann())["connect_code"]
    fine = {"question": "Which port?"}

    def wrong(what: str, facts: dict, **call) -> None:
        got = agent.refused("INVALID_INPUT", "ask_user", text="9.13 wrong", **call)
        have = {name: value for name, value in got.body.items() if name not in ("code", "message", "unread")}
        eq(have, facts, f"the facts of {what}")

    wrong("seven questions", {"field": "questions", "limit": 6}, questions=[{"question": f"Question {n}?"} for n in range(7)])
    wrong("an entry that is no object", {"field": "questions", "question": 2}, questions=[fine, 5])
    wrong("an entry without its text", {"field": "questions", "question": 2}, questions=[fine, {"template": "yes_no"}])
    wrong("a name it cannot have", {"field": "questions", "question": 1}, questions=[fine | {"color": "red"}])
    wrong("a flag that is neither", {"field": "questions", "question": 1}, questions=[fine | {"optional": "maybe"}])
    wrong("an unknown template", {"field": "template"}, template="survey")
    wrong("one inside a form", {"field": "template", "question": 2}, questions=[fine, fine | {"template": "survey"}])
    wrong("a pick without options", {"field": "options"}, template="pick_one")
    wrong("one inside a form", {"field": "options", "question": 1}, questions=[fine | {"template": "pick_several"}])
    wrong(
        "agree_disagree with other options",
        {"field": "options", "question": 1},
        questions=[fine | {"template": "agree_disagree", "options": ["Ship it", "Wait"]}],
    )
    seven = [f"option {n}" for n in range(7)]
    wrong("seven options", {"field": "options", "limit": 6}, template="pick_one", options=seven)
    wrong("seven inside a form", {"field": "options", "limit": 6, "question": 1}, questions=[fine | {"options": seven}])
    wrong("a label of 81", {"field": "options", "limit": 80, "question": 1}, questions=[fine | {"options": ["x" * 81, "y"]}])
    about = [option("a plan", "x" * 201), option("another")]
    wrong("a description of 201", {"field": "options", "limit": 200, "question": 1}, questions=[fine | {"options": about}])
    wrong("options beside questions", {"field": "options"}, questions=[fine], options=["main"])
    wrong("a template beside questions", {"field": "template"}, questions=[fine], template="yes_no")

    def sized(size: int) -> dict:
        """A form whose message takes so many bytes: the heading, two line breaks of two bytes each in JSON, "1. "."""
        return {"text": "9.13 exactly", "questions": [{"question": "x" * (size - len("9.13 exactly") - 4 - len("1. "))}]}

    long = agent.refused("TOO_LONG", "ask_user", **sized(5001))
    eq((long["field"], long["limit"], long["size"]), ("questions", 5000, 5001), "one byte over 5,000")
    long = agent.refused("TOO_LONG", "ask_user", text="x" * 5001, template="short_answer")
    eq((long["field"], long["limit"], long["size"]), ("text", 5000, 5001), "a single one: its text")
    for place, call in (
        ("a label", {"questions": [fine | {"options": [option(code), option("another")]}]}),
        ("a description", {"questions": [fine | {"options": [option("this one", f"key {agent.key}"), option("another")]}]}),
        ("a question", {"questions": [fine, {"question": f"Is {code} right?"}]}),
        ("an option of a template", {"template": "pick_one", "options": [f"use {agent.key}", "another"]}),
    ):
        secret_refused(agent, place, "ask_user", text="9.13 secret", **call)
    eq(of_agent(agent), [], "nothing was asked")
    eq([m for m in ann().get(f"/agents/{agent.id}/direct")["items"] if m["kind"] == "question"], [], "and nothing posted")

    # The other side of each limit.
    asked = agent.ok("ask_user", **sized(5000))
    expect(asked.size <= LIMIT, f"5,000 bytes are fine, and the result with `print` stays under 9 KB: {asked.size}")
    agent.ok("resolve_question", question_id=asked["question_id"], withdrawn=True)
    six = [option("x" * 79 + str(n), "y" * 200) for n in range(6)]
    full = agent.ok(
        "ask_user", text="9.13 six", questions=[{"question": f"Question {n}?"} for n in range(5)] + [fine | {"options": six}]
    )
    eq(of(ann(), full["question_id"])["form"][5]["options"], six, "six questions, six options of 80 and 200 characters are fine")
    agent.ok("resolve_question", question_id=full["question_id"], withdrawn=True)
    return "wrong forms name the argument, the question and the limit; no secret gets in; nothing is asked"


def t9_14() -> str:
    gid, agent = group()["id"], form_agent("form-web")
    question = "Which database shall the new service use, " + "given what runs here already, " * 4 + "in the end?"
    asked = agent.ok("ask_user", text="9.14 Before I deploy", group=gid, questions=[FOUR[0] | {"question": question}, *FOUR[1:]])
    qid = asked["question_id"]
    held = spawn(agent.call, "wait_for_messages", _timeout=60)
    time.sleep(1.0)
    expect(not held.done(), "the agent waits")
    # The second question's picks in another order than asked.
    sent = [GIVEN[0], said("Lint", "Unit"), GIVEN[2], GIVEN[3]]
    ann().do("POST", f"/questions/{qid}/answer", {"answers": sent}, 204)
    got = held.result(30)
    expect(not got.error and len(got["messages"]) == 1, f"the wait ends with one message: {got.body}")
    answer = got["messages"][0]
    expect("text" not in answer, "`answers` stands in place of `text`")
    start = answer["answers"][0].get("question", "")
    expect(
        20 < len(start) <= 100 and question.startswith(start.rstrip("…")),
        f"a long question: so much that it is known again: {start!r}",
    )
    eq(
        answer["answers"],
        [told(1, start, "SQLite", words="but only for now"), *READ[1:]],
        "each answer beside its question, in order",
    )
    eq(
        (answer["kind"], answer["question_id"], answer["your_question"], answer["audience"], answer["to"], answer["group"]["id"]),
        ("answer", qid, "9.14 Before I deploy", "direct", "you", gid),
        "the message around them is that of a plain answer",
    )
    eq(
        answer["from"],
        {"type": "user", "name": "Ann Nine", "email": ann().email, "is_your_user": True},
        "from the signed-in account",
    )
    expect(all(words in answer["note"] for words in ("signed in", "`own_words`", "`skipped`")), f"the note: {answer['note']}")
    eq(agent.ok("check_messages", last_seen=got.last_no).get("messages") or [], [], "it came once")

    done = of(ann(), qid, "answered")
    eq(
        (done["answers"], done["answer"], done["answered_via"], done["can_answer"]),
        (GIVEN, None, "web", False),
        "stored in the order asked",
    )
    place = f"/groups/{gid}/messages"
    eq(in_place(bob(), place, qid)[0]["question"]["answers"], GIVEN, "a colleague reads the answers at the question")
    reply = in_place(bob(), place, qid, "answer")
    eq(
        [m["text"].split("\n")[1:] for m in reply],
        [
            [
                "SQLite",
                "but only for now",
                "2. Which checks first?",
                "Unit; Lint",
                "3. Deploy tonight?",
                "yes / 是",
                "4. Which port?",
                "-",
            ]
        ],
        "and in the person's one message, as text for other clients",
    )
    eq(reply[0]["question"]["answers"], GIVEN, "which carries them as data too")
    log = ann().get(f"/ops?agent={agent.id}&action=question_answered")["items"][0]
    eq((log["detail"].get("via"), log["detail"].get("question_id")), ("web", qid), "logged with how")
    expect("SQLite" not in json.dumps(log) and "for now" not in json.dumps(log), "without the answers")

    # A single one from a template: its question is `your_question` itself.
    alone = agent.ok("ask_user", text="9.14 Is the plan all right?", template="agree_disagree")["question_id"]
    ann().do("POST", f"/questions/{alone}/answer", {"answers": [said("disagree", words="keep the old table")]}, 204)
    answer = received(agent)[-1]
    eq(
        (answer["your_question"], answer["answers"]),
        ("9.14 Is the plan all right?", [told(1, None, "disagree", words="keep the old table")]),
        "a template alone: the code and the reason, the question once",
    )
    return "the held wait ends with `answers`: number, question, picks, own words, skipped; colleagues read them too"


def t9_15() -> str:
    agent = form_agent("form-refused")
    qid = agent.ok("ask_user", text="9.15 Before I deploy", questions=FOUR)["question_id"]
    plain = agent.ok("ask_user", text="9.15 Which branch?", options=["main"])["question_id"]
    route = f"/questions/{qid}/answer"

    def still_open() -> None:
        eq(
            [(q["status"], q["answers"], q["answer"]) for q in of_agent(agent)],
            [("open", None, None)] * 2,
            "both still open, nothing kept",
        )

    for what, target, field, body in (
        ("a needed one is missing", qid, "answers", {"answers": [GIVEN[0], GIVEN[1], said(), said(words="8080")]}),
        ("own words that are blank", qid, "answers", {"answers": [GIVEN[0], GIVEN[1], said(words="  \n"), said()]}),
        ("none at all", qid, "answers", {"answers": [said()] * 4}),
        ("one too few", qid, "answers", {"answers": GIVEN[:3]}),
        ("one too many", qid, "answers", {"answers": [*GIVEN, said()]}),
        # Beside something that would do alone: else it could pass for a missing answer.
        ("a label it does not have", qid, "answers", {"answers": [said("MySQL", words="please"), *GIVEN[1:]]}),
        ("a letter for a label", qid, "answers", {"answers": [GIVEN[0], said("Unit", "C"), *GIVEN[2:]]}),
        ("two picks where one is allowed", qid, "answers", {"answers": [said("PostgreSQL", "SQLite"), *GIVEN[1:]]}),
        ("a text for a form", qid, "answers", {"text": "1 B"}),
        ("answers for a plain question", plain, "text", {"answers": [said("main")]}),
        ("neither", qid, "text", {}),
        ("both", qid, "text", {"text": "1 B", "answers": GIVEN}),
    ):
        error = ann().refused("POST", f"/questions/{target}/answer", body, 422, "INVALID_INPUT")
        eq({name: value for name, value in error.items() if name != "message"}, {"code": "INVALID_INPUT", "field": field}, what)
        still_open()
    long = ann().refused("POST", route, {"answers": [said("SQLite", words="x" * 7000), *GIVEN[1:]]}, 422, "TOO_LONG")
    eq((long["field"], long["limit"]), ("answers", 7000), "all answers together over 7,000 bytes")
    ann().refused("POST", route, {"answers": [said(words=f"use {agent.key}"), *GIVEN[1:]]}, 422, "SECRET_IN_MESSAGE")
    bob().refused("POST", route, {"answers": GIVEN}, 403, "FORBIDDEN")
    hub.admin().refused("POST", route, {"answers": GIVEN}, 403, "FORBIDDEN")
    still_open()
    eq(received(agent), [], "the agent heard of none of it")

    # Just under the limit it goes through, and reaches the agent whole.
    words = "字" * 2100 + "x" * 300
    ann().do("POST", route, {"answers": [said("SQLite", words=words), *GIVEN[1:]]}, 204)
    got = agent.ok("check_messages")
    eq(
        got["messages"][0]["answers"],
        [told(1, "Which database?", "SQLite", words=words), *READ[1:]],
        "6,600 bytes of own words, uncut",
    )
    expect(got.size <= LIMIT, f"in a result under 9 KB: {got.size}")
    agent.ok("check_messages", last_seen=got.last_no)
    agent.ok("resolve_question", question_id=plain, withdrawn=True)
    return "an answer that is not whole, not offered, too long or not hers to give changes nothing"


def t9_16() -> str:
    agent = form_agent("form-terminal")
    numbers = iter(range(1, 100))

    def ask(questions: list[dict] | None = None, **more) -> str:
        return agent.ok("ask_user", text=f"9.16 form {next(numbers)}", questions=questions, **more)["question_id"]

    def reported(qid: str, wanted: list[dict], stored: list[dict], what: str, **report) -> None:
        """The report is taken, the result says how it was read, and the page shows the same."""
        done = agent.ok("resolve_question", question_id=qid, **report)
        eq((done["question_id"], done["status"], done["answers"]), (qid, "answered", wanted), what)
        seen = of(ann(), qid, "answered")
        eq((seen["answers"], seen["answer"], seen["answered_via"]), (stored, None, "cli"), f"{what}: on the page")

    # What people type, with the numbers of `print` in front.
    typed = ask(FOUR)
    report = ["1 B，先用就好", "2 A and C", "3 好", None]
    wanted = [told(1, "Which database?", "SQLite", words="先用就好"), *READ[1:]]
    reported(typed, wanted, [said("SQLite", words="先用就好"), *GIVEN[1:]], "numbers, letters, a remark, 好", answers=report)
    again = agent.ok("resolve_question", question_id=typed, answers=report)
    eq((again["status"], again["answers"]), ("answered", wanted), "the same report again is fine")
    refused = agent.refused("ALREADY_ANSWERED", "resolve_question", question_id=typed, answers=["A", "B", "no", ""])
    eq((refused["answers"], refused["answered_via"]), (wanted, "cli"), "another one is told what counts")
    expect("answer" not in refused, "`answers` in place of `answer`")

    other_words = "B or A, you decide"
    reported(
        ask(FOUR),
        [
            told(1, "Which database?", words=other_words),
            READ[1],
            told(3, "Deploy tonight?", "no"),
            told(4, "Which port?", words="22:30"),
        ],
        [said(words=other_words), GIVEN[1], said("no"), said(words="22:30")],
        "labels in other case; two letters in one sentence stay the user's own words",
        answers=[other_words, "lint, UNIT", "b", "22:30"],
    )
    three = [FOUR[0], FOUR[1], {"question": "Which port?"}]
    stored = [said("SQLite"), said("Unit", "Lint"), said(words="8080")]
    wanted = [told(1, "Which database?", "SQLite"), READ[1], told(3, "Which port?", words="8080")]
    reported(ask(three), wanted, stored, "a list of letters and a number", answers=["B", ["A", "C"], 8080])
    reported(ask(three), wanted, stored, "a letter in the brackets of `next`", answers=["<B>", "A C", "8080"])
    own_shape = [READ[0], {"picked": ["Unit", "Lint"]}, READ[2], {"number": 4, "skipped": True}]
    reported(ask(FOUR), READ, GIVEN, "the shape in which the hub gives answers", answers=own_shape)

    # One question: either argument, for a template and for a plain question.
    alone = {"template": "pick_one", "options": ["Blue-green", "In place"]}
    wanted, stored = [told(1, None, "In place", words="at night")], [said("In place", words="at night")]
    reported(ask(**alone), wanted, stored, "`answer` for a form of one", answer="B: at night")
    reported(ask(**alone), wanted, stored, "`answers` for a form of one", answers=["B: at night"])
    plain = ask(options=["main"])
    several = agent.refused("INVALID_INPUT", "resolve_question", question_id=plain, answers=["main", "release"])
    eq(several["field"], "answer", "a plain question takes one text")
    done = agent.ok("resolve_question", question_id=plain, answers=["main"])
    eq(
        ("answers" in done, of(ann(), plain, "answered")["answer"]),
        (False, "main"),
        "a plain question with `answers`: the text as it is",
    )

    # Reports that change nothing.
    left = ask(FOUR)
    for what, facts, given in (
        ("one missing", {"field": "answers", "missing": [2]}, {"answers": ["B", "", "yes", ""]}),
        ("two missing", {"field": "answers", "missing": [1, 3]}, {"answers": [None, "A", " ", "8080"]}),
        ("a place left in", {"field": "answers"}, {"answers": ["B", "<2>", "yes", ""]}),
        ("one answer too few", {"field": "answers", "questions": 4}, {"answers": ["B", "A", "yes"]}),
        ("`answer` for a form of several", {"field": "answers", "questions": 4}, {"answer": "1 B, 2 A, 3 yes"}),
        ("a shape nobody can read", {"field": "answers", "question": 2}, {"answers": ["B", {"choice": "A"}, "yes", ""]}),
        ("two of the three", {"field": "answer"}, {"answers": ["B", "A", "yes", ""], "withdrawn": True}),
        ("an empty list alone", {"field": "answer"}, {"answers": []}),
    ):
        refused = agent.refused("INVALID_INPUT", "resolve_question", question_id=left, **given)
        have = {name: value for name, value in refused.body.items() if name not in ("code", "message", "unread")}
        eq(have, facts, f"the facts of {what}")
    long = agent.refused("TOO_LONG", "resolve_question", question_id=left, answers=["B", "A", "yes", "x" * 7001])
    eq((long["field"], long["limit"]), ("answers", 7000), "over 7,000 bytes")
    secret_refused(agent, "own words", "resolve_question", question_id=left, answers=["B", "A", "yes", f"use {agent.key}"])
    eq([(q["id"], q["answers"]) for q in of_agent(agent)], [(left, None)], "it is still open on the page")
    reported(left, READ, GIVEN, "and in the terminal", answers=["B, but only for now", "A, C", "yes", ""])
    eq(received(agent), [], "what the agent reported itself never comes back as a message")
    # So a conversation that was cleared since finds the answers beside the question.
    past = {m["question_id"]: m for m in agent.ok("read_history", **{"with": "user"})["messages"] if m["kind"] == "question"}
    eq(
        (past[left]["status"], past[left]["answered_via"], past[left]["answers"]),
        ("answered", "cli", READ),
        "read_history says what became of a question, and what was answered in the terminal",
    )
    return "letters, labels and words as people type them; the result says how they were read; half a report changes nothing"


def t9_17() -> str:
    agent = form_agent("form-race")
    long = [said(words="x" * 7001), *GIVEN[1:]]
    # Reports that would be refused of an open form: the wrong number, one missing, too long.
    bad = (["B"], ["B", "", "yes", ""], ["B", "A", "yes", "x" * 7001])

    def ask(what: str) -> str:
        return agent.ok("ask_user", text=f"9.17 {what}", questions=FOUR)["question_id"]

    def page_is_told(qid: str, status: str, via: str | None) -> None:
        """Also with answers that would be refused otherwise: nobody is to correct a form that has ended."""
        for body in ({"answers": GIVEN}, {"answers": GIVEN[:1]}, {"answers": long}):
            closed = ann().refused("POST", f"/questions/{qid}/answer", body, 409, "QUESTION_CLOSED")
            eq(
                (closed["status"], closed["answer"], closed["answered_via"]),
                (status, None, via),
                "how it ended; the answers come apart",
            )

    web_first = ask("web first")
    ann().do("POST", f"/questions/{web_first}/answer", {"answers": GIVEN}, 204)
    for report in (["A", "B", "no", ""], *bad):
        refused = agent.refused("ALREADY_ANSWERED", "resolve_question", question_id=web_first, answers=report)
        eq(
            (refused["answers"], refused["answered_via"]),
            (READ, "web"),
            "the agent gets the web's answers, whatever is wrong with its report",
        )
        expect("answer" not in refused, "`answers` in place of `answer`")
    page_is_told(web_first, "answered", "web")

    cli_first = ask("terminal first")
    agent.ok("resolve_question", question_id=cli_first, answers=["A", "B", "no", ""])
    page_is_told(cli_first, "answered", "cli")
    for report in bad:
        refused = agent.refused("ALREADY_ANSWERED", "resolve_question", question_id=cli_first, answers=report)
        eq(
            ([a.get("picked") for a in refused["answers"]], refused["answered_via"]),
            ([["PostgreSQL"], ["Browser"], ["no"], None], "cli"),
            "so is the agent, with its own first report",
        )
    reported = [said("PostgreSQL"), said("Browser"), said("no"), said()]
    eq(of(ann(), cli_first, "answered")["answers"], reported, "the reported answers stay")

    gone, late = ask("withdrawn"), ask("expired")
    agent.ok("resolve_question", question_id=gone, withdrawn=True)
    expire(late)
    for qid, status in ((gone, "withdrawn"), (late, "expired")):
        page_is_told(qid, status, None)
        for report in (["B", "A", "yes", ""], *bad):
            refused = agent.refused("QUESTION_CLOSED", "resolve_question", question_id=qid, answers=report)
            eq(refused["status"], status, "the agent is told how it ended, not what is missing")
        eq(of(ann(), qid, status)["answers"], None, "no answers")
    messages = received(agent)
    eq([m["question_id"] for m in messages if m["kind"] == "answer"], [web_first], "only the web's answer is a message")

    # Whoever lost gets a longer start the next time: so they meet, and both ends of the race are seen.
    won: dict[str, list[str]] = {"web": [], "cli": []}
    ahead = 0.0
    for number in range(10):
        qid, gate = ask(f"both at once, {number}"), threading.Barrier(2)

        def web(qid: str = qid, gate: threading.Barrier = gate, late: float = max(ahead, 0)) -> hub.Response:
            gate.wait(10)
            time.sleep(late)
            return ann().call("POST", f"/questions/{qid}/answer", {"answers": GIVEN})

        def cli(qid: str = qid, gate: threading.Barrier = gate, late: float = max(-ahead, 0)) -> mcp.Told:
            gate.wait(10)
            time.sleep(late)
            return agent.call("resolve_question", question_id=qid, answers=["A", "B", "no", ""])

        page, report = spawn(web), spawn(cli)
        page, report = page.result(30), report.result(30)
        seen = of(ann(), qid, "answered")
        winner = seen["answered_via"]
        won[winner].append(qid)
        ahead += 0.01 if winner == "web" else -0.01
        if winner == "web":
            eq(
                (page.status, report.code, report.get("answers")),
                (204, "ALREADY_ANSWERED", READ),
                "the web won, the agent is told",
            )
        else:
            eq((page.status, page.code, report.error), (409, "QUESTION_CLOSED", False), "the terminal won, the page is told")
        eq(seen["answers"], GIVEN if winner == "web" else reported, "the winner's answers, whole")
    eq([m["question_id"] for m in received(agent)], won["web"], "a message for each one the web won, once, and for no other")
    return f"one winner each time (ten at once: web {len(won['web'])}, terminal {len(won['cli'])}); an ended form says so first"


def t9_18() -> str:
    gid, agent = group()["id"], form_agent("form-count")

    def ask(number: int) -> str:
        return agent.ok("ask_user", text=f"9.18 form {number}", group=gid, questions=FOUR)["question_id"]

    forms = [ask(number) for number in range(5)]
    eq(sorted(q["id"] for q in of_agent(agent)), sorted(forms), "five forms, twenty questions")
    refused = agent.refused("TOO_MANY_QUESTIONS", "ask_user", text="9.18 form 5", group=gid, questions=FOUR)
    eq(sorted(refused["open"]), sorted(forms), "the sixth is refused, with the open ones")
    agent.refused("TOO_MANY_QUESTIONS", "ask_user", text="9.18 a plain one")
    agent.ok("resolve_question", question_id=forms[0], withdrawn=True)
    eq(of(ann(), forms[0], "withdrawn")["form"], FORM, "a withdrawn form stays readable")
    forms.append(ask(5))
    agent.refused("TOO_MANY_QUESTIONS", "ask_user", text="9.18 form 6", group=gid, questions=FOUR)

    mcp.drain(agent)
    expire(forms[1])
    notice = received(agent)
    expect(
        [m["kind"] for m in notice] == ["system"] and forms[1] in notice[0]["text"] and "7 days" in notice[0]["text"],
        f"the agent is told of the form as one: {notice}",
    )
    forms.append(ask(6))

    agent.ok("leave_group", group=gid)
    for qid in forms[2:]:
        seen = of(ann(), qid, "closed")
        eq((seen["status"], seen["answers"], seen["can_answer"]), ("closed", None, False), "the agent left: its forms are closed")
    closed = ann().refused("POST", f"/questions/{forms[-1]}/answer", {"answers": GIVEN}, 409, "QUESTION_CLOSED")
    eq(closed["status"], "closed", "the page is told")
    return "a form counts as one question: five open, room again after a withdrawal and an expiry, closed when the agent leaves"


def t9_19() -> str:
    gid, agent = group()["id"], form_agent("form-by-id")
    qid = agent.ok("ask_user", text="9.19 a form", group=gid, questions=FOUR)["question_id"]
    path = f"/questions/{qid}"
    eq(ann().get(path), of(ann(), qid), "the same as in the list")
    agent.ok("resolve_question", question_id=qid, answers=["B, but only for now", "A, C", "yes", ""])
    seen = ann().get(path)
    eq((seen["status"], seen["answered_via"], seen["answers"], seen["can_answer"]), ("answered", "cli", GIVEN, False), "how it ended")
    gone = agent.ok("ask_user", text="9.19 not needed any more")["question_id"]
    agent.ok("resolve_question", question_id=gone, withdrawn=True)
    eq(ann().get(f"/questions/{gone}")["status"], "withdrawn", "in every state")
    # In a group everybody reads it, but it was asked of one person.
    for user, wanted in ((bob(), qid), (hub.admin(), qid), (ann(), "q-23456789"), (ann(), "not-an-id")):
        user.refused("GET", f"/questions/{wanted}", None, 404, "QUESTION_NOT_FOUND")
    return "GET /questions/{qid}: one question asked of the caller, in any state; else 404"


def t9_20() -> str:
    agent = mcp.member(ann(), group()["id"], "form-background", "antigravity", wait=840)
    mcp.drain(agent)
    held = spawn(agent.call, "wait_for_messages", _timeout=60)
    time.sleep(1.5)
    asked = agent.ok("ask_user", text="9.20 Go on?", template="yes_no")
    expect("already runs in the background" in asked["next"], f"no second wait is asked for: {asked['next']}")
    expect("wait_for_messages now" not in asked["next"], "not first, nor at all")
    ann().do("POST", f"/questions/{asked['question_id']}/answer", {"answers": [said("yes")]}, 204)
    woken = held.result(20)
    eq([m["kind"] for m in woken["messages"]], ["answer"], "the wait that ran all the time brings the answer")
    mcp.drain(agent)
    later = agent.ok("ask_user", text="9.20 And tomorrow?", template="yes_no")
    expect("Call wait_for_messages now" in later["next"], "that wait is over: the next form asks for a new one")
    agent.ok("resolve_question", question_id=later["question_id"], withdrawn=True)
    return "a form asked while a `?wait=` call runs beside the turn: that wait goes on and brings the answer"


STEPS = [
    ("9.1", "ask_user in the private chat", t9_1),
    ("9.2", "ask_user in a group, with options", t9_2),
    ("9.3", "POST /questions/{id}/answer reaches the agent as an answer", t9_3),
    ("9.4", "Only the asked person answers; only the asker resolves", t9_4),
    ("9.5", "resolve_question: answered in the CLI, or withdrawn", t9_5),
    ("9.6", "First answer wins, both ways", t9_6),
    ("9.7", "Five open questions per session agent", t9_7),
    ("9.8", "Questions expire after 7 days", t9_8),
    ("9.9", "Questions close when the agent leaves or is removed", t9_9),
    ("9.10", "A question to a person who is not the agent's user", t9_10),
    ("9.11", "A form of several questions, asked", t9_11),
    ("9.12", "Templates, and the shapes models send", t9_12),
    ("9.13", "Forms that are refused", t9_13),
    ("9.14", "A form answered on the web", t9_14),
    ("9.15", "Answers of a form that are refused", t9_15),
    ("9.16", "A form answered in the terminal", t9_16),
    ("9.17", "The first complete answer of a form wins", t9_17),
    ("9.18", "A form counts as one question", t9_18),
    ("9.19", "GET /questions/{qid}: one question, in any state", t9_19),
    ("9.20", "A form asked while a background wait runs", t9_20),
]
