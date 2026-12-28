"""Section 3, point 3: the card shows three codes and the user taps the one the terminal shows (decision R2)."""

import re
from collections import Counter
from collections.abc import Awaitable, Callable

import pytest
from sqlalchemy import select

from app import ids
from app.errors import Code
from app.models import Group, Membership, MemberStatus, Message, OpLog, RequestKind, User
from app.services import calls, inbox, joins
from app.services.identity import Credentials
from app.settings import Settings
from tests.support import World, refused

CODE = re.compile(r"[2-9A-HJKMNP-Z]{3}-[2-9A-HJKMNP-Z]{3}")

type Ask = Callable[[World, User, Group], Awaitable[tuple[str, Credentials]]]


async def ask_to_join(world: World, user: User, group: Group) -> tuple[str, Credentials]:
    result = await world.request(user, group, "bot")
    assert result.code
    return result.code, Credentials(agent_key=result.caller.agent_key)


async def ask_to_create(world: World, user: User, group: Group) -> tuple[str, Credentials]:
    result = await world.request(user, None, "bot", new_group="Fresh")
    assert result.code
    return result.code, Credentials(agent_key=result.caller.agent_key)


async def ask_to_be_recognised(world: World, user: User, group: Group) -> tuple[str, Credentials]:
    await world.agent(user, group, name="forgetful", brand="codex", session_id="thread-1")
    lost = Credentials(session_id="thread-1", brand="codex")
    asked = await world.ask_again(user, lost)
    assert asked.code
    return asked.code, Credentials(agent_key=asked.caller.agent_key, session_id="thread-1", brand="codex")


KINDS: dict[str, tuple[Ask, RequestKind]] = {
    "join": (ask_to_join, RequestKind.JOIN),
    "create": (ask_to_create, RequestKind.CREATE),
    "recognise": (ask_to_be_recognised, RequestKind.RECOGNISE),
}


@pytest.fixture(params=KINDS)
def kind(request: pytest.FixtureRequest) -> str:
    return request.param


async def status_of(world: World, join_id: object) -> str:
    return await world.do(lambda s: s.scalar(select(Membership.status).where(Membership.id == join_id)))


async def test_the_card_has_three_codes_in_a_fixed_order(world: World, kind: str) -> None:
    ask, wanted = KINDS[kind]
    ann = await world.user()
    real, _ = await ask(world, ann, await world.group(ann))
    [card] = await world.do(joins.pending_for, ann.id)
    assert card.kind == wanted and len(card.codes) == 3 and len(set(card.codes)) == 3
    assert real in card.codes and all(CODE.fullmatch(code) for code in card.codes)
    # Every look at it shows the same three in the same places.
    for _ in range(5):
        [again] = await world.do(joins.pending_for, ann.id)
        assert again.codes == card.codes


async def test_the_real_code_approves(world: World, kind: str) -> None:
    ask, _ = KINDS[kind]
    ann = await world.user()
    real, creds = await ask(world, ann, await world.group(ann))
    [card] = await world.do(joins.pending_for, ann.id)
    # As a person reads it: case and blanks around do not count.
    await world.do(joins.approve, ann.id, card.membership.id, f" {real.lower()} ")
    assert await world.do(joins.pending_for, ann.id) == []
    # Whatever was asked for is granted: the key of the request is a full key now.
    caller = await world.do(calls.begin, creds)
    assert caller.approved and not caller.limited
    assert await status_of(world, card.membership.id) == (MemberStatus.LEFT if kind == "recognise" else MemberStatus.ACTIVE)


async def test_another_code_rejects_the_request(world: World, kind: str) -> None:
    ask, _ = KINDS[kind]
    ann = await world.user()
    group = await world.group(ann)
    real, creds = await ask(world, ann, group)
    [card] = await world.do(joins.pending_for, ann.id)
    wrong = next(code for code in card.codes if code != real)
    groups_before = await world.do(lambda s: s.scalar(select(Group.id).order_by(Group.id.desc()).limit(1)))

    async with refused(Code.WRONG_CODE) as told:
        await world.do(joins.approve, ann.id, card.membership.id, wrong)
    # The rejection stays although the call was refused, and nothing was granted.
    assert await status_of(world, card.membership.id) == MemberStatus.REJECTED
    assert await world.do(joins.pending_for, ann.id) == []
    assert await world.do(lambda s: s.scalar(select(Group.id).order_by(Group.id.desc()).limit(1))) == groups_before
    if kind == "recognise":
        # The key that came with the request never becomes valid.
        async with refused(Code.INVALID_KEY):
            await world.do(calls.begin, creds)
    else:
        assert not (await world.do(calls.begin, creds)).approved
    # Now even the real code is too late.
    async with refused(Code.JOIN_CLOSED):
        await world.do(joins.approve, ann.id, card.membership.id, real)

    # No answer tells which code was the real one: not the error, not the log, not what the web page shows.
    said = [told.error.message, repr(told.error.data)]
    log = await world.do(lambda s: s.scalars(select(OpLog).where(OpLog.action == "join_rejected")))
    rows = list(log)
    assert [row.detail.get("reason") for row in rows] == ["wrong_code"]
    said += [repr(row.detail) for row in rows]
    messages = list(await world.do(lambda s: s.scalars(select(Message))))
    said += [repr(m.event) + m.body for m in messages]
    for code in card.codes:
        assert all(code not in text for text in said), code


async def test_the_agent_is_told_and_may_ask_again(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    real, creds = await ask_to_join(world, ann, group)
    [card] = await world.do(joins.pending_for, ann.id)
    async with refused(Code.WRONG_CODE):
        await world.do(joins.approve, ann.id, card.membership.id, next(c for c in card.codes if c != real))
    caller = await world.do(calls.begin, creds)
    [told] = (await world.do(inbox.take, caller.agent_id)).items
    assert told.kind == "system" and "another code than yours was tapped" in told.text and "again" in told.text
    # A new request has a new code, and its own two others.
    again = await world.request(ann, group, "bot", creds)
    assert again.status == MemberStatus.PENDING and again.code and again.code != real
    [new_card] = await world.do(joins.pending_for, ann.id)
    assert again.code in new_card.codes and set(new_card.codes) != set(card.codes)
    await world.do(joins.approve, ann.id, new_card.membership.id, again.code)
    assert (await world.do(calls.begin, creds)).approved


async def test_a_code_that_is_not_on_the_card_rejects_too(world: World) -> None:
    """Whatever is not the request's own code: nobody gets a second guess."""
    ann = await world.user()
    group = await world.group(ann)
    await ask_to_join(world, ann, group)
    [card] = await world.do(joins.pending_for, ann.id)
    for guess in ("AAA-AAA", "", "x" * 500, "\ud83d"):
        result = await world.request(ann, group, f"bot{len(guess)}")
        join_id = await world.join_id(result)
        async with refused(Code.WRONG_CODE):
            await world.do(joins.approve, ann.id, join_id, guess)
        assert await status_of(world, join_id) == MemberStatus.REJECTED
    assert await status_of(world, card.membership.id) == MemberStatus.PENDING


async def test_only_the_named_user_can_tap(world: World) -> None:
    """Somebody else's wrong tap must not reject a request either."""
    ann, bob = await world.user("ann"), await world.user("bob", admin=True)
    real, _ = await ask_to_join(world, ann, await world.group(ann))
    [card] = await world.do(joins.pending_for, ann.id)
    for code in card.codes:
        async with refused(Code.JOIN_NOT_FOUND):
            await world.do(joins.approve, bob.id, card.membership.id, code)
    assert await status_of(world, card.membership.id) == MemberStatus.PENDING
    await world.do(joins.approve, ann.id, card.membership.id, real)


async def test_the_place_of_the_real_code_tells_nothing(world: World, settings: Settings) -> None:
    """Over many requests it stands in each of the three places, and the made-up codes are not the same ones again."""
    ann = await world.user()
    group = await world.group(ann)
    places: Counter[int] = Counter()
    made_up: set[str] = set()
    secret = settings.key_secret.get_secret_value()
    for number in range(90):
        real = ids.new_join_code()
        codes = ids.join_codes(secret, f"request-{number}", real)
        places[codes.index(real)] += 1
        made_up |= set(codes) - {real}
        assert codes == ids.join_codes(secret, f"request-{number}", real)
    assert sorted(places) == [0, 1, 2] and min(places.values()) >= 15, places
    assert len(made_up) == 180
    # Letters of made-up codes are spread like those of real ones: none of the 31 is missing or rare.
    letters = Counter("".join(made_up).replace("-", ""))
    assert len(letters) == 31 and min(letters.values()) >= 10, letters
    # With another secret the same request shows other codes: they cannot be worked out from the request's id.
    assert set(ids.join_codes("another-secret-" * 3, "request-1", "ABC-DEF")) != set(
        ids.join_codes(secret, "request-1", "ABC-DEF")
    )
    # And a real request in the database follows the same rule.
    result = await world.request(ann, group, "bot")
    [card] = await world.do(joins.pending_for, ann.id)
    assert card.codes == ids.join_codes(secret, str(card.membership.id), result.code or "")


async def test_a_made_up_code_never_equals_the_real_one(settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    """If the first made-up code happens to be the real one, the next one is taken."""
    secret = settings.key_secret.get_secret_value()
    first = ids.join_codes(secret, "r", "ZZZ-ZZZ")
    clash = next(code for code in first if code != "ZZZ-ZZZ")
    codes = ids.join_codes(secret, "r", clash)
    assert len(set(codes)) == 3 and clash in codes
