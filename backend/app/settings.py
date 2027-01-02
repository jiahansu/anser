"""Settings from the environment, prefix `ANSER_`. An empty value counts as unset."""

import re
from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Self
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# The id of a YouTube video, alone or in any of the links YouTube gives; a link to another site is none.
_VIDEO = re.compile(
    r"(?:(?:https?://)?(?:\w+\.)?(?:youtube(?:-nocookie)?\.com|youtu\.be)/(?:\S*?(?:/|[?&]v=))?)?([A-Za-z0-9_-]{11})(?:[/?&#]\S*)?",
    re.IGNORECASE | re.ASCII,
)


class Settings(BaseSettings):
    # A refused value is not printed: it would stand in the log, also most of a secret that was cut while it was pasted.
    model_config = SettingsConfigDict(env_prefix="ANSER_", env_ignore_empty=True, extra="ignore", hide_input_in_errors=True)

    database_url: SecretStr
    key_secret: SecretStr = Field(min_length=32)
    public_url: str = "http://localhost:8000"
    admin_email: str | None = None
    # Extra Host values for /mcp, comma separated; the public host and localhost are always allowed.
    extra_allowed_hosts: str = ""

    # --- sign-in ---
    auth_microsoft_tenant_id: str | None = None
    auth_microsoft_client_id: str | None = None
    # One of the three. The certificate file is a PEM with the certificate and its private key.
    auth_microsoft_client_secret: SecretStr | None = None
    auth_microsoft_client_secret_file: Path | None = None
    auth_microsoft_certificate_file: Path | None = None
    # When the secret ends. A certificate tells it itself.
    auth_microsoft_secret_expires: date | None = None
    # Google beside it, or alone. One of the two proofs.
    auth_google_client_id: str | None = None
    auth_google_client_secret: SecretStr | None = None
    auth_google_client_secret_file: Path | None = None
    # Domains of Google Workspace organizations, comma separated: then only their accounts get in.
    auth_google_workspace: str = ""
    # After a sign-in: the picture of that account, unless the person said no. Never a part of the sign-in itself.
    profile_pictures: bool = False
    dev_login: bool = False
    session_hours: int = Field(24, ge=1)
    # Agents of a user who has not signed in for this long are refused.
    user_idle_days: int = Field(30, ge=1)
    streams_per_user: int = Field(5, ge=1)

    # --- agent keys (section 2) ---
    # How long the command that saves a key works: a permission prompt may wait for a person.
    key_link_minutes: int = Field(60, ge=1)
    # The key of a session agent that nobody used for this long has ended. At most as long as `ops` knows when the hub was away.
    key_idle_days: int = Field(30, ge=1, le=60)

    # --- joining ---
    # How long a connect code is the newest one; it works for up to twice as long.
    connect_code_minutes: int = Field(30, ge=1)
    join_ttl_minutes: int = Field(30, ge=1)
    # Requests that wait for one user: from agents this user approved before; from others, per client address and in all.
    max_pending_known: int = Field(10, ge=1)
    max_pending_new: int = Field(5, ge=1)
    max_pending_new_all: int = Field(25, ge=1)
    # Per hour: refused joins per client address; joins with proof per user and client address.
    joins_per_ip: int = Field(60, ge=1)
    # Per hour, user and client address: new requests of agents that were never approved.
    joins_per_email: int = Field(30, ge=1)
    # An agent brings in new ones: how long the invitations work once its user agreed; requests that wait for one user; per hour
    # and agent in one group; per hour and user.
    agent_invite_minutes: int = Field(15, ge=1)
    agent_invites_pending: int = Field(5, ge=1)
    agent_invites_per_agent: int = Field(5, ge=1)
    agent_invites_per_hour: int = Field(20, ge=1)
    launchers_per_user: int = Field(10, ge=1)
    launches_per_hour: int = Field(60, ge=1)  # per user: presses, each for any number of agents
    recognitions_per_agent: int = Field(5, ge=1)  # per hour
    invitations_per_hour: int = Field(60, ge=1)  # per user
    groups_per_agent: int = Field(10, ge=1)  # per hour
    aliases_per_agent: int = Field(20, ge=1)  # per hour

    # --- messages ---
    messages_per_minute: int = Field(30, ge=1)
    # What one person may write in private to somebody else's public session.
    private_messages_per_hour: int = Field(30, ge=1)
    # Private chats with people that one person may begin.
    new_chats_per_hour: int = Field(20, ge=1)
    group_hourly_limit: int = Field(200, ge=1)
    max_open_questions: int = Field(5, ge=1)
    # A standing agent: per asked person.
    standing_open_questions: int = Field(2, ge=1)
    question_expire_days: int = Field(7, ge=1)

    # --- files (section 13) ---
    # Where the bytes lie: one file per id, under a random name.
    file_dir: Path = Path("/data/files")
    # Cloudflare takes request bodies up to 100 MB on its smaller plans.
    file_max_mb: int = Field(50, ge=1, le=95)
    # How long a file is kept; the sender may choose less.
    file_ttl_hours: int = Field(24, ge=1)
    # What one agent may have lying there at a time, and all of them together.
    file_agent_quota_mb: int = Field(200, ge=1)
    file_store_max_gb: float = Field(5, gt=0)
    file_uploads_per_hour: int = Field(20, ge=1)
    # The same for one person on the web page, who sends up to ten files with a message.
    file_user_quota_mb: int = Field(500, ge=1)
    file_user_uploads_per_hour: int = Field(100, ge=1)
    # How long an upload or download link works.
    file_link_minutes: int = Field(15, ge=1)
    # An upload that sends nothing for this long is given up.
    file_stall_seconds: float = Field(120, gt=0)

    # Pictures one user may send for groups, refused ones included.
    pictures_per_hour: int = Field(20, ge=1)

    # --- presence, waiting, upkeep ---
    offline_minutes: int = Field(30, ge=1)
    # A lead that is away: the page asks for another one, then the role ends. Members count as offline much sooner.
    lead_remind_hours: int = Field(5, ge=1)
    lead_absent_hours: int = Field(168, ge=1)
    agent_expire_days: int = Field(7, ge=1)
    # Empty waits of a client that cannot be woken, before it is told to stop.
    idle_listen_minutes: int = Field(30, ge=1)
    presence_write_seconds: int = 15
    # A standing agent listens for this long after a wake check.
    wake_listen_seconds: int = 180
    coalesce_seconds: float = 1.5
    wait_tick_seconds: float = 20
    wake_again_minutes: float = 10
    task_ttl_days: int = 7
    task_poll_ms: int = 2000
    task_keep_minutes: int = 60
    sweep_seconds: float = 15
    # What agents are told to wait after "the hub restarts"; measured at deployment.
    restart_gap_seconds: int = Field(30, ge=1)
    # The process ends when its event loop has not run for this long. 0: never.
    watchdog_seconds: int = Field(60, ge=0)
    secret_warn_days: int = Field(30, ge=1)

    # --- the help page ---
    # Its films on YouTube, one per language: the id or a link. Unset: the page says that there is none yet.
    help_video_zh: str | None = None
    help_video_en: str | None = None

    # --- diagnostics, off by default ---
    dump_mcp: bool = False
    dump_access: bool = False

    @field_validator("public_url")
    @classmethod
    def _bare_url(cls, value: str) -> str:
        parts = urlsplit(value)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise ValueError("must be an http(s) URL")
        return value.rstrip("/")

    @field_validator("help_video_zh", "help_video_en")
    @classmethod
    def _video_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        found = _VIDEO.fullmatch(value.strip())
        if not found:
            raise ValueError("must be the id of a YouTube video (11 characters) or a link to it")
        return found[1]

    @field_validator("admin_email")
    @classmethod
    def _lower(cls, value: str | None) -> str | None:
        return value.strip().lower() if value else None

    @model_validator(mode="after")
    def _safe_combinations(self) -> Self:
        if self.https and self.dev_login:
            raise ValueError("ANSER_DEV_LOGIN is refused when the public URL is https")
        return self

    @property
    def https(self) -> bool:
        return self.public_url.startswith("https://")

    @property
    def microsoft_ready(self) -> bool:
        proof = (
            self.auth_microsoft_client_secret or self.auth_microsoft_client_secret_file or self.auth_microsoft_certificate_file
        )
        return bool(self.auth_microsoft_tenant_id and self.auth_microsoft_client_id and proof)

    @property
    def google_ready(self) -> bool:
        return bool(self.auth_google_client_id and (self.auth_google_client_secret or self.auth_google_client_secret_file))

    @property
    def google_workspaces(self) -> frozenset[str]:
        return frozenset(name.strip().lower() for name in self.auth_google_workspace.split(",") if name.strip())

    @property
    def allowed_hosts(self) -> list[str]:
        parts = urlsplit(self.public_url)
        extra = [h.strip() for h in self.extra_allowed_hosts.split(",") if h.strip()]
        return [parts.netloc, "localhost", "localhost:*", "127.0.0.1", "127.0.0.1:*", *extra]

    @property
    def sqlalchemy_url(self) -> str:
        url = self.database_url.get_secret_value()
        scheme, _, rest = url.partition("://")
        return f"postgresql+asyncpg://{rest}" if scheme in ("postgres", "postgresql") else url

    @property
    def asyncpg_url(self) -> str:
        return self.sqlalchemy_url.replace("postgresql+asyncpg://", "postgresql://", 1)


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
