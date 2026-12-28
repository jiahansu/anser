"""Which person an agent may write to (sections 2 and 4)."""

from uuid import UUID

from sqlalchemy import exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import Code, DomainError
from app.models import Agent, AgentKind, Delivery, Message, User, UserIdentity, UserStatus
from app.services import checks, leads


def is_person(to: str) -> bool:
    """`user` or an e-mail address; no agent can have such a name."""
    return to.lower() == "user" or checks.is_email(to)


async def by_address(session: AsyncSession, address: str) -> User | None:
    """The account that signs in with this address: its e-mail or its sign-in name. Whatever its status."""
    address = address.lower()
    signs_in = select(UserIdentity.user_id).where(or_(UserIdentity.email == address, UserIdentity.upn == address))
    found = (await session.scalars(select(User).where(or_(User.email == address, User.id.in_(signs_in))).order_by(User.id))).all()
    # The address an administrator approved wins over what a token of somebody else says.
    return next((u for u in found if u.email == address), found[0] if found else None)


async def addresses_of(session: AsyncSession, user: User) -> list[str]:
    """What an agent may pass as `user_email` for this account: its e-mail, and what Microsoft calls it."""
    query = select(UserIdentity.email, UserIdentity.upn).where(UserIdentity.user_id == user.id)
    known = [value for row in await session.execute(query) for value in row]
    return list(dict.fromkeys(a for a in (user.email, *known) if a))


async def addressee(session: AsyncSession, agent: Agent, to: str, group_id: UUID | None) -> User:
    """`group_id`: where the agent writes; None for a private chat.

    `user`: a session agent's own user. An e-mail address: that of its own user; for a public agent of any active user, also
    one who never wrote to it (somebody asks it to remind a colleague); for a group's lead in private of that
    group's owner; for any other agent of an active user who wrote to it or in that group, and only there.
    """
    to = to.lower()
    if to == "user":
        if agent.kind == AgentKind.STANDING:
            raise DomainError(
                Code.INVALID_TARGET,
                "You run without a session, so no user sits with you. Name the person: to=<their e-mail address>, as in "
                "`from.email` of their message.",
            )
        return await session.get_one(User, agent.user_id)
    user = await by_address(session, to)
    active = user if user is not None and user.status == UserStatus.ACTIVE else None
    if user is not None and user.id == agent.user_id and (active or agent.kind == AgentKind.SESSION):
        return user
    if agent.public:
        # One answer whatever is wrong with the account.
        if active is None:
            raise DomainError(
                Code.TARGET_NOT_FOUND,
                "No active user of the hub has this address. Use `from.email` of a message, or ask whoever named the person for "
                "the address they sign in with.",
            )
        return active
    owner = active is not None and active.id in await leads.served_by(session, agent.id)
    if group_id is None:
        if active is not None and owner:
            return active
        raise DomainError(
            Code.INVALID_TARGET,
            "You are not public: your private chat is with your own user only, and as the lead of a group with its owner "
            "(group_info says who). Answer other people in the group where they wrote: pass group.",
        )
    # One answer for all cases: it must not tell who has an account.
    if active is None or not await _wrote(session, agent, active, group_id):
        if owner:
            raise DomainError(
                Code.TARGET_NOT_FOUND, "This is the owner of a group that you lead: write to them in private, without `group`."
            )
        raise DomainError(
            Code.TARGET_NOT_FOUND,
            "You cannot write to this person here: only to active users who wrote to you or in this group. Use the address "
            "from `from.email` of their message.",
        )
    return active


async def _wrote(session: AsyncSession, agent: Agent, user: User, group_id: UUID) -> bool:
    """A message of that person reached this agent, wherever; or the person wrote in the group the agent writes in."""
    to_me = exists().where(Message.sender_user_id == user.id, Delivery.message_id == Message.id, Delivery.agent_id == agent.id)
    here = exists().where(Message.sender_user_id == user.id, Message.group_id == group_id)
    return bool(await session.scalar(select(or_(to_me, here))))
