"""Whoever is outside goes through every route: hidden is answered as what does not exist, byte for byte."""

from typing import Any
from uuid import uuid4

import pytest
from fastapi import FastAPI
from starlette.routing import Mount

from app.main import create_app
from app.models import User
from app.settings import Settings
from tests.access.routes import RULES, Call, Route
from tests.access.scene import NO_AGENT, NO_FILE, NO_GROUP, NO_QUESTION, Scene, Secret
from tests.api.conftest import OpenBrowser

WHO = ("removed", "never", "administrator", "agent's user")


def all_routes(app: FastAPI) -> set[Route]:
    """As they are registered, not typed off."""
    found: set[Route] = set()

    def walk(items: Any, prefix: str) -> None:
        for route in items:
            if inner := getattr(route, "original_router", None):
                walk(inner.routes, prefix + _prefix(route))
                continue
            path = prefix + route.path
            if isinstance(route, Mount):
                found.add(Route("*", path or "/mcp"))
            elif path.endswith("{path:path}"):
                found.add(Route("*", path))
            else:
                found.update(Route(method, path) for method in route.methods if method not in ("HEAD", "OPTIONS"))

    walk(app.router.routes, "")
    return found


def _prefix(included: Any) -> str:
    context = getattr(included, "include_context", None)
    return getattr(context, "prefix", None) or getattr(included, "prefix", "")


def stand_ins(scene: Scene, secret: Secret, me: User) -> tuple[dict[str, str], dict[str, str]]:
    """What is there and hidden, and what is not there."""
    seen = {
        "open": scene.open.public_id,
        "served": scene.served.public_id,
        "roamer": scene.roamer.public_id,
        "me": str(me.id),
        "somebody": str(scene.cat.id if me.id != scene.cat.id else scene.ann.id),
    }
    hidden = {
        "group": secret.group.public_id,
        "agent": secret.chief.public_id,
        "worker": secret.worker.public_id,
        "question": secret.question,
        "answered": secret.to_person,
        "file": secret.file,
        "drawn": secret.picture_file,
        "look": secret.picture,
        "face": secret.face,
        "join": str(secret.join_id),
        "invitation": str(secret.invitation_id),
        "bringing": str(secret.bringing_id),
        "agreed": str(secret.agreed_id),
        "line": str(secret.line_id),
        "message": str(secret.message_id),
        "person": str(scene.ann.id),
    }
    nothing = {
        "group": NO_GROUP,
        "agent": NO_AGENT,
        "worker": NO_AGENT,
        "question": NO_QUESTION,
        "answered": NO_QUESTION,
        "file": NO_FILE,
        "drawn": NO_FILE,
        "look": "0" * 32,
        "face": "0" * 32,
        "join": str(uuid4()),
        "invitation": str(uuid4()),
        "bringing": str(uuid4()),
        "agreed": str(uuid4()),
        "line": str(uuid4()),
        "message": str(uuid4()),
        "person": str(uuid4()),
    }
    return seen | hidden, seen | nothing


def filled(value: Any, names: dict[str, str]) -> Any:
    if isinstance(value, str):
        return value.format(**names)
    if isinstance(value, list):
        return [filled(one, names) for one in value]
    if isinstance(value, dict):
        return {key: filled(one, names) for key, one in value.items()}
    return value


def test_every_route_has_a_rule(settings: Settings) -> None:
    """A new route that says nothing about private groups stops here."""
    registered = all_routes(create_app())
    assert registered - set(RULES) == set(), "without a rule in tests/access/routes.py"
    assert set(RULES) - registered == set(), "a rule for a route that is gone"


@pytest.mark.parametrize("who", WHO)
async def test_hidden_is_answered_as_missing(scene: Scene, browser: OpenBrowser, who: str) -> None:
    secret = await scene.secret()
    me = scene.outsiders[who]
    page = await browser(me)
    there, nowhere = stand_ins(scene, secret, me)
    told = []
    for route, calls in RULES.items():
        for call in calls if isinstance(calls, tuple) else ():
            answers = [await _answer(page, route, call, names) for names in (there, nowhere)]
            if answers[0] != answers[1]:
                told.append((route, call, *answers))
    assert not told, "\n".join(map(str, told))


async def _answer(page: Any, route: Route, call: Call, names: dict[str, str]) -> tuple[int, dict[str, str], bytes]:
    query = filled(call.query, names)
    got = await page.call(route.method, filled(call.path, names), filled(call.body, names), **query)
    return got.status_code, dict(got.headers), got.content


async def test_the_same_calls_find_it_from_inside(scene: Scene, browser: OpenBrowser) -> None:
    """Else the test above would pass with a wrong id, too."""
    secret = await scene.secret()
    page = await browser(scene.ann)
    there, nowhere = stand_ins(scene, secret, scene.ann)
    reads = {route: calls for route, calls in RULES.items() if route.method == "GET" and isinstance(calls, tuple)}
    alike = []
    for route, calls in reads.items():
        answers = [[await _answer(page, route, call, names) for names in (there, nowhere)] for call in calls]
        if all(one == other for one, other in answers):
            alike.append(route)
    # The line is for cat, who agreed; a message of a group is in no chat of two people; the answered one was asked of cat, and a
    # text is not played.
    lines = Route("GET", "/api/invites/{invite_id}/lines/{line_id}")
    assert alike == [lines, Route("GET", "/api/people/{uid}/direct"), Route("GET", "/api/files/{fid}/play")]
    page = await browser(scene.cat)
    assert (await page.call("GET", f"/invites/{secret.agreed_id}/lines/{secret.line_id}")).status_code == 200
