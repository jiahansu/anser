"""What reaches the open page of somebody outside while a private group lives: its event stream."""

from contextlib import AsyncExitStack

from fastapi import FastAPI

from app.events import HintType
from tests.access.scene import Scene
from tests.api.support import Browser, Stream
from tests.api.test_events import Open, opened

# Who gets it, of something in a private group. A new type stops the test below until it stands here.
AUDIENCE = {
    HintType.CHATS: "its people",
    HintType.MESSAGE: "its people",
    HintType.GROUP: "its people",
    HintType.JOIN: "the user of the agent that asks",
    HintType.QUESTION: "its people",
    HintType.TODO: "its people",
    HintType.AGENT: "who sees the agent: that a public one is at work reaches everybody, never where",
    HintType.LAUNCHER: "one user, about their computers",
    HintType.ME: "one user, about the account",
    HintType.FACE: "everybody: that somebody has another picture, never who",
    HintType.PERSON: "the other one of a private chat; everybody, when an account can be written to or not any more",
}


def test_every_type_has_its_audience() -> None:
    assert set(AUDIENCE) == set(HintType)


async def _all(stream: Stream) -> list[tuple[str, dict[str, str]]]:
    found = []
    while True:
        try:
            hint = await stream.hint(0.5)
        except TimeoutError:
            return found
        assert hint, "the stream ended"
        found.append(hint)


async def test_nothing_of_it_reaches_a_page_outside(scene: Scene, live_app: FastAPI, sessions: Open) -> None:
    async with AsyncExitStack() as stack:
        streams = {}
        for name, user in {
            "never": scene.bob,
            "administrator": scene.boss,
            "agent's user": scene.eve,
            "inside": scene.ann,
        }.items():
            page: Browser = await sessions(live_app, user)
            streams[name] = await stack.enter_async_context(page.events())
            await opened(streams[name])
        secret = await scene.secret()
        got = {name: await _all(stream) for name, stream in streams.items()}
    inside = got.pop("inside")
    assert {kind for kind, _ in inside} >= {"message", "group", "question", "agent", "chats"}
    assert any(fields.get("group_id") == secret.group.public_id for _, fields in inside)
    public = {agent.public_id for agent in (scene.served, scene.robot)}
    for name, hints in got.items():
        rest = [hint for hint in hints if not (hint[0] == "agent" and hint[1].get("agent_id") in public)]
        assert rest == [], name


async def test_the_page_of_somebody_removed_ends_and_hears_no_more(scene: Scene, live_app: FastAPI, sessions: Open) -> None:
    """The last hint tells the page to look again; then the stream ends, and the next one is of somebody outside."""
    world, ann, dan = scene.world, scene.ann, scene.dan
    group = await world.group(ann, "Quiet", dan, private=True)
    page = await sessions(live_app, dan)
    async with page.events() as stream:
        await opened(stream)
        await (await sessions(live_app, ann)).delete(f"/groups/{group.public_id}/people/{dan.id}")
        hints = []
        while hint := await stream.hint():
            hints.append(hint)
        assert ("group", {"group_id": group.public_id}) in hints
    async with page.events() as stream:
        await opened(stream)
        await (await sessions(live_app, ann)).post(f"/groups/{group.public_id}/messages", {"text": "he is gone"})
        assert await stream.quiet()
