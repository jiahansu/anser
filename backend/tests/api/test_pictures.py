"""Section 2 and 8: a group's own picture, from the upload to the address where everybody gets it."""

import asyncio
import hashlib
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import pictures
from app.models import Group, GroupPicture
from app.services import members
from app.settings import Settings
from tests.api.conftest import OpenBrowser
from tests.api.support import Browser
from tests.pictures import opened, plain, png_that_says
from tests.support import FakeClock, World


async def kept(world: World) -> int:
    async def count(session: AsyncSession) -> int:
        return await session.scalar(select(func.count()).select_from(GroupPicture)) or 0

    return await world.do(count)


async def look(browser: Browser, gid: str) -> tuple[str | None, str | None, str]:
    """As the group itself, all groups and the chat list show it: one answer."""
    seen = [
        await browser.get(f"/groups/{gid}"),
        *[g for g in (await browser.get("/groups"))["items"] if g["id"] == gid],
        *[g for g in (await browser.get("/chats"))["groups"] if g["id"] == gid],
    ]
    looks = {(g["picture"], g["icon"], g["color"]) for g in seen}
    assert len(looks) == 1, looks
    return looks.pop()


async def for_all(browser: Browser, name: str = "Made", **look: str) -> str:
    """A public group, where everybody may change how it looks. Of a private one only its owner: tests/access/."""
    gid: str = (await browser.post("/groups", {"name": name, **look}))["id"]
    await browser.patch(f"/groups/{gid}", {"public": True})
    return gid


async def shown(browser: Browser, address: str) -> bytes:
    answer = await browser.call("GET", address.removeprefix("/api"))
    assert answer.status_code == 200, answer.text
    return answer.content


async def test_a_picture_from_upload_to_every_page(browser: OpenBrowser, world: World) -> None:
    ann, bob = await browser(await world.user("ann")), await browser(await world.user("bob"))
    gid = await for_all(ann, icon="rocket", color="navy")
    assert await look(ann, gid) == (None, "rocket", "navy")

    # Anybody may. The icon goes: behind the picture stand the letters.
    await bob.put(f"/groups/{gid}/picture", plain("red"))
    address, icon, color = await look(ann, gid)
    assert (icon, color) == (None, "navy") and address
    image = await shown(ann, address)
    assert (opened(image).format, opened(image).size) == ("WEBP", (256, 256))
    # The name is made from the bytes that are kept.
    assert address == f"/api/groups/{gid}/pictures/{hashlib.sha256(image).hexdigest()[:32]}"

    # Fixed type, never a page of this site, and kept by this browser alone, which asks each time whether it still may.
    headers = (await ann.call("GET", address.removeprefix("/api"))).headers
    assert headers["content-type"] == "image/webp" and headers["x-content-type-options"] == "nosniff"
    assert headers["content-security-policy"] == "default-src 'none'; sandbox"
    assert headers["cache-control"] == "private, no-cache"
    again = await ann.http.get(address, headers={"If-None-Match": headers["etag"]})
    assert (again.status_code, again.content, again.headers["cache-control"]) == (304, b"", "private, no-cache")
    assert (await ann.http.get(address, headers={"If-None-Match": '"another"'})).content == image

    # The same one again changes nothing; another one has another address, and the old one is gone at once.
    await ann.put(f"/groups/{gid}/picture", plain("red"))
    assert (await look(ann, gid))[0] == address
    await ann.put(f"/groups/{gid}/picture", plain("blue", kind="JPEG"))
    other = (await look(bob, gid))[0]
    assert other and other != address and await shown(bob, other) != image
    await bob.refused(404, "NOT_FOUND", "GET", address.removeprefix("/api"))
    assert await kept(world) == 1

    # The colour lies behind it: the picture stays.
    await bob.patch(f"/groups/{gid}", {"color": "white", "name": "Renamed"})
    assert await look(ann, gid) == (other, None, "white")

    rows = (await ann.get("/ops", action="group_picture_set"))["items"]
    assert [(r["actor"]["name"], r["group"]["id"], r["detail"]) for r in rows] == [("Ann", gid, {}), ("Bob", gid, {})]


@pytest.mark.parametrize(("body", "icon"), [({"icon": None}, None), ({"icon": "moon", "color": "navy"}, "moon")])
async def test_back_to_the_letters_or_an_icon(
    browser: OpenBrowser, world: World, body: dict[str, object], icon: str | None
) -> None:
    ann, bob = await browser(await world.user("ann")), await browser(await world.user("bob"))
    gid = await for_all(ann)
    await ann.put(f"/groups/{gid}/picture", plain())
    address = (await look(ann, gid))[0]
    assert address
    # Whoever thinks that it should not be there: not only who set it.
    await bob.patch(f"/groups/{gid}", body)
    assert (await look(ann, gid))[:2] == (None, icon)
    await ann.refused(404, "NOT_FOUND", "GET", address.removeprefix("/api"))
    assert await kept(world) == 0
    (row,) = (await ann.get("/ops", action="group_icon_changed"))["items"]
    assert row["actor"]["name"] == "Bob"
    # Once more: nothing left to change.
    await bob.patch(f"/groups/{gid}", body)
    assert len((await ann.get("/ops", action="group_icon_changed"))["items"]) == 1


async def test_deleting_the_group_takes_it_along(browser: OpenBrowser, world: World) -> None:
    ann = await browser(await world.user("ann"))
    gid = (await ann.post("/groups", {"name": "Made"}))["id"]
    await ann.put(f"/groups/{gid}/picture", plain())
    address = (await look(ann, gid))[0]
    assert address and await kept(world) == 1
    await ann.delete(f"/groups/{gid}")
    assert await kept(world) == 0
    # The record can still be read, with the letters.
    assert (await ann.get(f"/groups/{gid}"))["picture"] is None
    await ann.refused(404, "NOT_FOUND", "GET", address.removeprefix("/api"))
    await ann.refused(404, "GROUP_NOT_FOUND", "PUT", f"/groups/{gid}/picture", plain())


async def test_a_paused_group_and_one_with_agents(browser: OpenBrowser, world: World) -> None:
    """Agents are told nothing and see nothing of it: tests/mcp/test_identity.py has their side."""
    user = await world.user("ann")
    ann = await browser(user)
    gid = (await ann.post("/groups", {"name": "Made"}))["id"]
    agent = await world.agent(user, await world.named(gid))
    await ann.patch(f"/groups/{gid}", {"paused": True})
    await ann.put(f"/groups/{gid}/picture", plain())
    assert [m["event"]["type"] for m in (await ann.get(f"/groups/{gid}/messages"))["items"]] == ["paused", "joined"]
    await world.do(members.leave, agent.id, gid)


async def test_only_for_users_who_are_signed_in_and_active(browser: OpenBrowser, world: World) -> None:
    boss_user = await world.user("boss", admin=True)
    ann_user = await world.user("ann")
    boss, ann, nobody = await browser(boss_user), await browser(ann_user), await browser(None)
    gid = await for_all(boss)
    await boss.put(f"/groups/{gid}/picture", plain())
    address = str((await look(ann, gid))[0]).removeprefix("/api")
    await nobody.refused(401, "AUTH_REQUIRED", "GET", address)
    await nobody.refused(401, "AUTH_REQUIRED", "PUT", f"/groups/{gid}/picture", plain())
    await boss.post(f"/admin/users/{ann_user.id}/disable")
    for method, path, body in (("GET", address, None), ("PUT", f"/groups/{gid}/picture", plain("blue"))):
        refusal = await ann.call(method, path, body)
        assert refusal.status_code in (401, 403) and refusal.json()["error"]["code"] in ("AUTH_REQUIRED", "ACCOUNT_DISABLED")
    # As for every write: only from a page of this site.
    answer = await boss.http.put(f"/api/groups/{gid}/picture", content=plain("blue"), headers={"X-Anser": ""})
    assert (answer.status_code, answer.json()["error"]["code"]) == (403, "CSRF")


async def test_what_is_not_there(browser: OpenBrowser, world: World) -> None:
    ann = await browser(await world.user("ann"))
    gid = (await ann.post("/groups", {"name": "Made"}))["id"]
    for name in ("0" * 32, "x", "%00", "..%2f..%2fme", "Ä"):
        await ann.refused(404, "NOT_FOUND", "GET", f"/groups/{gid}/pictures/{name}")
    await ann.refused(404, "GROUP_NOT_FOUND", "GET", f"/groups/whatever/pictures/{'0' * 32}")
    await ann.refused(404, "GROUP_NOT_FOUND", "PUT", "/groups/g-222222222222/picture", plain())
    await ann.refused(404, "GROUP_NOT_FOUND", "PUT", "/groups/whatever/picture", plain())


async def test_what_is_no_picture_changes_nothing(browser: OpenBrowser, world: World) -> None:
    ann = await browser(await world.user("ann"))
    gid = (await ann.post("/groups", {"name": "Made", "icon": "moon"}))["id"]
    svg = b'<svg xmlns="http://www.w3.org/2000/svg"/>'
    for wrong in (b"", b"hello", svg, png_that_says(50_000, 50_000), plain(size=(2000, 2000))):
        error = await ann.refused(422, "INVALID_PICTURE", "PUT", f"/groups/{gid}/picture", wrong)
        assert error.keys() == {"code", "message"}
    # What the request calls it is not asked: the bytes tell.
    lie = await ann.http.put(f"/api/groups/{gid}/picture", content=svg, headers={"Content-Type": "image/png"})
    assert lie.status_code == 422
    honest = await ann.http.put(f"/api/groups/{gid}/picture", content=plain(), headers={"Content-Type": "text/html"})
    assert honest.status_code == 204
    # One row, for the one that was taken.
    assert len((await ann.get("/ops", action="group_picture_set"))["items"]) == 1


async def test_more_bytes_than_a_picture_may_have(browser: OpenBrowser, world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    ann = await browser(await world.user("ann"))
    gid = (await ann.post("/groups", {"name": "Made"}))["id"]

    async def never(_: bytes) -> bytes:
        raise AssertionError("decoded")

    monkeypatch.setattr(pictures, "redraw", never)
    error = await ann.refused(413, "PICTURE_TOO_LARGE", "PUT", f"/groups/{gid}/picture", b"x" * (pictures.MAX_BYTES + 1))
    assert "at most 320 KB" in error["message"]

    # Without a length it is stopped on the way.
    taken = 0

    async def endless() -> AsyncIterator[bytes]:
        nonlocal taken
        while taken < 50:
            taken += 1
            yield b"x" * 65536

    answer = await ann.http.put(f"/api/groups/{gid}/picture", content=endless())
    assert (answer.status_code, answer.json()["error"]["code"]) == (413, "PICTURE_TOO_LARGE")
    assert await kept(world) == 0


async def test_so_many_an_hour(
    browser: OpenBrowser, world: World, settings: Settings, fake_clock: FakeClock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The refused ones count, too: it is decoding that costs. Per user, over all groups."""
    monkeypatch.setattr(settings, "pictures_per_hour", 3)
    ann, bob = await browser(await world.user("ann")), await browser(await world.user("bob"))
    one, two = [await for_all(ann, name) for name in ("One", "Two")]
    await ann.put(f"/groups/{one}/picture", plain())
    await ann.refused(422, "INVALID_PICTURE", "PUT", f"/groups/{one}/picture", b"no picture")
    await ann.put(f"/groups/{two}/picture", plain())
    error = await ann.refused(429, "RATE_LIMITED", "PUT", f"/groups/{two}/picture", plain("blue"))
    assert 3500 < error["retry_after"] <= 3601
    # Taking one away is always possible.
    await ann.patch(f"/groups/{two}", {"icon": None})
    await bob.put(f"/groups/{two}/picture", plain("blue"))
    fake_clock.advance(minutes=61)
    await ann.put(f"/groups/{two}/picture", plain())


async def test_one_user_s_slow_pictures_hold_up_no_colleague(
    browser: OpenBrowser, world: World, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One of ann's is drawn at a time, however many she sends: the other place is bob's."""
    code = f"""import pathlib, os, sys, time
here, raw = pathlib.Path({str(tmp_path)!r}), sys.stdin.buffer.read()
if raw == b'slow':
    (here / f'run-{{os.getpid()}}').touch()
    while not (here / 'go').exists(): time.sleep(0.02)
sys.stdout.buffer.write(raw)"""
    worker = tmp_path / "worker.py"
    worker.write_text(code)
    monkeypatch.setattr(pictures, "_WORKER", worker)
    ann, bob = await browser(await world.user("ann")), await browser(await world.user("bob"))
    gid = await for_all(ann)
    slow = [asyncio.create_task(ann.call("PUT", f"/groups/{gid}/picture", b"slow")) for _ in range(5)]

    def begun() -> int:
        return len(list(tmp_path.glob("run-*")))

    async with asyncio.timeout(8):
        while not begun():  # noqa: ASYNC110
            await asyncio.sleep(0.02)
        assert (await bob.call("PUT", f"/groups/{gid}/picture", b"quick")).status_code == 204
    assert begun() == 1 and not any(sent.done() for sent in slow)
    (tmp_path / "go").touch()
    assert {answer.status_code for answer in await asyncio.gather(*slow)} == {204}


async def _held(monkeypatch: pytest.MonkeyPatch) -> tuple[asyncio.Event, asyncio.Event]:
    """Drawing stands still: `begun` says that it is reached, `go` lets it end."""
    begun, go = asyncio.Event(), asyncio.Event()
    drawn = await pictures.redraw(plain())

    async def slow(_: bytes) -> bytes:
        begun.set()
        await go.wait()
        return drawn

    monkeypatch.setattr(pictures, "redraw", slow)
    return begun, go


async def test_no_connection_is_held_while_it_is_drawn(
    browser: OpenBrowser, world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    """And a group that was deleted meanwhile does not get it."""
    ann = await browser(await world.user("ann"))
    gid = (await ann.post("/groups", {"name": "Made"}))["id"]
    begun, go = await _held(monkeypatch)
    sending = asyncio.create_task(ann.call("PUT", f"/groups/{gid}/picture", plain()))
    await begun.wait()
    pool = world.db.engine.pool
    assert pool.checkedout() == 0  # type: ignore[attr-defined]
    await ann.delete(f"/groups/{gid}")
    go.set()
    assert (await sending).status_code == 404
    assert await kept(world) == 0

    async def name_of(session: AsyncSession) -> str | None:
        return await session.scalar(select(Group.picture).where(Group.public_id == gid))

    assert await world.do(name_of) is None


async def test_an_account_that_is_disabled_while_it_is_drawn(
    browser: OpenBrowser, world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    ann_user = await world.user("ann")
    boss, ann = await browser(await world.user("boss", admin=True)), await browser(ann_user)
    gid = await for_all(boss, icon="moon")
    begun, go = await _held(monkeypatch)
    sending = asyncio.create_task(ann.call("PUT", f"/groups/{gid}/picture", plain()))
    await begun.wait()
    await boss.post(f"/admin/users/{ann_user.id}/disable")
    go.set()
    refusal = await sending
    assert (refusal.status_code, refusal.json()["error"]["code"]) == (403, "ACCOUNT_DISABLED")
    assert (await look(boss, gid))[:2] == (None, "moon") and await kept(world) == 0


async def test_many_at_once_leave_one_look(browser: OpenBrowser, world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    """Uploads and choices of an icon by several people, over and over: a picture with its bytes, or none and no bytes."""
    people = [await browser(await world.user(name)) for name in ("ann", "bob", "cid", "dan")]
    gid = await for_all(people[0])
    drawings = {bytes([n]): await pictures.redraw(plain(color)) for n, color in enumerate(("red", "blue", "green", "black"))}

    async def at_once(raw: bytes) -> bytes:
        return drawings[raw]

    monkeypatch.setattr(pictures, "redraw", at_once)

    async def stored(session: AsyncSession) -> tuple[str | None, str | None, list[bytes]]:
        group = (await session.execute(select(Group.picture, Group.icon).where(Group.public_id == gid))).one()
        return group.picture, group.icon, list(await session.scalars(select(GroupPicture.image)))

    for _ in range(4):
        puts = [people[n % 4].call("PUT", f"/groups/{gid}/picture", raw) for n, raw in enumerate(drawings)]
        patches = [people[n].call("PATCH", f"/groups/{gid}", {"icon": icon}) for n, icon in enumerate(("moon", None, "book"))]
        # In another order each time the database serves them.
        answers = await asyncio.gather(*puts, *patches, *(p.call("PUT", f"/groups/{gid}/picture", b"\0") for p in people))
        assert {answer.status_code for answer in answers} == {204}
        name, icon, images = await world.do(stored)
        assert [hashlib.sha256(image).hexdigest()[:32] for image in images] == ([name] if name else [])
        assert not (name and icon)
