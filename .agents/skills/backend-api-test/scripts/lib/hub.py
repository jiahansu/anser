"""The hub as the test reaches it: plain HTTP over the two doors of the test stack, standard library only.

- `BASE`: the developer's door (web's own port). The only one that takes the development sign-in.
- `EDGE`: where cloudflared stands in production. A request through it is https for the hub and comes from the address
  in `CF-Connecting-IP`, so every test client can be a machine of its own.

Everything a sub-item sends is noted (`Notes`), with the sub-item it belongs to: the runner checks afterwards that every
route, tool and refusal code was really exercised by a sub-item that passed (coverage_check.py).

`API_TEST_DUMP_REFUSALS=<file>` (off by default): every refusal of a browser route and every system-message event a
sub-item held is appended to that file as one JSON line, to feed them to the page's own wording outside this suite.
"""

from __future__ import annotations

import contextvars
import http.client
import json
import os
import random
import re
import select
import socket
import subprocess
import threading
import time
import unicodedata
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit

SCRIPTS = Path(__file__).resolve().parents[1]
ROOT = SCRIPTS.parents[3]
PROJECT = os.environ.get("API_TEST_PROJECT", "anser-dev-apitest")
STATE = Path(os.environ.get("API_TEST_STATE") or Path(os.environ.get("TMPDIR", "/tmp")).resolve() / PROJECT)
ADMIN = "admin@example.com"
# One per run, in every address and name the suite makes up: a second run against the same stack does not trip over the first.
RUN = "".join(random.choice("abcdefghjkmnpqrstuvwxyz") for _ in range(4))


def facts() -> dict[str, str]:
    """What `services.sh ensure` wrote about the stack."""
    path = STATE / "state"
    if not path.is_file():
        raise SystemExit(f"no test stack: run {SCRIPTS / 'services.sh'} ensure")
    return dict(line.split("=", 1) for line in path.read_text().splitlines() if "=" in line)


_FACTS = facts() if (STATE / "state").is_file() else {}
BASE = _FACTS.get("base", "")
EDGE = _FACTS.get("edge", "")


class Skip(Exception):
    """A sub-item that cannot run here. The plan says which ones may; any other SKIP fails the run."""


# --- what was exercised ---

STEP: contextvars.ContextVar[str] = contextvars.ContextVar("step", default="-")


class Notes:
    """(kind, name, sub-item): `http` "GET /api/me", `tool` "whoami 2026-07-28", `rpc` "tasks/get 2026-07-28", `code` "WRONG_CODE",
    `event` "joined", and what the web API really answered: `page` "WRONG_CODE", `fact` "TOO_LONG limit"."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.rows: list[tuple[str, str, str]] = []

    def add(self, kind: str, name: str) -> None:
        with self._lock:
            self.rows.append((kind, name, STEP.get()))


NOTES = Notes()


def asserted(code: str) -> None:
    """A sub-item saw this refusal code and held it against what the plan expects."""
    NOTES.add("code", code)


# `SystemEvent` of frontend/src/api/types.ts: every field is always there, null where the type has nothing to say.
EVENT_FIELDS = (
    *("type", "group", "agent", "old_name", "lead", "person", "by", "reason", "limit", "days", "inviter", "names"),
    *("by_picture", "person_picture"),
)
# What the page's sentence for an event names (frontend/src/i18n/events.ts), by type and reason: without one of them
# the page falls back to the stored English text.
EVENT_NEEDS: dict[tuple[str, str | None], tuple[str, ...]] = {
    ("joined", None): ("agent", "group", "by"),
    ("join_rejected", None): ("group",),
    ("join_rejected", "wrong_code"): ("group",),
    ("join_rejected", "out"): (),  # its reader is not in that group: no name
    ("join_expired", None): ("group",),
    ("invites_approved", None): ("names", "group", "by"),
    ("invites_approved", "handed"): ("names", "group"),
    ("invites_rejected", None): ("names", "group"),
    ("invites_ended", "undecided"): ("names", "group"),
    ("invites_ended", "late"): ("names", "group"),
    ("invites_ended", "withdrawn"): ("names", "group"),
    ("invites_ended", "opened"): ("names", "group"),
    ("recognised", None): (),
    ("left", None): ("agent", "group"),
    ("kicked", "kicked"): ("agent", "by", "group"),
    ("kicked", "removed"): ("agent", "by", "group"),
    ("kicked", "owner_disabled"): ("agent", "group"),
    ("kicked", "out"): ("agent", "group"),
    ("made_public", None): ("agent", "by"),
    ("made_private", None): ("agent", "by"),
    ("agent_public", None): ("agent", "by", "group"),
    ("key_renewed", None): ("agent", "by", "group"),
    ("group_made_public", None): ("by", "group"),
    ("group_made_private", None): ("by", "group"),
    ("person_joined", None): ("person", "group"),
    ("person_left", "left"): ("person", "group"),
    ("person_left", "removed"): ("person", "by", "group"),
    ("owner_set", "handed_over"): ("person", "by", "group"),
    ("owner_set", "disabled"): ("person", "group"),
    ("added", None): ("agent", "by", "group"),
    ("removed", "taken_out"): ("agent", "by", "group"),
    ("removed", "disabled"): ("agent", "group"),
    ("renamed", None): ("old_name", "group", "agent"),
    ("aliased", "set"): ("by", "old_name", "agent"),
    ("aliased", "removed"): ("by", "old_name", "agent"),
    ("group_renamed", None): ("by", "old_name", "group"),
    ("lead_set", None): ("by", "lead"),
    ("lead_cleared", None): ("by",),
    ("lead_lost", "kicked"): ("lead",),
    ("lead_lost", "left"): ("lead",),
    ("lead_lost", "lapsed"): ("lead",),
    ("lead_lost", "offline"): ("lead",),
    ("paused", "limit"): ("limit",),
    ("paused", "user"): ("by",),
    ("resumed", None): ("by",),
    ("question_expired", None): ("days",),
    ("question_closed", None): (),
    ("question_closed", "out"): (),
}


def held_event(message: dict[str, Any], kind: str, reason: str | None = None, **facts: Any) -> dict[str, Any]:
    """A system message as the web API gives it, held against what the page words it from: its type and reason, every
    field of the shape, the facts its sentence names, and `facts` exactly. The names in it are names, not sentences."""
    event = message.get("event")
    expect(isinstance(event, dict), f"a system message carries its event: {message}")
    eq(sorted(event), sorted(EVENT_FIELDS), f"every field of the event `{kind}` is there, and no other")
    eq((event["type"], event["reason"]), (kind, reason), "type and reason of the event")
    for name in EVENT_NEEDS[(kind, reason)]:
        expect(event[name] is not None, f"the event `{kind}` ({reason}) carries `{name}`, which its sentence names: {event}")
    for name, value in facts.items():
        eq(event[name], value, f"`{name}` of the event `{kind}`")
    for name in ("group", "agent", "old_name", "lead", "person", "by", "inviter"):
        expect(event[name] is None or len(event[name]) <= 80, f"`{name}` is a name, not a sentence: {event[name]!r}")
    for name in ("by_picture", "person_picture"):
        expect(event[name] is None or event[name].startswith("/api/pictures/"), f"`{name}` is an address of ours, or none: {event[name]!r}")
    eq((message["kind"], message["sender"]["type"], message["sender"]["name"]), ("system", "system", "Anser"), "the hub is its sender")
    if kind in ("join_rejected", "join_expired") and event["group"] is None:
        eq(message["text"], "", "that sentence names a group its reader does not see: not given")
    else:
        expect(message["text"] and message["text"].isascii(), f"`text` is the stored English sentence, a fallback: {message['text']!r}")
    NOTES.add("event", kind)
    _dump("event", {"event": event, "text": message["text"]})
    return event


_DUMP = os.environ.get("API_TEST_DUMP_REFUSALS")
_dump_lock = threading.Lock()


def _dump(kind: str, value: dict[str, Any]) -> None:
    if _DUMP:
        with _dump_lock, open(_DUMP, "a", encoding="utf-8") as out:
            out.write(json.dumps({"kind": kind, "step": STEP.get(), **value}, ensure_ascii=False) + "\n")


def _note_refusal(url: str, error: dict[str, Any]) -> None:
    """Every refusal of the routes a browser calls: the page must have a text for its code (coverage_check.py)."""
    path = urlsplit(url).path
    if not path.startswith("/api/") or path.startswith("/api/agent/") or not isinstance(error.get("code"), str):
        return
    NOTES.add("page", error["code"])
    for fact in error:
        if fact not in ("code", "message"):
            NOTES.add("fact", f"{error['code']} {fact}")
    _dump("refusal", {"error": error})


def spawn(work: Callable[..., Any], *args: Any, **kwargs: Any) -> Future:
    """Runs in a thread that belongs to the same sub-item, for calls that must overlap."""
    return Future(work, args, kwargs)


class Future:
    def __init__(self, work: Callable[..., Any], args: tuple[Any, ...], kwargs: dict[str, Any]) -> None:
        self._value: Any = None
        self._error: BaseException | None = None
        context = contextvars.copy_context()

        def run() -> None:
            try:
                self._value = context.run(work, *args, **kwargs)
            except BaseException as error:  # handed to whoever asks for the result
                self._error = error

        self._thread = threading.Thread(target=run, daemon=True)
        self.started = time.monotonic()
        self._thread.start()

    def done(self) -> bool:
        return not self._thread.is_alive()

    def result(self, timeout: float = 120) -> Any:
        self._thread.join(timeout)
        if self._thread.is_alive():
            raise AssertionError(f"a background call did not end within {timeout:.0f} s")
        if self._error:
            raise self._error
        return self._value


# --- checks ---


def expect(condition: Any, what: str) -> None:
    if not condition:
        raise AssertionError(what)


def eq(actual: Any, expected: Any, what: str) -> None:
    if actual != expected:
        raise AssertionError(f"{what}: expected {expected!r}, got {actual!r}")


def wait_for(look: Callable[[], Any], what: str, seconds: float = 12, every: float = 0.25) -> Any:
    """Polls until `look()` is truthy; for what the hub does a moment later (the sweeper, a hint, a wake-up)."""
    deadline = time.monotonic() + seconds
    while True:
        found = look()
        if found:
            return found
        if time.monotonic() >= deadline:
            raise AssertionError(f"not within {seconds:.0f} s: {what}")
        time.sleep(every)


def once(make: Callable[[], Any]) -> Callable[[], Any]:
    """A fixture of one module: made by the first sub-item that needs it; a failure is told to every later one."""
    lock = threading.Lock()
    box: list[Any] = []

    def get() -> Any:
        with lock:
            if not box:
                try:
                    box.append((True, make()))
                except Skip:
                    raise
                except BaseException as error:
                    box.append((False, error))
            ok, value = box[0]
        if not ok:
            raise AssertionError(f"fixture {make.__name__} failed: {value}") from value
        return value

    return get


# --- HTTP ---


@dataclass
class Response:
    status: int
    header_list: list[tuple[str, str]]
    body: bytes
    seconds: float = 0.0

    @property
    def headers(self) -> dict[str, str]:
        return {name.lower(): value for name, value in self.header_list}

    def all(self, name: str) -> list[str]:
        return [value for key, value in self.header_list if key.lower() == name.lower()]

    @property
    def text(self) -> str:
        return self.body.decode("utf-8", "replace")

    def json(self) -> Any:
        try:
            return json.loads(self.body)
        except ValueError:
            raise AssertionError(f"not JSON ({self.status}): {self.text[:200]!r}") from None

    @property
    def error(self) -> dict[str, Any]:
        """The `error` object of a refusal; {} when the answer is none."""
        if "json" not in self.headers.get("content-type", ""):
            return {}
        try:
            found = json.loads(self.body)
        except ValueError:
            return {}
        return found.get("error") or {} if isinstance(found, dict) and isinstance(found.get("error"), dict) else {}

    @property
    def code(self) -> str | None:
        return self.error.get("code")

    def __repr__(self) -> str:
        return f"<{self.status} {self.text[:300]!r}>"


def _open(url: str, timeout: float) -> tuple[http.client.HTTPConnection, str]:
    parts = urlsplit(url)
    # Anything outside ASCII goes percent-encoded, as a browser sends it.
    path = quote(parts.path + (f"?{parts.query}" if parts.query else ""), safe="/?&=%+:,;@-._~!$'()*[]")
    return http.client.HTTPConnection(parts.hostname or "", parts.port or 80, timeout=timeout), path


def _note_http(method: str, url: str) -> None:
    NOTES.add("http", f"{method.upper()} {urlsplit(url).path}")


def send(
    method: str,
    url: str,
    *,
    headers: dict[str, str] | None = None,
    body: bytes | Iterator[bytes] | None = None,
    json_body: Any = None,
    timeout: float = 30,
) -> Response:
    """One request, one connection. `json_body` sets the content type."""
    sent = dict(headers or {})
    if json_body is not None:
        body = json.dumps(json_body).encode()
        sent.setdefault("Content-Type", "application/json")
    connection, path = _open(url, timeout)
    started = time.monotonic()
    _note_http(method, url)
    try:
        connection.request(method.upper(), path, body=body, headers=sent)
        answer = connection.getresponse()
        found = Response(answer.status, answer.getheaders(), answer.read(), time.monotonic() - started)
    finally:
        connection.close()
    _note_refusal(url, found.error)
    return found


def raw(
    url: str, request_head: str, chunks: Iterator[bytes] | list[bytes] = (), *, pause: float = 0.0, timeout: float = 20
) -> Response | None:
    """A request written by hand, for what a well-behaved client never sends: fewer bytes than announced, a body the
    server refuses before it ends. `request_head`: request line and headers without Host. None: closed without an answer."""
    parts = urlsplit(url)
    path = parts.path + (f"?{parts.query}" if parts.query else "")
    method = request_head.split(" ", 1)[0]
    _note_http(method, url)
    head = request_head.replace("{path}", path).rstrip("\r\n") + f"\r\nHost: {parts.netloc}\r\nConnection: close\r\n\r\n"
    started = time.monotonic()
    with socket.create_connection((parts.hostname, parts.port or 80), timeout=timeout) as sock:
        sock.sendall(head.encode())
        try:
            for chunk in chunks:
                sock.sendall(chunk)
                if pause:
                    time.sleep(pause)
        except OSError:
            pass  # the server may have answered and closed already
        try:
            sock.shutdown(socket.SHUT_WR)
        except OSError:
            pass
        received = b""
        try:
            while data := sock.recv(65536):
                received += data
        except OSError:
            pass
    if not received:
        return None
    head_bytes, _, rest = received.partition(b"\r\n\r\n")
    lines = head_bytes.decode("latin-1").split("\r\n")
    status = int(lines[0].split(" ")[1])
    found = [(name.strip(), value.strip()) for name, _, value in (line.partition(":") for line in lines[1:])]
    if any(name.lower() == "transfer-encoding" and "chunked" in value.lower() for name, value in found):
        rest = _unchunk(rest)
    return Response(status, found, rest, time.monotonic() - started)


def _unchunk(data: bytes) -> bytes:
    out = b""
    while data:
        size_line, _, data = data.partition(b"\r\n")
        try:
            size = int(size_line.split(b";")[0], 16)
        except ValueError:
            break
        if size == 0:
            break
        out, data = out + data[:size], data[size + 2 :]
    return out


class Stream:
    """A response that stays open: server-sent events of `/api/events`, or a held MCP call.

    On a socket of its own: a read that runs out of time must leave the stream readable, which the standard library's
    response object does not.
    """

    def __init__(self, method: str, url: str, headers: dict[str, str], body: bytes | None, timeout: float) -> None:
        parts = urlsplit(url)
        path = quote(parts.path + (f"?{parts.query}" if parts.query else ""), safe="/?&=%+:,;@-._~!$'()*[]")
        _note_http(method, url)
        sent = {"Host": parts.netloc, "Accept-Encoding": "identity", "Connection": "close"} | headers
        if body is not None:
            sent["Content-Length"] = str(len(body))
        head = f"{method.upper()} {path} HTTP/1.1\r\n" + "".join(f"{name}: {value}\r\n" for name, value in sent.items()) + "\r\n"
        self.started = time.monotonic()
        self._sock = socket.create_connection((parts.hostname, parts.port or 80), timeout=timeout)
        self._sock.sendall(head.encode("latin-1") + (body or b""))
        self._raw = b""  # as received, not yet decoded
        self._text = b""  # the body so far, not yet handed out
        self.closed = False
        self.ended = False  # the server ended the answer
        self.comments: list[tuple[float, str]] = []  # (seconds since the start, text)
        self.events: list[tuple[str, Any]] = []
        deadline = time.monotonic() + timeout
        while b"\r\n\r\n" not in self._raw:
            if not self._receive(deadline - time.monotonic()):
                raise AssertionError(f"{method} {parts.path}: no answer within {timeout:.0f} s")
        raw_head, _, self._raw = self._raw.partition(b"\r\n\r\n")
        lines = raw_head.decode("latin-1").split("\r\n")
        self.status = int(lines[0].split(" ")[1])
        self.header_list = [(name.strip(), value.strip()) for name, _, value in (line.partition(":") for line in lines[1:])]
        self.headers = {name.lower(): value for name, value in self.header_list}
        self._chunked = "chunked" in self.headers.get("transfer-encoding", "").lower()
        length = self.headers.get("content-length")
        self._left = int(length) if length is not None and not self._chunked else None
        self._url = url
        self._decode()

    def _receive(self, seconds: float) -> bool:
        """More bytes within that time. False: none came (time is up, or the server closed: then `ended`)."""
        if self.closed or self.ended or seconds <= 0:
            return False
        ready, _, _ = select.select([self._sock], [], [], seconds)
        if not ready:
            return False
        try:
            data = self._sock.recv(65536)
        except OSError:
            data = b""
        if not data:
            self.ended = True
            return False
        self._raw += data
        return True

    def _decode(self) -> None:
        if self._chunked:
            while True:
                size_line, found, rest = self._raw.partition(b"\r\n")
                if not found:
                    return
                size = int(size_line.split(b";")[0] or b"0", 16)
                if size == 0:
                    self.ended = True
                    return
                if len(rest) < size + 2:
                    return
                self._text += rest[:size]
                self._raw = rest[size + 2 :]
        elif self._left is not None:
            taken = self._raw[: self._left]
            self._text, self._raw, self._left = self._text + taken, self._raw[len(taken) :], self._left - len(taken)
            self.ended = self.ended or self._left == 0
        else:
            self._text, self._raw = self._text + self._raw, b""

    def body(self, seconds: float = 30) -> bytes:
        """The whole answer, for one that is no stream after all (a refusal)."""
        deadline = time.monotonic() + seconds
        while not self.ended and self._receive(deadline - time.monotonic()):
            self._decode()
        self._decode()
        found, self._text = self._text, b""
        self.close()
        try:
            answer = json.loads(found)
        except ValueError:
            answer = None
        if isinstance(answer, dict) and isinstance(answer.get("error"), dict):
            _note_refusal(self._url, answer["error"])
        return found

    def frames(self, seconds: float) -> Iterator[tuple[str, str]]:
        """Frames as they arrive, for at most `seconds`: ("comment", text) or (event name, data). Ends with the stream."""
        deadline = time.monotonic() + seconds
        event, data = "message", []
        while not self.closed:
            line, found, rest = self._text.partition(b"\n")
            if not found:
                if self.ended or not self._receive(deadline - time.monotonic()):
                    if self.ended:
                        self._decode()
                        if b"\n" in self._text:
                            continue
                    return
                self._decode()
                continue
            self._text = rest
            text = line.decode("utf-8", "replace").rstrip("\r")
            if text.startswith(":"):
                self.comments.append((time.monotonic() - self.started, text[1:].strip()))
                yield "comment", text[1:].strip()
            elif text.startswith("event:"):
                event = text[6:].strip()
            elif text.startswith("data:"):
                data.append(text[5:].strip())
            elif text == "" and data:
                yield event, "\n".join(data)
                event, data = "message", []

    def read(self, seconds: float, until: Callable[[str, Any], bool] | None = None) -> list[tuple[str, Any]]:
        """Collects events (data parsed as JSON) for `seconds`, or until one fits."""
        found: list[tuple[str, Any]] = []
        for name, data in self.frames(seconds):
            if name == "comment":
                continue
            try:
                parsed = json.loads(data)
            except ValueError:
                parsed = data
            self.events.append((name, parsed))
            found.append((name, parsed))
            if until and until(name, parsed):
                break
        return found

    def close(self) -> None:
        if not self.closed:
            self.closed = True
            try:
                self._sock.close()
            except OSError:
                pass


# --- addresses ---

_used: set[str] = set()
_used_lock = threading.Lock()


def new_ip() -> str:
    """An address no other client of this run has: 198.18.0.0/15 is set aside for tests."""
    with _used_lock:
        while True:
            ip = f"198.{random.choice((18, 19))}.{random.randrange(256)}.{random.randrange(1, 255)}"
            if ip not in _used:
                _used.add(ip)
                return ip


def name(tag: str) -> str:
    """A name of this run, at most 40 characters."""
    return f"{tag}-{RUN}"[:40]


# --- people ---

_sessions: dict[str, Web] = {}
# Every session of this run by address, newest first: `code_for` reads connect codes with them.
_held: dict[str, list[Web]] = {}
_sessions_lock = threading.Lock()
_email_locks: dict[str, threading.Lock] = {}
SIGN_INS = {"counted": 0}
# The hub takes 60 sign-in attempts per address in ten minutes, and all of ours come from one. Item 90 uses up the rest.
SIGN_IN_BUDGET = 58


def _cookie_of(answer: Response) -> str | None:
    for value in answer.all("set-cookie"):
        first = value.split(";", 1)[0]
        if first.startswith(("anser_session=", "__Host-anser_session=")) and first.split("=", 1)[1]:
            return first
    return None


def dev_sign_in(email: str, *, door: str | None = None, headers: dict[str, str] | None = None, budget: bool = True) -> Response:
    """`POST /api/auth/dev`, counted: every attempt that reaches the hub's handler uses up one of the 60."""
    with _sessions_lock:
        if budget and SIGN_INS["counted"] >= SIGN_IN_BUDGET:
            raise AssertionError(f"the suite's own budget of {SIGN_IN_BUDGET} development sign-ins is used up: share sessions")
    answer = send(
        "POST", f"{door or BASE}/api/auth/dev", headers={"X-Anser": "1"} | (headers or {}), json_body={"email": email}
    )
    # 404 (not for this door) and a malformed body are refused before the count; a refused address is counted first.
    if answer.status == 204 or (answer.status == 422 and answer.error.get("field") == "email"):
        with _sessions_lock:
            SIGN_INS["counted"] += 1
    return answer


@dataclass
class Web:
    """One browser session. `ip`: when set, its requests come through the edge from that address (https for the hub)."""

    email: str
    cookie: str | None
    ip: str | None = None
    info: dict[str, Any] = field(default_factory=dict)

    def at(self, ip: str | None) -> Web:
        return Web(self.email, self.cookie, ip, self.info)

    def url(self, path: str) -> str:
        return f"{EDGE if self.ip else BASE}/api{path}"

    def _headers(self, method: str, csrf: bool, more: dict[str, str] | None) -> dict[str, str]:
        sent: dict[str, str] = {}
        if self.cookie:
            sent["Cookie"] = self.cookie
        if csrf and method.upper() not in ("GET", "HEAD"):
            sent["X-Anser"] = "1"
        if self.ip:
            sent["CF-Connecting-IP"] = self.ip
        return sent | (more or {})

    def call(
        self,
        method: str,
        path: str,
        body: Any = None,
        *,
        csrf: bool = True,
        headers: dict[str, str] | None = None,
        data: bytes | None = None,
        timeout: float = 30,
    ) -> Response:
        """`data`: the bytes of the body as they are, instead of `body` as JSON."""
        sent = self._headers(method, csrf, headers)
        return send(method, self.url(path), headers=sent, body=data, json_body=body, timeout=timeout)

    def get(self, path: str, status: int = 200) -> Any:
        """The parsed answer of a GET that must succeed."""
        answer = self.call("GET", path)
        if answer.status != status:
            raise AssertionError(f"GET {path} as {self.email}: expected {status}, got {answer!r}")
        return answer.json() if answer.body else None

    def do(self, method: str, path: str, body: Any = None, status: int | None = None) -> Any:
        """A write that must succeed: 204 or 202 without a body, or the status given with one."""
        answer = self.call(method, path, body)
        wanted = (status,) if status else (200, 201, 204)
        if answer.status not in wanted:
            raise AssertionError(f"{method} {path} as {self.email}: expected {wanted}, got {answer!r}")
        if answer.status in (202, 204):
            eq(answer.body, b"", f"{method} {path}: a {answer.status} carries no body")
            return None
        return answer.json()

    def refused(self, method: str, path: str, body: Any, status: int, code: str, **more: Any) -> dict[str, Any]:
        """The request must be refused with exactly this status and code; the error object is returned."""
        answer = self.call(method, path, body, **more)
        if answer.status != status or answer.code != code:
            raise AssertionError(f"{method} {path} as {self.email}: expected {status} {code}, got {answer!r}")
        expect(answer.error.get("message"), f"{method} {path}: a refusal carries a message")
        asserted(code)
        return answer.error

    def events(self, timeout: float = 30) -> Stream:
        return Stream("GET", self.url("/events"), self._headers("GET", False, {"Accept": "text/event-stream"}), None, timeout)

    @property
    def id(self) -> str:
        if "id" not in self.info:
            self.info.update(self.get("/me"))
        return self.info["id"]

    @property
    def name(self) -> str:
        if "display_name" not in self.info:
            self.info.update(self.get("/me"))
        return self.info["display_name"]


def _lock_of(email: str) -> threading.Lock:
    with _sessions_lock:
        return _email_locks.setdefault(email, threading.Lock())


def sign_in(email: str, *, fresh: bool = False) -> Web:
    """A session for this address through the development sign-in; one per address and run unless `fresh`."""
    # One at a time per address: sixteen items ask for the administrator at the same moment.
    with _lock_of(email):
        with _sessions_lock:
            if not fresh and email in _sessions:
                return _sessions[email]
        answer = dev_sign_in(email)
        cookie = _cookie_of(answer)
        if answer.status != 204 or not cookie:
            raise AssertionError(f"development sign-in of {email} failed: {answer!r}")
        web = Web(email, cookie)
        with _sessions_lock:
            _held.setdefault(email.lower(), []).insert(0, web)
            if not fresh:
                _sessions[email] = web
        return web


def admin() -> Web:
    return sign_in(ADMIN)


def address(tag: str) -> str:
    return f"{tag}-{RUN}@example.com"


def domain(tag: str) -> str:
    """An e-mail domain of this run. No other account of the suite has it: every other address is at example.com."""
    return f"{tag}-{RUN}.example.org"


def account(tag: str, display_name: str | None = None) -> str:
    """An active account that never signed in: its address. Costs none of the run's sign-ins."""
    email = address(tag)
    admin().do("POST", "/admin/users", {"email": email, "display_name": display_name or name(tag)})
    return email


def person(tag: str, display_name: str | None = None, *, is_admin: bool = False) -> Web:
    """An active account of this run: approved in advance by the first administrator, then signed in."""
    email = address(tag)
    with _sessions_lock:
        if email in _sessions:
            return _sessions[email]
    body: dict[str, Any] = {"email": email, "display_name": display_name or name(tag)}
    if is_admin:
        body["is_admin"] = True
    admin().do("POST", "/admin/users", body)
    return sign_in(email)


def sign_ins() -> int:
    with _sessions_lock:
        return SIGN_INS["counted"]


# --- connect codes (architecture, section 3) ---

CONNECT_CODE = re.compile(r"cc_[2-9a-hjkmnp-z]{20}")
# Enough of one to be a leak, in any case. Prose such as `cc_...` does not fit, nor the inside of a random key; the letter before it
# may be the end of an escape, of JSON or of a URL.
_CONNECT_PART = re.compile(r"(?:(?<![A-Za-z0-9_-])|(?<=\\[bfnrt])|(?<=%[0-9A-F]{2}))[ci]c_[2-9a-hjkmnp-z]{8}", re.IGNORECASE)


def code_for(email: Any) -> str | None:
    """The connect code of a session this run holds for that address, as its page puts it into the text for the agent.
    Read anew each time: a sign-out, a replacement or time travel changes it. None: no session, or an account that is not
    active. Costs no sign-in."""
    with _sessions_lock:
        held = list(_held.get(email.strip().lower(), [])) if isinstance(email, str) else []
    for web in held:
        answer = web.call("GET", "/connect/code")
        if answer.status == 200:
            return answer.json()["connect_code"]
        if answer.status == 403:
            return None
        # 401: signed out or run out; an older session may still be good.
        if answer.status != 401:
            raise AssertionError(f"GET /connect/code as {email}: {answer.status} {answer.code}")
    return None


def connect_code(web: Web) -> dict[str, Any]:
    """`GET /connect/code`, with ten seconds at least before the hub gives a newer one: what is read next must agree."""
    seen = web.get("/connect/code")
    if seen["renew_after"] < 10:
        time.sleep(seen["renew_after"] + 1)
        seen = web.get("/connect/code")
    return seen


def no_connect_code(value: Any, what: str) -> None:
    """No connect code and no invitation (`ic_`), whole or cut, in any spelling the hub takes."""
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    expect(not _CONNECT_PART.search(unicodedata.normalize("NFKC", text)), f"no connect code in {what}")


# --- time travel (plan, section 2): a fixture, never an assertion ---


def sql(statement: str) -> list[list[str]]:
    """One statement in the test database, through `services.sh sql`."""
    done = subprocess.run(
        ["bash", str(SCRIPTS / "services.sh"), "sql", statement], capture_output=True, text=True, timeout=60, check=False
    )
    if done.returncode != 0:
        raise AssertionError(f"time travel failed: {done.stderr.strip()[-300:]}")
    return [line.split("\t") for line in done.stdout.splitlines() if line]


def shift(statement: str) -> int:
    """An UPDATE that must hit: psql says nothing when a WHERE finds no row, and the sub-item would then prove nothing."""
    if "returning" not in statement.lower():
        statement += " RETURNING 1"
    rows = sql(statement)
    if not rows:
        raise AssertionError(f"time travel changed no row: {statement[:160]}")
    return len(rows)


def age_connect_code(web: Web, windows: int = 1) -> None:
    """Half an hour per window since the page gave this account's code. Whole windows only: with anything else the outcome
    would depend on where in its window the code was read."""
    shift(f"UPDATE users SET connect_from = connect_from - interval '{windows * 30} minutes' WHERE id = '{web.id}'")


def host_says(do: str, **values: str) -> list[list[str]]:
    """Plays the backup job of the host: `deploy/backup_hub.sql` through psql in `db`. The lines printed, in fields."""
    given = [word for name, value in {"do": do, **values}.items() for word in ("-v", f"{name}={value}")]
    psql = ["compose", "exec", "-T", "db", "psql", "-qX", "-U", "anser", "-d", "anser", *given]
    call = ["bash", str(SCRIPTS / "services.sh"), *psql]
    with (ROOT / "deploy" / "backup_hub.sql").open("rb") as statements:
        done = subprocess.run(call, stdin=statements, capture_output=True, text=True, timeout=60, check=False)
    if done.returncode != 0:
        raise AssertionError(f"the host's `{do}` failed: {done.stderr.strip()[-300:]}")
    return [line.split("\t") for line in done.stdout.splitlines()]


def no_backups() -> None:
    """As on a new hub: nothing set, no run, and a host that never said anything. For items that run alone."""
    rows = "a AS (DELETE FROM backup_runs), b AS (DELETE FROM backup_settings)"
    sql(f"WITH {rows} DELETE FROM ops_status WHERE name = 'backup_host'")


def compose(*args: str, timeout: float = 120) -> subprocess.CompletedProcess[str]:
    """docker compose for this stack, for the items that stop and start a service."""
    return subprocess.run(
        ["bash", str(SCRIPTS / "services.sh"), "compose", *args], capture_output=True, text=True, timeout=timeout, check=False
    )
