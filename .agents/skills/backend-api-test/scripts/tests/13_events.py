"""Major item 13 — GET /events: hints for the browser, never content (architecture section 8). Plan: item 13."""

import json
import time

from lib import hub, mcp
from lib.hub import eq, expect, once
from lib.mcp import Agent

ITEM = "13 Event stream"

TYPES = {"chats", "message", "group", "agent", "join", "question", "todo", "me", "person", "face"}


@once
def ann() -> hub.Web:
    return hub.person("m13-ann", "Ann Thirteen")


@once
def bob() -> hub.Web:
    return hub.person("m13-bob", "Bob Thirteen")


@once
def group() -> dict:
    return mcp.new_group(ann(), "m13-events")


@once
def agent() -> Agent:
    found = mcp.member(ann(), group()["id"], "talker")
    mcp.drain(found)
    return found


def names(events: list) -> set[str]:
    return {name for name, _ in events}


@once
def waiting() -> hub.Web:
    """An account nobody approved: its stream hears nothing of the hub, which makes it the quiet one."""
    found = hub.sign_in(hub.address("m13-pending"))
    eq(found.get("/me")["status"], "pending", "an account that waits for approval")
    return found


def t13_1() -> str:
    stream = waiting().events()
    try:
        eq((stream.status, stream.headers.get("content-type", "").split(";")[0]), (200, "text/event-stream"), "GET /events")
        eq(stream.headers.get("cache-control"), "no-store", "never cached")
        frames = [(time.monotonic() - stream.started, name, data) for name, data in stream.frames(16.5)]
        comments = [f for f in frames if f[1] == "comment"]
        eq(comments[0][2], "open", "it begins with a comment, so the page knows the stream is there")
        expect(comments[0][0] < 1.5, f"which arrives at once: nothing on the way buffers the stream ({comments[0][0]:.2f} s)")
        expect(
            len(comments) >= 2 and 14 <= comments[1][0] <= 16.5,
            f"after 15 s of silence a comment keeps it open: {[round(c[0], 1) for c in comments]}",
        )
    finally:
        stream.close()
    busy = ann().events()
    try:
        ann().do("PATCH", "/me", {"display_name": "Ann Thirteen"}, 204)
        got = busy.read(4, until=lambda name, data: name == "me")
        expect(("me", {}) in got, f"an event is a frame of its own: `event: me` with JSON data: {got}")
    finally:
        busy.close()
    return f"text/event-stream, unbuffered; a comment after {comments[1][0]:.1f} s of silence"


def t13_2() -> str:
    talker, gid = agent(), group()["id"]
    mine, others = ann().events(), bob().events()
    try:
        time.sleep(0.3)
        ann().do("POST", f"/groups/{gid}/messages", {"text": "13.2 the secret word is pineapple"}, 201)
        # Every user hears of every group: the hints of this item's own are the ones to wait for.
        got = mine.read(4, until=lambda name, data: name == "message" and data.get("group_id") == gid)
        seen_by_bob = others.read(4, until=lambda name, data: name == "message" and data.get("group_id") == gid)
        for events in (got, seen_by_bob):
            mine_only = [(name, data) for name, data in events if data.get("group_id") == gid]
            expect(any(name == "message" for name, _ in mine_only), f"a message hint with the group to fetch again: {mine_only}")
        expect(names(got) <= TYPES, f"only the known hint types: {names(got)}")
        blob = json.dumps(got + seen_by_bob)
        expect("pineapple" not in blob and "13.2" not in blob and "ak_" not in blob, "hints carry ids, never content")
        for name, data in got:
            expect(set(data) <= {"id", "group_id", "agent_id", "person_id"}, f"data is refetch hints only: {name} {data}")
        # A private chat: only its user is told.
        talker.ok("send_message", to="user", text="13.2 for Ann alone")
        private = mine.read(4, until=lambda name, data: name == "message" and data.get("agent_id") == talker.id)
        expect(
            any(name == "message" and data.get("agent_id") == talker.id for name, data in private),
            f"the user of a private chat gets its hint: {private}",
        )
        leaked = others.read(2.5)
        expect(
            not any(data.get("agent_id") == talker.id and name == "message" for name, data in leaked),
            f"nobody else does: {leaked}",
        )
    finally:
        mine.close()
        others.close()
    return "a message becomes a `message` hint with ids for every user; a private chat hints only its user"


def t13_3() -> str:
    gid = group()["id"]
    talker = agent()
    stream = ann().events()

    def after(what: str, *needed: str | tuple[str, dict]) -> list:
        """The hints until all that are `needed` came, by type or with their data: the other items' come here too, in any
        order. Then those of a moment more, so that none is left for the next step."""

        def missing(got: list) -> list:
            def came(one: str | tuple[str, dict]) -> bool:
                kind, facts = (one, {}) if isinstance(one, str) else one
                return any(name == kind and facts.items() <= data.items() for name, data in got)

            return [one for one in needed if not came(one)]

        got: list = []
        deadline = time.monotonic() + 20
        while missing(got) and time.monotonic() < deadline:
            got += stream.read(0.5)
        got += stream.read(0.5)
        expect(not missing(got), f"{what}: {missing(got)} did not come: {got}")
        expect(names(got) <= TYPES, f"{what}: only the known hint types: {got}")
        return got

    try:
        time.sleep(0.3)
        newcomer = Agent("claude", tasks=False)
        asked = newcomer.call("join_group", group=gid, user_email=ann().email, agent_name="hinted")
        card = next(c for c in ann().get("/joins")["items"] if asked["approval_code"] in c["codes"])
        got = after("a join request", ("join", {"id": card["id"]}), "todo")
        expect(asked["approval_code"] not in json.dumps(got), "and never its code")
        ann().do("POST", f"/joins/{card['id']}/approve", {"code": asked["approval_code"]}, 204)
        after("an approval", "join", "group", ("agent", {"agent_id": asked["agent_id"]}), "message")
        question = talker.ok("ask_user", text="13.3 a question")["question_id"]
        after("a question", ("question", {"id": question}), "todo")
        ann().do("PATCH", f"/groups/{gid}", {"paused": True}, 204)
        after("a pause", "group", "todo", "chats")
        ann().do("PATCH", f"/groups/{gid}", {"paused": False}, 204)
        after("a resume", "group")
        ann().do("PATCH", "/me", {"display_name": "Ann Thirteen"}, 204)
        after("a change of the account", "me")
        name = "e" * 32
        where = f"WHERE email = '{ann().email}'"
        hub.shift(f"INSERT INTO user_pictures (user_id, image) SELECT id, decode('52494646', 'hex') FROM users {where}")
        hub.shift(f"UPDATE users SET picture = '{name}', picture_from = 'microsoft' {where}")
        ann().do("DELETE", "/me/picture", None, 204)
        after("a picture that is hidden", ("face", {"id": name}), "me")
        talker.ok("resolve_question", question_id=question, withdrawn=True)
        ann().do("POST", f"/groups/{gid}/members/{asked['agent_id']}/kick", None, 204)
        expect(not stream.ended, "and the stream is still open")
    finally:
        stream.close()
    return "join, group, agent, message, question, chats, todo and me hints arrive as things happen"


def t13_4() -> str:
    carl = bob()
    open_ones = [carl.events() for _ in range(5)]
    try:
        eq([s.status for s in open_ones], [200] * 5, "five streams of one user")
        sixth = carl.call("GET", "/events", headers={"Accept": "text/event-stream"})
        eq((sixth.status, sixth.code), (429, "TOO_MANY_STREAMS"), "the sixth is refused as a status, before any stream starts")
        hub.asserted("TOO_MANY_STREAMS")
        expect("json" in sixth.headers["content-type"], "with a JSON error, not a stream that ends")
        eq(ann().events().status, 200, "other users are not held up")
        open_ones.pop().close()
        time.sleep(0.5)
        again = carl.events()
        eq(again.status, 200, "closing one makes room")
        open_ones.append(again)
    finally:
        for stream in open_ones:
            stream.close()
    return "at most 5 open streams per user; the sixth answers 429 TOO_MANY_STREAMS"


def t13_5() -> str:
    first = waiting().events()
    try:
        eq(first.status, 200, "may open the stream")
        second = waiting().call("GET", "/events", headers={"Accept": "text/event-stream"})
        eq((second.status, second.code), (429, "TOO_MANY_STREAMS"), "but only one")
        time.sleep(0.3)
        ann().do("POST", f"/groups/{group()['id']}/messages", {"text": "13.5 not for accounts that wait"}, 201)
        quiet = first.read(2.5)
        eq(quiet, [], "and it hears nothing of what happens on the hub")
        uid = next(u["id"] for u in hub.admin().get("/admin/users?limit=200")["items"] if u["email"] == waiting().email)
        hub.admin().do("POST", f"/admin/users/{uid}/reject", None, 204)
        got = first.read(5, until=lambda name, data: name == "me")
        eq(names(got), {"me"}, "only `me`, when its own account changes")
        first.read(3)
        expect(first.ended, "the stream then ends: the page reconnects with the rights it has now")
    finally:
        first.close()
    return "an account that is not active gets one stream with `me` hints only"


def t13_6() -> str:
    session = hub.sign_in(bob().email, fresh=True)
    stream = session.events()
    try:
        time.sleep(0.3)
        session.do("POST", "/auth/logout", None, 204)
        stream.read(5)
        expect(stream.ended, "signing out ends the session's open stream")
    finally:
        stream.close()
    eq(session.call("GET", "/events").code, "AUTH_REQUIRED", "and a new one needs a session")
    return "sign-out ends the open stream; without a session GET /events answers 401"


STEPS = [
    ("13.1", "GET /events opens a stream and keeps it alive", t13_1),
    ("13.2", "Hints name what to fetch again, never content", t13_2),
    ("13.3", "join, group, agent, question, todo and me hints", t13_3),
    ("13.4", "Five streams per user", t13_4),
    ("13.5", "An account that is not active: one stream, `me` only", t13_5),
    ("13.6", "Sign-out ends the stream", t13_6),
]
