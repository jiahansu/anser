"""Section 13: files are temporary. The sweeper removes the bytes when the time is up, the message stays and says so."""

import os
import time

import pytest
from sqlalchemy import func, select

from app import storage
from app.api import shapes
from app.errors import Code
from app.models import File, FileLink, Group, Message, OpLog, User
from app.services import file_facts, files, history
from app.settings import Settings
from app.sweeper import Sweeper
from tests.files.conftest import Shell, stored
from tests.support import FakeClock, TestAgent, World, refused


async def count(world: World, model: type) -> int:
    return await world.do(lambda s: s.scalar(select(func.count()).select_from(model)))


def age(settings: Settings, name: str, seconds: float) -> None:
    """As if it had last been written that long ago."""
    then = time.time() - seconds
    os.utime(settings.file_dir / name, (then, then))


async def test_the_sweeper_removes_what_is_past_its_time(
    shell: Shell, world: World, settings: Settings, fake_clock: FakeClock, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    short = await shell.send(agent, group, b"for an hour", ttl_hours=1, note="short")
    long = await shell.send(agent, group, b"for a day")
    assert (long.expires_at - long.uploaded_at).total_seconds() == 24 * 3600  # type: ignore[operator]
    link = await shell.link(peer, short)
    sweeper = Sweeper(world.db)

    fake_clock.advance(minutes=59)
    assert await sweeper.sweep()
    assert sorted(stored(settings)) == sorted([short.stored_as, long.stored_as])
    assert (await shell.fetch(peer, short)).content == b"for an hour"
    fresh = await shell.link(peer, short)

    # The hour is over. Before the sweeper comes by, nobody gets it any more: not with a link from a minute ago either.
    fake_clock.advance(minutes=1, seconds=1)
    async with refused(Code.FILE_EXPIRED) as told:
        await shell.link(peer, short)
    assert "past its time" in told.error.message and "share it again" in told.error.message
    late = await shell.http.get(fresh)
    assert (late.status_code, late.json()["error"]["code"]) == (410, "FILE_EXPIRED")
    assert (await shell.http.get(link)).status_code == 404
    assert file_facts.for_agents(short)["gone"] == "expired"

    assert await sweeper.sweep()
    gone = await shell.row(short.public_id)
    assert (gone.state, gone.ended_at is not None, gone.sha256, gone.name) == ("expired", True, short.sha256, "report.txt")
    # The bytes are gone, the other file is not touched, and the message stays.
    assert stored(settings) == [long.stored_as]
    assert [m.body for m in await shell.messages()] == ["short", ""]
    page = await world.do(history.group_page_for_agent, peer.id, group.public_id)
    told_then = {entry.view.message.body: entry.view.file for entry in page.items if entry.view.file}
    assert file_facts.for_agents(told_then["short"])["gone"] == "expired" and "gone" not in file_facts.for_agents(told_then[""])
    async with refused(Code.FILE_EXPIRED):
        await shell.link(agent, short)
    assert (await shell.fetch(peer, long)).content == b"for a day"
    log = list(await world.do(lambda s: s.scalars(select(OpLog).where(OpLog.action == "file_expired"))))
    assert [(row.actor_type, row.agent_id, row.group_id, row.detail) for row in log] == [
        ("system", agent.id, group.id, {"file_id": short.public_id, "file_name": "report.txt"})
    ]
    # Once: another round finds nothing to do.
    assert await sweeper.sweep()
    assert await world.do(lambda s: s.scalar(select(func.count()).where(OpLog.action == "file_expired"))) == 1

    fake_clock.advance(hours=23)
    await world.sweep()
    assert stored(settings) == [] and (await shell.row(long.public_id)).state == "expired"
    assert await count(world, Message) >= 2


async def test_an_upload_that_never_came_is_forgotten(
    shell: Shell, world: World, settings: Settings, fake_clock: FakeClock, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    shared = await shell.share(agent, group, b"never sent")
    file = await shell.send(agent, group, b"sent")
    download = await shell.link(peer, file)
    assert await count(world, File) == 2 and await count(world, FileLink) == 3

    # After 15 minutes its link is dead and its room is free; the download link of the other file is over as well.
    fake_clock.advance(minutes=15, seconds=1)
    await files.sweep(world.db)
    assert (await shell.put(shared, b"never sent")).status_code == 404
    assert (await shell.http.get(download)).status_code == 404
    kinds = list(await world.do(lambda s: s.scalars(select(FileLink.kind).order_by(FileLink.id))))
    assert kinds == ["upload", "upload"]
    # An upload that began in time may still be on its way for a while; then the announcement is gone with its link.
    assert await count(world, File) == 2
    fake_clock.advance(hours=1)
    await files.sweep(world.db)
    assert [row.public_id for row in await world.do(lambda s: s.scalars(select(File)))] == [file.public_id]
    assert await count(world, FileLink) == 1
    async with refused(Code.FILE_NOT_FOUND):
        await shell.link(agent, shared.file.public_id)


async def test_what_lies_in_the_store_without_a_file_is_removed(
    shell: Shell, world: World, settings: Settings, fake_clock: FakeClock, ann: User, group: Group, agent: TestAgent
) -> None:
    """After a crash, or a disk that failed to delete: the store ends up with what the table says, and no more."""
    kept = await shell.send(agent, group, b"kept")
    waiting = await shell.share(agent, group, b"on its way")
    await shell.send(agent, group, b"expired", ttl_hours=1)
    deleted = await shell.send(agent, group, b"deleted")
    await world.do(files.delete_by_user, ann, deleted.public_id)
    fake_clock.advance(hours=1, seconds=1)
    async with world.db.transaction() as session:
        assert await files.expire_due(session) == 1
    # Neither was removed from the disk (the process died right after the commit).
    left = {
        "old.part": 2 * 3600,
        f"{waiting.file.stored_as}.abc.part": 10,
        "0123456789abcdef0123456789abcdef": 2 * 3600,
        "fedcba9876543210fedcba9876543210": 10,
    }
    for name, seconds in left.items():
        (settings.file_dir / name).write_bytes(b"left over")
        age(settings, name, seconds)
    assert len(stored(settings)) == 7

    await files.sweep(world.db)
    assert sorted(stored(settings)) == sorted(
        [kept.stored_as, f"{waiting.file.stored_as}.abc.part", "fedcba9876543210fedcba9876543210"]
    )
    # What is young may belong to an upload that is about to finish: it stays until it is old.
    age(settings, "fedcba9876543210fedcba9876543210", 3601)
    age(settings, f"{waiting.file.stored_as}.abc.part", 3601)
    await files.sweep(world.db)
    assert stored(settings) == [kept.stored_as]
    assert (settings.file_dir / kept.stored_as).read_bytes() == b"kept"


async def test_a_disk_that_refuses_keeps_no_file_alive(
    shell: Shell, world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch, fake_clock: FakeClock, group: Group,
    agent: TestAgent, peer: TestAgent,
) -> None:  # fmt: skip
    """The table says what is over; the bytes follow when the disk lets them. The sweeper reports the failure."""
    file = await shell.send(agent, group, b"x", ttl_hours=1)
    fake_clock.advance(hours=1, seconds=1)

    def refuse(self: storage.FileStore, name: str) -> None:
        raise PermissionError(13, "Permission denied")

    with monkeypatch.context() as patch:
        patch.setattr(storage.FileStore, "remove", refuse)
        with pytest.raises(PermissionError):
            await files.sweep(world.db)
    assert (await shell.row(file.public_id)).state == "expired" and stored(settings) == [file.stored_as]
    async with refused(Code.FILE_EXPIRED):
        await shell.link(peer, file)
    await files.sweep(world.db)
    assert stored(settings) == []


async def test_deleted_early(
    shell: Shell, world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch, ann: User, group: Group, agent: TestAgent,
    peer: TestAgent,
) -> None:  # fmt: skip
    bob = await world.user("bob")
    boss = await world.user("boss", admin=True)
    monkeypatch.setattr(settings, "file_agent_quota_mb", 1)
    file = await shell.send(agent, group, b"a" * 900_000, note="oops")
    link = await shell.link(peer, file)
    async with refused(Code.FILE_QUOTA):
        await shell.share(agent, group, size=900_000)
    # Not by somebody else's user, and nobody learns of a file that is not there.
    async with refused(Code.FORBIDDEN):
        await world.do(files.delete_by_user, bob, file.public_id)
    for unknown in ("f-22222222", "nonsense"):
        async with refused(Code.FILE_NOT_FOUND):
            await world.do(files.delete_by_user, boss, unknown)
    assert (await shell.row(file.public_id)).state == "ready"

    gone = await world.do(files.delete_by_user, ann, file.public_id)
    assert (gone.state, gone.ended_by_user_id, gone.stored_as) == ("deleted", ann.id, file.stored_as)
    # At once nobody gets it, also through a link from before; the sweeper clears the disk if the caller did not.
    answer = await shell.http.get(link)
    assert (answer.status_code, answer.json()["error"]["code"], answer.json()["error"]["message"]) == (
        410,
        "FILE_EXPIRED",
        f"File {file.public_id} was deleted early: its bytes are gone. If you still need it, ask the sender to share it again.",
    )
    async with refused(Code.FILE_EXPIRED) as told:
        await shell.link(peer, file)
    assert told.error.data["status"] == "deleted"
    await files.sweep(world.db)
    assert stored(settings) == []
    # The message stays; its room is free again; a second deletion says that it is gone.
    assert [m.body for m in await shell.messages()] == ["oops"]
    await shell.share(agent, group, size=900_000)
    async with refused(Code.FILE_EXPIRED):
        await world.do(files.delete_by_user, ann, file.public_id)
    log = list(await world.do(lambda s: s.scalars(select(OpLog).where(OpLog.action == "file_deleted"))))
    assert [(row.actor_user_id, row.agent_id, row.detail["file_id"]) for row in log] == [(ann.id, agent.id, file.public_id)]

    # Nobody deletes what they do not see: not what is in a private chat of others, whatever they are.
    private = await shell.send(peer, None, b"private", to="user")
    for other in (bob, boss):
        async with refused(Code.FILE_NOT_FOUND):
            await world.do(files.delete_by_user, other, private.public_id)
    assert (await world.do(files.delete_by_user, ann, private.public_id)).ended_by_user_id == ann.id
    # A public agent has no user: its files are deleted by administrators only.
    helper = await world.standing(boss, group)
    public = await shell.send(helper, group, b"public", to=peer.public_id)
    async with refused(Code.FORBIDDEN):
        await world.do(files.delete_by_user, ann, public.public_id)
    await world.do(files.delete_by_user, boss, public.public_id)


async def test_who_deletes_a_file_of_a_private_group(world: World, ann: User) -> None:
    """Whoever sent it, the user of the agent that did, and the group's owner. An administrator in it is one of its people."""
    cat, boss = await world.user("cat"), await world.user("boss", admin=True)
    group = await world.group(ann, "Plans", cat, boss, private=True)
    cats = await world.agent(cat, group, name="cats")
    for by, allowed in ((boss, False), (ann, True), (cat, True)):
        file = await world.file(cats, group)
        [listed] = [m for m in (await world.do(history.group_page, group.id)).items if m.file and m.file.id == file.id]
        [shown] = await world.do(shapes.messages, [listed], by)
        assert shown.file and shown.file.can_delete is allowed, by.display_name
        if allowed:
            await world.do(files.delete_by_user, by, file.public_id)
        else:
            async with refused(Code.FORBIDDEN):
                await world.do(files.delete_by_user, by, file.public_id)


async def test_a_file_whose_time_is_up_cannot_be_deleted(
    shell: Shell, world: World, fake_clock: FakeClock, ann: User, group: Group, agent: TestAgent
) -> None:
    file = await shell.send(agent, group, b"x", ttl_hours=2)
    fake_clock.advance(hours=2, seconds=1)
    async with refused(Code.FILE_EXPIRED) as told:
        await world.do(files.delete_by_user, ann, file.public_id)
    assert told.error.data["status"] == "expired"
    await files.sweep(world.db)
    assert (await shell.row(file.public_id)).state == "expired"
