"""Major item 90 — the database away, the backend away, a restart (architecture sections 1, 4 and 11). Plan: item 90.

Runs alone, after the items that share the stack: it stops services of the test stack, and only of that.
"""

import hashlib
import time

from lib import hub, mcp
from lib.hub import BASE, eq, expect, once, send, spawn, wait_for
from lib.mcp import Agent

ITEM = "90 Outage and restart"
PHASE = "last"


@once
def ann() -> hub.Web:
    return hub.person("m90-ann", "Ann Ninety")


@once
def group() -> dict:
    return mcp.new_group(ann(), "m90-outage")


@once
def crew() -> dict:
    gid = group()["id"]
    found = {
        "holder": mcp.member(ann(), gid, "holder", "codex"),
        "tasker": mcp.member(ann(), gid, "tasker", tasks=True),
        "sender": mcp.member(ann(), gid, "sender", "other"),
        "keeper": mcp.member(ann(), gid, "keeper", "antigravity"),
    }
    for agent in found.values():
        mcp.drain(agent)
    return found


def healthy() -> bool:
    try:
        return send("GET", f"{BASE}/healthz", timeout=5).status == 200
    except OSError:
        return False


def service(action: str, name: str) -> None:
    done = hub.compose(action, name, timeout=90)
    eq(done.returncode, 0, f"docker compose {action} {name}: {done.stderr[-300:]}")


def t90_1() -> str:
    agents = crew()
    holder, tasker, sender = agents["holder"], agents["tasker"], agents["sender"]
    gid = group()["id"]
    held = spawn(holder.call, "wait_for_messages", _timeout=120)
    task = tasker.start_task()
    time.sleep(1.0)
    service("stop", "db")
    try:
        down = wait_for(
            lambda: (lambda a: a if a.status == 503 else None)(send("GET", f"{BASE}/healthz", timeout=10)),
            "/healthz notices the database",
            20,
        )
        eq((down.json()["status"], "database" in down.json()), ("error", True), "GET /healthz: 503 while the database is away")
        refused = ann().call("GET", "/groups")
        eq(
            (refused.status, refused.code, refused.headers.get("retry-after")),
            (503, "UNAVAILABLE", "5"),
            "the web API: 503 UNAVAILABLE with Retry-After",
        )
        hub.asserted("UNAVAILABLE")
        write = ann().call("POST", f"/groups/{gid}/messages", {"text": "90.1 during the outage"})
        eq((write.status, write.code), (503, "UNAVAILABLE"), "a write too: nothing half done")
        told = sender.refused("UNAVAILABLE", "send_message", group=gid, to="all", text="90.1 during the outage")
        expect(
            "Nothing is lost" in told["message"] and "repeat the same call in a few seconds" in told["message"],
            "a tool call: UNAVAILABLE, with what to do",
        )
        polled = tasker.poll(task["taskId"])
        eq((polled["status"], "result" in polled), ("working", False), "a task poll answers working: the client keeps asking")
        expect(not held.done(), "a held wait keeps waiting")
        eq(send("GET", f"{BASE}/").status, 200, "the page itself still loads")
    finally:
        service("start", "db")
    wait_for(healthy, "the hub finds its database again by itself", 60)
    eq(ann().get(f"/groups/{gid}")["id"], gid, "and serves as before, without a restart")
    expect(
        "90.1 during the outage" not in [m["text"] for m in ann().get(f"/groups/{gid}/messages")["items"]],
        "the refused write left nothing",
    )
    wait_for(
        lambda: sender.call("send_message", group=gid, to="all", text="90.1 after the outage").get("sent"),
        "messages flow again",
        20,
        1.0,
    )
    woken = held.result(30)
    expect(
        not woken.error and "90.1 after the outage" in woken.texts,
        f"the wait that was held through the outage gets the message: {woken.body}",
    )
    done = tasker.poll_until_done(task["taskId"], 20)
    expect("90.1 after the outage" in mcp.told(done["result"]).texts, "and so does the task")
    for agent in agents.values():
        mcp.drain(agent)
    return "database away: 503 UNAVAILABLE everywhere, held waits and tasks survive, service returns by itself"


@once
def restarted() -> dict:
    """Stops and starts the backend once; what was there before, for the sub-item after it."""
    agents = crew()
    holder, tasker, sender = agents["holder"], agents["tasker"], agents["sender"]
    gid = group()["id"]
    # What must outlive the restart.
    data = b"90.2 survives a restart\n" * 4000
    told = sender.ok("share_file", name="survivor.txt", size=len(data), to=holder.id, group=gid)
    eq(send("PUT", mcp.upload_link(told), body=data).status, 201, "a file shared before")
    keeper = agents["keeper"]
    mcp.drain(keeper)
    sender.ok("send_message", group=gid, to=keeper.id, text="90.2 unconfirmed before the restart")
    shown = keeper.ok("check_messages")
    eq(shown.texts, ["90.2 unconfirmed before the restart"], "a message shown and not confirmed")
    pending = Agent("claude", tasks=False)
    asked = pending.call("join_group", group=gid, user_email=ann().email, agent_name="asked-before")
    mcp.drain(holder)
    mcp.drain(sender)
    task = tasker.start_task()
    stream = ann().events()
    held = [spawn(agent.call, "wait_for_messages", _timeout=120) for agent in (holder, sender)]
    time.sleep(1.0)
    stopping = spawn(service, "stop", "backend")
    # What is wrong here is told to 90.2 alone: the sub-items after it need the backend, not a good end of it.
    first = error = None
    try:
        first = while_it_stops(held, (holder, sender), stream, stopping)
    except Exception as wrong:
        error = wrong
    finally:
        try:
            stopping.result(60)
        finally:
            service("start", "backend")
            wait_for(healthy, "the backend is back", 90, 1.0)
    return {"task": task, "file": told["file_id"], "sha": hashlib.sha256(data).hexdigest(), "shown": shown.last_no, "asked": asked,
            "pending": pending, "first": first, "error": error}  # fmt: skip


def while_it_stops(held: list, agents: tuple, stream: hub.Stream, stopping: hub.Future) -> float:
    """Seconds until nginx gave its first 503."""
    for call, agent in zip(held, agents, strict=True):
        notice = call.result(40)
        eq(
            (notice.error, notice["status"]),
            (False, "hub_restarts"),
            f"on SIGTERM every held call ends with the restart notice: {notice.body}",
        )
        expect(
            "Wait 30 seconds" in notice["next"] and "same agent_key" in notice["next"] and "Do not join again" in notice["next"],
            f"which says how long to wait: {notice['next']}",
        )
        eq(notice["agent_key"], agent.key, "and restates the key")
    stream.read(8)
    expect(stream.ended, "event streams end, so that pages reconnect")
    stream.close()
    stopping.result(60)
    # A request that finds the container gone: nothing answers at its address, and nginx gives up connecting
    # after 5 s (frontend/nginx.conf). Often the kernel knows sooner and it answers at once.
    first = send("GET", f"{BASE}/api/me", headers={"Cookie": ann().cookie}, timeout=30)
    eq(
        (first.status, first.code, first.headers.get("retry-after")),
        (503, "UNAVAILABLE", "10"),
        "nginx answers for a backend that is away",
    )
    expect(first.seconds <= 8, f"within the 5 s nginx tries to connect: {first.seconds:.1f} s")
    expect("json" in first.headers["content-type"] and first.headers.get("cache-control") == "no-store", "as JSON, not cached")
    for path in ("/api/groups", "/healthz", "/mcp", "/files/dl/" + "x" * 43, "/api/agent/wake"):
        away = send("POST" if path == "/mcp" else "GET", f"{BASE}{path}", headers={"Cookie": ann().cookie}, timeout=15)
        eq(
            (away.status, away.code, away.headers.get("retry-after")),
            (503, "UNAVAILABLE", "10"),
            f"{path} while the backend is away",
        )
        expect(away.seconds <= 8, f"{path}: within the same few seconds ({away.seconds:.1f} s)")
    eq(send("GET", f"{BASE}/").status, 200, "the page itself still loads")
    return first.seconds


def t90_2() -> str:
    found = restarted()
    if found["error"]:
        raise found["error"]
    return f"SIGTERM: held calls end with 'the hub restarts: wait 30 seconds'; nginx answers 503 UNAVAILABLE (the first after {found['first']:.0f} s)"


def t90_3() -> str:
    before = restarted()
    agents = crew()
    holder, tasker, sender = agents["holder"], agents["tasker"], agents["sender"]
    gid = group()["id"]
    eq(ann().get("/me")["email"], ann().email, "the web session is still good: nothing of it lived in the process")
    who = holder.ok("whoami")
    eq((who["agent_key"], who["groups"][0]["id"]), (holder.key, gid), "the same key, the same memberships")
    polled = tasker.poll(before["task"]["taskId"])
    eq(polled["status"], "working", "a task opened before the restart is still there")
    sender.ok("send_message", group=gid, to=tasker.id, text="90.3 after the restart")
    got = mcp.told(tasker.poll_until_done(before["task"]["taskId"], 20)["result"])
    eq((got.texts, got["agent_key"]), (["90.3 after the restart"], tasker.key), "and completes when a message arrives")
    keeper = agents["keeper"]
    eq(keeper.ok("list_groups")["unread"], 1, "a message shown before the restart and not confirmed is still unread")
    again = keeper.ok("check_messages")
    eq(
        (again.texts, again["messages"][0].get("again"), again["messages"][0]["no"]),
        (["90.2 unconfirmed before the restart"], True, before["shown"]),
        "and comes again under its number, marked",
    )
    link = mcp.download_link(holder.ok("get_file", file_id=before["file"]))
    eq(hashlib.sha256(send("GET", link).body).hexdigest(), before["sha"], "a file shared before is still there, bytes and all")
    mcp.approve(ann(), before["asked"]["approval_code"])
    before["pending"].key = before["asked"]["agent_key"]
    eq(before["pending"].ok("whoami")["groups"][0]["status"], "active", "a request made before the restart is approved after it")
    mcp.drain(holder)
    woken = spawn(holder.call, "wait_for_messages", _timeout=60)
    time.sleep(1.0)
    sender.ok("send_message", group=gid, to=holder.id, text="90.3 waiting works again")
    eq(woken.result(15).texts, ["90.3 waiting works again"], "and waiting works as before")
    return "after the restart: sessions, keys, memberships, tasks, unconfirmed mail, files and requests are all still there"


STEPS = [
    ("90.1", "The database is away for a moment", t90_1),
    ("90.2", "The backend stops: restart notice, 503 from nginx", t90_2),
    ("90.3", "After the restart nothing is lost", t90_3),
]
