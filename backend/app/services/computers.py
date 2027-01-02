"""A user's computers as the page shows them (section 17): each launcher with its agents, what is on its way there, and which
agents were cut off and are missed. Read only; who is back is worked out here as the sweeper does it, which writes it down."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import and_, func, or_, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.models import Agent, AgentKind, Group, Launcher, LauncherAgent, LaunchRun, Presence, RunKind, RunState
from app.services import access, directory, launchers, whereabouts
from app.services.access import Person
from app.services.directory import AgentView
from app.services.launcher_words import Told

# What went wrong with a new one is shown for this long: nothing else comes of it.
_TOLD_FOR = timedelta(days=1)
_SHOWN = (RunState.ASKED, RunState.SENT, RunState.UNSURE, RunState.OPEN, RunState.CLOSING)


@dataclass(frozen=True, slots=True)
class RunView:
    run: LaunchRun
    back: bool


@dataclass(frozen=True, slots=True)
class AgentThere:
    view: AgentView
    row: LauncherAgent
    barred: str | None
    run: RunView | None
    back: bool  # it was there since it is told like this: it waited or called, or another computer has it open


@dataclass(frozen=True, slots=True)
class Coming:
    run: RunView
    group: Group | None  # None: its user sees that group no more


@dataclass(frozen=True, slots=True)
class Computer:
    launcher: Launcher
    told: Told
    online: bool
    agents: list[AgentThere]
    coming: list[Coming]
    unknown: list[AgentView]


@dataclass(frozen=True, slots=True)
class CutOff:
    launcher: Launcher
    since: datetime
    agents: list[AgentThere]
    closed: list[AgentThere]


async def of_user(session: AsyncSession, user_id: UUID) -> list[Computer]:
    found = await launchers.of_user(session, user_id)
    if not found:
        return []
    ids = [one.id for one in found]
    rows = (
        await session.execute(
            select(LauncherAgent, launchers.is_back())
            .join(Agent, Agent.id == LauncherAgent.agent_id)
            .where(LauncherAgent.launcher_id.in_(ids))
        )
    ).all()
    lost = select(Agent.id).where(
        Agent.user_id == user_id,
        Agent.kind == AgentKind.SESSION,
        Agent.removed_at.is_(None),
        Agent.session_hash.is_(None),
    )
    lost_ids = set(await session.scalars(lost))
    wanted = lost_ids | {row.agent_id for row, _ in rows}
    views = {
        view.agent.id: view
        for view in (await directory.list_agents(session, Person(user_id), only=wanted) if wanted else [])
        if not view.ended and view.agent.disabled_at is None
    }
    runs = await _newest(session, ids)
    coming = await _coming(session, user_id, ids)
    return [_computer(one, rows, views, runs, coming.get(one.id, []), lost_ids) for one in found]


def _computer(
    launcher: Launcher,
    rows: Sequence[tuple[LauncherAgent, bool]],
    views: dict[UUID, AgentView],
    runs: dict[tuple[UUID, UUID], RunView],
    coming: list[Coming],
    lost: set[UUID],
) -> Computer:
    told = launchers.told(launcher)
    agents = []
    for row, back in rows:
        if row.launcher_id != launcher.id or (view := views.get(row.agent_id)) is None:
            continue
        run = runs.get((launcher.id, row.agent_id))
        agents.append(AgentThere(view, row, told.barred(view.agent.brand), run if run and _says_more(run, row) else None, back))
    there = {one.view.agent.id for one in agents}
    resumed = {one.cli for one in told.clis if one.resume}
    unknown = [
        view
        for id, view in views.items()
        if id in lost and id not in there and view.agent.brand in resumed and _may_be_on(view.agent, launcher)
    ]
    agents.sort(key=lambda one: (one.view.agent.name.lower(), one.view.agent.public_id))
    return Computer(launcher, told, launchers.is_there(launcher), agents, coming, unknown)


def _says_more(run: RunView, row: LauncherAgent) -> bool:
    """Than the state that the launcher tells of the agent."""
    if run.run.state == RunState.FAILED:
        return row.state != "open" and not run.back and run.run.ended_at is not None and row.told_at <= run.run.ended_at
    return run.run.state in _SHOWN


def _may_be_on(agent: Agent, launcher: Launcher) -> bool:
    """By the names that the two were told; an agent that told none may be anywhere."""
    name = whereabouts.computer(agent)
    return name is None or _short(name) == _short(launcher.computer)


def _short(name: str) -> str:
    return name.lower().split(".")[0]


async def _newest(session: AsyncSession, launcher_ids: list[UUID]) -> dict[tuple[UUID, UUID], RunView]:
    """Per computer and agent."""
    query = (
        select(LaunchRun, _back())
        .join(Agent, Agent.id == LaunchRun.agent_id)
        .where(LaunchRun.launcher_id.in_(launcher_ids), LaunchRun.state != RunState.PROPOSED)
        .ext(distinct_on(LaunchRun.launcher_id, LaunchRun.agent_id))
        .order_by(LaunchRun.launcher_id, LaunchRun.agent_id, LaunchRun.id.desc())
    )
    return {(run.launcher_id, run.agent_id): RunView(run, back) for run, back in await session.execute(query) if run.agent_id}


def _back() -> object:
    return or_(
        LaunchRun.back_at.is_not(None),
        func.coalesce(launchers.run_waited(), False),
    )


async def _coming(session: AsyncSession, user_id: UUID, launcher_ids: list[UUID]) -> dict[UUID, list[Coming]]:
    """New ones that have not joined."""
    late = (LaunchRun.state == RunState.FAILED) & (LaunchRun.ended_at > clock.now() - _TOLD_FOR)
    query = (
        select(LaunchRun, Group)
        .outerjoin(Group, and_(Group.id == LaunchRun.group_id, access.sees_group(Person(user_id))))
        .where(
            LaunchRun.launcher_id.in_(launcher_ids),
            LaunchRun.kind == RunKind.START,
            LaunchRun.agent_id.is_(None),
            or_(LaunchRun.state.in_(_SHOWN), late),
        )
        .order_by(LaunchRun.id)
    )
    found: dict[UUID, list[Coming]] = {}
    for run, group in await session.execute(query):
        found.setdefault(run.launcher_id, []).append(Coming(RunView(run, back=False), group))
    return found


# --- for the to-do ---


def cut_off(computers: Sequence[Computer]) -> list[CutOff]:
    """One card per computer that is there again, until all that were cut off are back."""
    cards = []
    for one in computers:
        missed = [agent for agent in one.agents if agent.row.missed and agent.barred is None]
        if not one.online or all(agent.back for agent in missed):
            continue
        ended = [a for a in one.agents if _ended(a.row) and a.barred is None and a.view.presence == Presence.OFFLINE]
        cards.append(CutOff(one.launcher, min(agent.row.told_at for agent in missed), missed, ended))
    return cards


def _ended(row: LauncherAgent) -> bool:
    """It may have ended with the computer. One that was cleared did not: its user went on there with something else."""
    return row.state == "closed" and not row.cleared


def looked_after(computers: Sequence[Computer]) -> set[UUID]:
    """They stand with their computer, and not among the offline ones as well: what is open there or missed, unless the computer
    is away for days."""
    lately = clock.now() - launchers.GIVEN_UP
    return {
        agent.view.agent.id
        for one in computers
        if one.launcher.last_call_at and one.launcher.last_call_at > lately
        for agent in one.agents
        if agent.barred is None and (agent.row.state == "open" or agent.row.missed)
    }
