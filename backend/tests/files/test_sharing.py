"""Section 13: what an agent may announce, and that the file message takes the way of any message (sections 2 and 4)."""

import asyncio
from types import SimpleNamespace

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select

from app.errors import Code
from app.models import File, Group, OpLog, User
from app.services import checks, files, groups, key_file, members, messages, standing
from app.settings import Settings
from tests.files.conftest import Shell, digest, stored
from tests.support import FakeClock, TestAgent, World, refused

MB = 1024 * 1024


async def count(world: World, model: type) -> int:
    return await world.do(lambda s: s.scalar(select(func.count()).select_from(model)))


async def test_announce_upload_and_the_message(
    shell: Shell, world: World, settings: Settings, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    data = b"quarterly numbers\n" * 100
    shared = await shell.share(agent, group, data, name="report.txt", note="The numbers you asked for.")
    assert shared.file.public_id.startswith("f-") and len(shared.file.public_id) == 10
    assert shared.upload_url.startswith("http://localhost:8000/files/up/") and shared.group and shared.group.id == group.id
    # Nothing is shared before the bytes are there: no message, nothing in anybody's inbox.
    assert await shell.messages() == [] and not (await world.take(peer)).items

    answer = await shell.put(shared, data)
    assert answer.status_code == 201 and answer.headers["cache-control"] == "no-store"
    said = answer.json()
    assert said.keys() == {"shared", "file_id", "name", "size", "sha256", "expires_at", "agents_reached", "message"}
    assert (said["shared"], said["file_id"], said["size"], said["agents_reached"]) == (True, shared.file.public_id, len(data), 1)
    assert said["sha256"] == digest(data) and "get_file" in said["message"]

    # One message of kind `file`, to that audience, with the facts of section 13; the note is its text.
    [item] = (await world.take(peer)).items
    assert (item.kind, item.audience, item.to, item.text) == ("file", "group", None, "The numbers you asked for.")
    assert item.sender.id == agent.public_id and item.group_id == group.public_id
    file = await shell.row(shared.file.public_id)
    assert item.file == {
        "file_id": file.public_id,
        "name": "report.txt",
        "size": len(data),
        "expires_at": file.expires_at,
    }
    assert file.state == "ready" and file.expires_at and file.uploaded_at
    assert (file.expires_at - file.uploaded_at).total_seconds() == settings.file_ttl_hours * 3600
    # The sender does not get its own message.
    assert not (await world.take(agent)).items
    # On the disk: one file, under a random name, never the given one.
    assert stored(settings) == [file.stored_as] and "report" not in file.stored_as and len(file.stored_as) == 32
    assert (settings.file_dir / file.stored_as).read_bytes() == data
    # The receiver fetches it.
    got = await shell.fetch(peer, file)
    assert got.status_code == 200 and got.content == data
    log = list(await world.do(lambda s: s.scalars(select(OpLog).where(OpLog.action.like("file_%")).order_by(OpLog.id))))
    assert [(row.action, row.actor_agent_id, row.agent_id, row.group_id) for row in log] == [
        ("file_shared", agent.id, agent.id, group.id),
        ("file_downloaded", peer.id, agent.id, group.id),
    ]
    assert log[0].detail == {"file_id": file.public_id, "file_name": "report.txt"}
    assert log[1].detail == {"file_id": file.public_id, "file_name": "report.txt", "via": "link"}


@pytest.mark.parametrize(
    "name",
    [
        ".env",
        ".env.production",
        ".ENV.local",
        "server.pem",
        "private.KEY",
        "cert.p12",
        "id_rsa",
        "id_rsa.pub",
        "credentials.json",
        "Credentials",
        "/home/me/.aws/credentials",
        "C:\\Users\\me\\.ssh\\id_ed25519",
        "backup/site.pfx",
        # The key files of this hub, also packed up, and whatever lies beside them.
        ".anser/k7q4m2x9bx6t/agent.key",
        "/work/app/.anser",
        ".Anser.zip",
        "C:\\work\\.anser\\notes.txt",
        # Until 2026-12-29 they lay there, and may still.
        f"{key_file.EARLIER}/k7q4m2x9bx6t/agent.key",
        f"/work/app/{key_file.EARLIER}",
        f"{key_file.EARLIER.title()}.zip",
    ],
)
async def test_a_name_that_looks_like_a_secret(shell: Shell, world: World, group: Group, agent: TestAgent, name: str) -> None:
    async with refused(Code.LOOKS_LIKE_SECRET) as told:
        await shell.share(agent, group, name=name)
    assert "ask your user" in told.error.message
    assert await count(world, File) == 0


async def test_names(shell: Shell, world: World, group: Group, agent: TestAgent) -> None:
    # Base name only, whichever way paths are written; what cannot be seen is removed.
    for given, kept in (
        ("/tmp/build/out.tar.gz", "out.tar.gz"),
        ("C:\\work\\結果.csv", "結果.csv"),
        ("../../etc/notes.txt", "notes.txt"),
        ("  spaced name.txt ", "spaced name.txt"),
        ("line\nbreak\x07.txt", "linebreak.txt"),
        ("zero\u200bwidth\u202e.txt", "zerowidth.txt"),
        ("x" * 120, "x" * 120),
        ("environment.md", "environment.md"),
        ("keynote.txt", "keynote.txt"),
    ):
        assert (await shell.share(agent, group, name=given)).file.name == kept, given
    for bad in ("", "   ", "/", "dir/", "..", "x" * 121, "\x00\x01"):
        async with refused(Code.INVALID_INPUT) as told:
            await shell.share(agent, group, name=bad)
        assert told.error.data["field"] == "name", bad
    # A key or a link in a name is refused like in a text.
    async with refused(Code.SECRET_IN_MESSAGE):
        await shell.share(agent, group, name=f"{agent.key}.txt")


async def test_sizes_hashes_and_lifetimes(shell: Shell, group: Group, agent: TestAgent, settings: Settings) -> None:
    limit = settings.file_max_mb * MB
    assert settings.file_max_mb == 50 and settings.file_ttl_hours == 24
    assert (await shell.share(agent, group, size=limit)).file.size == limit
    async with refused(Code.FILE_TOO_LARGE) as told:
        await shell.share(agent, group, size=limit + 1)
    assert told.error.data == {"limit": limit, "size": limit + 1} and "50 MB" in told.error.message
    for size in (0, -5):
        async with refused(Code.INVALID_INPUT):
            await shell.share(agent, group, size=size)
    for wrong in ("abc", "g" * 64, "0" * 63, "0" * 65):
        async with refused(Code.INVALID_INPUT) as told:
            await shell.share(agent, group, sha256=wrong)
        assert told.error.data["field"] == "sha256"
    assert (await shell.share(agent, group, sha256=f"  {'AB' * 32} ")).file.sha256 == "ab" * 32
    assert (await shell.share(agent, group)).file.ttl_hours == 24
    assert (await shell.share(agent, group, ttl_hours=1)).file.ttl_hours == 1
    for hours in (0, 25, -1):
        async with refused(Code.INVALID_INPUT) as told:
            await shell.share(agent, group, ttl_hours=hours)
        assert told.error.data["field"] == "ttl_hours"


def test_the_limit_cannot_pass_cloudflares(monkeypatch: pytest.MonkeyPatch) -> None:
    """Cloudflare refuses request bodies over 100 MB on its smaller plans."""
    monkeypatch.setenv("ANSER_FILE_MAX_MB", "95")
    assert Settings().file_max_mb == 95  # type: ignore[call-arg]
    monkeypatch.setenv("ANSER_FILE_MAX_MB", "96")
    with pytest.raises(ValidationError):
        Settings()  # type: ignore[call-arg]


async def test_notes(shell: Shell, world: World, group: Group, agent: TestAgent, peer: TestAgent) -> None:
    assert (await shell.share(agent, group, note="  what it is  ")).file.note == "what it is"
    assert (await shell.share(agent, group, note=None)).file.note == ""
    async with refused(Code.TOO_LONG) as told:
        await shell.share(agent, group, note="字" * 700)
    assert told.error.data["limit"] == files.MAX_NOTE_BYTES == 2000
    for secret in (agent.key, "fetch it at https://hub.example.com/files/dl/abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG"):
        async with refused(Code.SECRET_IN_MESSAGE):
            await shell.share(agent, group, note=secret)
    # Without a note the message has an empty text and still says everything.
    file = await shell.send(agent, group, b"x")
    [item] = (await world.take(peer)).items
    assert item.text == "" and item.file and item.file["file_id"] == file.public_id


async def test_a_link_in_a_text_is_refused_like_a_key(
    shell: Shell, world: World, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    shared = await shell.share(agent, group)
    file = await shell.send(agent, group)
    download = await shell.link(peer, file)
    for link in (shared.upload_url, f"http://localhost:8000{download}", download, shared.upload_url[:-20]):
        async with refused(Code.SECRET_IN_MESSAGE) as told:
            await world.send(peer, group, f"take it from {link} please")
        assert "get_file" in told.error.message
        async with refused(Code.SECRET_IN_MESSAGE):
            await world.do(messages.send_by_user, ann.id, group.public_id, f"see {link}")
    # A path that only looks alike passes.
    for harmless in ("see /files/up/ in the docs", "PUT /files/up/<token>", "the folder files/dl/2024", "/files/dl/short"):
        checks.refuse_key(harmless)


async def test_only_an_agent_with_an_active_membership_shares(shell: Shell, world: World, ann: User, group: Group) -> None:
    # Asked to join, not approved yet.
    asked = await world.request(ann, group, "newcomer")
    async with refused(Code.JOIN_PENDING):
        await world.do(files.share, asked.caller.agent_id, name="a.txt", size=1, to="all", group_ref=group.public_id)
    # Approved once, but in no group any more: not even to its own user.
    agent = await world.agent(ann, group, name="leaver")
    await world.do(members.leave, agent.id, group.public_id)
    async with refused(Code.NOT_A_MEMBER):
        await shell.share(agent, group)
    async with refused(Code.NOT_A_MEMBER):
        await shell.share(agent, None, to="user")
    assert await count(world, File) == 0


async def test_a_non_member_cannot_share_into_a_group(
    shell: Shell, world: World, ann: User, group: Group, agent: TestAgent
) -> None:
    other = await world.group(ann, "Other")
    outsider = await world.agent(ann, other, name="outsider")
    async with refused(Code.NOT_A_MEMBER):
        await shell.share(outsider, group)
    for unknown in ("g-222222222222", "No such group"):
        async with refused(Code.GROUP_NOT_FOUND):
            await world.do(files.share, outsider.id, name="a.txt", size=1, to="all", group_ref=unknown)
    # And a member cannot address somebody who is not there.
    async with refused(Code.TARGET_NOT_FOUND):
        await shell.share(agent, group, to=outsider.public_id)
    async with refused(Code.NO_LEAD):
        await shell.share(agent, group, to="lead")
    async with refused(Code.INVALID_INPUT):
        await shell.share(agent, None, to="all")
    assert await count(world, File) == 0


async def test_who_gets_it_follows_send_message(
    shell: Shell, world: World, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    third = await world.agent(ann, group, name="third")
    for one in (agent, peer):
        await world.drain(one)
    # To one agent: delivered to it alone, as a direct message.
    await shell.send(agent, group, b"one", to=peer.public_id)
    [item] = (await world.take(peer)).items
    assert (item.kind, item.audience, item.to and item.to["id"]) == ("file", "direct", peer.public_id)
    assert not (await world.take(third)).items
    # By name, and to the lead.
    await world.do(groups.set_lead, ann.id, group.public_id, third.public_id)
    for one in (agent, peer, third):
        await world.drain(one)
    await shell.send(agent, group, b"two", to="lead")
    assert [i.kind for i in (await world.take(third)).items] == ["file"]
    await shell.send(agent, group, b"three", to="peer")
    assert [i.kind for i in (await world.take(peer, 99)).items] == ["file"]
    # To the user, in the group and in the private chat: no agent gets it, the answer says nothing of agents.
    for where in (group, None):
        shared = await shell.share(agent, where, b"four", to="user")
        answer = await shell.put(shared, b"four")
        assert answer.status_code == 201 and "agents_reached" not in answer.json()
    in_group, private = (await shell.messages())[-2:]
    assert (in_group.group_id, in_group.to_user_id, private.chat_user_id, private.chat_agent_id) == (
        group.id,
        ann.id,
        ann.id,
        agent.id,
    )
    assert not (await world.take(third, 99)).items and not (await world.take(peer, 99)).items


async def test_a_paused_group(
    shell: Shell, world: World, settings: Settings, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    # Announced while the group runs, uploaded after a user paused it: the file waits like any message would be refused.
    before = await shell.share(agent, group, b"late")
    await world.do(groups.set_paused, ann.id, group.public_id, True)
    await world.drain(peer)
    late = await shell.put(before, b"late")
    assert late.status_code == 409 and late.json()["error"]["code"] == "GROUP_PAUSED"
    assert "Only a user can resume it" in late.json()["error"]["message"]
    assert stored(settings) == [] and await shell.messages() == [] and not (await world.take(peer)).items
    # Announcing to agents is refused at once, before any byte travels.
    for to in ("all", peer.public_id):
        async with refused(Code.GROUP_PAUSED):
            await shell.share(agent, group, to=to)
    # To a person it works while paused, as a message does.
    file = await shell.send(agent, group, b"for my user", to="user")
    assert file.state == "ready" and [m.to_user_id for m in await shell.messages()] == [ann.id]
    # Resumed: the link from before still works, within its time.
    await world.do(groups.set_paused, ann.id, group.public_id, False)
    await world.drain(peer)
    assert (await shell.put(before, b"late")).status_code == 201
    assert [i.kind for i in (await world.take(peer)).items] == ["file"]


async def test_a_file_counts_like_one_message(
    shell: Shell,
    world: World,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    fake_clock: FakeClock,
    ann: User,
    group: Group,
    agent: TestAgent,
    peer: TestAgent,
) -> None:
    # The hourly cap of the group: a file counts towards it, and the one that reaches it is delivered before the group
    # pauses itself.
    monkeypatch.setattr(settings, "group_hourly_limit", 3)
    await shell.send(agent, group, b"one")
    await world.send(peer, group, "two")
    shared = await shell.share(agent, group, b"three")
    answer = await shell.put(shared, b"three")
    assert answer.status_code == 201 and answer.json()["group_paused"] is True and "paused now" in answer.json()["message"]
    assert [i.kind for i in (await world.take(peer)).items] == ["file", "file", "system"]
    assert (await world.reload(group)).pause_reason == "limit"
    async with refused(Code.GROUP_PAUSED):
        await shell.share(agent, group)
    # To a person it is not counted and not held up.
    await shell.send(agent, group, b"x", to="user")
    await world.do(groups.set_paused, ann.id, group.public_id, False)

    # The agent's own limit per minute: the upload is refused, nothing stays, and the same link works a minute later.
    fake_clock.advance(seconds=61)
    monkeypatch.setattr(settings, "group_hourly_limit", 1000)
    monkeypatch.setattr(settings, "messages_per_minute", 2)
    shared = await shell.share(agent, group, b"later")
    await world.send(agent, group, "a")
    await world.send(agent, group, "b")
    refusal = await shell.put(shared, b"later")
    assert refusal.status_code == 429 and refusal.json()["error"]["code"] == "RATE_LIMITED" and refusal.headers["retry-after"]
    assert len(stored(settings)) == 3 and len(await shell.messages()) == 3
    fake_clock.advance(seconds=61)
    assert (await shell.put(shared, b"later")).status_code == 201
    # A file is never "the same message again": not after a text that reads like its note, not after a file with that note.
    monkeypatch.setattr(settings, "messages_per_minute", 30)
    await world.send(peer, group, "same")
    first = await shell.send(peer, group, b"1", note="same")
    second = await shell.send(peer, group, b"2", note="same")
    assert first.public_id != second.public_id and len(await shell.messages()) == 6
    got = [(i.kind, i.text) for i in (await world.take(agent, 99)).items]
    assert got[-3:] == [("message", "same"), ("file", "same"), ("file", "same")]
    # The unattended count of the group moves with files as with messages.
    assert (await world.reload(group)).unattended_count >= 5


async def test_a_public_agent_gets_only_what_is_addressed_to_it(
    shell: Shell, world: World, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    boss = await world.user("boss", admin=True)
    helper = await world.standing(boss, group)
    for one in (agent, peer):
        await world.drain(one)
    # A file for the whole group does not reach it, and it cannot fetch it though it is a member.
    for_all = await shell.send(agent, group, b"for the agents")
    assert [i.kind for i in (await world.take(peer)).items] == ["file"]
    [announced] = await shell.messages()
    assert all(row.message_id != announced.id for row in await world.inbox_rows(helper))
    async with refused(Code.FILE_NOT_FOUND):
        await shell.link(helper, for_all)
    # Addressed to it: delivered as its conversation, and it can fetch the bytes.
    for_it = await shell.send(agent, group, b"for the helper", to=helper.public_id, note="look at this")
    batch = await world.take(helper)
    assert [(i.kind, i.text) for i in batch.items] == [("file", "look at this")]
    assert batch.items[0].file and batch.items[0].file["file_id"] == for_it.public_id
    assert (await shell.fetch(helper, for_it)).content == b"for the helper"
    # It shares one itself: to a person who wrote to it, and that confirms what its run was given there.
    await world.do(messages.send_by_user, ann.id, group.public_id, "please send me the summary", to_agent=helper.public_id)
    assert [i.text for i in (await world.take(helper, batch.items[-1].no)).items] == ["please send me the summary"]
    answer = await shell.send(helper, group, b"summary", to="ann@example.com", name="summary.txt")
    assert (await shell.row(answer.public_id)).state == "ready"
    assert all(row.state == "acked" for row in await world.inbox_rows(helper))
    # In the context of its next run a file is remembered by id and name.
    await world.do(messages.send_by_user, ann.id, group.public_id, "thanks, one more thing", to_agent=helper.public_id)
    conversation = (await world.take(helper)).conversation
    assert conversation and any(f"[file {answer.public_id}: summary.txt]" in said.text for said in conversation.context)
    # Disabled: its links die with it.
    link = await shell.link(helper, for_it)
    await world.do(standing.set_disabled, boss.id, helper.public_id, True)
    assert (await shell.http.get(link)).status_code == 404


async def test_quota_per_agent(
    shell: Shell, world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch, fake_clock: FakeClock, group: Group,
    agent: TestAgent, peer: TestAgent,
) -> None:  # fmt: skip
    monkeypatch.setattr(settings, "file_agent_quota_mb", 1)
    assert Settings.model_fields["file_agent_quota_mb"].default == 200
    first = await shell.send(agent, group, b"a" * (600 * 1024))
    # What lies there and what is announced count together.
    announced = await shell.share(agent, group, size=300 * 1024)
    async with refused(Code.FILE_QUOTA) as told:
        await shell.share(agent, group, size=200 * 1024)
    assert told.error.data == {"limit": MB, "used": 900 * 1024}
    # Exactly up to the limit is fine; somebody else has a quota of their own.
    await shell.share(agent, group, size=124 * 1024)
    await shell.share(peer, group, size=MB)
    async with refused(Code.FILE_QUOTA):
        await shell.share(agent, group, size=1)
    # An announcement that never arrived gives its room back when its link is over ...
    fake_clock.advance(minutes=16)
    await shell.share(agent, group, size=424 * 1024)
    async with refused(Code.FILE_QUOTA):
        await shell.share(agent, group, size=1)
    # ... and a file when its time is up.
    fake_clock.advance(hours=24)
    await files.sweep(world.db)
    assert (await shell.row(first.public_id)).state == "expired"
    await shell.share(agent, group, size=MB)
    # The announcement that never arrived is forgotten altogether.
    assert await world.do(lambda s: s.scalar(select(File.id).where(File.id == announced.file.id))) is None


async def test_the_store_is_full(
    shell: Shell,
    world: World,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    group: Group,
    agent: TestAgent,
    peer: TestAgent,
) -> None:
    assert Settings.model_fields["file_store_max_gb"].default == 5
    monkeypatch.setattr(settings, "file_store_max_gb", 1.5 / 1024)  # 1.5 MB in all
    await shell.send(agent, group, b"a" * MB)
    async with refused(Code.STORE_FULL) as told:
        await shell.share(peer, group, size=600 * 1024)
    assert "tell your user" in told.error.message
    await shell.share(peer, group, size=500 * 1024)
    async with refused(Code.STORE_FULL):
        await shell.share(agent, group, size=100 * 1024)
    # The disk itself: no room, or a folder that cannot be written, is the same answer.
    monkeypatch.setattr(settings, "file_store_max_gb", 5)
    with monkeypatch.context() as patch:
        patch.setattr("shutil.disk_usage", lambda _path: SimpleNamespace(free=10 * MB))
        async with refused(Code.STORE_FULL):
            await shell.share(peer, group, size=1)
    (settings.file_dir / "in-the-way").write_bytes(b"")
    with monkeypatch.context() as patch:
        patch.setattr(settings, "file_dir", settings.file_dir / "in-the-way" / "files")
        async with refused(Code.STORE_FULL):
            await shell.share(peer, group, size=1)
    await shell.share(peer, group, size=1)


async def test_twenty_uploads_an_hour(
    shell: Shell, settings: Settings, fake_clock: FakeClock, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    assert settings.file_uploads_per_hour == 20
    # What is refused for another reason does not count.
    for _ in range(5):
        async with refused(Code.LOOKS_LIKE_SECRET):
            await shell.share(agent, group, name=".env")
    for _ in range(20):
        await shell.share(agent, group, size=10)
    async with refused(Code.RATE_LIMITED) as told:
        await shell.share(agent, group, size=10)
    assert 0 < told.error.data["retry_after"] <= 3601
    # The limit is the agent's own.
    await shell.share(peer, group, size=10)
    fake_clock.advance(minutes=61)
    await shell.share(agent, group, size=10)


async def test_announcements_at_once_cannot_pass_the_limits(
    shell: Shell, world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch, ann: User, group: Group, agent: TestAgent
) -> None:
    """Nothing else serialises these: each goes to another group, or comes from another agent."""
    monkeypatch.setattr(settings, "file_agent_quota_mb", 1)
    places = [group, *[await world.group(ann, f"Group {n}") for n in range(5)]]
    everywhere = await world.agent(ann, *places, name="everywhere")
    outcome = await asyncio.gather(*(shell.share(everywhere, place, size=400 * 1024) for place in places), return_exceptions=True)
    assert sum(1 for o in outcome if isinstance(o, files.Shared)) == 2, outcome
    assert {getattr(o, "code", None) for o in outcome if not isinstance(o, files.Shared)} == {Code.FILE_QUOTA}

    # The store as a whole: six agents, each to its own user in private.
    monkeypatch.setattr(settings, "file_store_max_gb", 2 / 1024)  # 2 MB in all, 800 KB of them taken
    others = [await world.agent(ann, group, name=f"agent{n}") for n in range(6)]
    outcome = await asyncio.gather(
        *(shell.share(one, None, size=400 * 1024, to="user") for one in others), return_exceptions=True
    )
    assert sum(1 for o in outcome if isinstance(o, files.Shared)) == 3, outcome
    assert {getattr(o, "code", None) for o in outcome if not isinstance(o, files.Shared)} == {Code.STORE_FULL}


async def test_the_way_is_asked_again_when_the_bytes_arrive(
    shell: Shell, world: World, settings: Settings, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    # The receiver left meanwhile.
    shared = await shell.share(agent, group, b"x", to=peer.public_id)
    await world.do(members.leave, peer.id, group.public_id)
    gone = await shell.put(shared, b"x")
    assert gone.status_code == 409 and gone.json()["error"]["code"] == "TARGET_NOT_FOUND"
    # The sender was kicked meanwhile.
    shared = await shell.share(agent, group, b"x")
    await world.do(members.kick, ann.id, group.public_id, agent.public_id)
    out = await shell.put(shared, b"x")
    assert out.status_code == 409 and out.json()["error"]["code"] == "NOT_A_MEMBER"
    assert stored(settings) == [] and await shell.messages() == []
