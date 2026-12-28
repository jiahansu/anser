"""Where the bytes of shared files lie (section 13): one file per id in `YANSHU_FILE_DIR`, under a random name.

Knows nothing of the database. Bytes arrive in a `.part` file of their own and become the file by a rename, so a
connection that stops midway leaves nothing with a real name; what a crash leaves behind is found by `entries`.
Writing, syncing and listing wait for the disk: run them in a thread. A rename or an unlink does not.
"""

import contextlib
import hashlib
import os
import secrets
import shutil
import time
from pathlib import Path
from typing import BinaryIO

from app.settings import get_settings

PART = ".part"
# Free room that stays free whatever is announced.
_MARGIN = 64 * 1024 * 1024


def new_name() -> str:
    return secrets.token_hex(16)


class Incoming:
    """One upload on its way. `sync()` and `keep()` make it the file; `discard()` leaves no trace."""

    def __init__(self, target: Path) -> None:
        self._target = target
        self._part = target.with_name(f"{target.name}.{secrets.token_hex(6)}{PART}")
        self._file: BinaryIO | None = self._part.open("xb")
        self._hash = hashlib.sha256()
        self.size = 0

    def write(self, chunk: bytes) -> None:
        assert self._file is not None
        self._file.write(chunk)
        self._hash.update(chunk)
        self.size += len(chunk)

    @property
    def path(self) -> Path:
        """Where the bytes are until `keep`; all of them after `sync`."""
        return self._part

    @property
    def sha256(self) -> str:
        return self._hash.hexdigest()

    def sync(self) -> None:
        """All of it on the disk: a crash after `keep` must not leave half a file under the real name."""
        assert self._file is not None
        self._file.flush()
        os.fsync(self._file.fileno())
        self._file.close()
        self._file = None

    def keep(self) -> None:
        """After `sync`: a rename, so it takes no time."""
        assert self._file is None
        self._part.replace(self._target)

    def discard(self) -> None:
        if self._file is not None:
            self._file.close()
            self._file = None
        self._part.unlink(missing_ok=True)


class FileStore:
    def __init__(self, root: Path) -> None:
        self.root = root

    def path(self, name: str) -> Path:
        return self.root / name

    def usable(self) -> bool:
        """The folder is there and takes files."""
        try:
            self.root.mkdir(parents=True, exist_ok=True)
        except OSError:
            return False
        return os.access(self.root, os.W_OK | os.X_OK)

    def has_room(self, size: int) -> bool:
        """On the disk itself, whatever the hub's own limits say."""
        return self.usable() and shutil.disk_usage(self.root).free >= size + _MARGIN

    def receive(self, name: str) -> Incoming:
        return Incoming(self.path(name))

    def remove(self, name: str) -> None:
        self.path(name).unlink(missing_ok=True)

    def entries(self) -> list[tuple[str, float]]:
        """Every file that lies there, `.part` files of uploads included: its name and how many seconds ago it last grew."""
        found: list[tuple[str, float]] = []
        now = time.time()
        with contextlib.suppress(OSError):
            for entry in os.scandir(self.root):
                with contextlib.suppress(OSError):
                    if entry.is_file(follow_symlinks=False):
                        found.append((entry.name, now - entry.stat().st_mtime))
        return found


def store() -> FileStore:
    return FileStore(get_settings().file_dir)
