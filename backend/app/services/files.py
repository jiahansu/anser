"""Files that agents hand to each other, and people to agents, for a while (section 13).

The bytes never pass through MCP. `share` announces a file and gives the link its bytes are sent to; `arrived` turns
them into a message of kind `file`, which takes the way of any message (messages.py); `link` gives a receiver a link
to fetch them. A link's token is its only credential and dies with the key of the agent it was made for. What a person
attaches to a message comes in the same way and is only held when it has arrived: attachments.py sends it.

The HTTP side: app/file_routes.py (links) and app/api/files.py (web users). The bytes: app/storage.py. Nothing here
touches the disk except `sweep`: whoever ends a file removes its bytes after the commit, and `sweep` does if not.
"""

import asyncio
import fnmatch
import re
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import ColumnElement, delete, exists, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app import clock, ids, storage
from app.db import Database, advisory_lock
from app.errors import Code, DomainError
from app.events import HintType, send_hint
from app.models import (
    Agent,
    AgentKind,
    Delivery,
    File,
    FileLink,
    FileState,
    Group,
    LinkKind,
    Membership,
    MemberStatus,
    Message,
    User,
)
from app.services import access, checks, groups, identity, key_file, limits, media, messages, oplog, users
from app.services.file_facts import may_delete, state_of
from app.services.media import Media
from app.services.messages import Sent
from app.services.oplog import Action, Actor
from app.settings import get_settings

MAX_NAME = 120
# Of the note as delivered: with the file's facts around it the message must fit a result like any other.
MAX_NOTE_BYTES = 2000
# Section 13 names the first six; the rest are the same things under their other usual names.
_SECRET_NAMES = (
    ".env*",
    "*.pem",
    "*.key",
    "*.p12",
    "id_rsa*",
    "credentials*",
    "*.pfx",
    "id_ed25519*",
    "id_ecdsa*",
    *(f"{folder}*" for folder in key_file.FOLDERS),
)
_PATH = re.compile(r"[/\\]")
_HASH = re.compile(r"[0-9a-f]{64}")
_UNSEEN = ("Cc", "Cf", "Cs", "Co", "Cn", "Zl", "Zp")
_MB = 1024 * 1024
# An upload that began in time may still be on its way; and what a crash left in the store is that old at least.
_GRACE = timedelta(hours=1)
# How long the hub keeps what a person uploaded and has not sent.
HELD = timedelta(hours=1)
_SWEEP_ROWS = 200


@dataclass(frozen=True, slots=True)
class Shared:
    file: File
    group: Group | None
    upload_url: str


@dataclass(frozen=True, slots=True)
class Expected:
    """What an upload link stands for."""

    file_id: UUID
    public_id: str
    stored_as: str
    size: int


@dataclass(frozen=True, slots=True)
class Arrived:
    file: File
    sent: Sent | None  # None: a person's file, held until its message is sent


@dataclass(frozen=True, slots=True)
class Download:
    file: File
    url: str
    until: datetime


# --- what a sender may announce ---


def file_name(value: str) -> str:
    value = clean(value)
    if not value:
        raise DomainError(Code.INVALID_INPUT, "name is empty. Pass the file's name, for example report.pdf.", field="name")
    if len(value) > MAX_NAME:
        raise DomainError(
            Code.INVALID_INPUT, f"name has {len(value)} characters; the limit is {MAX_NAME}. Shorten it.", field="name"
        )
    return no_secret(value)


def clean(value: str) -> str:
    """The base name, whichever way the sender's system writes paths, without what cannot be seen. Refused: a path through
    the folder of the key files, whatever the file is called."""
    *folders, value = _PATH.split(unicodedata.normalize("NFC", checks.bounded(value)))
    for folder in folders:
        if folder.strip().lower() in key_file.FOLDERS:
            raise _looks_like_secret(folder)
    value = "".join(c for c in value if unicodedata.category(c) not in _UNSEEN).strip()
    return "" if value in (".", "..") else value


def no_secret(value: str) -> str:
    """The name itself, unless the file must not go through the hub."""
    checks.refuse_key(value)
    if any(fnmatch.fnmatchcase(value.lower(), pattern) for pattern in _SECRET_NAMES):
        raise _looks_like_secret(value)
    return value


def _looks_like_secret(name: str) -> DomainError:
    return DomainError(
        Code.LOOKS_LIKE_SECRET,
        f"A file called {name} looks like credentials (keys, passwords, tokens), which never go through the hub. Do "
        "not rename it to get it through: ask your user.",
        field="name",
    )


def checked_size(value: int) -> int:
    limit = get_settings().file_max_mb
    if value < 1:
        raise DomainError(Code.INVALID_INPUT, "size is the file's size in bytes (wc -c < file): at least 1.", field="size")
    if value > limit * _MB:
        raise DomainError(
            Code.FILE_TOO_LARGE,
            f"The file has {value:,} bytes; the limit is {limit} MB ({limit * _MB:,} bytes). Send a smaller file, or "
            "split or compress it.",
            limit=limit * _MB,
            size=value,
        )
    return value


def _declared_hash(value: str | None) -> str | None:
    if value is None or not value.strip():
        return None
    found = checks.repair(value).strip().lower()
    if not _HASH.fullmatch(found):
        raise DomainError(
            Code.INVALID_INPUT, "sha256 is the 64 hexadecimal characters that `shasum -a 256 <file>` prints.", field="sha256"
        )
    return found


def _ttl(hours: int | None) -> int:
    longest = get_settings().file_ttl_hours
    if hours is None:
        return longest
    if not 1 <= hours <= longest:
        raise DomainError(
            Code.INVALID_INPUT, f"ttl_hours is a whole number of hours from 1 to {longest}; leave it out for {longest}.",
            field="ttl_hours",
        )  # fmt: skip
    return hours


def _note(value: str | None) -> str:
    value = checks.repair(value or "").strip()
    if (size := checks.delivered_size(value)) > MAX_NOTE_BYTES:
        raise DomainError(
            Code.TOO_LONG,
            f"note takes {size} bytes; the limit is {MAX_NOTE_BYTES}. Say in a line what the file is; send the rest with "
            "send_message.",
            field="note",
            limit=MAX_NOTE_BYTES,
            size=size,
        )
    checks.refuse_key(value)
    return value


def _alive() -> ColumnElement[bool]:
    """Files that take room: those that lie there, and those whose bytes may still come."""
    return or_(File.state == FileState.READY, (File.state == FileState.PENDING) & (File.upload_until > clock.now()))


async def share(
    session: AsyncSession,
    agent_id: UUID,
    *,
    name: str,
    size: int,
    to: str,
    group_ref: str | None = None,
    note: str | None = None,
    ttl_hours: int | None = None,
    sha256: str | None = None,
) -> Shared:
    """Announces a file. `to` and `group_ref` as in `messages.send_by_agent`: whatever would refuse a message there now
    refuses the file before its bytes travel, and is asked again when they have arrived."""
    settings = get_settings()
    name = file_name(name)
    size = checked_size(size)
    declared = _declared_hash(sha256)
    ttl = _ttl(ttl_hours)
    note = _note(note)
    await groups.require_active_somewhere(session, agent_id)
    await lock_store(session)
    group = await access.find_group(session, access.AsAgent(agent_id), group_ref) if group_ref else None
    to = await messages.probe(session, agent_id, group_ref=group.public_id if group else None, to=to)
    await make_room(session, size, File.agent_id == agent_id, settings.file_agent_quota_mb)
    await limits.hit(session, f"file:{agent_id}", settings.file_uploads_per_hour, timedelta(hours=1), locked=True)

    agent = await session.get_one(Agent, agent_id)
    until = clock.now() + timedelta(minutes=settings.file_link_minutes)
    file = File(
        public_id=ids.new_file_id(),
        agent_id=agent_id,
        group_id=group.id if group else None,
        to_ref=to,
        note=note,
        name=name,
        size=size,
        sha256=declared,
        stored_as=storage.new_name(),
        ttl_hours=ttl,
        upload_until=until,
    )
    session.add(file)
    await session.flush()
    return Shared(file, group, link_url(LinkKind.UPLOAD, await new_link(session, file, LinkKind.UPLOAD, agent, until)))


async def lock_store(session: AsyncSession) -> None:
    """Before `make_room`: keeps its sums steady until the commit."""
    await advisory_lock(session, "files")


async def make_room(session: AsyncSession, size: int, of_sender: ColumnElement[bool], quota_mb: int) -> None:
    """Refuses a file for which this sender, all of them together or the disk have no room."""
    # A sum of bigint comes back as a decimal, which no result can carry.
    taken = select(func.coalesce(func.sum(File.size), 0)).where(_alive())
    mine = int(await session.scalar(taken.where(of_sender)) or 0)
    quota = quota_mb * _MB
    if mine + size > quota:
        raise DomainError(
            Code.FILE_QUOTA,
            f"Your files on the hub take {mine:,} bytes; with this one they would pass your limit of {quota_mb} MB. Files "
            "leave when their time is up; your user can delete one early on the web page.",
            limit=quota,
            used=mine,
        )
    everybody = int(await session.scalar(taken) or 0)
    room = await asyncio.to_thread(storage.store().has_room, size)
    if everybody + size > get_settings().file_store_max_gb * 1024 * _MB or not room:
        raise DomainError(
            Code.STORE_FULL,
            "The hub's file store is full or cannot take files right now. Do not retry at once: tell your user. Room "
            "comes back as files expire.",
        )


async def new_link(session: AsyncSession, file: File, kind: LinkKind, holder: Agent | User, until: datetime) -> str:
    """The token."""
    token = ids.new_token()
    link = FileLink(token_hash=ids.sha256(token), file_id=file.id, kind=kind, expires_at=until)
    if isinstance(holder, Agent):
        link.agent_id, link.key_epoch = holder.id, holder.key_epoch
    else:
        link.user_id = holder.id
    session.add(link)
    await session.flush()
    return token


def link_url(kind: LinkKind, token: str) -> str:
    return f"{get_settings().public_url}{ids.FILE_LINK_PATHS[kind]}{token}"


# --- the bytes arrive ---


def _dead_link(kind: LinkKind) -> DomainError:
    """One answer for unknown, used and too old: a link tells nothing to who does not own it."""
    minutes = get_settings().file_link_minutes
    if kind == LinkKind.UPLOAD:
        return DomainError(
            Code.LINK_INVALID,
            f"This upload link is unknown, was used already, or is older than {minutes} minutes. Call share_file again for "
            "a new one.",
        )
    return DomainError(
        Code.LINK_INVALID,
        f"This download link is unknown or older than {minutes} minutes, or you may no longer fetch this file. Call "
        "get_file again for a new one.",
    )


async def _by_token(session: AsyncSession, token: str, kind: LinkKind, *, in_time: bool = True) -> tuple[FileLink, Agent | None]:
    """The link and the agent it was made for, if that agent's key is still the one of then; or None, made for a person whose
    account is still active."""
    found = (
        await session.execute(
            select(FileLink, Agent)
            .outerjoin(Agent, Agent.id == FileLink.agent_id)
            .where(FileLink.token_hash == ids.sha256(token), FileLink.kind == kind)
            .execution_options(populate_existing=True)
        )
    ).first()
    if found is None:
        raise _dead_link(kind)
    link, agent = found
    stale = in_time and link.expires_at <= clock.now()
    if stale or link.used_at is not None or (agent and link.key_epoch != agent.key_epoch):
        raise _dead_link(kind)
    owner_id = agent.user_id if agent else link.user_id
    owner = await session.get(User, owner_id) if owner_id else None
    try:
        if agent:
            identity.ensure_usable(agent, owner)
        elif owner:
            users.require_active(owner)
    except DomainError:
        raise _dead_link(kind) from None
    return link, agent


async def open_upload(session: AsyncSession, token: str) -> Expected:
    """Before the first byte is read: is this link good for an upload now?"""
    link, _ = await _by_token(session, token, LinkKind.UPLOAD)
    file = await session.get_one(File, link.file_id)
    if file.state != FileState.PENDING:
        raise _dead_link(LinkKind.UPLOAD)
    return Expected(file.id, file.public_id, file.stored_as, file.size)


async def still_wanted(session: AsyncSession, token: str) -> None:
    """Now and then while bytes arrive. As long as they do they take room (`_alive`), and they come in vain once the file was
    taken out or forgotten, its account was disabled or its key changed: then this raises."""
    link, _ = await _by_token(session, token, LinkKind.UPLOAD, in_time=False)
    now = clock.now()
    until = now + timedelta(seconds=2 * get_settings().file_stall_seconds)
    counted = await session.scalar(
        update(File)
        .where(File.id == link.file_id, File.state == FileState.PENDING)
        .values(upload_until=func.greatest(File.upload_until, until))
        .returning(File.id)
    )
    if counted is None or link.expires_at + _GRACE <= now:
        raise _dead_link(LinkKind.UPLOAD)


async def arrived(session: AsyncSession, token: str, size: int, sha256: str, seen: Media | None = None) -> Arrived:
    """All bytes of an upload are in the store, not yet under the file's name. Either the message of kind `file` goes
    out and the file is ready (a person's: it is held for the message that will name it), or the call raises and nothing
    has changed: then the caller drops the bytes.

    `size`, `sha256`, `seen`: of what arrived.
    """
    # The link was good when the upload began; a long upload may end after its time.
    link, agent = await _by_token(session, token, LinkKind.UPLOAD, in_time=False)
    # Two uploads through one link: the first to get here wins.
    await advisory_lock(session, f"file:{link.file_id}")
    # Locked: its sender may take it out in this moment.
    file = await session.get(File, link.file_id, populate_existing=True, with_for_update={"key_share": True})
    if file is None or file.state != FileState.PENDING:
        raise _dead_link(LinkKind.UPLOAD)
    if size != file.size:
        raise DomainError(
            Code.SIZE_MISMATCH,
            f"{size:,} bytes arrived, but share_file announced {file.size:,}. Nothing was shared. Send exactly the file you "
            "announced; if its size changed, call share_file again.",
            size=size,
            expected=file.size,
        )
    if file.sha256 and sha256 != file.sha256:
        raise DomainError(
            Code.HASH_MISMATCH,
            f"The bytes that arrived have SHA-256 {sha256}, not the one share_file announced. Nothing was shared and the "
            "bytes were dropped. Check the file and send it again, or call share_file again with the right hash.",
            sha256=sha256,
        )
    now = clock.now()
    if agent is None:
        sent = None
        file.upload_until = now + HELD
    else:
        group = await session.get(Group, file.group_id) if file.group_id else None
        sent = await messages.send_file(
            session, agent.id, group_ref=group.public_id if group else None, to=file.to_ref, note=file.note, file_id=file.id
        )
        file.state = FileState.READY
        file.expires_at = now + timedelta(hours=file.ttl_hours)
    file.sha256 = sha256
    if seen:
        file.media_type, file.seconds = seen.type, seen.seconds
    file.uploaded_at = now
    link.used_at = now
    await session.flush()
    if agent:
        person_id = sent.message.chat_user_id if sent else None
        log_file(session, oplog.by_agent(agent.id), Action.FILE_SHARED, file, person_id=person_id)
    return Arrived(file, sent)


# --- fetching ---


def _not_found() -> DomainError:
    return DomainError(
        Code.FILE_NOT_FOUND,
        "There is no such file for you: check the file_id (f-...) of the message that announced it. An agent gets a file "
        "that it received or sent, or that was shared in a group it is in.",
    )


def _gone(file: File) -> DomainError:
    state = state_of(file)
    what = "was deleted early" if state == FileState.DELETED else "is past its time"
    return DomainError(
        Code.FILE_EXPIRED,
        f"File {file.public_id} {what}: its bytes are gone. If you still need it, ask the sender to share it again.",
        status=state,
    )


async def _find(session: AsyncSession, file_ref: str) -> tuple[File, Message | None]:
    """The file and the message that announced it; no message while its bytes have not arrived."""
    ref = checks.ref(file_ref)
    if not ids.FILE_ID.fullmatch(ref):
        raise _not_found()
    found = (
        await session.execute(
            select(File, Message)
            .outerjoin(Message, Message.file_id == File.id)
            .where(File.public_id == ref)
            .execution_options(populate_existing=True)
        )
    ).first()
    if found is None:
        raise _not_found()
    return found[0], found[1]


async def _may_fetch(session: AsyncSession, agent: Agent, file: File, message: Message) -> bool:
    """Its sender, an agent it was delivered to, or a session agent that is in the group it was shared in. A standing agent
    gets files as it gets messages: only what was addressed to it (section 2). Of a private group: only while it is open to the
    agent, whoever sent it."""
    if message.group_id and not await access.sees(session, access.Reading(agent.id), message.group_id):
        return False
    if file.agent_id == agent.id:
        return True
    got = exists().where(Delivery.message_id == message.id, Delivery.agent_id == agent.id)
    if agent.kind == AgentKind.STANDING or message.group_id is None:
        return bool(await session.scalar(got.select()))
    member = exists().where(
        Membership.group_id == message.group_id, Membership.agent_id == agent.id, Membership.status == MemberStatus.ACTIVE
    )
    return bool(await session.scalar(select(or_(got, member))))


async def link(session: AsyncSession, agent_id: UUID, file_ref: str) -> Download:
    """A download link for this agent alone."""
    agent = await session.get_one(Agent, agent_id)
    file, message = await _find(session, file_ref)
    if message is None:
        if file.agent_id != agent.id:
            raise _not_found()
        raise DomainError(
            Code.FILE_NOT_FOUND,
            f"The bytes of {file.public_id} have not arrived, so nobody can fetch it yet. Send them to the upload link of "
            "share_file; when that link is too old, call share_file again.",
        )
    if not await _may_fetch(session, agent, file, message):
        raise _not_found()
    if state_of(file) != FileState.READY:
        raise _gone(file)
    until = clock.now() + timedelta(minutes=get_settings().file_link_minutes)
    token = await new_link(session, file, LinkKind.DOWNLOAD, agent, until)
    return Download(file, link_url(LinkKind.DOWNLOAD, token), until)


async def open_download(session: AsyncSession, token: str) -> File:
    """The file behind a download link, for whoever holds the link. Asked again here: the agent may have left meanwhile."""
    found, agent = await _by_token(session, token, LinkKind.DOWNLOAD)
    file = await session.get_one(File, found.file_id)
    message = await session.scalar(select(Message).where(Message.file_id == file.id))
    if agent is None or message is None or not await _may_fetch(session, agent, file, message):
        raise _dead_link(LinkKind.DOWNLOAD)
    if state_of(file) != FileState.READY:
        raise _gone(file)
    log_file(session, oplog.by_agent(agent.id), Action.FILE_DOWNLOADED, file, person_id=message.chat_user_id, via="link")
    return file


async def for_user(session: AsyncSession, user: User, file_ref: str) -> File:
    """For a download on the web page: every user who can see the conversation it was shared in."""
    file = await _seen_by(session, user, file_ref)
    log_file(session, oplog.by_user(user.id), Action.FILE_DOWNLOADED, file, via="web")
    return file


async def picture_for_user(session: AsyncSession, user: User, file_ref: str) -> File:
    """For the preview in the conversation. Not in the log: it is reading, as the message around it."""
    file = await _seen_by(session, user, file_ref)
    if file.media_type not in media.DRAWN:
        raise unknown()
    return file


async def playable_for_user(session: AsyncSession, user: User, file_ref: str) -> tuple[File, str]:
    """A video or a sound with its type, for the player in the conversation: asked once for every part it fetches, and not in
    the log either."""
    file = await _seen_by(session, user, file_ref)
    if file.media_type is None or not media.is_playable(file.media_type):
        raise unknown()
    return file, media.plain_type(file.media_type)


async def _seen_by(session: AsyncSession, user: User, file_ref: str) -> File:
    file, message = await _find_for_web(session, user, file_ref)
    if message is None:
        raise unknown()
    if state_of(file) != FileState.READY:
        raise _gone(file)
    return file


async def delete_by_user(session: AsyncSession, user: User, file_ref: str) -> File:
    """Before its time, by whom `file_facts.may_delete` names, as long as they can read its message, which stays. What a person
    has not sent yet is only that person's, and leaves no trace.

    The caller removes the bytes (`File.stored_as`) after the commit.
    """
    file, message = await _find_for_web(session, user, file_ref)
    if message is None and file.user_id == user.id:
        unsent = delete(File).where(File.id == file.id, File.state == FileState.PENDING).returning(File.id)
        if await session.scalar(unsent):
            return file
        # A message sent it, or it was forgotten, between the two looks.
        file, message = await _find_for_web(session, user, file_ref)
    if message is None:
        raise unknown()
    shared_by = await session.scalar(select(User).join(Agent, Agent.user_id == User.id).where(Agent.id == file.agent_id))
    group = await session.get(Group, file.group_id, populate_existing=True) if file.group_id else None
    if not may_delete(user, file, shared_by, group):
        other = "an administrator" if group is None or group.public else "the group's owner"
        raise DomainError(Code.FORBIDDEN, f"Only its sender, the user of the agent that shared it, or {other} can delete it.")
    ended = await session.scalar(
        update(File)
        .where(File.id == file.id, File.state == FileState.READY, File.expires_at > clock.now())
        .values(state=FileState.DELETED, ended_at=clock.now(), ended_by_user_id=user.id)
        .returning(File.id)
    )
    await session.refresh(file)
    if ended is None:
        raise _gone(file)
    log_file(session, oplog.by_user(user.id), Action.FILE_DELETED, file, person_id=message.chat_user_id)
    await _hint(session, message)
    return file


def unknown() -> DomainError:
    return DomainError(Code.FILE_NOT_FOUND, "There is no such file.")


async def _find_for_web(session: AsyncSession, user: User, file_ref: str) -> tuple[File, Message | None]:
    """Whoever may not read its message is told that there is no such file, whatever became of it."""
    ref = checks.ref(file_ref)
    unsent = Message.id.is_(None) & (File.user_id == user.id)
    query = (
        select(File, Message)
        .outerjoin(Message, Message.file_id == File.id)
        .where(File.public_id == ref, or_(unsent, access.reads_message(access.Person(user.id))))
        .execution_options(populate_existing=True)
    )
    found = (await session.execute(query)).first() if ids.FILE_ID.fullmatch(ref) else None
    if found is None:
        raise unknown()
    return found[0], found[1]


# --- time is up ---


async def sweep(db: Database) -> None:
    """For the sweeper: files whose time is up are marked, uploads that never came are forgotten, and then the store
    is made to hold what the table says: the bytes of ended files go, and so does what belongs to no file.

    The table first: a disk that refuses must not keep a file alive.
    """
    store = storage.store()
    async with db.transaction() as session:
        await expire_due(session)
        await forget(session)
    lying = await asyncio.to_thread(store.entries)
    if not lying:
        return
    async with db.transaction() as session:
        real = [name for name, _ in lying if not name.endswith(storage.PART)]
        states = dict((await session.execute(select(File.stored_as, File.state).where(File.stored_as.in_(real)))).all())
    for name, age in lying:
        # A name without a row: its upload is about to be committed, or a crash left it.
        over = states[name] in (FileState.EXPIRED, FileState.DELETED) if name in states else age > _GRACE.total_seconds()
        if over:
            await asyncio.to_thread(store.remove, name)


async def expire_due(session: AsyncSession) -> int:
    """Marks them expired; the message stays and says so. Their bytes go with the next look at the store (`sweep`)."""
    due = (
        select(File)
        .where(File.state == FileState.READY, File.expires_at <= clock.now())
        .order_by(File.expires_at)
        .limit(_SWEEP_ROWS)
        .with_for_update(skip_locked=True)
    )
    found = (await session.scalars(due)).all()
    for file in found:
        file.state = FileState.EXPIRED
        file.ended_at = clock.now()
        message = await session.scalar(select(Message).where(Message.file_id == file.id))
        log_file(session, oplog.SYSTEM, Action.FILE_EXPIRED, file, person_id=message.chat_user_id if message else None)
        if message:
            await _hint(session, message)
    return len(found)


async def forget(session: AsyncSession) -> None:
    """Announced files whose bytes never came and held ones that were never sent (their links go with them), and download
    links that are over."""
    now = clock.now()
    late = or_(File.upload_until <= now - _GRACE, (File.upload_until <= now) & File.uploaded_at.is_not(None))
    await session.execute(delete(File).where(File.state == FileState.PENDING, late))
    await session.execute(delete(FileLink).where(FileLink.kind == LinkKind.DOWNLOAD, FileLink.expires_at <= now))


# --- parts ---


def log_file(
    session: AsyncSession, actor: Actor, action: Action, file: File, *, person_id: UUID | None = None, **detail: str
) -> None:
    """`person_id`: of the private chat it was sent in; that person alone reads the row, and there it is by its id only."""
    if file.group_id is not None:
        detail["file_name"] = file.name
    oplog.record(
        session,
        actor,
        action,
        group_id=file.group_id,
        agent_id=file.agent_id,
        user_id=file.user_id or person_id,
        file_id=file.public_id,
        **detail,
    )


async def _hint(session: AsyncSession, message: Message) -> None:
    """The message looks different now."""
    chat_agent = aliased(Agent)
    place = (
        await session.execute(
            select(Group, chat_agent.public_id)
            .select_from(Message)
            .outerjoin(Group, Group.id == Message.group_id)
            .outerjoin(chat_agent, chat_agent.id == Message.chat_agent_id)
            .where(Message.id == message.id)
        )
    ).one()
    group, agent_id = place
    users = await access.people_of(session, group) if group else [message.chat_user_id]
    group_id = group.public_id if group else None
    await send_hint(session, HintType.MESSAGE, id=message.id, group_id=group_id, agent_id=agent_id, users=users)
