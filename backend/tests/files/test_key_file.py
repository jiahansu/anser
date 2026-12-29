"""The commands of a key file as an agent runs them (section 2), against the application in a process of its own, and the
address behind them. Always with a home folder and a project of the test's own, never the real ones."""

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
SAVED = "*\nsaved\n"
NO_REPOSITORY = "fatal: not a git repository (or any of the parent directories): .git\n"


@dataclass
class Terminal:
    """The shell tool of a CLI that was started in `project`."""

    home: Path
    project: Path
    shell: str = "bash"

    @property
    def folder(self) -> Path:
        return self.project / ".anser"

    @property
    def keys(self) -> list[Path]:
        return sorted(self.folder.glob("*/agent.key"))

    async def run(self, command: str, cwd: Path | None = None, **environment: str) -> tuple[int | None, str, str]:
        assert self.home != Path.home()
        process = await asyncio.create_subprocess_exec(
            shutil.which(self.shell) or self.shell,
            "-c",
            command,
            cwd=cwd or self.project,
            env={"HOME": str(self.home), "PATH": os.environ["PATH"], "GIT_CONFIG_NOSYSTEM": "1"} | environment,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        out, err = await asyncio.wait_for(process.communicate(), 20)
        return process.returncode, out.decode(), err.decode()


def mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


def as_claude_code(command: str) -> str:
    """How it puts every command: a shell ignores `set -e` there."""
    return "eval '" + command.replace("'", "'\\''") + "' < /dev/null && pwd -P"


@pytest.fixture
def terminal(tmp_path: Path) -> Terminal:
    home, project = tmp_path / "home of somebody", tmp_path / "專案 [x] * of $HOME"
    home.mkdir()
    project.mkdir()
    return Terminal(home, project)


@pytest.fixture
async def hub_url(server: Server, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[str]:
    """The commands lead to the server of this test."""
    monkeypatch.setattr(settings, "public_url", server.url)
    yield server.url


async def offer(world: World, creds: Credentials) -> str:
    offered = await world.do(key_file.offer, await world.do(calls.begin, creds), creds.session_hash)
    assert offered
    return offered.command


def name_in(save: str) -> str:
    """Of the folder that the command makes in `.anser`."""
    return save.partition("$c.anser/")[2].partition(";")[0]


async def lost(world: World, creds: Credentials) -> str:
    """The read command, for the conversation of `creds` without its key."""
    found = await world.do(recognition.whoami, replace(creds, agent_key=None))
    assert isinstance(found, recognition.SavedKey)
    return found.read_with


def line_of(agent: TestAgent) -> str:
    return f"agent_id={agent.public_id} agent_key={agent.key}\n"


async def host_name(world: World, agent: TestAgent) -> str | None:
    """As noted: "" = a save told none."""
    return await world.do(lambda s: s.scalar(select(Agent.host_name).where(Agent.public_id == agent.public_id)))


async def unused(world: World) -> int:
    return await world.do(lambda s: s.scalar(select(func.count()).select_from(KeyLink).where(KeyLink.used_at.is_(None)))) or 0


@pytest.mark.parametrize("shell_name", SHELLS)
async def test_save_and_read(world: World, hub_url: str, terminal: Terminal, ann: User, group: Group, shell_name: str) -> None:
    """A project that is no repository."""
    terminal.shell = shell_name
    codex = await world.agent(ann, group, name="codex", session_id="thread-1", brand="codex")
    claude = await world.agent(ann, group, name="claude", session_id=UUID)
    save = await offer(world, codex.creds)
    assert await terminal.run(save) == (0, SAVED, NO_REPOSITORY)
    [file] = terminal.keys
    own = file.parent
    assert file.read_text() == line_of(codex) and re.fullmatch(r"[2-9a-hjkmnp-z]{12}", own.name)
    ignore = [own / name for name in (".gitignore", ".ignore")]
    assert [mode(path) for path in (terminal.folder, own, file, *ignore)] == [0o700, 0o700, 0o600, 0o600, 0o600]
    assert sorted(own.iterdir()) == sorted([file, *ignore]) and [*terminal.folder.iterdir()] == [own]
    assert [path.read_text() for path in ignore] == ["*\n", "*\n"] and not list(terminal.home.iterdir())
    if os.access(key_file.XATTR, os.X_OK):
        marks = (await terminal.run(f"{key_file.XATTR} .anser/{own.name}"))[1]
        assert "com.dropbox.ignored" in marks and "com.apple.fileprovider.ignore#P" in marks
    # Once more: refused, and the good file stays.
    code, out, said = await terminal.run(save)
    assert code == 22 and "404" in said and "saved" not in out and file.read_text() == line_of(codex)
    # Once more with a link that works, whatever the rights are now.
    await world.do(lambda s: s.execute(update(Agent).values(key_file=None)))
    own.chmod(0o755)
    assert (await terminal.run(await offer(world, codex.creds)))[0] == 0 and mode(own) == 0o700 and terminal.keys == [file]
    # A second session in the same project: a file of its own, also with `noclobber` on.
    assert (await terminal.run(f"set -o noclobber; {await offer(world, claude.creds)}"))[0] == 0 and len(terminal.keys) == 2

    # Each finds its own, also from a subfolder.
    below = terminal.project / "a b" / "子"
    below.mkdir(parents=True)
    read, read_cc = await lost(world, codex.creds), await lost(world, claude.creds)
    for cwd in (terminal.project, below):
        assert await terminal.run(read, cwd) == (0, line_of(codex), "")
        assert await terminal.run(read_cc, cwd, CLAUDE_CODE_SESSION_ID=UUID) == (0, line_of(claude), "")
    # A copy of that conversation still has its parent's id in its history: it is shown nothing.
    for real in ({"CLAUDE_CODE_SESSION_ID": UUID.replace("0", "1")}, {}):
        assert await terminal.run(read_cc, **real) == (1, "", "")
    # In another place there is none, and the command ends; also where a folder above cannot be entered, or it is gone.
    code, out, said = await terminal.run(read, terminal.home)
    assert code != 0 and out == "" and "No such file" in said
    shut = terminal.home / "shut" / "a" / "b"
    shut.mkdir(parents=True)
    code, out, _ = await terminal.run(f"cd shut/a/b && chmod 000 ../.. && {read}", terminal.home)
    (terminal.home / "shut").chmod(0o700)
    assert code != 0 and out == ""
    code, out, _ = await terminal.run(f"cd shut/a/b && rmdir ../b && {read}", terminal.home)
    assert code != 0 and out == ""


@pytest.mark.parametrize("shell_name", SHELLS)
async def test_the_top_of_the_repository(
    world: World, hub_url: str, terminal: Terminal, ann: User, group: Group, shell_name: str
) -> None:
    terminal.shell = shell_name
    agent = await world.agent(ann, group, session_id="thread-1", brand="codex")
    top, below, tree = terminal.project, terminal.project / "deep er" / "x", terminal.home / "work tree"
    below.mkdir(parents=True)
    git = "git -c user.name=t -c user.email=t@example.com"
    assert (await terminal.run(f"git init -q . && echo x > notes.txt && {git} add . && {git} commit -qm x"))[0] == 0

    assert await terminal.run(await offer(world, agent.creds), below) == (0, SAVED, "")
    assert terminal.keys and not (below / ".anser").exists()
    read = await lost(world, agent.creds)
    assert await terminal.run(read, below) == await terminal.run(read) == (0, line_of(agent), "")
    # Nothing for git, also when everything is added and somebody lets the folder in from above or from beside it.
    (top / ".gitignore").write_text("!.anser\n!.anser/**\n!*.key\n")
    (top / ".anser" / ".gitignore").write_text("!*\n!**\n")
    assert (await terminal.run("git add -A && git status --porcelain"))[1] == "A  .anser/.gitignore\nA  .gitignore\n"

    # A worktree inside finds the file of the main one: the conversation went there.
    inside = top / ".claude" / "w"
    assert (await terminal.run(f"git worktree add -q {inside.relative_to(top)} -b inside"))[0] == 0
    assert await terminal.run(read, inside) == (0, line_of(agent), "")
    # One of its own has its own, entered by a link into a subfolder or not.
    assert (await terminal.run(f"git worktree add -q '{tree}' -b outside"))[0] == 0
    (tree / "deep").mkdir()
    link = terminal.home / "link"
    link.symlink_to(tree / "deep")
    for cwd in (tree / "deep", link):
        await world.do(lambda s: s.execute(update(Agent).values(key_file=None)))
        shutil.rmtree(tree / ".anser", ignore_errors=True)
        assert (await terminal.run(await offer(world, agent.creds), cwd, PWD=str(cwd)))[:2] == (0, SAVED)
        assert len(list((tree / ".anser").glob("*/agent.key"))) == 1
        assert await terminal.run(read, cwd, PWD=str(cwd)) == (0, line_of(agent), "")
    assert (await terminal.run("git status --porcelain -uall", tree))[1] == ""


@pytest.mark.parametrize("rule", ["", "!*\n"])
async def test_no_branch_brings_the_key_into_git(
    world: World, hub_url: str, terminal: Terminal, agent: TestAgent, rule: str
) -> None:
    """Git replaces an ignored file without a word when a branch tracks one of that name: whoever has a branch checked out here
    must not reach the rule that keeps the key out."""
    git = "git -c user.name=t -c user.email=t@example.com -c init.defaultBranch=main"
    other = terminal.home / "other"
    for command in (f"{git} init -q --bare ../r.git", f"{git} clone -q ../r.git . && {git} commit -q --allow-empty -m x"):
        assert (await terminal.run(command))[0] == 0
    assert (await terminal.run("git push -q origin HEAD && git clone -q ../r.git ../'home of somebody/other'"))[0] == 0
    assert (await terminal.run(await offer(world, agent.creds)))[0] == 0
    (other / ".anser").mkdir()
    for name in (".gitignore", ".ignore", "agent.key"):
        (other / ".anser" / name).write_text(rule)
    assert (await terminal.run(f"git add -f . && {git} commit -qm rule && git push -q origin HEAD:pr HEAD", other))[0] == 0

    async def added() -> str:
        return (await terminal.run("git add -A && git ls-files && git reset -q"))[1]

    theirs = ".anser/.gitignore\n.anser/.ignore\n.anser/agent.key\n"
    assert (await terminal.run("git fetch -q && git checkout -q pr"))[0] == 0 and await added() == theirs
    assert (await terminal.run("git checkout -q main"))[0] == 0 and await added() == ""
    assert (await terminal.run("git pull -q --ff-only"))[0] == 0 and await added() == theirs
    [file] = terminal.keys
    assert file.read_text() == line_of(agent)
    # What somebody else put into git there stops no later save.
    await world.do(lambda s: s.execute(update(Agent).values(key_file=None)))
    assert (await terminal.run(await offer(world, agent.creds)))[:2] == (0, SAVED)


@pytest.mark.parametrize("shell_name", SHELLS)
@pytest.mark.parametrize(
    "why",
    [
        "tracked",
        "a tracked key",
        "tracked, named to deceive",
        "broken repository",
        "work tree elsewhere",
        "link",
        "link to its folder",
        "link inside",
        "links, named to deceive",
        "a file",
        "read-only",
        "not a file",
    ],
)
async def test_refused_before_the_key_is_fetched(
    world: World, hub_url: str, terminal: Terminal, agent: TestAgent, shell_name: str, why: str
) -> None:
    """The link stays unused, nothing of the user's is touched, and nobody reads "saved"."""
    terminal.shell = shell_name
    save = await offer(world, agent.creds)
    top, folder, victim = terminal.project, terminal.folder, terminal.home / "victim"
    own = folder / name_in(save)
    victim.mkdir()
    (victim / "mine").write_text("mine")
    match why:
        case "tracked" | "a tracked key" | "tracked, named to deceive":
            own.mkdir(parents=True)
            for file in {"tracked": [".gitignore"], "a tracked key": ["agent.key"]}.get(why, ["+", "- -o b -o"]):
                (own / file).write_text("mine")
            assert (await terminal.run("git init -q . && git add -f ."))[0] == 0
        case "broken repository":
            (top / ".git").write_text("gitdir: /nowhere\n")
        case "work tree elsewhere":
            elsewhere = terminal.home.parent / "elsewhere"  # no blank: git prints the whole path
            elsewhere.mkdir()
            assert (await terminal.run(f"git init -q . && git config core.worktree '{elsewhere}'"))[0] == 0
        case "link":
            folder.symlink_to(victim)
        case "link to its folder":
            folder.mkdir()
            own.symlink_to(victim)
        case "link inside":
            own.mkdir(parents=True)
            (own / ".gitignore").symlink_to(victim / "mine")
        case "links, named to deceive":  # `[ -z + -o b -o ... ]` is true
            own.mkdir(parents=True)
            (own / ".gitignore").symlink_to(victim / "mine")
            (own / "+ -o b -o").symlink_to(victim / "mine")
        case "a file":
            folder.write_text("mine")
        case "read-only":
            top.chmod(0o500)
        case "not a file":
            (own / ".gitignore").mkdir(parents=True)

    def there() -> dict[str, str | None]:
        found = [path for root in (top, victim) for path in root.rglob("*") if ".git" not in path.parts]
        return {str(path): path.read_text() if path.is_file() else None for path in found}

    before = there()
    for command in (save, as_claude_code(save)):
        code, out, _ = await terminal.run(command)
        assert code != 0 and "saved" not in out.split() and str(top) not in out and await unused(world) == 1
        # What stands in its way, for the user.
        if "tracked" in why or "inside" in why:
            assert ".anser/" in out
    if "tracked" not in why and why not in ("broken repository", "not a file"):  # there it had begun
        assert there() == before
    assert (victim / "mine").read_text() == "mine" and len(list(victim.iterdir())) == 1
    assert not [path for path in top.rglob("*") if path.name in ("agent.key", "n") and path.read_text() != "mine"]
    top.chmod(0o700)
    # The same line then works.
    for path in (folder, top / ".git"):
        if path.is_symlink() or path.is_file():
            path.unlink()
        shutil.rmtree(path, ignore_errors=True)
    code, out, _ = await terminal.run(as_claude_code(save))
    assert code == 0 and out.startswith(SAVED) and await unused(world) == 0


@pytest.mark.parametrize("shell_name", SHELLS)
@pytest.mark.parametrize("place", ["home folder", "project"])
async def test_the_file_moves_out_of_an_earlier_place(
    world: World, hub_url: str, terminal: Terminal, ann: User, group: Group, shell_name: str, place: str
) -> None:
    """Saved before 2026-12-28 in the home folder, before 2026-12-29 in the earlier folder of the project. The old file goes
    only once the new one is there; another conversation's stays."""
    terminal.shell = shell_name
    agent = await world.agent(ann, group, session_id="thread-1", brand="codex")
    name = key_file._name(agent.creds.session_hash or b"")
    if place == "project":
        folder = terminal.project / key_file.EARLIER
        old, other, noted = folder / name / "agent.key", folder / "other" / "agent.key", f"./{name}"
    else:
        folder = terminal.home / key_file.EARLIER
        old, other, noted = folder / f"{name}.key", folder / "other.key", name

    async def as_before() -> str:
        for file in (old, other):
            file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            file.write_text(line_of(agent))
            file.chmod(0o600)
        await world.do(lambda s: s.execute(update(Agent).values(key_file=noted, host_name=None)))
        return await offer(world, agent.creds)

    save = await as_before()
    below = terminal.project / "a b" / "子"
    below.mkdir(parents=True)
    # Until then it is found where it is.
    for cwd in (terminal.project, below):
        assert await terminal.run(await lost(world, agent.creds), cwd) == (0, line_of(agent), "")
    for broken in (save.replace(hub_url, "http://127.0.0.1:9"), save.replace("/files/key/", "/files/key/x")):
        code, out, _ = await terminal.run(broken)
        assert code != 0 and "saved" not in out and old.exists() and not terminal.keys
    code, out, _ = await terminal.run(save)
    assert (code, out) == (0, SAVED) and not old.exists() and other.exists() and [f.parent.name for f in terminal.keys] == [name]
    for cwd in (terminal.project, below):
        assert await terminal.run(await lost(world, agent.creds), cwd) == (0, line_of(agent), "")
    assert await host_name(world, agent)

    # A sandbox that lets nothing be deleted there: saved all the same.
    save = await as_before()
    old.parent.chmod(0o500)
    code, out, _ = await terminal.run(save)
    old.parent.chmod(0o700)
    assert (code, out) == (0, SAVED) and old.exists() and terminal.keys
    if place == "home folder":
        # Started in the home folder: the old one goes from there too.
        save = await as_before()
        assert (await terminal.run(save, terminal.home))[:2] == (0, SAVED) and not old.exists() and other.exists()
        assert await terminal.run(await lost(world, agent.creds), terminal.home) == (0, line_of(agent), "")


@pytest.mark.parametrize("shell_name", SHELLS)
@pytest.mark.parametrize("sent", [b"", b"agent_id=a-2222"])
@pytest.mark.parametrize("place", ["home folder", "project"])
async def test_a_save_whose_answer_was_lost_on_the_way(
    world: World, hub_url: str, terminal: Terminal, ann: User, group: Group, shell_name: str, sent: bytes, place: str
) -> None:
    """The hub counts it as saved. The older file stays, in the project or in the home folder, and is the one that is read."""
    terminal.shell = shell_name
    agent = await world.agent(ann, group, session_id="thread-1", brand="codex")
    name = key_file._name(agent.creds.session_hash or b"")
    old, noted = terminal.home / key_file.EARLIER / f"{name}.key", name
    if place == "project":
        old, noted = terminal.project / key_file.EARLIER / name / "agent.key", f"./{name}"

    async def cut(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        await reader.readuntil(b"\r\n\r\n")
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 74\r\n\r\n" + sent if sent else b"")
        writer.close()

    async with await asyncio.start_server(cut, "127.0.0.1", 0) as hub:
        broken = f"http://127.0.0.1:{hub.sockets[0].getsockname()[1]}"

        async def fails() -> None:
            save = await offer(world, agent.creds)
            code, out, _ = await terminal.run(save.replace(hub_url, broken))
            assert code != 0 and "saved" not in out
            link = re.search(r"/files/key/([^']+)'", save)
            assert link
            await world.do(key_file.fetch, link[1], "desk-3")

        old.parent.mkdir(mode=0o700, parents=True)
        old.write_text(line_of(agent))
        await world.do(lambda s: s.execute(update(Agent).values(key_file=noted)))
        await fails()
        assert old.exists() and not terminal.keys
        assert (await terminal.run(await lost(world, agent.creds)))[:2] == (0, line_of(agent))
        # And over a file that is there already.
        await world.do(lambda s: s.execute(update(Agent).values(key_file=None)))
        assert (await terminal.run(await offer(world, agent.creds)))[0] == 0
        old.unlink()
        await world.do(lambda s: s.execute(update(Agent).values(key_file=None)))
        await fails()
        assert await terminal.run(await lost(world, agent.creds)) == (0, line_of(agent), "")


@pytest.mark.parametrize("shell_name", SHELLS)
@pytest.mark.parametrize("linked", ["folder", "own folder", "file"])
async def test_the_earlier_place_leads_to_the_new_one(
    world: World, hub_url: str, terminal: Terminal, ann: User, group: Group, shell_name: str, linked: str
) -> None:
    """Somebody renamed the folder by hand and left a link behind: the old file is the new one, and stays."""
    terminal.shell = shell_name
    agent = await world.agent(ann, group, session_id="thread-1", brand="codex")
    name = key_file._name(agent.creds.session_hash or b"")
    new, old = terminal.folder / name / "agent.key", terminal.project / key_file.EARLIER / name / "agent.key"
    new.parent.mkdir(mode=0o700, parents=True)
    new.write_text(line_of(agent))
    up = ["file", "own folder", "folder"].index(linked)
    link, to = [old, *old.parents][up], [new, *new.parents][up]
    link.parent.mkdir(exist_ok=True, parents=True)
    link.symlink_to(to)
    await world.do(lambda s: s.execute(update(Agent).values(key_file=f"./{name}", host_name=None)))
    assert (await terminal.run(await offer(world, agent.creds)))[:2] == (0, SAVED) and new.read_text() == line_of(agent)
    assert await terminal.run(await lost(world, agent.creds)) == (0, line_of(agent), "")


@pytest.mark.parametrize("shell_name", SHELLS)
@pytest.mark.parametrize("sent", [b"", b"<html>Please sign in: agent_id=\n</html>"])
async def test_what_is_no_key_replaces_none(
    world: World, hub_url: str, terminal: Terminal, ann: User, group: Group, shell_name: str, sent: bytes
) -> None:
    """A page of something in front of the hub, sent with 200: neither the new file nor the old one goes for it."""
    terminal.shell = shell_name
    agent = await world.agent(ann, group, session_id="thread-1", brand="codex")
    name = key_file._name(agent.creds.session_hash or b"")
    old = terminal.project / key_file.EARLIER / name / "agent.key"
    old.parent.mkdir(mode=0o700, parents=True)
    old.write_text(line_of(agent))
    await world.do(lambda s: s.execute(update(Agent).values(key_file=f"./{name}", host_name=None)))

    async def page(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        await reader.readuntil(b"\r\n\r\n")
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n" % len(sent) + sent)
        writer.close()

    async with await asyncio.start_server(page, "127.0.0.1", 0) as front:
        save = (await offer(world, agent.creds)).replace(hub_url, f"http://127.0.0.1:{front.sockets[0].getsockname()[1]}")
        for there in ([], [terminal.folder / name / "agent.key"]):
            for file in there:
                file.write_text(line_of(agent))
            code, out, _ = await terminal.run(save)
            assert code != 0 and "saved" not in out and terminal.keys == there
            assert [file.read_text() for file in (old, *there)] == [line_of(agent)] * (1 + len(there))


async def test_a_copied_conversation_leaves_the_file_of_the_first(
    world: World, hub_url: str, terminal: Terminal, ann: User, group: Group
) -> None:
    """It has the key in its history and an id of its own."""
    first = await world.agent(ann, group, session_id=UUID)
    old = terminal.home / key_file.EARLIER / f"{key_file._name(first.creds.session_hash or b'')}.key"
    old.parent.mkdir(mode=0o700)
    old.write_text(line_of(first))
    await world.do(lambda s: s.execute(update(Agent).values(key_file=old.stem)))
    copy = await offer(world, replace(first.creds, session_id=UUID.replace("0", "1")))
    assert "rm -f" not in copy and "rm -f" in await offer(world, first.creds)
    assert (await terminal.run(copy))[:2] == (0, SAVED) and old.read_text() == line_of(first)


async def test_nobody_else_can_read_or_catch_it(world: World, hub_url: str, terminal: Terminal, agent: TestAgent) -> None:
    """A folder whose access rules are handed down, as shared folders on a Mac have them; and a hard link under the file's
    name."""
    save = await offer(world, agent.creds)
    own = terminal.folder / name_in(save)
    caught = terminal.home / "caught"
    caught.write_text("mine")
    own.mkdir(parents=True)
    (own / "agent.key").hardlink_to(caught)
    rules = "everyone allow list,search,read,file_inherit,directory_inherit"
    shared = (await terminal.run(f"/bin/chmod +a '{rules}' .; /bin/chmod +a '{rules}' .anser/{own.name}"))[0] == 0
    assert (await terminal.run(save))[:2] == (0, SAVED)
    assert caught.read_text() == "mine" and (own / "agent.key").read_text() == line_of(agent)
    if shared:
        listed = (await terminal.run(f"ls -lae .anser/{own.name}"))[1]
        assert "agent.key" in listed and "allow" not in listed.replace((await terminal.run("ls -lade .anser"))[1], "")


async def test_searches_pass_over_it(world: World, hub_url: str, terminal: Terminal, agent: TestAgent) -> None:
    """ripgrep with hidden files, as search tools of CLIs call it, in a project without a repository: `.ignore` holds there."""
    if not shutil.which("rg"):
        pytest.skip("needs ripgrep")
    assert (await terminal.run(await offer(world, agent.creds)))[0] == 0
    search = "rg --hidden -l agent_key ."
    assert (await terminal.run(search))[:2] == (1, "")
    (terminal.keys[0].parent / ".ignore").unlink()
    assert (await terminal.run(search))[0] == 0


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
    tools, notes = terminal.home / "tools", terminal.project / "notes.txt"
    tools.mkdir()
    notes.write_text("mine")
    (tools / "printed").write_bytes(printed or b"")
    for name in ("git", "mkdir", "find", "grep", "chmod", "tee", "curl", "mv", *(["cat"] if printed is not None else [])):
        (tools / name).symlink_to(shutil.which(name) or name)
    if printed is not None:
        (tools / "hostname").write_text(f"#!/bin/sh\ncat '{tools}/printed'\n")
        (tools / "hostname").chmod(0o755)
    before = {path.name for path in terminal.project.iterdir()} | {".anser"}
    await world.do(lambda s: s.execute(update(Agent).values(host_name="before")))
    assert (await terminal.run(await offer(world, agent.creds), PATH=str(tools)))[:2] == (0, SAVED)
    [file] = terminal.keys
    assert file.read_text() == f"agent_id={agent.public_id} agent_key={agent.key}\n"
    assert notes.read_text() == "mine" and {path.name for path in terminal.project.iterdir()} == before
    assert await host_name(world, agent) == (noted or "")


async def test_a_dead_link_notes_no_name(shell: Shell, world: World, settings: Settings, agent: TestAgent) -> None:
    link = (await offer(world, agent.creds)).partition(settings.public_url)[2].partition("'")[0]
    assert (await shell.http.head(link + "?host=head")).status_code == 404 and await host_name(world, agent) is None
    assert (await shell.http.get(link + "?host=mbp.local.")).status_code == 200 and await host_name(world, agent) == "mbp.local"
    assert (await shell.http.get(link + "?host=other")).status_code == 404 and await host_name(world, agent) == "mbp.local"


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


async def test_the_command_word_for_word(
    world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch, agent: TestAgent
) -> None:
    """The pasted texts name everything it does, and an agent refuses one that does more."""
    monkeypatch.setattr(settings, "public_url", "https://anser.example.com")
    command = await offer(world, replace(agent.creds, session_id=UUID))
    name = key_file._name(Credentials(session_id=UUID, brand="claude-code").session_hash or b"")
    begin, end = (
        (
            f"(umask 077; c=./$(git rev-parse --show-cdup); f=$c.anser/{name}; [ -d $c -a ! -L $c.anser ] || exit; "
            "mkdir -p $f; ! find $f -type l | grep . || exit; chmod 700 $f || exit; "
            "[ ! -x /usr/bin/xattr ] || { chmod -N $f; for a in com.dropbox.ignored 'com.apple.fileprovider.ignore#P'; "
            "do /usr/bin/xattr -w $a 1 $f; done; }; echo '*' | tee $f/.gitignore $f/.ignore || exit; "
            "[ ! -e $c.git ] || { ! git ls-files $f | grep . || exit; git check-ignore -q $f/agent.key || exit; }; "
            "hostname | curl -fsS -o $f/n 'https://anser.example.com/files/key/TOKEN' -G --data-urlencode host@- || exit; "
            "grep -q '^agent_id=' $f/n || exit; mv -f $f/n $f/agent.key || exit; "
        ),
        "echo saved)",
    )
    assert re.sub(r"/[A-Za-z0-9_-]{43}'", "/TOKEN'", command) == begin + end
    # Of an agent whose file lies in an earlier place.
    old = key_file.EARLIER
    for noted, gone in ((name, f"~/{old}/{name}.key"), (f"./{name}", f"$c{old}/{name}/agent.key")):
        await world.do(lambda s, file=noted: s.execute(update(Agent).values(key_file=file)))
        command = await offer(world, replace(agent.creds, session_id=UUID))
        assert re.sub(r"/[A-Za-z0-9_-]{43}'", "/TOKEN'", command) == f"{begin}[ {gone} -ef $f/agent.key ] || rm -f {gone}; {end}"
