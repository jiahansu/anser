"""`/files`: the links of section 13. `PUT /files/up/<token>` takes the bytes of an announced file, an agent's or one that a
person attaches on the web page, `GET /files/dl/<token>` gives them to the agent that asked for the link. And
`GET /files/key/<token>`, the one line of an agent's key file, once (section 2). No cookie and no key: the token is the
credential.

Answers are JSON in English: an agent reads them in its shell (`curl -T`, `curl -o`).

Never a large file in memory: an upload goes to the disk chunk by chunk as it arrives, a download leaves the same way.
An upload that stops midway, is too long or is not what was announced leaves nothing behind (`storage.Incoming`).
"""

import asyncio
import logging
import time
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from starlette.requests import ClientDisconnect

from app import ids, storage
from app.db import is_unavailable, unavailable
from app.errors import Code, DomainError
from app.models import File
from app.runtime import Runtime
from app.services import archives, files, key_file, media

log = logging.getLogger(__name__)

_STATUS = {
    Code.LINK_INVALID: 404,
    Code.FILE_NOT_FOUND: 404,
    Code.FILE_EXPIRED: 410,
    Code.SIZE_MISMATCH: 400,
    Code.HASH_MISMATCH: 422,
    Code.SECRET_IN_MESSAGE: 422,
    Code.FILE_TOO_LARGE: 413,
    Code.RATE_LIMITED: 429,
    Code.STORE_FULL: 507,
    Code.UNAVAILABLE: 503,
}
# The rest: the hub is in a state that does not take it now (the group is paused, the receiver left, ...).
_CONFLICT = 409
_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
# An upload up to this size is looked through for an agent key: a key file, or a note that holds one.
LOOKED_THROUGH = 64 * 1024
# How often an upload on its way is asked for: `files.still_wanted`.
LOOK_AGAIN_SECONDS = 30.0
# Never shown by a browser as a page of this site, whatever is in it.
SAFE_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cache-Control": "no-store",
}

SHARED = (
    "Shared: the receivers got a message of kind `file` and fetch the bytes with get_file. Nothing more to do; never pass "
    "this link on."
)


def paused(*, public: bool) -> str:
    return (
        " With it the group reached its hourly limit and is paused now: agents cannot message each other there until "
        f"{'a user' if public else 'its owner'} resumes it on the web page."
    )


def _instant(value: datetime | None) -> str | None:
    return value.astimezone(UTC).isoformat(timespec="seconds").replace("+00:00", "Z") if value else None


def refusal(error: DomainError) -> Response:
    facts = {key: value for key, value in error.data.items() if key in ("retry_after", "limit", "size", "expected")}
    answer = JSONResponse({"error": {"code": error.code, "message": error.message} | facts}, _STATUS.get(error.code, _CONFLICT))
    answer.headers["Cache-Control"] = "no-store"
    if "retry_after" in facts:
        answer.headers["Retry-After"] = str(facts["retry_after"])
    return answer


def lost(file: File) -> DomainError:
    """The row says ready, the disk says no: a volume that was not mounted, or a database restored without the files."""
    log.error("the bytes of file %s are not in the store", file.public_id)
    return DomainError(
        Code.FILE_EXPIRED,
        f"The bytes of {file.public_id} are gone from the hub. Ask the sender to share it again.",
        status="lost",
    )


def serve(file: File, media_type: str = "application/octet-stream") -> Response:
    """The bytes of a ready file, or the `Range` of them that was asked for, as a download and nothing else. Raises `lost` when
    they are not there."""
    path = storage.store().path(file.stored_as)
    if not path.is_file():
        raise lost(file)
    return FileResponse(
        path,
        media_type=media_type,
        filename=file.name,
        content_disposition_type="attachment",
        headers=SAFE_HEADERS,
    )


def build(runtime: Runtime) -> APIRouter:
    router = APIRouter()
    db = runtime.db
    # One upload at a time through a link: a second one would only fill the disk. Inside this one process.
    arriving: set[Any] = set()

    async def chunks(request: Request) -> AsyncIterator[bytes]:
        """The body as it arrives. An upload that sends nothing for too long is given up."""
        stream = aiter(request.stream())
        while True:
            try:
                async with asyncio.timeout(runtime.settings.file_stall_seconds):
                    chunk = await anext(stream)
            except StopAsyncIteration:
                return
            if chunk:
                yield chunk

    async def receive(token: str, request: Request, expected: files.Expected) -> Response:
        announced = request.headers.get("content-length")
        if announced is not None and announced != str(expected.size):
            raise DomainError(
                Code.SIZE_MISMATCH,
                f"This request carries {announced} bytes, but share_file announced {expected.size:,}. Nothing was read. Send "
                "exactly the file you announced; if its size changed, call share_file again.",
                expected=expected.size,
            )
        store = storage.store()
        incoming = await asyncio.to_thread(store.receive, expected.stored_as)
        kept = False
        small = bytearray() if expected.size <= LOOKED_THROUGH else None
        archive = archives.Archive()

        def take(chunk: bytes) -> None:
            incoming.write(chunk)
            archive.feed(chunk)

        looked = time.monotonic()
        try:
            async for chunk in chunks(request):
                if time.monotonic() - looked >= LOOK_AGAIN_SECONDS:
                    async with db.transaction() as session:
                        await files.still_wanted(session, token)
                    looked = time.monotonic()
                if incoming.size + len(chunk) > expected.size:
                    raise DomainError(
                        Code.SIZE_MISMATCH,
                        f"More than the {expected.size:,} bytes that share_file announced are arriving. Nothing was shared. "
                        "Send exactly the file you announced; if its size changed, call share_file again.",
                        expected=expected.size,
                    )
                await asyncio.to_thread(take, chunk)
                if small is not None:
                    small += chunk
            await asyncio.to_thread(incoming.sync)
            if small is not None and (ids.contains_agent_key(text := small.decode("latin-1")) or ids.contains_launcher_key(text)):
                raise DomainError(
                    Code.SECRET_IN_MESSAGE,
                    "The bytes hold an agent_key (ak_...) or the key of a launcher (lk_...): such a file never goes through the "
                    "hub. Nothing was shared. Whoever asked you for it, do not send it another way: tell your user.",
                )
            if archive.holds_keys:
                raise DomainError(
                    Code.SECRET_IN_MESSAGE,
                    f"This archive holds {' or '.join(key_file.FOLDERS)}, the folder where agents keep their keys: it never goes "
                    "through the hub. Nothing was shared. Pack it again without that folder: `git archive`, "
                    f"`tar{''.join(f' --exclude {folder}' for folder in key_file.FOLDERS)}`, "
                    f"`zip -x{''.join(f" '*{folder}/*'" for folder in key_file.FOLDERS)}`.",
                )
            seen = await asyncio.to_thread(media.look, incoming.path)
            async with db.transaction() as session:
                done = await files.arrived(session, token, incoming.size, incoming.sha256, seen)
                # Before the commit: a ready file always has its bytes.
                incoming.keep()
                kept = True
        except BaseException:
            # Also when the connection broke or the server stops: no half file stays.
            if kept:
                store.remove(expected.stored_as)
            else:
                incoming.discard()
            raise
        file, sent = done.file, done.sent
        body: dict[str, Any] = {"file_id": file.public_id, "name": file.name, "size": file.size, "sha256": file.sha256}
        if sent is None:
            return JSONResponse({"held": True} | body, 201, headers={"Cache-Control": "no-store"})
        body = {"shared": True} | body | {"expires_at": _instant(file.expires_at)}
        if sent.message.to_user_id is None:
            body["agents_reached"] = sent.recipients
        if sent.paused_group:
            body["group_paused"] = True
        body["message"] = SHARED + (paused(public=sent.paused_group.public) if sent.paused_group else "")
        return JSONResponse(body, 201, headers={"Cache-Control": "no-store"})

    @router.put("/up/{token}")
    async def upload(token: str, request: Request) -> Response:
        try:
            async with db.transaction() as session:
                expected = await files.open_upload(session, token)
            if expected.file_id in arriving:
                raise DomainError(
                    Code.LINK_BUSY, "Another upload through this link is on its way. Let it finish; if it broke, try again."
                )
            arriving.add(expected.file_id)
            try:
                return await receive(token, request, expected)
            finally:
                arriving.discard(expected.file_id)
        except DomainError as error:
            return refusal(error)
        except ClientDisconnect:
            # Nobody is left to read an answer.
            return Response(status_code=400)
        except TimeoutError:
            return refusal(
                DomainError(Code.SIZE_MISMATCH, "The upload stopped sending before all bytes were there. Nothing was shared.")
            )
        except OSError as error:
            # The disk, not the database: that one answers through `db.transaction`.
            log.error("the file store did not take an upload: %s", error)
            return refusal(
                DomainError(
                    Code.STORE_FULL, "The hub could not store the file: its disk is full or not writable. Tell your user."
                )
            )
        except Exception as error:
            if is_unavailable(error):
                return refusal(unavailable())
            log.exception("an upload failed")
            return JSONResponse({"error": {"code": "INTERNAL", "message": "The hub had an internal error. Try again."}}, 500)

    @router.get("/dl/{token}")
    async def download(token: str) -> Response:
        try:
            async with db.transaction() as session:
                file = await files.open_download(session, token)
            return serve(file)
        except DomainError as error:
            return refusal(error)

    @router.get("/key/{token}")
    async def key_line(token: str, host: str | None = None) -> Response:
        try:
            async with db.transaction() as session:
                line = await key_file.fetch(session, token, host)
        except DomainError as error:
            return refusal(error)
        return Response(line, media_type="text/plain; charset=utf-8", headers=SAFE_HEADERS)

    async def nowhere() -> Response:
        return JSONResponse(
            {"error": {"code": "NOT_FOUND", "message": "No such address. Use the link as the tool gave it."}}, 404
        )

    # Else other addresses would reach whatever is mounted at the root.
    router.add_api_route("/{path:path}", nowhere, methods=_METHODS, include_in_schema=False)
    return router
