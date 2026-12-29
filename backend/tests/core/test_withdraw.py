"""An account that an administrator prepared and that nobody used is withdrawn (services/users.py, `withdraw`)."""

import asyncio
from typing import Any

import pytest
from sqlalchemy import func, select

from app.errors import Code
from app.models import Group, GroupInvitation, GroupPerson, OpLog, User, UserIdentity, UserRead
from app.services import domains, group_people, messages, questions, users
from app.settings import Settings
from tests.support import World, refused

PIA = "pia@example.com"


@pytest.fixture(autouse=True)
def dev(settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "dev_login", True)


@pytest.fixture
async def boss(world: World) -> User:
    return await world.user("boss", admin=True)


@pytest.fixture
async def pia(world: World, boss: User) -> User:
    return await world.do(users.add, boss.id, PIA)


async def there(world: World, email: str = PIA) -> User | None:
    return await world.do(lambda s: s.scalar(select(User).where(User.email == email)))


async def offered(world: World, user: User) -> bool:
    """What the page's list says."""
    return users.withdrawable(await world.reload(user), (await world.do(users.ways_of, [user.id]))[user.id])


async def people_of(world: World, group: Group) -> tuple[set[Any], list[str]]:
    """Who is in it, and which addresses are invited."""
    inside = await world.do(lambda s: s.scalars(select(GroupPerson.user_id).where(GroupPerson.group_id == group.id)))
    waiting = await world.do(lambda s: s.scalars(select(GroupInvitation.email).where(GroupInvitation.group_id == group.id)))
    return set(inside), list(waiting)


@pytest.mark.parametrize("disabled", [False, True], ids=["active", "disabled"])
@pytest.mark.parametrize("admin", [False, True], ids=["user", "admin"])
async def test_as_though_it_had_not_been_prepared(world: World, boss: User, disabled: bool, admin: bool) -> None:
    pia = await world.do(users.add, boss.id, PIA, is_admin=admin)
    if disabled:
        await world.do(users.decide, boss.id, pia.id, "disable")
    assert await offered(world, pia)
    await world.do(users.withdraw, boss.id, pia.id)
    assert await there(world) is None
    # The log still says of whom each entry was.
    rows = (
        await world.do(lambda s: s.scalars(select(OpLog).where(OpLog.detail["email"].astext == PIA).order_by(OpLog.id)))
    ).all()
    done = ["user_added", *["admin_granted"] * admin, *["user_disabled"] * disabled, "user_withdrawn"]
    assert [(row.action, row.actor_user_id, row.user_id) for row in rows] == [(action, boss.id, None) for action in done]
    # Whoever comes with the address asks like everybody, and the address can be prepared again.
    again = await world.do(users.sign_in_dev, PIA)
    assert (again.status, again.is_admin) == ("pending", False) and again.id != pia.id


async def test_not_one_that_somebody_signed_in_with(world: World, boss: User, pia: User) -> None:
    await world.do(users.sign_in_dev, PIA)
    assert not await offered(world, pia)
    for _ in ("active", "disabled"):
        async with refused(Code.ACCOUNT_USED):
            await world.do(users.withdraw, boss.id, pia.id)
        await world.do(users.decide, boss.id, pia.id, "disable")
    assert await there(world)


async def test_nor_one_with_a_way_to_sign_in(world: World, boss: User, pia: User) -> None:
    async with world.db.transaction() as session:
        session.add(UserIdentity(user_id=pia.id, tid="t", oid="o"))
    assert not await offered(world, pia)
    async with refused(Code.ACCOUNT_USED):
        await world.do(users.withdraw, boss.id, pia.id)


async def test_nor_the_one_of_the_settings(world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    await world.do(users.seed_admin)
    first = await there(world, "admin@example.com")
    assert first
    boss = await world.user("boss", admin=True)
    for decision in (None, "disable", "enable"):
        # Also when an administrator has decided about it since: the next start would bring it back.
        if decision:
            await world.do(users.decide, boss.id, first.id, decision)
        assert not await offered(world, first)
        async with refused(Code.FORBIDDEN):
            await world.do(users.withdraw, boss.id, first.id)
    # Nor one that an administrator prepared first, and the settings name now.
    pia = await world.do(users.add, boss.id, PIA)
    monkeypatch.setattr(settings, "admin_email", PIA)
    async with refused(Code.FORBIDDEN):
        await world.do(users.withdraw, boss.id, pia.id)


async def test_by_administrators_only(world: World, boss: User, pia: User) -> None:
    ann = await world.user("ann")
    async with refused(Code.FORBIDDEN):
        await world.do(users.withdraw, ann.id, pia.id)
    await world.do(users.withdraw, boss.id, pia.id)
    async with refused(Code.USER_NOT_FOUND):
        await world.do(users.withdraw, boss.id, pia.id)


@pytest.mark.parametrize("asked", [False, True], ids=["written to", "asked"])
async def test_what_somebody_wrote_to_it_stays(world: World, boss: User, pia: User, asked: bool) -> None:
    """A public agent may write to every active user. All stays as it was, also the group."""
    helper = await world.standing(boss)
    group = await world.group(boss, "Alpha", private=True)
    await world.invite(boss, group, pia)
    if asked:
        await world.do(questions.ask, helper.id, "Tea?", to=PIA)
    else:
        await world.send(helper, None, "Hello Pia", to=PIA)
    async with refused(Code.ACCOUNT_USED):
        await world.do(users.withdraw, boss.id, pia.id)
    now = await world.reload(pia)
    assert now.status == "active" and await people_of(world, group) == ({boss.id, pia.id}, [])


async def test_an_approved_domain_lets_the_person_in_afterwards(world: World, boss: User, pia: User) -> None:
    """The page says so before: only the disabled account kept the person out."""
    group = await world.group(boss, "Alpha", private=True)
    await world.invite(boss, group, pia)
    await world.do(domains.add, boss.id, "example.com")
    await world.do(users.decide, boss.id, pia.id, "disable")
    await world.do(users.withdraw, boss.id, pia.id)
    came = await world.do(users.sign_in_dev, PIA)
    assert (came.status, came.id != pia.id) == ("active", True)
    assert await people_of(world, group) == ({boss.id, came.id}, [])


@pytest.mark.parametrize("disabled", [False, True], ids=["active", "disabled"])
async def test_its_places_are_invitations_again(world: World, boss: User, disabled: bool) -> None:
    ann = await world.user("ann")
    before, after, gone = [await world.group(ann, name, private=True) for name in ("Before", "After", "Gone")]
    await world.do(group_people.invite, ann.id, before.public_id, PIA)
    pia = await world.do(users.add, boss.id, PIA)
    for group in (after, gone):
        await world.invite(ann, group, pia)
    assert await people_of(world, before) == ({ann.id, pia.id}, [])
    async with world.db.transaction() as session:
        (await session.get_one(Group, gone.id)).deleted_at = pia.created_at
    if disabled:
        await world.do(users.decide, boss.id, pia.id, "disable")
    await world.do(users.withdraw, boss.id, pia.id)
    for group in (before, after):
        assert await people_of(world, group) == ({ann.id}, [PIA])
        last = await world.do(lambda s, g=group: s.scalar(select(OpLog).where(OpLog.group_id == g.id).order_by(OpLog.id.desc())))
        assert (last.action, last.actor_type, last.user_id) == ("person_removed", "system", None)
        assert last.detail == {
            "name": "pia",
            "reason": "withdrawn",
        }  # `restore` leaves it out: the withdrawal is to be done again
    assert await people_of(world, gone) == ({ann.id}, [])
    assert not await world.do(lambda s: s.scalar(select(func.count()).where(UserRead.user_id == pia.id)))
    # The real one comes, is let in, and is where the owners wanted them.
    came = await world.do(users.sign_in_dev, PIA)
    await world.do(users.decide, boss.id, came.id, "approve")
    assert await people_of(world, after) == ({ann.id, came.id}, [])


@pytest.mark.parametrize("private", [True, False], ids=["private", "public"])
async def test_a_group_that_was_handed_to_it(world: World, boss: User, pia: User, private: bool) -> None:
    ann = await world.user("ann")
    group = await world.group(ann, "Alpha", private=True)
    await world.invite(ann, group, pia)
    if not private:
        await world.do(group_people.set_public, ann.id, group.public_id, True)
    await world.do(group_people.hand_over, ann.id, group.public_id, pia.id)
    await world.do(users.withdraw, boss.id, pia.id)
    assert (await world.reload(group)).owner_id == ann.id
    assert await people_of(world, group) == ({ann.id}, [PIA])


async def test_a_group_with_nobody_else_in_it(world: World, boss: User, pia: User) -> None:
    """It waits, and whoever comes in next has it."""
    ann = await world.user("ann")
    group = await world.group(ann, "Alpha", private=True)
    await world.invite(ann, group, pia)
    await world.do(group_people.hand_over, ann.id, group.public_id, pia.id)
    await world.do(group_people.remove, ann.id, group.public_id, ann.id)
    await world.do(users.withdraw, boss.id, pia.id)
    assert (await world.reload(group)).owner_id is None and await people_of(world, group) == (set(), [PIA])
    await world.sweep()
    came = await world.do(users.add, boss.id, PIA)
    await world.sweep()
    assert (await world.reload(group)).owner_id == came.id


@pytest.mark.parametrize("first", ["sign-in", "withdrawal"])
async def test_somebody_signs_in_at_the_same_moment(world: World, boss: User, pia: User, first: str) -> None:
    calls = {"sign-in": (users.sign_in_dev, PIA), "withdrawal": (users.withdraw, boss.id, pia.id)}
    action, *given = calls.pop(first)
    [(other, *theirs)] = calls.values()
    async with world.db.transaction() as session:
        await action(session, *given)
        late = asyncio.create_task(world.do(other, *theirs))
        await world.somebody_waits_for_a_lock()
    end = (await asyncio.gather(late, return_exceptions=True))[0]
    found = await there(world)
    assert found
    if first == "sign-in":
        assert getattr(end, "code", None) == Code.ACCOUNT_USED and (found.id, found.status) == (pia.id, "active")
    else:
        assert found.id != pia.id and found.status == "pending"


@pytest.mark.parametrize("first", ["message", "withdrawal"])
async def test_somebody_writes_at_the_same_moment(world: World, boss: User, pia: User, first: str) -> None:
    """Whichever was first counts; never a message to nobody."""
    helper = await world.standing(boss)
    async with world.db.transaction() as session:
        if first == "message":
            await messages.send_by_agent(session, helper.id, group_ref=None, text="Hello Pia", to=PIA)
            late = asyncio.create_task(world.do(users.withdraw, boss.id, pia.id))
        else:
            await users.withdraw(session, boss.id, pia.id)
            late = asyncio.create_task(world.send(helper, None, "Hello Pia", to=PIA))
        await world.somebody_waits_for_a_lock()
    end = (await asyncio.gather(late, return_exceptions=True))[0]
    assert isinstance(end, Exception)
    assert bool(await there(world)) == (first == "message")
    if first == "message":
        assert getattr(end, "code", None) == Code.ACCOUNT_USED
