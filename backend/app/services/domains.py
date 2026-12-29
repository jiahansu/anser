"""The e-mail domains whose accounts need no approval (section 9): the list that administrators keep.

What a listed domain does to a first sign-in is in users.py (`_admit_or_wait`, `rule_domain`).
"""

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import lock_accounts
from app.errors import Code, DomainError
from app.models import ApprovedDomain
from app.services import checks, oplog, users
from app.services.oplog import Action

MAX_DOMAINS = 50
# Everybody can have an address there.
_ANYBODYS = frozenset({"gmail.com", "googlemail.com"})


@dataclass(frozen=True, slots=True)
class Added:
    row: ApprovedDomain
    approved: int  # accounts of that domain that waited and are active now


def not_found() -> DomainError:
    return DomainError(Code.DOMAIN_NOT_FOUND, "There is no such domain on the list.")


async def listing(session: AsyncSession, admin_id: UUID) -> list[ApprovedDomain]:
    """Sorted by domain."""
    await users.require_admin(session, admin_id)
    # Sorted here: the order must not depend on the locale of the database.
    return sorted(await session.scalars(select(ApprovedDomain)), key=lambda row: row.domain)


async def add(session: AsyncSession, admin_id: UUID, value: str) -> Added:
    """Also lets in the accounts of that domain that wait: nobody has to sign in again for it."""
    await lock_accounts(session)
    await users.require_admin(session, admin_id)
    domain = checks.domain(value)
    if domain in _ANYBODYS:
        raise DomainError(
            Code.DOMAIN_OF_ANYBODY, f"Everybody can have an address at {domain}, so all of them would come in.", domain=domain
        )
    listed = set(await session.scalars(select(ApprovedDomain.domain)))
    if domain in listed:
        raise DomainError(Code.DOMAIN_EXISTS, f"{domain} is on the list already.")
    if len(listed) >= MAX_DOMAINS:
        raise DomainError(
            Code.TOO_MANY_DOMAINS, f"The list is full ({MAX_DOMAINS} domains). Remove one first.", limit=MAX_DOMAINS
        )
    row = ApprovedDomain(domain=domain, added_by_id=admin_id)
    session.add(row)
    await session.flush()
    oplog.record(session, oplog.by_user(admin_id), Action.DOMAIN_ADDED, domain=domain)
    return Added(row, await users.admit_waiting(session, domain))


async def remove(session: AsyncSession, admin_id: UUID, domain_id: UUID) -> None:
    """Changes no account: only later first sign-ins of that domain wait for approval again."""
    await lock_accounts(session)
    await users.require_admin(session, admin_id)
    row = await session.get(ApprovedDomain, domain_id)
    if row is None:
        raise not_found()
    oplog.record(session, oplog.by_user(admin_id), Action.DOMAIN_REMOVED, domain=row.domain)
    await session.delete(row)
