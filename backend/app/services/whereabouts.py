"""Where an agent runs, as far as the hub knows: what its computer calls itself, for whoever sees it and the agents of its groups;
the conversation and the address of its last call, for its own user and administrators only (section 2). Nothing about access
is decided by it."""

import ipaddress
import re
import unicodedata
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids, sealed
from app.models import Agent, Membership, MemberStatus
from app.services import checks, ops
from app.settings import get_settings

MAX_HOST_NAME = 100
_READ = 400
_PART = "[A-Za-z0-9](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9])?"
_ASCII = re.compile(rf"{_PART}(?:\.{_PART})*")
# As long as a Windows computer name, and no dot: no room for a sentence with an address in it.
_OTHER = re.compile(r"[^\W_](?:[\w-]{0,13}[^\W_])?")
_UUID = re.compile(r"[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}")
# An address as providers write it into a name: four numbers, or the groups of IPv6.
_FOUR = re.compile(r"(?<!\d)(?=(\d{1,3}(?:[-._]\d{1,3}){3})(?!\d))")
_GROUPS = re.compile(r"(?<![0-9A-Fa-f])[23][0-9A-Fa-f]{3}(?:--?[0-9A-Fa-f]{1,4}){1,7}(?![0-9A-Fa-f])")
_PRIVATE = [ipaddress.IPv4Network(net) for net in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")]
_NO_NAME = {"localhost", "localhost.localdomain", "hostname", "host_name", "unknown", "none", "null", "undefined"}
# One word to a shell: people paste a session id behind `--resume`.
_SHOWN_ID = re.compile(r"[0-9A-Za-z][0-9A-Za-z._:-]{7,127}")


@dataclass(frozen=True, slots=True)
class Whereabouts:
    """What is not for everybody. None: not known."""

    session_id: str | None
    session_linked: bool  # the hub knows a conversation of this agent, also where it has no id to show
    last_source: str | None


def of(agent: Agent) -> Whereabouts:
    # What a removed one still has there is for its return alone (services/identity.py).
    linked = agent.session_hash is not None and agent.removed_at is None
    return Whereabouts(sealed.unseal(agent.public_id, agent.session_sealed) if linked else None, linked, agent.last_source)


def computer(agent: Agent) -> str | None:
    """What its computer is called, to be shown. None: not known."""
    return agent.host_name or None


def host_name(value: str | None) -> str | None:
    """As `hostname` printed it. None: that is no name; nobody is told, the caller goes on without it.

    Nobody writes to a computer, so the words that an agent may not be called are names here. Its form cannot tell a name from
    a sentence with hyphens: who reads it is told that it is a label."""
    if not value or len(value) > _READ:
        return None
    name = unicodedata.normalize("NFC", checks.repair(value)).strip().removesuffix(".")
    if len(name) > MAX_HOST_NAME or not (_ASCII.fullmatch(name) or _OTHER.fullmatch(name)):
        return None
    # Letters that draw nothing are letters all the same.
    if name.lower() in _NO_NAME or _UUID.fullmatch(name) or checks.visible(name) != name:
        return None
    # A computer without a name may be called by its address or its line, and the address is not for everybody.
    if address(name) or _tells_address(name):
        return None
    secret = ids.contains_agent_key(name) or ids.contains_connect_code(name) or ids.contains_launcher_key(name)
    return None if secret else name


def _tells_address(name: str) -> bool:
    """A public one, in either direction. A private one is how some clouds name a machine, and tells nobody where it is."""
    for found in _FOUR.finditer(name):
        numbers = [int(n) for n in re.split("[-._]", found[1])]
        if max(numbers) < 256 and not any(ipaddress.IPv4Address(bytes(numbers)) in net for net in _PRIVATE):
            return True
    return any(address(found[0].replace("-", ":")) for found in _GROUPS.finditer(name))


def address(value: str | None) -> str | None:
    """IPv4, also one inside IPv6; else IPv6 in its short form, without the zone. None: no address."""
    try:
        found = ipaddress.ip_address((value or "").partition("%")[0])
    except ValueError:
        return None
    return str(getattr(found, "ipv4_mapped", None) or found)


def _may_be_shown(session_id: str) -> bool:
    secret = ids.contains_agent_key(session_id) or ids.contains_connect_code(session_id)
    return _SHOWN_ID.fullmatch(session_id) is not None and not secret


async def note(
    session: AsyncSession,
    agent: Agent,
    source: str | None,
    *,
    session_id: str | None = None,
    session_hash: bytes | None = None,
    poll: bool = False,
) -> None:
    """After a call that proved itself by the agent's key. `source`: where it came from. `session_id`: of the call, and its hash.

    `poll`: of a task. It comes every two seconds, so it writes seldom, also from a client that changes between IPv4 and IPv6.
    """
    now = clock.now()
    old = agent.last_source_at is None or agent.last_source_at <= now - timedelta(seconds=get_settings().presence_write_seconds)
    if (seen := address(source)) and (old or (seen != agent.last_source and not poll)):
        agent.last_source, agent.last_source_at = seen, now
    if session_id is None or session_hash is None or agent.session_hash != session_hash or not _may_be_shown(session_id):
        return
    if sealed.unseal(agent.public_id, agent.session_sealed) != session_id:
        # Not by the row in hand: the agent may have been removed since it was read, and its id went with that.
        await session.execute(
            update(Agent)
            .where(Agent.id == agent.id, Agent.session_hash == session_hash)
            .values(session_sealed=sealed.seal(agent.public_id, session_id))
            .execution_options(synchronize_session=False)
        )


async def forget(session: AsyncSession) -> None:
    """For the sweeper: of agents whose key has ended because nobody called, and of requests as old as that. The hash of the
    session id stays: "recognise again" finds the agent by it. Rows that are locked are left for the next round."""
    before = await ops.up_since(session, timedelta(days=get_settings().key_idle_days))
    silent = (
        select(Agent.id)
        .where(
            func.coalesce(Agent.last_seen_at, Agent.created_at) <= before,
            or_(
                *(
                    column.is_not(None)
                    for column in (Agent.session_sealed, Agent.host_name, Agent.last_source, Agent.last_source_at)
                )
            ),
        )
        .with_for_update(key_share=True, skip_locked=True)
    )
    await session.execute(
        update(Agent)
        .where(Agent.id.in_(silent))
        .values(session_sealed=None, host_name=None, last_source=None, last_source_at=None)
        .execution_options(synchronize_session=False)
    )
    decided = (
        select(Membership.id)
        .where(Membership.status != MemberStatus.PENDING, Membership.source_ip.is_not(None), Membership.created_at <= before)
        .with_for_update(key_share=True, skip_locked=True)
    )
    await session.execute(
        update(Membership).where(Membership.id.in_(decided)).values(source_ip=None).execution_options(synchronize_session=False)
    )
