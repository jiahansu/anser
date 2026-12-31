"""The event stream: hints, heartbeats, and when it ends."""

import asyncio
import json
from collections.abc import Awaitable, Callable
from contextlib import AsyncExitStack

import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import stream as module
from app.models import User, UserStatus
from app.services import groups, user_pictures, users, web_sessions
from app.settings import Settings
from tests.api.support import Browser, Stream, check_refusal
from tests.pictures import plain
from tests.support import FakeClock, World

type Open = Callable[..., Awaitable[Browser]]


async def opened(stream: Stream) -> None:
    assert await stream.chunk() == ": open\n\n"
    assert stream.status == 200
    # Subscribed, and the first check of the session is over.
    await asyncio.sleep(0.05)


def streams_of(app: FastAPI) -> int:
    return len(app.state.runtime.hub._streams)


async def test_hints(live_app: FastAPI, sessions: Open, world: World) -> None:
    ann_user = await world.user()
    ann = await sessions(live_app, ann_user)
    group = await world.group(ann_user)
    async with ann.events() as stream:
        await opened(stream)
        assert stream.headers["content-type"].startswith("text/event-stream")
        assert (stream.headers["cache-control"], stream.headers["x-accel-buffering"]) == ("no-store", "no")
        sent = await ann.post(f"/groups/{group.public_id}/messages", {"text": "not in the hint"})
        assert await stream.hint() == ("message", {"id": sent["id"], "group_id": group.public_id})
        await ann.post(f"/groups/{group.public_id}/read", {"message_id": sent["id"]})
        assert await stream.hint() == ("chats", {})
        assert await stream.quiet()
        assert streams_of(live_app) == 1
    # The browser left.
    assert streams_of(live_app) == 0


async def test_a_picture_of_a_group_is_told_at_once(live_app: FastAPI, sessions: Open, world: World) -> None:
    """Whoever has the page open sees it change, and hears nothing when the same one is sent again."""
    ann, bob = [await sessions(live_app, await world.user(name)) for name in ("ann", "bob")]
    gid = (await ann.post("/groups", {"name": "Made"}))["id"]
    async with bob.events() as stream:
        await opened(stream)
        # Not of a group that he does not see.
        await ann.put(f"/groups/{gid}/picture", plain("blue"))
        assert await stream.quiet()
        await ann.patch(f"/groups/{gid}", {"public": True})
        came = [await stream.hint() for _ in range(4)]
        assert {kind for kind, _ in filter(None, came)} == {"message", "group", "chats", "todo"}
        assert ("group", {"group_id": gid}) in came and await stream.quiet()
        await ann.put(f"/groups/{gid}/picture", plain())
        assert [await stream.hint(), await stream.hint()] == [("group", {"group_id": gid}), ("chats", {})]
        await ann.put(f"/groups/{gid}/picture", plain())
        assert await stream.quiet()


async def test_a_picture_of_a_person_is_told_to_every_open_page(live_app: FastAPI, sessions: Open, world: World) -> None:
    """And never whose it was."""
    ann = await world.user()
    bob = await sessions(live_app, await world.user("bob"))

    async def comes(image: bytes) -> str | None:
        asked = await world.do(user_pictures.ask, ann.id)
        assert await world.do(user_pictures.keep, ann.id, "microsoft", image, asked)
        return (await world.reload(ann)).picture

    async with bob.events() as stream:
        await opened(stream)
        first = await comes(b"one")
        assert await stream.hint() == ("face", {})
        assert await comes(b"one") == first and await stream.quiet()
        second = await comes(b"two")
        assert await stream.hint() == ("face", {"id": first})
        await world.do(user_pictures.hide, ann.id)
        assert await stream.hint() == ("face", {"id": second})
        await world.do(user_pictures.hide, ann.id)
        assert await stream.quiet()


async def test_a_browser_that_leaves_in_the_middle_of_an_event(live_app: FastAPI, sessions: Open, world: World) -> None:
    user = await world.user()
    ann = await sessions(live_app, user)
    async with ann.events() as stream:
        await opened(stream)
        stream.stuck = True
        await world.group(user)
        await asyncio.sleep(0.2)
        assert streams_of(live_app) == 1
        stream.leave.set()
        await stream.task
        # At once, not after a garbage collection.
        assert streams_of(live_app) == 0


async def test_private_hints_reach_one_user(live_app: FastAPI, sessions: Open, world: World) -> None:
    ann_user, bob_user = await world.user("ann"), await world.user("bob")
    ann, bob = await sessions(live_app, ann_user), await sessions(live_app, bob_user)
    agent = await world.agent(ann_user, await world.group(ann_user))
    async with ann.events() as hers, bob.events() as his:
        await opened(hers)
        await opened(his)
        sent = await ann.post(f"/agents/{agent.public_id}/direct", {"text": "x"})
        assert await hers.hint() == ("message", {"id": sent["id"], "agent_id": agent.public_id})
        assert await his.quiet()


async def test_heartbeat(live_app: FastAPI, sessions: Open, world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    assert module.HEARTBEAT <= 15 and module.RECHECK <= 60
    monkeypatch.setattr(module, "HEARTBEAT", 0.05)
    async with (await sessions(live_app, await world.user())).events() as stream:
        await opened(stream)
        assert [await stream.chunk() for _ in range(3)] == [": keep-alive\n\n"] * 3


async def test_a_user_who_waits_learns_of_the_approval(live_app: FastAPI, sessions: Open, world: World) -> None:
    boss = await world.user("boss", admin=True)
    pat = await world.user("pat", status=UserStatus.PENDING)
    browser = await sessions(live_app, pat)
    group = await world.group(boss)
    async with browser.events() as stream:
        await opened(stream)
        # Not for people outside.
        await world.do(groups.rename, boss.id, group.public_id, "Beta")
        assert await stream.quiet()
        await world.do(users.decide, boss.id, pat.id, "approve")
        assert await stream.hint() == ("me", {})
        # The next stream has the new rights.
        assert await stream.hint() is None
    async with browser.events() as stream:
        await opened(stream)
        await world.do(groups.rename, boss.id, group.public_id, "Gamma")
        assert (await stream.hint() or ("",))[0] in ("message", "group", "chats")


async def test_it_ends_with_the_session(live_app: FastAPI, sessions: Open, world: World) -> None:
    ann = await sessions(live_app, await world.user())
    token = ann.token
    async with ann.events() as stream:
        await opened(stream)
        await ann.post("/auth/logout")
        assert await stream.hint() == ("me", {}) and await stream.hint() is None
    ann.set_cookie("anser_session", token or "")
    async with ann.events() as stream:
        assert "AUTH_REQUIRED" in (await stream.chunk() or "") and stream.status == 401


async def test_the_session_is_checked_again_while_it_is_open(
    live_app: FastAPI, sessions: Open, world: World, monkeypatch: pytest.MonkeyPatch, fake_clock: FakeClock
) -> None:
    """Running out makes no event."""
    monkeypatch.setattr(module, "HEARTBEAT", 0.05)
    monkeypatch.setattr(module, "RECHECK", 0.1)
    async with (await sessions(live_app, await world.user())).events() as stream:
        await opened(stream)
        for _ in range(4):
            assert await stream.chunk() == ": keep-alive\n\n"
        fake_clock.advance(hours=25)
        assert await stream.hint(2) is None
    assert streams_of(live_app) == 0


@pytest.mark.parametrize("change", ["signed out", "disabled"])
async def test_a_change_just_before_the_subscription(
    live_app: FastAPI, sessions: Open, world: World, monkeypatch: pytest.MonkeyPatch, change: str
) -> None:
    """Between the check of the cookie and the subscription nobody would hear of it."""
    ann = await sessions(live_app, await world.user())
    find, calls = web_sessions.find_user, 0

    async def find_user(session: AsyncSession, token: str) -> User | None:
        nonlocal calls
        calls += 1
        user = await find(session, token)
        if user and calls > 1:
            if change == "signed out":
                return None
            session.expunge(user)
            user.status = UserStatus.DISABLED
        return user

    monkeypatch.setattr(web_sessions, "find_user", find_user)
    async with ann.events() as stream:
        assert await stream.chunk() == ": open\n\n"
        assert await stream.chunk(1) is None


async def test_it_ends_when_the_hub_stops(live_app: FastAPI, sessions: Open, world: World) -> None:
    ann = await sessions(live_app, await world.user())
    async with ann.events() as stream:
        await opened(stream)
        live_app.state.runtime.hub.begin_shutdown()
        assert await stream.hint(1) is None
    async with ann.events() as stream:
        assert await stream.chunk() == ": open\n\n" and await stream.hint(1) is None


async def test_streams_per_user_are_limited(live_app: FastAPI, sessions: Open, world: World, settings: Settings) -> None:
    """Every stream is a connection that stays open; the page says that too many tabs are open and keeps trying."""
    ann, bob = await sessions(live_app, await world.user("ann")), await sessions(live_app, await world.user("bob"))
    assert settings.streams_per_user == 5
    async with AsyncExitStack() as stack:
        opened_ones = [await stack.enter_async_context(ann.events()) for _ in range(5)]
        for stream in opened_ones:
            await opened(stream)
        async with ann.events() as sixth:
            body = json.loads(await sixth.chunk() or "")
            # An answer, not a stream that ends at once: the page tells the two apart by the status.
            assert (sixth.status, body["error"]["code"]) == (429, "TOO_MANY_STREAMS") and await sixth.chunk() is None
            assert sixth.headers["content-type"] == "application/json" and body["error"]["limit"] == 5
            check_refusal(body["error"])
        assert streams_of(live_app) == 5
        # Somebody else is not held up, and a tab that closes makes room.
        async with bob.events() as other:
            await opened(other)
        opened_ones[0].leave.set()
        await opened_ones[0].task
        async with ann.events() as again:
            await opened(again)
    assert streams_of(live_app) == 0


async def test_an_account_that_waits_gets_one_stream(live_app: FastAPI, sessions: Open, world: World) -> None:
    pat = await sessions(live_app, await world.user("pat", status=UserStatus.PENDING))
    async with pat.events() as first:
        await opened(first)
        async with pat.events() as second:
            assert "TOO_MANY_STREAMS" in (await second.chunk() or "") and second.status == 429
    async with pat.events() as later:
        await opened(later)


async def test_no_connection_is_held(live_app: FastAPI, sessions: Open, world: World) -> None:
    ann = await sessions(live_app, await world.user())
    async with ann.events() as one, ann.events() as two:
        await opened(one)
        await opened(two)
        assert world.db.engine.pool.checkedout() == 0  # type: ignore[attr-defined]


async def test_an_agent_that_is_public_by_the_connect_code(live_app: FastAPI, sessions: Open, world: World) -> None:
    """Everybody who has the page open can write to it from now on, also who sees none of its groups."""
    ann, bob = await world.user(), await world.user("bob")
    mine = await world.group(ann, private=True)
    agent = await world.request(ann, mine, "helper", code=await world.connect_code(ann, public=True))
    async with (await sessions(live_app, bob)).events() as stream:
        await opened(stream)
        await world.approve(ann.id, await world.join_id(agent))
        assert await stream.hint() == ("agent", {"agent_id": agent.caller.public_id})
        assert await stream.quiet()
