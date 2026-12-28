"""Browser sessions: a random token in a cookie, only its hash in the database (section 8).

Short-lived on purpose: the browser renews one silently through Microsoft, so an account that IT disabled there loses
the hub within a day (section 9).
"""

from datetime import timedelta
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids
from app.events import account_changed
from app.models import User, WebSession
from app.settings import get_settings


async def create(session: AsyncSession, user_id: UUID) -> str:
    """The token for the cookie. It cannot be read again."""
    token = ids.new_token()
    expires_at = clock.now() + timedelta(hours=get_settings().session_hours)
    session.add(WebSession(user_id=user_id, token_hash=ids.sha256(token), expires_at=expires_at))
    await session.flush()
    return token


async def find_user(session: AsyncSession, token: str) -> User | None:
    """Whatever the account's status: see `users.require_active`."""
    query = (
        select(User)
        .join(WebSession, WebSession.user_id == User.id)
        .where(WebSession.token_hash == ids.sha256(token), WebSession.expires_at > clock.now())
    )
    return await session.scalar(query)


async def end(session: AsyncSession, token: str) -> None:
    user_id = await session.scalar(
        delete(WebSession).where(WebSession.token_hash == ids.sha256(token)).returning(WebSession.user_id)
    )
    if user_id:
        # Ends the open event streams too; the user's other browsers reconnect.
        await account_changed(session, user_id)


async def sweep(session: AsyncSession) -> None:
    await session.execute(delete(WebSession).where(WebSession.expires_at <= clock.now()))
