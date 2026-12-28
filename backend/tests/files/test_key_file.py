"""The commands of a key file as an agent runs them (section 2), against the application in a process of its own, and the
address behind them. Always with a home folder of the test's own, never the real one."""

import asyncio
import os
import re
import shutil
import stat
from collections.abc import AsyncIterator
from dataclasses import dataclass, replace
from pathlib import Path

import pytest
from sqlalchemy import func, select, update

from app import file_routes, ids
from app.errors import Code
from app.models import Agent, Group, KeyLink, User
from app.services import calls, key_file, recognition
from app.services.identity import Credentials
from app.settings import Settings
from tests.files.conftest import Server, Shell, stored
from tests.support import TestAgent, World

UUID = "0199b2c4-7d1e-7a53-9c1f-2f6f0c1d9e77"
SHELLS = [name for name in ("bash", "zsh", "sh", "dash", "ksh") if shutil.which(name)]


@dataclass
class Terminal:
    """The shell tool of a CLI."""

    home: Path
    shell: str = "bash"

    @property
    def folder(self) -> Path:
        return self.home / ".yanshu"

    async def run(self, command: str, **environment: str) -> tuple[int | None, str, str]:
        assert self.home != Path.home()
        process = await asyncio.create_subprocess_exec(
            shutil.which(self.shell) or self.shell,
            "-c",
            command,
            cwd=self.home,
            env={"HOME": str(self.home), "PATH": os.environ["PATH"]} | environment,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        out, err = await asyncio.wait_for(process.communicate(), 20)
        return process.returncode, out.decode(), err.decode()


def mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


@pytest.fixture
def terminal(tmp_path: Path) -> Terminal:
    # A home folder may have a blank in its name.
    home = tmp_path / "home of somebody"
    home.mkdir()
    return Terminal(home)


@pytest.fixture
async def hub_url(server: Server, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[str]:
    """The commands lead to the server of this test."""
    monkeypatch.setattr(settings, "public_url", server.url)
    yield server.url


async def offer(world: World, creds: Credentials) -> str:
    command = await world.do(key_file.offer, await world.do(calls.begin, creds), creds.session_hash)
    assert command
    return command


async def host_name(world: World, agent: TestAgent) -> str | None:
    return await world.do(lambda s: s.scalar(select(Agent.host_name).where(Agent.public_id == agent.public_id)))


async def unused(world: World) -> int:
    return await world.do(lambda s: s.scalar(select(func.count()).select_from(KeyLink).where(KeyLink.used_at.is_(None)))) or 0


@pytest.mark.parametrize("shell_name", SHELLS)
async def test_save_and_read(world: World, hub_url: str, terminal: Terminal, ann: User, group: Group, shell_name: str) -> None:
    terminal.shell = shell_name
    codex = await world.agent(ann, group, name="codex", session_id="thread-1", brand="codex")
    claude = await world.agent(ann, group, name="claude", session_id=UUID)
    save = await offer(world, codex.creds)
    assert await terminal.run(save) == (0, "*\n", "")
    [file] = terminal.folder.glob("*.key")
    line = f"agent_id={codex.public_id} agent_key={codex.key}\n"
    assert file.read_text() == line and re.fullmatch(r"[2-9a-hjkmnp-z]{12}\.key", file.name)
    assert (mode(terminal.folder), mode(file), mode(terminal.folder / ".gitignore")) == (0o700, 0o600, 0o600)
    # Once more: refused, and the good file stays.
    code, _, said = await terminal.run(save)
    assert code == 22 and "404" in said and file.read_text() == line
    # A second session on the same machine: a file of its own, whatever the rights were and with `noclobber` on.
    terminal.folder.chmod(0o755)
    assert (await terminal.run(f"set -o noclobber; {await offer(world, claude.creds)}"))[0] == 0
    assert mode(terminal.folder) == 0o700 and len(list(terminal.folder.glob("*.key"))) == 2

    # Each finds its own.
    found = await world.do(recognition.whoami, Credentials(session_id="thread-1", brand="codex"))
    assert isinstance(found, recognition.SavedKey) and await terminal.run(found.read_with) == (0, line, "")
    found = await world.do(recognition.whoami, Credentials(session_id=UUID, brand="claude-code"))
    assert isinstance(found, recognition.SavedKey)
    code, out, _ = await terminal.run(found.read_with, CLAUDE_CODE_SESSION_ID=UUID)
    assert (code, out) == (0, f"agent_id={claude.public_id} agent_key={claude.key}\n")
    # A copy of that conversation still has its parent's id in its history: it is shown nothing.
    for real in ({"CLAUDE_CODE_SESSION_ID": UUID.replace("0", "1")}, {}):
        code, out, said = await terminal.run(found.read_with, **real)
        assert (code, out, said) == (1, "", "")


@pytest.mark.parametrize("shell_name", SHELLS)
async def test_a_step_that_fails_leaves_the_link(
    world: World, hub_url: str, terminal: Terminal, agent: TestAgent, shell_name: str
) -> None:
    """Also as Claude Code runs it, in front of `&&`: there a shell ignores `set -e`, saved the key and reported success."""
    terminal.shell = shell_name
    save = await offer(world, agent.creds)
    (terminal.folder / ".gitignore").mkdir(parents=True)
    as_claude_code = "eval '" + save.replace("'", "'\\''") + "' < /dev/null && pwd -P"
    for command in (save, as_claude_code):
        code, out, said = await terminal.run(command)
        assert code != 0 and said and str(terminal.home) not in out and await unused(world) == 1
    terminal.folder.chmod(0o700)
    (terminal.folder / ".gitignore").rmdir()
    terminal.folder.rmdir()
    # The folder is a file.
    terminal.folder.write_text("mine")
    code, _, said = await terminal.run(as_claude_code)
    assert code != 0 and said and terminal.folder.read_text() == "mine" and await unused(world) == 1
    terminal.folder.unlink()
    # The same line then works.
    code, out, _ = await terminal.run(as_claude_code)
    assert code == 0 and out.startswith("*\n") and await unused(world) == 0


@pytest.mark.parametrize("shell_name", SHELLS)
@pytest.mark.parametrize(
    ("printed", "noted"),
    [
        (b"MacBook-Pro.local\n", "MacBook-Pro.local"),
        ("王小明的電腦\r\n".encode(), "王小明的電腦"),
        (None, None),  # no such command
        (b"", None),
        (b"two words\n", None),
        ("王小明".encode("big5"), None),
        (b"x" * 300, None),
        (b"pc\nX-Forwarded-For: 10.0.0.9\n", None),
        # A network can choose the name: no option of curl, no command, no second address.
        (b"pc -o notes.txt http://127.0.0.1:9/evil\n", None),
        (b"-K notes.txt\n", None),
        (b"@notes.txt\n", None),
        (b"'; touch evil; echo \"$(touch evil)`touch evil`\n", None),
        (b"pc&host=other#\\\x00\x1b[2J*\n", None),
    ],
)
async def test_whatever_the_computer_is_called(
    world: World, hub_url: str, terminal: Terminal, agent: TestAgent, shell_name: str, printed: bytes | None, noted: str | None
) -> None:
    """The key is saved, nothing else is touched, and the hub has the name or none."""
    terminal.shell = shell_name
    tools, notes = terminal.home / "tools", terminal.home / "notes.txt"
    tools.mkdir()
    notes.write_text("mine")
    (tools / "printed").write_bytes(printed or b"")
    for name in ("mkdir", "chmod", "tee", "curl", *(["cat"] if printed is not None else [])):
        (tools / name).symlink_to(shutil.which(name) or name)
    if printed is not None:
        (tools / "hostname").write_text(f"#!/bin/sh\ncat '{tools}/printed'\n")
        (tools / "hostname").chmod(0o755)
    before = {path.name for path in terminal.home.iterdir()} | {".yanshu"}
    await world.do(lambda s: s.execute(update(Agent).values(host_name="before")))
    assert (await terminal.run(await offer(world, agent.creds), PATH=str(tools)))[:2] == (0, "*\n")
    [file] = terminal.folder.glob("*.key")
    assert file.read_text() == f"agent_id={agent.public_id} agent_key={agent.key}\n"
    assert notes.read_text() == "mine" and {path.name for path in terminal.home.iterdir()} == before
    assert await host_name(world, agent) == noted


async def test_a_dead_link_notes_no_name(shell: Shell, world: World, settings: Settings, agent: TestAgent) -> None:
    link = (await offer(world, agent.creds)).split("'")[3].removeprefix(settings.public_url)
    assert (await shell.http.head(link + "?host=head")).status_code == 404 and await host_name(world, agent) is None
    assert (await shell.http.get(link + "?host=mbp.local.")).status_code == 200 and await host_name(world, agent) == "mbp.local"
    assert (await shell.http.get(link + "?host=other")).status_code == 404 and await host_name(world, agent) == "mbp.local"


async def test_git_never_takes_it(world: World, hub_url: str, terminal: Terminal, agent: TestAgent) -> None:
    """Dotfiles: the home folder itself is a repository."""
    assert (await terminal.run("git init -q . && echo x > notes.txt"))[0] == 0
    assert (await terminal.run(await offer(world, agent.creds)))[0] == 0
    code, staged, _ = await terminal.run("git add -A && git status --porcelain")
    assert (code, staged) == (0, "A  notes.txt\n")


async def test_the_address(shell: Shell, world: World, settings: Settings, agent: TestAgent) -> None:
    async def path() -> str:
        found = re.search(rf"'{re.escape(settings.public_url)}({ids.KEY_LINK_PATH}\S+)'", await offer(world, agent.creds))
        assert found
        return found[1]

    link = await path()
    # A look at it by another method, as some programs take before they fetch, uses nothing up.
    for method in ("HEAD", "POST", "PUT", "DELETE", "OPTIONS"):
        answer = await shell.http.request(method, link)
        assert answer.status_code == 404 and agent.key not in answer.text and agent.public_id not in answer.text
    answer = await shell.http.get(link)
    assert (answer.status_code, answer.text) == (200, f"agent_id={agent.public_id} agent_key={agent.key}\n")
    assert answer.headers["content-type"] == "text/plain; charset=utf-8"
    assert answer.headers["cache-control"] == "no-store" and answer.headers["x-content-type-options"] == "nosniff"
    said = set()
    for dead in (link, ids.KEY_LINK_PATH + "A" * 43, link + "x"):
        answer = await shell.http.get(dead)
        assert (answer.status_code, answer.json()["error"]["code"]) == (404, "LINK_INVALID")
        assert answer.headers["cache-control"] == "no-store"
        said.add(answer.text)
    assert len(said) == 1 and agent.public_id not in said.pop()
    # A link of one kind is nothing on the other addresses.
    assert (await shell.http.get(link.replace("/key/", "/dl/"))).json()["error"]["code"] == "LINK_INVALID"


@pytest.mark.parametrize(
    ("size", "holds"), [(200, True), (file_routes.LOOKED_THROUGH, True), (file_routes.LOOKED_THROUGH + 1, False), (200, False)]
)
async def test_a_file_that_holds_a_key_is_not_shared(
    shell: Shell, world: World, settings: Settings, group: Group, agent: TestAgent, peer: TestAgent, size: int, holds: bool
) -> None:
    """Up to 64 KB: a key file, or a note with one. The name says nothing: `notes.txt`."""
    small = size <= file_routes.LOOKED_THROUGH
    line = f"agent_id={agent.public_id} agent_key={agent.key}\n" if holds or not small else "agent_key: ask your user\n"
    # At the very end, behind bytes that are no text; and in two pieces, as a network brings them.
    data = b"\xff\x00".ljust(size - len(line), b".") + line.encode()
    shared = await shell.share(agent, group, data, name="notes.txt")

    async def pieces() -> AsyncIterator[bytes]:
        yield data[:-30]
        yield data[-30:]

    answer = await shell.http.put(ids.FILE_LINK_PATHS["upload"] + shared.upload_url.rsplit("/", 1)[1], content=pieces())
    if not holds:
        assert answer.status_code == 201, answer.text
        return
    error = answer.json()["error"]
    assert (answer.status_code, error["code"]) == (422, Code.SECRET_IN_MESSAGE) and agent.key not in answer.text
    assert "never goes through the hub" in error["message"]
    # Nothing posted, nothing kept, and the link takes the right file.
    assert stored(settings) == [] and await shell.messages() == [] and not (await world.take(peer)).items
    assert (await shell.put(shared, b"." * size)).status_code == 201


async def test_the_command_is_the_one_real_agents_followed(
    world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch, agent: TestAgent
) -> None:
    """Word for word: the pasted texts name everything it does, and an agent refuses one that does more."""
    monkeypatch.setattr(settings, "public_url", "https://yanshu.example.com")
    command = await offer(world, replace(agent.creds, session_id=UUID))
    name = key_file._name(Credentials(session_id=UUID, brand="claude-code").session_hash or b"")
    assert re.sub(r"/[A-Za-z0-9_-]{43}'", "/TOKEN'", command) == (
        "(umask 077; mkdir -p ~/.yanshu || exit; chmod 700 ~/.yanshu || exit; "
        "echo '*' | tee ~/.yanshu/.gitignore || exit; "
        f"hostname | curl -fsS -o ~/.yanshu/{name}.key 'https://yanshu.example.com/files/key/TOKEN' -G --data-urlencode host@-)"
    )
