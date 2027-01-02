"""Major item 01 — the stack and its two doors. Plan: doc/backend_api_test_plan.md, section 4, item 01."""

import hashlib
import io
import json
import re
import tarfile
from pathlib import Path

from lib import hub
from lib.hub import BASE, EDGE, eq, expect, send

ITEM = "01 Stack, health and the two doors"

# What makes a directive of the policy reach another host: an address, a wildcard, a bare scheme.
_ELSEWHERE = re.compile(r"[a-z]+://|\*|(?:^|\s)(?:https?|wss?):(?=\s|$)")

# Chinese: Han characters, their punctuation, full-width forms.
_CJK = re.compile(r"[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]")


def t1_1() -> str:
    for door in (BASE, EDGE):
        answer = send("GET", f"{door}/healthz")
        eq((answer.status, answer.json()), (200, {"status": "ok"}), f"GET /healthz at {door}")
        eq(answer.headers.get("cache-control"), "no-store", "health answers are not cached")
    return "200 {status: ok} on both doors"


def t1_2() -> str:
    page = send("GET", f"{BASE}/")
    eq(page.status, 200, "the page")
    expect("text/html" in page.headers["content-type"] and b'<div id="app"' in page.body, "GET / is the web page")
    eq(page.headers.get("cache-control"), "no-cache", "the page itself is always asked for again")
    deep = send("GET", f"{BASE}/groups/g-anything")
    eq((deep.status, deep.body), (200, page.body), "a path of the page gets the same page")
    eq(send("GET", f"{BASE}/assets/no-such-file.js").status, 404, "a missing asset is a 404, not the page")
    eq(send("GET", f"{BASE}/.well-known/oauth-authorization-server").status, 404, "no OAuth metadata is claimed")
    return "page, deep link, missing asset 404, /.well-known 404"


def t1_3() -> str:
    wanted = {
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "referrer-policy": "same-origin",
        "x-robots-tag": "noindex",
        "cross-origin-opener-policy": "same-origin",
        "cross-origin-resource-policy": "same-origin",
    }
    for path in ("/", "/api/auth/options", "/healthz", "/api/no-such-route"):
        answer = send("GET", f"{BASE}{path}")
        for header, value in wanted.items():
            eq(answer.headers.get(header), value, f"{header} on {path}")
        policy = answer.headers.get("content-security-policy", "")
        expect("default-src 'none'" in policy and "frame-ancestors 'none'" in policy, f"a strict CSP on {path}: {policy}")
        # The player of the help page's video, for a frame only; the slash at the end keeps that host's other pages out.
        elsewhere = [part.strip() for part in policy.split(";") if _ELSEWHERE.search(part)]
        eq(elsewhere, ["frame-src https://www.youtube-nocookie.com/embed/"], f"what the CSP on {path} opens to another host")
        eq(answer.headers.get("server"), "nginx", "no server version")
    return "nosniff, DENY, CSP default-src 'none' with one address, the player's, for frames; same-origin referrer; no version"


def t1_4() -> str:
    eq(send("GET", f"{EDGE}/healthz").headers.get("strict-transport-security"), "max-age=31536000", "HSTS through the edge")
    expect("strict-transport-security" not in send("GET", f"{BASE}/healthz").headers, "no HSTS on the plain door")
    return "HSTS only where the request came as https"


def t1_5() -> str:
    for method, path in (("GET", "/api/no-such-route"), ("POST", "/api/no/such/route"), ("DELETE", "/api/groups")):
        answer = send(method, f"{BASE}{path}", headers={"X-Anser": "1"})
        expect(answer.status in (404, 405), f"{method} {path}: {answer!r}")
        expect(answer.error.get("code"), f"{method} {path} answers JSON with a code: {answer!r}")
    missing = send("GET", f"{BASE}/api/no-such-route")
    eq((missing.status, missing.code), (404, "NOT_FOUND"), "an unknown /api address")
    hub.asserted("NOT_FOUND")
    # The page words the code in its own language (architecture section 15): the sentence is an English fallback.
    expect(missing.error["message"] and not _CJK.search(missing.text), f"its sentence is English: {missing.text}")
    files = send("GET", f"{BASE}/files/no-such-thing")
    eq((files.status, files.code), (404, "NOT_FOUND"), "an unknown /files address")
    expect(not _CJK.search(files.error["message"]), "/files answers in English, for a shell")
    eq(send("GET", f"{BASE}/mcp").status, 405, "GET /mcp: the endpoint takes POST only")
    return "404 NOT_FOUND as JSON under /api and /files; GET /mcp 405"


def t1_6() -> str:
    asked = {"Origin": "https://evil.example.com", "Access-Control-Request-Method": "POST"}
    for method, path in (("OPTIONS", "/api/groups"), ("GET", "/api/auth/options"), ("OPTIONS", "/mcp"), ("GET", "/healthz")):
        answer = send(method, f"{BASE}{path}", headers=asked)
        found = [name for name in answer.headers if name.startswith("access-control-")]
        eq(found, [], f"no CORS header on {method} {path}")
    return "no Access-Control-* header anywhere"


def t1_7() -> str:
    for path in ("/api/auth/options", "/api/me", "/api/groups", "/api/no-such-route"):
        eq(send("GET", f"{BASE}{path}").headers.get("cache-control"), "no-store", f"Cache-Control of {path}")
    return "no-store on API answers, refusals included"


def t1_8() -> str:
    """Whose address counts: what Docker gives on the plain door, CF-Connecting-IP only through the edge."""
    boss = hub.admin()
    made = boss.do("POST", "/admin/standing-agents", {"name": hub.name("door-probe"), "brand": "hermes"}, 201)
    key, aid = made["agent_key"], made["id"]

    def source() -> str | None:
        return next(a for a in boss.get("/standing-agents")["items"] if a["id"] == aid)["last_source"]

    forged = send("GET", f"{BASE}/api/agent/wake", headers={"Authorization": f"Bearer {key}", "CF-Connecting-IP": "203.0.113.77"})
    eq(forged.status, 200, "the wake check on the plain door")
    plain = source()
    expect(plain and plain != "203.0.113.77", f"a CF-Connecting-IP from elsewhere is a claim and is dropped: {plain}")
    hub.shift(f"UPDATE agents SET last_source_at = now() - interval '1 minute' WHERE public_id = '{aid}'")
    through = send(
        "GET", f"{EDGE}/api/agent/wake", headers={"Authorization": f"Bearer {key}", "CF-Connecting-IP": "203.0.113.78"}
    )
    eq(through.status, 200, "the wake check through the edge")
    eq(source(), "203.0.113.78", "through the edge the hub sees the address Cloudflare names")
    boss.do("PATCH", f"/admin/standing-agents/{aid}", {"disabled": True}, 204)
    return f"plain door: {plain}; edge: 203.0.113.78"


def t1_9() -> str:
    """The backend never learns the page's language (section 15): it sends codes and facts, the page words them."""
    boss = hub.admin()
    place = boss.do("POST", "/groups", {"name": hub.name("m01-language")}, 201)
    gid = place["id"]
    # A system message in it: the page words it from `event`.
    boss.do("PATCH", f"/groups/{gid}", {"name": hub.name("m01-language-2")}, 204)
    calls = [
        ("GET", "/connect", None, 200),
        ("GET", f"/groups/{gid}", None, 200),
        ("GET", f"/groups/{gid}/messages", None, 200),
        ("GET", f"/ops?group={gid}", None, 200),
        # Refusals: of a rule, of a malformed request, of the web layer itself.
        ("POST", f"/groups/{gid}/messages", {"text": " "}, 422),
        ("PATCH", f"/groups/{gid}", {"name": "x" * 41}, 422),
        ("GET", "/groups/g-222222222222", None, 404),
        ("POST", "/groups", {"title": "no such field"}, 422),
        ("POST", "/admin/domains", {"domain": "not a domain"}, 422),
        ("GET", "/no-such-route", None, 404),
    ]
    asked = (None, "en", "en-US,en;q=0.9", "zh-TW,zh;q=0.9,en;q=0.8", "zh-CN", "ja", "de-DE")
    for method, path, body, status in calls:
        answers = [
            boss.call(method, path, body, headers={"Accept-Language": language} if language else None) for language in asked
        ]
        eq({a.status for a in answers}, {status}, f"{method} {path}, whatever language is asked for")
        eq(len({a.body for a in answers}), 1, f"{method} {path}: one answer for {len(asked)} values of Accept-Language")
        first = answers[0]
        expect("accept-language" not in first.headers.get("vary", "").lower(), f"{method} {path}: no Vary: Accept-Language")
        expect("content-language" not in first.headers, f"{method} {path}: the answer claims no language")
        expect(not _CJK.search(first.text), f"{method} {path}: no sentence in Chinese comes from the server: {first.text[:200]}")
        if status >= 400:
            expect(first.error.get("code") and first.error.get("message"), f"a code, and an English fallback: {first.text}")
    line = boss.get(f"/groups/{gid}/messages")["items"][0]
    eq((line["kind"], line["event"]["type"]), ("system", "group_renamed"), "the system message carries its event")
    # The page itself is one file for every language: which one it shows is decided in the browser.
    pages = {send("GET", f"{BASE}/", headers={"Accept-Language": language} if language else None).body for language in asked}
    eq(len(pages), 1, "GET / is the same page for every Accept-Language")
    boss.do("DELETE", f"/groups/{gid}", None, 204)
    return f"{len(calls)} answers and the page itself are the same bytes for {len(asked)} values of Accept-Language; no Chinese from the server"


def t1_10() -> str:
    told = send("GET", f"{BASE}/brand/brand.json")
    eq((told.status, told.headers.get("content-type")), (200, "application/json"), "GET /brand/brand.json")
    eq(told.headers.get("cache-control"), "no-cache", "another logo is seen at the next visit")
    eq(send("GET", f"{BASE}/brand/no-such-file.png").status, 404, "a missing one is a 404, not the page")
    logo = told.json()
    if not logo:
        return "none: the product's own alone"
    expect(re.fullmatch(r"\w[\w.-]*", logo["logo"]), f"a plain file name, as the page takes it: {logo}")
    expect(16 <= logo["width"] <= 240, f"a width the page takes: {logo}")
    expect(logo.get("name"), f"a name to be read out: {logo}")
    picture = send("GET", f"{BASE}/brand/{logo['logo']}")
    eq((picture.status, picture.headers.get("cache-control")), (200, "no-cache"), "the picture it names")
    expect(picture.headers.get("content-type", "").startswith("image/") and len(picture.body) > 100, f"a picture: {picture.headers}")
    return f"{logo['logo']}, {logo['width']} px, {len(picture.body)} bytes"


def t1_11() -> str:
    """What is run on people's computers: these four, as they are in the repository, and no cache between."""
    got = {}
    for name in ("install.sh", "install.ps1", "anser-launcher.tar.gz", "anser-launcher.sha256"):
        kind = "application/octet-stream" if name.endswith(".gz") else "text/plain; charset=utf-8"
        for door in (EDGE, BASE):
            got[name] = answer = send("GET", f"{door}/launcher/{name}")
            eq((answer.status, answer.headers["content-type"], answer.headers.get("cache-control")), (200, kind, "no-store"), f"{name} at {door}")
    source = Path(__file__).parents[5] / "launcher"
    for name in ("install.sh", "install.ps1"):
        eq(got[name].body, (source / name).read_bytes(), f"{name} of this version")
    sums = {name.lstrip("*"): found for found, name in (line.split() for line in got["anser-launcher.sha256"].text.splitlines())}
    said = {"install.sh": "anser-launcher-install.sh", "install.ps1": "anser-launcher-install.ps1", "anser-launcher.tar.gz": "anser-launcher.tar.gz"}
    eq({name: hashlib.sha256(got[name].body).hexdigest() for name in said}, {name: sums[of] for name, of in said.items()}, "what the sums say")
    with tarfile.open(fileobj=io.BytesIO(got["anser-launcher.tar.gz"].body)) as packed:
        names = packed.getnames()
        version = json.loads(packed.extractfile("anser-launcher/package.json").read())["version"]
    eq(version, json.loads((source / "package.json").read_text())["version"], "the program is of this version")
    eq([name for name in names if name.split("/")[0] != "anser-launcher" or ".." in name or "/test" in name], [], "one folder, without its tests")
    for path in ("", "nothing", "anser-launcher-install.sh", "package.json", "install.sh/"):
        missing = send("GET", f"{BASE}/launcher/{path}")
        eq((missing.status, missing.headers.get("cache-control")), (404, "no-store"), f"/launcher/{path} is no page")
    return "four files without a sign-in, no-store, the sums right, of this version; 404 for all else there"


STEPS = [
    ("1.1", "GET /healthz answers on both doors", t1_1),
    ("1.2", "The web page, its deep links, missing assets, no OAuth metadata", t1_2),
    ("1.3", "Security headers on every kind of answer", t1_3),
    ("1.4", "HSTS only for requests that came as https", t1_4),
    ("1.5", "Unknown addresses answer JSON, never the page", t1_5),
    ("1.6", "No CORS header is ever sent", t1_6),
    ("1.7", "API answers are never cached", t1_7),
    ("1.8", "The caller's address: Docker's on the plain door, Cloudflare's through the edge", t1_8),
    ("1.9", "No answer depends on Accept-Language: codes and facts, never the page's language", t1_9),
    ("1.10", "The installation's logo is served from its own folder", t1_10),
    ("1.11", "The launcher's files: these four, and nothing else there", t1_11),
]
