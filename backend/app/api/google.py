"""Sign-in with a Google account, one of a Workspace or a personal one.

developers.google.com/identity/openid-connect/openid-connect, addresses from accounts.google.com/.well-known/openid-configuration.
"""

import re
from urllib.parse import urlsplit

from joserfc import jwt
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.openid import Provider, SignInFailed, Visitor
from app.models import GOOGLE, User, UserIdentity
from app.services import users
from app.services.users import GoogleClaims

ISSUERS = ("https://accounts.google.com", "accounts.google.com")
# Where Google keeps the pictures of its users. Its documents show the first alone and promise none; the others belong to the same
# service.
PICTURE_HOSTS = frozenset(f"lh{number}.googleusercontent.com" for number in (3, 4, 5, 6))


class Google(Provider):
    name = "google"
    title = "Google"
    essential = ("sub",)
    authorize_url = "https://accounts.google.com/o/oauth2/v2/auth"
    token_url = "https://oauth2.googleapis.com/token"
    keys_url = "https://www.googleapis.com/oauth2/v3/certs"
    # The ID token itself names the address of the picture.
    picture_scope = "openid profile"

    @property
    def ready(self) -> bool:
        return self.settings.google_ready

    @property
    def client_id(self) -> str:
        return self.settings.auth_google_client_id or ""

    def proof(self) -> dict[str, str]:
        return self.secret(self.settings.auth_google_client_secret_file, self.settings.auth_google_client_secret)

    def check(self, claims: jwt.Claims) -> None:
        if claims.get("iss") not in ISSUERS:
            raise ValueError("iss")
        allowed = self.settings.google_workspaces
        if allowed and str(claims.get("hd") or "").lower() not in allowed:
            raise SignInFailed("WRONG_TENANT")

    async def sign_in(self, session: AsyncSession, claims: jwt.Claims) -> User:
        found = GoogleClaims(
            sub=str(claims["sub"]),
            email=claims.get("email"),
            # A boolean, or the same as a word.
            verified=str(claims.get("email_verified")).lower() == "true",
            workspace=claims.get("hd"),
            name=claims.get("name"),
        )
        return await users.sign_in_google(session, found)

    def known_as(self, identity: UserIdentity) -> str | None:
        return identity.oid

    def visitor(self, claims: jwt.Claims, access_token: str = "") -> Visitor:
        found = claims.get("picture")
        return Visitor(GOOGLE, str(claims["sub"]), found if isinstance(found, str) and found else None)

    async def picture(self, visitor: Visitor) -> bytes | None:
        """The address is input like any other, though it comes signed: we go to Google's pictures or nowhere."""
        if visitor.lead is None:
            return None
        parts = urlsplit(visitor.lead)
        plain = parts.scheme == "https" and parts.netloc == parts.hostname
        if not plain or parts.hostname not in PICTURE_HOSTS:
            raise ValueError("the address of the picture")
        return await self._download([visitor.lead])

    def hint(self, account: str) -> dict[str, str]:
        # `login_hint` takes the `sub`, too: with several accounts in the browser nobody is asked for one every day.
        return {"login_hint": account} if re.fullmatch(r"[0-9]{1,255}", account) else {}

    def remembered(self, claims: jwt.Claims) -> str | None:
        return str(claims["sub"])

    def wants_a_click(self, error: str) -> bool:
        """What it answers is not documented: whatever it is, a silent try that fails is no failure."""
        return True
