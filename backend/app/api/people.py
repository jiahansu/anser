"""The people of the hub, and the caller's private chats with them (section 4). Nothing here is of an agent."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query

from app.api import shapes
from app.api.agents import NewFiles, NewMessage, ReadUpTo
from app.api.http import Me, Page, Route, Session
from app.api.shapes import Listing, MessageOut, MessagePage, Nameable, PersonDetail, UserRef
from app.services import access, attachments, history, messages, people, reads
from app.services.access import Person

router = APIRouter(route_class=Route)


@router.get("/people")
async def find_people(
    me: Me, session: Session, q: str = "", writable: bool = False, limit: Annotated[int, Query(ge=1, le=200)] = 20
) -> Listing[UserRef]:
    """Sorted by name. `writable`: only those the caller can write to in private."""
    found = await people.find(session, me.id, q, writable=writable, limit=limit)
    return Listing(items=[shapes.user_ref(user) for user in found])


@router.get("/people/{uid}")
async def one_person(me: Me, uid: UUID, session: Session) -> PersonDetail:
    return shapes.person_detail(*await access.find_person(session, Person(me.id), uid))


@router.get("/people/{uid}/direct")
async def chat(me: Me, uid: UUID, session: Session, at: Page) -> MessagePage:
    """Reading moves no marker: the page says what was seen with `/direct/read`."""
    _, between = await access.find_person(session, Person(me.id), uid)
    return await shapes.page(
        session, await history.person_page(session, between, **at.where), me, after=at.after, around=at.around
    )


@router.get("/people/{uid}/direct/names")
async def names(me: Me, uid: UUID, session: Session) -> Nameable:
    """Who can be called by name there."""
    other, _ = await access.find_person(session, Person(me.id), uid)
    return await shapes.nameable(session, me, other)


@router.post("/people/{uid}/direct", status_code=201)
async def write(me: Me, uid: UUID, body: NewMessage, session: Session) -> MessageOut:
    message = await messages.send_to_person(session, me.id, uid, body.text, reply_to=body.reply_to, names=body.mentions)
    return await shapes.one_message(session, message, me)


@router.post("/people/{uid}/direct/files", status_code=201)
async def send_files(me: Me, uid: UUID, body: NewFiles, session: Session) -> Listing[MessageOut]:
    sent = await attachments.send_to_person(
        session, me, uid, body.file_ids, body.text, reply_to=body.reply_to, names=body.mentions
    )
    return await shapes.sent(session, sent, me)


@router.post("/people/{uid}/direct/read", status_code=204)
async def read(me: Me, uid: UUID, body: ReadUpTo, session: Session) -> None:
    _, between = await access.find_person(session, Person(me.id), uid)
    await reads.mark_person_chat(session, me.id, between, body.message_id)
