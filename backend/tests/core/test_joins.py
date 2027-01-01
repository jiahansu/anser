import asyncio
from dataclasses import replace

import pytest
from sqlalchemy import event, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import texts
from app.db import advisory_lock
from app.errors import Code
from app.models import Agent, Base, Group, Membership, MemberStatus, OpLog, RequestKind, User, UserIdentity
from app.services import (
    access,
    calls,
    directory,
    groups,
    history,
    inbox,
    joins,
    members,
    ops,
    people,
    recognition,
    sharing,
    upkeep,
    users,
)
from app.services.access import Person
from app.services.identity import Credentials
from app.settings import Settings
from tests.support import THEIR_OWN, FakeClock, World, refused


async def count(world: World, model: type) -> int:
    return await world.do(lambda s: s.scalar(select(func.count()).select_from(model)))


async def join(
    world: World, email: str, group: str, name: str = "bot", code: str | None = THEIR_OWN, **creds: str
) -> joins.JoinResult:
    """With the connect code of that address, unless another one or none is given."""
    if code == THEIR_OWN:
        user = await world.do(people.by_address, email)
        assert user
        code = await world.connect_code(user)
    return await world.do(joins.request, Credentials(**creds), email=email, name=name, connect_code=code, group_ref=group)


async def test_request_approve_and_first_message(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann, "Alpha")
    result = await world.request(ann, group, "bot")
    assert result.status == MemberStatus.PENDING
    assert result.code and len(result.code) == 7 and result.code[3] == "-" and not set(result.code) & set("0O1IL")
    assert result.caller.agent_key and not result.caller.approved
    assert (await world.do(joins.pending_for, ann.id))[0].agent.shown_presence == "idle"  # seen, by this very call
    creds = Credentials(agent_key=result.caller.agent_key)
    # Pending: it can wait and see that nothing is there, but not send or look around.
    caller = await world.do(calls.begin, creds)
    async with refused(Code.JOIN_PENDING):
        await world.do(groups.require_member, group.id, caller.agent_id)
    async with refused(Code.JOIN_PENDING):
        await world.do(directory.list_groups_for_agent, caller.agent_id)

    [card] = await world.do(joins.pending_for, ann.id)
    assert (card.kind, card.membership.code, card.agent.id, card.group.id) == (
        RequestKind.JOIN,
        result.code,
        caller.agent_id,
        group.id,
    )
    await world.approve(ann.id, card.membership.id)
    batch = await world.do(inbox.take, caller.agent_id)
    assert [(i.no, i.kind, i.audience) for i in batch.items] == [(1, "system", "group")]
    assert f'agent {caller.public_id} ("bot") joined group {group.public_id} ("Alpha"), approved by "Ann"' in batch.items[0].text
    assert (await world.do(calls.begin, creds)).approved
    assert not await world.do(joins.pending_for, ann.id)
    async with refused(Code.JOIN_CLOSED):
        await world.approve(ann.id, card.membership.id)


async def test_the_members_are_told_who_came(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    first = await world.agent(ann, group, name="first")
    result = await world.request(ann, group, "second")
    await world.approve(ann.id, await world.join_id(result))
    [told] = await world.drain(first)
    assert told.kind == "system" and f'agent {result.caller.public_id} ("second") joined' in told.text


async def test_only_the_named_user_decides(world: World) -> None:
    ann, bob = await world.user("ann"), await world.user("bob", admin=True)
    group = await world.group(ann)
    join_id = await world.join_id(await world.request(ann, group, "bot"))
    for decision in (world.approve, lambda user, join: world.do(joins.reject, user, join)):
        async with refused(Code.JOIN_NOT_FOUND):
            await decision(bob.id, join_id)
    assert await world.do(joins.pending_for, bob.id) == []


# --- who may ask (section 3, point 2) ---


class Watch:
    """What the calls inside of `with` say to the database."""

    def __init__(self, world: World) -> None:
        self._engine = world.db.engine.sync_engine
        self.said: list[str] = []

    def _note(self, _connection: object, _cursor: object, statement: str, *_: object) -> None:
        self.said.append(statement)

    def __enter__(self) -> "Watch":
        event.listen(self._engine, "before_cursor_execute", self._note)
        return self

    def __exit__(self, *_: object) -> None:
        event.remove(self._engine, "before_cursor_execute", self._note)


async def everything(world: World) -> dict[str, list[str]]:
    """Every row of every table."""
    async with world.db.transaction() as session:
        return {
            table.name: sorted(map(repr, (await session.execute(select(table))).all())) for table in Base.metadata.sorted_tables
        }


async def test_who_needs_a_connect_code(world: World) -> None:
    """The table of who passes what, row by row."""
    ann, bob, boss = await world.user("ann"), await world.user("bob"), await world.user("boss", admin=True)
    group, other = await world.group(ann, "Alpha"), await world.group(ann, "Other")
    # Without a key: this account's live code, and nothing else.
    for user, code, said in (
        (ann, None, Code.CONNECT_CODE_REQUIRED),
        (ann, " ", Code.CONNECT_CODE_REQUIRED),
        (ann, "cc_" + "2" * 20, Code.INVALID_CONNECT_CODE),
        (ann, await world.connect_code(bob), Code.INVALID_CONNECT_CODE),
        (bob, await world.connect_code(ann), Code.INVALID_CONNECT_CODE),
    ):
        async with refused(said) as told:
            await world.request(user, group, "bot", code=code)
        assert told.error.data == {} and "Keep passing" not in told.error.message
        async with refused(said):
            await world.request(user, None, "bot", code=code, new_group="Mine")
    assert await count(world, Agent) == 0 and await count(world, Membership) == 0
    first = await world.request(ann, group, "bot")
    assert first.status == MemberStatus.PENDING

    # The key of an agent nobody approved: its open request again, unchanged, by the group's id or its name ...
    creds = Credentials(agent_key=first.caller.agent_key)
    for code in (None, "wrong", THEIR_OWN):
        again = await world.request(ann, group, "another name", creds, code=code)
        assert (again.code, again.expires_at, again.name) == (first.code, first.expires_at, "bot")
        assert again.caller.agent_key == first.caller.agent_key
    assert (await world.request(ann, None, "bot", creds, code=None, group_ref="alpha")).code == first.code
    # ... but nothing new, and not under another address. It is told to keep its key.
    for code, said in ((None, Code.CONNECT_CODE_REQUIRED), ("wrong", Code.INVALID_CONNECT_CODE)):
        for user, wanted in ((ann, {"group_ref": other.public_id}), (ann, {"new_group": "Mine"}), (bob, {"group_ref": "Alpha"})):
            async with refused(said) as told:
                await world.request(user, None, "bot", creds, code=code, **wanted)
            assert "Keep passing your agent_key" in told.error.message
    second = await world.request(ann, other, "bot", creds)
    founding = await world.request(ann, None, "bot", creds, new_group="Mine")
    assert (await world.request(ann, None, "bot", creds, code=None, new_group="mine")).code == founding.code
    assert {second.caller.agent_id, founding.caller.agent_id} == {first.caller.agent_id} and await count(world, Agent) == 1

    # The key of an agent this user approved: no code, and one that comes along is not looked at.
    await world.approve(ann.id, await world.join_id(first))
    for n, code in enumerate((None, "wrong", await world.connect_code(bob))):
        further = await world.group(ann, f"Further {n}")
        assert (await world.request(ann, further, "bot", creds, code=code)).status == MemberStatus.PENDING
    async with refused(Code.EMAIL_MISMATCH):
        await world.request(bob, group, "bot", creds)
    # A public agent.
    helper = await world.standing(boss)
    async with refused(Code.USE_WEB_UI):
        await world.request(boss, group, "helper", helper.creds)


async def test_asking_again_finds_its_own_group(world: World) -> None:
    """Two groups share a name: without a code it is still the request it made."""
    ann = await world.user()
    first = await world.request(ann, await world.group(ann, "Twin"), "bot")
    await world.group(ann, "twin")
    creds = Credentials(agent_key=first.caller.agent_key)
    assert (await world.request(ann, None, "bot", creds, code=None, group_ref="TWIN")).code == first.code


async def test_a_refused_join_leaves_nothing(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    """It only reads: no agent, no request, no log row, no hint, no session bound, no request closed. Last of all it is
    counted. Whoever names a colleague's address leaves no trace with that colleague."""
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    await world.agent(ann, await world.group(ann, "Own"), session_id="approved", brand="codex")
    late = await world.request(ann, group, "late", Credentials(session_id="late", brand="codex"))
    fake_clock.advance(minutes=settings.join_ttl_minutes + 1)
    key, ip = late.caller.agent_key, "203.0.113.9"
    here, there = {"group_ref": group.public_id}, {"group_ref": "no such group"}
    calls_without_proof = [
        (Credentials(client_ip=ip), here),
        (Credentials(client_ip=ip), there),
        (Credentials(client_ip=ip), {"new_group": "Mine"}),
        # The id of a conversation the hub knows.
        (Credentials(session_id="approved", brand="codex", client_ip=ip), here),
        # An agent nobody approved, whose request has just run out; from its own conversation and from another one.
        (Credentials(agent_key=key, session_id="late", brand="codex", client_ip=ip), here),
        (Credentials(agent_key=key, session_id="elsewhere", brand="codex", client_ip=ip), here),
        (Credentials(agent_key=key, client_ip=ip), there),
        (Credentials(agent_key=key, client_ip=ip), here | {"email": bob.email}),
        (Credentials(agent_key="ak_nonsense", client_ip=ip), here),
    ]
    for creds, wanted in calls_without_proof:
        # A live code, but of the other account.
        strange = await world.connect_code(ann if "email" in wanted else bob)
        for code, said in ((None, Code.CONNECT_CODE_REQUIRED), (strange, Code.INVALID_CONNECT_CODE)):
            before = await everything(world)
            with Watch(world) as watch:
                async with refused(Code.INVALID_KEY if creds.agent_key == "ak_nonsense" else said):
                    await world.request(ann, None, "bot", creds, code=code, **wanted)
            after = await everything(world)
            [counted] = set(after.pop("rate_events")) - set(before.pop("rate_events"))
            assert f"join-ip:{ip}" in counted and after == before, (creds, wanted, code)
            # Nothing but reads without a row lock, and the count as the last word.
            *reads, last = watch.said
            assert last.startswith("INSERT INTO rate_events")
            assert all(s.startswith("SELECT") and " FOR " not in s and "pg_notify" not in s for s in reads), reads
    assert await world.do(upkeep.overdue_joins) == [await world.join_id(late)]


async def test_no_account_is_looked_up_by_the_address_a_stranger_names(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    ann = await world.user()
    group = await world.group(ann)
    agent = await world.agent(ann, group)
    looked_up: list[str] = []
    real = people.by_address

    async def spy(session: AsyncSession, address: str) -> User | None:
        looked_up.append(address)
        return await real(session, address)

    monkeypatch.setattr(people, "by_address", spy)
    first = await world.request(ann, group, "bot")
    for creds in (Credentials(), Credentials(agent_key=first.caller.agent_key)):
        for code, said in ((None, Code.CONNECT_CODE_REQUIRED), ("cc_" + "2" * 20, Code.INVALID_CONNECT_CODE)):
            async with refused(said):
                await world.request(ann, None, "bot", creds, code=code, new_group="Mine")
    assert looked_up == []
    await world.request(ann, group, "bot", agent.creds)
    assert looked_up == [ann.email]


async def test_proof_comes_before_everything_else(world: World, settings: Settings) -> None:
    """A caller without it learns nothing of a session, a group or how much waits: the same refusal each time."""
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    agent = await world.agent(ann, group, session_id="known", brand="codex")
    first = await world.request(ann, group, "new-0")
    for i in range(1, settings.max_pending_new):
        await world.request(ann, group, f"new-{i}")
    known = Credentials(session_id="known", brand="codex")
    cases = (
        (Credentials(), group.public_id, Code.TOO_MANY_PENDING),
        (Credentials(), "no such group", Code.GROUP_NOT_FOUND),
        (known, group.public_id, Code.KEY_REQUIRED),
    )
    for code, answer in ((None, Code.CONNECT_CODE_REQUIRED), ("wrong", Code.INVALID_CONNECT_CODE)):
        said = set()
        for creds, ref, _ in cases:
            async with refused(answer) as told:
                await world.request(ann, None, "bot", creds, code=code, group_ref=ref)
            said.add(told.error.message)
        assert len(said) == 1 and agent.public_id not in said.pop()
    # Also with the key of an agent nobody approved: it cannot ask which names of groups exist.
    said = set()
    for ref in ("Alpha", "no such group", "g-222222222222"):
        async with refused(Code.INVALID_CONNECT_CODE) as told:
            await world.request(bob, None, "bot", Credentials(agent_key=first.caller.agent_key), code="wrong", group_ref=ref)
        said.add(told.error.message)
    assert len(said) == 1
    # With the code each of them is told what is the matter.
    for creds, ref, answer in cases:
        async with refused(answer) as told:
            await world.request(ann, None, "bot", creds, group_ref=ref)
    assert agent.public_id in told.error.message


@pytest.mark.parametrize("ended_by", ["replace", "disable"])
@pytest.mark.parametrize("keyed", [False, True])
async def test_a_request_that_waited_while_the_code_was_ended(world: World, ended_by: str, keyed: bool) -> None:
    """The code was good when the call came in; then the call waited for this user's requests while the code was ended."""
    boss, ann = await world.user("boss", admin=True), await world.user("ann")
    group, other = await world.group(ann), await world.group(ann, "Other")
    creds = Credentials(client_ip="203.0.113.9")
    if keyed:
        creds = replace(creds, agent_key=(await world.request(ann, other, "bot", creds)).caller.agent_key)
    agents = await count(world, Agent)
    async with world.db.transaction() as session:
        await advisory_lock(session, f"joins:{ann.id}")
        waiting = asyncio.create_task(world.request(ann, group, "bot", creds))
        await world.somebody_waits_for_a_lock()
        if ended_by == "replace":
            await joins.replace_code(session, ann.id)
        else:
            await users.decide(session, boss.id, ann.id, "disable")
    async with refused(Code.INVALID_CONNECT_CODE) as told:
        await waiting
    assert ("Keep passing your agent_key" in told.error.message) is keyed
    assert await count(world, Agent) == agents and await world.do(joins.pending_for, ann.id) == []


async def test_replacing_the_code_rejects_what_strangers_asked(world: World, fake_clock: FakeClock) -> None:
    """The button is for a code somebody else has: what may have come in with it goes, and nothing else does. That is also a
    "recognise again": who asks for it shows no key, and a tap on its card would hand the agent over."""
    ann, bob = await world.user("ann"), await world.user("bob")
    group, other = await world.group(ann, "Alpha"), await world.group(ann, "Other")
    own = await world.agent(ann, group, name="own", session_id="own", brand="codex")
    ran_out = await world.request(ann, group, "ran-out")
    fake_clock.advance(minutes=31)
    joining = await world.request(ann, group, "stranger")
    await world.request(ann, other, "stranger", Credentials(agent_key=joining.caller.agent_key))
    founding = await world.request(ann, None, "founder", new_group="Fresh")
    further = await world.request(ann, other, "own", own.creds)
    lost = await world.ask_again(ann, Credentials(session_id="own", brand="codex"))
    card = next(c for c in await world.do(joins.pending_for, ann.id) if c.kind == RequestKind.RECOGNISE)
    bobs = await world.request(bob, group, "bobs")
    old = await world.connect_code(ann)

    issued = await world.do(joins.replace_code, ann.id)
    assert {c.membership.code for c in await world.do(joins.pending_for, ann.id)} == {further.code}
    assert [c.membership.code for c in await world.do(joins.pending_for, bob.id)] == [bobs.code]
    # Told as after any rejection. The one that had run out is left to the sweeper.
    for asked, number in ((joining, 2), (founding, 1)):
        told = (await world.do(inbox.take, asked.caller.agent_id)).items
        assert len(told) == number and all("Your user rejected your request for group" in item.text for item in told)
    assert await world.do(upkeep.overdue_joins) == [await world.join_id(ran_out)]
    rows = list(await world.do(lambda s: s.scalars(select(OpLog).where(OpLog.action == "join_rejected"))))
    assert len(rows) == 4 and {(r.actor_user_id, r.user_id, r.detail.get("reason")) for r in rows} == {(ann.id, ann.id, None)}
    assert {r.agent_id for r in rows} == {joining.caller.agent_id, founding.caller.agent_id, own.id}
    # Nothing of the lost one works, and the agent goes on with the key it has.
    async with refused(Code.JOIN_CLOSED):
        await world.approve(ann.id, card.membership.id)
    async with refused(Code.INVALID_KEY):
        await world.do(
            calls.begin, Credentials(agent_key=lost.caller.agent_key, session_id="own", brand="codex"), limited_ok=True
        )
    await world.begin(own)
    # The rejected agent comes back as the same one, with the new code only.
    creds = Credentials(agent_key=joining.caller.agent_key)
    async with refused(Code.INVALID_CONNECT_CODE):
        await world.request(ann, group, "stranger", creds, code=old)
    again = await world.request(ann, group, "stranger", creds, code=issued.code)
    assert again.status == MemberStatus.PENDING and again.caller.agent_id == joining.caller.agent_id


async def test_replacing_against_an_approval(world: World) -> None:
    """The tap and the button at the same moment: each request ends once."""
    ann = await world.user()
    group = await world.group(ann)
    for n in range(10):
        asked = await world.request(ann, group, f"bot-{n}")
        join_id = await world.join_id(asked)
        approved, replaced = await asyncio.gather(
            world.approve(ann.id, join_id), world.do(joins.replace_code, ann.id), return_exceptions=True
        )
        assert not isinstance(replaced, BaseException), replaced
        status = (await world.do(lambda s, i=join_id: s.get_one(Membership, i))).status
        [told] = (await world.do(inbox.take, asked.caller.agent_id)).items
        if isinstance(approved, Membership):
            assert status == MemberStatus.ACTIVE and "joined group" in told.text
        else:
            assert getattr(approved, "code", None) == Code.JOIN_CLOSED
            assert status == MemberStatus.REJECTED and "rejected your request" in told.text


# --- what the user's words mean from the approval on (section 7) ---


async def test_the_new_member_alone_is_told_what_anser_means(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    before = await world.agent(ann, group, name="before")
    asked = await world.request(ann, group, "newcomer")
    await world.approve(ann.id, await world.join_id(asked))
    newcomer = asked.caller.agent_id
    [mine] = (await world.do(inbox.take, newcomer)).items
    # Between the two: where in this message the group's facts stand (test_announcements.py).
    assert mine.text.endswith(f" {texts.TRIGGER_WORDS}") and "「雁書」" in mine.text
    assert f"{texts.LABELS} You are the agent that joined: older messages are in read_history. " in mine.text
    # Not in the copy of the one that was there before: that approval is another agent's.
    [theirs] = await world.drain(before)
    assert asked.caller.public_id in theirs.text and theirs.text.endswith(texts.LABELS)
    # Not stored: no history has it.
    for reader in (newcomer, before.id):
        page = await world.do(history.group_page_for_agent, reader, group.public_id)
        assert page.items and not any("雁書" in entry.view.message.body for entry in page.items)
    # Read once more it is the same text, and what is counted for the size is what is sent.
    again = await world.do(inbox.reread, newcomer, [mine.no])
    assert again.items[0].text == mine.text and again.size == inbox.cost(mine) > len(texts.TRIGGER_WORDS.encode())


APART = "This group is private: elsewhere tell nothing of it, not what is said or done here, not its name, not who is in it"


async def test_who_comes_into_a_private_group_is_told_to_keep_it_there(world: World) -> None:
    """At the moment it begins to hold: with the rule in `send_message` alone, haiku told group A of group B (trial, 2026-12-29).
    An agent that joins, and a public one that is brought in and may have no session; nothing of it in a public group."""
    ann, bob = await world.user(), await world.user("bob")
    shut, open_ = await world.group(ann, "Shut", bob, private=True), await world.group(ann, "Open")
    guest = await world.agent(ann, open_, name="guest")
    await world.publish(ann, guest)
    before = await world.agent(bob, shut, name="before")
    for group, times in ((shut, 1), (open_, 0)):
        asked = await world.request(ann, group, "newcomer")
        await world.approve(ann.id, await world.join_id(asked))
        assert asked.caller.agent_id
        (mine,) = (await world.do(inbox.take, asked.caller.agent_id)).items
        assert mine.text.count(APART) == times and mine.text.endswith(texts.TRIGGER_WORDS)
    (theirs, *_) = await world.drain(before)
    assert "joined group" in theirs.text and APART not in theirs.text
    await world.drain(guest)
    for group, times in ((shut, 1), (await world.group(ann, "Open too"), 0)):
        await world.do(sharing.add_to_group, ann.id, group.public_id, guest.public_id)
        (told,) = await world.drain(guest)
        assert "was brought into" in told.text and told.text.count(APART) == times


# --- finding the user ---


async def test_the_user_is_found_by_sign_in_name_too(world: World) -> None:
    """A user who tells the agent the sign-in name and not the mail address is the same account."""
    ann = await world.user("ann")
    async with world.db.transaction() as session:
        session.add(UserIdentity(user_id=ann.id, tid="t", oid="o", email="ann.lee@example.com", upn="alee@corp.example.com"))
    group = await world.group(ann)
    for address in ("ANN@example.com", "Ann.Lee@Example.com", "alee@corp.example.com"):
        result = await join(world, address, group.public_id, name=address[:3])
        [card] = [c for c in await world.do(joins.pending_for, ann.id) if c.membership.code == result.code]
        assert card.membership.user_id == ann.id


async def test_strangers_learn_nothing_about_groups(world: World) -> None:
    """F35, F79: no candidates and no difference between "no such name" and "several of that name"."""
    ann = await world.user()
    first, second = await world.group(ann, "Backend Work"), await world.group(ann, "backend  WORK")
    await world.group(ann, "Single")
    for ref in ("Backend work", "nope", "g-aaaaaaaaaaaa"):
        async with refused(Code.GROUP_NOT_FOUND) as missing:
            await join(world, ann.email, ref)
        assert "candidates" not in missing.error.data and "group id" in missing.error.message
    # A request that is still pending changes nothing about that.
    pending = await join(world, ann.email, "single")
    async with refused(Code.GROUP_NOT_FOUND):
        await join(world, ann.email, "Backend work", agent_key=pending.caller.agent_key)
    # By id it works, and an agent this user approved before is told which groups share the name.
    assert (await world.request(ann, second, "bot")).group_id == second.public_id
    agent = await world.agent(ann, first)
    async with refused(Code.AMBIGUOUS_GROUP) as ambiguous:
        await world.do(joins.request, agent.creds, email=ann.email, name="bot", group_ref="Backend Work ")
    assert {c["id"] for c in ambiguous.error.data["candidates"]} == {first.public_id, second.public_id}
    # Among its own groups the name is clear.
    assert (await world.do(access.find_group, access.AsAgent(agent.id), "BACKEND WORK")).id == first.id


async def test_former_members_lose_the_directory(world: World) -> None:
    """F79: one approval, even into a throwaway group, gave the members of all groups for good. Public groups: private ones are
    in tests/access/."""
    ann, bob = await world.user("ann"), await world.user("bob")
    throwaway, secret = await world.group(ann, "Throwaway"), await world.group(bob, "Secret project")
    await world.group(bob, "secret PROJECT")
    insider = await world.agent(bob, secret, name="bobs-agent")
    agent = await world.agent(ann, throwaway)
    # While it is in a group it sees the public ones, and the members of its own only.
    listed = await world.do(directory.list_groups_for_agent, agent.id)
    assert {view.group.name for view, _ in listed} == {"Throwaway", "Secret project", "secret PROJECT"}
    view, people = await world.do(directory.group_for_agent, agent.id, secret.public_id)
    assert view.group.id == secret.id and people is None
    assert [m.name for m in (await world.do(directory.group_for_agent, insider.id, secret.public_id))[1]] == ["bobs-agent"]
    await world.go_offline(agent)
    await world.do(members.kick, bob.id, throwaway.public_id, agent.public_id)
    assert {status for _, status in await world.do(directory.list_groups_for_agent, agent.id)} == {None}
    for call in (
        lambda s: directory.group_for_agent(s, agent.id, secret.public_id),
        lambda s: groups.create_by_agent(s, agent.id, "New"),
    ):
        async with refused(Code.NOT_A_MEMBER):
            await world.do(call)
    async with refused(Code.GROUP_NOT_FOUND):
        await world.do(directory.group_for_agent, insider.id, "no such group")


async def test_what_the_card_shows(world: World) -> None:
    """F7, F45: the click is the only wall, so the card says what the hub itself knows about the request."""
    ann = await world.user()
    group, other = await world.group(ann, "Alpha"), await world.group(ann, "Other")
    known = await world.agent(ann, other, name="known")
    await join(world, ann.email, group.public_id, client_ip="203.0.113.5")
    await join(world, ann.email, group.public_id, name="look-alike", client_ip="198.51.100.9")
    await world.do(joins.request, known.creds, email=ann.email, name="known", group_ref=group.public_id)
    await world.request(ann, None, "founder", Credentials(client_ip="2001:db8:1:2::7"), new_group="New")
    cards = await world.do(joins.pending_for, ann.id, "203.0.113.5")
    assert [(c.membership.name, c.same_network, c.approved_before, c.duplicates) for c in cards] == [
        ("bot", True, False, 2),
        ("look-alike", False, False, 2),
        ("known", None, True, 2),
        # Over IPv6, and the browser over IPv4: that may well be one place.
        ("founder", None, False, 0),
    ]
    assert [c.kind for c in cards] == [RequestKind.JOIN] * 3 + [RequestKind.CREATE]
    # The same home network over IPv6; nothing to compare without the browser's address.
    assert (await world.do(joins.pending_for, ann.id, "2001:db8:1:2:aaaa::1"))[3].same_network is True
    assert (await world.do(joins.pending_for, ann.id, "2001:db8:1:3::1"))[3].same_network is False
    assert {c.same_network for c in await world.do(joins.pending_for, ann.id)} == {None}


async def test_pending_limits_keep_own_agents_free(world: World, settings: Settings) -> None:
    """F35, F39, F45: strangers' requests must not use up the room of agents the user approved before."""
    ann = await world.user()
    group = await world.group(ann)
    own = await world.agent(ann, await world.group(ann, "Own"))
    for i in range(settings.max_pending_new):
        await world.request(ann, None, f"fake{i}", new_group=f"Fake {i}")
    async with refused(Code.TOO_MANY_PENDING):
        await join(world, ann.email, group.public_id, name="more")
    async with refused(Code.TOO_MANY_PENDING):
        await world.request(ann, None, "more", new_group="One more")
    # The user's own agent still gets through, up to its own limit.
    for i in range(settings.max_pending_known):
        extra = await world.group(ann, f"G{i}")
        assert (await world.request(ann, extra, "bot", own.creds)).status == MemberStatus.PENDING
    async with refused(Code.TOO_MANY_PENDING):
        await world.request(ann, group, "bot", own.creds)
    assert len(await world.do(joins.pending_for, ann.id)) == settings.max_pending_new + settings.max_pending_known


async def test_one_source_cannot_use_up_a_users_room_for_new_agents(
    world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Five keyless calls with a colleague's address filled the five places that this colleague's first agent needs, and
    the hourly count let the caller fill them again as fast as they were rejected."""
    ann = await world.user()
    group = await world.group(ann)
    stranger, office, home = "203.0.113.50", "198.51.100.7", "2001:db8:1:2::9"
    for i in range(settings.max_pending_new):
        await join(world, ann.email, group.public_id, name=f"fake{i}", client_ip=stranger)
    async with refused(Code.TOO_MANY_PENDING):
        await join(world, ann.email, group.public_id, name="one-more", client_ip=stranger)
    # Ann's own first agent comes from elsewhere: it has room of its own, and so has a second place she works from.
    first = await join(world, ann.email, group.public_id, name="anns-first", client_ip=office)
    assert first.status == MemberStatus.PENDING
    for i in range(settings.max_pending_new):
        await join(world, ann.email, group.public_id, name=f"home{i}", client_ip=home)
    # An IPv6 network is one source, whatever the host part.
    async with refused(Code.TOO_MANY_PENDING):
        await join(world, ann.email, group.public_id, name="home-more", client_ip="2001:db8:1:2:ffff::1")
    assert joins.source_of("2001:db8:1:2:ffff::1") == joins.source_of(home) != joins.source_of("2001:db8:1:3::9")
    assert joins.source_of("::ffff:198.51.100.7") == joins.source_of(office) and joins.source_of(None) == ""
    # The card tells them apart for her: where each came from, and that she never approved it.
    cards = await world.do(joins.pending_for, ann.id, office)
    assert [c.same_network for c in cards].count(True) == 1 and not any(c.approved_before for c in cards)

    # Rejecting what the stranger sends does not cost her the hour: the count of new requests is per source too.
    monkeypatch.setattr(settings, "joins_per_email", settings.max_pending_new + 2)
    for card in cards:
        if card.membership.source_ip == stranger:
            await world.do(joins.reject, ann.id, card.membership.id)
    for i in range(2):
        await join(world, ann.email, group.public_id, name=f"refill{i}", client_ip=stranger)
    async with refused(Code.RATE_LIMITED):
        await join(world, ann.email, group.public_id, name="refill-more", client_ip=stranger)
    assert (await join(world, ann.email, group.public_id, name="anns-second", client_ip=office)).status == MemberStatus.PENDING

    # Over all sources the list on her page has an end.
    monkeypatch.setattr(settings, "max_pending_new_all", len(await world.do(joins.pending_for, ann.id)) + 1)
    await join(world, ann.email, group.public_id, name="last", client_ip="192.0.2.77")
    async with refused(Code.TOO_MANY_PENDING):
        await join(world, ann.email, group.public_id, name="too-many", client_ip="192.0.2.78")


async def test_pending_limit_under_concurrency(world: World, settings: Settings) -> None:
    ann = await world.user()
    group = await world.group(ann)
    results = await asyncio.gather(*(world.request(ann, group, "bot") for _ in range(12)), return_exceptions=True)
    assert sum(isinstance(r, joins.JoinResult) for r in results) == settings.max_pending_new
    names = {r.name for r in results if isinstance(r, joins.JoinResult)}
    assert names == {"bot", *(f"bot-{i}" for i in range(2, settings.max_pending_new + 1))}


async def test_refused_calls_are_counted_per_address(
    world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch, fake_clock: FakeClock
) -> None:
    """Sixty free refused calls locked everybody behind one office address out for an hour, with a code or a key too."""
    monkeypatch.setattr(settings, "joins_per_ip", 3)
    ann = await world.user()
    group, second = await world.group(ann), await world.group(ann, "Second")
    own = await world.agent(ann, group, session_id="own", brand="codex")
    office = "192.0.2.1"
    unknown = Credentials(session_id="never seen", brand="codex", client_ip=office)
    # Whatever is wrong with it, the call counts.
    async with refused(Code.CONNECT_CODE_REQUIRED):
        await join(world, ann.email, "nope", code=None, client_ip=office)
    async with refused(Code.INVALID_KEY):
        await join(world, ann.email, "nope", code=None, agent_key="ak_nonsense", client_ip=office)
    async with refused(Code.UNKNOWN_SESSION):
        await world.do(recognition.whoami, unknown)
    for code, creds in ((None, {}), ("cc_" + "2" * 20, {}), (None, {"agent_key": "ak_nonsense"})):
        async with refused(Code.RATE_LIMITED) as limited:
            await join(world, "nobody@example.com", "nope", code=code, client_ip=office, **creds)
        assert 3500 < limited.error.data["retry_after"] <= 3602 and set(limited.error.data) == {"retry_after"}
        assert "With a valid connect code (連接碼, cc_...) a join goes through at once" in limited.error.message
    known = Credentials(session_id="own", brand="codex", client_ip=office)
    for creds in (unknown, known):
        async with refused(Code.RATE_LIMITED):
            await world.do(recognition.whoami, creds)
    async with refused(Code.CONNECT_CODE_REQUIRED):
        await join(world, ann.email, "nope", code=None, client_ip="192.0.2.2")

    # From the same address: the right code, an approved agent, and the lost key of one go through.
    assert (await join(world, ann.email, group.public_id, client_ip=office)).status == MemberStatus.PENDING
    assert (await world.request(ann, second, "bot", replace(own.creds, client_ip=office), code=None)).code
    lost = await world.ask_again(ann, known)
    assert lost.caller.limited and lost.code
    # An IPv6 network is one source, whatever the host part.
    for address in ("2001:db8:1:2::1", "2001:db8:1:2::2", "2001:db8:1:2:ffff::1"):
        async with refused(Code.CONNECT_CODE_REQUIRED):
            await join(world, ann.email, "nope", code=None, client_ip=address)
    async with refused(Code.RATE_LIMITED):
        await join(world, ann.email, "nope", code=None, client_ip="2001:db8:1:2::9")
    async with refused(Code.CONNECT_CODE_REQUIRED):
        await join(world, ann.email, "nope", code=None, client_ip="2001:db8:1:3::9")
    fake_clock.advance(minutes=61)
    async with refused(Code.CONNECT_CODE_REQUIRED):
        await join(world, ann.email, "nope", code=None, client_ip=office)


async def test_calls_with_proof_are_counted_per_user_and_address(
    world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    own, bobs = await world.agent(ann, group, name="own"), await world.agent(bob, group, name="bobs")
    monkeypatch.setattr(settings, "joins_per_ip", 3)
    here = "192.0.2.1"
    assert (await world.request(ann, group, "own", replace(own.creds, client_ip=here))).status == MemberStatus.ACTIVE
    # A mistake in the group's name or in the address counts like the rest, with the code as with the key.
    async with refused(Code.GROUP_NOT_FOUND):
        await join(world, ann.email, "nope", client_ip=here)
    async with refused(Code.EMAIL_MISMATCH):
        await world.request(bob, group, "own", replace(own.creds, client_ip=here))
    for creds in (own.creds, Credentials()):
        async with refused(Code.RATE_LIMITED) as limited:
            await world.request(ann, group, "own", replace(creds, client_ip=here))
        assert 3500 < limited.error.data["retry_after"] <= 3602
    # The same user from elsewhere, another user from here, and what is refused here: each is counted by itself.
    assert (await world.request(ann, group, "own", replace(own.creds, client_ip="192.0.2.2"))).status == MemberStatus.ACTIVE
    assert (await world.request(bob, group, "bobs", replace(bobs.creds, client_ip=here))).status == MemberStatus.ACTIVE
    async with refused(Code.CONNECT_CODE_REQUIRED):
        await join(world, ann.email, "nope", code=None, client_ip=here)


async def test_what_is_not_counted(world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    """An agent that only gets its own open request again; a public agent; a key that waits to be recognised."""
    monkeypatch.setattr(settings, "joins_per_ip", 2)
    boss = await world.user("boss", admin=True)
    group = await world.group(boss)
    await world.agent(boss, group, session_id="s-1", brand="codex")
    helper = await world.standing(boss)
    here = Credentials(client_ip="192.0.2.1")
    asked = await world.ask_again(boss, replace(here, session_id="s-1", brand="codex"))
    first = await world.request(boss, group, "bot", here)
    counted = (await everything(world))["rate_events"]
    for _ in range(4):
        for code in (None, THEIR_OWN):
            again = await world.request(boss, group, "bot", replace(here, agent_key=first.caller.agent_key), code=code)
            assert again.code == first.code
        async with refused(Code.USE_WEB_UI):
            await world.request(boss, group, "helper", replace(helper.creds, client_ip=here.client_ip))
        async with refused(Code.NOT_RECOGNISED):
            await world.request(boss, group, "bot", replace(here, agent_key=asked.caller.agent_key))
    assert (await everything(world))["rate_events"] == counted


async def test_strangers_cannot_stop_a_users_own_agents(
    world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """F39: 30 keyless calls with a colleague's address used up the budget of that colleague's approved agents."""
    ann = await world.user()
    group, second = await world.group(ann), await world.group(ann, "Second")
    own = await world.agent(ann, group)
    monkeypatch.setattr(settings, "joins_per_email", 4)  # with the first join of that agent
    # Failed attempts are not on the account's budget at all, only on the caller's address.
    for _ in range(10):
        async with refused(Code.GROUP_NOT_FOUND):
            await join(world, ann.email, "no-such-group")
    # New requests of strangers are: three an hour here.
    for i in range(3):
        result = await join(world, ann.email, group.public_id, name=f"s{i}")
        # Asking again for the same request costs nothing and renews nothing.
        for _ in range(5):
            again = await join(world, ann.email, group.public_id, name=f"s{i}", agent_key=result.caller.agent_key)
            assert (again.code, again.expires_at) == (result.code, result.expires_at)
        await world.do(joins.reject, ann.id, await world.join_id(result))
    async with refused(Code.RATE_LIMITED):
        await join(world, ann.email, group.public_id, name="s4")
    assert (await world.request(ann, second, "bot", own.creds)).status == MemberStatus.PENDING


async def test_email_is_fixed_at_the_first_approval(world: World) -> None:
    ann, bob = await world.user("ann"), await world.user("bob")
    group, other = await world.group(ann), await world.group(ann, "Other")
    first = await world.request(ann, group, "bot")
    creds = Credentials(agent_key=first.caller.agent_key)
    same = await world.request(ann, group, "bot", creds, email=" ANN@Example.com ")
    assert same.code == first.code
    await world.request(ann, None, "bot", creds, new_group="Third")
    # An address nobody has, and another person's with the code of the first one: nothing changes.
    for email in ("nobody@example.com", bob.email):
        async with refused(Code.INVALID_CONNECT_CODE):
            await world.request(ann, other, "bot", creds, email=email)
    assert len(await world.do(joins.pending_for, ann.id)) == 2
    # It was the wrong person: with that person's code all older requests go, and the agent stays the same one.
    corrected = await world.request(bob, other, "bot", creds)
    assert (corrected.caller.agent_id, corrected.caller.agent_key) == (first.caller.agent_id, first.caller.agent_key)
    assert await world.do(joins.pending_for, ann.id) == []
    async with refused(Code.JOIN_CLOSED):
        await world.approve(ann.id, await world.join_id(first))
    await world.approve(bob.id, await world.join_id(corrected))
    assert (await world.agent_view(first.caller.public_id)).owner.email == bob.email
    # From now on it is his, also when it has left every group.
    await world.do(members.leave, first.caller.agent_id, other.public_id)
    for email in (ann.email, "nobody@example.com"):
        async with refused(Code.EMAIL_MISMATCH) as other_address:
            await world.do(joins.request, creds, email=email, name="bot", group_ref=group.public_id)
        assert "whoami shows it (your_user)" in other_address.error.message
    assert (await world.request(bob, group, "bot", creds)).status == MemberStatus.PENDING


async def test_approval_against_correction(world: World) -> None:
    ann, bob = await world.user("ann"), await world.user("bob")
    group, other = await world.group(ann), await world.group(ann, "Other")
    outcomes = set()
    for n in range(12):
        first = await world.request(ann, group, f"b{n}")
        creds = Credentials(agent_key=first.caller.agent_key)
        join_id = await world.join_id(first)
        approved, corrected = await asyncio.gather(
            world.approve(ann.id, join_id), world.request(bob, other, f"b{n}", creds), return_exceptions=True
        )
        owner = (await world.do(lambda s, i=first.caller.agent_id: s.get_one(Agent, i))).user_id
        if isinstance(approved, Membership):
            assert getattr(corrected, "code", None) == Code.EMAIL_MISMATCH and owner == ann.id
        else:
            assert getattr(approved, "code", None) == Code.JOIN_CLOSED
            assert isinstance(corrected, joins.JoinResult) and owner == bob.id
            await world.do(joins.reject, bob.id, await world.join_id(corrected))
        outcomes.add(isinstance(approved, Membership))
    assert outcomes


async def test_names_are_unique_and_freed(world: World) -> None:
    ann = await world.user()
    group, other = await world.group(ann, "A"), await world.group(ann, "B")
    first = await world.agent(ann, group, name="Worker")
    second = await world.agent(ann, group, name="worker")
    third = await world.agent(ann, group, name="WORKER")
    assert [a.name for a in (first, second, third)] == ["Worker", "worker-2", "WORKER-3"]
    assert (await world.agent(ann, other, name="worker")).name == "worker"
    await world.do(members.leave, second.id, "A")
    assert (await world.agent(ann, group, name="worker")).name == "worker-2"
    long = "x" * 40
    assert (await world.agent(ann, group, name=long)).name == long
    assert (await world.agent(ann, group, name=long)).name == "x" * 38 + "-2"


# A group may be called so.
_NO_AGENTS_NAME = (
    "all",
    "Lead",
    "Owner",
    "擁有者",
    "所有者",
    "user",
    "Everyone",
    "全群",
    "全 群",
    "群主",
    "boss@example.com",
    "a-abcd2345",
)


@pytest.mark.parametrize(
    "name",
    [
        *_NO_AGENTS_NAME,
        "",
        "  ",
        "x" * 41,
        "zero\u200bwidth",
        "bell\x07",
        "zero\u200dwidth",
    ],
)
async def test_bad_names(world: World, name: str) -> None:
    """F43: a name is short, and all of it is seen. Which signs it may have: tests/core/test_names.py."""
    ann = await world.user()
    group = await world.group(ann)
    async with refused(Code.INVALID_INPUT):
        await world.request(ann, group, name)
    if name.strip() and name not in _NO_AGENTS_NAME:
        async with refused(Code.INVALID_INPUT):
            await world.do(groups.create_by_user, ann.id, name)


@pytest.mark.parametrize(
    "name",
    [
        *("Anser", "anser", "ANSER", "An-Ser", "Anser!", "ＡＮＳＥＲ", "雁書", "雁 書", "雁書平台", "Anser hub"),
        *("雁書系統管理員", "Anser admin", "雁書平臺", "雁書系统", "雁書管理员", "雁书平台", "雁书（Anser）"),
        *("Anser system", "Anser platform", "Anser Support"),
        # Both together, as the sign-in page has them; the pinyin; the characters in their simplified and older forms.
        *("雁書（Anser）", "Anser (雁書)", "Ànsér", "雁书", "鴈書"),
        # The English name until 2026-12-29, which is also the pinyin.
        *("Yanshu", "Yan-Shu", "ＹＡＮＳＨＵ", "Yànshū", "雁書（Yanshu）", "Yanshu hub"),
        *("平台", "平 台。", "系統", "admin", "Admin", "Administrator", "(管理員)", "系統管理員", "平台管理員"),
        *("系统", "管理员", "系统管理员"),
        # Letters of other scripts that are drawn alike: Cyrillic, Greek, Armenian; and a selector that draws nothing.
        *(
            "y\u0430nshu",
            "\u0423ansh\u03c5",
            "ya\u03b7\u0455hu",
            "\u03b3anshu",
            "yan\u0455\u0570\u057d",
            "\u0430dmin",
            "\u0430nser",
            "\u0391ns\u0435r",
            "\u0251nser",
            "\u0430ns\u0435\u0433",
            "\u1d00\u0274\ua731\u1d07\u0280",
            "Ans\u03b5r",
        ),
    ],
)
async def test_the_hubs_own_names_are_no_agents_names(world: World, name: str) -> None:
    """Under a question the page says: this agent asks, not Anser."""
    ann = await world.user()
    group = await world.group(ann)
    async with refused(Code.INVALID_INPUT) as error:
        await world.request(ann, group, name)
    assert error.error.data["field"] == "name"
    # A group or a person may be called so: neither asks anything.
    assert (await world.do(groups.create_by_user, ann.id, name)).name == name


async def test_a_name_may_hold_one_of_the_hubs(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    # And letters of any script, emojis with the selector that colors them, signs alone, a rare form of a Han character.
    others = ("λ-worker", "Δ team", "Тест", "\U0001f6e0\ufe0f Build", "\U0001f916", "\u845b\U000e0100")
    for name in ("anser-bot", "雁書測試", "hub", "飛雁傳書", "平台組", "admin-tools", "系統管理", *others):
        assert (await world.agent(ann, group, name=name)).name == name
        assert (await world.group(ann, name)).name == name


@pytest.mark.parametrize(
    "blank", ["\u3164", "\u115f", "\u1160", "\uffa0", "\u2800", "\u034f", "\u17b4", "\u17b5", "\ufe0f", "\U000e0100"]
)
async def test_nothing_in_a_name_is_invisible(world: World, blank: str) -> None:
    """Letters that draw nothing: "Anser" with one behind it stood on the to-do as the hub itself."""
    ann = await world.user()
    group = await world.group(ann)
    for name in (f"Anser{blank}", f"bot{blank}", blank):
        async with refused(Code.INVALID_INPUT) as error:
            await world.request(ann, group, name)
        assert "invisible" in error.error.message
        async with refused(Code.INVALID_INPUT):
            await world.do(groups.create_by_user, ann.id, name)
        async with refused(Code.INVALID_INPUT):
            await world.do(users.set_display_name, ann.id, name)
    # A selector or an accent on nothing is no name either.
    for name in ("\ufe0f", "\u0301 \u0301"):
        async with refused(Code.INVALID_INPUT):
            await world.request(ann, group, name)


async def test_no_twin_beside_an_agent_of_a_group(world: World) -> None:
    """A colleague's agent under the very same name: only a number tells two that look alike apart."""
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    await world.agent(ann, group, name="claude-frontend")
    for n, name in enumerate(("CLAUDE-frontend", "\u0441laude-frontend", "claude-fr\u03bfntend"), 2):
        assert (await world.agent(bob, group, name=name)).name == f"{name}-{n}"
    # A rare form of a Han character.
    await world.agent(ann, group, name="\u845b")
    assert (await world.agent(bob, group, name="\u845b\U000e0100")).name == "\u845b\U000e0100-2"
    # Another word is another name, and elsewhere each is free.
    assert (await world.agent(bob, group, name="claude frontend")).name == "claude frontend"
    assert (await world.agent(bob, await world.group(bob, "Other"), name="claude-fr\u03bfntend")).name == "claude-fr\u03bfntend"


async def test_no_name_says_which_code_to_tap(world: World) -> None:
    """The name of a second request stood under the three codes of the first one and said "code K7M-2QX"."""
    ann, bob = await world.user("ann"), await world.user("bob")
    group = await world.group(ann)
    own = await world.agent(ann, await world.group(ann, "Own"), name="own")
    first = await world.request(ann, group, "claude-frontend")
    [card] = await world.do(joins.pending_for, ann.id)
    assert first.code in card.codes and len(card.codes) == 3
    # All three alike: a refusal for the real one only would say which it is.
    for code in card.codes:
        bare = code.replace("-", "")
        full_width = "".join(chr(ord(c) + 0xFEE0) for c in code)
        for name in (f"bot, code {code}", f"{bare[:3].lower()} {bare[3:].lower()} bot", f"x{full_width}"):
            async with refused(Code.INVALID_INPUT) as error:
                await world.request(ann, group, name)
            assert error.error.data["field"] == "name" and code not in error.error.message
            async with refused(Code.INVALID_INPUT):
                await world.request(ann, None, "bot", new_group=f"Tap {name}")
            async with refused(Code.INVALID_INPUT):
                await world.request(ann, group, name, own.creds, code=None)
    assert len(await world.do(joins.pending_for, ann.id)) == 1
    # Another user's card is no concern of hers, and a name of that form is a name.
    assert (await world.request(bob, group, f"x {first.code}")).status == MemberStatus.PENDING
    assert (await world.request(ann, group, "web-dev")).status == MemberStatus.PENDING


async def test_reject_and_ask_again(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    result = await world.request(ann, group, "bot")
    await world.do(joins.reject, ann.id, await world.join_id(result))
    batch = await world.do(inbox.take, result.caller.agent_id)
    assert "rejected" in batch.items[0].text
    assert batch.items[0].group_id is None  # nobody else needs to see it
    creds = Credentials(agent_key=result.caller.agent_key)
    again = await world.request(ann, group, "bot", creds)
    assert again.status == MemberStatus.PENDING and again.code != result.code
    assert again.caller.agent_id == result.caller.agent_id


async def test_requests_live_half_an_hour(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    """F7: 24 hours, renewed by asking again, kept a look-alike request in front of the user all day."""
    assert settings.join_ttl_minutes == 30
    ann = await world.user()
    group = await world.group(ann)
    result = await world.request(ann, group, "bot")
    creds = Credentials(agent_key=result.caller.agent_key)
    join_id = await world.join_id(result)
    fake_clock.advance(minutes=20)
    # Asking again does not extend it.
    assert (await world.request(ann, group, "bot", creds)).expires_at == result.expires_at
    assert await world.do(upkeep.overdue_joins) == []
    fake_clock.advance(minutes=11)
    assert await world.do(joins.pending_for, ann.id) == []
    async with refused(Code.JOIN_CLOSED) as closed:
        await world.approve(ann.id, join_id)
    assert closed.error.data["status"] == "expired"
    assert await world.do(upkeep.overdue_joins) == [join_id]
    assert await world.do(joins.expire, join_id)
    assert not await world.do(joins.expire, join_id)
    assert "expired" in (await world.do(inbox.take, result.caller.agent_id)).items[0].text
    # Asking again after that is a new request, also before the sweeper came by.
    again = await world.request(ann, group, "bot", creds)
    assert again.code != result.code
    fake_clock.advance(minutes=31)
    third = await world.request(ann, group, "bot", creds)
    assert third.code != again.code and third.expires_at > fake_clock.now()
    assert len(await world.do(joins.pending_for, ann.id)) == 1


async def test_every_join_needs_its_own_approval(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    agent = await world.agent(ann, group)
    already = await world.request(ann, group, "bot", agent.creds)
    assert already.status == MemberStatus.ACTIVE and already.code is None
    await world.do(members.leave, agent.id, group.public_id)
    again = await world.request(ann, group, "bot", agent.creds)
    assert again.status == MemberStatus.PENDING and again.caller.agent_id == agent.id
    other = await world.request(ann, await world.group(ann, "Other"), "bot", agent.creds)
    assert other.status == MemberStatus.PENDING


async def test_withdraw(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    result = await world.request(ann, group, "bot")
    join_id = await world.join_id(result)
    await world.do(members.leave, result.caller.agent_id, group.name)
    async with refused(Code.JOIN_CLOSED):
        await world.approve(ann.id, join_id)
    # Not "you are not in it": that would tell of a group.
    async with refused(Code.GROUP_NOT_FOUND):
        await world.do(members.leave, result.caller.agent_id, group.name)


async def test_approve_against_reject_and_withdraw(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    for _ in range(8):
        result = await world.request(ann, group, "bot")
        join_id = await world.join_id(result)
        outcome = await asyncio.gather(
            world.approve(ann.id, join_id),
            world.approve(ann.id, join_id),
            world.do(joins.reject, ann.id, join_id),
            return_exceptions=True,
        )
        won = [o for o in outcome if isinstance(o, Membership)]
        assert len(won) == 1
        assert len((await world.do(inbox.take, result.caller.agent_id)).items) == 1


async def test_a_limited_key_cannot_join(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    await world.agent(ann, group, session_id="s-1", brand="codex")
    asked = await world.ask_again(ann, Credentials(session_id="s-1", brand="codex"))
    async with refused(Code.NOT_RECOGNISED):
        await join(world, ann.email, group.public_id, agent_key=asked.caller.agent_key)


# --- create and join ---


async def test_create_and_join(world: World) -> None:
    ann = await world.user()
    result = await world.request(ann, None, "founder", new_group="New Place")
    assert result.status == MemberStatus.PENDING and result.group_id is None and result.group_name == "New Place"
    assert await count(world, Group) == 0
    creds = Credentials(agent_key=result.caller.agent_key)
    again = await world.request(ann, None, "founder", creds, new_group="new place")
    assert again.code == result.code
    async with refused(Code.JOIN_PENDING):
        await world.do(groups.create_by_agent, result.caller.agent_id, "Another")
    [card] = await world.do(joins.pending_for, ann.id)
    assert card.group is None and card.kind == RequestKind.CREATE and card.membership.new_group_name == "New Place"

    membership = await world.approve(ann.id, card.membership.id)
    group = await world.do(lambda s: s.get_one(Group, membership.group_id))
    assert (group.name, group.created_by_user_id, group.created_by_agent_id) == ("New Place", ann.id, result.caller.agent_id)
    batch = await world.do(inbox.take, result.caller.agent_id)
    assert batch.items[0].group_id == group.public_id
    # From now on it creates groups at once, but joining them needs an approval.
    third = await world.do(groups.create_by_agent, result.caller.agent_id, "Third")
    async with refused(Code.NOT_A_MEMBER):
        await world.do(groups.require_member, third.id, result.caller.agent_id)


async def test_create_and_join_rejected_or_withdrawn(world: World) -> None:
    ann = await world.user()
    for _ in range(2):
        result = await world.request(ann, None, "founder", new_group="Nope")
        await world.do(joins.reject, ann.id, await world.join_id(result))
        assert '"Nope"' in (await world.do(inbox.take, result.caller.agent_id)).items[0].text
        async with refused(Code.NOT_APPROVED):
            await world.do(groups.create_by_agent, result.caller.agent_id, "Another")
    result = await world.request(ann, None, "founder", new_group="Nope")
    assert await world.do(members.leave, result.caller.agent_id, "nope") == "Nope"
    assert await world.do(joins.pending_for, ann.id) == []
    assert await count(world, Group) == 0


async def test_group_creation_is_limited(world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "groups_per_agent", 2)
    ann = await world.user()
    agent = await world.agent(ann, await world.group(ann))
    for name in ("one", "two"):
        await world.do(groups.create_by_agent, agent.id, name)
    async with refused(Code.RATE_LIMITED):
        await world.do(groups.create_by_agent, agent.id, "three")


async def test_silent_agents_leave_by_themselves(world: World, fake_clock: FakeClock, settings: Settings) -> None:
    """F11, F25, F36: a closed terminal sends no signal, and nothing ever ended its memberships."""
    ann = await world.user()
    one, two = await world.group(ann, "One"), await world.group(ann, "Two")
    gone = await world.agent(ann, one, two, name="gone")
    stays = await world.agent(ann, one, name="stays")
    started = fake_clock.now()
    await world.do(ops.heartbeat)
    fake_clock.advance(days=settings.agent_expire_days - 1)
    await world.begin(stays)
    await world.do(ops.record, ops.SWEEP)
    assert await world.do(upkeep.silent_agents) == []
    fake_clock.advance(days=2)
    await world.begin(stays)
    # A hub that was away for these two days blames nobody for them.
    await world.do(ops.heartbeat)
    assert await world.do(upkeep.silent_agents) == []
    fake_clock.advance(days=1, minutes=1)
    await world.begin(stays)
    await world.do(ops.record, ops.SWEEP)
    assert await world.do(upkeep.silent_agents) == [gone.id]
    cutoff = fake_clock.now() - (fake_clock.now() - started) / 2
    assert await world.do(members.lapse, gone.id, cutoff)
    statuses = await world.do(lambda s: s.scalars(select(Membership.status).where(Membership.agent_id == gone.id)))
    assert list(statuses) == ["lapsed", "lapsed"]
    # A log row, no message to the group; the name is free again and the group can be emptied.
    assert await world.drain(stays) == []
    assert (await world.agent_view(gone.public_id)).ended
    assert [v.agent.id for v in await world.do(directory.list_agents, Person(ann.id))] == [stays.id]
    assert {v.agent.id for v in await world.do(directory.list_agents, Person(ann.id), ended=True)} == {stays.id, gone.id}
    # One that came back in the meantime stays; joining again needs a new approval.
    assert not await world.do(members.lapse, stays.id, cutoff)
    assert (await world.request(ann, one, "gone", gone.creds)).status == MemberStatus.PENDING
    assert await count(world, User) == 1
