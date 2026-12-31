"""Major item 02 — sign-in states and accounts (architecture sections 8 and 9). Plan: section 4, item 02.

Counts the development sign-ins it spends: the hub allows 60 per address in ten minutes for the whole run (item 95).
The approved e-mail domains (2.19 to 2.25) are of this run and at example.org (`hub.domain`): every other account of
the suite is at example.com, so nothing listed here lets anybody else in. Only this item adds domains: the list is one
for the whole hub, and 2.21 fills it.
"""

from urllib.parse import parse_qs, urlsplit

from lib import hub, mcp
from lib.hub import BASE, EDGE, asserted, eq, expect, once, send

ITEM = "02 Sign-in states and accounts"

TENANT = "00000000-0000-4000-8000-00000000a001"
CLIENT = "00000000-0000-4000-8000-00000000a002"
# Per way to sign in: its page, and the hub's id there (scripts/services.sh).
WAYS = {
    "microsoft": (("https", "login.microsoftonline.com", f"/{TENANT}/oauth2/v2.0/authorize"), CLIENT),
    "google": (("https", "accounts.google.com", "/o/oauth2/v2/auth"), "1-apitest.apps.googleusercontent.com"),
}


@once
def newcomer() -> hub.Web:
    """Signs in without having been approved: the account that walks through pending, rejected, active and disabled."""
    return hub.sign_in(hub.address("m02-newcomer"))


@once
def member() -> hub.Web:
    return hub.person("m02-member", "Member Two")


def _row(email: str) -> dict:
    return next(u for u in hub.admin().get("/admin/users?limit=200")["items"] if u["email"] == email)


def t2_1() -> str:
    eq(send("GET", f"{BASE}/api/auth/options").json(), {"microsoft": True, "google": True, "dev": True}, "on a developer's machine")
    eq(send("GET", f"{EDGE}/api/auth/options").json(), {"microsoft": True, "google": True, "dev": False}, "through the edge")
    marked = send("GET", f"{BASE}/api/auth/options", headers={"CF-Ray": "8f1-TPE"})
    eq(marked.json()["dev"], False, "a request that carries a Cloudflare header")
    return "dev: true only on the plain door"


def t2_2() -> str:
    answer = hub.dev_sign_in(hub.ADMIN)
    eq((answer.status, answer.body), (204, b""), "POST /auth/dev")
    cookies = [c for c in answer.all("set-cookie") if c.startswith("anser_session=")]
    eq(len(cookies), 1, "one session cookie")
    parts = [p.strip().lower() for p in cookies[0].split(";")[1:]]
    for wanted in ("httponly", "path=/", "samesite=lax", "max-age=86400"):
        expect(wanted in parts, f"the session cookie has {wanted}: {cookies[0]}")
    expect(not any(p.startswith("domain") for p in parts), "the cookie names no Domain")
    token = cookies[0].split(";")[0].split("=", 1)[1]
    expect(len(token) >= 40, "a long random token")
    bad = hub.dev_sign_in("not-an-address")
    eq((bad.status, bad.code, bad.error.get("field")), (422, "INVALID_INPUT", "email"), "an address that is none")
    asserted("INVALID_INPUT")
    extra = send("POST", f"{BASE}/api/auth/dev", headers={"X-Anser": "1"}, json_body={"email": hub.ADMIN, "is_admin": True})
    eq((extra.status, extra.code), (422, "INVALID_INPUT"), "a field the route does not know")
    return "204, HttpOnly, SameSite=Lax, Path=/, 24 h, no Domain"


def t2_3() -> str:
    through = hub.dev_sign_in(hub.ADMIN, door=EDGE)
    eq((through.status, through.code), (404, "NOT_FOUND"), "the development sign-in through the edge (https)")
    expect(not through.all("set-cookie"), "and no cookie comes back")
    # CF-Connecting-IP is not in this list: nginx takes it away from a caller that is not the tunnel (item 1.8).
    for header in ({"CF-Ray": "8f1-TPE"}, {"CDN-Loop": "cloudflare"}, {"CF-Visitor": '{"scheme":"https"}'}):
        marked = hub.dev_sign_in(hub.ADMIN, headers=header)
        eq((marked.status, marked.code), (404, "NOT_FOUND"), f"the development sign-in with {next(iter(header))}")
    asserted("NOT_FOUND")
    return "404 through the edge and with any Cloudflare header"


def t2_4() -> str:
    me = member()
    seen = me.get("/me")
    eq((seen["email"], seen["status"], seen["is_admin"], seen["admins"]), (me.email, "active", False, None), "GET /me")
    expect(seen["last_login_at"] and seen["created_at"], "instants are set")
    me.do("PATCH", "/me", {"display_name": "Mei O'Brien"}, 204)
    eq(me.get("/me")["display_name"], "Mei O'Brien", "the new name, apostrophe kept")
    me.do("PATCH", "/me", {"display_name": "  Mei\n  O'Brien "}, 204)
    eq(me.get("/me")["display_name"], "Mei O'Brien", "line breaks and runs of blanks become one blank")
    for wrong in ('Mei "the boss"', "x" * 41, "  ", "bell\x07", "「Mei」"):
        refused = me.refused("PATCH", "/me", {"display_name": wrong}, 422, "INVALID_INPUT")
        eq(refused.get("field"), "display_name", "the field that is wrong")
    me.refused("PATCH", "/me", {"display_name": "ok", "is_admin": True}, 422, "INVALID_INPUT")
    eq(me.get("/me")["is_admin"], False, "nobody makes themselves an administrator")
    me.do("PATCH", "/me", {"display_name": "Member Two"}, 204)
    return "rename works; quotes, 41 characters, blank and control characters are refused; a line break becomes a blank"


def t2_5() -> str:
    new = newcomer()
    seen = new.get("/me")
    eq(seen["status"], "pending", "a first sign-in nobody approved")
    expect(
        isinstance(seen["admins"], list) and hub.admin().name in seen["admins"],
        f"the waiting page names the admins: {seen['admins']}",
    )
    closed = [
        ("GET", "/groups", None), ("GET", "/chats", None), ("GET", "/todo", None), ("GET", "/agents", None),
        ("GET", "/joins", None), ("GET", "/questions", None), ("GET", "/search?q=x", None), ("GET", "/ops", None),
        ("GET", "/connect", None), ("GET", "/help", None), ("GET", "/standing-agents", None), ("GET", "/admin/users", None),
        ("POST", "/groups", {"name": "mine"}), ("GET", "/files/f-23456789", None),
    ]  # fmt: skip
    for method, path, body in closed:
        new.refused(method, path, body, 403, "ACCOUNT_PENDING")
    row = _row(new.email)
    eq(row["status"], "pending", "the account in the administrators' list")
    hub.admin().refused("PATCH", f"/admin/users/{row['id']}", {"is_admin": True}, 409, "USER_STATE")
    waiting = [u["email"] for u in hub.admin().get("/todo")["users"]]
    expect(new.email in waiting, "and in their to-do")
    return f"pending: /me only; {len(closed)} other routes answer 403 ACCOUNT_PENDING"


def t2_6() -> str:
    new, boss = newcomer(), hub.admin()
    uid = _row(new.email)["id"]
    stream = new.events()
    try:
        eq(stream.status, 200, "a pending account may listen for its own approval")
        boss.do("POST", f"/admin/users/{uid}/approve", None, 204)
        got = stream.read(8, until=lambda name, _: name == "me")
        expect(any(name == "me" for name, _ in got), f"the waiting page is told by a `me` hint: {got}")
    finally:
        stream.close()
    eq(new.get("/me")["status"], "active", "approved")
    expect(isinstance(new.get("/groups")["items"], list), "and every route opens without a new sign-in")
    boss.do("POST", f"/admin/users/{uid}/approve", None, 204)
    return "approval reaches the open page as a `me` hint; the same session works on"


def t2_7() -> str:
    boss = hub.admin()
    other = hub.sign_in(hub.address("m02-rejected"))
    uid = _row(other.email)["id"]
    boss.do("POST", f"/admin/users/{uid}/reject", None, 204)
    eq(other.get("/me")["status"], "rejected", "rejected")
    eq(other.get("/me")["admins"], None, "admins are named for a pending account only")
    other.refused("GET", "/groups", None, 403, "ACCOUNT_REJECTED")
    boss.refused("POST", f"/admin/users/{uid}/disable", None, 409, "USER_STATE")
    boss.refused("POST", f"/admin/users/{uid}/enable", None, 409, "USER_STATE")
    boss.do("POST", f"/admin/users/{uid}/approve", None, 204)
    eq(other.get("/me")["status"], "active", "approved after all")
    eq(
        boss.refused("POST", f"/admin/users/{uid}/reject", None, 409, "USER_STATE").get("status"),
        "active",
        "an active account cannot be rejected",
    )
    return "reject, 403 ACCOUNT_REJECTED, approve; wrong transitions 409 USER_STATE"


def t2_8() -> str:
    new, boss = newcomer(), hub.admin()
    uid = _row(new.email)["id"]
    code = new.get("/connect/code")["connect_code"]
    mcp.code_taken(new.email, code, "the connect code its page shows")
    stream = new.events()
    try:
        boss.do("POST", f"/admin/users/{uid}/disable", None, 204)
        stream.read(6)
        expect(stream.ended, "the open event stream of a disabled account ends")
    finally:
        stream.close()
    eq(new.call("GET", "/me").code, "AUTH_REQUIRED", "its web sessions are gone")
    again = hub.sign_in(new.email, fresh=True)
    eq(again.get("/me")["status"], "disabled", "it can sign in, and sees why it is stopped")
    again.refused("GET", "/groups", None, 403, "ACCOUNT_DISABLED")
    again.refused("POST", "/groups", {"name": "x"}, 403, "ACCOUNT_DISABLED")
    again.refused("GET", "/connect/code", None, 403, "ACCOUNT_DISABLED")
    mcp.code_refused(new.email, code, "the code its page showed, after the disable")
    boss.refused("POST", f"/admin/users/{uid}/approve", None, 409, "USER_STATE")
    boss.refused("POST", "/admin/users", {"email": new.email}, 409, "USER_STATE")
    boss.do("POST", f"/admin/users/{uid}/enable", None, 204)
    boss.do("POST", f"/admin/users/{uid}/enable", None, 204)
    eq(again.get("/me")["status"], "active", "enabled")
    mcp.code_refused(new.email, code, "and after the enable: it stays dead")
    fresh = again.get("/connect/code")["connect_code"]
    expect(fresh != code, "the page gives another code now")
    mcp.code_taken(new.email, fresh, "which the hub takes")
    return "disable ends sessions, streams and the connect code; 403 ACCOUNT_DISABLED; enable gives another code"


def t2_9() -> str:
    boss = hub.admin()
    email = hub.address("m02-invited")
    boss.do("POST", "/admin/users", {"email": email.upper(), "display_name": "Invited One"}, 204)
    row = _row(email)
    eq(
        (row["status"], row["display_name"], row["last_login_at"]),
        ("active", "Invited One", None),
        "approved before the first sign-in",
    )
    invited = hub.sign_in(email)
    eq(invited.get("/me")["status"], "active", "the first sign-in is active at once")
    boss.refused("POST", "/admin/users", {"email": "nobody"}, 422, "INVALID_INPUT")
    boss.refused("POST", "/admin/users", {"email": hub.address("m02-x"), "role": "admin"}, 422, "INVALID_INPUT")
    waiting = hub.address("m02-waiting")
    asked = hub.sign_in(waiting)
    eq(asked.get("/me")["status"], "pending", "a request that waits")
    boss.do("POST", "/admin/users", {"email": waiting}, 204)
    eq(asked.get("/me")["status"], "active", "adding the address approves the request that is there")
    return "pre-approval by address, any case; a waiting request is approved by it"


def t2_10() -> str:
    boss = hub.admin()
    invited = hub.sign_in(hub.address("m02-invited"))
    uid = _row(invited.email)["id"]
    invited.refused("GET", "/admin/users", None, 403, "FORBIDDEN")
    boss.do("PATCH", f"/admin/users/{uid}", {"is_admin": True}, 204)
    expect(
        any(u["email"] == boss.email for u in invited.get("/admin/users?limit=200")["items"]), "an administrator lists accounts"
    )
    eq(invited.get("/todo")["users"] is not None, True, "and gets the accounts to approve")
    boss.do("PATCH", f"/admin/users/{uid}", {"is_admin": False}, 204)
    invited.refused("GET", "/admin/users", None, 403, "FORBIDDEN")
    eq(invited.get("/todo")["users"], None, "`users` is null for others")
    eq(invited.get("/todo")["warnings"], None, "and so is `warnings`")
    boss.refused("PATCH", "/admin/users/00000000-0000-7000-8000-000000000000", {"is_admin": True}, 404, "USER_NOT_FOUND")
    boss.refused("POST", "/admin/users/00000000-0000-7000-8000-000000000000/approve", None, 404, "USER_NOT_FOUND")
    boss.refused("POST", f"/admin/users/{uid}/promote", None, 422, "INVALID_INPUT")
    return "grant and revoke; unknown account 404 USER_NOT_FOUND"


def t2_11() -> str:
    me = member()
    some = "00000000-0000-7000-8000-000000000000"
    closed = [
        ("GET", "/admin/users", None), ("POST", "/admin/users", {"email": "x@example.com"}),
        ("POST", f"/admin/users/{some}/approve", None), ("POST", f"/admin/users/{some}/reject", None),
        ("POST", f"/admin/users/{some}/disable", None), ("POST", f"/admin/users/{some}/enable", None),
        ("PATCH", f"/admin/users/{some}", {"is_admin": True}),
        ("POST", "/admin/standing-agents", {"name": "x", "brand": "hermes"}),
        ("PATCH", "/admin/standing-agents/a-23456789", {"disabled": True}),
        ("POST", "/admin/standing-agents/a-23456789/rotate-key", None),
        ("GET", "/admin/domains", None), ("POST", "/admin/domains", {"domain": "example.org"}),
        ("DELETE", f"/admin/domains/{some}", None),
    ]  # fmt: skip
    for method, path, body in closed:
        me.refused(method, path, body, 403, "FORBIDDEN")
    return f"{len(closed)} administrator routes answer 403 FORBIDDEN to an ordinary user"


def t2_12() -> str:
    session = hub.sign_in(member().email, fresh=True)
    eq(session.get("/me")["email"], member().email, "signed in")
    shown, beside = hub.connect_code(session), member().get("/connect/code")
    expect(
        (shown["connect_code"], shown["expires_at"]) == (beside["connect_code"], beside["expires_at"]),
        "both browsers of an account show one connect code, with one end",
    )
    mcp.code_taken(member().email, shown["connect_code"], "a code of the account")
    out = session.call("POST", "/auth/logout")
    eq((out.status, out.body), (204, b""), "POST /auth/logout")
    cleared = [c for c in out.all("set-cookie") if c.startswith("anser_session=")]
    expect(cleared and ("max-age=0" in cleared[0].lower() or "1970" in cleared[0]), f"the cookie is taken back: {cleared}")
    session.refused("GET", "/me", None, 401, "AUTH_REQUIRED")
    eq(member().get("/me")["email"], member().email, "the user's other browser stays signed in")
    mcp.code_refused(member().email, shown["connect_code"], "a text copied before the sign-out")
    fresh = member().get("/connect/code")["connect_code"]
    expect(fresh != shown["connect_code"], "the other browser reads another code")
    mcp.code_taken(member().email, fresh, "which the hub takes")
    eq(hub.Web("nobody@example.com", None).call("POST", "/auth/logout").status, 204, "signing out without a session is no error")
    return "204, cookie cleared, that session answers 401, the account's connect code ends; other sessions of the user stay"


def t2_13() -> str:
    nobody = hub.Web("nobody@example.com", None)
    forged = hub.Web("nobody@example.com", "anser_session=" + "A" * 43)
    paths = ("/me", "/groups", "/chats", "/todo", "/agents", "/joins", "/questions", "/search", "/ops", "/connect",
             "/standing-agents", "/admin/users", "/events", "/files/f-23456789", "/groups/g-234567892345")  # fmt: skip
    for who in (nobody, forged):
        for path in paths:
            who.refused("GET", path, None, 401, "AUTH_REQUIRED")
        who.refused("POST", "/groups", {"name": "x"}, 401, "AUTH_REQUIRED")
    return f"{len(paths)} routes answer 401 AUTH_REQUIRED without a session and with a made-up cookie"


def _start(query: str, ip: str, by: str = "microsoft") -> hub.Response:
    return send("GET", f"{EDGE}/api/auth/{by}/start{query}", headers={"CF-Connecting-IP": ip})


def _login_cookie(answer: hub.Response, name: str = "anser_login") -> str:
    cookie = next((c for c in answer.all("set-cookie") if c.startswith(f"{name}=")), "")
    expect(cookie, f"a sign-in that started sets its own short cookie: {answer.all('set-cookie')}")
    return cookie


def t2_14() -> str:
    for by in WAYS:
        _starts(by)
    return "302 to the page of Microsoft's one tenant, or Google's: code + PKCE S256, state, nonce; prompt=none when silent"


def _starts(by: str) -> None:
    ip = hub.new_ip()
    page, client = WAYS[by]
    answer = _start("", ip, by)
    eq(answer.status, 302, f"GET /auth/{by}/start")
    target = urlsplit(answer.headers["location"])
    eq((target.scheme, target.netloc, target.path), page, "the provider's sign-in page, of the one tenant")
    query = {name: values[0] for name, values in parse_qs(target.query).items()}
    eq(query["client_id"], client, "client_id")
    eq(
        (query["response_type"], query["scope"], query["code_challenge_method"]),
        ("code", "openid profile email", "S256"),
        "code flow with PKCE",
    )
    eq(query["redirect_uri"], f"{BASE}/api/auth/{by}/callback", "back to this site only")
    eq(query["prompt"], "select_account", "a click by default")
    expect(
        len(query["state"]) >= 40 and len(query["nonce"]) >= 40 and len(query["code_challenge"]) == 43,
        "state, nonce and challenge are random",
    )
    parts = [p.strip().lower() for p in _login_cookie(answer).split(";")[1:]]
    for wanted in ("httponly", "path=/", "samesite=lax", "max-age=600"):
        expect(wanted in parts, f"the sign-in cookie has {wanted}")
    silent = _start("?silent=1", ip, by)
    eq(parse_qs(urlsplit(silent.headers["location"]).query)["prompt"], ["none"], "silent=1 asks for no page")
    other = parse_qs(urlsplit(_start("", ip, by).headers["location"]).query)
    expect(other["state"][0] != query["state"] and other["nonce"][0] != query["nonce"], "every start has its own state and nonce")


def _finish(cookie: str | None, query: str, ip: str, by: str = "microsoft", signed_in: str = "") -> str:
    jar = "; ".join(filter(None, [cookie and cookie.split(";")[0], signed_in]))
    headers = {"CF-Connecting-IP": ip} | ({"Cookie": jar} if jar else {})
    answer = send("GET", f"{EDGE}/api/auth/{by}/callback{query}", headers=headers)
    eq(answer.status, 302, f"the callback always redirects: {answer!r}")
    expect(
        not any(c.startswith("anser_session=") and "max-age=0" not in c.lower() for c in answer.all("set-cookie")),
        "and never signs anybody in here",
    )
    return answer.headers["location"]


def t2_15() -> str:
    ip = hub.new_ip()
    eq(_finish(None, "?state=abc&code=whatever", ip), "/login?error=LOGIN_EXPIRED&by=microsoft", "a callback nobody started")
    started = _start("?next=/groups/g-234567892345", ip)
    state = parse_qs(urlsplit(started.headers["location"]).query)["state"][0]
    cookie = _login_cookie(started)
    eq(
        _finish(cookie, "?state=somebody-elses&code=whatever", ip),
        "/login?error=LOGIN_EXPIRED&by=microsoft",
        "a state that is not this browser's",
    )
    asserted("LOGIN_EXPIRED")
    refused = _finish(cookie, f"?state={state}&error=access_denied&error_description=AADSTS65004", ip)
    eq(
        refused,
        "/login?error=LOGIN_FAILED&by=microsoft&next=%2Fgroups%2Fg-234567892345",
        "refused on Microsoft's page: back to the sign-in page, with where to go",
    )
    asserted("LOGIN_FAILED")
    again = _finish(cookie, f"?state={state}&error=access_denied", ip)
    expect(again.startswith("/login?error=LOGIN_EXPIRED&by=microsoft"), f"a state works once: {again}")

    quiet = _start("?silent=1", ip)
    quiet_state = parse_qs(urlsplit(quiet.headers["location"]).query)["state"][0]
    needs = _finish(_login_cookie(quiet), f"?state={quiet_state}&error=login_required", ip)
    eq(needs, "/login?error=LOGIN_REQUIRED&by=microsoft", "silent renewal when the provider wants a click")
    asserted("LOGIN_REQUIRED")

    # Google: the same, and an answer that belongs to one is worth nothing at the other's address.
    begun = _start("?silent=1&next=/todo", ip, "google")
    its_state = parse_qs(urlsplit(begun.headers["location"]).query)["state"][0]
    cookie = _login_cookie(begun)
    eq(_finish(cookie, f"?state={its_state}&code=x", ip), "/login?error=LOGIN_EXPIRED&by=microsoft", "Google's at Microsoft's address")
    foreign = _finish(cookie, f"?state={its_state}&code=x&iss=https://evil.example.com", ip, "google")
    eq(foreign, "/login?error=LOGIN_FAILED&by=google", "an answer that names another issuer")
    needs = _finish(cookie, f"?state={its_state}&error=interaction_required&iss=https://accounts.google.com", ip, "google")
    eq(needs, "/login?error=LOGIN_REQUIRED&by=google&next=%2Ftodo", "silent renewal when Google wants a click")

    for unsafe in ("//evil.example.com", "https://evil.example.com/x", "/%5Cevil.example.com", "/api/me", "/login"):
        begun = _start(f"?next={unsafe}", ip)
        its_state = parse_qs(urlsplit(begun.headers["location"]).query)["state"][0]
        back = _finish(_login_cookie(begun), f"?state={its_state}&error=access_denied", ip)
        eq(back, "/login?error=LOGIN_FAILED&by=microsoft", f"next={unsafe} is not a page of this site and is dropped")
    return "LOGIN_EXPIRED (no cookie, foreign state, reuse), LOGIN_FAILED, LOGIN_REQUIRED; unsafe `next` dropped"


@once
def renewed() -> tuple[hub.Web, str]:
    """A session that replaced another one, and the connect code the first one showed. 2.16 leaves it for 2.17."""
    first = hub.sign_in(member().email, fresh=True)
    code = hub.connect_code(first)["connect_code"]
    again = hub.dev_sign_in(member().email, headers={"Cookie": first.cookie})
    eq(again.status, 204, "signing in over an open session")
    new = hub.Web(member().email, next(c.split(";")[0] for c in again.all("set-cookie") if c.startswith("anser_session=")))
    expect(new.cookie != first.cookie, "always a new session")
    first.refused("GET", "/me", None, 401, "AUTH_REQUIRED")
    return new, code


def t2_16() -> str:
    session, code = renewed()
    eq(session.get("/me")["email"], member().email, "the new session works")
    expect(session.get("/connect/code")["connect_code"] == code, "the daily renewal leaves the connect code: a copied text goes on working")
    return "a sign-in replaces the session the browser carried: a planted one is worth nothing; the connect code stays"


def t2_17() -> str:
    session, _ = renewed()
    eq(session.get("/me")["email"], member().email, "signed in")
    code = session.get("/connect/code")["connect_code"]
    token = session.cookie.split("=", 1)[1]
    # The session's row is found by its hash, as the hub finds it.
    hub.shift(
        "UPDATE web_sessions SET expires_at = now() - interval '1 second' "
        f"WHERE token_hash = sha256(convert_to('{token}', 'UTF8'))"
    )
    session.refused("GET", "/me", None, 401, "AUTH_REQUIRED")
    session.refused("GET", "/groups", None, 401, "AUTH_REQUIRED")
    mcp.code_taken(member().email, code, "a session that only ran out does not end the connect code")
    silent = _start("?silent=1&next=/todo", hub.new_ip())
    eq(silent.status, 302, "the page then renews through start?silent=1")
    return "a session past its 24 h answers 401; the silent start is there to renew it"


def t2_18() -> str:
    """Listing accounts: newest first, pages by `before`."""
    boss = hub.admin()
    first = boss.get("/admin/users?limit=2")
    eq(len(first["items"]), 2, "limit=2")
    expect(first["next"], "more accounts exist: a cursor")
    second = boss.get(f"/admin/users?limit=2&before={first['next']}")
    expect(not {u["id"] for u in first["items"]} & {u["id"] for u in second["items"]}, "the next page holds other accounts")
    stamps = [u["created_at"] for u in first["items"] + second["items"]]
    eq(stamps, sorted(stamps, reverse=True), "newest first")
    boss.refused("GET", "/admin/users?limit=0", None, 422, "INVALID_INPUT")
    return "pages of accounts, newest first"


# --- approved e-mail domains (section 9) ---

NOBODY = "00000000-0000-7000-8000-000000000000"


def _domains() -> list[dict]:
    return hub.admin().get("/admin/domains")["items"]


def _list(value: str) -> dict:
    """`POST /admin/domains`: the stored entry."""
    return hub.admin().do("POST", "/admin/domains", {"domain": value}, 201)["domain"]


def _unlist(*rows: dict) -> None:
    for row in rows:
        hub.admin().do("DELETE", f"/admin/domains/{row['id']}", None, 204)


def _ops(user_id: str) -> list[dict]:
    return hub.admin().get(f"/ops?user={user_id}&limit=20")["items"]


def t2_19() -> str:
    boss = hub.admin()
    first = boss.get("/admin/domains")
    eq((isinstance(first["items"], list), first["next"]), (True, None), "GET /admin/domains: the whole list, never a page")
    names = [hub.domain(tag) for tag in ("m02-list-b", "m02-list-c", "m02-list-a")]
    made = boss.do("POST", "/admin/domains", {"domain": f"  {names[0].upper()} "}, 201)
    eq(set(made), {"domain", "approved"}, "POST /admin/domains answers the entry and how many it let in")
    row = made["domain"]
    eq(set(row), {"id", "domain", "added_by", "created_at"}, "an entry")
    eq((row["domain"], made["approved"]), (names[0], 0), "stored lower-case, blanks around it taken off; nobody waited")
    eq(row["added_by"], {"id": boss.id, "name": boss.name, "email": boss.email, "picture": None}, "who added it")
    expect(len(row["id"]) == 36 and row["created_at"].endswith("Z"), f"an id and an instant: {row}")
    rows = [row] + [_list(name) for name in names[1:]]
    # An internationalised name is kept as the punycode a browser makes of it: a look-alike shows as what it is.
    idn = _list(f"bücher-{hub.RUN}.example")
    expect(idn["domain"].startswith("xn--") and idn["domain"].isascii() and idn["domain"].endswith(".example"), f"punycode: {idn}")
    listed = [d["domain"] for d in _domains()]
    eq(listed, sorted(listed), "sorted by domain")
    expect(all(name in listed for name in [*names, idn["domain"]]), f"mine are in it: {listed}")
    eq(next(d for d in _domains() if d["id"] == row["id"]), row, "the list gives the entry as the add did")
    _unlist(*rows, idn)
    expect(not {r["id"] for r in rows} & {d["id"] for d in _domains()}, "and they are gone again")
    return "GET and POST /admin/domains: 201 {domain, approved}, lower-case, punycode, sorted, who added it"


def t2_20() -> str:
    boss = hub.admin()
    before = [d["domain"] for d in _domains()]
    base = hub.domain("m02-bad")
    long_label = "a" * 63
    just_fits = f"{long_label}.{long_label}.{long_label}.{'b' * 57}.org"
    eq(len(just_fits), 253, "the longest name")
    wrong = [
        f"ann@{base}", f"https://{base}", f"http://{base}/path", f"*.{base}", f"@{base}", f".{base}", f"{base}.",
        "localhost", f"m02 bad-{hub.RUN}.example.org", f"{base}:8443", f"under_score-{hub.RUN}.example.org",
        "203.0.113.7", f"-{base}", just_fits.replace("b" * 57, "b" * 58), f"{'a' * 64}.example.org", "", "   ",
    ]  # fmt: skip
    for value in wrong:
        refused = boss.refused("POST", "/admin/domains", {"domain": value}, 422, "INVALID_INPUT")
        eq(refused.get("field"), "domain", f"the field that is wrong for {value[:40]!r}")
    for body, field in (({}, "domain"), ({"domain": 5}, "domain"), ({"domain": None}, "domain"), ({"domain": [base]}, "domain"),
                        ({"domain": base, "approved": 3}, "approved")):  # fmt: skip
        eq(boss.refused("POST", "/admin/domains", body, 422, "INVALID_INPUT").get("field"), field, f"a body of {body}")
    for value in ("gmail.com", " GMail.com ", "googlemail.com"):
        boss.refused("POST", "/admin/domains", {"domain": value}, 409, "DOMAIN_OF_ANYBODY")
    eq([d["domain"] for d in _domains()], before, "nothing of it was stored")
    fits = _list(just_fits)
    eq(fits["domain"], just_fits, "253 characters are a name")
    _unlist(fits)
    return f"{len(wrong)} texts that are no domain and 5 malformed bodies: 422 INVALID_INPUT; gmail.com: 409; nothing stored; 253 characters pass"


def t2_21() -> str:
    boss = hub.admin()
    name = hub.domain("m02-twice")
    row = _list(name)
    for same in (name, name.upper(), f"  {name}  "):
        boss.refused("POST", "/admin/domains", {"domain": same}, 409, "DOMAIN_EXISTS")
    typed = f"straße-{hub.RUN}.example"
    idn = _list(typed)
    expect("strasse" not in idn["domain"] and idn["domain"].startswith("xn--"), f"not somebody else's name: {idn['domain']}")
    for same in (typed, idn["domain"], idn["domain"].upper()):
        boss.refused("POST", "/admin/domains", {"domain": same}, 409, "DOMAIN_EXISTS")
    eq(len([d for d in _domains() if d["domain"] in (name, idn["domain"])]), 2, "each is there once")

    fillers = [_list(f"fill{n:02d}-{hub.RUN}.example.org") for n in range(50 - len(_domains()))]
    eq(len(_domains()), 50, "the list is full")
    full = boss.refused("POST", "/admin/domains", {"domain": hub.domain("m02-51st")}, 409, "TOO_MANY_DOMAINS")
    eq(full.get("limit"), 50, "with the limit as a number")
    boss.refused("POST", "/admin/domains", {"domain": name}, 409, "DOMAIN_EXISTS")
    boss.refused("POST", "/admin/domains", {"domain": "no domain"}, 422, "INVALID_INPUT")
    eq(len(_domains()), 50, "still 50")
    _unlist(fillers.pop())
    extra = _list(hub.domain("m02-51st"))
    eq(len(_domains()), 50, "one removed, one added")
    _unlist(row, idn, extra, *fillers)
    return f"the same name in any case or as punycode: 409 DOMAIN_EXISTS; the 51st: 409 TOO_MANY_DOMAINS (limit 50) after {len(fillers) + 1} more"


@once
def listed() -> tuple[dict, hub.Web]:
    """A listed domain, typed in upper case, and the first account that signs in with an address of it."""
    row = _list(hub.domain("m02-rule").upper())
    return row, hub.sign_in(f"amy-{hub.RUN}@{row['domain']}".upper())


@once
def strangers() -> tuple[hub.Web, hub.Web]:
    """First sign-ins the rule does not speak for: a subdomain of the listed domain, and a name that only ends the same."""
    name = listed()[0]["domain"]
    return hub.sign_in(f"sub-{hub.RUN}@tw.{name}"), hub.sign_in(f"near-{hub.RUN}@x{name}")


def t2_22() -> str:
    row, amy = listed()
    boss = hub.admin()
    me = amy.get("/me")
    eq(
        (me["status"], me["email"], me["admins"], me["is_admin"]),
        ("active", amy.email.lower(), None, False),
        "a first sign-in with an address of a listed domain, whatever its case: active at once",
    )
    expect(isinstance(amy.get("/groups")["items"], list), "and every route is open to it")
    account = _row(me["email"])
    eq(account["status"], "active", "in the administrators' list")
    rows = {r["action"]: r for r in _ops(account["id"])}
    expect("user_approved" in rows and "user_requested" not in rows, f"approved, never requested: {sorted(rows)}")
    eq(
        (rows["user_approved"]["actor"]["type"], rows["user_approved"]["detail"]),
        ("system", {"email": me["email"], "domain": row["domain"]}),
        "the log says that the rule approved it, and by which domain",
    )
    sub, near = strangers()
    waiting = [u["email"] for u in boss.get("/todo")["users"]]
    for who in (sub, near):
        eq(who.get("/me")["status"], "pending", f"{who.email}: the match is exact, so this one waits")
        who.refused("GET", "/groups", None, 403, "ACCOUNT_PENDING")
        expect(who.email in waiting, "and is in the administrators' to-do")
        asked = {r["action"]: r for r in _ops(_row(who.email)["id"])}
        expect("user_requested" in asked and "user_approved" not in asked, f"requested, not approved: {sorted(asked)}")
    expect(me["email"] not in waiting, "the one the rule let in waits for nobody")
    return f"{me['email']} is active at its first sign-in (user_approved by system, detail.domain); a subdomain and a longer name wait"


def t2_23() -> str:
    boss = hub.admin()
    sub, near = strangers()
    sub_domain, near_domain = sub.email.split("@")[1], near.email.split("@")[1]
    # What an administrator decided stays: a disabled account of the same domain, and a rejected one of the other.
    gone = f"gone-{hub.RUN}@{sub_domain}"
    boss.do("POST", "/admin/users", {"email": gone}, 204)
    boss.do("POST", f"/admin/users/{_row(gone)['id']}/disable", None, 204)
    boss.do("POST", f"/admin/users/{_row(near.email)['id']}/reject", None, 204)
    stream, watch = sub.events(), boss.events()
    try:
        eq((stream.status, watch.status), (200, 200), "the waiting page and an administrator's page listen")
        # Every first sign-in of the run sends the administrators the same hint: wait for a quiet second first.
        for _ in range(8):
            if not any(name == "todo" for name, _ in watch.read(1.0)):
                break
        made = boss.do("POST", "/admin/domains", {"domain": sub_domain}, 201)
        eq(made["approved"], 1, "`approved`: the one account of that domain that waited")
        got = stream.read(8, until=lambda name, _: name == "me")
        expect(any(name == "me" for name, _ in got), f"the waiting page is told by a `me` hint: {got}")
        stream.read(4)
        expect(stream.ended, "and its stream ends: the page opens a new one as an active account")
        told = watch.read(4, until=lambda name, _: name == "todo")
        expect(any(name == "todo" for name, _ in told), f"the administrators' pages get a `todo` hint: {told}")
    finally:
        stream.close()
        watch.close()
    eq(sub.get("/me")["status"], "active", "active without a new sign-in")
    expect(isinstance(sub.get("/groups")["items"], list), "the same session opens every route")
    expect(sub.email not in [u["email"] for u in boss.get("/todo")["users"]], "it left the administrators' to-do")
    approved = next(r for r in _ops(_row(sub.email)["id"]) if r["action"] == "user_approved")
    eq(
        (approved["actor"]["type"], approved["detail"]),
        ("system", {"email": sub.email, "domain": sub_domain}),
        "logged as the rule's doing",
    )
    eq(_row(gone)["status"], "disabled", "a disabled account of that domain stays disabled")
    expect("user_approved" not in [r["action"] for r in _ops(_row(gone)["id"])], "and nothing was logged for it")
    other = boss.do("POST", "/admin/domains", {"domain": near_domain}, 201)
    eq(other["approved"], 0, "a rejected account does not count")
    eq(_row(near.email)["status"], "rejected", "and stays rejected")
    near.refused("GET", "/groups", None, 403, "ACCOUNT_REJECTED")
    boss.do("POST", f"/admin/users/{_row(near.email)['id']}/approve", None, 204)
    eq(near.get("/me")["status"], "active", "an administrator's click still lets it in")
    _unlist(made["domain"], other["domain"])
    return "adding a domain makes its waiting account active (`me`, its stream ends; `todo` for administrators); rejected and disabled stay"


def t2_24() -> str:
    row, amy = listed()
    boss = hub.admin()
    eq(boss.call("DELETE", f"/admin/domains/{row['id']}").status, 204, "DELETE /admin/domains/{domain_id}")
    expect(row["id"] not in [d["id"] for d in _domains()], "it is off the list")
    for unknown in (row["id"], NOBODY, "not-an-id", "42"):
        boss.refused("DELETE", f"/admin/domains/{unknown}", None, 404, "DOMAIN_NOT_FOUND")
    eq(amy.get("/me")["status"], "active", "the account the rule let in stays active and signed in")
    eq(_row(amy.email.lower())["status"], "active", "in the administrators' list too")
    late = hub.sign_in(f"late-{hub.RUN}@{row['domain']}")
    eq(late.get("/me")["status"], "pending", "a first sign-in of that domain now waits for an administrator")
    late.refused("GET", "/groups", None, 403, "ACCOUNT_PENDING")
    again = boss.do("POST", "/admin/domains", {"domain": row["domain"]}, 201)
    eq(again["approved"], 1, "listing it again lets in the one that waits")
    expect(again["domain"]["id"] != row["id"], "as a new entry")
    eq(late.get("/me")["status"], "active", "without a new sign-in")
    _unlist(again["domain"])
    return "DELETE: 204, then 404 DOMAIN_NOT_FOUND; accounts stay; the next first sign-in waits until the domain is listed again"


def t2_25() -> str:
    me, boss = member(), hub.admin()
    name = hub.domain("m02-kept")
    row = _list(name)
    # 403 before anything is said about the entry or the text.
    for method, path, body in (
        ("GET", "/admin/domains", None),
        ("POST", "/admin/domains", {"domain": hub.domain("m02-not-mine")}),
        ("POST", "/admin/domains", {"domain": name}),
        ("POST", "/admin/domains", {"domain": "no domain"}),
        ("DELETE", f"/admin/domains/{row['id']}", None),
        ("DELETE", f"/admin/domains/{NOBODY}", None),
    ):
        me.refused(method, path, body, 403, "FORBIDDEN")
    nobody = hub.Web("nobody@example.com", None)
    for method, path, body in (("GET", "/admin/domains", None), ("POST", "/admin/domains", {"domain": hub.domain("m02-not-mine")}),
                               ("DELETE", f"/admin/domains/{row['id']}", None)):  # fmt: skip
        nobody.refused(method, path, body, 401, "AUTH_REQUIRED")
    for method, path, body in (("POST", "/admin/domains", {"domain": hub.domain("m02-not-mine")}), ("DELETE", f"/admin/domains/{row['id']}", None)):  # fmt: skip
        refused = boss.call(method, path, body, csrf=False)
        eq((refused.status, refused.code), (403, "CSRF"), f"{method} {path} of an administrator without X-Anser")
    eq([d["domain"] for d in _domains() if d["domain"] in (name, hub.domain("m02-not-mine"))], [name], "nothing of it changed the list")
    _unlist(row)

    def logged(action: str, reader: hub.Web) -> list[dict]:
        return [r for r in reader.get(f"/ops?action={action}&limit=50")["items"] if r["detail"].get("domain") == name]

    for action in ("domain_added", "domain_removed"):
        rows = logged(action, boss)
        eq(len(rows), 1, f"one {action} row for {name}")
        eq(
            (rows[0]["actor"]["type"], rows[0]["actor"]["email"], rows[0]["detail"], rows[0]["user"], rows[0]["group"]),
            ("user", hub.ADMIN, {"domain": name}, None, None),
            f"{action}: by the administrator, with the domain and nothing else",
        )
        # As built: the operation log, these rows included, is open to every active user (doc/decisions.md, Open).
        eq([r["id"] for r in logged(action, me)], [rows[0]["id"]], f"every active user reads the {action} row")
    return "the three routes: 403 FORBIDDEN for users before anything else, 401 without a session, 403 CSRF; domain_added and domain_removed logged"


def t2_26() -> str:
    boss, me = hub.admin(), member()
    email = hub.address("m02-mistyped")
    group = me.do("POST", "/groups", {"name": hub.name("m02-withdrawn")}, 201)["id"]
    boss.do("POST", "/admin/users", {"email": email}, 204)
    row = _row(email)
    expect(row["withdrawable"] and not _row(me.email)["withdrawable"], "only the one that nobody used can be withdrawn")
    me.do("POST", f"/groups/{group}/people", {"email": email}, 204)
    me.refused("DELETE", f"/admin/users/{row['id']}", None, 403, "FORBIDDEN")
    boss.do("POST", f"/admin/users/{row['id']}/disable", None, 204)
    expect(_row(email)["withdrawable"], "also after it was disabled")
    boss.do("DELETE", f"/admin/users/{row['id']}", None, 204)
    boss.refused("DELETE", f"/admin/users/{row['id']}", None, 404, "USER_NOT_FOUND")
    expect(all(u["email"] != email for u in boss.get("/admin/users?limit=200")["items"]), "the account is gone")
    detail = me.get(f"/groups/{group}")
    eq(
        ([p["email"] for p in detail["people"]], [i["email"] for i in detail["invited"]]),
        ([me.email], [email]),
        "its place in a private group is an invitation again",
    )
    logged = [r for r in boss.get("/ops?limit=200")["items"] if r["detail"].get("email") == email]
    eq([r["action"] for r in logged], ["user_withdrawn", "user_disabled", "user_added"], "the log keeps the address")
    expect(all(r["user"] is None for r in logged), "and names no account")
    used = _row(hub.address("m02-invited"))
    expect(not used["withdrawable"], "nor one that was prepared and used (2.9)")
    boss.refused("DELETE", f"/admin/users/{used['id']}", None, 409, "ACCOUNT_USED")
    settings = _row(hub.ADMIN)
    expect(not settings["withdrawable"], "nor the administrator of the settings")
    return "a prepared account that nobody used goes, its places become invitations, the log keeps the address; a used one 409 ACCOUNT_USED"


def t2_27() -> str:
    me, colleague = member(), hub.admin()
    account = me.get("/me")
    eq((account["picture"], account["picture_from"], account["picture_ways"]), (None, None, []), "who came neither way has none to take over")
    nobody = hub.Web("nobody@example.com", None)
    for by in WAYS:
        wish = {"way": by}
        eq(me.refused("POST", "/me/picture", wish, 422, "INVALID_INPUT")["field"], "way", f"and is sent nowhere: {by}")
        nobody.refused("POST", "/me/picture", wish, 401, "AUTH_REQUIRED")
        me.refused("POST", "/me/picture", wish, 403, "CSRF", csrf=False)

    subject = {"microsoft": ("00000000-0000-4000-8000-00000000a001", "00000000-0000-4000-8000-0000000000aa"), "google": ("accounts.google.com", "1022")}
    for tid, oid in subject.values():
        hub.shift(
            "INSERT INTO user_identities (id, user_id, tid, oid, created_at) "
            f"SELECT uuidv7(), id, '{tid}', '{oid}', now() FROM users WHERE email = '{me.email}'"
        )
    try:
        eq(me.get("/me")["picture_ways"], ["microsoft", "google"], "both ways of this person")
        for by, scope in (("microsoft", "openid profile https://graph.microsoft.com/User.Read"), ("google", "openid profile")):
            asked = me.call("POST", "/me/picture", {"way": by})
            eq(asked.status, 200, "a click on the page of the account")
            target = urlsplit(asked.json()["to"])
            query = {name: values[0] for name, values in parse_qs(target.query).items()}
            eq((target.scheme, target.netloc, target.path), WAYS[by][0], "the provider's own page")
            eq((query["scope"], query["redirect_uri"]), (scope, f"{BASE}/api/auth/{by}/callback"), "no more than the picture needs")
            back = f"?state={query['state']}&error=access_denied" + ("&iss=https://accounts.google.com" if by == "google" else "")
            mine = _login_cookie(asked, "anser_picture")
            eq(_finish(mine, back, hub.new_ip(), by, me.cookie), f"/me/profile?picture=refused&by={by}", "cancelled there: said, and nothing changed")
            eq(_finish(mine, back, hub.new_ip(), by, me.cookie), f"/me/profile?picture=failed&by={by}", "an answer works once")
        eq(me.get("/me")["picture"], None, "no picture came")

        hub.shift(f"INSERT INTO user_pictures (user_id, image) SELECT id, decode('52494646', 'hex') FROM users WHERE email = '{me.email}'")
        name = "p" * 32
        hub.shift(f"UPDATE users SET picture = '{name}', picture_from = 'microsoft' WHERE email = '{me.email}'")
        address = f"/pictures/{name}"
        eq(me.get("/me")["picture"], f"/api{address}", "its address")
        eq(_row(me.email)["picture"], f"/api{address}", "which others are given too")
        shown = colleague.call("GET", address)
        eq((shown.status, shown.headers["content-type"], shown.body), (200, "image/webp", b"RIFF"), "a colleague sees it")
        eq((shown.headers["cache-control"], shown.headers["x-content-type-options"]), ("private, no-cache", "nosniff"), "asked for each time")
        nobody.refused("GET", address, None, 401, "AUTH_REQUIRED")
        me.do("DELETE", "/me/picture", None, 204)
        colleague.refused("GET", address, None, 404, "NOT_FOUND")
        eq((me.get("/me")["picture"], me.get("/me")["picture_from"]), (None, None), "gone at once")
        me.do("DELETE", "/me/picture", None, 204)
    finally:
        hub.shift(f"DELETE FROM user_identities WHERE oid IN ({', '.join(repr(oid) for _, oid in subject.values())})")
    return "asked for by a click alone, at the provider of the sign-in; cancelled: said; the picture is for signed-in people and gone at once"


STEPS = [
    ("2.1", "GET /auth/options says which sign-ins this door offers", t2_1),
    ("2.2", "Development sign-in: the session cookie and what it refuses", t2_2),
    ("2.3", "Development sign-in is closed over https and behind Cloudflare", t2_3),
    ("2.4", "GET /me and PATCH /me", t2_4),
    ("2.5", "A new account is pending: only /me, the admins are named", t2_5),
    ("2.6", "Approval reaches the waiting page and opens every route", t2_6),
    ("2.7", "Reject, approve after all, and the transitions that are refused", t2_7),
    ("2.8", "Disable ends sessions and streams; enable", t2_8),
    ("2.9", "POST /admin/users approves an address in advance", t2_9),
    ("2.10", "PATCH /admin/users/{id} grants and revokes the administrator role", t2_10),
    ("2.11", "Administrator routes are closed to ordinary users", t2_11),
    ("2.12", "POST /auth/logout", t2_12),
    ("2.13", "Without a session every route answers 401", t2_13),
    ("2.14", "Microsoft and Google sign-in start with code flow, PKCE, state and nonce", t2_14),
    ("2.15", "Microsoft and Google callback: the states that end at the sign-in page", t2_15),
    ("2.16", "A sign-in always makes a new session", t2_16),
    ("2.17", "A session ends after its time", t2_17),
    ("2.18", "GET /admin/users pages", t2_18),
    ("2.19", "Approved domains: GET and POST /admin/domains", t2_19),
    ("2.20", "Approved domains: what is no domain is refused, nothing stored", t2_20),
    ("2.21", "Approved domains: the same name twice, and the limit of 50", t2_21),
    ("2.22", "Approved domains: the rule at a first sign-in is an exact match", t2_22),
    ("2.23", "Approved domains: adding lets the waiting accounts in; rejected and disabled stay", t2_23),
    ("2.24", "Approved domains: DELETE /admin/domains/{id} changes no account", t2_24),
    ("2.25", "Approved domains: administrators only; added and removed are logged", t2_25),
    ("2.26", "DELETE /admin/users/{id} withdraws a pre-approval that nobody used", t2_26),
    ("2.27", "A person's picture: asked for, refused, seen, hidden", t2_27),
]
