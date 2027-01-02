"""What a launcher says (section 17), as the hub takes it: an unknown field is left out, an unknown word counts as `other`, and a
label is a line that people can read. Nothing here is believed for more than what the page shows its own user."""

import re
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Annotated, Any, Literal, Self

from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict, Field, model_validator

from app import ids
from app.errors import DomainError
from app.services import checks

CLIS = {"claude-code": "Claude Code", "codex": "Codex", "antigravity": "Antigravity"}
# Of a run (section 17, "Errors of a run").
ERRORS = (
    *("NOT_SEEN_HERE", "FOLDER_GONE", "FOLDER_NOT_ALLOWED", "FOLDER_NOT_TRUSTED", "CONVERSATION_GONE", "CLI_MISSING"),
    *("TMUX_MISSING", "SKIPS_PERMISSIONS", "NOT_ALLOWED_HERE", "NOT_SUPPORTED", "LIMIT", "EXPIRED"),
    *("ALREADY_OPEN", "CANNOT_TELL", "FAILED"),
)
# Why no new one can be opened with a CLI that is there.
NEW_WHY = ("skips_permissions", "not_supported", "no_hub", "off")
MAX_AGENTS = 500
# Calls that a launcher looks for at one time.
FIND_AT_ONCE = 20
_MAX_LABEL = 100
_ID = re.compile(r"[0-9A-Za-z._-]{1,60}")
_WORD = re.compile(r"[a-z0-9._\[\]-]{1,60}")
_SHA256 = re.compile(r"[0-9a-f]{64}")
_VERSION = re.compile(r"[0-9A-Za-z][0-9A-Za-z._+ -]{0,39}")


def _one_of(other: str | None, *known: str) -> BeforeValidator:
    return BeforeValidator(lambda value: value if value is None or value in known else other)


def _line(value: Any, limit: int = _MAX_LABEL) -> str | None:
    """A name that somebody gave: of a folder, of a model. One with a key in it is not kept."""
    if not isinstance(value, str):
        return None
    line = " ".join(checks.visible(checks.repair(value[:1000])).split())[:limit].strip()
    try:
        checks.refuse_key(line)
    except DomainError:
        return None
    return line or None


def _id(value: Any) -> str | None:
    return value if isinstance(value, str) and _ID.fullmatch(value) else None


def _version(value: Any) -> str | None:
    return value if isinstance(value, str) and _VERSION.fullmatch(value) else None


def _instant(value: Any) -> datetime | None:
    """By the clock of that computer, which may be wrong: kept as told, for it is compared with what is told next."""
    try:
        told = datetime.fromisoformat(value) if isinstance(value, str) else None
        return told.astimezone(UTC) if told and told.tzinfo else None
    except (ValueError, OverflowError):
        return None


def _first(limit: int) -> BeforeValidator:
    return BeforeValidator(lambda value: value[:limit] if isinstance(value, list) else value)


def _words(limit: int) -> AfterValidator:
    def kept(given: list[Any]) -> list[str]:
        return list(dict.fromkeys(one for one in given if isinstance(one, str) and _WORD.fullmatch(one)))[:limit]

    return AfterValidator(kept)


def _about(field: str, ref: re.Pattern[str], limit: int) -> BeforeValidator:
    """Entries that say of what they speak. An odd one is left out: the rest of the report counts."""

    def known(one: Any) -> bool:
        return isinstance(one, dict) and isinstance(one.get(field), str) and ref.fullmatch(one[field]) is not None

    return BeforeValidator(lambda value: [one for one in value if known(one)][:limit] if isinstance(value, list) else value)


def _only[T](keep: Callable[[T], bool]) -> AfterValidator:
    return AfterValidator(lambda given: [one for one in given if keep(one)])


Label = Annotated[str | None, BeforeValidator(_line)]
Version = Annotated[str | None, BeforeValidator(_version)]
Instant = Annotated[datetime | None, BeforeValidator(_instant)]
WaitsFor = Annotated[str | None, _one_of("other", "trust", "permission", "question", "resume", "sign_in", "other")]


class _Said(BaseModel):
    model_config = ConfigDict(extra="ignore")


class System(_Said):
    os: Annotated[str, _one_of("other", "macos", "linux", "windows", "other")] = "other"
    version: Version = None


class Hello(_Said):
    """`POST pair`."""

    protocol: int
    connect_code: str = Field("", max_length=2000)
    computer: str = Field("", max_length=2000)
    system: System = System()
    version: Version = None


class Model(_Said):
    id: Annotated[str | None, BeforeValidator(lambda value: value if isinstance(value, str) and _WORD.fullmatch(value) else None)]
    # As the CLI itself calls it.
    label: Annotated[str | None, BeforeValidator(lambda value: _line(value, 60))] = None
    efforts: Annotated[list[Any], _words(10)] = []
    older: bool = False

    @model_validator(mode="after")
    def _named(self) -> Self:
        self.label = self.label or self.id
        return self


class Cli(_Said):
    cli: Annotated[str, Field(max_length=40)]
    version: Version = None
    resume: bool = False
    new: bool = False
    new_why: Annotated[str | None, _one_of("not_supported", *NEW_WHY)] = None
    skips_permissions: Annotated[Literal["no", "refused", "allowed"], _one_of("refused", "no", "refused", "allowed")] = "no"
    models: Annotated[list[Model], _first(50), _only(lambda one: bool(one.id))] = []
    # Where the model is the one that is set on the computer.
    default_efforts: Annotated[list[Any], _words(10)] = []

    @model_validator(mode="after")
    def _says_why(self) -> Self:
        if self.new and self.skips_permissions == "refused":
            self.new, self.new_why = False, "skips_permissions"
        self.new_why = None if self.new else self.new_why or "not_supported"
        return self

    def efforts(self, model: str | None) -> list[str]:
        if model is None:
            return self.default_efforts
        return next((one.efforts for one in self.models if one.id == model), [])


# What people put around the two.
_AROUND = {"model", "effort", "with", "at", "and"}


def _bare(words: str) -> str:
    return "".join(one for one in re.findall(r"[a-z0-9]+", words.lower()) if one not in _AROUND)


def understood(cli: Cli, said: str | None) -> tuple[str | None, str | None] | None:
    """Model and effort in a person's words ("opus 5.6 xhigh"), by the names that this computer told: case, blanks and punctuation
    do not count, and the end of an id will do. None: not known, or it fits two."""
    wanted = _bare(said or "")
    if not wanted:
        return None if said and said.strip() else (None, None)
    found = {(None, effort) for effort in cli.default_efforts if _bare(effort) == wanted}
    for model in cli.models:
        parts = re.findall(r"[a-z0-9]+", (model.id or "").lower())
        names = {"".join(parts[at:]) for at in range(len(parts) - 1) if not parts[at].isdigit()} | {_bare(model.label or "")}
        names |= {"".join(parts)}
        for effort in (None, *model.efforts):
            word = _bare(effort or "")
            if any(wanted in (name + word, word + name) for name in names if name):
                found.add((model.id, effort))
    return found.pop() if len(found) == 1 else None


class Folder(_Said):
    id: Annotated[str | None, BeforeValidator(_id)]
    label: Label = None


class Settings(_Said):
    """What may be done there at all. A word that the hub does not know: nothing."""

    resume: Annotated[Literal["seen", "folders", "no"], _one_of("no", "seen", "folders")] = "no"
    new: Annotated[Literal["no", "same-folder", "folders"], _one_of("no", "same-folder", "folders")] = "no"
    remote_control: bool = False


class Told(_Said):
    """Kept as it is (`launchers.told`)."""

    clis: Annotated[list[Cli], _first(20), _only(lambda one: one.cli in CLIS)] = []
    folders: Annotated[list[Folder], _first(200), _only(lambda one: bool(one.id and one.label))] = []
    # There are more than it names.
    more_folders: bool = False
    settings: Settings = Settings()

    def cli(self, name: str) -> Cli | None:
        return next((one for one in self.clis if one.cli == name), None)

    def barred(self, cli: str) -> str | None:
        """Why no agent of this CLI can be brought back there, as far as it can be told beforehand."""
        if self.settings.resume == "no":
            return "NOT_ALLOWED_HERE"
        found = self.cli(cli)
        if found is None or not found.resume:
            return "NOT_SUPPORTED"
        return "SKIPS_PERMISSIONS" if found.skips_permissions == "refused" else None


class AgentSaid(_Said):
    agent_id: str
    state: Annotated[Literal["open", "cut", "crashed", "closed", "seen"], _one_of("seen", "open", "cut", "crashed", "closed")]
    since: Instant = None
    folder: Label = None
    folder_id: Annotated[str | None, BeforeValidator(_id)] = None
    waits_for: WaitsFor = None


class RunSaid(_Said):
    run: str
    state: Annotated[
        Literal["starting", "open", "closed", "failed", "unknown"], _one_of("unknown", "starting", "open", "closed", "failed")
    ]
    error: Annotated[str | None, _one_of("FAILED", *ERRORS)] = None
    waits_for: WaitsFor = None


class Found(_Said):
    """The conversation in which an agent's call stands: SHA-256 of `claude-code:<session id>`, as the hub keeps it."""

    agent_id: str
    call: Annotated[
        str | None, BeforeValidator(lambda value: value if isinstance(value, str) and len(value) <= 100 else None)
    ] = None
    session: Annotated[
        str | None, BeforeValidator(lambda value: value if isinstance(value, str) and _SHA256.fullmatch(value) else None)
    ] = None


class State(Told):
    """`POST report`: all of it, as it is now."""

    protocol: int
    version: Version = None
    computer: str = Field("", max_length=2000)
    system: System = System()
    agents: Annotated[list[AgentSaid], _about("agent_id", ids.AGENT_ID, MAX_AGENTS)] = []
    runs: Annotated[list[RunSaid], _about("run", ids.RUN_ID, MAX_AGENTS)] = []
    found: Annotated[list[Found], _about("agent_id", ids.AGENT_ID, FIND_AT_ONCE)] = []


class Poll(_Said):
    protocol: int
    list: Annotated[str | None, Field(max_length=100)] = None
    find: Annotated[str | None, Field(max_length=100)] = None
