import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
from sqlalchemy import func, select

from app import texts
from app.errors import Code, DomainError
from app.events import EventHub
from app.models import Agent, Membership, OpLog, Question, User, UserIdentity, UserStatus, WebSession
from app.services import (
    directory,
    groups,
    history,
    joins,
    messages,
    ops,
    people,
    questions,
    reads,
    sharing,
    todo,
    users,
    web_sessions,
)
from app.services.users import MicrosoftClaims
from app.settings import Settings
from tests.support import FakeClock, World, event_facts, refused

TENANT = "11111111-2222-3333-4444-555555555555"


@pytest.fixture
def tenant(settings: Settings, monkeypatch: pytest.MonkeyPatch) -> str:
    monkeypatch.setattr(settings, "auth_microsoft_tenant_id", TENANT)
    return TENANT


def claims(oid: str, email: str | None, upn: str | None = None, tid: str = TENANT, name: str | None = None) -> MicrosoftClaims:
    return MicrosoftClaims(tid=tid, oid=oid, email=email, upn=upn, name=name)


async def test_first_admin(world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    for _ in range(2):
        await world.do(users.seed_admin)
    admin = await world.do(lambda s: s.scalar(select(User)))
    assert (admin.email, admin.status, admin.is_admin, admin.display_name) == ("admin@example.com", "active", True, "admin")
    # Later changes by people are not undone at the next start.
    monkeypatch.setattr(settings, "dev_login", True)
    other = await world.user("other", admin=True)
    for user in (other, admin):
        await world.do(users.sign_in_dev, user.email)
    await world.do(users.set_admin, other.id, admin.id, False)
    await world.do(users.seed_admin)
    assert not (await world.reload(admin)).is_admin
    # A new address in the settings is added; without any admin an existing account is promoted.
    monkeypatch.setattr(settings, "admin_email", "second@example.com")
    await world.do(users.seed_admin)
    assert await world.do(lambda s: s.scalar(select(func.count()).where(User.is_admin))) == 2


async def test_a_mistyped_first_admin(world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "dev_login", True)
    monkeypatch.setattr(settings, "admin_email", "amdin@example.com")
    await world.do(users.seed_admin)
    wrong = await world.do(lambda s: s.scalar(select(User)))
    # The right person tried, and waits: the only administrator is an address that nobody has.
    waiting = await world.do(users.sign_in_dev, "admin@example.com")
    assert waiting.status == UserStatus.PENDING
    await world.do(users.seed_admin)
    assert not (await world.reload(waiting)).is_admin
    async with world.db.transaction() as session:
        (await session.get_one(User, waiting.id)).news_seen = "1.2.3"
    # The setting mended, and a start: twice is as once.
    monkeypatch.setattr(settings, "admin_email", "Admin@Example.com")
    for _ in range(2):
        await world.do(users.seed_admin)
        right, wrong = await world.reload(waiting), await world.reload(wrong)
        assert (right.status, right.is_admin) == (UserStatus.ACTIVE, True)
        # Nobody proved the address: who signed in with it is not whom others could write to.
        assert right.last_login_at is None and right.news_seen is None
        # Whoever has that address gets nothing by it.
        assert (wrong.status, wrong.is_admin) == (UserStatus.DISABLED, False)
    done = await world.do(lambda s: s.scalars(select(OpLog.action).order_by(OpLog.id)))
    assert list(done) == ["user_added", "user_requested", "signed_in", "user_disabled", "admin_granted"]


async def test_a_mistyped_first_admin_before_anybody_came(
    world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "admin_email", "amdin@example.com")
    await world.do(users.seed_admin)
    monkeypatch.setattr(settings, "admin_email", "admin@example.com")
    await world.do(users.seed_admin)
    rows = await world.do(lambda s: s.execute(select(User.email, User.status, User.is_admin).order_by(User.id)))
    assert [tuple(row) for row in rows] == [("amdin@example.com", "disabled", False), ("admin@example.com", "active", True)]


async def test_who_stays_admin_when_the_setting_changes(
    world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One that signed in, and one that an administrator prepared and who has not come yet."""
    monkeypatch.setattr(settings, "dev_login", True)
    await world.do(users.seed_admin)
    first = await world.do(users.sign_in_dev, "admin@example.com")
    prepared = await world.do(users.add, first.id, "boss@example.com", is_admin=True)
    waiting = await world.do(users.sign_in_dev, "third@example.com")
    monkeypatch.setattr(settings, "admin_email", "third@example.com")
    await world.do(users.seed_admin)
    for user, admin in ((first, True), (prepared, True), (waiting, False)):
        assert (await world.reload(user)).is_admin is admin


async def test_seed_promotes_when_nobody_is_admin(world: World) -> None:
    waiting = await world.user("admin", status=UserStatus.PENDING)
    await world.do(users.seed_admin)
    waiting = await world.reload(waiting)
    assert waiting.is_admin and waiting.status == UserStatus.ACTIVE


async def test_microsoft_sign_in(world: World, tenant: str) -> None:
    boss = await world.user("boss", admin=True)
    new = await world.do(users.sign_in_microsoft, claims("OID-1", "New.Person@Example.com", name="New Person"))
    assert (new.status, new.email, new.display_name) == ("pending", "new.person@example.com", "New Person")
    with pytest.raises(DomainError, match="ACCOUNT_PENDING"):
        users.require_active(new)
    assert [u.id for u in (await world.do(todo.collect, boss)).users] == [new.id]
    assert not (await world.do(todo.collect, await world.user("ann"))).users
    # From now on only tid + oid count, whatever the e-mail says.
    same = await world.do(users.sign_in_microsoft, claims("oid-1", "renamed@example.com"))
    assert same.id == new.id and same.email == "new.person@example.com"
    async with refused(Code.WRONG_TENANT):
        await world.do(users.sign_in_microsoft, claims("oid-1", "new.person@example.com", tid="another"))
    async with refused(Code.INVALID_INPUT):
        await world.do(users.sign_in_microsoft, claims("oid-9", None, "no address"))


async def test_binding_to_a_prepared_account(world: World, tenant: str) -> None:
    boss = await world.user("boss", admin=True)
    ann = await world.do(users.add, boss.id, "Ann@Example.com")
    assert (ann.status, ann.display_name) == ("active", "ann")
    # The UPN matches, the e-mail claim does not.
    signed_in = await world.do(
        users.sign_in_microsoft, claims("oid-ann", "a.smith@example.com", "ann@example.com", name="Ann Smith")
    )
    assert signed_in.id == ann.id and signed_in.display_name == "Ann Smith" and signed_in.last_login_at
    # Somebody else with that address later does not get the account.
    async with refused(Code.IDENTITY_CONFLICT):
        await world.do(users.sign_in_microsoft, claims("oid-other", "ann@example.com"))
    assert await world.do(lambda s: s.scalar(select(func.count()).select_from(UserIdentity))) == 1


async def test_both_addresses_are_kept_for_agents(world: World, tenant: str) -> None:
    """Section 9: the e-mail claim and the sign-in name are both kept, and an agent may name its user by either."""
    boss = await world.user("boss", admin=True)
    await world.do(users.add, boss.id, "ann@example.com")
    ann = await world.do(users.sign_in_microsoft, claims("oid-ann", "A.Smith@example.com", "ann@example.com"))
    [identity] = (await world.do(lambda s: s.scalars(select(UserIdentity)))).all()
    assert (identity.email, identity.upn) == ("a.smith@example.com", "ann@example.com")
    assert await world.do(people.addresses_of, ann) == ["ann@example.com", "a.smith@example.com"]
    group = await world.group(ann)
    for address in ("ann@example.com", "a.smith@example.com"):
        result = await world.request(ann, group, "bot", email=address)
        assert [c.membership.code for c in await world.do(joins.pending_for, ann.id)][-1] == result.code
    # The directory renamed the mailbox: the next sign-in brings the new address along, the old one is gone.
    await world.do(users.sign_in_microsoft, claims("oid-ann", "ann.smith@example.com", "ann@example.com"))
    await world.request(ann, group, "bot", email="ann.smith@example.com")
    async with refused(Code.INVALID_CONNECT_CODE):
        await world.request(ann, group, "bot", email="a.smith@example.com")
    # A stranger whose token carries an approved address as UPN does not take that account's agents over.
    other = await world.do(users.sign_in_microsoft, claims("oid-x", "x@example.com", "boss@example.com"))
    assert other.id == boss.id  # bound: boss had no identity yet, as section 9 says
    assert (await world.request(boss, group, "b", email="x@example.com")).code


async def test_parallel_first_sign_in(world: World, tenant: str) -> None:
    results = await asyncio.gather(*(world.do(users.sign_in_microsoft, claims("oid-1", "a@example.com")) for _ in range(6)))
    assert len({u.id for u in results}) == 1


async def test_unusual_directory_names(world: World, tenant: str) -> None:
    for number, name in enumerate(["", "x" * 200, "tab\there", "bell\x07", "all"]):
        user = await world.do(users.sign_in_microsoft, claims(f"oid-{number}", f"u{number}@example.com", name=name))
        assert 1 <= len(user.display_name) <= 40


async def test_decisions(world: World) -> None:
    boss = await world.user("boss", admin=True)
    ann = await world.user("ann", status=UserStatus.PENDING)
    async with refused(Code.FORBIDDEN):
        await world.do(users.decide, ann.id, ann.id, "approve")
    steps = [("reject", "rejected"), ("approve", "active"), ("approve", "active"), ("disable", "disabled"), ("enable", "active")]
    for decision, status in steps:
        assert (await world.do(users.decide, boss.id, ann.id, decision)).status == status
    async with refused(Code.USER_STATE):
        await world.do(users.decide, boss.id, ann.id, "reject")
    async with refused(Code.USER_NOT_FOUND):
        await world.do(users.decide, boss.id, TENANT, "reject")
    actions = list(await world.do(lambda s: s.scalars(select(OpLog.action).order_by(OpLog.id))))
    assert actions == ["user_rejected", "user_approved", "user_disabled", "user_enabled"]
    for status, code in (("rejected", Code.ACCOUNT_REJECTED), ("disabled", Code.ACCOUNT_DISABLED)):
        with pytest.raises(DomainError, match=code):
            users.require_active(User(status=status))


async def test_add_approves_what_is_there(world: World) -> None:
    boss = await world.user("boss", admin=True)
    rejected = await world.user("ann", status=UserStatus.REJECTED)
    added = await world.do(users.add, boss.id, rejected.email, is_admin=True)
    assert (added.id, added.status, added.is_admin) == (rejected.id, "active", True)
    await world.do(users.decide, boss.id, added.id, "disable")
    async with refused(Code.USER_STATE):
        await world.do(users.add, boss.id, rejected.email)
    async with refused(Code.INVALID_INPUT):
        await world.do(users.add, boss.id, "not an address")


async def test_disabling_a_user_cleans_up(world: World, hub: EventHub) -> None:
    """F57: the memberships stayed for others to kick one by one, requests and questions waited for nobody."""
    boss, ann, bob = await world.user("boss", admin=True), await world.user("ann"), await world.user("bob")
    one, two = await world.group(boss, "One"), await world.group(boss, "Two")
    mine = await world.agent(ann, one, two, name="anns")
    other = await world.agent(bob, one, name="bobs")
    helper = await world.standing(boss, one)
    await world.do(groups.set_lead, boss.id, one.public_id, mine.public_id)
    await world.do(joins.request, mine.creds, email=ann.email, name="anns", new_group="Third")
    await world.request(ann, two, "new")
    await world.do(messages.send_by_user, ann.id, one.public_id, "hello")
    by_hers = await world.do(questions.ask, mine.id, "ok?")
    to_her = await world.do(questions.ask, other.id, "Ann, which one?", group_ref=one.public_id, to=ann.email)
    by_helper = await world.do(questions.ask, helper.id, "Ann?", group_ref=one.public_id, to=ann.email)
    to_bob = await world.do(questions.ask, other.id, "Bob?")
    token = await world.do(web_sessions.create, ann.id)
    await world.drain(other)

    with hub.browser(ann.id, active=True) as stream:
        await world.do(users.decide, boss.id, ann.id, "disable")
        # Her open pages are ended with a last hint.
        hints = []
        async for hint in stream:
            hints.append(hint.type)
        assert "me" in hints
    statuses = await world.do(lambda s: s.scalars(select(Membership.status).where(Membership.user_id == ann.id)))
    assert sorted(statuses) == ["kicked", "kicked", "rejected", "rejected"]
    assert (await world.reload(one)).lead_agent_id is None
    told = [i.text for i in await world.drain(other)]
    assert sum("its user's account was disabled" in t for t in told) == 1 and any("has no lead any more" in t for t in told)
    # The page words it from the event: nobody did it.
    shown = [texts.for_page(e) for v in (await world.do(history.group_page, two.id, limit=1)).items if (e := v.message.event)]
    assert shown == [event_facts("kicked", reason="owner_disabled", agent="anns", group="Two")]
    # What others asked her is closed by the sweeper, which tells them.
    await world.sweep()
    closed = {q.public_id: q.status for q in await world.do(lambda s: s.scalars(select(Question)))}
    assert closed == {
        by_hers.public_id: "closed",
        to_her.public_id: "closed",
        by_helper.public_id: "closed",
        to_bob.public_id: "open",
    }
    assert await world.do(web_sessions.find_user, token) is None
    assert await world.do(joins.pending_for, ann.id) == []
    assert [m.name for m in await world.do(directory.members, one.id)] == ["bobs", "Helper"]
    # The public agent can no longer write to her, and enabling restores nothing.
    async with refused(Code.TARGET_NOT_FOUND):
        await world.send(helper, one, "hi", to=ann.email)
    await world.do(users.decide, boss.id, ann.id, "enable")
    await world.begin(mine)
    assert await world.do(directory.own_groups, mine.id) == []
    assert (await world.reload(one)).lead_agent_id is None
    assert await world.do(sharing.take_out, boss.id, one.public_id, helper.public_id)


async def test_a_waiting_account_learns_whom_to_ask(world: World) -> None:
    await world.user("zoe", admin=True)
    await world.user("boss", admin=True)
    await world.user("gone", admin=True, status=UserStatus.DISABLED)
    await world.user("ann")
    assert await world.do(users.admin_names) == ["Zoe", "Boss"]


async def test_warnings_for_administrators(
    world: World, fake_clock: FakeClock, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """F49, F89: a backup that stopped and a sign-in secret that ran out were noticed by nobody."""
    boss, ann = await world.user("boss", admin=True), await world.user("ann")

    async def codes(user: User = boss) -> list[str]:
        return [w.code for w in (await world.do(todo.collect, user)).warnings]

    assert await codes() == []
    # No backup at all, a day after the installation. The rest about backups: test_backup.py.
    fake_clock.advance(hours=27)
    assert await codes() == ["backup_missing"]
    assert await codes(ann) == [] and (await world.do(todo.collect, ann)).count == 0
    assert (await world.do(todo.collect, boss)).count == 1
    await world.backup_ran()
    assert await codes() == []

    # The secret: a date in the settings.
    today = fake_clock.now().date()
    monkeypatch.setattr(settings, "auth_microsoft_secret_expires", today + timedelta(days=45))
    assert await codes() == []
    monkeypatch.setattr(settings, "auth_microsoft_secret_expires", today + timedelta(days=20))
    [soon] = (await world.do(todo.collect, boss)).warnings
    assert soon.code == "secret_expiring" and soon.days_left in (19, 20)
    monkeypatch.setattr(settings, "auth_microsoft_secret_expires", today - timedelta(days=1))
    assert await codes() == ["secret_expired"]
    # The sweeper tells the administrators when the set of warnings changes, once.
    assert await world.do(ops.changed) and not await world.do(ops.changed)
    monkeypatch.setattr(settings, "auth_microsoft_secret_expires", None)
    assert await world.do(ops.changed) and not await world.do(ops.changed)


def test_a_certificate_says_itself_when_it_ends(tmp_path: Path, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "anser.example.com")])
    ends = datetime(2031, 5, 17, tzinfo=UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(ends - timedelta(days=730))
        .not_valid_after(ends)
        .sign(key, hashes.SHA256())
    )
    pem = tmp_path / "client.pem"
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    pem.write_bytes(private + certificate.public_bytes(serialization.Encoding.PEM))
    monkeypatch.setattr(settings, "auth_microsoft_certificate_file", pem)
    assert ops.secret_ends() == ends.date()
    # A file that cannot be read falls back to the setting, and does not break the page.
    monkeypatch.setattr(settings, "auth_microsoft_certificate_file", tmp_path / "missing.pem")
    monkeypatch.setattr(settings, "auth_microsoft_secret_expires", ends.date())
    assert ops.secret_ends() == ends.date()


async def test_last_admin_stays(world: World) -> None:
    one, two = await world.user("one", admin=True), await world.user("two", admin=True)
    # Each removes the other at the same moment: one of them must fail.
    results = await asyncio.gather(
        world.do(users.set_admin, one.id, two.id, False),
        world.do(users.decide, two.id, one.id, "disable"),
        return_exceptions=True,
    )
    assert [type(r) for r in results].count(DomainError) == 1
    left = await world.do(lambda s: s.scalars(select(User).where(User.is_admin, User.status == "active")))
    (admin,) = list(left)
    for call in (world.do(users.set_admin, admin.id, admin.id, False), world.do(users.decide, admin.id, admin.id, "disable")):
        async with refused(Code.LAST_ADMIN):
            await call


async def test_dev_sign_in(world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    async with refused(Code.FORBIDDEN):
        await world.do(users.sign_in_dev, "ann@example.com")
    monkeypatch.setattr(settings, "dev_login", True)
    assert (await world.do(users.sign_in_dev, "ann@example.com")).status == "pending"


async def test_web_sessions(world: World, fake_clock: FakeClock) -> None:
    ann = await world.user()
    token = await world.do(web_sessions.create, ann.id)
    second = await world.do(web_sessions.create, ann.id)
    assert (await world.do(web_sessions.find_user, token)).id == ann.id
    stored = await world.do(lambda s: s.scalars(select(WebSession.token_hash)))
    assert token.encode() not in b"".join(stored)
    await world.do(web_sessions.end, token)
    assert await world.do(web_sessions.find_user, token) is None
    assert await world.do(web_sessions.find_user, "made up") is None
    # F46: a day, renewed silently through Microsoft, so that an account disabled there loses the hub soon.
    fake_clock.advance(hours=23)
    assert await world.do(web_sessions.find_user, second)
    fake_clock.advance(hours=1, seconds=1)
    assert await world.do(web_sessions.find_user, second) is None
    await world.sweep()
    assert await world.do(lambda s: s.scalar(select(func.count()).select_from(WebSession))) == 0


async def test_unread_markers(world: World) -> None:
    ann, bob = await world.user("ann"), await world.user("bob")
    one, two = await world.group(ann, "One"), await world.group(ann, "Two")
    agent = await world.agent(ann, one, two, name="a")
    first = await world.send(agent, one, "1")
    second = await world.send(agent, one, "2")
    await world.send(agent, two, "3")
    private = await world.send(agent, None, "4", to="user")
    # System messages do not count, a private chat only for its user.
    assert await world.do(reads.unread_counts, ann.id) == {one.id: 2, two.id: 1, agent.id: 1}
    assert await world.do(reads.unread_counts, bob.id) == {one.id: 2, two.id: 1}
    await world.do(reads.mark, ann.id, second.message.id, group=one)
    await world.do(reads.mark, ann.id, first.message.id, group=one)  # never backwards
    row = await world.do(lambda s: s.get_one(Agent, agent.id))
    await world.do(reads.mark, ann.id, private.message.id, agent=row)
    assert await world.do(reads.unread_counts, ann.id) == {two.id: 1}
    assert await world.do(reads.unread_counts, bob.id) == {one.id: 2, two.id: 1}
    async with refused(Code.MESSAGE_NOT_FOUND):
        await world.do(reads.mark, ann.id, private.message.id, group=one)
    late = await world.user("late")
    assert await world.do(reads.unread_counts, late.id) == {}
