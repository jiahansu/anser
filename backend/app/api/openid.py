"""What every way to sign in has in common: OpenID Connect, the authorization code flow with PKCE.

The tokens serve once, for the claims of the ID token, and are not kept. What differs per provider (addresses, proof, issuer,
which claims say who it is) stands in microsoft.py and google.py.
"""

import asyncio
import base64
import hashlib
import logging
import re
import time
from abc import ABC, abstractmethod
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, ClassVar
from urllib.parse import urlencode

import httpx2
from joserfc import jws, jwt
from joserfc.errors import JoseError
from joserfc.jwk import RSAKey
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, pictures
from app.models import User, UserIdentity
from app.settings import Settings

log = logging.getLogger(__name__)

SCOPE = "openid profile email"
_LEEWAY = 60
_KEYS_FRESH = 24 * 3600
# A provider may change its keys at any time, but an invented `kid` must not make us ask it again and again.
_KEYS_AGAIN = 60
# For all of a person's picture.
PICTURE_SECONDS = 5.0


class SignInFailed(Exception):
    """`code` is for the sign-in page; the reason, if it is one for the operator, is in the log."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def http_client() -> httpx2.AsyncClient:
    return httpx2.AsyncClient(timeout=10)


@dataclass(frozen=True, slots=True)
class Visitor:
    """Who came back, for the sake of their picture (section 9), and what leads to it: used once, never kept or logged."""

    tid: str
    oid: str
    lead: str | None = field(repr=False)


class Provider(ABC):
    """One way to sign in. `name`: in the addresses, the log and the page's `by`."""

    name: ClassVar[str]
    title: ClassVar[str]
    # Claims without which nobody is known, beside those of every ID token.
    essential: ClassVar[tuple[str, ...]]
    # What a visit for the person's picture asks for instead of `SCOPE`.
    picture_scope: ClassVar[str]
    # Beside what the standard asks for, with the visit to its page.
    asks: ClassVar[dict[str, str]] = {}
    # The exchange of the code names the scope once more.
    scope_again: ClassVar[bool] = False

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._redirect_uri = f"{settings.public_url}/api/auth/{self.name}/callback"
        self._keys: dict[str, RSAKey] = {}
        self._keys_at = float("-inf")
        self._lock = asyncio.Lock()

    # --- what differs ---

    @property
    @abstractmethod
    def ready(self) -> bool:
        """Its settings are there: the page shows its button."""

    @property
    @abstractmethod
    def client_id(self) -> str: ...

    @property
    @abstractmethod
    def authorize_url(self) -> str: ...

    @property
    @abstractmethod
    def token_url(self) -> str: ...

    @property
    @abstractmethod
    def keys_url(self) -> str: ...

    @abstractmethod
    def proof(self) -> dict[str, str]:
        """That it is us, for the exchange of the code. Files are read anew: no restart for a renewal."""

    @abstractmethod
    def check(self, claims: jwt.Claims) -> None:
        """Signature, times, nonce and audience are right: whose token it is."""

    @abstractmethod
    async def sign_in(self, session: AsyncSession, claims: jwt.Claims) -> User:
        """The account of whom the checked claims name."""

    def hint(self, account: str) -> dict[str, str]:
        """For a silent sign-in: which of the accounts in this browser it was (`remembered`)."""
        return {}

    def remembered(self, claims: jwt.Claims) -> str | None:
        """What the browser keeps for `hint`."""
        return None

    def wants_a_click(self, error: str) -> bool:
        """The answer to a silent sign-in that only says that a page would have to be shown."""
        return error in _NEEDS_A_CLICK

    def wants_consent(self, error: str, description: str) -> bool:
        """The answer to a silent visit for the picture that only says that the person was never asked for it."""
        return False

    @abstractmethod
    def known_as(self, identity: UserIdentity) -> str | None:
        """`login_hint` for this person: no choice between several accounts."""

    @abstractmethod
    def visitor(self, claims: jwt.Claims, access_token: str = "") -> Visitor:
        """`claims`: checked."""

    @abstractmethod
    async def picture(self, visitor: Visitor) -> bytes | None:
        """As it is there, at most `pictures.MAX_BYTES`. None: the account has none."""

    # --- what does not ---

    def sign_in_url(self, state: str, nonce: str, verifier: str, *, silent: bool = False, account: str | None = None) -> str:
        """`silent`: no page is shown; the provider answers at once, with an error when the user would have to act."""
        return self.visit(
            state,
            nonce,
            verifier,
            SCOPE,
            # Else a wrong account that is signed in would be taken again and again.
            {"prompt": "none" if silent else "select_account"} | self.asks | (self.hint(account) if silent and account else {}),
        )

    def visit(self, state: str, nonce: str, verifier: str, scope: str, more: dict[str, str]) -> str:
        """The address of its page."""
        query = {
            "client_id": self.client_id,
            "response_type": "code",
            "redirect_uri": self._redirect_uri,
            "scope": scope,
            "state": state,
            "nonce": nonce,
            "code_challenge": b64(hashlib.sha256(verifier.encode()).digest()),
            "code_challenge_method": "S256",
            **more,
        }
        return f"{self.authorize_url}?{urlencode(query)}"

    def picture_url(self, state: str, nonce: str, verifier: str, *, silent: bool, account: str | None) -> str:
        """The visit for the person's picture. Not `silent`: the provider asks what it has to, nothing if that was answered."""
        more = self.asks | ({"prompt": "none"} if silent else {}) | ({"login_hint": account} if account else {})
        return self.visit(state, nonce, verifier, self.picture_scope, more)

    async def came_back(self, code: str, nonce: str, verifier: str) -> Visitor:
        """From `picture_url`."""
        async with asyncio.timeout(PICTURE_SECONDS), http_client() as client:
            tokens = await self._exchange(client, code, verifier, self.picture_scope)
            claims = await self._verify(client, str(tokens["id_token"]), nonce)
        return self.visitor(claims, str(tokens["access_token"]))

    async def _download(self, addresses: Iterable[str], headers: dict[str, str] | None = None) -> bytes | None:
        """From the first address that has something. A redirect is not followed: it counts as a refusal."""
        async with asyncio.timeout(PICTURE_SECONDS), http_client() as client:
            for address in addresses:
                async with client.stream("GET", address, headers=headers, follow_redirects=False) as answer:
                    if answer.status_code == 404:
                        continue
                    answer.raise_for_status()
                    found = bytearray()
                    async for piece in answer.aiter_bytes():
                        found += piece
                        if len(found) > pictures.MAX_BYTES:
                            raise pictures.too_large()
                    return bytes(found)
        return None

    async def claims(self, code: str, nonce: str, verifier: str) -> jwt.Claims:
        """Exchanges the code; what the ID token says, if everything about it is right."""
        try:
            async with http_client() as client:
                tokens = await self._exchange(client, code, verifier, SCOPE)
                return await self._verify(client, str(tokens["id_token"]), nonce)
        except httpx2.HTTPError as error:
            log.error("%s sign-in: no usable answer (%s)", self.title, type(error).__name__)
            raise SignInFailed("LOGIN_UNAVAILABLE") from error
        except (JoseError, ValueError, LookupError) as error:
            log.warning("%s sign-in: the ID token was refused (%s)", self.title, type(error).__name__)
            raise SignInFailed("LOGIN_FAILED") from error

    def secret(self, file: Path | None, value: SecretStr | None) -> dict[str, str]:
        if file:
            try:
                return {"client_secret": file.read_text().strip()}
            except (OSError, ValueError) as error:
                raise self.unusable(file, error) from error
        return {"client_secret": value.get_secret_value() if value else ""}

    def unusable(self, file: Path, error: Exception) -> SignInFailed:
        log.error("%s sign-in: cannot use %s (%s)", self.title, file, type(error).__name__)
        return SignInFailed("LOGIN_UNAVAILABLE")

    async def _exchange(self, client: httpx2.AsyncClient, code: str, verifier: str, scope: str) -> dict[str, Any]:
        form = {
            "grant_type": "authorization_code",
            "client_id": self.client_id,
            "code": code,
            "redirect_uri": self._redirect_uri,
            "code_verifier": verifier,
            **({"scope": scope} if self.scope_again else {}),
            **self.proof(),
        }
        response = await client.post(self.token_url, data=form)
        if response.status_code in (400, 401):
            reason = response.json()
            # An expired secret or certificate shows up here: invalid_client, with Microsoft AADSTS7000222.
            ours = reason.get("error") == "invalid_client"
            why = refusal(reason.get("error"), reason.get("error_description"))
            log.log(logging.ERROR if ours else logging.WARNING, "%s sign-in: the code was refused (%s)", self.title, why)
            raise SignInFailed("LOGIN_UNAVAILABLE" if ours else "LOGIN_FAILED")
        response.raise_for_status()
        return dict(response.json())

    async def _verify(self, client: httpx2.AsyncClient, id_token: str, nonce: str) -> jwt.Claims:
        registry = jws.JWSRegistry(algorithms=["RS256"], strict_check_header=False)
        kid = jws.extract_compact(id_token.encode(), registry=registry).headers().get("kid")
        claims = jwt.decode(id_token, await self._key(client, str(kid)), registry=registry).claims
        needed: dict[str, Any] = {name: {"essential": True} for name in self.essential}
        jwt.JWTClaimsRegistry(
            now=lambda: int(clock.now().timestamp()),
            leeway=_LEEWAY,
            exp={"essential": True},
            iat={"essential": True},
            nonce={"essential": True, "value": nonce},
            **needed,
        ).validate(claims)
        if claims.get("aud") != self.client_id:
            raise ValueError("aud")
        self.check(claims)
        return claims

    async def _key(self, client: httpx2.AsyncClient, kid: str) -> RSAKey:
        async with self._lock:
            age = time.monotonic() - self._keys_at
            if age > _KEYS_FRESH or (kid not in self._keys and age > _KEYS_AGAIN):
                response = await client.get(self.keys_url)
                response.raise_for_status()
                keys = [k for k in response.json()["keys"] if k.get("kty") == "RSA" and k.get("use", "sig") == "sig"]
                self._keys = {k["kid"]: RSAKey.import_key(k) for k in keys}
                self._keys_at = time.monotonic()
        if kid not in self._keys:
            raise ValueError("kid")
        return self._keys[kid]


# What OpenID Connect answers to `prompt=none` when a page would have to be shown.
_NEEDS_A_CLICK = frozenset({"login_required", "interaction_required", "consent_required", "account_selection_required"})


def refusal(error: object, description: object) -> str:
    """For the log: the codes without the provider's text, which can name the user."""
    code = re.fullmatch(r"[a-z_]{1,60}", str(error))
    number = re.search(r"AADSTS\d{1,12}", str(description))
    return " ".join(match[0] for match in (code, number) if match) or "no reason given"


def b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()
