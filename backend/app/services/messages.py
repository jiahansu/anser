"""Sending, by agents and by web users (section 4). Reading: history.py; receiving: inbox.py.

A shared file (files.py) is announced by a message that takes the same way as any other: `send_file`, and a person's
files by `with_files`.
"""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.db import lock_agent, lock_agents
from app.errors import Code, DomainError
from app.models import (
    ActorType,
    Agent,
    AgentKind,
    Delivery,
    DeliveryState,
    Group,
    Membership,
    MemberStatus,
    Message,
    MessageKind,
    PersonChat,
    Presence,
    User,
    UserStatus,
)
from app.services import (
    access,
    announcements,
    checks,
    groups,
    identity,
    inbox,
    leads,
    limits,
    mentions,
    oplog,
    people,
    post,
    presence,
    replies,
)
from app.services.post import Chat, Place, Sender, Target
from app.settings import get_settings
from app.texts import quoted

AGENT_KINDS = (MessageKind.MESSAGE, MessageKind.PROGRESS)
# A call that comes again within this time with the same text for the same receiver is a retry, not a new message.
_RETRY = timedelta(minutes=2)
_RETRY_WINDOW = 200
_ID_LIFE = timedelta(hours=24)
# Agents that a refusal names because they had the name before.
_MAX_HAD = 5


@dataclass(frozen=True, slots=True)
class Sent:
    message: Message
    recipients: int  # agents; 0 when it went to a person
    offline: list[str] = field(default_factory=list)  # names of recipients who get it when they return
    not_listening: list[str] = field(default_factory=list)  # here, but not waiting for mail right now
    duplicate: bool = False  # the same call came before; nothing was sent now
    out: bool = False  # of a duplicate: its sender is out of that private group, and is told nothing else of it
    paused_group: Group | None = None  # it reached the hourly limit


@dataclass(frozen=True, slots=True)
class Announced:
    message: Message | None  # the version that holds now; None or an empty one: the group has no announcement
    changed: bool  # False: this very text was there already
    paused_group: Group | None = None  # as in `Sent`
    bound: str | None = None  # an agent replaced the words of this user, which bound that user's agents until now
    first: bool = False  # an agent wrote one where none stood


@dataclass(frozen=True, slots=True)
class Letter:
    kind: MessageKind
    text: str
    client_msg_id: str | None = None
    file_id: UUID | None = None  # of kind `file`: the row in `files`
    reply_to_id: UUID | None = None
    mentions: list[dict[str, Any]] | None = None  # `mentions.named`


async def send_by_agent(
    session: AsyncSession,
    agent_id: UUID,
    *,
    group_ref: str | None,
    text: str,
    to: str,
    kind: str = MessageKind.MESSAGE,
    client_msg_id: str | None = None,
) -> Sent:
    """`to`: `all`, `lead`, an agent id or name of the group, `user` (a session agent's own user) or the e-mail address
    of a person (`people.addressee`).

    Without a group only a person: the private chat. Messages to people work while the group is paused and do not count for
    the hourly limit.
    """
    text = checks.text(text)
    if kind not in AGENT_KINDS:
        raise DomainError(
            Code.INVALID_INPUT, 'kind is "message" or "progress". To ask a person something, call ask_user.', field="kind"
        )
    to = _receiver(to)
    if client_msg_id is not None:
        client_msg_id = checks.short(client_msg_id, "client_msg_id")
        # Before anything else: a repeated call must succeed even if the group is paused, full or gone by now.
        if sent := await _sent_with_id(session, agent_id, client_msg_id, group_ref, to, text):
            return sent
    sent = await _deliver(session, agent_id, group_ref, to, Letter(MessageKind(kind), text, client_msg_id))
    assert sent is not None
    return sent


async def send_file(session: AsyncSession, agent_id: UUID, *, group_ref: str | None, to: str, note: str, file_id: UUID) -> Sent:
    """The message of kind `file` that announces a shared file whose bytes have arrived. It is delivered, counted and
    held up by a pause like any message of that agent to that receiver; only "the same text again" does not apply."""
    sent = await _deliver(session, agent_id, group_ref, _receiver(to), Letter(MessageKind.FILE, note, file_id=file_id))
    assert sent is not None
    return sent


async def probe(session: AsyncSession, agent_id: UUID, *, group_ref: str | None, to: str) -> str:
    """Raises what `send_by_agent` would raise now for this receiver, apart from the limits. Writes and counts nothing.

    For a file: its sender should learn that the way is closed before the bytes travel. Returns the receiver to keep: an
    agent by its id, for its name may be another one's when they have arrived.
    """
    to = _receiver(to)
    await _deliver(session, agent_id, group_ref, to, None)
    if group_ref is None or people.is_person(to) or to.lower() in ("all", "lead"):
        return to
    group = await access.find_group(session, access.AsAgent(agent_id), group_ref)
    closed = await access.closed(session, agent_id, group.id)
    return _find_target(group, await _active_members(session, group.id), to, agent_id, closed=closed).public_id


def _receiver(to: str) -> str:
    to = checks.tidy(to)
    if not to:
        raise DomainError(
            Code.INVALID_INPUT, 'Pass to: "all", "lead", "user", an agent id or name, or a person\'s e-mail.', field="to"
        )
    return to


async def _deliver(session: AsyncSession, agent_id: UUID, group_ref: str | None, to: str, letter: Letter | None) -> Sent | None:
    """`letter` None: only find out whether one would go through."""
    if group_ref is None:
        if not people.is_person(to):
            raise DomainError(Code.INVALID_INPUT, "Pass a group. Without one you can only write to a person.", field="group")
        return await _send_privately(session, agent_id, to, letter)

    viewer = access.AsAgent(agent_id)
    group = await access.lock_group(session, viewer, (await access.find_group(session, viewer, group_ref)).id)
    me = await groups.require_member(session, group.id, agent_id)
    members = await _active_members(session, group.id)
    closed = await access.closed(session, agent_id, group.id)
    sender = Sender(ActorType.AGENT, me.name, agent_id=agent_id)

    if people.is_person(to):
        agent = await lock_agent(session, agent_id)
        user = await people.addressee(session, agent, to, group)
        target = Target(user.display_name, user_id=user.id)
        if letter is None:
            return None
        if sent := await _repeat(session, agent_id, letter, group_ref, to, group.id, None, target):
            return sent
        await count_send(session, agent, group.id, person=user.id)
        message = await _post(session, group, sender, letter, to=target)
        await confirm_given(session, agent, group.id, None, to_user_id=user.id)
        return Sent(message, recipients=0)

    chosen = None
    if to.lower() == "lead" and group.lead_agent_id == agent_id:
        owner = await leads.reports_to(session, await session.get_one(Agent, agent_id), group)
        report = "" if closed else f' Report to the group\'s owner, in private: to="{owner}", no `group`.'
        raise DomainError(Code.INVALID_TARGET, f"You are the lead yourself.{report}")
    if to.lower() != "all":
        had = await inbox.had_name(session, agent_id, group.id, to) if to.lower() != "lead" else []
        chosen = _find_target(group, members, to, agent_id, had, closed=closed)
    if group.paused_at:
        raise groups.paused_error(group, closed=closed)
    if letter is None:
        return None
    # The group is locked, so neither what is written there nor the members can change before the commit.
    reaches_limit = await groups.reaches_limit(session, group)
    needed = set(members) if chosen is None or reaches_limit else {chosen.agent_id, agent_id}
    agents = await lock_agents(session, needed)
    # A private chat locks its agent alone: what a user was just writing there is seen only now.
    reaches_limit = reaches_limit and await groups.reaches_limit(session, group)
    one = Target(chosen.name, agent_id=chosen.agent_id) if chosen else None
    if sent := await _repeat(session, agent_id, letter, group_ref, to, group.id, None, one):
        return sent
    await count_send(session, agents[agent_id], group.id)

    # An agent without a session gets what people write and what is addressed to it, not what agents tell the whole group.
    hear = [chosen.agent_id] if chosen else [i for i, m in members.items() if not m.standing]
    receivers = [agents[i] for i in hear if i != agent_id]
    message = await _post(session, group, sender, letter, recipients=receivers, to=one)
    await confirm_given(session, agents[agent_id], group.id, None, to_agent_id=chosen.agent_id if chosen else None)
    if reaches_limit:
        await groups.pause(session, group, {i: agents[i] for i in members}, oplog.SYSTEM)
    states = {a.id: presence.of(a) for a in receivers}
    return Sent(
        message,
        recipients=len(receivers),
        offline=[members[i].name for i, state in states.items() if state == Presence.OFFLINE],
        not_listening=[members[i].name for i, state in states.items() if state == Presence.IDLE],
        paused_group=group if reaches_limit else None,
    )


def with_files(file_ids: Sequence[UUID], text: str, note_bytes: int) -> list[Letter]:
    """What a person sends at once: the text, and a message for each file. As the note of the first one, since a result may
    end between two of them: who reads a file has read what it is for. A longer one than a note may be goes before them as
    a message of its own."""
    bare = [Letter(MessageKind.FILE, "", file_id=file_id) for file_id in file_ids]
    if checks.delivered_size(text) > note_bytes:
        return [Letter(MessageKind.MESSAGE, text), *bare]
    return [Letter(MessageKind.FILE, text, file_id=file_ids[0]), *bare[1:]]


async def send_by_user(
    session: AsyncSession,
    user_id: UUID,
    group_ref: str,
    text: str,
    *,
    to_agent: str | None = None,
    reply_to: UUID | None = None,
    names: Sequence[str] = (),
) -> Message:
    letter = Letter(MessageKind.MESSAGE, checks.text(text))
    sent = await send_letters_by_user(session, user_id, group_ref, [letter], to_agent=to_agent, reply_to=reply_to, names=names)
    return sent[0]


async def send_letters_by_user(
    session: AsyncSession,
    user_id: UUID,
    group_ref: str,
    letters: Sequence[Letter],
    *,
    to_agent: str | None = None,
    reply_to: UUID | None = None,
    names: Sequence[str] = (),
) -> list[Message]:
    """To the whole group, or to one agent inside it. Works while the group is paused, but does not resume it. `reply_to`: the
    message that the first of them answers. `names`: ids of those whom its text calls by name."""
    viewer = access.Person(user_id)
    group = await access.lock_group(session, viewer, (await access.find_group(session, viewer, group_ref)).id)
    letters = _answering(letters, await replies.answered(session, reply_to, Message.group_id == group.id))
    user = await session.get_one(User, user_id)
    members = await _active_members(session, group.id)
    chosen = None
    if to_agent is not None:
        wanted = checks.ref(to_agent)
        chosen = next((m for m in members.values() if m.public_id == wanted), None)
        if chosen is None:
            raise DomainError(Code.TARGET_NOT_FOUND, "This agent is not in the group.")
    if names:
        called = {member.public_id: member.name for member in members.values()}
        letters = await _calling(session, letters, access.named_in(group), called, names)
    agents = await lock_agents(session, [chosen.agent_id] if chosen else members)
    to = Target(chosen.name, agent_id=chosen.agent_id) if chosen else None
    sender = post.from_user(user)
    return [await _post(session, group, sender, letter, recipients=agents.values(), to=to) for letter in letters]


async def _calling(
    session: AsyncSession,
    letters: Sequence[Letter],
    people: ColumnElement[bool],
    agents: Mapping[str, str],
    names: Sequence[str],
    groups: Mapping[str, str] | None = None,
) -> list[Letter]:
    first = replace(letters[0], mentions=await mentions.named(session, people, agents, letters[0].text, names, groups=groups))
    return [first, *letters[1:]]


async def _calling_beside(
    session: AsyncSession, letters: Sequence[Letter], user_id: UUID, other: User | Agent, names: Sequence[str]
) -> Sequence[Letter]:
    if not names:
        return letters
    found = await mentions.beside(session, user_id, other)
    agents = {one.agent.public_id: one.name for one in found.agents}
    return await _calling(session, letters, found.people, agents, names, {one.public_id: one.name for one in found.groups})


def _answering(letters: Sequence[Letter], reply_to: UUID | None) -> Sequence[Letter]:
    return [replace(letters[0], reply_to_id=reply_to), *letters[1:]] if reply_to else letters


async def announce_by_agent(session: AsyncSession, agent_id: UUID, group_ref: str, text: str, replaces: str | None) -> Announced:
    """In a private group the agents of its owner and the lead of now may, in a public one any member. It takes the way of a
    message to the whole group, so a pause and the limits hold for it.

    The text that stands there already stays its author's: an agent would only take a user's weight from it."""
    writer = await identity.require_approved(session, agent_id)
    if writer.public or writer.kind == AgentKind.STANDING:
        # Everybody's requests stand in its context, or no user of its own does: it only reads them.
        raise DomainError(
            Code.USE_WEB_UI,
            "Public agents, and agents without a session, only read announcements. Nothing was changed. A user writes this one "
            "on the web page, in the group: tell whoever asked you.",
        )
    text = checks.announcement(text)
    viewer = access.AsAgent(agent_id)
    found = await access.find_group(session, viewer, group_ref)
    group = await access.lock_group(session, viewer, found.id, right=access.Right.CHANGE)
    await groups.require_member(session, group.id, agent_id)
    if group.paused_at:
        raise groups.paused_error(group)
    held = await announcements.newest(session, group.id)
    if _says(held, text):
        return Announced(held, changed=False)
    _refuse_stale(held, replaces)
    sent = await _deliver(session, agent_id, group.public_id, "all", Letter(MessageKind.ANNOUNCEMENT, text))
    assert sent is not None
    await _announced(session, group, sent.message, oplog.by_agent(agent_id))
    before = await session.get(User, held.sender_user_id) if held and held.body and held.sender_user_id else None
    bound = before.display_name if before else None
    first = not (held and held.body)
    return Announced(sent.message, changed=True, paused_group=sent.paused_group, bound=bound, first=first)


async def announce_by_user(session: AsyncSession, user_id: UUID, group_ref: str, text: str, replaces: str | None) -> Announced:
    """Its owner, in a public group any active user, as with the group's name; also while the group is paused.

    The text that stands there already is a change when somebody else wrote it: under this user's name it binds this
    user's agents."""
    text = checks.announcement(text)
    user = await session.get_one(User, user_id)
    viewer, right = access.Person(user_id), access.Right.CHANGE
    found = await access.find_group(session, viewer, group_ref, right=right)
    group = await access.lock_group(session, viewer, found.id, right=right)
    held = await announcements.newest(session, group.id)
    if _says(held, text) and (not text or (held and held.sender_user_id == user_id)):
        return Announced(held, changed=False)
    _refuse_stale(held, replaces)
    members = await _active_members(session, group.id)
    # A standing agent reads it beside every conversation of the group, so it needs no copy.
    agents = await lock_agents(session, [i for i, m in members.items() if not m.standing])
    message = await post.post(
        session,
        place=group,
        sender=post.from_user(user),
        kind=MessageKind.ANNOUNCEMENT,
        body=text,
        recipients=agents.values(),
    )
    await _announced(session, group, message, oplog.by_user(user_id))
    return Announced(message, changed=True)


def _says(held: Message | None, text: str) -> bool:
    """The very text is there already: nothing changes, also when a lost answer made the caller repeat the call."""
    return (held.body if held else "") == text


def _refuse_stale(held: Message | None, replaces: str | None) -> None:
    """Whoever writes the whole text must have seen the one that stands there, or know that there is none."""
    if (held is None or not held.body) and replaces is None:
        return
    if held is not None and replaces == str(held.id):
        return
    if held is not None and held.body:
        told = (
            "the group has an announcement that your call does not name as the one it replaces. It is here. Put what still "
            "holds into your text, then repeat the call with its `version` as `replaces`."
        )
    else:
        told = "the group has no announcement (any more). If it shall have yours, repeat the call without `replaces`."
    raise DomainError(Code.ANNOUNCEMENT_CHANGED, f"Nothing was changed: {told}")


async def _announced(session: AsyncSession, group: Group, message: Message, actor: oplog.Actor) -> None:
    """Of several changes in a row an agent gets the last one: a version that it was never shown is taken back."""
    older = select(Message.id).where(
        Message.group_id == group.id, Message.kind == MessageKind.ANNOUNCEMENT, Message.id != message.id
    )
    await session.execute(
        update(Delivery)
        .where(Delivery.message_id.in_(older), Delivery.state == DeliveryState.PENDING)
        .values(state=DeliveryState.ACKED, acked_at=clock.now())
        .execution_options(synchronize_session=False)
    )
    action = oplog.Action.ANNOUNCEMENT_CHANGED if message.body else oplog.Action.ANNOUNCEMENT_REMOVED
    oplog.record(session, actor, action, group_id=group.id, name=group.name)
    await groups.hint_group(session, group)


async def send_directly(
    session: AsyncSession, user_id: UUID, agent_ref: str, text: str, *, reply_to: UUID | None = None, names: Sequence[str] = ()
) -> Message:
    letter = Letter(MessageKind.MESSAGE, checks.text(text))
    return (await send_letters_directly(session, user_id, agent_ref, [letter], reply_to=reply_to, names=names))[0]


async def send_letters_directly(
    session: AsyncSession,
    user_id: UUID,
    agent_ref: str,
    letters: Sequence[Letter],
    *,
    reply_to: UUID | None = None,
    names: Sequence[str] = (),
) -> list[Message]:
    """In the private chat of the user and the agent. `reply_to`, `names`: as in `send_letters_by_user`."""
    agent = await private_agent(session, user_id, agent_ref)
    agent = await lock_agent(session, agent.id)
    if not agent.public and agent.user_id != user_id and user_id not in await leads.served_by(session, agent.id):
        raise DomainError(
            Code.FORBIDDEN,
            "This agent is not public and leads no group of yours (any more): only its own user can write to it in private.",
        )
    if agent.approved_at is None:
        raise DomainError(Code.NOT_APPROVED, "Approve one of the agent's requests before you write to it.")
    if agent.disabled_at:
        raise DomainError(Code.AGENT_DISABLED, "An administrator disabled this agent.")
    if agent.removed_at:
        raise DomainError(Code.AGENT_REMOVED, "This agent was removed; its chat can only be read.")
    here = (Message.chat_agent_id == agent.id, Message.chat_user_id == user_id)
    letters = _answering(letters, await replies.answered(session, reply_to, *here))
    letters = await _calling_beside(session, letters, user_id, agent, names)
    if agent.kind == AgentKind.SESSION and agent.user_id != user_id:
        # Its own user's computer and CLI account do the work.
        limit = get_settings().private_messages_per_hour
        for _ in letters:
            await limits.hit(session, f"private:{agent.id}:{user_id}", limit, timedelta(hours=1), locked=True)
    sender = post.from_user(await session.get_one(User, user_id))
    to = Target(agent.name, agent_id=agent.id)
    return [await _post(session, Chat(agent, user_id), sender, letter, recipients=[agent], to=to) for letter in letters]


async def send_to_person(
    session: AsyncSession, user_id: UUID, person_id: UUID, text: str, *, reply_to: UUID | None = None, names: Sequence[str] = ()
) -> Message:
    letter = Letter(MessageKind.MESSAGE, checks.text(text))
    return (await send_letters_to_person(session, user_id, person_id, [letter], reply_to=reply_to, names=names))[0]


async def send_letters_to_person(
    session: AsyncSession,
    user_id: UUID,
    person_id: UUID,
    letters: Sequence[Letter],
    *,
    reply_to: UUID | None = None,
    names: Sequence[str] = (),
) -> list[Message]:
    """In the private chat of two people, which the first message begins. No agent gets any of it, and no group's hourly count
    starts anew. `reply_to`, `names`: as in `send_letters_by_user`."""
    other, chat = await access.find_person(session, access.Person(user_id), person_id)
    chat = chat or await _begin_chat(session, user_id, other)
    # Its messages commit in the order of their ids: a page that asks for what is newer misses none.
    await session.refresh(chat, with_for_update={"key_share": True})
    await session.refresh(other)
    if other.status != UserStatus.ACTIVE:
        raise DomainError(Code.PERSON_DISABLED, "The account of this person is disabled; the chat can only be read.")
    letters = _answering(letters, await replies.answered(session, reply_to, Message.person_chat_id == chat.id))
    letters = await _calling_beside(session, letters, user_id, other, names)
    sender = post.from_user(await session.get_one(User, user_id))
    to = Target(other.display_name, user_id=other.id)
    return [await _post(session, chat, sender, letter, to=to) for letter in letters]


async def _begin_chat(session: AsyncSession, user_id: UUID, other: User) -> PersonChat:
    low, high = sorted((user_id, other.id))
    # Both may begin it in the same moment, or one of them on two devices: counted is who did, once. Refused, the row goes too.
    row = insert(PersonChat).values(low_id=low, high_id=high).on_conflict_do_nothing().returning(PersonChat.id)
    if await session.scalar(row):
        await limits.hit(session, f"chats:{user_id}", get_settings().new_chats_per_hour, timedelta(hours=1))
    return (await session.scalars(select(PersonChat).where(PersonChat.low_id == low, PersonChat.high_id == high))).one()


async def private_agent(session: AsyncSession, user_id: UUID, agent_ref: str) -> Agent:
    """For everything about a private chat: a user has one with each of its own agents, with every public agent and with the lead
    of a group of theirs, and keeps to read what there is of one when that is over, also of an agent that it does not see any
    more."""
    agent, _ = await access.find_chat_partner(session, access.Person(user_id), agent_ref)
    if not agent.public and agent.user_id != user_id:
        written = select(Message.id).where(Message.chat_agent_id == agent.id, Message.chat_user_id == user_id).limit(1)
        if await session.scalar(written) is None and user_id not in await leads.served_by(session, agent.id):
            raise DomainError(Code.FORBIDDEN, "Only the agent's own user can use this chat.")
    return agent


# --- parts ---


@dataclass(frozen=True, slots=True)
class _Member:
    agent_id: UUID
    public_id: str
    name: str
    own_name: str | None
    standing: bool


async def _active_members(session: AsyncSession, group_id: UUID) -> dict[UUID, _Member]:
    query = (
        select(Agent.id, Agent.public_id, Membership.name, Membership.own_name, Agent.kind)
        .join(Membership, Membership.agent_id == Agent.id)
        .where(Membership.group_id == group_id, Membership.status == MemberStatus.ACTIVE)
        .order_by(Membership.joined_at, Membership.id)
    )
    return {
        i: _Member(i, public_id, name, own_name, kind == AgentKind.STANDING)
        for i, public_id, name, own_name, kind in (await session.execute(query))
    }


def _find_target(
    group: Group, members: dict[UUID, _Member], to: str, agent_id: UUID, had: Sequence[str] = (), *, closed: bool
) -> _Member:
    """`had`: of the agents that had this name, those the sender has not been told of (`inbox.had_name`). It means one of
    them, or the one that has it now: only an id says which. `closed` (`access.closed`): a refusal names nobody."""
    wanted, seen = to.lower(), checks.look(to)
    if wanted == "lead":
        if group.lead_agent_id is None:
            raise DomainError(Code.NO_LEAD, 'The group has no lead now. Send to "all", or to "user" if it is for your user.')
        return members[group.lead_agent_id]
    # An id wins over a name, though a name cannot look like an id; the name as it is written over one that looks the same,
    # which an older version let into one group; the alias over what an agent calls itself. No two members share any of these
    # (services/names.py).
    known = (*members.values(),)
    named = (
        next((m for m in known if m.public_id == wanted), None)
        or next((m for m in known if m.name.lower() == wanted), None)
        or next((m for m in known if m.own_name and m.own_name.lower() == wanted), None)
        or next((m for m in known if checks.look(m.name) == seen), None)
        or next((m for m in known if m.own_name and checks.look(m.own_name) == seen), None)
    )
    here = {m.public_id: "you" if m.agent_id == agent_id else f"{m.public_id} ({quoted(m.name)})" for m in known}
    others_had = [i for i in had if named is None or i != named.public_id]
    before = ", ".join(here.get(i, f"{i} (not in this group any more)") for i in others_had[:_MAX_HAD])
    if closed and (named is None or before):
        raise DomainError(
            Code.TARGET_NOT_FOUND,
            'Nobody in this group has that id or name alone. An id, "all" or "lead" goes; this call sent nothing.',
        )
    if named is None:
        others = [f"{m.public_id} ({quoted(m.name)})" for m in members.values() if m.agent_id != agent_id]
        was = f" It was the name of {before} until a person changed it." if before else ""
        raise DomainError(
            Code.TARGET_NOT_FOUND,
            f"No member of this group has that id or name.{was} Members: {', '.join(others[:30]) or 'only you'}. "
            'Or: "all", "lead", "user", a person\'s e-mail. A computer\'s name? group_info shows who is on it.',
            members=[m.public_id for m in members.values() if m.agent_id != agent_id],
        )
    if before:
        raise DomainError(
            Code.INVALID_TARGET,
            f"{quoted(to)} is the name of another agent now, and you have not been told yet. It is {here[named.public_id]}; "
            f"before, it was {before}. This call sent nothing. Send it again with the id of the one you mean as `to`.",
        )
    if named.agent_id == agent_id:
        raise DomainError(Code.INVALID_TARGET, "You cannot send a message to yourself.")
    return named


async def _send_privately(session: AsyncSession, agent_id: UUID, to: str, letter: Letter | None) -> Sent | None:
    """An approved agent may answer there even when it is in no group."""
    await identity.require_approved(session, agent_id)
    agent = await lock_agent(session, agent_id)
    user = await people.addressee(session, agent, to, None)
    target = Target(user.display_name, user_id=user.id)
    if letter is None:
        return None
    if sent := await _repeat(session, agent_id, letter, None, to, None, user.id, target):
        return sent
    await count_send(session, agent, user.id, person=user.id)
    sender = Sender(ActorType.AGENT, agent.name, agent_id=agent_id)
    message = await _post(session, Chat(agent, user.id), sender, letter, to=target)
    await confirm_given(session, agent, None, user.id, to_user_id=user.id)
    return Sent(message, recipients=0)


async def _post(
    session: AsyncSession,
    place: Place,
    sender: Sender,
    letter: Letter,
    *,
    recipients: Iterable[Agent] = (),
    to: Target | None = None,
) -> Message:
    return await post.post(
        session,
        place=place,
        sender=sender,
        kind=letter.kind,
        body=letter.text,
        recipients=recipients,
        to=to,
        file_id=letter.file_id,
        reply_to_id=letter.reply_to_id,
        client_msg_id=letter.client_msg_id,
        mentions=letter.mentions,
    )


async def count_send(session: AsyncSession, agent: Agent, place: UUID, *, person: UUID | None = None) -> None:
    """The agent must be locked. One without a session serves many people: its limit is per conversation. So does a public one:
    what it writes to people counts per person.

    What a session agent writes to people never uses up what it may tell other agents; it has a count of its own, so that
    a loop cannot fill the disk either way.
    """
    if agent.kind == AgentKind.STANDING:
        bucket = f"send:{agent.id}:{place}"
    else:
        bucket = f"send-people:{agent.id}" if person else f"send:{agent.id}"
        if person and agent.public:
            bucket += f":{person}"
    await limits.hit(session, bucket, get_settings().messages_per_minute, timedelta(minutes=1), locked=True)


async def confirm_given(
    session: AsyncSession,
    agent: Agent,
    group_id: UUID | None,
    user_id: UUID | None,
    *,
    to_user_id: UUID | None = None,
    to_agent_id: UUID | None = None,
) -> None:
    """A run without a session ends without a word to the hub: its answer confirms what it was given of the conversation it
    answers (`inbox.ack_answered`). `user_id`: the person of a private chat."""
    if agent.kind == AgentKind.STANDING:
        await inbox.ack_answered(session, agent, group_id, user_id, to_user_id=to_user_id, to_agent_id=to_agent_id)


async def _repeat(
    session: AsyncSession,
    agent_id: UUID,
    letter: Letter,
    group_ref: str | None,
    to: str,
    group_id: UUID | None,
    chat_user_id: UUID | None,
    target: Target | None,
) -> Sent | None:
    """The same call again. The sending agent must be locked, so that two of them cannot pass each other."""
    if letter.kind not in AGENT_KINDS:
        # Two files with the same note are two files. And a message that said the same is no announcement: whether that text
        # stands there already was looked at before (`_says`).
        return None
    text = letter.text
    if letter.client_msg_id is not None:
        return await _sent_with_id(session, agent_id, letter.client_msg_id, group_ref, to, text)
    # Only the newest ones are looked at: with the usual limits no more can have been sent in that time, and the cost stays the
    # same however much the agent has written.
    newest = select(Message.id).where(Message.sender_agent_id == agent_id).order_by(Message.id.desc()).limit(_RETRY_WINDOW)
    query = (
        select(Message)
        .where(
            Message.id.in_(newest),
            Message.created_at > clock.now() - _RETRY,
            Message.kind.in_(AGENT_KINDS),
            Message.group_id.is_not_distinct_from(group_id),
            Message.chat_user_id.is_not_distinct_from(chat_user_id),
            Message.to_agent_id.is_not_distinct_from(target.agent_id if target else None),
            Message.to_user_id.is_not_distinct_from(target.user_id if target else None),
            Message.body == text,
        )
        .order_by(Message.id.desc())
        .limit(1)
    )
    message = await session.scalar(query)
    return await _again(session, message) if message else None


async def _sent_with_id(
    session: AsyncSession, agent_id: UUID, client_msg_id: str, group_ref: str | None, to: str, text: str
) -> Sent | None:
    """The stored message of this id, if the call is the same one again. Another message under an old id is refused:
    models count their ids from 1 again after a compaction."""
    query = select(Message).where(Message.sender_agent_id == agent_id, Message.client_msg_id == client_msg_id)
    message = await session.scalar(query)
    if message is None:
        return None
    recent = message.created_at > clock.now() - _ID_LIFE
    if (
        recent
        and message.body == text
        and await _same_place(session, message, group_ref)
        and await _same_target(session, message, to)
    ):
        return await _again(session, message)
    raise DomainError(
        Code.DUPLICATE_ID,
        "This client_msg_id was used for another message (other text, receiver or group, or more than a day ago). Nothing "
        "was sent. Call again with a new client_msg_id.",
    )


async def _same_place(session: AsyncSession, message: Message, group_ref: str | None) -> bool:
    if group_ref is None or message.group_id is None:
        return group_ref is None and message.group_id is None
    group = await session.get_one(Group, message.group_id)
    if await _is_out(session, message):
        # Whatever it calls the group: a yes or no would tell the name that the group has now.
        return True
    wanted = checks.tidy(group_ref)
    return wanted.lower() == group.public_id or checks.look(wanted) == checks.look(group.name)


async def _same_target(session: AsyncSession, message: Message, to: str) -> bool:
    wanted, seen = to.lower(), checks.look(to)
    if wanted == "all":
        return message.to_agent_id is None and message.to_user_id is None
    if message.to_user_id is not None:
        if wanted == "user":
            return True
        user = await people.by_address(session, wanted)
        return user is not None and user.id == message.to_user_id
    if message.to_agent_id is None:
        return False
    if wanted == "lead":
        return True
    agent = await session.get_one(Agent, message.to_agent_id)
    if await _is_out(session, message):
        return wanted == agent.public_id or seen == checks.look(message.to_name or "")
    # By its own name it may have been called then, too, which the message does not hold.
    here = await groups.membership(session, message.group_id, agent.id) if message.group_id else None
    own = (here.own_name, here.name) if here else (agent.own_name, agent.name)
    return wanted == agent.public_id or seen in (checks.look(one) for one in (message.to_name, *own) if one)


async def _is_out(session: AsyncSession, message: Message) -> bool:
    """The sender is in the private group no more that it wrote this in."""
    assert message.sender_agent_id is not None
    return message.group_id is not None and not await access.sees(
        session, access.AsAgent(message.sender_agent_id), message.group_id
    )


async def _again(session: AsyncSession, message: Message) -> Sent:
    if await _is_out(session, message):
        return Sent(message, recipients=0, duplicate=True, out=True)
    recipients = await session.scalar(select(func.count()).where(Delivery.message_id == message.id)) or 0
    return Sent(message, recipients=recipients, duplicate=True)
