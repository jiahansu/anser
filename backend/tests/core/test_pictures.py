"""Section 2: what the hub makes of the bytes that somebody sends as a group's picture."""

import asyncio
import json
import os
import resource
import subprocess
import sys
from pathlib import Path

import pytest
from PIL import Image
from PIL.PngImagePlugin import PngInfo

from app import pictures
from app.errors import Code
from tests.pictures import encoded, opened, plain, png_that_says
from tests.support import refused

RED, WHITE = (255, 0, 0), (255, 255, 255)


def near(found: object, wanted: tuple[int, int, int]) -> bool:
    assert isinstance(found, tuple)
    return all(abs(a - b) < 12 for a, b in zip(found, wanted, strict=True))


@pytest.mark.parametrize("kind", ["PNG", "JPEG", "WEBP"])
async def test_every_picture_is_drawn_anew(kind: str) -> None:
    raw = plain("red", (300, 200), kind)
    drawn = await pictures.redraw(raw)
    image = opened(drawn)
    assert (image.format, image.size, image.mode) == ("WEBP", (256, 256), "RGB")
    assert near(image.getpixel((128, 128)), RED) and drawn != raw
    # The same picture gives the same bytes, and so the same address.
    assert await pictures.redraw(raw) == drawn


async def test_nothing_but_the_picture_stays() -> None:
    """Place, camera, comments, colour profile, and what somebody hung on behind the end."""
    exif = Image.Exif()
    exif[0x010F] = "SecretCamera"
    exif.get_ifd(0x8825)[1] = "N-SecretPlace"
    raw = (
        plain("red", kind="JPEG", exif=exif, comment=b"SecretComment", icc_profile=b"SecretProfile")
        + b"<script>SecretTail</script>"
    )
    assert raw.count(b"Secret") == 5
    drawn = await pictures.redraw(raw)
    assert b"Secret" not in drawn
    image = opened(drawn)
    assert not image.getexif() and not {"exif", "icc_profile", "comment", "xmp"} & set(image.info)


async def test_it_stands_upright_as_a_viewer_shows_it() -> None:
    """A telephone writes the pixels as they lie on the sensor, and how to turn them in the metadata."""
    lying = Image.new("RGB", (200, 200), "white")
    lying.paste("red", (0, 0, 100, 200))
    turned = Image.Exif()
    turned[0x0112] = 6  # a quarter turn clockwise
    image = opened(await pictures.redraw(encoded(lying, "JPEG", exif=turned, quality=95)))
    assert near(image.getpixel((128, 40)), RED) and near(image.getpixel((128, 216)), WHITE)


async def test_the_middle_is_kept_and_what_is_clear_becomes_white() -> None:
    wide = Image.new("RGBA", (600, 200), (0, 0, 0, 0))
    wide.paste((255, 0, 0, 255), (200, 0, 300, 200))
    image = opened(await pictures.redraw(encoded(wide)))
    assert near(image.getpixel((60, 128)), RED) and near(image.getpixel((200, 128)), WHITE)


async def test_one_that_moves_stands_still() -> None:
    frames = [Image.new("RGB", (64, 64), color) for color in ("red", "blue", "green")]
    for kind in ("WEBP", "PNG"):
        moving = encoded(frames[0], kind, save_all=True, append_images=frames[1:], duration=100)
        assert getattr(opened(moving), "n_frames", 1) == 3
        image = opened(await pictures.redraw(moving))
        assert getattr(image, "n_frames", 1) == 1 and near(image.getpixel((9, 9)), RED)


@pytest.mark.parametrize(
    ("mode", "kind", "dark", "light"),
    [
        ("1", "PNG", 0, 255),
        ("L", "PNG", 60, 190),
        ("LA", "PNG", 60, 190),
        ("P", "PNG", 60, 190),
        ("RGBA", "PNG", 60, 190),
        # 16 bits per pixel: 257 steps where the others have one.
        ("I;16", "PNG", 60, 190),
        # What a printer mixes.
        ("CMYK", "JPEG", 60, 190),
    ],
)
async def test_other_kinds_of_pixels(mode: str, kind: str, dark: int, light: int) -> None:
    if mode == "I;16":
        row = b"".join((grey * 257).to_bytes(2, "little") for grey in [dark] * 45 + [light] * 45)
        sent = Image.frombytes(mode, (90, 40), row * 40)
    else:
        grey = Image.new("L", (90, 40), dark)
        grey.paste(light, (45, 0, 90, 40))
        sent = grey.convert(mode)
    raw = encoded(sent, kind)
    assert opened(raw).mode == mode
    image = opened(await pictures.redraw(raw))
    assert (image.size, image.mode) == ((256, 256), "RGB")
    assert near(image.getpixel((40, 128)), (dark,) * 3) and near(image.getpixel((216, 128)), (light,) * 3)


def _turned(kind: str, **options: object) -> bytes:
    lying = Image.new("RGB", (200, 200), "white")
    lying.paste("red", (0, 0, 100, 200))
    note = Image.Exif()
    note[0x0112] = 6
    return encoded(lying, kind, exif=note, **options)


def _with_texts() -> bytes:
    texts = PngInfo()
    texts.add_text("Title", "caf\u00e9")
    texts.add_text("Comment", "long " * 500, zip=True)
    texts.add_itxt("XML:com.adobe.xmp", '<x tiff:Orientation="6"/>', "zh", "\u6a19\u984c")
    return _turned("PNG", pnginfo=texts, icc_profile=b"a profile", dpi=(72, 72))


_WRITTEN: dict[str, bytes] = {
    "png": _turned("PNG"),
    "png with texts": _with_texts(),
    "webp": _turned("WEBP", quality=95),
    "webp without loss": _turned("WEBP", lossless=True),
    "jpeg": _turned("JPEG", quality=95),
    "jpeg in steps": _turned("JPEG", quality=95, progressive=True),
    # Some phones hang a second picture on, a small or a deeper one.
    "two in one jpeg": _turned("MPO", save_all=True, append_images=[Image.new("RGB", (200, 200), "blue")]),
}


@pytest.mark.parametrize("what", _WRITTEN)
async def test_as_cameras_and_programs_write_them(what: str) -> None:
    """Each needs another part of Pillow, which can only be there if it was loaded before the worker was shut in."""
    image = opened(await pictures.redraw(_WRITTEN[what]))
    assert near(image.getpixel((128, 40)), RED) and near(image.getpixel((128, 216)), WHITE)


_SVG = b'<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><script>alert(1)</script></svg>'
_NONE: dict[str, bytes] = {
    "nothing": b"",
    "text": b"hello",
    "svg": _SVG,
    "svg, called xml": b'<?xml version="1.0"?>' + _SVG,
    "html": b"<!doctype html><img src=x onerror=alert(1)>",
    "gif": encoded(Image.new("P", (9, 9)), "GIF"),
    "bmp": encoded(Image.new("RGB", (9, 9)), "BMP"),
    "tiff": encoded(Image.new("RGB", (9, 9)), "TIFF"),
    "ico": encoded(Image.new("RGB", (32, 32)), "ICO"),
    "pdf": encoded(Image.new("RGB", (9, 9)), "PDF"),
    "postscript": b"%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 9 9\n",
    "cut in the middle": encoded(Image.effect_noise((256, 256), 90))[:20_000],
    "only the first bytes of a png": b"\x89PNG\r\n\x1a\n",
    "jpeg without an end": plain(kind="JPEG")[:400],
    # A few hundred bytes that ask for gigabytes.
    "a claim of 2.5 thousand million pixels": png_that_says(50_000, 50_000),
    "a webp that claims 16383 x 16383": b"RIFF\x1e\0\0\0WEBPVP8L\x11\0\0\0\x2f\xff\xbf\xff\x0f" + bytes(13),
    "many pixels in few bytes": plain(size=(1025, 1024)),
    "no pixels": png_that_says(0, 0),
}


@pytest.mark.parametrize("what", _NONE)
async def test_what_is_no_picture_is_refused(what: str) -> None:
    async with refused(Code.INVALID_PICTURE) as caught:
        await pictures.redraw(_NONE[what])
    assert "PNG, JPEG or WebP, at most 1,024 x 1,024 pixels" in caught.error.message


async def test_the_largest_that_is_taken() -> None:
    """1024 x 1024 pixels; and 256 x 256 of pure noise with transparency, the most bytes the page can send."""
    assert opened(await pictures.redraw(plain(size=(1024, 1024)))).size == (256, 256)
    noise = encoded(Image.frombytes("RGBA", (256, 256), os.urandom(256 * 256 * 4)))
    assert 256 * 1024 < len(noise) < pictures.MAX_BYTES
    # What is kept is far smaller, also then.
    assert len(await pictures.redraw(noise)) < 100_000


async def test_one_that_keeps_the_processor_busy_is_stopped_soon(caplog: pytest.LogCaptureFixture) -> None:
    """Each scan of a progressive JPEG goes over the whole picture, and one that changes nothing takes a dozen bytes."""
    short = encoded(Image.new("L", (1024, 1024), 128), "JPEG", progressive=True)
    scan = short[short.rindex(b"\xff\xda") : -2]
    slow = short[:-2] + scan * ((pictures.MAX_BYTES - len(short)) // len(scan)) + b"\xff\xd9"
    before = resource.getrusage(resource.RUSAGE_CHILDREN)
    async with refused(Code.INVALID_PICTURE):
        await pictures.redraw(slow)
    after = resource.getrusage(resource.RUSAGE_CHILDREN)
    assert after.ru_utime + after.ru_stime - before.ru_utime - before.ru_stime < 3
    assert "ended its worker with signal" in caplog.text


def _worker(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, code: str) -> None:
    file = tmp_path / "worker.py"
    file.write_text(code)
    monkeypatch.setattr(pictures, "_WORKER", file)


async def test_one_that_never_ends_is_stopped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    pid = tmp_path / "pid"
    _worker(tmp_path, monkeypatch, f"import os, time\nopen({str(pid)!r}, 'w').write(str(os.getpid()))\ntime.sleep(60)")
    monkeypatch.setattr(pictures, "SECONDS", 1.0)
    async with refused(Code.INVALID_PICTURE):
        await pictures.redraw(b"x" * 300_000)
    with pytest.raises(ProcessLookupError):
        os.kill(int(pid.read_text()), 0)
    assert "took longer" in caplog.text


@pytest.mark.parametrize("where", [1, 2])
async def test_one_that_talks_without_end_fills_no_memory(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, where: int) -> None:
    """It says itself how much it could get rid of; the backend's memory has no limit of its own."""
    told = tmp_path / "told"
    code = f"""import os
sent = 0
while True:
    sent += os.write({where}, bytes(65536))
    open({str(told)!r}, 'w').write(str(sent))"""
    _worker(tmp_path, monkeypatch, code)
    monkeypatch.setattr(pictures, "SECONDS", 1.5)
    before = len(os.listdir("/dev/fd"))
    async with refused(Code.INVALID_PICTURE):
        await pictures.redraw(plain())
    assert pictures.MAX_BYTES < int(told.read_text()) < 4 * pictures.MAX_BYTES
    # And leaves nothing open.
    await asyncio.sleep(0.05)
    assert len(os.listdir("/dev/fd")) == before


async def test_one_whose_pipes_close_first_may_still_end_by_itself(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    code = "import os, time\nos.write(1, b'drawn')\nos.close(1)\nos.close(2)\ntime.sleep(0.3)\nos._exit(0)"
    _worker(tmp_path, monkeypatch, code)
    assert await pictures.redraw(plain()) == b"drawn"


async def test_a_caller_who_leaves_takes_the_worker_along(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    pid = tmp_path / "pid"
    _worker(tmp_path, monkeypatch, f"import os, time\nopen({str(pid)!r}, 'w').write(str(os.getpid()))\ntime.sleep(60)")
    drawing = asyncio.create_task(pictures.redraw(b"x"))
    async with asyncio.timeout(10):
        while not (pid.exists() and pid.read_text()):  # noqa: ASYNC110
            await asyncio.sleep(0.02)
    drawing.cancel()
    with pytest.raises(asyncio.CancelledError):
        await drawing
    with pytest.raises(ProcessLookupError):
        os.kill(int(pid.read_text()), 0)


async def test_a_decoder_that_breaks_is_a_refusal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    _worker(tmp_path, monkeypatch, "import os, signal\nos.kill(os.getpid(), signal.SIGKILL)")
    async with refused(Code.INVALID_PICTURE):
        await pictures.redraw(plain())
    assert "signal 9" in caplog.text


async def test_a_fault_of_ours_is_not_blamed_on_the_picture(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _worker(tmp_path, monkeypatch, "raise SystemExit('no such library')")
    with pytest.raises(RuntimeError, match="no such library"):
        await pictures.redraw(plain())


# What somebody would try who has taken over a decoder: every way to something that is not in the worker itself.
_LOOK_AROUND = """
import ctypes, json, os, socket, subprocess, sys
def look(try_it):
    try: return repr(try_it())
    except OSError as error: return type(error).__name__
def memory(pid):
    here = ctypes.create_string_buffer(8)
    class Piece(ctypes.Structure): _fields_ = [('at', ctypes.c_void_p), ('long', ctypes.c_size_t)]
    mine, theirs = Piece(ctypes.addressof(here), 8), Piece(PLACE, 8)
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.process_vm_readv(pid, ctypes.byref(mine), 1, ctypes.byref(theirs), 1, 0) < 0: raise OSError(ctypes.get_errno())
    return here.raw
ways = {
    'a file': lambda: open(FILE).read(),
    'a connection': lambda: socket.socket(),
    'a program': lambda: subprocess.run([sys.executable, '-c', '']),
    'a copy of itself': lambda: os.fork() or os._exit(0),
}
if sys.platform == 'linux':
    parent = os.getppid()
    ways |= {
        "the backend's environment": lambda: open(f'/proc/{parent}/environ', 'rb').read(),
        "the backend's memory": lambda: memory(parent),
    }
"""


async def test_whoever_takes_over_the_decoder_can_open_nothing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    secret = tmp_path / "client.pem"
    secret.write_text("a-secret")
    code = f"""FILE, PLACE = {str(secret)!r}, 0
{_LOOK_AROUND}
sys.path.insert(0, {str(Path(pictures.__file__).parent)!r})
import picture_worker
picture_worker.redraw = lambda raw: json.dumps({{name: look(way) for name, way in ways.items()}}).encode()
sys.exit(picture_worker.main())"""
    _worker(tmp_path, monkeypatch, code)
    found = json.loads(await pictures.redraw(b"x"))
    assert len(found) >= 4 and set(found.values()) <= {"OSError", "BlockingIOError", "PermissionError"}, found


def _kernel_closes_memory() -> bool:
    """Ubuntu and others let no child read its parent's memory, whatever we do."""
    scope = Path("/proc/sys/kernel/yama/ptrace_scope")
    return scope.exists() and scope.read_text().strip() != "0"


@pytest.mark.skipif(sys.platform != "linux", reason="/proc is Linux's")
@pytest.mark.parametrize("kept_out", [False, True])
def test_the_backend_shows_its_children_nothing(kept_out: bool) -> None:
    """Also to one that was not shut in, such as a decoder that breaks out earlier than we think."""
    child = f"FILE = '/dev/null'\nPLACE = int(sys.argv[1])\n{_LOOK_AROUND}"
    child = "import sys\n" + child + "print(json.dumps({name: look(ways[name]) for name in ways if 'backend' in name}))"
    parent = f"""import ctypes, subprocess, sys
from app import pictures
{"pictures.keep_out()" if kept_out else ""}
secret = ctypes.create_string_buffer(b'a-secret')
subprocess.run([sys.executable, '-c', {child!r}, str(ctypes.addressof(secret))], check=True)"""
    done = subprocess.run(
        [sys.executable, "-c", parent], capture_output=True, text=True, check=True, env=os.environ | {"YANSHU_X": "a-secret"}
    )
    found = json.loads(done.stdout)
    assert len(found) == 2
    for way, answer in found.items():
        closed = kept_out or ("memory" in way and _kernel_closes_memory())
        assert (answer in ("PermissionError", "OSError")) if closed else ("a-secret" in answer), way


def test_the_health_check_carries_no_secret() -> None:
    """It runs beside the worker, as the same user, every few seconds, and is not the backend: nothing closes its memory."""
    file = Path(pictures.__file__).parents[1] / "Dockerfile"
    if not file.exists():
        pytest.skip("not in the image")
    (check,) = [line for line in file.read_text().splitlines() if line.strip().startswith("CMD ")]
    assert json.loads(check.strip().removeprefix("CMD "))[:3] == ["env", "-i", "/opt/venv/bin/python"]


async def test_the_worker_gets_no_secret_and_few_rights(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("YANSHU_SECRET_KEY", "a-secret")
    code = f"""import os, sys
sys.path.insert(0, {str(Path(pictures.__file__).parent)!r})
import picture_worker, resource
picture_worker.redraw = lambda raw: repr((
    [name for name in os.environ if 'YANSHU' in name], 'app' in sys.modules, sys.flags.isolated,
    [resource.getrlimit(getattr(resource, name))[0] for name in ('RLIMIT_CPU', 'RLIMIT_FSIZE', 'RLIMIT_CORE')],
    resource.getrlimit(resource.RLIMIT_AS)[0] if sys.platform == 'linux' else 536870912,
)).encode()
sys.exit(picture_worker.main())"""
    _worker(tmp_path, monkeypatch, code)
    assert (await pictures.redraw(b"x")).decode() == "([], False, 1, [2, 0, 0], 536870912)"


async def test_not_more_than_two_at_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Each leaves a file while it runs and says how many it saw."""
    code = f"""import os, pathlib, sys, time
here = pathlib.Path({str(tmp_path)!r}) / f'run-{{os.getpid()}}'
here.touch(); time.sleep(0.3)
sys.stdout.write(str(len(list(here.parent.glob('run-*'))))); here.unlink()"""
    _worker(tmp_path, monkeypatch, code)
    seen = await asyncio.gather(*(pictures.redraw(b"x") for _ in range(6)))
    assert max(int(count) for count in seen) == 2


async def test_the_event_loop_goes_on_meanwhile() -> None:
    turns = 0

    async def turn() -> None:
        nonlocal turns
        while True:
            turns += 1
            await asyncio.sleep(0.005)

    turning = asyncio.create_task(turn())
    await pictures.redraw(encoded(Image.frombytes("RGBA", (256, 256), os.urandom(256 * 256 * 4))))
    turning.cancel()
    assert turns > 5


def test_the_worker_stands_alone() -> None:
    """It runs with `-I`, so a line that imports from the application would end every upload."""
    source = (Path(pictures.__file__).with_name("picture_worker.py")).read_text()
    assert "import app" not in source and "from app" not in source and sys.executable
