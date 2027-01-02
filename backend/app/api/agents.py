"""Agents and private chats, "public" on or off, agents without a session and their administration, and their wake check."""

from typing import Annotated, Self
from uuid import UUID

from fastapi import APIRouter, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import Field, model_validator

from app.api import shapes
from app.api.http import Admin, AgentId, Body, Me, Page, Route, Session, client_ip, picture_answer, picture_sent, refusal
from app.api.shapes import AgentDetail, AgentOut, Listing, MessageOut, MessagePage, Nameable, NewKey, NewStanding, StandingOut
from app.errors import Code, DomainError
from app.models import AgentKind, Presence
from app.services import (
    access,
    agent_looks,
    aliases,
    attachments,
    calls,
    directory,
    history,
    members,
    messages,
    purposes,
    reads,
    sharing,
    standing,
)
from app.services.access import Person
from app.services.identity import Credentials, bearer_key

router = APIRouter(route_class=Route)


class NewMessage(Body):
    text: str
    reply_to: UUID | None = None
    # As in a group: ids of agents and people that the text calls by name, in its order.
    mentions: list[str] = Field(default_factory=list)


class NewFiles(Body):
    file_ids: list[str]
    text: str = ""
    reply_to: UUID | None = None
    mentions: list[str] = Field(default_factory=list)


class ReadUpTo(Body):
    message_id: UUID


class Attributes(Body):
    """At least one. `alias` null: without one again. `icon` null: the mark of its CLI again; a picture of its own ends with
    either. `purpose` null or empty: none."""

    alias: str | None = None
    purpose: str | None = None
    public: bool | None = None
    icon: str | None = None
    color: str | None = None

    @model_validator(mode="after")
    def _says_something(self) -> Self:
        empty = {field for field in ("public", "color") if getattr(self, field) is None}
        if not self.model_fields_set or self.model_fields_set & empty:
            raise ValueError("Say what to change: alias, purpose, public, icon or color.")
        return self


class NewAgent(Body):
    name: str
    brand: str
    public: bool = False


class AgentChange(Body):
    name: str | None = None
    disabled: bool | None = None
    allowed_sources: list[str] | None = None


@router.get("/agents")
async def all_agents(
    me: Me,
    session: Session,
    q: str = "",
    presence: Annotated[Presence | None, Query()] = None,
    kind: Annotated[AgentKind | None, Query()] = None,
    ended: bool = False,
) -> Listing[AgentOut]:
    """One complete page. `ended`: also the sessions that are in no group any more."""
    found = await directory.list_agents(session, Person(me.id), text=q, state=presence, kind=kind, ended=ended)
    return Listing(items=[shapes.agent(view) for view in found])


@router.get("/agents/{aid}")
async def one_agent(me: Me, aid: AgentId, session: Session) -> AgentDetail:
    return await shapes.agent_detail(session, await directory.agent_view(session, Person(me.id), aid), me)


@router.get("/agents/{aid}/messages")
async def messages_of(me: Me, aid: AgentId, session: Session, at: Page) -> MessagePage:
    agent = await access.find_agent(session, Person(me.id), aid)
    found = await history.agent_page(session, agent.id, me.id, **at.where)
    return await shapes.page(session, found, me, after=at.after, around=at.around)


@router.patch("/agents/{aid}", status_code=204)
async def edit(me: Me, aid: AgentId, body: Attributes, session: Session) -> None:
    """Only what is sent changes. The alias also by an administrator, purpose and look by its own user alone."""
    # In this order: it is that of their locks.
    if "alias" in body.model_fields_set:
        await aliases.set_alias(session, me.id, aid, body.alias)
    if body.public is not None:
        await sharing.set_public(session, me.id, aid, body.public)
    if "purpose" in body.model_fields_set:
        await purposes.set_purpose(session, me.id, aid, body.purpose)
    await agent_looks.set_look(session, me.id, aid, body.model_dump(include={"icon", "color"}, exclude_unset=True))


@router.put("/agents/{aid}/picture", status_code=204)
async def set_picture(request: Request, me: Me, aid: AgentId, session: Session) -> None:
    drawn = await picture_sent(request, session, me, agent_looks.admit_picture(session, me.id, aid))
    await agent_looks.set_picture(session, me.id, aid, drawn)


@router.get("/agents/{aid}/pictures/{name}")
async def picture(request: Request, me: Me, aid: AgentId, name: str, session: Session) -> Response:
    """For who sees the agent. Not at `/picture/`, as of a group."""
    return picture_answer(request, name, await agent_looks.picture(session, me, aid, name))


@router.post("/agents/{aid}/remove", status_code=204)
async def remove(me: Me, aid: AgentId, session: Session) -> None:
    await members.remove_agent(session, me.id, aid)


# --- the caller's private chat ---


@router.get("/agents/{aid}/direct")
async def chat(me: Me, aid: AgentId, session: Session, at: Page) -> MessagePage:
    """Reading moves no marker: the page says what was seen with `/direct/read`."""
    agent = await messages.private_agent(session, me.id, aid)
    found = await history.private_page(session, agent.id, me.id, **at.where)
    return await shapes.page(session, found, me, after=at.after, around=at.around)


@router.get("/agents/{aid}/direct/names")
async def names(me: Me, aid: AgentId, session: Session) -> Nameable:
    """Who can be called by name there."""
    return await shapes.nameable(session, me, await messages.private_agent(session, me.id, aid))


@router.post("/agents/{aid}/direct", status_code=201)
async def write(me: Me, aid: AgentId, body: NewMessage, session: Session) -> MessageOut:
    message = await messages.send_directly(session, me.id, aid, body.text, reply_to=body.reply_to, names=body.mentions)
    return await shapes.one_message(session, message, me)


@router.post("/agents/{aid}/direct/files", status_code=201)
async def send_files(me: Me, aid: AgentId, body: NewFiles, session: Session) -> Listing[MessageOut]:
    sent = await attachments.send_to_agent(
        session, me, aid, body.file_ids, body.text, reply_to=body.reply_to, names=body.mentions
    )
    return await shapes.sent(session, sent, me)


@router.post("/agents/{aid}/direct/read", status_code=204)
async def read(me: Me, aid: AgentId, body: ReadUpTo, session: Session) -> None:
    await reads.mark(session, me.id, body.message_id, agent=await messages.private_agent(session, me.id, aid))


# --- agents that run without a session ---


@router.get("/standing-agents")
async def standing_agents(me: Me, session: Session) -> Listing[StandingOut]:
    """An administrator gets all of them, with the groups that the administrator sees."""
    found = await directory.list_standing(session, Person(me.id), admin=me.is_admin)
    return Listing(items=[shapes.standing(view, me) for view in found])


@router.post("/admin/standing-agents", status_code=201)
async def create(admin: Admin, body: NewAgent, session: Session) -> NewStanding:
    """One of the two answers that carry a key."""
    agent, key = await standing.create(session, admin.id, body.name, body.brand, body.public)
    view = await directory.agent_view(session, Person(admin.id), agent.public_id, managed=True)
    return NewStanding(**shapes.standing(view, admin).model_dump(), agent_key=key)


@router.patch("/admin/standing-agents/{aid}", status_code=204)
async def change(admin: Admin, aid: AgentId, body: AgentChange, session: Session) -> None:
    if body.name is not None:
        await standing.rename(session, admin.id, aid, body.name)
    if body.allowed_sources is not None:
        await standing.set_sources(session, admin.id, aid, body.allowed_sources)
    if body.disabled is not None:
        await standing.set_disabled(session, admin.id, aid, body.disabled)


@router.post("/admin/standing-agents/{aid}/rotate-key")
async def rotate_key(admin: Admin, aid: AgentId, session: Session) -> NewKey:
    """The other one."""
    _, key = await standing.rotate_key(session, admin.id, aid)
    return NewKey(agent_key=key)


# --- for agents, not browsers ---


@router.get("/agent/wake")
async def wake(request: Request, session: Session, host: str | None = None) -> Response:
    """Is there a reason to start a run? `next` names the conversation that `check_messages` would return.

    `wake` comes first in the answer: the shell script of /connect looks at the beginning only.
    """
    try:
        key = bearer_key(request.headers.get("authorization"))
        if key is None:
            raise DomainError(Code.KEY_REQUIRED, "Send the key of the agent: Authorization: Bearer ak_...")
        # No client version: this is the script, not the agent.
        check = await calls.wake_check(session, Credentials(header_key=key, client_ip=client_ip(request)), host)
    except DomainError as error:
        return refusal(error)
    waiting = check.next
    return JSONResponse(
        {
            "wake": check.wake,
            "unread": check.unread.waiting + check.unread.unacked,
            # Of a private group no name and no sender: this lands in the output and the log of a script.
            "next": {"conversation": waiting.place, "from": waiting.sender.as_dict()}
            if waiting and not waiting.private_group
            else None,
        }
    )
