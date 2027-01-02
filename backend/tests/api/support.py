"""A signed-in browser for tests, the open event stream of one, and the application in a real server."""

import asyncio
import json
import os
import re
import socket
import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from uuid import UUID

import httpx2
from fastapi import FastAPI

from tests.api import contract
from tests.support import has_no_han

BACKEND = Path(__file__).parents[2]
# Routes of section 8 that the page does not call, with the type they answer.
NOT_CALLED = {
    ("GET", "/groups"): "List<GroupOut>",
    ("GET", "/joins"): "List<JoinOut>",
    ("GET", "/questions"): "List<QuestionOut>",
}
# Taken, but not done yet: 202 without a body.
ACCEPTED = {
    ("POST", "/admin/backup/run"),
    ("POST", "/launchers/{launcher_id}/restore"),
    ("POST", "/launchers/{launcher_id}/start"),
    ("POST", "/runs/{run_id}/stop"),
}


def cookie_name(base_url: str) -> str:
    return "__Host-anser_session" if base_url.startswith("https://") else "anser_session"


def check_answer(method: str, path: str, response: httpx2.Response) -> None:
    """Every answer a test gets is held against what the page expects of that call: tests/api/contract.py."""
    route = contract.expected(method, path)
    wanted = route.type if route else NOT_CALLED.get((method, path))
    assert route or wanted, f"{method} {path}: neither called by the page nor listed in NOT_CALLED"
    if wanted is None:
        later = any(m == method and re.fullmatch(re.sub(r"\{\w+\}", "[^/]+", p), path) for m, p in ACCEPTED)
        status = 202 if later else 204
        assert (response.status_code, response.content) == (status, b""), f"{method} {path}: the page expects no content"
        return
    problems = contract.types().problems(wanted, response.json())
    assert not problems, f"{method} {path} is not {wanted}:\n" + "\n".join(problems[:20])


def check_refusal(error: Any, *, for_page: bool = True) -> None:
    """A code, facts under their declared names, and an English sentence: the page words the code itself (section 15).

    `for_page`: a code the page has a text for, in both its languages (`ERROR_CODES` of types.ts).
    """
    problems = contract.types().problems("ErrorOut", error)
    assert not problems, "a refusal is not ErrorOut:\n" + "\n".join(problems[:20])
    # The hub's own words. A sentence that repeats what was typed would hold that too: no test types Chinese into one.
    assert error["message"].strip() and has_no_han(error["message"]), error
    if for_page:
        assert error["code"] in contract.types().constants["ERROR_CODES"], error


class Browser:
    """Calls return the JSON body. A status that is not 2xx fails the test, unless it is asked for with `refused`."""

    def __init__(self, app: FastAPI, token: str | None = None, *, base_url: str = "http://localhost:8000", ip: str = "10.0.0.1"):
        self.http = httpx2.AsyncClient(
            transport=httpx2.ASGITransport(app, client=(ip, 5000)),
            base_url=base_url,
            headers={"X-Anser": "1"},
        )
        # As the cookie jar calls a host without a dot; else a new cookie would not replace this one.
        host = self.http.base_url.host
        self._domain = host if "." in host else f"{host}.local"
        self.cookie = cookie_name(base_url)
        if token:
            self.set_cookie(self.cookie, token)
        self.app = app
        self.ip = ip
        self.id: UUID | None = None

    def set_cookie(self, name: str, value: str) -> None:
        self.http.cookies.set(name, value, domain=self._domain)

    @property
    def token(self) -> str | None:
        return self.http.cookies.get(self.cookie)

    async def call(self, method: str, path: str, body: object = None, **query: object) -> httpx2.Response:
        params = {name.rstrip("_"): str(value) for name, value in query.items()}
        # Bytes as they are: the picture of a group.
        sent: dict[str, Any] = {} if body is None else {"content": body} if isinstance(body, bytes) else {"json": body}
        response = await self.http.request(method, f"/api{path}", params=params, **sent)
        # Every refusal a test meets, asked for or not: a code only the backend knows must not reach a page unnoticed.
        if response.status_code >= 400 and path != "/agent/wake":
            assert set(response.json()) == {"error"}, response.text
            check_refusal(response.json()["error"])
        return response

    async def _ok(self, method: str, path: str, body: object = None, **query: object) -> Any:
        response = await self.call(method, path, body, **query)
        assert response.is_success, (response.status_code, response.text)
        assert response.headers["cache-control"] == "no-store"
        check_answer(method, path, response)
        return response.json() if response.content else None

    async def get(self, path: str, **query: object) -> Any:
        return await self._ok("GET", path, **query)

    async def post(self, path: str, body: object = None) -> Any:
        return await self._ok("POST", path, body)

    async def put(self, path: str, body: object) -> None:
        await self._ok("PUT", path, body)

    async def patch(self, path: str, body: object) -> None:
        await self._ok("PATCH", path, body)

    async def delete(self, path: str, **query: object) -> None:
        await self._ok("DELETE", path, **query)

    async def who_stays(self, gid: str) -> dict[str, object]:
        """What the owner of a public group reads before making it private, as the page sends it."""
        found = await self.get(f"/groups/{gid}")
        guests = {one["id"]: one["owner"]["id"] for one in found["members"] if one["id"] in found["guests"]}
        invited = [one["id"] for one in found["invited"]]
        return {"people": [one["id"] for one in found["people"]], "guests": guests, "invited": invited}

    async def make_private(self, gid: str) -> None:
        await self.patch(f"/groups/{gid}", {"public": False, "stay": await self.who_stays(gid)})

    async def refused(self, status: int, code: str, method: str, path: str, body: object = None, **query: object) -> Any:
        """The error object."""
        response = await self.call(method, path, body, **query)
        assert set(response.json()) == {"error"}, response.text
        error = response.json()["error"]
        assert (response.status_code, error["code"]) == (status, code), response.text
        assert response.headers["cache-control"] == "no-store"
        check_refusal(error, for_page=path != "/agent/wake")
        return error

    @asynccontextmanager
    async def events(self) -> AsyncIterator["Stream"]:
        """`httpx2.ASGITransport` waits for the end of a response, so this one talks to the application itself."""
        stream = Stream(self.app, self.token, self.cookie)
        try:
            yield stream
        finally:
            stream.leave.set()
            await asyncio.wait_for(stream.task, 5)


class Stream:
    def __init__(self, app: FastAPI, token: str | None, cookie: str = "anser_session") -> None:
        self.leave = asyncio.Event()
        # Takes nothing any more, as a connection with a full buffer.
        self.stuck = False
        self.status: int | None = None
        self.headers: dict[str, str] = {}
        self._chunks: asyncio.Queue[str | None] = asyncio.Queue()
        sent = [(b"cookie", f"{cookie}={token}".encode())] if token else []
        scope = {
            "type": "http",
            "asgi": {"version": "3.0", "spec_version": "2.3"},
            "http_version": "1.1",
            "method": "GET",
            "scheme": "http",
            "path": "/api/events",
            "raw_path": b"/api/events",
            "root_path": "",
            "query_string": b"",
            "headers": [(b"host", b"localhost"), *sent],
            "client": ("10.0.0.1", 5000),
            "server": ("localhost", 8000),
        }
        self.task = asyncio.create_task(app(scope, self._receive, self._send))

    async def _receive(self) -> dict[str, Any]:
        await self.leave.wait()
        return {"type": "http.disconnect"}

    async def _send(self, message: Any) -> None:
        if message["type"] == "http.response.start":
            self.status = message["status"]
            self.headers = {k.decode(): v.decode() for k, v in message["headers"]}
            return
        if self.stuck:
            await asyncio.Event().wait()
        if body := message.get("body"):
            self._chunks.put_nowait(body.decode())
        if not message.get("more_body"):
            self._chunks.put_nowait(None)

    async def chunk(self, seconds: float = 5) -> str | None:
        """None: the server ended the stream."""
        return await asyncio.wait_for(self._chunks.get(), seconds)

    async def hint(self, seconds: float = 5) -> tuple[str, dict[str, str]] | None:
        """The next event, as the page reads it; comments are skipped, and do not extend the time."""
        async with asyncio.timeout(seconds):
            while (chunk := await self._chunks.get()) is not None:
                if not chunk.startswith(":"):
                    event, data, *rest = chunk.split("\n")
                    assert rest == ["", ""] and event.startswith("event: ") and data.startswith("data: ")
                    kind, fields = event.removeprefix("event: "), json.loads(data.removeprefix("data: "))
                    problems = contract.types().problems("Hint", {"type": kind, **fields})
                    assert not problems, problems
                    return kind, fields
        return None

    async def quiet(self, seconds: float = 0.3) -> bool:
        try:
            await self.hint(seconds)
        except TimeoutError:
            return True
        return False


def path_of(url: str) -> str:
    """For the client: path and query of an address of ours."""
    parts = httpx2.URL(url)
    return parts.raw_path.decode()


def query_of(url: str) -> dict[str, str]:
    return dict(httpx2.URL(url).params)


class Server:
    """`uvicorn` with the application and its web API (tests/api/served.py), on a port of its own."""

    def __init__(self) -> None:
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            self.port = probe.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}"

    async def start(self, *options: str) -> None:
        command = [sys.executable, "-m", "uvicorn", "--factory", "tests.api.served:build", "--port", str(self.port)]
        self.process = await asyncio.create_subprocess_exec(
            *command,
            "--no-access-log",
            "--timeout-graceful-shutdown",
            "10",
            *options,
            cwd=BACKEND,
            env=os.environ,
            stderr=asyncio.subprocess.PIPE,
        )
        async with httpx2.AsyncClient() as client:
            for _ in range(100):
                try:
                    if (await client.get(f"{self.url}/healthz")).status_code == 200:
                        return
                except httpx2.TransportError:
                    pass
                await asyncio.sleep(0.1)
        raise AssertionError("the server did not start")

    async def stop(self) -> None:
        if self.process.returncode is None:
            self.process.kill()
            await self.process.wait()
