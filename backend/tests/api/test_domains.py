"""`/admin/domains`: the e-mail domains whose accounts need no approval (sections 8 and 9).

Whom the rule lets in is tested in tests/core/test_domains.py, and through a real ID token in test_microsoft.py.
"""

from uuid import UUID

import pytest
from fastapi import FastAPI
from sqlalchemy import func, select

from app.events import EventHub
from app.models import ApprovedDomain, OpLog, UserStatus
from app.settings import Settings
from tests.api.conftest import OpenBrowser, make_app
from tests.api.support import Browser, check_answer
from tests.api.test_events import Open, opened
from tests.support import World

LIST = "/admin/domains"
UNKNOWN = "01900000-0000-7000-8000-000000000000"


async def stored(world: World) -> list[str]:
    return sorted(await world.do(lambda s: s.scalars(select(ApprovedDomain.domain))))


async def test_administrators_keep_the_list(browser: OpenBrowser, world: World) -> None:
    boss_user = await world.user("boss", admin=True)
    boss, chief = await browser(boss_user), await browser(await world.user("chief", admin=True))
    assert await boss.get(LIST) == {"items": [], "next": None}

    answer = await boss.call("POST", LIST, {"domain": "  Example.ORG "})
    assert (answer.status_code, answer.headers["cache-control"]) == (201, "no-store")
    check_answer("POST", LIST, answer)
    added = answer.json()
    assert added["approved"] == 0 and added["domain"]["domain"] == "example.org"
    assert added["domain"]["added_by"] == {"id": str(boss_user.id), "name": "Boss", "email": "boss@example.com", "picture": None}
    assert UUID(added["domain"]["id"]).version == 7

    # An internationalised name is kept, and shown, as punycode; a subdomain is an entry of its own.
    foreign = await chief.post(LIST, {"domain": "\u4f8b\u5b50.tw"})
    assert (foreign["domain"]["domain"], foreign["domain"]["added_by"]["email"]) == ("xn--fsqu00a.tw", "chief@example.com")
    await boss.post(LIST, {"domain": "tw.example.org"})
    await boss.post(LIST, {"domain": "alpha.example"})
    for reader in (boss, chief):
        listed = await reader.get(LIST)
        assert [d["domain"] for d in listed["items"]] == ["alpha.example", "example.org", "tw.example.org", "xn--fsqu00a.tw"]
        assert listed["next"] is None and listed["items"][1] == added["domain"]

    answer = await chief.call("DELETE", f"{LIST}/{added['domain']['id']}")
    assert (answer.status_code, answer.content, answer.headers["cache-control"]) == (204, b"", "no-store")
    assert [d["domain"] for d in (await boss.get(LIST))["items"]] == ["alpha.example", "tw.example.org", "xn--fsqu00a.tw"]
    await boss.refused(404, "DOMAIN_NOT_FOUND", "DELETE", f"{LIST}/{added['domain']['id']}")

    log = (await boss.get("/ops"))["items"]
    assert [(op["action"], op["actor"]["email"], op["detail"]) for op in reversed(log)] == [
        ("domain_added", "boss@example.com", {"domain": "example.org"}),
        ("domain_added", "chief@example.com", {"domain": "xn--fsqu00a.tw"}),
        ("domain_added", "boss@example.com", {"domain": "tw.example.org"}),
        ("domain_added", "boss@example.com", {"domain": "alpha.example"}),
        ("domain_removed", "chief@example.com", {"domain": "example.org"}),
    ]
    assert all(op["actor"]["type"] == "user" and op["user"] is None for op in log)
    assert len((await boss.get("/ops", action="domain_removed"))["items"]) == 1


@pytest.mark.parametrize(
    "typed",
    [
        "",
        "   ",
        "example",
        "ann@example.org",
        "@example.org",
        ".example.org",
        "example.org.",
        "*.example.org",
        "https://example.org",
        "example.org/",
        "example.org:443",
        "exam ple.org",
        "example.org evil.example",
        "example.org,evil.example",
        "10.20.30.40",
        "exa_mple.org",
        "a" * 64 + ".org",
        "x" * 300 + ".example.org",
        "\uff20example.org",
        "ex\u200dample.org",
    ],
    ids=ascii,
)
async def test_what_is_not_a_domain_is_refused(browser: OpenBrowser, world: World, typed: str) -> None:
    boss = await browser(await world.user("boss", admin=True))
    error = await boss.refused(422, "INVALID_INPUT", "POST", LIST, {"domain": typed})
    assert error.keys() == {"code", "message", "field"} and error["field"] == "domain" and await stored(world) == []


async def test_a_request_that_is_no_entry(browser: OpenBrowser, world: World) -> None:
    boss = await browser(await world.user("boss", admin=True))
    secret = "do-not-repeat.example"
    for body, field in (
        (None, "body"),
        ({}, "domain"),
        ({"domain": None}, "domain"),
        ({"domain": 5}, "domain"),
        ({"domain": [secret]}, "domain"),
        ({"name": secret}, "domain"),
        ({"domain": "example.org", "approved": 5}, "approved"),
        ([secret], "body"),
    ):
        answer = await boss.call("POST", LIST, body)
        error = answer.json()["error"]
        assert (answer.status_code, error["code"], error["field"]) == (422, "INVALID_INPUT", field), answer.text
        assert secret not in answer.text
    assert await stored(world) == []
    # An id that cannot be one is an unknown one, whatever stands there.
    for odd in (UNKNOWN, UNKNOWN[:-1], "x", "example.org", "%00", "%E4%B8%AD", "-1", "null", "' OR 1=1 --"):
        await boss.refused(404, "DOMAIN_NOT_FOUND", "DELETE", f"{LIST}/{odd}")
    await boss.refused(404, "NOT_FOUND", "DELETE", LIST)
    await boss.refused(404, "NOT_FOUND", "PATCH", f"{LIST}/{UNKNOWN}", {"domain": "example.org"})


async def test_a_domain_is_listed_once_and_fifty_at_most(browser: OpenBrowser, world: World) -> None:
    boss = await browser(await world.user("boss", admin=True))
    await boss.post(LIST, {"domain": "example.org"})
    await boss.post(LIST, {"domain": "\u4f8b\u5b50.tw"})
    for again in ("example.org", "EXAMPLE.ORG ", "xn--fsqu00a.tw", "\u4f8b\u5b50.tw"):
        error = await boss.refused(409, "DOMAIN_EXISTS", "POST", LIST, {"domain": again})
        assert error.keys() == {"code", "message"}
    for number in range(48):
        await boss.post(LIST, {"domain": f"d{number}.example"})
    error = await boss.refused(409, "TOO_MANY_DOMAINS", "POST", LIST, {"domain": "one-more.example"})
    assert error["limit"] == 50 and error.keys() == {"code", "message", "limit"}
    await boss.refused(409, "DOMAIN_EXISTS", "POST", LIST, {"domain": "d7.example"})
    listed = (await boss.get(LIST))["items"]
    assert len(listed) == 50 == len(await stored(world))
    await boss.delete(f"{LIST}/{listed[0]['id']}")
    assert (await boss.post(LIST, {"domain": "one-more.example"}))["domain"]["domain"] == "one-more.example"


async def test_nobody_else_reads_or_changes_the_list(browser: OpenBrowser, world: World) -> None:
    boss_user = await world.user("boss", admin=True)
    boss = await browser(boss_user)
    kept = (await boss.post(LIST, {"domain": "example.org"}))["domain"]["id"]
    calls = [("GET", LIST, None), ("POST", LIST, {"domain": "example.net"}), ("DELETE", f"{LIST}/{kept}", None)]
    visitor = await browser(None)
    member = await browser(await world.user("member"))
    waiting = await browser(await world.user("pat", status=UserStatus.PENDING))
    refused_one = await browser(await world.user("rex", status=UserStatus.REJECTED))
    for method, path, body in calls:
        await visitor.refused(401, "AUTH_REQUIRED", method, path, body)
        await member.refused(403, "FORBIDDEN", method, path, body)
        await waiting.refused(403, "ACCOUNT_PENDING", method, path, body)
        await refused_one.refused(403, "ACCOUNT_REJECTED", method, path, body)
    # A member learns nothing about an entry either: not that it is wrong, not that it is there.
    for typed in ("not a domain", "example.org"):
        await member.refused(403, "FORBIDDEN", "POST", LIST, {"domain": typed})
    # The header that no other site can send.
    boss.http.headers.pop("x-anser")
    for method, path, body in calls[1:]:
        await boss.refused(403, "CSRF", method, path, body)
    assert (await boss.get(LIST))["items"][0]["id"] == kept
    assert await stored(world) == ["example.org"]
    assert await world.do(lambda s: s.scalar(select(func.count()).select_from(OpLog))) == 1

    # An administrator who is none any more.
    boss.http.headers["x-anser"] = "1"
    chief = await world.user("chief", admin=True)
    await (await browser(chief)).patch(f"/admin/users/{boss_user.id}", {"is_admin": False})
    for method, path, body in calls:
        await boss.refused(403, "FORBIDDEN", method, path, body)


async def test_adding_lets_the_waiting_in_and_tells_them(live_app: FastAPI, sessions: Open, world: World) -> None:
    boss_user = await world.user("boss", admin=True)
    pat_user = await world.user("pat", status=UserStatus.PENDING)
    rex_user = await world.user("rex", status=UserStatus.REJECTED)
    boss, pat, rex = [await sessions(live_app, user) for user in (boss_user, pat_user, rex_user)]
    assert [u["email"] for u in (await boss.get("/todo"))["users"]] == ["pat@example.com"]
    await pat.refused(403, "ACCOUNT_PENDING", "GET", "/chats")
    async with pat.events() as hers, rex.events() as his, boss.events() as for_boss:
        for stream in (hers, his, for_boss):
            await opened(stream)
        added = await boss.post(LIST, {"domain": "Example.com"})
        assert added["approved"] == 1
        # Her waiting page moves on by itself; the stream ends, and the next one has the new rights.
        assert await hers.hint() == ("me", {})
        assert await hers.hint() is None
        assert await for_boss.hint() == ("person", {"person_id": str(pat_user.id)})
        assert await for_boss.hint() == ("todo", {})
        assert await his.quiet() and await for_boss.quiet()
    assert (await pat.get("/me"))["status"] == "active" and await pat.get("/chats")
    await rex.refused(403, "ACCOUNT_REJECTED", "GET", "/chats")
    assert (await boss.get("/todo"))["users"] == []

    # The log says that the rule approved, not a person.
    [approval] = (await boss.get("/ops", action="user_approved"))["items"]
    assert approval["actor"] == {
        "type": "system",
        "id": None,
        "name": "Anser",
        "brand": None,
        "is_lead": False,
        "public": False,
        "email": None,
        "owner": None,
        "picture": None,
        "look": None,
    }
    assert approval["user"] == {"id": str(pat_user.id), "name": "Pat", "email": "pat@example.com", "picture": None}
    assert approval["detail"] == {"email": "pat@example.com", "domain": "example.com"}
    [addition] = (await boss.get("/ops", action="domain_added"))["items"]
    assert (addition["actor"]["id"], addition["detail"]) == (str(boss_user.id), {"domain": "example.com"})
    assert len((await boss.get("/ops", user=pat_user.id))["items"]) == 1

    # Taking the domain off the list throws nobody out.
    async with pat.events() as hers:
        await opened(hers)
        await boss.delete(f"{LIST}/{added['domain']['id']}")
        assert await hers.quiet()
    assert (await pat.get("/me"))["status"] == "active" and await pat.get("/chats")
    assert (await boss.get("/admin/users"))["items"][1]["status"] == "active"


@pytest.fixture
def dev_app(settings: Settings, world: World, database_url: str, monkeypatch: pytest.MonkeyPatch) -> FastAPI:
    monkeypatch.setattr(settings, "dev_login", True)
    return make_app(settings, world.db, EventHub(database_url))


async def test_a_first_sign_in_of_a_listed_domain_is_active(dev_app: FastAPI, sessions: Open, world: World) -> None:
    boss = await sessions(dev_app, await world.user("boss", admin=True))
    added = await boss.post(LIST, {"domain": "example.org"})

    ann, sub = Browser(dev_app), Browser(dev_app)
    await ann.post("/auth/dev", {"email": "Ann@Example.ORG"})
    me = await ann.get("/me")
    assert (me["email"], me["status"], me["is_admin"], me["admins"]) == ("ann@example.org", "active", False, None)
    assert await ann.get("/chats")
    await ann.refused(403, "FORBIDDEN", "GET", LIST)
    # The domain below it is another one.
    await sub.post("/auth/dev", {"email": "ann@tw.example.org"})
    assert (await sub.get("/me"))["status"] == "pending"
    await sub.refused(403, "ACCOUNT_PENDING", "GET", "/chats")
    assert [u["email"] for u in (await boss.get("/todo"))["users"]] == ["ann@tw.example.org"]
    actions = [(op["action"], op["actor"]["type"], op["detail"].get("domain")) for op in (await boss.get("/ops"))["items"]]
    assert ("user_approved", "system", "example.org") in actions and ("user_requested", "system", None) in actions

    await boss.delete(f"{LIST}/{added['domain']['id']}")
    late = Browser(dev_app)
    await late.post("/auth/dev", {"email": "late@example.org"})
    assert (await late.get("/me"))["status"] == "pending"
    # Who came in before stays, also at the next sign-in.
    await ann.post("/auth/dev", {"email": "ann@example.org"})
    assert (await ann.get("/me"))["status"] == "active"
    for opened_one in (ann, sub, late):
        await opened_one.http.aclose()
