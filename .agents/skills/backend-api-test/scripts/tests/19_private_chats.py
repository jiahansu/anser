"""Major item 19 — Two people in private, and the news of an update. Plan: doc/backend_api_test_plan.md, section 4, item 19.

Runs alone, with the accounts of the items 06, 07 and 16: the run has no sign-in left, and whole lists are compared here.
"""

import json
import time
import uuid
from urllib.parse import quote

from lib import hub, mcp
from lib.hub import BASE, eq, expect, once, send
from lib.mcp import Agent

ITEM = "19 Two people in private"
PHASE = "last"

WORD = f"quokka{hub.RUN}"
NEW_CHATS = 20


@once
def ann() -> hub.Web:
    return hub.person("m06-ann", "Ann Six")


@once
def cat() -> hub.Web:
    """Ann writes with her."""
    return hub.person("m07-ann", "Ann Seven")


@once
def bob() -> hub.Web:
    """Has nothing to do with it."""
    return hub.person("m16-ann", "Ann Sixteen")


def outsiders() -> tuple[hub.Web, hub.Web]:
    """An administrator sees no more than others."""
    return bob(), hub.admin()


def write(user: hub.Web, other: hub.Web, text: str, **more: object) -> dict:
    return user.do("POST", f"/people/{other.id}/direct", {"text": text} | more, 201)


def chat(user: hub.Web, other: hub.Web) -> dict:
    """The entry in the list of chats."""
    return next(c for c in user.get("/chats")["people"] if c["person"]["id"] == other.id)


def told(stream: hub.Stream, seconds: float = 3) -> str:
    return json.dumps(stream.read(seconds))


@once
def said() -> dict:
    """What opens the chat of Ann and Cat."""
    return write(ann(), cat(), f"{WORD} at noon?")


@once
def agents() -> tuple[Agent, Agent]:
    """One of each, in a group of Ann's."""
    gid = mcp.new_group(ann(), "m19-group")["id"]
    found = mcp.member(ann(), gid, "hers"), mcp.member(cat(), gid, "others")
    for agent in found:
        mcp.drain(agent)
    return found


def t19_1() -> str:
    never = hub.address("m19-never")
    hub.admin().do("POST", "/admin/users", {"email": never, "display_name": "Never Nineteen"})
    everybody = {p["email"]: p["id"] for p in ann().get("/people?limit=200&q=" + quote(hub.RUN))["items"]}
    writable = {p["email"] for p in ann().get("/people?writable=true&limit=200&q=" + quote(hub.RUN))["items"]}
    expect(never in everybody and never not in writable, "an account that nobody ever signed in with can be invited, not written to")
    expect(cat().email in writable and ann().email not in writable, "a colleague can, oneself cannot")
    eq(len(ann().get("/people?writable=true&limit=1")["items"]), 1, "limit")
    eq(ann().get(f"/people/{cat().id}"), {"person": ann().get(f"/people?q={quote(cat().email)}")["items"][0], "disabled": False, "read_up_to": None}, "GET /people/{uid}")
    for uid in (everybody[never], ann().id, "00000000-0000-7000-8000-000000000000"):
        for method, path, body in (("GET", "", None), ("GET", "/direct", None), ("POST", "/direct", {"text": "hello"}), ("POST", "/direct/files", {"file_ids": ["f-23456789"]})):
            ann().refused(method, f"/people/{uid}{path}", body, 404, "USER_NOT_FOUND")
    eq(ann().refused("GET", "/people/nobody", None, 422, "INVALID_INPUT").get("field"), "uid", "what is no id")
    return "GET /people?writable=true: who has signed in once, not oneself; the others 404 on every route"


def t19_2() -> str:
    hers, his, strange = ann().events(), cat().events(), bob().events()
    try:
        time.sleep(0.3)
        first = said()
        for stream, other in ((hers, cat()), (his, ann())):
            heard = stream.read(4, until=lambda name, data, other=other: name == "message" and data.get("person_id") == other.id)
            expect(any(n == "message" and d == {"id": first["id"], "person_id": other.id} for n, d in heard), f"both hear of it, each with the other one: {heard}")
        eq((first["group"], first["to"]["id"], first["mine"], first["receipt"]), (None, cat().id, True, None), "the message of its sender")
        entry = chat(cat(), ann())
        eq((entry["unread"], entry["disabled"], entry["last_message"]["id"], entry["last_message"]["mine"]), (1, False, first["id"], False), "GET /chats of the other one")
        eq((chat(ann(), cat())["unread"], ann().get(f"/people/{cat().id}")["read_up_to"]), (0, None), "nothing unread for its sender, and not read yet")
        cat().get(f"/people/{ann().id}/direct")
        eq(chat(cat(), ann())["unread"], 1, "no GET moves the marker")
        cat().do("POST", f"/people/{ann().id}/direct/read", {"message_id": first["id"]}, 204)
        heard = hers.read(4, until=lambda name, data: name == "person")
        expect(("person", {"person_id": cat().id}) in [(n, d) for n, d in heard], f"its sender hears that it was read: {heard}")
        eq((chat(cat(), ann())["unread"], ann().get(f"/people/{cat().id}")["read_up_to"]), (0, first["id"]), "read up to there")
        answer = write(cat(), ann(), "19.2 at noon", reply_to=first["id"])
        eq(answer["reply_to"]["text"], first["text"], "a reply quotes")
        page = ann().get(f"/people/{cat().id}/direct?limit=1")
        eq(([m["id"] for m in page["items"]], bool(page["next"])), ([answer["id"]], True), "newest first, a page at a time")
        around = ann().get(f"/people/{cat().id}/direct?around={first['id']}")["items"]
        expect(first["id"] in [m["id"] for m in around], "a window around one message")
        eq([m["id"] for m in cat().get(f"/search?q={WORD}")["items"]], [first["id"]], "search finds it for the other one")
        silent = told(strange)
        expect(first["id"] not in silent and ann().id not in silent and cat().id not in silent, f"nobody else hears of it: {silent}")
    finally:
        for stream in (hers, his, strange):
            stream.close()
    for text, code in (("", "INVALID_INPUT"), ("x" * 7501, "TOO_LONG")):
        refused = ann().call("POST", f"/people/{cat().id}/direct", {"text": text})
        eq((refused.status, refused.code), (422, code), f"a text of {len(text)} characters")
    return "both read, answer and find it, 1 unread until it is read, and its sender learns when"


def t19_3() -> str:
    first = said()
    for who in outsiders():
        for other in (ann(), cat()):
            expect(WORD not in json.dumps(who.get(f"/people/{other.id}/direct")), f"{who.name}: their own chat with {other.name}, not this one")
            who.refused("GET", f"/people/{other.id}/direct?around={first['id']}", None, 404, "MESSAGE_NOT_FOUND")
        for path in ("/chats", "/todo", "/ops?limit=200", f"/search?q={WORD}"):
            shown = json.dumps(who.get(path))
            expect(WORD not in shown and first["id"] not in shown, f"{who.name}: GET {path} says nothing of it")
        who.refused("POST", f"/people/{ann().id}/direct", {"text": "x", "reply_to": first["id"]}, 404, "MESSAGE_NOT_FOUND")
    # Written while both agents are there.
    both = agents()
    for writer, other in ((ann(), cat()), (cat(), ann())):
        write(writer, other, f"19.3 {WORD} once more")
    for agent in both:
        waiting = agent.ok("check_messages")
        expect(WORD not in json.dumps(waiting.body) and not waiting.get("messages"), "no agent of the two gets it")
        for more in ({"with": "user"}, {"with": ann().email}, {"with": cat().email}):
            expect(WORD not in json.dumps(agent.call("read_history", **more).body), f"nor reads it: read_history {more}")
    for user, agent in zip((ann(), cat()), both, strict=True):
        expect(WORD not in json.dumps(user.get(f"/agents/{agent.id}/messages")), "nor is it in what an agent received")
    return "two people outside (one an administrator) and the agents of the two: nothing of it in any list, search, log or inbox"


def t19_4() -> str:
    data = f"{WORD} in a file".encode()
    held = ann().do("POST", "/files", {"name": f"{WORD}.txt", "size": len(data)}, 201)
    eq(send("PUT", BASE + held["upload_url"], body=data).status, 201, "uploaded")
    sent = ann().do("POST", f"/people/{cat().id}/direct/files", {"file_ids": [held["id"]], "text": "19.4 the plan"}, 201)["items"][0]
    fid = sent["file"]["id"]
    eq((cat().call("GET", f"/files/{fid}").body, sent["text"]), (data, "19.4 the plan"), "the other one downloads it")
    eq((sent["file"]["can_delete"], cat().get(f"/people/{ann().id}/direct?limit=1")["items"][0]["file"]["can_delete"]), (True, False), "its sender alone may delete it")
    for who in outsiders():
        for path in ("", "/picture", "/play"):
            who.refused("GET", f"/files/{fid}{path}", None, 404, "FILE_NOT_FOUND")
        who.refused("DELETE", f"/files/{fid}", None, 404, "FILE_NOT_FOUND")
        expect(fid not in json.dumps(who.get("/ops?limit=200")), f"the log of {who.name} does not know it")
    for agent in agents():
        agent.refused("FILE_NOT_FOUND", "get_file", file_id=fid)
    cat().refused("DELETE", f"/files/{fid}", None, 403, "FORBIDDEN")
    ann().do("DELETE", f"/files/{fid}", None, 204)
    cat().refused("GET", f"/files/{fid}", None, 410, "FILE_EXPIRED")
    for user, actions in ((ann(), {"file_shared", "file_downloaded", "file_deleted"}), (cat(), {"file_downloaded"})):
        rows = [row for row in user.get("/ops?limit=200")["items"] if row["detail"].get("file_id") == fid]
        eq({row["action"] for row in rows}, actions, f"what the log of {user.name} says of it")
        expect(WORD not in json.dumps(rows), "without its name")
    return "a file between two people: for these two, its sender deletes it, the log names it by its id"


def t19_5() -> str:
    """Bob has begun none yet. Only here: afterwards he can begin no more for an hour. The accounts are those of the other items, without
    Cat: in 19.7 she has no chat with him."""
    begun = [p["id"] for p in bob().get("/people?writable=true&limit=200")["items"] if p["id"] != cat().id]
    expect(len(begun) > NEW_CHATS, f"more than {NEW_CHATS} accounts that signed in: {len(begun)}")
    for uid in begun[:NEW_CHATS]:
        bob().do("POST", f"/people/{uid}/direct", {"text": "19.5 hello"}, 201)
    error = bob().refused("POST", f"/people/{begun[NEW_CHATS]}/direct", {"text": "19.5 hello"}, 429, "RATE_LIMITED")
    expect(isinstance(error["retry_after"], int), f"when it goes again: {error}")
    bob().do("POST", f"/people/{begun[0]}/direct", {"text": "19.5 once more"}, 201)
    return f"{NEW_CHATS} new chats in an hour, the next 429; a chat that is there goes on"


def t19_6() -> str:
    before = ann().get("/me")["news_seen"]
    ann().do("PUT", "/me/news", {"version": "1000.0.0"}, 204)
    page = ann().events()
    try:
        time.sleep(0.3)
        ann().do("PUT", "/me/news", {"version": "1000.1.0"}, 204)
        heard = page.read(4, until=lambda name, data: name == "me")
        expect(any(name == "me" for name, _ in heard), f"another page of this account hears it: {heard}")
    finally:
        page.close()
    ann().do("PUT", "/me/news", {"version": "999.9.9"}, 204)
    eq(ann().get("/me")["news_seen"], "1000.1.0", "forwards only")
    for version in ("", "1.3", "1.3.0-rc1", "x" * 40, None):
        ann().refused("PUT", "/me/news", {"version": version}, 422, "INVALID_INPUT")
    eq(send("PUT", f"{BASE}/api/me/news", headers={"X-Anser": "1", "Content-Type": "application/json"}, body=b'{"version":"1.3.0"}').status, 401, "not without a session")
    return f"PUT /me/news: {before} to 1000.1.0, never back"


def t19_7() -> str:
    """The last one: it signs Bob out everywhere."""
    where = f"/people/{bob().id}"
    write(ann(), bob(), f"{WORD} for you too")
    hub.admin().do("POST", f"/admin/users/{bob().id}/disable", None, 204)
    try:
        ann().refused("POST", f"{where}/direct", {"text": "19.7 hello"}, 403, "PERSON_DISABLED")
        eq((ann().get(where)["disabled"], chat(ann(), bob())["disabled"]), (True, True), "said in the chat and in the list")
        expect(WORD in json.dumps(ann().get(f"{where}/direct?limit=100")), "what was written stays")
        expect(bob().email not in json.dumps(ann().get("/people?writable=true&limit=200")), "not in the list of people")
        cat().refused("GET", where, None, 404, "USER_NOT_FOUND")
    finally:
        hub.admin().do("POST", f"/admin/users/{bob().id}/enable", None, 204)
    write(ann(), bob(), "19.7 again")
    return "a disabled account: 403 PERSON_DISABLED, the chat can be read; enabled again it goes on"


def t19_8() -> str:
    """Cat and Ann are in one private group; of another one of hers Ann knows nothing."""
    shared = mcp.new_group(ann(), "m19-shared", private=True)["id"]
    ann().do("POST", f"/groups/{shared}/people", {"email": cat().email}, 204)
    both, second = mcp.member(ann(), shared, "both-19"), mcp.member(cat(), shared, "second-19")
    hers = mcp.new_group(cat(), "m19-hers", private=True)
    hidden = mcp.member(cat(), hers["id"], "hidden-19")
    for agent in (both, second):
        mcp.drain(agent)
    where = f"/people/{cat().id}/direct"
    offered = ann().get(f"{where}/names")
    listed = {one["id"]: one["name"] for one in offered["agents"]}
    eq((listed.get(both.id), listed.get(second.id)), ("both-19", "second-19"), "the agents of the group of both")
    expect(not any(word in json.dumps(offered) for word in (hidden.id, "hidden-19", hers["id"])), "nothing of a group that she does not see")
    group = next(one for one in offered["groups"] if one["id"] == shared)
    called = group["name"]
    eq((set(group), group["picture"]), ({"id", "name", "icon", "color", "picture"}, None), "the group of both, with its look")
    expect(not {ann().id, cat().id} & {one["id"] for one in offered["people"]}, "neither of the two")
    text = f"19.8 ask @both-19 in @{called}, not @hidden-19 in @{hers['name']}"
    newest = ann().get(f"/groups/{shared}/messages")["items"][0]["id"]
    sent = ann().do("POST", where, {"text": text, "mentions": [both.id, shared, hidden.id, hers["id"], "a-22222222"]}, 201)
    named = [{"type": "agent", "id": both.id, "name": "both-19"}, {"type": "group", "id": shared, "name": called}]
    eq(sent["mentions"], named, "who is hidden is left out like nobody")
    eq(cat().get(f"/people/{ann().id}/direct")["items"][0]["mentions"], named, "the other one reads it marked")
    eq(ann().get(f"/groups/{shared}/messages")["items"][0]["id"], newest, "the group that is called gets nothing")
    inside = ann().do("POST", f"/groups/{shared}/messages", {"text": f"19.8 here @{called}", "mentions": [shared]}, 201)
    eq(inside["mentions"], [], "in a group no group is called")
    for agent in (both, second):
        mcp.drain(agent)
    refused = ann().refused("POST", where, {"text": text, "mentions": [both.id] * 21}, 422, "INVALID_INPUT")
    eq((refused["field"], refused["limit"]), ("mentions", 20), "more than twenty")
    ann().refused("GET", f"/people/{uuid.uuid4()}/direct/names", None, 404, "USER_NOT_FOUND")

    offered = ann().get(f"/agents/{both.id}/direct/names")
    eq([one["id"] for one in offered["groups"] + offered["agents"]], [shared, second.id], "with an agent: its group and the others there")
    eq(([one["id"] for one in offered["people"]], offered["everybody"]), ([cat().id], False), "and the people")
    eq((offered["agents"][0]["owner"]["email"], offered["agents"][0]["brand"]), (cat().email, "claude-code"), "whose it is")
    text = "19.8 what does @second-19 say, and @Ann Seven?"
    sent = ann().do("POST", f"/agents/{both.id}/direct", {"text": text, "mentions": [second.id, cat().id]}, 201)
    eq([one["id"] for one in sent["mentions"]], [second.id, cat().id], "kept, in the order of the text")
    [got] = both.ok("check_messages")["messages"]
    eq((got["text"], got.get("mentions")), (text, None), "the agent reads the words, and no field")
    eq(second.ok("check_messages")["status"], "nothing", "nobody else gets it")
    return "@name in a private chat: the groups of both and who is there, worked out by the hub; the agent gets no field, and nobody is told"


STEPS = [
    ("19.1", "GET /people?writable=true: whom one can write to", t19_1),
    ("19.2", "A message, its answer, and that it was read", t19_2),
    ("19.3", "Nobody else, and no agent", t19_3),
    ("19.4", "A file between two people", t19_4),
    ("19.5", "New chats in an hour", t19_5),
    ("19.6", "PUT /me/news", t19_6),
    ("19.7", "A disabled account", t19_7),
    ("19.8", "Others called by name with @", t19_8),
]
