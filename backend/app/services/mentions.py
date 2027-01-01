"""Who is called by name in what a person writes in a group or a private chat (section 4): `@name`, picked on the page from a list.
It says whom the words are about; who gets them and who is woken is decided without it.

Kept with the message as they were called then: an agent or a group `{type, id, name}` by its public id, a person `{type, id,
name, email}` by the account's. A group only in a private chat; the name is all it gets.
"""

import json
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import Code, DomainError
from app.models import ActorType, Agent, Audience, Group, Membership, MemberStatus, Message, User
from app.services import access

MAX_MENTIONS = 20
GROUP = "group"  # `type`, beside those of `ActorType`
# From here on scripts are written without blanks: "@Ann看一下" names Ann, "@Annabel" does not.
_UNSPACED = "\u2e80"
_UUID = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")


def _letter(char: str) -> bool:
    return "" < char < _UNSPACED and (char.isalnum() or char == "_")


def _goes_on(name: str, rest: str) -> bool:
    """Behind the name its word is not over: "@Annabel", and "@Ann-2", as the hub itself calls the next one."""
    return (_letter(rest[:1]) and _letter(name[-1])) or (rest[:1] == "-" and _letter(rest[1:2]))


def said(text: str, name: str, start: int = 0) -> int:
    """Where `text` says `@name`, from `start` on; -1: nowhere. The page has the same rule (`frontend/src/lib/mentions.ts`); both
    are held against `frontend/tests/unit/mention_samples.json`."""
    while (at := text.find(f"@{name}", start)) >= 0:
        end = at + 1 + len(name)
        if not (at and _letter(text[at - 1])) and not _goes_on(name, text[end : end + 2]):
            return at
        start = at + 1
    return -1


@dataclass(frozen=True, slots=True)
class NamedAgent:
    agent: Agent
    owner: User
    name: str
    own_name: str | None


@dataclass(frozen=True, slots=True)
class Beside:
    """Who can be called by name in a private chat: every group that the writer sees and the other one is in, and what `@` offers
    there, without these two."""

    groups: Sequence[Group]
    agents: list[NamedAgent]
    people: ColumnElement[bool]  # of a user
    everybody: bool  # one of the groups is public: the list of people


async def beside(session: AsyncSession, user_id: UUID, other: User | Agent) -> Beside:
    shared = select(Group).where(access.shared_with(access.Person(user_id), other)).order_by(func.lower(Group.name), Group.id)
    groups = (await session.scalars(shared)).all()
    query = (
        select(Agent, User, Membership.name, Membership.own_name)
        .join(Membership, Membership.agent_id == Agent.id)
        .join(User, User.id == Agent.user_id)
        .where(
            Membership.group_id.in_([group.id for group in groups]),
            Membership.status == MemberStatus.ACTIVE,
            Agent.id != other.id,
        )
        .order_by(Membership.joined_at, Membership.id)
    )
    # In two groups it may have two names: the one it got first.
    agents: dict[UUID, NamedAgent] = {}
    for agent, owner, name, own_name in (await session.execute(query)) if groups else ():
        agents.setdefault(agent.id, NamedAgent(agent, owner, name, own_name))
    people = and_(access.named_in(*groups), User.id.not_in((user_id, other.id)))
    return Beside(groups, list(agents.values()), people, any(group.public for group in groups))


async def people_beside(session: AsyncSession, found: Beside) -> list[User]:
    """None while `everybody` can be called: the page has that list."""
    if found.everybody:
        return []
    return list(await session.scalars(select(User).where(found.people).order_by(func.lower(User.display_name), User.id)))


async def named(
    session: AsyncSession,
    people: ColumnElement[bool],
    agents: Mapping[str, str],
    text: str,
    refs: Sequence[str],
    *,
    groups: Mapping[str, str] | None = None,
) -> list[dict[str, Any]] | None:
    """Of the ids that the page sent those that can be called here and whose name the text still says, each as often as it says
    it. The others are left out without a word: somebody may have left or have another name since the page was drawn. `people`:
    of a user. `agents` and `groups`: their names here, by public id."""
    if len(refs) > MAX_MENTIONS:
        raise DomainError(
            Code.INVALID_INPUT, f"A message names at most {MAX_MENTIONS} with @.", field="mentions", limit=MAX_MENTIONS
        )
    users = await _people(session, people, refs)
    found: list[dict[str, Any]] = []
    # Two may have one name: the first one chosen is the first one in the text.
    ends: dict[str, int] = {}
    for ref in refs:
        if ref in agents:
            one = {"type": ActorType.AGENT, "id": ref, "name": agents[ref]}
        elif groups and ref in groups:
            one = {"type": GROUP, "id": ref, "name": groups[ref]}
        elif user := users.get(ref.lower()):
            one = {"type": ActorType.USER, "id": str(user.id), "name": user.display_name, "email": user.email}
        else:
            continue
        if (at := said(text, one["name"], ends.get(one["name"], 0))) >= 0:
            ends[one["name"]] = at + 1
            found.append(one)
    return found or None


async def _people(session: AsyncSession, people: ColumnElement[bool], refs: Iterable[str]) -> dict[str, User]:
    wanted = {UUID(ref) for ref in refs if _UUID.fullmatch(ref)}
    if not wanted:
        return {}
    found = await session.scalars(select(User).where(User.id.in_(wanted), people))
    return {str(user.id): user for user in found}


def for_agent(message: Message, room: int) -> list[str] | None:
    """What the contract fixes: agents by id, people by address, once each. More than `room` bytes: "…" ends the list. Not where
    the message is for one agent alone: with the id of another beside it that one takes it for the other's."""
    if not message.mentions or message.audience == Audience.DIRECT:
        return None
    told = list(dict.fromkeys(one["email"] if one["type"] == ActorType.USER else one["id"] for one in message.mentions))
    if size_of(told) <= room:
        return told
    while told and size_of([*told, "…"]) > room:
        told.pop()
    return [*told, "…"] if told else None


def size_of(told: list[str] | None) -> int:
    return len(json.dumps(told, ensure_ascii=False).encode()) if told else 0
