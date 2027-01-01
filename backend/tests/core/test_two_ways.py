"""One person, one account: when a Google and a Microsoft account lead to the same one, and when not. That is the place where
somebody could walk into an account of another person (services/users.py, `_may_join`)."""

import asyncio
from typing import Any

import pytest
from pydantic import SecretStr
from sqlalchemy import select

from app.errors import Code
from app.models import GOOGLE, GroupPerson, OpLog, User, UserIdentity, UserStatus, WebSession
from app.services import domains, group_people, people, users, web_sessions
from app.services.users import GoogleClaims, MicrosoftClaims
from app.settings import Settings
from tests.support import World, refused

TENANT = "11111111-2222-3333-4444-555555555555"
ANN = "ann@example.com"


@pytest.fixture(autouse=True)
def both(settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "auth_microsoft_tenant_id", TENANT)
    monkeypatch.setattr(settings, "auth_google_client_id", "1-a.apps.googleusercontent.com")
    monkeypatch.setattr(settings, "auth_google_client_secret", SecretStr("not-a-secret"))


def google(email: str | None = ANN, hd: str | None = "example.com", *, sub: str = "1", verified: bool = True) -> GoogleClaims:
    return GoogleClaims(sub=sub, email=email, verified=verified, workspace=hd, name="Ann of Google")


def microsoft(email: str | None = ANN, upn: str | None = ANN, *, oid: str = "o", guest: bool = False) -> MicrosoftClaims:
    return MicrosoftClaims(tid=TENANT, oid=oid, email=email, upn=upn, name="Ann of Microsoft", guest=guest)


# Who comes, and whether the provider vouches for ann@example.com.
SURE = {"google": google(), "microsoft": microsoft()}
UNSURE = {"google": google(hd=None), "microsoft": microsoft(guest=True)}
WAYS = [("google", "microsoft"), ("microsoft", "google")]


async def come(world: World, claims: GoogleClaims | MicrosoftClaims) -> User:
    if isinstance(claims, GoogleClaims):
        return await world.do(users.sign_in_google, claims)
    return await world.do(users.sign_in_microsoft, claims)


async def ways(world: World, user: User) -> tuple[str, ...]:
    return (await world.do(users.ways_of, [user.id]))[user.id].names


async def logged(world: World) -> list[tuple[str, Any]]:
    """Action and way; the sign-ins left out."""
    rows = await world.do(lambda s: s.scalars(select(OpLog).where(OpLog.action != "signed_in").order_by(OpLog.id)))
    return [(row.action, row.detail.get("method")) for row in rows]


async def let_in(world: World, user: User, *decisions: str) -> User:
    boss = await world.user("boss", admin=True)
    for decision in decisions:
        await world.do(users.decide, boss.id, user.id, decision)
    return boss


# --- both sides vouch ---


@pytest.mark.parametrize(("first", "second"), WAYS)
async def test_one_person_one_account(world: World, first: str, second: str) -> None:
    ann = await come(world, SURE[first])
    await let_in(world, ann, "approve")
    same = await come(world, SURE[second])
    assert (same.id, same.status, same.display_name) == (ann.id, "active", ann.display_name)
    assert await ways(world, ann) == ("microsoft", "google")
    assert (await logged(world))[-1] == ("identity_added", second)
    # No address in it.
    row = (await world.do(lambda s: s.scalars(select(OpLog).where(OpLog.action == "identity_added")))).one()
    assert "@" not in str(row.detail)
    # Afterwards each by itself, whatever the address says.
    assert (await come(world, google("new@example.com"))).id == (await come(world, microsoft("x@example.com", "x"))).id == ann.id


@pytest.mark.parametrize(("first", "second"), WAYS)
@pytest.mark.parametrize(
    ("decisions", "status"), [((), "pending"), (("reject",), "rejected"), (("approve", "disable"), "disabled")], ids=str
)
async def test_a_second_way_changes_no_decision(
    world: World, first: str, second: str, decisions: tuple[str, ...], status: str
) -> None:
    ann = await come(world, SURE[first])
    await let_in(world, ann, *decisions)
    same = await come(world, SURE[second])
    assert (same.id, same.status) == (ann.id, status)


@pytest.mark.parametrize(("first", "second"), WAYS)
async def test_an_administrator_too(world: World, first: str, second: str) -> None:
    ann = await come(world, SURE[first])
    boss = await let_in(world, ann, "approve")
    await world.do(users.set_admin, boss.id, ann.id, True)
    assert (await come(world, SURE[second])).is_admin


async def test_a_gmail_address(world: World) -> None:
    ann = await come(world, google("ann@gmail.com", None))
    # A tenant can write that address into its field `email`.
    await let_in(world, ann, "approve")
    async with refused(Code.SIGN_IN_AS_BEFORE) as refusal:
        await come(world, microsoft("ann@gmail.com", "ann@example.com"))
    assert refusal.error.data["way"] == "google"
    assert await ways(world, ann) == ("google",)


@pytest.mark.parametrize(
    ("email", "upn", "approved", "joined"),
    [
        (None, ANN, False, True),
        ("a.smith@example.com", ANN, False, True),
        # The mail address of the account, at the domain of the sign-in name.
        (ANN, "a.smith@example.com", False, True),
        # At another one: only if an administrator said that the domain is ours.
        (ANN, "ann@corp.onmicrosoft.com", False, False),
        (ANN, "ann@corp.onmicrosoft.com", True, True),
        (ANN, None, False, False),
        (ANN, "ann", False, False),
        # The names of guests, though `guest` was not said.
        (ANN, "ann_example.com#EXT#@corp.onmicrosoft.com", False, False),
        (ANN, "mallory_evil.example#EXT#@corp.onmicrosoft.com", True, False),
    ],
    ids=str,
)
async def test_when_microsoft_vouches(world: World, email: str | None, upn: str | None, approved: bool, joined: bool) -> None:
    ann = await come(world, google())
    boss = await let_in(world, ann, "approve")
    if approved:
        await world.do(domains.add, boss.id, "example.com")
    if joined:
        assert (await come(world, microsoft(email, upn))).id == ann.id
        return
    async with refused(Code.SIGN_IN_AS_BEFORE):
        await come(world, microsoft(email, upn))


@pytest.mark.parametrize("claims", [google(hd=None), google(hd="tw.example.com"), google(hd="ample.com")], ids=str)
async def test_when_google_does_not(world: World, claims: GoogleClaims) -> None:
    ann = await come(world, microsoft())
    await let_in(world, ann, "approve")
    async with refused(Code.SIGN_IN_AS_BEFORE) as refusal:
        await come(world, claims)
    assert refusal.error.data["way"] == "microsoft" and await ways(world, ann) == ("microsoft",)


# --- the account that is there was not proven ---


@pytest.mark.parametrize(("first", "second"), WAYS)
@pytest.mark.parametrize("decisions", [("approve",), ("approve", "disable")], ids=str)
async def test_nobody_is_joined_to_a_strangers_account(world: World, first: str, second: str, decisions: tuple[str, ...]) -> None:
    """Somebody opened it with the address of another and was let in: they would share it from now on."""
    stranger = await come(world, UNSURE[first])
    await let_in(world, stranger, *decisions)
    for claims in (SURE[second], UNSURE[second]):
        async with refused(Code.ADDRESS_NOT_PROVEN):
            await come(world, claims)
    assert await ways(world, stranger) == (first,)


@pytest.mark.parametrize(("first", "second"), WAYS)
@pytest.mark.parametrize("decisions", [(), ("reject",)], ids=str)
@pytest.mark.parametrize("approved", [False, True], ids=["waits", "approved"])
async def test_a_request_with_the_address_of_another_goes(
    world: World, first: str, second: str, decisions: tuple[str, ...], approved: bool
) -> None:
    stranger = await come(world, UNSURE[first])
    token = await world.do(web_sessions.create, stranger.id)
    boss = await let_in(world, stranger, *decisions)
    if approved:
        await world.do(domains.add, boss.id, "example.com")
        assert (await world.reload(stranger)).status != "active"
    # Whoever cannot prove it either changes nothing.
    async with refused(Code.ADDRESS_NOT_PROVEN):
        await come(world, UNSURE[second])
    ann = await come(world, SURE[second])
    assert (ann.status, ann.email) == ("active" if approved else "pending", ANN)
    assert ann.display_name == SURE[second].name and await ways(world, ann) == (second,)
    # The stranger is out, and is told to prove it next time.
    assert await world.do(web_sessions.find_user, token) is None
    async with refused(Code.SIGN_IN_AS_BEFORE):
        await come(world, UNSURE[first])
    assert (await logged(world))[-1][0] == ("user_approved" if approved else "user_requested")


async def test_an_address_that_moved_on_proves_nothing(world: World) -> None:
    """The company gave ann@example.com to somebody else: the Google account of the first Ann has another address now."""
    ann = await come(world, google())
    await let_in(world, ann, "approve")
    await come(world, google("ann.old@example.com"))
    async with refused(Code.ADDRESS_NOT_PROVEN):
        await come(world, microsoft())


@pytest.mark.parametrize(
    ("first", "then", "other"),
    [
        (microsoft(ANN, "a.old@example.com"), microsoft(None, "a.old@example.com"), google()),
        (microsoft(None, ANN), microsoft("a.old@example.com", None), google()),
        (google(), google(verified=False), microsoft()),
        (google(), google(None), microsoft()),
    ],
    ids=["mail", "sign-in name", "unconfirmed", "no address"],
)
async def test_nor_does_one_that_is_said_no_more(world: World, first: Any, then: Any, other: Any) -> None:
    ann = await come(world, first)
    await let_in(world, ann, "approve")
    # Known all the same.
    assert (await come(world, then)).id == ann.id
    async with refused(Code.ADDRESS_NOT_PROVEN):
        await come(world, other)


# --- accounts that an administrator prepared, and one of each ---


async def test_a_prepared_account_wants_proof_of_google(world: World) -> None:
    boss = await world.user("boss", admin=True)
    prepared = await world.do(users.add, boss.id, ANN)
    async with refused(Code.ADDRESS_NOT_PROVEN):
        await come(world, UNSURE["google"])
    ann = await come(world, google())
    assert (ann.id, ann.status, ann.display_name) == (prepared.id, "active", "Ann of Google")
    # Nothing was joined: it is the first way.
    assert [action for action, _ in await logged(world)] == ["user_added"]


@pytest.mark.parametrize("claims", [microsoft(guest=True), microsoft(ANN, "ann@elsewhere.example")], ids=["guest", "typed"])
@pytest.mark.parametrize("both_on", [True, False], ids=["both", "alone"])
async def test_nor_is_google_joined_to_one_that_microsoft_took_without_proof(
    world: World, claims: MicrosoftClaims, both_on: bool, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Decision: guests of the tenant can be prepared. It may be somebody else than the address says, so whoever proves
    it at Google does not get into what is theirs by now."""
    if not both_on:
        monkeypatch.setattr(settings, "auth_google_client_id", None)
    boss = await world.user("boss", admin=True)
    prepared = await world.do(users.add, boss.id, ANN)
    ann = await come(world, claims)
    assert (ann.id, ann.status, await ways(world, ann)) == (prepared.id, "active", ("microsoft",))
    monkeypatch.setattr(settings, "auth_google_client_id", "1-a.apps.googleusercontent.com")
    for unproven in (SURE["google"], UNSURE["google"]):
        async with refused(Code.ADDRESS_NOT_PROVEN):
            await come(world, unproven)
    assert await ways(world, ann) == ("microsoft",)
    assert [action for action, _ in await logged(world)] == ["user_added"]
    # Theirs is still the way that they came by.
    assert (await come(world, claims)).id == prepared.id


@pytest.mark.parametrize("decisions", [(), ("reject",)], ids=str)
@pytest.mark.parametrize("admin", [False, True], ids=["user", "admin"])
async def test_preparing_an_account_does_not_let_a_stranger_in(world: World, decisions: tuple[str, ...], admin: bool) -> None:
    stranger = await come(world, UNSURE["google"])
    boss = await let_in(world, stranger, *decisions)
    async with refused(Code.REQUEST_UNCONFIRMED):
        await world.do(users.add, boss.id, ANN, is_admin=admin)
    now = await world.reload(stranger)
    assert now.status == ("rejected" if decisions else "pending") and not now.is_admin
    # On its own entry, where the page says what is not confirmed, an administrator may.
    assert (await world.do(users.decide, boss.id, stranger.id, "approve")).status == "active"


async def test_the_first_administrator_is_nobody_unproven(
    world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The address in the settings was mistyped at first, and a stranger waits with the right one."""
    monkeypatch.setattr(settings, "admin_email", "nna@example.com")
    await world.do(users.seed_admin)
    stranger = await come(world, UNSURE["google"])
    token = await world.do(web_sessions.create, stranger.id)
    await world.do(users.see_news, stranger.id, "1.3.0")
    monkeypatch.setattr(settings, "admin_email", ANN)
    for _ in range(2):
        await world.do(users.seed_admin)
        now = await world.reload(stranger)
        assert (now.status, now.is_admin, now.last_login_at, now.display_name) == ("active", True, None, "ann")
        # What the stranger has seen, the right one has not.
        assert now.news_seen is None
    assert await world.do(web_sessions.find_user, token) is None and await ways(world, stranger) == ()
    async with refused(Code.ADDRESS_NOT_PROVEN):
        await come(world, UNSURE["google"])
    assert (await come(world, google(sub="2"))).id == stranger.id


@pytest.mark.parametrize(("claims", "other"), [(google(), google(sub="2")), (microsoft(), microsoft(oid="p"))], ids=["g", "m"])
async def test_one_account_of_each_provider(world: World, claims: Any, other: Any) -> None:
    await come(world, claims)
    async with refused(Code.IDENTITY_CONFLICT):
        await come(world, other)


async def test_the_domain_speaks_for_accounts_of_a_workspace_only(world: World) -> None:
    boss = await world.user("boss", admin=True)
    await world.do(domains.add, boss.id, "example.com")
    assert (await come(world, google())).status == "active"
    waits = await come(world, google("bob@example.com", None, sub="2"))
    assert waits.status == "pending"
    # Also when the domain is approved while it waits.
    [listed] = await world.do(domains.listing, boss.id)
    await world.do(domains.remove, boss.id, listed.id)
    assert (await world.do(domains.add, boss.id, "example.com")).approved == 0


@pytest.mark.parametrize("domain", ["gmail.com", "GoogleMail.com"])
async def test_the_domain_of_anybody_is_not_on_the_list(world: World, domain: str) -> None:
    boss = await world.user("boss", admin=True)
    async with refused(Code.DOMAIN_OF_ANYBODY) as refusal:
        await world.do(domains.add, boss.id, domain)
    assert refusal.error.data["domain"] == domain.lower()


async def test_an_invitation_to_the_second_address(world: World) -> None:
    """Joined: whoever invited the sign-in name of the second way meant this person."""
    boss = await world.user("boss", admin=True)
    await world.do(domains.add, boss.id, "example.com")
    group = await world.group(boss, private=True)
    ann = await come(world, google())
    await world.do(group_people.invite, boss.id, group.public_id, "a.smith@example.com")
    await come(world, microsoft("a.smith@example.com", ANN))
    inside = await world.do(lambda s: s.scalars(select(GroupPerson.user_id).where(GroupPerson.group_id == group.id)))
    assert ann.id in set(inside)
    assert await world.do(people.addresses_of, ann) == [ANN, "a.smith@example.com"]


async def test_an_address_without_proof_leads_nobody_to_the_account(world: World) -> None:
    """An agent may name its user by any address of theirs; not by one that Google did not vouch for."""
    bob = await come(world, google("bob@elsewhere.example", None))
    [identity] = (await world.do(lambda s: s.scalars(select(UserIdentity)))).all()
    assert (identity.tid, identity.email, identity.guest) == (GOOGLE, None, True)
    assert await world.do(people.addresses_of, bob) == ["bob@elsewhere.example"]


async def test_both_at_the_same_moment(world: World) -> None:
    found = await asyncio.gather(*(come(world, claims) for claims in [*SURE.values()] * 4))
    assert len({user.id for user in found}) == 1 and await ways(world, found[0]) == ("microsoft", "google")
    async with world.db.transaction() as session:
        assert not (await session.scalars(select(WebSession))).all()
        assert (await session.scalars(select(User.status))).all() == [UserStatus.PENDING]
