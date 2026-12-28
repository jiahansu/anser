"""Draws an uploaded picture anew: standard input to standard output, in a process of its own (`pictures.redraw` starts it).

What comes in is a stranger's bytes for a decoder written in C. One that crashes, runs on or asks for gigabytes takes
nothing down with it. One that is taken over is still the backend's user in the backend's container, so before it sees the
first byte `_shut` ends files, connections and new processes, and `pictures.keep_out` has closed the backend's memory.
Runs as a file with `python -I` and an empty environment: it imports nothing of the application.

Exit code 0: the picture is on standard output. REFUSED: that was none. Anything else is a fault of ours.
"""

import io
import resource
import sys

# With `Image.preinit()` all that these three kinds need: once `_shut` is through, nothing can be imported.
from PIL import (
    Image,
    ImageOps,
    MpoImagePlugin,  # noqa: F401
    WebPImagePlugin,  # noqa: F401
)

# The one form that is kept: a square for the largest tile (46 px) on the densest screens, with room.
SIDE = 256
# The page sends SIDE x SIDE. More is for other clients; a photo as the camera wrote it is not taken.
MAX_PIXELS = 1024 * 1024
FORMATS = ("PNG", "JPEG", "WEBP")
REFUSED = 3

# Ordinary ones take a tenth of it. A JPEG that repeats itself uses up all, and others wait meanwhile.
CPU_SECONDS = 2
MEMORY = 512 * 1024 * 1024


def redraw(raw: bytes) -> bytes:
    """The first frame, upright, cut to a square, on white, as WebP. Metadata and colour profile stay behind."""
    with Image.open(io.BytesIO(raw), formats=FORMATS) as sent:
        if sent.width * sent.height > MAX_PIXELS:
            raise ValueError("too many pixels")
        upright = ImageOps.exif_transpose(sent)
    if upright.mode.startswith("I;16"):
        # Else every grey above 255 of 65535 becomes white.
        upright = upright.point(lambda value: value * (1 / 257)).convert("L")
    square = ImageOps.fit(upright.convert("RGBA"), (SIDE, SIDE), Image.Resampling.LANCZOS)
    drawn = Image.new("RGB", square.size, "white")
    drawn.paste(square, mask=square.getchannel("A"))
    out = io.BytesIO()
    drawn.save(out, "WEBP", quality=88, method=6)
    return out.getvalue()


def _shut() -> None:
    """From here on no file, no connection (each needs a new descriptor) and no other process. Nobody can undo it."""
    resource.setrlimit(resource.RLIMIT_NOFILE, (0, 0))
    resource.setrlimit(resource.RLIMIT_NPROC, (0, 0))


def main() -> int:
    resource.setrlimit(resource.RLIMIT_CPU, (CPU_SECONDS, CPU_SECONDS))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    # It writes to a pipe, never to a file.
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
    if sys.platform == "linux":
        # A WebP names its size in a few bytes, and the decoder takes the room for it before anybody can ask.
        resource.setrlimit(resource.RLIMIT_AS, (MEMORY, MEMORY))
    Image.preinit()
    raw = sys.stdin.buffer.read()
    _shut()
    try:
        drawn = redraw(raw)
    except Exception:
        # Whatever a decoder says of such bytes: not a picture.
        return REFUSED
    sys.stdout.buffer.write(drawn)
    return 0


if __name__ == "__main__":
    sys.exit(main())
