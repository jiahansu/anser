"""What a file is by its bytes (section 13): small real files made with ffmpeg and libheif, and what only looks like one."""

import os
import random
import shutil
import struct
import time
from pathlib import Path

import pytest

from app.services import media
from app.services.media import Media
from tests.support import MEDIA

# As ffprobe and the browsers see them.
SAMPLES = {
    "picture.png": Media("image/png"),
    "picture.jpg": Media("image/jpeg"),
    "picture.gif": Media("image/gif"),
    "picture.webp": Media("image/webp"),
    "photo.heic": Media("image/heic"),
    "clear.heic": Media("image/heic"),
    "h264.mp4": Media('video/mp4; codecs="avc1.64000D"', 4),
    "hevc.mp4": Media('video/mp4; codecs="hvc1.1.6.L60.B0"', 4),
    "h264.mov": Media('video/quicktime; codecs="avc1.64000D"', 4),
    "h264.mkv": Media("video/x-matroska", 4),
    "vp8.webm": Media("video/webm", 4),
    "mpeg4.avi": Media("video/x-msvideo"),
    "sound.m4a": Media("audio/mp4", 4),
    "sound.mp3": Media("audio/mpeg", 4),
    "sound.ogg": Media("audio/ogg", 4),
    "sound.webm": Media("audio/webm", 4),
    "sound.wav": Media("audio/wav", 1),
    "sound.flac": Media("audio/flac", 1),
}


def box(name: bytes, *inside: bytes) -> bytes:
    data = b"".join(inside)
    return struct.pack(">I4s", 8 + len(data), name) + data


def of(tmp_path: Path, data: bytes) -> Media | None:
    file = tmp_path / "x"
    file.write_bytes(data)
    return media.look(file)


def test_every_sample() -> None:
    assert {file.name for file in MEDIA.iterdir()} == SAMPLES.keys()
    assert {name: media.look(MEDIA / name) for name in SAMPLES} == SAMPLES
    # A few KB each, and the real files, not their Git LFS pointers.
    assert all(300 < (MEDIA / name).stat().st_size < 16_000 for name in SAMPLES)


@pytest.mark.parametrize("name", ["h264.mp4", "sound.mp3", "picture.png"])
def test_the_name_says_nothing(tmp_path: Path, name: str) -> None:
    shutil.copy(MEDIA / name, tmp_path / "notes.txt")
    assert media.look(tmp_path / "notes.txt") == SAMPLES[name]


@pytest.mark.parametrize(
    "data",
    [
        b"just a text, called film.mp4",
        b"<!doctype html><video src=x></video>",
        b"<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>",
        b"%PDF-1.7\n",
        b"",
        b"\0" * 5000,
        # The first bytes of a video and nothing behind them; an AVIF picture has them, too, and no `moov`.
        box(b"ftyp", b"isom", bytes(4)),
        box(b"ftyp", b"avif", bytes(4), b"mif1avif") + box(b"meta", bytes(40)) + box(b"mdat", bytes(40)),
        # "heic" as a version, across two kinds, and behind the box: none of them says what it is.
        box(b"ftyp", b"mif1", b"heic", b"mif1xhei", b"cxxx") + box(b"heic"),
        # An animated AVIF: a movie of pictures.
        box(b"ftyp", b"avis", bytes(4)) + box(b"moov", box(b"trak", box(b"mdia", box(b"hdlr", bytes(8), b"pict", bytes(12))))),
        # The eleven bits an MP3 frame begins with: in a text of two bytes a letter, and by chance.
        "雁書".encode("utf-16"),
        b"\xff\xfb\x90\x00" + bytes(2000),
        b"OggS" + bytes(24) + b"Speex   ",
        b"RIFF\x10\0\0\0ACON",
        b"RIFF",
    ],
)
def test_an_ordinary_file(tmp_path: Path, data: bytes) -> None:
    assert of(tmp_path, data) is None


@pytest.mark.parametrize("kinds", [b"heic", b"mif1\0\0\0\0mif1heic", b"msf1\0\0\0\0hevcheis"])
def test_heic_by_any_of_its_kinds(tmp_path: Path, kinds: bytes) -> None:
    """Shown on the page, and never called a picture that an agent can open."""
    assert of(tmp_path, box(b"ftyp", kinds)) == Media("image/heic")
    assert "image/heic" in media.DRAWN and "image/heic" not in media.PICTURES


def movie(handler: bytes, *header: bytes) -> bytes:
    track = box(b"trak", box(b"mdia", box(b"hdlr", bytes(8), handler, bytes(12))))
    return box(b"ftyp", b"isom", bytes(4)) + box(b"mdat", bytes(100)) + box(b"moov", *(box(b"mvhd", h) for h in header), track)


def test_shapes_no_sample_has(tmp_path: Path) -> None:
    short = bytes(12) + struct.pack(">II", 600, 600 * 90) + bytes(80)
    long = b"\x01" + bytes(19) + struct.pack(">IQ", 1000, 5_400_000) + bytes(80)
    assert of(tmp_path, movie(b"vide", short)) == Media("video/mp4", 90)
    assert of(tmp_path, movie(b"vide", long)) == Media("video/mp4", 5400)
    # A recorder's MP4 without a picture is a sound; one made in pieces does not say how long it is.
    assert of(tmp_path, movie(b"soun", short)) == Media("audio/mp4", 90)
    assert of(tmp_path, movie(b"vide", bytes(100))) == of(tmp_path, movie(b"vide")) == Media("video/mp4")
    # Sizes that lie: 64 bits, "until the end", more than there is.
    wide = struct.pack(">I4sQ", 1, b"free", 16 + 4) + b"abcd"
    data = movie(b"vide", short)
    assert of(tmp_path, data[:16] + wide + data[16:]) == Media("video/mp4", 90)
    last = data.index(b"moov") - 4
    assert of(tmp_path, data[:last] + bytes(4) + data[last + 4 :]) == Media("video/mp4", 90)
    assert of(tmp_path, data[:last] + b"\x7f\xff\xff\xff" + data[last + 4 :]) is None

    wav = (
        b"RIFF\xff\xff\xff\xffWAVE" + b"LIST\x03\0\0\0abc\0" + b"fmt \x10\0\0\0" + struct.pack("<HHIIHH", 1, 1, 8000, 8000, 1, 8)
    )
    # Written on the fly: its length was not known yet.
    assert of(tmp_path, wav + b"data\xff\xff\xff\xff" + bytes(24_000)) == Media("audio/wav", 3)
    assert of(tmp_path, wav) == Media("audio/wav")
    assert of(tmp_path, b"\x1a\x45\xdf\xa3" + b"\x42\x82\x84webm" + bytes(200)) == Media("video/webm")
    assert of(tmp_path, b"ID3\x04\0\0\0\0\x02\x01" + bytes(5000)) == Media("audio/mpeg")
    assert of(tmp_path, b"OggS" + bytes(22) + b"\x01\x2a" + b"\x80theora") == Media("video/ogg")
    # Behind a cover picture; without a count of its frames the length comes from the size.
    frame = b"\xff\xfb\x90\x00" + bytes(413)
    assert of(tmp_path, b"ID3\x04\0\0\0\0\x01\x00" + bytes(128) + frame * 77) == Media("audio/mpeg", 2)
    assert of(tmp_path, frame * 77) == Media("audio/mpeg", 2)


def test_no_bytes_break_it(tmp_path: Path) -> None:
    """Every sample, cut anywhere and with wrong bytes in it."""
    dice = random.Random(13)
    for name in SAMPLES:
        whole = (MEDIA / name).read_bytes()
        file = tmp_path / name
        file.write_bytes(whole)
        for length in range(len(whole), 0, -13):
            os.truncate(file, length)
            media.look(file)
        for _ in range(300):
            data = bytearray(whole)
            for _ in range(8):
                data[dice.randrange(min(len(data), 3000))] = dice.choice((0, 1, 0x7F, 0x80, 0xFF))
            file.write_bytes(data)
            found = media.look(file)
            assert found is None or found.type.split("/")[0] in ("image", "video", "audio")
            assert found is None or found.seconds is None or 0 < found.seconds < 7 * 24 * 3600


def test_a_maze_of_boxes_costs_a_moment(tmp_path: Path) -> None:
    inner = box(b"free") * 5000
    track = box(b"trak", inner, box(b"mdia", inner))
    file = tmp_path / "maze"
    file.write_bytes(box(b"ftyp", b"isom", bytes(4)) + box(b"moov", track * 300))
    began = time.perf_counter()
    assert media.look(file) is None
    assert time.perf_counter() - began < 5
