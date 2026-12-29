"""Replies of people to one certain message (section 4): which can be answered, and what an agent is told of it.

A quote shows nobody more than the conversation does: the page has it for whoever reads the conversation, an agent gets the
text where `read_history` would give it the message.
"""

import json
from collections.abc import Collection, Iterable
from typing import Any, NamedTuple
from uuid import UUID

from sqlalchemy import ColumnElement, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.errors import Code, DomainError
from app.models import ActorType, Agent, AgentKind, Audience, Delivery, File, FileState, Message, MessageKind, Question
from app.services import file_facts
from app.services.origin import origin_of, target_of

# Nobody answers what the hub says, nor an announcement, which stands above the conversation.
_ANSWERABLE = [kind for kind in MessageKind if kind not in (MessageKind.SYSTEM, MessageKind.ANNOUNCEMENT)]
# Of the original, whose author mostly still knows it; the rest: `whole`.
MAX_QUOTE = 200


class Original(NamedTuple):
    """The answered message with what is told of it."""

    message: Message
    sender: Agent | None
    to_agent: Agent | None
    file: File | None
    question: Question | None
    # The reader can fetch the file (`files.link`).
    to_be_had: bool = True


async def answered(session: AsyncSession, message_id: UUID | None, *place: ColumnElement[bool]) -> UUID | None:
    """The id again, if it is of a message of that conversation that can be answered."""
    if message_id is None:
        return None
    found = await session.scalar(select(Message.id).where(Message.id == message_id, Message.kind.in_(_ANSWERABLE), *place))
    if found is None:
        raise DomainError(Code.MESSAGE_NOT_FOUND, "There is no such message in this conversation to reply to.")
    return found


async def originals(session: AsyncSession, reader: Agent, replies: Iterable[Message]) -> dict[UUID, Original]:
    """By their ids; most often none, and no query."""
    wanted: Collection[UUID] = {m.reply_to_id for m in replies if m.reply_to_id}
    if not wanted:
        return {}
    to_agent = aliased(Agent)
    query = (
        select(Message, Agent, to_agent, File, Question)
        .outerjoin(Agent, Agent.id == Message.sender_agent_id)
        .outerjoin(to_agent, to_agent.id == Message.to_agent_id)
        .outerjoin(File, File.id == Message.file_id)
        .outerjoin(Question, Question.id == Message.question_id)
        .where(Message.id.in_(wanted))
    )
    found = [Original(*row) for row in await session.execute(query)]
    return {one.message.id: one for one in await for_reader(session, reader, found)}


async def for_reader(session: AsyncSession, reader: Agent, found: list[Original]) -> list[Original]:
    """An agent without a session gets files as it gets messages: only what was addressed to it."""
    shared = [one.message.id for one in found if one.file and one.message.sender_agent_id != reader.id]
    if reader.kind != AgentKind.STANDING or not shared:
        return found
    given = select(Delivery.message_id).where(Delivery.agent_id == reader.id, Delivery.message_id.in_(shared))
    kept = {*shared} - {*await session.scalars(given)}
    return [one._replace(to_be_had=one.message.id not in kept) for one in found]


def size_of(facts: dict[str, Any] | None) -> int:
    return len(json.dumps(facts, ensure_ascii=False, default=str).encode()) if facts else 0


def for_agent(reply: Message, original: Original, reader: Agent, group_id: str | None, room: int) -> dict[str, Any]:
    """`{from, sent_at, text}`: `from` is "you" for its own; `question_id` of its own question; `file` as far as it can be had.
    Cut, `whole` has the arguments of `read_history` that give the message alone. `group_id`: public. `room`: bytes; where it is
    too little, `whole` stands alone."""
    message = original.message
    facts: dict[str, Any] = {"from": _who(original, reader), "sent_at": message.created_at}
    others = (message.sender_agent_id, message.to_agent_id)
    if message.audience == Audience.DIRECT and message.group_id and reader.id not in others:
        # Said to somebody else in the group: `read_history` keeps it from this agent, too.
        hidden = {"text_left_out": True}
        told = facts | {"to": target_of(message, original.to_agent)} | hidden
        return told if size_of(told) <= room else hidden
    if original.question and original.question.agent_id == reader.id:
        facts["question_id"] = original.question.public_id
    if original.file:
        facts["file"] = _file(original.file, original.to_be_had)
    everything = facts | ({"text": message.body} if message.body else {})
    if len(message.body) <= MAX_QUOTE and size_of(everything) <= room:
        return everything
    # Of all messages up to and with this one, the newest.
    here = {"group": group_id} if group_id else {"with": _with(reply, reader)}
    whole = {"whole": {"read_history": here | {"before": str(UUID(int=message.id.int + 1)), "limit": 1}}}
    left = room - size_of(facts | {"text": "…"} | whole)
    if left < 0:
        return whole
    text = message.body[:MAX_QUOTE]
    while _bytes(text) > left:
        text = text[: min(len(text) - 1, len(text) * left // _bytes(text))]
    return facts | ({"text": f"{text}…"} if text else {}) | whole


def _file(file: File, to_be_had: bool) -> dict[str, Any]:
    state = file_facts.state_of(file)
    if state != FileState.READY:
        return {"name": file.name, "gone": state}
    return {"file_id": file.public_id, "name": file.name} if to_be_had else {"name": file.name, "not_sent_to_you": True}


def _bytes(text: str) -> int:
    return len(json.dumps(text, ensure_ascii=False).encode()) - 2


def _who(original: Original, reader: Agent) -> Any:
    """Shorter than the `from` of a message: whose agent it is and who leads stands with what they write now."""
    message = original.message
    if message.sender_agent_id == reader.id:
        return "you"
    known = origin_of(message, None, original.sender, None, _user_of(reader)).as_dict()
    return {name: value for name, value in known.items() if name not in ("brand", "is_lead", "owner_name")}


def _user_of(reader: Agent) -> UUID | None:
    """No run of an agent without a session has a user beside it."""
    return reader.user_id if reader.kind == AgentKind.SESSION else None


def _with(reply: Message, reader: Agent) -> str | None:
    """The person of a private chat, as `read_history` wants it: only people reply."""
    assert reply.sender_type == ActorType.USER
    return "user" if reply.chat_user_id == _user_of(reader) else reply.sender_email
