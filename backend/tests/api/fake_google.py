"""An OpenID provider that behaves like Google, for a web client. Used like fake_microsoft.py. `photo` is what lies at PHOTO, the
address that an ID token names as `picture` when `account` or `claims` says so."""

import hashlib
import secrets
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlencode

from joserfc import jwt
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, RedirectResponse, Response
from starlette.routing import Route

from app import clock
from tests.api.fake_microsoft import b64, signing_key

CLIENT_ID = "123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com"
SECRET = "GOCSPX-secret-for-tests"
ISSUER = "https://accounts.google.com"
PHOTO = "https://lh3.googleusercontent.com/a/ACg8ocK-ann=s96-c"
AUTHORIZE = f"{ISSUER}/o/oauth2/v2/auth"


def person(email: str, name: str = "Some One", **more: Any) -> dict[str, Any]:
    """`hd` for an account of a Workspace. The number of an account has nothing to do with its address."""
    sub = "1" + str(int(hashlib.sha256(email.encode()).hexdigest(), 16))[:20]
    return {"sub": sub, "email": email, "email_verified": True, "name": name, **more}


@dataclass
class FakeGoogle:
    account: dict[str, Any] = field(default_factory=lambda: person("ann@example.com", "Ann Lee", hd="example.com"))
    claims: dict[str, Any] = field(default_factory=dict)
    signer: str = "google-1"
    # A `prompt=none` request without a live session comes back with `silent_error`.
    session: bool = True
    silent_error: str = "interaction_required"
    # What its page was asked for, newest last.
    asked: list[dict[str, str]] = field(default_factory=list)
    token_requests: int = 0
    photo: bytes = b""
    photo_status: int = 200
    photo_requests: list[str] = field(default_factory=list)
    _codes: dict[str, dict[str, str]] = field(default_factory=dict)

    @property
    def app(self) -> Starlette:
        return Starlette(
            routes=[
                Route("/o/oauth2/v2/auth", self._authorize),
                Route("/token", self._token, methods=["POST"]),
                Route("/oauth2/v3/certs", self._keys),
                Route("/a/{name}", self._photo),
            ]
        )

    async def _authorize(self, request: Request) -> Response:
        query = dict(request.query_params)
        assert request.url.hostname == "accounts.google.com" and query["client_id"] == CLIENT_ID
        assert (query["response_type"], query["code_challenge_method"]) == ("code", "S256")
        assert set(query["scope"].split()) in ({"openid", "profile", "email"}, {"openid", "profile"})
        assert query["nonce"] and query["state"]
        # Google refuses a parameter that it does not know.
        known = {"client_id", "response_type", "redirect_uri", "scope", "state", "nonce", "code_challenge", "prompt"}
        assert query.keys() <= known | {"code_challenge_method", "login_hint"}
        self.asked.append(query)
        answer = {"state": query["state"], "iss": ISSUER}
        if query.get("prompt") == "none" and not self.session:
            return RedirectResponse(f"{query['redirect_uri']}?{urlencode({'error': self.silent_error, **answer})}", 302)
        code = f"4/{secrets.token_urlsafe(24)}"
        self._codes[code] = query
        return RedirectResponse(f"{query['redirect_uri']}?{urlencode({'code': code, 'scope': 'email openid', **answer})}", 302)

    async def _token(self, request: Request) -> Response:
        self.token_requests += 1
        assert request.url.hostname == "oauth2.googleapis.com"
        form = {name: str(value) for name, value in (await request.form()).items()}
        if (form["client_id"], form.get("client_secret")) != (CLIENT_ID, SECRET):
            return JSONResponse({"error": "invalid_client", "error_description": "The provided client secret is invalid."}, 401)
        asked = self._codes.pop(form["code"], None)
        same = asked and form["redirect_uri"] == asked["redirect_uri"] and form["grant_type"] == "authorization_code"
        if not asked or not same or b64(hashlib.sha256(form["code_verifier"].encode()).digest()) != asked["code_challenge"]:
            return JSONResponse({"error": "invalid_grant", "error_description": "Bad Request"}, 400)
        return JSONResponse({"access_token": "x", "expires_in": 3599, "scope": "openid", "id_token": self._id_token(asked)})

    def _id_token(self, asked: dict[str, str]) -> str:
        now = int(clock.now().timestamp())
        own = {"iss": ISSUER, "azp": CLIENT_ID, "aud": CLIENT_ID, "iat": now, "exp": now + 3600, "nonce": asked["nonce"]}
        claims = {name: value for name, value in {**own, **self.account, **self.claims}.items() if value is not None}
        return jwt.encode(
            {"typ": "JWT", "alg": "RS256", "kid": "google-1"}, claims, signing_key(self.signer), algorithms=["RS256"]
        )

    async def _photo(self, request: Request) -> Response:
        self.photo_requests.append(str(request.url))
        assert "authorization" not in request.headers and "cookie" not in request.headers
        if self.photo_status == 302:
            # To a picture that is one: only who does not follow comes back without.
            self.photo_status = 200
            return RedirectResponse(PHOTO, 302)
        return Response(self.photo, self.photo_status, media_type="image/jpeg")

    async def _keys(self, request: Request) -> Response:
        assert request.url.hostname == "www.googleapis.com"
        key = signing_key("google-1").as_dict(private=False)
        return JSONResponse({"keys": [{**key, "kid": "google-1", "use": "sig", "alg": "RS256"}]})
