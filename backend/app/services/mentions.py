"""Who is called by name in what a person writes in a group (section 4): `@name`, picked on the page among those of the group.
It says whom the words are about; who gets them and who is woken is decided without it.

Kept with the message as they were called then: an agent `{type, id, name}` by its public id, a person `{type, id, name,
email}` by the account's.
"""

import json
import re
from collections.abc import Iterable, Mapping, Sequence
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import Code, DomainError
from app.models import ActorType, Audience, Group, Message, User
from app.services import access

MAX_MENTIONS = 20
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


async def named(
    session: AsyncSession, group: Group, agents: Mapping[str, str], text: str, refs: Sequence[str]
) -> list[dict[str, Any]] | None:
    """Of the ids that the page sent those that are in the group and whose name the text still says, each as often as it says
    it. The others are left out without a word: somebody may have left or have another name since the page was drawn. `agents`:
    the names of its members, by public id."""
    if len(refs) > MAX_MENTIONS:
        raise DomainError(
            Code.INVALID_INPUT, f"A message names at most {MAX_MENTIONS} with @.", field="mentions", limit=MAX_MENTIONS
        )
    people = await _people(session, group, refs)
    found: list[dict[str, Any]] = []
    # Two may have one name: the first one chosen is the first one in the text.
    ends: dict[str, int] = {}
    for ref in refs:
        if ref in agents:
            one = {"type": ActorType.AGENT, "id": ref, "name": agents[ref]}
        elif user := people.get(ref.lower()):
            one = {"type": ActorType.USER, "id": str(user.id), "name": user.display_name, "email": user.email}
        else:
            continue
        if (at := said(text, one["name"], ends.get(one["name"], 0))) >= 0:
            ends[one["name"]] = at + 1
            found.append(one)
    return found or None


async def _people(session: AsyncSession, group: Group, refs: Iterable[str]) -> dict[str, User]:
    wanted = {UUID(ref) for ref in refs if _UUID.fullmatch(ref)}
    if not wanted:
        return {}
    found = await session.scalars(select(User).where(User.id.in_(wanted), access.named_in(group)))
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
