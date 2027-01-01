"""What an agent receives (section 4): offer, re-offer, explicit acknowledgement.

A session agent gets its oldest unconfirmed messages. An agent without a session gets one conversation per call: the messages
of one sender in one place, with what was said there before and who can read an answer (section 2). So does a public one, but
for what stands around it: in a mixed batch nothing would tell for whom it works, and what of it is private.
"""

import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from typing import Any, NamedTuple
from uuid import UUID

from sqlalchemy import ColumnElement, Row, Select, and_, exists, false, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app import clock, texts
from app.db import lock_agent
from app.models import (
    ActorType,
    Agent,
    AgentKind,
    Audience,
    Delivery,
    DeliveryState,
    File,
    Group,
    Membership,
    MemberStatus,
    Message,
    MessageKind,
    Presence,
    Question,
    User,
)
from app.services import (
    access,
    announcements,
    checks,
    directory,
    file_facts,
    forms,
    invite_facts,
    leads,
    mentions,
    receipts,
    replies,
)
from app.services.access import LOUD_OFFERS
from app.services.announcements import Announcement
from app.services.origin import Origin, origin_of, target_of
from app.settings import get_settings

MAX_ITEMS = 20
# A tool result stays under 9 KB: this is for the messages, the rest for what is said around them.
MAX_BYTES = 9 * 1024 - 1200
WRAPPER_BYTES = 340
# `save_with`, `save_note` and the longer `next` beside a message that brings a key worth saving (`mcp_server/texts.py`).
SAVE_BYTES = 2030
# Of the question that an answer belongs to; the agent asked it itself.
MAX_QUOTE = 200
# The other members in what a joining agent is told; `group_info` has them all.
FACT_BYTES = 1500
# What an announcement, and `texts.APART`, take beyond this goes off that list: all stand beside `save_with`.
LONG_ANNOUNCEMENT = 1550
# What a standing agent gets of the conversation so far: it starts every run with an empty context.
CONTEXT_ITEMS = 10
CONTEXT_CHARS = 240
CONTEXT_BYTES = 2400
READERS_EVERYONE = "everyone on the hub and the member agents"
# Of a private group: every address, as an installed job can hold each against its own rules. More than that is only counted.
MAX_READERS = 20
MAX_READER_BYTES = 700


class Unread(NamedTuple):
    """`waiting`: never shown. `unacked`: shown, but the agent has not confirmed them with `last_seen` yet."""

    waiting: int
    unacked: int

    def __bool__(self) -> bool:
        return self.waiting + self.unacked > 0


@dataclass(frozen=True, slots=True)
class Item:
    no: int
    message_id: UUID
    kind: str
    audience: str
    text: str
    created_at: datetime
    group_id: str | None  # public id; None: a private chat
    group_name: str | None
    sender: Origin
    to: dict[str, Any] | None  # None: to the whole group
    question_id: str | None  # of an answer: the question it belongs to
    question_text: str | None  # its beginning
    fields: dict[str, Any] | None  # of a system message: its facts as data; `_facts` in the copy of the agent that joined
    again: bool  # was shown before and not confirmed
    answers: list[dict[str, Any]] | None = None  # of an answer to a form (`forms.for_agent`), in place of `text`
    file: dict[str, Any] | None = None  # of kind `file`: `file_facts.for_agents`; `text` is the sender's note
    saves_key: bool = False  # `texts.saves_key`; the key and the link are never in an item
    reply_to: dict[str, Any] | None = None  # `replies.for_agent`
    mentions: list[str] | None = None  # `mentions.for_agent`

    stranger: bool = False  # from a person who is not its user, and the reader is a public session: any user may write to it


@dataclass(frozen=True, slots=True)
class Said:
    """One earlier message of a conversation, possibly cut."""

    message_id: UUID
    kind: str
    text: str
    cut: bool
    created_at: datetime
    sender: Origin
    to: dict[str, Any] | None


class _Keys(NamedTuple):
    group_id: UUID | None
    chat_user_id: UUID | None
    sender_type: str
    sender_user_id: UUID | None
    sender_agent_id: UUID | None


@dataclass(frozen=True, slots=True)
class Waiting:
    """A conversation that waits for a standing agent: one place, one sender."""

    group_id: str | None  # public id; None: the private chat with `person`
    group_name: str | None
    person: str | None  # e-mail of the private chat's person
    sender: Origin
    keys: _Keys = field(repr=False, compare=False)  # the same, as the database knows it
    group_readers: tuple[str, str] | None = None  # `_group_readers`, of a private group
    out: bool = False  # of a private group that the agent is out of: it hears that, and nothing else of the group

    @property
    def place(self) -> dict[str, Any]:
        if self.group_id:
            return {"type": "group", "id": self.group_id, "name": self.group_name}
        return {"type": "private", "with": self.person}

    @property
    def readers(self) -> str:
        """Who can read an answer posted there. Not to be told when `out`."""
        if self.group_id:
            return self.group_readers[0] if self.group_readers else READERS_EVERYONE
        return f"one person: {self.person}"

    @property
    def readers_counted(self) -> str:
        """The same where there is no room for addresses."""
        return self.group_readers[1] if self.group_readers else self.readers

    @property
    def private_group(self) -> bool:
        return self.group_readers is not None

    @property
    def reply(self) -> dict[str, Any] | None:
        """Arguments of `send_message` that answer there; None after hub notices only."""
        to = self.sender.email if self.sender.type == ActorType.USER else self.sender.id
        return {"group": self.group_id, "to": to} if to else None


@dataclass(frozen=True, slots=True)
class Conversation:
    waiting: Waiting
    context: tuple[Said, ...]  # oldest first
    # Of its group: a run starts with an empty context.
    announcement: Announcement | None = None
    duties: str | None = None  # where this agent is the lead


@dataclass(frozen=True, slots=True)
class Batch:
    items: tuple[Item, ...] = ()
    more: bool = False
    size: int = 0  # bytes, as `cost` counts them
    conversation: Conversation | None = None  # standing agents only
    report_to: str | None = None  # `_report_to`

    @property
    def last_no(self) -> int | None:
        return self.items[-1].no if self.items else None


_SenderAgent = aliased(Agent)
_ToAgent = aliased(Agent)
_Found = tuple[Delivery, Message, Group | None, Agent | None, User | None, Question | None, File | None]


def text_size(text: str) -> int:
    """Bytes of the text as the agent gets it: in JSON, where a quote or a line break takes two."""
    return len(json.dumps(text, ensure_ascii=False).encode())


def cost(item: Item) -> int:
    around = text_size(item.group_name or "") + text_size(item.question_text or "")
    data = len(json.dumps(item.fields, ensure_ascii=False, default=str).encode()) if item.fields else 0
    said = text_size(item.text)
    if item.answers:
        # Their note is longer than the one that `WRAPPER_BYTES` has room for.
        said = len(json.dumps(item.answers, ensure_ascii=False).encode()) + len(forms.NOTE)
    if item.kind == MessageKind.ANNOUNCEMENT:
        said += len(texts.announcement_note(item.sender.is_your_user, standing=False))
    saving = SAVE_BYTES if item.saves_key else 0
    beside = file_cost(item.file) + saving + replies.size_of(item.reply_to) + mentions.size_of(item.mentions)
    return said + item.sender.size + around + data + beside + WRAPPER_BYTES


def file_cost(facts: dict[str, Any] | None) -> int:
    """Bytes that a message of kind `file` takes beyond its text: the facts and the warning next to them."""
    if not facts:
        return 0
    return len(json.dumps(facts, ensure_ascii=False, default=str).encode()) + file_facts.NOTE_BYTES


def _said_cost(said: Said) -> int:
    return text_size(said.text) + said.sender.size + WRAPPER_BYTES // 2


def quiet() -> ColumnElement[bool]:
    """Of a message: one of the hub's quiet ones (`texts.QUIET`)."""
    return func.coalesce(and_(Message.kind == MessageKind.SYSTEM, Message.event["type"].astext.in_(texts.QUIET)), false())


def loud() -> ColumnElement[bool]:
    """Of a delivery: a reason to end a wait and to be counted as unread. Not so a quiet message: it comes along with the
    next one that is."""
    return ~exists().where(Message.id == Delivery.message_id, quiet())


async def had_name(session: AsyncSession, agent_id: UUID, group_id: UUID, name: str) -> list[str]:
    """Agents of the group (public ids, the first holder first) that lost this name by an alias, as far as this agent has
    not been told yet: whoever has the name now may not be the one it means."""
    query = (
        select(Message.event)
        .join(Delivery, Delivery.message_id == Message.id)
        .where(
            Delivery.agent_id == agent_id,
            Delivery.state == DeliveryState.PENDING,
            Message.group_id == group_id,
            Message.kind == MessageKind.SYSTEM,
            Message.event["type"].astext == texts.Event.ALIASED,
        )
        .order_by(Delivery.inbox_no)
    )
    lines = [event for event in await session.scalars(query) if event]
    wanted = checks.look(name)
    return list(dict.fromkeys(line["agent_id"] for line in lines if checks.look(line["old_name"]) == wanted))


async def unread(session: AsyncSession, agent_id: UUID, *, but: Sequence[int] = ()) -> Unread:
    """Only what it can be given (`access.reaches`): any other would never go away. `but`: without these numbers."""
    agent = await session.get_one(Agent, agent_id)
    query = (
        select(Delivery.state, func.count())
        .join(Message, Message.id == Delivery.message_id)
        .where(Delivery.agent_id == agent_id, Delivery.state != DeliveryState.ACKED, ~quiet(), access.reaches(agent))
        .where(Delivery.inbox_no.not_in(but))
        .group_by(Delivery.state)
    )
    counts = dict((await session.execute(query)).all())
    return Unread(counts.get(DeliveryState.PENDING, 0), counts.get(DeliveryState.OFFERED, 0))


async def ack(session: AsyncSession, agent_id: UUID, last_seen: int) -> int:
    """Confirms what was shown up to `last_seen`. A number the agent made up cannot confirm what it never got.

    A standing agent's runs each get one conversation, so its number confirms the batch that this row was given out with
    and nothing else: another person's request, given to a run that died, stays for the next run.
    """
    if last_seen <= 0:
        return 0
    agent = await lock_agent(session, agent_id)
    upto = Delivery.inbox_no <= min(last_seen, 2**63 - 1)
    if agent.kind != AgentKind.STANDING:
        return await receipts.ack(session, agent_id, upto)
    given = select(Delivery.offered_at).where(Delivery.agent_id == agent_id, Delivery.inbox_no == last_seen)
    shown_at = await session.scalar(given)
    if shown_at is None:
        return 0
    # One update marks a batch, so its rows carry one time.
    return await receipts.ack(session, agent_id, and_(upto, Delivery.offered_at == shown_at))


async def ack_answered(
    session: AsyncSession,
    agent: Agent,
    group_id: UUID | None,
    chat_user_id: UUID | None,
    *,
    to_user_id: UUID | None = None,
    to_agent_id: UUID | None = None,
) -> int:
    """A standing agent answered: that confirms what its run was given of the conversation it answered, and no other
    person's request in the same place. The agent must be locked.

    `to_user_id`, `to_agent_id`: whom it answered. Neither: it spoke to the whole group, which answers the batch that
    was given out there last.
    """
    place = (
        Message.group_id == group_id
        if group_id
        else and_(Message.group_id.is_(None), Message.chat_agent_id == agent.id, Message.chat_user_id == chat_user_id)
    )
    there = select(Message.id).where(place)
    if to_user_id or to_agent_id:
        from_them = and_(
            Message.sender_type != ActorType.SYSTEM,
            Message.sender_user_id.is_not_distinct_from(to_user_id),
            Message.sender_agent_id.is_not_distinct_from(to_agent_id),
        )
        return await receipts.ack(
            session, agent.id, Delivery.message_id.in_(there.where(or_(Message.sender_type == ActorType.SYSTEM, from_them)))
        )
    # One update marks a batch, so its rows carry one time.
    offered = and_(Delivery.agent_id == agent.id, Delivery.state == DeliveryState.OFFERED, Delivery.message_id.in_(there))
    last = await session.scalar(select(func.max(Delivery.offered_at)).where(offered))
    if last is None:
        return 0
    return await receipts.ack(session, agent.id, and_(Delivery.message_id.in_(there), Delivery.offered_at == last))


async def take(
    session: AsyncSession,
    agent_id: UUID,
    *,
    max_items: int = MAX_ITEMS,
    max_bytes: int = MAX_BYTES,
    cost: Callable[[Item], int] = cost,
) -> Batch:
    """The oldest unconfirmed messages (of a standing agent: of its oldest waiting conversation), marked as offered;
    those shown fewer than twice first, the rest fills the batch. Quiet ones take what room the others leave: however many
    wait, they hold up no message.

    One message is never cut or skipped: if the first alone is over `max_bytes`, it comes alone.
    """
    agent = await lock_agent(session, agent_id)
    query = _items_query(agent).where(Delivery.state != DeliveryState.ACKED)
    waiting = None
    if agent.kind == AgentKind.STANDING:
        waiting = await next_conversation(session, agent)
        if waiting is None:
            return Batch()
        query = query.where(_same_conversation(waiting.keys))
        max_bytes -= CONTEXT_BYTES
    # What was shown twice gives way: else a reader that never confirms gets its oldest messages for ever, every wait
    # ends at once on the ones behind them, and those are never shown. Up to the second showing the order is the inbox's,
    # so a number confirms nothing that was in a lost result only.
    order = (Delivery.offers >= LOUD_OFFERS, quiet(), Delivery.inbox_no)
    served = agent.public and agent.kind == AgentKind.SESSION
    if served:
        # However much others write to it, its own user gets through: "stop" does not wait behind their jobs.
        own_first = Message.sender_user_id.is_distinct_from(agent.user_id)
        order = (Delivery.offers >= LOUD_OFFERS, quiet(), Delivery.offers == 0, own_first, Delivery.inbox_no)
        first = (await session.execute(query.order_by(None).order_by(*order).limit(1))).first()
        if first is None:
            return Batch()
        query = query.where(_same_conversation(_keys_of(first[1])))
    rows = (await session.execute(query.order_by(None).order_by(*order).limit(max_items + 1))).all()
    answered = await replies.originals(session, agent, [row[1] for row in rows])
    # As they were before this call.
    offers = {row[0].inbox_no: row[0].offers for row in rows}
    chosen: list[Item] = []
    size = 0
    for row in rows[:max_items]:
        item = _item(agent, row, facts=await _facts(session, agent, row), duties=await _duties(session, agent, row))
        item = _replying(agent, row, item, answered)
        if chosen and size + cost(item) > max_bytes:
            break
        size += cost(item)
        chosen.append(item)
    if not chosen:
        return Batch()
    # Changed between its approval and now: the new member reads that version among the facts of its group, not once more
    # as a message. Not so beside an approval that comes `again`: it may only confirm that one.
    fresh = [item.fields for item in chosen if item.fields and not item.again]
    told = {facts["announcement"]["version"] for facts in fresh if "announcement" in facts}
    if told:
        chosen = [item for item in chosen if str(item.message_id) not in told]
        rows = [row for row in rows if str(row[1].id) not in told]
        await session.execute(
            update(Delivery)
            .where(Delivery.agent_id == agent_id, Delivery.message_id.in_([UUID(version) for version in told]))
            .values(state=DeliveryState.ACKED, acked_at=clock.now())
            .execution_options(synchronize_session=False)
        )
        size = sum(cost(item) for item in chosen)
    # Read in the order of the inbox; the last number is the highest.
    chosen.sort(key=lambda item: item.no)
    await session.execute(
        update(Delivery)
        .where(Delivery.agent_id == agent_id, Delivery.inbox_no.in_([i.no for i in chosen]))
        .values(state=DeliveryState.OFFERED, offered_at=clock.now(), offers=Delivery.offers + 1)
        .execution_options(synchronize_session=False)
    )
    # What a browser shows changes with the first offer (delivered) and with the one that makes it "not confirmed".
    await receipts.hint(session, [i.message_id for i in chosen if offers[i.no] < LOUD_OFFERS])
    left = and_(
        Delivery.agent_id == agent_id, Delivery.state != DeliveryState.ACKED, Delivery.inbox_no.not_in([i.no for i in chosen])
    )
    conversation = None
    more = False
    if waiting is not None:
        conversation = await _conversation(session, agent, waiting, chosen)
        size += sum(_said_cost(said) for said in conversation.context)
        more = await session.scalar(select(Delivery.inbox_no).where(left).limit(1)) is not None
    elif served or len(rows) > len(chosen):
        more = await session.scalar(select(Delivery.inbox_no).where(left, loud()).limit(1)) is not None
        # A quiet one of an earlier batch that found no room in this one waits as before: that batch may be lost, and the
        # number of this one would confirm it.
        # So does any other where the order is not the inbox's.
        waits = or_(~loud(), Delivery.offers < LOUD_OFFERS) if served else ~loud()
        await session.execute(
            update(Delivery)
            .where(left, Delivery.state == DeliveryState.OFFERED, waits)
            .values(state=DeliveryState.PENDING)
            .execution_options(synchronize_session=False)
        )
    report_to = await _report_to(session, agent, [row for row in rows if row[0].inbox_no in {item.no for item in chosen}])
    return Batch(tuple(chosen), more=more, size=size, conversation=conversation, report_to=report_to)


async def reread(session: AsyncSession, agent_id: UUID, numbers: Sequence[int], more: bool = False) -> Batch:
    """A batch that was given out before, whatever happened to it since."""
    agent = await session.get_one(Agent, agent_id)
    rows = (await session.execute(_items_query(agent).where(Delivery.inbox_no.in_(numbers)))).all()
    answered = await replies.originals(session, agent, [row[1] for row in rows])
    items = [
        _item(agent, row, shown=1, facts=await _facts(session, agent, row), duties=await _duties(session, agent, row))
        for row in rows
    ]
    items = [_replying(agent, row, item, answered) for row, item in zip(rows, items, strict=True)]
    if len(items) > 1 and sum(cost(item) for item in items) > MAX_BYTES:
        # What is told about the group is as of now, and can have grown.
        kept = [await invite_facts.lines(session, agent, row[1].event) for row in rows]
        items = [
            _replying(agent, row, _item(agent, row, shown=1, facts=facts), answered)
            for row, facts in zip(rows, kept, strict=True)
        ]
    conversation = None
    if agent.kind == AgentKind.STANDING and rows:
        spoken = next((row for row in rows if row[1].kind != MessageKind.SYSTEM), rows[0])
        conversation = await _conversation(session, agent, await _waiting_of(session, agent, spoken), items)
    size = sum(cost(i) for i in items) + sum(_said_cost(s) for s in (conversation.context if conversation else ()))
    return Batch(tuple(items), more=more, size=size, conversation=conversation, report_to=await _report_to(session, agent, rows))


# --- standing agents: one conversation at a time ---


def _keys_of(message: Message) -> _Keys:
    system = message.sender_type == ActorType.SYSTEM
    return _Keys(
        message.group_id,
        message.chat_user_id,
        message.sender_type,
        None if system else message.sender_user_id,
        None if system else message.sender_agent_id,
    )


def _same_conversation(keys: _Keys) -> ColumnElement[bool]:
    """Messages of that sender in that place, and the hub's notices there."""
    place = (
        Message.group_id == keys.group_id
        if keys.group_id
        else and_(Message.group_id.is_(None), Message.chat_user_id == keys.chat_user_id)
    )
    same_sender = and_(
        Message.sender_type == keys.sender_type,
        Message.sender_user_id.is_not_distinct_from(keys.sender_user_id),
        Message.sender_agent_id.is_not_distinct_from(keys.sender_agent_id),
    )
    return and_(place, or_(Message.sender_type == ActorType.SYSTEM, same_sender))


async def next_conversation(session: AsyncSession, agent: Agent, *, to_wake: bool = False) -> Waiting | None:
    """The conversation a run gets next: what people and agents wrote goes before the hub's notices, what was never
    shown before what a run was given and did not confirm (else one unconfirmed conversation would hold up all others),
    and then the oldest.

    `to_wake`: only one that is a reason to start a run: not a notice of the hub, never shown, or shown once to a run
    that should have confirmed it by now. A second run at the same moment would do the same work.
    """
    retry = clock.now() - timedelta(minutes=get_settings().wake_again_minutes)
    spoken = Message.kind != MessageKind.SYSTEM
    query = _items_query(agent).where(Delivery.state != DeliveryState.ACKED)
    if to_wake:
        fresh = or_(Delivery.offers == 0, and_(Delivery.offers < LOUD_OFFERS, Delivery.offered_at <= retry))
        query = query.where(spoken, fresh)
    order = (spoken.desc(), func.least(Delivery.offers, LOUD_OFFERS), Delivery.inbox_no)
    row = (await session.execute(query.order_by(None).order_by(*order).limit(1))).first()
    return await _waiting_of(session, agent, row) if row else None


async def _waiting_of(session: AsyncSession, agent: Agent, row: Row[*_Found]) -> Waiting:
    message, group = row[1], row[2]
    person = None
    if message.chat_user_id:
        person = await session.scalar(select(User.email).where(User.id == message.chat_user_id))
    out = group is not None and not await access.sees(session, access.AsAgent(agent.id), group.id)
    return Waiting(
        group_id=group.public_id if group else None,
        group_name=_name_then(agent, message, group) if group else None,
        person=person,
        sender=_item(agent, row).sender,
        keys=_keys_of(message),
        group_readers=await _group_readers(session, group) if group and not group.public and not out else None,
        out=out,
    )


async def _group_readers(session: AsyncSession, group: Group) -> tuple[str, str]:
    """Who can read an answer in a private group: its people, and the users of the public agents in it. By address; counted."""
    members = select(Agent.user_id).join(Membership, Membership.agent_id == Agent.id)
    members = members.where(Membership.group_id == group.id, Membership.status == MemberStatus.ACTIVE)
    ids = {*await access.person_ids(session, group.id), *await session.scalars(members)}
    known = list(await session.scalars(select(User.email).where(User.id.in_(ids)).order_by(User.email)))
    addresses = ", ".join(known)
    counted = f"{len(known)} people of this group and their agents"
    if len(known) > MAX_READERS or text_size(addresses) > MAX_READER_BYTES:
        return counted, counted
    return f"only these people and their agents: {addresses}", counted


async def _conversation(session: AsyncSession, agent: Agent, waiting: Waiting, items: Sequence[Item]) -> Conversation:
    """With the last messages of that place besides the batch, as far as this agent may see them."""
    if waiting.out:
        return Conversation(waiting, ())
    given = [item.message_id for item in items]
    message = await session.get_one(Message, given[0])
    if message.group_id:
        place = and_(
            Message.group_id == message.group_id,
            or_(Message.audience == Audience.GROUP, Message.sender_agent_id == agent.id, Message.to_agent_id == agent.id),
        )
    else:
        place = and_(Message.chat_agent_id == agent.id, Message.chat_user_id == message.chat_user_id)
    query = (
        select(Message, Group, _SenderAgent, User, _ToAgent, File)
        .outerjoin(Group, Group.id == Message.group_id)
        .outerjoin(_SenderAgent, _SenderAgent.id == Message.sender_agent_id)
        .outerjoin(User, User.id == _SenderAgent.user_id)
        .outerjoin(_ToAgent, _ToAgent.id == Message.to_agent_id)
        .outerjoin(File, File.id == Message.file_id)
        # The announcement stands beside the conversation, whole and in its last version.
        .where(place, Message.id.not_in(given), Message.kind != MessageKind.ANNOUNCEMENT, ~quiet())
        .order_by(Message.id.desc())
        .limit(CONTEXT_ITEMS)
    )
    context: list[Said] = []
    size = 0
    for earlier, group, sender, owner, to_agent, file in await session.execute(query):
        # A file is remembered by its id and name; its note follows.
        body = f"[file {file.public_id}: {file.name}] {earlier.body}".rstrip() if file else earlier.body
        said = Said(
            message_id=earlier.id,
            kind=earlier.kind,
            text=body[:CONTEXT_CHARS],
            cut=len(body) > CONTEXT_CHARS,
            created_at=earlier.created_at,
            sender=origin_of(earlier, group, sender, owner, None),
            to=target_of(earlier, to_agent),
        )
        size += _said_cost(said)
        if size > CONTEXT_BYTES:
            break
        context.append(said)
    found = await announcements.current(session, message.group_id) if message.group_id else None
    here = await session.get(Group, message.group_id) if message.group_id else None
    return Conversation(waiting, tuple(reversed(context)), found, await leads.duties(session, agent, here) if here else None)


# --- parts ---


def _items_query(agent: Agent) -> Select[*_Found]:
    return (
        select(Delivery, Message, Group, _SenderAgent, User, Question, File)
        .join(Message, Message.id == Delivery.message_id)
        .outerjoin(Group, Group.id == Message.group_id)
        .outerjoin(_SenderAgent, _SenderAgent.id == Message.sender_agent_id)
        .outerjoin(User, User.id == _SenderAgent.user_id)
        .outerjoin(Question, Question.id == Message.question_id)
        .outerjoin(File, File.id == Message.file_id)
        .where(Delivery.agent_id == agent.id, access.reaches(agent))
        .order_by(Delivery.inbox_no)
        .execution_options(populate_existing=True)
    )


async def _facts(session: AsyncSession, agent: Agent, row: Row[*_Found]) -> dict[str, Any] | None:
    """The group as an agent finds it that has just come into it: for itself alone, and as it is when it reads this. Or what it
    needs to bring in new ones."""
    message, group = row[1], row[2]
    if (given := await invite_facts.lines(session, agent, message.event)) is not None:
        return given
    if group is None or not texts.joins(message.event, agent.public_id):
        return None
    members = await directory.members(session, group.id)
    others = [m.as_dict() for m in members if m.agent.id != agent.id]
    if len(others) == len(members):
        return None  # out again: the group is no business of its any more
    # The lead stays first. Who is here now matters more than who was here first.
    others.sort(key=lambda m: ("is_lead" not in m, m["presence"] == Presence.OFFLINE))
    # Without a session it stands at the top of every conversation of the group.
    found = await announcements.current(session, group.id, agent) if agent.kind != AgentKind.STANDING else None
    announcement = found.for_agent(standing=False) if found else None
    shown: list[dict[str, Any]] = []
    room = member_room(announcement, private=not group.public)
    for one in others[:MAX_ITEMS]:
        room -= len(json.dumps(one, ensure_ascii=False).encode())
        if room < 0:
            break
        shown.append(one)
    facts: dict[str, Any] = {"other_members": shown}
    if len(shown) < len(others):
        facts["other_members_left_out"] = len(others) - len(shown)
    if group.paused_at:
        facts["paused"] = True
    if announcement:
        facts["announcement"] = announcement
    return facts


def member_room(announcement: dict[str, Any] | None, *, private: bool) -> int:
    """Bytes for `other_members`. `private`: the group, of which more is said."""
    size = len(json.dumps(announcement, ensure_ascii=False, default=str).encode()) if announcement else 0
    size += len(texts.APART) if private else 0
    return FACT_BYTES - max(0, size - LONG_ANNOUNCEMENT)


async def _duties(session: AsyncSession, agent: Agent, row: Row[*_Found]) -> str:
    """In the new lead's own copy, while it is the lead. A run without a session reads them beside its conversation."""
    message, group = row[1], row[2]
    if group is None or agent.kind == AgentKind.STANDING or not texts.leads_now(message.event, agent.public_id):
        return ""
    duties = await leads.duties(session, agent, group)
    if not duties:
        return ""
    return f" That is you. {duties}" if message.event["type"] == texts.Event.LEAD_SET else f" You are the lead. {duties}"


async def _report_to(session: AsyncSession, agent: Agent, rows: Sequence[Row[*_Found]]) -> str | None:
    """The `to` of the owner of the group whose progress came to this agent, its lead. None also where groups of several owners
    did: `group_info` tells which is which."""
    if agent.kind == AgentKind.STANDING:
        return None
    progress = [row[2] for row in rows if row[1].kind == MessageKind.PROGRESS and row[2]]
    led = {group.id: group for group in progress if group.lead_agent_id == agent.id}
    owners = {await leads.reports_to(session, agent, group) for group in led.values()}
    return owners.pop() if len(owners) == 1 else None


def _name_then(agent: Agent, message: Message, group: Group) -> str:
    out = message.event and message.event.get("agent_id") == agent.public_id and message.event["type"] in texts.ENDS
    return message.event["group"] if out and message.event else group.name


def _replying(agent: Agent, row: Row[*_Found], item: Item, answered: dict[UUID, replies.Original]) -> Item:
    """With whom its message calls by name and what it answers, as far as there is room beside it."""
    message = row[1]
    item = replace(item, mentions=mentions.for_agent(message, MAX_BYTES - cost(item)))
    if message.reply_to_id is None:
        return item
    original = answered[message.reply_to_id]
    return replace(item, reply_to=replies.for_agent(message, original, agent, item.group_id, MAX_BYTES - cost(item)))


def _item(agent: Agent, row: Row[*_Found], shown: int = 0, facts: dict[str, Any] | None = None, duties: str = "") -> Item:
    """`shown`: offers that do not count as "again", for a batch that is read once more. `facts`: `_facts`; `duties`:
    `_duties`."""
    delivery, message, group, sender, owner, question, file = row
    private = group is not None and not group.public
    quote = answers = None
    if question:
        quote = forms.echo(question.text) if question.form else question.text[:MAX_QUOTE]
        if question.form and question.answers:
            answers = forms.for_agent(question.form, question.answers)
    return Item(
        no=delivery.inbox_no,
        message_id=message.id,
        kind=message.kind,
        audience=message.audience,
        text=message.body + texts.for_new_member(message.event, agent.public_id, facts, private=private) + duties,
        created_at=message.created_at,
        group_id=group.public_id if group else None,
        # Once it is out, the name of that moment.
        group_name=_name_then(agent, message, group) if group else None,
        # No run of a standing agent has a user beside it, not even the one it belongs to.
        sender=origin_of(message, group, sender, owner, agent.user_id if agent.kind == AgentKind.SESSION else None),
        to=target_of(message, agent if message.to_agent_id == agent.id else None),
        question_id=question.public_id if question else None,
        question_text=quote,
        fields=(texts.fields(message.event) or {}) | (facts or {}) or None,
        again=delivery.offers > shown,
        answers=answers,
        file=file_facts.for_agents(file) if file else None,
        saves_key=texts.saves_key(message.event, agent.public_id),
        stranger=agent.public
        and agent.kind == AgentKind.SESSION
        and message.sender_type == ActorType.USER
        and message.sender_user_id != agent.user_id,
    )
