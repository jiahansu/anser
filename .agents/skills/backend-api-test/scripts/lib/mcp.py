"""The CLIs as the hub sees them: raw MCP over Streamable HTTP with the headers and `_meta` each one really sends
(doc/protocol_survey.md), on both protocol eras.

- `MODERN` (2026-07-28): no handshake; every request names protocol, client and capabilities in `_meta` and carries
  `Mcp-Method` / `Mcp-Name` headers. Claude Code declares the Tasks extension there.
- `OLDER` (2025-06-18 and 2025-11-25): `initialize` exists, but the hub is stateless and takes a call without one.
"""

from __future__ import annotations

import atexit
import itertools
import json
import os
import pwd
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from . import hub
from .hub import BASE, EDGE, NOTES, Stream, asserted, eq, expect

MODERN = "2026-07-28"
OLDER = "2025-06-18"
ERAS = (MODERN, OLDER)
# Of the right form; no group has it.
NOWHERE = "g-234567892345"
# Of the right form; no account has this tag.
NOBODYS = "cc_" + "23456789" + "abcdefghjkmn"
# How a refusal names the connect page: its address and both of its names, whichever language the user's page is in.
PAGE = f'{BASE}/me/connect ("Connect an agent" / "連接 agent")'
TASKS = "io.modelcontextprotocol/tasks"
_ENVELOPE = "io.modelcontextprotocol/"
_ids = itertools.count(1)
_ids_lock = threading.Lock()

# kind: (clientInfo.name, User-Agent, the era it speaks by default)
KINDS = {
    "claude": ("claude-code", "claude-code/2.1.358 (cli)", MODERN),
    "codex": ("codex-mcp-client", "codex-mcp-client/0.180.0 (Mac OS)", OLDER),
    "antigravity": ("antigravity-client", "antigravity-client/1.6.4 (darwin)", MODERN),
    "hermes": ("hermes-agent", "hermes-agent/1.0", OLDER),
    "other": ("some-cli", "some-cli/0.1", OLDER),
}


@dataclass
class Told:
    """What the model reads: the one text block of a tool result, parsed."""

    error: bool
    body: dict[str, Any]
    size: int
    raw: dict[str, Any] = field(repr=False)
    progress: list[dict[str, Any]] = field(default_factory=list, repr=False)  # notifications/progress before it
    seconds: float = 0.0
    pings: list[float] = field(default_factory=list, repr=False)  # when SSE comments came, in seconds since the call

    def __getitem__(self, name: str) -> Any:
        if name not in self.body:
            raise AssertionError(f"the result has no `{name}`: {self.body}")
        return self.body[name]

    def get(self, name: str, default: Any = None) -> Any:
        return self.body.get(name, default)

    def __contains__(self, name: str) -> bool:
        return name in self.body

    @property
    def code(self) -> str | None:
        return self.body.get("code") if self.error else None

    @property
    def texts(self) -> list[str]:
        """Not for the answer to a form: that message has `answers` in place of `text`."""
        return [message["text"] for message in self.body.get("messages", [])]

    @property
    def last_no(self) -> int:
        return self["messages"][-1]["no"]


def told(
    result: dict[str, Any], progress: list[dict[str, Any]] | None = None, seconds: float = 0.0, pings: list[float] | None = None
) -> Told:
    """Section 7: one block of text that is JSON, and nothing beside it."""
    content = result.get("content")
    expect(isinstance(content, list) and len(content) == 1, f"a tool result is one content block: {result}")
    block = content[0]
    eq(block.get("type"), "text", "the block of a tool result")
    expect("structuredContent" not in result, "a tool result has no structuredContent")
    try:
        body = json.loads(block["text"])
    except ValueError:
        raise AssertionError(f"a tool result is JSON: {block['text'][:200]!r}") from None
    return Told(bool(result.get("isError")), body, len(block["text"].encode()), result, progress or [], seconds, pings or [])


@dataclass
class Rpc:
    """The answer to one JSON-RPC request: the final message, and what came before it on the stream."""

    status: int
    headers: dict[str, str]
    message: dict[str, Any] | None  # with `result` or `error`; None when the HTTP answer carried none
    before: list[dict[str, Any]]
    seconds: float
    text: str = ""
    pings: list[float] = field(default_factory=list)

    @property
    def result(self) -> dict[str, Any]:
        if not self.message or "result" not in self.message:
            raise AssertionError(f"no result: HTTP {self.status} {self.message or self.text[:300]}")
        return self.message["result"]

    @property
    def rpc_error(self) -> dict[str, Any]:
        if not self.message or "error" not in self.message:
            raise AssertionError(f"expected a JSON-RPC error: HTTP {self.status} {self.message or self.text[:300]}")
        return self.message["error"]


# --- the key file (architecture, section 2): what a CLI's shell does with the commands of a result ---

FOLDER = ".anser"
EARLIER = ".yanshu"  # until 2026-12-29
PROJECT = "專案 one"  # in a throw-away home folder: the folder a CLI works in, a git repository
SHELLS = [shell for shell in ("bash", "zsh") if shutil.which(shell)]
_NAME = r"[2-9a-hjkmnp-z]{12}"
_FILE = r"agent\.key"
_MARK = "for a in com.dropbox.ignored 'com.apple.fileprovider.ignore#P'; do /usr/bin/xattr -w $a 1 $f; done"
# All that the save command does, step by step, as the texts for agents and people name it. `name`: of the folder it makes in
# `FOLDER`; `old`: the file it deletes in the home folder; `before`: in the project's
# earlier folder.
SAVE_WITH = re.compile(
    re.escape("(umask 077; c=./$(git rev-parse --show-cdup); f=$c.anser/")
    + rf"(?P<name>{_NAME})"
    + re.escape(
        "; [ -d $c -a ! -L $c.anser ] || exit; mkdir -p $f; ! find $f -type l | grep . || exit; "
        f"chmod 700 $f || exit; [ ! -x /usr/bin/xattr ] || {{ chmod -N $f; {_MARK}; }}; "
        "echo '*' | tee $f/.gitignore $f/.ignore || exit; "
        "[ ! -e $c.git ] || { ! git ls-files $f | grep . || exit; git check-ignore -q $f/agent.key || exit; }; "
        "hostname | curl -fsS -o $f/n '"
    )
    + rf"(?P<link>{re.escape(BASE)}/files/key/[A-Za-z0-9_-]{{43}})"
    + re.escape("' -G --data-urlencode host@- || exit; grep -q '^agent_id=' $f/n || exit; mv -f $f/n $f/agent.key || exit; ")
    + rf"(\[ (?P<gone>~/{re.escape(EARLIER)}/(?P<old>{_NAME}|a-[2-9a-hjkmnp-z]{{8}})\.key"
    rf"|\$c{re.escape(EARLIER)}/(?P<before>{_NAME})/{_FILE}) -ef \$f/{_FILE} \] \|\| rm -f (?P=gone); )?echo saved\)"
)
# From the project upwards, in the new folder and then in the earlier one, then in the home folder; or only there.
READ_WITH = re.compile(
    r"(printenv CLAUDE_CODE_SESSION_ID \| grep -qxF '(?P<session>[0-9A-Za-z-]{8,64})' && )?"
    rf"(cat ~/{re.escape(EARLIER)}/(?P<old>{_NAME})\.key"
    rf"|\(for d in {re.escape(FOLDER)} {re.escape(EARLIER)}; do f=\$d/(?P<name>{_NAME})/{_FILE}; "
    r"until \[ -s \$f \] \|\| \[ \$\{#f\} -gt \d+ \]; do f=\.\./\$f; done; \[ ! -s \$f \] \|\| break; done; "
    rf"cat \$f \|\| cat ~/{re.escape(EARLIER)}/(?P=name)\.key\))"
)
_LINE = re.compile(r"agent_id=(a-[2-9a-hjkmnp-z]{8}) agent_key=(ak_[2-9a-hjkmnp-z]{8}[A-Za-z0-9_-]{43})\n")
_LINK = re.compile(r"(/files/key/)[A-Za-z0-9_-]+")


def no_links(text: str) -> str:
    """Without the tokens of save commands: 43 random characters may spell anything, the start of a key too."""
    return _LINK.sub(r"\1", text)


def save_command(told: Told) -> re.Match[str]:
    """`save_with` of a result, held against the one form it has: its groups `name` (of the file) and `link`. A command that
    does anything more is not run, as the hub's own note says."""
    found = SAVE_WITH.fullmatch(told["save_with"])
    if not found:
        raise AssertionError(f"save_with is not the command the texts describe: {no_links(told['save_with'])}")
    return found


def saves_last(told: Told) -> None:
    """A wait that runs beside the turn is started before the save, which may stand at a permission prompt for long."""
    expect(save_command(told), "with the command that saves the key")
    wait, save = (told["next"].find(words) for words in ("wait_for_messages", "as the last thing in this turn, run save_with"))
    expect(0 < wait < save, f"the next wait first, the save last: {told['next']}")


def fetch_key(told: Told, host: str = "") -> str:
    """What the link of `save_with` gives, without a file: that it was fetched, and from a computer of which name, is all the
    hub ever knows of a save."""
    answer = hub.send("GET", save_command(told)["link"] + host)
    eq(answer.status, 200, "the link of save_with")
    return answer.text


def runs_at(user: hub.Web, agent: Agent) -> tuple[Any, ...]:
    """What the page shows this user of where an agent runs: session id, whether the hub knows its session, the computer's
    name, the address of its last call. The second is None for a user who is told the computer's name alone."""
    found = user.get(f"/agents/{agent.id}")
    seen = found["connection"]
    if seen is None:
        return None, None, found["host_name"], None
    eq(sorted(seen), ["last_source", "session_id", "session_linked"], "the fields of `connection`")
    return seen["session_id"], seen["session_linked"], found["host_name"], seen["last_source"]


def throw_away_home() -> Path:
    """A home folder with a project for the commands of results, with a blank in its name; gone when the run ends."""
    home = Path(tempfile.mkdtemp(prefix="anser home "))
    atexit.register(shutil.rmtree, home, ignore_errors=True)
    subprocess.run(["git", "init", "-q", str(home / PROJECT)], check=True, timeout=60)
    return home


def in_shell(command: str, home: Path, shell: str = "bash", within: str = "", **env: str) -> subprocess.CompletedProcess[str]:
    """In the project, or `within` it. Never in the home folder of whoever runs this suite: the keys of their own agents may
    be in it."""
    for real in (pwd.getpwuid(os.getuid()).pw_dir, os.environ.get("HOME") or "/"):
        for one, other in ((home, Path(real)), *((home / name, Path(real) / name) for name in (FOLDER, EARLIER))):
            if one.exists() and other.exists() and one.samefile(other):
                raise AssertionError(f"a command of the hub does not run in a real home folder: {home}")
    return subprocess.run(
        [shell, "-c", command],
        cwd=home / PROJECT / within,
        env={"HOME": str(home), "PATH": os.environ["PATH"]} | env,
        capture_output=True, text=True, timeout=60, check=False,
    )  # fmt: skip


class Agent:
    """One conversation of one CLI. After a join it keeps `id` and `key` "in its context" and passes the key on every
    call, as the tool descriptions tell a model to. `session`: Codex and Antigravity send it with every call; Claude Code's
    is what `printenv` prints in its shell, and goes out only when a call passes it as `session_id`."""

    def __init__(
        self,
        kind: str = "claude",
        *,
        era: str | None = None,
        tasks: bool | None = None,
        session: str | None = None,
        ip: str | None = "new",
        bearer: str | None = None,
        wait: int | None = None,
        client_name: str | None = None,
        user_agent: str | None = None,
    ) -> None:
        client, agent, default_era = KINDS[kind]
        self.kind = kind
        self.client_name = client_name or client
        self.user_agent = user_agent if user_agent is not None else agent
        self.era = era or default_era
        # Claude Code declares the extension wherever the protocol has it.
        self.tasks = (kind == "claude" and self.era == MODERN) if tasks is None else tasks
        self.session = session
        # "new": a machine of its own behind the edge. None: the developer's door, the address Docker gives.
        self.ip = hub.new_ip() if ip == "new" else ip
        self.bearer = bearer
        self.wait = wait
        self.id: str | None = None
        self.key: str | None = None
        self.name: str | None = None

    # --- the wire ---

    @property
    def url(self) -> str:
        return f"{EDGE if self.ip else BASE}/mcp" + (f"?wait={self.wait}" if self.wait is not None else "")

    def _meta(self) -> dict[str, Any]:
        meta: dict[str, Any] = {}
        if self.kind == "claude":
            self.call_id = meta["claudecode/toolUseId"] = f"toolu_{uuid.uuid4().hex[:12]}"
        if self.kind == "codex" and self.session:
            meta |= {"sessionId": self.session, "threadId": f"thread-of-{self.session}"}
        if self.kind == "antigravity" and self.session:
            prefix = "antigravity.google/"
            meta |= {
                f"{prefix}root_conversation_id": self.session,
                f"{prefix}conversation_id": f"sub-of-{self.session}",
                f"{prefix}workspace": "/Users/someone/private/path",
            }
        return meta

    def request(
        self, method: str, params: dict[str, Any], headers: dict[str, str] | None = None
    ) -> tuple[dict[str, str], bytes, int]:
        with _ids_lock:
            number = next(_ids)
        sent = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": self.era,
        }
        if self.user_agent:
            sent["User-Agent"] = self.user_agent
        if self.bearer:
            sent["Authorization"] = f"Bearer {self.bearer}"
        if self.ip:
            sent["CF-Connecting-IP"] = self.ip
        meta = self._meta() | params.get("_meta", {})
        if self.era == MODERN:
            sent["Mcp-Method"] = method
            if label := params.get("name") or params.get("taskId"):
                sent["Mcp-Name"] = str(label)
            meta |= {
                f"{_ENVELOPE}protocolVersion": self.era,
                f"{_ENVELOPE}clientInfo": {"name": self.client_name, "version": "1.0"},
                f"{_ENVELOPE}clientCapabilities": {"extensions": {TASKS: {}}} if self.tasks else {},
            }
        body = {"jsonrpc": "2.0", "id": number, "method": method, "params": {k: v for k, v in params.items() if k != "_meta"}}
        if meta:
            body["params"]["_meta"] = meta
        return sent | (headers or {}), json.dumps(body).encode(), number

    def rpc(
        self, method: str, params: dict[str, Any] | None = None, *, timeout: float = 30, headers: dict[str, str] | None = None,
        raw_body: bytes | None = None,
    ) -> Rpc:  # fmt: skip
        """Sends one request and reads until its answer: JSON, or an event stream that ends with it."""
        sent, body, number = self.request(method, params or {}, headers)
        NOTES.add("rpc", f"{method} {self.era}")
        if method == "tools/call":
            NOTES.add("tool", f"{(params or {}).get('name')} {self.era}")
        # From before the request: on 2026-07-28 the answer's headers come with its first event, up to 15 s later.
        started = time.monotonic()
        stream = Stream("POST", self.url, sent, raw_body if raw_body is not None else body, timeout=timeout + 5)
        try:
            if "text/event-stream" not in stream.headers.get("content-type", ""):
                text = stream.body().decode("utf-8", "replace")
                try:
                    message = json.loads(text) if text else None
                except ValueError:
                    message = None
                final = message if isinstance(message, dict) and ("result" in message or "error" in message) else None
                return Rpc(stream.status, stream.headers, final, [], time.monotonic() - started, text)
            before: list[dict[str, Any]] = []
            for name, data in stream.frames(timeout):
                if name == "comment" or not data.strip():
                    continue
                message = json.loads(data)
                if message.get("id") == number and ("result" in message or "error" in message):
                    pings = [at for at, _ in stream.comments]
                    return Rpc(stream.status, stream.headers, message, before, time.monotonic() - started, pings=pings)
                before.append(message | {"_at": time.monotonic() - started})
            raise AssertionError(
                f"{method}: no answer within {timeout:.0f} s (the stream ended: {stream.ended}, after {time.monotonic() - started:.1f} s; "
                f"before that came: {before[-3:]})"
            )
        finally:
            stream.close()

    # --- tools ---

    def call(
        self, tool: str, _timeout: float = 30, _progress: bool = False, _headers: dict[str, str] | None = None, **arguments: Any
    ) -> Told:
        """Calls a tool with the key this conversation holds, and a join with its user's connect code, as the text of the
        connect page gives it. `agent_key=None` and `connect_code=None` leave them out; `_progress`: with a progress token.
        `whoami` gets no code by itself: with one it asks the user instead of naming the key file (`recognise`)."""
        if "agent_key" not in arguments and self.key and not self.bearer:
            arguments["agent_key"] = self.key
        if tool in ("join_group", "create_group") and "connect_code" not in arguments and not self.bearer:
            arguments["connect_code"] = hub.code_for(arguments.get("user_email"))
        arguments = {name: value for name, value in arguments.items() if value is not None}
        params: dict[str, Any] = {"name": tool, "arguments": arguments}
        if _progress:
            params["_meta"] = {"progressToken": f"p-{uuid.uuid4().hex[:8]}"}
        answer = self.rpc("tools/call", params, timeout=_timeout, headers=_headers)
        progress = [m for m in answer.before if m.get("method") == "notifications/progress"]
        return told(answer.result, progress, answer.seconds, answer.pings)

    def ok(self, tool: str, **arguments: Any) -> Told:
        answer = self.call(tool, **arguments)
        if answer.error:
            raise AssertionError(f"{tool} was refused: {answer.body}")
        return answer

    def refused(self, code: str, tool: str, **arguments: Any) -> Told:
        answer = self.call(tool, **arguments)
        if not answer.error or answer.code != code:
            raise AssertionError(f"{tool}: expected the refusal {code}, got {'error ' if answer.error else ''}{answer.body}")
        expect(answer.get("message"), f"{code}: a refusal says what to do next")
        asserted(code)
        return answer

    # --- its key file ---

    def save_key(self, home: Path, told: Told, shell: str = "bash") -> Path:
        """Runs `save_with` of a result exactly as it stands. Returns the file that it made."""
        name = save_command(told)["name"]
        done = in_shell(told["save_with"], home, shell)
        eq((done.returncode, done.stdout, done.stderr), (0, "*\nsaved\n", ""), f"save_with in {shell}")
        return home / PROJECT / FOLDER / name / "agent.key"

    def read_key(self, home: Path, command: str, shell: str = "bash", within: str = "") -> subprocess.CompletedProcess[str]:
        """Runs `read_with` as it stands and goes on with the id and key it shows, if it shows any."""
        expect(READ_WITH.fullmatch(command), f"read_with is the command the texts describe: {command}")
        env = {"CLAUDE_CODE_SESSION_ID": self.session} if self.kind == "claude" and self.session else {}
        done = in_shell(command, home, shell, within, **env)
        if line := _LINE.fullmatch(done.stdout):
            self.id, self.key = line.groups()
        return done

    # --- tasks (2026-07-28 with the extension) ---

    def start_task(self, **arguments: Any) -> dict[str, Any]:
        if "agent_key" not in arguments and self.key:
            arguments["agent_key"] = self.key
        result = self.rpc("tools/call", {"name": "wait_for_messages", "arguments": arguments}).result
        eq(result.get("resultType"), "task", f"wait_for_messages of a client with the Tasks extension returns a task: {result}")
        return result

    def poll(self, task_id: str) -> dict[str, Any]:
        return self.rpc("tasks/get", {"taskId": task_id}).result

    def poll_until_done(self, task_id: str, seconds: float = 15) -> dict[str, Any]:
        """Polls as Claude Code does, every 2 s at most, until the task is no longer working."""
        deadline = time.monotonic() + seconds
        while True:
            polled = self.poll(task_id)
            if polled.get("status") != "working":
                return polled
            if time.monotonic() >= deadline:
                raise AssertionError(f"the task still works after {seconds:.0f} s")
            time.sleep(0.5)


# A pending request says who asks for what in the words for the user, and nowhere else. A name stands in quotation marks there.
_ASKS = re.compile(
    r'Approval code (?P<code>\S+): agent (?P<id>a-\w+) \("(?P<name>.+)"\) asks to '
    r'(?:join group (?P<group>g-\w+) \("(?P<called>.+)"\)|create the group "(?P<new>.+)" and to join it)\. On '
)
_LINKED = re.compile(r'"(https?://[^"]+)"$')


def asks(told: Told) -> dict[str, str | None]:
    """`code`, `id`, `name`; `group` and `called`, or `new` for a group that is to be created."""
    found = _ASKS.match(told["tell_your_user"])
    if not found:
        raise AssertionError(f"tell_your_user does not say who asks for what: {told['tell_your_user']}")
    return {key: re.sub(r"\\(.)", r"\1", said) if said else said for key, said in found.groupdict().items()}


def _link(command: str) -> str:
    found = _LINKED.search(command)
    if not found:
        raise AssertionError("the command of a file does not end with its link")
    return found[1]


def upload_link(told: Told) -> str:
    """Of `share_file`. The link stands in the command alone."""
    return _link(told["upload_with"])


def download_link(told: Told) -> str:
    """Of `get_file`."""
    return _link(told["download_with"])


def codes(text: str) -> list[str]:
    return re.findall(r"\b[2-9A-HJKMNP-Z]{3}-[2-9A-HJKMNP-Z]{3}\b", text)


def approve(user: hub.Web, code: str) -> dict[str, Any]:
    """The user's tap on the web card: the request that shows this code among its three, approved with it."""
    cards = user.get("/joins?status=pending")["items"]
    card = next((c for c in cards if code in c["codes"]), None)
    expect(card, f"no waiting request of {user.email} shows the code {code}: {[c['codes'] for c in cards]}")
    user.do("POST", f"/joins/{card['id']}/approve", {"code": code}, 204)
    return card


def join(agent: Agent, user: hub.Web, group: str, name: str, **more: Any) -> Told:
    """`join_group`, then the user's tap. The agent keeps what the result gave it."""
    answer = agent.call("join_group", group=group, user_email=user.email, agent_name=name, **more)
    if answer.error or answer.get("status") != "pending":
        raise AssertionError(f"join_group of {name} into {group}: {answer.body}")
    agent.id, agent.key, agent.name = answer["agent_id"], answer.get("agent_key", agent.key), asks(answer)["name"]
    approve(user, answer["approval_code"])
    return answer


def recognise(agent: Agent, user: hub.Web, **more: Any) -> Told:
    """`whoami` of a conversation without its key, with the connect code its user gave it: asks that user for a new key."""
    answer = agent.ok("whoami", agent_key=None, connect_code=hub.code_for(user.email), **more)
    eq(answer["status"], "waiting_to_be_recognised", "a lost key, with the user's connect code")
    return answer


def code_taken(email: str, code: str, what: str) -> None:
    """The hub takes this connect code with this address: the join gets as far as its group, which does not exist. Makes nothing."""
    answer = Agent("claude", tasks=False).call("join_group", group=NOWHERE, user_email=email, agent_name="probe", connect_code=code)
    eq(answer.code, "GROUP_NOT_FOUND", what)
    asserted("GROUP_NOT_FOUND")


def code_refused(email: str, code: str, what: str) -> Told:
    """The hub does not take it: one answer, whatever is wrong with the code or the address."""
    answer = Agent("claude", tasks=False).call("join_group", group=NOWHERE, user_email=email, agent_name="probe", connect_code=code)
    eq(answer.code, "INVALID_CONNECT_CODE", what)
    asserted("INVALID_CONNECT_CODE")
    return answer


def member(user: hub.Web, group: str, name: str, kind: str = "claude", **options: Any) -> Agent:
    """A new agent of `user`, approved into `group`. Tasks are off unless asked: most sub-items read results directly."""
    options.setdefault("tasks", False)
    if kind in ("codex", "antigravity"):
        options.setdefault("session", f"{kind}-{uuid.uuid4()}")
    agent = Agent(kind, **options)
    join(agent, user, group, name)
    return agent


def new_group(user: hub.Web, tag: str, *, private: bool = False, called: str | None = None, **look: str) -> dict[str, Any]:
    """A public group unless `private`: most items are about what every user of the hub does. Item 18 is about private ones."""
    made = user.do("POST", "/groups", {"name": called or hub.name(tag)} | look, 201)
    if private:
        return made
    user.do("PATCH", f"/groups/{made['id']}", {"public": True}, 204)
    return made | {"public": True}


def drain(agent: Agent) -> int:
    """Reads and confirms everything that waits, so that a sub-item starts from an empty inbox. Returns the last number."""
    last = 0
    for _ in range(50):
        got = agent.ok("check_messages", last_seen=last or None)
        if not got.get("messages"):
            return last
        last = got.last_no
    raise AssertionError("the inbox never became empty")
