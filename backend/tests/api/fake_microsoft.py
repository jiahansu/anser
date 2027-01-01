"""An OpenID provider that behaves like one Microsoft Entra tenant, with the checks Microsoft makes.

Mounted instead of the network: the client under test keeps its real addresses. Change `account` for who signs in, `claims` for
what the ID token says instead (None leaves a claim out), and the other fields for faults. Its Graph holds one picture, `photo`.
"""

import asyncio
import base64
import hashlib
import secrets
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from functools import cache
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import httpx2
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
from joserfc import jwt
from joserfc.jwk import OctKey, RSAKey
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, PlainTextResponse, RedirectResponse, Response
from starlette.routing import Route

from app import clock

TENANT = "11111111-2222-3333-4444-555555555555"
OTHER_TENANT = "99999999-8888-7777-6666-555555555555"
CLIENT_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
SECRET = "client-secret-for-tests"
HOST = "https://login.microsoftonline.com"
SIGN_IN = {"openid", "profile", "email"}
PICTURE = {"openid", "profile", "https://graph.microsoft.com/User.Read"}


@cache
def private_key(name: str) -> rsa.RSAPrivateKey:
    """Slow to make, so once per process and name."""
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def signing_key(name: str) -> RSAKey:
    pem = private_key(name).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    )
    return RSAKey.import_key(pem)


def b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def write_certificate(path: Path) -> x509.Certificate:
    """The PEM file with the private key and the certificate, as an administrator uploads the public half to Entra."""
    key = private_key("client")
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "anser")])
    now = datetime.now(UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(1)
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=30))
        .sign(key, hashes.SHA256())
    )
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    path.write_bytes(private + certificate.public_bytes(serialization.Encoding.PEM))
    return certificate


def person(email: str, name: str = "Some One", **more: Any) -> dict[str, Any]:
    oid = "00000000-0000-0000-0000-" + hashlib.sha256(email.encode()).hexdigest()[:12]
    return {"oid": oid, "email": email, "preferred_username": email, "name": name, **more}


@dataclass
class FakeMicrosoft:
    account: dict[str, Any] = field(default_factory=lambda: person("ann@example.com", "Ann Lee"))
    claims: dict[str, Any] = field(default_factory=dict)
    secret: str = SECRET
    certificate: x509.Certificate | None = None
    kid: str = "key-1"
    signer: str = "key-1"
    algorithm: str = "RS256"
    published: list[str] = field(default_factory=lambda: ["key-1"])
    down: bool = False
    # The browser has a live session at Microsoft; without one a `prompt=none` request comes back with `silent_error`.
    session: bool = True
    silent_error: str = "login_required"
    prompts: list[str] = field(default_factory=list)
    # Whether the hub may read the profile: None until the person is asked on Microsoft's page, where `answer` is what they say.
    agreed: bool | None = None
    answer: bool = True
    # What a visit without a page is told where nobody has agreed yet, and what comes back from the page after a no.
    not_agreed: tuple[str, int] = ("interaction_required", 65001)
    said_no: tuple[str, int] = ("access_denied", 65004)
    photo: bytes | None = None
    # A picture only the directory has: no sizes to choose from.
    photo_sizes: bool = True
    photo_status: int = 200
    photo_seconds: float = 0
    token_seconds: float = 0
    # What Graph was asked for, and the hints that came with the visits for it.
    photo_requests: list[str] = field(default_factory=list)
    hints: list[str | None] = field(default_factory=list)
    key_requests: int = 0
    token_requests: int = 0
    _codes: dict[str, dict[str, str]] = field(default_factory=dict)
    _tokens: set[str] = field(default_factory=set)

    def client(self) -> httpx2.AsyncClient:
        return httpx2.AsyncClient(transport=httpx2.ASGITransport(self.app))

    @property
    def app(self) -> Starlette:
        base = "/{tenant}"
        return Starlette(
            routes=[
                Route(f"{base}/oauth2/v2.0/authorize", self._authorize),
                Route(f"{base}/oauth2/v2.0/token", self._token, methods=["POST"]),
                Route(f"{base}/discovery/v2.0/keys", self._keys),
                Route("/v1.0/me/photos/240x240/$value", self._photo),
                Route("/v1.0/me/photo/$value", self._photo),
            ]
        )

    async def _authorize(self, request: Request) -> Response:
        """The person signs in at once."""
        query = dict(request.query_params)
        assert request.path_params["tenant"] == TENANT and query["client_id"] == CLIENT_ID
        assert (query["response_type"], query["code_challenge_method"]) == ("code", "S256")
        scope = set(query["scope"].split())
        assert scope in (SIGN_IN, PICTURE) and query["nonce"] and query["state"]
        silent = query.get("prompt") == "none"
        self.prompts.append(query.get("prompt", ""))

        def refuse(error: str, number: int) -> Response:
            why = {"error": error, "error_description": f"AADSTS{number}: ann@example.com did not get there."}
            return RedirectResponse(f"{query['redirect_uri']}?{urlencode({**why, 'state': query['state']})}", 302)

        if silent and not self.session:
            # Microsoft shows no page and says why it would have to.
            return refuse(self.silent_error, 50058)
        if scope == PICTURE:
            self.hints.append(query.get("login_hint"))
            if not self.agreed:
                if silent:
                    return refuse(*self.not_agreed)
                self.agreed = self.answer
                if not self.agreed:
                    return refuse(*self.said_no)
        code = secrets.token_urlsafe(24)
        self._codes[code] = query
        return RedirectResponse(f"{query['redirect_uri']}?{urlencode({'code': code, 'state': query['state']})}", 302)

    async def _token(self, request: Request) -> Response:
        await asyncio.sleep(self.token_seconds)
        self.token_requests += 1
        if self.down:
            return PlainTextResponse("Service unavailable", 503)
        form = {name: str(value) for name, value in (await request.form()).items()}
        assert request.headers["content-type"] == "application/x-www-form-urlencoded"
        if refused := self._check_client(form, str(request.url)):
            return refused
        asked = self._codes.pop(form["code"], None)
        if asked is None:
            return _refuse(400, "invalid_grant", 54005, "The code was already redeemed by ann@example.com.")
        if form["redirect_uri"] != asked["redirect_uri"] or form["grant_type"] != "authorization_code":
            return _refuse(400, "invalid_grant", 500112, "The reply address does not match.")
        if b64(hashlib.sha256(form["code_verifier"].encode()).digest()) != asked["code_challenge"]:
            return _refuse(400, "invalid_grant", 501481, "The code_verifier does not match the code_challenge.")
        assert set(form.get("scope", asked["scope"]).split()) == set(asked["scope"].split())
        token = "graph-token-" + secrets.token_urlsafe(24)
        if set(asked["scope"].split()) == PICTURE:
            self._tokens.add(token)
        body = {"token_type": "Bearer", "scope": "openid", "expires_in": 3600, "access_token": token}
        return JSONResponse(body | {"id_token": self._id_token(asked)})

    async def _photo(self, request: Request) -> Response:
        self.photo_requests.append(request.url.path)
        assert request.url.hostname == "graph.microsoft.com"
        await asyncio.sleep(self.photo_seconds)
        if request.headers.get("authorization", "").removeprefix("Bearer ") not in self._tokens:
            return JSONResponse({"error": {"code": "InvalidAuthenticationToken"}}, 401)
        if self.photo_status != 200:
            return JSONResponse({"error": {"code": "Refused", "message": "ann@example.com"}}, self.photo_status)
        if self.photo is None or ("240x240" in request.url.path and not self.photo_sizes):
            return JSONResponse({"error": {"code": "ImageNotFound"}}, 404)
        return Response(self.photo, media_type="image/jpeg")

    def _check_client(self, form: dict[str, str], token_url: str) -> Response | None:
        if self.certificate is None:
            good = form.get("client_secret") == self.secret and "client_assertion" not in form
            return None if good else _refuse(401, "invalid_client", 7000215, "Invalid client secret provided.")
        assert form["client_assertion_type"] == "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"
        assert "client_secret" not in form
        public = self.certificate.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
        )
        token = jwt.decode(form["client_assertion"], RSAKey.import_key(public), algorithms=["PS256"])
        assert token.header["x5t#S256"] == b64(self.certificate.fingerprint(hashes.SHA256()))
        claims = token.claims
        assert claims["iss"] == claims["sub"] == CLIENT_ID and claims["jti"]
        assert claims["aud"] == token_url == f"{HOST}/{TENANT}/oauth2/v2.0/token"
        assert claims["nbf"] <= time.time() < claims["exp"] <= time.time() + 600
        return None

    def _id_token(self, asked: dict[str, str]) -> str:
        # The hub's clock, which a test may have moved.
        now = int(clock.now().timestamp())
        claims = {
            "aud": CLIENT_ID,
            "iss": f"{HOST}/{TENANT}/v2.0",
            "iat": now,
            "nbf": now,
            "exp": now + 3600,
            "nonce": asked["nonce"],
            "sub": "pairwise-subject",
            "tid": TENANT,
            "ver": "2.0",
            **self.account,
            **self.claims,
        }
        key = OctKey.import_key(b"x" * 32) if self.algorithm == "HS256" else signing_key(self.signer)
        claims = {name: value for name, value in claims.items() if value is not None}
        return jwt.encode({"typ": "JWT", "alg": self.algorithm, "kid": self.kid}, claims, key, algorithms=[self.algorithm])

    async def _keys(self, _: Request) -> Response:
        self.key_requests += 1
        # As Microsoft publishes them: without `alg`, with fields of its own.
        extra = {"use": "sig", "x5t": "abc", "cloud_instance_name": "microsoftonline.com", "issuer": f"{HOST}/{TENANT}/v2.0"}
        keys = [{**signing_key(name).as_dict(private=False), "kid": name, **extra} for name in self.published]
        return JSONResponse({"keys": keys})


def _refuse(status: int, error: str, number: int, text: str) -> Response:
    return JSONResponse({"error": error, "error_description": f"AADSTS{number}: {text}", "error_codes": [number]}, status)
