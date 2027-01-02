"""Major item 12 — groups and what the web page lists (architecture section 8), with the group tools of section 7.
Plan: item 12."""

import base64
import json
import re
import struct
import time
import uuid
import zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from lib import hub, mcp
from lib.hub import BASE, eq, expect, held_event, once
from lib.mcp import Agent

ITEM = "12 Groups, lists, search and log"


@once
def ann() -> hub.Web:
    return hub.person("m12-ann", "Ann Twelve")


@once
def bob() -> hub.Web:
    return hub.person("m12-bob", "Bob Twelve")


@once
def group() -> dict:
    return mcp.new_group(ann(), "m12-lists")


@once
def pair() -> tuple[Agent, Agent]:
    gid = group()["id"]
    return mcp.member(ann(), gid, "writer"), mcp.member(bob(), gid, "reader", "codex")


@once
def talk() -> list[dict]:
    """Twelve messages of a user in the group, oldest first, as the web shows them."""
    pair()
    return [ann().do("POST", f"/groups/{group()['id']}/messages", {"text": f"12 talk {n:02d} 測試"}, 201) for n in range(12)]


def t12_1() -> str:
    name = hub.name("m12-new")
    made = ann().do("POST", "/groups", {"name": f"  {name}  "}, 201)
    expect(re.fullmatch(r"g-[2-9a-hjkmnp-z]{12}", made["id"]), f"group id: {made['id']}")
    eq(
        (made["name"], made["paused"], made["paused_at"], made["paused_by"], made["pause_reason"]),
        (name, False, None, None, None),
        "a new group, name tidied",
    )
    eq(
        (
            made["member_count"],
            made["online_count"],
            made["lead"],
            made["lead_offline"],
            made["last_message"],
            made["unread"],
            made["deleted"],
        ),
        (0, 0, None, False, None, 0, False),
        "empty",
    )
    expect(made["id"] not in [g["id"] for g in bob().get("/groups")["items"]], "for its maker alone (item 18)")
    ann().do("PATCH", f"/groups/{made['id']}", {"public": True}, 204)
    expect(made["id"] in [g["id"] for g in bob().get("/groups")["items"]], "every user sees a public one")
    detail = bob().get(f"/groups/{made['id']}")
    eq((detail["name"], detail["members"]), (name, []), "GET /groups/{gid} with its members")
    twin = bob().do("POST", "/groups", {"name": name}, 201)
    expect(twin["id"] != made["id"], "two groups may have the same name: the id tells them apart")
    for wrong, why in (("x" * 41, "long"), ("  ", "empty"), ("「g-234567892345」", "id"), ("bell\x07", "unseen")):
        refusal = ann().refused("POST", "/groups", {"name": wrong}, 422, "INVALID_INPUT")
        eq((refusal.get("field"), refusal.get("why")), ("name", why), f"name {wrong!r}")
    eq(ann().do("POST", "/groups", {"name": 'has "quotes"'}, 201)["name"], 'has "quotes"', "any sign that is seen")
    ann().refused("POST", "/groups", {"name": "x", "paused": True}, 422, "INVALID_INPUT")
    ann().refused("GET", "/groups/g-234567892345", None, 404, "GROUP_NOT_FOUND")
    ann().refused("GET", "/groups/not-an-id", None, 404, "GROUP_NOT_FOUND")
    for owner, created in ((ann(), made), (bob(), twin)):
        owner.do("DELETE", f"/groups/{created['id']}", None, 204)
    return "POST /groups, GET /groups, GET /groups/{gid}; names of at most 40 characters, of any sign that is seen"


def t12_2() -> str:
    place = mcp.new_group(ann(), "m12-rename")
    gid, old = place["id"], place["name"]
    agent = mcp.member(ann(), gid, "renamed-with-it")
    mcp.drain(agent)
    new = hub.name("m12-renamed")
    bob().do("PATCH", f"/groups/{gid}", {"name": new}, 204)
    eq(ann().get(f"/groups/{gid}")["name"], new, "any user renames a group")
    told = agent.ok("check_messages")
    expect(
        len(told.texts) == 1 and old in told.texts[0] and new in told.texts[0] and gid in told.texts[0],
        f"the members are told the old and the new name: {told.texts}",
    )
    agent.ok("send_message", group=new, to="user", text="12.2 by its new name")
    said = next(m for m in ann().get(f"/groups/{gid}/messages")["items"] if m["text"] == "12.2 by its new name")
    eq(said["group"], {"id": gid, "name": new}, "the new name finds it")
    agent.refused("GROUP_NOT_FOUND", "send_message", group=old, to="user", text="12.2 by its old name")
    bob().do("PATCH", f"/groups/{gid}", {"name": new}, 204)
    eq(agent.ok("check_messages", last_seen=told.last_no).texts, [], "the same name again tells nobody")
    row = ann().get(f"/ops?group={gid}&action=group_renamed")["items"][0]
    eq(
        (row["detail"]["old_name"], row["detail"]["name"], row["actor"]["name"]),
        (old, new, "Bob Twelve"),
        "logged with both names",
    )
    ann().refused("PATCH", f"/groups/{gid}", {"name": "x" * 41}, 422, "INVALID_INPUT")
    ann().refused("PATCH", f"/groups/{gid}", {"owner": "me"}, 422, "INVALID_INPUT")
    ann().do("PATCH", f"/groups/{gid}", {"name": old, "paused": True, "lead_agent_id": agent.id}, 204)
    now = ann().get(f"/groups/{gid}")
    eq((now["name"], now["paused"], now["lead"]["id"]), (old, True, agent.id), "several changes in one request")
    ann().do("PATCH", f"/groups/{gid}", {}, 204)
    eq(
        ann().get(f"/groups/{gid}")["lead"]["id"],
        agent.id,
        "an empty change changes nothing: the lead is cleared only by an explicit null",
    )
    return "PATCH /groups/{gid} {name}: told to the members, findable by the new name"


def t12_3() -> str:
    place = mcp.new_group(ann(), "m12-delete")
    gid = place["id"]
    member = mcp.member(ann(), gid, "last-one")
    said = ann().do("POST", f"/groups/{gid}/messages", {"text": "12.3 kept after deletion " + hub.RUN}, 201)
    eq(
        ann().refused("DELETE", f"/groups/{gid}", None, 409, "GROUP_NOT_EMPTY")["message"] != "",
        True,
        "a group with a member cannot be deleted",
    )
    member.ok("leave_group", group=gid)
    asking = Agent("claude", tasks=False).call("join_group", group=gid, user_email=ann().email, agent_name="asking")
    ann().refused("DELETE", f"/groups/{gid}", None, 409, "GROUP_NOT_EMPTY")
    ann().do(
        "POST",
        f"/joins/{next(c['id'] for c in ann().get('/joins')['items'] if asking['approval_code'] in c['codes'])}/reject",
        None,
        204,
    )
    stream = bob().events()
    try:
        ann().do("DELETE", f"/groups/{gid}", None, 204)
        hints = stream.read(5, until=lambda name, data: name == "group" and data.get("group_id") == gid)
        expect(
            any(name == "group" and data.get("group_id") == gid for name, data in hints),
            f"other open pages are told at once: {hints}",
        )
    finally:
        stream.close()
    gone = bob().get(f"/groups/{gid}")
    eq((gone["deleted"], gone["members"], gone["name"]), (True, [], place["name"]), "a deleted group is still served, read-only")
    expect(
        gid not in [g["id"] for g in ann().get("/groups")["items"]]
        and gid not in [g["id"] for g in ann().get("/chats")["groups"]],
        "it is in no list",
    )
    expect(said["id"] in [m["id"] for m in bob().get(f"/groups/{gid}/messages")["items"]], "its messages can still be read")
    bob().do("POST", f"/groups/{gid}/read", {"message_id": said["id"]}, 204)
    expect(said["id"] in [m["id"] for m in bob().get(f"/search?q=12.3+kept+after+deletion+{hub.RUN}")["items"]], "and found")
    expect("group_deleted" in [r["action"] for r in bob().get(f"/ops?group={gid}")["items"]], "its log too")
    for method, path, body in (
        ("POST", f"/groups/{gid}/messages", {"text": "x"}), ("PATCH", f"/groups/{gid}", {"name": "x"}), ("DELETE", f"/groups/{gid}", None),
        ("POST", f"/groups/{gid}/members/{member.id}/kick", None),
    ):  # fmt: skip
        bob().refused(method, path, body, 404, "GROUP_NOT_FOUND")
    Agent("claude", tasks=False).refused("GROUP_NOT_FOUND", "join_group", group=gid, user_email=ann().email, agent_name="late")
    return "DELETE /groups/{gid}: only when empty (409 GROUP_NOT_EMPTY); afterwards read-only with deleted: true"


def t12_4() -> str:
    said, gid = talk(), group()["id"]
    path = f"/groups/{gid}/messages"
    newest = ann().get(f"{path}?limit=5")
    eq([m["text"] for m in newest["items"]], [f"12 talk {n:02d} 測試" for n in (11, 10, 9, 8, 7)], "newest first")
    expect(newest["next"] and newest["later"] is None, "a cursor for older ones; nothing later than the newest page")
    older = ann().get(f"{path}?limit=5&before={newest['next']}")
    eq(
        [m["text"] for m in older["items"]],
        [f"12 talk {n:02d} 測試" for n in (6, 5, 4, 3, 2)],
        "before=<next>: the page of older ones",
    )
    eq(older["later"], None, "a page reached with before continues a list that already holds the newer ones: no later")
    newer = ann().get(f"{path}?limit=3&after={said[4]['id']}")
    eq([m["text"] for m in newer["items"]], [f"12 talk {n:02d} 測試" for n in (7, 6, 5)], "after=<id>: the next newer ones")
    window = ann().get(f"{path}?limit=4&around={said[6]['id']}")
    texts = [m["text"] for m in window["items"]]
    expect(
        "12 talk 06 測試" in texts and len(texts) == 4 and texts == sorted(texts, reverse=True),
        f"around=<id>: a window that holds the message: {texts}",
    )
    expect(window["next"] and window["later"], "with cursors on both sides")
    oldest = ann().get(f"{path}?limit=200")
    eq(oldest["next"], None, "next is null at the oldest")
    elsewhere = mcp.new_group(ann(), "m12-other-list")
    ann().refused("GET", f"/groups/{elsewhere['id']}/messages?around={said[6]['id']}", None, 404, "MESSAGE_NOT_FOUND")
    ann().refused("GET", f"{path}?around={uuid.uuid4()}", None, 404, "MESSAGE_NOT_FOUND")
    for wrong in ("limit=0", "limit=201", "before=not-a-uuid", "around=1"):
        ann().refused("GET", f"{path}?{wrong}", None, 422, "INVALID_INPUT")
    ann().do("DELETE", f"/groups/{elsewhere['id']}", None, 204)
    return "message pages: newest first, before / after / around; 404 MESSAGE_NOT_FOUND for a message of another list"


def t12_5() -> str:
    said, gid = talk(), group()["id"]

    def unread(user: hub.Web) -> int:
        return next(g for g in user.get("/groups")["items"] if g["id"] == gid)["unread"]

    before = unread(bob())
    expect(before >= 12, f"Bob has not read Ann's twelve messages: {before}")
    eq(
        unread(ann()),
        next(g for g in ann().get("/chats")["groups"] if g["id"] == gid)["unread"],
        "GET /chats agrees with GET /groups",
    )
    for path in (
        f"/groups/{gid}/messages",
        f"/groups/{gid}",
        "/chats",
        f"/groups/{gid}/messages?around={said[3]['id']}",
        "/search?q=12+talk",
    ):
        bob().get(path)
    eq(unread(bob()), before, "no GET moves a marker")
    bob().do("POST", f"/groups/{gid}/read", {"message_id": said[8]["id"]}, 204)
    eq(unread(bob()), 3, "POST /groups/{gid}/read: what came after that message is unread")
    bob().do("POST", f"/groups/{gid}/read", {"message_id": said[2]["id"]}, 204)
    expect(unread(bob()) in (3, 9), "an older message")
    bob().do("POST", f"/groups/{gid}/read", {"message_id": said[11]["id"]}, 204)
    eq(unread(bob()), 0, "read up to the newest")
    own = bob().do("POST", f"/groups/{gid}/messages", {"text": "12.5 Bob's own"}, 201)
    eq(unread(bob()), 0, "one's own messages are never unread")
    expect(unread(ann()) >= 1, "but they are for the others")
    elsewhere = mcp.new_group(ann(), "m12-other-read")
    bob().refused("POST", f"/groups/{elsewhere['id']}/read", {"message_id": own["id"]}, 404, "MESSAGE_NOT_FOUND")
    bob().refused("POST", f"/groups/{gid}/read", {"message_id": str(uuid.uuid4())}, 404, "MESSAGE_NOT_FOUND")
    bob().refused("POST", f"/groups/{gid}/read", {"message_id": "newest"}, 422, "INVALID_INPUT")
    ann().do("DELETE", f"/groups/{elsewhere['id']}", None, 204)

    writer, _ = pair()
    writer.ok("send_message", to="user", text="12.5 private one")
    writer.ok("send_message", to="user", text="12.5 private two")
    chat = next(d for d in ann().get("/chats")["directs"] if d["agent"]["id"] == writer.id)
    eq((chat["unread"], chat["last_message"]["text"]), (2, "12.5 private two"), "the private chat counts its own unread")
    page = ann().get(f"/agents/{writer.id}/direct")
    eq(next(d for d in ann().get("/chats")["directs"] if d["agent"]["id"] == writer.id)["unread"], 2, "reading it moves nothing")
    ann().do("POST", f"/agents/{writer.id}/direct/read", {"message_id": page["items"][0]["id"]}, 204)
    eq(
        next(d for d in ann().get("/chats")["directs"] if d["agent"]["id"] == writer.id)["unread"],
        0,
        "POST /agents/{aid}/direct/read does",
    )
    ann().refused("POST", f"/agents/{writer.id}/direct/read", {"message_id": said[0]["id"]}, 404, "MESSAGE_NOT_FOUND")
    return "unread markers move only by POST .../read, per user, for groups and private chats"


def t12_6() -> str:
    talk()
    gid = group()["id"]
    chats = ann().get("/chats")
    eq(set(chats), {"todo_count", "groups", "directs", "people"}, "GET /chats")
    mine = next(g for g in chats["groups"] if g["id"] == gid)
    expect(
        mine["last_message"]["text"] and mine["last_message"]["group"]["id"] == gid and mine["member_count"] == 2,
        f"a group with its last message and counts: {mine['last_message']['text']}",
    )
    todo = ann().get("/todo")
    eq(set(todo), {"joins", "invites", "questions", "offline_agents", "others_offline_count", "lead_offline_groups", "leaderless_groups",
                   "paused_groups", "unattended_groups", "cut_off", "launchers", "users", "warnings"}, "GET /todo")  # fmt: skip
    eq((todo["users"], todo["warnings"]), (None, None), "`users` and `warnings` are null for callers who are not administrators")
    writer, _ = pair()
    asked = Agent("claude", tasks=False).call("join_group", group=gid, user_email=ann().email, agent_name="counted")
    question = writer.ok("ask_user", text="12.6 counted in the to-do?")["question_id"]

    def counted() -> tuple[dict, int]:
        """The to-do and the count of /chats at one moment. Other items pause groups and lose leads all the time, and
        every user's to-do shows that: the three requests are repeated until they agree. A count that is wrong by
        rule never agrees; item 95 compares them once more when nothing else runs."""
        seen = []
        for _ in range(25):
            first = ann().get("/todo")
            count = ann().get("/chats")["todo_count"]
            second = ann().get("/todo")
            sizes = [sum(len(v) for v in todo.values() if isinstance(v, list)) for todo in (first, second)]
            if sizes[0] == sizes[1] == count:
                return second, count
            seen.append((sizes[0], count, sizes[1]))
        raise AssertionError(f"todo_count never equalled the entries of the to-do's lists (lists, count, lists): {seen[-5:]}")

    after, _ = counted()
    expect(
        any(asked["approval_code"] in c["codes"] for c in after["joins"]) and question in [q["id"] for q in after["questions"]],
        "with the new card and question",
    )
    ann().do("POST", f"/joins/{next(c['id'] for c in after['joins'] if asked['approval_code'] in c['codes'])}/reject", None, 204)
    writer.ok("resolve_question", question_id=question, withdrawn=True)
    settled, _ = counted()
    expect(
        not any(asked["approval_code"] in c["codes"] for c in settled["joins"])
        and question not in [q["id"] for q in settled["questions"]],
        "and both leave it when they are settled",
    )
    return "GET /chats (groups, private chats, todo_count) and GET /todo agree"


def t12_7() -> str:
    writer, reader = pair()
    gid = group()["id"]
    seen = ann().get(f"/agents/{writer.id}")
    eq((seen["name"], seen["brand"], seen["kind"], seen["owner"]["email"], seen["groups"], seen["ended"]),
       ("writer", "claude-code", "session", ann().email, [{"id": gid, "name": group()["name"], "called": "writer"}], False), "GET /agents/{aid}")  # fmt: skip
    eq(seen["client_version"], "2.1.358", "with the client's version")
    eq((mcp.runs_at(ann(), writer)[3], mcp.runs_at(bob(), writer)[3]), (writer.ip, None), "and its address, for its own user (3.23)")
    eq(ann().get(f"/agents/{reader.id}")["client_version"], "0.180.0", "taken from the User-Agent")
    ann().refused("GET", "/agents/a-23456789", None, 404, "AGENT_NOT_FOUND")
    ann().refused("GET", "/agents/writer", None, 404, "AGENT_NOT_FOUND")
    found = [a["id"] for a in ann().get("/agents?q=WRIT")["items"]]
    expect(writer.id in found and reader.id not in found, "q looks in the name, whatever the case")
    session = [a["id"] for a in ann().get("/agents?kind=session")["items"]]
    expect(writer.id in session and reader.id in session, "kind=session")
    expect(all(a["kind"] == "standing" for a in ann().get("/agents?kind=standing")["items"]), "kind=standing")
    gone = mcp.member(ann(), gid, "went-away")
    gone.ok("leave_group", group=gid)
    expect(gone.id not in [a["id"] for a in ann().get("/agents")["items"]], "an agent that is in no group any more is not listed")
    ended = next(a for a in ann().get("/agents?ended=true")["items"] if a["id"] == gone.id)
    eq((ended["ended"], ended["groups"]), (True, []), "unless ended=true asks for them")
    eq(ann().get(f"/agents/{gone.id}")["ended"], True, "GET /agents/{aid} still shows it")
    ann().refused("GET", "/agents?kind=robot", None, 422, "INVALID_INPUT")
    eq(ann().get("/agents")["next"], None, "one complete page")
    return "GET /agents with q, kind, presence and ended; GET /agents/{aid}"


def t12_8() -> str:
    writer, reader = pair()
    gid = group()["id"]
    writer.ok("send_message", group=gid, to=reader.id, text="12.8 writer to reader")
    reader.ok("send_message", group=gid, to=writer.id, text="12.8 reader to writer")
    reader.ok("send_message", group=gid, to="all", text="12.8 reader to all")
    ann().do("POST", f"/agents/{writer.id}/direct", {"text": "12.8 Ann to writer, privately"}, 201)
    for user, private in ((ann(), True), (bob(), False)):
        texts = [m["text"] for m in user.get(f"/agents/{writer.id}/messages?limit=100")["items"]]
        for wanted in ("12.8 writer to reader", "12.8 reader to writer"):
            expect(wanted in texts, f"all its communication in groups, sent and received: {wanted}")
        eq("12.8 Ann to writer, privately" in texts, private, "its private chat only for its own user")
    page = ann().get(f"/agents/{writer.id}/messages?limit=2")
    expect(len(page["items"]) == 2 and page["next"], "in pages")
    eq(len(ann().get(f"/agents/{writer.id}/messages?limit=2&before={page['next']}")["items"]), 2, "with before")
    hit = next(m for m in ann().get(f"/agents/{writer.id}/messages?limit=100")["items"] if m["text"] == "12.8 writer to reader")
    eq(
        [m["id"] for m in ann().get(f"/agents/{writer.id}/messages?limit=1&around={hit['id']}")["items"]],
        [hit["id"]],
        "and around",
    )
    ann().refused("GET", "/agents/a-23456789/messages", None, 404, "AGENT_NOT_FOUND")
    return "GET /agents/{aid}/messages: everything it sent or was sent in groups; its private chat only for its user"


def t12_9() -> str:
    said, gid = talk(), group()["id"]
    writer, reader = pair()
    token = "needle" + hub.RUN
    reader.ok("send_message", group=gid, to="all", text=f"12.9 {token} from an agent " + "long " * 300)
    ann().do("POST", f"/groups/{gid}/messages", {"text": f"12.9 {token.upper()} from Ann 找得到{hub.RUN}"}, 201)
    hits = ann().get(f"/search?q={token}")
    eq([m["sender"]["type"] for m in hits["items"]], ["user", "agent"], "q finds it whatever the case, newest first")
    expect(len(hits["items"][1]["text"]) > 1500, "a hit carries the whole text")
    eq(len(ann().get(f"/search?q=找得到{hub.RUN}")["items"]), 1, "Chinese text is found")
    elsewhere = mcp.new_group(ann(), "m12-search")
    ann().do("POST", f"/groups/{elsewhere['id']}/messages", {"text": f"12.9 {token} elsewhere"}, 201)
    eq(len(ann().get(f"/search?q={token}")["items"]), 3, "all groups")
    with_agent = ann().get(f"/search?q={token}&agent={reader.id}")["items"]
    eq(
        [(m["sender"]["type"], m["group"]["id"]) for m in with_agent],
        [("user", gid), ("agent", gid)],
        "agent= narrows to what that agent sent or received",
    )
    eq(
        [m["sender"]["id"] for m in ann().get(f"/search?q={token}&agent={writer.id}")["items"] if m["sender"]["type"] == "agent"],
        [reader.id],
        "for the other member: the broadcast it received",
    )
    eq(
        [m["group"]["id"] for m in ann().get(f"/search?q={token}&group={elsewhere['id']}")["items"]],
        [elsewhere["id"]],
        "group= narrows to one group",
    )
    question = writer.ok("ask_user", text=f"12.9 {token} as a question", group=gid)["question_id"]
    eq([m["kind"] for m in ann().get(f"/search?q={token}&kind=question")["items"]], ["question"], "kind= narrows to one kind")
    writer.ok("resolve_question", question_id=question, withdrawn=True)
    # A form's two messages are found by any of their words: here one of its third question, and one that was answered.
    form = [{"question": "One?"}, {"question": "Two?"}, {"question": f"Which third{hub.RUN}?", "options": ["Red", "Blue"]}]
    asked = writer.ok("ask_user", text="12.9 a form", group=gid, questions=form)["question_id"]
    answers = [{"picked": [], "own_words": words} for words in ("yes", f"said{hub.RUN}")] + [{"picked": ["Blue"], "own_words": None}]
    ann().do("POST", f"/questions/{asked}/answer", {"answers": answers}, 204)
    for word, kinds in ((f"third{hub.RUN}", ["answer", "question"]), (f"said{hub.RUN}", ["answer"])):
        hits = ann().get(f"/search?q={word}")["items"]
        eq([(m["kind"], m["question"]["id"]) for m in hits], [(kind, asked) for kind in kinds], f"a form is found by {word}")
    # A choice that is the hub's own is found by what the page shows, in either language; an answer from the terminal, which
    # no message carries, by the question.
    plans = [{"question": "Good?", "template": "agree_disagree"}, {"question": "Port?"}]
    on_web, in_cli = (writer.ok("ask_user", text=f"12.9 plan {n}", group=gid, questions=plans)["question_id"] for n in (1, 2))
    ann().do("POST", f"/questions/{on_web}/answer", {"answers": [{"picked": ["disagree"], "own_words": None}, {"picked": [], "own_words": "80"}]}, 204)
    port = f"8443{hub.RUN}"
    eq(ann().get(f"/search?q={port}")["items"], [], "not said yet")
    writer.ok("resolve_question", question_id=in_cli, answers=["A", f"{port} behind the proxy"])
    eq([(m["kind"], m["question"]["id"]) for m in ann().get(f"/search?q={port}")["items"]], [("question", in_cli)], "the reported words find the question")
    for word, wanted in (("同意", {on_web, in_cli}), ("agree", {on_web, in_cli}), ("不同意", {on_web}), ("own_words", set())):
        hits = {m["question"]["id"] for m in ann().get(f"/search?q={word}&group={gid}&limit=100")["items"] if m["question"]}
        eq(hits & {on_web, in_cli}, wanted, f"{word} finds the answers that show it")
    first, last = said[3]["created_at"], said[6]["created_at"]
    between = ann().get(f"/search?q=12+talk&group={gid}&from={first.replace('+', '%2B')}&to={last.replace('+', '%2B')}")
    eq([m["text"] for m in between["items"]], [f"12 talk {n:02d} 測試" for n in (5, 4, 3)], "from is included, to is not")
    page = ann().get(f"/search?q=12+talk&group={gid}&limit=5")
    expect(len(page["items"]) == 5 and page["next"], "pages")
    more = ann().get(f"/search?q=12+talk&group={gid}&limit=5&before={page['next']}")
    expect(not {m["id"] for m in page["items"]} & {m["id"] for m in more["items"]}, "with before")
    eq(ann().get(f"/search?q=nothing-like-this-{hub.RUN}")["items"], [], "nothing found: an empty list")
    ann().refused("GET", "/search?q=x&group=g-234567892345", None, 404, "GROUP_NOT_FOUND")
    ann().refused("GET", "/search?q=x&agent=a-23456789", None, 404, "AGENT_NOT_FOUND")
    ann().refused("GET", "/search?q=x&kind=secret", None, 422, "INVALID_INPUT")
    ann().refused("GET", "/search?q=x&from=yesterday", None, 422, "INVALID_INPUT")
    ann().do("DELETE", f"/groups/{elsewhere['id']}", None, 204)
    return "GET /search: q, group, agent, kind, from (included) and to (not), newest first, whole texts"


def t12_10() -> str:
    writer, reader = pair()
    gid = group()["id"]
    rows = ann().get(f"/ops?group={gid}&limit=100")["items"]
    expect(
        all(set(r) == {"id", "created_at", "actor", "action", "group", "agent", "user", "detail"} for r in rows),
        "rows of the operation log",
    )
    stamps = [r["created_at"] for r in rows]
    eq(stamps, sorted(stamps, reverse=True), "newest first")
    expect(all(r["group"]["id"] == gid for r in rows), "group= narrows to one group")
    actions = {r["action"] for r in rows}
    expect({"group_created", "join_requested", "join_approved"} <= actions, f"what happened in the group: {sorted(actions)}")
    approved = ann().get(f"/ops?agent={writer.id}&action=join_approved")["items"]
    eq(
        [(r["action"], r["agent"]["id"], r["actor"]["type"], r["actor"]["name"]) for r in approved],
        [("join_approved", writer.id, "user", "Ann Twelve")],
        "agent= and action= together",
    )
    by_user = bob().get(f"/ops?user={bob().id}&action=signed_in")["items"]
    expect(by_user and all(r["user"]["email"] == bob().email for r in by_user), "user= narrows to one account")
    eq(by_user[0]["detail"], {"method": "dev"}, "detail holds facts from a fixed list")
    blob = json.dumps(ann().get("/ops?limit=200"))
    expect(
        "ak_" not in blob and not re.search(r'"code"|approval_code|session_id', blob), "the log holds no key, code or session id"
    )
    expect("12 talk" not in blob, "and no message text")
    hub.no_connect_code(blob, "the log, though every join in it came with one")
    page = ann().get("/ops?limit=3")
    expect(len(page["items"]) == 3 and page["next"], "pages")
    expect(
        not {r["id"] for r in page["items"]} & {r["id"] for r in ann().get(f"/ops?limit=3&before={page['next']}")["items"]},
        "with before",
    )
    ann().refused("GET", "/ops?action=everything", None, 422, "INVALID_INPUT")
    ann().refused("GET", "/ops?group=g-234567892345", None, 404, "GROUP_NOT_FOUND")
    ann().refused("GET", "/ops?agent=a-23456789", None, 404, "AGENT_NOT_FOUND")
    ann().refused("GET", "/ops?user=me", None, 422, "INVALID_INPUT")
    return f"GET /ops: group, agent, user and action filters; {len(actions)} kinds of rows in one group; no secrets"


# `CONNECT_STEPS` of frontend/src/api/types.ts: the page has a sentence for each kind, and shows the code of any other.
STEP_KINDS = {
    "claude-code": ["terminal"],
    "codex": ["terminal"],
    "antigravity": ["terminal", "antigravity_wake"],
    "gemini": ["terminal"],
    "opencode": ["terminal", "opencode_global"],
    "cursor": ["cursor_file", "grok_terminal"],
    "copilot": ["terminal"],
    "hermes": ["hermes_add"],
    "other": ["other_url"],
}
# Hermes run without a session, for administrators.
STANDING_KINDS = ["hermes_key", "hermes_config", "hermes_script", "hermes_cron", "hermes_tools", "hermes_start"]
_CJK = re.compile(r"[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]")


def t12_11() -> str:
    """Facts only: the page composes the join sentence and the universal prompt from them, in its own language."""
    seen = ann().get("/connect")
    url = f"{BASE}/mcp"
    eq(sorted(seen), ["email", "items", "mcp_url", "server", "setup_commands"], "GET /connect: facts, and no sentence for a person")
    eq(
        (seen["mcp_url"], seen["server"], seen["email"]),
        (url, "anser", ann().email),
        "the MCP URL, the name the commands register it under, the address the caller's agents must name",
    )
    by = {item["brand"]: item for item in seen["items"]}
    eq(list(by), list(STEP_KINDS), "the CLIs, in the page's order")
    for brand, item in by.items():
        eq(sorted(item), ["add_command", "brand", "name", "reload_command", "standing_steps", "steps"], f"what {brand} carries")
        eq([step["kind"] for step in item["steps"]], STEP_KINDS[brand], f"the steps of {brand}, by kind")
        eq([step["kind"] for step in item["standing_steps"]], STANDING_KINDS if brand == "hermes" else [], f"{brand} without a session")
        for step in item["steps"] + item["standing_steps"]:
            eq(sorted(step), ["kind", "path", "text"], f"a step of {brand}: no title, the page has its own sentence")
            expect(step["text"], f"with what is copied: {step}")
        # The one command of a CLI is the text of its `terminal` step: prompt and page show the same line.
        eq([s["text"] for s in item["steps"] if s["kind"] == "terminal"], [item["add_command"]] if item["add_command"] else [], f"add_command of {brand}")
    eq(
        {brand: item["name"] for brand, item in by.items()},
        {"claude-code": "Claude Code", "codex": "Codex", "antigravity": "Antigravity", "gemini": "Gemini CLI", "opencode": "OpenCode",
         "cursor": "Cursor / Grok Build", "copilot": "GitHub Copilot CLI", "hermes": "Hermes", "other": None},
        "product names as they are; none for another CLI, which the page words",
    )  # fmt: skip
    eq(by["claude-code"]["add_command"], f"claude mcp add --transport http --scope user anser {url}", "Claude Code: URL only")
    eq(by["codex"]["add_command"], f"codex mcp add anser --url {url}", "Codex")
    eq(
        {brand: item["reload_command"] for brand, item in by.items() if item["reload_command"]},
        {"claude-code": "/reload-plugins"},
        "only Claude Code loads a new server in a running session",
    )
    wake = by["antigravity"]["steps"][1]
    eq(wake["path"], "~/.gemini/config/mcp_config.json", "the file Antigravity's entry goes into")
    eq(
        json.loads(wake["text"])["mcpServers"]["anser"],
        {"serverUrl": f"{url}?wait=840", "timeoutSeconds": 900, "tools": {"wait_for_messages": {"background": "always"}}},
        "Antigravity's entry that lets an idle agent be woken",
    )
    eq(by["other"]["steps"][0]["text"], url, "another CLI gets the URL")
    # The lines of the universal prompt: per CLI its name and the one command that adds the hub.
    lines = seen["setup_commands"]
    eq(
        [line["name"] for line in lines],
        ["Claude Code", "Codex", "Antigravity", "Gemini CLI", "OpenCode", "Grok Build", "GitHub Copilot CLI"],
        "setup_commands: the seven CLIs that are added with one command, in this order",
    )
    commands = {item["name"]: item["add_command"] for item in by.values() if item["add_command"]}
    commands["Grok Build"] = by["cursor"]["steps"][1]["text"]
    for line in lines:
        eq(sorted(line), ["command", "name"], "a line")
        eq(line["command"], commands[line["name"]], f"the command of {line['name']} is the one its own steps show")
        expect(line["command"].count(url) == 1 and "anser" in line["command"], f"it names the hub once: {line['command']}")
    blob = json.dumps(seen, ensure_ascii=False)
    expect(not _CJK.search(blob), "nothing in it is worded for a page: what a shell, a CLI or Hermes reads is English")
    # The wake script looks for a key by its pattern, `ak_[`: that is none.
    expect("{group}" not in blob and not re.search(r"ak_\w", blob), "no stand-in to fill, no key")
    expect("cc_" not in blob and "connect_code" not in blob, "no connect code: it has a route of its own")
    eq(bob().get("/connect")["email"], bob().email, "each caller gets their own address")
    return f"GET /connect: URL, server, the caller's address, {len(by)} CLIs with steps by kind, {len(lines)} setup_commands; no sentence, no key, no connect code"


def t12_15() -> str:
    """Every type of system message but one, as the web API gives it to a page: `event` with the facts its sentence names."""
    boss = hub.admin()
    place = mcp.new_group(ann(), "m12-events")
    gid, first_name = place["id"], place["name"]

    def lines(path: str | None = None) -> list[dict]:
        """System messages, newest first: of the group, or of a private chat."""
        found = ann().get(path or f"/groups/{gid}/messages?limit=100")["items"]
        for message in found:
            eq(message["event"] is not None, message["kind"] == "system", f"`event` is set for system messages and only there: {message['kind']}")
        return [m for m in found if m["kind"] == "system"]

    def line(kind: str, reason: str | None = None, path: str | None = None) -> dict:
        found = [m for m in lines(path) if (m["event"]["type"], m["event"]["reason"]) == (kind, reason)]
        expect(found, f"a system message `{kind}` ({reason}) in {path or gid}: {[(m['event']['type'], m['event']['reason']) for m in lines(path)]}")
        return found[0]

    worker = mcp.member(ann(), gid, "ev-worker")
    held_event(line("joined"), "joined", agent="ev-worker", group=first_name, by="Ann Twelve", lead=None)
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": worker.id}, 204)
    held_event(line("lead_set"), "lead_set", lead="ev-worker", by="Ann Twelve")
    bob().do("PATCH", f"/groups/{gid}", {"lead_agent_id": None}, 204)
    held_event(line("lead_cleared"), "lead_cleared", by="Bob Twelve", lead="ev-worker")
    renamed = hub.name("m12-events-2")
    ann().do("PATCH", f"/groups/{gid}", {"name": renamed}, 204)
    held_event(line("group_renamed"), "group_renamed", by="Ann Twelve", old_name=first_name, group=renamed)
    bob().do("PATCH", f"/groups/{gid}", {"paused": True}, 204)
    held_event(line("paused", "user"), "paused", "user", by="Bob Twelve", limit=None)
    ann().do("PATCH", f"/groups/{gid}", {"paused": False}, 204)
    held_event(line("resumed"), "resumed", by="Ann Twelve")

    ann().do("PATCH", f"/agents/{worker.id}", {"alias": "ev-alias"}, 204)
    held_event(line("aliased", "set"), "aliased", "set", agent="ev-alias", old_name="ev-worker", by="Ann Twelve", group=renamed)
    ann().do("PATCH", f"/agents/{worker.id}", {"alias": None}, 204)
    held_event(line("aliased", "removed"), "aliased", "removed", agent="ev-worker", old_name="ev-alias", by="Ann Twelve")

    # A public agent comes with the name a session agent has there: `added`, and `renamed` for the one that had it.
    twin = hub.name("ev-twin")
    session_twin = mcp.member(ann(), gid, twin, "codex")
    public = boss.do("POST", "/admin/standing-agents", {"name": twin, "brand": "hermes", "public": True}, 201)
    bob().do("POST", f"/groups/{gid}/members", {"agent_id": public["id"]}, 204)
    held_event(line("added"), "added", agent=twin, by="Bob Twelve", group=renamed, lead=None)
    held_event(line("renamed"), "renamed", old_name=twin, agent=f"{twin}-2", group=renamed)
    ann().do("DELETE", f"/groups/{gid}/members/{public['id']}", None, 204)
    held_event(line("removed", "taken_out"), "removed", "taken_out", agent=twin, by="Ann Twelve", group=renamed)
    bob().do("POST", f"/groups/{gid}/members", {"agent_id": public["id"]}, 204)
    boss.do("PATCH", f"/admin/standing-agents/{public['id']}", {"disabled": True}, 204)
    held_event(line("removed", "disabled"), "removed", "disabled", agent=twin, group=renamed)

    # A lead that leaves, a lead that is kicked; an agent that leaves, is kicked, is removed.
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": session_twin.id}, 204)
    session_twin.ok("leave_group", group=gid)
    held_event(line("left"), "left", agent=f"{twin}-2", group=renamed)
    held_event(line("lead_lost", "left"), "lead_lost", "left", lead=f"{twin}-2", by=None)
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": worker.id}, 204)
    ann().do("POST", f"/groups/{gid}/members/{worker.id}/kick", None, 204)
    held_event(line("kicked", "kicked"), "kicked", "kicked", agent="ev-worker", by="Ann Twelve", group=renamed)
    held_event(line("lead_lost", "kicked"), "lead_lost", "kicked", lead="ev-worker")
    doomed = mcp.member(ann(), gid, "ev-doomed")
    ann().do("POST", f"/agents/{doomed.id}/remove", None, 204)
    held_event(line("kicked", "removed"), "kicked", "removed", agent="ev-doomed", by="Ann Twelve", group=renamed)

    # What a request ends with is told in the agent's private chat with its user.
    def asks(name: str) -> tuple[Agent, dict, dict]:
        agent = Agent("claude", tasks=False)
        asked = agent.call("join_group", group=gid, user_email=ann().email, agent_name=name)
        agent.id, agent.key = asked["agent_id"], asked["agent_key"]
        card = next(c for c in ann().get("/joins")["items"] if asked["approval_code"] in c["codes"])
        return agent, asked, card

    turned_down, _, card = asks("ev-turned-down")
    ann().do("POST", f"/joins/{card['id']}/reject", None, 204)
    held_event(line("join_rejected", None, f"/agents/{turned_down.id}/direct"), "join_rejected", group=renamed, agent="ev-turned-down")
    mistaken, asked, card = asks("ev-mistaken")
    ann().refused("POST", f"/joins/{card['id']}/approve", {"code": next(c for c in card["codes"] if c != asked["approval_code"])}, 409, "WRONG_CODE")
    held_event(line("join_rejected", "wrong_code", f"/agents/{mistaken.id}/direct"), "join_rejected", "wrong_code", group=renamed)
    late, _, card = asks("ev-late")
    hub.shift(f"UPDATE memberships SET expires_at = now() - interval '1 second' WHERE id = '{card['id']}'")
    # A lost key: the same Codex session asks to be recognised again, and its user taps.
    known = mcp.member(ann(), gid, "ev-forgetful", "codex")
    lost = Agent("codex", session=known.session, ip=known.ip)
    again = mcp.recognise(lost, ann())
    mcp.approve(ann(), again["approval_code"])
    held_event(line("recognised", None, f"/agents/{known.id}/direct"), "recognised")
    # A question nobody answers for seven days.
    lost.key = again["agent_key"]
    question = lost.ok("ask_user", text="12.15 does anybody answer?")["question_id"]
    hub.shift(f"UPDATE questions SET created_at = now() - interval '7 days 1 minute' WHERE public_id = '{question}'")
    expired = hub.wait_for(
        lambda: [m for m in lines(f"/agents/{known.id}/direct") if m["event"]["type"] == "question_expired"],
        "the sweeper closes the question and says so",
        15,
    )[0]
    held_event(expired, "question_expired", days=7)
    gone = hub.wait_for(
        lambda: [m for m in lines(f"/agents/{late.id}/direct") if m["event"]["type"] == "join_expired"],
        "the sweeper tells the agent whose request ran out",
        15,
    )[0]
    held_event(gone, "join_expired", group=renamed, agent="ev-late")

    kinds = {m["event"]["type"] for m in lines()} | {"join_rejected", "join_expired", "recognised", "question_expired"}
    eq(len(kinds), 18, f"all types of system messages but `question_closed` (3.14, where an account is disabled) and what only private groups have (item 18): {sorted(kinds)}")
    ann().do("POST", f"/groups/{gid}/members/{known.id}/kick", None, 204)
    return "18 event types (23 type-and-reason cases) carry every field and the facts their sentences name; names, never sentences"


def t12_12() -> str:
    writer, reader = pair()
    gid = group()["id"]
    # Called so that it stands first: a long list is cut at its end.
    elsewhere = mcp.new_group(bob(), "m12-not-mine", called=hub.name("0-m12-not-mine"))
    inside = mcp.member(bob(), elsewhere["id"], "inside")
    listed = {g["id"]: g for g in writer.ok("list_groups")["groups"]}
    eq(
        (listed[gid]["you"], listed[gid]["members"], listed[gid]["name"]),
        ("active", 2, group()["name"]),
        "list_groups: its own group with its status",
    )
    expect(
        elsewhere["id"] in listed and "you" not in listed[elsewhere["id"]], "and the public ones"
    )
    expect({"id", "name", "members", "online", "lead"} <= set(listed[gid]), "with members, online count and lead")
    mine = writer.ok("group_info", group=gid)
    eq({m["name"]: (m["owner_name"], m["brand"], m.get("is_you", False)) for m in mine["members"]},
       {"writer": ("Ann Twelve", "claude-code", True), "reader": ("Bob Twelve", "codex", False)}, "group_info: the members, whose agent each is")  # fmt: skip
    expect("@" not in json.dumps(mine.body), "no e-mail address anywhere")
    eq(mine["announcement"], None, "and no announcement")
    bob().do("PUT", f"/groups/{elsewhere['id']}/announcement", {"text": "12.12 rules", "replaces": None}, 204)
    said = inside.ok("group_info", group=elsewhere["id"])["announcement"]
    eq((said["text"], said["from"]["email"]), ("12.12 rules", bob().email), "a member reads it, with the address of the user who wrote it")
    other = writer.ok("group_info", group=elsewhere["id"])
    expect("members" not in other and "announcement" not in other and other["group"]["members"] == 1, "of a group it is not in: counts, but neither members nor announcement")
    expect("for members of this group only" in other["note"], "and it says why")
    writer.refused("GROUP_NOT_FOUND", "group_info", group="g-234567892345")

    loner = mcp.member(ann(), gid, "loner")
    loner.ok("leave_group", group=gid)
    alone = loner.ok("list_groups")
    expect(elsewhere["id"] in [g["id"] for g in alone["groups"]], "an agent that is in no group now: the public ones, as its user sees them")
    expect(not any("you" in g for g in alone["groups"]) and "note" not in alone.body, "none of them its own")
    loner.refused("NOT_A_MEMBER", "group_info", group=gid)
    loner.refused("NOT_A_MEMBER", "create_group", group_name="x")
    loner.refused("FORBIDDEN", "delete_group", group=elsewhere["id"])  # it sees that one: only its owner's agents may
    eq(
        loner.ok("send_message", to="user", text="12.12 still reachable")["sent"],
        True,
        "but it still answers its user in the private chat",
    )
    bob().do("POST", f"/groups/{elsewhere['id']}/members/{inside.id}/kick", None, 204)
    bob().do("DELETE", f"/groups/{elsewhere['id']}", None, 204)
    return "list_groups and group_info: its own and the public ones, members only to members, no addresses"


def t12_13() -> str:
    writer, reader = pair()
    name = hub.name("m12-by-agent")
    made = writer.ok("create_group", group_name=name)
    eq((made["created"], made["group"]["name"]), (True, name), "create_group by a member")
    gid = made["group"]["id"]
    expect("not in it" in made["next"], "the result says that the agent is not in it")
    eq(
        (ann().get(f"/groups/{gid}")["member_count"], writer.ok("whoami")["groups"][0]["id"]),
        (0, group()["id"]),
        "an empty group; the agent's own groups unchanged",
    )
    eq(ann().get(f"/ops?group={gid}&action=group_created")["items"][0]["actor"]["id"], writer.id, "logged as the agent's doing")
    writer.refused("INVALID_INPUT", "create_group", group_name="bell\x07")
    writer.refused("INVALID_INPUT", "create_group", group_name="x" * 41)
    eq([ann().get(f"/groups/{gid}")[key] for key in ("public", "owner")], [False, ann().get(f"/groups/{group()['id']}")["owner"]], "private, and its user's")
    asking = Agent("claude", tasks=False).call("join_group", group=gid, user_email=ann().email, agent_name="asking")
    # It is not in it, so it learns nothing of it but that it cannot delete it.
    writer.refused("GROUP_NOT_FOUND", "delete_group", group=gid)
    ann().do(
        "POST",
        f"/joins/{next(c['id'] for c in ann().get('/joins')['items'] if asking['approval_code'] in c['codes'])}/reject",
        None,
        204,
    )
    writer.refused("GROUP_NOT_EMPTY", "delete_group", group=group()["id"])
    reader.refused("GROUP_NOT_FOUND", "delete_group", group=gid)
    reader.refused("FORBIDDEN", "delete_group", group=group()["id"])
    deleted = writer.ok("delete_group", group=name)
    eq(deleted["deleted"], {"id": gid, "name": name}, "delete_group of an empty group, by name")
    eq(ann().get(f"/groups/{gid}")["deleted"], True, "deleted")
    writer.refused("GROUP_NOT_FOUND", "delete_group", group=gid)
    writer.refused("GROUP_NOT_FOUND", "delete_group", group="g-234567892345")
    return "create_group and delete_group by an agent that is in some group; delete only by an agent of its owner, only when empty"


def t12_14() -> str:
    place = mcp.new_group(ann(), "m12-builder")
    builder = mcp.member(ann(), place["id"], "builder")
    made = [builder.ok("create_group", group_name=hub.name(f"m12-b{n}"))["group"]["id"] for n in range(10)]
    refused = builder.refused("RATE_LIMITED", "create_group", group_name=hub.name("m12-b10"))
    expect(0 < refused["retry_after"] <= 3600, "ten groups per agent and hour")
    for gid in made:
        builder.ok("delete_group", group=gid)
    return "an agent creates at most 10 groups an hour"


def t12_16() -> str:
    """A system message is found by the names in its event, which a page shows in either language, and never by the
    English sentence that is stored for agents."""
    place = mcp.new_group(ann(), "m12-found")
    gid, first_name = place["id"], place["name"]
    lead_name, other_name = hub.name("found-lead"), hub.name("found-other")
    lead = mcp.member(ann(), gid, lead_name)
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": lead.id}, 204)
    # It joins a group that has a lead: the agents' sentence names that lead, the page's does not.
    mcp.member(bob(), gid, other_name, "codex")
    renamed = hub.name("m12-found-2")
    bob().do("PATCH", f"/groups/{gid}", {"name": renamed}, 204)

    def found(q: str, **more: str) -> list[tuple[str, str | None]]:
        query = "&".join(f"{key}={value}" for key, value in {"q": q, "group": gid, **more}.items())
        return [(m["kind"], m["event"] and m["event"]["type"]) for m in ann().get(f"/search?{query}")["items"]]

    stored = ann().get(f"/search?group={gid}&kind=system")["items"]
    eq([m["event"]["type"] for m in stored], ["group_renamed", "joined", "lead_set", "joined", "group_made_public"], "the group's system messages, newest first")
    for message in stored:
        expect("Names are labels" in message["text"] and gid in message["text"], f"the stored sentence is the agents': {message['text']}")
    for word in ("labels", "instructions", "read_history", "appointed", "renamed", gid):
        eq(found(word), [], f"a word of the stored sentence only is not found: {word}")
    eq(found(other_name), [("system", "joined")], "an agent's name finds the line about it")
    eq(found(lead_name), [("system", "lead_set"), ("system", "joined")], "a lead is found where it is the news, not where another agent joined under it")
    eq(found(renamed), [("system", "group_renamed")], "the group's new name")
    eq(found(first_name.upper()), [("system", "group_renamed"), ("system", "joined"), ("system", "joined")], "its old name, whatever the case: the name it had when they joined")
    eq(found("Bob Twelve"), [("system", "group_renamed"), ("system", "joined")], "who did it")
    ann().do("POST", f"/groups/{gid}/messages", {"text": f"12.16 labels and {lead_name}"}, 201)
    eq(found("labels"), [("message", None)], "what somebody wrote is found by its words as before")
    eq(found(lead_name, kind="system"), [("system", "lead_set"), ("system", "joined")], "kind=system narrows as before")
    return "GET /search: a system message is found by the names in its event, not by its stored English sentence"


def t12_20() -> str:
    """What the help page cannot know by itself (architecture, section 16)."""
    seen = ann().get("/help")
    eq(sorted(seen), ["file_max_mb", "file_ttl_hours", "files_per_message", "film_en", "film_zh"], "GET /help: facts, no sentence and nobody's name")
    eq(seen["film_zh"], "apitest-zh0", "the video's id alone, although the setting is a link with a parameter")
    eq(seen["film_en"], None, "no video where the setting is missing")
    eq((seen["file_max_mb"], seen["file_ttl_hours"]), (50, 24), "size and lifetime of a file")
    return "GET /help: the video's id from a link, null for the one not set, 50 MB and 24 h, no administrator's name"

def t12_23() -> str:
    writer, _ = pair()
    gid = mcp.new_group(ann(), "m12-announced")["id"]
    where = f"/groups/{gid}/announcement"

    def held(user: hub.Web = ann()) -> dict | None:
        return user.get(f"/groups/{gid}")["announcement"]

    def write(user: hub.Web, text: str, replaces: str | None) -> dict | None:
        user.do("PUT", where, {"text": text, "replaces": replaces}, 204)
        return held(user)

    eq(held(), None, "a new group has none")
    page = bob().events()
    try:
        time.sleep(0.3)
        first = write(ann(), "  Release 2.\r\nDocs: docs/ ", None)
        hints = page.read(4, until=lambda name, data: name == "group" and data.get("group_id") == gid)
        hints += page.read(1.5)
        expect({"message", "group"} <= {name for name, data in hints if data.get("group_id") == gid}, f"open pages follow: {hints}")
        expect("Release" not in json.dumps(hints), "hints carry no text")
    finally:
        page.close()
    eq(
        (first["kind"], first["text"], first["sender"]["name"], first["mine"], first["receipt"]),
        ("announcement", "Release 2.\nDocs: docs/", "Ann Twelve", True, None),
        "GET /groups/{gid}: the version that holds, as a message without a receipt",
    )
    second = write(bob(), "Release 3.", first["id"])
    eq((second["sender"]["name"], held()["mine"]), ("Bob Twelve", False), "any active user replaces it")
    for stale in (first["id"], None, str(uuid.uuid4())):
        ann().refused("PUT", where, {"text": "Release 2, corrected.", "replaces": stale}, 409, "ANNOUNCEMENT_CHANGED")
    eq(write(bob(), "Release 3.", first["id"])["id"], second["id"], "the same words by their author: no new version")
    ann().refused("PUT", where, {"text": "Release 3.", "replaces": first["id"]}, 409, "ANNOUNCEMENT_CHANGED")
    third = write(ann(), "Release 3.", second["id"])
    eq((third["id"] != second["id"], third["sender"]["name"]), (True, "Ann Twelve"), "by another user: a version in that user's name")
    unseen = write(ann(), "Release\u202e 4.\n\n\n\nDocs: \u200bdocs/", third["id"])
    eq(unseen["text"], "Release 4.\n\nDocs: docs/", "nothing is stored that nobody sees; one empty line stays")
    longest = write(ann(), "字" * 500, unseen["id"])
    refused = ann().refused("PUT", where, {"text": "字" * 501, "replaces": longest["id"]}, 422, "TOO_LONG")
    eq((refused["field"], refused["limit"]), ("text", 1500), "with the limit")
    ann().refused("PUT", where, {"text": f"use {writer.key}", "replaces": longest["id"]}, 422, "SECRET_IN_MESSAGE")
    eq(ann().refused("PUT", where, {"text": "x", "replaces": "newest"}, 422, "INVALID_INPUT").get("field"), "replaces", "no id of a version")
    eq(write(bob(), " \n", longest["id"]), None, "empty: none any more")
    ann().refused("PUT", where, {"text": "x", "replaces": longest["id"]}, 409, "ANNOUNCEMENT_CHANGED")
    eq(write(ann(), "", None), None, "none, once more: nothing changes")

    versions = ann().get(f"/search?group={gid}&kind=announcement")["items"]
    eq(
        [(m["text"], m["sender"]["name"]) for m in versions],
        [("", "Bob Twelve"), ("字" * 500, "Ann Twelve"), (unseen["text"], "Ann Twelve"), ("Release 3.", "Ann Twelve"), ("Release 3.", "Bob Twelve"), (first["text"], "Ann Twelve")],
        "GET /search?kind=announcement: every version, newest first",
    )  # fmt: skip
    logged = ann().get(f"/ops?group={gid}&limit=50")["items"]
    eq([op["action"] for op in logged if op["action"].startswith("announcement")], ["announcement_removed"] + ["announcement_changed"] * 5, "the log has each change")
    eq(len(ann().get(f"/ops?group={gid}&action=announcement_removed")["items"]), 1, "action= narrows to one kind")
    expect("Release" not in json.dumps(logged), "and never the text")

    last = write(ann(), "The last word.", None)
    ann().refused("PUT", "/groups/g-234567892345/announcement", {"text": "x", "replaces": None}, 404, "GROUP_NOT_FOUND")
    ann().do("DELETE", f"/groups/{gid}", None, 204)
    ann().refused("PUT", where, {"text": "x", "replaces": last["id"]}, 404, "GROUP_NOT_FOUND")
    eq(held()["text"], "The last word.", "a deleted group keeps its last one, read-only")
    return "PUT /groups/{gid}/announcement: 204, 409, 422, 404; versions from GET /search; log and hints without the text"


def _listed(name: str) -> list[str]:
    """A list of ids of `frontend/src/api/types.ts`, the source of the wire shapes."""
    source = (Path(__file__).resolve().parents[5] / "frontend/src/api/types.ts").read_text()
    return re.findall(r"'([a-z_]+)'", re.search(rf"export const {name} = \[(.*?)\] as const", source, re.DOTALL)[1])


def _looks(user: hub.Web, gid: str) -> list[tuple]:
    """Icon, colour and picture as each of the three answers that carry the group shows them."""
    found = [
        user.get(f"/groups/{gid}"),
        next(g for g in user.get("/groups")["items"] if g["id"] == gid),
        next(g for g in user.get("/chats")["groups"] if g["id"] == gid),
    ]
    return [(g["icon"], g["color"], g["picture"]) for g in found]


def t12_21() -> str:
    icons, colors = _listed("GROUP_ICONS"), _listed("GROUP_COLORS")
    place = mcp.new_group(ann(), "m12-look")
    gid = place["id"]
    eq((place["icon"], place["color"], place["picture"]), (None, "slate", None), "without a choice: the letters on the plain tile")
    dressed = ann().do("POST", "/groups", {"name": hub.name("m12-dressed"), "icon": "flask", "color": "graphite"}, 201)
    eq((dressed["icon"], dressed["color"]), ("flask", "graphite"), "chosen with the name")
    waiting = mcp.member(ann(), gid, "waiting", tasks=True)
    mcp.drain(waiting)
    task = waiting.start_task()["taskId"]
    before = len(ann().get(f"/groups/{gid}/messages?limit=50")["items"])

    stream = ann().events()
    try:
        bob().do("PATCH", f"/groups/{gid}", {"icon": "rocket"}, 204)
        hints = stream.read(5, until=lambda name, data: name == "group" and data.get("group_id") == gid)
        expect(any(name == "group" and data.get("group_id") == gid for name, data in hints), f"other pages are told: {hints}")
    finally:
        stream.close()
    eq(_looks(ann(), gid), [("rocket", "slate", None)] * 3, "by another user, one value alone; the same in all three answers")
    bob().do("PATCH", f"/groups/{gid}", {"color": "navy"}, 204)
    eq(_looks(ann(), gid), [("rocket", "navy", None)] * 3, "the colour alone")
    bob().do("PATCH", f"/groups/{gid}", {"icon": "rocket", "color": "navy"}, 204)
    rows = ann().get(f"/ops?group={gid}&action=group_icon_changed")["items"]
    eq([(r["actor"]["name"], r["detail"]) for r in rows], [("Bob Twelve", {})] * 2, "one row per change, none for no change")
    bob().do("PATCH", f"/groups/{gid}", {"icon": None}, 204)
    eq(_looks(ann(), gid)[0], (None, "navy", None), "null brings back the letters")

    for icon in icons:
        bob().do("PATCH", f"/groups/{gid}", {"icon": icon}, 204)
        eq(ann().get(f"/groups/{gid}")["icon"], icon, "every icon of the page is taken")
    for color in colors:
        bob().do("PATCH", f"/groups/{gid}", {"color": color}, 204)
        eq(ann().get(f"/groups/{gid}")["color"], color, "every colour of the page is taken")
    for body in ({"icon": "shield"}, {"icon": ""}, {"color": "gold"}, {"color": "#ff0000"}, {"icon": "../../x"}):
        field = next(iter(body))
        named = hub.name("m12-not-renamed")
        eq(ann().refused("PATCH", f"/groups/{gid}", {"name": named, **body}, 422, "INVALID_INPUT").get("field"), field, "which one")
        ann().refused("POST", "/groups", {"name": named, **body}, 422, "INVALID_INPUT")
        expect(named not in [g["name"] for g in ann().get("/groups")["items"]], "and nothing of that request was done")

    time.sleep(2)
    eq(waiting.poll(task)["status"], "working", "the waiting agent slept through all of it")
    eq(len(ann().get(f"/groups/{gid}/messages?limit=50")["items"]), before, "and no line appeared in the conversation")
    seen = json.dumps(waiting.ok("group_info", group=gid).body) + json.dumps(waiting.ok("list_groups").body)
    expect(not re.search(r'"(icon|color|picture)"', seen), "agents see no icon, colour or picture")

    ann().do("DELETE", f"/groups/{dressed['id']}", None, 204)
    eq(ann().get(f"/groups/{dressed['id']}")["icon"], "flask", "a deleted group keeps its icon")
    ann().refused("PATCH", f"/groups/{dressed['id']}", {"icon": "book"}, 404, "GROUP_NOT_FOUND")
    return f"{len(icons)} icons and {len(colors)} colours by any user: three answers, one log row each, no message, nobody woken"


def _png(width: int, height: int, color: tuple[int, int, int], note: bytes = b"") -> bytes:
    def chunk(kind: bytes, body: bytes) -> bytes:
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    rows = (b"\0" + bytes(color) * width) * height
    said = chunk(b"tEXt", b"Comment\0" + note) if note else b""
    head = chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
    return b"\x89PNG\r\n\x1a\n" + head + said + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


# 1024 x 1024 of one grey as a progressive JPEG. Its last scan, 12 bytes, changes nothing and goes over the whole picture.
_GREY = zlib.decompress(
    base64.b64decode(
        "eNr7f+P/AwYBLzdPNwZGRgYGRiBk+H+bwZkhwNzGzcYowM3RLSo0IL7iRFNFXl7F1/U7J574Txw4xMDNwcLAAjRWkOH/EQYRkMmo4P8tBg"
        "6QpZgyo2AUjIJRMApGwSgY/gDUPhBAbwU8gLYPGFmZGBjxqmCzJ6SC0V4RqALW3hAYDfFRMApGwSgYBaNgtL2B1lYQALYVbgIAgJNVPQ=="
    )
)


def _slow(size: int) -> bytes:
    """A picture that keeps a decoder busy for as long as it is let."""
    return _GREY[:-2] + _GREY[-14:-2] * ((size - len(_GREY)) // 12) + _GREY[-2:]


def _webp_size(image: bytes) -> tuple[int, int]:
    eq((image[:4], image[8:16]), (b"RIFF", b"WEBPVP8 "), "a plain WebP: no metadata, no animation")
    return struct.unpack("<HH", image[26:30])


def t12_22() -> str:
    place = mcp.new_group(ann(), "m12-picture", icon="moon", color="navy")
    gid = place["id"]
    at = f"/groups/{gid}/picture"
    member = mcp.member(ann(), gid, "beholder")
    mcp.drain(member)
    before = len(ann().get(f"/groups/{gid}/messages?limit=50")["items"])

    stream = bob().events()
    try:
        eq(ann().call("PUT", at, data=_png(300, 200, (200, 30, 30), b"SecretPlace")).status, 204, "a picture is taken")
        hints = stream.read(5, until=lambda name, data: name == "group" and data.get("group_id") == gid)
        expect(any(name == "group" and data.get("group_id") == gid for name, data in hints), f"other pages are told: {hints}")
    finally:
        stream.close()
    looks = _looks(bob(), gid)
    first = looks[0][2]
    expect(first and re.fullmatch(rf"/api/groups/{gid}/pictures/[0-9a-f]{{32}}", first), f"its address: {first}")
    eq(looks, [(None, "navy", first)] * 3, "in all three answers, with the letters beneath")
    shown = bob().call("GET", first.removeprefix("/api"))
    eq((shown.status, shown.headers["content-type"]), (200, "image/webp"), "one fixed type")
    eq(_webp_size(shown.body), (256, 256), "drawn anew as one square")
    expect(b"SecretPlace" not in shown.body, "nothing of what the file said beside its picture")
    eq(shown.headers["cache-control"], "private, no-cache", "the browser asks each time: who is out of the group sees it no more")
    again = bob().call("GET", first.removeprefix("/api"), headers={"If-None-Match": shown.headers["etag"]})
    eq((again.status, again.body), (304, b""), "and gets no byte for the same one")
    eq((shown.all("x-content-type-options"), len(shown.all("content-security-policy"))), (["nosniff"], 1), "its headers, once each")
    eq(hub.send("GET", f"{BASE}{first}").status, 401, "signed out: nothing")

    eq(ann().call("PUT", at, data=_png(256, 256, (30, 60, 220))).status, 204, "another one")
    second = ann().get(f"/groups/{gid}")["picture"]
    expect(second != first, "has another address")
    eq(ann().call("GET", first.removeprefix("/api")).status, 404, "and the first one is gone")
    eq(ann().call("PUT", at, data=_png(256, 256, (30, 60, 220))).status, 204, "the same one again")
    eq(ann().get(f"/groups/{gid}")["picture"], second, "changes nothing")
    rows = bob().get(f"/ops?group={gid}&action=group_picture_set")["items"]
    eq([(r["actor"]["name"], r["detail"]) for r in rows], [("Ann Twelve", {})] * 2, "one row per change")

    svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    good = _png(256, 256, (1, 2, 3))
    for what, data in {
        "SVG": svg, "GIF": b"GIF89a\x01\x00\x01\x00\x00\x00\x00;", "a page": b"<!doctype html><title>x</title>", "nothing": b"",
        "half a PNG": good[: len(good) // 2], "too many pixels": _png(1025, 1024, (9, 9, 9)),
    }.items():  # fmt: skip
        kind = {"Content-Type": "image/png"}
        ann().refused("PUT", at, None, 422, "INVALID_PICTURE", data=data, headers=kind)
        eq(ann().get(f"/groups/{gid}")["picture"], second, f"{what}: refused, whatever it calls itself, and the picture stays")
    limit = 320 * 1024
    bob().refused("PUT", at, None, 422, "INVALID_PICTURE", data=b"x" * limit)
    bob().refused("PUT", at, None, 413, "PICTURE_TOO_LARGE", data=b"x" * (limit + 1))
    ann().refused("PUT", "/groups/g-234567892345/picture", None, 404, "GROUP_NOT_FOUND", data=good)

    with ThreadPoolExecutor(5) as many:
        slow = [many.submit(ann().refused, "PUT", at, None, 422, "INVALID_PICTURE", data=_slow(limit), timeout=60) for _ in range(5)]
        time.sleep(1)
        eq(bob().call("PUT", at, data=good).status, 204, "a colleague's picture beside five slow ones of one user")
        left = sum(not one.done() for one in slow)
        for one in slow:
            one.result()
    expect(left >= 3, f"does not wait for them: {left} of the five were still to come")
    second = ann().get(f"/groups/{gid}")["picture"]

    ann().do("PATCH", f"/groups/{gid}", {"color": "white"}, 204)
    eq(_looks(bob(), gid)[0], (None, "white", second), "the colour alone leaves the picture")
    bob().do("PATCH", f"/groups/{gid}", {"icon": None}, 204)
    eq(_looks(ann(), gid)[0], (None, "white", None), "anybody can go back to the letters")
    eq(ann().call("GET", second.removeprefix("/api")).status, 404, "and then it is gone")

    eq(len(ann().get(f"/groups/{gid}/messages?limit=50")["items"]), before, "no line in the conversation")
    expect(not member.ok("check_messages").get("messages"), "nothing for the agent")
    # Two of the twenty went above; what nginx refused by its size does not count.
    for _ in range(18):
        bob().refused("PUT", at, None, 422, "INVALID_PICTURE", data=b"x")
    over = bob().refused("PUT", at, None, 429, "RATE_LIMITED", data=good)
    expect(0 < over["retry_after"] <= 3600, f"and says when: {over}")
    eq(ann().get(f"/groups/{gid}")["picture"], None, "the twenty-first of an hour is not taken, refused ones included")

    eq(ann().call("PUT", at, data=good).status, 204, "worn once more")
    last = ann().get(f"/groups/{gid}")["picture"]
    ann().do("POST", f"/groups/{gid}/members/{member.id}/kick", None, 204)
    ann().do("DELETE", f"/groups/{gid}", None, 204)
    eq((ann().get(f"/groups/{gid}")["picture"], ann().call("GET", last.removeprefix("/api")).status), (None, 404), "gone with it")
    ann().refused("PUT", at, None, 404, "GROUP_NOT_FOUND", data=good)
    return "PUT /groups/{gid}/picture, GET /groups/{gid}/pictures/{name}: drawn anew without metadata, one address per picture, 7 refusals, 20 an hour, one user's one by one"


def _worn(user: hub.Web, gid: str, aid: str) -> list[dict | None]:
    """What an agent is seen by, in each answer that names it."""
    found = [
        user.get(f"/agents/{aid}"),
        next(a for a in user.get("/agents")["items"] if a["id"] == aid),
        next(m for m in user.get(f"/groups/{gid}")["members"] if m["id"] == aid),
        next(m["sender"] for m in user.get(f"/groups/{gid}/messages?limit=50")["items"] if m["sender"]["type"] == "agent" and m["sender"]["id"] == aid),
    ]
    return [one["look"] for one in found]


def t12_24() -> str:
    gid = mcp.new_group(ann(), "m12-avatars")["id"]
    one, other = mcp.member(ann(), gid, "wearer"), mcp.member(bob(), gid, "watcher", "codex")
    boss = hub.admin()
    one.ok("send_message", group=gid, to="all", text="before it wore anything")
    for agent in (one, other):
        mcp.drain(agent)
    at = f"/agents/{one.id}"
    eq(_worn(bob(), gid, one.id), [None] * 4, "nothing chosen: the mark of its CLI")
    good = _png(256, 256, (30, 160, 60))
    for who in (bob(), boss):
        who.refused("PATCH", at, {"icon": "moon", "color": "navy"}, 403, "FORBIDDEN")
        who.refused("PUT", f"{at}/picture", None, 403, "FORBIDDEN", data=good)
    ann().refused("PATCH", at, {"icon": "no-such-drawing"}, 422, "INVALID_INPUT")
    stream = bob().events()
    try:
        ann().do("PATCH", at, {"icon": "moon", "color": "navy"}, 204)
        hints = stream.read(5, until=lambda name, data: name == "agent" and data.get("agent_id") == one.id)
        expect(any(name == "agent" and data.get("agent_id") == one.id for name, data in hints), f"other pages are told: {hints}")
    finally:
        stream.close()
    eq(_worn(bob(), gid, one.id), [{"icon": "moon", "color": "navy", "picture": None}] * 4, "an icon, at the message from before too")
    eq(ann().call("PUT", f"{at}/picture", data=good).status, 204, "a picture")
    seen = _worn(bob(), gid, one.id)
    first = seen[0]["picture"]
    expect(re.fullmatch(rf"/api/agents/{one.id}/pictures/[0-9a-f]{{32}}", first), f"its address: {first}")
    eq([look["picture"] for look in seen], [first] * 4, "one address in every answer")
    shown = bob().call("GET", first.removeprefix("/api"))
    eq((shown.status, shown.headers["content-type"], _webp_size(shown.body)), (200, "image/webp", (256, 256)), "drawn anew as one square")
    eq(hub.send("GET", f"{BASE}{first}").status, 401, "signed out: nothing")
    ann().refused("PUT", f"{at}/picture", None, 422, "INVALID_PICTURE", data=b"GIF89a")
    eq(ann().call("PUT", f"{at}/picture", data=_png(256, 256, (1, 2, 3))).status, 204, "another one")
    eq(bob().call("GET", first.removeprefix("/api")).status, 404, "the first one is gone")
    ann().do("PATCH", at, {"icon": None}, 204)
    eq(_worn(bob(), gid, one.id), [None] * 4, "and back")
    rows = [row["action"] for row in ann().get(f"/ops?agent={one.id}&limit=50")["items"]]
    eq([rows.count("agent_icon_changed"), rows.count("agent_picture_set")], [2, 2], "one row per change")
    ann().do("PATCH", at, {"icon": "rocket"}, 204)
    for agent in (one, other):
        expect(not agent.ok("check_messages").get("messages"), "no agent is told")
        said = json.dumps([agent.ok("whoami").body, agent.ok("group_info", group=gid).body])
        expect("rocket" not in said and "look" not in said, "nor can read of it")
    return "PATCH /agents/{aid} {icon, color}, PUT /agents/{aid}/picture, GET /agents/{aid}/pictures/{name}: its user alone, seen with the agent, no agent told"


def t12_25() -> str:
    gid = mcp.new_group(ann(), "m12-purpose")["id"]
    one, other = mcp.member(ann(), gid, "meant"), mcp.member(bob(), gid, "asker", "codex")
    boss, at = hub.admin(), f"/agents/{one.id}"
    for agent in (one, other):
        mcp.drain(agent)

    def told() -> list[object]:
        """What the other agent reads of each member; its own result has no word where there is none."""
        return [member.get("purpose", "-") for member in other.ok("group_info", group=gid)["members"] if member["id"] == one.id]

    def read() -> list[object]:
        listed = [agent["purpose"] for agent in bob().get("/agents")["items"] if agent["id"] == one.id]
        members = [agent["purpose"] for agent in bob().get(f"/groups/{gid}")["members"] if agent["id"] == one.id]
        return [bob().get(at)["purpose"], *listed, *members]

    eq((read(), told()), ([None] * 3, ["-"]), "empty at the start, and then an agent reads nothing of it")
    for who in (bob(), boss):
        who.refused("PATCH", at, {"purpose": "mine"}, 403, "FORBIDDEN")
    stream = bob().events()
    try:
        ann().do("PATCH", at, {"purpose": "  Order API\nand its  migrations "}, 204)
        hints = stream.read(5, until=lambda name, data: name == "agent" and data.get("agent_id") == one.id)
        expect(any(name == "agent" and data.get("agent_id") == one.id for name, data in hints), f"other pages are told: {hints}")
    finally:
        stream.close()
    words = "Order API and its migrations"
    eq((read(), told()), ([words] * 3, [words]), "one paragraph, the same everywhere")
    expect(one.id in [agent["id"] for agent in bob().get("/agents?q=its%20migrations")["items"]], "the search finds it")
    wrong = ann().refused("PATCH", at, {"purpose": "字" * 201}, 422, "INVALID_INPUT")
    eq((wrong["field"], wrong["limit"]), ("purpose", 200), "what is wrong")
    ann().refused("PATCH", at, {"purpose": f"key {one.key}"}, 422, "SECRET_IN_MESSAGE")
    ann().do("PATCH", at, {"purpose": "字" * 200}, 204)
    eq(read(), ["字" * 200] * 3, "200 characters")
    for none in (None, " "):
        ann().do("PATCH", at, {"purpose": none}, 204)
        eq((read(), told()), ([None] * 3, ["-"]), "cleared")
    rows = [row for row in ann().get(f"/ops?agent={one.id}&limit=50")["items"] if row["action"] == "agent_purpose_changed"]
    eq(len(rows), 3, "one row per change, none where nothing changed")
    expect("Order" not in json.dumps(rows), "without the words")
    for agent in (one, other):
        expect(not agent.ok("check_messages").get("messages"), "no agent is told")
    return "PATCH /agents/{aid} {purpose}: its user alone; read and found by who sees the agent, by agents in group_info; 200 characters; null and empty clear it"


STEPS = [
    ("12.1", "POST /groups, GET /groups, GET /groups/{gid}", t12_1),
    ("12.2", "PATCH /groups/{gid}: rename, several changes at once", t12_2),
    ("12.3", "DELETE /groups/{gid}: only when empty; then read-only", t12_3),
    ("12.4", "GET /groups/{gid}/messages: before, after, around", t12_4),
    ("12.5", "Unread markers: POST /groups/{gid}/read and POST /agents/{aid}/direct/read", t12_5),
    ("12.6", "GET /chats and GET /todo", t12_6),
    ("12.7", "GET /agents and GET /agents/{aid}", t12_7),
    ("12.8", "GET /agents/{aid}/messages", t12_8),
    ("12.9", "GET /search", t12_9),
    ("12.10", "GET /ops", t12_10),
    ("12.11", "GET /connect: facts per CLI and the lines of the universal prompt", t12_11),
    ("12.12", "list_groups and group_info", t12_12),
    ("12.13", "create_group and delete_group by a member", t12_13),
    ("12.14", "An agent creates at most 10 groups an hour", t12_14),
    ("12.15", "System messages carry the event the page words them from", t12_15),
    ("12.16", "GET /search finds a system message by the names in its event", t12_16),
    ("12.20", "GET /help: the facts of the help page", t12_20),
    ("12.21", "Icon and colour of a group", t12_21),
    ("12.22", "Picture of a group: PUT /groups/{gid}/picture, GET /groups/{gid}/pictures/{name}", t12_22),
    ("12.23", "PUT /groups/{gid}/announcement", t12_23),
    ("12.24", "Avatar of an agent: PATCH /agents/{aid}, PUT /agents/{aid}/picture, GET /agents/{aid}/pictures/{name}", t12_24),
    ("12.25", "What an agent is for: PATCH /agents/{aid} {purpose}", t12_25),
]
