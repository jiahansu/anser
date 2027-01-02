"""What the user sees first and has to act on: chats, to-do, requests to join, questions."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Request
from pydantic import Field

from app import ids
from app.api import shapes
from app.api.http import Body, Me, Route, Session, client_ip
from app.api.shapes import ChatsOut, DirectChat, InviteOut, JoinOut, LineOut, Listing, QuestionOut, TodoOut
from app.errors import Code, DomainError
from app.models import QuestionStatus
from app.services import directory, forms, invite_runs, invites, joins, questions, todo
from app.services.access import Person

router = APIRouter(route_class=Route)


class FormAnswer(Body):
    picked: list[str]
    own_words: str | None


class Answer(Body):
    """A text for a plain question, one answer per question for a form."""

    text: str | None = None
    answers: list[FormAnswer] | None = None


class Change(Body):
    """How one new agent is opened: as chosen on the card. Left out: as set on that computer."""

    invite_id: UUID
    by_agent: bool = False  # by the agent that asked, and not by the launcher
    cli: Literal["claude-code", "codex", "antigravity"] | None = None  # left out: as the card said
    model: str | None = Field(None, max_length=60)
    effort: str | None = Field(None, max_length=60)
    remote_control: bool | None = None


class Agreed(Body):
    changes: list[Change] = Field([], max_length=invites.MAX_AGENTS)


class Tapped(Body):
    # One of the card's three. Something that cannot be a code is a broken request, not a wrong choice.
    code: str = Field(min_length=1, max_length=20)


@router.get("/chats")
async def chats(request: Request, me: Me, session: Session) -> ChatsOut:
    activity = await shapes.activity(session, me)
    # A chat with an agent nobody approved holds only the hub's word that its request ended: not a conversation.
    partners = await directory.chat_partners(session, Person(me.id), activity.chats)
    return ChatsOut(
        todo_count=(await todo.collect(session, me, client_ip(request))).count,
        groups=activity.groups(await directory.list_groups(session, Person(me.id))),
        directs=[
            DirectChat(
                agent=shapes.agent(partners[id]),
                hidden=partners[id].hidden,
                last_message=activity.last[id],
                unread=activity.unread.get(id, 0),
            )
            for id in activity.chats
            if id in partners
        ],
        people=await shapes.person_chats(session, activity),
    )


@router.get("/todo")
async def todo_list(request: Request, me: Me, session: Session) -> TodoOut:
    found = await todo.collect(session, me, client_ip(request))
    activity = await shapes.activity(session, me)
    return TodoOut(
        joins=[shapes.join(view) for view in found.joins],
        invites=[shapes.invite(view) for view in found.invites],
        questions=await shapes.questions(session, found.questions, me),
        offline_agents=[shapes.own_agent(view) for view in found.offline_agents],
        others_offline_count=await shapes.others_offline(session, me.id, found),
        lead_offline_groups=activity.groups(found.lead_offline_groups),
        leaderless_groups=activity.groups(found.leaderless_groups),
        paused_groups=activity.groups(found.paused_groups),
        users=await shapes.users(session, found.users) if me.is_admin else None,
        warnings=[shapes.warning(warning) for warning in found.warnings] if me.is_admin else None,
        launchers=[shapes.pairing(view) for view in found.launchers],
        cut_off=[shapes.cut_off(card) for card in found.cut_off],
    )


@router.get("/joins")
async def pending_joins(request: Request, me: Me, session: Session, status: Literal["pending"] = "pending") -> Listing[JoinOut]:
    found = await joins.pending_for(session, me.id, client_ip(request))
    return Listing(items=[shapes.join(view) for view in found])


@router.post("/joins/{join_id}/approve", status_code=204)
async def approve_join(me: Me, join_id: UUID, body: Tapped, session: Session) -> None:
    """The agent's own code approves. Another one rejects the request: 409 `WRONG_CODE`."""
    await joins.approve(session, me.id, join_id, body.code)


@router.post("/joins/{join_id}/reject", status_code=204)
async def reject_join(me: Me, join_id: UUID, session: Session) -> None:
    await joins.reject(session, me.id, join_id)


@router.get("/invites/{invite_id}")
async def one_invite(me: Me, invite_id: UUID, session: Session) -> InviteOut:
    """An agent's request to the caller to bring in new ones, in whatever state: how one ended that the page still shows."""
    return shapes.invite(await invites.one(session, me.id, invite_id))


@router.get("/invites/{invite_id}/lines/{line_id}")
async def invite_line(me: Me, invite_id: UUID, line_id: UUID, session: Session) -> LineOut:
    """What the caller, who agreed, pastes into a session that runs. Here alone: no list and no event has it."""
    return LineOut(line=await invites.line(session, me.id, invite_id, line_id))


@router.post("/invites/{invite_id}/approve", status_code=204)
async def approve_invite(me: Me, invite_id: UUID, session: Session, body: Agreed | None = None) -> None:
    changes = body.changes if body else []
    await invites.approve(session, me.id, invite_id, [invite_runs.Change(**one.model_dump()) for one in changes])


@router.post("/invites/{invite_id}/reject", status_code=204)
async def reject_invite(me: Me, invite_id: UUID, session: Session) -> None:
    await invites.reject(session, me.id, invite_id)


@router.post("/invites/{invite_id}/withdraw", status_code=204)
async def withdraw_invite(me: Me, invite_id: UUID, session: Session) -> None:
    """After the approval, while some have not come."""
    await invites.withdraw(session, me.id, invite_id)


@router.get("/questions")
async def asked(me: Me, session: Session, status: QuestionStatus = QuestionStatus.OPEN) -> Listing[QuestionOut]:
    """Asked of the caller, oldest first."""
    return Listing(items=await shapes.questions(session, await questions.asked(session, me.id, status), me))


@router.get("/questions/{qid}")
async def one_question(me: Me, qid: str, session: Session) -> QuestionOut:
    """Asked of the caller, in whatever state: how one ended that the page still shows as open."""
    found = await questions.asked(session, me.id, None, public_id=qid) if ids.QUESTION_ID.fullmatch(qid) else []
    if not found:
        raise DomainError(Code.QUESTION_NOT_FOUND, "You have no question with this id.")
    return (await shapes.questions(session, found, me))[0]


@router.post("/questions/{qid}/answer", status_code=204)
async def answer(me: Me, qid: str, body: Answer, session: Session) -> None:
    if not ids.QUESTION_ID.fullmatch(qid):
        raise DomainError(Code.QUESTION_NOT_FOUND, "You have no question with this id.")
    given: str | list[forms.Answer]
    if body.answers is None and body.text is not None:
        given = body.text
    elif body.answers is not None and body.text is None:
        given = [forms.Answer(picked=one.picked, own_words=one.own_words) for one in body.answers]
    else:
        raise DomainError(Code.INVALID_INPUT, "Send either `text` or `answers`.", field="text")
    await questions.answer_on_web(session, me.id, qid, given)
