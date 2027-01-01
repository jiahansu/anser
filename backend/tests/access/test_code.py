"""What reading the code shows: one place decides who sees what, and nobody goes around it."""

import ast
from collections.abc import Iterator
from pathlib import Path

from app.services.oplog import LOG_READERS, OF_GROUPS, Action
from app.texts import Event
from tests.support import EVENT_FACTS

APP = Path(__file__).parents[2] / "app"
ACCESS = "services/access.py"
# What finds a row by a public id or a name outside of access.py, and why it may.
LOOKS_UP = {
    ("services/agent_looks.py", "Agent.public_id"): "the picture an agent wears: beside `sees_look`",
    ("services/attachments.py", "File.public_id"): "the caller's own files",
    ("services/directory.py", "Agent.public_id"): "the search box of the agents: beside `sees_agent`",
    ("services/first_people.py", "Group.public_id"): "at the start, the groups that a restore shut: no caller",
    ("services/files.py", "File.public_id"): "beside `reads_message`, or `_may_fetch` of the agent",
    ("services/identity.py", "Agent.public_id"): "the agent of a key, with the key",
    ("services/questions.py", "Question.public_id"): "beside `reads_question`, or the agent's own",
}
# Who tells everybody, and why.
EVERYBODY = {
    ACCESS: "a public group, a public agent",
    "services/sharing.py": "an agent became public, or is not any more",
    "services/group_people.py": "a group became public, or is not any more",
    "services/user_pictures.py": "somebody has another picture: never who",
    "services/users.py": "who can be written to in private: everybody sees the active accounts",
}


def modules() -> Iterator[tuple[str, ast.Module]]:
    for path in sorted(APP.rglob("*.py")):
        yield path.relative_to(APP).as_posix(), ast.parse(path.read_text())


def _name(node: ast.AST) -> str:
    """`Group.name`, also where it stands in `func.lower(...)`."""
    if isinstance(node, ast.Call) and len(node.args) == 1:
        return _name(node.args[0])
    return ast.unparse(node) if isinstance(node, ast.Attribute) else ""


def test_nobody_else_looks_up_by_public_id_or_name() -> None:
    names = {f"{model}.public_id" for model in ("Group", "Agent", "Question", "File")} | {"Group.name"}
    found = set()
    for path, tree in modules():
        for node in ast.walk(tree):
            compared = [node.left, *node.comparators] if isinstance(node, ast.Compare) else []
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
                compared = [node.func.value] if node.func.attr in ("in_", "like", "ilike", "icontains") else []
                # `names.is_called(Group.name, ...)`
                compared = node.args[:1] if node.func.attr == "is_called" else compared
            found |= {(path, name) for one in compared if (name := _name(one)) in names}
    elsewhere = {one for one in found if one[0] != ACCESS}
    assert elsewhere == set(LOOKS_UP)
    assert {name for path, name in found if path == ACCESS} >= {"Group.public_id", "Group.name", "Agent.public_id"}


def test_only_these_tell_everybody() -> None:
    using = set()
    for path, tree in modules():
        imported = {a.name for node in ast.walk(tree) if isinstance(node, ast.ImportFrom) for a in node.names}
        if "EVERYONE" in imported:
            using.add(path)
    assert using == set(EVERYBODY)


def test_every_hint_says_whom_it_is_for() -> None:
    """A forgotten argument must not reach everybody: there is no default, and nobody passes a star."""
    calls = [
        (path, node)
        for path, tree in modules()
        for node in ast.walk(tree)
        if isinstance(node, ast.Call) and ast.unparse(node.func).rsplit(".", 1)[-1] == "send_hint"
    ]
    assert len(calls) > 15
    assert [path for path, node in calls if "users" not in {k.arg for k in node.keywords}] == []


def test_every_action_of_the_log_has_its_readers() -> None:
    """A row that names a group is for who sees the group; the others say for whom they are."""
    assert set(LOG_READERS) | OF_GROUPS == set(Action)
    assert not set(LOG_READERS) & OF_GROUPS


def test_every_notice_has_its_facts() -> None:
    """What a new one tells of a group is looked at once more: tests/support.py."""
    assert {kind for kind, _ in EVENT_FACTS} == {str(event) for event in Event}
