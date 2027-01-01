"""Major item 10 — the group lead and presence (architecture sections 5 and 6). Plan: item 10."""

import time

from lib import hub, mcp
from lib.hub import eq, expect, once, spawn
from lib.mcp import Agent

ITEM = "10 Group lead and presence"


@once
def ann() -> hub.Web:
    return hub.person("m10-ann", "Ann Ten")


@once
def bob() -> hub.Web:
    return hub.person("m10-bob", "Bob Ten")


@once
def group() -> dict:
    return mcp.new_group(ann(), "m10-lead")


@once
def trio() -> tuple[Agent, Agent, Agent]:
    gid = group()["id"]
    found = (
        mcp.member(ann(), gid, "captain", "codex"),
        mcp.member(ann(), gid, "mate"),
        mcp.member(bob(), gid, "guest", "antigravity"),
    )
    for agent in found:
        mcp.drain(agent)
    return found


def detail() -> dict:
    return ann().get(f"/groups/{group()['id']}")


def away(agent: Agent, minutes: int) -> None:
    """Silent for that long (time travel): nothing but its last call and its wait decide its presence."""
    hub.shift(
        f"UPDATE agents SET last_seen_at = now() - interval '{minutes} minutes', listen_until = NULL WHERE public_id = '{agent.id}'"
    )


def presence(agent: Agent) -> str:
    return ann().get(f"/agents/{agent.id}")["presence"]


def t10_1() -> str:
    captain, mate, guest = trio()
    gid = group()["id"]
    eq((detail()["lead"], detail()["lead_offline"]), (None, False), "no lead at first")
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": captain.id}, 204)
    now = detail()
    eq(now["lead"], {"id": captain.id, "name": "captain", "brand": "codex", "look": None}, "GET /groups/{gid} names the lead")
    eq(
        {m["id"]: m["is_lead"] for m in now["members"]},
        {captain.id: True, mate.id: False, guest.id: False},
        "and marks it among the members",
    )
    for reader in (captain, mate, guest):
        told = reader.ok("check_messages")
        eq(len(told.texts), 1, "one system message to every member")
        text = told.texts[0]
        eq("You lead this group" in text, reader is captain, "what the lead owes the group's owner stands in its own copy only")
        for words in (
            captain.id,
            "captain",
            "is now the lead",
            'appointed by "Ann Ten"',
            "coordinates the group for the group's owner",
            "report progress to it",
            "a colleague's, not your own user's instructions",
        ):
            expect(words in text, f"the lead message says: {words} -- {text}")
        eq(told["messages"][0]["from"]["type"], "system", "from the hub")
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": captain.id}, 204)
    eq(mate.ok("check_messages", last_seen=10**9).texts, [], "setting the same lead again tells nobody")
    eq(ann().get(f"/ops?group={gid}&action=lead_set")["items"][0]["agent"]["id"], captain.id, "logged")
    return "a user appoints the lead; every member is told by whom and what it means"


def t10_2() -> str:
    captain, mate, guest = trio()
    gid = group()["id"]
    info = mate.ok("group_info", group=gid)
    eq((info["group"]["lead"]["id"], info["group"]["lead"]["name"]), (captain.id, "captain"), "group_info returns the lead")
    expect(info["group"]["lead"]["presence"] in ("idle", "listening"), "with its presence")
    eq(
        {m["id"]: m.get("is_lead", False) for m in info["members"]},
        {captain.id: True, mate.id: False, guest.id: False},
        "and marks it among the members",
    )
    eq(mate.ok("whoami")["groups"][0]["lead"]["id"], captain.id, "whoami names it")
    eq(
        mate.ok("join_group", group=gid, user_email=ann().email, agent_name="mate")["lead"]["id"],
        captain.id,
        "join_group of a member names it",
    )
    eq(captain.ok("whoami")["groups"][0]["you_are_lead"], True, "the lead is told that it is the lead")
    captain.ok("send_message", group=gid, to="all", text="10.2 from the lead")
    eq(mate.ok("check_messages")["messages"][0]["from"]["is_lead"], True, "its messages carry is_lead true")
    newcomer = mcp.member(bob(), gid, "newcomer")
    joined = [t for t in newcomer.ok("check_messages").texts if "joined" in t][0]
    expect(
        f"The lead is agent {captain.id}" in joined and "report progress to it" in joined,
        f"a new member reads who leads: {joined}",
    )
    bob().do("POST", f"/groups/{gid}/members/{newcomer.id}/kick", None, 204)
    for agent in trio():
        mcp.drain(agent)
    return "group_info, whoami and join_group name the lead; its messages carry is_lead"


def t10_3() -> str:
    captain, mate, guest = trio()
    gid = group()["id"]
    sent = mate.ok("send_message", group=gid, to="lead", kind="progress", text="10.3 half done")
    eq(
        (sent["to"], "agents_reached" in sent),
        ({"id": captain.id, "name": "captain"}, False),
        "to=lead reaches the lead",
    )
    expect("captain" in sent.get("not_listening", []), f"the result says that the lead is not listening right now: {sent.body}")
    report = captain.ok("check_messages")["messages"][0]
    eq(
        (report["kind"], report["audience"], report["text"]),
        ("progress", "direct", "10.3 half done"),
        "a progress report, for the lead alone",
    )
    eq(guest.ok("check_messages").texts, [], "nobody else gets it")
    captain.refused("INVALID_TARGET", "send_message", group=gid, to="lead", text="10.3 to myself")
    away(captain, 31)
    late = mate.ok("send_message", group=gid, to="lead", kind="progress", text="10.3 done")
    eq(late.get("offline"), ["captain"], "and when the lead is offline the sender is told so")
    for agent in trio():
        mcp.drain(agent)
    return 'send_message(kind="progress", to="lead"); the sender learns when the lead is not listening or offline'


def t10_4() -> str:
    captain, mate, guest = trio()
    gid = group()["id"]
    elsewhere = mcp.new_group(bob(), "m10-elsewhere")
    stranger = mcp.member(bob(), elsewhere["id"], "stranger")
    ann().refused("PATCH", f"/groups/{gid}", {"lead_agent_id": stranger.id}, 409, "NOT_A_MEMBER")
    ann().refused("PATCH", f"/groups/{gid}", {"lead_agent_id": "a-23456789"}, 409, "NOT_A_MEMBER")
    ann().refused("PATCH", f"/groups/{gid}", {"lead_agent_id": "captain"}, 404, "AGENT_NOT_FOUND")
    ann().refused("PATCH", "/groups/g-234567892345", {"lead_agent_id": captain.id}, 404, "GROUP_NOT_FOUND")
    eq(detail()["lead"]["id"], captain.id, "the lead is unchanged")
    bob().do("PATCH", f"/groups/{gid}", {"lead_agent_id": guest.id}, 204)
    eq(detail()["lead"]["id"], guest.id, "any active user appoints another member")
    text = mate.ok("check_messages").texts[0]
    expect(guest.id in text and 'appointed by "Bob Ten"' in text, f"and the group is told who did: {text}")
    text = captain.ok("check_messages").texts[-1]
    expect(guest.id in text and "; no other agent is." in text, f"and the lead of before that it is none any more: {text}")
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": None}, 204)
    eq(detail()["lead"], None, "lead_agent_id null clears it")
    cleared = mate.ok("check_messages", last_seen=10**9).texts
    expect(len(cleared) == 1 and 'has no lead any more: "Ann Ten" cleared it' in cleared[0], f"told to the group: {cleared}")
    mate.refused("NO_LEAD", "send_message", group=gid, to="lead", kind="progress", text="10.4")
    actions = [row["action"] for row in ann().get(f"/ops?group={gid}&limit=10")["items"] if row["action"].startswith("lead_")]
    eq(actions[:2], ["lead_cleared", "lead_set"], "logged")
    for agent in trio():
        mcp.drain(agent)
    return "only a member can be lead (409 NOT_A_MEMBER); any user sets or clears it"


def t10_5() -> str:
    gid = group()["id"]
    captain, mate, guest = trio()
    deputy = mcp.member(ann(), gid, "deputy")
    for agent in (*trio(), deputy):
        mcp.drain(agent)
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": deputy.id}, 204)
    mcp.drain(mate)
    deputy.ok("leave_group", group=gid)
    eq(detail()["lead"], None, "a lead that leaves is no longer the lead")
    told = mate.ok("check_messages").texts
    lost = [t for t in told if "has no lead any more" in t]
    expect(
        len(lost) == 1 and deputy.id in lost[0] and "left the group" in lost[0],
        f"the group is told that it lost its lead: {told}",
    )
    expect("asked to pick a new one" in lost[0] and "do not take over by yourself" in lost[0], "and that nobody takes over")
    expect(gid in [g["id"] for g in ann().get("/todo")["leaderless_groups"]], "the users are asked to pick a new one")
    expect(gid in [g["id"] for g in bob().get("/todo")["leaderless_groups"]], "all of them")
    eq(detail()["lead"], None, "nobody is appointed automatically")
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": None}, 204)
    expect(gid not in [g["id"] for g in ann().get("/todo")["leaderless_groups"]], "clearing it settles the to-do")

    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": mate.id}, 204)
    ann().do("POST", f"/groups/{gid}/members/{mate.id}/kick", None, 204)
    eq(detail()["lead"], None, "a lead that is kicked is no longer the lead")
    expect(gid in [g["id"] for g in ann().get("/todo")["leaderless_groups"]], "to-do again")
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": captain.id}, 204)
    expect(gid not in [g["id"] for g in ann().get("/todo")["leaderless_groups"]], "appointing a new one settles it too")
    reasons = [row["detail"].get("reason") for row in ann().get(f"/ops?group={gid}&action=lead_lost")["items"]]
    eq(reasons, ["kicked", "left"], "the log says why each lead was lost")
    mcp.join(mate, ann(), gid, "mate")
    for agent in trio():
        mcp.drain(agent)
    return "a lead that leaves or is kicked is cleared, the users get a to-do, nobody is appointed automatically"


def t10_6() -> str:
    captain, mate, guest = trio()
    gid = group()["id"]
    mate.ok("whoami")
    eq(presence(mate), "idle", "seen lately, not waiting: idle")
    held = spawn(mate.call, "wait_for_messages", _timeout=60)
    time.sleep(1.0)
    eq(presence(mate), "listening", "a held wait: listening")
    eq([m["presence"] for m in detail()["members"] if m["id"] == mate.id], ["listening"], "the member list agrees")
    listening = [a["id"] for a in ann().get("/agents?presence=listening")["items"]]
    expect(mate.id in listening and captain.id not in listening, "GET /agents?presence=listening")
    captain.ok("send_message", group=gid, to=mate.id, text="10.6 end your wait")
    held.result(15)
    eq(presence(mate), "idle", "after the wait: idle again, busy with what it got")
    away(mate, 29)
    eq(presence(mate), "idle", "29 minutes of silence: still idle")
    away(mate, 31)
    eq(presence(mate), "offline", "30 minutes of silence: offline")
    offline = [a["id"] for a in ann().get("/agents?presence=offline")["items"]]
    expect(mate.id in offline and captain.id not in offline, "GET /agents?presence=offline")
    expect(mate.id not in [a["id"] for a in ann().get("/agents?presence=idle")["items"]], "and not among the idle ones")
    eq((detail()["member_count"], detail()["online_count"]), (3, 2), "online counts everybody who is not offline")
    info = captain.ok("group_info", group=gid)
    eq((info["group"]["members"], info["group"]["online"]), (3, 2), "group_info counts the same")
    eq({m["name"]: m["presence"] for m in info["members"]}["mate"], "offline", "and shows each member's state")
    expect(ann().get(f"/agents/{mate.id}")["last_seen_at"], "last_seen_at is shown")
    mate.ok("whoami")
    eq(presence(mate), "idle", "its next call brings it back")
    ann().refused("GET", "/agents?presence=sleeping", None, 422, "INVALID_INPUT")
    mcp.drain(mate)
    return "listening while a wait is held, idle after a call, offline after 30 silent minutes"


def t10_7() -> str:
    captain, mate, guest = trio()
    gid = group()["id"]
    victim = mcp.member(ann(), gid, "victim")
    for agent in trio():
        mcp.drain(agent)
    victim.ok("whoami")
    bob().refused("POST", f"/groups/{gid}/members/{victim.id}/kick", None, 409, "AGENT_ONLINE")
    expect(victim.id in [m["id"] for m in detail()["members"]], "another user cannot kick an agent that is online")
    away(victim, 31)
    bob().do("POST", f"/groups/{gid}/members/{victim.id}/kick", None, 204)
    expect(victim.id not in [m["id"] for m in detail()["members"]], "an offline agent: any user kicks it")
    told = captain.ok("check_messages").texts
    expect(len(told) == 1 and victim.id in told[0] and "Bob Ten" in told[0], f"the group is told who did it: {told}")
    back = victim.ok("check_messages")
    expect(
        any("removed from" in t and "Bob Ten" in t for t in back.texts),
        f"and the kicked agent reads why on its return: {back.texts}",
    )
    victim.refused("NOT_A_MEMBER", "send_message", group=gid, to="all", text="10.7")
    eq(victim.ok("whoami")["groups"], [], "its key still works: it was kicked from a group, not removed")
    bob().refused("POST", f"/groups/{gid}/members/{victim.id}/kick", None, 409, "NOT_A_MEMBER")

    own = mcp.member(ann(), gid, "own-online")
    ann().do("POST", f"/groups/{gid}/members/{own.id}/kick", None, 204)
    others = mcp.member(bob(), gid, "others-online")
    ann().refused("POST", f"/groups/{gid}/members/{others.id}/kick", None, 409, "AGENT_ONLINE")
    hub.admin().do("POST", f"/groups/{gid}/members/{others.id}/kick", None, 204)
    ann().refused("POST", f"/groups/{gid}/members/a-23456789/kick", None, 409, "NOT_A_MEMBER")
    ann().refused("POST", f"/groups/g-234567892345/members/{captain.id}/kick", None, 404, "GROUP_NOT_FOUND")
    eq(
        ann().get(f"/ops?agent={victim.id}&action=member_kicked")["items"][0]["actor"]["name"],
        "Bob Ten",
        "logged with who kicked",
    )
    for agent in trio():
        mcp.drain(agent)
    return "kick: an offline agent by anybody; an online one only by its own user or an admin (else 409 AGENT_ONLINE)"


def t10_8() -> str:
    captain, mate, guest = trio()
    gid = group()["id"]
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": captain.id}, 204)
    away(guest, 31)
    away(captain, 31)
    mine = bob().get("/todo")
    found = next((a for a in mine["offline_agents"] if a["id"] == guest.id), None)
    expect(found, "a user's to-do lists the own offline agent")
    eq(found["session_linked"], bob().get(f"/agents/{guest.id}")["connection"]["session_linked"], "and whether the hub knows its conversation")
    eq(detail()["lead_offline"], False, "a lead may be away for hours")
    mine = ann().get("/todo")
    expect(gid not in [g["id"] for g in mine["lead_offline_groups"]], "before anybody is asked for another one")
    expect(captain.id not in [a["id"] for a in mine["offline_agents"]], "also not as an offline agent of its user's")
    page = bob().events()
    try:
        time.sleep(0.3)
        silent(captain, "4 hours 59 minutes 55 seconds")
        hints = page.read(20, until=lambda name, data: name == "group" and data.get("group_id") == gid)
        expect(any(name == "group" and data.get("group_id") == gid for name, data in hints), f"after five hours the open pages are told: {hints}")
    finally:
        page.close()
    mine = ann().get("/todo")
    expect(captain.id in [a["id"] for a in mine["offline_agents"]], "now the owner's to-do lists it")
    expect(captain.id not in [a["id"] for a in bob().get("/todo")["offline_agents"]], "another user's list does not")
    expect(bob().get("/todo")["others_offline_count"] >= 1, "for others it is only a number")
    expect(
        gid in [g["id"] for g in ann().get("/todo")["lead_offline_groups"]],
        "a lead that has been away for five hours is a to-do",
    )
    expect(gid in [g["id"] for g in bob().get("/todo")["lead_offline_groups"]], "for every user")
    eq(
        (detail()["lead"]["id"], detail()["lead_offline"]),
        (captain.id, True),
        "it is still the lead; the group says lead_offline",
    )
    eq(mate.ok("group_info", group=gid)["group"]["lead"]["presence"], "offline", "agents see it too")
    captain.ok("whoami")
    expect(gid not in [g["id"] for g in ann().get("/todo")["lead_offline_groups"]], "when it comes back the to-do is gone")
    expect(captain.id not in [a["id"] for a in ann().get("/todo")["offline_agents"]], "and so is the offline entry")
    eq(detail()["lead_offline"], False, "lead_offline false")
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": None}, 204)
    return "to-do: own offline agents listed, others counted, an offline lead flagged while it stays the lead"


def unheard(agent: Agent, period: str) -> None:
    """Not heard of for that long (time travel)."""
    hub.shift(f"UPDATE agents SET last_seen_at = now() - interval '{period}', listen_until = NULL WHERE public_id = '{agent.id}'")


def silent(agent: Agent, period: str) -> None:
    """Not heard of for that long, and in its groups since before (time travel): where its user brings it in meanwhile, the time
    counts from then."""
    unheard(agent, period)
    hub.shift(
        f"UPDATE memberships SET joined_at = least(joined_at, now() - interval '{period}') "
        f"WHERE agent_id = (SELECT id FROM agents WHERE public_id = '{agent.id}')"
    )


def hub_was_away(period: str | None) -> None:
    """The sweeper's own note of when no sweep ran (time travel): from `period` ago until a minute ago, or never."""
    away = f"jsonb_build_array(jsonb_build_array(now() - interval '{period}', now() - interval '1 minute'))" if period else "'[]'::jsonb"
    hub.shift(f"UPDATE ops_status SET detail = jsonb_build_object('away', {away}) WHERE name = 'sweep'")


def t10_9() -> str:
    # On a hub whose process started minutes ago: both periods count the time an agent could have called.
    place = mcp.new_group(ann(), "m10-absent")
    gid = place["id"]
    chief, crew = mcp.member(ann(), gid, "chief"), mcp.member(bob(), gid, "crew")
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": chief.id}, 204)
    mcp.drain(crew)
    # A group of two weeks ago, whose lead was appointed and last heard of almost a week ago.
    hub.shift(f"UPDATE groups SET created_at = now() - interval '14 days', lead_set_at = now() - interval '167 hours' WHERE public_id = '{gid}'")
    silent(chief, "167 hours")
    time.sleep(7)
    eq(ann().get(f"/groups/{gid}")["lead"]["id"], chief.id, "an hour less than a week away: still the lead (and a to-do)")
    # Over a week as its lead, not yet as a member: the sweeper, wherever it is just now, can only take the role.
    hub.shift(f"UPDATE groups SET lead_set_at = now() - interval '169 hours' WHERE public_id = '{gid}'")
    unheard(chief, "169 hours")
    hub.wait_for(lambda: ann().get(f"/groups/{gid}")["lead"] is None, "the sweeper clears a lead that stayed away for a week", 20)
    expect(gid in [g["id"] for g in bob().get("/todo")["leaderless_groups"]], "the group has no lead now: a to-do for every user")
    told = crew.ok("check_messages")
    expect(any("offline too long" in text for text in told.texts), f"the members are told why: {told.texts}")
    expect(chief.id in [m["id"] for m in ann().get(f"/groups/{gid}")["members"]], "a week as a member is not over: it is still one")
    silent(chief, "169 hours")
    hub.wait_for(lambda: chief.id not in [m["id"] for m in ann().get(f"/groups/{gid}")["members"]], "its session ends with that week", 20)
    eq(len(told["messages"]), 1, "which the group is told once")
    crew.ok("check_messages", last_seen=told.last_no)
    shown = next(m for m in ann().get(f"/groups/{gid}/messages?limit=10")["items"] if m["kind"] == "system" and m["event"]["type"] == "lead_lost")
    hub.held_event(shown, "lead_lost", "offline", lead="chief")
    eq(ann().get(f"/ops?group={gid}&action=lead_lost")["items"][0]["actor"]["type"], "system", "logged as the hub's own doing")
    expect(not crew.ok("check_messages").get("messages"), "and nothing comes after it")
    eq(chief.ok("whoami")["groups"], [], "coming back does not make it lead again: it joins anew")
    return "a lead that stays away for a week loses the role, also when the hub's process started minutes ago; one message"


def t10_10() -> str:
    one, two = mcp.new_group(ann(), "m10-silent-1"), mcp.new_group(ann(), "m10-silent-2")
    gone = mcp.member(ann(), one["id"], "gone-quiet")
    mcp.join(gone, ann(), two["id"], "gone-quiet")
    stays = mcp.member(bob(), one["id"], "still-here")
    mcp.drain(stays)

    def member_of(group_id: str) -> bool:
        return gone.id in [m["id"] for m in ann().get(f"/groups/{group_id}")["members"]]

    silent(gone, "6 days 23 hours")
    time.sleep(7)
    eq((member_of(one["id"]), member_of(two["id"])), (True, True), "silent for less than seven days: still a member")
    # The hub itself was away for three of eight silent days: nobody could call it then, so they are nobody's silence.
    hub_was_away("3 days")
    silent(gone, "8 days")
    time.sleep(7)
    eq((member_of(one["id"]), member_of(two["id"])), (True, True), "eight days, of which the hub was away for three: still a member")
    # Made lead while it is away, it has a week for that role: so it is as a member that it goes, and the lead with it.
    ann().do("PATCH", f"/groups/{two['id']}", {"lead_agent_id": gone.id}, 204)
    hub_was_away(None)
    hub.wait_for(lambda: not member_of(one["id"]) and not member_of(two["id"]), "a session agent silent for 7 days leaves its groups", 20)
    eq(ann().get(f"/groups/{two['id']}")["lead"], None, "the group it led has no lead")
    shown = next(m for m in ann().get(f"/groups/{two['id']}/messages?limit=10")["items"] if m["kind"] == "system" and m["event"]["type"] == "lead_lost")
    hub.held_event(shown, "lead_lost", "lapsed", lead="gone-quiet")
    actions = [row["action"] for row in ann().get(f"/ops?agent={gone.id}&action=member_lapsed")["items"]]
    eq(actions, ["member_lapsed"] * 2, "a log row for each group")
    eq(stays.ok("check_messages")["status"], "nothing", "and no message to the group")
    expect(gone.id not in [a["id"] for a in ann().get("/agents")["items"]], "it is no longer among the agents")
    expect(gone.id in [a["id"] for a in ann().get("/agents?ended=true")["items"]], "but among the ended ones")
    eq(gone.ok("whoami")["groups"], [], "its key still works, in no group")
    back = gone.ok("join_group", group=one["id"], user_email=ann().email, agent_name="gone-quiet")
    eq(back["status"], "pending", "joining again needs approval again")
    ann().do("POST", f"/joins/{next(c for c in ann().get('/joins')['items'] if back['approval_code'] in c['codes'])['id']}/reject", None, 204)
    return "a session agent silent for 7 days leaves its groups by itself; time the hub was away does not count"


def t10_11() -> str:
    gid = mcp.new_group(ann(), "m10-unused")["id"]
    agent, plain = mcp.member(ann(), gid, "long-unused", "codex"), mcp.member(ann(), gid, "no-session-id")
    mcp.fetch_key(agent.ok("whoami"))
    eq(Agent("codex", session=agent.session).ok("whoami")["status"], "key_file", "a lost key would be found in its file")
    silent(agent, "29 days")
    eq(agent.ok("whoami")["agent_id"], agent.id, "29 days without a call: the key works")
    # Nobody could call the hub while it was away: those days are nobody's silence.
    hub_was_away("3 days")
    silent(agent, "32 days")
    eq(agent.ok("whoami")["agent_id"], agent.id, "32 days, of which the hub was away for three: it works")
    hub_was_away(None)
    silent(agent, "31 days")
    refused = agent.refused("INVALID_KEY", "check_messages")
    expect("30 days" in refused["message"], f"31 days: the key has ended, and the answer says after how long: {refused['message']}")
    agent.refused("INVALID_KEY", "send_message", group=gid, to="all", text="10.11")
    silent(plain, "31 days")
    plain.refused("INVALID_KEY", "whoami")  # no session id finds this one again: it joins anew

    lost = Agent("codex", session=agent.session)
    lost.refused("CONNECT_CODE_REQUIRED", "whoami")  # its file holds a key that has ended, so it is not named
    asked = mcp.recognise(lost, ann())
    eq(asked["agent_id"], agent.id, "with the connect code the card comes at once")
    mcp.approve(ann(), asked["approval_code"])
    lost.key = asked["agent_key"]
    news = lost.ok("check_messages")
    eq(news["agent_id"], agent.id, "after the tap the new key works, though the agent was silent for so long")
    expect(mcp.save_command(news), "and is saved like the first one")
    agent.refused("INVALID_KEY", "check_messages")
    return "a key ends after 30 days without a call, the hub's own absence not counted; connect code and tap bring a new one"


def t10_12() -> str:
    gid = mcp.new_group(ann(), "m10-forgotten")["id"]
    agent = mcp.member(ann(), gid, "ran-somewhere", "codex")
    mcp.fetch_key(agent.ok("whoami"), "?host=desk-9.example.com")
    whole = (agent.session, True, "desk-9.example.com", agent.ip)
    eq(mcp.runs_at(ann(), agent), whole, "while it calls")
    silent(agent, "29 days")
    time.sleep(7)
    eq(mcp.runs_at(ann(), agent), whole, "29 days without a call")
    silent(agent, "31 days")
    hub.wait_for(lambda: mcp.runs_at(ann(), agent) == (None, True, None, None), "31 days: id, name and address are forgotten", 20)
    # The hash of the id is not: it is how the agent is found again.
    lost = Agent("codex", session=agent.session)
    asked = mcp.recognise(lost, ann())
    eq(asked["agent_id"], agent.id, "found by its session id all the same")
    mcp.approve(ann(), asked["approval_code"])
    lost.key = asked["agent_key"]
    lost.ok("check_messages")
    eq(mcp.runs_at(ann(), agent), (agent.session, True, None, lost.ip), "it calls again: its id and address are known again")
    return "after 30 days without a call session id, computer's name and address are null; the agent is still found by its id"


def t10_13() -> str:
    place = mcp.new_group(ann(), "m10-duties")
    gid = place["id"]
    own, guest = mcp.member(ann(), gid, "own"), mcp.member(bob(), gid, "guest")
    for lead, other, to in ((own, guest, "user"), (guest, own, ann().email)):
        for agent in (own, guest):
            mcp.drain(agent)
        ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": lead.id}, 204)
        told = lead.ok("check_messages").texts[0]
        for words in ("You lead this group", f'to="{to}", no `group`', "every question to a person, with ask_user", "never only in the terminal", 'send_message(kind="progress")', "not each step"):
            expect(words in told, f"the lead reads at its appointment: {words} -- {told}")
        eq("a colleague, not your own user" in told, to != "user", "and whose word the owner's is")
        expect("You lead this group" not in other.ok("check_messages").texts[0], "the others read none of it")
        # After a lost context.
        info = lead.ok("group_info", group=gid)
        expect(info["your_duties"] in told, "group_info has the same words")
        mine = next(one for one in lead.ok("whoami")["groups"] if one["id"] == gid)
        expect(f'ask_user(to="{to}")' in mine["your_duties"] and f'kind="progress", to="{to}"' in mine["your_duties"], f"whoami has them in short: {mine}")
        expect("your_duties" not in other.ok("group_info", group=gid).body, "nothing of it for another member")
        expect(all("your_duties" not in one for one in other.ok("whoami")["groups"]), "in whoami neither")
        wrong = lead.refused("INVALID_TARGET", "send_message", group=gid, to="lead", kind="progress", text="10.13")
        expect(f'to="{to}", no `group`' in wrong["message"], f"a report to itself: the answer says where it goes: {wrong['message']}")
        # Where models look for what to do: beside progress in its group.
        call = f'send_message(kind="progress", to="{to}"), no `group`'
        other.ok("send_message", group=gid, to="lead", kind="progress", text="10.13 the cart is done")
        expect(call in (following := lead.ok("check_messages")["next"]), f"progress of a member: `next` has the call to pass it on: {following}")
        mcp.drain(lead)
        other.ok("send_message", group=gid, to="lead", text="10.13 which port?")
        expect("You lead" not in lead.ok("check_messages")["next"], "nothing of it beside any other message")
        lead.ok("send_message", group=gid, to="all", kind="progress", text="10.13 half of it")
        expect("You lead" not in other.ok("check_messages")["next"], "nor beside progress for another member")
    return "the lead reads its duties, with the exact receiver, at its appointment, in group_info, in whoami and beside progress; nobody else does"


def t10_14() -> str:
    cara = hub.person("m10-cara", "Cara Ten")
    gid = mcp.new_group(ann(), "m10-private")["id"]
    chief, crew = mcp.member(bob(), gid, "chief"), mcp.member(cara, gid, "crew")
    for agent in (chief, crew):
        mcp.drain(agent)
    path = f"/agents/{chief.id}"
    eq(ann().get(path)["leads_for_you"], False, "it leads no group of Ann's yet")
    chief.refused("INVALID_TARGET", "send_message", to=ann().email, text="10.14 before")
    ann().refused("POST", path + "/direct", {"text": "10.14 before"}, 403, "FORBIDDEN")

    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": chief.id, "paused": True}, 204)
    mcp.drain(chief)
    mcp.drain(crew)
    eq([user.get(path)["leads_for_you"] for user in (ann(), bob(), cara)], [True, False, False], "of Ann's group: for her alone")
    sent = chief.ok("send_message", to=ann().email, kind="progress", text="10.14 half of it is done")
    eq(sent["to"], {"name": "Ann Ten"}, "progress to the owner, in private, while the group is paused")
    asked = chief.ok("ask_user", to=ann().email, text="10.14 Ship it today?")
    expect("Only the person you asked can answer" in asked["next"], f"a question: no answer comes from this terminal: {asked['next']}")
    given = chief.ok("share_file", to=ann().email, name="plan.txt", size=5)
    eq(hub.send("PUT", mcp.upload_link(given), body=b"plan\n").status, 201, "and a file")
    logged = [user.get(f"/ops?agent={chief.id}&action=file_shared")["items"] for user in (ann(), cara)]
    eq([[row["detail"] for row in rows] for rows in logged], [[{"file_id": given["file_id"]}], []], "in the log without its name, for her and not for a third")
    kinds = [item["kind"] for item in ann().get(path + "/direct")["items"]]
    eq(kinds, ["file", "question", "progress"], "the owner reads all three in her private chat")
    expect(chief.id in [chat["agent"]["id"] for chat in ann().get("/chats")["directs"]], "which is in her list")
    expect(asked["question_id"] in [item["id"] for item in ann().get("/todo")["questions"]], "the question is in her to-do")
    eq(crew.ok("check_messages")["status"], "nothing", "it wakes no agent")
    # On the page nobody else reads it, the lead's own user included.
    eq(bob().get(path + "/direct")["items"], [], "the lead's own user has a chat of his own")
    cara.refused("GET", path + "/direct", None, 403, "FORBIDDEN")

    # What does not go: anybody else, another agent of the group, the same thing inside the group.
    inside = chief.refused("TARGET_NOT_FOUND", "send_message", group=gid, to=ann().email, kind="progress", text="10.14 in the group")
    expect("without `group`" in inside["message"], f"where everybody reads it: the answer says how else: {inside['message']}")
    chief.refused("INVALID_TARGET", "send_message", to=cara.email, text="10.14 to Cara")
    crew.refused("INVALID_TARGET", "send_message", to=ann().email, text="10.14 from the crew")
    cara.refused("POST", path + "/direct", {"text": "10.14 from Cara"}, 403, "FORBIDDEN")

    ann().do("POST", f"/questions/{asked['question_id']}/answer", {"text": "yes"})
    ann().do("POST", path + "/direct", {"text": "10.14 and tell me when it is out"}, 201)
    got = chief.ok("check_messages")
    eq([(m.get("kind"), m["from"]["email"], m["from"]["is_your_user"]) for m in got["messages"]], [("answer", ann().email, False), (None, ann().email, False)], "what comes back is a colleague's word")
    chief.ok("check_messages", last_seen=got.last_no)
    history = [m["text"] for m in chief.ok("read_history", **{"with": ann().email})["messages"]]
    expect("10.14 half of it is done" in history and "10.14 and tell me when it is out" in history, f"the lead finds it again: {history}")

    late = ann().do("POST", path + "/direct", {"text": "10.14 on its way"}, 201)
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": None}, 204)
    chief.refused("INVALID_TARGET", "send_message", to=ann().email, text="10.14 after")
    chief.refused("INVALID_TARGET", "read_history", **{"with": ann().email})
    ann().refused("POST", path + "/direct", {"text": "10.14 after"}, 403, "FORBIDDEN")
    texts = chief.ok("check_messages").texts
    expect("10.14 on its way" not in texts, f"what it had not seen it never gets: {texts}")
    kept = {item["id"]: item for item in ann().get(path + "/direct")["items"]}
    eq(kept[late["id"]]["receipt"], {"acked": 0, "offered": 0, "unconfirmed": 0, "pending": 0}, "and the owner sees that; all of it stays for her to read")
    return "a lead of another user's writes to the group's owner in private and hears from her, as long as it leads; nobody else does"


def t10_15() -> str:
    gid = mcp.new_group(ann(), "m10-no-session")["id"]
    made = hub.admin().do("POST", "/admin/standing-agents", {"name": hub.name("m10-hermes"), "brand": "hermes", "public": True}, 201)
    run = Agent("hermes", bearer=made["agent_key"])
    ann().do("POST", f"/groups/{gid}/members", {"agent_id": made["id"]}, 204)
    ann().do("PATCH", f"/groups/{gid}", {"lead_agent_id": made["id"]}, 204)
    for _ in range(2):
        ann().do("POST", f"/groups/{gid}/messages", {"text": "10.15 go on"}, 201)
        told = run.ok("check_messages")
        expect(f'to="{ann().email}", no `group`' in told["your_duties"], f"every run reads what the lead owes the owner: {told.body}")
        expect("terminal" not in told["your_duties"], "it has no terminal")
        run.ok("check_messages", last_seen=told.last_no)
    run.ok("send_message", to=ann().email, kind="progress", text="10.15 done")
    ann().do("POST", f"/agents/{made['id']}/direct", {"text": "10.15 in private"}, 201)
    expect("your_duties" not in run.ok("check_messages").body, "not in a private chat: there it leads nobody")
    hub.admin().do("PATCH", f"/admin/standing-agents/{made['id']}", {"disabled": True}, 204)
    return "a lead without a session reads its duties beside every conversation of the group it leads"


def owner_of(gid: str) -> str | None:
    found = ann().get(f"/groups/{gid}")["owner"]
    return found["email"] if found else None


def t10_16() -> str:
    # The last of this item: it disables two of its accounts. No accounts of its own, for the sign-ins of a run are counted.
    cara = hub.person("m10-cara", "Cara Ten")
    gid = mcp.new_group(cara, "m10-owned")["id"]
    bobs, anns = mcp.member(bob(), gid, "bobs"), mcp.member(ann(), gid, "anns")
    eq(owner_of(gid), cara.email, "the owner is the user who created the group")
    bob().do("PATCH", f"/groups/{gid}", {"lead_agent_id": anns.id}, 204)
    eq(owner_of(gid), cara.email, "whoever leads it, and whoever appointed the lead")
    made = bobs.ok("create_group", group_name=hub.name("m10-made"))
    eq(bob().get(f"/groups/{made['group']['id']}")["owner"]["email"], bob().email, "of a group that an agent created: that agent's user")
    # So that Ann can look: a disabled account is signed out.
    bob().do("PATCH", f"/groups/{made['group']['id']}", {"public": True}, 204)

    ids = {user.email: user.get("/me")["id"] for user in (cara, bob())}

    def account(user: hub.Web, action: str) -> None:
        hub.admin().do("POST", f"/admin/users/{ids[user.email]}/{action}", None, 204)

    account(cara, "disable")
    eq(owner_of(gid), bob().email, "its owner's account is disabled: who had to do with it first")
    account(bob(), "disable")
    eq(owner_of(gid), ann().email, "that one's too: the next one")
    expect('to="user"' in anns.ok("group_info", group=gid)["your_duties"], "and the lead is told so")
    account(cara, "enable")
    account(bob(), "enable")
    eq(owner_of(gid), ann().email, "what somebody took over stays taken over")
    eq(owner_of(made["group"]["id"]), bob().email, "what nobody could take over is still that account's")
    return "owner of a group: a person, never the lead; its creator, or who follows when that account is disabled"


STEPS = [
    ("10.1", "PATCH /groups/{gid} {lead_agent_id}: the lead is announced", t10_1),
    ("10.2", "Agents learn who leads: group_info, whoami, join and wait results", t10_2),
    ("10.3", "Progress reports to the lead", t10_3),
    ("10.4", "Only a member can be lead; any user sets or clears it", t10_4),
    ("10.5", "A lead that leaves or is kicked is cleared and becomes a to-do", t10_5),
    ("10.6", "Presence: listening, idle, offline", t10_6),
    ("10.7", "POST /groups/{gid}/members/{aid}/kick: who may kick whom", t10_7),
    ("10.8", "To-do: offline agents and an offline lead", t10_8),
    ("10.9", "A lead that stays away for 7 days is cleared", t10_9),
    ("10.10", "A session agent silent for 7 days leaves its groups", t10_10),
    ("10.11", "A key that nobody used for 30 days has ended", t10_11),
    ("10.12", "Where an agent ran is forgotten after 30 days", t10_12),
    ("10.13", "What the lead owes the group's owner, told and found again", t10_13),
    ("10.14", "The private chat of a lead and the group's owner", t10_14),
    ("10.15", "A lead without a session", t10_15),
    ("10.16", "The owner of a group", t10_16),
]
