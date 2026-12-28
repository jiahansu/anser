"""OpenID Connect with one Microsoft Entra tenant: authorization code flow with PKCE.

The tokens serve once, for the claims of the ID token, and are not kept. The addresses are the documented ones of the v2.0
endpoints. Certificate credential: learn.microsoft.com/entra/identity-platform/certificate-credentials
"""

import asyncio
import base64
import hashlib
import logging
import re
import time
import uuid
from urllib.parse import urlencode

import httpx2
from cryptography import x509
from cryptography.hazmat.primitives import hashes
from joserfc import jws, jwt
from joserfc.errors import JoseError
from joserfc.jwk import RSAKey

from app import clock
from app.services.users import MicrosoftClaims
from app.settings import Settings

log = logging.getLogger(__name__)

AUTHORITY = "https://login.microsoftonline.com"
_SCOPE = "openid profile email"
_LEEWAY = 60
_KEYS_FRESH = 24 * 3600
# Microsoft may change its keys at any time, but an invented `kid` must not make us ask it again and again.
_KEYS_AGAIN = 60


class SignInFailed(Exception):
    """`code` is for the sign-in page; the reason, if it is one for the operator, is in the log."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def http_client() -> httpx2.AsyncClient:
    return httpx2.AsyncClient(timeout=10)


class Microsoft:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._tenant = (settings.auth_microsoft_tenant_id or "").lower()
        self._client_id = settings.auth_microsoft_client_id or ""
        self._redirect_uri = f"{settings.public_url}/api/auth/microsoft/callback"
        self._keys: dict[str, RSAKey] = {}
        self._keys_at = float("-inf")
        self._lock = asyncio.Lock()

    def sign_in_url(self, state: str, nonce: str, verifier: str, *, silent: bool = False) -> str:
        """`silent`: no page is shown; Microsoft answers at once, with an error when the user would have to act."""
        query = {
            "client_id": self._client_id,
            "response_type": "code",
            "redirect_uri": self._redirect_uri,
            "response_mode": "query",
            "scope": _SCOPE,
            "state": state,
            "nonce": nonce,
            "code_challenge": _b64(hashlib.sha256(verifier.encode()).digest()),
            "code_challenge_method": "S256",
            # Else a wrong account that is signed in would be taken again and again.
            "prompt": "none" if silent else "select_account",
        }
        return f"{AUTHORITY}/{self._tenant}/oauth2/v2.0/authorize?{urlencode(query)}"

    async def claims(self, code: str, nonce: str, verifier: str) -> MicrosoftClaims:
        """Exchanges the code; who signed in, if everything about the token is right."""
        try:
            async with http_client() as client:
                id_token = await self._exchange(client, code, verifier)
                found = await self._verify(client, id_token, nonce)
        except httpx2.HTTPError as error:
            log.error("Microsoft sign-in: no usable answer (%s)", type(error).__name__)
            raise SignInFailed("LOGIN_UNAVAILABLE") from error
        except (JoseError, ValueError, LookupError) as error:
            log.warning("Microsoft sign-in: the ID token was refused (%s)", type(error).__name__)
            raise SignInFailed("LOGIN_FAILED") from error
        upn = found.get("preferred_username") or found.get("upn")
        return MicrosoftClaims(
            tid=found["tid"],
            oid=found["oid"],
            email=found.get("email"),
            upn=upn,
            name=found.get("name"),
            guest=self._is_guest(found),
        )

    def _is_guest(self, claims: jwt.Claims) -> bool:
        """Whether somebody else than this tenant made the account (an invited personal account, another organization).

        `idp` names who authenticated it: left out, or the issuer, for an account of the tenant itself. `acct` is there only
        when the registration asks for it: 1 for a guest. Anything unexpected counts as a guest, who waits for an administrator.
        learn.microsoft.com/entra/identity-platform/id-token-claims-reference, .../optional-claims-reference
        """
        ours = {f"{AUTHORITY}/{self._tenant}/v2.0", f"https://sts.windows.net/{self._tenant}/"}
        idp = claims.get("idp")
        return (idp is not None and str(idp).lower() not in ours) or str(claims.get("acct", 0)) != "0"

    async def _exchange(self, client: httpx2.AsyncClient, code: str, verifier: str) -> str:
        form = {
            "grant_type": "authorization_code",
            "client_id": self._client_id,
            "code": code,
            "redirect_uri": self._redirect_uri,
            "code_verifier": verifier,
            "scope": _SCOPE,
            **self._proof(),
        }
        response = await client.post(self._token_url, data=form)
        if response.status_code in (400, 401):
            reason = response.json()
            # An expired secret or certificate shows up here: invalid_client, AADSTS7000222.
            ours = reason.get("error") == "invalid_client"
            why = refusal(reason.get("error"), reason.get("error_description"))
            log.log(logging.ERROR if ours else logging.WARNING, "Microsoft sign-in: the code was refused (%s)", why)
            raise SignInFailed("LOGIN_UNAVAILABLE" if ours else "LOGIN_FAILED")
        response.raise_for_status()
        return str(response.json()["id_token"])

    @property
    def _token_url(self) -> str:
        return f"{AUTHORITY}/{self._tenant}/oauth2/v2.0/token"

    def _proof(self) -> dict[str, str]:
        """That it is us: the certificate if there is one, else the secret. Files are read anew: no restart for a renewal."""
        settings = self._settings
        try:
            if path := settings.auth_microsoft_certificate_file:
                return {
                    "client_assertion_type": "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
                    "client_assertion": self._assertion(path.read_bytes()),
                }
            if path := settings.auth_microsoft_client_secret_file:
                return {"client_secret": path.read_text().strip()}
        except (OSError, ValueError, JoseError) as error:
            log.error("Microsoft sign-in: cannot use %s (%s)", path, type(error).__name__)
            raise SignInFailed("LOGIN_UNAVAILABLE") from error
        secret = settings.auth_microsoft_client_secret
        return {"client_secret": secret.get_secret_value() if secret else ""}

    def _assertion(self, pem: bytes) -> str:
        thumbprint = x509.load_pem_x509_certificate(pem).fingerprint(hashes.SHA256())
        now = int(clock.now().timestamp())
        claims = {
            "aud": self._token_url,
            "iss": self._client_id,
            "sub": self._client_id,
            "jti": str(uuid.uuid4()),
            "iat": now,
            "nbf": now,
            "exp": now + 300,
        }
        header = {"alg": "PS256", "typ": "JWT", "x5t#S256": _b64(thumbprint)}
        return jwt.encode(header, claims, RSAKey.import_key(pem), algorithms=["PS256"])

    async def _verify(self, client: httpx2.AsyncClient, id_token: str, nonce: str) -> jwt.Claims:
        registry = jws.JWSRegistry(algorithms=["RS256"], strict_check_header=False)
        kid = jws.extract_compact(id_token.encode(), registry=registry).headers().get("kid")
        claims = jwt.decode(id_token, await self._key(client, str(kid)), registry=registry).claims
        jwt.JWTClaimsRegistry(
            now=lambda: int(clock.now().timestamp()),
            leeway=_LEEWAY,
            exp={"essential": True},
            iat={"essential": True},
            nonce={"essential": True, "value": nonce},
            tid={"essential": True},
            oid={"essential": True},
        ).validate(claims)
        if claims.get("aud") != self._client_id:
            raise ValueError("aud")
        # The keys are the same for all tenants, so such a token can be genuine.
        if str(claims["tid"]).lower() != self._tenant:
            raise SignInFailed("WRONG_TENANT")
        if claims.get("iss") != f"{AUTHORITY}/{self._tenant}/v2.0":
            raise ValueError("iss")
        return claims

    async def _key(self, client: httpx2.AsyncClient, kid: str) -> RSAKey:
        async with self._lock:
            age = time.monotonic() - self._keys_at
            if age > _KEYS_FRESH or (kid not in self._keys and age > _KEYS_AGAIN):
                response = await client.get(f"{AUTHORITY}/{self._tenant}/discovery/v2.0/keys")
                response.raise_for_status()
                keys = [k for k in response.json()["keys"] if k.get("kty") == "RSA" and k.get("use", "sig") == "sig"]
                self._keys = {k["kid"]: RSAKey.import_key(k) for k in keys}
                self._keys_at = time.monotonic()
        if kid not in self._keys:
            raise ValueError("kid")
        return self._keys[kid]


def refusal(error: object, description: object) -> str:
    """For the log: Microsoft's codes without its text, which can name the user."""
    code = re.fullmatch(r"[a-z_]{1,60}", str(error))
    number = re.search(r"AADSTS\d{1,12}", str(description))
    return " ".join(match[0] for match in (code, number) if match) or "no reason given"


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()
