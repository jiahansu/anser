"""The MCP endpoint `/mcp` (sections 4 and 7): one stateless server for protocol 2026-07-28 and the older ones.

`YANSHU_DUMP_MCP=1` logs every MCP message (dump.py), with keys, approval codes and session ids removed. Off by default.
"""

from mcp.server.transport_security import TransportSecuritySettings

from app.main import McpMount
from app.mcp_server.repair import RepairedBodies
from app.mcp_server.server import make_server
from app.runtime import Runtime
from app.settings import Settings


def build(runtime: Runtime) -> McpMount:
    server = make_server(runtime)
    app = server.streamable_http_app(
        stateless_http=True,
        json_response=False,
        transport_security=TransportSecuritySettings(
            allowed_hosts=runtime.settings.allowed_hosts, allowed_origins=_origins(runtime.settings)
        ),
    )
    return McpMount(RepairedBodies(app), server.session_manager.run)


def _origins(settings: Settings) -> list[str]:
    """Only browsers send one: our own site and tools on this machine."""
    return [settings.public_url, *(f"http://{host}{port}" for host in ("localhost", "127.0.0.1") for port in ("", ":*"))]
