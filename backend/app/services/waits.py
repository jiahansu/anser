"""The database side of waiting for mail: which wait is current, and the MCP tasks (section 4). The loop: app/waiting.py."""

from collections.abc import Collection
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import ColumnElement, and_, delete, exists, func, or_, select, union, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids
from app.db import lock_agent
from app.errors import Code, DomainError
from app.events import wake_agents
from app.models import (
    QUIET,
    Agent,
    AgentKind,
    Delivery,
    DeliveryState,
    Launcher,
    LauncherAgent,
    LaunchRun,
    Message,
    MessageKind,
    RunKind,
    RunState,
    TaskStatus,
    User,
    WaitTask,
)
from app.services import checks, identity, inbox, presence, whereabouts
from app.services.identity import Caller
from app.services.inbox import Batch
from app.settings import get_settings

# Longest hold by client (seconds); each is below what that client allows for a tool call.
_HOLD = {"codex": 240, "hermes": 240, "antigravity": 150}
_HOLD_OTHER = 45
# With an open question, so that an answer typed in the CLI is not stuck behind the wait.
_HOLD_WITH_QUESTION = 45
# Nobody approved the caller yet: one join must not buy long held calls.
HOLD_UNAPPROVED = 45
_URL_HOLD = (20, 840)
# A task counts as alive while its client polled within this many intervals.
LIVE_POLLS = 3
_LEFT_NOTED_EVERY = timedelta(minutes=10)
REPLACED = "replaced"
# Of a task that is asked for by another conversation than the agent's: its user went on there with something else (`/clear`), or
# a launcher opened the agent anew beside it. Any end would begin a turn there, so its client hears "working" as long as it asks.
# It stands as cancelled: no wait, and not in the way of the next one.
LEFT = "left"


def hold_seconds(brand: str, *, url_wait: int | None, open_questions: int, approved: bool = True) -> int:
    """How long `wait_for_messages` may hold the call when it does not run as a task. `url_wait`: `?wait=` of the MCP URL,
    for a client that runs the call in the background."""
    if not approved:
        return HOLD_UNAPPROVED
    if url_wait is not None:
        return min(max(url_wait, _URL_HOLD[0]), _URL_HOLD[1])
    limit = _HOLD.get(brand, _HOLD_OTHER)
    return min(limit, _HOLD_WITH_QUESTION) if open_questions else limit


def _live_for() -> timedelta:
    return timedelta(milliseconds=get_settings().task_poll_ms * LIVE_POLLS)


def is_its_own() -> ColumnElement[bool]:
    """Of a task: nobody knows that what asks for it is another conversation."""
    return WaitTask.reason.is_distinct_from(LEFT)


def _opened_anew() -> ColumnElement[bool]:
    """Of a task: a launcher was told to open its agent after it began, and did, or is about to."""
    run = exists().where(
        LaunchRun.agent_id == WaitTask.agent_id,
        LaunchRun.kind == RunKind.RESUME,
        LaunchRun.sent_at >= WaitTask.created_at,
        or_(LaunchRun.opened_at.is_not(None), LaunchRun.state.in_((RunState.SENT, RunState.UNSURE))),
    )
    return run.correlate_except(LaunchRun)


async def live_task(session: AsyncSession, agent: Agent) -> WaitTask | None:
    """The agent's open task, if its client still polls it. The agent must be locked."""
    task = await session.scalar(
        select(WaitTask)
        .where(WaitTask.agent_id == agent.id, WaitTask.key_epoch == agent.key_epoch, WaitTask.status == TaskStatus.WORKING)
        .where(~_opened_anew())
        .execution_options(populate_existing=True)
    )
    now = clock.now()
    alive = task is not None and task.expires_at > now and (task.polled_at or task.created_at) > now - _live_for()
    return task if alive else None


async def running(session: AsyncSession, agent_id: UUID) -> bool:
    """Some wait of this agent goes on now: a task that its client polls, or a held call."""
    agent = await lock_agent(session, agent_id)
    if await live_task(session, agent):
        return True
    now = clock.now()
    if agent.listen_until is None or agent.listen_until <= now:
        return False
    # The last poll of a task that brought something counts as listening for a few seconds more.
    ended = exists().where(
        WaitTask.agent_id == agent_id,
        WaitTask.status == TaskStatus.COMPLETED,
        WaitTask.reason != REPLACED,
        WaitTask.updated_at > now - _live_for() * 2,
    )
    return not await session.scalar(select(ended))


async def start(session: AsyncSession, agent_id: UUID) -> int | None:
    """Makes the caller the agent's only wait and returns its ticket for `look` and `collect`.

    None: a task of this agent is being polled right now, so the caller is a second wait and gets nothing.
    An older held call, or a task that nobody polls, ends as replaced; one from before the agent was opened anew is left.
    """
    agent = await lock_agent(session, agent_id)
    if await live_task(session, agent):
        return None
    agent.wait_seq += 1
    await session.flush()
    await _leave_tasks(session, agent, _opened_anew())
    await session.execute(
        update(WaitTask)
        .where(WaitTask.agent_id == agent_id, WaitTask.key_epoch == agent.key_epoch, WaitTask.status == TaskStatus.WORKING)
        .values(status=TaskStatus.COMPLETED, reason=REPLACED, updated_at=clock.now())
        .execution_options(synchronize_session=False)
    )
    await wake_agents(session, [agent_id])
    return agent.wait_seq


async def leave(session: AsyncSession, agent: Agent) -> None:
    """Its user went on with another conversation where it waited, as its launcher saw. What is for it stays until it is opened
    again. A held call ends: it would anyway, within minutes. The agent must be locked."""
    await _leave_tasks(session, agent)
    await presence.stop_listening(session, agent)
    await end_held(session, agent)


def _may_come_back() -> ColumnElement[bool]:
    return and_(WaitTask.reason == LEFT, ~_opened_anew())


async def with_left(session: AsyncSession, agent_ids: Collection[UUID]) -> set[UUID]:
    """Who of them has a task that `come_back` would take up."""
    if not agent_ids:
        return set()
    return set(await session.scalars(select(WaitTask.agent_id).where(WaitTask.agent_id.in_(agent_ids), _may_come_back())))


async def come_back(session: AsyncSession, agent: Agent) -> None:
    """Its conversation is open again in the very process where its user had left it, as its launcher saw: agent and client
    take the newest task from before for its wait. Not where it waits already. The agent must be locked."""
    if agent.listen_until is not None and agent.listen_until > clock.now():
        return
    task = await session.scalar(
        select(WaitTask)
        .where(WaitTask.agent_id == agent.id, WaitTask.key_epoch == agent.key_epoch, _may_come_back())
        .order_by(WaitTask.created_at.desc())
        .limit(1)
        .execution_options(populate_existing=True)
    )
    if task is None or await start(session, agent.id) is None:
        return
    task.status, task.reason, task.updated_at = TaskStatus.WORKING, None, clock.now()
    await session.flush()


async def _leave_tasks(session: AsyncSession, agent: Agent, *which: ColumnElement[bool]) -> None:
    await session.execute(
        update(WaitTask)
        .where(WaitTask.agent_id == agent.id, WaitTask.key_epoch == agent.key_epoch, WaitTask.status == TaskStatus.WORKING)
        .where(*which)
        .values(status=TaskStatus.CANCELLED, reason=LEFT, updated_at=clock.now())
        .execution_options(synchronize_session=False)
    )


async def drop_tasks(session: AsyncSession, agent: Agent) -> None:
    """The agent got a new key: tasks of older keys are gone, and whoever polls one learns nothing.

    The agent must be locked. Also ends a call that is held with the old key.
    """
    older = (WaitTask.agent_id == agent.id, WaitTask.key_epoch != agent.key_epoch)
    await session.execute(delete(WaitTask).where(*older, is_its_own()))
    await end_held(session, agent)


async def end_held(session: AsyncSession, agent: Agent) -> None:
    """Its key is dead: a held call ends. After a removal the tasks stay, so that `poll_task` tells of it: of one that is gone
    Claude Code says nothing for 5 minutes. The agent must be locked."""
    agent.wait_seq += 1
    agent.listen_until = None
    await session.flush()
    await _no_wait(session, agent)
    await wake_agents(session, [agent.id])


async def _no_wait(session: AsyncSession, agent: Agent) -> None:
    """The count went up and nobody waited: who counts from some number on (section 17, "Back") goes along."""
    counting = [select(one.launcher_id).where(one.agent_id == agent.id) for one in (LauncherAgent, LaunchRun)]
    launchers = select(Launcher.id).where(Launcher.id.in_(union(*counting)))
    await session.execute(launchers.order_by(Launcher.id).with_for_update(key_share=True))
    for one in (LauncherAgent, LaunchRun):
        await session.execute(update(one).where(one.agent_id == agent.id).values(wait_seq=one.wait_seq + 1))


@dataclass(frozen=True, slots=True)
class Look:
    current: bool
    # Shown before this wait began and not confirmed: nothing to wait for. Not what was shown twice already, and not
    # what another call of the agent was given meanwhile: that comes along with something new, or in the next wait.
    again: bool
    oldest_new: datetime | None
    quiet: bool = False  # something of `QUIET` waits: it goes out with the result that ends this wait anyway

    @property
    def mail(self) -> bool:
        return self.again or self.oldest_new is not None


async def look(
    session: AsyncSession, agent_id: UUID, since: datetime, ticket: int | None = None, *, listen_seconds: float | None = None
) -> Look:
    """`since`: when the wait began. Also keeps the agent listening and notices that it or its user is no longer welcome."""
    agent, owner = (
        await session.execute(select(Agent, User).outerjoin(User, User.id == Agent.user_id).where(Agent.id == agent_id))
    ).one()
    identity.ensure_usable(agent, owner)
    shown = (Delivery.state == DeliveryState.OFFERED) & (Delivery.offers < inbox.LOUD_OFFERS) & (Delivery.offered_at <= since)
    pending, quiet = Delivery.state == DeliveryState.PENDING, Message.kind.in_(QUIET)
    query = (
        select(
            func.min(Delivery.created_at).filter(pending, ~quiet),
            func.count().filter(shown, ~quiet),
            func.count().filter(pending, quiet),
        )
        .join(Message, Message.id == Delivery.message_id)
        .where(Delivery.agent_id == agent_id, Delivery.state != DeliveryState.ACKED)
    )
    # The hub's notices reach a standing agent, but are no reason to act; to any other the quiet ones are none.
    acts = Message.kind != MessageKind.SYSTEM if agent.kind == AgentKind.STANDING else ~inbox.quiet()
    query = query.where(acts)
    oldest_new, shown_before, silent = (await session.execute(query)).one()
    current = ticket is None or agent.wait_seq == ticket
    if current:
        await presence.touch(session, agent, listen_seconds=listen_seconds)
    return Look(current, bool(shown_before), oldest_new, bool(silent))


async def collect(session: AsyncSession, agent_id: UUID, ticket: int) -> Batch | None:
    """None: a newer wait took over in the meantime and will deliver."""
    agent = await lock_agent(session, agent_id)
    if agent.wait_seq != ticket:
        return None
    batch = await inbox.take(session, agent_id)
    if batch.items:
        agent.idle_since = None
    return batch


async def finish(session: AsyncSession, agent_id: UUID, ticket: int, *, empty_since: datetime | None = None) -> bool:
    """A held wait ended. `empty_since`: it began then and brought nothing, for a client that cannot be woken.

    True: such waits have been empty for so long that the agent should stop waiting.
    """
    agent = await lock_agent(session, agent_id)
    if agent.wait_seq != ticket:
        return False
    await presence.stop_listening(session, agent)
    if empty_since is None:
        return False
    if agent.idle_since is None:
        agent.idle_since = empty_since
    return clock.now() - agent.idle_since >= timedelta(minutes=get_settings().idle_listen_minutes)


def _not_recognised(agent: Agent) -> DomainError:
    if agent.removed_at:
        return DomainError(
            Code.INVALID_KEY,
            "Your user did not approve your request to join (rejected, or no decision in time). You are in no group and this key "
            "is dead. Do not ask again unless your user tells you to: then call join_group without agent_key, with their "
            "connect code.",
        )
    return DomainError(
        Code.INVALID_KEY,
        "Your user did not approve the request to recognise you again (rejected, or no decision in time). Nothing changed. "
        "Do not ask again unless your user tells you to: then call whoami with their connect code; or join_group without "
        "agent_key for a new agent.",
    )


async def recognition(session: AsyncSession, caller: Caller) -> Caller | None:
    """For a wait held with a key that waits for approval (`identity.key_waits_for`). None: still pending. The full caller:
    approved. Raises when the request was rejected or ran out."""
    agent, owner = (
        await session.execute(select(Agent, User).join(User, User.id == Agent.user_id).where(Agent.id == caller.agent_id))
    ).one()
    identity.ensure_usable(agent, owner, epoch=caller.key_epoch)
    if agent.key_epoch == caller.key_epoch:
        return identity.caller_of(agent)
    request = await identity.key_waits_for(session, agent)
    if request is not None and identity.epoch_of(agent, request) == caller.key_epoch:
        return None
    # The approval may have been committed after the agent was read.
    await session.refresh(agent)
    if agent.key_epoch == caller.key_epoch:
        return identity.caller_of(agent)
    raise _not_recognised(agent)


# --- tasks ---


@dataclass(frozen=True, slots=True)
class TaskView:
    """`batch` is set once the task completed with messages that are not confirmed yet.

    `caller.agent_key` is set only where the result may restate it.
    """

    task_id: str
    caller: Caller
    status: TaskStatus
    reason: str | None  # messages, replaced, expired, cancelled, left
    created_at: datetime
    updated_at: datetime
    expires_at: datetime
    batch: Batch | None
    emptied: bool = False  # delivered and confirmed, or finished long ago: nothing is repeated


@dataclass(frozen=True, slots=True)
class AlreadyWaiting:
    """The agent has a task that its client polls: a second wait creates nothing."""

    since: datetime


def _hash(task_id: str) -> bytes:
    return ids.sha256(checks.repair(task_id))


async def open_task(session: AsyncSession, caller: Caller) -> TaskView | AlreadyWaiting:
    now = clock.now()
    agent = await lock_agent(session, caller.agent_id)
    if caller.limited:
        # Waits for the user's decision only, and stays apart from the agent's own wait.
        await session.execute(delete(WaitTask).where(WaitTask.agent_id == agent.id, WaitTask.key_epoch == caller.key_epoch))
    elif alive := await live_task(session, agent):
        return AlreadyWaiting(alive.created_at)
    else:
        await start(session, agent.id)
    task_id = ids.new_token()
    task = WaitTask(
        task_hash=_hash(task_id),
        agent_id=agent.id,
        key_epoch=caller.key_epoch,
        status=TaskStatus.WORKING,
        created_at=now,
        updated_at=now,
        polled_at=now,
        expires_at=now + timedelta(days=get_settings().task_ttl_days),
    )
    session.add(task)
    await session.flush()
    if not caller.limited:
        await presence.touch(session, agent, listen_seconds=_live_for().total_seconds())
    return _view(task_id, task, caller, None)


def _unknown_task() -> DomainError:
    return DomainError(Code.UNKNOWN_TASK, "There is no such task (any more). Call wait_for_messages again.")


async def _find_task(session: AsyncSession, task_id: str) -> tuple[WaitTask, Agent, User | None, bool]:
    """The id proves nothing once the key it was opened with is dead. Last: whether its agent was opened anew since."""
    found = (
        await session.execute(
            select(WaitTask, Agent, User, _opened_anew())
            .join(Agent, Agent.id == WaitTask.agent_id)
            .outerjoin(User, User.id == Agent.user_id)
            .where(WaitTask.task_hash == _hash(task_id))
            .execution_options(populate_existing=True)
        )
    ).first()
    if found is None:
        raise _unknown_task()
    return found[0], found[1], found[2], found[3]


def _ensure_usable(task: WaitTask, agent: Agent, owner: User | None) -> None:
    """The result of a task may land in another conversation of that terminal: a removal says whose it was."""
    try:
        identity.ensure_usable(agent, owner, epoch=task.key_epoch)
    except DomainError as error:
        if error.code != Code.AGENT_REMOVED:
            raise
        raise DomainError(
            Code.AGENT_REMOVED,
            "Your user or an administrator removed the agent with this agent_id; the key of this wait is dead. Your own is "
            "another one, or you have asked to join again since? Ignore this result. Else stop; join again only if your user "
            "asks.",
            agent_id=agent.public_id,
        ) from None


async def poll_task(session: AsyncSession, task_id: str, source: str | None = None) -> TaskView:
    """The task id is the credential. Completes the task when there is mail; later polls return the same result, until
    the agent confirmed it or an hour has passed. `source`: where the poll came from."""
    task, agent, owner, anew = await _find_task(session, task_id)
    now = clock.now()
    if task.reason == LEFT:
        if task.polled_at is None or task.polled_at <= now - _LEFT_NOTED_EVERY:
            task.polled_at = now
            await session.flush()
        return _view(task_id, task, identity.caller_of(agent), None)
    _ensure_usable(task, agent, owner)
    if task.key_epoch != agent.key_epoch:
        request = await identity.key_waits_for(session, agent)
        awaited = request is not None and identity.epoch_of(agent, request) == task.key_epoch
        if request is not None and awaited and task.status != TaskStatus.COMPLETED:
            return _view(task_id, task, identity.limited_caller(agent, request), None)
        # The approval may have been committed after the agent was read.
        await session.refresh(agent)
        if task.key_epoch > agent.key_epoch and task.status == TaskStatus.WORKING:
            raise _not_recognised(agent)
        if task.key_epoch != agent.key_epoch:
            raise _unknown_task()
    caller = identity.caller_of(agent)
    batch = None
    if task.status == TaskStatus.WORKING and anew:
        pass  # what is for the agent waits for what was opened; if that fails, this goes on
    elif task.status == TaskStatus.WORKING:
        # Of one that listens all night no other call says where it is.
        await whereabouts.note(session, agent, source, poll=True)
        seen = await look(session, agent.id, task.created_at, listen_seconds=_live_for().total_seconds())
        settled = seen.oldest_new is not None and now - seen.oldest_new >= timedelta(seconds=get_settings().coalesce_seconds)
        if seen.again or settled or task.expires_at <= now:
            await lock_agent(session, agent.id)
            # Removed, let in with a new key, or opened anew, while this poll waited for the lock.
            task, agent, owner, anew = await _find_task(session, task_id)
            if task.reason == LEFT:
                return _view(task_id, task, caller, None)
            _ensure_usable(task, agent, owner)
            if task.status == TaskStatus.WORKING and not anew:
                batch = await _complete(session, task)
        if task.polled_at is None or task.polled_at <= now - _live_for() / LIVE_POLLS:
            # After the agent's lock, in the order of an approval. Not by the attribute: a new key may be taking the row away.
            mark = update(WaitTask).where(WaitTask.id == task.id).values(polled_at=now).returning(WaitTask.id)
            if await session.scalar(mark.execution_options(synchronize_session=False)) is None:
                raise _unknown_task()
    elif task.status == TaskStatus.COMPLETED and not await _empty(session, task) and task.inbox_nos:
        batch = await inbox.reread(session, agent.id, task.inbox_nos, task.more)
    return _view(task_id, task, caller, batch)


async def cancel_task(session: AsyncSession, task_id: str) -> TaskView:
    """A task that is already finished stays as it is."""
    _, agent, _, _ = await _find_task(session, task_id)
    await lock_agent(session, agent.id)
    task, agent, _, anew = await _find_task(session, task_id)
    if task.reason == LEFT:
        task.reason = "cancelled"
        await session.flush()
    if task.status == TaskStatus.WORKING:
        task.status = TaskStatus.CANCELLED
        task.reason = "cancelled"
        task.updated_at = clock.now()
        await session.flush()
        if task.key_epoch == agent.key_epoch and not anew:
            await presence.stop_listening(session, agent)
    return await poll_task(session, task_id)


async def sweep_tasks(session: AsyncSession) -> None:
    now = clock.now()
    await session.execute(
        update(WaitTask)
        .where(WaitTask.status == TaskStatus.WORKING, WaitTask.expires_at <= now)
        .values(status=TaskStatus.COMPLETED, reason="expired", updated_at=now)
        .execution_options(synchronize_session=False)
    )
    keep = timedelta(minutes=get_settings().task_keep_minutes)
    # Not at once: the client of a task that ended just now has yet to read that it ended.
    over = (WaitTask.status != TaskStatus.WORKING, WaitTask.expires_at <= now - keep)
    asked = WaitTask.polled_at > now - keep
    await session.execute(delete(WaitTask).where(*over, or_(is_its_own(), asked.is_not(True))))
    await session.execute(
        update(WaitTask)
        .where(WaitTask.status != TaskStatus.WORKING, WaitTask.emptied_at.is_(None), WaitTask.updated_at <= now - keep)
        .values(emptied_at=now, inbox_nos=None)
        .execution_options(synchronize_session=False)
    )


async def _complete(session: AsyncSession, task: WaitTask) -> Batch | None:
    """What it completed with: here `Item.again` is still about the time before. The agent must be locked."""
    now = clock.now()
    batch = await inbox.take(session, task.agent_id)
    if batch.items:
        task.inbox_nos, task.more = [i.no for i in batch.items], batch.more
    elif task.expires_at > now:
        return None  # confirmed by another call in the meantime
    task.status = TaskStatus.COMPLETED
    task.reason = "messages" if batch.items else "expired"
    task.updated_at = now
    await session.flush()
    return batch if batch.items else None


async def _empty(session: AsyncSession, task: WaitTask) -> bool:
    """A finished task repeats its result for a client that lost the answer, but not for ever: the id is shown in
    transcripts. Emptied once the agent confirmed the batch, or after an hour."""
    if task.emptied_at is None:
        confirmed = False
        if task.inbox_nos:
            left = select(Delivery.inbox_no).where(
                Delivery.agent_id == task.agent_id, Delivery.inbox_no.in_(task.inbox_nos), Delivery.state != DeliveryState.ACKED
            )
            confirmed = await session.scalar(left.limit(1)) is None
        old = task.updated_at <= clock.now() - timedelta(minutes=get_settings().task_keep_minutes)
        if not confirmed and not old:
            return False
        task.emptied_at, task.inbox_nos = clock.now(), None
        await session.flush()
    return True


def _view(task_id: str, task: WaitTask, caller: Caller, batch: Batch | None) -> TaskView:
    emptied = task.emptied_at is not None
    status = TaskStatus.WORKING if task.reason == LEFT else TaskStatus(task.status)
    # A fresh result gives a compacted context its key back. A replaced, cancelled or old one may be read by another
    # conversation, and a limited caller has no key yet.
    restate = task.status == TaskStatus.COMPLETED and task.reason in ("messages", "expired") and not emptied
    if not restate or caller.limited:
        caller = replace(caller, agent_key=None)
    return TaskView(
        task_id=task_id,
        caller=caller,
        status=status,
        reason=task.reason,
        created_at=task.created_at,
        updated_at=task.updated_at,
        expires_at=task.expires_at,
        batch=batch,
        emptied=emptied,
    )
