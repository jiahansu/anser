"""Approved e-mail domains (section 9): what an administrator may list, whom the rule lets in, and whom it does not."""

import asyncio
import hashlib
import json
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import func, select, text

from app.errors import Code, DomainError
from app.events import EventHub
from app.models import ApprovedDomain, OpLog, User, UserIdentity, UserStatus
from app.services import checks, domains, todo, users
from app.services.users import MicrosoftClaims
from app.settings import Settings
from tests.core.test_events import drain, types
from tests.support import World, refused

TENANT = "11111111-2222-3333-4444-555555555555"
# The same letters to the eye: the second one is Cyrillic.
LOOK_ALIKE = "ex\u0430mple.com"
# The web UI's mock answers its browser tests; its own unit test holds it to this file as well.
WEB_SAMPLES = Path(__file__).parents[3] / "frontend/tests/unit/domain_samples.json"


@pytest.fixture
def tenant(settings: Settings, monkeypatch: pytest.MonkeyPatch) -> str:
    monkeypatch.setattr(settings, "auth_microsoft_tenant_id", TENANT)
    return TENANT


def claims(
    email: str | None, upn: str | None = None, *, oid: str | None = None, tid: str = TENANT, guest: bool = False
) -> MicrosoftClaims:
    """A Microsoft account of its own for every pair of addresses."""
    oid = oid or hashlib.sha256(ascii((email, upn)).encode()).hexdigest()[:32]
    return MicrosoftClaims(tid=tid, oid=oid, email=email, upn=upn, name="Some One", guest=guest)


async def person(world: World, email: str, status: UserStatus = UserStatus.PENDING) -> User:
    async with world.db.transaction() as session:
        user = User(email=email, display_name=email.partition("@")[0], status=status)
        session.add(user)
    return user


async def boss_with(world: World, *listed: str) -> User:
    """An administrator, and the domains this one approved."""
    boss = await world.user("boss", admin=True)
    for domain in listed:
        await world.do(domains.add, boss.id, domain)
    return boss


async def log(world: World) -> list[tuple[str, str, dict[str, Any]]]:
    """Action, who acted, detail; the sign-ins left out."""
    rows = await world.do(lambda s: s.scalars(select(OpLog).where(OpLog.action != "signed_in").order_by(OpLog.id)))
    return [(row.action, row.actor_type, row.detail) for row in rows]


async def count(world: World, model: type) -> int:
    return await world.do(lambda s: s.scalar(select(func.count()).select_from(model))) or 0


# --- what can be listed ---

LONGEST = ".".join(["a" * 63, "b" * 63, "c" * 63, "d" * 61])


@pytest.mark.parametrize(
    ("typed", "stored"),
    [
        ("example.com", "example.com"),
        ("tw.example.com", "tw.example.com"),
        ("  Example.COM\n", "example.com"),
        ("\u3000example.com\u3000", "example.com"),
        ("my-company.example", "my-company.example"),
        ("192.168.1.example", "192.168.1.example"),
        (LONGEST, LONGEST),
        # Internationalised names are kept as punycode, however they were typed.
        ("\u4f8b\u5b50.tw", "xn--fsqu00a.tw"),
        ("xn--fsqu00a.tw", "xn--fsqu00a.tw"),
        ("XN--FSQU00A.TW", "xn--fsqu00a.tw"),
        ("\u516c\u53f8.\u53f0\u7063", "xn--55qx5d.xn--kpry57d"),
        ("\u4f8b\u5b50\u3002tw", "xn--fsqu00a.tw"),
        ("\uff45\uff58\uff41\uff4d\uff50\uff4c\uff45\uff0e\uff43\uff4f\uff4d", "example.com"),
        # Not "strasse.example", which is somebody else's name.
        ("stra\u00dfe.example", "xn--strae-oqa.example"),
        # A look-alike is stored and shown as what it is.
        (LOOK_ALIKE, "xn--exmple-4nf.com"),
    ],
    ids=ascii,
)
def test_a_domain_as_it_is_stored(typed: str, stored: str) -> None:
    assert checks.domain(typed) == stored
    assert len(LONGEST) == checks.MAX_DOMAIN


@pytest.mark.parametrize(
    "typed",
    [
        "",
        " ",
        "example",
        "localhost",
        # An address, a URL, a wildcard, a leading @ or dot.
        "ann@example.com",
        "@example.com",
        ".example.com",
        "*.example.com",
        "*",
        "%.example.com",
        "exam%ple.com",
        "https://example.com",
        "//example.com",
        "example.com/",
        "example.com/path",
        "example.com:443",
        "example.com?x",
        "example.com#x",
        "user:secret@example.com",
        # More than one name, or less than a whole one.
        "example.com.",
        "example..com",
        "exam ple.com",
        "example.com evil.example",
        "example.com\tevil.example",
        "example.com\nevil.example",
        "example.com,evil.example",
        "example.com;evil.example",
        "example.com|evil.example",
        "exam\u3000ple.com",
        "example.com\u3002",
        # Not host names.
        "-example.com",
        "example-.com",
        "exa_mple.com",
        "example.c_m",
        "1.2.3.4",
        "10.20.30.40",
        "\uff11.\uff12.\uff13.\uff14",
        "[::1]",
        "a" * 64 + ".com",
        "x." + LONGEST,
        "a" * 5000 + ".com",
        "\u4e2d" * 5000 + ".tw",
        ("\u4e2d" * 60 + ".") * 8 + "tw",
        # The same in other clothes, and what cannot be seen.
        "\uff20example.com",
        "ann\uff20example.com",
        "\uff0a.example.com",
        "example.com\uff0f",
        "\u202eexample.com",
        "example.com\u200e",
        "ex\u200dample.com",
        "exa\x00mple.com",
        "example.com\x00",
        "example.com\x7f",
        "\ud800example.com",
        "xn--.com",
    ],
    ids=ascii,
)
def test_what_is_not_a_domain(typed: str) -> None:
    with pytest.raises(DomainError) as refusal:
        checks.domain(typed)
    assert (refusal.value.code, refusal.value.data) == (Code.INVALID_INPUT, {"field": "domain"})


def test_the_mock_of_the_web_ui_is_held_to_the_same_answers() -> None:
    samples = json.loads(WEB_SAMPLES.read_text())
    assert [checks.domain(typed) for typed, _ in samples["stored"]] == [stored for _, stored in samples["stored"]]
    for typed in samples["refused"]:
        with pytest.raises(DomainError):
            checks.domain(typed)
    assert [users.rule_domain(email) for email, _ in samples["rule"]] == [domain for _, domain in samples["rule"]]
    assert min(len(samples[part]) for part in ("stored", "refused", "rule")) > 5


async def test_a_refused_entry_stores_nothing(world: World) -> None:
    boss = await boss_with(world)
    for typed in ("ann@example.com", "*.example.com", "https://example.com", ".example.com", "example"):
        async with refused(Code.INVALID_INPUT) as refusal:
            await world.do(domains.add, boss.id, typed)
        assert refusal.error.data == {"field": "domain"}
    assert await count(world, ApprovedDomain) == 0 and await log(world) == []


# --- the rule at a first sign-in ---


async def test_a_listed_domain_lets_a_new_account_in_at_once(world: World, tenant: str) -> None:
    boss = await boss_with(world, "example.org")
    ann = await world.do(users.sign_in_microsoft, claims("Ann@Example.ORG"))
    assert (ann.email, ann.status, ann.is_admin) == ("ann@example.org", "active", False)
    users.require_active(ann)
    # Nobody decided: the rule did.
    assert ann.decided_at and ann.decided_by_id is None and ann.last_login_at
    assert await log(world) == [
        ("domain_added", "user", {"domain": "example.org"}),
        ("user_approved", "system", {"email": "ann@example.org", "domain": "example.org"}),
    ]
    approval = await world.do(lambda s: s.scalar(select(OpLog).where(OpLog.action == "user_approved")))
    assert (approval.user_id, approval.actor_user_id) == (ann.id, None)
    assert (await world.do(todo.collect, boss)).users == []

    # Anybody else of the tenant still waits.
    bob = await world.do(users.sign_in_microsoft, claims("bob@example.net"))
    assert bob.status == "pending" and (await log(world))[-1] == ("user_requested", "system", {"email": "bob@example.net"})
    assert [u.id for u in (await world.do(todo.collect, boss)).users] == [bob.id]


async def test_the_development_sign_in_follows_it(world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "dev_login", True)
    await boss_with(world, "example.org")
    assert (await world.do(users.sign_in_dev, " Ann@EXAMPLE.org ")).status == "active"
    assert (await world.do(users.sign_in_dev, "ann@tw.example.org")).status == "pending"
    assert (await log(world))[1:] == [
        ("user_approved", "system", {"email": "ann@example.org", "domain": "example.org"}),
        ("user_requested", "system", {"email": "ann@tw.example.org"}),
    ]


@pytest.mark.parametrize(
    ("listed", "address", "let_in"),
    [
        ("example.com", "ann@example.com", True),
        # Upper case, on either side.
        ("example.com", "Ann@EXAMPLE.Com", True),
        ("EXAMPLE.Com", "ann@example.com", True),
        # A subdomain is its own entry, and so is the domain above.
        ("example.com", "ann@tw.example.com", False),
        ("tw.example.com", "ann@example.com", False),
        ("tw.example.com", "ann@tw.example.com", True),
        ("tw.example.com", "ann@x.tw.example.com", False),
        # One name is the end, or the beginning, of another.
        ("ample.com", "ann@example.com", False),
        ("example.com", "ann@ample.com", False),
        ("example.com", "ann@notexample.com", False),
        ("example.com", "ann@example.com.evil.example", False),
        ("example.com", "ann@example.co", False),
        ("example.co", "ann@example.com", False),
        ("example.com", "ann@example.comm", False),
        ("example.com", "example.com@evil.example", False),
        ("example.com", "ann.example.com@evil.example", False),
        # An internationalised name and its punycode are one domain.
        ("\u4f8b\u5b50.tw", "ann@xn--fsqu00a.tw", True),
        ("xn--fsqu00a.tw", "ann@XN--FSQU00A.tw", True),
        ("\u4f8b\u5b50.tw", "ann@xn--fsqu00b.tw", False),
        # Letters that only look the same are another domain, whichever side they stand on.
        (LOOK_ALIKE, "ann@example.com", False),
        ("example.com", "ann@xn--exmple-4nf.com", False),
        (LOOK_ALIKE, "ann@xn--exmple-4nf.com", True),
    ],
    ids=ascii,
)
async def test_the_whole_domain_must_match(world: World, tenant: str, listed: str, address: str, let_in: bool) -> None:
    await boss_with(world, listed)
    user = await world.do(users.sign_in_microsoft, claims(address))
    assert user.email == address.lower() and (user.status == "active") is let_in, (user.email, user.status)


@pytest.mark.parametrize(
    "address",
    [
        # Two @, read from either end.
        "ann@evil.example@example.com",
        "ann@example.com@evil.example",
        # A quoted local part may hold an @: the address then belongs to what follows the last one.
        '"ann@evil.example"@example.com',
        '"ann@example.com"@evil.example',
        "ann@example.com.",
        "ann@.example.com",
        "ann @example.com",
        "ann@example.com evil.example",
        "ann@example.com\nbob@evil.example",
        "ann@example.com,bob@evil.example",
        "ann@evil.example\x00@example.com",
        "Ann <ann@example.com>",
        "ann@example.com/x",
        "@example.com",
        "example.com",
        # Not ASCII: such an address is never an account's, so no listed domain is asked about it.
        f"ann@{LOOK_ALIKE}",
        "ann@\u4f8b\u5b50.tw",
        "ann@example\uff0ecom",
        "ann@example.com\u200b",
        "a" * 65 + "@example.com",
        "ann@" + "x" * 250 + ".example.com",
    ],
    ids=ascii,
)
async def test_an_odd_address_is_never_the_one_that_counts(world: World, tenant: str, address: str) -> None:
    await boss_with(world, "example.com", "\u4f8b\u5b50.tw", LOOK_ALIKE)
    # Alone it makes no account at all.
    async with refused(Code.INVALID_INPUT):
        await world.do(users.sign_in_microsoft, claims(address, None))
    async with refused(Code.INVALID_INPUT):
        await world.do(users.sign_in_microsoft, claims(None, address))
    assert await count(world, User) == 1
    # Beside a usable one, that one is the account's address, and its domain is what counts.
    for number, (email, upn) in enumerate([(address, "mallory@evil.example"), ("mallory2@evil.example", address)]):
        user = await world.do(users.sign_in_microsoft, claims(email, upn, oid=f"oid-{number}"))
        assert (user.email, user.status) == (("mallory@evil.example", "mallory2@evil.example")[number], "pending")


async def test_the_address_of_the_account_decides_not_the_other_claim(world: World, tenant: str) -> None:
    """The e-mail claim, else the sign-in name: the rule looks at the one the row gets, which is the one administrators see."""
    await boss_with(world, "example.org")
    cases = [
        # (e-mail claim, sign-in name) -> (address of the account, let in)
        (("ann@example.org", "ann@evil.example"), ("ann@example.org", True)),
        (("bob@evil.example", "bob@example.org"), ("bob@evil.example", False)),
        ((None, "cat@example.org"), ("cat@example.org", True)),
        ((None, "dan@evil.example"), ("dan@evil.example", False)),
        # A claim that is no address does not count; the other one is the account's.
        (("not an address", "eve@example.org"), ("eve@example.org", True)),
        (("fay@example.org", "not an address"), ("fay@example.org", True)),
        (("gil@example.org@evil.example", "gil@evil.example"), ("gil@evil.example", False)),
    ]
    for (email, upn), (address, let_in) in cases:
        user = await world.do(users.sign_in_microsoft, claims(email, upn))
        assert (user.email, user.status == "active") == (address, let_in), (email, upn)
        approved = [detail for action, _, detail in await log(world) if action == "user_approved" and detail["email"] == address]
        assert approved == ([{"email": address, "domain": "example.org"}] if let_in else [])


@pytest.mark.parametrize(
    "guest_name",
    [
        "mallory_evil.example#EXT#@contoso.onmicrosoft.com",
        "Mallory_Evil.Example#ext#@Contoso.OnMicrosoft.com",
        "mallory_evil.example_EXT_@contoso.onmicrosoft.com",
    ],
)
async def test_a_guest_does_not_come_in_by_the_name_of_the_tenant(world: World, tenant: str, guest_name: str) -> None:
    """Entra calls a guest `<address>#EXT#@<tenant>.onmicrosoft.com`. Members of that domain are meant, not everybody invited."""
    boss = await boss_with(world, "contoso.onmicrosoft.com")
    member = await world.do(users.sign_in_microsoft, claims(None, "ann@contoso.onmicrosoft.com"))
    assert member.status == "active"
    # No e-mail claim: the directory name is all the token has, and becomes the account's address.
    guest = await world.do(users.sign_in_microsoft, claims(None, guest_name))
    assert (guest.email, guest.status) == (guest_name.lower(), "pending")
    # With one, the guest is known by the address it was invited with, as anybody else.
    other = await world.do(users.sign_in_microsoft, claims("nadia@evil.example", guest_name.replace("allory", "adia")))
    assert (other.email, other.status) == ("nadia@evil.example", "pending")
    # Listing the domain again later does not let the waiting guest in either.
    listed = await world.do(domains.listing, boss.id)
    await world.do(domains.remove, boss.id, listed[0].id)
    assert (await world.do(domains.add, boss.id, "contoso.onmicrosoft.com")).approved == 0
    assert (await world.reload(guest)).status == "pending"
    # An administrator still can.
    assert (await world.do(users.decide, boss.id, guest.id, "approve")).status == "active"


async def test_a_guest_of_the_tenant_waits_whatever_its_address(world: World, tenant: str) -> None:
    """The tenant let a guest in, somebody typed its address at the invitation: the list trusts the directory for its own."""
    boss = await boss_with(world, "example.org")
    guest = await world.do(users.sign_in_microsoft, claims("gus@example.org", guest=True))
    member = await world.do(users.sign_in_microsoft, claims("mia@example.org"))
    assert (guest.status, member.status) == ("pending", "active")
    assert (await log(world))[1:] == [
        ("user_requested", "system", {"email": "gus@example.org"}),
        ("user_approved", "system", {"email": "mia@example.org", "domain": "example.org"}),
    ]
    assert [u.id for u in (await world.do(todo.collect, boss)).users] == [guest.id]

    # A domain that is listed later lets in the member who waits for it, not the guest beside it.
    early = await world.do(users.sign_in_microsoft, claims("eve@example.net"))
    other = await world.do(users.sign_in_microsoft, claims("oto@example.net", guest=True))
    added = await world.do(domains.add, boss.id, "example.net")
    assert added.approved == 1
    assert [(await world.reload(u)).status for u in (early, other, guest)] == ["active", "pending", "pending"]

    # What the directory said at the last sign-in counts: no longer a guest, so the next listing lets it in.
    await world.do(domains.remove, boss.id, added.row.id)
    again = await world.do(users.sign_in_microsoft, claims("oto@example.net"))
    assert (again.id, again.status) == (other.id, "pending")
    assert (await world.do(domains.add, boss.id, "example.net")).approved == 1
    assert (await world.reload(other)).status == "active" and (await world.reload(guest)).status == "pending"
    # An administrator's click is still open to the guest.
    assert (await world.do(users.decide, boss.id, guest.id, "approve")).status == "active"


async def test_administrators_see_at_once_whom_the_rule_let_in(world: World, hub: EventHub, tenant: str) -> None:
    """Nothing waits for them, but an account list that is open would lack the newcomer."""
    boss = await boss_with(world, "example.org")
    member = await world.user("member")
    with hub.browser(boss.id, active=True) as for_boss, hub.browser(member.id, active=True) as for_member:
        ann = await world.do(users.sign_in_microsoft, claims("ann@example.org"))
        assert ann.status == "active" and types(await drain(for_boss)) == {"todo", "person"}
        # Somebody more to write to, and nothing else.
        assert types(await drain(for_member)) == {"person"}


async def test_what_is_dropped_from_a_claim_is_dropped_before_the_rule(world: World, tenant: str) -> None:
    """A NUL cannot be stored and is taken out of every text. The rule sees the address as the row has it, never a part."""
    await boss_with(world, "example.org")
    longer = await world.do(users.sign_in_microsoft, claims("ann@example.org\x00.evil.example"))
    assert (longer.email, longer.status) == ("ann@example.org.evil.example", "pending")
    same = await world.do(users.sign_in_microsoft, claims("bob@example.org\x00"))
    assert (same.email, same.status) == ("bob@example.org", "active")


async def test_a_token_of_another_tenant_makes_no_account(world: World, tenant: str) -> None:
    await boss_with(world, "example.org")
    for stranger in (claims("ann@example.org", tid="99999999-8888-7777-6666-555555555555"), claims("ann@example.org", tid="")):
        async with refused(Code.WRONG_TENANT):
            await world.do(users.sign_in_microsoft, stranger)
    assert await count(world, User) == 1 and await count(world, UserIdentity) == 0


async def test_accounts_that_exist_stay_as_they_are(world: World, tenant: str) -> None:
    """The rule speaks at a first sign-in only: what an administrator decided, or prepared, is not touched."""
    boss = await boss_with(world, "example.org")
    rejected = await person(world, "rex@example.org", UserStatus.REJECTED)
    disabled = await person(world, "dee@example.org", UserStatus.DISABLED)
    for row in (rejected, disabled):
        again = await world.do(users.sign_in_microsoft, claims(row.email))
        assert (again.id, again.status) == (row.id, row.status)
    # A prepared row of another domain is found by the sign-in name; no second account is made for the listed e-mail claim.
    prepared = await world.do(users.add, boss.id, "pia@example.net")
    signed_in = await world.do(users.sign_in_microsoft, claims("pia@example.org", "pia@example.net"))
    assert (signed_in.id, signed_in.email, signed_in.status) == (prepared.id, "pia@example.net", "active")
    # An address that belongs to another Microsoft account is still a conflict, listed or not.
    await world.do(users.sign_in_microsoft, claims("ann@example.org", oid="first"))
    async with refused(Code.IDENTITY_CONFLICT):
        await world.do(users.sign_in_microsoft, claims("ann@example.org", oid="second"))
    assert [action for action, _, _ in await log(world)].count("user_approved") == 1
    assert await count(world, User) == 5 and await count(world, UserIdentity) == 4


# --- adding ---


async def test_adding_lets_in_who_waits_for_that_domain(world: World, hub: EventHub) -> None:
    boss, chief = await world.user("boss", admin=True), await world.user("chief", admin=True)
    member = await world.user("member")
    ann, bob = await person(world, "ann@example.org"), await person(world, "bob@example.org")
    others = [
        await person(world, "sub@tw.example.org"),
        await person(world, "near@ample.org"),
        await person(world, "far@notexample.org"),
        await person(world, "guest_example.org#ext#@example.org"),
        await person(world, "rex@example.org", UserStatus.REJECTED),
        await person(world, "dee@example.org", UserStatus.DISABLED),
        await person(world, "act@example.org", UserStatus.ACTIVE),
    ]
    with (
        hub.browser(ann.id, active=False) as for_ann,
        hub.browser(others[0].id, active=False) as for_sub,
        hub.browser(boss.id, active=True) as for_boss,
        hub.browser(chief.id, active=True) as for_chief,
        hub.browser(member.id, active=True) as for_member,
    ):
        added = await world.do(domains.add, boss.id, " Example.ORG ")
        # Her page moves on by itself: the hint, and the stream ends so that the next one has the new rights.
        assert types(await drain(for_ann)) == {"me"} and for_ann._closed
        assert types(await drain(for_boss)) == {"todo", "person"} == types(await drain(for_chief))
        # Somebody more to write to, and nothing else.
        assert types(await drain(for_member)) == {"person"}
        assert await drain(for_sub) == [] and not for_sub._closed
    assert (added.row.domain, added.row.added_by_id, added.approved) == ("example.org", boss.id, 2)
    for user in (ann, bob):
        now = await world.reload(user)
        assert (now.status, now.decided_by_id) == ("active", None) and now.decided_at
    assert [(await world.reload(u)).status for u in others] == ["pending"] * 4 + ["rejected", "disabled", "active"]
    assert await log(world) == [
        ("domain_added", "user", {"domain": "example.org"}),
        ("user_approved", "system", {"email": "ann@example.org", "domain": "example.org"}),
        ("user_approved", "system", {"email": "bob@example.org", "domain": "example.org"}),
    ]
    rows = (await world.do(lambda s: s.scalars(select(OpLog).order_by(OpLog.id)))).all()
    assert [(r.actor_user_id, r.user_id) for r in rows] == [(boss.id, None), (None, ann.id), (None, bob.id)]
    assert {u.email for u in (await world.do(todo.collect, boss)).users} == {o.email for o in others[:4]}

    # Nobody waits for the next one: the administrators' to-do did not change, so nobody is told.
    with hub.browser(boss.id, active=True) as for_boss:
        assert (await world.do(domains.add, boss.id, "example.net")).approved == 0
        assert await drain(for_boss) == []


async def test_a_domain_is_listed_once(world: World) -> None:
    boss = await boss_with(world, "example.org", "\u4f8b\u5b50.tw")
    for again in ("example.org", " EXAMPLE.org", "\u4f8b\u5b50.tw", "xn--fsqu00a.tw", "XN--FSQU00A.TW", "\u4f8b\u5b50\u3002tw"):
        async with refused(Code.DOMAIN_EXISTS):
            await world.do(domains.add, boss.id, again)
    assert [row.domain for row in await world.do(domains.listing, boss.id)] == ["example.org", "xn--fsqu00a.tw"]
    # Two administrators at the same moment: one entry.
    chief = await world.user("chief", admin=True)
    results = await asyncio.gather(
        *(world.do(domains.add, admin.id, "example.net") for admin in (boss, chief) * 3), return_exceptions=True
    )
    assert sorted(type(r).__name__ for r in results) == ["Added"] + ["DomainError"] * 5
    assert all(r.code == Code.DOMAIN_EXISTS for r in results if isinstance(r, DomainError))


async def test_the_list_is_sorted_by_domain(world: World) -> None:
    boss = await boss_with(world, "zeta.example", "Alpha.example", "tw.alpha.example", "alpha-2.example", "9.example")
    listed = await world.do(domains.listing, boss.id)
    assert [row.domain for row in listed] == sorted(row.domain for row in listed)
    assert [row.domain for row in listed] == ["9.example", "alpha-2.example", "alpha.example", "tw.alpha.example", "zeta.example"]
    assert all(row.added_by_id == boss.id and row.created_at for row in listed)


async def test_at_most_fifty_domains(world: World) -> None:
    assert domains.MAX_DOMAINS == 50
    boss = await boss_with(world, *(f"d{number}.example" for number in range(50)))
    async with refused(Code.TOO_MANY_DOMAINS) as refusal:
        await world.do(domains.add, boss.id, "one-more.example")
    assert refusal.error.data == {"limit": 50}
    # What is there already is said first, and a refused entry is no entry.
    async with refused(Code.DOMAIN_EXISTS):
        await world.do(domains.add, boss.id, "d7.example")
    async with refused(Code.INVALID_INPUT):
        await world.do(domains.add, boss.id, "*.example")
    assert await count(world, ApprovedDomain) == 50
    # Room is made by removing one.
    listed = await world.do(domains.listing, boss.id)
    await world.do(domains.remove, boss.id, listed[0].id)
    assert (await world.do(domains.add, boss.id, "one-more.example")).row.domain == "one-more.example"
    async with refused(Code.TOO_MANY_DOMAINS):
        await world.do(domains.add, boss.id, "and-another.example")


async def test_only_administrators_keep_the_list(world: World) -> None:
    boss = await boss_with(world, "example.org")
    [row] = await world.do(domains.listing, boss.id)
    waiting = await person(world, "ann@example.net")
    former = await world.user("former", admin=True)
    await world.do(users.decide, boss.id, former.id, "disable")
    for somebody in (await world.user("member"), await world.user("pat", status=UserStatus.PENDING), former):
        # Not even what is wrong with the entry is told.
        for typed in ("example.net", "example.org", "not a domain"):
            async with refused(Code.FORBIDDEN):
                await world.do(domains.add, somebody.id, typed)
        async with refused(Code.FORBIDDEN):
            await world.do(domains.remove, somebody.id, row.id)
        async with refused(Code.FORBIDDEN):
            await world.do(domains.listing, somebody.id)
    assert [r.domain for r in await world.do(domains.listing, boss.id)] == ["example.org"]
    assert (await world.reload(waiting)).status == "pending" and len(await log(world)) == 2


# --- removing ---


async def test_removing_changes_no_account(world: World, tenant: str) -> None:
    boss = await boss_with(world)
    waited = await person(world, "wes@example.org")
    added = await world.do(domains.add, boss.id, "example.org")
    came = await world.do(users.sign_in_microsoft, claims("ann@example.org"))
    prepared = await world.do(users.add, boss.id, "pia@example.org")
    rejected = await person(world, "rex@example.org", UserStatus.REJECTED)
    before = {u.id: (u.status, u.decided_at, u.decided_by_id) for u in await world.do(users.all_users, boss.id)}
    assert [before[u.id][0] for u in (waited, came, prepared, rejected)] == ["active", "active", "active", "rejected"]

    await world.do(domains.remove, boss.id, added.row.id)
    assert await world.do(domains.listing, boss.id) == []
    after = {u.id: (u.status, u.decided_at, u.decided_by_id) for u in await world.do(users.all_users, boss.id)}
    assert after == before
    # Whoever came in by the rule signs in as before.
    assert (await world.do(users.sign_in_microsoft, claims("ann@example.org"))).status == "active"
    # A first sign-in of that domain waits again.
    late = await world.do(users.sign_in_microsoft, claims("late@example.org"))
    assert late.status == "pending"
    assert [(action, actor, detail) for action, actor, detail in await log(world) if action.startswith("domain_")] == [
        ("domain_added", "user", {"domain": "example.org"}),
        ("domain_removed", "user", {"domain": "example.org"}),
    ]
    assert (await log(world))[-1] == ("user_requested", "system", {"email": "late@example.org"})

    # Gone is gone; listing it again lets the one who waits in.
    for unknown in (added.row.id, UUID("01900000-0000-7000-8000-000000000000")):
        async with refused(Code.DOMAIN_NOT_FOUND):
            await world.do(domains.remove, boss.id, unknown)
    again = await world.do(domains.add, boss.id, "example.org")
    assert again.approved == 1 and again.row.id != added.row.id and (await world.reload(late)).status == "active"
    assert (await world.reload(rejected)).status == "rejected"


# --- a sign-in and a change of the list at the same moment ---


async def held_up(world: World, task: asyncio.Task[Any]) -> bool:
    """True as soon as the task waits for the lock of the accounts; False if it got through instead."""
    waits = text(
        "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted "
        "AND database = (SELECT oid FROM pg_database WHERE datname = current_database())"
    )
    for _ in range(500):
        if task.done():
            return False
        async with world.db.engine.connect() as connection:
            if await connection.scalar(waits):
                return True
        await asyncio.sleep(0.01)
    raise AssertionError("neither through nor waiting")


async def test_a_sign_in_under_way_is_seen_by_the_domain_that_is_added(world: World, tenant: str) -> None:
    boss = await boss_with(world)
    async with world.db.transaction() as signing_in:
        ann = await users.sign_in_microsoft(signing_in, claims("ann@example.org"))
        assert ann.status == "pending"
        adding = asyncio.create_task(world.do(domains.add, boss.id, "example.org"))
        # Without the lock it would look for waiting accounts now, and miss this one for good.
        assert await held_up(world, adding)
    assert (await adding).approved == 1
    assert (await world.reload(ann)).status == "active"


async def test_a_domain_being_added_is_seen_by_the_sign_in(world: World, tenant: str) -> None:
    boss = await boss_with(world)
    async with world.db.transaction() as adding:
        assert (await domains.add(adding, boss.id, "example.org")).approved == 0
        signing_in = asyncio.create_task(world.do(users.sign_in_microsoft, claims("ann@example.org")))
        assert await held_up(world, signing_in)
    assert (await signing_in).status == "active"


async def test_a_sign_in_under_way_is_finished_before_the_domain_goes(world: World, tenant: str) -> None:
    boss = await boss_with(world, "example.org")
    [row] = await world.do(domains.listing, boss.id)
    async with world.db.transaction() as signing_in:
        ann = await users.sign_in_microsoft(signing_in, claims("ann@example.org"))
        assert ann.status == "active"
        removing = asyncio.create_task(world.do(domains.remove, boss.id, row.id))
        assert await held_up(world, removing)
    await removing
    # The log tells it in the order it happened: no approval by a domain that was gone.
    assert [action for action, _, _ in await log(world)] == ["domain_added", "user_approved", "domain_removed"]
    assert (await world.reload(ann)).status == "active"


async def test_a_domain_being_removed_no_longer_lets_in(world: World, tenant: str) -> None:
    boss = await boss_with(world, "example.org")
    [row] = await world.do(domains.listing, boss.id)
    async with world.db.transaction() as removing:
        await domains.remove(removing, boss.id, row.id)
        signing_in = asyncio.create_task(world.do(users.sign_in_microsoft, claims("ann@example.org")))
        assert await held_up(world, signing_in)
    assert (await signing_in).status == "pending"
    assert [action for action, _, _ in await log(world)] == ["domain_added", "domain_removed", "user_requested"]


async def test_many_at_once_end_as_the_rule_says(world: World, tenant: str) -> None:
    """Whatever the order: with the domain listed at the end, nobody of it is left waiting."""
    boss = await boss_with(world)
    people = [claims(f"user{number}@example.org") for number in range(12)]
    strangers = [claims(f"user{number}@example.net") for number in range(4)]
    results = await asyncio.gather(
        *(world.do(users.sign_in_microsoft, who) for who in people[:6] + strangers),
        world.do(domains.add, boss.id, "example.org"),
        *(world.do(users.sign_in_microsoft, who) for who in people[6:]),
    )
    added = next(r for r in results if isinstance(r, domains.Added))
    statuses = {u.email: u.status for u in await world.do(users.all_users, boss.id)}
    assert [statuses[who.email or ""] for who in people] == ["active"] * 12
    assert [statuses[who.email or ""] for who in strangers] == ["pending"] * 4
    approvals = [detail["email"] for action, _, detail in await log(world) if action == "user_approved"]
    assert sorted(approvals) == sorted(who.email or "" for who in people)
    # Those who signed in before the domain was there were let in by adding it; nobody was counted twice.
    requested = [detail["email"] for action, _, detail in await log(world) if action == "user_requested"]
    assert added.approved == len([email for email in requested if email.endswith("@example.org")])
