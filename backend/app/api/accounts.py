"""The signed-in user, and for administrators the accounts and the e-mail domains that need no approval."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter

from app.api import shapes
from app.api.http import Admin, Before, Body, Limit, Route, Session, SignedIn
from app.api.shapes import ApprovedDomainOut, DomainAdded, Listing, MeOut, UserOut
from app.models import UserStatus
from app.services import domains, users

router = APIRouter(route_class=Route)


class NewName(Body):
    display_name: str


class NewUser(Body):
    email: str
    display_name: str | None = None
    is_admin: bool = False


class AdminFlag(Body):
    is_admin: bool


class NewDomain(Body):
    domain: str


@router.get("/me")
async def me(user: SignedIn, session: Session) -> MeOut:
    # Nobody is told about a new account, so its page names whom to ask.
    admins = await users.admin_names(session) if user.status == UserStatus.PENDING else None
    return await shapes.me(session, user, admins)


@router.patch("/me", status_code=204)
async def rename_me(user: SignedIn, body: NewName, session: Session) -> None:
    await users.set_display_name(session, user.id, body.display_name)


@router.get("/admin/users")
async def all_users(admin: Admin, session: Session, before: Before = None, limit: Limit = 100) -> Listing[UserOut]:
    """Newest first."""
    found = [user for user in reversed(await users.all_users(session, admin.id)) if before is None or user.id < before]
    older = found[limit - 1].id if len(found) > limit else None
    return Listing(items=await shapes.users(session, found[:limit]), next=older)


@router.post("/admin/users", status_code=204)
async def add_user(admin: Admin, body: NewUser, session: Session) -> None:
    await users.add(session, admin.id, body.email, display_name=body.display_name, is_admin=body.is_admin)


@router.post("/admin/users/{user_id}/{decision}", status_code=204)
async def decide(
    admin: Admin, user_id: UUID, decision: Literal["approve", "reject", "disable", "enable"], session: Session
) -> None:
    await users.decide(session, admin.id, user_id, decision)


@router.delete("/admin/users/{user_id}", status_code=204)
async def withdraw(admin: Admin, user_id: UUID, session: Session) -> None:
    await users.withdraw(session, admin.id, user_id)


@router.patch("/admin/users/{user_id}", status_code=204)
async def set_admin(admin: Admin, user_id: UUID, body: AdminFlag, session: Session) -> None:
    await users.set_admin(session, admin.id, user_id, body.is_admin)


@router.get("/admin/domains")
async def approved_domains(admin: Admin, session: Session) -> Listing[ApprovedDomainOut]:
    """All of them, sorted by domain."""
    return Listing(items=await shapes.domains(session, await domains.listing(session, admin.id)))


@router.post("/admin/domains", status_code=201)
async def add_domain(admin: Admin, body: NewDomain, session: Session) -> DomainAdded:
    added = await domains.add(session, admin.id, body.domain)
    return DomainAdded(domain=(await shapes.domains(session, [added.row]))[0], approved=added.approved)


@router.delete("/admin/domains/{domain_id}", status_code=204)
async def remove_domain(admin: Admin, domain_id: str, session: Session) -> None:
    try:
        known = UUID(domain_id)
    except ValueError:
        # An odd id is an unknown one.
        raise domains.not_found() from None
    await domains.remove(session, admin.id, known)
