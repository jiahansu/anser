"""Sign-in with one Microsoft Entra tenant.

The addresses are the documented ones of the v2.0 endpoints. Certificate credential:
learn.microsoft.com/entra/identity-platform/certificate-credentials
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
from app.api.openid import SCOPE, Provider, SignInFailed, b64
from app.models import User
from app.services import users
from app.services.users import MicrosoftClaims
from app.settings import Settings

AUTHORITY = "https://login.microsoftonline.com"


class Microsoft(Provider):
    name = "microsoft"
    title = "Microsoft"
    essential = ("tid", "oid")
    asks: ClassVar = {"response_mode": "query"}
    sends: ClassVar = {"scope": SCOPE}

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
