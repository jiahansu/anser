"""An agent brings new agents into its group (services/invites.py): one question, one press, an invitation for each."""

import asyncio
import re
from collections.abc import Awaitable, Callable

import pytest
from sqlalchemy import select, text

from app import ids
from app.errors import Code, DomainError
from app.models import Agent, AgentInvite, Group, InviteRequest, InviteStatus, MemberStatus, Message, OpLog, User
from app.services import (
    aliases,
    directory,
    group_people,
    groups,
    invite_facts,
    invites,
    joins,
    key_file,
    members,
    oplog,
    recognition,
    sharing,
    todo,
    users,
)
from app.services.access import Person
from app.services.identity import Credentials
from app.services.invite_facts import InviteView
from app.services.joins import JoinResult
from app.settings import Settings
from app.texts import Event, for_agents, for_page
from tests.support import EVENT_FACTS, FakeClock, TestAgent, World, refused

CODE = re.compile(r"ic_[2-9a-hjkmnp-z]{20}")
WHY = "The tests take an hour, the texts another."


@pytest.fixture
async def ann(world: World) -> User:
    return await world.user()


@pytest.fixture
async def group(world: World, ann: User) -> Group:
    return await world.group(ann, private=True)


@pytest.fixture
async def dev(world: World, ann: User, group: Group) -> TestAgent:
    return await world.agent(ann, group, name="dev")


async def ask(world: World, agent: TestAgent, group: Group, *names: str, reason: str = WHY) -> InviteView:
    return await world.do(invites.ask, agent.id, group.public_id, list(names or ("tests", "docs")), reason)


async def lines_of(world: World, agent: TestAgent) -> dict[str, str]:
    """What stands beside the approval, as the agent reads it now."""
    async with world.db.transaction() as session:
        found = await session.scalars(select(InviteRequest.id).order_by(InviteRequest.id.desc()))
        row = await session.get_one(Agent, agent.id)
        for request_id in found:
            called = list(await session.scalars(select(AgentInvite.name).where(AgentInvite.request_id == request_id)))
            event = {"type": Event.INVITES_APPROVED, "request_id": str(request_id), "called": called}
            given = await invite_facts.lines(session, row, event)
            if given and given["new_agents"]:
                return {one["name"]: one["paste"] for one in given["new_agents"]}
    return {}


async def agreed(world: World, user: User, agent: TestAgent, group: Group, *names: str) -> tuple[InviteView, dict[str, str]]:
    """Asked and pressed: the codes by name."""
    view = await ask(world, agent, group, *names)
    await world.do(invites.approve, user.id, view.request.id)
    return view, {name: CODE.findall(paste)[0] for name, paste in (await lines_of(world, agent)).items()}


async def come(
    world: World, code: str, group: Group, email: str = "ann@example.com", session_id: str | None = None, **more: str
) -> JoinResult:
    creds = Credentials(session_id=session_id, brand="claude-code", **more)
    return await world.do(invites.join, creds, email=email, code=code, group_ref=group.public_id)


async def status_of(world: World, view: InviteView) -> str:
    return await world.do(lambda s: s.scalar(select(InviteRequest.status).where(InviteRequest.id == view.request.id)))


async def events_of(world: World, agent: TestAgent) -> list[str]:
    return [item.text for item in await world.drain(agent)]


async def test_one_press_brings_them_all_in(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    peer = await world.agent(ann, group, name="peer")
    view = await ask(world, dev, group)
    assert (view.status, view.name, [one.name for one in view.invited]) == ("pending", "dev", ["tests", "docs"])
    waiting = await world.do(todo.collect, ann)
    assert [one.request.id for one in waiting.invites] == [view.request.id] and waiting.count == 1
    assert waiting.invites[0].request.reason == WHY
    # Nothing works before the press, and nobody but its user is told.
    assert await lines_of(world, dev) == {} and await world.drain(peer) == await world.drain(dev) == []

    await world.do(invites.approve, ann.id, view.request.id)
    [told] = (await world.take(dev)).items
    assert told.kind == "system" and told.group_id is None and '"tests", "docs"' in told.text and "tmux" in told.text
    assert "only your user answers" in told.text and not CODE.search(told.text)
    given = told.fields["new_agents"]
    assert [one["name"] for one in given] == ["tests", "docs"]
    for one in given:
        # Typed as it stands: one line, nothing that ends a text in single quotes.
        assert "\n" not in one["paste"] and "'" not in one["paste"] and len(CODE.findall(one["paste"])) == 1
        for words in (group.public_id, ann.email, f"agent_name {one['name']}", "your user agreed", "change no settings"):
            assert words in one["paste"], words
    # It stands on the page while somebody may come, and asks for nothing.
    waiting = await world.do(todo.collect, ann)
    assert [one.status for one in waiting.invites] == ["approved"] and waiting.count == 0

    first, second = (CODE.findall(one["paste"])[0] for one in given)
    joined = await come(world, first, group)
    assert (joined.status, joined.name, joined.code, joined.invited) == ("active", "tests", None, True)
    assert joined.caller.agent_key and joined.group_id == group.public_id
    row = await world.do(directory.agent_view, Person(ann.id), joined.caller.public_id)
    assert row.agent.approved_at and row.agent.user_id == ann.id and row.agent.brand == "claude-code"
    # Everybody in the group reads who brought it in.
    for reader in (peer, dev):
        said = [item for item in (await world.take(reader)).items if item.group_id]
        came = f'agent {joined.caller.public_id} ("tests") joined group {group.public_id} ("Alpha")'
        came += f': agent {dev.public_id} ("dev") brought it in, "Ann" agreed'
        assert [item.text.partition(". ")[0] for item in said] == [came]
    # What was used is gone from what the agent reads again, the other is still there.
    [again] = [item for item in (await world.take(dev)).items if not item.group_id]
    assert [one["name"] for one in again.fields["new_agents"]] == ["docs"]
    [shown] = (await world.do(todo.collect, ann)).invites
    assert [one.agent_id for one in shown.invited] == [joined.caller.public_id, None]

    assert (await come(world, second, group)).name == "docs"
    assert await status_of(world, view) == InviteStatus.DONE
    assert (await world.do(todo.collect, ann)).invites == [] and await lines_of(world, dev) == {}
    names = {one.name for one in await world.do(directory.members, group.id)}
    assert names == {"dev", "peer", "tests", "docs"}


async def test_the_new_one_is_a_full_agent(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    _, codes = await agreed(world, ann, dev, group, "tests")
    joined = await come(world, codes["tests"], group, session_id="s-1")
    key = Credentials(agent_key=joined.caller.agent_key, session_id="s-1", brand="claude-code")
    new = TestAgent(joined.caller.agent_id, joined.caller.public_id, joined.caller.agent_key or "", joined.name, key)
    # What the group is and who is in it, and what its user's words mean.
    [hello] = (await world.take(new)).items
    assert [one["name"] for one in hello.fields["other_members"]] == ["dev"] and "全群" in hello.text
    await world.send(new, group, "I am here")
    assert await events_of(world, dev) and await world.do(key_file.offer, joined.caller, key.session_hash)
    # One press of its user is enough for each further group, as for any other agent.
    other = await world.group(ann, "Other")
    asked = await world.request(ann, other, "tests", key, code=None)
    assert asked.status == MemberStatus.PENDING and asked.code


async def test_the_code_is_nowhere_but_in_the_line(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    """Asked of everything that is kept: a dump, a log, a page or a colleague must not let anybody in."""
    view, codes = await agreed(world, ann, dev, group)
    await world.drain(dev)
    await come(world, codes["tests"], group, session_id="s-1")
    await world.drain(dev)
    async with world.db.transaction() as session:
        tables = await session.scalars(text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'"))
        kept = ""
        for table in list(tables):
            rows = await session.scalars(text(f'SELECT to_jsonb(t)::text FROM "{table}" t'))
            kept += "\n".join(rows)
        # The part that proves something; the tag alone opens nothing.
        assert view.request.reason in kept and not CODE.search(kept)
        assert not [code for code in codes.values() if code[-12:] in kept]
    me = await world.do(recognition.whoami, dev.creds, None, None)
    assert not CODE.search(str(me))


async def test_a_code_works_once(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    _, codes = await agreed(world, ann, dev, group)
    joined = await come(world, codes["tests"], group, session_id="s-1")
    for other in ("s-2", None):
        async with refused(Code.INVALID_CONNECT_CODE):
            await come(world, codes["tests"], group, session_id=other)
    # Its answer was lost, and with it the key: the same conversation asks once more.
    again = await come(world, codes["tests"], group, session_id="s-1")
    assert (again.caller.public_id, again.caller.agent_key) == (joined.caller.public_id, joined.caller.agent_key)
    # Also when it was the last of them.
    last = await come(world, codes["docs"], group, session_id="s-3")
    assert (await come(world, codes["docs"], group, session_id="s-3")).caller.public_id == last.caller.public_id
    assert len(await world.do(directory.members, group.id)) == 3


async def test_two_at_once(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    view, codes = await agreed(world, ann, dev, group)
    both = await asyncio.gather(
        *(come(world, codes["tests"], group, session_id=f"s-{n}") for n in range(4)), return_exceptions=True
    )
    assert sum(isinstance(one, JoinResult) for one in both) == 1
    # And while its user takes them back.
    results = await asyncio.gather(
        come(world, codes["docs"], group), world.do(invites.withdraw, ann.id, view.request.id), return_exceptions=True
    )
    assert sum(isinstance(one, Exception) for one in results) == 1
    assert await status_of(world, view) in (InviteStatus.DONE, InviteStatus.WITHDRAWN)


async def test_the_time_is_short(world: World, fake_clock: FakeClock, ann: User, group: Group, dev: TestAgent) -> None:
    view, codes = await agreed(world, ann, dev, group)
    await come(world, codes["tests"], group)
    await world.drain(dev)
    fake_clock.advance(minutes=14)
    assert set(await lines_of(world, dev)) == {"docs"}
    fake_clock.advance(minutes=2)
    # Before the sweeper came by.
    assert await lines_of(world, dev) == {} and (await world.do(todo.collect, ann)).invites == []
    for code in codes.values():
        async with refused(Code.INVALID_CONNECT_CODE):
            await come(world, code, group)
    await world.sweep()
    [said] = await events_of(world, dev)
    assert 'these have not come: "docs". The time is over' in said
    assert await status_of(world, view) == InviteStatus.EXPIRED
    await world.sweep()
    assert await events_of(world, dev) == []
    ended = await world.do(invites.one, ann.id, view.request.id)
    assert (ended.status, [bool(one.agent_id) for one in ended.invited]) == ("expired", [True, False])


async def test_nobody_decided(world: World, fake_clock: FakeClock, ann: User, group: Group, dev: TestAgent) -> None:
    view = await ask(world, dev, group)
    fake_clock.advance(minutes=31)
    assert (await world.do(todo.collect, ann)).invites == []
    async with refused(Code.JOIN_CLOSED) as closed:
        await world.do(invites.approve, ann.id, view.request.id)
    assert closed.error.data["status"] == "expired"
    # The next request does not wait for the sweeper.
    second = await ask(world, dev, group, "other")
    assert second.request.id != view.request.id and await status_of(world, view) == InviteStatus.EXPIRED
    [said] = await events_of(world, dev)
    assert "has not decided in time" in said and '"tests", "docs"' in said


async def test_a_no(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    view = await ask(world, dev, group)
    await world.do(invites.reject, ann.id, view.request.id)
    [said] = await events_of(world, dev)
    assert (
        'rejected your request to bring "tests", "docs"' in said
        and "open no new agents. Ask again only if your user tells you to, or if you had asked them to press Reject: then now."
        in said
        and await lines_of(world, dev) == {}
    )
    for act in (invites.approve, invites.reject, invites.withdraw):
        async with refused(Code.JOIN_CLOSED):
            await world.do(act, ann.id, view.request.id)


async def test_taken_back(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    view, codes = await agreed(world, ann, dev, group)
    joined = await come(world, codes["tests"], group)
    await world.drain(dev)
    await world.do(invites.withdraw, ann.id, view.request.id)
    async with refused(Code.INVALID_CONNECT_CODE):
        await come(world, codes["docs"], group)
    [said] = await events_of(world, dev)
    assert 'have not come: "docs". Your user took them back' in said
    assert "only if your user tells you to, or if you had asked them to press Take back: then now. Else tell your user" in said
    # Who came stays.
    assert joined.name in {one.name for one in await world.do(directory.members, group.id)}


type End = Callable[[World, User, Group, TestAgent], Awaitable[object]]


async def _its_user_goes(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    """Its user leaves the group, and with the user the agent."""
    bob = await world.user("bob")
    await world.invite(ann, group, bob)
    await world.do(group_people.hand_over, ann.id, group.public_id, bob.id)
    await world.do(group_people.remove, bob.id, group.public_id, ann.id)


ENDS: dict[str, End] = {
    "it left": lambda w, ann, group, dev: w.do(members.leave, dev.id, group.public_id),
    "it was taken out": lambda w, ann, group, dev: w.do(members.kick, ann.id, group.public_id, dev.public_id),
    "it was deleted": lambda w, ann, group, dev: w.do(members.remove_agent, ann.id, dev.public_id),
    "it is public": lambda w, ann, group, dev: w.do(sharing.set_public, ann.id, dev.public_id, True),
    "its user has another connect code": lambda w, ann, group, dev: w.do(joins.replace_code, ann.id),
    "its user is out of the group": _its_user_goes,
}


@pytest.mark.parametrize("how", ENDS)
@pytest.mark.parametrize("pressed", [True, False], ids=["agreed", "asked"])
async def test_what_ends_it(world: World, ann: User, group: Group, dev: TestAgent, how: str, pressed: bool) -> None:
    """At once, without the sweeper; which then only writes it down, and tells the agent if it still is there."""
    if pressed:
        view, codes = await agreed(world, ann, dev, group)
    else:
        view, codes = await ask(world, dev, group), {}
    await world.drain(dev)
    await ENDS[how](world, ann, group, dev)
    still_asked = not pressed and how == "its user has another connect code"
    assert len((await world.do(todo.collect, ann)).invites) == still_asked
    assert await lines_of(world, dev) == {}
    for code in codes.values():
        async with refused(Code.INVALID_CONNECT_CODE):
            await come(world, code, group)
    await world.sweep()
    assert await status_of(world, view) == (InviteStatus.PENDING if still_asked else InviteStatus.WITHDRAWN)
    async with world.db.transaction() as session:
        said = await session.scalars(text("SELECT event->>'reason' FROM messages WHERE event->>'type' = 'invites_ended'"))
    here = how in ("it is public", "its user has another connect code") and not still_asked
    assert list(said) == ["withdrawn"] * here


async def test_an_account_that_is_shut(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    boss = await world.user("boss", admin=True)
    _, codes = await agreed(world, ann, dev, group)
    await world.do(users.decide, boss.id, ann.id, "disable")
    async with refused(Code.INVALID_CONNECT_CODE):
        await come(world, codes["tests"], group)
    await world.do(users.decide, boss.id, ann.id, "enable")
    async with refused(Code.INVALID_CONNECT_CODE):
        await come(world, codes["tests"], group)


async def test_one_refusal_whatever_is_wrong(world: World, settings: Settings, ann: User, group: Group, dev: TestAgent) -> None:
    """It tells of no account, group or agent, and each try counts."""
    await world.user("bob")
    other = await world.group(ann, "Other", private=True)
    _, codes = await agreed(world, ann, dev, group)
    right = codes["tests"]
    wrong = right[:-1] + ("2" if right[-1] != "2" else "3")
    said = set()
    for code, where, email in (
        (wrong, group, ann.email),
        ("ic_" + "2" * 20, group, ann.email),
        ("ic_short", group, ann.email),
        (right, other, ann.email),
        (right, group, "bob@example.com"),
        (right, group, "nobody@example.com"),
    ):
        async with refused(Code.INVALID_CONNECT_CODE) as no:
            await come(world, code, where, email)
        said.add(no.error.message)
    assert len(said) == 1 and "Try no other code" in said.pop()
    # By its name, and as a sentence passes it on.
    await world.do(invites.join, Credentials(), email=ann.email, code=f"「{right.upper()}」", group_ref=group.name)
    guessing = Credentials(client_ip="192.0.2.7")
    for _ in range(settings.joins_per_ip):
        try:
            await world.do(invites.join, guessing, email=ann.email, code="ic_" + "2" * 20, group_ref=group.public_id)
        except DomainError as error:
            assert error.code == Code.INVALID_CONNECT_CODE
    async with refused(Code.RATE_LIMITED):
        await world.do(invites.join, guessing, email=ann.email, code=codes["docs"][:-1], group_ref=group.public_id)


async def test_only_for_a_new_agent(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    """An agent that is there already does not use one up, whatever it was given."""
    _, codes = await agreed(world, ann, dev, group)
    here = await world.agent(ann, await world.group(ann, "Other"), name="here", session_id="s-1")
    async with refused(Code.INVALID_CONNECT_CODE) as keyed:
        await world.do(invites.join, dev.creds, email=ann.email, code=codes["tests"], group_ref=group.public_id)
    assert "it was not used" in keyed.error.message and "a private group: your user's connect code too" in keyed.error.message
    async with refused(Code.KEY_REQUIRED) as known:
        await come(world, codes["tests"], group, session_id="s-1")
    assert here.public_id in known.error.message and "Your user adds you on the web page" in known.error.message
    assert (await come(world, codes["tests"], group, session_id="s-2")).name == "tests"


async def test_a_session_id_that_somebody_sent_first(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    """Not approved: it gives way. Of another user: the new agent goes without the hint."""
    _, codes = await agreed(world, ann, dev, group)
    early = await world.request(ann, group, "early", Credentials(session_id="s-1", brand="claude-code"))
    joined = await come(world, codes["tests"], group, session_id="s-1")
    assert joined.caller.agent_id != early.caller.agent_id
    bob = await world.user("bob")
    await world.agent(bob, await world.group(bob, "Bobs"), name="bobs", session_id="s-2")
    assert (await come(world, codes["docs"], group, session_id="s-2")).status == MemberStatus.ACTIVE


async def test_it_brings_in_others_in_the_same_way(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    """Two levels: the second asks again, waits for its user's press again, and has the same limits."""
    _, codes = await agreed(world, ann, dev, group, "first")
    joined = await come(world, codes["first"], group)
    creds = Credentials(agent_key=joined.caller.agent_key, brand="claude-code")
    first = TestAgent(joined.caller.agent_id, joined.caller.public_id, creds.agent_key or "", joined.name, creds)
    await world.drain(first)
    view = await ask(world, first, group, "second")
    assert (await world.do(todo.collect, ann)).count == 1 and await lines_of(world, first) == {}
    async with refused(Code.TOO_MANY_PENDING):
        await ask(world, first, group, "third")
    await world.do(invites.approve, ann.id, view.request.id)
    [code] = CODE.findall((await lines_of(world, first))["second"])
    second = await come(world, code, group)
    async with world.db.transaction() as session:
        for child, parent in ((second, first), (joined, dev)):
            found = await invite_facts.inviter_of(session, Person(ann.id), child.caller.agent_id)
            assert found and (found[0].public_id, found[1]) == (parent.public_id, parent.name)
        assert await invite_facts.inviter_of(session, Person(ann.id), dev.id) is None
        # Shown to nobody who does not see the one that did it.
        bob = await world.user("bob")
        assert await invite_facts.inviter_of(session, Person(bob.id), second.caller.agent_id) is None


async def test_a_session_that_runs(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    """Said on the card, told apart in the approval, and its line can be had from the card."""
    view = await world.do(invites.ask, dev.id, group.public_id, "tests", WHY, running=["ledger"])
    assert [(one.name, one.invite.running) for one in view.invited] == [("ledger", True), ("tests", False)]
    runs, opens = (one.invite.id for one in view.invited)
    for waiting in (runs, opens):
        async with refused(Code.JOIN_NOT_FOUND):
            await world.do(invites.line, ann.id, view.request.id, waiting)
    await world.do(invites.approve, ann.id, view.request.id)
    [told] = (await world.take(dev)).items
    assert 'Running already: "ledger". Open nothing for them.' in told.text and 'To open, and no others: "tests".' in told.text
    assert "there yourself (the card copies no line of a new one), whole" in told.text
    given = {one["name"]: one for one in told.fields["new_agents"]}
    assert {name: one["session"] for name, one in given.items()} == {"ledger": "running", "tests": "new"}
    line = await world.do(invites.line, ann.id, view.request.id, runs)
    assert line == given["ledger"]["paste"]

    # For its user alone, for one that runs, and of this request.
    bob = await world.user("bob", admin=True)
    peer = await world.agent(ann, group, name="peer")
    other = await world.do(invites.ask, peer.id, group.public_id, None, WHY, running="more")
    for user, request, invite in (
        (bob, view, runs),
        (ann, view, opens),
        (ann, view, other.invited[0].invite.id),
        (ann, other, runs),
        (ann, view, view.request.id),
    ):
        async with refused(Code.JOIN_NOT_FOUND):
            await world.do(invites.line, user.id, request.request.id, invite)
    joined = await come(world, CODE.findall(line)[0], group, session_id="ledger")
    assert joined.status == MemberStatus.ACTIVE and joined.name == "ledger"
    async with refused(Code.JOIN_NOT_FOUND):
        await world.do(invites.line, ann.id, view.request.id, runs)


@pytest.mark.parametrize("how", ["late", "taken back"])
async def test_a_line_that_is_over(
    world: World, fake_clock: FakeClock, ann: User, group: Group, dev: TestAgent, how: str
) -> None:
    view = await world.do(invites.ask, dev.id, group.public_id, None, WHY, running=["ledger"])
    await world.do(invites.approve, ann.id, view.request.id)
    [told] = (await world.take(dev)).items
    assert "Your user agreed to no new session: open none." in told.text and "tmux" not in told.text
    if how == "late":
        fake_clock.advance(minutes=16)
    else:
        await world.do(invites.withdraw, ann.id, view.request.id)
    async with refused(Code.JOIN_NOT_FOUND):
        await world.do(invites.line, ann.id, view.request.id, view.invited[0].invite.id)


async def test_an_approval_from_before(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    """It names no session that runs: all of them were to be opened."""
    view = await ask(world, dev, group)
    await world.do(invites.approve, ann.id, view.request.id)
    event = await world.do(lambda s: s.scalar(select(Message.event).order_by(Message.id.desc()).limit(1)))
    assert event.pop("running") == []
    told = for_agents(event)
    assert 'To open, and no others: "tests", "docs".' in told and "Running already" not in told and "the card" not in told


async def test_the_same_request_again(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    first = await ask(world, dev, group, "tests", "docs")
    again = await ask(world, dev, group, "Docs", "tests", reason="other words")
    assert again.request.id == first.request.id and again.request.reason == WHY
    async with refused(Code.TOO_MANY_PENDING) as other:
        await ask(world, dev, group, "more")
    for words in (
        'not decided yet on what you asked for here: "tests" (to open), "docs" (to open)',
        "press Reject (拒絕) on that card",
    ):
        assert words in other.error.message
    # A session that runs in place of a new one is something else: the card under its user's finger does not change.
    async with refused(Code.TOO_MANY_PENDING):
        await world.do(invites.ask, dev.id, group.public_id, ["docs"], WHY, running=["tests"])
    # As the refusal says: rejected, it can be asked for rightly at once. The same after the press.
    await world.do(invites.reject, ann.id, first.request.id)
    first = await world.do(invites.ask, dev.id, group.public_id, ["docs"], WHY, running=["tests"])
    await world.do(invites.approve, ann.id, first.request.id)
    async with refused(Code.TOO_MANY_PENDING) as other:
        await ask(world, dev, group, "tests", "docs")
    assert '"tests" (open already), "docs" (to open) until' in other.error.message
    await world.do(invites.withdraw, ann.id, first.request.id)
    first = await ask(world, dev, group, "tests", "docs")
    await world.do(invites.approve, ann.id, first.request.id)
    assert (await ask(world, dev, group, "tests", "docs")).status == InviteStatus.APPROVED
    async with refused(Code.TOO_MANY_PENDING) as other:
        await ask(world, dev, group, "more")
    assert "press Take back (收回) on that card, then ask again" in other.error.message


async def test_what_a_model_makes_of_two_lists(
    world: World, ann: User, group: Group, dev: TestAgent, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The one that is not used may come empty; a title that is too long is said of the name, not of the list."""
    for empty in ("", [], [""], None):
        view = await world.do(invites.ask, dev.id, group.public_id, ["tests"], WHY, running=empty)
        assert [(one.name, one.invite.running) for one in view.invited] == [("tests", False)]
    for field, given in (("running_sessions", (None, "x" * 41)), ("new_sessions", ("x" * 41, None))):
        new, running = given
        async with refused(Code.INVALID_INPUT) as long:
            await world.do(invites.ask, dev.id, group.public_id, new, WHY, running=running)
        assert f"A name in {field} has 41 characters; the limit is 40" in long.error.message and long.error.data["field"] == field
    # As long as it will be kept: composed, with single blanks.
    for given, kept in (("e\u0301" * 25, "\u00e9" * 25), ("month" + " " * 40 + "end", "month end")):
        view = await world.do(invites.ask, (await world.agent(ann, group)).id, group.public_id, [given], WHY)
        assert view.invited[0].name == kept
    # Counted before a name is looked at.
    monkeypatch.setattr(invites, "_name", None)
    async with refused(Code.INVALID_INPUT) as many:
        await world.do(invites.ask, dev.id, group.public_id, ["a"] * 6, WHY)
    assert "At most 5 agents" in many.error.message


async def test_limits(world: World, settings: Settings, ann: User, group: Group, dev: TestAgent) -> None:
    agents = [dev] + [await world.agent(ann, group, name=f"dev-{n}") for n in range(settings.agent_invites_pending)]
    waiting = [await ask(world, one, group, f"of-{one.name}") for one in agents[:-1]]
    async with refused(Code.TOO_MANY_PENDING) as full:
        await ask(world, agents[-1], group)
    assert "Ask your user to decide" in full.error.message
    for view in waiting:
        await world.do(invites.reject, ann.id, view.request.id)
    # Per hour, for each agent and group.
    for n in range(settings.agent_invites_per_agent - 1):
        await world.do(invites.reject, ann.id, (await ask(world, dev, group, f"again-{n}")).request.id)
    async with refused(Code.RATE_LIMITED):
        await ask(world, dev, group)
    assert await ask(world, agents[-1], group)


@pytest.mark.parametrize(
    "names",
    [
        [],
        ["a", "b", "c", "d", "e", "f"],
        ["one", "One"],
        ["one", "оne"],
        ["x" * 41],
        ["a\u200bb"],
        [""],
        [1],
        {"a": 1},
        None,
        ["user"],
    ],
    ids=str,
)
async def test_names(world: World, group: Group, dev: TestAgent, names: object) -> None:
    async with refused(Code.INVALID_INPUT):
        await world.do(invites.ask, dev.id, group.public_id, names, WHY)


async def test_a_taken_name_gets_a_number(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    _, codes = await agreed(world, ann, dev, group, "dev")
    joined = await come(world, codes["dev"], group)
    assert joined.name == "dev-2"
    view = [one for one in await world.do(directory.members, group.id) if one.agent.id == joined.caller.agent_id]
    assert [one.name for one in view] == ["dev-2"]


async def test_the_reason_is_plain_text(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    """The card shows all of it, so it is one line that hides nothing, and it cannot point to another card's code."""
    view = await ask(world, dev, group, reason="  first\n\n\n<b>second</b>\u202e \u200bthird  ")
    assert view.request.reason == "first <b>second</b> third"
    await world.do(invites.reject, ann.id, view.request.id)
    for bad in ("", " \n ", "x" * 301):
        async with refused(Code.INVALID_INPUT):
            await ask(world, dev, group, reason=bad)
    for secret in ("here is ak_" + "x" * 50, "code cc_" + "2" * 20, "code ic_" + "2" * 20):
        async with refused(Code.SECRET_IN_MESSAGE):
            await ask(world, dev, group, reason=secret)
    waiting = await world.request(ann, group, "stranger")
    for names, reason in ((["tests"], f"press {waiting.code} please"), ([str(waiting.code)], WHY)):
        async with refused(Code.INVALID_INPUT) as no:
            await world.do(invites.ask, dev.id, group.public_id, names, reason)
        assert "approval code" in no.error.message


async def test_who_may_not_ask(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    boss = await world.user("boss", admin=True)
    served = await world.agent(ann, group, name="served")
    await world.publish(ann, served)
    async with refused(Code.USE_WEB_UI):
        await ask(world, served, group)
    open_group = await world.group(ann, "Open")
    robot = await world.standing(boss, open_group)
    async with refused(Code.USE_WEB_UI):
        await ask(world, robot, open_group)
    # Not in it: nothing says that the group is there.
    outside = await world.agent(ann, open_group, name="outside")
    async with refused(Code.GROUP_NOT_FOUND):
        await ask(world, outside, group)
    bob = await world.user("bob")
    stranger = await world.agent(bob, open_group, name="stranger")
    async with refused(Code.GROUP_NOT_FOUND):
        await ask(world, stranger, group)
    async with refused(Code.NOT_A_MEMBER):
        await ask(world, dev, open_group)


async def test_only_its_user_decides(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    bob, boss = await world.user("bob"), await world.user("boss", admin=True)
    await world.invite(ann, group, bob)
    view = await ask(world, dev, group)
    for other in (bob, boss):
        assert (await world.do(todo.collect, other)).invites == []
        for act in (invites.one, invites.approve, invites.reject, invites.withdraw):
            async with refused(Code.JOIN_NOT_FOUND):
                await world.do(act, other.id, view.request.id)
    async with refused(Code.JOIN_CLOSED):
        await world.do(invites.withdraw, ann.id, view.request.id)


async def test_the_log(world: World, fake_clock: FakeClock, ann: User, group: Group, dev: TestAgent) -> None:
    view, codes = await agreed(world, ann, dev, group)
    joined = await come(world, codes["tests"], group)
    fake_clock.advance(minutes=16)
    await world.sweep()
    query = select(OpLog).where(
        OpLog.action.in_(["member_invited", *(f"invites_{n}" for n in ("requested", "approved", "expired"))])
    )
    rows = list(await world.do(lambda s: s.scalars(query.order_by(OpLog.id))))
    assert [(row.action, row.actor_type, row.detail) for row in rows] == [
        ("invites_requested", "agent", {"name": "dev", "names": "tests, docs"}),
        ("invites_approved", "user", {"name": "dev", "names": "tests, docs"}),
        ("member_invited", "agent", {"name": "tests"}),
        ("invites_expired", "system", {"name": "dev", "names": "docs", "reason": "late"}),
    ]
    assert rows[2].agent_id == joined.caller.agent_id and all(row.group_id == group.id for row in rows)
    assert WHY not in str([row.detail for row in rows]) and view.request.reason == WHY


async def test_its_sentences(world: World, fake_clock: FakeClock, ann: User, group: Group, dev: TestAgent) -> None:
    """Every event about it reads well for an agent and has what the page's sentence names."""
    for decide in (invites.reject, None):
        view = await ask(world, dev, group)
        if decide:
            await world.do(decide, ann.id, view.request.id)
        fake_clock.advance(minutes=31)
        await world.sweep()
    for end in (invites.withdraw, None):
        view, codes = await agreed(world, ann, dev, group)
        await come(world, codes["tests"], group)
        if end:
            await world.do(end, ann.id, view.request.id)
        fake_clock.advance(minutes=16)
        await world.sweep()
    events = list(await world.do(lambda s: s.scalars(select(Message.event).where(Message.kind == "system"))))
    told = {(e["type"], e.get("reason")) for e in events}
    ended = {(Event.INVITES_ENDED, reason) for reason in ("undecided", "late", "withdrawn")}
    assert told >= {(Event.INVITES_APPROVED, None), (Event.INVITES_REJECTED, None), (Event.JOINED, None)} | ended
    for event in events:
        english, shown = for_agents(event), for_page(event)
        assert english.isascii() and "None" not in english
        assert [f for f in EVENT_FACTS[shown["type"], shown["reason"]] if shown[f] is None] == []
        assert not CODE.search(f"{english} {shown}")


async def test_the_group_may_go_while_somebody_is_expected(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    view, codes = await agreed(world, ann, dev, group)
    await world.do(members.leave, dev.id, group.public_id)
    await world.do(groups.delete, oplog.by_user(ann.id), group.public_id)
    async with refused(Code.INVALID_CONNECT_CODE):
        await come(world, codes["tests"], group)
    await world.sweep()
    assert await status_of(world, view) == InviteStatus.WITHDRAWN


async def test_an_alias_changes_nothing(world: World, ann: User, group: Group, dev: TestAgent) -> None:
    view, codes = await agreed(world, ann, dev, group)
    await world.do(aliases.set_alias, ann.id, dev.public_id, "builder")
    joined = await come(world, codes["tests"], group)
    async with world.db.transaction() as session:
        found = await invite_facts.inviter_of(session, Person(ann.id), joined.caller.agent_id)
    assert found and found[1] == "builder"
    assert (await world.do(invites.one, ann.id, view.request.id)).name == "builder"


def test_the_code() -> None:
    code = ids.make_invite_code("secret", "abcdefgh", 3)
    assert CODE.fullmatch(code) and ids.contains_connect_code(f"it is {code}.") and ids.is_invite_code(f" 「{code.upper()}」")
    assert len({code, ids.make_invite_code("secret", "abcdefgh", 4), ids.make_invite_code("other", "abcdefgh", 3)}) == 3
    parsed = ids.parse_invite_code(f"`{code}`")
    assert parsed and (parsed.tag, parsed.raw) == ("abcdefgh", code)
    assert ids.parse_connect_code(code) is None and ids.parse_invite_code("cc_" + "2" * 20) is None
    for text_ in (None, "", "cc_" + "2" * 20, "x" * 5000, "topic_one"):
        assert not ids.is_invite_code(text_)
    assert not ids.contains_connect_code("magic_measurements_of_topic_names")
