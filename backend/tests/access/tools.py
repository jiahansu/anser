"""Every tool and task method, and what it may tell an agent that is not in a private group. As routes.py: a new one has to be
added, or test_tools.py fails."""

from typing import Any

from tests.access.routes import Free, Lists

type Arguments = dict[str, Any]

_ASK = {"text": "Which one?"}
_FILE = {"name": "report.txt", "size": 5}
_MINE = {"user_email": "{email}", "agent_name": "mine"}

TOOLS: dict[str, Free | Lists | tuple[Arguments, ...]] = {
    # `connect_code`: None: with the key alone. Else the client adds the code of its user.
    "join_group": ({"group": "{group}", **_MINE, "connect_code": None}, {"group": "{group}", **_MINE}),
    "create_group": Free("a new group"),
    "leave_group": ({"group": "{group}"},),
    "delete_group": ({"group": "{group}"},),
    "list_groups": Lists(),
    "group_info": ({"group": "{group}"},),
    "set_announcement": (
        {"group": "{group}", "text": "rules"},
        {"group": "{group}", "text": "rules", "replaces": "{message}"},
        {"group": "{open}", "text": "rules", "replaces": "{message}"},
    ),
    "invite_agents": ({"group": "{group}", "new_sessions": ["tests"], "reason": "to test"},),
    "send_message": (
        *({"text": "hello", "group": "{group}", "to": to} for to in ("all", "lead", "user", "{agent}", "{served}", "{address}")),
        *({"text": "hello", "group": "{open}", "to": to} for to in ("{agent}", "{agent_name}", "{alias}")),
        *({"text": "hello", "to": to} for to in ("{agent}", "{agent_name}")),
    ),
    "ask_user": (
        _ASK | {"group": "{group}"},
        _ASK | {"group": "{group}", "to": "{address}"},
    ),
    "resolve_question": (
        {"question_id": "{question}", "withdrawn": True},
        {"question_id": "{answered}", "answer": "A"},
    ),
    "share_file": (
        _FILE | {"group": "{group}", "to": "all"},
        _FILE | {"group": "{group}", "to": "{agent}"},
        _FILE | {"group": "{open}", "to": "{agent}"},
    ),
    "get_file": ({"file_id": "{file}"}, {"file_id": "{drawn}"}),
    "wait_for_messages": Free("its own inbox: test_was_in.py"),
    "check_messages": Free("its own inbox: test_was_in.py"),
    "read_history": (
        {"group": "{group}"},
        {"group": "{group}", "before": "{message}"},
        {"with": "{address}"},
    ),
    "whoami": Lists(),
}
OWN_WAIT = Free("whoever holds the id of its own wait: test_was_in.py")
TASKS = {"tasks/get": OWN_WAIT, "tasks/update": OWN_WAIT, "tasks/cancel": OWN_WAIT}
