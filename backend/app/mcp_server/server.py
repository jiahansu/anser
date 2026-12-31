"""Puts the SDK's server together: tools, Tasks extension, diagnostics."""

from mcp.server.mcpserver import MCPServer
from mcp_types import ToolAnnotations

from app.mcp_server import dump, texts
from app.mcp_server.tasks import WaitTasks
from app.mcp_server.tools import Tools
from app.runtime import Runtime

# Shown to the model from the start; clients may look up the others only when needed (section 7).
CORE = frozenset({"join_group", "wait_for_messages", "check_messages", "send_message", "whoami"})
_ALWAYS = {"anthropic/alwaysLoad": True, "antigravity/alwaysLoad": True}

# Codex and Antigravity decide by these whether to ask the user first. The hub is a closed place: only approved agents and
# signed-in users read what is sent.
_READS = ToolAnnotations(read_only_hint=True, open_world_hint=False)
_ADDS = ToolAnnotations(read_only_hint=False, destructive_hint=False, idempotent_hint=False, open_world_hint=False)
_REPEATABLE = _ADDS.model_copy(update={"idempotent_hint": True})
_ENDS = ToolAnnotations(read_only_hint=False, destructive_hint=True, idempotent_hint=True, open_world_hint=False)
# In the order of section 7.
KINDS = {
    "join_group": _REPEATABLE,
    "create_group": _ADDS,
    "leave_group": _ENDS,
    "delete_group": _ENDS,
    "list_groups": _READS,
    "group_info": _READS,
    # Ends nothing: every earlier version stays, and can be set again.
    "set_announcement": _REPEATABLE,
    "invite_agents": _REPEATABLE,
    "send_message": _ADDS,
    "ask_user": _REPEATABLE,
    "resolve_question": _REPEATABLE,
    "share_file": _ADDS,
    # It makes a link, and changes nothing that anybody sees.
    "get_file": _READS,
    # Not honest, on purpose: they move the read receipt, but a client that asked its user before each wait could
    # never be woken.
    "wait_for_messages": _READS,
    "check_messages": _READS,
    "read_history": _READS,
    # With the connect code in place of a key it opens a request to the agent's user.
    "whoami": _REPEATABLE,
}


def make_server(runtime: Runtime) -> MCPServer:
    tools = Tools(runtime)
    if runtime.settings.dump_mcp:
        dump.switch_on()
    server = MCPServer(
        "anser",
        title="Anser (雁書)",
        instructions=texts.INSTRUCTIONS,
        version="1",
        extensions=[WaitTasks(runtime, tools)],
        middleware=[dump.dump] if runtime.settings.dump_mcp else [],
        # Tools never change while the hub runs, and an open subscription would hold up its shutdown.
        subscriptions=False,
        # Logging is the application's business.
        log_level=None,
    )
    for name, annotations in KINDS.items():
        server.tool(
            name=name,
            description=texts.DESCRIPTIONS[name],
            annotations=annotations,
            meta=_ALWAYS if name in CORE else None,
            structured_output=False,
        )(getattr(tools, name))
    return server
