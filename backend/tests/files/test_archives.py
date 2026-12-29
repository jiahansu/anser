"""A project packed whole, with the folder of its agents' keys: refused by the names in it (section 13)."""

import gzip
import io
import subprocess
import tarfile
import zipfile
from pathlib import Path

import pytest

from app.models import Group
from app.services import archives, key_file
from app.settings import Settings
from tests.files.conftest import Shell, stored
from tests.support import TestAgent, World

KEY = ".anser/k7q4m2x9bx6t/agent.key"
OLD = f"{key_file.EARLIER}/k7q4m2x9bx6t/agent.key"
# Names and texts that only look like it.
HARMLESS = {
    "docs/key files.md": b"They lie in .anser/ of the project: .anser/<name>/agent.key\n" * 40,
    "my.anser/a.txt": b"x",
    f"my{key_file.EARLIER}/a.txt": b"x",
}


def zipped(names: list[str], how: int = zipfile.ZIP_DEFLATED) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", how) as archive:
        for name, data in HARMLESS.items():
            archive.writestr(name, data)
        for name in names:
            archive.writestr(name, b"line\n")
    return out.getvalue()


def tarred(names: list[str], form: int = tarfile.PAX_FORMAT) -> bytes:
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w", format=form) as archive:
        for name, data in [*HARMLESS.items(), *((name, b"line\n") for name in names)]:
            entry = tarfile.TarInfo(name)
            entry.size = len(data)
            archive.addfile(entry, io.BytesIO(data))
    return out.getvalue()


def holds(data: bytes, step: int) -> bool:
    archive = archives.Archive()
    for at in range(0, len(data), step):
        archive.feed(data[at : at + step])
    return archive.holds_keys


# Capitals too: where a file system ignores them, `.Anser` is that folder.
@pytest.mark.parametrize("key", [KEY, OLD, KEY.replace("anser", "Anser")])
@pytest.mark.parametrize("step", [1, 511, 65536])
def test_a_folder_of_keys_is_found_whatever_the_pieces(step: int, key: str) -> None:
    for top in ("", "app/", "專案 one/", "a" * 120 + "/"):
        packed = {
            "zip": zipped([top + key]),
            "zip, stored": zipped([top + key], zipfile.ZIP_STORED),
            "tar": tarred([top + key]),
            "tar, old form": tarred([top + key], tarfile.USTAR_FORMAT),
            "tar, GNU": tarred([top + key], tarfile.GNU_FORMAT),
            "tgz": gzip.compress(tarred([top + key])),
        }
        assert [form for form, data in packed.items() if not holds(data, step)] == [], top
    none = [
        zipped([]),
        zipped([], zipfile.ZIP_STORED),
        tarred([]),
        gzip.compress(tarred([])),
        b".anser/ is a folder",
        b"PK",
        b"",
    ]
    assert not any(holds(data, step) for data in none)


@pytest.mark.parametrize("command", ["tar -czf - app", "tar -cf - app", "tar -czf - -C app .", "zip -qr - app"])
def test_as_the_programs_of_this_computer_pack_it(tmp_path: Path, command: str) -> None:
    file = tmp_path / "app" / KEY
    file.parent.mkdir(parents=True)
    file.write_text("line\n")
    packed = subprocess.run(command.split(), cwd=tmp_path, capture_output=True, check=False)
    if packed.returncode:
        pytest.skip(packed.stderr.decode())
    assert holds(packed.stdout, 65536)


def test_what_unfolds_without_end_is_given_up() -> None:
    bomb = gzip.compress(bytes(archives._UNFOLDED + 1024), 1)
    archive = archives.Archive()
    archive.feed(bomb + gzip.compress(tarred([KEY])))
    assert not archive.holds_keys and archive._left <= 0 and len(archive._rest) < 2 * archives._BLOCK
    broken = archives.Archive()
    broken.feed(b"\x1f\x8b" + b"no gzip" * 10)
    broken.feed(tarred([KEY]))
    assert not broken.holds_keys


async def test_the_hub_refuses_it(shell: Shell, world: World, settings: Settings, group: Group, agent: TestAgent) -> None:
    for name, data in {"project.tgz": gzip.compress(tarred([f"app/{KEY}"])), "project.zip": zipped([OLD])}.items():
        answer = await shell.put(await shell.share(agent, group, data, name=name), data)
        said = answer.json()["error"]
        assert (answer.status_code, said["code"]) == (422, "SECRET_IN_MESSAGE") and "git archive" in said["message"]
        assert stored(settings) == [] and await shell.messages() == []
    clean = zipped([])
    assert (await shell.put(await shell.share(agent, group, clean, name="project.zip"), clean)).status_code == 201
