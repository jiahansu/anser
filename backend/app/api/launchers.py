"""The caller's own computers with a launcher, and what is opened there (section 17). A press is answered at once: the computer
fetches it, and a hint tells when something came of it."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import Field

from app.api import shapes
from app.api.http import Body, Me, Route, Session
from app.api.shapes import LauncherOut, Listing
from app.services import computers, launchers, launches
from app.services.launcher_words import MAX_AGENTS

router = APIRouter(route_class=Route)


class Name(Body):
    name: str


class Tapped(Body):
    code: str = Field(min_length=1, max_length=20)


class Agents(Body):
    agent_ids: list[str] = Field(min_length=1, max_length=MAX_AGENTS)


class NewLaunch(Body):
    """One of the two folders. Left out: as it is set on that computer."""

    group_id: str
    cli: Literal["claude-code", "codex", "antigravity"]
    name: str
    folder_id: str | None = None
    beside_agent_id: str | None = None
    remote_control: bool | None = None
    model: str | None = None
    effort: str | None = None


@router.get("/launchers")
async def mine(me: Me, session: Session) -> Listing[LauncherOut]:
    return Listing(items=[shapes.launcher(one) for one in await computers.of_user(session, me.id)])


@router.patch("/launchers/{launcher_id}", status_code=204)
async def rename(me: Me, launcher_id: UUID, body: Name, session: Session) -> None:
    await launchers.rename(session, me.id, launcher_id, body.name)


@router.delete("/launchers/{launcher_id}", status_code=204)
async def revoke(me: Me, launcher_id: UUID, session: Session, close: bool = False) -> None:
    """`close`: what it opened is closed, too."""
    await launches.revoke(session, me.id, launcher_id, close=close)


@router.post("/launchers/{launcher_id}/approve", status_code=204)
async def approve(me: Me, launcher_id: UUID, body: Tapped, session: Session) -> None:
    """The code that its terminal shows lets it in. Another one of the three rejects the request: 409 `WRONG_CODE`."""
    await launchers.approve(session, me.id, launcher_id, body.code)


@router.post("/launchers/{launcher_id}/reject", status_code=204)
async def reject(me: Me, launcher_id: UUID, session: Session) -> None:
    await launchers.reject(session, me.id, launcher_id)


@router.post("/launchers/{launcher_id}/restore", status_code=202)
async def restore(me: Me, launcher_id: UUID, body: Agents, session: Session) -> Response:
    await launches.restore(session, me.id, launcher_id, body.agent_ids)
    return Response(status_code=202)


@router.post("/launchers/{launcher_id}/take-back", status_code=204)
async def take_back(me: Me, launcher_id: UUID, session: Session) -> None:
    """What the computer has not fetched yet."""
    await launches.take_back(session, me.id, launcher_id)


@router.post("/launchers/{launcher_id}/start", status_code=202)
async def start(me: Me, launcher_id: UUID, body: NewLaunch, session: Session) -> Response:
    new = launches.New(
        group=body.group_id,
        cli=body.cli,
        name=body.name,
        folder_id=body.folder_id,
        beside=body.beside_agent_id,
        remote_control=body.remote_control,
        model=body.model,
        effort=body.effort,
    )
    await launches.start(session, me.id, launcher_id, new)
    return Response(status_code=202)


@router.post("/launchers/{launcher_id}/dismiss", status_code=204)
async def dismiss(me: Me, launcher_id: UUID, body: Agents, session: Session) -> None:
    """They are not missed: among the offline ones again."""
    await launchers.let_go(session, me.id, launcher_id, body.agent_ids)


@router.post("/runs/{run_id}/stop", status_code=202)
async def stop(me: Me, run_id: str, session: Session) -> Response:
    """Closes what was opened with this run."""
    await launches.stop(session, me.id, run_id)
    return Response(status_code=202)
