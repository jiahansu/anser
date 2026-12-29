"""Nothing shines through: what somebody outside reads is the same before the private group exists and when it has everything a
group can have."""

import json
from typing import Any

import pytest

from tests.access.routes import ALSO_LISTS, RULES, Lists
from tests.access.scene import Scene, marked
from tests.access.test_routes import WHO
from tests.api.conftest import OpenBrowser
from tests.api.support import Browser

LISTS = {route: rule for route, rule in RULES.items() if isinstance(rule, Lists)} | ALSO_LISTS
# That an agent is at work shows wherever the agent does (contract, section 2): not whose work it is, but the time.
TIMES = {"last_seen_at", "presence", "listening", "connection"}


def still(value: Any) -> Any:
    if isinstance(value, dict):
        return {key: still(one) for key, one in value.items() if key not in TIMES}
    return [still(one) for one in value] if isinstance(value, list) else value


async def everything(page: Browser, *, admin: bool) -> dict[str, Any]:
    found = {}
    for route, rule in LISTS.items():
        if route.path.startswith("/api/admin") and not admin:
            continue
        for query in rule.queries:
            answer = await page.get(route.path.removeprefix("/api"), **query)
            found[f"{route.path} {json.dumps(query)}"] = still(answer)
    return found


@pytest.mark.parametrize("who", WHO)
async def test_every_list_stays_as_it_was(scene: Scene, browser: OpenBrowser, who: str) -> None:
    page = await browser(scene.outsiders[who])
    before = await everything(page, admin=who == "administrator")
    await scene.secret()
    after = await everything(page, admin=who == "administrator")
    assert not [name for name, answer in after.items() if marked(answer)]
    assert {name: answer for name, answer in after.items() if answer != before[name]} == {}


async def test_the_same_lists_change_for_who_is_in_it(scene: Scene, browser: OpenBrowser) -> None:
    """Else the test above would pass with lists that never change."""
    page = await browser(scene.cat)
    before = await everything(page, admin=False)
    await scene.secret()
    after = await everything(page, admin=False)
    changed = {name.split()[0].removeprefix("/api/") for name, answer in after.items() if answer != before[name]}
    assert changed == {"chats", "todo", "joins", "questions", "groups", "agents", "standing-agents", "search", "ops"}
