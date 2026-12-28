"""Files (section 13), for people: announcing one to attach, download, preview, playing and early deletion. The bytes of an
upload go to `/files/up/<token>` (app/file_routes.py); the message that sends them: groups.py, agents.py."""

import contextlib
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

from app import file_routes, ids, storage
from app.api.http import Body, Me, Route, Session, after_commit
from app.api.shapes import UploadOut
from app.errors import Code, DomainError
from app.services import attachments, files

router = APIRouter(route_class=Route)


class NewFile(Body):
    name: str
    size: int


async def _file_id(fid: str) -> str:
    if not ids.FILE_ID.fullmatch(fid):
        raise DomainError(Code.FILE_NOT_FOUND, "There is no such file.")
    return fid


FileId = Annotated[str, Depends(_file_id)]


@router.post("/files", status_code=201)
async def announce(me: Me, body: NewFile, session: Session) -> UploadOut:
    """Nobody sees it before it is sent with a message."""
    file, path = await attachments.announce(session, me, name=body.name, size=body.size)
    return UploadOut(id=file.public_id, upload_url=path)


@router.get("/files/{fid}/picture")
async def picture(me: Me, fid: FileId, session: Session) -> Response:
    """The same bytes and headers as the download: the page draws them itself, from its own knowledge of `picture`."""
    return file_routes.serve(await files.picture_for_user(session, me, fid))


@router.get("/files/{fid}/play")
async def play(me: Me, fid: FileId, session: Session) -> Response:
    """A video or a sound for the page's player, which asks for one `Range` after the other. The headers of the download but for
    the type: a player needs none to show it, so that this address is no page either."""
    return file_routes.serve(*await files.playable_for_user(session, me, fid))


@router.get("/files/{fid}")
async def download(me: Me, fid: FileId, session: Session) -> Response:
    """For every user who can see the conversation it was shared in. Always a download, never a page."""
    return file_routes.serve(await files.for_user(session, me, fid))


@router.delete("/files/{fid}", status_code=204)
async def delete(request: Request, me: Me, fid: FileId, session: Session) -> None:
    """By who sent it, the user of the agent that shared it, or an administrator: the message stays and says so. Also one's own
    file that no message has sent yet."""
    gone = await files.delete_by_user(session, me, fid)

    def drop() -> None:
        # Deleted it is, whatever the disk says: the sweeper tries again and reports.
        with contextlib.suppress(OSError):
            storage.store().remove(gone.stored_as)

    after_commit(request, drop)
