"""Both sides at once: browsers as in tests/api, the tools as in tests/mcp."""

import pytest

from tests.access.scene import Scene
from tests.api.conftest import app, browser, live_app, sessions
from tests.mcp.conftest import _pages, http, served_hub, url
from tests.support import World

__all__ = ["_pages", "app", "browser", "http", "live_app", "served_hub", "sessions", "url"]


@pytest.fixture
async def scene(world: World) -> Scene:
    """People, agents and a public group. The private one: `await scene.secret()`."""
    return await Scene.of(world)
