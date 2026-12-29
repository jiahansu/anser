"""Search in messages, and the operation log: of what the reader may see, deleted groups included."""

from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import AfterValidator
from sqlalchemy.ext.asyncio import AsyncSession

from app import ids
from app.api import shapes
from app.api.http import Before, Limit, Me, Route, Session, agent_ref
from app.api.shapes import Listing, MessageOut, OpOut
from app.models import MessageKind, User
from app.services import access, history, oplog
from app.services.access import Person

router = APIRouter(route_class=Route)

Instant = Annotated[datetime, AfterValidator(lambda t: t if t.tzinfo else t.replace(tzinfo=UTC))]


async def _group(session: AsyncSession, me: User, gid: str | None) -> UUID | None:
    if gid is None:
        return None
    if not ids.GROUP_ID.fullmatch(gid):
        raise access.group_not_found()
    return await access.group_id_of(session, Person(me.id), gid)


async def _agent(session: AsyncSession, me: User, aid: str | None) -> UUID | None:
    return None if aid is None else (await access.find_agent(session, Person(me.id), agent_ref(aid))).id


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
        group_id=await _group(session, me, group),
        agent_id=await _agent(session, me, agent),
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
        access.reads_log(Person(me.id), admin=me.is_admin),
        group_id=await _group(session, me, group),
        agent_id=await _agent(session, me, agent),
        user_id=user,
        action=action,
        before=before,
        limit=limit,
    )
    return Listing(items=await shapes.ops(session, rows, me), next=older)
