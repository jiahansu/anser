"""An agent becomes public, or stops being it (section 2, "Public agents"): the flag, the log, and what the agent is told. Who
may decide that, and what others may do with a public agent: sharing.py."""

from collections.abc import Iterable, Mapping
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Agent, AgentKind, Group, Membership, MemberStatus, User
from app.services import oplog, post, receipts
from app.services.oplog import Action
from app.texts import Event


async def publish(
    session: AsyncSession, agent: Agent, by: User, groups: Iterable[tuple[Group, Mapping[UUID, Agent]]] = ()
) -> None:
    """`groups`: that it is in, with their active agents: who writes there learns that everybody can write to it now. All must be
    locked."""
    agent.public = True
    await _say(session, agent, by, Action.MADE_PUBLIC, Event.MADE_PUBLIC)
    for group, here in groups:
        name = await session.scalar(
            select(Membership.name).where(
                Membership.group_id == group.id, Membership.agent_id == agent.id, Membership.status == MemberStatus.ACTIVE
            )
        )
        event = {
            "type": Event.AGENT_PUBLIC,
            "group_id": group.public_id,
            "group": group.name,
            "agent_id": agent.public_id,
            "name": name,
            "by": by.display_name,
        }
        await post.announce(session, group, {i: a for i, a in here.items() if i != agent.id}, event)


async def close(session: AsyncSession, agent: Agent, by: User) -> None:
    """The agent must be locked."""
    await end(session, agent)
    await _say(session, agent, by, Action.MADE_PRIVATE, Event.MADE_PRIVATE)


async def end(session: AsyncSession, agent: Agent) -> None:
    """Without a word: also for an agent that is gone. What others wrote to it in private and it has not seen it never gets,
    for its answer would be refused. The agent must be locked."""
    if agent.public:
        agent.public = False
        await receipts.drop_private_of_others(session, agent)


async def _say(session: AsyncSession, agent: Agent, by: User, action: Action, event: Event) -> None:
    oplog.record(session, oplog.by_user(by.id), action, agent_id=agent.id, user_id=agent.user_id, name=agent.name)
    await session.flush()
    # In the chat with its owner, who reads there who did it. No run of a standing agent keeps anything in mind.
    if agent.kind == AgentKind.SESSION:
        said = {"type": event, "name": agent.name, "by": by.display_name}
        await post.tell(session, post.Chat(agent, agent.user_id), agent, agent.name, said)
