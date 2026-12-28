"""What the adapters (web API, MCP) need from the process: `request.app.state.runtime`, or passed to their `build`."""

from dataclasses import dataclass

from app.db import Database
from app.events import EventHub
from app.settings import Settings


@dataclass(frozen=True, slots=True)
class Runtime:
    settings: Settings
    db: Database
    hub: EventHub
