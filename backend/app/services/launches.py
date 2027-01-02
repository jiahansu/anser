"""What a launcher opens (section 17, "Runs"): a press makes one run for each agent, and its computer fetches them in the order
of the hub's queue. Whoever changes a run locks its launcher first."""

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import and_, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app import clock, ids
from app.db import advisory_lock
from app.errors import Code, DomainError
from app.events import wake_agents
from app.models import (
    Agent,
    AgentInvite,
    Group,
    InviteRequest,
    InviteStatus,
    Launcher,
    LauncherAgent,
    LauncherStatus,
    LaunchRun,
    RunKind,
    RunState,
    User,
)
from app.services import access, checks, invite_facts, joins, launchers, limits, oplog, people, presence
from app.services.access import Person
from app.services.launcher_words import Cli, RunSaid, State, Told
from app.services.launchers import OPENING
from app.services.oplog import Action
from app.settings import get_settings

# As many are opened at a time: each one reads its whole conversation.
_AT_A_TIME = 2
# The next one begins at the latest when one has been open for this long.
_SETTLED = timedelta(minutes=1)
# After the press, or after the one before it in the same press: what was not fetched by then is over.
_LATE = timedelta(minutes=15)
# Without a word of the launcher; and then until nobody waits for one any more.
_UNSURE = timedelta(minutes=5)
_LOST = _UNSURE + timedelta(minutes=15)
# The same where its CLI asks its user something.
_AT_ITS_USER = timedelta(days=1)
# An answer may be lost: as long as no report names it, a command is given again this often.
_AGAIN = timedelta(seconds=10)
_HOUR = timedelta(hours=1)
# Not one that is to be closed, nor one that somebody else opens.
_MAY_BE_OPEN = (RunState.SENT, RunState.UNSURE, RunState.OPEN, RunState.FAILED, RunState.CLOSED)
# `clis[].new_why` in the words of a run's error.
_WHY = {"skips_permissions": "SKIPS_PERMISSIONS", "off": "NOT_ALLOWED_HERE"}


@dataclass(frozen=True, slots=True)
class New:
    """Of `start`, as the page sends it. None: as it is set on the computer."""

    group: str
    cli: str
    name: str
    folder_id: str | None = None
    beside: str | None = None
    remote_control: bool | None = None
    model: str | None = None
    effort: str | None = None


@dataclass(frozen=True, slots=True)
class Given:
    commands: list[dict[str, Any]]
    # More wait, or something is on its way: to be looked at soon.
    busy: bool


# --- the press ---


async def restore(session: AsyncSession, user_id: UUID, launcher_id: UUID, agent_ids: Collection[str]) -> list[LaunchRun]:
    launcher = await _pressed(session, user_id, launcher_id)
    agents = [one for one in await access.own_agents(session, Person(user_id), agent_ids) if one.removed_at is None]
    if not agents:
        raise access.agent_not_found()
    told = launchers.told(launcher)
    wanted = [one.id for one in agents]
    known = set(
        await session.scalars(
            select(LauncherAgent.agent_id).where(LauncherAgent.launcher_id == launcher.id, LauncherAgent.agent_id.in_(wanted))
        )
    )
    on_their_way = {run.agent_id: run for run in await session.scalars(opening(wanted))}
    press = uuid4()
    runs = []
    for agent in agents:
        if (run := on_their_way.get(agent.id)) is None:
            if why := told.barred(agent.brand) if agent.id in known else "NOT_SEEN_HERE":
                raise _not_launchable(why)
            run = LaunchRun(
                public_id=ids.new_run_id(),
                launcher_id=launcher.id,
                user_id=user_id,
                kind=RunKind.RESUME,
                agent_id=agent.id,
                press=press,
            )
            session.add(run)
            # One by one: their ids keep the order in which they were named.
            await session.flush()
            await asked(session, launcher, run, oplog.by_user(user_id))
        runs.append(run)
    await changed(session, launcher)
    return runs


def opening(agent_ids: Collection[UUID]) -> Any:
    return select(LaunchRun).where(
        LaunchRun.kind == RunKind.RESUME, LaunchRun.agent_id.in_(agent_ids), LaunchRun.state.in_(OPENING)
    )


async def start(session: AsyncSession, user_id: UUID, launcher_id: UUID, new: New) -> LaunchRun:
    viewer = Person(user_id)
    group = await access.find_group(session, viewer, new.group)
    name = checks.agent_name(new.name)
    launcher = await _pressed(session, user_id, launcher_id)
    told = launchers.told(launcher)
    offered(opener(told, new.cli), new.model, new.effort)
    label, beside = await _folder(session, launcher, new)
    user = await session.get_one(User, user_id)
    await joins.names_no_code(session, user, name)
    run = LaunchRun(
        public_id=ids.new_run_id(),
        launcher_id=launcher.id,
        user_id=user_id,
        kind=RunKind.START,
        name=name,
        cli=new.cli,
        group_id=group.id,
        folder=label,
        folder_ref=new.folder_id,
        beside_id=beside,
        remote_control=new.remote_control,
        model=new.model,
        effort=new.effort,
        tag=ids.new_connect_tag(),
        connect_epoch=user.connect_epoch,
        press=uuid4(),
    )
    session.add(run)
    await session.flush()
    await asked(session, launcher, run, oplog.by_user(user_id))
    await changed(session, launcher)
    return run


async def asked(session: AsyncSession, launcher: Launcher, run: LaunchRun, actor: oplog.Actor) -> None:
    _log(session, actor, Action.LAUNCH_ASKED, launcher, run, await _name(session, run))


def opener(told: Told, name: str) -> Cli:
    """The CLI of that name, if that computer opens new ones in it."""
    cli = told.cli(name)
    if cli is None or not cli.new:
        raise _not_launchable(_WHY.get((cli and cli.new_why) or "", "NOT_SUPPORTED"))
    return cli


def offered(cli: Cli, model: str | None, effort: str | None) -> None:
    """Nothing but what that computer named."""
    for field, word, known in (("model", model, [one.id for one in cli.models]), ("effort", effort, cli.efforts(model))):
        if word is not None and word not in known:
            raise DomainError(Code.INVALID_INPUT, f"That computer does not offer this {field}.", field=field)


async def _folder(session: AsyncSession, launcher: Launcher, new: New) -> tuple[str | None, UUID | None]:
    """Its label, and the agent that works in it."""
    told = launchers.told(launcher)
    if (new.folder_id is None) == (new.beside is None):
        raise DomainError(Code.INVALID_INPUT, "Name one folder: folder_id or beside_agent_id.", field="folder_id")
    if told.settings.new == "no" or (told.settings.new == "same-folder" and new.beside is None):
        raise _not_launchable("NOT_ALLOWED_HERE")
    if new.beside is None:
        label = next((one.label for one in told.folders if one.id == new.folder_id), None)
        if label is None:
            raise _not_launchable("FOLDER_NOT_ALLOWED")
        return label, None
    agent = await access.find_agent(session, Person(launcher.user_id), new.beside)
    row = await session.get(LauncherAgent, (launcher.id, agent.id))
    if row is None or agent.user_id != launcher.user_id:
        raise _not_launchable("NOT_SEEN_HERE")
    # Of one that is closed the folder alone counts: nobody agreed there to all folders where an agent ever was.
    if row.state not in ("open", "cut") and row.folder_ref not in {one.id for one in told.folders}:
        raise _not_launchable("FOLDER_NOT_ALLOWED")
    return row.folder, agent.id


def _not_launchable(why: str) -> DomainError:
    return DomainError(Code.NOT_LAUNCHABLE, "That computer cannot open it from here.", why=why)


async def _pressed(session: AsyncSession, user_id: UUID, launcher_id: UUID) -> Launcher:
    # Two pages at once, for two computers.
    await advisory_lock(session, f"joins:{user_id}")
    launcher = await _own(session, user_id, launcher_id)
    if not launchers.is_there(launcher):
        raise away()
    await limits.hit(session, f"launch:{user_id}", get_settings().launches_per_hour, _HOUR, locked=True)
    return launcher


def away() -> DomainError:
    return DomainError(Code.LAUNCHER_AWAY, "That computer is off or not connected now. Nothing was started.")


async def _own(session: AsyncSession, user_id: UUID, launcher_id: UUID) -> Launcher:
    launcher = await access.find_launcher(session, Person(user_id), launcher_id, lock=True)
    if launcher.status != LauncherStatus.ACTIVE:
        raise access.launcher_not_found()
    return launcher


async def take_back(session: AsyncSession, user_id: UUID, launcher_id: UUID) -> list[LaunchRun]:
    """What was not fetched yet."""
    launcher = await _own(session, user_id, launcher_id)
    query = select(LaunchRun).where(LaunchRun.launcher_id == launcher.id, LaunchRun.state == RunState.ASKED)
    runs = list(await session.scalars(query.order_by(LaunchRun.id).with_for_update()))
    for run in runs:
        finish(run, RunState.TAKEN_BACK)
    await changed(session, launcher)
    return runs


async def stop(session: AsyncSession, user_id: UUID, run_ref: str) -> None:
    """Closes what was opened under this run, and nothing else. Twice is once."""
    found = await access.find_run(session, Person(user_id), run_ref)
    launcher = await _own(session, user_id, found.launcher_id)
    await session.refresh(found, with_for_update=True)
    if close(found):
        await changed(session, launcher)


def close(run: LaunchRun) -> bool:
    if run.state == RunState.ASKED:
        finish(run, RunState.TAKEN_BACK)
    elif run.state in (RunState.SENT, RunState.UNSURE, RunState.OPEN):
        run.state, run.given_at, run.waits_for = RunState.CLOSING, None, None
    else:
        return False
    return True


def finish(run: LaunchRun, state: RunState, error: str | None = None) -> None:
    run.state, run.error, run.waits_for, run.ended_at = state, error, None, clock.now()


async def close_removed(session: AsyncSession, agent: Agent) -> None:
    """Its own user removed it: nobody would hear of it any more, and its window would stay."""
    query = select(LaunchRun.launcher_id).where(LaunchRun.agent_id == agent.id, LaunchRun.state.in_((*OPENING, RunState.OPEN)))
    for launcher_id in sorted(set(await session.scalars(query))):
        launcher = await session.get_one(Launcher, launcher_id, with_for_update={"key_share": True}, populate_existing=True)
        runs = select(LaunchRun).where(LaunchRun.launcher_id == launcher_id, LaunchRun.agent_id == agent.id)
        for run in await session.scalars(runs.with_for_update()):
            close(run)
        await changed(session, launcher)


# --- its key ends ---


async def revoke(session: AsyncSession, user_id: UUID, launcher_id: UUID, *, close: bool) -> None:
    """`close`: what it opened is closed, too. It hears of it with the answer to its next call."""
    await _dismiss(session, await _own(session, user_id, launcher_id), close=close)


async def leave(session: AsyncSession, key: str | None) -> None:
    """The launcher itself: it is being uninstalled, or its user gave up before the approval."""
    launcher = await launchers.asking(session, key)
    await session.refresh(launcher, with_for_update={"key_share": True})
    if launcher.status == LauncherStatus.ACTIVE:
        await _dismiss(session, launcher, close=False, reason="uninstalled")
    elif launcher.status == LauncherStatus.PENDING:
        launcher.status, launcher.code = LauncherStatus.EXPIRED, None
        await session.flush()
        await launchers.hint(session, launcher)


async def _dismiss(session: AsyncSession, launcher: Launcher, *, close: bool, **reason: str) -> None:
    launcher.status, launcher.revoked_at, launcher.close_all = LauncherStatus.REVOKED, clock.now(), close
    launcher.shown_online, launcher.told = False, {}
    unfinished = select(LaunchRun).where(
        LaunchRun.launcher_id == launcher.id, LaunchRun.state.in_((*OPENING, RunState.OPEN, RunState.CLOSING))
    )
    along = (
        await session.scalars(_along(LaunchRun).where(LaunchRun.launcher_id == launcher.id).with_for_update(of=LaunchRun))
    ).all()
    for run in (*along, *(await session.scalars(unfinished.with_for_update()))):
        if run in along:
            finish(run, RunState.TAKEN_BACK)
        elif run.state == RunState.ASKED and run.request_id and run.kind == RunKind.START:
            # Its user agreed to a new one: the agent that asked opens it (services/invite_runs.py).
            finish(run, RunState.FAILED, "NOT_ALLOWED_HERE")
        elif run.state == RunState.ASKED:
            finish(run, RunState.TAKEN_BACK)
        elif close or run.state == RunState.CLOSING:
            finish(run, RunState.CLOSED)
        elif run.state != RunState.OPEN:
            finish(run, RunState.FAILED, "CANNOT_TELL")
    for row in await session.scalars(select(LauncherAgent).where(LauncherAgent.launcher_id == launcher.id)):
        await session.delete(row)
    name = launcher.name
    oplog.record(session, oplog.by_user(launcher.user_id), Action.LAUNCHER_REVOKED, user_id=launcher.user_id, name=name, **reason)
    await changed(session, launcher)


# --- what it fetches ---


async def give(session: AsyncSession, launcher: Launcher) -> Given:
    """Locked. What it shall do now: every stop, and openings as long as no more than two are on their way."""
    now = clock.now()
    along = await _go_along(session, launcher)
    fresh = and_(LaunchRun.state == RunState.OPEN, LaunchRun.opened_at > now - _SETTLED)
    query = select(LaunchRun).where(
        LaunchRun.launcher_id == launcher.id, or_(LaunchRun.state.in_((*OPENING, RunState.CLOSING)), fresh)
    )
    runs = list(await session.scalars(query.order_by(LaunchRun.id).with_for_update().execution_options(populate_existing=True)))
    changed = await _time_is_up(session, launcher, runs)
    changed |= await _settle(session, runs) | along
    commands = []
    for run in runs:
        unheard = run.given_at is None or run.given_at <= now - _AGAIN
        if run.state == RunState.CLOSING and unheard:
            commands.append({"run": run.public_id, "do": "stop"})
            run.given_at = now
        elif run.state in (RunState.SENT, RunState.UNSURE) and run.heard_at is None and unheard and _in_time(run, now):
            commands.append(await _command(session, launcher, run))
            run.given_at = now
    under_way = sum(run.state in (RunState.SENT, RunState.OPEN) and run.waits_for is None and run.back_at is None for run in runs)
    for run in runs:
        if under_way >= _AT_A_TIME:
            break
        if run.state != RunState.ASKED or await _is_closing(session, run):
            continue
        changed = True
        if why := await _hindered(session, launcher, run):
            _fail(session, launcher, run, why, await _name(session, run))
            continue
        run.state, run.sent_at, run.given_at, run.heard_at = RunState.SENT, now, now, None
        if run.agent_id:
            run.wait_seq = await session.scalar(select(Agent.wait_seq).where(Agent.id == run.agent_id))
        commands.append(await _command(session, launcher, run))
        under_way += 1
    await session.flush()
    if changed:
        await launchers.hint(session, launcher)
    return Given(commands, busy=any(run.state in (RunState.ASKED, RunState.SENT, RunState.CLOSING) for run in runs))


def _in_time(run: LaunchRun, now: datetime) -> bool:
    return run.sent_at is not None and now < run.sent_at + _LATE


async def _is_closing(session: AsyncSession, run: LaunchRun) -> bool:
    """It is still being closed under another run: first that."""
    other = aliased(LaunchRun)
    same = (other.launcher_id == run.launcher_id) & (other.agent_id == run.agent_id) & (other.state == RunState.CLOSING)
    return run.agent_id is not None and bool(await session.scalar(select(exists().where(same))))


async def _hindered(session: AsyncSession, launcher: Launcher, run: LaunchRun) -> str | None:
    """A last look: something may have become of it since the press."""
    if run.kind == RunKind.START:
        user, group = await session.get_one(User, run.user_id), await session.get_one(Group, run.group_id)
        here = group.deleted_at is None and await access.sees(session, Person(run.user_id), group.id)
        return None if here and user.connect_epoch == run.connect_epoch else "EXPIRED"
    agent = await session.get_one(Agent, run.agent_id)
    row = await session.get(LauncherAgent, (launcher.id, agent.id))
    if row is None or agent.removed_at is not None:
        return "NOT_SEEN_HERE"
    signs = select(launchers.called_since(), launchers.open_elsewhere()).join_from(
        LauncherAgent, Agent, LauncherAgent.agent_id == Agent.id
    )
    since, elsewhere = (
        await session.execute(signs.where(LauncherAgent.launcher_id == launcher.id, LauncherAgent.agent_id == agent.id))
    ).one()
    # Long ago it may have ended unseen: the launcher looks as well. Of one that was cleared it knows: who uses its key now is
    # another conversation.
    if row.state == "open" or elsewhere or (since and not row.cleared and not presence.is_offline(agent)):
        return "ALREADY_OPEN"
    return launchers.told(launcher).barred(agent.brand)


async def _command(session: AsyncSession, launcher: Launcher, run: LaunchRun) -> dict[str, Any]:
    """Ids and words of fixed lists; the name is the one thing that somebody typed."""
    if run.kind == RunKind.RESUME:
        agent = await session.get_one(Agent, run.agent_id)
        return {"run": run.public_id, "do": "resume", "agent_id": agent.public_id}
    user, group = await session.get_one(User, run.user_id), await session.get_one(Group, run.group_id)
    beside = await session.get_one(Agent, run.beside_id) if run.beside_id else None
    more = {
        "folder": run.folder_ref,
        "beside": beside.public_id if beside else None,
        # What is set on the computer is the limit: from here it can only be less.
        "remote_control": run.remote_control is not False and launchers.told(launcher).settings.remote_control,
        "model": run.model,
        "effort": run.effort,
    }
    return {
        "run": run.public_id,
        "do": "start",
        "cli": run.cli,
        "name": run.name,
        **{word: value for word, value in more.items() if value is not None},
        "join": {
            "group": group.public_id,
            "address": (await people.addresses_of(session, user))[0],
            "code": invite_facts.derived(await _tag(session, run), run.connect_epoch or 0),
        },
    }


async def _tag(session: AsyncSession, run: LaunchRun) -> str:
    """Its own, or that of the invitation which an agent asked for. Of one that was used and is no more: good for nothing."""
    if run.invite_id:
        return (await session.get_one(AgentInvite, run.invite_id)).tag
    return run.tag or ids.new_connect_tag()


# --- what time does ---


async def _time_is_up(session: AsyncSession, launcher: Launcher, runs: Sequence[LaunchRun]) -> bool:
    """Of runs that are locked."""
    now = clock.now()
    presses = {run.press for run in runs if run.state == RunState.ASKED}
    last: dict[UUID, datetime] = {}
    if presses:
        moved = select(LaunchRun.press, func.max(LaunchRun.sent_at)).where(
            LaunchRun.launcher_id == launcher.id, LaunchRun.press.in_(presses), LaunchRun.sent_at.is_not(None)
        )
        last = {row[0]: row[1] for row in await session.execute(moved.group_by(LaunchRun.press))}
    changed = False
    for run in runs:
        if run.state == RunState.ASKED:
            over = max(run.asked_at, last.get(run.press, run.asked_at)) + _LATE <= now
            why = "EXPIRED"
        elif run.state in (RunState.SENT, RunState.UNSURE):
            heard = max(one for one in (run.sent_at, run.heard_at, run.asked_at) if one)
            over = heard + (_AT_ITS_USER if run.waits_for else _LOST) <= now
            why = "CANNOT_TELL"
            if not over and run.state == RunState.SENT and not run.waits_for and heard + _UNSURE <= now:
                run.state, changed = RunState.UNSURE, True
        else:
            continue
        if over:
            _fail(session, launcher, run, why, await _name(session, run))
            changed = True
    await session.flush()
    return changed


async def _settle(session: AsyncSession, runs: Sequence[LaunchRun]) -> bool:
    """Writes down which of them are back."""
    asked = [run.id for run in runs if run.back_at is None and run.agent_id and run.state in (RunState.SENT, RunState.OPEN)]
    if not asked:
        return False
    back = set(
        await session.scalars(
            select(LaunchRun.id).join(Agent, Agent.id == LaunchRun.agent_id).where(_is_back(), LaunchRun.id.in_(asked))
        )
    )
    for run in runs:
        if run.id in back:
            run.back_at = clock.now()
    await session.flush()
    return bool(back)


def _is_back() -> Any:
    return launchers.run_waited()


# --- one that two agents asked for ---


def _along(*what: Any) -> Any:
    """Closed ones whose opening had been asked for already, by another agent: that run does it."""
    other = aliased(LaunchRun)
    return (
        select(*(what or (LaunchRun, other)))
        .join(other, other.id == LaunchRun.press)
        .join(InviteRequest, InviteRequest.id == LaunchRun.request_id)
        .where(
            InviteRequest.status == InviteStatus.APPROVED,
            or_(
                LaunchRun.state == RunState.PROPOSED,
                and_(LaunchRun.state == RunState.FAILED, LaunchRun.error != "ALREADY_OPEN"),
            ),
        )
    )


async def _go_along(session: AsyncSession, launcher: Launcher) -> bool:
    """What became of the one holds for the other. Went it away with its request, this one is asked for itself."""
    changed = False
    query = _along().where(LaunchRun.launcher_id == launcher.id).order_by(LaunchRun.id).with_for_update(of=LaunchRun)
    for run, other in (await session.execute(query.execution_options(populate_existing=True))).all():
        before = (run.state, run.error)
        if other.back_at or other.error == "ALREADY_OPEN":
            finish(run, RunState.FAILED, "ALREADY_OPEN")
            run.back_at = other.back_at
        elif other.state in (RunState.CLOSED, RunState.FAILED):
            if before != (RunState.FAILED, why := other.error or "FAILED"):
                finish(run, RunState.FAILED, why)
        elif other.state != RunState.TAKEN_BACK:
            run.state, run.error, run.ended_at = RunState.PROPOSED, None, None
        elif not other.request_id or (await session.get_one(InviteRequest, other.request_id)).status == InviteStatus.APPROVED:
            finish(run, RunState.TAKEN_BACK)
        elif (another := await session.scalar(opening([run.agent_id]))) is not None:
            run.press = another.id
        else:
            run.state, run.asked_at, run.press = RunState.ASKED, clock.now(), run.request_id
            await asked(session, launcher, run, oplog.by_user(run.user_id))
        changed |= before != (run.state, run.error)
    await session.flush()
    return changed


async def overdue(session: AsyncSession) -> list[UUID]:
    """For the sweeper: launchers with runs that time may end, or whose agents may be back, whether they call or not."""
    recent = and_(LaunchRun.state == RunState.OPEN, LaunchRun.back_at.is_(None))
    query = select(LaunchRun.launcher_id).where(or_(LaunchRun.state.in_(OPENING), recent)).union(_along(LaunchRun.launcher_id))
    return sorted(await session.scalars(query))


async def look_after(session: AsyncSession, launcher_id: UUID) -> None:
    launcher = await session.get_one(Launcher, launcher_id, with_for_update={"key_share": True}, populate_existing=True)
    open_ones = and_(LaunchRun.state == RunState.OPEN, LaunchRun.back_at.is_(None))
    query = select(LaunchRun).where(LaunchRun.launcher_id == launcher_id, or_(LaunchRun.state.in_(OPENING), open_ones))
    runs = list(await session.scalars(query.order_by(LaunchRun.id).with_for_update()))
    if await _time_is_up(session, launcher, runs) | await _settle(session, runs) | await _go_along(session, launcher):
        await changed(session, launcher)


# --- what it tells ---


async def report(session: AsyncSession, launcher: Launcher, said: State) -> None:
    """Locked. All of it, as it is now."""
    launchers.check_protocol(said.protocol)
    new = await launchers.take(session, launcher, said) | await _heard(session, launcher, said.runs)
    if new | await _go_along(session, launcher):
        await changed(session, launcher)


async def _heard(session: AsyncSession, launcher: Launcher, said: Sequence[RunSaid]) -> bool:
    words = {one.run: one for one in said}
    query = select(LaunchRun).where(
        LaunchRun.launcher_id == launcher.id, LaunchRun.public_id.in_(words), LaunchRun.sent_at.is_not(None)
    )
    changed = False
    for run in await session.scalars(query.order_by(LaunchRun.id).with_for_update().execution_options(populate_existing=True)):
        before = (run.state, run.waits_for, run.error)
        await _is_now(session, launcher, run, words[run.public_id])
        now_told = before != (run.state, run.waits_for, run.error)
        if now_told or run.heard_at is None:
            run.heard_at = clock.now()
        changed |= now_told
    await session.flush()
    return changed


async def _is_now(session: AsyncSession, launcher: Launcher, run: LaunchRun, said: RunSaid) -> None:
    """The launcher alone knows. What the hub gave up as lost may turn up after all."""
    lost = run.state == RunState.FAILED and run.error in ("CANNOT_TELL", "EXPIRED")
    pending = run.state in (RunState.SENT, RunState.UNSURE) or lost
    going = pending or run.state == RunState.OPEN
    match said.state:
        case "starting" if run.state in (RunState.SENT, RunState.UNSURE):
            run.state, run.waits_for = RunState.SENT, said.waits_for
        case "open" if run.state in _MAY_BE_OPEN:
            if run.state != RunState.OPEN:
                # Also after an end: its terminal was slow, or the agent goes on there in a new conversation.
                run.state, run.error = RunState.OPEN, None
                if run.opened_at is None:
                    run.opened_at = clock.now()
                    _log(session, oplog.SYSTEM, Action.LAUNCH_OPENED, launcher, run, await _name(session, run))
                if run.agent_id and (await session.get_one(Agent, run.agent_id)).removed_at:
                    close(run)
            run.waits_for = said.waits_for
        case "closed" if going or run.state == RunState.CLOSING:
            if not _ended_before(run):
                _log(session, oplog.SYSTEM, Action.LAUNCH_CLOSED, launcher, run, await _name(session, run))
            finish(run, RunState.CLOSED)
        case "failed" if run.state == RunState.CLOSING:
            finish(run, RunState.CLOSED)
        case "failed" if going and not (lost and run.error == said.error):
            _fail(session, launcher, run, said.error or "FAILED", await _name(session, run), first=not _ended_before(run))
        case "unknown" if run.state == RunState.SENT:
            run.state = RunState.UNSURE


# --- parts ---


def _ended_before(run: LaunchRun) -> bool:
    """Once it was open. A launcher may tell of its end again and again; the log has the first."""
    return run.opened_at is not None and run.ended_at is not None and run.ended_at >= run.opened_at


def _fail(session: AsyncSession, launcher: Launcher, run: LaunchRun, why: str, name: str, *, first: bool = True) -> None:
    finish(run, RunState.FAILED, why)
    if first:
        _log(session, oplog.SYSTEM, Action.LAUNCH_FAILED, launcher, run, name, error=why)


async def _name(session: AsyncSession, run: LaunchRun) -> str:
    return (await session.get_one(Agent, run.agent_id)).name if run.agent_id else run.name or ""


def _log(
    session: AsyncSession, actor: oplog.Actor, action: Action, launcher: Launcher, run: LaunchRun, name: str, **detail: str
) -> None:
    """For its user alone: no group, folder or session."""
    oplog.record(session, actor, action, agent_id=run.agent_id, user_id=run.user_id, name=name, computer=launcher.name, **detail)


async def changed(session: AsyncSession, launcher: Launcher) -> None:
    await session.flush()
    await wake_agents(session, [launcher.id])
    await launchers.hint(session, launcher)
