"""Major item 20 — Computers that open agents. Plan: doc/backend_api_test_plan.md, section 4, item 20.

Runs alone, with the accounts of the items 06, 07 and 16: the run has no sign-in left, and the to-do is compared whole. The
launcher is played here: it says what it is told to say, and opens nothing.
"""

import hashlib
import hmac
import secrets
import time
import uuid

from lib import hub, mcp
from lib.hub import EDGE, asserted, eq, expect, once, send
from lib.mcp import Agent

ITEM = "20 Computers that open agents"
PHASE = "last"

CLAUDE = {
    "cli": "claude-code", "version": "2.1.358", "resume": True, "new": True, "skips_permissions": "no", "default_efforts": ["low"],
    "models": [{"id": "claude-opus-5-6", "label": "Opus 5.6", "efforts": ["high", "xhigh"]}, {"id": "claude-haiku-4-5", "label": "Haiku 4.5", "efforts": []}],
}  # fmt: skip
CODEX = {"cli": "codex", "version": "0.180.0", "resume": False, "new": False, "new_why": "not_supported"}


class Launcher:
    def __init__(self, computer: str) -> None:
        self.key, self.computer, self.ip = "lk_" + secrets.token_urlsafe(32), computer, hub.new_ip()
        self.mark: str | None = None
        self.listed: dict[str, str] = {}
        self.agents: dict[str, str] = {}  # id -> state
        self.runs: dict[str, dict] = {}
        self.clis = [CLAUDE, CODEX]
        self.may_open = "folders"

    def call(self, method: str, path: str, body: object = None, key: str | None = "") -> hub.Response:
        headers = {"CF-Connecting-IP": self.ip} | ({} if key is None else {"Authorization": f"Bearer {key or self.key}"})
        return send(method, f"{EDGE}/api/agent/launcher/{path}", headers=headers, json_body=body, timeout=60)

    def ok(self, method: str, path: str, body: object = None) -> dict:
        answer = self.call(method, path, body)
        expect(answer.status in (200, 204), f"{method} {path} of a launcher: {answer!r}")
        return answer.json() if answer.body else {}

    def refused(self, status: int, code: str, method: str, path: str, body: object = None, key: str | None = "") -> dict:
        answer = self.call(method, path, body, key)
        eq((answer.status, answer.code), (status, code), f"{method} {path} of a launcher")
        asserted(code)
        return answer.error

    def hello(self, code: str | None) -> dict:
        system = {"os": "linux", "version": "24.04"}
        return {"protocol": 1, "connect_code": code or "", "computer": self.computer, "system": system, "version": "1.3.2"}

    def asks(self, user: hub.Web) -> dict:
        return self.ok("POST", "pair", self.hello(hub.code_for(user.email)))

    def report(self, **more: object) -> None:
        agents = [{"agent_id": id, "state": state, "folder": "works/site", "folder_id": "f-site"} for id, state in self.agents.items()]
        runs = [{"run": run} | said for run, said in self.runs.items()]
        settings = {"resume": "seen", "new": self.may_open, "remote_control": True}
        folders = [{"id": "f-site", "label": "works/site"}]
        said = {"protocol": 1, "version": "1.3.2", "computer": self.computer, "system": {"os": "linux", "version": "24.04"}, "gave_up": False}
        eq(self.ok("POST", "report", said | {"clis": self.clis, "folders": folders, "settings": settings, "agents": agents, "runs": runs} | more), {}, "report")

    def poll(self) -> list[dict]:
        answer = self.ok("POST", "poll", {"protocol": 1, "list": self.mark})
        if "list" in answer:
            self.mark, self.listed = answer["list"]["mark"], {one["tag"]: one["agent_id"] for one in answer["list"]["agents"]}
        return answer["commands"]

    def says(self, run: str, state: str, error: str | None = None) -> None:
        self.runs[run] = {"state": state, "error": error}
        self.report()

    def tag(self, cli: str, session: str) -> str:
        """Made on the computer, of the launcher's key and a conversation's id."""
        mine, its = hashlib.sha256(self.key.encode()).digest(), hashlib.sha256(f"{cli}:{session}".encode()).digest()
        return hmac.digest(mine, its, "sha256").hex()


@once
def ann() -> hub.Web:
    return hub.person("m06-ann", "Ann Six")


@once
def cat() -> hub.Web:
    return hub.person("m07-ann", "Ann Seven")


@once
def bob() -> hub.Web:
    return hub.person("m16-ann", "Ann Sixteen")


def outsiders() -> tuple[hub.Web, hub.Web]:
    return bob(), hub.admin()


def let_in(user: hub.Web, one: Launcher) -> str:
    asked = one.asks(user)
    user.do("POST", f"/launchers/{asked['launcher_id']}/approve", {"code": asked["approval_code"]}, 204)
    return asked["launcher_id"]


def computer(user: hub.Web, lid: str) -> dict:
    return next(one for one in user.get("/launchers")["items"] if one["id"] == lid)


def press(path: str, body: object = None) -> None:
    ann().do("POST", path, body, 202)


@once
def group() -> str:
    return mcp.new_group(ann(), "m20-group", private=True)["id"]


@once
def agents() -> dict[str, tuple[Agent, str]]:
    found = {}
    for name in ("one", "three", "two"):
        agent, session = Agent("claude"), str(uuid.uuid4())
        mcp.join(agent, ann(), group(), name, session_id=session)
        found[name] = agent, session
    return found


@once
def site() -> tuple[Launcher, str]:
    """A computer of Ann's with three agents."""
    one = Launcher("site.local")
    lid = let_in(ann(), one)
    agents()
    eq(one.poll(), [], "nothing to do yet")
    one.agents = {agent.id: "open" for agent, _ in agents().values()}
    one.report()
    return one, lid


def waits(agent: Agent) -> None:
    mcp.drain(agent)
    agent.start_task()


def reboot(one: Launcher) -> None:
    """All that was open there is cut off, and nobody waits."""
    ids = ", ".join(f"'{id}'" for id in one.agents)
    hub.shift(f"UPDATE agents SET last_seen_at = now() - interval '2 hours', listen_until = now() - interval '1 hour' WHERE public_id IN ({ids})")
    hub.sql(f"UPDATE wait_tasks SET updated_at = now() - interval '1 hour' WHERE agent_id IN (SELECT id FROM agents WHERE public_id IN ({ids}))")
    one.report()
    one.agents = dict.fromkeys(one.agents, "cut")
    one.report()


def states(lid: str) -> dict[str, str | None]:
    return {a["agent"]["name"]: a["run"] and a["run"]["state"] for a in computer(ann(), lid)["agents"]}


def cards() -> list[dict]:
    return ann().get("/todo")["cut_off"]


def t20_1() -> str:
    one = Launcher("first.local")
    user = ann()
    asked = one.asks(user)
    lid, code = asked["launcher_id"], asked["approval_code"]
    eq(sorted(asked), ["approval_code", "expires_at", "launcher_id", "status"], "what the terminal gets")
    eq((one.ok("POST", "pair", one.hello(None)), one.ok("GET", "pair")), (asked, asked), "asked again: the same request")
    one.refused(401, "LAUNCHER_UNKNOWN", "POST", "poll", {"protocol": 1})
    one.refused(401, "LAUNCHER_UNKNOWN", "GET", "pair", key=None)
    [card] = [c for c in user.get("/todo")["launchers"] if c["id"] == lid]
    expect(code in card["codes"] and len(card["codes"]) == 3 and card["computer"] == "first.local", "the card: three codes and the computer")
    for who in outsiders():
        expect(lid not in str(who.get("/todo")), f"no card for {who.name}")
        who.refused("POST", f"/launchers/{lid}/approve", {"code": code}, 404, "LAUNCHER_NOT_FOUND")
        who.refused("POST", f"/launchers/{lid}/reject", None, 404, "LAUNCHER_NOT_FOUND")
    user.do("POST", f"/launchers/{lid}/approve", {"code": code}, 204)
    eq(one.ok("GET", "pair"), {"status": "active", "launcher_id": lid, "account": user.email}, "who let it in")
    eq(user.refused("POST", f"/launchers/{lid}/approve", {"code": code}, 409, "JOIN_CLOSED")["status"], "active", "pressed twice")
    expect(not computer(user, lid)["online"], "it has not called yet")
    eq(one.poll(), [], "nothing to do")
    expect(computer(user, lid)["online"] and code not in str(user.get("/launchers")), "it is there")
    user.do("PATCH", f"/launchers/{lid}", {"name": "The first"}, 204)
    eq(computer(user, lid)["name"], "The first", "its name is the user's to choose")
    for who in outsiders():
        expect(lid not in str(who.get("/launchers")), f"not in the list of {who.name}")
        for method, path, body in (("PATCH", "", {"name": "x"}), ("DELETE", "", None), ("POST", "/restore", {"agent_ids": ["a-23456789"]}), ("POST", "/take-back", None)):
            who.refused(method, f"/launchers/{lid}{path}", body, 404, "LAUNCHER_NOT_FOUND")
    return "asked, one card for its user alone, approved by the code of its terminal, renamed"


def t20_2() -> str:
    user, one = cat(), Launcher("second.local")
    one.refused(422, "CONNECT_CODE_REQUIRED", "POST", "pair", one.hello(None))
    one.refused(422, "INVALID_CONNECT_CODE", "POST", "pair", one.hello("cc_" + "x" * 20))
    one.refused(409, "LAUNCHER_TOO_OLD", "POST", "pair", one.hello("x") | {"protocol": 0})
    one.refused(422, "INVALID_INPUT", "POST", "pair", {"protocol": 1, "connect_code": 5})
    eq(one.refused(413, "TOO_LONG", "POST", "pair", one.hello("x" * 262144))["limit"], 262144, "how much it may say")
    asked = one.asks(user)
    lid = asked["launcher_id"]
    codes = next(c for c in user.get("/todo")["launchers"] if c["id"] == lid)["codes"]
    user.refused("POST", f"/launchers/{lid}/approve", {"code": next(c for c in codes if c != asked["approval_code"])}, 409, "WRONG_CODE")
    eq(one.ok("GET", "pair")["status"], "rejected", "a wrong tap turns it away")
    asked = one.asks(user)
    user.do("POST", f"/launchers/{asked['launcher_id']}/reject", None, 204)
    eq(one.ok("GET", "pair")["status"], "rejected", "and so does a no")
    asked = one.asks(user)
    hub.shift(f"UPDATE launchers SET expires_at = now() - interval '1 second' WHERE id = '{asked['launcher_id']}'")
    eq(one.ok("GET", "pair")["status"], "expired", "nobody tapped")
    eq(user.refused("POST", f"/launchers/{asked['launcher_id']}/approve", {"code": asked["approval_code"]}, 409, "JOIN_CLOSED")["status"], "expired", "too late")
    lid = let_in(user, one)
    eq(one.call("DELETE", "pair").status, 204, "the computer leaves by itself")
    eq(one.refused(401, "LAUNCHER_REVOKED", "POST", "poll", {"protocol": 1})["close"], False, "its key has ended")
    user.refused("DELETE", f"/launchers/{lid}", None, 404, "LAUNCHER_NOT_FOUND")
    full = [let_in(user, Launcher(f"many-{n}")) for n in range(10)]
    last = Launcher("one-too-many")
    eq(last.refused(409, "TOO_MANY_LAUNCHERS", "POST", "pair", last.hello(hub.code_for(user.email)))["limit"], 10, "how many a user may have")
    for id in full:
        user.do("DELETE", f"/launchers/{id}", None, 204)
    return "no code, a wrong one, too old, too long; a wrong tap, a no, too late; left; ten at most"


def t20_3() -> str:
    one, lid = site()
    hers = agents()
    his = mcp.member(cat(), mcp.new_group(cat(), "m20-other")["id"], "his")
    wanted = {one.tag("claude-code", session): agent.id for agent, session in hers.values()}
    eq({tag: id for tag, id in one.listed.items() if id in wanted.values()}, wanted, "the list: a tag for each of its user's conversations")
    expect(his.id not in one.listed.values(), "and nobody else's")
    one.agents[his.id] = "open"
    one.report()
    del one.agents[his.id]
    seen = computer(ann(), lid)
    eq([a["agent"]["name"] for a in seen["agents"]], ["one", "three", "two"], "what is not its user's is not taken")
    eq((seen["clis"][0]["models"][0]["efforts"], seen["clis"][1]["new_why"]), (["high", "xhigh"], "not_supported"), "what its CLIs can do")
    eq(seen["folders"], [{"id": "f-site", "label": "works/site"}], "its folders, by the last two names")
    started = time.monotonic()
    held = hub.spawn(one.poll)
    time.sleep(1)
    expect(not held.done(), "nothing new: the call is held")
    newer = hub.spawn(one.poll)
    eq(held.result(10), [], "a newer call ends the one before")
    extra = mcp.member(ann(), group(), "extra", "codex")
    newer.result(20)
    expect(extra.id in one.listed.values(), f"a new agent changes the list ({time.monotonic() - started:.0f} s)")
    ann().do("POST", f"/agents/{extra.id}/remove", None, 204)
    return "tags of its user's agents alone; clis, models, folders; held, ended by a newer one, woken by a new agent"


def t20_4() -> str:
    one, lid = site()
    hers = {name: agent for name, (agent, _) in agents().items()}
    at = f"/launchers/{lid}"
    reboot(one)
    [card] = cards()
    eq(([a["agent"]["name"] for a in card["agents"]], card["launcher"]["id"]), (["one", "three", "two"], lid), "one card for the computer")
    expect(not set(one.agents) & {a["id"] for a in ann().get("/todo")["offline_agents"]}, "and not among the offline ones as well")
    press(f"{at}/restore", {"agent_ids": list(one.agents)})
    first = one.poll()
    eq([(c["do"], c["agent_id"]) for c in first], [("resume", hers["one"].id), ("resume", hers["three"].id)], "two at a time")
    eq(states(lid), {"one": "sent", "three": "sent", "two": "asked"}, "what the page shows")
    ann().do("POST", f"{at}/take-back", None, 204)
    eq(states(lid)["two"], None, "the rest is not opened")
    press(f"{at}/restore", {"agent_ids": [hers["two"].id]})
    held = hub.spawn(one.poll)
    one.agents[hers["one"].id] = "open"
    one.says(first[0]["run"], "open")
    waits(hers["one"])
    [third] = held.result(20)
    eq(third["agent_id"], hers["two"].id, "the next one, once the first waits for messages")
    one.says(first[1]["run"], "failed", "FOLDER_GONE")
    one.agents[hers["two"].id] = "open"
    one.says(third["run"], "open")
    waits(hers["two"])
    [card] = cards()
    eq({a["agent"]["name"]: (a["run"] or {}).get("error") for a in card["agents"]}, {"one": None, "three": "FOLDER_GONE", "two": None}, "why one did not open")
    ann().do("POST", f"{at}/dismiss", {"agent_ids": [hers["three"].id]}, 204)
    eq(cards(), [], "not needed: the card is gone")
    expect(hers["three"].id in [a["id"] for a in ann().get("/todo")["offline_agents"]], "and it is an offline one like others")
    ann().refused("POST", f"{at}/restore", {"agent_ids": ["a-23456789"]}, 404, "AGENT_NOT_FOUND")
    other = mcp.member(ann(), group(), "elsewhere")
    eq(ann().refused("POST", f"{at}/restore", {"agent_ids": [other.id]}, 409, "NOT_LAUNCHABLE")["why"], "NOT_SEEN_HERE", "one it has not")
    one.clis = [CLAUDE | {"skips_permissions": "refused"}, CODEX]
    one.report()
    eq(ann().refused("POST", f"{at}/restore", {"agent_ids": [hers["three"].id]}, 409, "NOT_LAUNCHABLE")["why"], "SKIPS_PERMISSIONS", "one that asks for nothing")
    one.clis = [CLAUDE, CODEX]
    one.report()
    hub.shift(f"UPDATE launchers SET last_call_at = now() - interval '5 minutes' WHERE id = '{lid}'")
    ann().refused("POST", f"{at}/restore", {"agent_ids": [hers["three"].id]}, 409, "LAUNCHER_AWAY")
    return "one card; two at a time, the next when one waits; the rest taken back; why one failed; not needed; away"


def t20_5() -> str:
    one, lid = site()
    one.report()
    gid, at = group(), f"/launchers/{lid}/start"
    body = {"group_id": gid, "cli": "claude-code", "name": "tests", "folder_id": "f-site", "model": "claude-opus-5-6", "effort": "xhigh", "remote_control": False}
    for wrong in ({"effort": "low"}, {"model": "gpt"}, {"folder_id": None}, {"name": " "}):
        ann().refused("POST", at, body | wrong, 422, "INVALID_INPUT")
    for wrong, why in (({"folder_id": "f-else"}, "FOLDER_NOT_ALLOWED"), ({"cli": "codex", "model": None, "effort": None}, "NOT_SUPPORTED")):
        eq(ann().refused("POST", at, body | wrong, 409, "NOT_LAUNCHABLE")["why"], why, str(wrong))
    ann().refused("POST", at, body | {"group_id": mcp.new_group(cat(), "m20-hidden", private=True)["id"]}, 404, "GROUP_NOT_FOUND")
    bob().refused("POST", at, body | {"group_id": mcp.new_group(bob(), "m20-bobs")["id"]}, 404, "LAUNCHER_NOT_FOUND")
    press(at, body)
    eq([c["name"] for c in computer(ann(), lid)["coming"]], ["tests"], "on its way")
    [command] = one.poll()
    join, run = command.pop("join"), command.pop("run")
    eq(command, {"do": "start", "cli": "claude-code", "name": "tests", "folder": "f-site", "model": "claude-opus-5-6", "effort": "xhigh", "remote_control": False}, "the command")
    hub.no_connect_code(ann().get("/launchers"), "the list of computers")
    hub.no_connect_code(ann().get("/ops?limit=50"), "the log")
    new, session = Agent("claude", tasks=False), str(uuid.uuid4())
    asked = {"group": join["group"], "user_email": join["address"], "agent_name": "tests", "connect_code": join["code"], "session_id": session}
    got = new.ok("join_group", **asked)
    new.id, new.key = got["agent_id"], got["agent_key"]
    eq((got["status"], join["group"]), ("active", gid), "in the group at once, without a card")
    Agent("claude", tasks=False).refused("INVALID_CONNECT_CODE", "join_group", **asked | {"session_id": str(uuid.uuid4())})
    one.poll()
    eq(one.listed[one.tag("claude-code", session)], new.id, "the launcher knows it by its conversation")
    one.agents[new.id] = "open"
    one.says(run, "open")
    seen = computer(ann(), lid)
    eq((seen["coming"], [a["run"]["id"] for a in seen["agents"] if a["agent"]["id"] == new.id]), ([], [run]), "no longer on its way: it stands among the agents")
    line = next(m for m in ann().get(f"/groups/{gid}/messages")["items"] if m["kind"] == "system")
    hub.held_event(line, "joined", agent="tests", by="Ann Six", inviter=None)
    one.may_open = "no"
    one.report()
    eq(ann().refused("POST", at, body, 409, "NOT_LAUNCHABLE")["why"], "NOT_ALLOWED_HERE", "where that computer allows none")
    one.may_open = "folders"
    one.report()
    return "what is refused; the command; joined with its own invitation, once, for one conversation; no invitation in what the page reads"


def t20_6() -> str:
    one, lid = site()
    press(f"/launchers/{lid}/start", {"group_id": group(), "cli": "claude-code", "name": "short", "folder_id": "f-site"})
    [command] = one.poll()
    run = command["run"]
    one.says(run, "open")
    for who in outsiders():
        who.refused("POST", f"/runs/{run}/stop", None, 404, "LAUNCH_NOT_FOUND")
    press(f"/runs/{run}/stop")
    eq(one.poll(), [{"run": run, "do": "stop"}], "to be closed")
    one.says(run, "closed")
    eq(computer(ann(), lid)["coming"], [], "closed")
    rows = [(r["action"], r["group"]) for r in ann().get("/ops?limit=50")["items"] if r["action"].startswith("launch")]
    for action in ("launcher_paired", "launch_asked", "launch_opened", "launch_failed", "launch_closed"):
        expect((action, None) in rows, f"{action} in the log of its user, without a group")
    for who in outsiders():
        expect(not any(r["action"].startswith("launch") for r in who.get("/ops?limit=200")["items"] if lid in str(r) or "site" in str(r)), f"and not in that of {who.name}")
    eq(ann().call("DELETE", f"/launchers/{lid}?close=true").status, 204, "the computer is taken off, with what it opened")
    for method, path, body in (("POST", "poll", {"protocol": 1}), ("GET", "pair", None)):
        eq(one.refused(401, "LAUNCHER_REVOKED", method, path, body)["close"], True, "it is told to close them")
    expect(lid not in str(ann().get("/launchers")) and "launcher_revoked" in [r["action"] for r in ann().get("/ops?limit=20")["items"]], "gone, and in the log")
    return "closed from the page; the log is its user's; the key ended, with what it opened"


STEPS = [
    ("20.1", "A computer asks to be let in, and its user lets it", t20_1),
    ("20.2", "What is refused, a wrong tap, a no, too late; it leaves; ten at most", t20_2),
    ("20.3", "What it is told and tells; the held call", t20_3),
    ("20.4", "After a reboot: bring back what was cut off", t20_4),
    ("20.5", "A new agent, and its own invitation", t20_5),
    ("20.6", "Closing; the log; the end of the key", t20_6),
]
