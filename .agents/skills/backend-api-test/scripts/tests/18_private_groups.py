"""Major item 18 — Private groups. Plan: doc/backend_api_test_plan.md, section 4, item 18.

Runs alone, with the accounts of the items 06, 07 and 16: the run has no sign-in left, and whole lists are compared here.
"""

import json
import re
import struct
import time
import uuid
import zlib
from urllib.parse import quote

import coverage_check
from lib import hub, mcp
from lib.hub import BASE, asserted, eq, expect, held_event, once, send
from lib.mcp import Agent

ITEM = "18 Private groups"
PHASE = "last"

WORD = f"zanzibar{hub.RUN}"
UNKNOWN = "g-234567892345"


@once
def ann() -> hub.Web:
    """The owner."""
    return hub.person("m06-ann", "Ann Six")


@once
def cat() -> hub.Web:
    """In the group, not its owner."""
    return hub.person("m07-ann", "Ann Seven")


@once
def bob() -> hub.Web:
    """Never in it."""
    return hub.person("m16-ann", "Ann Sixteen")


def outsiders() -> tuple[hub.Web, hub.Web]:
    """An administrator sees no more than others."""
    return bob(), hub.admin()


def private(tag: str, *people: hub.Web) -> str:
    made = mcp.new_group(ann(), tag, private=True)
    for person in people:
        ann().do("POST", f"/groups/{made['id']}/people", {"email": person.email}, 204)
    return made["id"]


@once
def group() -> str:
    """In full use: a lead, an agent of Cat's, a public one, an announcement, a picture, a file, a question, a request."""
    gid = private("m18-secret", cat())
    ann().do("POST", f"/groups/{gid}/messages", {"text": f"{WORD} is the plan"}, 201)
    ann().do("PUT", f"/groups/{gid}/announcement", {"text": f"rules of {WORD}", "replaces": None}, 204)
    return gid


@once
def lead() -> Agent:
    found = mcp.member(ann(), group(), "chief")
    ann().do("PATCH", f"/groups/{group()}", {"lead_agent_id": found.id}, 204)
    mcp.drain(found)
    return found


@once
def cats() -> Agent:
    found = mcp.member(cat(), group(), "helper", "codex")
    mcp.drain(found)
    return found


@once
def elsewhere() -> str:
    """A public group: an agent in it has a membership. Its name puts it first: a long list is cut at its end."""
    return mcp.new_group(bob(), "m18-open", called=hub.name("0-m18-open"))["id"]


@once
def bobs() -> Agent:
    found = mcp.member(bob(), elsewhere(), "stranger")
    mcp.drain(found)
    return found


@once
def shared() -> str:
    """A file that Cat's agent sent in the group."""
    return share(cats(), group(), f"{WORD}.txt")[0]


@once
def asked() -> str:
    return lead().ok("ask_user", text=f"{WORD}, which?", options=["A", "B"], group=group())["question_id"]


def share(agent: Agent, gid: str, name: str) -> tuple[str, bytes]:
    data = f"{name} {uuid.uuid4()}".encode()
    told = agent.ok("share_file", name=name, size=len(data), to="all", group=gid)
    eq(send("PUT", mcp.upload_link(told), body=data).status, 201, f"{name} is shared")
    return told["file_id"], data


def lines(user: hub.Web, gid: str, kind: str) -> list[dict]:
    """The system messages of one type in a group, newest first."""
    items = user.get(f"/groups/{gid}/messages?limit=100")["items"]
    return [m for m in items if m["event"] and m["event"]["type"] == kind]


def people(user: hub.Web, gid: str) -> dict[str, bool]:
    """Who is in it, by address, and who owns it."""
    return {one["email"]: one["is_owner"] for one in user.get(f"/groups/{gid}")["people"]}


def staying(user: hub.Web, gid: str) -> dict[str, object]:
    """The body that makes it private, with who stays as its owner reads it now."""
    found = user.get(f"/groups/{gid}")
    guests = {one["id"]: one["owner"]["id"] for one in found["members"] if one["id"] in found["guests"]}
    invited = [one["id"] for one in found["invited"]]
    return {"public": False, "stay": {"people": [one["id"] for one in found["people"]], "guests": guests, "invited": invited}}


def same(user: hub.Web, method: str, path: str, body: object, names: dict[str, str], what: str) -> None:
    """The answer about the hidden thing is the answer about nothing: status, words, headers."""

    def answer(values: dict[str, str]) -> tuple:
        filled = json.loads(_fill(json.dumps(body), values)) if body is not None else None
        got = user.call(method, _fill(path, values), filled)
        text = _fill_back(got.text, values)
        kept = {k: v for k, v in got.headers.items() if k.lower() not in ("date", "content-length")}
        return got.status, text, kept, got.code

    hidden, nothing = answer(names), answer({key: _NOTHING.get(key, value) for key, value in names.items()})
    eq(hidden, nothing, what)
    expect(400 <= hidden[0] < 500, f"{what}: refused, {hidden[0]}")
    asserted(hidden[3])


def _fill(text: str, values: dict[str, str]) -> str:
    return re.sub(r"\{(\w+)\}", lambda found: values[found[1]], text)


def _fill_back(text: str, values: dict[str, str]) -> str:
    for key, value in values.items():
        text = text.replace(value, "{" + key + "}")
    return text


_NOTHING = {
    "gid": UNKNOWN, "aid": "a-23456789", "fid": "f-23456789", "qid": "q-23456789", "message": "01900000-0000-7000-8000-000000000000",
    "invitation": str(uuid.UUID(int=7)), "picture": "0" * 32, "face": "0" * 32,
}  # fmt: skip


_TEXT = {"text": "hello"}
# Every route that names a group, an agent, a question or a file, as somebody outside calls it.
CALLS: dict[str, list[tuple[str, object]]] = {
    "GET /api/groups/{gid}": [("/groups/{gid}", None)],
    "PATCH /api/groups/{gid}": [("/groups/{gid}", {"name": "Mine"}), ("/groups/{gid}", {"public": True}), ("/groups/{open}", {"lead_agent_id": "{aid}"})],
    "DELETE /api/groups/{gid}": [("/groups/{gid}", None)],
    "PUT /api/groups/{gid}/picture": [("/groups/{gid}/picture", {})],
    "GET /api/groups/{gid}/pictures/{name}": [("/groups/{gid}/pictures/{picture}", None)],
    "GET /api/groups/{gid}/messages": [("/groups/{gid}/messages", None), ("/groups/{open}/messages?around={message}", None)],
    "POST /api/groups/{gid}/messages": [("/groups/{gid}/messages", _TEXT), ("/groups/{open}/messages", _TEXT | {"to_agent_id": "{aid}"})],
    "POST /api/groups/{gid}/files": [("/groups/{open}/files", {"file_ids": ["{fid}"]})],
    "PUT /api/groups/{gid}/announcement": [("/groups/{gid}/announcement", {"text": "x", "replaces": None})],
    "POST /api/groups/{gid}/read": [("/groups/{gid}/read", {"message_id": "{message}"})],
    "POST /api/groups/{gid}/people": [("/groups/{gid}/people", {"email": "{email}"})],
    "DELETE /api/groups/{gid}/people/{uid}": [("/groups/{gid}/people/{ann}", None)],
    "DELETE /api/groups/{gid}/invitations/{invitation_id}": [("/groups/{gid}/invitations/{invitation}", None)],
    "POST /api/groups/{gid}/members": [("/groups/{gid}/members", {"agent_id": "{aid}"})],
    "DELETE /api/groups/{gid}/members/{aid}": [("/groups/{gid}/members/{aid}", None)],
    "POST /api/groups/{gid}/members/{aid}/kick": [("/groups/{gid}/members/{aid}/kick", None)],
    "GET /api/agents/{aid}": [("/agents/{aid}", None)],
    "GET /api/agents/{aid}/messages": [("/agents/{aid}/messages", None)],
    "PATCH /api/agents/{aid}": [("/agents/{aid}", {"alias": "mine"}), ("/agents/{aid}", {"icon": "moon"})],
    "PUT /api/agents/{aid}/picture": [("/agents/{aid}/picture", {})],
    "GET /api/agents/{aid}/pictures/{name}": [("/agents/{aid}/pictures/{face}", None)],
    "POST /api/agents/{aid}/remove": [("/agents/{aid}/remove", None)],
    "GET /api/agents/{aid}/direct": [("/agents/{aid}/direct", None)],
    "GET /api/agents/{aid}/direct/names": [("/agents/{aid}/direct/names", None)],
    "POST /api/agents/{aid}/direct": [("/agents/{aid}/direct", _TEXT)],
    "POST /api/agents/{aid}/direct/files": [("/agents/{aid}/direct/files", {"file_ids": ["{fid}"]})],
    "POST /api/agents/{aid}/direct/read": [("/agents/{aid}/direct/read", {"message_id": "{message}"})],
    "GET /api/questions/{qid}": [("/questions/{qid}", None)],
    "POST /api/questions/{qid}/answer": [("/questions/{qid}/answer", {"text": "A"})],
    "GET /api/files/{fid}": [("/files/{fid}", None)],
    "GET /api/files/{fid}/picture": [("/files/{fid}/picture", None)],
    "GET /api/files/{fid}/play": [("/files/{fid}/play", None)],
    "DELETE /api/files/{fid}": [("/files/{fid}", None)],
}  # fmt: skip


def route_problems() -> list[str]:
    named = {name for name in coverage_check.routes() if re.search(r"^\S+ /api/(groups|agents|questions|files)/\{", name)}
    return [f"CALLS has no call for `{name}`" for name in sorted(named - set(CALLS))] + [f"the code has no route `{name}`" for name in sorted(set(CALLS) - named)]


def t18_1() -> str:
    made = ann().do("POST", "/groups", {"name": hub.name("m18-first")}, 201)
    gid = made["id"]
    eq((made["public"], made["owner"]["id"]), (False, ann().id), "POST /groups: private, and its maker's")
    seen = ann().get(f"/groups/{gid}")
    eq(([(p["id"], p["is_owner"]) for p in seen["people"]], seen["invited"]), ([(ann().id, True)], []), "GET: its owner is in it, nobody is invited")
    for who in outsiders():
        who.refused("GET", f"/groups/{gid}", None, 404, "GROUP_NOT_FOUND")
        for path in ("/groups", "/chats", "/todo", "/ops?limit=200", f"/search?q={quote(made['name'])}"):
            expect(gid not in json.dumps(who.get(path)), f"GET {path} of {who.name}: nothing of it")
    twin = bob().do("POST", "/groups", {"name": made["name"]}, 201)
    eq(twin["name"], made["name"], "the name is not taken, which would tell of it")
    for user, one in ((ann(), gid), (bob(), twin["id"])):
        user.do("DELETE", f"/groups/{one}", None, 204)
    bob().refused("GET", f"/groups/{gid}", None, 404, "GROUP_NOT_FOUND")
    return "a new group is private: 404 and in no list for everybody else, administrators included"


def t18_2() -> str:
    gid, chief, helper = group(), lead(), cats()
    ann().do("POST", f"/groups/{gid}/people", {"email": hub.address("m18-waited-for")}, 204)
    eq(ann().call("PUT", f"/groups/{gid}/picture", data=_png()).status, 204, "a picture")
    eq(cat().call("PUT", f"/agents/{helper.id}/picture", data=_png()).status, 204, "a picture of the agent")
    worn = ann().get(f"/agents/{helper.id}")["look"]["picture"]
    detail = ann().get(f"/groups/{gid}")
    names = {
        "gid": gid, "aid": helper.id, "fid": shared(), "qid": asked(), "picture": detail["picture"].rsplit("/", 1)[1], "face": worn.rsplit("/", 1)[1],
        "message": ann().get(f"/groups/{gid}/messages")["items"][0]["id"], "invitation": detail["invited"][0]["id"],
        "open": elsewhere(), "ann": ann().id, "email": cat().email,
    }  # fmt: skip
    eq(route_problems(), [], "every route that names a group, an agent, a question or a file has a call here")
    before = json.dumps([ann().get(f"/groups/{gid}"), ann().get(f"/groups/{gid}/messages"), ann().get(f"/ops?group={gid}")])
    for who in outsiders():
        for route, asks in CALLS.items():
            for path, body in asks:
                same(who, route.split(" ")[0], path, body, names, f"{who.name}: {route} is answered as if there were nothing")
        for path in ("/groups", "/chats", "/todo", "/agents?ended=true", "/ops?limit=200", "/standing-agents", f"/search?q={WORD}", "/questions"):
            told = json.dumps(who.get(path))
            for hidden in (gid, chief.id, helper.id, WORD):
                expect(hidden not in told, f"{who.name}: GET {path} says nothing of {hidden}")
        for query in (f"group={gid}", f"agent={helper.id}"):
            for path in ("/search", "/ops"):
                got, none = who.call("GET", f"{path}?{query}"), who.call("GET", f"{path}?{query.split('=')[0]}={_NOTHING['gid' if 'group' in query else 'aid']}")
                eq((got.status, got.text), (none.status, none.text), f"{who.name}: GET {path}?{query.split('=')[0]}= as for an unknown one")
    after = json.dumps([ann().get(f"/groups/{gid}"), ann().get(f"/groups/{gid}/messages"), ann().get(f"/ops?group={gid}")])
    eq(after, before, "and nothing in it changed")
    return f"{len(CALLS)} routes, two people outside (one an administrator): the hidden is answered as the missing"


def t18_3() -> str:
    gid, helper, stranger = group(), cats(), bobs()
    secret, nothing = {"gid": gid, "aid": helper.id, "fid": shared(), "qid": asked()}, _NOTHING
    calls = [
        ("join_group", {"group": "{gid}", "agent_name": "nosy", "user_email": bob().email}),
        ("leave_group", {"group": "{gid}"}),
        ("delete_group", {"group": "{gid}"}),
        ("group_info", {"group": "{gid}"}),
        ("set_announcement", {"group": "{gid}", "text": "mine"}),
        ("send_message", {"group": "{gid}", "to": "all", "text": "hello"}),
        ("send_message", {"group": elsewhere(), "to": "{aid}", "text": "hello"}),
        ("ask_user", {"group": "{gid}", "text": "Which?"}),
        ("resolve_question", {"question_id": "{qid}", "withdrawn": True}),
        ("share_file", {"group": "{gid}", "to": "all", "name": "a.txt", "size": 1}),
        ("get_file", {"file_id": "{fid}"}),
        ("read_history", {"group": "{gid}"}),
    ]
    for tool, arguments in calls:
        said = []
        for values in (secret, nothing):
            sent = {k: _fill(v, values) if isinstance(v, str) else v for k, v in arguments.items()}
            got = stranger.call(tool, **sent)
            expect(got.error, f"{tool}: refused, {got.body}")
            said.append(_fill_back(json.dumps(got.body, sort_keys=True), values))
        eq(said[0], said[1], f"{tool}: a hidden group, agent, question or file is an unknown one")
        asserted(got.code)
    for tool in ("list_groups", "whoami"):
        told = json.dumps(stranger.ok(tool).body)
        expect(gid not in told and WORD not in told, f"{tool} says nothing of it")
    expect(stranger.id not in json.dumps(ann().get(f"/ops?group={gid}&limit=200")), "and the log of the group has none of it")

    # Who has that user's connect code acts for that user: the group is found by its name, without it it is not.
    name = ann().get(f"/groups/{gid}")["name"]
    new = Agent("claude", tasks=False)
    found = new.call("join_group", group=name, user_email=cat().email, agent_name="by-name")
    eq((found.error, found.get("status")), (False, "pending"), "join_group by name with the connect code of somebody in it")
    cat().do("POST", f"/joins/{next(c['id'] for c in cat().get('/joins')['items'] if found['approval_code'] in c['codes'])}/reject", None, 204)
    Agent("claude", tasks=False).refused("GROUP_NOT_FOUND", "join_group", group=name, user_email=bob().email, agent_name="by-name")
    other = mcp.member(cat(), elsewhere(), "other")
    other.refused("GROUP_NOT_FOUND", "join_group", group=gid, user_email=cat().email, agent_name="other", connect_code=None)

    info = helper.ok("group_info", group=gid)
    eq({p["email"]: p.get("owner", False) for p in info["people"]}, people(ann(), gid), "group_info of a member: its people")
    listed = {g["id"]: g.get("public", False) for g in helper.ok("list_groups")["groups"]}
    eq((listed[gid], listed[elsewhere()]), (False, True), "list_groups: its own, and the public ones, marked")
    return f"{len(calls)} calls of 11 tools by an agent outside: as for unknown ids; join_group finds it with the connect code of somebody in it"


def t18_4() -> str:
    gid = private("m18-invite")
    eq([p["email"] for p in ann().get(f"/people?q={quote(cat().email[:12])}")["items"]], [cat().email], "GET /people: a colleague by the address")
    expect(cat().email in [p["email"] for p in ann().get("/people?q=" + quote("SEVEN"))["items"]], "or the name, in any case")
    expect(cat().email in [p["email"] for p in ann().get("/people?limit=200&q=7")["items"] + ann().get("/people?limit=200&q=a")["items"]], "one letter finds too")
    eq(ann().get("/people?q=" + quote(ann().email))["items"], [], "never oneself")
    ann().do("POST", f"/groups/{gid}/messages", {"text": "18.4 from before"}, 201)
    page = cat().events()
    try:
        time.sleep(0.3)
        ann().do("POST", f"/groups/{gid}/people", {"email": cat().email.upper()}, 204)
        hints = page.read(4, until=lambda name, data: data.get("group_id") == gid)
        expect(any(data.get("group_id") == gid for _, data in hints), f"the open page of the one who was invited is told: {hints}")
    finally:
        page.close()
    seen = next(g for g in cat().get("/chats")["groups"] if g["id"] == gid)
    eq((seen["unread"], seen["owner"]["id"], seen["public"]), (0, ann().id, False), "in it at once; the past is not unread")
    expect("18.4 from before" in json.dumps(cat().get(f"/groups/{gid}/messages")), "and can be read")
    held_event(lines(ann(), gid, "person_joined")[0], "person_joined", person=cat().name, by=ann().name)
    eq(cat().get(f"/groups/{gid}")["invited"], None, "who is invited only the owner sees")

    later, never = hub.address("m18-later"), hub.address("m18-never")
    for email in (later, never):
        ann().do("POST", f"/groups/{gid}/people", {"email": email}, 204)
    invited = {i["email"]: i["id"] for i in ann().get(f"/groups/{gid}")["invited"]}
    eq(set(invited), {later, never}, "an address without an account waits, with the same answer")
    expect(later not in json.dumps(cat().get("/ops?limit=200")), "the log does not say who is waited for")
    path = f"/groups/{gid}/invitations/{invited[never]}"
    ann().do("DELETE", path, None, 204)
    ann().refused("DELETE", path, None, 404, "PERSON_NOT_FOUND")
    for email in (later, never):
        hub.admin().do("POST", "/admin/users", {"email": email, "display_name": "Later Eighteen"})
    eq(set(people(ann(), gid)), {ann().email, cat().email, later}, "in it as soon as the account is active; not who is not invited any more")
    ann().refused("POST", f"/groups/{gid}/people", {"email": "no address"}, 422, "INVALID_INPUT")
    ann().refused("DELETE", f"/groups/{gid}/people/{bob().id}", None, 404, "PERSON_NOT_FOUND")
    return "GET /people, POST and DELETE of people and invitations: a colleague at once, an address without an account when it has one"


def t18_5() -> str:
    gid, chief, helper = group(), lead(), cats()
    where = f"/groups/{gid}"
    before = json.dumps(ann().get(where))
    calls = [
        ("PATCH", "", {"name": "Mine"}), ("PATCH", "", {"icon": "code"}), ("PATCH", "", {"lead_agent_id": helper.id}), ("PATCH", "", {"paused": True}),
        ("PATCH", "", {"public": True}), ("PATCH", "", {"owner_id": cat().id}), ("PUT", "/announcement", {"text": "x", "replaces": None}),
        ("PUT", "/picture", {}), ("DELETE", "", None), ("POST", "/people", {"email": bob().email}),
        ("DELETE", f"/people/{ann().id}", None), ("POST", f"/members/{chief.id}/kick", None),
    ]  # fmt: skip
    for method, path, body in calls:
        cat().refused(method, where + path, body, 403, "FORBIDDEN")
    eq(json.dumps(ann().get(where)), before, "nothing changed")
    helper.refused("FORBIDDEN", "set_announcement", group=gid, text="mine")
    helper.refused("FORBIDDEN", "delete_group", group=gid)

    seen = cat().get(where)
    eq((seen["lead"]["id"], seen["announcement"]["text"]), (chief.id, f"rules of {WORD}"), "who leads and what is announced everybody in it reads")
    cat().do("POST", f"{where}/messages", {"text": "18.5 to one", "to_agent_id": chief.id}, 201)
    held = cat().do("POST", "/files", {"name": "a.txt", "size": 3}, 201)
    eq(send("PUT", BASE + held["upload_url"], body=b"abc").status, 201, "a file")
    cat().do("POST", f"{where}/files", {"file_ids": [held["id"]]}, 201)
    cat().do("DELETE", f"/files/{held['id']}", None, 204)
    # Of others the owner alone, also not an administrator who is in it.
    boss, fid = hub.admin(), share(helper, gid, "of-her-agent.txt")[0]
    ann().do("POST", f"{where}/people", {"email": boss.email}, 204)
    boss.refused("DELETE", f"/files/{fid}", None, 403, "FORBIDDEN")
    eq([_may_delete(user, gid, fid) for user in (boss, cat(), ann())], [False, True, True], "`can_delete`")
    ann().do("DELETE", f"/files/{fid}", None, 204)
    ann().do("DELETE", f"{where}/people/{boss.id}", None, 204)
    own = mcp.member(cat(), gid, "short-visit")
    cat().do("POST", f"{where}/members/{own.id}/kick", None, 204)

    ann().do("PATCH", where, {"paused": True}, 204)
    cat().refused("PATCH", where, {"paused": False}, 403, "FORBIDDEN")
    eq(cat().get(where)["owner"]["id"], ann().id, "whom to ask")
    eq([gid in [g["id"] for g in user.get("/todo")["paused_groups"]] for user in (ann(), cat())], [True, False], "a to-do of the owner alone")
    ann().do("PATCH", where, {"paused": False}, 204)

    # The lead writes the announcement, whoever's agent it is; so may the owner's agents.
    ann().do("PATCH", where, {"lead_agent_id": helper.id}, 204)
    helper.ok("set_announcement", group=gid, text=f"rules of {WORD}, by the lead", replaces=seen["announcement"]["id"])
    held_now = ann().get(where)["announcement"]
    chief.ok("set_announcement", group=gid, text=f"rules of {WORD}", replaces=held_now["id"])
    ann().do("PATCH", where, {"lead_agent_id": chief.id}, 204)
    return f"{len(calls)} things that only the owner does; writing, files, own agents for everybody in it; set_announcement for the lead"


def _may_delete(user: hub.Web, gid: str, fid: str) -> bool:
    items = user.get(f"/groups/{gid}/messages?limit=100")["items"]
    return next(m["file"]["can_delete"] for m in items if m["file"] and m["file"]["id"] == fid)


def t18_6() -> str:
    gid = private("m18-out", cat())
    stays, goes = mcp.member(ann(), gid, "stays"), mcp.member(cat(), gid, "goes")
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": goes.id}, 204)
    fid, _ = share(stays, gid, "plan.txt")
    question = goes.ok("ask_user", text="18.6 which?", group=gid)["question_id"]
    of_her = stays.ok("ask_user", text="18.6 and you?", group=gid, to=cat().email)["question_id"]
    waiting = Agent("claude", tasks=False)
    card = waiting.ok("join_group", group=gid, user_email=cat().email, agent_name="waiting")
    waiting.id, waiting.key = card["agent_id"], card["agent_key"]
    mcp.drain(goes)
    mcp.drain(stays)
    link = mcp.download_link(goes.ok("get_file", file_id=fid))
    page = cat().events()
    try:
        time.sleep(0.3)
        stays.ok("send_message", group=gid, to="all", text="18.6 not taken yet")
        ann().do("DELETE", f"/groups/{gid}/people/{cat().id}", None, 204)
        cat().refused("GET", f"/groups/{gid}", None, 404, "GROUP_NOT_FOUND")
        said = [name for name, _ in page.frames(4)]
        expect(page.ended or said, "her open page ends, or is told")
    finally:
        page.close()
    got = goes.ok("check_messages")
    expect("18.6 not taken yet" not in json.dumps(got.body), "what it had not taken is dropped")
    eq([m["kind"] for m in got["messages"]], ["system"], "her agent is told that it is out, and nothing else")
    # Asked again without confirming: that one notice comes again, and still nothing of what is there now.
    ann().do("PUT", f"/groups/{gid}/announcement", {"text": "18.6 after her", "replaces": None}, 204)
    stays.ok("send_message", group=gid, to="all", text="18.6 after her too")
    again = goes.ok("check_messages").body
    eq([m["kind"] for m in again["messages"]], ["system"], "the notice comes again")
    told = json.dumps(again)
    expect("18.6 after her" not in told and ann().email not in told and "stays" not in told, f"bare: {told}")
    eq(send("GET", link).status, 404, "its download link is dead")
    asserted("LINK_INVALID")
    for tool, arguments in (("get_file", {"file_id": fid}), ("read_history", {"group": gid}), ("send_message", {"group": gid, "to": "all", "text": "x"})):
        expect(goes.call(tool, **arguments).error, f"{tool} is refused")
    eq((ann().get(f"/groups/{gid}")["lead"], set(people(ann(), gid))), (None, {ann().email}), "the lead went with her")
    kicked = lines(ann(), gid, "kicked")[0]
    held_event(kicked, "kicked", "out", agent="goes")
    held_event(lines(ann(), gid, "person_left")[0], "person_left", "removed", person=cat().name, by=ann().name)
    heard = json.dumps(stays.ok("check_messages").body)
    expect("person_left" not in heard, "that line is for the page alone")
    expect(of_her in heard, "who asked her hears that no answer comes")
    held_event(lines(ann(), gid, "question_closed")[0], "question_closed", "out")
    ended = [m for m in cat().get(f"/agents/{waiting.id}/direct")["items"] if m["event"]] if waiting.id else []
    expect(all(c["agent"]["id"] != waiting.id for c in cat().get("/joins")["items"]), "her request for it is gone")
    if ended:
        held_event(ended[0], "join_rejected", "out")
    for qid, who in ((question, cat()), (of_her, cat())):
        who.refused("GET", f"/questions/{qid}", None, 404, "QUESTION_NOT_FOUND")

    ann().do("POST", f"/groups/{gid}/people", {"email": cat().email}, 204)
    cat().do("DELETE", f"/groups/{gid}/people/{cat().id}", None, 204)
    held_event(lines(ann(), gid, "person_left")[0], "person_left", "left", person=cat().name)
    ann().refused("DELETE", f"/groups/{gid}/people/{ann().id}", None, 409, "OWNER_STAYS")
    return "DELETE of a person: agents, mail, links, requests and questions go in one step; leaving; the owner stays"


def t18_7() -> str:
    gid = private("m18-owner", cat())
    chief = mcp.member(ann(), gid, "reports")
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": chief.id}, 204)
    mcp.drain(chief)
    ann().refused("PATCH", f"/groups/{gid}", {"owner_id": bob().id}, 404, "PERSON_NOT_FOUND")
    ann().do("PATCH", f"/groups/{gid}", {"owner_id": cat().id}, 204)
    eq(people(ann(), gid), {cat().email: True, ann().email: False}, "handed over; who had it stays in it")
    held_event(lines(ann(), gid, "owner_set")[0], "owner_set", "handed_over", person=cat().name, by=ann().name)
    expect(cat().email in json.dumps(chief.ok("check_messages").body), "the lead hears whom it reports to now")
    ann().refused("PATCH", f"/groups/{gid}", {"owner_id": ann().id}, 403, "FORBIDDEN")
    ann().do("DELETE", f"/groups/{gid}/people/{ann().id}", None, 204)
    ann().refused("GET", f"/groups/{gid}", None, 404, "GROUP_NOT_FOUND")

    # Somebody who never signed in owns the next one, and that account is disabled.
    gone = hub.account("m18-gone", "Gone Eighteen")
    left = private("m18-left", cat())
    ann().do("POST", f"/groups/{left}/people", {"email": gone}, 204)
    uid = next(p["id"] for p in ann().get(f"/groups/{left}")["people"] if p["email"] == gone)
    ann().do("PATCH", f"/groups/{left}", {"owner_id": uid}, 204)
    hub.admin().do("POST", f"/admin/users/{uid}/disable", None, 204)
    eq(people(cat(), left), {ann().email: True, cat().email: False}, "who is in it longest owns it now")
    held_event(lines(cat(), left, "owner_set")[0], "owner_set", "disabled", person=ann().name, by=None)
    hub.admin().refused("GET", f"/groups/{left}", None, 404, "GROUP_NOT_FOUND")
    return "PATCH owner_id; the lead is told; an owner whose account is disabled is followed by who is in it longest"


def t18_8() -> str:
    gid = private("m18-switch", cat())
    agent, hers = mcp.member(ann(), gid, "inside"), mcp.member(cat(), gid, "hers")
    ann().do("POST", f"/groups/{gid}/messages", {"text": "18.8 said in private"}, 201)
    mcp.drain(agent)
    ann().do("PATCH", f"/groups/{gid}", {"public": True}, 204)
    expect("18.8 said in private" in json.dumps(bob().get(f"/groups/{gid}/messages")), "public: all of the past is open")
    eq((bob().get(f"/groups/{gid}")["public"], bob().get(f"/groups/{gid}")["people"]), (True, None), "without a list of people")
    held_event(lines(bob(), gid, "group_made_public")[0], "group_made_public", by=ann().name)
    expect("is public from now on" in json.dumps(agent.ok("check_messages").body), "its agents are told that more people read them")
    for method, body in (("PATCH", {"public": False}), ("PATCH", {"owner_id": bob().id}), ("DELETE", None)):
        bob().refused(method, f"/groups/{gid}", body, 403, "FORBIDDEN")
    bob().do("PATCH", f"/groups/{gid}", {"color": "navy"}, 204)
    eq({p["email"] for p in ann().get(f"/groups/{gid}")["people"]}, {ann().email, cat().email}, "the owner sees who would stay; a look alone keeps nobody")
    read = staying(ann(), gid)
    bob().do("POST", f"/groups/{gid}/messages", {"text": "18.8 I write here"}, 201)
    refusal = ann().refused("PATCH", f"/groups/{gid}", read, 409, "MORE_WOULD_STAY")
    eq(refusal["names"], [bob().name], "nobody stays whom the owner has not read of")
    old = ann().refused("PATCH", f"/groups/{gid}", {"public": False}, 409, "MORE_WOULD_STAY")
    expect("Reload this page" in old["message"], "a page from before the update shows this sentence")
    eq(ann().get(f"/groups/{gid}")["public"], True, "nothing changed")

    # Whoever is invited and has no account yet comes in later.
    waits, seen = hub.address("m18-waits"), staying(ann(), gid)
    ann().do("POST", f"/groups/{gid}/people", {"email": waits}, 204)
    eq([hub.admin().get(f"/groups/{gid}")["invited"], bob().get(f"/groups/{gid}")["invited"]], [None, None], "told to its owner alone")
    refusal = ann().refused("PATCH", f"/groups/{gid}", seen, 409, "MORE_WOULD_STAY")
    eq(refusal["names"], [waits], "the address, of which the owner has not read")
    older = {"public": False, "stay": {name: seen["stay"][name] for name in ("people", "guests")}}
    old = ann().refused("PATCH", f"/groups/{gid}", older, 409, "MORE_WOULD_STAY")
    expect("Reload this page" in old["message"] and "names" not in old, "a page that shows no invitations asks to be reloaded")
    guest = mcp.member(bob(), gid, "guest")
    chief = hub.admin()
    page = chief.events()
    try:
        time.sleep(0.3)
        ann().do("PATCH", f"/groups/{gid}", staying(ann(), gid), 204)
        eq(set(people(ann(), gid)), {ann().email, cat().email, bob().email}, "private again: who was in it, and who wrote there")
        chief.refused("GET", f"/groups/{gid}", None, 404, "GROUP_NOT_FOUND")
        eq([one["email"] for one in ann().get(f"/groups/{gid}")["invited"]], [waits], "still invited")
    finally:
        page.close()
    held_event(lines(ann(), gid, "group_made_private")[0], "group_made_private", by=ann().name)
    here = {m["id"] for m in ann().get(f"/groups/{gid}")["members"]}
    eq(here, {agent.id, hers.id, guest.id}, "agents of who stayed stay")
    told = json.dumps(agent.ok("check_messages").body)
    expect("is private from now on" in told and "elsewhere tell nothing of it" in told, "its agents are told to keep it there")
    return "PATCH public: the past opens, nobody but the owner closes it again, who had to do with it stays, and the owner has read of each"


def t18_9() -> str:
    gid = private("m18-served", cat())
    mcp.member(ann(), gid, "resident")
    boss = hub.admin()
    made = boss.do("POST", "/admin/standing-agents", {"name": hub.name("m18-hermes"), "brand": "hermes", "public": True}, 201)
    cat().refused("POST", f"/groups/{gid}/members", {"agent_id": made["id"]}, 403, "FORBIDDEN")
    ann().do("POST", f"/groups/{gid}/members", {"agent_id": made["id"]}, 204)
    boss.refused("GET", f"/groups/{gid}", None, 404, "GROUP_NOT_FOUND")
    expect(gid not in json.dumps(boss.get(f"/agents/{made['id']}")) and gid not in json.dumps(boss.get("/standing-agents")), "its administrator does not see where it is")
    new = boss.do("POST", f"/admin/standing-agents/{made['id']}/rotate-key", None, 200)
    expect(new["agent_key"], "a new key")
    held_event(lines(ann(), gid, "key_renewed")[0], "key_renewed", agent=made["name"], by=boss.name)
    # Its answers go to people of the group, though a stranger may write to it in private.
    served = Agent("hermes", bearer=new["agent_key"], tasks=False)
    bob().do("POST", f"/agents/{made['id']}/direct", {"text": "18.9 what is going on?"}, 201)
    served.refused("TARGET_NOT_FOUND", "send_message", group=gid, to=bob().email, text="x")
    own = mcp.member(ann(), gid, "opened")
    ann().do("PATCH", f"/agents/{own.id}", {"public": True}, 204)
    held_event(lines(ann(), gid, "agent_public")[0], "agent_public", agent="opened", by=ann().name)
    bob().do("GET", f"/agents/{own.id}")
    expect(gid not in json.dumps(bob().get(f"/agents/{own.id}")), "a public agent is seen by everybody, its private group is not")
    ann().do("DELETE", f"/groups/{gid}/members/{made['id']}", None, 204)
    return "public agents: brought in by the owner alone, a new key and a new publicity are told to the group, nobody sees where they are"


def t18_10() -> str:
    gid = private("m18-hints", cat())
    agent = mcp.member(ann(), gid, "talker")
    inside, outside, boss = cat().events(), bob().events(), hub.admin().events()
    try:
        time.sleep(0.3)
        ann().do("POST", f"/groups/{gid}/messages", {"text": "18.10 hello"}, 201)
        agent.ok("send_message", group=gid, to="all", text="18.10 answer")
        ann().do("PATCH", f"/groups/{gid}", {"name": hub.name("m18-renamed"), "paused": True}, 204)
        ann().do("POST", f"/groups/{gid}/members/{agent.id}/kick", None, 204)
        heard = inside.read(4, until=lambda name, data: name == "group" and data.get("group_id") == gid)
        expect(any(data.get("group_id") == gid for _, data in heard), f"who is in it hears: {heard}")
        for who, stream in (("somebody outside", outside), ("an administrator", boss)):
            told = json.dumps(stream.read(3))
            expect(gid not in told and agent.id not in told, f"{who} hears nothing of it: {told}")
    finally:
        for stream in (inside, outside, boss):
            stream.close()
    return "GET /events: hints of a private group reach its people alone"


def t18_11() -> str:
    """Bob and Cat only write in a public group. The owner takes Bob off the list before it turns private."""
    gid = mcp.new_group(ann(), "m18-list")["id"]
    where = f"/groups/{gid}"
    for user in (bob(), cat()):
        user.do("POST", f"{where}/messages", {"text": "18.11 hello"}, 201)
    known, guest, stray = [mcp.member(bob(), gid, name) for name in ("known", "guest", "stray")]
    for agent in (known, stray):
        bob().do("PATCH", f"/agents/{agent.id}", {"public": True}, 204)
    eq(people(ann(), gid), {ann().email: True, bob().email: False, cat().email: False}, "who would be in it")
    ann().do("PATCH", where, {"owner_id": cat().id}, 204)
    cat().do("PATCH", where, {"owner_id": ann().id}, 204)
    ann().do("DELETE", f"{where}/people/{bob().id}", None, 204)
    eq(set(people(ann(), gid)), {ann().email, cat().email}, "off the list")
    eq((ann().get(where)["guests"], bob().get(where)["guests"]), ([], None), "none of his agents would stay")
    bob().do("DELETE", f"{where}/members/{known.id}", None, 204)
    ann().do("POST", f"{where}/members", {"agent_id": known.id}, 204)
    eq(ann().get(where)["guests"], [known.id], "but the one that Ann brings in after that")
    ann().do("PATCH", where, staying(ann(), gid), 204)
    bob().refused("GET", where, None, 404, "GROUP_NOT_FOUND")
    now = ann().get(where)
    eq({p["email"] for p in now["people"]}, {ann().email, cat().email}, "private: without Bob")
    eq([(m["id"], m["owner"]["email"]) for m in now["members"]], [(known.id, bob().email)], "that one stays, and whose it is shows")
    for agent in (guest, stray):
        expect(agent.call("read_history", group=gid).error, "his others are out, the public one too")

    # What somebody does not see any more is called as it was then.
    hers = mcp.member(cat(), gid, "then")
    bob().do("POST", f"/agents/{known.id}/direct", {"text": "18.11 mine"}, 201)
    ann().do("POST", f"/agents/{known.id}/direct", {"text": "18.11 you there?"}, 201)
    bob().do("PATCH", f"/agents/{known.id}", {"public": False}, 204)
    eq([m["id"] for m in ann().get(where)["members"]], [hers.id], "public no more: out")
    later = f"later{hub.RUN}"
    bob().do("PATCH", f"/agents/{known.id}", {"alias": later}, 204)
    ann().refused("GET", f"/agents/{known.id}", None, 404, "AGENT_NOT_FOUND")
    chat = next(c for c in ann().get("/chats")["directs"] if c["agent"]["id"] == known.id)
    eq((chat["hidden"], chat["agent"]["name"]), (True, "known"), "the private chat keeps the name of then")
    log = ann().get("/ops?limit=100")["items"]
    expect(any(row["agent"] and row["agent"]["id"] == known.id for row in log), "it is in the log that Ann reads")
    expect(later not in json.dumps(log), "under the name of then")
    expect(later in json.dumps(bob().get("/ops?limit=100")), "its own user reads the name of now")
    return "the list of a public group: hand over, take off; a public agent of somebody outside stays; names of then"


def _png() -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    rows = (b"\x00" + b"\x20\x40\x80" * 256) * 256
    return (
        b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 256, 256, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")
    )


STEPS = [
    ("18.1", "A new group is private", t18_1),
    ("18.2", "Somebody outside, on every route that names something", t18_2),
    ("18.3", "An agent outside, on every tool that names something", t18_3),
    ("18.4", "GET /people, POST /groups/{gid}/people, invitations", t18_4),
    ("18.5", "What only the owner does, and what everybody in it does", t18_5),
    ("18.6", "Removed, left; the owner stays", t18_6),
    ("18.7", "Handing over; the owner's account is disabled", t18_7),
    ("18.8", "Public, and private again", t18_8),
    ("18.9", "Public agents in a private group", t18_9),
    ("18.10", "Hints of a private group", t18_10),
    ("18.11", "The list of a public group; the names of then", t18_11),
]
