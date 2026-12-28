"""What a file is by its bytes: the pictures, videos and sounds that people see and play on the web page (section 13). Never
by its name or by what the sender calls it.

Reads the headers of boxes and chunks, a few KB of any file, and decodes nothing. A stranger made these bytes: every
length in them is a claim, every walk is bounded, and what does not fit is an ordinary file.
"""

import re
import struct
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO


@dataclass(frozen=True, slots=True)
class Media:
    # `image/...`, `video/...` or `audio/...`; of an MP4 with `codecs`, as a browser's `canPlayType` wants it.
    type: str
    # How long it plays, where that costs a look only.
    seconds: int | None = None


type _Span = tuple[int, int]

# With the ending that tools go by. Never SVG, which is a program.
PICTURES = {"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}
_HEIC = "image/heic"
# What the web page draws: HEIC too, turned into a JPEG in the browser (frontend/src/lib/heic.ts). No agent can open that.
DRAWN = PICTURES.keys() | {_HEIC}
_HEIC_KINDS = {b"heic", b"heix", b"heim", b"heis"}
_STARTS = (
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"GIF87a", "image/gif"),
    (b"GIF89a", "image/gif"),
)
_HEAD = 4096
_TAIL = 64 * 1024
# In one list of boxes or chunks: also nested, a hostile file costs a moment.
_MOST = 200
# Longer is a broken header, not a film.
_LONGEST = 7 * 24 * 3600


def look(path: Path) -> Media | None:
    """None: an ordinary file."""
    size = path.stat().st_size
    with path.open("rb") as file:
        head = file.read(_HEAD)
        try:
            found = _known(file, head, size)
        except (struct.error, IndexError, ValueError, ArithmeticError):
            return None
    return found


def is_playable(media_type: str | None) -> bool:
    return media_type is not None and media_type.startswith(("video/", "audio/"))


def plain_type(media_type: str) -> str:
    """Without `codecs`."""
    return media_type.partition(";")[0]


def _known(file: BinaryIO, head: bytes, size: int) -> Media | None:
    if picture := next((kind for start, kind in _STARTS if head.startswith(start)), None):
        return Media(picture)
    if head[4:8] == b"ftyp":
        if _is_heic(head):
            return Media(_HEIC)
        return _mp4(file, size, quicktime=head[8:12] == b"qt  ")
    match head[:4], head[8:12]:
        case b"RIFF", b"WEBP":
            return Media("image/webp")
        case b"RIFF", b"WAVE":
            return Media("audio/wav", _wav_seconds(file, size))
        case b"RIFF", b"AVI ":
            return Media("video/x-msvideo")
        case b"\x1a\x45\xdf\xa3", _:
            return _matroska(head)
        case b"OggS", _:
            return _ogg(file, head, size)
        case b"fLaC", _:
            return Media("audio/flac", _flac_seconds(head))
    return _mp3(file, head, size)


def _is_heic(head: bytes) -> bool:
    """The kind it is, four bytes for its version, then the kinds it can be read as."""
    end = min(struct.unpack(">I", head[:4])[0], 64)
    return any(at != 12 and head[at : at + 4] in _HEIC_KINDS for at in range(8, end - 3, 4))


def _whole(seconds: float) -> int | None:
    return max(1, round(seconds)) if 0 < seconds < _LONGEST else None


def _at(file: BinaryIO, at: int, count: int) -> bytes:
    file.seek(at)
    return file.read(count)


# --- MP4 and QuickTime ---


def _boxes(file: BinaryIO, span: _Span) -> Iterator[tuple[bytes, _Span]]:
    """Each box's name and what is inside of it. A length that does not fit ends the list."""
    at, end = span
    for _ in range(_MOST):
        header = _at(file, at, 16)
        if at + 8 > end or len(header) < 8:
            return
        size, name = struct.unpack(">I4s", header[:8])
        inside = at + 8
        if size == 1:
            (size,) = struct.unpack(">Q", header[8:16])
            inside += 8
        elif size == 0:
            size = end - at
        if not inside - at <= size <= end - at:
            return
        yield name, (inside, at + size)
        at += size


def _box(file: BinaryIO, span: _Span | None, *way: bytes) -> _Span | None:
    """The first box of each name, one inside the other."""
    for name in way:
        if span is None:
            return None
        span = next((inside for found, inside in _boxes(file, span) if found == name), None)
    return span


def _mp4(file: BinaryIO, size: int, *, quicktime: bool) -> Media | None:
    """By its tracks: an AVIF picture has the same first bytes and no video in it."""
    movie = _box(file, (0, size), b"moov")
    if movie is None:
        return None
    tracks: dict[bytes, _Span] = {}
    for name, track in _boxes(file, movie):
        if name == b"trak" and (handler := _box(file, track, b"mdia", b"hdlr")):
            tracks.setdefault(_at(file, handler[0] + 8, 4), track)
    seconds = _movie_seconds(file, _box(file, movie, b"mvhd"))
    if b"vide" in tracks:
        codec = _codec(file, _box(file, tracks[b"vide"], b"mdia", b"minf", b"stbl", b"stsd"))
        kind = "video/quicktime" if quicktime else "video/mp4"
        return Media(f'{kind}; codecs="{codec}"' if codec else kind, seconds)
    return Media("audio/mp4", seconds) if b"soun" in tracks else None


def _movie_seconds(file: BinaryIO, header: _Span | None) -> int | None:
    if header is None:
        return None
    facts = _at(file, header[0], 32)
    scale, length = struct.unpack(">IQ", facts[20:32]) if facts[0] == 1 else struct.unpack(">II", facts[12:20])
    return _whole(length / scale) if scale else None


def _codec(file: BinaryIO, descriptions: _Span | None) -> str | None:
    """Of H.264 and HEVC, as RFC 6381 writes it: whether HEVC plays differs from one machine to the next."""
    if descriptions is None:
        return None
    entry = next(_boxes(file, (descriptions[0] + 8, descriptions[1])), None)
    if entry is None:
        return None
    name, (start, end) = entry
    inside = (start + 78, end)
    if name in (b"avc1", b"avc3") and (found := _box(file, inside, b"avcC")):
        return f"{name.decode()}.{_at(file, found[0] + 1, 3).hex().upper()}"
    if name in (b"hvc1", b"hev1") and (found := _box(file, inside, b"hvcC")):
        profile, fits, limits, level = struct.unpack(">BI6sB", _at(file, found[0] + 1, 12))
        space = ("", "A", "B", "C")[profile >> 6]
        fits = int(f"{fits:032b}"[::-1], 2)
        tier = "H" if profile & 0x20 else "L"
        parts = [f"{space}{profile & 0x1F}", f"{fits:X}", f"{tier}{level}", *(f"{byte:X}" for byte in limits.rstrip(b"\0"))]
        return ".".join([name.decode(), *parts])
    return None


# --- the others ---


def _matroska(head: bytes) -> Media:
    """WebM and its larger relative. A recording that a browser made carries no length."""
    kind = "webm" if b"webm" in head[:64] else "x-matroska"
    sound = re.search(rb"\x86.A_", head, re.DOTALL) and not re.search(rb"\x86.V_", head, re.DOTALL)
    scale = re.search(rb"\x2a\xd7\xb1\x83(.{3})", head, re.DOTALL)
    length = re.search(rb"\x44\x89(?:\x88(.{8})|\x84(.{4}))", head, re.DOTALL)
    seconds = None
    if length:
        ticks = struct.unpack(">d", length[1])[0] if length[1] else struct.unpack(">f", length[2])[0]
        seconds = _whole(ticks * (int.from_bytes(scale[1]) if scale else 1_000_000) / 1e9)
    return Media(f"{'audio' if sound else 'video'}/{kind}", seconds)


def _ogg(file: BinaryIO, head: bytes, size: int) -> Media | None:
    first = head[27 + head[26] :]
    if first.startswith(b"\x80theora"):
        return Media("video/ogg")
    if first.startswith(b"OpusHead"):
        rate, skipped = 48_000, struct.unpack("<H", first[10:12])[0]
    elif first.startswith(b"\x01vorbis"):
        rate, skipped = struct.unpack("<I", first[12:16])[0], 0
    else:
        return None
    tail = _at(file, max(0, size - _TAIL), _TAIL)
    last = tail.rfind(b"OggS")
    samples = int.from_bytes(tail[last + 6 : last + 14], "little", signed=True) if last >= 0 else 0
    return Media("audio/ogg", _whole((samples - skipped) / rate) if rate else None)


def _wav_seconds(file: BinaryIO, size: int) -> int | None:
    at, rate = 12, 0
    for _ in range(_MOST):
        header = _at(file, at, 20)
        if len(header) < 8:
            return None
        name, length = struct.unpack("<4sI", header[:8])
        if name == b"fmt ":
            (rate,) = struct.unpack("<I", header[16:20])
        elif name == b"data":
            # Written on the fly it claims more than there is.
            return _whole(min(length, size - at - 8) / rate) if rate else None
        at += 8 + length + length % 2
    return None


def _flac_seconds(head: bytes) -> int | None:
    facts = int.from_bytes(head[18:26])
    rate, samples = facts >> 44, facts & (1 << 36) - 1
    return _whole(samples / rate) if rate else None


_KILOBITS = {
    True: (0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320),
    False: (0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160),
}


def _mp3(file: BinaryIO, head: bytes, size: int) -> Media | None:
    """With a tag in front, or two frames in a row: the eleven bits a frame begins with prove nothing."""
    tagged = head[:3] == b"ID3"
    start = 10 + sum((byte & 0x7F) << shift for byte, shift in zip(head[6:10], (21, 14, 7, 0), strict=True)) if tagged else 0
    frame = _at(file, start, 200)
    mark = int.from_bytes(frame[:4])
    version, bits, rate_at = mark >> 19 & 3, mark >> 12 & 15, mark >> 10 & 3
    # Eleven ones, Layer III, nothing reserved.
    if len(frame) < 4 or mark >> 21 != 0x7FF or mark >> 17 & 3 != 1 or version == 1 or bits in (0, 15) or rate_at == 3:
        return Media("audio/mpeg") if tagged else None
    bitrate = _KILOBITS[version == 3][bits] * 1000
    rate = (44_100, 48_000, 32_000)[rate_at] // {3: 1, 2: 2, 0: 4}[version]
    samples = 1152 if version == 3 else 576
    following = start + samples // 8 * bitrate // rate + (mark >> 9 & 1)
    if not tagged and following != size and _at(file, following, 2) != frame[:2]:
        return None
    counted = re.search(rb"(?:Xing|Info)...(.)(.{4})", frame, re.DOTALL)
    if counted and counted[1][0] & 1:
        return Media("audio/mpeg", _whole(int.from_bytes(counted[2]) * samples / rate))
    return Media("audio/mpeg", _whole((size - start) * 8 / bitrate))
