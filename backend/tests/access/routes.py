"""Every route of the web server, and what it may tell somebody outside of a private group.

A route is here with calls that name something of the group, or with the reason why no call of it can. A new route has to be
added, or test_routes.py fails.
"""

from dataclasses import dataclass, field
from typing import Any, NamedTuple

from tests.pictures import plain


class Route(NamedTuple):
    method: str
    path: str


@dataclass(frozen=True)
class Call:
    """`{name}` in path, body and query stands for something of the private group, or for what does not exist (`stand_ins`)."""

    path: str
    body: Any = None
    query: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class Free:
    """No call can name anything of a group."""

    why: str


@dataclass(frozen=True)
class Lists:
    """Names nothing, tells much: held against the same list without the private group (test_lists.py)."""

    queries: tuple[dict[str, str], ...] = ({},)


LINK = Free("whoever holds the link: it is made for one agent or person, and asked again at each use (test_was_in.py)")
ACCOUNTS = Free("accounts, which everybody sees")
OWN = Free("the caller's own account or browser")
COMPUTERS = Free("the caller's own computers and what was opened there: tests/api/test_launchers.py")
BY_LAUNCHER = Free("by a launcher's key, for its own user: tests/api/test_launchers.py")
NOT_THERE = Free("answers what has no address")

_FIND = {"q": "zan"}
_NAMED = ({"group": "{group}"}, {"agent": "{agent}"}, {"agent": "{worker}"})
_PLACES = ({"around": "{message}"}, {"before": "{message}"}, {"after": "{message}"})
_TEXT = {"text": "hello"}

RULES: dict[Route, Free | Lists | tuple[Call, ...]] = {
    Route("GET", "/healthz"): Free("the state of the server"),
    Route("PUT", "/files/up/{token}"): LINK,
    Route("GET", "/files/dl/{token}"): LINK,
    Route("GET", "/files/key/{token}"): LINK,
    Route("*", "/files/{path:path}"): NOT_THERE,
    Route("*", "/api/{path:path}"): NOT_THERE,
    Route("*", "/mcp"): Free("the tools: test_tools.py"),
    Route("GET", "/api/auth/options"): OWN,
    Route("GET", "/api/auth/microsoft/start"): OWN,
    Route("GET", "/api/auth/microsoft/callback"): OWN,
    Route("GET", "/api/auth/google/start"): OWN,
    Route("GET", "/api/auth/google/callback"): OWN,
    Route("POST", "/api/auth/logout"): OWN,
    Route("GET", "/api/me"): Lists(),
    Route("PATCH", "/api/me"): OWN,
    Route("PUT", "/api/me/news"): OWN,
    Route("POST", "/api/me/picture"): OWN,
    Route("DELETE", "/api/me/picture"): OWN,
    Route("GET", "/api/pictures/{name}"): ACCOUNTS,
    Route("GET", "/api/admin/users"): Lists(({}, {"status": "active"})),
    Route("POST", "/api/admin/users"): ACCOUNTS,
    Route("POST", "/api/admin/users/{user_id}/{decision}"): ACCOUNTS,
    Route("DELETE", "/api/admin/users/{user_id}"): ACCOUNTS,
    Route("PATCH", "/api/admin/users/{user_id}"): ACCOUNTS,
    Route("GET", "/api/admin/domains"): Lists(),
    Route("POST", "/api/admin/domains"): ACCOUNTS,
    Route("DELETE", "/api/admin/domains/{domain_id}"): ACCOUNTS,
    Route("GET", "/api/admin/backup"): Lists(),
    Route("PATCH", "/api/admin/backup"): Free("the settings of the backup"),
    Route("POST", "/api/admin/backup/run"): Free("the settings of the backup"),
    Route("GET", "/api/chats"): Lists(),
    Route("GET", "/api/todo"): Lists(),
    Route("GET", "/api/joins"): Lists(),
    Route("POST", "/api/joins/{join_id}/approve"): (Call("/joins/{join}/approve", {"code": "ABC-DEF"}),),
    Route("POST", "/api/joins/{join_id}/reject"): (Call("/joins/{join}/reject"),),
    Route("GET", "/api/invites/{invite_id}"): (Call("/invites/{bringing}"),),
    Route("GET", "/api/invites/{invite_id}/lines/{line_id}"): (Call("/invites/{agreed}/lines/{line}"),),
    Route("POST", "/api/invites/{invite_id}/approve"): (Call("/invites/{bringing}/approve"),),
    Route("POST", "/api/invites/{invite_id}/reject"): (Call("/invites/{bringing}/reject"),),
    Route("POST", "/api/invites/{invite_id}/withdraw"): (
        Call("/invites/{bringing}/withdraw"),
        Call("/invites/{agreed}/withdraw"),
    ),
    Route("GET", "/api/questions"): Lists(({}, {"status": "answered"})),
    Route("GET", "/api/questions/{qid}"): (Call("/questions/{question}"), Call("/questions/{answered}")),
    Route("POST", "/api/questions/{qid}/answer"): (
        Call("/questions/{question}/answer", {"text": "A"}),
        Call("/questions/{answered}/answer", {"text": "A"}),
        Call("/questions/{question}/answer", {"answers": [{"picked": [0], "own_words": ""}]}),
    ),
    Route("GET", "/api/groups"): Lists(),
    Route("POST", "/api/groups"): Free("a new group"),
    Route("GET", "/api/groups/{gid}"): (Call("/groups/{group}"),),
    Route("PATCH", "/api/groups/{gid}"): (
        Call("/groups/{group}", {"name": "Mine"}),
        Call("/groups/{group}", {"icon": "code"}),
        Call("/groups/{group}", {"paused": True}),
        Call("/groups/{group}", {"public": True}),
        Call("/groups/{group}", {"owner_id": "{person}"}),
        Call("/groups/{group}", {"lead_agent_id": None}),
        Call("/groups/{group}", {"lead_agent_id": "{agent}"}),
        Call("/groups/{open}", {"lead_agent_id": "{agent}"}),
    ),
    Route("PUT", "/api/groups/{gid}/announcement"): (
        Call("/groups/{group}/announcement", {"text": "rules", "replaces": None}),
        Call("/groups/{group}/announcement", {"text": "rules", "replaces": "{message}"}),
    ),
    Route("DELETE", "/api/groups/{gid}"): (Call("/groups/{group}"),),
    Route("PUT", "/api/groups/{gid}/picture"): (Call("/groups/{group}/picture", plain()),),
    Route("GET", "/api/groups/{gid}/pictures/{name}"): (
        Call("/groups/{group}/pictures/{look}"),
        Call("/groups/{open}/pictures/{look}"),
    ),
    Route("GET", "/api/groups/{gid}/messages"): (
        Call("/groups/{group}/messages"),
        *(Call("/groups/{group}/messages", query=at) for at in _PLACES),
        *(Call("/groups/{open}/messages", query=at) for at in _PLACES[:1]),
    ),
    Route("POST", "/api/groups/{gid}/messages"): (
        Call("/groups/{group}/messages", _TEXT),
        Call("/groups/{group}/messages", _TEXT | {"to_agent_id": "{agent}"}),
        Call("/groups/{group}/messages", _TEXT | {"to_agent_id": "{served}"}),
        Call("/groups/{open}/messages", _TEXT | {"to_agent_id": "{agent}"}),
        Call("/groups/{group}/messages", _TEXT | {"reply_to": "{message}"}),
        Call("/groups/{open}/messages", _TEXT | {"reply_to": "{message}"}),
    ),
    Route("POST", "/api/groups/{gid}/files"): (
        Call("/groups/{group}/files", {"file_ids": ["{file}"], "text": ""}),
        Call("/groups/{open}/files", {"file_ids": ["{file}"], "text": ""}),
        Call("/groups/{open}/files", {"file_ids": ["{drawn}"], "text": ""}),
        Call("/groups/{open}/files", {"file_ids": ["{file}"], "text": "", "reply_to": "{message}"}),
    ),
    Route("POST", "/api/groups/{gid}/read"): (
        Call("/groups/{group}/read", {"message_id": "{message}"}),
        Call("/groups/{open}/read", {"message_id": "{message}"}),
    ),
    Route("GET", "/api/people"): Lists((_FIND, {"q": "ann"}, {"q": "example"}, {"writable": "true", "limit": "200"})),
    Route("GET", "/api/people/{uid}"): Free("accounts, which everybody sees; their chats: test_person_chats.py"),
    Route("GET", "/api/people/{uid}/direct"): (Call("/people/{somebody}/direct", query=_PLACES[0]),),
    Route("GET", "/api/people/{uid}/direct/names"): Free("held against the same without the group: test_mentions.py"),
    Route("POST", "/api/people/{uid}/direct"): (Call("/people/{somebody}/direct", _TEXT | {"reply_to": "{message}"}),),
    Route("POST", "/api/people/{uid}/direct/files"): (
        Call("/people/{somebody}/direct/files", {"file_ids": ["{file}"], "text": ""}),
        Call("/people/{somebody}/direct/files", {"file_ids": ["{drawn}"], "text": "", "reply_to": "{message}"}),
    ),
    Route("POST", "/api/people/{uid}/direct/read"): (Call("/people/{somebody}/direct/read", {"message_id": "{message}"}),),
    Route("POST", "/api/groups/{gid}/people"): (
        Call("/groups/{group}/people", {"email": "cat@example.com"}),
        Call("/groups/{group}/people", {"email": "nobody@example.com"}),
    ),
    Route("DELETE", "/api/groups/{gid}/people/{uid}"): (
        Call("/groups/{group}/people/{person}"),
        Call("/groups/{group}/people/{me}"),
    ),
    Route("DELETE", "/api/groups/{gid}/invitations/{invitation_id}"): (
        Call("/groups/{group}/invitations/{invitation}"),
        Call("/groups/{open}/invitations/{invitation}"),
    ),
    Route("POST", "/api/groups/{gid}/members/{aid}/kick"): (
        Call("/groups/{group}/members/{agent}/kick"),
        Call("/groups/{group}/members/{served}/kick"),
        Call("/groups/{open}/members/{agent}/kick"),
    ),
    Route("POST", "/api/groups/{gid}/members"): (
        Call("/groups/{group}/members", {"agent_id": "{roamer}"}),
        Call("/groups/{group}/members", {"agent_id": "{served}"}),
        Call("/groups/{open}/members", {"agent_id": "{agent}"}),
    ),
    Route("DELETE", "/api/groups/{gid}/members/{aid}"): (
        Call("/groups/{group}/members/{served}"),
        Call("/groups/{group}/members/{agent}"),
        Call("/groups/{open}/members/{agent}"),
    ),
    Route("GET", "/api/agents"): Lists(({}, {"ended": "true"}, {"kind": "session"}, _FIND, {"presence": "offline"})),
    Route("GET", "/api/agents/{aid}"): (Call("/agents/{agent}"), Call("/agents/{worker}")),
    Route("GET", "/api/agents/{aid}/messages"): (
        Call("/agents/{agent}/messages"),
        Call("/agents/{worker}/messages", query={"around": "{message}"}),
        Call("/agents/{served}/messages", query={"around": "{message}"}),
    ),
    Route("PATCH", "/api/agents/{aid}"): (
        Call("/agents/{agent}", {"alias": "mine"}),
        Call("/agents/{agent}", {"public": True}),
        Call("/agents/{worker}", {"alias": None}),
        Call("/agents/{agent}", {"icon": "code"}),
        Call("/agents/{worker}", {"icon": None}),
        Call("/agents/{agent}", {"purpose": "mine"}),
        Call("/agents/{worker}", {"purpose": None}),
    ),
    Route("PUT", "/api/agents/{aid}/picture"): (
        Call("/agents/{agent}/picture", plain()),
        Call("/agents/{worker}/picture", plain()),
    ),
    Route("GET", "/api/agents/{aid}/pictures/{name}"): (
        Call("/agents/{agent}/pictures/{face}"),
        Call("/agents/{worker}/pictures/{face}"),
    ),
    Route("POST", "/api/agents/{aid}/remove"): (Call("/agents/{agent}/remove"), Call("/agents/{worker}/remove")),
    Route("GET", "/api/agents/{aid}/direct"): (Call("/agents/{agent}/direct"), Call("/agents/{worker}/direct")),
    Route("GET", "/api/agents/{aid}/direct/names"): (Call("/agents/{agent}/direct/names"), Call("/agents/{worker}/direct/names")),
    Route("POST", "/api/agents/{aid}/direct"): (
        Call("/agents/{agent}/direct", _TEXT),
        Call("/agents/{worker}/direct", _TEXT),
        Call("/agents/{agent}/direct", _TEXT | {"reply_to": "{message}"}),
        Call("/agents/{worker}/direct", _TEXT | {"reply_to": "{message}"}),
    ),
    Route("POST", "/api/agents/{aid}/direct/files"): (
        Call("/agents/{agent}/direct/files", {"file_ids": ["{file}"], "text": ""}),
    ),
    Route("POST", "/api/agents/{aid}/direct/read"): (
        Call("/agents/{agent}/direct/read", {"message_id": "{message}"}),
        Call("/agents/{served}/direct/read", {"message_id": "{message}"}),
    ),
    Route("GET", "/api/standing-agents"): Lists(),
    Route("POST", "/api/admin/standing-agents"): Free("a new agent"),
    Route("PATCH", "/api/admin/standing-agents/{aid}"): (
        Call("/admin/standing-agents/{agent}", {"name": "Other"}),
        Call("/admin/standing-agents/{agent}", {"disabled": True}),
        Call("/admin/standing-agents/{agent}", {"allowed_sources": []}),
    ),
    Route("POST", "/api/admin/standing-agents/{aid}/rotate-key"): (Call("/admin/standing-agents/{agent}/rotate-key"),),
    Route("GET", "/api/agent/wake"): Free("by the agent's key, for its own inbox: tests/mcp/test_standing.py"),
    Route("POST", "/api/agent/launcher/pair"): BY_LAUNCHER,
    Route("GET", "/api/agent/launcher/pair"): BY_LAUNCHER,
    Route("DELETE", "/api/agent/launcher/pair"): BY_LAUNCHER,
    Route("POST", "/api/agent/launcher/report"): BY_LAUNCHER,
    Route("POST", "/api/agent/launcher/poll"): BY_LAUNCHER,
    Route("GET", "/api/launchers"): Lists(),
    Route("PATCH", "/api/launchers/{launcher_id}"): COMPUTERS,
    Route("DELETE", "/api/launchers/{launcher_id}"): COMPUTERS,
    Route("POST", "/api/launchers/{launcher_id}/approve"): COMPUTERS,
    Route("POST", "/api/launchers/{launcher_id}/reject"): COMPUTERS,
    Route("POST", "/api/launchers/{launcher_id}/restore"): COMPUTERS,
    Route("POST", "/api/launchers/{launcher_id}/start"): (
        Call("/launchers/{join}/start", {"group_id": "{group}", "cli": "codex", "name": "one", "folder_id": "f"}),
    ),
    Route("POST", "/api/launchers/{launcher_id}/take-back"): COMPUTERS,
    Route("POST", "/api/launchers/{launcher_id}/dismiss"): COMPUTERS,
    Route("POST", "/api/runs/{run_id}/stop"): COMPUTERS,
    Route("POST", "/api/files"): Free("a new file, which nobody sees yet"),
    Route("GET", "/api/files/{fid}"): (Call("/files/{file}"), Call("/files/{drawn}")),
    Route("GET", "/api/files/{fid}/picture"): (Call("/files/{drawn}/picture"), Call("/files/{file}/picture")),
    Route("GET", "/api/files/{fid}/play"): (Call("/files/{file}/play"), Call("/files/{drawn}/play")),
    Route("DELETE", "/api/files/{fid}"): (Call("/files/{file}"), Call("/files/{drawn}")),
    Route("GET", "/api/search"): (
        *(Call("/search", query={"q": "zanzibar"} | one) for one in _NAMED),
        Call("/search", query={"group": "{group}"}),
        Call("/search", query={"agent": "{agent}"}),
        Call("/search", query={"q": "zanzibar", "before": "{message}"}),
    ),
    Route("GET", "/api/ops"): (*(Call("/ops", query=one) for one in _NAMED),),
    Route("GET", "/api/connect/code"): OWN,
    Route("POST", "/api/connect/code"): OWN,
    Route("GET", "/api/connect"): Lists(),
    Route("GET", "/api/help"): Lists(),
    Route("GET", "/api/events"): Free("what it sends: test_hints.py"),
}
# These answer with a list, whatever is named, and are compared as lists too.
ALSO_LISTS: dict[Route, Lists] = {
    Route("GET", "/api/search"): Lists(({"q": "zanzibar"}, {"q": "hello"}, {"q": ""}, {"kind": "file"})),
    Route("GET", "/api/ops"): Lists(({}, {"limit": "200"}, {"action": "person_invited"}, {"action": "group_created"})),
}
