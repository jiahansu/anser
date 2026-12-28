"""Major item 06 — waking by a held call (architecture section 4, "Waking agents"). Plan: section 4, item 06.

The long waits of this item all start together (`waits`) and are collected by their sub-items, so the item takes one
hold of 45 s, not eight.
"""

import time

from lib import hub, mcp
from lib.hub import eq, expect, once, spawn
from lib.mcp import Agent

ITEM = "06 Waking by a held call"


@once
def ann() -> hub.Web:
    return hub.person("m06-ann", "Ann Six")


@once
def group() -> dict:
    return mcp.new_group(ann(), "m06-held")


@once
def sender() -> Agent:
    return mcp.member(ann(), group()["id"], "sender")


@once
def side() -> dict:
    """For the short sub-items: a join is told to every member, and would end the long waits of the main group."""
    place = mcp.new_group(ann(), "m06-side")
    return place | {"sender": mcp.member(ann(), place["id"], "side-sender")}


def fresh(name: str, kind: str, **options) -> Agent:
    agent = mcp.member(ann(), side()["id"], name, kind, **options)
    mcp.drain(agent)
    return agent


def tell(agent: Agent, text: str, place: dict | None = None) -> None:
    if place:
        place["sender"].ok("send_message", group=place["id"], to=agent.id, text=text)
    else:
        sender().ok("send_message", group=group()["id"], to=agent.id, text=text)


def hold(agent: Agent, **arguments):
    """A wait with a progress token, in the background."""
    return spawn(agent.call, "wait_for_messages", _timeout=70, _progress=True, **arguments)


def idle_for(agent: Agent, minutes: int) -> None:
    """As if its waits had been empty for that long (time travel)."""
    hub.shift(f"UPDATE agents SET idle_since = now() - interval '{minutes} minutes' WHERE public_id = '{agent.id}'")


@once
def waits() -> dict:
    gid = group()["id"]
    sender()
    side()
    found: dict = {}
    names = ("codex", "agy", "url900", "url5", "other", "stops", "twice", "bg-idle", "asks", "unanswered")
    kinds = {"codex": ("codex", {}), "asks": ("codex", {}), "unanswered": ("codex", {}), "other": ("other", {}), "stops": ("other", {}), "agy": ("antigravity", {}),
             "url900": ("antigravity", {"wait": 900}), "url5": ("antigravity", {"wait": 5}),
             "twice": ("antigravity", {"wait": 20}), "bg-idle": ("antigravity", {"wait": 20})}  # fmt: skip
    for name in names:
        kind, options = kinds[name]
        found[name] = mcp.member(ann(), gid, f"holds-{name}", kind, **options)
    # Every join was told to those who were in already: all inboxes empty before the waits begin.
    for name in names:
        mcp.drain(found[name])
    mcp.drain(sender())
    # One that nobody approved yet, with a URL that asks for a long hold; in a group of its own, so that its approval
    # wakes nobody else.
    lobby = mcp.new_group(ann(), "m06-lobby")
    pending = Agent("codex", session="m06-pending-" + hub.RUN, wait=840)
    asked = pending.call("join_group", group=lobby["id"], user_email=ann().email, agent_name="codex-pending")
    pending.id, pending.key = asked["agent_id"], asked["agent_key"]
    found["pending"], found["pending-code"] = pending, asked["approval_code"]

    # 6.6: one message shown twice and never confirmed.
    tell(found["twice"], "6.6 shown twice")
    for _ in range(2):
        eq(found["twice"].ok("check_messages").texts, ["6.6 shown twice"], "shown")
    # 6.7: empty waits for 31 minutes; `other` then showed that it is at work, `stops` did not.
    for name in ("other", "stops", "bg-idle"):
        idle_for(found[name], 31)
    found["other"].ok("check_messages")
    found["question"] = found["asks"].ok("ask_user", text="6.8 May I go on?")["question_id"]
    found["form"] = found["unanswered"].ok(
        "ask_user", text="6.8 Two things", questions=[{"question": "Now?"}, {"question": "Where?"}]
    )

    found["t0"] = time.monotonic()
    for name in (*names, "pending"):
        found[f"{name}-wait"] = hold(found[name])
    return found


@once
def nudged() -> float:
    """What ends the waits that are not meant to run out, all at 21.5 s: by then each has sent its first progress."""
    w = waits()
    left = w["t0"] + 21.5 - time.monotonic()
    expect(left > -5, f"the waits began {-left + 21.5:.0f} s ago: too late to end them in time")
    if left > 0:
        time.sleep(left)
    tell(w["codex"], "6.1 wake codex")
    tell(w["agy"], "6.1 wake antigravity")
    tell(w["url900"], "6.2 wake url 900")
    w["sent"] = time.monotonic()
    ann().do("POST", f"/questions/{w['question']}/answer", {"text": "6.8 yes, go on"}, 204)
    w["pending-second"] = hold(w["pending"])
    return w["sent"]


def first_progress(told: mcp.Told, total: int, what: str) -> None:
    expect(told.progress, f"{what}: a progress notification came before the result")
    first = told.progress[0]["params"]
    eq(first["total"], total, f"{what}: the hold limit the hub works with")
    expect(
        19 <= first["progress"] <= 23 and 19 <= told.progress[0]["_at"] <= 24,
        f"{what}: the first one after 20 s: {first} at {told.progress[0]['_at']:.1f} s",
    )
    expect(first.get("progressToken") and first.get("message"), f"{what}: with the caller's token and a message")


def t6_1() -> str:
    w = waits()
    sent = nudged()
    codex, agy = w["codex-wait"].result(20), w["agy-wait"].result(20)
    took = max(codex.seconds, agy.seconds) - (sent - w["t0"])
    first_progress(codex, 240, "Codex")
    first_progress(agy, 150, "Antigravity without the config entry")
    eq((codex.texts, agy.texts), (["6.1 wake codex"], ["6.1 wake antigravity"]), "a message ends the held call")
    expect(took < 6, f"within seconds of the message: {took:.1f} s")
    expect(codex.pings and 14 <= codex.pings[0] <= 17, f"an SSE comment kept the connection alive meanwhile: {codex.pings}")
    eq((codex["agent_key"], codex["groups"][0]["id"]), (w["codex"].key, group()["id"]), "the result restates key and groups")
    expect("wait_for_messages(last_seen=" in codex["next"], "and says to wait again with last_seen")
    return f"hold limits 240 s (Codex) and 150 s (Antigravity) seen in progress; woken {took:.1f} s after the message"


def t6_2() -> str:
    w = waits()
    nudged()
    long_one = w["url900-wait"].result(20)
    first_progress(long_one, 840, "?wait=900")
    eq(long_one.texts, ["6.2 wake url 900"], "and it is woken like any other")
    short = w["url5-wait"].result(20)
    expect(19 <= short.seconds <= 24, f"?wait=5 is raised to 20 s: ended after {short.seconds:.1f} s")
    eq((short["status"], short.progress), ("nothing", short.progress), "empty")
    expect(not short.progress or short.progress[0]["params"]["total"] == 20, f"its limit is 20: {short.progress}")
    return f"?wait=900 holds 840 s at most; ?wait=5 holds 20 s ({short.seconds:.1f} s measured)"


def t6_3() -> str:
    w = waits()
    got = w["other-wait"].result(60)
    expect(44 <= got.seconds <= 50, f"an unknown client is held 45 s: {got.seconds:.1f} s")
    eq((got.error, got["status"]), (False, "nothing"), "then an empty result, not an error")
    expect("Call wait_for_messages again" in got["next"], "that says to wait again")
    eq([p["params"]["total"] for p in got.progress], [45, 45], "progress at 20 and 40 s, of 45")
    expect(len(got.pings) >= 2, f"and comments every 15 s: {got.pings}")
    eq((got["agent_key"], got["unread"]), (w["other"].key, 0), "key and unread as always")
    return f"45 s hold ({got.seconds:.1f} s), progress every 20 s, SSE comments every 15 s; idle count reset by a check"


def t6_4() -> str:
    agent = fresh("coalesce", "codex")
    held = spawn(agent.call, "wait_for_messages", _timeout=40)
    time.sleep(1.0)
    tell(agent, "6.4 first of a burst", side())
    first_at = time.monotonic()
    time.sleep(0.7)
    tell(agent, "6.4 second of a burst", side())
    got = held.result(15)
    waited = time.monotonic() - first_at
    eq(got.texts, ["6.4 first of a burst", "6.4 second of a burst"], "a burst arrives together")
    expect(1.3 <= waited <= 4.0, f"1.5 s after the first message: {waited:.2f} s")
    # Mail that already waits ends a wait at once, and last_seen on the wait confirms the batch before.
    tell(agent, "6.4 already waiting", side())
    at_once = agent.ok("wait_for_messages", last_seen=got.last_no, _timeout=20)
    eq(at_once.texts, ["6.4 already waiting"], "the next wait: only what is new")
    expect(at_once.seconds < 2, f"at once: {at_once.seconds:.2f} s")
    agent.ok("check_messages", last_seen=at_once.last_no)
    return f"a burst is delivered together {waited:.1f} s after its first message; waiting mail ends a wait at once"


def t6_5() -> str:
    agent = fresh("replaced", "codex")
    older = spawn(agent.call, "wait_for_messages", _timeout=40)
    time.sleep(0.8)
    newer = spawn(agent.call, "wait_for_messages", _timeout=40)
    ended = older.result(10)
    eq(ended["status"], "replaced", "a newer wait of the same agent takes over")
    eq(set(ended.body), {"status", "next", "unread"}, "the replaced one names nothing and restates nothing")
    expect("Do not wait again" in ended["next"] and "copy of your session" in ended["next"], "and says what that means")
    expect(not newer.done(), "the newer one keeps waiting")
    tell(agent, "6.5 for the newer wait", side())
    eq(newer.result(10).texts, ["6.5 for the newer wait"], "and gets the mail")
    return "one live wait per agent: the older held call ends as replaced, without key"


def t6_6() -> str:
    w = waits()
    got = w["twice-wait"].result(40)
    expect(19 <= got.seconds <= 24, f"held its 20 s: {got.seconds:.1f} s")
    eq((got["status"], got["unread"]), ("nothing", 1), "a message shown twice no longer ends a wait; it stays unread")
    tell(w["twice"], "6.6 something new")
    both = w["twice"].ok("wait_for_messages", _timeout=30)
    eq(both.texts, ["6.6 shown twice", "6.6 something new"], "it comes along with the next new message")
    eq([m.get("again") for m in both["messages"]], [True, None], "marked as shown before")
    expect("just confirm" in both["next"], "with the advice to just confirm")
    # Shown once only: the next wait brings it again at once.
    tell(w["twice"], "6.6 shown once")
    once_shown = w["twice"].ok("check_messages", last_seen=both.last_no)
    eq(once_shown.texts, ["6.6 shown once"], "shown once")
    again = w["twice"].ok("wait_for_messages", _timeout=30)
    expect(
        again.seconds < 3 and again.texts == ["6.6 shown once"] and again["messages"][0]["again"] is True,
        f"once more, at once: {again.seconds:.1f} s {again.body}",
    )
    w["twice"].ok("check_messages", last_seen=again.last_no)
    return "offered once: ends one more wait; offered twice: waits for new mail and comes along with it"


def t6_7() -> str:
    w = waits()
    got = w["stops-wait"].result(60)
    eq((got.error, got["status"]), (False, "stop_waiting"), f"after 30 minutes of empty waits: {got.body}")
    for words in ("30 minutes", "Stop waiting", "Tell your user", "check_messages when your user next talks to you"):
        expect(words in got["next"], f"the result says: {words}")
    eq(got["agent_key"], w["stops"].key, "it still restates the key")
    background = w["bg-idle-wait"].result(40)
    eq(background["status"], "nothing", "a call the client runs in the background costs no turns and is never told to stop")
    eq(w["other-wait"].result(60)["status"], "nothing", "and any other call starts the count anew (the agent of 6.3)")
    return "stop_waiting after 30 min of empty held waits; not for ?wait= calls; a check_messages resets it"


def t6_8() -> str:
    w = waits()
    nudged()
    got = w["asks-wait"].result(20)
    first_progress(got, 45, "Codex with an open question")
    message = got["messages"][0]
    eq(
        (message["kind"], message["text"], message["question_id"]),
        ("answer", "6.8 yes, go on", w["question"]),
        "the answer wakes the agent",
    )
    eq(message["note"], "From the person you asked, signed in.", "and says who answered")
    # Nobody answered on the page. What its user typed meanwhile stands beside this result.
    left, qid = w["unanswered-wait"].result(60), w["form"]["question_id"]
    eq((left["status"], left["print"]), ("nothing", w["form"]["print"]), "45 s without an answer: the question once more")
    expect(f'question_id="{qid}", answers=["<1>", "<2>"]' in left["next"], f"and how to report what was typed: {left['next']}")
    w["unanswered"].ok("resolve_question", question_id=qid, withdrawn=True)
    return "with an open question even Codex is held 45 s at most; the web answer ends the wait; an empty one names the question"


def t6_9() -> str:
    w = waits()
    nudged()
    second = w["pending-second"]
    first = w["pending-wait"].result(20)
    first_progress(first, 45, "a caller nobody approved, on ?wait=840")
    eq(first["status"], "replaced", "a second held call with the same key ends the first")
    expect(not second.done(), "one call stays held")
    mcp.approve(ann(), w["pending-code"])
    woken = second.result(20)
    expect(any("joined" in text for text in woken.texts), f"and the approval ends it: {woken.body}")
    mcp.saves_last(woken)  # `?wait=` says that this client waits beside its turn
    return "before an approval: 45 s whatever the client and URL say, one held call per key"

def t6_10() -> str:
    place = mcp.new_group(ann(), "m06-quiet")
    gid = place["id"]
    writer, held = mcp.member(ann(), gid, "quiet-writer"), mcp.member(ann(), gid, "quiet-held", "codex")
    ends = mcp.member(ann(), gid, "quiet-ends", "antigravity", wait=20)
    for agent in (writer, held, ends):
        mcp.drain(agent)
    one, other = hold(held), hold(ends)
    time.sleep(1)
    ann().do("PUT", f"/groups/{gid}/announcement", {"text": "6.10 rules", "replaces": None}, 204)
    time.sleep(4)
    expect(not one.done() and not other.done(), "an announcement ends no wait")
    eq(writer.ok("list_groups")["unread"], 1, "it is counted for every member")
    writer.ok("send_message", group=gid, to=held.id, text="6.10 some work")
    got = one.result(10)
    eq([(m["kind"], m["text"]) for m in got["messages"]], [("announcement", "6.10 rules"), ("message", "6.10 some work")], "it comes with the next message")
    ended = other.result(30)
    expect(19 <= ended.seconds <= 24, f"a wait that nothing else ends runs its time: {ended.seconds:.1f} s")
    eq([(m["kind"], m["text"]) for m in ended["messages"]], [("announcement", "6.10 rules")], "and brings it then, for the turn is spent anyway")
    return f"an announcement ends no held call: it came with the next message, and after {ended.seconds:.0f} s with a wait that ended by itself"


STEPS = [
    ("6.1", "Hold limits per client, progress notifications, waking by a message", t6_1),
    ("6.2", "?wait=N on the MCP URL: 20 to 840 s", t6_2),
    ("6.3", "An unknown client is held 45 s and gets an empty result", t6_3),
    ("6.4", "A burst arrives together after 1.5 s; waiting mail ends a wait at once", t6_4),
    ("6.5", "A newer held wait replaces the older one", t6_5),
    ("6.6", "Unconfirmed mail ends one more wait, then only comes along", t6_6),
    ("6.7", "Clients that cannot be woken are told to stop after 30 idle minutes", t6_7),
    ("6.8", "With an open question a wait is held 45 s at most", t6_8),
    ("6.9", "Before an approval: one held call of at most 45 s", t6_9),
    ("6.10", "An announcement wakes nobody", t6_10),
]
