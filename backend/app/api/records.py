"""Search in messages, and the operation log. Both also find what belongs to a deleted group."""

from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import AfterValidator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import ids
from app.api import shapes
from app.api.http import Before, Limit, Me, Route, Session, agent_ref
from app.api.shapes import Listing, MessageOut, OpOut
from app.errors import Code, DomainError
from app.models import Agent, Group, MessageKind
from app.services import groups, history, oplog

router = APIRouter(route_class=Route)

Instant = Annotated[datetime, AfterValidator(lambda t: t if t.tzinfo else t.replace(tzinfo=UTC))]


async def _group(session: AsyncSession, gid: str | None) -> UUID | None:
    if gid is None:
        return None
    found = await session.scalar(select(Group.id).where(Group.public_id == gid)) if ids.GROUP_ID.fullmatch(gid) else None
    if found is None:
        raise groups.not_found()
    return found


async def _agent(session: AsyncSession, aid: str | None) -> UUID | None:
    if aid is None:
        return None
    found = await session.scalar(select(Agent.id).where(Agent.public_id == agent_ref(aid)))
    if found is None:
        raise DomainError(Code.AGENT_NOT_FOUND, "There is no such agent.")
    return found


@router.get("/search")
async def search(
    me: Me,
    session: Session,
    q: str = "",
    group: str | None = None,
    agent: str | None = None,
    kind: MessageKind | None = None,
    since: Annotated[Instant | None, Query(alias="from")] = None,
    until: Annotated[Instant | None, Query(alias="to")] = None,
    before: Before = None,
    limit: Limit = 50,
) -> Listing[MessageOut]:
    """Newest first. `from` is included, `to` is not. A hit carries its whole text; `around=<its id>` opens its place."""
    page = await history.search(
        session,
        me.id,
        text=q,
        group_id=await _group(session, group),
        agent_id=await _agent(session, agent),
        kind=kind,
        since=since,
        until=until,
        before=before,
        limit=limit,
    )
    return Listing(items=await shapes.messages(session, page.items, me), next=page.next)


@router.get("/ops")
async def operations(
    me: Me,
    session: Session,
    group: str | None = None,
    agent: str | None = None,
    user: UUID | None = None,
    action: oplog.Action | None = None,
    before: Before = None,
    limit: Limit = 50,
) -> Listing[OpOut]:
    rows, older = await oplog.page(
        session,
        group_id=await _group(session, group),
        agent_id=await _agent(session, agent),
        user_id=user,
        action=action,
        before=before,
        limit=limit,
    )
    return Listing(items=await shapes.ops(session, rows), next=older)
