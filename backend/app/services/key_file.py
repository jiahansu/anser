"""Where a session agent keeps its id and key on its own machine (section 2). The hub never sees that file: it names it,
writes out the commands, hands its one line out once per link and remembers that it was fetched, and by which computer."""

import re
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

FOLDER = "~/.yanshu"  # also in strings of the page's connect.json
_KEEP = 5  # unused links per agent: a finished task builds its result at every poll
# Claude Code's id is typed by its model. Anything of another form names no conversation that can be checked.
TYPED_ID = re.compile(r"(?=.*[0-9])[0-9A-Za-z-]{8,64}")


def _name(session_hash: bytes) -> str:
    return ids.key_file_name(get_settings().key_secret.get_secret_value(), session_hash)


async def offer(session: AsyncSession, caller: Caller, session_hash: bytes | None = None) -> str | None:
    """The save command. None: nobody approved this agent yet, or its key was fetched for this conversation already.

    `session_hash`: of the call; it counts also where another user's agent holds that id. Else the agent's own.
    """
    agent = await lock_agent(session, caller.agent_id)
    # Another epoch: the caller's key waits for "recognise again", or was replaced since the call began. A link would hand
    # the new key to whoever holds the old one.
    if agent.kind != AgentKind.SESSION or agent.approved_at is None or agent.key_epoch != caller.key_epoch:
        return None
    found = session_hash or agent.session_hash
    file = _name(found) if found else agent.public_id
    if agent.key_file == file:
        return None
    token = ids.new_token()
    until = clock.now() + timedelta(minutes=get_settings().key_link_minutes)
    session.add(KeyLink(token_hash=ids.sha256(token), agent_id=agent.id, key_epoch=agent.key_epoch, file=file, expires_at=until))
    await session.flush()
    await _keep_newest(session, agent.id)
    url = f"{get_settings().public_url}{ids.KEY_LINK_PATH}{token}"
    # No `&`, `<`, `>`: Claude Code shows the result of a background wait HTML-escaped. `|| exit`, not `set -e`, which a
    # shell ignores in front of `&&`, where Claude Code puts every command. The computer's name goes through a pipe: a network
    # may choose it, and as `$(hostname)` without quotes a name with blanks becomes options of curl, `-o` for example.
    return (
        f"(umask 077; mkdir -p {FOLDER} || exit; chmod 700 {FOLDER} || exit; echo '*' | tee {FOLDER}/.gitignore || exit; "
        f"hostname | curl -fsS -o {FOLDER}/{file}.key '{url}' -G --data-urlencode host@-)"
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
    link.used_at, agent.key_file, agent.host_name = clock.now(), link.file, whereabouts.host_name(host)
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
    saved = select(Agent).where(Agent.key_file == _name(creds.session_hash), Agent.removed_at.is_(None))
    for agent in await session.scalars(saved.order_by(Agent.id.desc())):
        if not await identity.asleep(session, agent):
            return agent
    return None


def read_command(creds: Credentials) -> str:
    """Of the conversation that calls: the name follows from its own session id."""
    if creds.session_hash is None or not _checkable(creds):
        raise ValueError("no session id that names a file")
    show = f"cat {FOLDER}/{_name(creds.session_hash)}.key"
    if creds.brand != "claude-code":
        return show
    # A copy of a conversation may pass the id of the one it was copied from: then this prints nothing.
    return f"printenv CLAUDE_CODE_SESSION_ID | grep -qxF '{(creds.session_id or '').strip()}' && {show}"


async def sweep(session: AsyncSession) -> None:
    """Links whose time is up."""
    await session.execute(delete(KeyLink).where(KeyLink.expires_at <= clock.now()))
