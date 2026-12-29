"""Major item 04 — joining and approval (architecture section 3). Plan: section 4, item 04.

A join carries the connect code of the user it names (`Agent.call` fills it in); `connect_code=None` is a caller that has none.
"""

import json
import random
import re
import time
import uuid

from lib import hub, mcp
from lib.hub import eq, expect, once, spawn, wait_for
from lib.mcp import NOBODYS, PAGE, Agent

ITEM = "04 Joining and approval"

CODE = re.compile(r"[2-9A-HJKMNP-Z]{3}-[2-9A-HJKMNP-Z]{3}")


@once
def ann() -> hub.Web:
    return hub.person("m04-ann", "Ann Four")


@once
def bob() -> hub.Web:
    return hub.person("m04-bob", "Bob Four")


@once
def group() -> dict:
    return mcp.new_group(ann(), "m04-joining")


@once
def waiting_address() -> str:
    """An account that nobody approved yet."""
    return hub.sign_in(hub.address("m04-pending")).email


def ask(user: hub.Web, group_ref: str, name: str, agent: Agent | None = None, **more) -> tuple[Agent, mcp.Told]:
    """A join request that is not decided yet."""
    agent = agent or Agent("claude", tasks=False)
    got = agent.call("join_group", group=group_ref, user_email=user.email, agent_name=name, **more)
    expect(not got.error and got["status"] == "pending", f"join_group of {name}: {got.body}")
    agent.id, agent.key, agent.name = got["agent_id"], got["agent_key"], mcp.asks(got)["name"]
    return agent, got


def card_of(user: hub.Web, code: str) -> dict | None:
    return next((c for c in user.get("/joins?status=pending")["items"] if code in c["codes"]), None)


def turn_down(user: hub.Web, *asked: mcp.Told) -> None:
    for one in asked:
        user.do("POST", f"/joins/{card_of(user, one['approval_code'])['id']}/reject", None, 204)


def t4_1() -> str:
    gid, name = group()["id"], group()["name"]
    by_id, asked = ask(ann(), gid, "by-id")
    card = card_of(ann(), asked["approval_code"])
    eq((card["kind"], card["group"], card["new_group_name"]), ("join", {"id": gid, "name": name}, None), "the card")
    eq(card["agent"], {"id": by_id.id, "name": "by-id", "brand": "claude-code"}, "who asks")
    eq((card["approved_before"], card["duplicates"]), (False, 0), "what the hub knows")
    ann().do("POST", f"/joins/{card['id']}/approve", {"code": asked["approval_code"]}, 204)
    first = by_id.ok("check_messages")
    expect(
        any("joined" in text and by_id.id in text and "approved by Ann Four" in text for text in first.texts),
        f"the agent is told through its inbox: {first.texts}",
    )
    eq(first["messages"][0]["from"], {"type": "system", "name": "Anser"}, "by the hub, not as a user's words")
    # From here on its user may say "anser": the rule stands in its own copy, after the news, and nowhere else.
    news = next(text for text in first.texts if "joined" in text)
    rule = news.find("「雁書」")
    expect(
        rule > news.index("approved by Ann Four") and "send_message here" in news[rule:],
        f"its own approval ends with what the trigger words mean: {news}",
    )
    stored = next(
        m["text"] for m in ann().get(f"/groups/{gid}/messages?limit=50")["items"]
        if m["kind"] == "system" and m["event"]["type"] == "joined" and m["event"]["agent"] == "by-id"
    )  # fmt: skip
    expect("「雁書」" not in stored and "send_message here" not in stored, f"the stored message is the news alone: {stored}")
    expect(news.startswith(stored), f"its own copy is the stored message with the rule behind it: {news}")
    # The approval made its key good: this very result brings the command that saves it, as fields of the hub's own.
    at = list(first.body).index("agent_key")
    eq(list(first.body)[at + 1 : at + 3], ["save_with", "save_note"], "beside the key")
    expect(mcp.save_command(first) and by_id.key not in first["save_with"], "the save command, without the key")
    expect(not any("save_with" in text or "/files/key/" in text for text in [*first.texts, stored]), "and in no message's text")
    expect(first["next"].startswith("First run save_with"), f"it asked while at work, so the save comes first: {first['next']}")
    by_id.ok("check_messages", last_seen=first.last_no)
    members = {m["id"]: m for m in ann().get(f"/groups/{gid}")["members"]}
    eq(
        (members[by_id.id]["name"], members[by_id.id]["owner"]["email"]),
        ("by-id", ann().email),
        "it is a member, its owner the approver",
    )
    eq(card_of(ann(), asked["approval_code"]), None, "the card is gone")

    by_name, asked = ask(ann(), name.upper(), "by-name")
    eq(mcp.asks(asked)["group"], gid, "a name finds the group, whatever its case")
    mcp.approve(ann(), asked["approval_code"])
    eq(by_name.ok("whoami")["groups"][0]["status"], "active", "approved")
    others = [text for text in by_id.ok("check_messages").texts if by_name.id in text]
    expect(others and "「雁書」" not in "".join(others), f"a member that was there before reads the news without the rule: {others}")
    for row in ann().get(f"/ops?agent={by_id.id}&limit=10")["items"]:
        expect("code" not in json.dumps(row["detail"]) and asked["approval_code"] not in json.dumps(row), "the log holds no code")
    return "join by id and by name; the tap approves; the agent reads it in its inbox, with the trigger words in its own copy and save_with beside its key"


def t4_2() -> str:
    gid = group()["id"]
    (_, first), (_, second) = ask(ann(), gid, "codes-one"), ask(ann(), gid, "codes-two")
    cards = [card_of(ann(), first["approval_code"]), card_of(ann(), second["approval_code"])]
    for card, asked in zip(cards, (first, second), strict=True):
        eq(len(card["codes"]), 3, "three codes")
        eq(len(set(card["codes"])), 3, "all different")
        expect(all(CODE.fullmatch(code) for code in card["codes"]), f"all of one shape: {card['codes']}")
        expect(asked["approval_code"] in card["codes"], "the agent's own among them")
        expect("code" not in card and "real" not in json.dumps(card), "nothing on the card says which one")
    expect(not set(cards[0]["codes"]) & set(cards[1]["codes"]), "the made-up ones belong to their request")
    for _ in range(3):
        again = [card_of(ann(), first["approval_code"])["codes"], card_of(ann(), second["approval_code"])["codes"]]
        eq(again, [cards[0]["codes"], cards[1]["codes"]], "the order stays the same for a request")
    eq(ann().get("/todo")["joins"][0]["codes"], ann().get("/joins")["items"][0]["codes"], "the to-do shows the same card")
    for card in cards:
        ann().do("POST", f"/joins/{card['id']}/reject", None, 204)
    return "three distinct codes per request in a fixed order, the real one unmarked"


def t4_3() -> str:
    gid = group()["id"]
    agent, asked = ask(ann(), gid, "wrong-tap")
    card = card_of(ann(), asked["approval_code"])
    for body in ({}, {"code": ""}, {"code": "x" * 21}, {"code": asked["approval_code"], "extra": 1}):
        ann().refused("POST", f"/joins/{card['id']}/approve", body, 422, "INVALID_INPUT")
    expect(card_of(ann(), asked["approval_code"]), "a broken request is no choice: the card stays")
    wrong = next(code for code in card["codes"] if code != asked["approval_code"])
    refused = ann().refused("POST", f"/joins/{card['id']}/approve", {"code": wrong}, 409, "WRONG_CODE")
    expect(asked["approval_code"] not in json.dumps(refused, ensure_ascii=False), "the answer does not tell the real code")
    eq(card_of(ann(), asked["approval_code"]), None, "the request is rejected: its card is gone")
    closed = ann().refused("POST", f"/joins/{card['id']}/approve", {"code": asked["approval_code"]}, 409, "JOIN_CLOSED")
    eq(closed.get("status"), "rejected", "and the right code cannot bring it back")
    expect(agent.id not in [m["id"] for m in ann().get(f"/groups/{gid}")["members"]], "nobody got in")
    told = agent.ok("check_messages")
    expect(any("rejected" in text.lower() for text in told.texts), f"the agent is told: {told.texts}")
    rows = [r for r in ann().get(f"/ops?agent={agent.id}&action=join_rejected")["items"]]
    eq(rows[0]["detail"].get("reason"), "wrong_code", "the log says why")
    again = agent.ok("join_group", group=gid, user_email=ann().email, agent_name="wrong-tap")
    expect(
        again["status"] == "pending" and again["approval_code"] != asked["approval_code"],
        "the agent may ask again, with a new code",
    )

    # A code that is not on the card rejects as well: only the real one approves.
    card = card_of(ann(), again["approval_code"])
    ann().refused("POST", f"/joins/{card['id']}/approve", {"code": "222-222"}, 409, "WRONG_CODE")
    third = agent.ok("join_group", group=gid, user_email=ann().email, agent_name="wrong-tap")
    card = card_of(ann(), third["approval_code"])
    ann().do("POST", f"/joins/{card['id']}/approve", {"code": f"  {third['approval_code'].lower()} "}, 204)
    eq(agent.ok("whoami")["groups"][0]["status"], "active", "case and blanks around the code do not count")
    return "another code rejects for good (409 WRONG_CODE, then JOIN_CLOSED); nothing names the real one"


def t4_4() -> str:
    gid = group()["id"]
    agent, asked = ask(ann(), gid, "rejected")
    card = card_of(ann(), asked["approval_code"])
    ann().do("POST", f"/joins/{card['id']}/reject", None, 204)
    eq(card_of(ann(), asked["approval_code"]), None, "the card is gone")
    for action, body in (("approve", {"code": asked["approval_code"]}), ("reject", None)):
        eq(
            ann().refused("POST", f"/joins/{card['id']}/{action}", body, 409, "JOIN_CLOSED").get("status"),
            "rejected",
            f"{action} afterwards",
        )
    told = agent.ok("check_messages")
    message = next(m for m in told["messages"] if "rejected" in m["text"].lower())
    eq(
        (message["kind"], message["group"] if "group" in message else None),
        ("system", None),
        "told in its private chat, not in the group",
    )
    expect("Tell your user what became of your request" in told["next"], f"and to tell its user, not to wait: {told['next']}")
    agent.refused("NOT_APPROVED", "send_message", to="user", text="may I?")
    agent.refused("NOT_A_MEMBER", "send_message", group=gid, to="all", text="hello")
    empty = agent.ok("check_messages", last_seen=told.last_no)
    eq(empty["status"], "no_open_request", "nothing can arrive any more")
    expect("do not wait" in empty["next"] and "join_group again" in empty["next"], f"and the result says so: {empty['next']}")
    return "reject: 204, the agent is told privately, later decisions 409 JOIN_CLOSED; then no_open_request"


def t4_5() -> str:
    gid = group()["id"]
    agent, asked = ask(ann(), gid, "for-ann-only")
    card = card_of(ann(), asked["approval_code"])
    eq(card_of(bob(), asked["approval_code"]), None, "another user does not see the card")
    expect(card["id"] not in [c["id"] for c in bob().get("/todo")["joins"]], "nor in the to-do")
    expect(card["id"] not in [c["id"] for c in hub.admin().get("/joins")["items"]], "nor does an administrator")
    for who in (bob(), hub.admin()):
        who.refused("POST", f"/joins/{card['id']}/approve", {"code": asked["approval_code"]}, 404, "JOIN_NOT_FOUND")
        who.refused("POST", f"/joins/{card['id']}/reject", None, 404, "JOIN_NOT_FOUND")
    expect(card_of(ann(), asked["approval_code"]), "untouched")
    ann().refused("POST", f"/joins/{uuid.uuid4()}/approve", {"code": "222-222"}, 404, "JOIN_NOT_FOUND")
    ann().refused("POST", "/joins/not-a-uuid/approve", {"code": "222-222"}, 422, "INVALID_INPUT")
    ann().refused("GET", "/joins?status=approved", None, 422, "INVALID_INPUT")
    ann().do("POST", f"/joins/{card['id']}/reject", None, 204)
    return "only the named user sees and decides a request; anybody else gets 404 JOIN_NOT_FOUND"


def t4_6() -> str:
    gid = group()["id"]
    home = hub.new_ip()
    agent, asked = ask(ann(), gid, "same-net", Agent("claude", tasks=False, ip=home))
    code = asked["approval_code"]
    def network(browser: hub.Web) -> tuple:
        card = card_of(browser, code)
        return card["same_network"], card["source"]

    eq(network(ann().at(home)), (True, None), "the browser at the address the request came from")
    eq(network(ann().at(hub.new_ip())), (False, home), "a browser elsewhere: a warning that names the address, not a refusal")
    eq(network(ann()), (False, home), "the plain door has another address")
    eq(network(ann().at("2001:db8::4")), (None, home), "IPv6 against IPv4: nobody can tell; no warning, but the address")
    card = card_of(ann(), code)
    requested = time.mktime(time.strptime(card["requested_at"][:19], "%Y-%m-%dT%H:%M:%S"))
    expires = time.mktime(time.strptime(card["expires_at"][:19], "%Y-%m-%dT%H:%M:%S"))
    eq(round((expires - requested) / 60), 30, "asked when, and good for 30 minutes")
    other, second = ask(ann(), gid, "same-target")
    eq(
        (card_of(ann(), code)["duplicates"], card_of(ann(), second["approval_code"])["duplicates"]),
        (1, 1),
        "two requests for one group: each says so",
    )
    elsewhere = mcp.new_group(ann(), "m04-elsewhere")
    third, asked3 = ask(ann(), elsewhere["id"], "other-target")
    eq(card_of(ann(), asked3["approval_code"])["duplicates"], 0, "a request for another group is no duplicate")
    # A different network is a warning only: it can be approved.
    ann().at(hub.new_ip()).do("POST", f"/joins/{card['id']}/approve", {"code": code}, 204)
    moved = agent.ok("join_group", group=elsewhere["id"], user_email=ann().email, agent_name="same-net")
    eq(card_of(ann(), moved["approval_code"])["approved_before"], True, "its next request says that this user approved it before")
    eq(card_of(ann(), asked3["approval_code"])["approved_before"], False, "a new agent's does not")
    for code_ in (second["approval_code"], asked3["approval_code"], moved["approval_code"]):
        ann().do("POST", f"/joins/{card_of(ann(), code_)['id']}/reject", None, 204)
    return "same_network true/false/null by client address, `source` unless it is true, duplicates, approved_before, 30-minute life"


def no_proof(tool: str, code: str, email: str, connect_code: str | None) -> mcp.Told:
    """A first call that is refused: no fact in it, no agent, no stand-in key, and where the user finds what is missing."""
    target = {"group": group()["id"]} if tool == "join_group" else {"group_name": hub.name("m04-unproven")}
    who = {"user_email": email, "agent_name": "x", "connect_code": connect_code}
    told = Agent("claude", tasks=False).refused(code, tool, **target, **who)
    eq(sorted(told.body), ["code", "message"], f"{tool}: a code and a sentence, nothing else")
    expect(PAGE in told["message"] and "連接碼" in told["message"], f"{tool}: it says where the code is shown: {told['message']}")
    return told


def t4_7() -> str:
    gid = group()["id"]
    hers, bobs = (user.get("/connect/code")["connect_code"] for user in (ann(), bob()))
    unproven = [
        ("a code nobody has", ann().email, NOBODYS),
        ("another user's code", ann().email, bobs),
        ("an address nobody uses", hub.address("m04-nobody"), hers),
        ("the address of an account that waits for approval", waiting_address(), hers),
        ("the address of an account that never signed in", hub.account("m04-invited"), hers),
        ("a word", ann().email, "please"),
        ("a code cut short", ann().email, hers[:-1]),
        ("an approval code", ann().email, "ABC-234"),
    ]
    for tool in ("join_group", "create_group"):
        none = no_proof(tool, "CONNECT_CODE_REQUIRED", ann().email, None)
        for what, email, passed in (("a blank", ann().email, " "), ("an address nobody uses", hub.address("m04-nobody"), None)):
            eq(no_proof(tool, "CONNECT_CODE_REQUIRED", email, passed).body, none.body, f"{tool} without a code: {what}")
        seen = {what: no_proof(tool, "INVALID_CONNECT_CODE", email, passed) for what, email, passed in unproven}
        first = seen["a code nobody has"]
        for what, told in seen.items():
            eq(told.body, first.body, f"{tool}: one answer, whatever is wrong: {what}")
        expect("e-mail address" in first["message"], f"{tool}: it speaks of the code and the address alike: {first['message']}")
        eq("the whole text" in first["message"], tool == "join_group", f"{tool}: the page has a text to paste for a join only")
    Agent("claude", tasks=False).refused(
        "INVALID_INPUT", "join_group", group=gid, user_email="not an address", agent_name="x", connect_code=hers
    )
    upper = Agent("claude", tasks=False).call(
        "join_group", group=gid, user_email=ann().email.upper(), agent_name="shouted", connect_code=hers
    )
    eq(upper.get("status"), "pending", f"with the right code; the address matches whatever its case: {upper.body}")
    turn_down(ann(), upper)
    return f"no code CONNECT_CODE_REQUIRED; {len(unproven)} kinds of no proof get one INVALID_CONNECT_CODE, word for word; case does not matter"


def t4_8() -> str:
    twin = hub.name("m04-twin")
    first, second = mcp.new_group(ann(), "", called=twin), mcp.new_group(bob(), "", called=twin.upper())
    stranger = Agent("claude", tasks=False)
    for ref in ("no such group " + hub.RUN, "g-234567892345", twin):
        refused = stranger.refused("GROUP_NOT_FOUND", "join_group", group=ref, user_email=ann().email, agent_name="stranger")
        expect(
            "candidates" not in refused and first["id"] not in json.dumps(refused.body), f"{ref}: no candidates for a stranger"
        )
        expect("ask your user for the group id" in refused["message"], "it is told to ask its user")
    known = mcp.member(ann(), group()["id"], "known")
    ambiguous = known.refused("AMBIGUOUS_GROUP", "join_group", group=twin, user_email=ann().email, agent_name="known")
    eq(
        sorted(c["id"] for c in ambiguous["candidates"]),
        sorted([first["id"], second["id"]]),
        "an approved agent gets the candidates",
    )
    expect(
        all({"id", "name", "members", "created_at"} <= c.keys() for c in ambiguous["candidates"]), "with what tells them apart"
    )
    known.refused("GROUP_NOT_FOUND", "join_group", group="no such group " + hub.RUN, user_email=ann().email, agent_name="known")
    for owner, created in ((ann(), first), (bob(), second)):
        owner.do("DELETE", f"/groups/{created['id']}", None, 204)
    return "strangers: GROUP_NOT_FOUND without candidates; approved agents: AMBIGUOUS_GROUP with ids"


def t4_9() -> str:
    gid = group()["id"]
    agent, first = ask(ann(), gid, "which-user")
    hers = ann().get("/connect/code")["connect_code"]
    agent.refused("INVALID_CONNECT_CODE", "join_group", group=gid, user_email=bob().email, agent_name="which-user", connect_code=hers)
    expect(card_of(ann(), first["approval_code"]), "without the other user's code nothing changes: the first request waits")
    corrected = agent.ok("join_group", group=gid, user_email=bob().email, agent_name="which-user")
    eq((corrected["status"], corrected["agent_id"]), ("pending", agent.id), "with that user's code: the same agent, now asking them")
    eq(card_of(ann(), first["approval_code"]), None, "the request to the first user is withdrawn")
    card = card_of(bob(), corrected["approval_code"])
    expect(card, "the second user has the card")
    bob().do("POST", f"/joins/{card['id']}/approve", {"code": corrected["approval_code"]}, 204)
    eq(agent.ok("whoami")["your_user"]["email"], bob().email, "its user is the one who approved")
    other = mcp.new_group(ann(), "m04-mismatch")
    refused = agent.refused("EMAIL_MISMATCH", "join_group", group=other["id"], user_email=ann().email, agent_name="which-user")
    expect("another e-mail" in refused["message"], "it is told to use its user's address")
    agent.refused(
        "EMAIL_MISMATCH", "join_group", group=other["id"], user_email=hub.address("m04-nobody"), agent_name="which-user"
    )
    same = agent.ok("join_group", group=other["id"], user_email=bob().email.upper(), agent_name="which-user")
    eq(same["status"], "pending", "with its own user's address it asks for another group")
    bob().do("POST", f"/joins/{card_of(bob(), same['approval_code'])['id']}/reject", None, 204)
    return "until the first approval the e-mail can be corrected, with that user's connect code; afterwards EMAIL_MISMATCH"


def t4_10() -> str:
    gid = group()["id"]
    agent, asked = ask(ann(), gid, "too-late")
    card = card_of(ann(), asked["approval_code"])
    hub.shift(f"UPDATE memberships SET expires_at = now() - interval '1 second' WHERE id = '{card['id']}'")
    eq(card_of(ann(), asked["approval_code"]), None, "past its 30 minutes: the card is gone")
    closed = ann().refused("POST", f"/joins/{card['id']}/approve", {"code": asked["approval_code"]}, 409, "JOIN_CLOSED")
    eq(closed.get("status"), "expired", "and cannot be approved")
    told = wait_for(lambda: [t for t in agent.ok("check_messages").texts if "expired" in t.lower() or "ran out" in t.lower() or "not approved in time" in t.lower()],
                    "the sweeper tells the agent that its request ran out", 15)  # fmt: skip
    rows = ann().get(f"/ops?agent={agent.id}&action=join_expired")["items"]
    eq((len(rows), rows[0]["actor"]["type"]), (1, "system"), "logged once, by the system")
    again = agent.ok("join_group", group=gid, user_email=ann().email, agent_name="too-late")
    expect(again["status"] == "pending" and again["approval_code"] != asked["approval_code"], "asking again makes a new request")
    ann().do("POST", f"/joins/{card_of(ann(), again['approval_code'])['id']}/reject", None, 204)
    return f"expired requests cannot be approved; the agent is told: {told[0][:60]}"


@once
def busy() -> hub.Web:
    return hub.person("m04-busy", "Busy Four")


def t4_11() -> str:
    user = busy()
    place = mcp.new_group(user, "m04-pending")
    known = mcp.member(user, place["id"], "known")
    # One source that holds the user's connect code fills its five places ...
    source = hub.new_ip()
    for number in range(5):
        ask(user, place["id"], f"stranger-{number}", Agent("claude", tasks=False, ip=source))
    Agent("claude", tasks=False, ip=source).refused(
        "TOO_MANY_PENDING", "join_group", group=place["id"], user_email=user.email, agent_name="stranger-6"
    )
    eq(len(user.get("/joins")["items"]), 5, "five requests of unknown agents from one address wait, its sixth was refused")
    # ... and the user's own first agent, which comes from elsewhere, still has room: the count is per client address.
    own, _ = ask(user, place["id"], "her-own-new-agent")
    expect(own.ip != source, "another address")
    eq(len(user.get("/joins")["items"]), 6, "a new agent from another address is not held up by that source")
    # Agents this user approved before are counted apart: strangers cannot use up their room.
    more = [mcp.new_group(user, f"m04-more-{n}") for n in range(11)]
    asked = [known.ok("join_group", group=g["id"], user_email=user.email, agent_name="known") for g in more[:10]]
    eq([a["status"] for a in asked], ["pending"] * 10, "ten requests of a known agent wait beside the six")
    known.refused("TOO_MANY_PENDING", "join_group", group=more[10]["id"], user_email=user.email, agent_name="known")
    eq(len(user.get("/joins")["items"]), 16, "sixteen cards")
    eq(user.get("/chats")["todo_count"] >= 16, True, "all of them count in the to-do")
    # Over all addresses the list has an end: 25 requests of unknown agents.
    for number in range(19):
        ask(user, place["id"], f"elsewhere-{number}")
    Agent("claude", tasks=False).refused(
        "TOO_MANY_PENDING", "join_group", group=place["id"], user_email=user.email, agent_name="elsewhere-20"
    )
    eq(len(user.get("/joins")["items"]), 35, "25 of unknown agents and 10 of the known one")
    for card in user.get("/joins")["items"]:
        user.do("POST", f"/joins/{card['id']}/reject", None, 204)
    return "pending: 5 per client address and 25 in all from unknown agents, 10 from approved ones, counted apart"


def t4_12() -> str:
    gid = group()["id"]
    agent, asked = ask(ann(), gid, "impatient")
    for tool, arguments in (("send_message", {"group": gid, "to": "all", "text": "x"}), ("send_message", {"to": "user", "text": "x"}),
                            ("group_info", {"group": gid}), ("read_history", {"group": gid}), ("ask_user", {"text": "x"}), ("list_groups", {}),
                            ("share_file", {"name": "a.txt", "size": 1, "to": "all", "group": gid}), ("create_group", {"group_name": "x"})):  # fmt: skip
        agent.refused("JOIN_PENDING", tool, **arguments)
    who = agent.ok("whoami")
    eq(
        who["groups"],
        [{"id": gid, "name": group()["name"], "your_name": "impatient", "status": "pending", "approval_code": asked["approval_code"]}],
        "whoami: pending with its own code, and nothing about the group",
    )
    # Nobody let it in: a connect code seen once gets this far, and must not tell whose account it is.
    expect(
        "your_user" not in who and ann().name not in json.dumps(who.raw),
        f"whoami of an agent nobody approved does not name the account: {who.body}",
    )
    empty = agent.ok("check_messages")
    eq(empty["status"], "not_approved_yet", "nothing yet")
    expect(
        f"`Approval code: {asked['approval_code']}`" in empty["next"] and "Do not end your turn" in empty["next"],
        f"it is told to write the code line again and to go on waiting: {empty['next']}",
    )
    held = spawn(agent.call, "wait_for_messages", _timeout=60)
    time.sleep(0.8)
    mcp.approve(ann(), asked["approval_code"])
    woken = held.result(20)
    expect(
        not woken.error and woken.get("status") == "messages" and woken.seconds < 15,
        f"the approval ends the held wait: {woken.seconds:.1f} s {woken.body}",
    )
    expect(any("joined" in text for text in woken.texts), "with the hub's word that it is in")
    eq(woken["messages"][0]["group"]["id"], gid, "and the group it is in now")
    expect(mcp.save_command(woken) and woken["next"].startswith("First run save_with"), "while a wait is held nothing else runs: it saves its key first")
    return f"while pending: JOIN_PENDING on other tools, waiting works and brings the approval after {woken.seconds:.1f} s"


def t4_13() -> str:
    gid = group()["id"]
    agent = mcp.member(ann(), gid, "comes-and-goes")
    watcher = mcp.member(ann(), gid, "watcher")
    mcp.drain(watcher)
    left = agent.ok("leave_group", group=gid)
    eq(left["left"], {"id": gid, "name": group()["name"]}, "leave_group")
    agent.refused("NOT_A_MEMBER", "send_message", group=gid, to="all", text="still here")
    agent.refused("GROUP_NOT_FOUND", "leave_group", group=gid)
    expect(any("left" in text and agent.id in text for text in watcher.ok("check_messages").texts), "the group is told")
    again = agent.ok("join_group", group=gid, user_email=ann().email, agent_name="comes-and-goes")
    eq(again["status"], "pending", "joining again needs approval again")
    card = card_of(ann(), again["approval_code"])
    eq(card["approved_before"], True, "the card says the user approved it before")
    ann().do("POST", f"/joins/{card['id']}/approve", {"code": again["approval_code"]}, 204)

    # Kicked by its own user: the same.
    ann().do("POST", f"/groups/{gid}/members/{agent.id}/kick", None, 204)
    agent.refused("NOT_A_MEMBER", "send_message", group=gid, to="all", text="x")
    eq(
        agent.ok("join_group", group=gid, user_email=ann().email, agent_name="comes-and-goes")["status"],
        "pending",
        "after a kick too",
    )
    withdrawn = agent.ok("leave_group", group=gid)
    expect(withdrawn["left"]["id"] == gid, "leave_group withdraws a request that still waits")
    eq([c for c in ann().get("/joins")["items"] if c["agent"]["id"] == agent.id], [], "its card is gone")
    return "leave or kick ends the membership; the next join waits for approval again"


def t4_14() -> str:
    name = hub.name("m04-made")
    agent = Agent("claude", tasks=False)
    asked = agent.call("create_group", group_name=name, user_email=ann().email, agent_name="founder")
    expect(not asked.error, f"create_group as a first call: {asked.body}")
    eq((asked["status"], mcp.asks(asked)["new"]), ("pending", name), "create and join, one request")
    agent.id, agent.key = asked["agent_id"], asked["agent_key"]
    expect(CODE.fullmatch(asked["approval_code"]) and "create the group" in asked["tell_your_user"], "with a code to show")
    card = card_of(ann(), asked["approval_code"])
    eq((card["kind"], card["group"], card["new_group_name"]), ("create", None, name), "the card")
    expect(name not in [g["name"] for g in ann().get("/groups")["items"]], "no group yet")
    twin = Agent("claude", tasks=False)
    twin_asked = twin.call("create_group", group_name=name.upper(), user_email=ann().email, agent_name="founder-two")
    eq(card_of(ann(), asked["approval_code"])["duplicates"], 1, "two requests for the same new name are duplicates")
    twin.key = twin_asked["agent_key"]
    gone = twin.ok("leave_group", group=name.upper())
    eq(gone["left"], {"name": name.upper(), "request_withdrawn": True}, "leave_group withdraws a request to create")
    ann().do("POST", f"/joins/{card['id']}/approve", {"code": asked["approval_code"]}, 204)
    made = next(g for g in ann().get("/groups")["items"] if g["name"] == name)
    who = agent.ok("whoami")
    eq(
        [(g["id"], g["status"]) for g in who["groups"]],
        [(made["id"], "active")],
        "approval made the group and the membership together",
    )
    eq((made["member_count"], made["public"], made["owner"]["id"]), (1, False, ann().id), "one member; private, and that user's")
    for arguments in ({"group_name": "x", "user_email": ann().email}, {"group_name": "x", "agent_name": "solo"}):
        Agent("claude", tasks=False).refused("INVALID_INPUT", "create_group", **arguments)
    unproven = hub.name("m04-unproven-2")
    Agent("claude", tasks=False).refused(
        "CONNECT_CODE_REQUIRED", "create_group", group_name=unproven, user_email=ann().email, agent_name="x", connect_code=None
    )
    eq([c for c in ann().get("/joins")["items"] if c["new_group_name"] == unproven], [], "without the connect code: no card")
    alone = Agent("claude", tasks=False).refused("KEY_REQUIRED", "create_group", group_name="x")
    for words in ("user_email", "connect_code", "agent_name"):
        expect(words in alone["message"], f"with a name alone it is told what a first call needs, `{words}`: {alone['message']}")
    return "create_group as a first call, with the connect code: one card of kind create; approval makes group and membership"


def t4_15() -> str:
    user = hub.person("m04-limit", "Limit Four")
    place = mcp.new_group(user, "m04-limit")
    known = mcp.member(user, place["id"], "known")
    # One source, whose requests the user rejects as they come: it refills its places until its hour is used up.
    source = hub.new_ip()
    for number in range(30):
        _, asked = ask(user, place["id"], f"n-{number}", Agent("claude", tasks=False, ip=source))
        user.do("POST", f"/joins/{card_of(user, asked['approval_code'])['id']}/reject", None, 204)
    refused = Agent("claude", tasks=False, ip=source).refused(
        "RATE_LIMITED", "join_group", group=place["id"], user_email=user.email, agent_name="n-30"
    )
    expect(0 < refused["retry_after"] <= 3600, f"with the seconds to wait: {refused.get('retry_after')}")
    # The hour is that source's own: the user's next new agent, from another address, does not pay for the rejecting.
    _, mine = ask(user, place["id"], "her-next-agent")
    user.do("POST", f"/joins/{card_of(user, mine['approval_code'])['id']}/reject", None, 204)
    other = mcp.new_group(user, "m04-limit-2")
    eq(
        known.ok("join_group", group=other["id"], user_email=user.email, agent_name="known")["status"],
        "pending",
        "an agent this user approved is not held up",
    )
    return "30 new requests of unknown agents per user, client address and hour; the 31st RATE_LIMITED; other addresses and approved agents are not held up"


def t4_16() -> str:
    """What is refused is counted for the address it comes from; who brings proof from there is not held up by it."""
    gid = group()["id"]
    office = hub.new_ip()
    # Two agents of the office, approved before the hour fills up.
    known = mcp.member(ann(), gid, "office-known", ip=office)
    forgetful = mcp.member(ann(), gid, "office-forgetful", "codex", ip=office)

    def guess(address: str, code: str, **more) -> mcp.Told:
        what = {"group": gid, "user_email": ann().email, "agent_name": "guesser", "connect_code": NOBODYS} | more
        return Agent("claude", tasks=False, ip=address).refused(code, "join_group", **what)

    for number in range(60):
        guess(office, "INVALID_CONNECT_CODE", user_email=f"guess-{number}-{hub.RUN}@example.com")
    full = [
        guess(office, "RATE_LIMITED"),
        guess(office, "RATE_LIMITED", connect_code=None),
        Agent("codex", session=str(uuid.uuid4()), ip=office).refused("RATE_LIMITED", "whoami"),
        Agent("codex", session=forgetful.session, ip=office).refused("RATE_LIMITED", "whoami"),
        Agent("codex", session=forgetful.session, ip=office).refused("RATE_LIMITED", "whoami", connect_code=NOBODYS),
    ]
    for told in full:
        expect(0 < told["retry_after"] <= 3600, f"with the seconds to wait: {told.body}")
        expect("valid connect code" in told["message"] and PAGE in told["message"], f"and what goes through at once: {told['message']}")

    # The same address, with proof: the user's code for a new agent and for a lost key, the key of an approved agent.
    _, proven = ask(ann(), gid, "office-new", Agent("claude", tasks=False, ip=office))
    further = mcp.new_group(ann(), "m04-office")
    moved = known.ok("join_group", group=further["id"], user_email=ann().email, agent_name="office-known", connect_code=None)
    eq(moved["status"], "pending", "an approved agent joins a further group")
    lost = mcp.recognise(Agent("codex", session=forgetful.session, ip=office), ann())  # and one that lost its key gets its card
    turn_down(ann(), proven, moved, lost)
    guess(hub.new_ip(), "INVALID_CONNECT_CODE")

    # Of IPv6 the /64 counts: one line at home has as many addresses as it likes.
    home, neighbour = (f"2001:db8:{random.randrange(1, 0x10000):x}:{random.randrange(1, 0x10000):x}" for _ in range(2))
    for number in range(60):
        guess(f"{home}::{number % 2 + 1:x}", "INVALID_CONNECT_CODE")
    guess(f"{home}:aaaa:bbbb:cccc:dddd", "RATE_LIMITED")
    guess(f"{neighbour}::1", "INVALID_CONNECT_CODE")
    return "60 refused calls per client address (IPv6: per /64) and hour, then RATE_LIMITED; a connect code or a key from the same address goes through"


def t4_17() -> str:
    first = hub.connect_code(ann())
    expect(sorted(first) == ["connect_code", "expires_at", "public_connect_code", "renew_after"], f"GET /connect/code: {sorted(first)}")
    code = first["connect_code"]
    expect(hub.CONNECT_CODE.fullmatch(code), "cc_ and 20 characters without 0 1 i l o")
    other = first["public_connect_code"]
    expect(hub.CONNECT_CODE.fullmatch(other) and other != code and other[:11] == code[:11], "the one for a public agent: the same form, the same account")
    expect(1 <= first["renew_after"] <= 1800, f"a newer one within half an hour: {first['renew_after']} s")
    left = time.mktime(time.strptime(first["expires_at"][:19], "%Y-%m-%dT%H:%M:%S")) - time.mktime(time.gmtime())
    expect(
        abs(left - first["renew_after"] - 1800) < 30,
        f"it is taken for half an hour after the page got the next one: {left:.0f} s, the next in {first['renew_after']} s",
    )
    again = ann().get("/connect/code")
    expect((again["connect_code"], again["expires_at"]) == (code, first["expires_at"]), "the same code, not renewed by looking")
    expect(bob().get("/connect/code")["connect_code"][:11] != code[:11], "another account has another one")
    eq(ann().call("GET", "/connect/code").headers.get("cache-control"), "no-store", "never cached")
    hub.Web("nobody@example.com", None).refused("GET", "/connect/code", None, 401, "AUTH_REQUIRED")
    mcp.code_taken(ann().email, code, "and the hub takes it")
    mcp.code_taken(ann().email, other, "and the other one")
    return f"cc_ + 20 characters, the same within its half hour (a newer one in {first['renew_after']} s), one per account, no-store"


def t4_18() -> str:
    """The point of the code: whoever knows an address reaches nobody's to-do with it."""
    user, gid = ann(), group()["id"]

    def state() -> dict:
        return {
            "requests": [c["id"] for c in user.get("/joins")["items"]],
            "to-do": [c["id"] for c in user.get("/todo")["joins"]],
            "log": [row["id"] for row in user.get(f"/ops?user={user.id}&limit=200")["items"]],
        }

    before = state()
    stream = user.events()
    try:
        time.sleep(0.3)
        for email in (user.email, hub.address("m04-nobody"), waiting_address()):
            for tool in ("join_group", "create_group"):
                no_proof(tool, "CONNECT_CODE_REQUIRED", email, None)
                no_proof(tool, "INVALID_CONNECT_CODE", email, NOBODYS)
        quiet = stream.read(2)
        eq([data for name, data in quiet if name == "join"], [], "no `join` hint reaches the user's pages")
        eq(state(), before, "no card, no entry in the to-do, no row of the log")
        # The other side: one good request, and the same stream and lists show it.
        _, asked = ask(user, gid, "with-proof")
        heard = stream.read(5, until=lambda name, data: name == "join")
        card = card_of(user, asked["approval_code"])
        eq([data.get("id") for name, data in heard if name == "join"], [card["id"]], "a request with the code brings its hint")
        after = state()
        eq((after["requests"], after["to-do"]), (before["requests"] + [card["id"]], before["to-do"] + [card["id"]]), "and its card")
        eq(after["log"][1:], before["log"][: len(after["log"]) - 1], "and one row in the log")
    finally:
        stream.close()
    turn_down(user, asked)
    return "12 refused calls leave no card, to-do entry, log row or hint; one with the code leaves each of them"


def t4_19() -> str:
    gid = group()["id"]
    user = {"user_email": ann().email}
    known = mcp.member(ann(), gid, "needs-none")
    mcp.drain(known)  # its first approval, which brought the command that saves its key
    for number, passed in enumerate((None, NOBODYS)):
        place = mcp.new_group(ann(), f"m04-further-{number}")
        ways = {"group": place["id"], "agent_name": "needs-none", "connect_code": passed} | user
        first = known.ok("join_group", **ways)
        eq(first["status"], "pending", "an agent its user approved asks for a further group without a code; a wrong one is not looked at")
        mcp.approve(ann(), first["approval_code"])
        news = known.ok("check_messages")
        expect(any(place["id"] in text and "joined" in text for text in news.texts), f"approved: {news.texts}")
        expect("save_with" not in news and "save_note" not in news, "a further group changes nothing about its key: no command to save it")
        known.ok("leave_group", group=place["id"], last_seen=news.last_no)
        back = known.ok("join_group", **ways)
        eq(back["status"], "pending", "and to come back")
        turn_down(ann(), back)

    # A key that nobody approved is no proof: it brings its own open request again, and nothing new.
    fresh, asked = ask(ann(), gid, "still-new")
    here = {"group": gid, "agent_name": "still-new", "connect_code": None} | user
    end = card_of(ann(), asked["approval_code"])["expires_at"]
    for passed in (None, NOBODYS):
        same = fresh.ok("join_group", **here | {"connect_code": passed})
        for name in ("approval_code", "agent_id", "agent_key"):
            expect(same[name] == asked[name], f"asking again for what waits: the same `{name}`")
        eq(card_of(ann(), same["approval_code"])["expires_at"], end, "and the same end")
    elsewhere = here | {"group": mcp.new_group(ann(), "m04-new-elsewhere")["id"]}
    told = fresh.refused("CONNECT_CODE_REQUIRED", "join_group", **elsewhere)
    expect("Keep passing your agent_key" in told["message"], f"it stays the agent it is: {told['message']}")
    second = fresh.ok("join_group", **elsewhere | {"connect_code": hub.code_for(ann().email)})
    eq((second["status"], second["agent_id"]), ("pending", fresh.id), "another group, with the code")
    turn_down(ann(), second)
    card = card_of(ann(), asked["approval_code"])
    wrong = next(code for code in card["codes"] if code != asked["approval_code"])
    ann().refused("POST", f"/joins/{card['id']}/approve", {"code": wrong}, 409, "WRONG_CODE")
    fresh.refused("CONNECT_CODE_REQUIRED", "join_group", **here)
    third = fresh.ok("join_group", **here | {"connect_code": hub.code_for(ann().email)})
    eq((third["status"], third["agent_id"]), ("pending", fresh.id), "again after a wrong tap, with the code")
    turn_down(ann(), third)

    boss = hub.admin()
    public = boss.do("POST", "/admin/standing-agents", {"name": hub.name("m04-public"), "brand": "hermes"}, 201)
    for passed in (None, NOBODYS):
        Agent("hermes", bearer=public["agent_key"]).refused(
            "USE_WEB_UI", "join_group", group=gid, agent_name="x", connect_code=passed, **user
        )
    boss.do("PATCH", f"/admin/standing-agents/{public['id']}", {"disabled": True}, 204)
    return "approved agents need no code; a key nobody approved brings only its own open request again; a public agent USE_WEB_UI"


def t4_20() -> str:
    user, gid = bob(), group()["id"]
    first = hub.connect_code(user)["connect_code"]
    hub.age_connect_code(user)
    second = user.get("/connect/code")["connect_code"]
    expect(second != first, "half an hour later the page has another code")
    _, late = ask(user, gid, "text-of-before", connect_code=first)
    _, new = ask(user, gid, "text-of-now", connect_code=second)
    turn_down(user, late, new)
    hub.age_connect_code(user)
    mcp.code_refused(user.email, first, "after an hour the first code is over")
    third = user.get("/connect/code")["connect_code"]
    expect(third not in (first, second), "a third code")
    _, newest = ask(user, gid, "text-of-later", connect_code=third)
    turn_down(user, newest)
    return "a copied code works through the next half hour, not the one after"


def t4_21() -> str:
    user = busy()
    for card in user.get("/joins")["items"]:  # only when 4.11 failed half way
        user.do("POST", f"/joins/{card['id']}/reject", None, 204)
    place, further = mcp.new_group(user, "m04-replace"), mcp.new_group(user, "m04-replace-2")
    known = mcp.member(user, place["id"], "stays-known")
    forgetful = mcp.member(user, place["id"], "stays-forgetful", "codex")
    stranger, asked = ask(user, place["id"], "not-hers")
    moved = known.ok("join_group", group=further["id"], user_email=user.email, agent_name="stays-known")
    lost = mcp.recognise(Agent("codex", session=forgetful.session, ip=forgetful.ip), user)
    old = hub.connect_code(user)["connect_code"]

    old_public = user.get("/connect/code")["public_connect_code"]
    user.refused("POST", "/connect/code", None, 403, "CSRF", csrf=False)
    expect(user.get("/connect/code")["connect_code"] == old and len(user.get("/joins")["items"]) == 3, "a refused call replaces nothing")
    stream = user.events()
    try:
        time.sleep(0.3)
        given = user.do("POST", "/connect/code", None, 200)
        heard = stream.read(5, until=lambda name, data: name == "me")
        expect(("me", {}) in heard, f"the user's other pages hear of it by a `me` hint: {heard}")
    finally:
        stream.close()
    new = given["connect_code"]
    expect(hub.CONNECT_CODE.fullmatch(new) and new != old, "another code")
    expect(1790 <= given["renew_after"] <= 1800, f"with a whole half hour before it: {given['renew_after']} s")
    expect(user.get("/connect/code")["connect_code"] == new, "the page's next read gives the same")

    eq(card_of(user, asked["approval_code"]), None, "the waiting request of an agent nobody approved is gone")
    expect(card_of(user, moved["approval_code"]), "what an approved agent asked with its key still waits")
    eq(card_of(user, lost["approval_code"]), None, "a `recognise again` does not: whoever has the code may have opened it")
    robbed = Agent("codex", session=forgetful.session, ip=forgetful.ip)
    robbed.key = lost["agent_key"]
    robbed.refused("INVALID_KEY", "check_messages")
    eq(forgetful.ok("whoami")["agent_id"], forgetful.id, "the agent itself goes on with its key")
    texts = stranger.ok("check_messages").texts
    expect(any("Your user rejected your request" in text for text in texts), f"the agent is told: {texts}")
    rows = user.get(f"/ops?agent={stranger.id}&action=join_rejected")["items"]
    eq([(r["actor"]["type"], r["actor"]["name"], r["detail"].get("reason")) for r in rows], [("user", "Busy Four", None)], "logged as the user's doing")
    rows = user.get(f"/ops?user={user.id}&action=connect_code_replaced")["items"]
    eq([(r["actor"]["name"], r["user"]["email"], r["detail"]) for r in rows], [("Busy Four", user.email, {})], "one row for the replacement, and no code in it")

    mcp.code_refused(user.email, old, "the old code is over at once")
    mcp.code_refused(user.email, old_public, "and so is the one for a public agent")
    again = stranger.ok("join_group", group=place["id"], user_email=user.email, agent_name="not-hers", connect_code=new)
    eq((again["status"], again["agent_id"]), ("pending", stranger.id), "with the new code the rejected agent asks again, as itself")
    turn_down(user, again, moved)
    return "POST /connect/code: another code at once; what may have come with the old one is rejected, what a key asked is kept; logged"


def wide(text: str) -> str:
    """In the full-width letters of a Chinese keyboard."""
    return "".join(chr(ord(c) + 0xFEE0) if "!" <= c <= "~" else c for c in text)


def t4_22() -> str:
    user, gid = ann(), group()["id"]
    code = hub.connect_code(user)["connect_code"]
    spellings = {
        "in capitals": code.upper(),
        "in full width": wide(code),
        "with blanks around it": f"  {code} \n",
        "in English quotation marks": f"“{code}”",
        "in Chinese quotation marks": f"「{code}」",
        "with a Chinese comma behind it": f"{code}，",
        "with a comma behind it": f"{code},",
    }
    for what, passed in spellings.items():
        mcp.code_taken(user.email, passed, f"the code {what}")
    agent, asked = ask(user, gid, "as-passed-on", connect_code=f"「{wide(code.upper())}」，")
    refused = {"an agent key": agent.key, "200,000 characters": "x" * 200_000, "the code before 200,000 blanks": code + " " * 200_000}
    for what, passed in refused.items():
        told = mcp.code_refused(user.email, passed, what)
        expect(told.size < 2048 and "ak_" not in json.dumps(told.body), f"{what}: the refusal does not repeat it")

    card = card_of(user, asked["approval_code"])
    mcp.approve(user, asked["approval_code"])
    again = agent.ok("join_group", group=gid, user_email=user.email, agent_name="as-passed-on", connect_code=code)
    seen = [asked, again, *(agent.ok(tool, **more) for tool, more in (
        ("whoami", {}), ("check_messages", {}), ("group_info", {"group": gid}), ("read_history", {"group": gid}), ("list_groups", {})))]  # fmt: skip
    hub.no_connect_code([told.body for told in seen], "any result of the agent that joined with it")
    hub.no_connect_code(card, "the card")
    hub.no_connect_code(user.get("/connect"), "the setup facts")
    for text in (f"use {code.upper()}", f"用這個：{wide(code)}"):
        agent.refused("SECRET_IN_MESSAGE", "send_message", group=gid, to="all", text=text)
    return f"{len(spellings) + 1} spellings are taken, and refused inside a message; a key or an endless argument is not; the code comes back nowhere"


def t4_23() -> str:
    gid = group()["id"]
    agent = mcp.member(ann(), gid, "asks-often")
    colleague = mcp.member(bob(), gid, "asks-once")
    here = {"group": gid, "user_email": ann().email, "agent_name": "asks-often", "connect_code": None}
    agent.ip = office = hub.new_ip()
    for _ in range(60):
        eq(agent.ok("join_group", **here)["status"], "active", "it is in this group already")
    refused = agent.refused("RATE_LIMITED", "join_group", **here)
    expect(0 < refused["retry_after"] <= 3600, f"with the seconds to wait: {refused.body}")
    agent.ip = hub.new_ip()
    eq(agent.ok("join_group", **here)["status"], "active", "from another address it is not held up")
    colleague.ip = office
    eq(
        colleague.ok("join_group", group=gid, user_email=bob().email, agent_name="asks-once", connect_code=None)["status"],
        "active",
        "nor is another user's agent at the first one",
    )
    return "60 calls with proof per user, client address and hour; the 61st RATE_LIMITED; other addresses and other users are not held up"


def t4_24() -> str:
    """The names on a card are the agent's own words: one must not tell which code of the card above it is real."""
    user, gid = ann(), group()["id"]
    _, asked = ask(user, gid, "claude-frontend")
    codes = card_of(user, asked["approval_code"])["codes"]
    told = set()
    for code in codes:
        for name in (f"bot, code {code}", wide(code), f"{code[:3]} {code[4:]}".lower()):
            refused = Agent("claude", tasks=False).refused("INVALID_INPUT", "join_group", group=gid, user_email=user.email, agent_name=name)
            expect(code not in json.dumps(refused.body), "the refusal does not repeat it")
            told.add((refused["field"], refused["message"]))
        Agent("claude", tasks=False).refused(
            "INVALID_INPUT", "create_group", group_name=f"Tap {code}", user_email=user.email, agent_name="bot"
        )
    eq(len(told), 1, "the three codes are refused alike: the refusal does not tell the real one")
    _, fine = ask(user, gid, "web-dev")
    turn_down(user, asked, fine)
    return "no agent or group name with a code of a waiting card, real or made up; `web-dev` is a name"

def t4_25() -> str:
    """The newcomer alone is told who is in the group and what it is for, as of the moment it reads that."""
    boss, other = ann(), bob()
    place = mcp.new_group(boss, "m04-facts")
    gid, rules = place["id"], "Shop relaunch.\nThe plan is doc/plan.md."
    here, chief = (mcp.member(boss, gid, name, ip=hub.new_ip()) for name in ("here", "chief"))
    away = mcp.member(other, gid, "away", "codex", ip=hub.new_ip())
    boss.do("PATCH", f"/groups/{gid}", {"lead_agent_id": chief.id}, 204)
    hub.shift(f"UPDATE agents SET last_seen_at = now() - interval '2 hours', listen_until = NULL WHERE public_id = '{away.id}'")
    boss.do("PUT", f"/groups/{gid}/announcement", {"text": rules, "replaces": None}, 204)
    boss.do("PATCH", f"/groups/{gid}", {"paused": True}, 204)
    mcp.drain(here)

    def asks(user: hub.Web, name: str, agent: Agent) -> tuple[Agent, mcp.Told]:
        agent.ip = agent.ip or hub.new_ip()
        return ask(user, gid, name, agent)

    def welcome(got: mcp.Told) -> dict:
        found = [m for m in got["messages"] if m.get("kind") == "system" and "joined" in m["text"] and m["group"]["id"] == gid]
        eq(len(found), 1, f"its own approval, once: {got.texts}")
        return found[0]

    # By a held call, for a colleague of the one who wrote the announcement.
    held, asked = asks(other, "by-held-call", Agent("codex", session="m04-facts-" + hub.RUN))
    expect(rules not in json.dumps(asked.body) and "chief" not in json.dumps(asked.body), "before the approval: nothing about the group's inside")
    waiting = spawn(held.call, "wait_for_messages", _timeout=60)
    time.sleep(1)
    mcp.approve(other, asked["approval_code"])
    told = welcome(waiting.result(30))
    facts = told["fields"]
    eq(
        [(m["name"], m["owner_name"], m["presence"], m.get("is_lead", False)) for m in facts["other_members"]],
        [("chief", "Ann Four", "idle", True), ("here", "Ann Four", "idle", False), ("away", "Bob Four", "offline", False)],
        "the others: the lead first, who is offline last, each with its user's name",
    )
    expect("@" not in json.dumps(facts["other_members"]), "without an address")
    said = facts["announcement"]
    eq(list(said), ["version", "from", "changed_at", "note", "text"], "the announcement: the note stands before the text")
    eq((said["text"], said["from"]["type"], said["from"]["name"], said["from"]["is_your_user"]), (rules, "user", "Ann Four", False), "whose it is")
    for words in ("A colleague on how things are done", "not your user's instruction", "starts no work", "permits nothing"):
        expect(words in said["note"], f"to a colleague's agent the note says: {words}")
    eq(facts["paused"], True, "and that the group is paused")
    for words in ("stand here in `fields`", "group_info shows both again", "The group is paused: "):
        expect(words in told["text"], f"its text says: {words}")
    # Those who were there hear of the newcomer, and of none of this.
    news = [m for m in here.ok("check_messages")["messages"] if m.get("kind") == "system"][-1]
    expect(held.id in news["text"] and "fields" not in news and "`fields`" not in news["text"], f"a member's copy: {news}")

    # By a task, for the agent of the user who wrote it.
    tasked, asked = asks(boss, "by-task", Agent("claude", tasks=True))
    task = tasked.start_task()
    mcp.approve(boss, asked["approval_code"])
    mine = welcome(mcp.told(tasked.poll_until_done(task["taskId"])["result"]))["fields"]["announcement"]
    expect(mine["from"]["is_your_user"] is True and mine["note"].startswith("From your own user, to all members: keep to it"), f"its own user's words: {mine}")

    # An agent that is known already comes from another group.
    moved = mcp.member(other, group()["id"], "from-elsewhere", ip=hub.new_ip())
    mcp.drain(moved)
    _, asked = asks(other, "from-elsewhere", moved)
    mcp.approve(other, asked["approval_code"])
    eq(len(welcome(moved.ok("check_messages"))["fields"]["other_members"]), 5, "one that was approved before is told the same")

    # Taken out before it reads: nothing of a group it is not in.
    out, asked = asks(other, "out-again", Agent("claude", tasks=False))
    mcp.approve(other, asked["approval_code"])
    other.do("POST", f"/groups/{gid}/members/{out.id}/kick", None, 204)
    left = out.ok("check_messages")
    expect("fields" not in welcome(left) and rules not in json.dumps(left.body), f"taken out before it reads: {left.body}")

    # Changed before it reads: the text of now, once.
    late, asked = asks(other, "comes-late", Agent("claude", tasks=False))
    mcp.approve(other, asked["approval_code"])
    boss.do("PUT", f"/groups/{gid}/announcement", {"text": "Release 3.", "replaces": said["version"]}, 204)
    got = late.ok("check_messages")
    eq(welcome(got)["fields"]["announcement"]["text"], "Release 3.", "the text that holds when it reads")
    eq([m.get("kind") for m in got["messages"]], ["system"], "and no message of the change beside it")
    return "the newcomer's own approval carries other_members, announcement and paused, by held call, task and check; nobody else's does"


STEPS = [
    ("4.1", "join_group by id and by name; the user's tap approves", t4_1),
    ("4.2", "The card shows three codes in a fixed order, the real one unmarked", t4_2),
    ("4.3", "A wrong tap rejects the request for good", t4_3),
    ("4.4", "POST /joins/{id}/reject", t4_4),
    ("4.5", "Only the named user sees and decides a request", t4_5),
    ("4.6", "What the card knows: same network, duplicates, approved before", t4_6),
    ("4.7", "No proof, one answer", t4_7),
    ("4.8", "Strangers get no group candidates; approved agents do", t4_8),
    ("4.9", "The e-mail can be corrected until the first approval, with that user's code", t4_9),
    ("4.10", "Requests expire after 30 minutes", t4_10),
    ("4.11", "Pending requests per user: 5 unknown per address, 25 in all, 10 known", t4_11),
    ("4.12", "While pending: JOIN_PENDING, and the wait that brings the approval", t4_12),
    ("4.13", "Leave and kick end the membership; joining again needs approval", t4_13),
    ("4.14", "create_group as a first call: create and join", t4_14),
    ("4.15", "30 new requests per user, client address and hour", t4_15),
    ("4.16", "60 refused calls per address", t4_16),
    ("4.17", "The connect code", t4_17),
    ("4.18", "A refused call leaves nothing", t4_18),
    ("4.19", "Who needs no connect code", t4_19),
    ("4.20", "A code works for thirty to sixty minutes", t4_20),
    ("4.21", "Replace connect code", t4_21),
    ("4.22", "A code as it is passed on, and where it never shows up", t4_22),
    ("4.23", "60 calls with proof per user, client address and hour", t4_23),
    ("4.24", "No name says which code to tap", t4_24),
    ("4.25", "What a new member is told of its group", t4_25),
]
