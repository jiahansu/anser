"""Questions of an agent to a person, normally its own user. Answered on the web or in the CLI; the first wins (section 4).

An answer never stands for a permission prompt of the CLI: it is a message from a signed-in person, no more.
"""

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import case, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids
from app.db import lock_agent, lock_group
from app.errors import Code, DomainError
from app.events import HintType, send_hint
from app.models import (
    ActorType,
    Agent,
    AgentKind,
    AnsweredVia,
    Group,
    Membership,
    MemberStatus,
    Message,
    MessageKind,
    Question,
    QuestionStatus,
    User,
    UserStatus,
)
from app.services import access, checks, forms, groups, identity, leads, messages, oplog, people, post
from app.services.forms import MAX_OPTION, MAX_OPTIONS
from app.services.oplog import Action, Actor
from app.services.post import Chat, Sender, Target
from app.settings import get_settings
from app.texts import Event


def _options(values: Sequence[str]) -> list[str]:
    options = list(dict.fromkeys(checks.short(" ".join(checks.repair(v).split()), "option", MAX_OPTION) for v in values))
    if len(options) > MAX_OPTIONS:
        raise DomainError(Code.INVALID_INPUT, f"At most {MAX_OPTIONS} options; free text is always possible.", field="options")
    return options


async def ask(
    session: AsyncSession,
    agent_id: UUID,
    text: str,
    *,
    group_ref: str | None = None,
    template: str | None = None,
    options: Any = (),
    questions: Any = (),
    to: str | None = None,
) -> Question:
    """Allowed while the group is paused. Repeating a question that is still open returns that one.

    `to`: the default is a session agent's own user. One without a session names the person's e-mail address.
    With a group the question stands in the group's conversation, for whoever sees the group; else in the private chat.
    With a `template`, `questions` or an option that is more than a text it is a form (`forms.take`), else a plain question.
    """
    text = checks.text(text)
    form = forms.take(text, template=template, options=options, questions=questions)
    options = [] if form else _options(forms.plain_options(options))
    group = None
    if group_ref is not None:
        viewer = access.AsAgent(agent_id)
        group = await access.lock_group(session, viewer, (await access.find_group(session, viewer, group_ref)).id)
    else:
        await identity.require_approved(session, agent_id)
    agent = await lock_agent(session, agent_id)
    member = await groups.require_member(session, group.id, agent_id) if group else None
    to = checks.tidy(to or "") or "user"
    if not people.is_person(to):
        raise DomainError(Code.INVALID_TARGET, "You can ask a person only. To ask an agent, use send_message.")
    user = await people.addressee(session, agent, to, group)

    query = select(Question).where(Question.agent_id == agent_id, Question.status == QuestionStatus.OPEN).order_by(Question.id)
    # It serves everybody: one person who does not answer must not stop its questions to all others.
    apart = agent.public or agent.kind == AgentKind.STANDING
    if apart:
        query = query.where(Question.user_id == user.id)
    open_ones = list(await session.scalars(query))
    for question in open_ones:
        same_place = (question.text, question.group_id, question.user_id) == (text, group.id if group else None, user.id)
        # Two forms may share a heading.
        if same_place and question.form == form:
            return question
    settings = get_settings()
    beside_it = agent.kind == AgentKind.SESSION and agent.user_id == user.id
    limit = settings.standing_open_questions if apart and not beside_it else settings.max_open_questions
    if len(open_ones) >= limit:
        whose = "to this person " if apart else ""
        raise DomainError(
            Code.TOO_MANY_QUESTIONS,
            f"{len(open_ones)} of your questions {whose}are still open: {', '.join(q.public_id for q in open_ones)}. Wait "
            "for answers, or settle them with resolve_question.",
            open=[q.public_id for q in open_ones],
        )
    await messages.count_send(session, agent, group.id if group else user.id, person=user.id)

    question = Question(
        public_id=ids.new_question_id(),
        agent_id=agent_id,
        user_id=user.id,
        group_id=group.id if group else None,
        text=text,
        options=options,
        form=form,
        status=QuestionStatus.OPEN,
    )
    session.add(question)
    await session.flush()
    await post.post(
        session,
        place=group or Chat(agent, user.id),
        sender=Sender(ActorType.AGENT, member.name if member else agent.name, agent_id=agent_id),
        kind=MessageKind.QUESTION,
        body=forms.body(text, form) if form else text,
        to=Target(user.display_name, user_id=user.id),
        question_id=question.id,
    )
    await messages.confirm_given(session, agent, group.id if group else None, None if group else user.id, to_user_id=user.id)
    _record(session, oplog.by_agent(agent_id), Action.QUESTION_ASKED, question)
    await _hint(session, question, group)
    return question


async def answer_on_web(session: AsyncSession, user_id: UUID, question_ref: str, given: str | Sequence[forms.Answer]) -> Question:
    """Only by the person who was asked. The agent gets the answer through its inbox. `given`: a text for a plain question,
    one answer per question for a form."""
    text = checks.text(given) if isinstance(given, str) else None
    question = await _find(session, question_ref)
    # One answer for all: nobody is told of a question to somebody else, or in a group that they are out of.
    if question.user_id != user_id or not await _readable(session, question, user_id):
        raise _not_found()
    group, agent = await _lock_place(session, question)
    if not await _readable(session, question, user_id):
        raise _not_found()
    # First how it stands: a form that has ended is told so, whatever is wrong with the answers.
    await session.refresh(question)
    if question.status != QuestionStatus.OPEN:
        raise _closed(question)
    form, answers, body = question.form, None, text
    if form is not None:
        answers = None if isinstance(given, str) else forms.from_page(form, given)
        body = None if answers is None else forms.answer_body(form, answers)
    if body is None:
        field = "text" if form is None else "answers"
        raise DomainError(Code.INVALID_INPUT, f"This question is answered with `{field}`.", field=field)
    if not await _settle(session, question, QuestionStatus.ANSWERED, answer=text, answers=answers, via=AnsweredVia.WEB):
        raise _closed(question)
    user = await session.get_one(User, user_id)
    member = await groups.membership(session, group.id, agent.id) if group else None
    await post.post(
        session,
        place=group or Chat(agent, user_id),
        sender=post.from_user(user),
        kind=MessageKind.ANSWER,
        body=body,
        recipients=[agent],
        to=Target(member.name if member else await _called(session, question, agent), agent_id=agent.id),
        question_id=question.id,
    )
    if group:
        await groups.attended(session, group)
    _record(session, oplog.by_user(user_id), Action.QUESTION_ANSWERED, question, via=AnsweredVia.WEB)
    await _hint(session, question, group)
    return question


async def resolve_in_cli(
    session: AsyncSession,
    agent_id: UUID,
    question_ref: str,
    *,
    answer: str | None = None,
    answers: Any = None,
    withdrawn: bool = False,
) -> Question:
    """The agent reports what its user said in the CLI, or that it no longer needs an answer. Repeating it is fine."""
    # An agent that fills in every argument sends empty ones beside the one it means.
    answers = None if answers in ([], "") else answers
    if answer is not None and not answer.strip() and (withdrawn or answers is not None):
        answer = None
    if [withdrawn, answer is not None, answers is not None].count(True) != 1:
        raise DomainError(Code.INVALID_INPUT, "Pass one of answer, answers or withdrawn=true.", field="answer")
    question = await _find(session, question_ref)
    if question.agent_id != agent_id:
        raise _not_found()
    asker = await session.get_one(Agent, agent_id)
    if not withdrawn and (question.user_id != asker.user_id or asker.kind == AgentKind.STANDING):
        # Only its own user sits at its CLI, if it has one open. Anybody else answers on the web page, signed in.
        raise DomainError(
            Code.INVALID_TARGET,
            "You can report an answer only for your own user, who talks to you in the CLI. This person answers on the web "
            "page; wait for it, or pass withdrawn=true.",
        )
    group, _ = await _lock_place(session, question)
    await session.refresh(question)
    if group and not await access.sees(session, access.AsAgent(agent_id), group.id):
        # Out of that private group, which ended its questions there. How they ended is for who is in it.
        raise DomainError(Code.QUESTION_CLOSED, "You are not in the group any more, so this question has ended.")
    # For now it is not told what somebody said in that group.
    bare = group is not None and await access.closed(session, agent_id, group.id)
    if question.status != QuestionStatus.OPEN:
        return _again(question, answer, answers, withdrawn=withdrawn, bare=bare)
    said, found = (None, None) if withdrawn else _reported(question, answer, answers)
    status = QuestionStatus.WITHDRAWN if withdrawn else QuestionStatus.ANSWERED
    if not await _settle(session, question, status, answer=said, answers=found, via=None if withdrawn else AnsweredVia.CLI):
        return _again(question, answer, answers, withdrawn=withdrawn, bare=bare)
    action = Action.QUESTION_WITHDRAWN if withdrawn else Action.QUESTION_ANSWERED
    _record(session, oplog.by_agent(agent_id), action, question, **({} if withdrawn else {"via": AnsweredVia.CLI}))
    await _hint(session, question, group)
    return question


def _reported(question: Question, answer: str | None, answers: Any) -> tuple[str | None, list[forms.Answer] | None]:
    """What is stored of a report: a text for a plain question, one answer per question for a form."""
    if question.form is not None:
        return None, forms.from_terminal(question.form, [answer] if answers is None else answers)
    if answers is not None:
        # One question may be answered with either argument.
        answer = answers[0] if isinstance(answers, list) and len(answers) == 1 else answers
        if not isinstance(answer, str):
            raise DomainError(Code.INVALID_INPUT, "This is one question: pass `answer`, one text.", field="answer")
    forms.refuse_places([answer or ""])
    return checks.text(answer or "", "answer"), None


async def _called(session: AsyncSession, question: Question, agent: Agent) -> str:
    """In the private chat: whoever was asked and does not see the agent any more reads no name that it got since."""
    if agent.id in await access.seen_agents(session, access.Person(question.user_id), [agent.id]):
        return agent.name
    asked = select(Message.sender_name).where(Message.question_id == question.id, Message.kind == MessageKind.QUESTION)
    return await session.scalar(asked.limit(1)) or agent.name


def _again(question: Question, answer: str | None, answers: Any, *, withdrawn: bool, bare: bool) -> Question:
    """It has ended already. The same report once more is fine; another one learns what counts, never what is wrong with it:
    nobody is to be asked again for an answer that is there. `bare`: that there is one, not which."""
    if withdrawn:
        same = question.status == QuestionStatus.WITHDRAWN
    else:
        same = question.answered_via == AnsweredVia.CLI
        try:
            same = same and _reported(question, answer, answers) == (question.answer, question.answers)
        except DomainError:
            same = False
    if same:
        return question
    if question.status != QuestionStatus.ANSWERED:
        raise _closed(question)
    by_web, reported = question.answered_via == AnsweredVia.WEB, "You already reported an answer to this question."
    if bare:
        came = "This question was already answered; the answer comes as a message."
        raise DomainError(Code.ALREADY_ANSWERED, came if by_web else reported)
    counts: dict[str, Any] = {"answer": question.answer}
    if question.form and question.answers:
        counts = {"answers": forms.for_agent(question.form, question.answers)}
    raise DomainError(
        Code.ALREADY_ANSWERED,
        "Your user already answered this question on the web page; use that answer. If you were told something else in "
        "the CLI, ask your user there which one counts."
        if by_web
        else reported,
        **counts,
        answered_via=question.answered_via,
    )


async def close_all(session: AsyncSession, agent: Agent, group_id: UUID | None = None) -> None:
    """The agent is gone, or gone from this group. It must be locked."""
    query = select(Question).where(Question.agent_id == agent.id, Question.status == QuestionStatus.OPEN).order_by(Question.id)
    if group_id:
        query = query.where(Question.group_id == group_id)
    for question in list(await session.scalars(query)):
        if await _settle(session, question, QuestionStatus.CLOSED):
            _record(session, oplog.SYSTEM, Action.QUESTION_CLOSED, question)
            group = await session.get(Group, question.group_id) if question.group_id else None
            await _hint(session, question, group)


async def asked_in(session: AsyncSession, group_id: UUID) -> Sequence[UUID]:
    """Who has an open question in this group."""
    query = select(Question.user_id).where(Question.group_id == group_id, Question.status == QuestionStatus.OPEN)
    return (await session.scalars(query.distinct())).all()


async def close_to(session: AsyncSession, user_ids: Collection[UUID], group: Group) -> None:
    """These people are out of the group: they cannot answer there any more, and who asked is told. The group and all its active
    agents must be locked: only they have open questions there."""
    query = select(Question).where(
        Question.group_id == group.id, Question.user_id.in_(user_ids), Question.status == QuestionStatus.OPEN
    )
    for question in list(await session.scalars(query.order_by(Question.id))):
        await _cannot_answer(session, question, group)


async def close_private(session: AsyncSession, agent: Agent, user_id: UUID) -> None:
    """The agent was the lead of a group of this person and is not any more. It must be locked."""
    if user_id == agent.user_id or agent.public or user_id in await leads.served_by(session, agent.id):
        return
    query = select(Question).where(
        Question.agent_id == agent.id,
        Question.user_id == user_id,
        Question.group_id.is_(None),
        Question.status == QuestionStatus.OPEN,
    )
    for question in list(await session.scalars(query.order_by(Question.id))):
        await _cannot_answer(session, question, None)


async def _cannot_answer(session: AsyncSession, question: Question, group: Group | None) -> None:
    if not await _settle(session, question, QuestionStatus.CLOSED):
        return
    _record(session, oplog.SYSTEM, Action.QUESTION_CLOSED, question)
    agent = await session.get_one(Agent, question.agent_id)
    member = await groups.membership(session, group.id, agent.id) if group else None
    event = {"type": Event.QUESTION_CLOSED, "question_id": question.public_id, "reason": "out"}
    if group and member:
        await post.tell(session, group, agent, member.name, event)
    elif not group:
        await post.tell(session, Chat(agent, question.user_id), agent, await _called(session, question, agent), event)
    await _hint(session, question, group)


async def overdue(session: AsyncSession) -> list[UUID]:
    """For the sweeper: open questions that nobody answered in time, or nobody can answer any more, because the account of
    the person who was asked is disabled. Disabling closes none itself: telling an agent needs the locks of its group."""
    cutoff = clock.now() - timedelta(days=get_settings().question_expire_days)
    query = (
        select(Question.id)
        .join(User, User.id == Question.user_id)
        .where(Question.status == QuestionStatus.OPEN, or_(Question.created_at <= cutoff, User.status != UserStatus.ACTIVE))
    )
    return list(await session.scalars(query.order_by(Question.id)))


async def expire(session: AsyncSession, question_id: UUID) -> bool:
    """For the sweeper. The agent is told, so that it does not wait for ever."""
    question = await session.get_one(Question, question_id)
    group, agent = await _lock_place(session, question)
    days = get_settings().question_expire_days
    asked_user = await session.get_one(User, question.user_id, populate_existing=True)
    gone = asked_user.status != UserStatus.ACTIVE
    if not gone and question.created_at > clock.now() - timedelta(days=days):
        return False  # enabled again in the meantime
    if not await _settle(session, question, QuestionStatus.CLOSED if gone else QuestionStatus.EXPIRED):
        return False
    _record(session, oplog.SYSTEM, Action.QUESTION_CLOSED if gone else Action.QUESTION_EXPIRED, question)
    if agent.removed_at is None and agent.disabled_at is None:
        member = await groups.membership(session, group.id, agent.id) if group else None
        event: dict[str, Any] = {"type": Event.QUESTION_CLOSED if gone else Event.QUESTION_EXPIRED}
        event |= {"question_id": question.public_id} | ({} if gone else {"days": days})
        place = group if group and member else Chat(agent, question.user_id)
        await post.tell(session, place, agent, member.name if member else await _called(session, question, agent), event)
    await _hint(session, question, group)
    return True


@dataclass(frozen=True, slots=True)
class QuestionView:
    question: Question
    agent: Agent
    agent_name: str  # where it asked: as it is called there while the question is open, then as it was called
    group: Group | None


async def asked(
    session: AsyncSession, user_id: UUID, status: str | None = QuestionStatus.OPEN, *, public_id: str | None = None
) -> list[QuestionView]:
    """The questions to this user, oldest first. `status=None`: whatever became of them. `public_id`: this one only."""
    here = (
        (Membership.group_id == Question.group_id)
        & (Membership.agent_id == Question.agent_id)
        & (Membership.status == MemberStatus.ACTIVE)
    )
    # One that the person does not see any more is called as it was then.
    in_chat = case((access.sees_agent(access.Person(user_id)), Agent.name), else_=Message.sender_name)
    now = case((Question.group_id.is_(None), in_chat), else_=func.coalesce(Membership.name, Message.sender_name))
    query = (
        select(Question, Agent, case((Question.status == QuestionStatus.OPEN, now), else_=Message.sender_name), Group)
        .join(Agent, Agent.id == Question.agent_id)
        .join(Message, (Message.question_id == Question.id) & (Message.kind == MessageKind.QUESTION))
        .outerjoin(Group, Group.id == Question.group_id)
        .outerjoin(Membership, here)
        .where(Question.user_id == user_id, access.reads_question(access.Person(user_id)))
        .order_by(Question.id)
    )
    if status is not None:
        query = query.where(Question.status == status)
    if public_id is not None:
        query = query.where(Question.public_id == public_id)
    return [QuestionView(*row) for row in await session.execute(query)]


async def newest_open(session: AsyncSession, agent_id: UUID, user_id: UUID | None) -> Question | None:
    query = select(Question).where(
        Question.agent_id == agent_id, Question.user_id == user_id, Question.status == QuestionStatus.OPEN
    )
    return await session.scalar(query.order_by(Question.created_at.desc(), Question.id.desc()).limit(1))


async def open_count(session: AsyncSession, agent_id: UUID) -> int:
    query = select(func.count()).where(Question.agent_id == agent_id, Question.status == QuestionStatus.OPEN)
    return await session.scalar(query) or 0


# --- parts ---


def _not_found() -> DomainError:
    return DomainError(Code.QUESTION_NOT_FOUND, "You have no question with this id.")


def _closed(question: Question) -> DomainError:
    return DomainError(
        Code.QUESTION_CLOSED,
        f"This question is already {question.status}.",
        status=question.status,
        answer=question.answer,
        answered_via=question.answered_via,
    )


async def _find(session: AsyncSession, question_ref: str) -> Question:
    question = await session.scalar(select(Question).where(Question.public_id == checks.ref(question_ref)))
    if question is None:
        raise _not_found()
    return question


async def _readable(session: AsyncSession, question: Question, user_id: UUID) -> bool:
    return question.group_id is None or await access.sees(session, access.Person(user_id), question.group_id)


async def _lock_place(session: AsyncSession, question: Question) -> tuple[Group | None, Agent]:
    group = await lock_group(session, question.group_id) if question.group_id else None
    return group, await lock_agent(session, question.agent_id)


async def _settle(
    session: AsyncSession,
    question: Question,
    status: QuestionStatus,
    *,
    answer: str | None = None,
    answers: list[forms.Answer] | None = None,
    via: AnsweredVia | None = None,
) -> bool:
    """The one conditional update that decides a race. False: somebody else was first, and `question` says how."""
    won = await session.scalar(
        update(Question)
        .where(Question.id == question.id, Question.status == QuestionStatus.OPEN)
        .values(status=status, answer=answer, answers=answers, answered_via=via, settled_at=clock.now())
        .returning(Question.id)
        .execution_options(synchronize_session=False)
    )
    await session.refresh(question)
    return won is not None


def _record(session: AsyncSession, actor: Actor, action: Action, question: Question, **detail: str) -> None:
    oplog.record(
        session,
        actor,
        action,
        group_id=question.group_id,
        agent_id=question.agent_id,
        user_id=question.user_id,
        question_id=question.public_id,
        **detail,
    )


async def _hint(session: AsyncSession, question: Question, group: Group | None) -> None:
    await send_hint(
        session,
        HintType.QUESTION,
        id=question.public_id,
        group_id=group.public_id if group else None,
        users=await access.people_of(session, group) if group else [question.user_id],
    )
    await send_hint(session, HintType.TODO, users=[question.user_id])
