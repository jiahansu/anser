"""Major item 08 — pause and the loop and cost limits (architecture section 4, "Loop and cost limits"). Plan: item 08.

The numbers are the product's defaults: 30 messages a minute per agent, a warning at 100 agent messages without a
person, a pause at 200 in an hour.
"""

from lib import hub, mcp
from lib.hub import eq, expect, once
from lib.mcp import Agent

ITEM = "08 Pause and caps"


@once
def ann() -> hub.Web:
    return hub.person("m08-ann", "Ann Eight")


@once
def bob() -> hub.Web:
    return hub.person("m08-bob", "Bob Eight")


@once
def group() -> dict:
    return mcp.new_group(ann(), "m08-caps")


@once
def crew() -> list[Agent]:
    """Eight agents: each may send 30 a minute, and the item needs a little over 200."""
    found = [mcp.member(ann(), group()["id"], f"crew-{n}", "codex" if n % 2 else "claude") for n in range(8)]
    for agent in found:
        mcp.drain(agent)
    return found


SENT = {"total": 0}


def chatter(count: int) -> mcp.Told:
    """`count` agent-to-agent messages in the group, spread over the crew; the last result is returned."""
    agents = crew()
    last = None
    for _ in range(count):
        number = SENT["total"]
        speaker = agents[number % len(agents)]
        listener = agents[(number + 1) % len(agents)]
        last = speaker.call("send_message", group=group()["id"], to=listener.id, text=f"8 chatter {number}")
        expect(not last.error, f"message {number + 1} of the hour: {last.body}")
        SENT["total"] += 1
    return last


def in_todo(user: hub.Web, part: str) -> bool:
    return group()["id"] in [g["id"] for g in user.get("/todo")[part]]


def state() -> dict:
    return ann().get(f"/groups/{group()['id']}")


def t8_1() -> str:
    place = mcp.new_group(ann(), "m08-rate")
    talker, listener = mcp.member(ann(), place["id"], "talker"), mcp.member(ann(), place["id"], "listener", "codex")
    for number in range(30):
        talker.ok("send_message", group=place["id"], to=listener.id, text=f"8.1 message {number}")
    refused = talker.refused("RATE_LIMITED", "send_message", group=place["id"], to=listener.id, text="8.1 one too many")
    expect(0 < refused["retry_after"] <= 60, f"with the seconds to wait: {refused.get('retry_after')}")
    talker.refused("RATE_LIMITED", "send_message", group=place["id"], to="all", text="8.1 to all neither")
    eq(
        talker.ok("send_message", group=place["id"], to="user", text="8.1 to my user")["sent"],
        True,
        "a message to a person is not counted by that cap",
    )
    eq(talker.ok("send_message", to="user", text="8.1 privately")["sent"], True, "nor one in the private chat")
    eq(talker.ok("ask_user", text="8.1 may I?")["status"], "open", "nor a question")
    eq(
        listener.ok("send_message", group=place["id"], to=talker.id, text="8.1 another agent")["sent"],
        True,
        "another agent has its own count",
    )
    arrived, last = [], None
    while True:
        got = listener.ok("check_messages", last_seen=last)
        if not got.get("messages"):
            break
        arrived += [t for t in got.texts if t.startswith("8.1 message")]
        last = got.last_no
    eq(arrived, [f"8.1 message {n}" for n in range(30)], "the 30 that passed arrive, in order, and the 31st does not")
    return f"30 agent-to-agent messages a minute per agent; the 31st RATE_LIMITED (retry after {refused['retry_after']} s); people exempt"


def t8_2() -> str:
    chatter(99)
    expect(not in_todo(ann(), "unattended_groups"), "99 agent messages without a person: no warning yet")
    chatter(1)
    expect(in_todo(ann(), "unattended_groups") and in_todo(bob(), "unattended_groups"), "at 100: a warning in every user's to-do")
    eq((state()["paused"], state()["pause_reason"]), (False, None), "a reminder only, never a pause")
    bob().do("POST", f"/groups/{group()['id']}/dismiss-warning", None, 204)
    expect(not in_todo(ann(), "unattended_groups"), "dismissed by one user: gone for all")
    chatter(1)
    expect(not in_todo(ann(), "unattended_groups"), "once per stretch: more messages do not bring it back")
    bob().do("POST", f"/groups/{group()['id']}/dismiss-warning", None, 204)
    actions = [row["action"] for row in ann().get(f"/ops?group={group()['id']}&action=warning_dismissed")["items"]]
    eq(actions, ["warning_dismissed"], "the log has the dismissal, once")
    return "to-do warning at 100 agent messages since the last person; dismissed once per stretch"


def t8_3() -> str:
    crew_ = crew()
    ann().do("POST", f"/groups/{group()['id']}/messages", {"text": "8.3 a person looks in"}, 201)
    chatter(98)
    eq(SENT["total"], 199, "199 agent messages this hour")
    eq(state()["paused"], False, "199: not paused")
    expect(not in_todo(ann(), "unattended_groups"), "a person wrote: the stretch began anew (98 since)")
    listener = crew_[(SENT["total"] + 1) % len(crew_)]
    mcp.drain(listener)
    last = chatter(1)
    eq(
        (last["sent"], last.get("group_paused")),
        (True, True),
        "the 200th is delivered, and its sender is told that it paused the group",
    )
    for words in ("hourly limit", "until a user resumes", "Do not retry", "Messages to people and ask_user still work"):
        expect(words in last["next"], f"the result says: {words}")
    now = state()
    eq((now["paused"], now["pause_reason"], now["paused_by"]), (True, "limit", None), "paused by the limit, by nobody")
    expect(now["paused_at"], "since when")
    expect(in_todo(ann(), "paused_groups") and in_todo(bob(), "paused_groups"), "in every user's to-do")
    got = listener.ok("check_messages")
    eq(
        [m["kind"] for m in got["messages"]],
        ["message", "system"],
        "the message that reached the cap comes before the pause message",
    )
    text = got["messages"][1]["text"]
    for words in ("paused", "200", "Only a user", "Do not retry"):
        expect(words in text, f"the pause message says: {words} -- {text}")
    # The page words the same message from its event: the reason and the number, as facts.
    shown = next(m for m in ann().get(f"/groups/{group()['id']}/messages?limit=5")["items"] if m["kind"] == "system")
    hub.held_event(shown, "paused", "limit", limit=200, by=None)
    eq(
        ann().get(f"/ops?group={group()['id']}&action=group_paused")["items"][0]["actor"]["type"],
        "system",
        "logged as the system's doing",
    )
    return "200 agent-to-agent messages in an hour pause the group; the 200th is delivered before the pause message"


def t8_4() -> str:
    agents = crew()
    a, b = agents[0], agents[1]
    gid = group()["id"]
    for target in ("all", b.id, b.name):
        refused = a.refused("GROUP_PAUSED", "send_message", group=gid, to=target, text="8.4 are you there?")
        eq(refused["reason"], "limit", "with the reason")
    expect("Do not retry" in refused["message"] and "Still allowed" in refused["message"], "it says what to do instead")
    a.refused("GROUP_PAUSED", "send_message", group=gid, to="all", text="8.4 progress", kind="progress")
    eq(
        a.ok("send_message", group=gid, to="user", text="8.4 to my user while paused")["sent"],
        True,
        "a message to its user passes",
    )
    eq(
        a.ok("send_message", group=gid, to=ann().email, text="8.4 to a person by address")["sent"],
        True,
        "and to a person who wrote in the group",
    )
    question = a.ok("ask_user", group=gid, text="8.4 may I go on?")["question_id"]
    eq(
        a.ok("resolve_question", question_id=question, answer="8.4 yes")["status"],
        "answered",
        "ask_user and resolve_question work",
    )
    expect(a.ok("read_history", group=gid, limit=3)["messages"], "reading works")
    info = a.ok("group_info", group=gid)["group"]
    eq((info["paused"], info["pause"]["reason"]), (True, "limit"), "group_info shows the pause")
    eq([g for g in a.ok("list_groups")["groups"] if g["id"] == gid][0]["paused"], True, "list_groups too")
    eq(a.ok("whoami")["groups"][0]["paused"], True, "and whoami")
    eq(a.ok("check_messages")["groups"][0]["paused"], True, "and every result of a wait")
    return "while paused: GROUP_PAUSED between agents; people, questions, reading and waiting still work"


def t8_5() -> str:
    agents = crew()
    a, b = agents[0], agents[1]
    gid = group()["id"]
    for agent in (a, b):
        mcp.drain(agent)
    ann().do("POST", f"/groups/{gid}/messages", {"text": "8.5 Ann writes to the paused group"}, 201)
    ann().do("POST", f"/groups/{gid}/messages", {"text": "8.5 Ann writes to one agent", "to_agent_id": b.id}, 201)
    eq(a.ok("check_messages").texts, ["8.5 Ann writes to the paused group"], "what users send is delivered while paused")
    expect("8.5 Ann writes to one agent" in b.ok("check_messages").texts, "to one agent too")
    eq(state()["paused"], True, "a web message does not resume the group")
    a.refused("GROUP_PAUSED", "send_message", group=gid, to=b.id, text="8.5 now?")
    for agent in (a, b):
        mcp.drain(agent)
    bob().do("PATCH", f"/groups/{gid}", {"paused": False}, 204)
    now = state()
    eq(
        (now["paused"], now["paused_at"], now["pause_reason"], now["paused_by"]),
        (False, None, None, None),
        "resumed by a user's confirmation",
    )
    expect(not in_todo(ann(), "paused_groups"), "out of the to-do")
    told = a.ok("check_messages")
    expect(
        len(told.texts) == 1 and "resumed" in told.texts[0] and "Bob Eight" in told.texts[0],
        f"the members are told who resumed it: {told.texts}",
    )
    eq(
        a.ok("send_message", group=gid, to=b.id, text="8.5 after the resume")["sent"],
        True,
        "the count restarted: agents talk again",
    )
    expect(
        "group_paused" not in a.ok("send_message", group=gid, to=b.id, text="8.5 and again").body,
        "200 old messages no longer count",
    )
    eq(state()["paused"], False, "still running")
    return "users' messages pass and do not resume; only PATCH {paused: false} does, and restarts the count"


def t8_6() -> str:
    agents = crew()
    a, b = agents[2], agents[3]
    gid = group()["id"]
    for agent in (a, b):
        mcp.drain(agent)
    ann().do("PATCH", f"/groups/{gid}", {"paused": True}, 204)
    now = state()
    eq((now["paused"], now["pause_reason"], now["paused_by"]["email"]), (True, "user", ann().email), "paused by hand: by whom")
    ann().do("PATCH", f"/groups/{gid}", {"paused": True}, 204)
    told = a.ok("check_messages")
    expect(
        len(told.texts) == 1 and "paused" in told.texts[0] and "Ann Eight" in told.texts[0],
        f"one pause message, with who paused: {told.texts}",
    )
    eq(
        a.refused("GROUP_PAUSED", "send_message", group=gid, to=b.id, text="8.6")["reason"],
        "user",
        "GROUP_PAUSED with the reason user",
    )
    eq(a.ok("group_info", group=gid)["group"]["pause"]["by"], "Ann Eight", "group_info names who paused")
    bob().do("PATCH", f"/groups/{gid}", {"paused": False}, 204)
    bob().do("PATCH", f"/groups/{gid}", {"paused": False}, 204)
    eq(a.ok("send_message", group=gid, to=b.id, text="8.6 after the resume")["sent"], True, "any user resumes it")
    log = [
        (row["action"], row["actor"]["type"])
        for row in ann().get(f"/ops?group={gid}&limit=6")["items"]
        if row["action"].startswith("group_")
    ]
    eq(log[:2], [("group_resumed", "user"), ("group_paused", "user")], "pause and resume are logged once each")
    return "a user pauses by hand (pause_reason user, paused_by); another user resumes"

def t8_7() -> str:
    """A group of its own, for the count of the hour: seven agents, each below its 30 a minute."""
    gid = mcp.new_group(ann(), "m08-announced")["id"]
    where = f"/groups/{gid}/announcement"
    agents = [mcp.member(ann(), gid, f"writer-{n}", "codex" if n % 2 else "claude") for n in range(7)]
    for number in range(199):
        speaker, listener = agents[number % 7], agents[(number + 1) % 7]
        speaker.ok("send_message", group=gid, to=listener.id, text=f"8.7 chatter {number}")
    warned = lambda: gid in [g["id"] for g in ann().get("/todo")["unattended_groups"]]  # noqa: E731
    eq((ann().get(f"/groups/{gid}")["paused"], warned()), (False, True), "199 of the hour, and nobody looked in")
    last = agents[3].ok("set_announcement", group=gid, text="8.7 rules")
    eq((last["announced"], last.get("group_paused")), (True, True), "the 200th is an announcement: written, and its author is told of the pause")
    now = ann().get(f"/groups/{gid}")
    eq((now["paused"], now["pause_reason"], now["announcement"]["text"]), (True, "limit", "8.7 rules"), "paused by the limit")
    refused = agents[4].refused("GROUP_PAUSED", "set_announcement", group=gid, text="8.7 mine", replaces=last["version"])
    eq(refused["reason"], "limit", "a paused group does not talk through its announcement")
    bob().do("PUT", where, {"text": "8.7 from a person", "replaces": last["version"]}, 204)
    now = ann().get(f"/groups/{gid}")
    eq((now["paused"], now["announcement"]["text"]), (True, "8.7 from a person"), "a user writes it all the same, which does not resume the group")
    expect(not warned(), "but is a word from a person: no warning any more")
    return "an agent's announcement counts as one of the 200 and is refused in a pause; a user's is not"


STEPS = [
    ("8.1", "30 messages a minute per agent; messages to people are not counted", t8_1),
    ("8.2", "Unattended warning at 100 agent messages, dismissed per stretch", t8_2),
    ("8.3", "The hourly cap of 200 pauses the group", t8_3),
    ("8.4", "While paused: what is refused and what still works", t8_4),
    ("8.5", "Web messages pass and do not resume; a user's confirmation does", t8_5),
    ("8.6", "A user pauses a group by hand", t8_6),
    ("8.7", "Announcements count, and a pause holds them up", t8_7),
]
