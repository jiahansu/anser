"""The real application without the web API, for `uvicorn --factory`: these tests must not depend on it.

`TEST_ANSWER_SECONDS`: how long the last look into the database takes before a wait is answered, as on a busy machine.
"""

import asyncio
import os
from typing import Any

from fastapi import FastAPI

from app import main
from app.mcp_server import tools

_adapter = main._adapter


def _slow_answers(seconds: float) -> None:
    unread = tools._unread

    async def slowly(*args: Any) -> Any:
        await asyncio.sleep(seconds)
        return await unread(*args)

    tools._unread = slowly


def build() -> FastAPI:
    if seconds := os.environ.get("TEST_ANSWER_SECONDS"):
        _slow_answers(float(seconds))
    main._adapter = lambda name: None if name == "app.api" else _adapter(name)
    try:
        return main.create_app()
    finally:
        main._adapter = _adapter
