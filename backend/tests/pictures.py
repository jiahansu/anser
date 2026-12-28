"""Pictures for tests, made here: no file of anybody."""

import io
import struct
import zlib
from typing import Any

from PIL import Image


def encoded(image: Image.Image, kind: str = "PNG", **options: Any) -> bytes:
    out = io.BytesIO()
    image.save(out, kind, **options)
    return out.getvalue()


def plain(color: str = "red", size: tuple[int, int] = (256, 256), kind: str = "PNG", **options: Any) -> bytes:
    return encoded(Image.new("RGB", size, color), kind, **options)


def opened(raw: bytes) -> Image.Image:
    return Image.open(io.BytesIO(raw))


def png_that_says(width: int, height: int, rows: bytes = b"") -> bytes:
    """A PNG whose header claims this size, whatever follows."""

    def chunk(kind: bytes, body: bytes) -> bytes:
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")
