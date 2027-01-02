"""A launcher for tests (section 17): it knows sessions on a computer, opens nothing, and says what a test has it say."""

import hashlib
import secrets
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any

import httpx2
from fastapi import FastAPI

from app import clock, ids

OPUS = {"id": "claude-opus-5-6", "label": "Opus 5.6", "efforts": ["low", "high", "xhigh"]}
OLDER = {"id": "claude-haiku-4-5", "label": "Haiku 4.5", "efforts": [], "older": True}
CLAUDE = {
    "cli": "claude-code",
    "version": "2.1.358",
    "resume": True,
    "new": True,
    "skips_permissions": "no",
    "models": [OPUS, OLDER],
    "default_efforts": ["low", "high"],
}
CODEX = {"cli": "codex", "version": "0.180.0", "resume": False, "new": False, "new_why": "not_supported"}


@dataclass
class Session:
    cli: str
    id: str
    folder: str
    state: str = "open"
    waits_for: str | None = None
    since: str = field(default_factory=lambda: clock.now().isoformat())


class FakeLauncher:
    def __init__(self, app: FastAPI, *, computer: str = "web", ip: str = "10.0.0.1") -> None:
        self.http = httpx2.AsyncClient(transport=httpx2.ASGITransport(app, client=(ip, 5000)), base_url="http://localhost:8000")
        self.key = "lk_" + secrets.token_urlsafe(32)
        self.computer = computer
        self.mark: str | None = None
        self.listed: dict[str, str] = {}  # tag -> agent
        self.sessions: list[Session] = []
        self.clis: list[dict[str, Any]] = [CLAUDE, CODEX]
        self.folders = [{"id": "f-site", "label": "works/site"}, {"id": "f-docs", "label": "works/docs"}]
        self.settings: dict[str, Any] = {"resume": "seen", "new": "folders", "remote_control": True}
        self.runs: dict[str, dict[str, Any]] = {}

    async def call(self, method: str, path: str, body: object = None, *, key: str | None = None) -> httpx2.Response:
        headers = {"Authorization": f"Bearer {key or self.key}"}
        return await self.http.request(method, f"/api/agent/launcher/{path}", json=body, headers=headers)

    async def ok(self, method: str, path: str, body: object = None) -> Any:
        answer = await self.call(method, path, body)
        assert answer.is_success and answer.headers["cache-control"] == "no-store", answer.text
        return answer.json() if answer.content else None

    async def refused(self, status: int, code: str, method: str, path: str, body: object = None) -> dict[str, Any]:
        answer = await self.call(method, path, body)
        assert (answer.status_code, answer.json()["error"]["code"]) == (status, code), answer.text
        return answer.json()["error"]

    @property
    def system(self) -> dict[str, str]:
        return {"os": "linux", "version": "24.04"}

    def hello(self, code: str) -> dict[str, Any]:
        return {"protocol": 1, "connect_code": code, "computer": self.computer, "system": self.system, "version": "1.3.2"}

    async def pair(self, code: str) -> Any:
        return await self.ok("POST", "pair", self.hello(code))

    # --- the computer ---

    def has(self, session_id: str, cli: str = "claude-code", folder: str = "works/site", state: str = "open") -> Session:
        session = Session(cli, session_id, folder, state)
        self.sessions.append(session)
        return session

    def boot(self, *, minutes: float = 0) -> None:
        """The computer went down with all that was open, and is up again."""
        for one in self.sessions:
            if one.state == "open":
                one.state, one.since = "cut", (clock.now() - timedelta(minutes=minutes)).isoformat()

    def tag(self, session: Session) -> str:
        """As the launcher makes it, from nothing but its key and what it finds on its computer."""
        return ids.launcher_tag(
            hashlib.sha256(self.key.encode()).digest(), hashlib.sha256(f"{session.cli}:{session.id}".encode()).digest()
        )

    def state(self) -> dict[str, Any]:
        agents = [(self.listed.get(self.tag(one)), one) for one in self.sessions]
        return {
            "protocol": 1,
            "version": "1.3.2",
            "computer": self.computer,
            "system": self.system,
            "clis": self.clis,
            "folders": self.folders,
            "settings": self.settings,
            "gave_up": False,
            "agents": [
                {
                    "agent_id": agent,
                    "state": one.state,
                    "since": one.since,
                    "folder": one.folder,
                    "folder_id": "f-" + one.folder.split("/")[-1][:20],
                    "waits_for": one.waits_for,
                }
                for agent, one in agents
                if agent
            ],
            "runs": [{"run": run, "waits_for": None} | said for run, said in self.runs.items()],
        }

    async def report(self, **other: Any) -> None:
        assert await self.ok("POST", "report", self.state() | other) == {}

    async def poll(self) -> list[dict[str, Any]]:
        answer = await self.ok("POST", "poll", {"protocol": 1, "list": self.mark})
        if "list" in answer:
            self.mark = answer["list"]["mark"]
            self.listed = {one["tag"]: one["agent_id"] for one in answer["list"]["agents"]}
        return answer["commands"]

    async def says(self, run: str, state: str, error: str | None = None, waits_for: str | None = None) -> None:
        self.runs[run] = {"state": state, "error": error, "waits_for": waits_for}
        await self.report()

    async def opens(self, command: dict[str, Any]) -> None:
        """It did as told."""
        for one in self.sessions:
            if self.listed.get(self.tag(one)) == command.get("agent_id"):
                one.state = "open"
        await self.says(command["run"], "open")
