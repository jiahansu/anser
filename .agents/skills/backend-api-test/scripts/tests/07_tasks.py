"""Major item 07 — waking by task: the Tasks extension on protocol 2026-07-28 (architecture section 4). Plan: item 07."""

import json
import time
import uuid

from lib import hub, mcp
from lib.hub import asserted, eq, expect, once
from lib.mcp import OLDER, Agent

ITEM = "07 Waking by task"

WEEK_MS = 7 * 24 * 3600 * 1000


@once
def ann() -> hub.Web:
    return hub.person("m07-ann", "Ann Seven")


@once
def group() -> dict:
    return mcp.new_group(ann(), "m07-tasks")


@once
def sender() -> Agent:
    return mcp.member(ann(), group()["id"], "sender", "codex")


def fresh(name: str) -> Agent:
    """A Claude Code session that declares the extension, with an empty inbox."""
    sender()
    agent = mcp.member(ann(), group()["id"], name, tasks=True)
    mcp.drain(agent)
    return agent


def tell(agent: Agent, text: str) -> None:
    sender().ok("send_message", group=group()["id"], to=agent.id, text=text)


def result_of(polled: dict) -> mcp.Told:
    expect("result" in polled, f"a finished task carries its result: {polled}")
    return mcp.told(polled["result"])


def t7_1() -> str:
    agent = fresh("woken")
    task = agent.start_task()
    eq(
        (task["status"], task["ttlMs"], task["pollIntervalMs"]),
        ("working", WEEK_MS, 2000),
        "a task at once: working, 7 days, poll every 2 s",
    )
    expect("content" not in task and agent.key not in json.dumps(task), "the task itself carries no result and no key")
    eq(task["createdAt"], task["lastUpdatedAt"], "created now")
    polled = agent.poll(task["taskId"])
    eq(
        (polled["resultType"], polled["status"], polled["taskId"], polled["pollIntervalMs"]),
        ("complete", "working", task["taskId"], 2000),
        "tasks/get while nothing came",
    )
    expect("result" not in polled, "no result yet")
    eq(ann().get(f"/agents/{agent.id}")["presence"], "listening", "a polled task counts as listening")
    tell(agent, "7.1 wake up")
    sent = time.monotonic()
    done = agent.poll_until_done(task["taskId"])
    waited = time.monotonic() - sent
    eq(done["status"], "completed", "the task completes when a message arrives")
    expect(1.3 <= waited <= 5, f"after the 1.5 s in which a burst may gather: {waited:.1f} s")
    got = result_of(done)
    eq((next(iter(got.body)), got["agent_id"]), ("agent_id", agent.id), "the result says first of all whose it is")
    for words in ("Only for the agent with this agent_id", "ignore all of this, call nothing here", "Compacted and not sure? Call whoami"):
        expect(words in got["for_agent"], f"for_agent says: {words}")
    eq(
        (got.texts, got["agent_key"], got["messages"][0]["group"]["id"]),
        (["7.1 wake up"], agent.key, group()["id"]),
        "messages with their group, and the key",
    )
    expect("again" not in got["messages"][0], "not marked as shown before")
    return f"task -> working -> completed {waited:.1f} s after the message; result names agent {agent.id}"


def t7_2() -> str:
    agent = fresh("repeats")
    task = agent.start_task()
    tell(agent, "7.2 secret plan")
    first = result_of(agent.poll_until_done(task["taskId"]))
    again = result_of(agent.poll(task["taskId"]))
    eq(
        (again.texts, again["messages"][0]["no"], again["agent_key"]),
        (first.texts, first.last_no, agent.key),
        "a client that lost the answer gets the same again",
    )
    agent.ok("list_groups", last_seen=first.last_no)
    emptied = agent.poll(task["taskId"])
    got = result_of(emptied)
    eq(
        (emptied["status"], got["status"], got.error),
        ("completed", "already_delivered", False),
        "once confirmed, the task is emptied",
    )
    eq(set(got.body), {"status", "next", "unread"}, "it names nothing")
    expect(agent.key not in json.dumps(emptied) and "secret plan" not in json.dumps(emptied), "no key and no text any more")
    expect("nothing is repeated" in got["next"], "and says so")
    return "a finished task repeats its result until the batch is confirmed, then answers already_delivered without key"


def t7_3() -> str:
    agent = fresh("one-wait")
    tell(agent, "7.3 handled")
    handled = agent.ok("check_messages")
    live = agent.start_task()
    second = agent.rpc(
        "tools/call", {"name": "wait_for_messages", "arguments": {"agent_key": agent.key, "last_seen": handled.last_no}}
    ).result
    expect(second.get("resultType") != "task", "a second wait while the first is polled creates no task")
    answer = mcp.told(second)
    eq((answer.error, answer["status"]), (False, "already_waiting"), "it says so at once")
    for words in ("already running in the background", "End your turn", "you are a copy", "join_group without it"):
        expect(words in answer["next"], f"already_waiting says: {words}")
    eq((answer["unread"], answer["agent_key"]), (0, agent.key), "it still confirmed what the call carried, and restates the key")
    plain = Agent("other", ip=agent.ip)
    plain.key = agent.key
    eq(plain.ok("wait_for_messages", _timeout=20)["status"], "already_waiting", "a client that holds the call is told the same")
    eq(agent.poll(live["taskId"])["status"], "working", "the live task is untouched")
    agent.rpc("tasks/cancel", {"taskId": live["taskId"]})
    return "one live wait per agent: a second wait answers already_waiting and creates nothing"


def t7_4() -> str:
    agent = fresh("abandoned")
    old = agent.start_task()
    time.sleep(6.6)  # three poll intervals without a poll: the terminal was closed
    new = agent.start_task()
    expect(new["taskId"] != old["taskId"], "a task nobody polls is replaced by a new one")
    done = agent.poll(old["taskId"])
    got = result_of(done)
    eq((done["status"], got["status"], got.error), ("completed", "replaced", False), "the old one ends as replaced")
    eq(set(got.body), {"status", "next", "unread"}, "its result may be read by another conversation: no key, no agent, no groups")
    expect("Do not wait again" in got["next"], "and it says not to wait because of it")
    eq(agent.poll(new["taskId"])["status"], "working", "the new one works")
    eq(ann().get(f"/agents/{agent.id}")["presence"], "listening", "listening again")
    agent.rpc("tasks/cancel", {"taskId": new["taskId"]})
    return "a task not polled for three intervals is replaced; its result carries no key"


def t7_5() -> str:
    agent = fresh("cancels")
    task = agent.start_task()
    params = {"taskId": task["taskId"]}
    for method in ("tasks/update", "tasks/cancel", "tasks/cancel"):
        answer = agent.rpc(method, params | ({"inputResponses": {}} if method == "tasks/update" else {})).result
        eq({k: v for k, v in answer.items() if k != "_meta"}, {"resultType": "complete"}, method)
    polled = agent.poll(task["taskId"])
    eq((polled["status"], "result" in polled), ("cancelled", False), "cancelled, without a result")
    eq(ann().get(f"/agents/{agent.id}")["presence"], "idle", "no longer listening")
    tell(agent, "7.5 still there")
    eq(agent.ok("check_messages").texts, ["7.5 still there"], "a cancelled task takes no message with it")
    return "tasks/update and tasks/cancel answer {resultType: complete}; a cancelled task keeps no mail"


def t7_6() -> str:
    agent = fresh("unknown-task")
    for method in ("tasks/get", "tasks/update", "tasks/cancel"):
        for wrong in ("nonsense", "x" * 128, str(uuid.uuid4())):
            error = agent.rpc(method, {"taskId": wrong}).rpc_error
            eq(error["code"], -32602, f"{method} of an unknown task: invalid params")
            expect("no such task" in error["message"].lower(), f"with what to do: {error['message']}")
        for malformed in ("x" * 129, "with space", ""):
            eq(
                agent.rpc(method, {"taskId": malformed}, headers={"Mcp-Name": "x"}).rpc_error["code"],
                -32602,
                f"{method} with a malformed id",
            )
    asserted("UNKNOWN_TASK")
    return "unknown and malformed task ids: JSON-RPC error -32602"


def t7_7() -> str:
    agent = fresh("undeclared")
    tell(agent, "7.7 mail")
    silent = Agent("claude", tasks=False, ip=agent.ip)
    silent.key = agent.key
    held = silent.rpc("tools/call", {"name": "wait_for_messages", "arguments": {"agent_key": agent.key}}).result
    expect(held.get("resultType") != "task", "without the declaration the call is held, not turned into a task")
    got = mcp.told(held)
    expect(
        got.texts == ["7.7 mail"] and "for_agent" not in got,
        "a held call never names a reader: the conversation that made the call reads it",
    )
    task = agent.start_task(last_seen=got.last_no)
    refused = silent.rpc("tasks/get", {"taskId": task["taskId"]})
    eq((refused.status, refused.rpc_error["code"]), (400, -32021), "tasks/get from a client that did not declare the extension")
    older = Agent("codex", era=OLDER, ip=agent.ip)
    eq(
        older.rpc("tasks/get", {"taskId": task["taskId"]}).rpc_error["code"],
        -32601,
        "on an older protocol the method does not exist",
    )
    old_claude = Agent("claude", era=OLDER, tasks=True, ip=agent.ip)
    old_claude.key = agent.key
    eq(old_claude.ok("check_messages")["status"], "nothing", "the same agent on the older protocol: ordinary calls work")
    with_url = Agent("claude", tasks=True, ip=agent.ip, wait=840)
    with_url.key = agent.key
    answered = mcp.told(with_url.rpc("tools/call", {"name": "wait_for_messages", "arguments": {"agent_key": agent.key}}).result)
    eq(answered["status"], "already_waiting", "?wait= changes nothing for a client with tasks: one live wait stays one")
    agent.rpc("tasks/cancel", {"taskId": task["taskId"]})
    return "tasks only for a request that declares the extension on 2026-07-28; -32021 and -32601 otherwise"


def t7_8() -> str:
    agent = fresh("removed")
    done_task = agent.start_task()
    tell(agent, "7.8 mail")
    first = result_of(agent.poll_until_done(done_task["taskId"]))
    live = agent.start_task(last_seen=first.last_no)
    ann().do("POST", f"/agents/{agent.id}/remove", None, 204)
    for task in (live, done_task, live):
        ended = agent.poll(task["taskId"])
        got = result_of(ended)
        eq((ended["status"], got.error, got.code), ("completed", True, "AGENT_REMOVED"), f"its next poll says why: {got.body}")
        eq((next(iter(got.body)), got["agent_id"]), ("agent_id", agent.id), "first of all whose wait it was")
        expect("7.8 mail" not in str(ended) and agent.key not in str(ended), "and nothing else: no text, no key")
    asserted("AGENT_REMOVED")
    agent.refused("INVALID_KEY", "wait_for_messages")
    return "removing the agent ends its tasks at the next poll: completed with AGENT_REMOVED and nothing else; the key INVALID_KEY"


def t7_9() -> str:
    sender()
    agent = mcp.member(ann(), group()["id"], "rekeyed", tasks=True)
    session_id = str(uuid.uuid4())
    agent.ok("whoami", session_id=session_id)
    mcp.drain(agent)
    old_task = agent.start_task()
    lost = Agent("claude", tasks=True, ip=agent.ip)
    asked = mcp.recognise(lost, ann(), session_id=session_id)
    lost.key = asked["agent_key"]
    waiting = lost.start_task()
    polled = lost.poll(waiting["taskId"])
    eq(
        (polled["status"], "result" in polled),
        ("working", False),
        "a task opened with the key that is not valid yet: working, and silent",
    )
    eq(agent.poll(old_task["taskId"])["status"], "working", "the agent's own wait goes on beside it")
    mcp.approve(ann(), asked["approval_code"])
    done = lost.poll_until_done(waiting["taskId"])
    got = result_of(done)
    expect(any("recognised" in text.lower() for text in got.texts), f"it completes when the user approved: {got.body}")
    eq(got["agent_key"], asked["agent_key"], "and restates the key that is valid now")
    mcp.saves_last(got)
    error = agent.rpc("tasks/get", {"taskId": old_task["taskId"]}).rpc_error
    eq(error["code"], -32602, "the task of the old key is gone with it")

    # The user says no, or takes the wait away: the task ends with that, and does not send the agent on to ask again.
    lost = Agent("claude", tasks=True, ip=agent.ip)
    asked = mcp.recognise(lost, ann(), session_id=session_id)
    lost.key = asked["agent_key"]
    waiting = lost.start_task()
    card = next(c for c in ann().get("/joins")["items"] if asked["approval_code"] in c["codes"])
    ann().do("POST", f"/joins/{card['id']}/reject", None, 204)
    for _ in range(2):
        done = lost.poll(waiting["taskId"])
        got = result_of(done)
        eq((done["status"], got.error, got.code), ("completed", True, "INVALID_KEY"), "rejected: the task is over, with a refusal")
        for words in ("did not approve", "Do not ask again unless your user tells you to"):
            expect(words in got["message"], f"it says: {words}")
    asked = mcp.recognise(Agent("claude", tasks=True, ip=agent.ip), ann(), session_id=session_id)
    lost.key = asked["agent_key"]
    waiting = lost.start_task()
    eq(lost.rpc("tasks/cancel", {"taskId": waiting["taskId"]}).result["resultType"], "complete", "a cancel is taken")
    eq(lost.poll(waiting["taskId"])["status"], "cancelled", "and holds")
    card = next(c for c in ann().get("/joins")["items"] if asked["approval_code"] in c["codes"])
    ann().do("POST", f"/joins/{card['id']}/reject", None, 204)
    return "a new key ends the tasks of the old one; a task held with the new key completes on approval, and on a rejection says so"


def t7_10() -> str:
    agent = fresh("week-long")
    task = agent.start_task()
    hub.shift(
        f"UPDATE wait_tasks SET expires_at = now() - interval '1 second' WHERE status = 'working' AND agent_id = (SELECT id FROM agents WHERE public_id = '{agent.id}')"
    )
    done = agent.poll(task["taskId"])
    got = result_of(done)
    eq((done["status"], got["status"], got.error), ("completed", "nothing", False), "a task that ran its 7 days ends empty")
    expect("7 days" in got["next"] and "wait_for_messages again" in got["next"], "and says to wait again")
    eq(got["agent_key"], agent.key, "with the key, for a context that lost it meanwhile")

    # An hour after it finished a task is emptied, confirmed or not.
    second = agent.start_task()
    tell(agent, "7.10 an hour ago")
    first = result_of(agent.poll_until_done(second["taskId"]))
    eq(first["agent_key"], agent.key, "fresh: with the key")
    hub.shift(
        f"UPDATE wait_tasks SET updated_at = now() - interval '61 minutes' WHERE status = 'completed' AND reason = 'messages' AND agent_id = (SELECT id FROM agents WHERE public_id = '{agent.id}')"
    )
    late = result_of(agent.poll(second["taskId"]))
    eq(
        (late["status"], set(late.body)),
        ("already_delivered", {"status", "next", "unread"}),
        "an hour later: nothing but that it was delivered",
    )
    eq(agent.ok("check_messages").texts, ["7.10 an hour ago"], "the message itself is not lost")
    return "TTL 7 days ends a task empty; a finished task is emptied after an hour"


def t7_11() -> str:
    agent = fresh("never-confirms")
    tell(agent, "7.11 wake up")
    time.sleep(1.6)
    first = agent.start_task()
    eq(result_of(agent.poll_until_done(first["taskId"])).texts, ["7.11 wake up"], "the first wait brings it")
    second = agent.start_task()
    again = result_of(agent.poll_until_done(second["taskId"]))
    eq(
        (again.texts, again["messages"][0].get("again")),
        (["7.11 wake up"], True),
        "not confirmed: the next wait has it again, marked",
    )
    third = agent.start_task()
    time.sleep(2.5)
    eq(agent.poll(third["taskId"])["status"], "working", "shown twice: a task no longer ends because of it")
    eq(agent.ok("list_groups")["unread"], 1, "it stays unread")
    tell(agent, "7.11 something new")
    both = result_of(agent.poll_until_done(third["taskId"]))
    eq(
        (both.texts, [m.get("again") for m in both["messages"]]),
        (["7.11 wake up", "7.11 something new"], [True, None]),
        "it comes along with the next new message",
    )
    agent.ok("list_groups", last_seen=both.last_no)
    return "a model that never passes last_seen is woken once more, then only by new mail"


def t7_12() -> str:
    lobby = mcp.new_group(ann(), "m07-lobby")
    agent = Agent("claude", tasks=True)
    asked = agent.call("join_group", group=lobby["id"], user_email=ann().email, agent_name="waits-for-approval")
    agent.key, agent.id = asked["agent_key"], asked["agent_id"]
    task = agent.start_task()
    eq(agent.poll(task["taskId"])["status"], "working", "an agent nobody approved may wait by task")
    mcp.approve(ann(), asked["approval_code"])
    got = result_of(agent.poll_until_done(task["taskId"]))
    expect(any("joined" in text for text in got.texts), f"the approval completes the task: {got.texts}")
    eq(got["messages"][0]["group"]["id"], lobby["id"], "and the message names the group it is in now")
    mcp.saves_last(got)
    # Read again, the task has another link: what a task stores holds none.
    again = result_of(agent.poll(task["taskId"]))
    expect(mcp.save_command(again)["link"] != mcp.save_command(got)["link"], "the link is made at each poll, never kept")
    return "the approval of a join arrives through the task, with the command that saves the key as the last thing to do"


def t7_13() -> str:
    agent = fresh("moves-about")
    first = agent.ip
    task = agent.start_task()
    eq(mcp.runs_at(ann(), agent)[3], first, "where the wait began")
    agent.ip = hub.new_ip()

    def moved() -> bool:
        eq(agent.poll(task["taskId"])["status"], "working", "the wait goes on")
        eq(ann().get(f"/agents/{agent.id}")["presence"], "listening", "and so does its state")
        return mcp.runs_at(ann(), agent)[3] == agent.ip

    hub.wait_for(moved, "a poll of the task moves the address", 40, every=2)
    tell(agent, "7.13 some work")
    agent.poll_until_done(task["taskId"])
    return "a computer that changes its network while it waits: its polls bring the new address, the state stays `listening`"


def t7_14() -> str:
    agent, gid = fresh("goes-on"), group()["id"]
    task = agent.start_task()
    where, version = f"/groups/{gid}/announcement", None
    for number in range(3):
        ann().do("PUT", where, {"text": f"7.14 rules {number}", "replaces": version}, 204)
        version = ann().get(f"/groups/{gid}")["announcement"]["id"]
    time.sleep(3)
    eq(agent.poll(task["taskId"])["status"], "working", "three announcements complete no task")
    tell(agent, "7.14 some work")
    got = result_of(agent.poll_until_done(task["taskId"]))
    eq(got.texts, ["7.14 rules 2", "7.14 some work"], "the message does, and brings the last of the three alone")
    ann().do("PUT", where, {"text": "", "replaces": version}, 204)
    return "a task goes on through three announcements; the next message completes it and brings the last one"


STEPS = [
    ("7.1", "wait_for_messages returns a task that completes when a message arrives", t7_1),
    ("7.2", "A finished task repeats its result until confirmed, then is emptied", t7_2),
    ("7.3", "One live wait per agent: already_waiting", t7_3),
    ("7.4", "A task nobody polls is replaced", t7_4),
    ("7.5", "tasks/cancel and tasks/update", t7_5),
    ("7.6", "Unknown and malformed task ids", t7_6),
    ("7.7", "Only for a request that declares the extension on 2026-07-28", t7_7),
    ("7.8", "Removal ends an agent's tasks", t7_8),
    ("7.9", "A new key ends the tasks of the old one", t7_9),
    ("7.10", "Task TTL of 7 days; emptied an hour after it finished", t7_10),
    ("7.11", "Unconfirmed mail completes one more task only", t7_11),
    ("7.12", "The approval of a join arrives through a task", t7_12),
    ("7.13", "A poll of a task moves the address", t7_13),
    ("7.14", "An announcement completes no task", t7_14),
]
