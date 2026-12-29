"""What becomes of a group when nobody decides it: after a restore, without an owner whose account is active, and with an agent
in it that should not be there."""

import logging
from uuid import UUID

import pytest
from sqlalchemy import insert, select, update

from app import clock
from app.models import DeliveryState, Group, GroupPerson, Membership, OpsStatus, Question, User, UserStatus
from app.services import (
    first_people,
    group_people,
    groups,
    inbox,
    members,
    messages,
    oplog,
    questions,
    sharing,
    upkeep,
    users,
)
from tests.api.conftest import OpenBrowser
from tests.api.test_people import events, here, names, told
from tests.support import FakeClock, World, page_event


@pytest.fixture
async def ann(world: World) -> User:
    return await world.user("ann")


@pytest.fixture
async def boss(world: World) -> User:
    return await world.user("boss", admin=True)


async def loaded(world: World, *groups: Group) -> None:
    """What deploy/host.sh does to a dump in which these groups are public (tests/core/test_restore.py)."""
    async with world.db.transaction() as session:
        await session.execute(update(Group).where(Group.id.in_([one.id for one in groups])).values(public=False))
        session.add(OpsStatus(name=first_people.SHUT, at=clock.now(), detail={"groups": [one.public_id for one in groups]}))


async def owner(world: World, group: Group) -> str | None:
    async with world.db.transaction() as session:
        return await session.scalar(select(User.display_name).join(Group, Group.owner_id == User.id).where(Group.id == group.id))


async def test_after_a_restore_a_group_is_shut_for_agents_too(
    browser: OpenBrowser, world: World, ann: User, boss: User, caplog: pytest.LogCaptureFixture
) -> None:
    """As if its owner had made it private, before anything is served. But nobody has looked at who would read along: an agent
    of somebody outside goes, and the owner may bring it in again."""
    group = await world.group(ann, "Plans")
    gid = group.public_id
    bob, cat, dan, eve = [await world.user(name) for name in ("bob", "cat", "dan", "eve")]
    anns, bobs, dans, left = [await world.agent(user, group, name=f"{user.display_name}s") for user in (ann, bob, dan, eve)]
    guest = await world.agent(eve, await world.group(eve, "Open"), name="guest")
    await world.publish(eve, guest)
    await world.do(sharing.add_to_group, bob.id, gid, guest.public_id)
    await world.do(messages.send_by_user, cat.id, gid, "hello")
    # Dan was shut out before the dump, Eve's own agent left by itself with something unread.
    await world.do(group_people.remove, ann.id, gid, dan.id)
    asked = await world.do(questions.ask, anns.id, "Which?", group_ref=gid)
    async with world.db.transaction() as session:
        await session.execute(update(Question).where(Question.id == asked.id).values(user_id=dan.id))
    for agent in (anns, bobs, dans, guest):
        await world.drain(agent)
    await world.do(sharing.take_out, ann.id, gid, guest.public_id)
    await world.do(sharing.add_to_group, bob.id, gid, guest.public_id)
    async with world.db.transaction() as session:
        await session.execute(update(Membership).where(Membership.agent_id == left.id).values(status="left"))
    await loaded(world, group)
    with caplog.at_level(logging.INFO):
        assert await first_people.finish_restore(world.db) == 1
    assert "groups shut after a restore: 1" in caplog.text

    mine = await browser(ann)
    assert await names(mine, group) == ["Ann", "Bob", "Cat"]
    assert await here(world, group) == {"Anns", "Bobs"}
    for agent in (dans, guest):
        assert ("kicked", "out") in await told(world, agent)
    assert await world.do(inbox.unread, left.id) == inbox.Unread(0, 0)
    (said,) = [item.text for item in await world.drain(bobs) if "is private from now on: a backup was loaded" in item.text]
    assert "This group is private: elsewhere tell nothing of it" in said
    # The group reads which one went, and why.
    *lines, last = await events(mine, group)
    assert page_event("kicked", group="Plans", agent="guest", reason="out") in lines
    assert last == page_event("group_made_private", group="Plans", reason="restored")
    async with world.db.transaction() as session:
        assert await session.scalar(select(Question.status).where(Question.id == asked.id)) == "closed"
        assert await session.get(OpsStatus, first_people.SHUT) is None
    # Once, and nothing is left to do.
    assert await first_people.finish_restore(world.db) == 0
    await world.do(sharing.add_to_group, ann.id, gid, guest.public_id)
    await upkeep.run_all(world.db)
    assert await here(world, group) == {"Anns", "Bobs", "guest"}


async def test_after_a_restore_with_an_owner_whose_account_is_disabled(
    browser: OpenBrowser, world: World, ann: User, boss: User
) -> None:
    """Neither lost to those who used it, nor swept away because nobody was in it."""
    used, unused = await world.group(ann, "Used"), await world.group(ann, "Unused")
    cat = await world.user("cat")
    await world.do(users.decide, boss.id, ann.id, "disable")
    await world.do(messages.send_by_user, cat.id, used.public_id, "hello")
    async with world.db.transaction() as session:
        # It is long ago for all of them.
        for table in (User, Group):
            await session.execute(update(table).values(created_at=clock.now() - group_people._KEPT * 3))
        await session.execute(update(User).values(decided_at=clock.now() - group_people._KEPT * 3))
    await loaded(world, used, unused)
    assert await first_people.finish_restore(world.db) == 2
    assert await owner(world, used) == "Cat"
    await upkeep.run_all(world.db)
    assert (await world.reload(unused)).deleted_at is None
    # What nobody took over is Ann's again when the account is.
    await world.do(users.decide, boss.id, ann.id, "enable")
    found = (await (await browser(ann)).get("/groups"))["items"]
    assert {one["name"]: one["owner"]["name"] for one in found} == {"Unused": "Ann", "Used": "Cat"}


@pytest.mark.parametrize("how", ["invited", "enabled", "writes", "brings an agent in"])
async def test_somebody_takes_over_a_group_without_owner(
    browser: OpenBrowser, world: World, ann: User, boss: User, how: str
) -> None:
    """Else nobody could invite, resume or hand it over for ever."""
    public = how in ("writes", "brings an agent in")
    cat = await world.user("cat", status=UserStatus.PENDING if how == "invited" else UserStatus.ACTIVE)
    group = await world.group(ann, "Plans", *([cat] if how == "enabled" else []), private=not public)
    if how == "invited":
        await world.invite(ann, group, cat)
    if how == "enabled":
        await world.do(users.decide, boss.id, cat.id, "disable")
    await world.do(users.decide, boss.id, ann.id, "disable")
    await upkeep.run_all(world.db)
    assert await owner(world, group) == "Ann"
    if how in ("invited", "enabled"):
        await world.do(users.decide, boss.id, cat.id, "approve" if how == "invited" else "enable")
    elif how == "writes":
        await world.do(messages.send_by_user, cat.id, group.public_id, "hello")
    else:
        await world.agent(cat, group, name="cats")
    await upkeep.run_all(world.db)
    page = await browser(cat)
    assert (await page.get(f"/groups/{group.public_id}"))["owner"]["name"] == "Cat"
    last = [one for one in await events(page, group) if one["type"] == "owner_set"]
    assert last == [page_event("owner_set", group="Plans", person="Cat", reason="disabled")]
    # Whose account is back later is in it, and no more than that.
    await world.do(users.decide, boss.id, ann.id, "enable")
    await upkeep.run_all(world.db)
    assert await owner(world, group) == "Cat"


async def test_whoever_was_removed_stays_out(browser: OpenBrowser, world: World, ann: User) -> None:
    """Of a public group: the list says who would be in it. It keeps to what the owner did, until that person comes back."""
    group = await world.group(ann, "Plans")
    gid = group.public_id
    cat, dan = await world.user("cat"), await world.user("dan")
    mine = await browser(ann)
    for user in (cat, dan):
        await world.do(messages.send_by_user, user.id, gid, "hello")
    dans = await world.agent(dan, group, name="dans")
    assert await names(mine, group) == ["Ann", "Cat", "Dan"]
    await mine.delete(f"/groups/{gid}/people/{dan.id}")
    # Somebody goes without being asked to.
    await (await browser(cat)).delete(f"/groups/{gid}/people/{cat.id}")
    assert await names(mine, group) == ["Ann"]
    await mine.refused(404, "PERSON_NOT_FOUND", "DELETE", f"/groups/{gid}/people/{dan.id}")
    # A public group is still everybody's.
    await world.do(messages.send_by_user, cat.id, gid, "here again")
    assert await names(mine, group) == ["Ann", "Cat"]
    await mine.patch(f"/groups/{gid}", {"public": False})
    assert await names(mine, group) == ["Ann", "Cat"] and await here(world, group) == set()
    assert ("kicked", "out") in await told(world, dans)


@pytest.mark.parametrize("how", ["removed", "left"])
@pytest.mark.parametrize("by", ["owner", "restore"])
async def test_who_is_out_does_not_read_on_through_a_public_agent(
    browser: OpenBrowser, world: World, ann: User, how: str, by: str
) -> None:
    """The owner of a public group sees which agents would stay though their user is not in it, and whose."""
    group = await world.group(ann, "Plans")
    gid = group.public_id
    bob, dan, eve = [await world.user(name) for name in ("bob", "dan", "eve")]
    agents = {}
    for user in (dan, eve):
        agents[user.id] = await world.agent(user, await world.group(user, "Open"), name=f"{user.display_name}s")
        await world.publish(user, agents[user.id])
        await world.do(sharing.add_to_group, bob.id, gid, agents[user.id].public_id)
    await world.do(messages.send_by_user, dan.id, gid, "hello")
    mine = await browser(ann)
    eves, dans = agents[eve.id], agents[dan.id]
    assert (await mine.get(f"/groups/{gid}"))["guests"] == [eves.public_id]
    await (mine if how == "removed" else await browser(dan)).delete(f"/groups/{gid}/people/{dan.id}")
    assert (await mine.get(f"/groups/{gid}"))["guests"] == [eves.public_id]
    assert (await (await browser(bob)).get(f"/groups/{gid}"))["guests"] is None
    assert await here(world, group) == {"Dans", "Eves"}
    if by == "owner":
        await mine.patch(f"/groups/{gid}", {"public": False})
    else:
        await loaded(world, group)
        await first_people.finish_restore(world.db)
    # After a restore nobody has looked at the list.
    assert await here(world, group) == ({"Eves"} if by == "owner" else set())
    assert ("kicked", "out") in await told(world, dans)
    assert (await mine.get(f"/groups/{gid}"))["guests"] is None


async def test_who_is_out_and_whose_agent_somebody_brings_in_after_that(browser: OpenBrowser, world: World, ann: User) -> None:
    group = await world.group(ann, "Plans")
    gid = group.public_id
    dan = await world.user("dan")
    dans = await world.agent(dan, await world.group(dan, "Open"), name="dans")
    await world.publish(dan, dans)
    await world.do(messages.send_by_user, dan.id, gid, "hello")
    mine = await browser(ann)
    await mine.delete(f"/groups/{gid}/people/{dan.id}")
    await world.do(sharing.add_to_group, ann.id, gid, dans.public_id)
    assert (await mine.get(f"/groups/{gid}"))["guests"] == [dans.public_id]
    await mine.patch(f"/groups/{gid}", {"public": False})
    assert await here(world, group) == {"dans"}


async def test_an_agent_without_a_session_whose_users_account_ended(
    browser: OpenBrowser, world: World, ann: User, boss: User
) -> None:
    """It goes on for everybody, and stays: its user is named, though the account is among nobody's people."""
    group = await world.group(ann, "Plans")
    gid = group.public_id
    other = await world.user("other", admin=True)
    helper = await world.standing(other, group, name="helper")
    await world.do(messages.send_by_user, other.id, gid, "hello")
    await world.do(users.decide, boss.id, other.id, "disable")
    mine = await browser(ann)
    shown = await mine.get(f"/groups/{gid}")
    assert ([one["name"] for one in shown["people"]], shown["guests"]) == (["Ann"], [helper.public_id])
    await mine.patch(f"/groups/{gid}", {"public": False})
    assert await here(world, group) == {"helper"}
    # The list was all: once enabled, the owner invites again.
    await world.do(users.decide, boss.id, other.id, "enable")
    await (await browser(other)).refused(404, "GROUP_NOT_FOUND", "GET", f"/groups/{gid}")
    assert await names(mine, group) == ["Ann"]


async def test_whoever_was_in_it_before_and_is_disabled_now_has_no_place_either(
    browser: OpenBrowser, world: World, ann: User, boss: User
) -> None:
    group = await world.group(ann, "Plans", private=True)
    gid = group.public_id
    bob = await world.user("bob")
    await world.invite(ann, group, bob)
    mine = await browser(ann)
    await mine.patch(f"/groups/{gid}", {"public": True})
    await world.do(users.decide, boss.id, bob.id, "disable")
    assert await names(mine, group) == ["Ann"]
    await mine.patch(f"/groups/{gid}", {"public": False})
    await world.do(users.decide, boss.id, bob.id, "enable")
    await (await browser(bob)).refused(404, "GROUP_NOT_FOUND", "GET", f"/groups/{gid}")


async def test_who_reads_the_record_of_a_deleted_group_after_a_restore(browser: OpenBrowser, world: World, ann: User) -> None:
    group = await world.group(ann, "Plans")
    gid = group.public_id
    bob, cat, dan = [await world.user(name) for name in ("bob", "cat", "dan")]
    bobs = await world.agent(bob, group, name="bobs")
    await world.do(messages.send_by_user, cat.id, gid, "hello")
    await world.do(members.leave, bobs.id, gid)
    await world.do(groups.delete, oplog.by_user(ann.id), gid)
    assert [row for row in await world.inbox_rows(bobs) if row.state == DeliveryState.PENDING]
    await loaded(world, group)
    await first_people.finish_restore(world.db)
    # Of a private group nothing waits that can never be given.
    assert not [row for row in await world.inbox_rows(bobs) if row.state == DeliveryState.PENDING]
    for user in (ann, bob, cat):
        assert (await (await browser(user)).get(f"/groups/{gid}/messages"))["items"]
    await (await browser(dan)).refused(404, "GROUP_NOT_FOUND", "GET", f"/groups/{gid}")


async def test_after_a_restore_the_month_begins_anew(world: World, ann: User, boss: User, fake_clock: FakeClock) -> None:
    """The dump is old: in it nobody has been there for weeks, and whoever loads it cannot enable an account at once."""
    group = await world.group(ann, "Plans", private=True)
    await world.do(users.decide, boss.id, ann.id, "disable")
    fake_clock.advance(days=31)
    await loaded(world)
    await first_people.finish_restore(world.db)
    await upkeep.run_all(world.db)
    assert (await world.reload(group)).deleted_at is None
    fake_clock.advance(days=31)
    await upkeep.run_all(world.db)
    assert (await world.reload(group)).deleted_at


@pytest.mark.parametrize("was", ["public", "private"])
async def test_the_agent_of_somebody_inside_is_theirs_whoever_brought_it_in(
    world: World, ann: User, boss: User, was: str
) -> None:
    """The owner's account ends: the next owner's own agent stays."""
    group = await world.group(ann, "Plans", private=was == "private")
    gid = group.public_id
    bob, cat = await world.user("bob"), await world.user("cat")
    bobs = await world.agent(bob, await world.group(bob, "Open"), name="bobs")
    await world.publish(bob, bobs)
    if was == "private":
        await world.do(group_people.invite, ann.id, gid, bob.email)
        await world.do(sharing.add_to_group, ann.id, gid, bobs.public_id)
    else:
        await world.do(messages.send_by_user, bob.id, gid, "hello")
        await world.do(sharing.add_to_group, cat.id, gid, bobs.public_id)
        await world.do(users.decide, boss.id, cat.id, "disable")
        await world.do(group_people.set_public, ann.id, gid, False)
    await world.do(users.decide, boss.id, ann.id, "disable")
    assert await owner(world, group) == "Bob" and await here(world, group) == {"bobs"}


async def test_an_agent_that_leaves_while_the_group_turns_private(
    world: World, ann: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    """With mail that nobody saw when the agents to lock were read."""
    group = await world.group(ann, "Plans")
    cat = await world.user("cat")
    cats, anns = await world.agent(cat, group, name="cats"), await world.agent(ann, group, name="anns")
    await world.send(anns, group, "one")
    async with world.db.transaction() as session:
        await session.execute(update(Membership).where(Membership.agent_id == cats.id).values(status="left"))

    async def nobody(*_: object) -> set[UUID]:
        return set()

    monkeypatch.setattr(group_people, "beside", nobody)
    await world.do(group_people.set_public, ann.id, group.public_id, False)
    assert [row.state for row in await world.inbox_rows(cats) if row.state != "acked"] == []


async def test_an_agent_that_had_left_keeps_nothing_unread(world: World, ann: User) -> None:
    group = await world.group(ann, "Plans")
    cat = await world.user("cat")
    cats, anns = await world.agent(cat, group, name="cats"), await world.agent(ann, group, name="anns")
    await world.send(anns, group, "one")
    await world.take(cats)
    await world.send(anns, group, "two")
    async with world.db.transaction() as session:
        await session.execute(update(Membership).where(Membership.agent_id == cats.id).values(status="left"))
    assert await world.do(inbox.unread, cats.id) == inbox.Unread(1, 1)
    await world.do(group_people.set_public, ann.id, group.public_id, False)
    assert await world.do(inbox.unread, cats.id) == inbox.Unread(0, 0)
    assert [row.state for row in await world.inbox_rows(cats) if row.state != "acked"] == []


async def test_an_outsiders_agent_is_put_out_however_it_came(world: World, ann: User, caplog: pytest.LogCaptureFixture) -> None:
    """No way leads there. If one does, the log says so and it ends with the next round."""
    group = await world.group(ann, "Plans", private=True)
    bob = await world.user("bob")
    bobs = await world.agent(bob, await world.group(bob, "Open"), name="bobs")
    async with world.db.transaction() as session:
        await session.execute(
            insert(Membership).values(
                group_id=group.id, agent_id=bobs.id, user_id=bob.id, name="bobs", status="active", joined_at=clock.now()
            )
        )
    await upkeep.run_all(world.db)
    assert "its user is not in" in caplog.text
    assert await here(world, group) == set() and ("kicked", "out") in await told(world, bobs)
    caplog.clear()
    await upkeep.run_all(world.db)
    assert "its user is not in" not in caplog.text


async def test_after_the_first_start_a_group_of_nobody_waits_a_month(
    world: World, ann: User, boss: User, fake_clock: FakeClock
) -> None:
    """Its people were decided on long before there were any."""
    group = await world.group(ann, "Plans", private=True)
    await world.do(users.decide, boss.id, ann.id, "disable")
    fake_clock.advance(days=90)
    async with world.db.transaction() as session:
        await session.merge(OpsStatus(name=first_people.MARKER, at=clock.now(), detail={}))
        assert await session.get(GroupPerson, (group.id, ann.id))
    await upkeep.run_all(world.db)
    assert (await world.reload(group)).deleted_at is None
    fake_clock.advance(days=31)
    await upkeep.run_all(world.db)
    assert (await world.reload(group)).deleted_at
