"""Where a session agent keeps its id and key on its own machine (section 2). The hub never sees that file: it names it,
writes out the commands, hands its one line out once per link and remembers that it was fetched, and by which computer.

The reason for each step of the commands: doc/architecture.md, section 2, "Key file"."""

import re
from dataclasses import dataclass
from datetime import timedelta
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids
from app.db import lock_agent
from app.errors import Code, DomainError
from app.models import Agent, AgentKind, KeyLink, User
from app.services import identity, whereabouts
from app.services.identity import Caller, Credentials
from app.settings import get_settings

FOLDER = ".anser"  # also in strings of the page's connect.json
EARLIER = ".yanshu"  # until 2026-12-29. Old files stay on people's disks: no less secret
FOLDERS = (FOLDER, EARLIER)
FILE = "agent.key"  # in a folder of its own in `FOLDER`, whose name nobody outside can guess
_HOME = f"~/{EARLIER}"  # where every file lay before 2026-12-28, as `<name>.key`
# Before the name in `agents.key_file`: fetched into `FOLDER` of the project, or into `EARLIER` there. A bare name: `_HOME`.
_HERE = f"{FOLDER}/"
_BEFORE = "./"
XATTR = "/usr/bin/xattr"  # macOS
_LEVELS = 33  # that reading climbs: an end also where `/` cannot be reached
_KEEP = 5  # unused links per agent: a finished task builds its result at every poll
# Claude Code's id is typed by its model. Anything of another form names no conversation that can be checked.
TYPED_ID = re.compile(r"(?=.*[0-9])[0-9A-Za-z-]{8,64}")


def _name(session_hash: bytes) -> str:
    return ids.key_file_name(get_settings().key_secret.get_secret_value(), session_hash)


@dataclass(frozen=True, slots=True)
class Offer:
    """`old`: the folder from which the command also deletes this conversation's file, once the new one is there."""

    command: str
    old: str | None = None


async def offer(session: AsyncSession, caller: Caller, session_hash: bytes | None = None) -> Offer | None:
    """The save command. None: nobody approved this agent yet, or its key was fetched into the project for this conversation
    already, and that save was asked what its computer is called.

    `session_hash`: of the call; it counts also where another user's agent holds that id. Else the agent's own.
    """
    agent = await lock_agent(session, caller.agent_id)
    # Another epoch: the caller's key waits for "recognise again", or was replaced since the call began. A link would hand
    # the new key to whoever holds the old one.
    if agent.kind != AgentKind.SESSION or agent.approved_at is None or agent.key_epoch != caller.key_epoch:
        return None
    found = session_hash or agent.session_hash
    # Every member of a group reads an agent's id: hashed too, else a branch could bring a rule for that folder.
    name = _name(found or ids.sha256(agent.public_id))
    file = _HERE + name
    if agent.key_file == file and agent.host_name is not None:
        return None
    token = ids.new_token()
    until = clock.now() + timedelta(minutes=get_settings().key_link_minutes)
    session.add(KeyLink(token_hash=ids.sha256(token), agent_id=agent.id, key_epoch=agent.key_epoch, file=file, expires_at=until))
    await session.flush()
    await _keep_newest(session, agent.id)
    # Of this conversation only: a copy of it leaves the file of the one it was copied from.
    old = gone = None
    if agent.key_file == _BEFORE + name:
        # The file alone, no `rm -r`: a CLI may stop at that, and what stays holds no key.
        old, gone = EARLIER, f"$c{EARLIER}/{name}/{FILE}"
    elif agent.key_file and agent.key_file == (name if found else agent.public_id):
        old, gone = _HOME, f"{_HOME}/{agent.key_file}.key"
    return Offer(_save_command(name, f"{get_settings().public_url}{ids.KEY_LINK_PATH}{token}", gone), old)


def _save_command(name: str, url: str, gone: str | None = None) -> str:
    """`save_note` and the pasted prompt name every act of it: change them together, and try it with real CLIs.

    No `&`, `<`, `>`: Claude Code shows the result of a background wait HTML-escaped. `|| exit`, not `set -e`, which a shell
    ignores in front of `&&`, where Claude Code puts every command. No path needs quotes: `--show-cdup` prints `../` or
    nothing, and the one other thing, a whole path, is no folder behind `./`. `grep .`, never `[ -z $(...) ]`: a file's name
    may hold ` -o `. The computer's name goes through a pipe: a network may choose it, and as `$(hostname)` without quotes a
    name with blanks becomes options of curl, `-o` for example.
    """
    # Not where a link leads from the old place to the new file.
    delete = f"[ {gone} -ef $f/{FILE} ] || rm -f {gone}; " if gone else ""
    return (
        f"(umask 077; c=./$(git rev-parse --show-cdup); f=$c{FOLDER}/{name}; [ -d $c -a ! -L $c{FOLDER} ] || exit; "
        # `mkdir` failed? Then `chmod` does too, and ends it.
        "mkdir -p $f; ! find $f -type l | grep . || exit; chmod 700 $f || exit; "
        # An inherited access rule counts before the mode. Dropbox: before and on Apple's File Provider. Harmless elsewhere.
        # One absolute folder only: beside `/bin/chmod` a small model wrote `/bin/xattr`.
        f"[ ! -x {XATTR} ] || {{ chmod -N $f; for a in com.dropbox.ignored 'com.apple.fileprovider.ignore#P'; "
        f"do {XATTR} -w $a 1 $f; done; }}; echo '*' | tee $f/.gitignore $f/.ignore || exit; "
        f"[ ! -e $c.git ] || {{ ! git ls-files $f | grep . || exit; git check-ignore -q $f/{FILE} || exit; }}; "
        # Under another name first: a broken download replaces nothing, and `mv` writes through no hard link.
        f"hostname | curl -fsS -o $f/n '{url}' -G --data-urlencode host@- || exit; "
        # A proxy's own page is no key: it replaces nothing either.
        "grep -q '^agent_id=' $f/n || exit; "
        f"mv -f $f/n $f/{FILE} || exit; {delete}echo saved)"
    )


async def _keep_newest(session: AsyncSession, agent_id: UUID) -> None:
    """The agent must be locked."""
    unused = (KeyLink.agent_id == agent_id, KeyLink.used_at.is_(None))
    newest = select(KeyLink.id).where(*unused).order_by(KeyLink.id.desc()).limit(_KEEP)
    await session.execute(delete(KeyLink).where(*unused, KeyLink.id.not_in(newest)).execution_options(synchronize_session=False))


async def fetch(session: AsyncSession, token: str, host: str | None = None) -> str:
    """For `GET /files/key/<token>`: the file's one line. One answer for unknown, used, old and dead with its key.

    `host`: what the computer calls itself. The last save counts, also one that told no name.
    """
    query = select(KeyLink).where(KeyLink.token_hash == ids.sha256(token)).execution_options(populate_existing=True)
    link = await session.scalar(query)
    if link is None:
        raise _dead()
    agent = await lock_agent(session, link.agent_id)
    # Used, or thrown away for a newer one, while this call waited for the lock.
    link = await session.scalar(query.with_for_update())
    if link is None or link.used_at or link.expires_at <= clock.now() or link.key_epoch != agent.key_epoch:
        raise _dead()
    try:
        identity.ensure_usable(agent, await session.get_one(User, agent.user_id))
    except DomainError:
        raise _dead() from None
    # Never None after a save: a computer without a name would be asked for it at every `whoami`.
    link.used_at, agent.key_file, agent.host_name = clock.now(), link.file, whereabouts.host_name(host) or ""
    return f"agent_id={agent.public_id} agent_key={identity.current_key(agent)}\n"


def _dead() -> DomainError:
    return DomainError(
        Code.LINK_INVALID,
        f"This link is unknown, was used already, or is older than {get_settings().key_link_minutes} minutes. Nothing was "
        "saved now. If a run of yours used it, all is well; if you never ran it, somebody else did: tell your user to remove "
        "this agent on the web page.",
    )


def _checkable(creds: Credentials) -> bool:
    """The read command can prove the session id that a model typed, or nobody typed it."""
    return creds.brand != "claude-code" or TYPED_ID.fullmatch((creds.session_id or "").strip()) is not None


async def holder(session: AsyncSession, creds: Credentials) -> Agent | None:
    """An agent whose working key was fetched into the file of the conversation that calls. Reads only."""
    if creds.session_hash is None or not _checkable(creds):
        return None
    name = _name(creds.session_hash)
    saved = select(Agent).where(Agent.key_file.in_((_HERE + name, _BEFORE + name, name)), Agent.removed_at.is_(None))
    for agent in await session.scalars(saved.order_by(Agent.id.desc())):
        if not await identity.asleep(session, agent):
            return agent
    return None


def read_command(creds: Credentials, file: str) -> str:
    """Of the conversation that calls: the name follows from its own session id. `file`: `key_file` of its `holder`."""
    if creds.session_hash is None or not _checkable(creds):
        raise ValueError("no session id that names a file")
    name = _name(creds.session_hash)
    show = f"cat {_HOME}/{name}.key"
    if "/" in file:
        # From a subfolder upwards: where there is no repository, nothing else says where the project begins. Then the older
        # places: a save whose answer was lost on the way counts here, and left the old file.
        climb = f"until [ -s $f ] || [ ${{#f}} -gt {len(EARLIER) + len(f'/{name}/{FILE}') + 3 * _LEVELS} ]; do f=../$f; done"
        show = f"(for d in {' '.join(FOLDERS)}; do f=$d/{name}/{FILE}; {climb}; [ ! -s $f ] || break; done; cat $f || {show})"
    if creds.brand != "claude-code":
        return show
    # A copy of a conversation may pass the id of the one it was copied from: then this prints nothing.
    return f"printenv CLAUDE_CODE_SESSION_ID | grep -qxF '{(creds.session_id or '').strip()}' && {show}"


async def sweep(session: AsyncSession) -> None:
    """Links whose time is up."""
    await session.execute(delete(KeyLink).where(KeyLink.expires_at <= clock.now()))
