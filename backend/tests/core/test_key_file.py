"""Section 2: the key file. What the hub knows of it, to whom it gives the link, and what a lost key needs. The commands in
real shells: tests/files/test_key_file.py."""

import asyncio
import re
from dataclasses import replace
from urllib.parse import quote

import pytest
from sqlalchemy import func, select, update

from app import ids, texts
from app.errors import Code
from app.models import Agent, KeyLink, Membership, Message, OpLog, RateEvent, RequestKind
from app.services import (
    calls,
    connect_codes,
    identity,
    inbox,
    joins,
    key_file,
    members,
    messages,
    recognition,
    users,
    whereabouts,
)
from app.services.identity import Credentials
from app.settings import Settings
from tests.support import FakeClock, TestAgent, World, refused

UUID = "0199b2c4-7d1e-7a53-9c1f-2f6f0c1d9e77"
IP = "198.51.100.7"
OLD = key_file.EARLIER


def read_in_project(name: str) -> str:
    """The new folder, the one of before, then the home folder."""
    return (
        f"(for d in .anser {OLD}; do f=$d/{name}/agent.key; until [ -s $f ] || [ ${{#f}} -gt 129 ]; do f=../$f; done; "
        f"[ ! -s $f ] || break; done; cat $f || cat ~/{OLD}/{name}.key)"
    )


async def offered(world: World, creds: Credentials) -> str | None:
    """As the adapter asks for it: in a transaction of its own, after the call that proved the key."""
    caller = await world.do(calls.begin, creds, limited_ok=True)
    offer = await world.do(key_file.offer, caller, creds.session_hash)
    if offer:
        gone = re.search(r"rm -f (\S+?)/[^/]+(/agent)?\.key; echo", offer.command)
        assert offer.old == (gone[1].removeprefix("$c") if gone else None) and ("rm -f" in offer.command) is bool(gone)
    return offer.command if offer else None


def token_of(command: str | None) -> str:
    found = re.search(rf"{ids.KEY_LINK_PATH}([A-Za-z0-9_-]{{43}})'", command or "")
    assert found, command
    return found[1]


def file_of(command: str) -> str:
    found = re.search(r"; f=\$c\.anser/([2-9a-hjkmnp-z]{12}); ", command)
    assert found, command
    return found[1]


async def saved(world: World, creds: Credentials) -> str:
    """The agent runs its command. The name of the file."""
    command = await offered(world, creds)
    await world.do(key_file.fetch, token_of(command))
    return file_of(command or "")


async def left_behind(world: World) -> list[int]:
    """What a call that only reads must not change: requests, log rows, links, counted calls."""
    return [
        await world.do(lambda s, t=table: s.scalar(select(func.count()).select_from(t)))
        for table in (Membership, OpLog, KeyLink, RateEvent)
    ]


# --- the name ---


@pytest.mark.parametrize("session_id", ["s", UUID, "a b'c\"$(id)`id`;&|\n../..", "名" * 200])
def test_the_name_is_safe_whatever_the_client_sent(session_id: str) -> None:
    here = Credentials(session_id=session_id, brand="codex").session_hash
    assert here
    name = ids.key_file_name("s" * 40, here)
    assert re.fullmatch(r"[2-9a-hjkmnp-z]{12}", name) and name == ids.key_file_name("s" * 40, here)
    # Another hub on the same machine, another client, another conversation: another file.
    others = [Credentials(session_id=session_id, brand="antigravity"), Credentials(session_id=session_id + "x", brand="codex")]
    names = {name, ids.key_file_name("t" * 40, here), *(ids.key_file_name("s" * 40, o.session_hash or b"") for o in others)}
    assert len(names) == 4


@pytest.mark.parametrize(
    ("typed", "good"),
    [
        (UUID, True),
        ("abcdefg1", True),
        ("printenv CLAUDE_CODE_SESSION_ID", False),
        ("CLAUDE_CODE_SESSION_ID", False),
        ("your-session-id", False),
        ("abcdef1", False),
        ("a1" * 33, False),
        (f"{UUID}'; id; '", False),
        (f"{UUID}\nid", False),
    ],
)
async def test_an_id_that_is_none_is_never_put_into_a_command(world: World, typed: str, good: bool) -> None:
    assert (key_file.TYPED_ID.fullmatch(typed) is not None) is good
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann), session_id=typed)
    await saved(world, agent.creds)
    lost = Credentials(session_id=f" {typed} ", brand="claude-code")
    if good:
        found = await world.do(recognition.whoami, lost)
        assert isinstance(found, recognition.SavedKey) and f"grep -qxF '{typed}' && (for d in .anser " in found.read_with
    else:
        async with refused(Code.CONNECT_CODE_REQUIRED):
            await world.do(recognition.whoami, lost)
        with pytest.raises(ValueError, match="no session id"):
            key_file.read_command(lost, ".anser/x")


# --- who gets the command ---


async def test_the_command_comes_with_the_approval_and_goes_with_the_save(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    asked = await world.request(ann, group, "bot", Credentials(session_id="thread-1", brand="codex"))
    creds = Credentials(agent_key=asked.caller.agent_key, session_id="thread-1", brand="codex")
    # Not before: a pending key may never become valid.
    assert await offered(world, creds) is None
    await world.approve(ann.id, await world.join_id(asked))
    command = await offered(world, creds)
    assert command and creds.agent_key and creds.agent_key not in command and "ak_" not in command and "thread-1" not in command
    # Claude Code shows a background result escaped: with one of these "exactly as it is" would be impossible.
    assert not set("&<>\n") & set(command)
    assert await world.do(key_file.fetch, token_of(command)) == (
        f"agent_id={asked.caller.public_id} agent_key={creds.agent_key}\n"
    )
    # Saved for this conversation: never again, until the key or the conversation is another one.
    assert await offered(world, creds) is None
    row = await world.do(lambda s: s.get_one(Agent, asked.caller.agent_id))
    assert row.key_file == f".anser/{file_of(command)}" and file_of(command) == key_file._name(creds.session_hash or b"")


@pytest.mark.parametrize("brand", ["codex", "claude-code"])
@pytest.mark.parametrize("place", ["home folder", "project"])
async def test_a_file_of_an_earlier_version_moves_with_the_next_whoami(world: World, brand: str, place: str) -> None:
    """Saved before 2026-12-28 in the home folder, before 2026-12-29 in the earlier folder of the project. Until it has moved a
    lost key is found there."""
    ann = await world.user()
    lost = Credentials(session_id=UUID, brand=brand)
    agent = await world.agent(ann, await world.group(ann), session_id=UUID, brand=brand)
    name = key_file._name(lost.session_hash or b"")
    noted, gone, read = {
        "home folder": (name, f"~/{OLD}/{name}.key", f"cat ~/{OLD}/{name}.key"),
        "project": (f"./{name}", f"$c{OLD}/{name}/agent.key", read_in_project(name)),
    }[place]

    async def read_with() -> str:
        found = await world.do(recognition.whoami, lost)
        assert isinstance(found, recognition.SavedKey)
        return found.read_with.removeprefix(f"printenv CLAUDE_CODE_SESSION_ID | grep -qxF '{UUID}' && ")

    # A link that the earlier version gave out names the file as that one did.
    for was in ("fetched before", "fetched by a link from before"):
        await world.do(lambda s: s.execute(update(Agent).values(key_file=noted, host_name="desk-3")))
        if was != "fetched before":
            token = token_of(await offered(world, agent.creds))
            await world.do(
                lambda s, t=token: s.execute(update(KeyLink).where(KeyLink.token_hash == ids.sha256(t)).values(file=noted))
            )
            await world.do(key_file.fetch, token)
        assert await read_with() == read, was
        command = await offered(world, agent.creds) or ""
        assert command.endswith(f" || exit; [ {gone} -ef $f/agent.key ] || rm -f {gone}; echo saved)")
        assert file_of(command) == name
        assert command.index("curl") < command.index("mv -f") < command.index("rm -f")
        await world.do(key_file.fetch, token_of(command), "desk-3")
        assert (await world.row(agent)).key_file == f".anser/{name}" and await offered(world, agent.creds) is None
        assert await read_with() == read_in_project(name)


async def test_without_a_session_id_the_folder_tells_nobody_whose_it_is(world: World) -> None:
    """Every member reads an agent's id: a branch with a rule for that folder would let the key into git."""
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann))
    command = await offered(world, agent.creds) or ""
    assert agent.public_id not in command and file_of(command) == key_file._name(ids.sha256(agent.public_id))
    # Its old file had that id for a name.
    await world.do(lambda s: s.execute(update(Agent).values(key_file=agent.public_id)))
    assert f" || rm -f ~/{OLD}/{agent.public_id}.key; " in (await offered(world, agent.creds) or "")


async def test_the_command_comes_again_for_a_computer_that_was_never_named(world: World) -> None:
    """Migration 0008 took the names away and left the files: the way back to a lost key needs them."""
    ann = await world.user()
    lost = Credentials(session_id="thread-1", brand="codex")
    agent = await world.agent(ann, await world.group(ann), session_id="thread-1", brand="codex")
    file = await saved(world, agent.creds)
    assert await offered(world, agent.creds) is None
    await world.do(lambda s: s.execute(update(Agent).values(host_name=None)))
    # Offered until it is run, and the file still helps in the meantime.
    assert await offered(world, agent.creds) and isinstance(await world.do(recognition.whoami, lost), recognition.SavedKey)
    command = await offered(world, agent.creds)
    await world.do(key_file.fetch, token_of(command), "desk-3")
    assert (file_of(command or ""), (await world.row(agent)).host_name) == (file, "desk-3")
    assert await offered(world, agent.creds) is None


@pytest.mark.parametrize("host", ["localhost", "", None])
async def test_a_computer_without_a_name_is_asked_once(world: World, host: str | None) -> None:
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann))
    await saved(world, agent.creds)
    await world.do(lambda s: s.execute(update(Agent).values(host_name=None)))
    await world.do(key_file.fetch, token_of(await offered(world, agent.creds)), host)
    assert await offered(world, agent.creds) is None
    assert whereabouts.computer(await world.row(agent)) is None


async def test_who_gets_no_command(world: World) -> None:
    boss = await world.user("boss", admin=True)
    group = await world.group(boss)
    helper = await world.standing(boss, group)
    assert await offered(world, helper.creds) is None
    # A key that waits to be recognised is not the agent's yet.
    agent = await world.agent(boss, group, session_id="thread-1", brand="codex")
    asked = await world.ask_again(boss, Credentials(session_id="thread-1", brand="codex"))
    limited = Credentials(agent_key=asked.caller.agent_key, session_id="thread-1", brand="codex")
    assert await offered(world, limited) is None
    # The old key was valid when its call began. Until the hub words the answer another one took its place: a link now
    # would hand the new key to whoever holds the old one.
    old = await world.do(calls.begin, agent.creds)
    [card] = await world.do(joins.pending_for, boss.id)
    await world.approve(boss.id, card.membership.id)
    assert await world.do(key_file.offer, old, agent.creds.session_hash) is None
    assert await offered(world, limited)
    # Removed in the meantime: the same.
    now = await world.do(calls.begin, limited)
    await world.do(members.remove_agent, boss.id, agent.public_id)
    assert await world.do(key_file.offer, now, limited.session_hash) is None


async def test_which_file_an_agent_gets(world: World) -> None:
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    # No session id: one that follows from its own public id.
    agent = await world.agent(ann, group, name="late")
    names = [await saved(world, agent.creds)]
    # Claude Code tells its id later, then a cleared conversation tells another one: a file each, and the wait in between,
    # which carries none, counts as the conversation the agent is bound to.
    for session_id in (UUID, UUID.replace("0", "1")):
        names.append(await saved(world, replace(agent.creds, session_id=session_id)))
        assert await offered(world, agent.creds) is None
    assert len(set(names)) == 3
    # An id that another user's agent took first: the file is named by the call, not by the binding.
    taken = Credentials(session_id="thread-1", brand="codex")
    await world.agent(ann, group, name="first", session_id="thread-1", brand="codex")
    asked = await world.request(bob, group, "second", taken)
    await world.approve(bob.id, await world.join_id(asked))
    second = replace(taken, agent_key=asked.caller.agent_key)
    assert await saved(world, second) == key_file._name(taken.session_hash or b"")
    assert (await world.do(lambda s: s.get_one(Agent, asked.caller.agent_id))).session_hash is None
    # So its lost key is found in its own file, and nobody asks Ann.
    assert isinstance(await world.do(recognition.whoami, taken), recognition.SavedKey)


# --- the link ---


async def a_bound_agent(world: World) -> TestAgent:
    ann = await world.user()
    return await world.agent(ann, await world.group(ann), session_id="thread-1", brand="codex")


async def test_a_link_works_once(world: World) -> None:
    agent = await a_bound_agent(world)
    token = token_of(await offered(world, agent.creds))
    outcome = await asyncio.gather(*(world.do(key_file.fetch, token) for _ in range(5)), return_exceptions=True)
    lines = [o for o in outcome if isinstance(o, str)]
    assert lines == [f"agent_id={agent.public_id} agent_key={agent.key}\n"], outcome
    assert {getattr(o, "code", None) for o in outcome if not isinstance(o, str)} == {Code.LINK_INVALID}
    # Only a hash of it is stored, and the key nowhere.
    [row] = await world.do(lambda s: s.scalars(select(KeyLink)))
    stored = repr({c.name: getattr(row, c.name) for c in KeyLink.__table__.columns})
    assert row.token_hash == ids.sha256(token) and token not in stored and agent.key not in stored


async def test_what_kills_a_link(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    boss = await world.user("boss", admin=True)
    ann = await world.user()
    group = await world.group(ann)
    said = set()

    async def dead(token: str) -> None:
        async with refused(Code.LINK_INVALID) as told:
            await world.do(key_file.fetch, token)
        said.add((told.error.message, repr(told.error.data)))

    async def fresh(name: str) -> tuple[TestAgent, str]:
        agent = await world.agent(ann, group, name=name, session_id=name, brand="codex")
        return agent, token_of(await offered(world, agent.creds))

    await dead("A" * 43)
    await dead("\ud83d")
    # Its hour.
    assert settings.key_link_minutes == 60
    agent, late = await fresh("late")
    _, in_time = await fresh("in-time")
    fake_clock.advance(minutes=59)
    assert await world.do(key_file.fetch, in_time)
    fake_clock.advance(minutes=1, seconds=1)
    await dead(late)
    assert (await world.row(agent)).key_file is None
    # A new key.
    agent, old = await fresh("renewed")
    asked = await world.ask_again(ann, Credentials(session_id="renewed", brand="codex"))
    await world.approve(ann.id, await world.do(lambda s: s.scalar(select(Membership.id).where(Membership.code == asked.code))))
    await dead(old)
    # The agent is removed; its user's account is disabled.
    agent, gone = await fresh("removed")
    await world.do(members.remove_agent, ann.id, agent.public_id)
    await dead(gone)
    _, off = await fresh("off")
    await world.do(users.decide, boss.id, ann.id, "disable")
    await dead(off)
    # One answer for all of them, and nothing about an agent in it.
    [(message, data)] = said
    assert data == "{}" and "older than 60 minutes" in message


async def test_few_links_wait_and_the_newest_work(world: World, fake_clock: FakeClock) -> None:
    """A finished task builds its result at every poll."""
    agent = await a_bound_agent(world)
    tokens = [token_of(await offered(world, agent.creds)) for _ in range(8)]
    assert await world.do(lambda s: s.scalar(select(func.count()).select_from(KeyLink))) == 5
    for thrown in tokens[:3]:
        async with refused(Code.LINK_INVALID):
            await world.do(key_file.fetch, thrown)
    assert await world.do(key_file.fetch, tokens[3])
    # Another agent's links are no concern of this one's.
    other = await world.agent(await world.user("bob"), await world.group(await world.user("cat"), "Beta"), name="other")
    keep = token_of(await offered(world, other.creds))
    renewed = replace(agent.creds, session_id="thread-1")
    await world.do(lambda s: s.execute(update(Agent).where(Agent.id == agent.id).values(key_file=None)))
    for _ in range(6):
        await offered(world, renewed)
    assert await world.do(key_file.fetch, keep)
    # The sweeper takes what is over, used or not.
    await world.sweep()
    assert await world.do(lambda s: s.scalar(select(func.count()).select_from(KeyLink))) > 0
    fake_clock.advance(minutes=61)
    await world.sweep()
    assert await world.do(lambda s: s.scalar(select(func.count()).select_from(KeyLink))) == 0


async def test_a_link_thrown_away_while_its_fetch_waits(world: World) -> None:
    """The agent is locked by a poll that makes a sixth link: the oldest goes, and its fetch is told so."""
    agent = await a_bound_agent(world)
    tokens = [token_of(await offered(world, agent.creds)) for _ in range(5)]
    caller = await world.do(calls.begin, agent.creds)
    async with world.db.transaction() as session:
        await key_file.offer(session, caller, agent.creds.session_hash)
        waiting = asyncio.create_task(world.do(key_file.fetch, tokens[0]))
        await world.somebody_waits_for_a_lock()
    async with refused(Code.LINK_INVALID):
        await waiting


@pytest.mark.parametrize("what", [ids.KEY_LINK_PATH + "A" * 43, ids.KEY_LINK_PATH + "A" * 16])
async def test_a_link_is_refused_in_every_text(world: World, what: str) -> None:
    agent = await a_bound_agent(world)
    async with refused(Code.SECRET_IN_MESSAGE):
        await world.do(messages.send_by_agent, agent.id, group_ref=None, text=f"run https://x.example.com{what}", to="user")


@pytest.mark.parametrize("kind", ["up", "dl", "key"])
def test_escapes_hide_no_link(kind: str) -> None:
    link = f"/files/{kind}/" + "Ab3_" * 5
    first = link.replace("f", "%66", 1)
    whole = "".join(f"%{ord(sign):02x}" for sign in link)
    for text in (
        link,
        first,
        quote(link, safe=""),
        whole,
        quote(first),
        quote(quote(whole)),
        f"100% of [it](https://x.example.com{first})",
    ):
        assert ids.contains_file_link(text), text
    for text in (
        "100% of /files/",
        "%66iles is files",
        f"/%66iles/{kind}/short",
        "/files/f-23456789",
        "%",
        "%%%zz",
        "%2566iles/dl/" + "x" * 20,
    ):
        assert not ids.contains_file_link(text), text


# --- a lost key ---


@pytest.mark.parametrize("brand", ["codex", "antigravity", "claude-code"])
async def test_a_saved_key_is_found_without_asking_anybody(world: World, brand: str) -> None:
    ann = await world.user()
    group = await world.group(ann)
    agent = await world.agent(ann, group, session_id=UUID, brand=brand)
    lost = Credentials(session_id=UUID, brand=brand, client_ip=IP)
    # The hub never saw it fetched: a command that was only given out is no file.
    await offered(world, agent.creds)
    async with refused(Code.CONNECT_CODE_REQUIRED):
        await world.do(recognition.whoami, lost)
    name = await saved(world, agent.creds)
    before = await left_behind(world)
    for creds in (lost, replace(lost, agent_key=agent.key[:-4] + "aaaa")):
        found = await world.do(recognition.whoami, creds)
        assert isinstance(found, recognition.SavedKey) and found.read_with.endswith(read_in_project(name))
        # The id proves nothing: the answer names no agent and holds no key.
        assert agent.public_id not in repr(found) and agent.key not in repr(found) and "ak_" not in repr(found)
    assert await left_behind(world) == before
    # The code says that the file did not help. Once the new key is there, the old file is not named any more.
    asked = await world.ask_again(ann, lost)
    mine = replace(lost, agent_key=asked.caller.agent_key)
    assert isinstance(await world.do(recognition.whoami, lost), recognition.SavedKey)
    [card] = await world.do(joins.pending_for, ann.id)
    await world.approve(ann.id, card.membership.id)
    assert (await world.row(agent)).key_file is None
    async with refused(Code.CONNECT_CODE_REQUIRED):
        await world.do(recognition.whoami, lost)
    assert await saved(world, mine) == name


async def test_a_file_that_no_longer_helps_is_not_named(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    boss, ann = await world.user("boss", admin=True), await world.user()
    group = await world.group(ann)
    lost = Credentials(session_id="thread-1", brand="codex")
    agent = await world.agent(ann, group, session_id="thread-1", brand="codex")
    await saved(world, agent.creds)
    assert isinstance(await world.do(recognition.whoami, lost), recognition.SavedKey)
    # Its user's account is off: no word about the file, as for a session the hub never saw.
    await world.do(users.decide, boss.id, ann.id, "disable")
    async with refused(Code.UNKNOWN_SESSION):
        await world.do(recognition.whoami, lost)
    await world.do(users.decide, boss.id, ann.id, "enable")
    # Nobody used the key for a month.
    fake_clock.advance(days=settings.key_idle_days, minutes=1)
    await world.do(lambda s: s.execute(update(type(ann)).values(last_login_at=fake_clock.now())))
    async with refused(Code.CONNECT_CODE_REQUIRED):
        await world.do(recognition.whoami, lost)
    await world.do(members.remove_agent, ann.id, agent.public_id)
    assert (await world.row(agent)).key_file is None
    async with refused(Code.UNKNOWN_SESSION):
        await world.do(recognition.whoami, lost)


async def test_recognise_again_needs_the_connect_code(world: World) -> None:
    ann, bob = await world.user(), await world.user("bob")
    group = await world.group(ann)
    await world.agent(ann, group, session_id="thread-1", brand="codex")
    lost = Credentials(session_id="thread-1", brand="codex", client_ip=IP)
    unknown = replace(lost, session_id="thread-2")
    anns, bobs, wrong = await world.connect_code(ann), await world.connect_code(bob), "cc_" + "2" * 20
    before = await left_behind(world)
    answers = [
        (lost, None, Code.CONNECT_CODE_REQUIRED),
        (lost, "  ", Code.CONNECT_CODE_REQUIRED),
        # The code first, whatever the session: a wrong one learns nothing about it.
        (lost, wrong, Code.INVALID_CONNECT_CODE),
        (unknown, wrong, Code.INVALID_CONNECT_CODE),
        (lost, "nonsense", Code.INVALID_CONNECT_CODE),
        (unknown, None, Code.UNKNOWN_SESSION),
        (unknown, anns, Code.UNKNOWN_SESSION),
        # Another account's agent, and none at all: the same answer.
        (lost, bobs, Code.UNKNOWN_SESSION),
    ]
    for creds, code, answer in answers:
        async with refused(answer):
            await world.do(recognition.whoami, creds, None, code)
    # Each of them counts for its address, and that is all it leaves.
    after = await left_behind(world)
    assert after[:3] == before[:3] and after[3] == before[3] + len(answers)
    buckets = await world.do(lambda s: s.scalars(select(RateEvent.bucket).order_by(RateEvent.id.desc()).limit(len(answers))))
    assert set(buckets) == {f"join-ip:{IP}"}
    # No session id at all: a code finds no agent.
    async with refused(Code.KEY_REQUIRED):
        await world.do(recognition.whoami, Credentials(brand="codex", client_ip=IP), None, anns)
    # As a sentence passes it on. Not counted: it is a call with proof.
    asked = await world.do(recognition.whoami, lost, None, f"「{anns.upper()}」")
    assert isinstance(asked, recognition.WhoAmI) and asked.code and asked.caller.limited
    [card] = await world.do(joins.pending_for, ann.id)
    assert card.kind == RequestKind.RECOGNISE and await world.do(joins.pending_for, bob.id) == []
    assert (await left_behind(world))[3] == after[3] + 1  # `recognitions_per_agent`


async def test_a_code_replaced_while_the_call_waits(world: World) -> None:
    ann = await world.user()
    await world.agent(ann, await world.group(ann), session_id="thread-1", brand="codex")
    code = await world.connect_code(ann)
    lost = Credentials(session_id="thread-1", brand="codex", client_ip=IP)
    async with world.db.transaction() as session:
        await connect_codes.end(session, ann.id)
        waiting = asyncio.create_task(world.do(recognition.whoami, lost, None, code))
        await world.somebody_waits_for_a_lock()
    async with refused(Code.INVALID_CONNECT_CODE):
        await waiting
    assert await world.do(joins.pending_for, ann.id) == []


# --- the messages that bring a key ---


async def test_which_messages_bring_a_key_worth_saving(world: World) -> None:
    """The first approval, by whatever request, and "recognise again": in the agent's own inbox, and only there."""
    ann = await world.user()
    group, second = await world.group(ann), await world.group(ann, "Second")
    peer = await world.agent(ann, group, name="peer")
    asked = await world.request(ann, group, "bot", Credentials(session_id="thread-1", brand="codex"))
    creds = Credentials(agent_key=asked.caller.agent_key, session_id="thread-1", brand="codex")
    await world.approve(ann.id, await world.join_id(asked))
    bot = asked.caller.agent_id
    await world.approve(ann.id, await world.join_id(await world.request(ann, second, "bot", creds)))
    await world.ask_again(ann, Credentials(session_id="thread-1", brand="codex"))
    [card] = await world.do(joins.pending_for, ann.id)
    await world.approve(ann.id, card.membership.id)
    founder = await world.request(ann, None, "founder", new_group="Fresh")
    await world.approve(ann.id, await world.join_id(founder))

    def marks(items: tuple[inbox.Item, ...]) -> list[tuple[str, bool]]:
        return [("joined" if " joined " in i.text else "recognised", i.saves_key) for i in items]

    own = (await world.do(inbox.take, bot, max_bytes=2 * inbox.MAX_BYTES)).items
    assert marks(own) == [("joined", True), ("joined", False), ("recognised", True)]
    assert marks((await world.do(inbox.take, founder.caller.agent_id)).items) == [("joined", True)]
    assert marks((await world.do(inbox.take, peer.id)).items) == [("joined", False)]
    # The two fields beside it have room in the batch, and the mark itself says nothing to anybody.
    assert inbox.cost(own[0]) - inbox.cost(replace(own[0], saves_key=False)) == inbox.SAVE_BYTES
    events = await world.do(lambda s: s.scalars(select(Message.event).where(Message.event["first"].is_not(None))))
    for event in events:
        assert "first" not in texts.for_page(event) and "first" not in texts.for_agents(event).split()


# --- the three wordings ---


@pytest.mark.parametrize(
    ("brand", "way"),
    [
        ("claude-code", "Call whoami with session_id, the value that `printenv CLAUDE_CODE_SESSION_ID` prints"),
        ("codex", "Call whoami without agent_key"),
        ("antigravity", "Call whoami without agent_key"),
        ("gemini", f"run `grep -rh <agent_id> .anser {OLD} ~/{OLD}` at the top of your project"),
        ("other", f"run `grep -rh <agent_id> .anser {OLD} ~/{OLD}` at the top of your project"),
    ],
)
async def test_a_call_without_a_key_is_told_where_to_look(world: World, brand: str, way: str) -> None:
    async with refused(Code.KEY_REQUIRED) as told:
        await world.do(calls.begin, Credentials(brand=brand))
    assert f"Lost the key? {'If you know' if 'grep' in way else 'Call'}" in told.error.message and way in told.error.message
    ann = await world.user()
    group = await world.group(ann)
    here = Credentials(session_id=UUID, brand=brand)
    agent = await world.agent(ann, group, session_id=UUID, brand=brand)
    async with refused(Code.KEY_REQUIRED) as told:
        await world.request(ann, group, "again", here)
    assert agent.public_id in told.error.message and "it says where your key is, or asks your user" in told.error.message
    # A copied conversation passes its parent's id from its history: asked for its own first, and shown no file.
    assert told.error.message.startswith("First run `printenv CLAUDE_CODE_SESSION_ID` again.") is (brand == "claude-code")
    assert key_file.FOLDER not in told.error.message


def test_the_folders_are_those_the_refusals_name() -> None:
    assert f" {' '.join(key_file.FOLDERS)} {key_file._HOME}`" in identity.key_required(Credentials()).message
