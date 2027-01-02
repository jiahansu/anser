import asyncio
from datetime import timedelta

import pytest
from sqlalchemy import func, select, update

from app import ids
from app.db import advisory_lock
from app.errors import Code
from app.models import Agent, Membership, MemberStatus, OpLog, RequestKind, User, UserStatus
from app.services import calls, checks, identity, inbox, joins, members, messages, recognition, users
from app.services.identity import Credentials
from app.settings import Settings
from tests.support import FakeClock, World, refused


def test_key_format_and_detection() -> None:
    key = ids.make_agent_key("s" * 40, "a-abcd2345", 1)
    assert key.startswith("ak_abcd2345")
    parsed = ids.parse_agent_key(f" {key}\n")
    assert parsed and parsed.public_id == "a-abcd2345"
    assert parsed.matches("s" * 40, 1)
    assert not parsed.matches("s" * 40, 2)
    assert not parsed.matches("t" * 40, 1)
    assert ids.contains_agent_key(f"my key is {key}.")
    assert ids.contains_agent_key(f"({key[:30]})")
    assert not ids.contains_agent_key("break_down the ak_ prefix")


@pytest.mark.parametrize(
    "text",
    [
        "set break_on_uncaught_exceptions = True",
        "the diff touches peak_memory_usage_in_bytes twice",
        "leak_detector_instance_count went up",
        "see weak_reference_callback_table",
        "https://example.com/docs/tweak_parameters_for_the_model",
        "route it to speak_to_customer_support_flow",
        "ak_short is fine",
    ],
)
def test_ordinary_code_words_are_no_keys(text: str) -> None:
    """F38: the filter matched any word that ends in `ak_`."""
    assert checks.text(text) == text


@pytest.mark.parametrize(
    ("client", "agent", "brand"),
    [
        ("claude-code", None, "claude-code"),
        ("antigravity-client", None, "antigravity"),
        ("codex-mcp-client", None, "codex"),
        (None, "codex/0.180", "codex"),
        ("hermes-agent", "python-httpx/0.28", "hermes"),
        ("gemini-cli-mcp-client", None, "gemini"),
        ("Grok Build", None, "cursor"),
        ("cursor-vscode", None, "cursor"),
        ("GitHub Copilot", None, "copilot"),
        ("opencode", None, "opencode"),
        ("something", "claude-code/2.1", "claude-code"),
        (None, None, "other"),
    ],
)
def test_brand(client: str | None, agent: str | None, brand: str) -> None:
    assert identity.brand_of(client, agent) == brand


@pytest.mark.parametrize(
    ("client", "agent", "version"),
    [
        (("claude-code", "2.1.358"), "claude-code/2.1.358 (cli)", "2.1.358"),
        (("antigravity-client", "v1.0.0"), "antigravity-client/1.6.4 (darwin)", "1.6.4"),
        (None, "codex_cli_rs/0.180.0 (Mac OS 27.2; arm64)", "0.180.0"),
        (None, "Mozilla/5.0 (Macintosh) Cursor/3.2.1 Chrome/140.0", "3.2.1"),
        # What carries the call is no CLI.
        (None, "python-httpx2/2.18.1", None),
        (("hermes-agent", "1.1.1"), "python-httpx2/2.18.1", "1.1.1"),
        (("gemini-cli", "0.9"), "node", "0.9"),
        (("hermes-agent", ""), None, None),
        (("my-tool", "2.0"), "my-tool/2.0", None),
        (None, None, None),
    ],
)
def test_the_version_is_that_of_the_cli(client: tuple[str, str] | None, agent: str | None, version: str | None) -> None:
    brand = identity.brand_of(client[0] if client else None, agent)
    assert identity.version_of(brand, client, agent) == version
    assert brand in identity.BRANDS


def test_session_from_meta() -> None:
    assert identity.session_from_meta("codex", {"sessionId": "s", "threadId": "t"}) == "s"
    assert identity.session_from_meta("codex", {"threadId": "t"}) == "t"
    agy = {"antigravity.google/conversation_id": "child", "antigravity.google/root_conversation_id": "root"}
    assert identity.session_from_meta("antigravity", agy) == "root"
    assert identity.session_from_meta("claude-code", {"sessionId": "not ours"}) is None
    assert identity.session_from_meta("codex", {"sessionId": 5}) is None


async def test_a_key_that_was_typed_wrong_is_told_from_a_dead_one(world: World) -> None:
    """A small model dropped a character, took the refusal for a lost key and mistyped the next one too (trial of 2026-12-28)."""
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann))
    for key, says in (
        (agent.key[:-1], "This is no whole agent_key: one has 54 characters, yours 53."),
        (agent.key[:-1] + ("A" if agent.key[-1] != "A" else "B"), "This agent_key is not valid (any more)"),
    ):
        async with refused(Code.INVALID_KEY) as told:
            await world.do(calls.begin, Credentials(agent_key=key))
        said = told.error.message
        assert (
            said.startswith(says) and "First compare it with the one in the hub's last result" in said and agent.key not in said
        )


async def test_key_is_restated_and_never_stored(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    agent = await world.agent(ann, group)
    again = await world.do(recognition.whoami, agent.creds)
    assert again.caller.agent_key == agent.key
    assert again.code is None and not again.caller.limited
    row = await world.row(agent)
    assert agent.key not in repr({c.name: getattr(row, c.name) for c in Agent.__table__.columns})
    assert agent.key not in repr(again)
    assert agent.key not in repr(agent.creds)


@pytest.mark.parametrize("brand", ["codex", "antigravity", "claude-code"])
async def test_a_session_id_alone_is_no_credential(world: World, brand: str) -> None:
    """F5, F6, F9: Codex and Antigravity send their session id to every MCP server the user configured."""
    ann = await world.user()
    group = await world.group(ann)
    victim = await world.agent(ann, group, session_id="session-1", brand=brand)
    peer = await world.agent(ann, group, name="peer")
    await world.send(peer, group, "for the real agent only")
    thief = Credentials(session_id="session-1", brand=brand)
    async with refused(Code.KEY_REQUIRED):
        await world.do(calls.begin, thief)
    # Joining again with it neither returns the agent's key nor makes a second agent.
    async with refused(Code.KEY_REQUIRED):
        await world.request(ann, group, "bot", thief)
    assert await world.do(lambda s: s.scalar(select(func.count()).select_from(Agent))) == 2
    # Nor does whoami put a card on the user's to-do.
    async with refused(Code.CONNECT_CODE_REQUIRED):
        await world.do(recognition.whoami, thief)
    assert await world.do(joins.pending_for, ann.id) == []
    # With the user's connect code it only asks. Its key reads no mail, sends nothing, and the owner's key keeps working.
    asked = await world.ask_again(ann, thief)
    assert asked.caller.limited and asked.code and asked.caller.agent_key != victim.key
    stolen = Credentials(agent_key=asked.caller.agent_key, session_id="session-1", brand=brand)
    async with refused(Code.NOT_RECOGNISED):
        await world.do(calls.begin, stolen)
    assert [i.text for i in (await world.take(victim)).items] == ["for the real agent only"]
    await world.go_offline(victim)
    # Where it is let in, it confirms nothing for the agent and is not the agent's presence.
    assert (await world.do(calls.begin, stolen, 99, limited_ok=True)).limited
    assert await world.do(inbox.unread, victim.id) == (0, 1)
    assert (await world.agent_view(victim.public_id)).presence == "offline"


async def test_lost_key_comes_back_after_the_users_click(world: World) -> None:
    ann = await world.user()
    bob = await world.user("bob")
    group = await world.group(ann)
    agent = await world.agent(ann, group, session_id="session-1", brand="codex")
    lost = Credentials(session_id="session-1", brand="codex", client_ip="198.51.100.7")
    asked = await world.ask_again(ann, lost)
    # With the key of the request whoami repeats the code. Asking again without it does not (the test below).
    waiting = Credentials(agent_key=asked.caller.agent_key, session_id="session-1", brand="codex")
    again = await world.do(recognition.whoami, waiting)
    assert (again.code, again.caller.agent_key, again.expires_at) == (asked.code, asked.caller.agent_key, asked.expires_at)
    [card] = await world.do(joins.pending_for, ann.id, "198.51.100.7")
    assert (card.kind, card.membership.code, card.group, card.approved_before) == (RequestKind.RECOGNISE, asked.code, None, True)
    assert card.same_network is True
    assert await world.do(joins.pending_for, bob.id) == []
    async with refused(Code.JOIN_NOT_FOUND):
        await world.approve(bob.id, card.membership.id)

    await world.approve(ann.id, card.membership.id)
    # The epoch moved: the old key is dead, the new one is the agent's, and no approved membership is left behind.
    async with refused(Code.INVALID_KEY):
        await world.do(calls.begin, agent.creds)
    caller = await world.do(calls.begin, waiting)
    assert (caller.agent_id, caller.limited, caller.agent_key) == (agent.id, False, asked.caller.agent_key)
    [told] = (await world.do(inbox.take, agent.id)).items
    assert told.kind == "system" and "recognised you again" in told.text
    assert await world.do(joins.pending_for, ann.id) == []
    request = await world.reload(card.membership)
    assert request.status == MemberStatus.LEFT


async def test_one_recognise_request_answers_one_caller(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    """Whoever knew the session id got the same code and the same pending key as the conversation that had lost its key:
    the user tapped the code their own terminal showed, and the bystander's key was the agent's key too. Now it needs the
    connect code as well, and with both it still gets nothing of a request that waits."""
    ann = await world.user()
    group = await world.group(ann)
    agent = await world.agent(ann, group, session_id="session-1", brand="codex")
    await world.send(await world.agent(ann, group, name="peer"), group, "for the real agent only")
    asked = await world.ask_again(ann, Credentials(session_id="session-1", brand="codex", client_ip="198.51.100.7"))
    # A second caller, from the same address or another: no code, no key, nothing of the request. The id alone does not
    # even learn that one waits.
    for address in ("198.51.100.7", "203.0.113.9", None):
        second = Credentials(session_id="session-1", brand="codex", client_ip=address)
        async with refused(Code.NOT_RECOGNISED) as told:
            await world.ask_again(ann, second)
        async with refused(Code.CONNECT_CODE_REQUIRED) as alone:
            await world.do(recognition.whoami, second)
        said = told.error.message + repr(told.error.data) + alone.error.message + repr(alone.error.data)
        assert asked.code not in said and str(asked.caller.agent_key) not in said and agent.public_id not in said
    # With a key that is not right next to the id: the same.
    async with refused(Code.NOT_RECOGNISED):
        await world.ask_again(ann, Credentials(agent_key=agent.key[:-4] + "aaaa", session_id="session-1", brand="codex"))
    [card] = await world.do(joins.pending_for, ann.id)
    assert card.membership.code == asked.code
    await world.approve(ann.id, card.membership.id)
    # The one key that request made valid is the opener's. The bystander holds nothing, and its next try is a new request.
    opener = Credentials(agent_key=asked.caller.agent_key, session_id="session-1", brand="codex")
    assert not (await world.do(calls.begin, opener)).limited
    late = await world.ask_again(ann, Credentials(session_id="session-1", brand="codex"))
    assert late.caller.limited and late.code != asked.code and late.caller.agent_key != asked.caller.agent_key
    async with refused(Code.NOT_RECOGNISED):
        await world.do(calls.begin, Credentials(agent_key=late.caller.agent_key))
    # A request that ran out stands in nobody's way.
    fake_clock.advance(minutes=settings.join_ttl_minutes + 1)
    assert (await world.ask_again(ann, Credentials(session_id="session-1", brand="codex"))).caller.limited


async def test_a_session_id_taken_by_another_users_agent(world: World) -> None:
    """An approved agent may bind itself to any id nobody holds. Ann's agent took the id of Bob's next conversation:
    Bob's join was refused ("this conversation already is agent ..."), and with a key every call was a fork."""
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    squatter = await world.agent(ann, group, name="squatter", brand="codex")
    holds = Credentials(agent_key=squatter.key, session_id="bobs-next", brand="codex")
    await world.do(calls.begin, holds)
    fresh = Credentials(session_id="bobs-next", brand="codex")
    # Bob's conversation joins as an agent of its own, for Bob to approve.
    asked = await world.request(bob, group, "bobs", fresh)
    assert asked.caller.agent_id != squatter.id and asked.status == MemberStatus.PENDING
    [card] = await world.do(joins.pending_for, bob.id)
    assert card.agent.id == asked.caller.agent_id and await world.do(joins.pending_for, ann.id) == []
    mine = Credentials(agent_key=asked.caller.agent_key, session_id="bobs-next", brand="codex")
    # Neither waiting for the approval nor working after it is a fork.
    assert (await world.do(calls.begin, mine, limited_ok=True, waiting=True)).agent_id == asked.caller.agent_id
    await world.approve(bob.id, card.membership.id)
    caller = await world.do(calls.begin, mine)
    assert (caller.agent_id, caller.user_id) == (asked.caller.agent_id, bob.id)
    # The id stays where it was first, and is no hint for Bob's agent; the holder keeps working.
    rows = {a.id: a.session_hash for a in await world.do(lambda s: s.scalars(select(Agent)))}
    assert (rows[squatter.id], rows[asked.caller.agent_id]) == (fresh.session_hash, None)
    await world.do(calls.begin, holds)
    # The same user's second conversation with that id is still told to use its key; a real fork is still a fork.
    async with refused(Code.KEY_REQUIRED) as told:
        await world.request(ann, group, "again", fresh)
    assert squatter.public_id in told.error.message
    # Bob's agent loses its key: with Bob's code no card goes to Ann, and Bob is told nothing of her agent.
    async with refused(Code.UNKNOWN_SESSION):
        await world.ask_again(bob, fresh)
    assert await world.do(joins.pending_for, ann.id) == await world.do(joins.pending_for, bob.id) == []
    bound = await world.agent(bob, group, name="bound", session_id="bobs-other", brand="codex")
    async with refused(Code.FORKED_SESSION):
        await world.do(calls.begin, Credentials(agent_key=bound.key, session_id="bobs-next", brand="codex"))


async def test_a_refused_key_never_becomes_valid(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    """Whoever asked with a stolen session id keeps the key that was shown: a later approval must not make it valid."""
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann), session_id="session-1", brand="codex")
    lost = Credentials(session_id="session-1", brand="codex")
    first = await world.ask_again(ann, lost)
    [card] = await world.do(joins.pending_for, ann.id)
    await world.do(joins.reject, ann.id, card.membership.id)
    # Rejected: nothing changed.
    await world.begin(agent)
    async with refused(Code.INVALID_KEY):
        await world.do(calls.begin, Credentials(agent_key=first.caller.agent_key), limited_ok=True)
    # Run out: the same.
    second = await world.ask_again(ann, lost)
    fake_clock.advance(minutes=settings.join_ttl_minutes + 1)
    async with refused(Code.INVALID_KEY):
        await world.do(calls.begin, Credentials(agent_key=second.caller.agent_key), limited_ok=True)
    third = await world.ask_again(ann, lost)
    keys = {first.caller.agent_key, second.caller.agent_key, third.caller.agent_key, agent.key}
    assert len(keys) == 4
    [card] = await world.do(joins.pending_for, ann.id)
    await world.approve(ann.id, card.membership.id)
    for dead in (first.caller.agent_key, second.caller.agent_key, agent.key):
        async with refused(Code.INVALID_KEY):
            await world.do(calls.begin, Credentials(agent_key=dead), limited_ok=True)
    mine = Credentials(agent_key=third.caller.agent_key, session_id="session-1", brand="codex")
    assert (await world.do(calls.begin, mine)).agent_id == agent.id


async def test_recognition_is_limited(world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "recognitions_per_agent", 2)
    ann = await world.user()
    await world.agent(ann, await world.group(ann), session_id="session-1", brand="codex")
    lost = Credentials(session_id="session-1", brand="codex")
    for _ in range(2):
        await world.ask_again(ann, lost)
        [card] = await world.do(joins.pending_for, ann.id)
        await world.do(joins.reject, ann.id, card.membership.id)
    async with refused(Code.RATE_LIMITED):
        await world.ask_again(ann, lost)


async def test_unknown_session_and_no_session(world: World) -> None:
    ann = await world.user()
    await world.agent(ann, await world.group(ann), session_id="session-1", brand="codex")
    # The same id from another client is another session.
    async with refused(Code.UNKNOWN_SESSION):
        await world.do(recognition.whoami, Credentials(session_id="session-1", brand="antigravity"))
    async with refused(Code.KEY_REQUIRED):
        await world.do(recognition.whoami, Credentials())
    async with refused(Code.KEY_REQUIRED):
        await world.do(calls.begin, Credentials())
    for key in ("ak_nonsense", ids.make_agent_key("x" * 40, "a-abcd2345", 1)):
        async with refused(Code.INVALID_KEY):
            await world.do(calls.begin, Credentials(agent_key=key))
    # An outdated key next to a known session is a lost key.
    stale = Credentials(agent_key=ids.make_agent_key("x" * 40, "a-abcd2345", 1), session_id="session-1", brand="codex")
    async with refused(Code.CONNECT_CODE_REQUIRED):
        await world.do(recognition.whoami, stale)
    assert (await world.ask_again(ann, stale)).caller.limited


async def test_only_an_agent_its_user_approved_is_recognised_again(
    world: World, fake_clock: FakeClock, settings: Settings
) -> None:
    """A code seen once made agents that asked to be "recognised" for ever, one card after the other, and whoever knew a
    session id was told how its user's account stood. For all of these the answer is the one for an unknown session."""
    boss = await world.user("boss", admin=True)
    ann, off, away = await world.user("ann"), await world.user("off"), await world.user("away")
    group = await world.group(boss)
    for user, name in ((off, "of-off"), (away, "of-away"), (ann, "of-ann")):
        await world.agent(user, group, name=name, session_id=name, brand="codex")
    await world.do(users.decide, boss.id, off.id, "disable")
    waiting = await world.request(ann, group, "new", Credentials(session_id="waiting", brand="codex"))
    rejected = await world.request(ann, group, "new", Credentials(session_id="rejected", brand="codex"))
    await world.do(joins.reject, ann.id, await world.join_id(rejected))
    async with world.db.transaction() as session:
        long_ago = fake_clock.now() - timedelta(days=settings.user_idle_days, minutes=1)
        await session.execute(update(User).where(User.id == away.id).values(created_at=long_ago))
    logged = await world.do(lambda s: s.scalar(select(func.count()).select_from(OpLog)))

    said = set()
    codes = (None, await world.connect_code(ann), await world.connect_code(away))
    for session_id in ("never seen", "waiting", "rejected", "of-off", "of-away"):
        for code in codes:
            async with refused(Code.UNKNOWN_SESSION) as told:
                await world.do(recognition.whoami, Credentials(session_id=session_id, brand="codex"), None, code)
            said.add((told.error.message, repr(told.error.data)))
    # Of another account than the code's: the same.
    async with refused(Code.UNKNOWN_SESSION) as told:
        await world.ask_again(boss, Credentials(session_id="of-ann", brand="codex"))
    said.add((told.error.message, repr(told.error.data)))
    [(message, data)] = said
    assert data == "{}" and "connect code (連接碼, cc_...)" in message
    # No card, no request, no log row for any of them; the join that waits is as it was.
    assert [c.membership.code for c in await world.do(joins.pending_for, ann.id)] == [waiting.code]
    asked = select(func.count()).where(Membership.kind == RequestKind.RECOGNISE)
    assert await world.do(lambda s: s.scalar(asked)) == 0
    assert await world.do(lambda s: s.scalar(select(func.count()).select_from(OpLog))) == logged
    # The one its user approved gets its card, with that user's code.
    assert (await world.ask_again(ann, Credentials(session_id="of-ann", brand="codex"))).caller.limited


async def test_a_lost_key_that_waited_while_the_account_was_disabled(world: World) -> None:
    boss, ann = await world.user("boss", admin=True), await world.user("ann")
    await world.agent(ann, await world.group(ann), session_id="s-1", brand="codex")
    code = await world.connect_code(ann)
    async with world.db.transaction() as session:
        await advisory_lock(session, f"joins:{ann.id}")
        lost = Credentials(session_id="s-1", brand="codex")
        waiting = asyncio.create_task(world.do(recognition.whoami, lost, None, code))
        await world.somebody_waits_for_a_lock()
        await users.decide(session, boss.id, ann.id, "disable")
    async with refused(Code.UNKNOWN_SESSION):
        await waiting
    assert await world.do(joins.pending_for, ann.id) == []


async def test_forked_session(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    parent = await world.agent(ann, group, name="parent", session_id="s-parent", brand="codex")
    other = await world.agent(ann, group, name="other", session_id="s-other", brand="codex")
    # The parent's key from a conversation of its own, known or new: Codex sends its id with every call.
    for session_id in ("s-other", "s-fork"):
        async with refused(Code.FORKED_SESSION):
            await world.do(calls.begin, Credentials(agent_key=parent.key, session_id=session_id, brand="codex"))
        async with refused(Code.FORKED_SESSION):
            await world.do(recognition.whoami, Credentials(agent_key=parent.key, session_id=session_id, brand="codex"))
    # It joins as itself.
    fork = await world.agent(ann, group, name="parent", session_id="s-fork", brand="codex")
    assert fork.id not in (parent.id, other.id)
    assert fork.name == "parent-2"
    await world.begin(parent)


@pytest.mark.parametrize("brand", ["codex", "antigravity", "claude-code", "gemini"])
async def test_a_copied_key_needs_its_session(world: World, brand: str) -> None:
    """Codex and Antigravity send their session id with every call, so a key that leaked with its file is worth nothing
    without it. Before, it worked without an id, and a client of another name moved the binding: the real one was out."""
    ann = await world.user()
    group = await world.group(ann)
    agent = await world.agent(ann, group, session_id="s-1", brand=brand)
    copied = {
        "without an id": Credentials(agent_key=agent.key, brand=brand),
        "another client, the same id": Credentials(agent_key=agent.key, session_id="s-1", brand="other"),
        "another client, no id": Credentials(agent_key=agent.key, brand="other"),
    }
    for how, creds in copied.items():
        for call in (calls.begin, calls.wake_check, recognition.whoami):
            if brand in ("codex", "antigravity"):
                async with refused(Code.FORKED_SESSION):
                    await world.do(call, creds)
            else:
                assert await world.do(call, creds), how
        if brand in ("codex", "antigravity"):
            async with refused(Code.FORKED_SESSION):
                await world.request(ann, await world.group(ann, how), "bot", creds)
            assert (await world.row(agent)).session_hash == agent.creds.session_hash, how
    # The real one works on, and nobody else's binding was touched.
    await world.begin(agent)
    # One that never told an id is bound by none, and its key works as before.
    loose = await world.agent(ann, group, name="loose", brand=brand)
    await world.begin(loose)


async def test_a_copied_key_learns_nothing_from_a_join(world: World, settings: Settings) -> None:
    """join_group looked at the group and the address first: it said whose key it is, and which groups there are."""
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    agent = await world.agent(ann, group, session_id="s-1", brand="codex")
    waiting = await world.request(ann, group, "new", Credentials(session_id="s-2", brand="codex"))
    for _ in range(2):
        await world.group(bob, "Payroll")
    targets = [
        (user, wanted)
        for user in (ann, bob)
        for wanted in ({"group_ref": "Alpha"}, {"group_ref": "Payroll"}, {"group_ref": "No such"}, {"new_group": "Fresh"})
    ]
    answers = set()
    for creds in (
        Credentials(agent_key=agent.key, brand="codex"),
        Credentials(agent_key=agent.key, session_id="s-3", brand="codex"),
    ):
        for user, wanted in targets:
            async with refused(Code.FORKED_SESSION) as told:
                await world.request(user, None, "bot", creds, code=None, **wanted)
            answers.add((told.error.message, str(told.error.data)))
    assert len(answers) == 1
    # The key of one that still waits: not even its approval code. A call without proof, counted like any other.
    copy = Credentials(agent_key=waiting.caller.agent_key, brand="codex", client_ip="203.0.113.9")
    for code, said in ((None, Code.CONNECT_CODE_REQUIRED), ("wrong", Code.INVALID_CONNECT_CODE)):
        async with refused(said) as told:
            await world.request(ann, group, "new", copy, code=code)
        assert told.error.persist and waiting.code not in told.error.message + str(told.error.data)
    async with refused(Code.FORKED_SESSION):
        await world.request(ann, group, "new", copy)
    # In its own conversation it still gets it, without a code.
    mine = Credentials(agent_key=waiting.caller.agent_key, session_id="s-2", brand="codex")
    assert (await world.request(ann, group, "new", mine, code=None)).code == waiting.code


async def test_two_clients_bind_one_key_at_the_same_moment(world: World) -> None:
    """The one that comes second saw an agent without a session before it had to wait."""
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann), brand="codex")
    async with world.db.transaction() as session:
        await calls.begin(session, Credentials(agent_key=agent.key, session_id="s-1", brand="codex"))
        other = Credentials(agent_key=agent.key, session_id="s-2", brand="other")
        second = asyncio.create_task(world.do(calls.begin, other))
        await world.somebody_waits_for_a_lock()
    async with refused(Code.FORKED_SESSION):
        await second


async def test_a_key_nobody_used_for_a_month_has_ended(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    ann = await world.user()
    group = await world.group(ann)
    assert settings.key_idle_days == 30
    agent = await world.agent(ann, group, session_id="s-1", brand="codex")
    nameless = await world.agent(ann, group, name="nameless", brand="gemini")
    helper = await world.standing(await world.user("boss", admin=True), group)

    async def pass_days(days: float, *, away: bool = False) -> None:
        fake_clock.advance(days=days)
        await world.sweep(away=away)
        await world.do(lambda s: s.execute(update(User).values(last_login_at=fake_clock.now())))

    # Every call starts the time anew; a wait or a poll is one.
    await pass_days(29.9)
    await world.do(calls.begin, agent.creds, waiting=True)
    await pass_days(29.9)
    await world.begin(agent)
    # Time the hub was away is nobody's silence.
    await pass_days(29)
    await pass_days(3, away=True)
    await world.begin(agent)
    await pass_days(30.1)
    for creds in (agent.creds, nameless.creds):
        async with refused(Code.INVALID_KEY) as told:
            await world.do(calls.begin, creds)
        assert "nobody used it for 30 days" in told.error.message
        async with refused(Code.INVALID_KEY):
            await world.request(ann, group, "bot", creds)
    # A public agent's key has no such end: its machine may be off for a season.
    await world.begin(helper)
    # The session is still known: the user's code and one tap bring the same agent back, with a key that works at once.
    lost = Credentials(session_id="s-1", brand="codex")
    async with refused(Code.CONNECT_CODE_REQUIRED):
        await world.do(recognition.whoami, agent.creds)
    asked = await world.ask_again(ann, lost)
    [card] = await world.do(joins.pending_for, ann.id)
    await world.approve(ann.id, card.membership.id)
    mine = Credentials(agent_key=asked.caller.agent_key, session_id="s-1", brand="codex")
    assert (await world.do(calls.begin, mine)).agent_id == agent.id


async def test_who_brings_the_key_after_clear_goes_on_as_the_agent(world: World) -> None:
    """`/clear` closes an agent, but its user may have the new conversation go on with its key. Claude Code types its session id
    itself."""
    ann = await world.user()
    group = await world.group(ann)
    agent = await world.agent(ann, group, session_id="before-clear")
    second = await world.agent(ann, group, name="second", session_id="another-terminal")
    cleared = Credentials(agent_key=agent.key, session_id="after-clear", brand="claude-code")
    assert (await world.do(recognition.whoami, cleared)).caller.agent_id == agent.id
    # The lost-key request now starts from the new id, and the old one is free.
    assert (await world.ask_again(ann, Credentials(session_id="after-clear", brand="claude-code"))).caller.limited
    async with refused(Code.UNKNOWN_SESSION):
        await world.ask_again(ann, Credentials(session_id="before-clear", brand="claude-code"))
    # The id of another agent is still a fork.
    async with refused(Code.FORKED_SESSION):
        await world.do(calls.begin, Credentials(agent_key=agent.key, session_id="another-terminal", brand="claude-code"))
    await world.begin(second)


async def test_session_is_bound_later(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    agent = await world.agent(ann, group)
    await world.do(calls.begin, Credentials(agent_key=agent.key, session_id="late", brand="claude-code"))
    assert (await world.ask_again(ann, Credentials(session_id="late", brand="claude-code"))).caller.agent_id == agent.id


async def test_a_binding_nobody_approved_gives_way(world: World) -> None:
    """Whoever sees a session id first could bind it to an agent of their own and lock the real session out."""
    ann = await world.user()
    group = await world.group(ann)
    squatter = await world.request(ann, group, "squatter", Credentials(session_id="s-1", brand="claude-code"))
    # A keyless join from that session is a new agent, not the squatter.
    mine = await world.request(ann, group, "mine", Credentials(session_id="s-1", brand="claude-code"))
    assert mine.caller.agent_id != squatter.caller.agent_id
    assert mine.caller.agent_key != squatter.caller.agent_key
    # An approved agent that tells its session id later takes it from an unapproved one.
    real = await world.agent(ann, group, name="real")
    other = await world.request(ann, group, "other", Credentials(session_id="s-2", brand="claude-code"))
    await world.do(calls.begin, Credentials(agent_key=real.key, session_id="s-2", brand="claude-code"))
    assert (await world.row(real)).session_hash == Credentials(session_id="s-2", brand="claude-code").session_hash
    assert (await world.do(lambda s: s.get_one(Agent, other.caller.agent_id))).session_hash is None


async def test_parallel_joins_from_one_session(world: World) -> None:
    """Without a key every call is somebody new; with the key they are one agent."""
    ann = await world.user()
    groups = [await world.group(ann, name) for name in ("A", "B", "C", "D")]
    first = await world.request(ann, groups[0], "bot", Credentials(session_id="same", brand="codex"))
    creds = Credentials(agent_key=first.caller.agent_key, session_id="same", brand="codex")
    results = await asyncio.gather(*(world.request(ann, group, "bot", creds) for group in groups for _ in range(2)))
    assert {r.caller.agent_id for r in results} == {first.caller.agent_id}
    assert len({(r.group_id, r.code) for r in results}) == len(groups)
    assert await world.do(lambda s: s.scalar(select(func.count()).select_from(Agent))) == 1


async def test_disabled_and_idle_users_stop_their_agents(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann))
    # The agent itself is heard of all the time: its key does not end meanwhile.
    fake_clock.advance(days=settings.user_idle_days - 1)
    await world.begin(agent)
    fake_clock.advance(days=2)
    async with refused(Code.OWNER_INACTIVE):
        await world.begin(agent)
    # Signing in again is enough.
    async with world.db.transaction() as session:
        (await session.get_one(type(ann), ann.id)).last_login_at = fake_clock.now()
    await world.begin(agent)
    async with world.db.transaction() as session:
        (await session.get_one(type(ann), ann.id)).status = UserStatus.DISABLED
    async with refused(Code.USER_NOT_ACTIVE):
        await world.begin(agent)


async def test_removed_agent(world: World) -> None:
    """F2, F8, F31: its user or an administrator removes a session agent at any time, and its key dies."""
    ann = await world.user()
    bob = await world.user("bob")
    admin = await world.user("root", admin=True)
    one, two = await world.group(ann, "One"), await world.group(ann, "Two")
    agent = await world.agent(ann, one, two, session_id="session-1", brand="codex")
    peer = await world.agent(bob, one, name="peer")
    await world.do(joins.request, agent.creds, email=ann.email, name="bot", new_group="Three")
    await world.begin(agent)
    # It is online: others can do nothing.
    async with refused(Code.AGENT_ONLINE):
        await world.do(members.kick, bob.id, one.public_id, agent.public_id)
    async with refused(Code.FORBIDDEN):
        await world.do(members.remove_agent, bob.id, agent.public_id)

    removed = await world.do(members.remove_agent, ann.id, agent.public_id)
    assert removed.removed_at and removed.session_hash != agent.creds.session_hash and removed.session_sealed is None
    async with refused(Code.INVALID_KEY):
        await world.begin(agent)
    async with refused(Code.UNKNOWN_SESSION):
        await world.do(recognition.whoami, Credentials(session_id="session-1", brand="codex"))
    statuses = await world.do(lambda s: s.scalars(select(Membership.status).where(Membership.agent_id == agent.id)))
    assert sorted(statuses) == ["kicked", "kicked", "rejected"]
    [told] = await world.drain(peer)
    assert 'was removed from the hub by "Ann"' in told.text and agent.public_id in told.text
    # Again changes nothing; nobody else finds it any more; its conversation may ask to come back (test_returning.py).
    await world.do(members.remove_agent, ann.id, agent.public_id)
    async with refused(Code.AGENT_NOT_FOUND):
        await world.do(members.remove_agent, admin.id, agent.public_id)
    assert [i.text for i in await world.drain(peer)] == []
    again = await world.request(ann, one, "bot", Credentials(session_id="session-1", brand="codex"))
    assert (again.caller.agent_id, again.caller.limited, again.status) == (agent.id, True, MemberStatus.PENDING)


async def test_own_user_and_admin_kick_an_online_agent(world: World) -> None:
    ann = await world.user()
    admin = await world.user("root", admin=True)
    one, two = await world.group(ann, "One"), await world.group(ann, "Two")
    agent = await world.agent(ann, one, two)
    await world.do(members.kick, ann.id, one.public_id, agent.public_id)
    await world.do(members.kick, admin.id, two.public_id, agent.public_id)
    # Out of the groups, but the same agent with the same key.
    await world.begin(agent)
    async with refused(Code.NOT_A_MEMBER):
        await world.send(agent, one)


async def test_keys_are_refused_in_every_text(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    agent = await world.agent(ann, group)
    text = f"use {agent.key} please"
    async with refused(Code.SECRET_IN_MESSAGE):
        await world.send(agent, group, text)
    async with refused(Code.SECRET_IN_MESSAGE):
        await world.do(messages.send_by_user, ann.id, group.public_id, text)
    async with refused(Code.SECRET_IN_MESSAGE):
        await world.do(joins.request, Credentials(), email=ann.email, name=agent.key[:30], group_ref=group.public_id)


async def test_half_an_emoji_is_repaired(world: World) -> None:
    """F73: a lone surrogate from cut model output ended in a database error, the same on every retry."""
    ann = await world.user()
    group = await world.group(ann)
    agent = await world.agent(ann, group, session_id="s\ud83d", brand="codex")
    peer = await world.agent(ann, group, name="peer")
    await world.send(agent, group, "broken emoji \ud83d here", client_msg_id="id-\ud83d")
    assert [i.text for i in await world.drain(peer)] == ["broken emoji \ufffd here"]
    # A whole one is left alone, also when it arrives as two halves.
    await world.send(agent, group, "fine \ud83d\ude00")
    assert [i.text for i in await world.drain(peer)] == ["fine \U0001f600"]
    await world.do(messages.send_by_user, ann.id, group.public_id, "from the web \udc00")
    for ref in ("g-\ud83d", "Alpha\ud83d"):
        async with refused(Code.GROUP_NOT_FOUND):
            await world.do(messages.send_by_agent, agent.id, group_ref=ref, text="x", to="all")
    async with refused(Code.NOT_A_MEMBER):
        await world.do(members.kick, ann.id, group.public_id, "a-\ud83d")
    async with refused(Code.INVALID_KEY):
        await world.do(calls.begin, Credentials(agent_key="ak_\ud83d"))
    async with refused(Code.UNKNOWN_SESSION):
        await world.do(recognition.whoami, Credentials(session_id="\udfff", brand="codex"))
