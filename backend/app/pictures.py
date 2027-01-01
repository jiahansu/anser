"""Pictures that people upload for groups and agents (section 2): how much is taken, and the way through `picture_worker.py`."""

import asyncio
import ctypes
import hashlib
import logging
import os
import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from uuid import UUID
from weakref import WeakValueDictionary

from app.errors import Code, DomainError
from app.picture_worker import MAX_PIXELS, REFUSED

log = logging.getLogger(__name__)

# 256 x 256 pixels as PNG, which is what the page sends, are never more, whatever they show. The same number stands in
# frontend/nginx.conf.
MAX_BYTES = 320 * 1024
MEDIA_TYPE = "image/webp"
# The wall clock; the worker's own limits are on processor time and memory.
SECONDS = 10.0
_PR_SET_DUMPABLE = 4  # <linux/prctl.h>
_WORKER = Path(__file__).with_name("picture_worker.py")
# So many processes at once; whoever comes meanwhile waits.
_places = asyncio.Semaphore(2)
_turns: WeakValueDictionary[UUID, asyncio.Lock] = WeakValueDictionary()


def keep_out() -> None:
    """Once, when the backend starts. The worker runs as the same user, and Linux lets such a process read our environment
    and our memory, where the secrets are, unless we say no."""
    if sys.platform == "linux":
        libc = ctypes.CDLL(None, use_errno=True)
        if libc.prctl(_PR_SET_DUMPABLE, *[ctypes.c_ulong(0)] * 4):
            raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))


def name_of(image: bytes) -> str:
    """Comes from its bytes: another picture has another address, the same one changes nothing."""
    return hashlib.sha256(image).hexdigest()[:32]


def too_large() -> DomainError:
    return DomainError(
        Code.PICTURE_TOO_LARGE, f"More bytes than a picture may have: at most {MAX_BYTES // 1024} KB. Nothing was changed."
    )


def _refused() -> DomainError:
    side = int(MAX_PIXELS**0.5)
    return DomainError(
        Code.INVALID_PICTURE,
        f"This is not a picture the hub takes: PNG, JPEG or WebP, at most {side:,} x {side:,} pixels. Nothing was changed.",
    )


async def _tell(worker: asyncio.subprocess.Process, raw: bytes) -> None:
    assert worker.stdin
    # One that ends early has said why by its exit code.
    with suppress(BrokenPipeError, ConnectionResetError):
        worker.stdin.write(raw)
        await worker.stdin.drain()
    worker.stdin.close()


async def _hear(stream: asyncio.StreamReader | None) -> bytes:
    """No more than a picture may have: what a worker writes beyond stays in its pipe, and it waits there for its end."""
    assert stream
    heard = bytearray()
    while len(heard) <= MAX_BYTES and (piece := await stream.read(65536)):
        heard += piece
    return bytes(heard)


@asynccontextmanager
async def turn(user_id: UUID) -> AsyncIterator[None]:
    """One user's pictures come one after another, so nobody's slow ones fill all the places."""
    async with _turns.setdefault(user_id, asyncio.Lock()):
        yield


async def redraw(raw: bytes) -> bytes:
    """`raw` as it is kept and shown: our own drawing of it, never the bytes that were sent."""
    async with _places:
        # Isolated (-I) and without our environment, which holds the secrets.
        worker = await asyncio.create_subprocess_exec(
            sys.executable,
            "-I",
            _WORKER,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env={},
        )
        try:
            async with asyncio.timeout(SECONDS):
                _, drawn, said = await asyncio.gather(_tell(worker, raw), _hear(worker.stdout), _hear(worker.stderr))
                # Its pipes close a moment before it has ended.
                await worker.wait()
        except TimeoutError:
            log.warning("a picture took longer than %s s and was refused", SECONDS)
            raise _refused() from None
        finally:
            if worker.returncode is None:
                worker.kill()
            # To the end of its pipes, which stay open else.
            await worker.communicate()
            ended = await worker.wait()
    if ended == 0 and len(drawn) <= MAX_BYTES:
        return drawn
    if ended == REFUSED or len(drawn) > MAX_BYTES:
        raise _refused()
    if ended < 0:
        # A signal: the limit on processor time, or a decoder that broke.
        log.warning("a picture ended its worker with signal %s and was refused", -ended)
        raise _refused()
    raise RuntimeError(f"the picture worker failed: {said.decode(errors='replace')[-500:]}")
