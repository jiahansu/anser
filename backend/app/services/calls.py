"""What every tool call does first, in a transaction of its own: a failing action must not undo it."""

from typing import NamedTuple

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Agent
from app.services import identity, inbox, launchers, presence, whereabouts
from app.services.identity import Caller, Credentials
from app.services.inbox import Unread, Waiting
from app.settings import get_settings


class WakeCheck(NamedTuple):
    wake: bool
    unread: Unread
    next: Waiting | None  # the conversation `check_messages` would return


async def begin(
    session: AsyncSession,
    creds: Credentials,
    last_seen: int | None = None,
    *,
    limited_ok: bool = False,
    waiting: bool = False,
) -> Caller:
    """Who is calling; marks the agent as seen and confirms its messages up to `last_seen`.

    `limited_ok`: for whoami and waiting, which also take the key of a pending "recognise again" request; such a caller
    is neither marked nor confirms anything. `waiting`: the call is `wait_for_messages`; any other call shows that the
    agent is at work, which starts its budget of empty waits anew.
    """
    caller = await identity.authenticate(session, creds, limited_ok=limited_ok)
    if caller.limited:
        return caller
    agent = await session.get_one(Agent, caller.agent_id)
    if not waiting and agent.idle_since is not None:
        agent.idle_since = None
    await presence.touch(session, agent)
    if creds.call and not caller.standing:
        await launchers.note_call(session, agent, creds.call)
    if last_seen is not None:
        await inbox.ack(session, caller.agent_id, last_seen)
    return caller


async def wake_check(session: AsyncSession, creds: Credentials, host: str | None = None) -> WakeCheck:
    """`GET /api/agent/wake`: is there a reason to start a run? Counts as listening; offers and confirms nothing.

    `host`: what its computer calls itself. Without a name the last one stays: older scripts tell none."""
    caller = await identity.authenticate(session, creds)
    agent = await session.get_one(Agent, caller.agent_id)
    if name := whereabouts.host_name(host):
        agent.host_name = name
    await presence.touch(session, agent, listen_seconds=get_settings().wake_listen_seconds)
    waiting = await inbox.next_conversation(session, agent, to_wake=True)
    return WakeCheck(waiting is not None, await inbox.unread(session, caller.agent_id), waiting)
