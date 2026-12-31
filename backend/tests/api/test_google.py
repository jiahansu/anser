"""Sign-in with Google, alone and beside Microsoft, against tests/api/fake_google.py. What both have in common is in
test_microsoft.py; who is let in to whose account, in tests/core/test_two_ways.py."""

from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx2
import pytest
from pydantic import SecretStr
from sqlalchemy import select

from app.events import EventHub
from app.models import GOOGLE, UserIdentity, WebSession
from app.services import domains, users, web_sessions
from app.settings import Settings
from tests.api import fake_microsoft
from tests.api.conftest import make_app
from tests.api.fake_google import CLIENT_ID, SECRET, FakeGoogle, person
from tests.api.fake_microsoft import FakeMicrosoft
from tests.api.support import Browser, path_of, query_of
from tests.support import FakeClock, World


@dataclass
class Site:
    open: Callable[..., Awaitable[Browser]]
    google: FakeGoogle = field(default_factory=FakeGoogle)
    microsoft: FakeMicrosoft = field(default_factory=FakeMicrosoft)

    def client(self) -> httpx2.AsyncClient:
        """Both at their real addresses."""
        google = httpx2.ASGITransport(self.google.app)
        microsoft = httpx2.ASGITransport(self.microsoft.app)
        hosts = ("accounts.google.com", "oauth2.googleapis.com", "www.googleapis.com", "lh3.googleusercontent.com")
        mounts = {f"https://{host}": google for host in hosts}
        mounts |= {fake_microsoft.HOST: microsoft, "https://graph.microsoft.com": microsoft}
        return httpx2.AsyncClient(mounts=mounts)

    async def there(self, browser: Browser, by: str = "google", **query: str) -> str:
        """Starts a sign-in and passes the provider's page. The address it sends the browser back to."""
        start = await browser.http.get(f"/api/auth/{by}/start", params=query)
        assert start.status_code == 302
        async with self.client() as client:
            page = await client.get(start.headers["location"])
        return page.headers["location"]

    async def sign_in(self, browser: Browser | None = None, by: str = "google", **query: str) -> tuple[Browser, str]:
        """The browser, and where it ends up."""
        browser = browser or await self.open()
        back = await browser.http.get(path_of(await self.there(browser, by, **query)))
        return browser, back.headers["location"]


@asynccontextmanager
async def running(
    settings: Settings, world: World, database_url: str, monkeypatch: pytest.MonkeyPatch, public_url: str | None = None
) -> AsyncIterator[Site]:
    monkeypatch.setattr(settings, "auth_google_client_id", CLIENT_ID)
    monkeypatch.setattr(settings, "auth_google_client_secret", SecretStr(SECRET))
    monkeypatch.setattr(settings, "public_url", public_url or settings.public_url)
    app = make_app(settings, world.db, EventHub(database_url))
    opened: list[Browser] = []

    async def open_browser(token: str | None = None) -> Browser:
        opened.append(Browser(app, token, base_url=settings.public_url))
        return opened[-1]

    here = Site(open_browser)
    monkeypatch.setattr("app.api.openid.http_client", here.client)
    yield here
    for browser in opened:
        await browser.http.aclose()


@pytest.fixture
async def site(
    request: pytest.FixtureRequest, settings: Settings, world: World, database_url: str, monkeypatch: pytest.MonkeyPatch
) -> Any:
    async with running(settings, world, database_url, monkeypatch, getattr(request, "param", None)) as here:
        yield here


@pytest.fixture
def microsoft_too(settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "auth_microsoft_tenant_id", fake_microsoft.TENANT)
    monkeypatch.setattr(settings, "auth_microsoft_client_id", fake_microsoft.CLIENT_ID)
    monkeypatch.setattr(settings, "auth_microsoft_client_secret", SecretStr(fake_microsoft.SECRET))


@pytest.fixture
def both(microsoft_too: None, site: Site) -> Site:
    """In this order: the tenant is read once, when the application is made."""
    return site


async def identities(world: World) -> list[UserIdentity]:
    async with world.db.transaction() as session:
        return list(await session.scalars(select(UserIdentity).order_by(UserIdentity.id)))


# --- what the page offers ---


async def test_the_settings_decide_which_ways_there_are(site: Site) -> None:
    browser = await site.open()
    assert await browser.get("/auth/options") == {"microsoft": False, "google": True, "dev": False}
    back = await browser.http.get("/api/auth/microsoft/start")
    assert back.headers["location"] == "/login?error=LOGIN_METHOD_DISABLED&by=microsoft"


async def test_both_ways(both: Site) -> None:
    assert await (await both.open()).get("/auth/options") == {"microsoft": True, "google": True, "dev": False}


async def test_an_id_without_a_secret_is_no_way(site: Site, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "auth_google_client_secret", None)
    browser = await site.open()
    assert (await browser.get("/auth/options"))["google"] is False
    for step in ("start", "callback?code=x&state=y"):
        back = await browser.http.get(f"/api/auth/google/{step}")
        assert back.headers["location"] == "/login?error=LOGIN_METHOD_DISABLED&by=google"


# --- who may enter ---


async def test_a_new_person_waits_for_an_administrator(site: Site, world: World) -> None:
    boss = await world.user("boss", admin=True)
    site.google.account = person("ann@gmail.com", "Ann Lee")
    browser, place = await site.sign_in(next="/g/g-abc?m=1")
    assert place == "/g/g-abc?m=1"
    me = await browser.get("/me")
    assert (me["email"], me["display_name"], me["status"], me["admins"]) == ("ann@gmail.com", "Ann Lee", "pending", ["Boss"])
    assert (me["ways"], me["unconfirmed"]) == (["google"], False)
    [identity] = await identities(world)
    # In its own letters: Google calls the number case-sensitive.
    assert (identity.tid, identity.oid) == (GOOGLE, site.google.account["sub"])

    await world.do(users.decide, boss.id, identity.user_id, "approve")
    assert (await browser.get("/me"))["status"] == "active" and await browser.get("/chats")
    # Known now: the account whatever the address says.
    site.google.account |= {"email": "ann.new@gmail.com"}
    again, _ = await site.sign_in()
    assert (await again.get("/me"))["id"] == me["id"]


async def test_a_listed_domain_needs_no_administrator(site: Site, world: World) -> None:
    boss = await world.user("boss", admin=True)
    await world.do(domains.add, boss.id, "example.com")
    browser, _ = await site.sign_in()
    assert (await browser.get("/me"))["status"] == "active"


async def test_an_address_that_google_does_not_vouch_for(site: Site, world: World) -> None:
    """Anybody can make a Google account with an address elsewhere."""
    boss = await world.user("boss", admin=True)
    await world.do(domains.add, boss.id, "example.com")
    site.google.account = person("ann@example.com")
    browser, _ = await site.sign_in()
    me = await browser.get("/me")
    assert (me["status"], me["unconfirmed"]) == ("pending", True)
    # The administrator sees it on the card and in the list.
    admin = await site.open(await world.do(web_sessions.create, boss.id))
    [waiting] = (await admin.get("/todo"))["users"]
    [listed, _] = (await admin.get("/admin/users"))["items"]
    assert waiting == listed and (listed["email"], listed["unconfirmed"]) == ("ann@example.com", True)


@pytest.mark.parametrize("verified", [False, "false", None], ids=str)
async def test_an_address_that_was_never_confirmed(site: Site, world: World, verified: object) -> None:
    site.google.account["email_verified"] = verified
    browser, place = await site.sign_in()
    assert place == "/login?error=EMAIL_NOT_VERIFIED&by=google" and browser.token is None
    assert not await identities(world)


async def test_confirmed_said_as_a_word(site: Site) -> None:
    site.google.account["email_verified"] = "true"
    assert (await site.sign_in())[1] == "/"


@pytest.mark.parametrize(
    ("hd", "enters"), [("example.com", True), ("EXAMPLE.ORG", True), ("evil.example", False), (None, False)], ids=str
)
async def test_one_workspace_only(
    site: Site, settings: Settings, monkeypatch: pytest.MonkeyPatch, world: World, hd: str | None, enters: bool
) -> None:
    monkeypatch.setattr(settings, "auth_google_workspace", " Example.com, example.org")
    site.google.account["hd"] = hd
    browser, place = await site.sign_in()
    assert place == ("/" if enters else "/login?error=WRONG_TENANT&by=google") and bool(browser.token) is enters
    assert len(await identities(world)) == enters


# --- what the token must say ---


@pytest.mark.parametrize(
    "claims",
    [
        {"iss": "https://accounts.google.com.evil.example"},
        {"iss": None},
        {"aud": "another-client.apps.googleusercontent.com"},
        {"nonce": "of-another-sign-in"},
        {"exp": 1},
        {"sub": None},
    ],
    ids=str,
)
async def test_a_wrong_claim(site: Site, world: World, claims: dict[str, Any]) -> None:
    site.google.claims = claims
    assert (await site.sign_in())[1] == "/login?error=LOGIN_FAILED&by=google"
    assert not await identities(world)


async def test_the_other_name_of_the_issuer(site: Site) -> None:
    site.google.claims = {"iss": "accounts.google.com"}
    assert (await site.sign_in())[1] == "/"


async def test_a_token_that_google_did_not_sign(site: Site) -> None:
    site.google.signer = "stranger"
    assert (await site.sign_in())[1] == "/login?error=LOGIN_FAILED&by=google"


async def test_the_secret_from_a_file(
    site: Site, settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    file = tmp_path / "google"
    file.write_text("GOCSPX-of-yesterday\n")
    monkeypatch.setattr(settings, "auth_google_client_secret", None)
    monkeypatch.setattr(settings, "auth_google_client_secret_file", file)
    assert (await site.sign_in())[1] == "/login?error=LOGIN_UNAVAILABLE&by=google"
    assert "Google sign-in" in caplog.text and "invalid_client" in caplog.text and "GOCSPX" not in caplog.text
    file.write_text(f"{SECRET}\n")
    assert (await site.sign_in())[1] == "/"


# --- two providers in one browser ---


async def test_the_answer_of_one_is_worth_nothing_at_the_other(both: Site) -> None:
    for by, other in (("google", "microsoft"), ("microsoft", "google")):
        browser = await both.open()
        back = path_of(await both.there(browser, by)).replace(f"/{by}/", f"/{other}/").replace("&iss=", "&x=")
        assert (await browser.http.get(back)).headers["location"] == f"/login?error=LOGIN_EXPIRED&by={other}"
    assert both.google.token_requests == both.microsoft.token_requests == 0


async def test_an_answer_that_names_another_issuer(site: Site) -> None:
    browser = await site.open()
    state = query_of(await site.there(browser))["state"]
    query = {"code": "x", "state": state, "iss": "https://evil.example"}
    back = await browser.http.get("/api/auth/google/callback", params=query)
    assert back.headers["location"] == "/login?error=LOGIN_FAILED&by=google" and site.google.token_requests == 0


async def test_the_second_way_leads_to_the_same_account(both: Site, world: World) -> None:
    first, _ = await both.sign_in(by="microsoft")
    second, _ = await both.sign_in()
    mine = await second.get("/me")
    assert mine["id"] == (await first.get("/me"))["id"] and mine["ways"] == ["microsoft", "google"]


async def test_the_page_names_the_way_that_leads_to_the_account(
    both: Site, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    await both.sign_in(by="microsoft")
    both.google.account = person("ann@example.com")
    _, place = await both.sign_in(next="/todo")
    assert place == "/login?error=SIGN_IN_AS_BEFORE&by=google&way=microsoft&next=%2Ftodo"
    # That way was switched off since: then only an administrator can help.
    monkeypatch.setattr(settings, "auth_microsoft_client_id", None)
    _, place = await both.sign_in(next="/todo")
    assert place == "/login?error=ADDRESS_NOT_PROVEN&by=google&next=%2Ftodo"


# --- renewal without a click ---


async def test_a_session_that_ended_is_renewed_without_a_click(site: Site, world: World, fake_clock: FakeClock) -> None:
    await world.user("ann")
    browser, _ = await site.sign_in()
    fake_clock.advance(hours=24, minutes=1)
    await browser.refused(401, "AUTH_REQUIRED", "GET", "/me")
    _, place = await site.sign_in(browser, next="/g/g-abc", silent="1")
    assert place == "/g/g-abc" and (await browser.get("/me"))["status"] == "active"
    # The same account again, though the browser may have several; a sign-in by hand asks which one.
    first, renewed = site.google.asked
    assert (first["prompt"], first.get("login_hint")) == ("select_account", None)
    assert (renewed["prompt"], renewed["login_hint"]) == ("none", site.google.account["sub"])
    await site.sign_in(browser)
    assert "login_hint" not in site.google.asked[-1]


@pytest.mark.parametrize("error", ["login_required", "interaction_required", "immediate_failed", "what_nobody_wrote_down"])
async def test_google_wants_the_user_to_act(site: Site, caplog: pytest.LogCaptureFixture, error: str) -> None:
    site.google.session, site.google.silent_error = False, error
    browser, place = await site.sign_in(silent="1")
    assert place == "/login?error=LOGIN_REQUIRED&by=google" and browser.token is None and not caplog.records


@pytest.mark.parametrize("site", ["https://anser.example.com"], indirect=True)
async def test_which_account_it_was_is_kept_until_a_sign_out_by_hand(site: Site, world: World) -> None:
    await world.user("ann")
    browser = await site.open()
    back = await browser.http.get(path_of(await site.there(browser)))
    [kept] = [one for one in back.headers.get_list("set-cookie") if one.startswith("__Host-anser_account=")]
    assert {"HttpOnly", "Secure", "SameSite=lax", "Path=/"} <= set(kept.split("; ")) and "domain" not in kept.lower()
    await browser.post("/auth/logout")
    await site.sign_in(browser, silent="1")
    assert "login_hint" not in site.google.asked[-1]


async def test_a_planted_account_goes_nowhere(site: Site) -> None:
    browser = await site.open()
    browser.set_cookie("anser_account", "x&prompt=consent")
    await site.sign_in(browser, silent="1")
    assert "login_hint" not in site.google.asked[-1]


async def test_who_is_disabled_here_stays_out_by_both(both: Site, world: World) -> None:
    boss = await world.user("boss", admin=True)
    await world.do(domains.add, boss.id, "example.com")
    await both.sign_in(by="microsoft")
    await both.sign_in()
    await world.do(users.decide, boss.id, (await identities(world))[0].user_id, "disable")
    async with world.db.transaction() as session:
        assert not (await session.scalars(select(WebSession))).all()
    for by in ("microsoft", "google"):
        again, _ = await both.sign_in(by=by)
        await again.refused(403, "ACCOUNT_DISABLED", "GET", "/chats")
