"""The web API (doc/architecture.md sections 8 and 9). `build(runtime)` is what app/main.py includes under `/api`."""

from fastapi import APIRouter

from app.api import accounts, agents, auth, backup, chats, connect, files, groups, help, launchers, people, records, stream
from app.api.http import METHODS, Route, no_such_address
from app.runtime import Runtime


async def _nowhere() -> None:
    raise no_such_address()


def build(runtime: Runtime) -> APIRouter:
    api = APIRouter(route_class=Route)
    api.include_router(auth.build(runtime))
    for part in (accounts, backup, chats, people, groups, agents, files, launchers, records, connect, help, stream):
        api.include_router(part.router)
    # Else unknown addresses would reach the MCP app, which is mounted at the root.
    api.add_api_route("/{path:path}", _nowhere, methods=METHODS)
    return api
