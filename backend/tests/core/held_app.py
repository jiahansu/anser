"""For test_app.py: the application without its adapters, plus one call that waits, as an MCP tool would, and one
that hangs. The adapters have their own tests (tests/api, tests/mcp)."""

import json
import time

from fastapi import FastAPI, Request

from app import main
from app.services import calls
from app.services.identity import Credentials
from app.waiting import hold


def build() -> FastAPI:
    main._adapter = lambda _name: None
    app = main.create_app()

    async def wait(request: Request) -> dict[str, object]:
        runtime = request.app.state.runtime
        async with runtime.db.transaction() as session:
            caller = await calls.begin(session, Credentials(agent_key=request.headers["x-key"]), waiting=True)
        result = await hold(runtime.db, runtime.hub, caller, 60)
        return json.loads(json.dumps({"ended": result.ended, "texts": [i.text for i in result.batch.items]}))

    async def hang() -> None:
        time.sleep(60)  # noqa: ASYNC251 - on purpose: the event loop stands still

    # In front of whatever is mounted at the root.
    app.add_api_route("/test-wait", wait, methods=["GET"])
    app.add_api_route("/test-hang", hang, methods=["GET"])
    app.router.routes.insert(0, app.router.routes.pop())
    app.router.routes.insert(0, app.router.routes.pop())
    return app
