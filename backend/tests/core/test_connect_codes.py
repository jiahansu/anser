"""The connect code itself (section 3, point 2): its shape, how it is read, its two windows, what ends it, and that a
refusal tells nothing. Who needs one: test_joins.py."""

import itertools
import random
import re
import time
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import event, func, select

from app import ids
from app.errors import Code, DomainError
from app.mcp_server import dump
from app.models import OpLog, User, UserIdentity, UserStatus
from app.services import checks, connect_codes, files, joins, messages, questions, users
from app.services.identity import Credentials
from app.settings import Settings
from tests.support import FakeClock, World, refused

ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz"
SHAPE = re.compile(rf"cc_[{ALPHABET}]{{20}}")
START = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)
SECRET = "s" * 40
AROUND = " \t\r\n\"'`“”‘’«»「」『』()[]{}<>【】《》〈〉.,;:!?。、"


class Still:
    """A clock that stands where a test puts it."""

    def __init__(self) -> None:
        self.at = START

    def now(self) -> datetime:
        return self.at

    def minutes(self, count: float) -> None:
        self.at = START + timedelta(minutes=count)


@pytest.fixture
def still(monkeypatch: pytest.MonkeyPatch) -> Still:
    clock = Still()
    monkeypatch.setattr("app.clock.now", clock.now)
    return clock


def account(**changed: object) -> User:
    """Not stored: enough for the arithmetic."""
    known = {"connect_tag": "k7q4m2x9", "connect_epoch": 1, "connect_from": START, "status": UserStatus.ACTIVE}
    return User(**known | changed)


def proves(user: User, code: str | None) -> bool:
    return connect_codes.wish(user, code) is not None


def wide(text: str) -> str:
    return "".join(chr(ord(c) + 0xFEE0) if 33 <= ord(c) <= 126 else c for c in text)


# --- shape and reading ---


def test_the_shape() -> None:
    codes = {ids.make_connect_code(SECRET, ids.new_connect_tag(), 1, 30, window) for window in range(2000)}
    assert len(codes) == 2000 and all(SHAPE.fullmatch(code) for code in codes)
    # Every letter of the last twelve is used: the hash is spread over the whole alphabet.
    assert {c for code in codes for c in code[11:]} == set(ALPHABET)
    # Neither an agent's key nor an approval code, and neither of them is one.
    code = codes.pop()
    assert ids.parse_agent_key(code) is None and not ids.contains_agent_key(code)
    assert (
        ids.parse_connect_code(ids.new_join_code()) is ids.parse_connect_code(ids.make_agent_key(SECRET, "a-abcd2345", 1)) is None
    )


def test_it_is_read_as_a_sentence_leaves_it() -> None:
    code = ids.make_connect_code(SECRET, "k7q4m2x9", 1, 30, 7)
    for given in (
        code,
        code.upper(),
        f"Cc_{code[3:]}",
        wide(code),
        wide(code.upper()),
        f"  {code}\n",
        f"「{code}」",
        f"『{code.upper()}』",
        f'"{code}".',
        f"“{code}”。",
        f"`{code}`",
        f"({code})",
        f"（{code}）",
        f"【{code}】",
        f"<{code}>",
        # In both texts of the page a comma follows.
        f"{code}，",
        f"{code},",
        f"{code}；",
    ):
        parsed = ids.parse_connect_code(given)
        assert parsed and (parsed.tag, parsed.raw) == ("k7q4m2x9", code), given
        # A message that holds it is refused, wherever in the text it stands.
        assert all(ids.contains_connect_code(text) for text in (given, f"my code is {given} ok", f"連接碼是{given}")), given


def test_what_is_no_connect_code() -> None:
    code = ids.make_connect_code(SECRET, "k7q4m2x9", 1, 30, 7)
    for given in (
        "",
        "   ",
        code[:-1],
        f"{code}2",
        code[3:],
        f"ak_{code[3:]}",
        code.replace("_", "-"),
        f"{code[:11]}-{code[11:]}",
        f"{code[:11]} {code[11:]}",
        code[:-1] + "0",
        "K7Q-M3T",
        # More than a hundred characters are not looked at, whatever they hold.
        code.rjust(101),
    ):
        assert ids.parse_connect_code(given) is None, given
    assert ids.parse_connect_code(code.rjust(100))
    # Normalizing this took the event loop a quarter of a second.
    began = time.perf_counter()
    assert ids.parse_connect_code("\ufdfa" * 333_333) is None
    assert time.perf_counter() - began < 0.02


def test_what_the_hub_takes_no_message_and_no_dump_holds() -> None:
    """The reader, the message check and the dump see a text in the same form: every spelling that one takes, the others find."""
    code = ids.make_connect_code(SECRET, "k7q4m2x9", 1, 30, 7)
    chance = random.Random(7)
    for _ in range(20_000):
        spelt = "".join(chance.choice((c, c.upper(), wide(c), wide(c.upper()))) for c in code)
        given = "".join(chance.choices(AROUND, k=chance.randrange(4))) + spelt
        given += "".join(chance.choices(AROUND, k=chance.randrange(4)))
        assert ids.parse_connect_code(given) and ids.contains_connect_code(given), given
        assert "k7q4m2x9" not in ids._plain(dump.clean(given)), given
    # Also when it was cut, as long as nobody can take it for a word.
    assert ids.contains_connect_code(code[:19]) and not ids.contains_connect_code(code[:18])


@pytest.mark.parametrize(
    "text",
    [
        "cc_",
        "cc_measurements",
        "CC_MEASUREMENTS",
        "add cc_library and cc_test_helpers to BUILD",
        "the cc_toolchain_suite of this repository",
        "acc_k7q4m2x9bx6ttn7de3nz",
        "send a cc to bob",
    ],
)
def test_ordinary_text_passes(text: str) -> None:
    assert checks.text(text) == text


async def test_no_text_carries_one(world: World) -> None:
    ann = await world.user()
    group = await world.group(ann)
    agent = await world.agent(ann, group)
    code = await world.connect_code(ann)
    for text in (code, f"join with {code}, please", code.upper(), wide(code), f"連接碼是{code[:19]}"):
        async with refused(Code.SECRET_IN_MESSAGE) as told:
            await world.send(agent, group, text)
        assert "connect code" in told.error.message and code not in told.error.message
        async with refused(Code.SECRET_IN_MESSAGE):
            await world.do(messages.send_by_user, ann.id, group.public_id, text)
    asked = await world.do(questions.ask, agent.id, "Which one?")
    file = {"size": 5, "to": "all", "group_ref": group.public_id}
    for call in (
        lambda s: questions.ask(s, agent.id, f"Is {code} yours?"),
        lambda s: questions.ask(s, agent.id, "Which one?", options=[code, "B"]),
        lambda s: questions.answer_on_web(s, ann.id, asked.public_id, code),
        lambda s: files.share(s, agent.id, name=f"{code}.txt", **file),
        lambda s: files.share(s, agent.id, name="report.txt", note=f"for {code}", **file),
    ):
        async with refused(Code.SECRET_IN_MESSAGE):
            await world.do(call)
    async with refused(Code.SECRET_IN_MESSAGE):
        await world.request(ann, group, code)
    async with refused(Code.SECRET_IN_MESSAGE):
        await world.send(agent, group, "fine", client_msg_id=code)


# --- time ---


def test_thirty_to_sixty_minutes(still: Still) -> None:
    ann = account()
    still.minutes(7)
    first = connect_codes.issue(ann)
    assert SHAPE.fullmatch(first.code) and first.code.startswith("cc_k7q4m2x9") and first.code not in repr(first)
    assert (first.renew_after, first.expires_at) == (23 * 60, START + timedelta(minutes=60))
    for shown in (0, 1, 29.99):
        still.minutes(shown)
        code = connect_codes.issue(ann).code
        assert code == first.code
        for later, taken in ((shown, True), (shown + 30, True), (59.99, True), (60, False), (61, False), (600, False)):
            still.minutes(later)
            assert proves(ann, code) is taken, (shown, later)
    # At the very change of a window the next code is there, with its whole window.
    still.minutes(30)
    second = connect_codes.issue(ann)
    assert second.code != first.code and (second.renew_after, second.expires_at) == (30 * 60, START + timedelta(minutes=90))
    # The code of the window to come is worth nothing yet.
    still.minutes(29)
    assert not proves(ann, second.code)
    # Never "now": the page would ask in a circle. A clock that was set back changes nothing.
    still.at = START + timedelta(minutes=30) - timedelta(milliseconds=1)
    assert connect_codes.issue(ann).renew_after == 1
    still.minutes(-5)
    assert connect_codes.issue(ann).code == first.code and proves(ann, first.code)


def test_moving_the_start_is_time_passing(still: Still) -> None:
    """How the tests against a running hub let half an hour pass."""
    still.minutes(29)
    code = connect_codes.issue(account()).code
    assert proves(account(connect_from=START - timedelta(minutes=30)), code)
    assert not proves(account(connect_from=START - timedelta(minutes=60)), code)


def test_what_a_code_depends_on(still: Still, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    still.minutes(8)
    code = connect_codes.issue(account()).code
    assert proves(account(), code) and proves(account(), f"「{code.upper()}」")
    for other in (account(connect_tag="k7q4m2x8"), account(connect_epoch=2), account(status=UserStatus.DISABLED)):
        assert not proves(other, code)
    assert not any(proves(account(), given) for given in (None, "", code[:-1], code[:-1] + "2" * (code[-1] != "2")))
    monkeypatch.setattr(settings, "key_secret", type(settings.key_secret)("t" * 40))
    assert not proves(account(), code)


def test_another_length_of_a_window_brings_no_old_code_back(
    still: Still, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Window 480 of thirty minutes and window 480 of an hour would be one code: days old, and alive again."""
    for old, new in itertools.permutations((5, 15, 30, 60, 90), 2):
        for window in (1, 7, 480):
            monkeypatch.setattr(settings, "connect_code_minutes", old)
            still.minutes(old * window + 1)
            code = connect_codes.issue(account()).code
            assert proves(account(), code)
            monkeypatch.setattr(settings, "connect_code_minutes", new)
            still.minutes(new * window + 1)
            assert not proves(account(), code), (old, new, window)


def test_the_wish_for_a_public_agent_is_in_the_code(still: Still) -> None:
    """Two codes at any time, of the same shape: nobody but the hub tells which is which, and both live equally long."""
    ann = account()
    first = connect_codes.issue(ann)
    assert SHAPE.fullmatch(first.public_code) and first.public_code not in (first.code, repr(first))
    assert first.public_code[:11] == first.code[:11] and first.public_code not in repr(first)
    for later, taken in ((0, True), (30, True), (59.99, True), (60, False)):
        still.minutes(later)
        assert connect_codes.wish(ann, first.code) is (False if taken else None)
        assert connect_codes.wish(ann, first.public_code) is (True if taken else None)
    still.minutes(0)
    for other in (account(connect_tag="k7q4m2x8"), account(connect_epoch=2), account(status=UserStatus.DISABLED)):
        assert connect_codes.wish(other, first.public_code) is None


# --- what ends it ---


async def test_replaced_or_disabled_it_is_dead_at_once(world: World, fake_clock: FakeClock) -> None:
    boss, ann, bob = await world.user("boss", admin=True), await world.user("ann"), await world.user("bob")
    bobs = await world.connect_code(bob)

    async def taken(code: str) -> bool:
        return await world.do(connect_codes.holder, code, ann.email) is not None

    first = await world.connect_code(ann)
    assert await taken(first)
    # The windows start anew: whoever replaces a code late in its window gets one with a whole window.
    fake_clock.advance(minutes=20)
    issued = await world.do(joins.replace_code, ann.id)
    assert issued.code != first and issued.renew_after > 29 * 60
    assert not await taken(first) and await taken(issued.code) and issued.code == await world.connect_code(ann)
    # Who did it, and nothing else.
    [row] = await world.do(lambda s: s.scalars(select(OpLog).where(OpLog.action == "connect_code_replaced")))
    assert (row.actor_user_id, row.user_id, row.detail) == (ann.id, ann.id, {})
    # The tag stays: it is what finds the account.
    assert issued.code[:11] == first[:11]

    await world.do(users.decide, boss.id, ann.id, "disable")
    assert not await taken(issued.code) and not await taken(await world.connect_code(ann))
    await world.do(users.decide, boss.id, ann.id, "enable")
    # Enabled, the account has a new code; none of before works again.
    assert not await taken(first) and not await taken(issued.code) and await taken(await world.connect_code(ann))
    assert await world.connect_code(bob) == bobs
    # The other decisions leave codes alone, and an administrator's end of one is no "replaced" row.
    await world.do(users.decide, boss.id, ann.id, "approve")
    assert await world.do(lambda s: s.scalar(select(func.count()).where(OpLog.action == "connect_code_replaced"))) == 1


# --- whose it is ---


async def test_the_code_names_the_account_and_the_address_must_be_its_own(world: World) -> None:
    ann, bob = await world.user("ann"), await world.user("bob")
    async with world.db.transaction() as session:
        session.add(UserIdentity(user_id=ann.id, tid="t", oid="o", email="ann.lee@example.com", upn="alee@corp.example.com"))
    code = await world.connect_code(ann)
    for address in ("ann@example.com", "ANN@example.com", "ann.lee@example.com", "Alee@corp.example.com"):
        found = await world.do(connect_codes.holder, code, address)
        assert found and found.id == ann.id
    for given, address in ((code, bob.email), (code, "nobody@example.com"), (await world.connect_code(bob), ann.email)):
        assert await world.do(connect_codes.holder, given, address) is None


@pytest.mark.parametrize("wanted", [{"group_ref": "Alpha"}, {"new_group": "Mine"}], ids=["join_group", "create_group"])
@pytest.mark.parametrize("keyed", [False, True])
async def test_a_refusal_tells_nothing(world: World, settings: Settings, wanted: dict[str, str], keyed: bool) -> None:
    """The same bytes for a colleague's address, one nobody has, a disabled or waiting account and a mistyped code: whoever
    holds no code of that user cannot ask the hub who has an account."""
    ann, bob = await world.user("ann"), await world.user("bob")
    off, new = await world.user("off", status=UserStatus.DISABLED), await world.user("new", status=UserStatus.PENDING)
    other = await world.group(ann, "Other")
    await world.group(ann, "Alpha")
    creds = Credentials(agent_key=(await world.request(ann, other, "bot")).caller.agent_key) if keyed else Credentials()
    tool = "join_group" if "group_ref" in wanted else "create_group"

    async def answer(email: str, code: str | None) -> tuple[str, str, dict[str, object]]:
        with pytest.raises(DomainError) as told:
            await world.do(joins.request, creds, email=email, name="bot", connect_code=code, **wanted)
        return told.value.code, told.value.message, told.value.data

    anns = await world.connect_code(ann)
    invalid = {
        repr(await answer(email, code))
        for email, code in (
            (ann.email, anns[:-1] + ("2" if anns[-1] != "2" else "3")),
            (ann.email, "cc_" + "2" * 20),
            (ann.email, await world.connect_code(bob)),
            (ann.email, "K7Q-M3T"),
            (ann.email, "x" * 5000),
            ("nobody@example.com", anns),
            ("nobody@example.com", "cc_" + "2" * 20),
            (off.email, await world.connect_code(off)),
            (new.email, await world.connect_code(new)),
        )
    }
    assert len(invalid) == 1
    missing = {
        repr(await answer(email, code)) for email in (ann.email, "nobody@example.com", off.email) for code in (None, " \n")
    }
    assert len(missing) == 1

    page = f'{settings.public_url}/me/connect ("Connect an agent" / "連接 agent")'
    code, message, data = await answer(ann.email, "wrong")
    assert (code, data) == ("INVALID_CONNECT_CODE", {}) and page in message and "連接碼" in message
    # It never says which of the two is wrong, and asks for both.
    assert "this connect_code together with this user_email" in message and "the e-mail address shown there" in message
    # The page has no text to copy for a group that is still to be made.
    assert ("the whole text" in message) == (tool == "join_group")
    required, also, data = await answer(ann.email, None)
    assert (required, data) == ("CONNECT_CODE_REQUIRED", {}) and page in also and "連接碼" in also
    for text in (message, also):
        assert f"call {tool} " in text and ("Keep passing your agent_key" in text) is keyed
        assert not {"join_group", "create_group"} - {tool} & set(re.findall(r"\w+", text))
    assert ("whoami" in also) is not keyed


async def test_a_refused_code_costs_the_same_whoever_it_names(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    """What cannot be told by the answer must not be told by the work: the same queries and hashes for a tag that nobody has."""
    ann = await world.user()
    off = await world.user("off", status=UserStatus.DISABLED)
    hashes: list[str] = []
    real = ids.keyed_hash
    monkeypatch.setattr(
        ids, "keyed_hash", lambda secret, purpose, *parts: hashes.append(purpose) or real(secret, purpose, *parts)
    )
    asked: list[str] = []
    engine = world.db.engine.sync_engine

    def note(_connection: object, _cursor: object, statement: str, *_: object) -> None:
        asked.append(statement)

    async def work(code: str, address: str) -> tuple[list[str], list[str]]:
        async with world.db.transaction() as session:
            await session.scalar(select(func.now()))
            hashes.clear()
            asked.clear()
            assert await connect_codes.holder(session, code, address) is None
            return list(asked), list(hashes)

    event.listen(engine, "before_cursor_execute", note)
    try:
        tag = (await world.connect_code(ann))[:11]
        wrong = await work(tag + "2" * 12, ann.email)
        assert len(wrong[0]) == 1 and wrong[1] == ["connect-code"] * 2 + ["connect-code-public"] * 2
        for code, address in (
            ("cc_" + "3" * 20, ann.email),
            ("cc_" + "3" * 20, "nobody@example.com"),
            (tag + "2" * 12, "nobody@example.com"),
            ((await world.connect_code(off)), off.email),
        ):
            assert await work(code, address) == wrong
        # Another shape depends on the call alone.
        assert (await work("nonsense", ann.email)) == ([], wrong[1])
        # The tag is all of a code that reaches the database.
        assert "connect_tag" in wrong[0][0] and "email" not in wrong[0][0].split("WHERE")[1]
    finally:
        event.remove(engine, "before_cursor_execute", note)
