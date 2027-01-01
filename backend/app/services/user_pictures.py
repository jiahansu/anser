"""The picture of a person, taken over from the account they sign in with, Microsoft or Google (section 9): after a sign-in,
unless the person said no, then looked for again after later ones (`api/auth.py`). Kept until it is another one there, its
owner hides it, or the account ends.

`picture_from` and `picture_asked_at` say how it stands: neither, never asked; both, there is one; the time alone, the person was
asked or hid it, and no sign-in begins it again."""

from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import case, delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids
from app.db import lock_accounts
from app.events import EVERYONE, HintType, send_hint
from app.models import GOOGLE, OpsStatus, User, UserIdentity, UserPicture, UserStatus
from app.settings import get_settings

# So often at most a sign-in looks for another one.
EVERY = timedelta(days=7)


def offered() -> list[str]:
    """Where people may take their picture over from."""
    settings = get_settings()
    ready = {"microsoft": settings.microsoft_ready, "google": settings.google_ready}
    return [way for way, there in ready.items() if there and settings.profile_pictures]


# In `ops_status`: the database was without these columns, so a no in it is lost (deploy/host.sh, `unrepeat`).
REFUSED = "pictures_refused"

# `asked`: `picture_asked_at` of the account when somebody went for a picture. What comes back counts only while that is the
# same: hidden, disabled or asked for anew since, and it is worth nothing.


def never_asked(user: User) -> bool:
    """This sign-in may take one over unbidden, as long as nothing is shown for it. It leaves no mark."""
    return user.status == UserStatus.ACTIVE and user.picture_from is None and user.picture_asked_at is None


def due(user: User, way: str) -> datetime | None:
    """`asked`, when this sign-in shall look for another one. Under `lock_accounts`."""
    if user.status != UserStatus.ACTIVE or user.picture_from != way:
        return None
    if user.picture_asked_at and user.picture_asked_at > clock.now() - EVERY:
        return None
    user.picture_asked_at = clock.now()
    return user.picture_asked_at


async def ask(session: AsyncSession, user_id: UUID) -> datetime:
    """`asked`, by the person's own click."""
    await lock_accounts(session)
    asked = clock.now()
    await session.execute(update(User).where(User.id == user_id).values(picture_asked_at=asked))
    return asked


async def ask_once(session: AsyncSession, user_id: UUID) -> datetime | None:
    """`asked`, before the provider's page wants the person's word. None: they gave it before, or hid their picture."""
    await lock_accounts(session)
    user = await session.get(User, user_id, populate_existing=True)
    if user is None or not never_asked(user):
        return None
    user.picture_asked_at = clock.now()
    return user.picture_asked_at


async def ask_again(session: AsyncSession, user_id: UUID, asked: datetime | None) -> None:
    """Something was in the way: the next sign-in tries again."""
    this = (User.id == user_id, User.picture_asked_at == asked)
    await session.execute(update(User).where(*this).values(picture_asked_at=None))


async def identity(session: AsyncSession, user_id: UUID, way: str) -> UserIdentity | None:
    """As whom the person signs in that way."""
    there = UserIdentity.tid == GOOGLE if way == "google" else UserIdentity.tid != GOOGLE
    return (await session.scalars(select(UserIdentity).where(UserIdentity.user_id == user_id, there))).first()


async def is_theirs(session: AsyncSession, user_id: UUID, tid: str, oid: str) -> bool:
    """Whether this account at Microsoft or Google is one that this person signs in with."""
    query = select(UserIdentity.id).where(
        UserIdentity.user_id == user_id, UserIdentity.tid == tid.lower(), UserIdentity.oid == oid.lower()
    )
    return await session.scalar(query) is not None


async def keep(session: AsyncSession, user_id: UUID, way: str, image: bytes, asked: datetime | None) -> bool:
    """`image`: from `pictures.redraw`. False: it came too late."""
    await lock_accounts(session)
    user = await session.get(User, user_id, populate_existing=True)
    if user is None or user.status != UserStatus.ACTIVE or user.picture_asked_at != asked:
        return False
    user.picture_from, user.picture_asked_at = way, clock.now()
    held = await session.get(UserPicture, user_id, populate_existing=True)
    if held is None or held.image != image:
        before = user.picture
        await session.merge(UserPicture(user_id=user_id, image=image))
        user.picture = ids.new_token()
        await _changed(session, user_id, before)
    return True


async def gone(session: AsyncSession, user_id: UUID, way: str, asked: datetime | None) -> None:
    """There is none (any more) at Microsoft or Google: one from there goes, one from the other stays. As if never asked: one
    that the person puts there later is found."""
    await lock_accounts(session)
    this = (User.id == user_id, or_(User.picture_from == way, User.picture_from.is_(None)), User.picture_asked_at == asked)
    if await session.scalar(select(User.id).where(*this)):
        await drop(session, user_id)
        await session.execute(update(User).where(User.id == user_id).values(picture_asked_at=None))


async def hide(session: AsyncSession, user_id: UUID) -> None:
    """Its owner's wish: no sign-in brings it back."""
    await lock_accounts(session)
    await drop(session, user_id)
    await session.execute(update(User).where(User.id == user_id).values(picture_asked_at=clock.now()))


async def drop(session: AsyncSession, user_id: UUID) -> None:
    """At once: its address answers no more, and what is on its way is worth nothing. Who said no has still said no. Under
    `lock_accounts`."""
    before = await session.scalar(select(User.picture).where(User.id == user_id))
    await session.execute(delete(UserPicture).where(UserPicture.user_id == user_id))
    no = User.picture_from.is_(None) & User.picture_asked_at.is_not(None)
    await session.execute(
        update(User).where(User.id == user_id).values(_NONE | {"picture_asked_at": case((no, clock.now()), else_=None)})
    )
    if before:
        await _changed(session, user_id, before)


async def _changed(session: AsyncSession, user_id: UUID, before: str | None) -> None:
    """`before`: no page shows that one from now on. Its name says nothing of the person."""
    await send_hint(session, HintType.ME, users=[user_id])
    await send_hint(session, HintType.FACE, users=EVERYONE, id=before)


async def find(session: AsyncSession, name: str) -> bytes | None:
    return await session.scalar(select(UserPicture.image).join(User, User.id == UserPicture.user_id).where(User.picture == name))


async def tidy(session: AsyncSession) -> None:
    """At start: where the settings do not offer it (any more), none is kept. Who said no has still said no; after `REFUSED` that
    is everybody of that time who has none."""
    if refused := await session.get(OpsStatus, REFUSED):
        then = (User.created_at <= refused.at, User.picture_from.is_(None), User.picture_asked_at.is_(None))
        await session.execute(update(User).where(*then).values(picture_asked_at=clock.now()))
        await session.delete(refused)
    if not get_settings().profile_pictures:
        await session.execute(delete(UserPicture))
        had = or_(User.picture.is_not(None), User.picture_from.is_not(None))
        await session.execute(update(User).where(had).values(_NONE | {"picture_asked_at": None}))


_NONE: dict[str, Any] = {"picture": None, "picture_from": None}
