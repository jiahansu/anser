"""Sign-in with Microsoft, against tests/api/fake_microsoft.py."""

import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx2
import pytest
from pydantic import SecretStr
from sqlalchemy import select

from app.api import auth
from app.events import EventHub
from app.models import OpLog, User, UserIdentity, UserStatus, WebSession
from app.services import domains, todo, users
from app.services.oplog import Action
from app.settings import Settings
from tests.api.conftest import make_app
from tests.api.fake_microsoft import CLIENT_ID, HOST, OTHER_TENANT, SECRET, TENANT, FakeMicrosoft, write_certificate
from tests.api.support import Browser, path_of, query_of
from tests.support import FakeClock, World


@dataclass
class Site:
    """Our application with sign-in switched on, and browsers that go through it."""

    microsoft: FakeMicrosoft
    open: Callable[..., Awaitable[Browser]]
    base_url: str

    async def to_microsoft(self, browser: Browser, next: str | None = None, *, silent: bool = False) -> str:
        """Starts a sign-in and passes Microsoft's page. The address it sends the browser back to."""
        query = ({"next": next} if next is not None else {}) | ({"silent": "1"} if silent else {})
        start = await browser.http.get("/api/auth/microsoft/start", params=query)
        assert start.status_code == 302 and start.headers["location"].startswith(f"{HOST}/{TENANT}/oauth2/v2.0/authorize?")
        async with self.microsoft.client() as client:
            page = await client.get(start.headers["location"])
        assert page.status_code == 302 and page.headers["location"].startswith(f"{self.base_url}/api/auth/microsoft/callback?")
        return page.headers["location"]

    async def sign_in(
        self, browser: Browser | None = None, next: str | None = None, *, silent: bool = False
    ) -> tuple[Browser, str]:
        """The browser, and where it ends up."""
        browser = browser or await self.open()
        back = await browser.http.get(path_of(await self.to_microsoft(browser, next, silent=silent)))
        assert back.status_code == 302 and back.headers["cache-control"] == "no-store"
        return browser, back.headers["location"]

    async def fails(self, code: str, next: str | None = None) -> None:
        browser, place = await self.sign_in(next=next)
        assert place.startswith("/login?") and query_of(f"http://x{place}")["error"] == code, place
        assert browser.token is None


@pytest.fixture
async def site(
    request: pytest.FixtureRequest, settings: Settings, world: World, database_url: str, monkeypatch: pytest.MonkeyPatch
) -> Any:
    """`@pytest.mark.parametrize("site", ["https://…"], indirect=True)` for another public URL."""
    microsoft = FakeMicrosoft()
    monkeypatch.setattr("app.api.openid.http_client", microsoft.client)
    monkeypatch.setattr(settings, "auth_microsoft_tenant_id", TENANT.upper())
    monkeypatch.setattr(settings, "auth_microsoft_client_id", CLIENT_ID)
    monkeypatch.setattr(settings, "auth_microsoft_client_secret", SecretStr(SECRET))
    monkeypatch.setattr(settings, "public_url", getattr(request, "param", settings.public_url))
    app = make_app(settings, world.db, EventHub(database_url))
    opened: list[Browser] = []

    async def open_browser(token: str | None = None, ip: str = "10.0.0.1") -> Browser:
        opened.append(Browser(app, token, base_url=settings.public_url, ip=ip))
        return opened[-1]

    yield Site(microsoft, open_browser, settings.public_url)
    for browser in opened:
        await browser.http.aclose()


async def only_user(world: World) -> User:
    async with world.db.transaction() as session:
        return (await session.scalars(select(User))).one()


# --- who may enter ---


async def test_a_new_person_waits_for_an_administrator(site: Site, world: World) -> None:
    boss = await world.user("boss", admin=True)
    browser, place = await site.sign_in(next="/g/g-abc?m=1")
    assert place == "/g/g-abc?m=1"
    me = await browser.get("/me")
    assert (me["email"], me["display_name"], me["status"], me["is_admin"]) == ("ann@example.com", "Ann Lee", "pending", False)
    assert me["last_login_at"]
    await browser.refused(403, "ACCOUNT_PENDING", "GET", "/chats")

    await world.do(users.decide, boss.id, (await world_user(world, "ann@example.com")).id, "approve")
    assert (await browser.get("/me"))["status"] == "active" and await browser.get("/chats")


async def world_user(world: World, email: str) -> User:
    async with world.db.transaction() as session:
        return (await session.scalars(select(User).where(User.email == email))).one()


@pytest.mark.parametrize("status", [UserStatus.REJECTED, UserStatus.DISABLED])
async def test_who_was_refused_can_sign_in_but_do_nothing(site: Site, world: World, status: UserStatus) -> None:
    await world.user("ann", status=status)
    browser, place = await site.sign_in()
    assert place == "/" and (await browser.get("/me"))["status"] == status
    await browser.refused(403, f"ACCOUNT_{status.upper()}", "GET", "/groups")


async def test_a_known_address_is_bound_once_and_then_only_the_identity_counts(site: Site, world: World) -> None:
    ann = await world.user("ann")
    browser, _ = await site.sign_in()
    assert (await browser.get("/me"))["id"] == str(ann.id)
    async with world.db.transaction() as session:
        identity = (await session.scalars(select(UserIdentity))).one()
        assert (identity.user_id, identity.tid, identity.email) == (ann.id, TENANT, "ann@example.com")
        actions = (await session.scalars(select(OpLog.action))).all()
    assert actions == [Action.SIGNED_IN]

    # The address changed at Microsoft: still the same person.
    site.microsoft.account |= {"email": "ann.new@example.com", "preferred_username": "ann.new@example.com"}
    again, _ = await site.sign_in()
    me = await again.get("/me")
    assert (me["id"], me["email"]) == (str(ann.id), "ann@example.com")
    assert (await only_user(world)).id == ann.id


async def test_the_sign_in_name_counts_when_the_mail_address_is_another(site: Site, world: World) -> None:
    ann = await world.user("ann")
    site.microsoft.account |= {"email": None, "preferred_username": "Ann@Example.com"}
    browser, _ = await site.sign_in()
    assert (await browser.get("/me"))["id"] == str(ann.id)


async def test_an_address_that_belongs_to_another_identity(site: Site, world: World) -> None:
    await site.sign_in()
    site.microsoft.account |= {"oid": "ffffffff-0000-0000-0000-000000000000"}
    await site.fails("IDENTITY_CONFLICT")
    async with world.db.transaction() as session:
        assert len((await session.scalars(select(UserIdentity))).all()) == len((await session.scalars(select(User))).all()) == 1


async def test_an_account_without_an_address(site: Site, world: World) -> None:
    site.microsoft.account |= {"email": None, "preferred_username": "no address"}
    await site.fails("LOGIN_FAILED")


# --- approved e-mail domains (section 9) ---


async def boss_with(world: World, *listed: str) -> User:
    boss = await world.user("boss", admin=True)
    for domain in listed:
        await world.do(domains.add, boss.id, domain)
    return boss


async def test_a_listed_domain_needs_no_administrator(site: Site, world: World) -> None:
    boss = await boss_with(world, "example.com")
    browser, place = await site.sign_in(next="/g/g-abc?m=1")
    assert place == "/g/g-abc?m=1"
    me = await browser.get("/me")
    assert (me["email"], me["status"], me["is_admin"], me["admins"]) == ("ann@example.com", "active", False, None)
    # At once, without a page that waits.
    assert await browser.get("/chats")
    async with world.db.transaction() as session:
        logged = (await session.scalars(select(OpLog).where(OpLog.action == Action.USER_APPROVED))).one()
        assert (logged.actor_type, logged.actor_user_id, logged.detail["domain"]) == ("system", None, "example.com")
        assert not (await session.scalars(select(OpLog).where(OpLog.action == Action.USER_REQUESTED))).all()
    # The list is gone: she stays, and signs in as before.
    [listed] = await world.do(domains.listing, boss.id)
    await world.do(domains.remove, boss.id, listed.id)
    again, _ = await site.sign_in()
    assert (await again.get("/me"))["status"] == "active"


@pytest.mark.parametrize(
    ("token", "address", "status"),
    [
        # The e-mail claim is the account's address when there is one, the sign-in name otherwise; that address decides.
        ({"email": "Ann@Example.COM", "preferred_username": "ann@evil.example"}, "ann@example.com", "active"),
        ({"email": "ann@evil.example", "preferred_username": "ann@example.com"}, "ann@evil.example", "pending"),
        ({"email": None, "preferred_username": "Ann@Example.com"}, "ann@example.com", "active"),
        ({"email": None, "preferred_username": None, "upn": "ann@example.com"}, "ann@example.com", "active"),
        ({"email": None, "preferred_username": "ann@tw.example.com"}, "ann@tw.example.com", "pending"),
        ({"email": "ann@ample.com", "preferred_username": "ann@example.com"}, "ann@ample.com", "pending"),
        # A claim that is no address is not read in part.
        ({"email": "ann@example.com@evil.example", "preferred_username": "ann@evil.example"}, "ann@evil.example", "pending"),
        ({"email": '"ann@evil.example"@example.com', "preferred_username": "ann@evil.example"}, "ann@evil.example", "pending"),
        ({"email": "ann@example.com.", "preferred_username": "ann@evil.example"}, "ann@evil.example", "pending"),
        # A guest, as the directory of the tenant names it.
        (
            {"email": None, "preferred_username": "ann_evil.example#EXT#@example.com"},
            "ann_evil.example#ext#@example.com",
            "pending",
        ),
        (
            {"email": "ann@evil.example", "preferred_username": "x", "upn": "ann_evil.example#EXT#@example.com"},
            "ann@evil.example",
            "pending",
        ),
    ],
    ids=str,
)
async def test_which_address_of_the_token_counts(
    site: Site, world: World, token: dict[str, Any], address: str, status: str
) -> None:
    boss = await boss_with(world, "example.com")
    site.microsoft.account |= token
    browser, _ = await site.sign_in()
    me = await browser.get("/me")
    assert (me["email"], me["status"]) == (address, status)
    waiting = [user.email for user in (await world.do(todo.collect, boss)).users]
    assert waiting == ([address] if status == "pending" else [])


@pytest.mark.parametrize(
    "email", ['"ann@evil.example"@example.com', "ann@evil.example@example.com", "ann@example.com.", "@example.com"]
)
async def test_a_token_without_a_usable_address_makes_no_account(site: Site, world: World, email: str) -> None:
    await boss_with(world, "example.com")
    site.microsoft.account |= {"email": email, "preferred_username": email}
    await site.fails("LOGIN_FAILED")
    assert [user.email for user in await all_users(world)] == ["boss@example.com"]


# Microsoft's tenant for personal accounts.
CONSUMERS = "9188040d-6c67-4c5b-b112-36a304b66dad"


@pytest.mark.parametrize(
    ("token", "guest"),
    [
        # An account of the tenant itself: Microsoft leaves `idp` out or repeats the issuer.
        ({}, False),
        ({"idp": f"{HOST}/{TENANT}/v2.0"}, False),
        ({"idp": f"https://sts.windows.net/{TENANT.upper()}/"}, False),
        ({"acct": 0}, False),
        # Invited from outside: a personal account, another organization, a code by mail, another provider.
        ({"idp": "live.com"}, True),
        ({"idp": f"https://sts.windows.net/{CONSUMERS}/"}, True),
        ({"idp": f"https://sts.windows.net/{OTHER_TENANT}/"}, True),
        ({"idp": f"{HOST}/{OTHER_TENANT}/v2.0"}, True),
        ({"idp": "mail"}, True),
        ({"idp": "google.com"}, True),
        # Not ours, though our tenant is named in it; and what Microsoft never sends.
        ({"idp": f"https://sts.windows.net/{TENANT}.evil.example/"}, True),
        ({"idp": f"https://evil.example/{TENANT}/v2.0"}, True),
        ({"idp": f"{HOST}/{TENANT}/v2.0/x"}, True),
        ({"idp": TENANT}, True),
        ({"idp": ""}, True),
        ({"idp": ["live.com"]}, True),
        # When the registration asks for `acct`, 1 is a guest whoever authenticated it.
        ({"acct": 1}, True),
        ({"idp": f"{HOST}/{TENANT}/v2.0", "acct": "1"}, True),
        ({"acct": True}, True),
    ],
    ids=str,
)
async def test_a_guest_of_the_tenant_waits_though_its_domain_is_listed(
    site: Site, world: World, token: dict[str, Any], guest: bool
) -> None:
    """A guest's e-mail claim is the address somebody typed at the invitation, and by default every member may invite."""
    boss = await boss_with(world, "example.com")
    site.microsoft.account |= token
    browser, _ = await site.sign_in()
    me = await browser.get("/me")
    assert (me["email"], me["status"]) == ("ann@example.com", "pending" if guest else "active")
    assert [user.email for user in (await world.do(todo.collect, boss)).users] == (["ann@example.com"] if guest else [])
    async with world.db.transaction() as session:
        assert (await session.scalars(select(UserIdentity.guest))).one() is guest
        logged = (await session.scalars(select(OpLog.action).where(OpLog.action != Action.SIGNED_IN).order_by(OpLog.id))).all()
    assert logged == [Action.DOMAIN_ADDED, Action.USER_REQUESTED if guest else Action.USER_APPROVED]
    if guest:
        await browser.refused(403, "ACCOUNT_PENDING", "GET", "/chats")
        # Listing the domain again does not let the guest in; an administrator does.
        [listed] = await world.do(domains.listing, boss.id)
        await world.do(domains.remove, boss.id, listed.id)
        assert (await world.do(domains.add, boss.id, "example.com")).approved == 0
        again, _ = await site.sign_in()
        assert (await again.get("/me"))["status"] == "pending"
        await world.do(users.decide, boss.id, (await world_user(world, "ann@example.com")).id, "approve")
        assert (await again.get("/me"))["status"] == "active"


@pytest.mark.parametrize("claims", [{"tid": OTHER_TENANT, "iss": f"{HOST}/{OTHER_TENANT}/v2.0"}, {"tid": OTHER_TENANT}], ids=str)
async def test_a_listed_domain_is_no_way_in_for_another_tenant(site: Site, world: World, claims: dict[str, str]) -> None:
    """Whoever runs a tenant can give its accounts any address. Only the configured tenant is asked about domains at all."""
    await boss_with(world, "example.com")
    site.microsoft.claims = claims
    await site.fails("WRONG_TENANT")
    async with world.db.transaction() as session:
        assert not (await session.scalars(select(WebSession))).all()
        assert not (await session.scalars(select(UserIdentity))).all()
    assert [user.email for user in await all_users(world)] == ["boss@example.com"]


async def all_users(world: World) -> list[User]:
    async with world.db.transaction() as session:
        return list(await session.scalars(select(User).order_by(User.id)))


# --- what the token must say ---


@pytest.mark.parametrize(
    ("claims", "code"),
    [
        ({"tid": OTHER_TENANT, "iss": f"{HOST}/{OTHER_TENANT}/v2.0"}, "WRONG_TENANT"),
        ({"tid": OTHER_TENANT}, "WRONG_TENANT"),
        ({"iss": f"{HOST}/{OTHER_TENANT}/v2.0"}, "LOGIN_FAILED"),
        ({"iss": f"https://sts.windows.net/{TENANT}/"}, "LOGIN_FAILED"),
        ({"iss": None}, "LOGIN_FAILED"),
        ({"tid": None}, "LOGIN_FAILED"),
        ({"oid": None}, "LOGIN_FAILED"),
        ({"aud": "bbbbbbbb-0000-0000-0000-000000000000"}, "LOGIN_FAILED"),
        ({"aud": [CLIENT_ID, "somebody-else"]}, "LOGIN_FAILED"),
        ({"aud": None}, "LOGIN_FAILED"),
        ({"nonce": "of-another-sign-in"}, "LOGIN_FAILED"),
        ({"nonce": None}, "LOGIN_FAILED"),
        ({"exp": -120}, "LOGIN_FAILED"),
        ({"exp": None}, "LOGIN_FAILED"),
        ({"nbf": 3600}, "LOGIN_FAILED"),
        ({"iat": 3600}, "LOGIN_FAILED"),
    ],
    ids=str,
)
async def test_a_wrong_claim(site: Site, world: World, claims: dict[str, Any], code: str) -> None:
    """Numbers are seconds from now."""
    await world.user("ann")
    now = int(time.time())
    site.microsoft.claims = {name: now + value if isinstance(value, int) else value for name, value in claims.items()}
    await site.fails(code)
    async with world.db.transaction() as session:
        assert not (await session.scalars(select(WebSession))).all()
        assert not (await session.scalars(select(UserIdentity))).all()


async def test_a_little_clock_difference_is_fine(site: Site) -> None:
    site.microsoft.claims = {"iat": int(time.time()) + 20, "nbf": int(time.time()) + 20}
    assert (await site.sign_in())[1] == "/"


@pytest.mark.parametrize(
    "fault",
    [
        {"signer": "stranger"},  # says key-1, but is not signed with it
        {"signer": "stranger", "kid": "stranger"},
        {"algorithm": "HS256"},
    ],
    ids=str,
)
async def test_a_token_that_is_not_signed_by_microsoft(site: Site, fault: dict[str, str]) -> None:
    for name, value in fault.items():
        setattr(site.microsoft, name, value)
    await site.fails("LOGIN_FAILED")


async def test_keys_are_cached_and_fetched_again_when_microsoft_changes_them(site: Site, monkeypatch: pytest.MonkeyPatch) -> None:
    for _ in range(3):
        assert (await site.sign_in())[1] == "/"
    assert site.microsoft.key_requests == 1
    site.microsoft.kid = site.microsoft.signer = "key-2"
    site.microsoft.published.append("key-2")
    # Asked a moment ago, so not again: anybody can invent a key id.
    await site.fails("LOGIN_FAILED")
    assert site.microsoft.key_requests == 1
    monkeypatch.setattr("app.api.openid._KEYS_AGAIN", -1)
    assert (await site.sign_in())[1] == "/"
    assert site.microsoft.key_requests == 2


# --- one browser, once ---


async def test_a_callback_works_once(site: Site) -> None:
    browser = await site.open()
    callback = path_of(await site.to_microsoft(browser))
    kept = dict(browser.http.cookies)
    assert list(kept) == ["anser_login"]
    first = await browser.http.get(callback)
    assert first.headers["location"] == "/" and "anser_login" not in browser.http.cookies

    # Everything the first call had, the cookie included.
    thief = await site.open()
    thief.http.cookies.update(kept)
    again = await thief.http.get(callback)
    assert again.headers["location"] == "/login?error=LOGIN_EXPIRED&by=microsoft" and thief.token is None
    assert site.microsoft.token_requests == 1


async def test_a_callback_in_another_browser(site: Site) -> None:
    """Somebody sends the victim a link that would sign it in as somebody else."""
    callback = path_of(await site.to_microsoft(await site.open()))
    victim = await site.open()
    assert (await victim.http.get(callback)).headers["location"] == "/login?error=LOGIN_EXPIRED&by=microsoft"
    # Also while the victim has a sign-in of its own open, which stays usable.
    own = path_of(await site.to_microsoft(victim))
    assert (await victim.http.get(callback)).headers["location"] == "/login?error=LOGIN_EXPIRED&by=microsoft"
    assert site.microsoft.token_requests == 0 and victim.token is None
    assert (await victim.http.get(own)).headers["location"] == "/" and victim.token


async def test_a_forged_login_cookie(site: Site) -> None:
    browser = await site.open()
    callback = path_of(await site.to_microsoft(browser))
    head, body, mac = browser.http.cookies["anser_login"].split(".")
    for value in (f"{head}.{body}.{mac[::-1]}", f"{head}.{body}.", "x", ""):
        other = await site.open()
        other.set_cookie("anser_login", value)
        assert (await other.http.get(callback)).headers["location"] == "/login?error=LOGIN_EXPIRED&by=microsoft"
    assert site.microsoft.token_requests == 0


async def test_a_sign_in_that_took_too_long(site: Site, fake_clock: FakeClock) -> None:
    browser = await site.open()
    callback = path_of(await site.to_microsoft(browser))
    fake_clock.advance(minutes=11)
    assert (await browser.http.get(callback)).headers["location"] == "/login?error=LOGIN_EXPIRED&by=microsoft"


async def test_every_sign_in_makes_a_new_session(site: Site, world: World) -> None:
    ann = await world.user("ann")
    planted = "a-token-somebody-else-knows"
    browser = await site.open(planted)
    await site.sign_in(browser)
    first = browser.token
    assert first and first != planted
    await site.sign_in(browser)
    assert browser.token != first
    async with world.db.transaction() as session:
        assert [s.user_id for s in await session.scalars(select(WebSession))] == [ann.id]
    await (await site.open(first)).refused(401, "AUTH_REQUIRED", "GET", "/me")


# --- where it leads ---

GOOD = ["/", "/todo", "/g/g-abc?m=1#x", "/search?q=中文&kind=message", "/apiary", "/loginfo"]
BAD = [
    "",
    "//evil.example",
    "///evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    " //evil.example",
    "https://evil.example",
    "HTTPS:evil.example",
    "javascript:alert(1)",
    "evil.example",
    "\\\\evil.example",
    "/ok\r\nSet-Cookie: x=1",
    "/a\\b",
    "/api/auth/logout",
    "/api",
    "/login",
    "/login?next=/",
    "/" + "x" * 501,
]


@pytest.mark.parametrize("next", GOOD)
def test_pages_of_ours(next: str) -> None:
    assert auth.safe_next(next) == next


@pytest.mark.parametrize("next", BAD, ids=repr)
def test_other_places(next: str) -> None:
    assert auth.safe_next(next) == "/"


async def test_next_is_checked_on_the_way(site: Site) -> None:
    assert (await site.sign_in(next="//evil.example"))[1] == "/"
    assert (await site.sign_in(next="/search?q=中文"))[1] == "/search?q=%E4%B8%AD%E6%96%87"
    site.microsoft.claims = {"tid": OTHER_TENANT}
    assert (await site.sign_in(next="/\\evil.example"))[1] == "/login?error=WRONG_TENANT&by=microsoft"
    # A second try keeps the place.
    assert (await site.sign_in(next="/todo"))[1] == "/login?error=WRONG_TENANT&by=microsoft&next=%2Ftodo"


@pytest.mark.parametrize("site", ["https://anser.example.com"], indirect=True)
async def test_cookies_on_https(site: Site) -> None:
    browser = await site.open()
    start = await browser.http.get("/api/auth/microsoft/start")
    assert query_of(start.headers["location"])["redirect_uri"] == "https://anser.example.com/api/auth/microsoft/callback"
    assert query_of(start.headers["location"])["prompt"] == "select_account"
    login = start.headers["set-cookie"]
    assert login.startswith("__Host-anser_login=") and "domain" not in login.lower()
    async with site.microsoft.client() as client:
        page = await client.get(start.headers["location"])
    back = await browser.http.get(path_of(page.headers["location"]))
    session, cleared = sorted(back.headers.get_list("set-cookie"), key=lambda c: "Max-Age=0" in c)
    # Bound to this host: no other site of the domain can plant or read it. A day long.
    assert session.startswith("__Host-anser_session=") and "Max-Age=86400" in session
    for cookie in (login, session, cleared):
        assert {"HttpOnly", "Secure", "SameSite=lax", "Path=/"} <= set(cookie.split("; ")) and "domain" not in cookie.lower()
    assert (await browser.get("/me"))["email"] == "ann@example.com"


# --- renewal without a click ---


async def test_a_session_that_ended_is_renewed_without_a_click(site: Site, world: World, fake_clock: FakeClock) -> None:
    """While the Microsoft account is alive. One that IT disabled therefore loses the hub within a day."""
    await world.user("ann")
    browser, _ = await site.sign_in()
    first = browser.token
    fake_clock.advance(hours=24, minutes=1)
    await browser.refused(401, "AUTH_REQUIRED", "GET", "/me")

    _, place = await site.sign_in(browser, next="/g/g-abc", silent=True)
    assert place == "/g/g-abc" and site.microsoft.prompts == ["select_account", "none"]
    assert browser.token != first and (await browser.get("/me"))["status"] == "active"

    # The account is gone at Microsoft, or signed out there: no session, and the page shows the sign-in button.
    fake_clock.advance(hours=24, minutes=1)
    site.microsoft.session = False
    _, place = await site.sign_in(browser, next="/g/g-abc", silent=True)
    assert place == "/login?error=LOGIN_REQUIRED&by=microsoft&next=%2Fg%2Fg-abc"
    await browser.refused(401, "AUTH_REQUIRED", "GET", "/me")
    async with world.db.transaction() as session:
        live = select(WebSession).where(WebSession.expires_at > fake_clock.now())
        assert not (await session.scalars(live)).all()


@pytest.mark.parametrize("error", ["login_required", "interaction_required", "consent_required", "account_selection_required"])
async def test_microsoft_wants_the_user_to_act(site: Site, caplog: pytest.LogCaptureFixture, error: str) -> None:
    site.microsoft.session, site.microsoft.silent_error = False, error
    browser, place = await site.sign_in(silent=True)
    assert place == "/login?error=LOGIN_REQUIRED&by=microsoft" and browser.token is None
    # Expected many times a day: nothing for the log, and never the address Microsoft names.
    assert not caplog.records and site.microsoft.token_requests == 0


async def test_only_a_silent_sign_in_ends_that_way(site: Site, caplog: pytest.LogCaptureFixture) -> None:
    # Another failure of a silent sign-in is a failure.
    site.microsoft.session, site.microsoft.silent_error = False, "server_error"
    assert (await site.sign_in(silent=True))[1] == "/login?error=LOGIN_FAILED&by=microsoft"
    assert "server_error AADSTS50058" in caplog.text and "@" not in caplog.text
    # And "login_required" after a sign-in with a page is not what was asked for.
    browser = await site.open()
    state = query_of(await site.to_microsoft(browser))["state"]
    back = await browser.http.get("/api/auth/microsoft/callback", params={"error": "login_required", "state": state})
    assert back.headers["location"] == "/login?error=LOGIN_FAILED&by=microsoft"
    # Anything but "1" is not silent.
    for value in ("0", "true", ""):
        start = await (await site.open()).http.get("/api/auth/microsoft/start", params={"silent": value})
        assert query_of(start.headers["location"])["prompt"] == "select_account"


# --- our side of it ---


async def test_the_secret_can_come_from_a_file_and_change(
    site: Site, settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    file = tmp_path / "secret"
    monkeypatch.setattr(settings, "auth_microsoft_client_secret", None)
    monkeypatch.setattr(settings, "auth_microsoft_client_secret_file", file)
    await site.fails("LOGIN_UNAVAILABLE")
    assert str(file) in caplog.text
    file.write_text("expired-secret-value\n")
    await site.fails("LOGIN_UNAVAILABLE")
    # What the operator needs, and nothing that must not be in a log.
    assert "invalid_client AADSTS7000215" in caplog.text and "expired-secret-value" not in caplog.text
    file.write_text(f"{SECRET}\n")
    assert (await site.sign_in())[1] == "/"


async def test_a_certificate_instead_of_a_secret(
    site: Site, settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    file = tmp_path / "anser.pem"
    monkeypatch.setattr(settings, "auth_microsoft_client_secret", None)
    monkeypatch.setattr(settings, "auth_microsoft_certificate_file", file)
    file.write_text("not a certificate")
    await site.fails("LOGIN_UNAVAILABLE")
    assert str(file) in caplog.text
    site.microsoft.certificate = write_certificate(file)
    assert (await site.sign_in())[1] == "/"


async def test_a_code_that_was_used_already(site: Site, caplog: pytest.LogCaptureFixture) -> None:
    browser = await site.open()
    callback = path_of(await site.to_microsoft(browser))
    site.microsoft._codes.clear()
    assert (await browser.http.get(callback)).headers["location"] == "/login?error=LOGIN_FAILED&by=microsoft"
    # Microsoft's own text names the person.
    assert "invalid_grant AADSTS54005" in caplog.text and "@" not in caplog.text


async def test_microsoft_does_not_answer(site: Site, monkeypatch: pytest.MonkeyPatch) -> None:
    site.microsoft.down = True
    await site.fails("LOGIN_UNAVAILABLE")

    def refuse(_: httpx2.Request) -> httpx2.Response:
        raise httpx2.ConnectError("no route")

    monkeypatch.setattr("app.api.openid.http_client", lambda: httpx2.AsyncClient(transport=httpx2.MockTransport(refuse)))
    await site.fails("LOGIN_UNAVAILABLE")


async def test_the_person_cancels(site: Site, caplog: pytest.LogCaptureFixture) -> None:
    for error, logged in (("access_denied", False), ("server_error", True)):
        browser = await site.open()
        state = query_of(await site.to_microsoft(browser))["state"]
        query = {"error": error, "error_description": "AADSTS90033: for ann@example.com", "state": state}
        back = await browser.http.get("/api/auth/microsoft/callback", params=query)
        assert back.headers["location"] == "/login?error=LOGIN_FAILED&by=microsoft"
        assert ("AADSTS90033" in caplog.text) is logged and "@" not in caplog.text
    assert site.microsoft.token_requests == 0


async def test_attempts_are_limited_per_address(site: Site, monkeypatch: pytest.MonkeyPatch, fake_clock: FakeClock) -> None:
    monkeypatch.setattr(auth, "_ATTEMPTS", 2)
    for _ in range(2):
        await site.to_microsoft(await site.open())
    start = await (await site.open()).http.get("/api/auth/microsoft/start?next=/todo")
    assert start.headers["location"] == "/login?error=RATE_LIMITED&by=microsoft&next=%2Ftodo"
    await site.to_microsoft(await site.open(ip="10.0.0.2"))
    fake_clock.advance(minutes=11)
    await site.to_microsoft(await site.open())


async def test_without_an_app_registration(
    browser: Callable[[None], Awaitable[Browser]], caplog: pytest.LogCaptureFixture
) -> None:
    visitor = await browser(None)
    assert await visitor.get("/auth/options") == {"microsoft": False, "google": False, "dev": False}
    for path in ("start", "callback?code=x&state=y"):
        answer = await visitor.http.get(f"/api/auth/microsoft/{path}")
        assert (answer.status_code, answer.headers["location"]) == (302, "/login?error=LOGIN_METHOD_DISABLED&by=microsoft")
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]


async def test_options_with_microsoft(site: Site) -> None:
    assert await (await site.open()).get("/auth/options") == {"microsoft": True, "google": False, "dev": False}
