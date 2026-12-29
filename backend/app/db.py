"""Engine, sessions and row locks.

Transactions: services never commit; the caller wraps one use case in `Database.transaction()`.

Lock order, everywhere: advisory locks, groups (several: by id), agents (all of them in one call, by id), everything else.
Row locks are FOR NO KEY UPDATE, so foreign-key checks of concurrent inserts do not wait for them.
"""

import logging
import time
from collections.abc import AsyncIterator, Iterable
from contextlib import asynccontextmanager
from uuid import UUID

import asyncpg
from sqlalchemy import func, select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.exc import TimeoutError as PoolTimeout
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.errors import Code, DomainError
from app.models import Agent, Group, Membership, MemberStatus

log = logging.getLogger(__name__)

# A stuck transaction must not stop everybody else for good.
_GUARDS = {"application_name": "anser", "lock_timeout": "15s", "idle_in_transaction_session_timeout": "60s"}
# Connection lost or refused, server shutting down or starting; and what a second try cures: deadlock, lock timeout.
_PASSING_STATES = ("08", "57P", "40001", "40P01", "55P03")
_LOG_EVERY = 60.0


def is_unavailable(error: BaseException) -> bool:
    """The database is away for a moment (restart, recovery, a cut connection) or was too busy for this call."""
    if isinstance(error, (OSError, TimeoutError, PoolTimeout, asyncpg.InterfaceError, asyncpg.PostgresConnectionError)):
        return True
    if isinstance(error, DBAPIError):
        state = str(getattr(error.orig, "sqlstate", None) or getattr(error.orig, "pgcode", None) or "")
        if error.connection_invalidated or state.startswith(_PASSING_STATES):
            return True
        return is_unavailable(error.orig.__cause__) if error.orig and error.orig.__cause__ else False
    return False


def unavailable() -> DomainError:
    return DomainError(
        Code.UNAVAILABLE,
        "The hub's database is away or busy for a moment. Nothing is lost: repeat the same call in a few seconds.",
        retry_after=5,
    )


class Database:
    def __init__(self, url: str, *, pool_size: int = 10, max_overflow: int = 20) -> None:
        self.engine = create_async_engine(
            url,
            pool_size=pool_size,
            max_overflow=max_overflow,
            pool_pre_ping=True,
            # Else a logged error repeats message texts and addresses.
            hide_parameters=True,
            connect_args={"server_settings": _GUARDS},
        )
        self._sessions = async_sessionmaker(self.engine, expire_on_commit=False)
        self._told = 0.0

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[AsyncSession]:
        """Commits at the end. A database that is away raises `DomainError(UNAVAILABLE)`: every caller can say "again"."""
        async with self._sessions() as session:
            try:
                yield session
                await session.commit()
            except DomainError as error:
                if error.persist:
                    await session.commit()
                raise
            except Exception as error:
                if not is_unavailable(error):
                    raise
                # Once per outage, not per call.
                if time.monotonic() - self._told > _LOG_EVERY:
                    self._told = time.monotonic()
                    log.warning("the database is not available (%s); calls are told to come again", type(error).__name__)
                raise unavailable() from error

    async def dispose(self) -> None:
        await self.engine.dispose()


async def lock_group(session: AsyncSession, group_id: UUID) -> Group:
    """Serialises everything that writes to the group: sends, joins, kicks, lead changes, deletion."""
    return (
        await session.scalars(
            select(Group).where(Group.id == group_id).with_for_update(key_share=True).execution_options(populate_existing=True)
        )
    ).one()


async def lock_groups(session: AsyncSession, group_ids: Iterable[UUID]) -> dict[UUID, Group]:
    rows = await session.scalars(
        select(Group)
        .where(Group.id.in_(set(group_ids)))
        .order_by(Group.id)
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    )
    return {group.id: group for group in rows}


async def lock_agents(session: AsyncSession, agent_ids: Iterable[UUID]) -> dict[UUID, Agent]:
    """Guards inbox numbers, waits, open memberships and presence of these agents. Once per transaction: see the lock order."""
    rows = await session.scalars(
        select(Agent)
        .where(Agent.id.in_(set(agent_ids)))
        .order_by(Agent.id)
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    )
    return {agent.id: agent for agent in rows}


async def lock_agent(session: AsyncSession, agent_id: UUID) -> Agent:
    return (await lock_agents(session, [agent_id]))[agent_id]


async def active_agent_ids(session: AsyncSession, group_id: UUID) -> list[UUID]:
    query = select(Membership.agent_id).where(Membership.group_id == group_id, Membership.status == MemberStatus.ACTIVE)
    return list(await session.scalars(query))


async def lock_group_with_members(session: AsyncSession, group_id: UUID, *also: UUID) -> tuple[Group, dict[UUID, Agent]]:
    """The group and all its active agents, plus others. What `post.announce` needs: they must be locked in one go."""
    group = await lock_group(session, group_id)
    members = await active_agent_ids(session, group_id)
    return group, await lock_agents(session, [*members, *also])


async def lock_groups_with_members(
    session: AsyncSession, group_ids: Iterable[UUID], *also: UUID
) -> tuple[dict[UUID, Group], dict[UUID, set[UUID]], dict[UUID, Agent]]:
    """Several groups at once: the groups, the active agents of each, and all those agents (plus others), locked."""
    found = await lock_groups(session, group_ids)
    active = {group_id: set(await active_agent_ids(session, group_id)) for group_id in found}
    return found, active, await lock_agents(session, {*also, *(i for here in active.values() for i in here)})


async def lock_accounts(session: AsyncSession) -> None:
    """Accounts change seldom; one lock keeps "the last admin" and "one row per person" simple.

    Also taken to change the approved domains, and to invite: a first sign-in never overlaps with either.
    """
    await advisory_lock(session, "accounts")


async def advisory_lock(session: AsyncSession, name: str) -> None:
    await session.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(name, 0))))
