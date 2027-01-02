"""What waits for a web user (section 8, `GET /todo`)."""

from collections.abc import Sequence
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import InviteStatus, User, UserStatus
from app.services import access, computers, directory, invites, joins, launchers, ops, questions
from app.services.access import Person
from app.services.computers import CutOff
from app.services.directory import AgentView, GroupView
from app.services.invite_facts import InviteView
from app.services.joins import JoinView
from app.services.launchers import PairingView
from app.services.ops import Warning
from app.services.questions import QuestionView


@dataclass(frozen=True, slots=True)
class Todo:
    joins: list[JoinView]
    invites: list[InviteView]  # those agreed to stand there too while they work, and are not counted
    questions: list[QuestionView]  # to this user, oldest first
    offline_agents: list[AgentView]  # the user's own, members of some group; not those that stand with their computer
    others_offline_count: int  # other people's: a number, not a list to tidy up
    # Groups: those where this user may do something about it, so of private ones the user's own.
    lead_offline_groups: list[GroupView]  # the lead is away for hours but still the lead
    leaderless_groups: list[GroupView]  # the lead was lost, nobody chose another or cleared it
    paused_groups: list[GroupView]
    users: Sequence[User] = field(default_factory=list)  # accounts to approve; admins only
    warnings: list[Warning] = field(default_factory=list)  # admins only
    launchers: list[PairingView] = field(default_factory=list)  # computers that ask to be let in
    cut_off: list[CutOff] = field(default_factory=list)  # one per computer

    @property
    def count(self) -> int:
        """What somebody should act on. Other people's offline agents are not part of it."""
        return sum(
            len(part)
            for part in (
                self.joins,
                [one for one in self.invites if one.status == InviteStatus.PENDING],
                self.questions,
                self.offline_agents,
                self.lead_offline_groups,
                self.leaderless_groups,
                self.paused_groups,
                self.users,
                self.warnings,
                self.launchers,
                self.cut_off,
            )
        )


async def collect(session: AsyncSession, user: User, browser_ip: str | None = None) -> Todo:
    """`browser_ip`: where the user looks from, for "same network?" on the join cards."""
    waiting = select(User).where(User.status == UserStatus.PENDING).order_by(User.id)
    viewer = Person(user.id)
    views = [v for v in await directory.list_groups(session, viewer) if access.may_change(viewer, v.group)]
    own_offline, others = await directory.offline_members(session, user.id)
    there = await computers.of_user(session, user.id)
    with_computer = computers.looked_after(there)
    return Todo(
        joins=await joins.pending_for(session, user.id, browser_ip),
        invites=await invites.for_user(session, user.id),
        questions=await questions.asked(session, user.id),
        offline_agents=[view for view in own_offline if view.agent.id not in with_computer],
        others_offline_count=others,
        lead_offline_groups=[v for v in views if v.lead_offline],
        leaderless_groups=[v for v in views if v.group.lead_lost_at],
        paused_groups=[v for v in views if v.group.paused_at],
        users=(await session.scalars(waiting)).all() if user.is_admin else [],
        warnings=await ops.warnings(session) if user.is_admin else [],
        launchers=await launchers.waiting_for(session, user.id, browser_ip),
        cut_off=computers.cut_off(there),
    )
