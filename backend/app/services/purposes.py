"""What an agent is for, in the words of its own user, who alone writes it. Empty until then: nobody guesses it. Whoever sees the
agent reads it, and so do the agents of its groups (`group_info`), to know whom to ask."""

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.events import HintType, send_hint
from app.services import access, agent_looks, checks, oplog
from app.services.oplog import Action


async def set_purpose(session: AsyncSession, user_id: UUID, agent_ref: str, purpose: str | None) -> None:
    """None or empty: none. The log says that it changed, not to what."""
    wanted = checks.purpose(purpose or "")
    agent = await agent_looks.own_locked(session, user_id, agent_ref)
    if agent.purpose == wanted:
        return
    agent.purpose = wanted
    oplog.record(session, oplog.by_user(agent.user_id), Action.AGENT_PURPOSE_CHANGED, agent_id=agent.id)
    await session.flush()
    await send_hint(session, HintType.AGENT, agent_id=agent.public_id, users=await access.watchers_of(session, agent))
