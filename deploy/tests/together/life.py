"""People and agents at work on a hub, through its site alone: what a backup has to bring back. For "run.sh together".

life.py <url> <state file> begin      accounts, groups, agents that join, a public agent; works on every version since the first public one
life.py <url> <state file> day        messages of everybody, a question and its answer, private chats
life.py <url> <state file> dress      the look of the groups, pictures, an announcement, a file (since 0006)
life.py <url> <state file> see        what they see, as JSON: every message and every picture, by its sum
"""

import hashlib
import json
import pathlib
import random
import re
import struct
import sys
import urllib.error
import urllib.request
import zlib

URL, STATE, DO = sys.argv[1], pathlib.Path(sys.argv[2]), sys.argv[3]
state = json.loads(STATE.read_text()) if STATE.exists() else {"agents": {}, "groups": {}, "cookies": {}, "day": 0}
ADMIN = "admin@example.com"
PEOPLE = {ADMIN: "Admin", "ann@example.com": "安妮 Ann", "bob@example.com": "Bob O'Neil"}
# What a dump, a cut into pieces and a restore must bring back as it was.
ODD = [
    "備份測試：全形，標點。",
    'a\\tb \\n \\\\. it\'s "quoted" 100%\n\ttab, new line',
    '{"json": [1, null]}',
    "👩‍💻 e\u0301 é ｶﾅ",
    "\\.\nCOPY x FROM stdin;",
    "-- '; DROP TABLE messages; $$",
]


class Site:
    """The browser of one person. It stays signed in: the hub counts sign-ins."""

    def __init__(self, email: str) -> None:
        self.email = email
        if email not in state["cookies"]:
            self.sign_in()

    def sign_in(self) -> None:
        body = json.dumps({"email": self.email}).encode()
        answer = urllib.request.urlopen(
            urllib.request.Request(URL + "/api/auth/dev", body, {"X-Yanshu": "1", "Content-Type": "application/json"}), timeout=30
        )
        state["cookies"][self.email] = answer.headers["Set-Cookie"].split(";")[0]

    def raw(self, method: str, path: str, data: bytes | None = None, kind: str = "application/json") -> bytes:
        for last in (False, True):
            headers = {"X-Yanshu": "1", "Content-Type": kind, "Cookie": state["cookies"][self.email]}
            try:
                return urllib.request.urlopen(urllib.request.Request(URL + path, data, headers, method=method), timeout=30).read()
            except urllib.error.HTTPError as error:
                if error.code != 401 or last:
                    raise SystemExit(f"{method} {path}: {error.code} {error.read()[:300]!r}") from None
                self.sign_in()  # a restored hub knows no browser
        raise AssertionError

    def __call__(self, method: str, path: str, body: object = None) -> dict:
        return json.loads(self.raw(method, "/api" + path, None if body is None else json.dumps(body).encode()) or b"{}")


def tool(name: str, key: str = "", **arguments: object) -> dict:
    if key:
        arguments["agent_key"] = key
    call = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": arguments}}
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-06-18",
    }
    request = urllib.request.Request(URL + "/mcp", json.dumps(call).encode(), headers)
    text = urllib.request.urlopen(request, timeout=60).read().decode()
    events = [line.removeprefix("data:") for line in text.splitlines() if line.startswith("data:")]
    answers = [json.loads(event) for event in events or [text]]
    result = next(answer for answer in answers if answer.get("id") == 1)
    if "error" in result or result["result"].get("isError"):
        raise SystemExit(f"{name}: {json.dumps(result, ensure_ascii=False)[:600]}")
    found = result["result"].get("structuredContent")
    return found if isinstance(found, dict) else json.loads(result["result"]["content"][0]["text"])


def join(site: Site, email: str, name: str, group: str) -> None:
    code = site("GET", "/connect/code")["connect_code"]
    said = json.dumps(tool("join_group", group=group, user_email=email, agent_name=name, connect_code=code))
    tapped = re.search(r"\b[A-Z2-9]{3}-[A-Z2-9]{3}\b", said)[0]
    [asked] = [item for item in site("GET", "/joins?status=pending")["items"] if tapped in item["codes"]]
    site("POST", f"/joins/{asked['id']}/approve", {"code": tapped})
    state["agents"][name] = {"key": re.search(r"ak_[A-Za-z0-9_-]{20,}", said)[0], "group": group, "email": email}


def chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def picture(seed: int, size: int = 192) -> bytes:
    """A PNG that no other is like."""
    dice = random.Random(seed)
    colour = [dice.randrange(256) for _ in range(6)]
    rows = b"".join(
        b"\0"
        + b"".join(bytes((colour[(x // 24 + y // 24) % 2 * 3 + c] ^ (x * y >> 7)) & 255 for c in range(3)) for x in range(size))
        for y in range(size)
    )
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(rows))
        + chunk(b"IEND", b"")
    )


def begin() -> None:
    admin = Site(ADMIN)
    for email, name in PEOPLE.items():
        if email != ADMIN:
            admin("POST", "/admin/users", {"email": email, "display_name": name})
    ann = Site("ann@example.com")
    for name in ("前端 UI \\n %s é", "Backend", "空的群組"):
        state["groups"][name] = admin("POST", "/groups", {"name": name})["id"]
    front, back, _ = state["groups"].values()
    for site, email, name, group in (
        (admin, ADMIN, "Builder", front),
        (ann, "ann@example.com", "測試員", front),
        (ann, "ann@example.com", "Writer", back),
    ):
        join(site, email, name, group)
    made = admin("POST", "/admin/standing-agents", {"name": "Helper", "brand": "hermes"})
    state["standing"] = {"key": made["agent_key"], "id": admin("GET", "/standing-agents")["items"][0]["id"]}
    admin("POST", f"/groups/{front}/members", {"agent_id": state["standing"]["id"]})


def day() -> None:
    state["day"] += 1
    n = state["day"]
    sites = {email: Site(email) for email in PEOPLE}
    for i, (email, site) in enumerate(sites.items()):
        for group in list(state["groups"].values())[:2]:
            site("POST", f"/groups/{group}/messages", {"text": f"day {n}, {PEOPLE[email]}: {ODD[(n + i) % len(ODD)]}"})
    for i, (name, agent) in enumerate(state["agents"].items()):
        key = agent["key"]
        given = tool("check_messages", key)
        tool(
            "send_message",
            key,
            group=agent["group"],
            to="all",
            text=f"day {n}, {name}: {ODD[(n + i + 3) % len(ODD)]} "
            + "".join(random.Random(n * 10 + i).choices("abcdefghij 字", k=700)),
            last_seen=max([m["no"] for m in given.get("messages", [])], default=0) or 1,
        )
    asker = state["agents"]["Builder"]
    tool("ask_user", asker["key"], group=asker["group"], text=f"day {n}: 要部署嗎？")
    admin = sites[ADMIN]
    asked = admin("GET", "/questions?status=open")["items"][0]
    admin("POST", f"/questions/{asked['id']}/answer", {"text": f"好 {n} \\ '"})
    [mine] = [a for a in sites["ann@example.com"]("GET", "/agents")["items"] if a["name"] == "Writer"]
    sites["ann@example.com"](
        "POST", f"/agents/{mine['id']}/direct", {"text": f"私下 {n}: only ann and Writer {ODD[n % len(ODD)]}"}
    )


def dress() -> None:
    admin = Site(ADMIN)
    front, back, empty = state["groups"].values()
    admin("PATCH", f"/groups/{empty}", {"icon": "rocket"})
    for seed, group in enumerate((front, back)):
        admin.raw("PUT", f"/api/groups/{group}/picture", picture(seed + state["day"]), "image/png")
    held = admin("GET", f"/groups/{front}")["announcement"]
    admin(
        "PUT",
        f"/groups/{front}/announcement",
        {"text": f"第 {state['day']} 天：先測試再部署 \\ '", "replaces": held and held["id"]},
    )
    made = admin("POST", "/files", {"name": "圖 'a'.png", "size": len(picture(99))})
    admin.raw("PUT", made["upload_url"], picture(99), "application/octet-stream")
    admin("POST", f"/groups/{front}/files", {"file_ids": [made["id"]], "text": "看圖"})


def see() -> None:
    found: dict[str, object] = {}
    for email in PEOPLE:
        site = Site(email)
        lists = {group["name"]: f"/groups/{group['id']}/messages" for group in site("GET", "/groups")["items"]}
        if email == "ann@example.com":
            lists |= {
                f"private {a['name']}": f"/agents/{a['id']}/direct"
                for a in site("GET", "/agents")["items"]
                if a["name"] == "Writer"
            }
        for name, path in lists.items():
            rows, before = [], ""
            while True:
                part = site("GET", f"{path}?limit=50{before}")
                rows += [[m["id"], m["kind"], m["created_at"], m["sender"]["name"], m["text"]] for m in part["items"]]
                if not part["next"]:
                    break
                before = f"&before={part['next']}"
            found[f"{email} {name}"] = [len(rows), hashlib.sha256(json.dumps(rows).encode()).hexdigest()[:16]]
        for group in site("GET", "/groups")["items"]:
            worn = group.get("picture")
            found[f"{email} look of {group['name']}"] = [
                group.get("icon"),
                group.get("color"),
                worn and hashlib.sha256(site.raw("GET", worn)).hexdigest()[:16],
            ]
    print(json.dumps(found, ensure_ascii=False, indent=1))


{"begin": begin, "day": day, "dress": dress, "see": see}[DO]()
STATE.write_text(json.dumps(state, ensure_ascii=False))
