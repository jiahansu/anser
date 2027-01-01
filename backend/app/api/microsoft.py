"""Sign-in with one Microsoft Entra tenant.

The addresses are the documented ones of the v2.0 endpoints. Certificate credential:
learn.microsoft.com/entra/identity-platform/certificate-credentials

A person's picture needs `User.Read`, on a visit of its own: an organization can forbid its people to agree to it, and asked for
with the sign-in, Microsoft's page would then keep them out.
"""

import uuid
from typing import ClassVar

from cryptography import x509
from cryptography.hazmat.primitives import hashes
from joserfc import jwt
from joserfc.errors import JoseError
from joserfc.jwk import RSAKey
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock
from app.api.openid import Provider, SignInFailed, Visitor, b64, refusal
from app.models import User, UserIdentity
from app.services import users
from app.services.users import MicrosoftClaims
from app.settings import Settings

AUTHORITY = "https://login.microsoftonline.com"
GRAPH = "https://graph.microsoft.com"


class Microsoft(Provider):
    name = "microsoft"
    title = "Microsoft"
    essential = ("tid", "oid")
    asks: ClassVar = {"response_mode": "query"}
    scope_again = True
    # `profile`: without it the ID token does not say whose it is (`oid`).
    picture_scope = f"openid profile {GRAPH}/User.Read"

    def __init__(self, settings: Settings) -> None:
        super().__init__(settings)
        self._tenant = (settings.auth_microsoft_tenant_id or "").lower()

    @property
    def ready(self) -> bool:
        return self.settings.microsoft_ready

    @property
    def client_id(self) -> str:
        return self.settings.auth_microsoft_client_id or ""

    @property
    def authorize_url(self) -> str:
        return f"{AUTHORITY}/{self._tenant}/oauth2/v2.0/authorize"

    @property
    def token_url(self) -> str:
        return f"{AUTHORITY}/{self._tenant}/oauth2/v2.0/token"

    @property
    def keys_url(self) -> str:
        return f"{AUTHORITY}/{self._tenant}/discovery/v2.0/keys"

    def proof(self) -> dict[str, str]:
        """The certificate if there is one, else the secret."""
        settings = self.settings
        if path := settings.auth_microsoft_certificate_file:
            try:
                return {
                    "client_assertion_type": "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
                    "client_assertion": self._assertion(path.read_bytes()),
                }
            except (OSError, ValueError, JoseError) as error:
                raise self.unusable(path, error) from error
        return self.secret(settings.auth_microsoft_client_secret_file, settings.auth_microsoft_client_secret)

    def _assertion(self, pem: bytes) -> str:
        thumbprint = x509.load_pem_x509_certificate(pem).fingerprint(hashes.SHA256())
        now = int(clock.now().timestamp())
        claims = {
            "aud": self.token_url,
            "iss": self.client_id,
            "sub": self.client_id,
            "jti": str(uuid.uuid4()),
            "iat": now,
            "nbf": now,
            "exp": now + 300,
        }
        header = {"alg": "PS256", "typ": "JWT", "x5t#S256": b64(thumbprint)}
        return jwt.encode(header, claims, RSAKey.import_key(pem), algorithms=["PS256"])

    def check(self, claims: jwt.Claims) -> None:
        # The keys are the same for all tenants, so such a token can be genuine.
        if str(claims["tid"]).lower() != self._tenant:
            raise SignInFailed("WRONG_TENANT")
        if claims.get("iss") != f"{AUTHORITY}/{self._tenant}/v2.0":
            raise ValueError("iss")

    async def sign_in(self, session: AsyncSession, claims: jwt.Claims) -> User:
        found = MicrosoftClaims(
            tid=claims["tid"],
            oid=claims["oid"],
            email=claims.get("email"),
            upn=claims.get("preferred_username") or claims.get("upn"),
            name=claims.get("name"),
            guest=self._is_guest(claims),
        )
        return await users.sign_in_microsoft(session, found)

    def wants_consent(self, error: str, description: str) -> bool:
        """learn.microsoft.com/entra/identity-platform/reference-error-codes. Not every `interaction_required`: a second factor is
        no reason for a page."""
        return error == "consent_required" or refusal(error, description) == "interaction_required AADSTS65001"

    def known_as(self, identity: UserIdentity) -> str | None:
        return identity.upn or identity.email

    def visitor(self, claims: jwt.Claims, access_token: str = "") -> Visitor:
        return Visitor(str(claims["tid"]), str(claims["oid"]), access_token)

    async def picture(self, visitor: Visitor) -> bytes | None:
        """learn.microsoft.com/graph/api/profilephoto-get. The second address: a picture that only the directory has comes in no
        size of our choice."""
        addresses = (f"{GRAPH}/v1.0/me/photos/240x240/$value", f"{GRAPH}/v1.0/me/photo/$value")
        return await self._download(addresses, {"Authorization": f"Bearer {visitor.lead}"})

    def _is_guest(self, claims: jwt.Claims) -> bool:
        """Whether somebody else than this tenant made the account (an invited personal account, another organization).

        `idp` names who authenticated it: left out, or the issuer, for an account of the tenant itself. `acct` is there only
        when the registration asks for it: 1 for a guest. Where neither is said, the name that the directory gives a guest
        does. Anything unexpected counts as a guest, who waits for an administrator.
        learn.microsoft.com/entra/identity-platform/id-token-claims-reference, .../optional-claims-reference
        """
        ours = {f"{AUTHORITY}/{self._tenant}/v2.0", f"https://sts.windows.net/{self._tenant}/"}
        idp = claims.get("idp")
        names = [str(claims[key]).lower() for key in ("preferred_username", "upn") if claims.get(key)]
        if any(users.rule_domain(name) is None for name in names):
            return True
        return (idp is not None and str(idp).lower() not in ours) or str(claims.get("acct", 0)) != "0"
