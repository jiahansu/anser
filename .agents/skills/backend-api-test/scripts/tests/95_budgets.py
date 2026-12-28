"""Major item 95 — limits that all users or all agents share, and the last administrator. Plan: section 4, item 95.

Runs alone and last: it fills the file store and uses up the sign-in attempts of the address every test comes from.
"""

import os
import socket
import time
from urllib.parse import urlsplit

from lib import hub, mcp
from lib.hub import EDGE, asserted, eq, expect, once, send
from lib.mcp import Agent

ITEM = "95 Shared limits and the last administrator"
PHASE = "last"

MB = 1024 * 1024


@once
def ann() -> hub.Web:
    return hub.person("m95-ann", "Ann Ninety-Five")


def t95_1() -> str:
    boss = hub.admin()
    second = hub.person("m95-second-admin", "Second Admin", is_admin=True)
    users = boss.get("/admin/users?limit=200")["items"]
    me = next(u for u in users if u["email"] == boss.email)
    other = next(u for u in users if u["email"] == second.email)
    eq(other["is_admin"], True, "POST /admin/users {is_admin: true} made a second administrator")
    # Any administrator an earlier item left behind is demoted first: the rule is about the last one.
    for user in users:
        if user["is_admin"] and user["status"] == "active" and user["id"] not in (me["id"], other["id"]):
            boss.do("PATCH", f"/admin/users/{user['id']}", {"is_admin": False}, 204)
    second.do("PATCH", f"/admin/users/{me['id']}", {"is_admin": False}, 204)
    boss.refused("GET", "/admin/users", None, 403, "FORBIDDEN")
    second.refused("PATCH", f"/admin/users/{other['id']}", {"is_admin": False}, 409, "LAST_ADMIN")
    second.refused("POST", f"/admin/users/{other['id']}/disable", None, 409, "LAST_ADMIN")
    eq(second.get("/me")["is_admin"], True, "the last administrator can neither step down nor be disabled")
    second.do("PATCH", f"/admin/users/{me['id']}", {"is_admin": True}, 204)
    boss.do("POST", f"/admin/users/{other['id']}/disable", None, 204)
    eq(
        next(u for u in boss.get("/admin/users?limit=200")["items"] if u["id"] == other["id"])["is_admin"],
        False,
        "with another one there, it works; a disabled account is no administrator",
    )
    boss.refused("PATCH", f"/admin/users/{me['id']}", {"is_admin": False}, 409, "LAST_ADMIN")
    actions = [r["action"] for r in boss.get(f"/ops?user={me['id']}&limit=10")["items"]]
    expect("admin_revoked" in actions and "admin_granted" in actions, f"logged: {actions}")
    return "the last administrator cannot be demoted or disabled (409 LAST_ADMIN)"


def t95_2() -> str:
    boss = hub.admin()

    def warnings() -> dict:
        return {w["kind"]: w["at"] for w in boss.get("/todo")["warnings"]}

    found = warnings()
    expect(
        "signin_secret" in found, f"the sign-in secret of this stack ends within 30 days: a warning for administrators: {found}"
    )
    days = (time.mktime(time.strptime(found["signin_secret"][:10], "%Y-%m-%d")) - time.time()) / 86400
    expect(8 < days < 11, f"with the day it ends: {found['signin_secret']}")
    expect("backup_old" not in found, "a new installation is not yet missing a backup")
    eq(ann().get("/todo")["warnings"], None, "warnings are for administrators only")
    for who in (boss, ann()):
        todo = who.get("/todo")
        entries = sum(len(part) for part in todo.values() if isinstance(part, list))
        eq(who.get("/chats")["todo_count"], entries, f"todo_count of {who.email} is every entry of the to-do's lists")
    # What the nightly dump on the host runs after each success, with a date of 27 hours ago.
    hub.sql(
        "INSERT INTO ops_status (name, at) VALUES ('backup', now() - interval '27 hours') ON CONFLICT (name) DO UPDATE SET at = excluded.at"
    )
    old = warnings()
    expect("backup_old" in old and old["backup_old"], f"the last backup is older than 26 hours: a warning with its time: {old}")
    count = boss.get("/chats")["todo_count"]
    hub.sql("INSERT INTO ops_status (name, at) VALUES ('backup', now()) ON CONFLICT (name) DO UPDATE SET at = now()")
    expect("backup_old" not in warnings(), "a fresh backup clears it")
    eq(boss.get("/chats")["todo_count"], count - 1, "warnings count in the administrator's to-do")
    return "administrators are warned of an old backup and of a sign-in secret that ends soon"


def t95_3() -> str:
    """nginx: at most 100 open connections on /mcp per client address."""
    address, other = hub.new_ip(), hub.new_ip()
    target = urlsplit(EDGE)
    head = (f"POST /mcp HTTP/1.1\r\nHost: {target.netloc}\r\nCF-Connecting-IP: {address}\r\nContent-Type: application/json\r\n"
            "Accept: application/json, text/event-stream\r\nContent-Length: 64\r\n\r\n").encode()  # fmt: skip
    probe = Agent("other", ip=address)
    open_ones: list[socket.socket] = []
    try:
        eq(probe.rpc("tools/list").status, 200, "the address is fine at first")
        for _ in range(100):
            sock = socket.create_connection((target.hostname, target.port), timeout=10)
            sock.sendall(head)  # a request that is still on its way: the connection counts
            open_ones.append(sock)
        time.sleep(1.0)
        refused = send(
            "POST",
            f"{EDGE}/mcp",
            headers={
                "CF-Connecting-IP": address,
                "Content-Type": "application/json",
                "Accept": "application/json, text/event-stream",
            },
            json_body={},
        )
        eq(
            (refused.status, refused.code, refused.headers.get("retry-after")),
            (429, "TOO_MANY_CONNECTIONS", "30"),
            "the 101st connection of one address",
        )
        asserted("TOO_MANY_CONNECTIONS")
        eq(Agent("other", ip=other).rpc("tools/list").status, 200, "another address is not held up")
        eq(
            send("GET", f"{EDGE}/api/auth/options", headers={"CF-Connecting-IP": address}).status,
            200,
            "nor other routes of the same address",
        )
    finally:
        for sock in open_ones:
            sock.close()
    time.sleep(1.0)
    eq(probe.rpc("tools/list").status, 200, "closing them makes room again")
    return "100 open /mcp connections per client address; the next answers 429 TOO_MANY_CONNECTIONS"


def t95_4() -> str:
    """Fills the store's 5 GB with announcements of 50 MB: no byte has to travel for the limit to hold."""
    user = ann()
    place = mcp.new_group(user, "m95-store")
    gid = place["id"]
    announced, agents, refused = 0, [], None
    while refused is None and len(agents) < 30:
        agent = mcp.member(user, gid, f"filler-{len(agents)}")
        agents.append(agent)
        for number in range(4):
            told = agent.call("share_file", name=f"block-{number}.bin", size=50 * MB, to="user", group=gid)
            if told.error:
                refused = told
                break
            announced += 1
    expect(refused is not None, f"after {announced} announcements of 50 MB the store still takes more")
    eq(refused.code, "STORE_FULL", f"the store's limit: {refused.body}")
    asserted("STORE_FULL")
    expect("Do not retry at once" in refused["message"] and "tell your user" in refused["message"], "it says what to do")
    # 5 GB hold 102 files of 50 MB; what other items left alive takes the place of a few.
    expect(96 <= announced <= 102, f"5 GB in all: {announced} files of 50 MB fitted")
    hub.shift("UPDATE files SET upload_until = now() - interval '1 second' WHERE state = 'pending'")
    eq(
        agents[-1].ok("share_file", name="after.bin", size=50 * MB, to="user", group=gid)["size"],
        50 * MB,
        "room comes back as uploads that never came are forgotten",
    )
    return f"{announced} announcements of 50 MB filled the 5 GB store; the next answered STORE_FULL"


def t95_5() -> str:
    """The very last thing the run does: afterwards nobody signs in from this address for ten minutes."""
    before = hub.SIGN_INS["counted"]
    passed, refused = 0, None
    for _ in range(62):
        answer = hub.dev_sign_in(hub.ADMIN, budget=False)
        if answer.status == 204:
            passed += 1
            continue
        refused = answer
        break
    expect(refused is not None, f"{before + passed} sign-ins from one address were all taken")
    eq((refused.status, refused.code), (429, "RATE_LIMITED"), f"too many sign-in attempts: {refused!r}")
    asserted("RATE_LIMITED")
    wait = refused.error["retry_after"]
    expect(
        0 < wait <= 600 and refused.headers.get("retry-after") == str(wait),
        f"with the seconds to wait, in the body and as Retry-After: {wait}",
    )
    expect(isinstance(wait, int), f"a number of seconds the page can put into its own sentence: {wait!r}")
    eq(set(refused.error), {"code", "message", "retry_after"}, "the code, an English fallback, and the one fact")
    total = before + passed
    if os.environ.get("API_TEST_FRESH") == "1":
        eq(total, 60, "60 attempts per address in ten minutes")
    else:
        expect(total <= 60, f"at most 60 attempts per address in ten minutes: {total} passed in this run")
    eq(
        send("GET", f"{EDGE}/api/auth/microsoft/start", headers={"CF-Connecting-IP": hub.new_ip()}).status,
        302,
        "another address still starts a sign-in",
    )
    eq(hub.admin().get("/me")["email"], hub.ADMIN, "and sessions that exist go on")
    return f"{total} sign-in attempts from one address passed ({before} by the other items); the next answered 429 for {wait} s"


STEPS = [
    ("95.1", "The last administrator cannot be removed", t95_1),
    ("95.2", "Administrator warnings: old backup, sign-in secret that ends soon", t95_2),
    ("95.3", "nginx: 100 open /mcp connections per address", t95_3),
    ("95.4", "The file store's limit of 5 GB", t95_4),
    ("95.5", "60 sign-in attempts per address in ten minutes", t95_5),
]
