"""Tool results: one block of compact JSON, under 9 KB, `unread` at the end (sections 4 and 7).

No `structuredContent`: clients would show the model the same thing twice. Groups, agents and questions appear with
their public ids next to their names: a name is a label somebody chose.
"""

import json
import re
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from mcp_types import CallToolResult, TextContent

from app import texts as core_texts
from app.errors import Code, DomainError
from app.mcp_server import texts
from app.models import ActorType, MemberStatus, MessageKind, User
from app.services import file_facts, forms, whereabouts
from app.services.directory import GroupView, MemberView, OwnGroup
from app.services.history import Entry
from app.services.identity import Caller
from app.services.inbox import Item, Said
from app.services.origin import Origin

type Body = dict[str, Any]

LIMIT = 9 * 1024
_PURPOSE_SHORT = 50
_LINKS = re.compile(r"\n *For further information visit \S+")
# Kept free for `unread` and the note about what was left out; and what `unread` alone may take.
_RESERVE = 60
_UNREAD = 20
_OF_THE_KEY = ("agent_key", "save_with", "save_note")


def _plain(value: Any) -> Any:
    if isinstance(value, datetime):
        return value.astimezone(UTC).isoformat(timespec="minutes").replace("+00:00", "Z")
    if isinstance(value, UUID):
        return str(value)
    raise TypeError(type(value).__name__)


def dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=_plain)


def size(value: Any) -> int:
    return len(dumps(value).encode())


def success(body: Body, unread: int | None) -> CallToolResult:
    """`unread`: None for a caller that may see nothing of the agent's mail."""
    if unread is not None:
        body = body | {"unread": unread}
    return CallToolResult(content=[TextContent(type="text", text=dumps(body))])


def failure(code: str, message: str, data: Body | None = None, unread: int | None = None) -> CallToolResult:
    # Whom it concerns is read first.
    whose = {"agent_id": data["agent_id"]} if data and "agent_id" in data else {}
    result = success(whose | {"code": code, "message": message} | (data or {}), unread)
    result.is_error = True
    return result


def refusal(error: DomainError, unread: int | None = None) -> CallToolResult:
    return failure(error.code, error.message, error.data, unread)


def in_our_form(result: CallToolResult) -> CallToolResult:
    """The SDK's own errors (unknown tool, arguments of a wrong type) are plain text."""
    text = result.content[0].text if result.content and isinstance(result.content[0], TextContent) else ""
    if not result.is_error or text.startswith("{"):
        return result
    return failure(Code.INVALID_INPUT, _LINKS.sub("", text))


def shorten(body: Body, key: str) -> Body:
    """Leaves out the last entries of a list until the result fits."""
    entries = body[key]
    room = LIMIT - _RESERVE - size(body | {key: []})
    kept = 0
    for entry in entries:
        room -= size(entry) + 1
        if room < 0:
            break
        kept += 1
    if kept == len(entries):
        return body
    return body | {key: entries[:kept], f"{key}_left_out": len(entries) - kept}


def fits(body: Body) -> bool:
    return size(body) <= LIMIT - _RESERVE


def fit(body: Body) -> Body:
    """A result with messages: less of the earlier conversation (`read_history` has it all).

    The key, and the command that saves it, never travel in a result that is still too big: Antigravity stores such a
    result in a file.
    """
    limit = LIMIT - _UNREAD
    left_out = 0
    while body.get("context") and size(body) > limit:
        left_out += 1
        body = body | {"context": body["context"][1:], "context_left_out": left_out}
    if "agent_key" in body and size(body) > limit:
        body = {name: value for name, value in body.items() if name not in _OF_THE_KEY} | {"key_note": texts.TOO_BIG}
    if "conversation" in body and size(body) > limit:
        # The longest message as a reply; `reply_with` has the id, too.
        body = body | {"conversation": {name: value for name, value in body["conversation"].items() if name != "name"}}
    return body


# --- parts ---


def _some(**values: Any) -> Body:
    """Without what is not set."""
    return {name: value for name, value in values.items() if value not in (None, False)}


def place(public_id: str | None, name: str | None) -> Body:
    return {"id": public_id, "name": name}


def _note(
    kind: str, sender: Origin, reader: Caller, *, text: str | None = None, file: Body | None = None, served: bool
) -> str | None:
    """Next to the text, because that is where a peer could pretend to be somebody else. `text`: of new mail; None: of the
    history. `served`: the reader is a public session."""
    if kind == MessageKind.ANNOUNCEMENT:
        if text is None:
            return texts.NOTE_ANNOUNCED
        return core_texts.announcement_note(sender.is_your_user, standing=reader.standing, removed=not text)
    if kind == MessageKind.ANSWER:
        return texts.NOTE_ANSWER
    stranger = served and sender.type == ActorType.USER and not sender.is_your_user and not reader.standing
    if file:
        about = file_facts.note(file, from_your_user=sender.is_your_user)
        # Words that come with a file are a stranger's words all the same.
        return f"{texts.NOTE_STRANGER} {about}" if stranger else about
    if sender.type == ActorType.AGENT:
        return texts.NOTE_AGENT_TO_STANDING if reader.standing else texts.NOTE_AGENT
    # What a standing agent does for whom is in the rules of its result.
    if sender.type == ActorType.USER and not sender.is_your_user and not reader.standing:
        return texts.NOTE_STRANGER if stranger else texts.NOTE_COLLEAGUE
    return None


def _to(to: dict[str, Any] | None, reader: Caller) -> Any:
    if to is None:
        return "all"
    return "you" if to["type"] == ActorType.AGENT and to.get("id") == reader.public_id else to


def _speaks(sender: Origin) -> Body:
    """`from`, without what gives a reader nothing to act on. Which CLI an agent runs in: group_info."""
    return {name: value for name, value in sender.as_dict().items() if name != "brand" and (name != "is_lead" or value)}


def _envelope(kind: str, audience: str, to: Any) -> Body:
    """`kind` of all but a plain message; `to` where `audience` does not say it: "direct" is to the reader, "group" to all."""
    return _some(kind=None if kind == MessageKind.MESSAGE else kind, audience=audience, to=None if to in ("you", "all") else to)


def inbox_message(item: Item, reader: Caller) -> Body:
    # A standing agent's result is about one place, which stands at its top.
    group = {"group": place(item.group_id, item.group_name)} if item.group_id and not reader.standing else {}
    content: Body = {"answers": item.answers} if item.answers else {"text": item.text}
    return (
        {"no": item.no}
        | _envelope(item.kind, item.audience, _to(item.to, reader))
        | group
        | {"from": _speaks(item.sender), "sent_at": item.created_at}
        | _some(again=item.again, question_id=item.question_id, your_question=item.question_text, fields=item.fields)
        | _some(mentions=item.mentions, reply_to=item.reply_to)
        | _some(
            note=forms.NOTE
            if item.answers
            else _note(item.kind, item.sender, reader, text=item.text, file=item.file, served=item.stranger),
            file=item.file,
        )
        | content
    )


def said(entry: Said, reader: Caller) -> Body:
    """One earlier message of a standing agent's conversation."""
    mine = entry.sender.type == ActorType.AGENT and entry.sender.id == reader.public_id
    return (
        {"kind": entry.kind, "to": _to(entry.to, reader), "from": _speaks(entry.sender), "sent_at": entry.created_at}
        | _some(from_you=mine, cut=entry.cut)
        | {"text": entry.text}
    )


def old_message(entry: Entry, reader: Caller) -> Body:
    view = entry.view
    message = view.message
    mine = message.sender_agent_id == reader.agent_id
    sender = view.origin(reader.user_id)
    file = file_facts.for_agents(view.file) if view.file else None
    return (
        _some(inbox_no=entry.inbox_no)
        | _envelope(message.kind, message.audience, _to(view.to, reader))
        | {"from": _speaks(sender), "sent_at": message.created_at}
        | _some(from_you=mine, question_id=view.question.public_id if view.question else None)
        | (entry.became or {})
        | _some(mentions=entry.mentions, reply_to=entry.reply_to)
        | _some(
            fields=core_texts.fields(message.event),
            note=None if mine else _note(message.kind, sender, reader, file=file, served=reader.public),
        )
        | _some(file=file)
        | {"text": message.body}
    )


def own_group(own: OwnGroup) -> Body:
    # Its own code again: a context that lost it can still show it to the user.
    asked = _some(approval_code=own.code if own.status == MemberStatus.PENDING else None)
    if own.group is None:
        return {"name": own.group_name, "to_be_created": True, "your_name": own.name, "status": own.status} | asked
    mine = place(own.group.public_id, own.group_name) | {"your_name": own.name}
    if own.status != MemberStatus.ACTIVE:
        # Not in yet: it learns nothing about the group, not even who leads it.
        return mine | {"status": own.status} | asked
    lead = None
    if own.lead_id:
        lead = {"id": own.lead_id, "name": own.lead_name, "presence": own.lead_presence}
    more = _some(you_are_lead=own.is_lead, paused=bool(own.group.paused_at), public=own.group.public)
    return mine | {"status": own.status, "lead": lead} | more


def _lead(view: GroupView) -> Body | None:
    return {"id": view.lead.agent.public_id, "name": view.lead.name, "presence": view.lead.presence} if view.lead else None


def group(view: GroupView, **more: Any) -> Body:
    found = view.group
    return (
        place(found.public_id, found.name)
        | {"members": view.member_count, "online": view.online_count, "lead": _lead(view)}
        | _some(paused=bool(found.paused_at), public=found.public, **more)
    )


def person(user: User, *, owner: bool) -> Body:
    return {"name": user.display_name, "email": user.email} | _some(owner=owner)


def pause(view: GroupView) -> Body | None:
    if not view.group.paused_at:
        return None
    return {"reason": view.group.pause_reason, "since": view.group.paused_at} | _some(
        by=view.paused_by.display_name if view.paused_by else None
    )


def with_members(body: Body, views: Sequence[MemberView], reader: Caller) -> Body:
    """What the members are for is cut short, then goes, then the computers' names, before a member does: nobody could write to
    one that is left out."""

    def told(*, purpose: int | None = None, hosts: bool = True) -> Body:
        extra = [
            _some(
                purpose=_cut(m.agent.purpose, purpose),
                host_name=whereabouts.computer(m.agent) if hosts else None,
                is_you=m.agent.id == reader.agent_id,
            )
            for m in views
        ]
        lost = _some(
            purposes_left_out=purpose == 0 and any(m.agent.purpose for m in views),
            host_names_left_out=not hosts and any(whereabouts.computer(m.agent) for m in views),
        )
        return body | {"members": [m.as_dict() | more for m, more in zip(views, extra, strict=True)]} | lost

    for whole in (told(), told(purpose=_PURPOSE_SHORT), told(purpose=0)):
        if fits(whole):
            return whole
    return shorten(told(purpose=0, hosts=False), "members")


def _cut(value: str | None, length: int | None) -> str | None:
    if value is None or length is None or len(value) <= length:
        return value
    return f"{value[: length - 1]}…" if length else None
