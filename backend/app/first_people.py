"""Before the update to private groups: who would be in which group. `python -m app.first_people` (deploy/remote.sh people).

It asks the very query of the first start (services/first_people.py), read only, a database that the release before still serves.
Standard output: names and addresses, no message, agent or time; the last line has the two numbers of the first start's log line.
A failure is one line on standard error, without a word of anybody.
"""

import asyncio
import sys
from collections.abc import Iterator, Mapping
from uuid import UUID

from sqlalchemy import select, text

from app.db import Database
from app.models import Group, OpsStatus, User
from app.services.first_people import MARKER, Plan, plan, what
from app.settings import get_settings

# (name, public id, deleted) of a group; (name, address) of a person.
Groups = Mapping[UUID, tuple[str, str, bool]]
People = Mapping[UUID, tuple[str, str]]


class DoneBefore(Exception):
    """The groups have their people. The query would bring back whoever was removed since."""


async def listed(db: Database) -> str:
    async with db.transaction() as session:
        await session.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
        if await session.scalar(select(OpsStatus.name).where(OpsStatus.name == MARKER)):
            raise DoneBefore
        plans = await plan(session)
        # By column: the release before has not all of now.
        groups = {
            group_id: (name, public_id, deleted_at is not None)
            for group_id, name, public_id, deleted_at in await session.execute(
                select(Group.id, Group.name, Group.public_id, Group.deleted_at)
            )
        }
        people = {
            user_id: (name, email)
            for user_id, name, email in await session.execute(select(User.id, User.display_name, User.email))
        }
    return "\n".join(_lines(plans, groups, people)) + "\n"


def _lines(plans: Mapping[UUID, Plan], groups: Groups, people: People) -> Iterator[str]:
    order = sorted(plans, key=lambda one: (groups[one][2], groups[one][0].casefold(), groups[one][1]))
    for group_id in order:
        if not plans[group_id].idle:
            yield from _group(groups[group_id], plans[group_id], people)
    if left := [group_id for group_id in order if plans[group_id].idle]:
        yield "Nobody with an active account would be in these:"
        yield ""
        for group_id in left:
            yield from _group(groups[group_id], plans[group_id], people)
    yield f"{len(plans)} groups, {sum(len(one.people) for one in plans.values())} people"


def _group(group: tuple[str, str, bool], one: Plan, people: People) -> Iterator[str]:
    name, public_id, deleted = group
    yield f"{_plain(name)} ({public_id}{', deleted' if deleted else ''})"
    for user_id in sorted(one.people, key=lambda who: (who != one.owner_id, people[who])):
        called, email = people[user_id]
        yield f"  {_plain(called)} <{_plain(email)}>{', owner' if user_id == one.owner_id else ''}"
    yield ""


def _plain(name: str) -> str:
    """On one line, and nothing that a terminal would obey."""
    return "".join(letter if letter.isprintable() else " " for letter in name)


async def _main() -> int:
    db = Database(get_settings().sqlalchemy_url, pool_size=1, max_overflow=0)
    try:
        sys.stdout.write(await listed(db))
    except DoneBefore:
        sys.stderr.write("people not listed: the groups have their people already\n")
        return 1
    except Exception as error:
        sys.stderr.write(f"people not listed: {' '.join(what(error))}\n")
        return 1
    finally:
        await db.dispose()
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(_main()))
