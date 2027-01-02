"""What an agent asks its user for and a launcher then opens (sections 3 and 17): new ones beside the agent that asks, and closed
ones of the same computer. They are proposed with the request and begin with its user's one press. Whoever comes here holds the
group and the agents already; the launcher is locked after them."""

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import and_, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app import clock, ids
from app.db import advisory_lock
from app.errors import Code, DomainError
from app.models import (
    Agent,
    AgentInvite,
    AgentKind,
    Group,
    InviteRequest,
    InviteStatus,
    Launcher,
    LauncherAgent,
    LauncherStatus,
    LaunchRun,
    Membership,
    MemberStatus,
    Presence,
    RunKind,
    RunState,
    User,
)
from app.services import access, launchers, launches, oplog, presence
from app.services.launcher_words import Told, understood

# Nothing is open, and nobody has to be asked first: the agent that asked opens it itself.
SURELY_NOT = (
    *("NOT_SEEN_HERE", "FOLDER_GONE", "FOLDER_NOT_ALLOWED", "CONVERSATION_GONE", "CLI_MISSING", "TMUX_MISSING"),
    *("SKIPS_PERMISSIONS", "NOT_ALLOWED_HERE", "NOT_SUPPORTED", "LIMIT", "EXPIRED"),
)
# So long a launcher may be silent, or its queue stand still, before the agent does it.
PATIENCE = timedelta(minutes=2)
_BEGUN = (RunState.SENT, RunState.UNSURE, RunState.OPEN)


@dataclass(frozen=True, slots=True)
class Change:
    """What the user chose on the card for one new agent."""

    invite_id: UUID
    by_agent: bool = False
    # None: as the card said.
    cli: str | None = None
    model: str | None = None
    effort: str | None = None
    remote_control: bool | None = None


@dataclass(frozen=True, slots=True)
class Became:
    """What its agent has to be told."""

    handed: list[str]
    opened: list[LaunchRun]


# --- asking ---


async def computer_of(session: AsyncSession, agent: Agent) -> tuple[Launcher, LauncherAgent] | None:
    """Where this agent is open, by the word of a launcher that is there."""
    query = (
        select(Launcher, LauncherAgent)
        .join(LauncherAgent, LauncherAgent.launcher_id == Launcher.id)
        .where(
            Launcher.user_id == agent.user_id,
            Launcher.status == LauncherStatus.ACTIVE,
            LauncherAgent.agent_id == agent.id,
            LauncherAgent.state == "open",
        )
        .order_by(LauncherAgent.told_at.desc(), Launcher.id)
    )
    return next(((one, row) for one, row in await session.execute(query) if launchers.is_there(one)), None)


async def propose_new(
    session: AsyncSession, request: InviteRequest, agent: Agent, group: Group, wanted: Sequence[tuple[AgentInvite, str | None]]
) -> None:
    """`wanted`: with what the user said of model and effort. Without a launcher, or where it may not: the agent opens them."""
    if not wanted or (there := await computer_of(session, agent)) is None:
        return
    launcher, row = there
    told = launchers.told(launcher)
    cli = _opens(told, agent.brand)
    if cli is None:
        return
    for invite, said in wanted:
        found = understood(cli, said)
        model, effort = found or (None, None)
        session.add(
            LaunchRun(
                public_id=ids.new_run_id(),
                launcher_id=launcher.id,
                user_id=request.user_id,
                kind=RunKind.START,
                state=RunState.PROPOSED if found else RunState.HANDED,
                name=invite.name,
                cli=agent.brand,
                group_id=group.id,
                folder=row.folder,
                beside_id=agent.id,
                model=model,
                effort=effort,
                said=said,
                request_id=request.id,
                invite_id=invite.id,
                press=request.id,
            )
        )
    await session.flush()


def _opens(told: Told, brand: str) -> Any:
    cli = told.cli(brand)
    return cli if cli and cli.new and told.settings.new != "no" else None


async def closed_ones(session: AsyncSession, agent: Agent, refs: Collection[str]) -> tuple[Launcher, list[Agent]]:
    """Of its user's agents, those that it knows from a group and that were seen where it is open itself."""
    there = await computer_of(session, agent)
    if there is None:
        raise _ask_your_user("No program of the hub runs on this computer that could open closed agents again.")
    launcher, _ = there
    told = launchers.told(launcher)
    found: list[Agent] = []
    for ref in refs:
        known = await access.companions(session, agent, ref)
        if len(known) > 1:
            raise DomainError(Code.INVALID_TARGET, f"Two agents fit {ref}. Name each by its id (a-...).")
        row = await session.get(LauncherAgent, (launcher.id, known[0].id)) if known else None
        if row is None:
            raise _ask_your_user(
                f"{ref} is no agent of your user that you share a group with and that was open on this computer."
            )
        if row.state == "open" or presence.of(known[0]) == Presence.LISTENING:
            raise DomainError(Code.INVALID_TARGET, f"{ref} is open already: write to it with send_message.")
        if why := told.barred(known[0].brand):
            raise _ask_your_user(f"{ref} cannot be opened from here ({why}).")
        if known[0] not in found:
            found.append(known[0])
    return launcher, found


async def closed_beside(session: AsyncSession, agent: Agent, among: Collection[Agent]) -> list[Agent]:
    """Of these, which it shares a group with, those that `closed_ones` would take: for a hint where it finds one offline."""
    mine = [one for one in among if one.user_id == agent.user_id and presence.of(one) == Presence.OFFLINE and not one.removed_at]
    if not mine or agent.kind != AgentKind.SESSION or (there := await computer_of(session, agent)) is None:
        return []
    launcher, _ = there
    told = launchers.told(launcher)
    seen = select(LauncherAgent.agent_id).where(
        LauncherAgent.launcher_id == launcher.id,
        LauncherAgent.agent_id.in_([one.id for one in mine]),
        LauncherAgent.state != "open",
    )
    known = set(await session.scalars(seen))
    return [one for one in mine if one.id in known and not told.barred(one.brand)]


def _ask_your_user(what: str) -> DomainError:
    return DomainError(Code.INVALID_TARGET, f"{what} Ask your user to open it.")


async def propose_closed(
    session: AsyncSession, request: InviteRequest, group: Group, launcher: Launcher, agents: Sequence[Agent]
) -> None:
    for agent in agents:
        session.add(
            LaunchRun(
                public_id=ids.new_run_id(),
                launcher_id=launcher.id,
                user_id=request.user_id,
                kind=RunKind.RESUME,
                state=RunState.PROPOSED,
                agent_id=agent.id,
                group_id=group.id,
                request_id=request.id,
                press=request.id,
            )
        )
        # One by one: their ids keep the order in which they were named.
        await session.flush()


# --- the press ---


async def press(session: AsyncSession, request: InviteRequest, user: User, changes: Sequence[Change]) -> None:
    """All of them, each as the card said or as the user changed it there."""
    launcher, runs = await _locked(session, request)
    chosen = {one.invite_id: one for one in changes}
    if unknown := chosen.keys() - {run.invite_id for run in runs}:
        raise DomainError(Code.INVALID_INPUT, f"Nothing can be chosen for {min(unknown)}.", field="changes")
    if launcher is None:
        return
    there = launcher.status == LauncherStatus.ACTIVE and launchers.is_there(launcher)
    told = launchers.told(launcher)
    closed = [run.agent_id for run in runs if run.kind == RunKind.RESUME and run.agent_id]
    if closed and not there:
        raise launches.away()
    on_their_way = {run.agent_id: run for run in await session.scalars(launches.opening(closed))}
    for run in runs:
        if run.kind == RunKind.RESUME:
            if (earlier := on_their_way.get(run.agent_id)) is not None:
                # It is opened once.
                if earlier.request_id is None and earlier.launcher_id == launcher.id:
                    # Its user pressed on the page as well: then it belongs here.
                    earlier.request_id, earlier.group_id = request.id, run.group_id
                    await session.delete(run)
                else:
                    run.asked_at, run.press = clock.now(), earlier.id
                continue
        elif (change := chosen.get(run.invite_id)) is not None:
            if change.cli and not change.by_agent:
                launches.opener(told, change.cli)
            run.cli = change.cli or run.cli
            if cli := told.cli(run.cli or ""):
                launches.offered(cli, change.model, change.effort)
            run.model, run.effort, run.remote_control = change.model, change.effort, change.remote_control
            run.said = None
            run.state = RunState.HANDED if change.by_agent else RunState.PROPOSED
        if run.state != RunState.PROPOSED:
            continue
        if run.kind == RunKind.START and not (there and _opens(told, run.cli or "")):
            run.state = RunState.HANDED
            continue
        run.state, run.asked_at, run.connect_epoch = RunState.ASKED, clock.now(), user.connect_epoch
        await launches.asked(session, launcher, run, oplog.by_user(user.id))
    await launches.changed(session, launcher)


async def _locked(session: AsyncSession, request: InviteRequest) -> tuple[Launcher | None, list[LaunchRun]]:
    """All runs of a request are on one computer."""
    query = select(LaunchRun).where(LaunchRun.request_id == request.id)
    first = await session.scalar(query.limit(1))
    if first is None:
        return None, []
    launcher = await session.get_one(Launcher, first.launcher_id, with_for_update={"key_share": True}, populate_existing=True)
    runs = query.order_by(LaunchRun.id).with_for_update().execution_options(populate_existing=True)
    return launcher, list(await session.scalars(runs))


async def joined(session: AsyncSession, invite: AgentInvite, agent: Agent) -> None:
    """The new one is there: what was opened for it is its own from now on."""
    launcher_id = await session.scalar(select(LaunchRun.launcher_id).where(LaunchRun.invite_id == invite.id))
    if launcher_id is None:
        return
    launcher = await session.get_one(Launcher, launcher_id, with_for_update={"key_share": True})
    run = (await session.scalars(select(LaunchRun).where(LaunchRun.invite_id == invite.id).with_for_update())).one()
    if run.state not in (RunState.HANDED, RunState.TAKEN_BACK):
        run.agent_id, run.wait_seq = agent.id, agent.wait_seq
        await session.flush()
        await launchers.hint(session, launcher)


async def end(session: AsyncSession, request: InviteRequest, *, close: bool) -> None:
    """What was not fetched is not opened. `close`: its user took the invitations back, so what was opened and has not joined
    goes too."""
    launcher, runs = await _locked(session, request)
    if launcher is None:
        return
    for run in runs:
        if run.state in (RunState.PROPOSED, RunState.ASKED):
            launches.finish(run, RunState.TAKEN_BACK)
        elif close and run.kind == RunKind.START and run.agent_id is None and run.state in _BEGUN:
            launches.close(run)
    await launches.changed(session, launcher)


# --- what becomes of them ---


async def due(session: AsyncSession, launcher_id: UUID | None = None) -> list[UUID]:
    """Requests whose agent has to be told something, or whose closed ones are back."""
    now = clock.now()
    # When something last moved in the queue of that computer.
    other = aliased(LaunchRun)
    moved = select(_moved(other)).where(other.launcher_id == LaunchRun.launcher_id).correlate(LaunchRun).scalar_subquery()
    stuck = and_(
        LaunchRun.state == RunState.ASKED,
        or_(
            Launcher.last_call_at <= now - PATIENCE,
            Launcher.status != LauncherStatus.ACTIVE,
            func.greatest(LaunchRun.asked_at, moved) <= now - PATIENCE,
        ),
    )
    surely = and_(LaunchRun.state == RunState.FAILED, LaunchRun.error.in_(SURELY_NOT))
    new = and_(LaunchRun.kind == RunKind.START, LaunchRun.agent_id.is_(None), or_(stuck, surely))
    there = or_(LaunchRun.back_at.is_not(None), _came_already())
    back = and_(LaunchRun.kind == RunKind.RESUME, LaunchRun.told_at.is_(None), there)
    query = (
        select(LaunchRun.request_id)
        .join(Launcher, Launcher.id == LaunchRun.launcher_id)
        .join(InviteRequest, InviteRequest.id == LaunchRun.request_id)
        .where(InviteRequest.status == InviteStatus.APPROVED, or_(new, back))
        .distinct()
    )
    if launcher_id:
        query = query.where(LaunchRun.launcher_id == launcher_id)
    return sorted(one for one in await session.scalars(query) if one)


def _moved(run: Any) -> Any:
    return func.max(func.greatest(run.sent_at, run.opened_at, run.ended_at, run.back_at))


def _came_already() -> Any:
    """Somebody else had opened it."""
    return and_(LaunchRun.state == RunState.FAILED, LaunchRun.error == "ALREADY_OPEN")


async def outside(session: AsyncSession, request_id: UUID) -> list[tuple[UUID, str, str]]:
    """Closed ones that are back and not in the group yet: its user, the group, the agent."""
    inside = exists().where(
        Membership.agent_id == LaunchRun.agent_id,
        Membership.group_id == LaunchRun.group_id,
        Membership.status == MemberStatus.ACTIVE,
    )
    query = (
        select(LaunchRun.user_id, Group.public_id, Agent.public_id)
        .join(Group, Group.id == LaunchRun.group_id)
        .join(Agent, Agent.id == LaunchRun.agent_id)
        .where(
            LaunchRun.request_id == request_id,
            LaunchRun.kind == RunKind.RESUME,
            LaunchRun.told_at.is_(None),
            or_(LaunchRun.back_at.is_not(None), _came_already()),
            ~inside,
        )
        .order_by(LaunchRun.id)
    )
    return [(user_id, group, agent) for user_id, group, agent in await session.execute(query)]


async def look(session: AsyncSession, request: InviteRequest) -> Became:
    """Writes it down: from then on the agent that asked may open those that are `handed`, and nobody else does."""
    await advisory_lock(session, f"joins:{request.user_id}")
    launcher, runs = await _locked(session, request)
    if launcher is None:
        return Became([], [])
    now = clock.now()
    moved = await session.scalar(select(_moved(LaunchRun)).where(LaunchRun.launcher_id == launcher.id))
    silent = launcher.status != LauncherStatus.ACTIVE or not launcher.last_call_at or launcher.last_call_at <= now - PATIENCE
    handed, opened = [], []
    for run in runs:
        if run.kind == RunKind.START and run.agent_id is None:
            stands = silent or max(one for one in (run.asked_at, moved) if one) <= now - PATIENCE
            surely = run.state == RunState.FAILED and run.error in SURELY_NOT
            if surely or (run.state == RunState.ASKED and stands):
                launches.finish(run, RunState.HANDED, run.error)
                handed.append(run.name or "")
        elif run.kind == RunKind.RESUME and run.told_at is None and (run.back_at or run.error == "ALREADY_OPEN"):
            run.told_at = now
            opened.append(run)
    if handed or opened:
        await launches.changed(session, launcher)
    return Became(handed, opened)
