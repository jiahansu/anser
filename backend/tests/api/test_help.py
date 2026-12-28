"""`GET /help`: the facts of the help page, for active users alone. Its texts: frontend/tests/unit/help.test.ts."""

import pytest

from app.models import UserStatus
from app.settings import Settings
from tests.api import contract
from tests.api.conftest import OpenBrowser
from tests.support import World

NOTHING_SET = {"film_zh": None, "film_en": None, "file_max_mb": 50, "files_per_message": 10, "file_ttl_hours": 24}


async def test_the_facts_of_the_help_page(
    browser: OpenBrowser, world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`get` holds the shape against `HelpOut` of types.ts."""
    ann = await browser(await world.user("ann"))
    # No name of an administrator: by design there is none on this page.
    assert await ann.get("/help") == NOTHING_SET
    for name, value in {"help_video_zh": "film-zh-111", "file_max_mb": 20, "file_ttl_hours": 72}.items():
        monkeypatch.setattr(settings, name, value)
    root = await browser(await world.user("boss", admin=True))
    facts = {"film_zh": "film-zh-111", "film_en": None, "file_max_mb": 20, "files_per_message": 10, "file_ttl_hours": 72}
    assert await ann.get("/help") == await root.get("/help") == facts
    assert set(contract.types().fields_of("HelpOut")) == set(facts)


@pytest.mark.parametrize(
    ("status", "code"),
    [
        (UserStatus.PENDING, "ACCOUNT_PENDING"),
        (UserStatus.REJECTED, "ACCOUNT_REJECTED"),
        (UserStatus.DISABLED, "ACCOUNT_DISABLED"),
    ],
)
async def test_the_videos_ids_are_given_to_no_other_account(
    browser: OpenBrowser, world: World, status: UserStatus, code: str
) -> None:
    visitor = await browser(await world.user("pat", status=status))
    await visitor.refused(403, code, "GET", "/help")


async def test_nor_to_somebody_who_is_not_signed_in(
    browser: OpenBrowser, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "help_video_zh", "film-zh-111")
    answer = await (await browser(None)).call("GET", "/help")
    assert answer.status_code == 401 and "film-zh-111" not in answer.text
