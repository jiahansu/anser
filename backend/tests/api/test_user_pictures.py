"""A person's picture from Microsoft or Google (section 9), against the two fakes: never in the way of a sign-in."""

from dataclasses import dataclass, field
from random import Random
from typing import Any

import httpx2
import pytest
from PIL import Image
from pydantic import SecretStr
from sqlalchemy import select, text

from app import pictures
from app.api.openid import Visitor
from app.models import User, UserPicture, UserStatus
from app.services import user_pictures, users, web_sessions
from app.settings import Settings
from tests.api import fake_microsoft
from tests.api.fake_google import PHOTO, FakeGoogle
from tests.api.fake_microsoft import OTHER_TENANT, FakeMicrosoft
from tests.api.support import Browser, path_of, query_of
from tests.api.test_google import Site, running
from tests.pictures import encoded, opened, plain
from tests.support import FakeClock, World

PROFILE = "/me/profile"
BOTH = pytest.mark.parametrize("way", ["microsoft", "google"])


def ended(word: str, way: str = "microsoft") -> str:
    return f"{PROFILE}?picture={word}&by={way}"


@dataclass
class Hub:
    """Browsers that follow every redirect between the hub and the two, and what they passed on the way."""

    site: Site
    world: World
    way: list[str] = field(default_factory=list)

    @property
    def microsoft(self) -> FakeMicrosoft:
        return self.site.microsoft

    @property
    def google(self) -> FakeGoogle:
        return self.site.google

    def has(self, way: str, raw: bytes | None) -> None:
        """This is the person's picture there from now on."""
        if way == "microsoft":
            self.microsoft.photo = raw
        else:
            self.google.photo = raw or b""
            self.google.account["picture"] = PHOTO if raw is not None else None

    def asked(self, way: str) -> int:
        return len((self.microsoft if way == "microsoft" else self.google).photo_requests)

    async def follow(self, browser: Browser, place: str, until: str = "") -> str:
        """The page of ours where it ends, or the first address with `until` in it."""
        self.way.clear()
        while place.startswith(("/api/", "https://")) and not (until and until in place):
            self.way.append(place)
            if place.startswith("/api/"):
                answer = await browser.http.get(place)
            else:
                async with self.site.client() as client:
                    answer = await client.get(place)
            assert answer.status_code == 302, answer.text
            place = answer.headers["location"]
            if place.startswith(str(browser.http.base_url)):
                place = path_of(place)
        return place

    async def sign_in(self, way: str = "microsoft", browser: Browser | None = None, next: str = "/g/g-abc?m=1") -> Browser:
        """Whatever becomes of the picture, this works."""
        browser = browser or await self.site.open()
        start = await browser.http.get(f"/api/auth/{way}/start", params={"next": next})
        assert await self.follow(browser, start.headers["location"]) == next
        assert (await browser.get("/me"))["email"] == "ann@example.com"
        return browser

    async def without(self) -> Browser:
        """Signed in with Microsoft, where there was none."""
        browser = await self.sign_in()
        self.microsoft.photo_requests.clear()
        return browser

    async def renew(self, browser: Browser, way: str = "microsoft") -> None:
        """The page does it by itself when a session ran out: nobody pressed anything."""
        start = await browser.http.get(f"/api/auth/{way}/start", params={"next": "/todo", "silent": "1"})
        assert await self.follow(browser, start.headers["location"]) == "/todo"

    async def halfway(self, until: str, browser: Browser | None = None) -> tuple[Browser, str]:
        """A sign-in with Microsoft that got as far as that address."""
        browser = browser or await self.site.open()
        start = await browser.http.get("/api/auth/microsoft/start", params={"next": "/todo"})
        place = await self.follow(browser, start.headers["location"], until)
        assert until in place
        return browser, place

    @property
    def pages(self) -> int:
        """How often Microsoft asked the person."""
        return self.microsoft.prompts.count("")

    async def ask(self, browser: Browser, way: str = "microsoft") -> str:
        """The button on the page of the account."""
        return await self.follow(browser, await self.leaving(browser, way))

    async def leaving(self, browser: Browser, way: str = "microsoft") -> str:
        """Where the page goes after the click."""
        to: str = (await browser.post("/me/picture", {"way": way}))["to"]
        return to

    async def with_picture(self, way: str = "microsoft") -> Browser:
        """By the button: the sign-in before it found none."""
        browser = await self.sign_in(way)
        self.microsoft.photo_requests.clear()
        self.has(way, plain("red", (240, 240), "JPEG"))
        assert await self.ask(browser, way) == ended("done", way)
        return browser

    async def session_of(self, user: User) -> str:
        return await self.world.do(web_sessions.create, user.id)

    async def user(self) -> User:
        async with self.world.db.transaction() as session:
            return (await session.scalars(select(User).where(User.email == "ann@example.com"))).one()

    async def kept(self) -> list[bytes]:
        async with self.world.db.transaction() as session:
            return list(await session.scalars(select(UserPicture.image)))


@pytest.fixture
async def hub(settings: Settings, world: World, database_url: str, monkeypatch: pytest.MonkeyPatch) -> Any:
    monkeypatch.setattr(settings, "profile_pictures", True)
    monkeypatch.setattr(settings, "auth_microsoft_tenant_id", fake_microsoft.TENANT)
    monkeypatch.setattr(settings, "auth_microsoft_client_id", fake_microsoft.CLIENT_ID)
    monkeypatch.setattr(settings, "auth_microsoft_client_secret", SecretStr(fake_microsoft.SECRET))
    await world.user("ann")
    async with running(settings, world, database_url, monkeypatch) as site:
        yield Hub(site, world)


async def shown(browser: Browser) -> bytes | None:
    """The person's picture as their browser gets it."""
    address = (await browser.get("/me"))["picture"]
    if address is None:
        return None
    answer = await browser.http.get(address)
    assert answer.status_code == 200 and answer.headers["content-type"] == "image/webp"
    content: bytes = answer.content
    return content


def red(raw: bytes | None) -> bool:
    assert raw
    pixel = opened(raw).convert("RGB").getpixel((128, 128))
    return isinstance(pixel, tuple) and pixel[0] > 200 and max(pixel[1:]) < 60


# --- the way it is meant to go ---


OFFERED, QUIET = "state=picture-offered.", "state=picture-quiet."


@BOTH
async def test_the_first_sign_in_brings_it(hub: Hub, way: str) -> None:
    hub.has(way, plain("red", (240, 240), "JPEG"))
    browser = await hub.sign_in(way)
    # The sign-in itself asks for no more than it ever did, and is over before anything else begins.
    assert set(query_of(hub.way[0])["scope"].split()) == {"openid", "profile", "email"}
    me = await browser.get("/me")
    assert me["picture_from"] == way and red(await shown(browser)) and hub.asked(way) == 1
    if way == "google":
        assert len(hub.way) == 2
        return
    # First without a page, then the one that asks.
    assert hub.microsoft.prompts == ["select_account", "none", ""] and hub.microsoft.hints == ["ann@example.com"] * 2
    assert QUIET in hub.way[2] and OFFERED in hub.way[4] and "User.Read" in query_of(hub.way[4])["scope"]


async def test_who_agreed_before_or_whose_organization_did_sees_no_page(hub: Hub) -> None:
    hub.microsoft.agreed = True
    hub.has("microsoft", plain("red"))
    browser = await hub.sign_in()
    assert red(await shown(browser)) and hub.microsoft.prompts == ["select_account", "none"]


async def test_a_renewal_by_itself_shows_no_page(hub: Hub) -> None:
    hub.has("microsoft", plain("red"))
    browser = await hub.site.open()
    for _ in range(2):
        await hub.renew(browser)
    assert hub.microsoft.prompts == ["none"] * 4 and await shown(browser) is None
    # The next press does; and where no page is needed, it comes without one.
    await hub.sign_in(browser=browser)
    assert hub.pages == 1 and red(await shown(browser))


@BOTH
async def test_a_renewal_brings_what_needs_no_page(hub: Hub, way: str) -> None:
    hub.microsoft.agreed = True
    hub.has(way, plain("red"))
    browser = await hub.site.open()
    await hub.renew(browser, way)
    assert red(await shown(browser))


async def test_who_has_none_there_is_looked_for_again(hub: Hub) -> None:
    """Without a page: they agreed. So one that they put there later is found."""
    browser = await hub.sign_in()
    assert await shown(browser) is None and hub.pages == 1
    hub.has("microsoft", plain("red"))
    await hub.sign_in(browser=browser)
    assert red(await shown(browser)) and hub.pages == 1


@pytest.mark.parametrize(
    "said", [("access_denied", 65004), ("access_denied", 90094), ("consent_required", 65001), ("server_error", 90033)]
)
async def test_who_does_not_agree_is_signed_in_and_asked_once(hub: Hub, said: tuple[str, int], fake_clock: FakeClock) -> None:
    """Cancelled, or an organization that lets nobody agree: where they wanted to go, without a picture."""
    hub.microsoft.answer, hub.microsoft.said_no = False, said
    hub.has("microsoft", plain("red"))
    browser = await hub.sign_in()
    assert hub.pages == 1 and await shown(browser) is None
    for _ in range(2):
        fake_clock.advance(days=30)
        await hub.sign_in(browser=browser)
        assert len(hub.way) == 2
    await hub.renew(browser)
    assert len(hub.way) == 2 and hub.pages == 1 and await shown(browser) is None
    # They may have second thoughts.
    hub.microsoft.answer = True
    assert await hub.ask(browser) == ended("done")


async def test_who_closes_the_page_is_signed_in_and_not_asked_again(hub: Hub) -> None:
    hub.has("microsoft", plain("red"))
    browser, page = await hub.halfway(OFFERED)
    assert (await browser.get("/me"))["email"] == "ann@example.com" and await shown(browser) is None
    await hub.sign_in(browser=browser)
    assert len(hub.way) == 2 and hub.pages == 0
    # Left open meanwhile, it still works.
    assert await hub.follow(browser, page) == "/todo" and red(await shown(browser))


async def test_microsoft_does_not_answer_the_first_visit(hub: Hub) -> None:
    hub.has("microsoft", plain("red"))
    browser, _ = await hub.halfway(QUIET)
    assert (await browser.get("/me"))["email"] == "ann@example.com"
    # Nobody was asked anything yet: the next sign-in tries again.
    await hub.sign_in(browser=browser)
    assert hub.pages == 1 and red(await shown(browser))


@pytest.mark.parametrize(
    "why", [("interaction_required", 50076), ("login_required", 50058), ("server_error", 90033), ("access_denied", 1)]
)
async def test_microsoft_turns_the_first_visit_back(hub: Hub, why: tuple[str, int]) -> None:
    """Whatever it is but the missing consent: no page for it."""
    hub.microsoft.not_agreed = why
    hub.has("microsoft", plain("red"))
    browser = await hub.sign_in()
    assert hub.pages == 0 and await shown(browser) is None
    hub.microsoft.not_agreed = ("consent_required", 65001)
    await hub.sign_in(browser=browser)
    assert hub.pages == 1 and red(await shown(browser))


async def test_a_first_picture_that_does_not_come_is_fetched_later(hub: Hub, caplog: pytest.LogCaptureFixture) -> None:
    hub.has("microsoft", plain("red"))
    hub.microsoft.photo_status = 503
    browser = await hub.sign_in()
    assert await shown(browser) is None and "HTTPStatusError 503" in caplog.text and "@" not in caplog.text
    hub.microsoft.photo_status = 200
    await hub.sign_in(browser=browser)
    assert red(await shown(browser)) and hub.pages == 1


async def test_two_sign_ins_at_once_ask_once(hub: Hub) -> None:
    hub.has("microsoft", plain("red"))
    (one, first), (other, second) = [await hub.halfway(QUIET) for _ in range(2)]
    assert OFFERED in await hub.follow(one, first, OFFERED)
    assert await hub.follow(other, second, OFFERED) == "/todo"


async def test_a_no_outlives_the_account_and_the_setting(hub: Hub, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    hub.has("microsoft", plain("red"))
    browser = await hub.sign_in()
    await browser.delete("/me/picture")
    boss, ann = await hub.world.user("boss", admin=True), await hub.user()
    for step in ("disable", "enable"):
        await hub.world.do(users.decide, boss.id, ann.id, step)
    monkeypatch.setattr(settings, "profile_pictures", False)
    await hub.world.do(user_pictures.tidy)
    monkeypatch.setattr(settings, "profile_pictures", True)
    browser = await hub.sign_in()
    assert len(hub.way) == 2 and await shown(browser) is None
    # Whoever never said it gets theirs again.
    assert await hub.ask(browser) == ended("done")
    for step in ("disable", "enable"):
        await hub.world.do(users.decide, boss.id, ann.id, step)
    assert await hub.kept() == []
    assert red(await shown(await hub.sign_in()))


async def test_a_no_while_microsoft_asks_counts(hub: Hub) -> None:
    hub.has("microsoft", plain("red"))
    browser, page = await hub.halfway(OFFERED)
    await browser.delete("/me/picture")
    assert await hub.follow(browser, page) == "/todo" and await shown(browser) is None and await hub.kept() == []


@BOTH
async def test_a_person_chooses_once_and_later_sign_ins_look_again(hub: Hub, way: str, fake_clock: FakeClock) -> None:
    browser = await hub.with_picture(way)
    # Microsoft or Google asks by itself what it has to: no page to choose an account.
    visit = query_of(hub.way[0])
    assert "prompt" not in visit and visit["login_hint"] == (
        "ann@example.com" if way == "microsoft" else hub.google.account["sub"]
    )
    assert ("User.Read" in visit["scope"]) == (way == "microsoft")
    me = await browser.get("/me")
    first = me["picture"]
    assert me["picture_from"] == way and red(await shown(browser)) and hub.asked(way) == 1

    # Once a week, and only another picture has another address. Google's comes with the sign-in itself.
    fake_clock.advance(hours=25)
    await hub.sign_in(way, browser)
    assert len(hub.way) == 2 and hub.asked(way) == 1
    fake_clock.advance(days=7)
    await hub.sign_in(way, browser)
    assert len(hub.way) == (4 if way == "microsoft" else 2) and hub.asked(way) == 2
    assert (await browser.get("/me"))["picture"] == first
    fake_clock.advance(days=8)
    hub.has(way, plain("blue", (240, 240), "JPEG"))
    await hub.sign_in(way, browser)
    assert (await browser.get("/me"))["picture"] != first and not red(await shown(browser))
    assert (await browser.http.get(first)).status_code == 404 and len(await hub.kept()) == 1


async def test_the_quiet_visit_shows_nothing(hub: Hub, fake_clock: FakeClock) -> None:
    browser = await hub.with_picture()
    fake_clock.advance(days=8)
    await hub.sign_in(browser=browser)
    visit = query_of(hub.way[2])
    assert (visit["prompt"], visit["login_hint"]) == ("none", "ann@example.com") and "User.Read" in visit["scope"]


async def test_with_both_ways_the_one_that_was_chosen_counts(hub: Hub, fake_clock: FakeClock) -> None:
    browser = await hub.with_picture("microsoft")
    hub.has("google", plain("blue", (96, 96)))
    fake_clock.advance(days=8)
    await hub.sign_in("google", browser)
    me = await browser.get("/me")
    assert (me["picture_from"], me["picture_ways"]) == ("microsoft", ["microsoft", "google"])
    assert red(await shown(browser)) and hub.asked("google") == 0
    # The other one instead; then a sign-in with Microsoft leaves it alone.
    assert await hub.ask(browser, "google") == ended("done", "google")
    assert (await browser.get("/me"))["picture_from"] == "google" and not red(await shown(browser))
    fake_clock.advance(days=8)
    before = hub.asked("microsoft")
    await hub.sign_in("microsoft", browser)
    assert len(hub.way) == 2 and hub.asked("microsoft") == before
    # Where there is none, the one from the other place stays.
    hub.has("microsoft", None)
    assert await hub.ask(browser) == ended("none") and (await browser.get("/me"))["picture_from"] == "google"


async def test_everybody_who_may_use_the_hub_sees_it_and_nobody_else(hub: Hub) -> None:
    ann = await hub.with_picture()
    address = (await ann.get("/me"))["picture"]
    boss = await hub.world.user("boss", admin=True)
    reader = await hub.site.open(await hub.session_of(boss))
    [there] = [one for one in (await reader.get("/admin/users"))["items"] if one["email"] == "ann@example.com"]
    assert there["picture"] == address
    [found] = (await reader.get("/people", q="ann"))["items"]
    assert found["picture"] == address
    answer = await reader.http.get(address)
    assert answer.status_code == 200 and answer.headers["cache-control"] == "private, no-cache"
    assert answer.headers["x-content-type-options"] == "nosniff" and "sandbox" in answer.headers["content-security-policy"]
    again = await reader.http.get(address, headers={"If-None-Match": answer.headers["etag"]})
    assert (again.status_code, again.content) == (304, b"")
    # Without a session, or with an account that waits: nothing, with the address in hand.
    stranger = await hub.site.open()
    assert (await stranger.http.get(address)).status_code == 401
    waiting = await hub.site.open(await hub.session_of(await hub.world.user("new", status=UserStatus.PENDING)))
    assert (await waiting.http.get(address)).status_code == 403
    assert (await reader.http.get("/api/pictures/nothing")).status_code == 404


async def test_a_picture_that_only_the_directory_has(hub: Hub) -> None:
    hub.microsoft.photo_sizes = False
    assert red(await shown(await hub.with_picture()))
    assert hub.microsoft.photo_requests == ["/v1.0/me/photos/240x240/$value", "/v1.0/me/photo/$value"]


# --- the person's own choice ---


@BOTH
async def test_taken_back_means_deleted_at_once_and_never_asked_for(hub: Hub, way: str, fake_clock: FakeClock) -> None:
    browser = await hub.with_picture(way)
    address = (await browser.get("/me"))["picture"]
    await browser.delete("/me/picture")
    me = await browser.get("/me")
    assert (me["picture"], me["picture_from"], me["picture_ways"]) == (None, None, [way])
    assert await hub.kept() == [] and (await browser.http.get(address)).status_code == 404
    # What tells it from an account that never had one.
    assert (await hub.user()).picture_asked_at
    fake_clock.advance(days=30)
    await hub.sign_in(way, browser)
    assert len(hub.way) == 2 and hub.asked(way) == 1 and await shown(browser) is None
    # Chosen again: at another address.
    assert await hub.ask(browser, way) == ended("done", way) and (await browser.get("/me"))["picture"] not in (None, address)


async def test_taken_back_while_another_was_on_its_way(hub: Hub) -> None:
    """Whatever happened since makes it worth nothing: also what the person asked for themselves."""
    hub.has("microsoft", plain("red", (240, 240)))
    hub.has("google", plain("blue"))
    browser = await hub.sign_in()
    await hub.sign_in("google", browser)
    boss = await hub.world.user("boss", admin=True)
    ann = await hub.user()

    async def disabled_and_back() -> None:
        for step in ("disable", "enable"):
            await hub.world.do(users.decide, boss.id, ann.id, step)

    async def hidden() -> None:
        await browser.delete("/me/picture")

    for since in (hidden, disabled_and_back):
        asked = await hub.world.do(user_pictures.ask, ann.id)
        await since()
        assert not await hub.world.do(user_pictures.keep, ann.id, "google", b"late", asked)
        assert await hub.kept() == [] and (await hub.user()).picture_from is None


async def test_the_last_of_two_clicks_counts(hub: Hub, fake_clock: FakeClock) -> None:
    ann = await hub.user()
    first = await hub.world.do(user_pictures.ask, ann.id)
    fake_clock.advance(seconds=1)
    last = await hub.world.do(user_pictures.ask, ann.id)
    assert await hub.world.do(user_pictures.keep, ann.id, "google", b"last", last)
    fake_clock.advance(seconds=1)
    # Neither what the other one brings nor that it finds none or fails changes anything.
    assert not await hub.world.do(user_pictures.keep, ann.id, "microsoft", b"first", first)
    await hub.world.do(user_pictures.gone, ann.id, "google", first)
    await hub.world.do(user_pictures.ask_again, ann.id, first)
    assert await hub.kept() == [b"last"] and (await hub.user()).picture_asked_at


async def test_only_a_click_on_our_page_starts_it(hub: Hub) -> None:
    """No address that a link could name, and no form of another site."""
    browser = await hub.sign_in()
    assert (await browser.http.get("/api/me/picture")).status_code in (404, 405)
    for way in ("microsoft", "google"):
        assert (await browser.http.get(f"/api/auth/{way}/picture")).status_code == 404
    del browser.http.headers["x-anser"]
    await browser.refused(403, "CSRF", "POST", "/me/picture", {"way": "microsoft"})


async def test_a_person_who_says_no(hub: Hub, caplog: pytest.LogCaptureFixture) -> None:
    hub.microsoft.answer = False
    browser = await hub.sign_in()
    assert await hub.ask(browser) == ended("refused")
    assert (await browser.get("/me"))["picture"] is None and not caplog.records
    # Still signed in, and the next sign-in is as good as any.
    await hub.sign_in(browser=browser)
    # They may have second thoughts.
    hub.microsoft.answer = True
    hub.has("microsoft", plain("red"))
    assert await hub.ask(browser) == ended("done")


async def test_the_consent_was_taken_back_at_microsoft(hub: Hub, fake_clock: FakeClock, caplog: pytest.LogCaptureFixture) -> None:
    browser = await hub.with_picture()
    hub.microsoft.agreed = None
    fake_clock.advance(days=8)
    await hub.sign_in(browser=browser)
    assert red(await shown(browser)) and hub.asked("microsoft") == 1 and not caplog.records


@BOTH
async def test_a_person_without_a_picture(hub: Hub, way: str, fake_clock: FakeClock) -> None:
    browser = await hub.sign_in(way)
    assert await hub.ask(browser, way) == ended("none", way) and (await browser.get("/me"))["picture_from"] is None
    # One that was taken away there goes here, too.
    hub.has(way, plain("red", (240, 240)))
    assert await hub.ask(browser, way) == ended("done", way)
    if way == "microsoft":
        hub.has(way, None)
    else:
        hub.google.photo_status = 404
    fake_clock.advance(days=8)
    await hub.sign_in(way, browser)
    assert await shown(browser) is None and await hub.kept() == [] and (await browser.get("/me"))["picture_from"] is None


async def test_google_does_not_say_it_each_time(hub: Hub, fake_clock: FakeClock) -> None:
    """Unsaid at a sign-in is not taken away there."""
    browser = await hub.with_picture("google")
    hub.has("google", None)
    fake_clock.advance(days=8)
    await hub.sign_in("google", browser)
    assert red(await shown(browser))
    # To the person who asks it is an answer.
    assert await hub.ask(browser, "google") == ended("none", "google") and await shown(browser) is None


# --- nothing of this keeps anybody out ---


@BOTH
@pytest.mark.parametrize("status", [401, 403, 429, 500, 503])
async def test_the_picture_is_refused(
    hub: Hub, way: str, status: int, fake_clock: FakeClock, caplog: pytest.LogCaptureFixture
) -> None:
    browser = await hub.with_picture(way)
    before = await shown(browser)
    there = hub.microsoft if way == "microsoft" else hub.google
    there.photo_status = status
    fake_clock.advance(days=8)
    await hub.sign_in(way, browser)
    # The one from before stays, the next sign-in tries again, and the log says what happened but not to whom.
    assert await shown(browser) == before and (await hub.user()).picture_asked_at is None
    assert f"HTTPStatusError {status}" in caplog.text
    assert not any(secret in caplog.text for secret in ("@", "graph-token", "googleusercontent"))
    assert await hub.ask(browser, way) == ended("failed", way)
    there.photo_status = 200
    await hub.sign_in(way, browser)
    assert (await hub.user()).picture_asked_at


@pytest.mark.parametrize("what", ["photo_seconds", "token_seconds"])
async def test_microsoft_takes_too_long(
    hub: Hub, what: str, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    browser = await hub.sign_in()
    monkeypatch.setattr("app.api.openid.PICTURE_SECONDS", 0.05)
    setattr(hub.microsoft, what, 5)
    assert await hub.ask(browser) == ended("failed") and "TimeoutError" in caplog.text


@BOTH
async def test_the_pictures_cannot_be_reached(
    hub: Hub, way: str, fake_clock: FakeClock, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    browser = await hub.with_picture(way)

    def offline(request: httpx2.Request) -> httpx2.Response:
        raise httpx2.ConnectError("no route for ann@example.com", request=request)

    online = hub.site.client

    def half() -> httpx2.AsyncClient:
        client = online()
        host = "graph.microsoft.com" if way == "microsoft" else "lh3.googleusercontent.com"
        for pattern in client._mounts:
            if host in pattern.pattern:
                client._mounts[pattern] = httpx2.MockTransport(offline)
        return client

    monkeypatch.setattr("app.api.openid.http_client", half)
    fake_clock.advance(days=8)
    await hub.sign_in(way, browser)
    assert red(await shown(browser)) and "ConnectError" in caplog.text and "@" not in caplog.text
    assert await hub.ask(browser, way) == ended("failed", way)


async def test_the_token_endpoint_fails_for_the_picture_only(
    hub: Hub, fake_clock: FakeClock, caplog: pytest.LogCaptureFixture
) -> None:
    browser = await hub.with_picture()
    fake_clock.advance(days=8)
    start = await browser.http.get("/api/auth/microsoft/start")
    async with hub.site.client() as client:
        there = await client.get(start.headers["location"])
        back = await browser.http.get(path_of(there.headers["location"]))
        there = await client.get(back.headers["location"])
    hub.microsoft.down = True
    assert await hub.follow(browser, path_of(there.headers["location"])) == "/"
    assert (await browser.get("/me"))["status"] == "active" and "did not come" in caplog.text and red(await shown(browser))


@BOTH
@pytest.mark.parametrize("raw", [b"<svg onload=alert(1)>", b"", b"\x89PNG broken"])
async def test_what_comes_is_no_picture(hub: Hub, way: str, raw: bytes) -> None:
    browser = await hub.sign_in(way)
    hub.has(way, raw)
    assert await hub.ask(browser, way) == ended("failed", way) and await hub.kept() == []


@BOTH
async def test_a_picture_that_is_too_large(hub: Hub, way: str) -> None:
    """A good one but for its size: a little smaller it is taken."""
    browser = await hub.sign_in(way)
    for side, word in ((400, "failed"), (300, "done")):
        raw = encoded(Image.frombytes("RGB", (side, side), Random(1).randbytes(side * side * 3)))
        assert (len(raw) > pictures.MAX_BYTES) == (word == "failed")
        hub.has(way, raw)
        assert await hub.ask(browser, way) == ended(word, way) and len(await hub.kept()) == (word == "done")


@pytest.mark.parametrize(
    "address",
    [
        "http://lh3.googleusercontent.com/a/x",
        "https://169.254.169.254/latest/meta-data",
        "https://127.0.0.1/a/x",
        "https://[::1]/a/x",
        "https://localhost/a/x",
        "https://db:5432/a/x",
        "https://lh3.googleusercontent.com:8443/a/x",
        "https://lh3.googleusercontent.com@evil.example/a/x",
        "https://someone@lh3.googleusercontent.com/a/x",
        "https://lh3.googleusercontent.com.evil.example/a/x",
        "https://evil.googleusercontent.com/a/x",
        "https://evil.example/https://lh3.googleusercontent.com/a/x",
        "https://evil.example\\@lh3.googleusercontent.com/a/x",
        "file:///etc/passwd",
        "//lh3.googleusercontent.com/a/x",
        "https://[lh3.googleusercontent.com/a/x",
        "a word",
    ],
)
async def test_google_names_an_address_that_is_not_its_own(
    hub: Hub, address: str, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Nobody is asked: the picture's address is input, though Google signed it."""
    browser = await hub.sign_in("google")
    hub.google.account["picture"] = address
    asked: list[str] = []

    async def see(request: httpx2.Request) -> None:
        asked.append(request.url.host)

    online = hub.site.client

    def watched() -> httpx2.AsyncClient:
        client = online()
        client.event_hooks = {"request": [see]}
        return client

    monkeypatch.setattr("app.api.openid.http_client", watched)
    assert await hub.ask(browser, "google") == ended("failed", "google")
    assert set(asked) <= {"oauth2.googleapis.com", "www.googleapis.com"} and address not in caplog.text


async def test_a_redirect_is_not_followed(hub: Hub, caplog: pytest.LogCaptureFixture) -> None:
    browser = await hub.sign_in("google")
    hub.has("google", plain("red"))
    hub.google.photo_status = 302
    assert await hub.ask(browser, "google") == ended("failed", "google")
    assert hub.google.photo_requests == [PHOTO] and await hub.kept() == [] and "googleusercontent" not in caplog.text


async def test_the_address_at_google_goes_nowhere(hub: Hub) -> None:
    browser = await hub.with_picture("google")
    async with hub.world.db.transaction() as session:
        rows = (await session.execute(text("SELECT u::text FROM users u UNION SELECT i::text FROM user_identities i"))).scalars()
        assert not any("googleusercontent" in row for row in rows)
    assert "googleusercontent" not in str(await browser.get("/me"))


# --- whose it is ---


async def test_somebody_else_came_back(hub: Hub) -> None:
    """Two people at one computer, or two accounts of one person: the picture of the other is not asked for."""
    browser = await hub.without()
    await hub.sign_in("google", browser)
    hub.has("microsoft", plain("red"))
    hub.has("google", plain("red"))
    hub.microsoft.account |= {"oid": "ffffffff-0000-0000-0000-000000000000"}
    hub.google.account |= {"sub": "7"}
    for way in ("microsoft", "google"):
        assert await hub.ask(browser, way) == ended("other", way) and hub.asked(way) == 0
    assert await shown(browser) is None


async def test_an_id_token_of_another_tenant_or_another_visit(hub: Hub) -> None:
    browser = await hub.without()
    for claims, word in (({"tid": OTHER_TENANT}, "other"), ({"nonce": "of-another-visit"}, "failed"), ({"oid": None}, "failed")):
        hub.microsoft.claims = claims
        assert await hub.ask(browser) == ended(word)
    assert hub.asked("microsoft") == 0


async def test_an_account_outside_the_workspace_is_another_one(
    hub: Hub, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    browser = await hub.sign_in("google")
    monkeypatch.setattr(settings, "auth_google_workspace", "example.org")
    assert await hub.ask(browser, "google") == ended("other", "google")


async def visit(hub: Hub, browser: Browser) -> str:
    """The address at which Microsoft sends the browser back from the visit for the picture."""
    to = await hub.leaving(browser)
    async with hub.site.client() as client:
        return path_of((await client.get(to)).headers["location"])


async def test_a_visit_works_once_and_in_its_own_browser(hub: Hub, fake_clock: FakeClock) -> None:
    browser = await hub.without()
    hub.has("microsoft", plain("red", (240, 240)))
    held = await visit(hub, browser)
    # Without the cookie, and with a session of somebody else.
    assert await hub.follow(await hub.site.open(), held) == ended("failed")
    mine = browser.token
    assert mine
    browser.set_cookie(browser.cookie, await hub.session_of(await hub.world.user("bob")))
    assert await hub.follow(browser, held) == ended("failed")
    browser.set_cookie(browser.cookie, mine)
    # Used up by that, and too late.
    assert await hub.follow(browser, held) == ended("failed")
    late = await visit(hub, browser)
    fake_clock.advance(minutes=11)
    assert await hub.follow(browser, late) == ended("failed")
    assert hub.asked("microsoft") == 0 and await shown(browser) is None
    # At the other one's door.
    held = await visit(hub, browser)
    assert await hub.follow(browser, held.replace("/microsoft/", "/google/")) == ended("failed", "google")
    # A visit that nobody saw ends on a page of the hub, and never on that of the sign-in.
    assert await hub.follow(await hub.site.open(), held.replace("picture-asked.", "picture-quiet.")) == "/"


async def test_a_sign_in_in_another_tab_does_not_end_the_quiet_visit(hub: Hub, fake_clock: FakeClock) -> None:
    browser = await hub.with_picture()

    async def quiet() -> str:
        """The address at which the browser comes back from it."""
        fake_clock.advance(days=8)
        start = await browser.http.get("/api/auth/microsoft/start", params={"next": "/g/g-mine"})
        async with hub.site.client() as client:
            back = await client.get(start.headers["location"])
            leaves = await browser.http.get(path_of(back.headers["location"]))
            # A browser forgets a cookie by its own clock: this one has to outlive the visit's ten minutes.
            (held,) = [one for one in leaves.headers.get_list("set-cookie") if one.startswith("anser_picture_")]
            assert int(held.partition("Max-Age=")[2].split(";")[0]) > 3600
            return path_of((await client.get(leaves.headers["location"])).headers["location"])

    held = await quiet()
    assert "picture-quiet." in held
    await browser.http.get("/api/auth/google/start", params={"next": "/todo"})
    before = hub.asked("microsoft")
    assert await hub.follow(browser, held) == "/g/g-mine" and hub.asked("microsoft") == before + 1
    # Nor does the page that was asked for get lost where the answer comes too late.
    held = await quiet()
    fake_clock.advance(minutes=11)
    assert await hub.follow(browser, held) == "/g/g-mine" and hub.asked("microsoft") == before + 1


async def test_two_visits_in_one_browser_end_where_each_was_going(hub: Hub) -> None:
    """Two tabs: two sign-ins, or the button while Microsoft's page is open in the other one."""
    browser = await hub.site.open()
    hub.microsoft.agreed = True
    hub.has("microsoft", plain("red"))

    async def back(next: str) -> str:
        start = await browser.http.get("/api/auth/microsoft/start", params={"next": next})
        place = await hub.follow(browser, start.headers["location"], QUIET)
        async with hub.site.client() as client:
            return path_of((await client.get(place)).headers["location"])

    first, second = await back("/g/g-one"), await back("/g/g-two")
    assert await hub.follow(browser, first) == "/g/g-one" and await hub.follow(browser, second) == "/g/g-two"
    assert red(await shown(browser)) and not [name for name in browser.http.cookies if name.startswith("anser_picture")]


async def test_the_button_while_microsofts_page_is_open(hub: Hub) -> None:
    hub.has("microsoft", plain("red"))
    browser, page = await hub.halfway(OFFERED)
    assert await hub.ask(browser) == ended("done")
    assert await hub.follow(browser, page) == "/todo" and red(await shown(browser))


async def test_visits_that_never_come_back_leave_few_cookies(hub: Hub) -> None:
    """Else the browser's requests would grow until the web server refuses them all."""
    browser = await hub.without()
    for _ in range(7):
        await hub.leaving(browser)
    last = await hub.leaving(browser)
    assert len([name for name in browser.http.cookies if name.startswith("anser_picture")]) == 4
    assert await hub.follow(browser, last) == ended("none")


async def test_a_visit_is_no_sign_in(hub: Hub) -> None:
    """Whoever is signed out meanwhile stays so."""
    browser = await hub.sign_in()
    held = await visit(hub, browser)
    await browser.post("/auth/logout")
    assert await hub.follow(browser, held) == ended("failed") and browser.token is None
    await browser.refused(401, "AUTH_REQUIRED", "POST", "/me/picture", {"way": "microsoft"})


# --- the end of an account ---


async def test_a_picture_goes_with_the_account(hub: Hub) -> None:
    await hub.with_picture()
    boss = await hub.world.user("boss", admin=True)
    reader = await hub.site.open(await hub.session_of(boss))
    ann = await hub.user()
    await hub.world.do(users.decide, boss.id, ann.id, "disable")
    assert await hub.kept() == [] and (await hub.user()).picture is None
    [there] = [one for one in (await reader.get("/admin/users"))["items"] if one["email"] == "ann@example.com"]
    assert there["picture"] is None
    # One that arrives after that is not kept.
    asked = await hub.world.do(user_pictures.ask, ann.id)
    assert not await hub.world.do(user_pictures.keep, ann.id, "microsoft", b"late", asked)
    # And with the row itself.
    async with hub.world.db.transaction() as session:
        await session.merge(UserPicture(user_id=(await hub.world.user("bob")).id, image=b"x"))
        await session.flush()
        await session.execute(text("DELETE FROM users WHERE email = 'bob@example.com'"))
    assert await hub.kept() == []


# --- where it is not offered ---


async def test_off_is_the_default(hub: Hub, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    assert Settings.model_fields["profile_pictures"].default is False
    browser = await hub.with_picture()
    # A start of the hub leaves it alone.
    await hub.world.do(user_pictures.tidy)
    assert await shown(browser)
    monkeypatch.setattr(settings, "profile_pictures", False)
    assert (await browser.get("/me"))["picture_ways"] == []
    await browser.refused(422, "INVALID_INPUT", "POST", "/me/picture", {"way": "microsoft"})
    # Switched off, it leaves none behind, nor half of one.
    await hub.world.do(user_pictures.tidy)
    assert await shown(browser) is None and await hub.kept() == []
    async with hub.world.db.transaction() as session:
        await session.execute(text("UPDATE users SET picture = 'left'"))
    await hub.world.do(user_pictures.tidy)
    assert await shown(browser) is None


async def test_who_never_came_that_way_is_not_sent_there(hub: Hub) -> None:
    browser = await hub.sign_in("google")
    assert (await browser.get("/me"))["picture_ways"] == ["google"]
    for way in ("microsoft", "elsewhere"):
        error = await browser.refused(422, "INVALID_INPUT", "POST", "/me/picture", {"way": way})
        assert error["field"] == "way"


async def test_an_account_that_waits_is_offered_nothing(hub: Hub) -> None:
    hub.microsoft.account = fake_microsoft.person("new@example.com", "New One")
    browser = await hub.site.open()
    start = await browser.http.get("/api/auth/microsoft/start")
    assert await hub.follow(browser, start.headers["location"]) == "/" and len(hub.way) == 2
    me = await browser.get("/me")
    assert (me["status"], me["picture_ways"]) == ("pending", [])
    await browser.refused(403, "ACCOUNT_PENDING", "POST", "/me/picture", {"way": "microsoft"})
    await browser.refused(403, "ACCOUNT_PENDING", "DELETE", "/me/picture")


async def test_too_many_clicks_keep_nobody_else_out(hub: Hub) -> None:
    browser = await hub.sign_in()
    for _ in range(20):
        await hub.leaving(browser)
    error = await browser.refused(429, "RATE_LIMITED", "POST", "/me/picture", {"way": "microsoft"})
    assert error["retry_after"] > 0
    for _ in range(41):
        assert (await browser.http.get("/api/auth/microsoft/start")).headers["location"].startswith("https://")


def test_the_secrets_of_a_visit_are_in_no_text() -> None:
    assert "graph-token" not in repr(Visitor("t", "o", "graph-token"))
