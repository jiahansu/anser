"""Development sign-in, sessions, the CSRF header, errors, administrators."""

import json

import httpx2
import pytest
from fastapi import FastAPI
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import auth
from app.db import Database
from app.events import EventHub
from app.models import User, UserStatus, WebSession
from app.services import web_sessions
from app.settings import Settings
from tests.api.conftest import OpenBrowser, make_app
from tests.api.support import Browser, check_refusal
from tests.api.test_shapes import ELSEWHERE, api_routes
from tests.support import FakeClock, World


@pytest.fixture
def dev_app(settings: Settings, world: World, database_url: str, monkeypatch: pytest.MonkeyPatch) -> FastAPI:
    monkeypatch.setattr(settings, "dev_login", True)
    return make_app(settings, world.db, EventHub(database_url))


# --- development sign-in ---


async def test_dev_sign_in_does_not_exist_unless_switched_on(browser: OpenBrowser) -> None:
    visitor = await browser(None)
    assert await visitor.get("/auth/options") == {"microsoft": False, "google": False, "dev": False}
    await visitor.refused(404, "NOT_FOUND", "POST", "/auth/dev", {"email": "ann@example.com"})


async def test_dev_sign_in(dev_app: FastAPI, world: World) -> None:
    await world.user("ann")
    known, unknown = Browser(dev_app), Browser(dev_app)
    assert await known.get("/auth/options") == {"microsoft": False, "google": False, "dev": True}
    # The answer does not tell who has an account.
    answers = [
        await known.call("POST", "/auth/dev", {"email": " Ann@Example.com"}),
        await unknown.call("POST", "/auth/dev", {"email": "bob@example.com"}),
    ]
    assert [(a.status_code, a.content) for a in answers] == [(204, b"")] * 2
    cookie = answers[0].headers["set-cookie"]
    assert cookie.startswith("anser_session=") and "Max-Age=86400" in cookie
    assert "HttpOnly" in cookie and "SameSite=lax" in cookie and "Secure" not in cookie and "domain" not in cookie.lower()
    assert (await known.get("/me"))["status"] == "active" and (await unknown.get("/me"))["status"] == "pending"
    error = await known.refused(422, "INVALID_INPUT", "POST", "/auth/dev", {"email": "nonsense"})
    assert error["field"] == "email"


@pytest.mark.parametrize(
    ("headers", "base_url"),
    [
        ({"x-forwarded-proto": "https"}, "http://localhost:8000"),
        ({"x-forwarded-proto": "http, HTTPS"}, "http://localhost:8000"),
        ({"cf-ray": "8f2c3d4e5f6a7b8c-TPE"}, "http://localhost:8000"),
        ({"cf-connecting-ip": "203.0.113.7"}, "http://localhost:8000"),
        ({"cdn-loop": "cloudflare; loops=1"}, "http://localhost:8000"),
        ({}, "https://anser.example.com"),
    ],
    ids=str,
)
async def test_dev_sign_in_never_answers_from_outside(
    dev_app: FastAPI, world: World, headers: dict[str, str], base_url: str
) -> None:
    """Left switched on by mistake behind the tunnel, with a public URL that says http: still nobody gets in."""
    await world.user("boss", admin=True)
    outside = Browser(dev_app, base_url=base_url)
    outside.http.headers.update(headers)
    assert await outside.get("/auth/options") == {"microsoft": False, "google": False, "dev": False}
    await outside.refused(404, "NOT_FOUND", "POST", "/auth/dev", {"email": "boss@example.com"})
    async with world.db.transaction() as session:
        assert not (await session.scalars(select(WebSession))).all()
    # The same request from the developer's own machine.
    await Browser(dev_app).post("/auth/dev", {"email": "boss@example.com"})


def test_dev_sign_in_is_refused_with_an_https_address(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ANSER_PUBLIC_URL", "https://anser.example.com")
    monkeypatch.setenv("ANSER_DEV_LOGIN", "true")
    with pytest.raises(ValueError, match="ANSER_DEV_LOGIN"):
        Settings()  # type: ignore[call-arg]


async def test_dev_sign_in_is_limited(dev_app: FastAPI, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(auth, "_ATTEMPTS", 2)
    visitor = Browser(dev_app)
    # Attempts that fail count too.
    await visitor.refused(422, "INVALID_INPUT", "POST", "/auth/dev", {"email": "nonsense"})
    await visitor.post("/auth/dev", {"email": "ann@example.com"})
    answer = await visitor.call("POST", "/auth/dev", {"email": "ann@example.com"})
    assert answer.status_code == 429 and 0 < int(answer.headers["retry-after"]) <= 601
    assert answer.json()["error"]["retry_after"] == int(answer.headers["retry-after"])
    await Browser(dev_app, ip="10.0.0.2").post("/auth/dev", {"email": "ann@example.com"})


# --- sessions ---


async def test_signing_out(browser: OpenBrowser, world: World) -> None:
    ann = await world.user()
    one, two = await browser(ann), await browser(ann)
    token = one.token
    answer = await one.call("POST", "/auth/logout")
    assert answer.status_code == 204 and "Max-Age=0" in answer.headers["set-cookie"] and one.token is None
    async with world.db.transaction() as session:
        assert len((await session.scalars(select(WebSession))).all()) == 1
    one.set_cookie("anser_session", token or "")
    # The same answer whatever is wrong with the cookie.
    errors = [await one.refused(401, "AUTH_REQUIRED", "GET", "/me")]
    errors += [await (await browser(None)).refused(401, "AUTH_REQUIRED", "GET", "/me")]
    assert errors[0] == errors[1]
    assert await two.get("/me")
    # Not signed in (any more): nothing to do.
    assert (await one.call("POST", "/auth/logout")).status_code == 204


async def test_a_session_lasts_a_day(browser: OpenBrowser, world: World, fake_clock: FakeClock) -> None:
    """Then the page renews it through Microsoft, which is where a disabled company account is noticed."""
    ann = await browser(await world.user())
    fake_clock.advance(hours=23, minutes=58)
    assert await ann.get("/me")
    fake_clock.advance(minutes=3)
    await ann.refused(401, "AUTH_REQUIRED", "GET", "/me")
    await ann.refused(401, "AUTH_REQUIRED", "GET", "/events")


async def test_the_cookie_of_a_plain_address_is_not_taken_on_https(
    settings: Settings, world: World, database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`__Host-` is what keeps another site of the same domain from planting a session."""
    monkeypatch.setattr(settings, "public_url", "https://anser.example.com")
    app = make_app(settings, world.db, EventHub(database_url))
    ann = await world.user()
    token = await world.do(web_sessions.create, ann.id)
    planted = Browser(app, base_url="https://anser.example.com")
    planted.set_cookie("anser_session", token)
    await planted.refused(401, "AUTH_REQUIRED", "GET", "/me")
    assert (await Browser(app, token, base_url="https://anser.example.com").get("/me"))["email"] == "ann@example.com"


OPEN = {
    "/auth/options",
    "/auth/logout",
    *(f"/auth/{by}/{step}" for by in ("microsoft", "google") for step in ("start", "callback")),
}


async def test_every_route_asks_who_it_is(app: FastAPI, browser: OpenBrowser, world: World) -> None:
    visitor = await browser(None)
    pending = await browser(await world.user("pat", status=UserStatus.PENDING))
    rejected = await browser(await world.user("rex", status=UserStatus.REJECTED))
    ann = await browser(await world.user())
    checked = 0
    for method, path in sorted(api_routes(app)):
        if path in OPEN:
            continue
        checked += 1
        if path.startswith("/agent/"):
            # A browser session is not a credential here.
            for anybody in (visitor, ann):
                answer = await anybody.http.request(method, f"/api{path}", json={} if method == "POST" else None)
                assert answer.status_code == 401, (method, path, answer.text)
            continue
        await visitor.refused(401, "AUTH_REQUIRED", method, path)
        if path not in ("/me", "/events"):
            await pending.refused(403, "ACCOUNT_PENDING", method, path)
            await rejected.refused(403, "ACCOUNT_REJECTED", method, path)
        if path.startswith("/admin/"):
            await ann.refused(403, "FORBIDDEN", method, path)
    assert checked >= 40 and ("GET", "/agent/wake") in ELSEWHERE
    assert (await pending.get("/me"))["status"] == "pending"


async def test_every_change_needs_the_header(app: FastAPI, browser: OpenBrowser, world: World) -> None:
    boss = await browser(await world.user("boss", admin=True))
    # No browser has the key of what calls `/agent/`, and no cookie counts there.
    routes = [(method, path) for method, path in sorted(api_routes(app)) if not path.startswith("/agent/")]
    changes = [(method, path) for method, path in routes if method != "GET"]
    for value in (None, "0"):
        boss.http.headers.pop("x-anser", None)
        if value:
            boss.http.headers["x-anser"] = value
        for method, path in changes:
            await boss.refused(403, "CSRF", method, path)
        assert await boss.get("/me")
    assert len(changes) > 20


# --- errors ---


async def test_unknown_addresses(browser: OpenBrowser) -> None:
    visitor = await browser(None)
    for method, path in (("GET", "/nowhere"), ("GET", "/"), ("PUT", "/me"), ("POST", "/groups/g-1/unknown"), ("OPTIONS", "/me")):
        await visitor.refused(404, "NOT_FOUND", method, path)


async def test_no_other_site_may_call(browser: OpenBrowser, world: World) -> None:
    """No CORS header anywhere: a page of another origin can neither read an answer nor send the X-Anser header."""
    ann = await browser(await world.user())
    origin = {"origin": "https://evil.example", "access-control-request-method": "POST"}
    preflight = await ann.http.request("OPTIONS", "/api/groups", headers={**origin, "access-control-request-headers": "x-anser"})
    answers = [
        preflight,
        await ann.http.get("/api/me", headers=origin),
        await ann.http.post("/api/groups", headers=origin, json={}),
    ]
    assert preflight.status_code == 404
    for answer in answers:
        assert not [name for name in answer.headers if name.lower().startswith("access-control-")]


async def test_malformed_input(browser: OpenBrowser, world: World) -> None:
    ann = await browser(await world.user())
    group = (await ann.post("/groups", {"name": "Alpha"}))["id"]
    path = f"/groups/{group}/messages"

    async def raw(content: str) -> httpx2.Response:
        return await ann.http.post(f"/api{path}", content=content, headers={"content-type": "application/json"})

    secret = "do-not-repeat-this"
    for body, field in (
        ({"text": 5}, "text"),
        ({}, "text"),
        ({"text": "x", "extra": secret}, "extra"),
        ({"text": [secret]}, "text"),
        ([secret], "body"),
    ):
        answer = await raw(json.dumps(body))
        error = answer.json()["error"]
        assert (answer.status_code, error["code"], error["field"]) == (422, "INVALID_INPUT", field), answer.text
        assert secret not in answer.text
    answer = await raw('{"text": ')
    assert (answer.status_code, answer.json()["error"]["code"]) == (422, "INVALID_INPUT")
    assert (await ann.refused(422, "INVALID_INPUT", "POST", path, {"text": " \n"}))["field"] == "text"
    assert (await ann.refused(422, "INVALID_INPUT", "GET", path, limit=0))["field"] == "limit"
    assert (await ann.refused(422, "INVALID_INPUT", "GET", path, before="x"))["field"] == "before"
    assert (await ann.refused(422, "INVALID_INPUT", "GET", path, around="x"))["field"] == "around"
    # Odd ids are unknown ids, whatever characters they have.
    for gid in ("alpha", "Alpha", "%00", "g-%00", group.upper(), "%E4%B8%AD"):
        await ann.refused(404, "GROUP_NOT_FOUND", "GET", f"/groups/{gid}")
        await ann.refused(404, "AGENT_NOT_FOUND", "GET", f"/agents/{gid}")
    await ann.refused(404, "QUESTION_NOT_FOUND", "POST", "/questions/%00/answer", {"text": "x"})


async def test_the_length_of_a_message(browser: OpenBrowser, world: World) -> None:
    """7,500 bytes as an agent gets it, about 2,500 Chinese characters."""
    ann = await browser(await world.user())
    path = f"/groups/{(await ann.post('/groups', {'name': 'Alpha'}))['id']}/messages"
    assert len((await ann.post(path, {"text": "中" * 2500}))["text"]) == 2500
    for long in ("中" * 2501, "x" * 7501, '"' * 3751):
        error = await ann.refused(422, "TOO_LONG", "POST", path, {"text": long})
        assert (error["limit"], error["field"]) == (7500, "text") and error.keys() == {"code", "message", "limit", "field"}
    assert len((await ann.get(path))["items"]) == 1


async def test_half_an_emoji_is_repaired(browser: OpenBrowser, world: World) -> None:
    """What `JSON.stringify` makes of a string that was cut in the middle of a character."""
    ann = await browser(await world.user())
    group = (await ann.post("/groups", {"name": "Alpha"}))["id"]
    as_json = {"content-type": "application/json"}
    answer = await ann.http.post(f"/api/groups/{group}/messages", content='{"text": "cut \\ud83d"}', headers=as_json)
    assert answer.status_code == 201 and answer.json()["text"] == "cut \ufffd"
    answer = await ann.http.patch("/api/me", content='{"display_name": "Ann \\udc00"}', headers=as_json)
    assert answer.status_code == 204 and (await ann.get("/me"))["display_name"] == "Ann \ufffd"


async def test_an_error_undoes_the_whole_change(browser: OpenBrowser, world: World) -> None:
    ann = await browser(await world.user())
    group = (await ann.post("/groups", {"name": "Alpha"}))["id"]
    change = {"name": "Beta", "paused": True, "lead_agent_id": "a-22222222"}
    await ann.refused(409, "NOT_A_MEMBER", "PATCH", f"/groups/{group}", change)
    now = await ann.get(f"/groups/{group}")
    assert (now["name"], now["paused"]) == ("Alpha", False)


async def test_a_bug_and_an_outage(
    settings: Settings, browser: OpenBrowser, world: World, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    ann = await browser(await world.user())

    async def broken(*_: object) -> None:
        raise RuntimeError("secret detail")

    monkeypatch.setattr("app.api.chats.todo.collect", broken)
    error = await ann.refused(500, "INTERNAL", "GET", "/todo")
    assert "secret detail" not in str(error) and "secret detail" in caplog.text

    # An error of the database must not carry what people wrote into the log.
    caplog.clear()
    # Not in the source: a traceback quotes that.
    message = "-".join(["a", "private", "word"])

    async def bad_query(session: AsyncSession, *_: object) -> None:
        await session.execute(text("SELECT 1 / (length(:message) - 14)"), {"message": message})

    monkeypatch.setattr("app.api.chats.todo.collect", bad_query)
    await ann.refused(500, "INTERNAL", "GET", "/todo")
    assert "division by zero" in caplog.text and message not in caplog.text

    caplog.clear()
    nobody = Database("postgresql+asyncpg://nobody:x@127.0.0.1:1/none")
    down = Browser(make_app(settings, nobody, EventHub("")), "token")
    for path in ("/me", "/events"):
        answer = await down.call("GET", path)
        assert (answer.status_code, answer.json()["error"]["code"]) == (503, "UNAVAILABLE")
        assert int(answer.headers["retry-after"]) == answer.json()["error"]["retry_after"] > 0
        check_refusal(answer.json()["error"])
    assert not [r for r in caplog.records if r.levelname == "ERROR"]
    await nobody.dispose()


# --- accounts ---


async def test_my_name(browser: OpenBrowser, world: World) -> None:
    ann = await browser(await world.user())
    await ann.patch("/me", {"display_name": "  Ann   Lee "})
    me = await ann.get("/me")
    assert (me["display_name"], me["email"], me["status"], me["is_admin"]) == ("Ann Lee", "ann@example.com", "active", False)
    assert me["admins"] is None
    error = await ann.refused(422, "INVALID_INPUT", "PATCH", "/me", {"display_name": " "})
    assert (error["field"], error["limit"]) == ("display_name", 40)
    await ann.refused(422, "INVALID_INPUT", "PATCH", "/me", {"display_name": 'the "boss"'})
    await ann.refused(422, "INVALID_INPUT", "PATCH", "/me", {"display_name": "x", "is_admin": True})


async def test_a_waiting_account_learns_whom_to_ask(browser: OpenBrowser, world: World) -> None:
    """Nobody is told about a new account, so its page names the administrators."""
    await world.user("boss", admin=True)
    await world.user("chief", admin=True)
    await world.user("former", admin=True, status=UserStatus.DISABLED)
    await world.user("ann")
    pat = await browser(await world.user("pat", status=UserStatus.PENDING))
    assert (await pat.get("/me"))["admins"] == ["Boss", "Chief"]
    # Whoever was refused has nobody to ask, and members need no such list.
    for name, status in (("rex", UserStatus.REJECTED), ("dee", UserStatus.DISABLED), ("amy", UserStatus.ACTIVE)):
        assert (await (await browser(await world.user(name, status=status))).get("/me"))["admins"] is None


async def test_administrators_manage_accounts(browser: OpenBrowser, world: World) -> None:
    boss_user = await world.user("boss", admin=True)
    pat_user = await world.user("pat", status=UserStatus.PENDING)
    boss, pat = await browser(boss_user), await browser(pat_user)
    assert [u["email"] for u in (await boss.get("/todo"))["users"]] == ["pat@example.com"]

    async def status(action: str) -> str:
        await boss.post(f"/admin/users/{pat_user.id}/{action}")
        return next(u["status"] for u in (await boss.get("/admin/users"))["items"] if u["id"] == str(pat_user.id))

    # The page's sentence names the state the account is in: each refusal carries it.
    assert (await boss.refused(409, "USER_STATE", "POST", f"/admin/users/{pat_user.id}/enable"))["status"] == "pending"
    promoted = await boss.refused(409, "USER_STATE", "PATCH", f"/admin/users/{pat_user.id}", {"is_admin": True})
    assert promoted["status"] == "pending"
    assert await status("reject") == "rejected"
    await pat.refused(403, "ACCOUNT_REJECTED", "GET", "/groups")
    assert await status("approve") == "active"
    assert await pat.get("/groups") == {"items": [], "next": None}
    assert (await pat.get("/todo"))["users"] is None
    assert await status("disable") == "disabled"
    # Its sessions went with it.
    await pat.refused(401, "AUTH_REQUIRED", "GET", "/me")
    assert (await boss.refused(409, "USER_STATE", "POST", "/admin/users", {"email": "pat@example.com"}))["status"] == "disabled"
    assert await status("enable") == "active"

    await boss.post("/admin/users", {"email": "New@Example.com", "is_admin": True})
    listed = (await boss.get("/admin/users"))["items"]
    assert [u["email"] for u in listed] == ["new@example.com", "pat@example.com", "boss@example.com"]
    new = listed[0]
    assert (new["display_name"], new["status"], new["is_admin"], new["last_login_at"]) == ("new", "active", True, None)
    await boss.patch(f"/admin/users/{new['id']}", {"is_admin": False})
    assert not (await boss.get("/admin/users"))["items"][0]["is_admin"]
    await boss.refused(422, "INVALID_INPUT", "POST", "/admin/users", {"email": "nobody"})
    await boss.refused(404, "USER_NOT_FOUND", "POST", "/admin/users/01900000-0000-7000-8000-000000000000/approve")
    await boss.refused(422, "INVALID_INPUT", "POST", f"/admin/users/{pat_user.id}/promote")


async def test_a_prepared_account_is_withdrawn(browser: OpenBrowser, world: World) -> None:
    boss_user = await world.user("boss", admin=True)
    boss, pat = await browser(boss_user), await browser(await world.user("pat"))
    await boss.post("/admin/users", {"email": "new@example.com"})
    listed = (await boss.get("/admin/users"))["items"]
    assert [u["withdrawable"] for u in listed] == [True, False, False]
    place = f"/admin/users/{listed[0]['id']}"
    await pat.refused(403, "FORBIDDEN", "DELETE", place)
    await boss.delete(place)
    await boss.refused(404, "USER_NOT_FOUND", "DELETE", place)
    await boss.refused(409, "ACCOUNT_USED", "DELETE", f"/admin/users/{boss_user.id}")
    assert [u["id"] for u in (await boss.get("/admin/users"))["items"]] == [u["id"] for u in listed[1:]]
    [entry] = (await boss.get("/ops", action="user_withdrawn"))["items"]
    assert (entry["user"], entry["detail"], entry["actor"]["name"]) == (None, {"email": "new@example.com"}, "Boss")


async def test_accounts_page_by_page(browser: OpenBrowser, world: World) -> None:
    boss = await browser(await world.user("boss", admin=True))
    for number in range(4):
        await world.user(f"user{number}")
    first = await boss.get("/admin/users", limit=2)
    second = await boss.get("/admin/users", limit=2, before=first["next"])
    last = await boss.get("/admin/users", limit=2, before=second["next"])
    emails = [u["email"] for page in (first, second, last) for u in page["items"]]
    assert emails == [f"user{n}@example.com" for n in (3, 2, 1, 0)] + ["boss@example.com"] and last["next"] is None


async def test_the_last_administrator_stays(browser: OpenBrowser, world: World) -> None:
    boss_user = await world.user("boss", admin=True)
    boss = await browser(boss_user)
    await boss.refused(409, "LAST_ADMIN", "PATCH", f"/admin/users/{boss_user.id}", {"is_admin": False})
    await boss.refused(409, "LAST_ADMIN", "POST", f"/admin/users/{boss_user.id}/disable")
    ann: User = await world.user()
    await boss.patch(f"/admin/users/{ann.id}", {"is_admin": True})
    await boss.patch(f"/admin/users/{boss_user.id}", {"is_admin": False})
    await boss.refused(403, "FORBIDDEN", "GET", "/admin/users")
