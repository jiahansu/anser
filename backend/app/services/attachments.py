"""What a person attaches to a message on the web page (section 13).

`announce` gives an upload link, as `files.share` does for an agent. The bytes that arrive there are only held
(`files.arrived`), so that a message is sent with all its files or not at all: `send_to_group`, `send_to_agent`, `send_to_person`.
Never sent, they go within an hour (`files.forget`); taken out again on the page, at once (`files.delete_by_user`).
"""

from collections.abc import Awaitable, Callable, Sequence
from datetime import timedelta
from pathlib import PurePosixPath
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids, storage
from app.db import advisory_lock
from app.errors import Code, DomainError
from app.models import Agent, File, FileState, LinkKind, Message, MessageKind, User
from app.services import access, checks, files, limits, messages, oplog
from app.services.messages import Letter
from app.services.oplog import Action
from app.settings import get_settings

# With one message.
MAX_FILES = 10
# Of a name that was too long, so much of its ending stays.
_MAX_ENDING = 20

type _Way = Callable[[Sequence[Letter]], Awaitable[list[Message]]]
# Of a message sent before and the agent id it was addressed to: did this call go there?
type _Same = Callable[[Message, str | None], bool]


async def announce(session: AsyncSession, user: User, *, name: str, size: int) -> tuple[File, str]:
    """The file and the path of its upload link on this site."""
    settings = get_settings()
    name = files.no_secret(_name(name))
    size = files.checked_size(size)
    await files.lock_store(session)
    await files.make_room(session, size, File.user_id == user.id, settings.file_user_quota_mb)
    await limits.hit(session, f"file-user:{user.id}", settings.file_user_uploads_per_hour, timedelta(hours=1), locked=True)
    until = clock.now() + timedelta(minutes=settings.file_link_minutes)
    file = File(
        public_id=ids.new_file_id(),
        user_id=user.id,
        to_ref="",
        name=name,
        size=size,
        stored_as=storage.new_name(),
        ttl_hours=settings.file_ttl_hours,
        upload_until=until,
    )
    session.add(file)
    await session.flush()
    token = await files.new_link(session, file, LinkKind.UPLOAD, user, until)
    return file, ids.FILE_LINK_PATHS[LinkKind.UPLOAD] + token


def _name(given: str) -> str:
    """A person did not choose the name to fit us, so it is made to: shorter before its ending."""
    name = files.clean(given[-checks.MAX_GIVEN :]) or "file"
    if len(name) <= files.MAX_NAME:
        return name
    ending = PurePosixPath(name).suffix
    ending = ending if len(ending) <= _MAX_ENDING else ""
    return name[: files.MAX_NAME - len(ending)].rstrip() + ending


async def send_to_group(
    session: AsyncSession,
    user: User,
    group_ref: str,
    file_refs: Sequence[str],
    text: str,
    *,
    to_agent: str | None = None,
    reply_to: UUID | None = None,
    names: Sequence[str] = (),
) -> list[Message]:
    """In the order they were posted. The same rules as `messages.send_by_user`."""
    group = await access.find_group(session, access.Person(user.id), group_ref, deleted_ok=True)

    def same_place(message: Message, to: str | None) -> bool:
        return message.group_id == group.id and to == (checks.ref(to_agent) if to_agent is not None else None)

    async def send(letters: Sequence[Letter]) -> list[Message]:
        return await messages.send_letters_by_user(
            session, user.id, group_ref, letters, to_agent=to_agent, reply_to=reply_to, names=names
        )

    return await _send(session, user, file_refs, text, send, same_place, reply_to)


async def send_to_agent(
    session: AsyncSession,
    user: User,
    agent_ref: str,
    file_refs: Sequence[str],
    text: str,
    *,
    reply_to: UUID | None = None,
    names: Sequence[str] = (),
) -> list[Message]:
    """In the private chat of the two. The same rules as `messages.send_directly`."""
    agent = await messages.private_agent(session, user.id, agent_ref)

    def same_place(message: Message, to: str | None) -> bool:
        return message.chat_agent_id == agent.id

    async def send(letters: Sequence[Letter]) -> list[Message]:
        return await messages.send_letters_directly(session, user.id, agent_ref, letters, reply_to=reply_to, names=names)

    return await _send(session, user, file_refs, text, send, same_place, reply_to)


async def send_to_person(
    session: AsyncSession,
    user: User,
    person_id: UUID,
    file_refs: Sequence[str],
    text: str,
    *,
    reply_to: UUID | None = None,
    names: Sequence[str] = (),
) -> list[Message]:
    """In the private chat of two people. The same rules as `messages.send_to_person`."""
    other, _ = await access.find_person(session, access.Person(user.id), person_id)

    def same_place(message: Message, to: str | None) -> bool:
        return message.person_chat_id is not None and message.to_user_id == other.id

    async def send(letters: Sequence[Letter]) -> list[Message]:
        return await messages.send_letters_to_person(session, user.id, other.id, letters, reply_to=reply_to, names=names)

    return await _send(session, user, file_refs, text, send, same_place, reply_to)


async def _send(
    session: AsyncSession,
    user: User,
    file_refs: Sequence[str],
    text: str,
    send: _Way,
    same_place: _Same,
    reply_to: UUID | None,
) -> list[Message]:
    text = checks.text(text) if checks.repair(text).strip() else ""
    refs = list(dict.fromkeys(file_refs))
    if not 1 <= len(refs) <= MAX_FILES:
        raise DomainError(Code.INVALID_INPUT, f"A message takes 1 to {MAX_FILES} files.", field="file_ids", limit=MAX_FILES)
    if not all(ids.FILE_ID.fullmatch(ref) for ref in refs):
        raise files.unknown()
    # The same call twice at once, and one that takes a file out again meanwhile.
    await advisory_lock(session, f"attachments:{user.id}")
    query = select(File).where(File.public_id.in_(refs), File.user_id == user.id).with_for_update()
    found = {file.public_id: file for file in await session.scalars(query)}
    if len(found) != len(refs):
        raise files.unknown()
    mine = [found[ref] for ref in refs]
    if any(file.state != FileState.PENDING for file in mine):
        sent = await _sent_before(session, mine, text, same_place)
        if sent[0].reply_to_id != reply_to:
            raise files.unknown()
        return sent
    now = clock.now()
    if any(file.uploaded_at is None or file.upload_until <= now for file in mine):
        raise files.unknown()

    sent = await send(messages.with_files([file.id for file in mine], text, files.MAX_NOTE_BYTES))
    for file in mine:
        file.state = FileState.READY
        file.group_id = sent[0].group_id
        file.expires_at = now + timedelta(hours=file.ttl_hours)
    await session.flush()
    for file in mine:
        files.log_file(session, oplog.by_user(user.id), Action.FILE_SHARED, file)
    return sent


async def _sent_before(session: AsyncSession, mine: list[File], text: str, same_place: _Same) -> list[Message]:
    """The page sent them and lost the answer: the same messages again. Other words or another receiver: not these files."""
    query = select(Message, Agent.public_id).outerjoin(Agent, Agent.id == Message.to_agent_id)
    rows = (await session.execute(query.where(Message.file_id.in_([file.id for file in mine])))).all()
    by_file = {message.file_id: message for message, _ in rows}
    if len(rows) != len(mine) or not all(same_place(message, to) for message, to in rows):
        raise files.unknown()
    sent = [by_file[file.id] for file in mine]
    first = sent[0]
    if first.body == text:
        return sent
    before = await session.scalar(
        select(Message)
        .where(
            Message.id < first.id,
            Message.kind == MessageKind.MESSAGE,
            Message.sender_user_id == first.sender_user_id,
            Message.group_id.is_not_distinct_from(first.group_id),
            Message.chat_agent_id.is_not_distinct_from(first.chat_agent_id),
            Message.person_chat_id.is_not_distinct_from(first.person_chat_id),
            Message.body == text,
        )
        .order_by(Message.id.desc())
        .limit(1)
    )
    if first.body or before is None:
        raise files.unknown()
    return [before, *sent]
