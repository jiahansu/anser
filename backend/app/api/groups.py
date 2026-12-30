"""Groups: settings, picture, people, members, messages. A deleted group still answers what only reads."""

import asyncio
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response
from starlette.requests import ClientDisconnect

from app import file_routes, pictures
from app.api import shapes
from app.api.http import AgentId, Body, GroupId, Me, Page, Route, Session, agent_ref, no_such_address
from app.api.shapes import GroupDetail, GroupOut, Listing, MessageOut, MessagePage, UserRef
from app.models import User
from app.services import (
    access,
    attachments,
    directory,
    group_people,
    groups,
    history,
    members,
    messages,
    oplog,
    reads,
    sharing,
    users,
)
from app.services.access import Person

router = APIRouter(route_class=Route)


class NewGroup(Body):
    name: str
    icon: str | None = None
    color: str | None = None


class Stay(Body):
    """Of the group as its owner read it: the ids in `people`; of each agent in `guests` its id and its user's; the ids in
    `invited`, which a page from before that list does not send."""

    people: list[UUID]
    guests: dict[str, UUID]
    invited: list[UUID] | None = None


class GroupChange(Body):
    """Only what is sent changes, all of it or nothing; `lead_agent_id: null` clears the lead, `icon: null` brings back the
    letters of the name. Any `icon` ends the group's own picture. A public group is made private with `stay`."""

    name: str | None = None
    icon: str | None = None
    color: str | None = None
    lead_agent_id: str | None = None
    paused: bool | None = None
    public: bool | None = None
    stay: Stay | None = None
    owner_id: UUID | None = None


class NewPerson(Body):
    email: str


class NewMessage(Body):
    text: str
    to_agent_id: str | None = None
    reply_to: UUID | None = None


class NewAnnouncement(Body):
    """`replaces`: id of the announcement that the writer saw; null: there was none. An empty `text` removes it."""

    text: str
    replaces: UUID | None = None


class NewFiles(Body):
    file_ids: list[str]
    text: str = ""
    to_agent_id: str | None = None
    reply_to: UUID | None = None


class ReadUpTo(Body):
    message_id: UUID


class NewMember(Body):
    agent_id: str


@router.get("/groups")
async def all_groups(me: Me, session: Session) -> Listing[GroupOut]:
    activity = await shapes.activity(session, me)
    return Listing(items=activity.groups(await directory.list_groups(session, Person(me.id))))


@router.post("/groups", status_code=201)
async def create(me: Me, body: NewGroup, session: Session) -> GroupOut:
    group = await groups.create_by_user(session, me.id, body.name, icon=body.icon, color=body.color)
    return (await shapes.activity(session, me)).group(await directory.group_view(session, Person(me.id), group.public_id))


@router.get("/groups/{gid}")
async def one_group(me: Me, gid: GroupId, session: Session) -> GroupDetail:
    view = await directory.group_view(session, Person(me.id), gid, deleted_ok=True)
    activity = await shapes.activity(session, me, view.group if view.group.deleted_at else None)
    # Only an empty group can be deleted, so a deleted one has no members.
    return await activity.detail(session, view, me)


@router.patch("/groups/{gid}", status_code=204)
async def change(me: Me, gid: GroupId, body: GroupChange, session: Session) -> None:
    if body.name is not None:
        await groups.rename(session, me.id, gid, body.name)
    if look := body.model_dump(include={"icon", "color"}, exclude_unset=True):
        await groups.set_look(session, me.id, gid, look)
    if "lead_agent_id" in body.model_fields_set:
        await groups.set_lead(session, me.id, gid, agent_ref(body.lead_agent_id) if body.lead_agent_id else None)
    if body.paused is not None:
        await groups.set_paused(session, me.id, gid, body.paused)
    if body.public is not None:
        read = group_people.Stay(body.stay.people, body.stay.guests, body.stay.invited) if body.stay else None
        await group_people.set_public(session, me.id, gid, body.public, read)
    if body.owner_id is not None:
        # The last: afterwards the caller may do none of the others.
        await group_people.hand_over(session, me.id, gid, body.owner_id)


@router.put("/groups/{gid}/announcement", status_code=204)
async def announce(me: Me, gid: GroupId, body: NewAnnouncement, session: Session) -> None:
    await messages.announce_by_user(session, me.id, gid, body.text, str(body.replaces) if body.replaces else None)


@router.delete("/groups/{gid}", status_code=204)
async def delete(me: Me, gid: GroupId, session: Session) -> None:
    await groups.delete(session, oplog.by_user(me.id), gid)


# --- its own picture ---

# Asked anew each time: whoever is out of the group gets it no more, not from the browser's cache either. Its address holds a
# name made from its bytes, which also is its `ETag`.
PICTURE_HEADERS = file_routes.SAFE_HEADERS | {"Cache-Control": "private, no-cache"}
# The bytes come from nginx, which has them all by then.
ARRIVE_SECONDS = 30


async def _bytes_of(request: Request) -> bytes:
    """The body of an upload, and never more of it than a picture may have."""
    found = bytearray()
    try:
        async with asyncio.timeout(ARRIVE_SECONDS):
            async for chunk in request.stream():
                found += chunk
                if len(found) > pictures.MAX_BYTES:
                    raise pictures.too_large()
    except ClientDisconnect:
        raise HTTPException(400) from None
    return bytes(found)


@router.put("/groups/{gid}/picture", status_code=204)
async def set_picture(request: Request, me: Me, gid: GroupId, session: Session) -> None:
    """The body is the picture itself. What it says of its type is not asked: the bytes tell."""
    if int(request.headers.get("content-length") or 0) > pictures.MAX_BYTES:
        raise pictures.too_large()
    await groups.admit_picture(session, me.id, gid)
    # It counts whatever comes of it; and no connection to the database is held while it arrives and is drawn.
    await session.commit()
    raw = await _bytes_of(request)
    async with pictures.turn(me.id):
        drawn = await pictures.redraw(raw)
    # Up to a minute has gone by: the account may have been disabled meanwhile.
    users.require_active(await session.get_one(User, me.id, populate_existing=True))
    await groups.set_picture(session, me.id, gid, drawn)


@router.get("/groups/{gid}/pictures/{name}")
async def picture(request: Request, me: Me, gid: GroupId, name: str, session: Session) -> Response:
    """Not at `/picture/`: what a browser got there it keeps for a year."""
    image = await groups.picture(session, me.id, gid, name)
    if image is None:
        raise no_such_address()
    headers = PICTURE_HEADERS | {"ETag": f'"{name}"'}
    if headers["ETag"] in request.headers.get("if-none-match", ""):
        return Response(status_code=304, headers=headers)
    return Response(image, media_type=pictures.MEDIA_TYPE, headers=headers)


# --- messages ---


@router.get("/groups/{gid}/messages")
async def messages_of(me: Me, gid: GroupId, session: Session, at: Page) -> MessagePage:
    group = await access.find_group(session, Person(me.id), gid, deleted_ok=True)
    found = await history.group_page(session, group.id, **at.where)
    return await shapes.page(session, found, me, after=at.after, around=at.around)


@router.post("/groups/{gid}/messages", status_code=201)
async def send(me: Me, gid: GroupId, body: NewMessage, session: Session) -> MessageOut:
    message = await messages.send_by_user(session, me.id, gid, body.text, to_agent=body.to_agent_id, reply_to=body.reply_to)
    return await shapes.one_message(session, message, me)


@router.post("/groups/{gid}/files", status_code=201)
async def send_files(me: Me, gid: GroupId, body: NewFiles, session: Session) -> Listing[MessageOut]:
    sent = await attachments.send_to_group(
        session, me, gid, body.file_ids, body.text, to_agent=body.to_agent_id, reply_to=body.reply_to
    )
    return await shapes.sent(session, sent, me)


@router.post("/groups/{gid}/read", status_code=204)
async def read(me: Me, gid: GroupId, body: ReadUpTo, session: Session) -> None:
    group = await access.find_group(session, Person(me.id), gid, deleted_ok=True)
    await reads.mark(session, me.id, body.message_id, group=group)


# --- people ---


@router.get("/people")
async def find_people(me: Me, session: Session, q: str = "") -> Listing[UserRef]:
    """Colleagues to invite, by name or address, from two characters on."""
    return Listing(items=[shapes.user_ref(user) for user in await group_people.find_people(session, me.id, q)])


@router.post("/groups/{gid}/people", status_code=204)
async def invite(me: Me, gid: GroupId, body: NewPerson, session: Session) -> None:
    await group_people.invite(session, me.id, gid, body.email)


@router.delete("/groups/{gid}/people/{uid}", status_code=204)
async def remove_person(me: Me, gid: GroupId, uid: UUID, session: Session) -> None:
    """By the owner; of oneself: to leave."""
    await group_people.remove(session, me.id, gid, uid)


@router.delete("/groups/{gid}/invitations/{invitation_id}", status_code=204)
async def withdraw_invitation(me: Me, gid: GroupId, invitation_id: UUID, session: Session) -> None:
    await group_people.withdraw(session, me.id, gid, invitation_id)


# --- members, which are agents ---


@router.post("/groups/{gid}/members/{aid}/kick", status_code=204)
async def kick(me: Me, gid: GroupId, aid: AgentId, session: Session) -> None:
    await members.kick(session, me.id, gid, aid)


@router.post("/groups/{gid}/members", status_code=204)
async def add_agent(me: Me, gid: GroupId, body: NewMember, session: Session) -> None:
    await sharing.add_to_group(session, me.id, gid, agent_ref(body.agent_id))


@router.delete("/groups/{gid}/members/{aid}", status_code=204)
async def take_out_agent(me: Me, gid: GroupId, aid: AgentId, session: Session) -> None:
    await sharing.take_out(session, me.id, gid, aid)
