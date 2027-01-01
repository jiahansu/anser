"""Reading stored messages: pages, search, receipts (section 4). Newest first; a cursor is a message id.

`before` pages towards older messages, `after` towards newer ones, `around` gives the window around one message
(for a search hit that lies far back).
"""

import json
import math
import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, NamedTuple
from uuid import UUID

from sqlalchemy import ColumnElement, Integer, Select, Text, and_, case, cast, column, exists, func, or_, select, true
from sqlalchemy.dialects.postgresql import JSONB, distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, texts
from app.errors import Code, DomainError
from app.models import (
    ActorType,
    Agent,
    AgentKind,
    AnsweredVia,
    Audience,
    Delivery,
    DeliveryState,
    File,
    Group,
    Message,
    MessageKind,
    PersonChat,
    Question,
    User,
    UserStatus,
)
from app.services import access, checks, file_facts, forms, groups, identity, inbox, leads, mentions, names, people, replies
from app.services.origin import Origin, origin_of, target_of

MAX_PAGE = 200
# So long after an agent was given a conversation it may still be at it.
_RUN = timedelta(minutes=15)


class Receipt(NamedTuple):
    """How many receiving agents confirmed it, were shown it, or have not fetched it yet.

    `unconfirmed`: of the shown ones, those that were shown it twice without confirming: delivered, never confirmed.
    """

    acked: int = 0
    offered: int = 0
    pending: int = 0
    unconfirmed: int = 0


@dataclass(frozen=True, slots=True)
class MessageView:
    """A message with what a reader needs around it. Names are the ones from when it was sent."""

    message: Message
    group: Group | None
    chat_agent: Agent | None
    sender_agent: Agent | None
    sender_owner: User | None  # the user of `sender_agent`
    sender_is_lead: bool
    to_agent: Agent | None
    receipt: Receipt | None  # None: no agent was to receive it
    question: Question | None
    question_agent_name: str | None  # as it is called where it asked
    file: File | None = None  # of kind `file`
    reply_to: "MessageView | None" = None

    def origin(self, reader: UUID | None) -> Origin:
        """For agents. `reader`: the user of the agent that reads (`Caller.user_id`)."""
        return origin_of(self.message, self.group, self.sender_agent, self.sender_owner, reader)

    @property
    def to(self) -> dict[str, Any] | None:
        """For agents: whom a direct message was for."""
        return target_of(self.message, self.to_agent)


class Page(NamedTuple):
    items: list[MessageView]
    next: UUID | None  # pass as `before` for older ones
    newer: UUID | None = None  # pass as `after` for newer ones; None: these are the newest


class Entry(NamedTuple):
    """`inbox_no`: the message still waits in the reader's own inbox under this number: handle it once, and confirm it
    with `last_seen` when all up to it are done. `became`: of a question (`_became`). `reply_to`: `replies.for_agent`.
    `mentions`: `mentions.for_agent`."""

    view: MessageView
    inbox_no: int | None
    became: dict[str, Any] | None = None
    reply_to: dict[str, Any] | None = None
    mentions: list[str] | None = None


class AgentPage(NamedTuple):
    items: list[Entry]
    next: UUID | None


# --- pages for web users ---


async def group_page(
    session: AsyncSession,
    group_id: UUID,
    *,
    before: UUID | None = None,
    after: UUID | None = None,
    around: UUID | None = None,
    limit: int = 50,
) -> Page:
    """All of it, for the people of the group: they also see what agents tell each other or their user there (by design).

    Also of a deleted group, whose record stays readable.
    """
    return await _page(session, Message.group_id == group_id, before=before, after=after, around=around, limit=limit)


async def private_page(
    session: AsyncSession,
    agent_id: UUID,
    user_id: UUID,
    *,
    before: UUID | None = None,
    after: UUID | None = None,
    around: UUID | None = None,
    limit: int = 50,
) -> Page:
    """What this agent and this user told each other in private."""
    where = (Message.chat_agent_id == agent_id, Message.chat_user_id == user_id)
    return await _page(session, *where, before=before, after=after, around=around, limit=limit)


async def person_page(
    session: AsyncSession,
    chat: PersonChat | None,
    *,
    before: UUID | None = None,
    after: UUID | None = None,
    around: UUID | None = None,
    limit: int = 50,
) -> Page:
    """What two people told each other. None: nothing yet."""
    if chat is None:
        return Page([], None)
    return await _page(session, Message.person_chat_id == chat.id, before=before, after=after, around=around, limit=limit)


async def agent_page(
    session: AsyncSession,
    agent_id: UUID,
    viewer_id: UUID,
    *,
    before: UUID | None = None,
    after: UUID | None = None,
    around: UUID | None = None,
    limit: int = 50,
) -> Page:
    """Everything the agent sent or received in any group, and the viewer's own private chat with it."""
    # A union of two index scans: the cost follows what this agent wrote and got, not the size of the table.
    sent = select(Message.id).where(Message.sender_agent_id == agent_id)
    received = select(Delivery.message_id).where(Delivery.agent_id == agent_id)
    involved = Message.id.in_(sent.union(received))
    readable = access.reads_message(access.Person(viewer_id))
    return await _page(session, involved, readable, before=before, after=after, around=around, limit=limit)


async def search(
    session: AsyncSession,
    viewer_id: UUID,
    *,
    text: str = "",
    group_id: UUID | None = None,
    agent_id: UUID | None = None,
    kind: str | None = None,
    since: datetime | None = None,
    until: datetime | None = None,
    before: UUID | None = None,
    limit: int = 50,
) -> Page:
    """Newest first. `until` is exclusive. A hit carries the whole text; `around=<its id>` opens the place."""
    where: list[ColumnElement[bool]] = [access.reads_message(access.Person(viewer_id))]
    if text := checks.repair(text).strip():
        # A file is found by its name, too.
        named = select(File.id).where(File.name.icontains(text, autoescape=True))
        system = Message.kind == MessageKind.SYSTEM
        said = and_(~system, _says(text))
        reported = and_(Message.kind == MessageKind.QUESTION, Message.question_id.in_(_reported(text)))
        where.append(or_(said, and_(system, _names(text)), Message.file_id.in_(named), reported))
    if group_id:
        where.append(Message.group_id == group_id)
    if agent_id:
        received = select(Delivery.message_id).where(Delivery.agent_id == agent_id)
        where.append(or_(Message.sender_agent_id == agent_id, Message.id.in_(received)))
    if kind:
        where.append(Message.kind == checks.repair(kind))
    if since:
        where.append(Message.created_at >= since)
    if until:
        where.append(Message.created_at < until)
    return await _page(session, *where, before=before, limit=limit)


def _says(text: str) -> ColumnElement[bool]:
    """As it was typed, or as the page shows it: `**` and `` ` `` are drawn there as bold and as code, and who reads
    "注意：請" does not know of the marks in "**注意：**請"."""
    if len(text) > 200:
        return Message.body.icontains(text, autoescape=True)
    return Message.body.op("~*")("[*`]*".join(re.escape(sign) for sign in text))


def _reported(text: str) -> Select[UUID]:
    """Questions whose answer from the terminal holds this text: the page shows it with the question, and no message has it.

    Value by value, never the answers as one JSON text, in which every form would hold "own_words" and "picked".
    """
    answer = func.jsonb_array_elements(Question.answers).table_valued(column("value", JSONB), with_ordinality="number")
    answer = answer.render_derived(name="answer")
    label = func.jsonb_array_elements_text(answer.c.value["picked"]).table_valued(column("value", Text))
    label = label.render_derived(name="label")
    template = Question.form[cast(answer.c.number - 1, Integer)]["template"].astext
    codes = forms.codes_shown_as(text)
    held = or_(
        answer.c.value["own_words"].astext.icontains(text, autoescape=True),
        exists().select_from(label).where(label.c.value.icontains(text, autoescape=True)),
        and_(template.in_(forms.FIXED), exists().select_from(label).where(label.c.value.in_(codes))),
    )
    return select(Question.id).where(
        Question.answered_via == AnsweredVia.CLI,
        or_(Question.answer.icontains(text, autoescape=True), exists().select_from(answer).where(held)),
    )


def _names(text: str) -> ColumnElement[bool]:
    """A system message is found by the names its sentence shows on the page, in either language (`texts.SHOWN_NAMES`).

    Not by its body: that is the English sentence for agents, whose words (user, agent, group, labels) and ids the page
    does not show, so that every system line answered an ordinary English search with nothing of it on the screen.
    """
    kind = Message.event["type"].astext
    by_key: dict[str, list[str]] = {}
    for event, keys in texts.SHOWN_NAMES.items():
        for key in keys:
            by_key.setdefault(key, []).append(str(event))
    straight = checks.straight(text)
    held: list[ColumnElement[bool]] = [
        and_(kind.in_(kinds), names.spelled(Message.event[key].astext).icontains(straight, autoescape=True))
        for key, kinds in by_key.items()
    ]
    return or_(*held)


class Newest(NamedTuple):
    groups: dict[UUID, UUID]
    agents: dict[UUID, UUID]
    people: dict[UUID, UUID]


async def newest_ids(session: AsyncSession, viewer_id: UUID) -> Newest:
    """The last message of every group that the viewer sees, and of every private chat, by the id of the group, of the agent and
    of the other person."""
    last = select(Message.id).where(Message.group_id == Group.id).order_by(Message.id.desc()).limit(1).scalar_subquery()
    of_groups = select(Group.id, last).where(Group.deleted_at.is_(None), access.sees_group(access.Person(viewer_id)))
    of_chats = (
        select(Message.chat_agent_id, Message.id)
        .where(Message.chat_user_id == viewer_id)
        .ext(distinct_on(Message.chat_agent_id))
        .order_by(Message.chat_agent_id, Message.id.desc())
    )
    of_people = (
        select(case((PersonChat.low_id == viewer_id, PersonChat.high_id), else_=PersonChat.low_id), Message.id)
        .join(Message, Message.person_chat_id == PersonChat.id)
        .where(PersonChat.id.in_(access.person_chats(access.Person(viewer_id))))
        .ext(distinct_on(PersonChat.id))
        .order_by(PersonChat.id, Message.id.desc())
    )
    found = await _pairs(session, of_groups)
    return Newest(
        {place: message_id for place, message_id in found.items() if message_id},
        await _pairs(session, of_chats),
        await _pairs(session, of_people),
    )


# --- pages for agents (`read_history`) ---


async def group_page_for_agent(
    session: AsyncSession, agent_id: UUID, group_ref: str, *, before: UUID | None = None, limit: int = inbox.MAX_ITEMS
) -> AgentPage:
    """What was said to the whole group, and what this agent sent or got. Members only. As small as an inbox batch."""
    group = await access.find_group(session, access.Reading(agent_id), group_ref)
    await groups.require_member(session, group.id, agent_id)
    mine = or_(Message.audience == Audience.GROUP, Message.sender_agent_id == agent_id, Message.to_agent_id == agent_id)
    return await _for_agent(session, agent_id, Message.group_id == group.id, mine, before=before, limit=limit)


async def private_page_for_agent(
    session: AsyncSession, agent_id: UUID, with_: str, *, before: UUID | None = None, limit: int = inbox.MAX_ITEMS
) -> AgentPage:
    """The agent's private chat with one person: `user` (a session agent's own user) or that person's e-mail address.

    Of a public agent, and of one without a session: only of whoever it was just given something of. That is its memory of
    the conversation in hand. Whoever writes to it could otherwise have it read out what somebody else told it in private.
    So the chat of a public one with its own user is closed while it has only something of others in hand.
    """
    agent = await identity.require_approved(session, agent_id)
    wanted = checks.tidy(with_).lower()
    has_user = agent.kind == AgentKind.SESSION
    found = await people.by_address(session, wanted) if checks.is_email(wanted) else None
    if has_user and (wanted == "user" or (found is not None and found.id == agent.user_id)):
        user = await session.get_one(User, agent.user_id)
        if agent.public and (since := await _of_others_only(session, agent)):
            minutes = max(1, math.ceil((since + _RUN - clock.now()).total_seconds() / 60))
            raise DomainError(
                Code.FORBIDDEN,
                "You are public, and what you were given last is from others: so that nobody can have it read out, the chat with "
                f"your own user is closed until your user writes to you, or for {minutes} minutes.",
                retry_after=minutes * 60,
            )
    elif has_user and not agent.public:
        # What it reported to a group's owner, and what that one wrote back, after its context was cut.
        if found is None or found.id not in await leads.served_by(session, agent_id):
            raise DomainError(
                Code.INVALID_TARGET,
                'Your only private chat is the one with your own user: with="user"; the lead of a group also has one with the '
                "group's owner (group_info says who).",
                field="with",
            )
        user = found
    else:
        chat = select(Message.id).where(Message.chat_agent_id == agent_id, Message.chat_user_id == (found.id if found else None))
        known = found is not None and found.status == UserStatus.ACTIVE and await session.scalar(chat.limit(1)) is not None
        # One answer for all: whether somebody ever wrote to it in private is that person's business, too.
        if found is None or not known or not await _in_hand(session, agent_id, found.id):
            raise DomainError(
                Code.TARGET_NOT_FOUND,
                "There is no private chat under this address that you may read now: only the one with the person whose message "
                "you were given last.",
                field="with",
            )
        user = found
    where = (Message.chat_agent_id == agent_id, Message.chat_user_id == user.id)
    return await _for_agent(session, agent_id, *where, before=before, limit=limit)


async def _of_others_only(session: AsyncSession, agent: Agent) -> datetime | None:
    """When this agent was given its last batch, if nothing in it is from its own user or another agent of that user. The
    hub's notices tell nothing."""
    given = (Delivery.agent_id == agent.id) & (Delivery.offered_at > clock.now() - _RUN)
    query = (
        select(Delivery.offered_at, func.bool_or(func.coalesce(Message.sender_user_id, Agent.user_id) == agent.user_id))
        .join(Message, Message.id == Delivery.message_id)
        .outerjoin(Agent, Agent.id == Message.sender_agent_id)
        .where(given, Message.sender_type != ActorType.SYSTEM)
        .group_by(Delivery.offered_at)
        .order_by(Delivery.offered_at.desc())
        .limit(1)
    )
    last = (await session.execute(query)).first()
    return last[0] if last and not last[1] else None


async def _in_hand(session: AsyncSession, agent_id: UUID, user_id: UUID) -> bool:
    """This agent has something of this person to handle: in the batch given out last, also when it is
    answered by now, or in one that waits to be confirmed (two runs may overlap)."""
    given = (Delivery.agent_id == agent_id) & (Delivery.offered_at > clock.now() - _RUN)
    # One update marks a batch, so its rows carry one time.
    last = select(func.max(Delivery.offered_at)).where(given).scalar_subquery()
    query = (
        select(Delivery.inbox_no)
        .join(Message, Message.id == Delivery.message_id)
        .where(
            given,
            or_(Delivery.offered_at == last, Delivery.state == DeliveryState.OFFERED),
            or_(Message.sender_user_id == user_id, Message.chat_user_id == user_id),
        )
    )
    return await session.scalar(query.limit(1)) is not None


async def _for_agent(
    session: AsyncSession, agent_id: UUID, *where: ColumnElement[bool], before: UUID | None, limit: int
) -> AgentPage:
    page = await _page(session, *where, before=before, limit=max(1, min(limit, inbox.MAX_ITEMS)))
    items, next_ = page.items, page.next
    size = 0
    became: list[dict[str, Any] | None] = []
    answered: list[dict[str, Any] | None] = []
    called: list[list[str] | None] = []
    reader = await session.get_one(Agent, agent_id)
    of = [view.reply_to for view in items if view.reply_to]
    known = [replies.Original(one.message, one.sender_agent, one.to_agent, one.file, one.question) for one in of]
    originals = {one.message.id: one for one in await replies.for_reader(session, reader, known)}
    for count, view in enumerate(items):
        attached = inbox.file_cost(file_facts.for_agents(view.file)) if view.file else 0
        around = inbox.text_size(view.message.body) + view.origin(None).size + attached + inbox.WRAPPER_BYTES
        state = _became(view.question, inbox.MAX_BYTES - around) if view.message.kind == MessageKind.QUESTION else None
        became.append(state)
        around += _json_size(state) if state else 0
        called.append(mentions.for_agent(view.message, inbox.MAX_BYTES - around))
        around += mentions.size_of(called[-1])
        quoted = None
        if view.reply_to:
            here = view.group.public_id if view.group else None
            original = originals[view.reply_to.message.id]
            quoted = replies.for_agent(view.message, original, reader, here, inbox.MAX_BYTES - around)
        answered.append(quoted)
        size += around + replies.size_of(quoted)
        if count and size > inbox.MAX_BYTES:
            items, next_ = items[:count], items[count - 1].message.id
            break
    waiting = select(Delivery.message_id, Delivery.inbox_no).where(
        Delivery.agent_id == agent_id,
        Delivery.message_id.in_([view.message.id for view in items]),
        Delivery.state != DeliveryState.ACKED,
    )
    numbers = await _pairs(session, waiting) if items else {}
    told = zip(items, became, answered, called, strict=False)
    return AgentPage([Entry(v, numbers.get(v.message.id), *facts) for v, *facts in told], next_)


def _became(question: Question | None, room: int) -> dict[str, Any] | None:
    """How a question stands, for the agent that asked it. An answer from the terminal has no message of its own, so it
    stands here; one that does not fit beside its question is only named, and `resolve_question` has it."""
    if question is None:
        return None
    state: dict[str, Any] = {"status": question.status}
    if question.answered_via != AnsweredVia.CLI:
        return state
    state["answered_via"] = question.answered_via
    if question.form and question.answers:
        whole = state | {"answers": forms.for_agent(question.form, question.answers)}
    else:
        whole = state | {"answer": question.answer}
    return whole if _json_size(whole) <= room else state | {"answer_left_out": True}


def _json_size(value: dict[str, Any]) -> int:
    return len(json.dumps(value, ensure_ascii=False).encode())


# --- parts ---


async def views(session: AsyncSession, message_ids: Sequence[UUID]) -> dict[UUID, MessageView]:
    messages = (await session.scalars(select(Message).where(Message.id.in_(message_ids)))).all()
    return {view.message.id: view for view in await describe(session, messages)}


async def describe(session: AsyncSession, messages: Sequence[Message], *, quoted: bool = False) -> list[MessageView]:
    """In the same order, with a fixed number of queries. `quoted`: they stand above replies, without what they answer."""
    if not messages:
        return []
    originals: dict[UUID, MessageView] = {}
    if not quoted and (answered := {m.reply_to_id for m in messages if m.reply_to_id}):
        found = (await session.scalars(select(Message).where(Message.id.in_(answered)))).all()
        originals = {view.message.id: view for view in await describe(session, found, quoted=True)}
    questions = await _by_id(session, Question, {m.question_id for m in messages})
    agents = await _by_id(
        session,
        Agent,
        {i for m in messages for i in (m.sender_agent_id, m.to_agent_id, m.chat_agent_id)}
        | {q.agent_id for q in questions.values()},
    )
    owners = await _by_id(session, User, {agents[m.sender_agent_id].user_id for m in messages if m.sender_agent_id})
    in_groups = await _by_id(session, Group, {m.group_id for m in messages})
    files = await _by_id(session, File, {m.file_id for m in messages})
    receipts = await _receipts(session, [m.id for m in messages])
    asked = select(Message.question_id, Message.sender_name).where(
        Message.question_id.in_(questions), Message.sender_type == ActorType.AGENT
    )
    asked_by = await _pairs(session, asked) if questions else {}

    def view(m: Message) -> MessageView:
        group = in_groups.get(m.group_id) if m.group_id else None
        sender = agents.get(m.sender_agent_id) if m.sender_agent_id else None
        return MessageView(
            message=m,
            group=group,
            chat_agent=agents.get(m.chat_agent_id) if m.chat_agent_id else None,
            sender_agent=sender,
            sender_owner=owners.get(sender.user_id) if sender and sender.user_id else None,
            sender_is_lead=bool(group and m.sender_agent_id and group.lead_agent_id == m.sender_agent_id),
            to_agent=agents.get(m.to_agent_id) if m.to_agent_id else None,
            receipt=receipts.get(m.id),
            question=questions.get(m.question_id) if m.question_id else None,
            question_agent_name=asked_by.get(m.question_id) if m.question_id else None,
            file=files.get(m.file_id) if m.file_id else None,
            reply_to=originals.get(m.reply_to_id) if m.reply_to_id else None,
        )

    return [view(m) for m in messages]


def _limit(limit: int) -> int:
    return min(max(limit, 1), MAX_PAGE)


async def _page(
    session: AsyncSession,
    *where: ColumnElement[bool],
    before: UUID | None = None,
    after: UUID | None = None,
    around: UUID | None = None,
    limit: int,
) -> Page:
    limit = _limit(limit)
    found = select(Message).where(*where)

    async def older(than: ColumnElement[bool], count: int) -> tuple[list[Message], bool]:
        rows = (await session.scalars(found.where(than).order_by(Message.id.desc()).limit(count + 1))).all()
        return list(rows[:count]), len(rows) > count

    async def newer(than: ColumnElement[bool], count: int) -> tuple[list[Message], bool]:
        rows = (await session.scalars(found.where(than).order_by(Message.id).limit(count + 1))).all()
        return list(reversed(rows[:count])), len(rows) > count

    if around is not None:
        above, more_above = await newer(Message.id > around, limit // 2)
        below, more_below = await older(Message.id <= around, limit - len(above))
        rows = above + below
    elif after is not None:
        rows, more_above = await newer(Message.id > after, limit)
        more_below = False
    else:
        rows, more_below = await older(Message.id < before if before else true(), limit)
        more_above = False
    items = await describe(session, rows)
    return Page(
        items,
        next=items[-1].message.id if items and more_below else None,
        newer=items[0].message.id if items and more_above else None,
    )


async def _by_id[T: (Agent, File, Group, Question, User)](
    session: AsyncSession, model: type[T], wanted: set[UUID | None]
) -> dict[UUID, T]:
    wanted.discard(None)
    return {row.id: row for row in await session.scalars(select(model).where(model.id.in_(wanted)))} if wanted else {}


async def _pairs(session: AsyncSession, query: Select[Any, Any]) -> dict[Any, Any]:
    return dict((await session.execute(query)).all())


async def _receipts(session: AsyncSession, message_ids: Sequence[UUID]) -> dict[UUID, Receipt]:
    stale = (Delivery.state == DeliveryState.OFFERED) & (Delivery.offers >= inbox.LOUD_OFFERS)
    query = (
        select(Delivery.message_id, Delivery.state, func.count(), func.count().filter(stale))
        .where(Delivery.message_id.in_(message_ids))
        .group_by(Delivery.message_id, Delivery.state)
    )
    found: dict[UUID, dict[str, int]] = {}
    for message_id, state, count, unconfirmed in await session.execute(query):
        found.setdefault(message_id, {})[state] = count
        found[message_id]["unconfirmed"] = found[message_id].get("unconfirmed", 0) + unconfirmed
    return {
        message_id: Receipt(
            states.get(DeliveryState.ACKED, 0),
            states.get(DeliveryState.OFFERED, 0),
            states.get(DeliveryState.PENDING, 0),
            states.get("unconfirmed", 0),
        )
        for message_id, states in found.items()
    }
