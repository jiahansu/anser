"""Does an upload hold a folder of key files? Looks at the names in a zip and in a tar, plain or gzip, as the bytes arrive.

By the names alone: nothing is written, no entry is opened. Other forms (7z, rar, tar.xz, an archive in an archive) pass:
this is against a project packed whole, not against an agent that wants to send its key.
"""

import re
import zlib

from app.services import key_file

_MARK = re.compile("|".join(re.escape(f"{folder}/") for folder in key_file.FOLDERS).encode(), re.IGNORECASE)
_BLOCK = 512  # of a tar
_ZIP_HEADER = 30  # before the name of an entry
_LONGEST = 4096  # the start of a zip entry, up to the end of its name
# Of what a gzip unfolds to. A bomb of 50 MB would be 50 GB.
_UNFOLDED = 512 * 1024 * 1024
_PIECE = 1024 * 1024


class Archive:
    """Fed with every chunk of one upload, in order."""

    def __init__(self) -> None:
        self.holds_keys = False
        self._begin: bytes | None = b""
        self._zip = False
        self._unzip: zlib._Decompress | None = None
        self._rest = b""
        self._left = _UNFOLDED

    def feed(self, chunk: bytes) -> None:
        if self.holds_keys or self._left <= 0:
            return
        if self._begin is not None:
            self._begin += chunk
            if len(self._begin) < 4:
                return
            chunk, self._begin = self._begin, None
            self._zip = chunk.startswith(b"PK")
            if chunk.startswith(b"\x1f\x8b"):
                self._unzip = zlib.decompressobj(wbits=31)
        if self._unzip is None:
            self._look(chunk)
            return
        try:
            while chunk and not self.holds_keys and self._left > 0:
                piece = self._unzip.decompress(chunk, _PIECE)
                self._left -= len(piece)
                self._look(piece)
                chunk = self._unzip.unconsumed_tail
            if self._unzip.eof:
                self._left = 0  # what follows would pile up in memory
        except zlib.error:
            self._left = 0  # no gzip after all, or a broken one

    def _look(self, piece: bytes) -> None:
        data = self._rest + piece
        inside = _in_zip if self._zip else _in_tar
        self.holds_keys = any(inside(data, found.start()) for found in _MARK.finditer(data))
        # What the next piece may complete. Of a tar the last whole block too, so `data` always begins with a block.
        self._rest = data[-_LONGEST:] if self._zip else data[max(0, len(data) // _BLOCK - 1) * _BLOCK :]


def _in_zip(data: bytes, at: int) -> bool:
    """In the name of an entry, as a folder of its own."""
    start = data.rfind(b"PK\x03\x04", max(0, at - _LONGEST), at)
    name = start + _ZIP_HEADER
    end = name + int.from_bytes(data[start + 26 : start + 28], "little")
    return start >= 0 and name <= at < end and (at == name or data[at - 1 : at] in (b"/", b"\\"))


def _in_tar(data: bytes, at: int) -> bool:
    """In the name of an entry, whole or in two halves; or in the block behind a header that only brings a long name."""
    start = at // _BLOCK * _BLOCK
    place = at - start
    if data[at - 1 : at] not in (b"/", b"") and place not in (0, 345):
        return False
    long = data[start - _BLOCK : start] if start else b""
    if _is_header(long) and long[156:157] in (b"x", b"L"):
        return True
    return _is_header(data[start : start + _BLOCK]) and (place < 100 or 345 <= place < 500)


def _is_header(block: bytes) -> bool:
    return block[257:262] == b"ustar"
