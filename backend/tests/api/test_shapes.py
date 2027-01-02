"""The API against the web UI's own files: `frontend/src/api/types.ts` (shapes) and `index.ts` (the calls it makes).

Every answer of every test in this folder is checked the same way (tests/api/support.py, `check_answer`); here the
reader itself is tested, each route is matched, and one scene with a bit of everything goes through all of them.
"""

import json
import re
from datetime import timedelta
from typing import Any

import pytest
from fastapi import FastAPI

from app import clock, pictures, texts
from app.api import wording
from app.api.http import METHODS
from app.errors import Code
from app.mcp_server.texts import ARGUMENTS
from app.models import UserStatus
from app.services import attachments, checks, connect_codes, forms, key_file, members, messages, questions, recognition
from app.services.identity import Credentials
from app.settings import Settings
from tests.api import contract
from tests.api.conftest import OpenBrowser
from tests.api.support import NOT_CALLED, Browser, check_answer, check_refusal
from tests.support import EVENT_FACTS, World, has_no_han, page_event

# --- the reader ---

REF = {"id": "g-1", "name": "Alpha"}


def problems(kind: str, value: object) -> list[str]:
    return contract.types().problems(kind, value)


def test_the_reader_takes_what_fits() -> None:
    assert problems("GroupRef", REF) == []
    assert problems("List<GroupRef>", {"items": [REF, REF], "next": None}) == []
    assert problems("AgentRef | UserRef | null", None) == []
    assert problems("AgentRef | UserRef | null", {"id": "u", "name": "Ann", "email": "ann@example.com", "picture": None}) == []
    assert problems("Hint", {"type": "message", "group_id": "g-1"}) == []
    assert problems("AdminWarning", {"kind": "backup_old", "at": None}) == []
    assert problems("Record<string, unknown>", {"anything": [1, None]}) == []


@pytest.mark.parametrize(
    ("kind", "value", "said"),
    [
        ("GroupRef", {"id": "g-1"}, "$.name: missing"),
        ("GroupRef", {**REF, "extra": 1}, "$.extra: not in the type"),
        ("GroupRef", {"id": 5, "name": "Alpha"}, "$.id: int is not a string"),
        ("GroupRef", {"id": None, "name": "Alpha"}, "$.id: null is not a string"),
        ("GroupRef", [REF], "$: list is not an object"),
        ("List<GroupRef>", {"items": [REF, {"id": "g-2"}], "next": None}, "$.items[1].name: missing"),
        ("List<GroupRef>", {"items": [REF]}, "$.next: missing"),
        ("List<GroupRef>", {"items": REF, "next": None}, "$.items: dict is not a list"),
        ("Presence", "online", "fits no alternative"),
        ("AgentRef | UserRef | null", REF, "fits no alternative"),
        ("AgentRef", {**REF, "brand": "emacs"}, "$.brand: fits no alternative"),
        ("Hint", {"type": "chat"}, "is none of HINT_TYPES"),
        ("Hint", {"type": "chats", "user": "x"}, "$.user: not in the type"),
        ("AuthOptions", {"microsoft": 1, "google": False, "dev": False}, "$.microsoft: int is not a boolean"),
        ("Receipt", {"acked": True, "offered": 0, "unconfirmed": 0, "pending": 0}, "$.acked: bool is not a number"),
        ("AdminWarning", {"kind": "backup_old", "at": "2026-12-26T10:00:00"}, "has no offset"),
        ("AdminWarning", {"kind": "backup_old", "at": "yesterday"}, "is not an ISO 8601 instant"),
        ("SystemEvent", page_event("kicked", reason="retired"), "'retired' is in no list of EVENT_REASONS"),
        # Inherited fields count too.
        ("MeOut", {"admins": None}, "$.email: missing"),
        ("NewKey", {}, "$.agent_key: missing"),
    ],
)
def test_the_reader_says_what_differs(kind: str, value: object, said: str) -> None:
    assert any(said in problem for problem in problems(kind, value)), problems(kind, value)


def test_the_reader_refuses_what_it_does_not_know() -> None:
    with pytest.raises(contract.Unsupported):
        contract.Types("export type A = keyof B")
    with pytest.raises(contract.Unsupported):
        contract.Types("export enum A { B }")
    with pytest.raises(contract.Unsupported):
        problems("NoSuchType", {})


def test_the_lists_both_sides_share() -> None:
    """The page has a text in each of its languages for every entry (section 15), so the lists must be the backend's own.

    `CONNECT_STEPS`: test_connect.py.
    """
    declared = contract.types().constants
    assert declared["QUESTION_TEMPLATES"] == forms.TEMPLATES and contract.types().tables["FIXED_CHOICES"] == forms.FIXED
    assert sorted(declared["SYSTEM_EVENTS"]) == sorted(map(str, texts.Event))
    assert (declared["GROUP_ICONS"], declared["GROUP_COLORS"]) == (checks.GROUP_ICONS, checks.GROUP_COLORS)
    # nginx makes the last one itself (frontend/nginx.conf).
    known = [*map(str, wording.PAGE_CODES), *wording.OWN_CODES, "TOO_MANY_CONNECTIONS"]
    assert sorted(declared["ERROR_CODES"]) == sorted(known)
    # Every code is either one a page can get, with its texts, or one that `/api` never answers: a new one has to be put
    # in a list.
    assert sorted(Code) == sorted([*wording.PAGE_CODES, *wording.NOT_PAGE_CODES])
    # Every reason the hub gives is one the page can tell apart: the same table on both sides, a sentence's facts for each.
    reasons = {str(kind): {reason for reason in given if reason} for kind, given in texts.REASONS.items()}
    assert reasons == {kind: set(given) for kind, given in contract.types().tables["EVENT_REASONS"].items()}
    assert set(EVENT_FACTS) == {(str(kind), reason) for kind in texts.Event for reason in texts.REASONS.get(kind, (None,))}
    # What a search finds a system message by is what its sentence shows: the names among those facts (`agent` is
    # stored as `name`), of every reason of the type together.
    shown: dict[str, set[str]] = {}
    for (kind, _), needed in EVENT_FACTS.items():
        shown.setdefault(kind, set()).update(
            {"agent": "name"}.get(fact, fact) for fact in needed if fact not in ("limit", "days")
        )
    shown["joined"].add("inviter")  # only of one that an agent brought in
    assert {kind: names for kind, names in shown.items() if names} == {str(k): set(v) for k, v in texts.SHOWN_NAMES.items()}
    for (kind, reason), needed in EVENT_FACTS.items():
        assert problems("SystemEvent", page_event(kind, reason=reason)) == [], (kind, reason)
        assert set(needed) <= set(contract.types().fields_of("SystemEvent")) - {"type", "reason"}


@pytest.mark.parametrize(("language", "text"), [("zh-TW", "好嗎？"), ("zh-CN", "好吗？"), ("en", "Well?")])
def test_a_fixed_choice_reads_alike_in_the_terminal_and_on_the_page(language: str, text: str) -> None:
    """In what an agent prints for its user the hub words them (section 15); on the page the catalogues do."""
    page = json.loads((contract.CATALOGUES / language / "question.json").read_text())["question"]["fixed"]
    assert set(page) == {code for codes in forms.FIXED.values() for code in codes}
    for template, codes in forms.FIXED.items():
        form = forms.take(text, template=template)
        assert form and [o["label"] for o in form[0]["options"]] == list(codes)
        printed = forms.printed(text, form, "").split("\n")[1:3]
        assert printed == [f"{letter}) {page[code].lower()}" for letter, code in zip("AB", codes, strict=True)]


def test_the_reader_holds_a_refusal_against_its_type() -> None:
    check_refusal({"code": "GROUP_NOT_FOUND", "message": "There is no such group."})
    check_refusal({"code": "QUESTION_CLOSED", "message": "Closed.", "status": "expired", "answer": None, "answered_via": None})
    check_refusal({"code": "KEY_REQUIRED", "message": "Send the key."}, for_page=False)
    for wrong in (
        {"code": "GROUP_NOT_FOUND"},
        {"code": "GROUP_NOT_FOUND", "message": " "},
        {"code": "GROUP_NOT_FOUND", "message": "找不到這個群組。"},
        {"code": "GROUP_NOT_FOUND", "message": "There is no such group.", "candidates": ["g-222222222222"]},
        {"code": "INVALID_INPUT", "message": "name is empty.", "limit": "40"},
        # Not a code the page has a text for.
        {"code": "KEY_REQUIRED", "message": "Send the key."},
    ):
        with pytest.raises(AssertionError):
            check_refusal(wrong)


def test_what_nginx_answers_itself_is_a_refusal_too() -> None:
    """frontend/nginx.conf: the same form and language as the backend's, for pages, agents and shells alike."""
    conf = (contract.FRONTEND_API.parents[1] / "nginx.conf").read_text()
    answers = [json.loads(body) for body in re.findall(r"return \d+ '(\{.*\})';", conf)]
    assert all(answer.keys() == {"error"} for answer in answers)
    codes = [answer["error"]["code"] for answer in answers]
    assert sorted(codes) == ["FILE_TOO_LARGE", "NOT_FOUND", "PICTURE_TOO_LARGE", "TOO_MANY_CONNECTIONS", "UNAVAILABLE"]
    for answer in answers:
        # The file limit is met on /files only, by an agent's shell.
        check_refusal(answer["error"], for_page=answer["error"]["code"] != "FILE_TOO_LARGE")
    # A picture that is too large gets the same answer from whichever of the two refuses it.
    assert {"code": "PICTURE_TOO_LARGE", "message": pictures.too_large().message} in [answer["error"] for answer in answers]
    assert f"client_max_body_size {pictures.MAX_BYTES // 1024}k;" in conf


def test_the_agents_are_told_the_labels_the_page_shows() -> None:
    """A join without proof sends the user to a page by its address and its name in the menu, for a code by its name there:
    in both languages, since an agent speaks its user's."""
    refusals = [
        connect_codes.refusal(code, tool, keyed=keyed).message
        for code in (None, "wrong")
        for tool in ("join_group", "create_group")
        for keyed in (False, True)
    ]
    refusals += [connect_codes.refusal_to_recognise(code).message for code in (None, "wrong")]
    refusals.append(connect_codes.too_many(60).message)
    router = (contract.FRONTEND_API.parents[1] / "src/router.ts").read_text()
    assert "path: '/me/connect', name: 'connect'" in router and "'common.page.connect'" in router
    # Read by an agent before it calls, and after its key was lost.
    in_both = [*refusals, ARGUMENTS["connect_code"], recognition._unknown_session().message]
    for language, label, name in (("en", "Connect an agent", "connect code"), ("zh-TW", "連接 agent", "連接碼")):

        def shown(file: str, *keys: str, language: str = language) -> str:
            # The very key the page uses: another text that happens to read the same proves nothing.
            found = json.loads((contract.CATALOGUES / language / f"{file}.json").read_text())
            for key in keys:
                found = found[key]
            return str(found)

        assert shown("common", "common", "page", "connect") == label
        assert all('/me/connect ("Connect an agent" / "連接 agent")' in said and f'"{label}"' in said for said in refusals)
        assert shown("connect", "connect", "code", "copy") == name and all(name in said for said in in_both)
    # In Simplified Chinese the page has the same two labels, character for character: an agent that writes it says them.
    simplified = {"連接 agent": "连接 agent", "連接碼": "连接码"}
    connect, common = (json.loads((contract.CATALOGUES / "zh-CN" / f"{name}.json").read_text()) for name in ("connect", "common"))
    assert [common["common"]["page"]["connect"], connect["connect"]["code"]["copy"]] == list(simplified.values())


@pytest.mark.parametrize("language", ["en", "zh-TW", "zh-CN"])
def test_the_page_tells_what_the_save_command_does(language: str) -> None:
    """An agent refuses a command that does more than its user's text names, and a person reads how it begins."""
    connect = json.loads((contract.CATALOGUES / language / "connect.json").read_text())["connect"]
    told = connect["prompt"]["rest"]
    acts = (
        f" {key_file.FOLDER}",
        "umask 077",
        "chmod 700",
        "chmod -N",
        "xattr",
        "Dropbox",
        ".gitignore",
        " .ignore",
        "hostname",
        "mv",
        "save_with",
    )
    assert [act for act in acts if act not in told] == []
    assert key_file.FOLDER in connect["approve"]["keyFile"]
    begins = "(umask 077; c=./$(git rev-parse"
    assert key_file._save_command("name", "url", None).startswith(begins)
    assert begins in connect["setup"]["note"]["code"] and begins in connect["approve"]["keyFile"]
    start = json.loads((contract.CATALOGUES / language / "help.json").read_text())["help"]["start"]
    assert begins in start["key"]["text"]


def test_every_declared_type_can_be_read() -> None:
    found = contract.types()
    for name in [*found.interfaces, *found.aliases]:
        params = found.interfaces[name].params if name in found.interfaces else ()
        problems(f"{name}<string>" if params else name, object())
    assert {"GroupOut", "MessagePage", "TodoOut", "ConnectOut", "StandingOut"} <= set(found.interfaces)
    assert set(found.fields_of("GroupDetail")) == set(found.fields_of("GroupOut")) | {
        "members",
        "announcement",
        "owner_writable",
        "people",
        "guests",
        "invited",
    }


# --- the routes ---

# Not for the page's fetch: page loads, the stream, and what agents call.
ELSEWHERE = {
    ("GET", "/auth/microsoft/start"),
    ("GET", "/auth/microsoft/callback"),
    ("GET", "/auth/google/start"),
    ("GET", "/auth/google/callback"),
    # In an <img>, by the address an answer gave.
    ("GET", f"/pictures/{'0' * 32}"),
    ("GET", "/events"),
    ("GET", "/agent/wake"),
    # A launcher calls these (tests/api/test_launchers.py).
    *((method, "/agent/launcher/pair") for method in ("POST", "GET", "DELETE")),
    *(("POST", f"/agent/launcher/{call}") for call in ("report", "poll")),
    # Opened as a link, so that the browser saves it: `fileUrl` of index.ts (tests/api/test_files.py).
    ("GET", "/files/f-22222222"),
    # Loaded as an image, from the address in `GroupOut.picture` (tests/api/test_pictures.py).
    ("GET", f"/groups/g-222222222222/pictures/{'0' * 32}"),
    # As that of a group, from `look` (tests/api/test_agent_looks.py).
    ("GET", f"/agents/a-22222222/pictures/{'0' * 32}"),
    # Fetched as bytes for the preview: `pictureUrl` (tests/api/test_attachments.py).
    ("GET", "/files/f-22222222/picture"),
    # The address of a player: `playUrl` (tests/api/test_attachments.py).
    ("GET", "/files/f-22222222/play"),
}
UUID = "01900000-0000-7000-8000-000000000000"
IDS = {
    "gid": "g-222222222222",
    "aid": "a-22222222",
    "qid": "q-22222222",
    "fid": "f-22222222",
    "name": "0" * 32,
    "run_id": "r-22222222",
    "decision": "approve",
    **dict.fromkeys(("user_id", "join_id", "domain_id", "uid", "invitation_id", "invite_id", "line_id", "launcher_id"), UUID),
}


def api_routes(app: FastAPI) -> set[tuple[str, str]]:
    """Every route of the API with sample ids in its path, without the ones that answer unknown addresses and the links."""
    found: set[tuple[str, str]] = set()

    def walk(items: Any) -> None:
        for route in items:
            if inner := getattr(route, "original_router", None):
                walk(inner.routes)
            elif "{path:path}" not in route.path and "{token}" not in route.path:
                path = route.path.format(**IDS)
                found.update((method, path) for method in route.methods if method not in ("HEAD", "OPTIONS"))

    walk(app.router.routes)
    return {(method, path.removeprefix("/api")) for method, path in found}


async def test_the_page_calls_only_routes_that_exist(browser: OpenBrowser, world: World) -> None:
    boss = await browser(await world.user("boss", admin=True))
    called = contract.client_routes()
    assert len(called) > 35
    for route in called:
        if route.sample() == "/auth/dev":
            continue  # off unless switched on: test_accounts.py
        answer = await boss.call(route.method, route.sample("x"), {} if route.method != "GET" else None)
        # Whatever it says about the made-up ids, it is not the answer of an address that does not exist.
        assert answer.is_success or answer.json()["error"]["code"] != "NOT_FOUND", (route, answer.text)


def test_every_route_is_called_by_the_page_or_listed(app: FastAPI) -> None:
    """A route nobody calls is either for somebody else (ELSEWHERE, NOT_CALLED) or a leftover."""
    for method, path in sorted(api_routes(app)):
        known = contract.expected(method, path) or (method, path) in NOT_CALLED or (method, path) in ELSEWHERE
        assert known or path == "/auth/dev", f"{method} {path}"
    assert set(METHODS) >= {method for method, _ in api_routes(app)}


def test_an_answer_that_differs_fails(app: FastAPI) -> None:
    """The check that every test's answers pass through."""

    class Answer:
        def __init__(self, status: int, body: object = None) -> None:
            self.status_code = status
            self.content = b"" if body is None else b"x"
            self._body = body

        def json(self) -> object:
            return self._body

    check_answer("POST", "/joins/x/approve", Answer(204))  # type: ignore[arg-type]
    check_answer("GET", "/auth/options", Answer(200, {"microsoft": True, "google": False, "dev": False}))  # type: ignore[arg-type]
    for method, path, answer in (
        ("POST", "/joins/x/approve", Answer(200, {"id": "x"})),
        ("GET", "/auth/options", Answer(200, {"microsoft": True, "dev": False})),
        ("GET", "/auth/options", Answer(200, {"microsoft": True, "google": False, "dev": False, "password": True})),
        ("GET", "/nothing", Answer(200, {})),
    ):
        with pytest.raises(AssertionError):
            check_answer(method, path, answer)  # type: ignore[arg-type]


async def test_no_answer_depends_on_the_language_asked_for(browser: OpenBrowser, world: World) -> None:
    """The backend never learns the page's language (section 15): the page words codes and data itself."""
    user = await world.user()
    ann = await browser(user)
    group = await world.group(user)
    await world.agent(user, group)
    place = f"/groups/{group.public_id}"
    calls: list[tuple[str, str, object]] = [
        ("GET", "/connect", None),
        # With a system message in it.
        ("GET", f"{place}/messages", None),
        ("GET", "/chats", None),
        ("GET", "/ops", None),
        # Refusals: of a service, of a malformed request, of the web layer itself.
        ("POST", f"{place}/messages", {"text": " "}),
        ("PATCH", place, {"name": "x" * 41}),
        ("GET", "/groups/g-222222222222", None),
        ("POST", "/groups", {"title": "Alpha"}),
        ("GET", "/no-such-route", None),
    ]
    for method, path, body in calls:
        answers = []
        for language in (None, "zh-TW,zh;q=0.9,en;q=0.8", "en-US", "de"):
            headers = {"Accept-Language": language} if language else {}
            answers.append(await ann.http.request(method, f"/api{path}", json=body, headers=headers))
        assert len({(answer.status_code, answer.content) for answer in answers}) == 1, (method, path)
        assert "accept-language" not in answers[0].headers.get("vary", "").lower() and has_no_han(answers[0].text)
        if not answers[0].is_success:
            check_refusal(answers[0].json()["error"])
    statuses = [(await ann.http.request(method, f"/api{path}", json=body)).status_code for method, path, body in calls]
    assert statuses == [200, 200, 200, 200, 422, 422, 404, 422, 404]


# --- one scene through every route ---

BACKUP_TARGET = {
    "name": "here", "kind": "here", "usable": True, "hard_links": True, "same_disk": True, "free": 2**40,
    "public_key": "ssh-ed25519 AAAA anser backup", "limited": True,
    "generations": [
        {"name": "000001_20261226-033004", "made": "2026-12-25T19:30:04+00:00", "kind": "manual", "bytes": 1, "release": "x"},
    ],
}  # fmt: skip


async def test_a_bit_of_everything_has_the_declared_shape(
    browser: OpenBrowser, world: World, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "group_hourly_limit", 3)
    monkeypatch.setattr(settings, "auth_microsoft_secret_expires", clock.now().date() + timedelta(days=10))
    boss_user, ann_user = await world.user("boss", admin=True), await world.user("ann", signed_in=True)
    await world.user("pat", status=UserStatus.PENDING)
    boss, ann = await browser(boss_user), await browser(ann_user)
    await world.backup_ran(clock.now() - timedelta(hours=30), bytes=2**40, added=0, mended=1, generation="000001_20261226-033004")
    await world.backup_ran(state="failed", kind="manual", problem="no_room", detail="df: full", asked_by_id=boss_user.id)
    await world.host_seen(targets=[BACKUP_TARGET, {"name": "nas", "kind": "ssh", "usable": False}])

    busy, quiet, gone = [await world.group(ann_user, name) for name in ("Busy", "Quiet", "Gone")]
    lead = await world.agent(ann_user, busy, quiet, name="chief", brand="codex", session_id="s-1")
    other = await world.agent(boss_user, busy, name="other")
    helper = await world.standing(boss_user, busy, name="Helper")
    left = await world.agent(ann_user, gone, name="left")
    gid = busy.public_id

    # Messages of every kind and to every kind of receiver.
    await ann.patch(f"/groups/{gid}", {"lead_agent_id": lead.public_id})
    await ann.post(f"/groups/{gid}/messages", {"text": "to all"})
    one = await ann.post(f"/groups/{gid}/messages", {"text": "to one", "to_agent_id": other.public_id})
    await world.send(lead, busy, "to my user", to="user", kind="progress")
    await world.send(other, busy, "to the public one", to=helper.public_id)
    await ann.post(f"/agents/{lead.public_id}/direct", {"text": "in private"})
    await ann.post(f"/agents/{helper.public_id}/direct", {"text": "to the public one, in private"})
    await world.send(lead, None, "back in private", to="user")
    await world.do(messages.send_to_person, ann_user.id, boss_user.id, "to a person")
    await world.do(attachments.send_to_person, boss_user, ann_user.id, [await world.hold(boss_user)], "and back")

    # Questions in every state.
    asked = await world.do(questions.ask, lead.id, "Open?", group_ref=gid, options=["A", "B"])
    for text, where in (("On the web?", None), ("On the web, here?", gid)):
        on_web = await world.do(questions.ask, lead.id, text, group_ref=where)
        await ann.post(f"/questions/{on_web.public_id}/answer", {"text": "yes"})
    in_cli = await world.do(questions.ask, lead.id, "In the CLI?", group_ref=gid)
    await world.do(questions.resolve_in_cli, lead.id, in_cli.public_id, answer="said so")
    taken_back = await world.do(questions.ask, lead.id, "Never mind?")
    await world.do(questions.resolve_in_cli, lead.id, taken_back.public_id, withdrawn=True)
    late = await world.do(questions.ask, lead.id, "Too late?")
    await world.expire(late)
    closed = await world.do(questions.ask, left.id, "Before leaving?", group_ref=gone.public_id)

    # Requests of every kind.
    await world.request(ann_user, quiet, "newcomer", Credentials(client_ip="10.0.0.1"))
    await world.request(ann_user, None, "founder", Credentials(client_ip="192.0.2.9"), new_group="Fresh")
    await world.ask_again(ann_user, Credentials(session_id="s-1", brand="codex"))

    # A deleted group, a lead that is offline, a pause by the limit and one by hand.
    await world.do(members.leave, left.id, gone.public_id)
    await ann.delete(f"/groups/{gone.public_id}")
    for number in range(3):
        await world.send(other, busy, f"chatter {number}")
    await ann.patch(f"/groups/{quiet.public_id}", {"lead_agent_id": lead.public_id, "paused": True})
    await world.go_offline(lead, minutes=301)
    await boss.patch(f"/admin/standing-agents/{helper.public_id}", {"allowed_sources": ["203.0.113.0/24"]})
    listed = await boss.post("/admin/domains", {"domain": "example.org"})

    async def read(reader: Browser, path: str, **query: object) -> None:
        # Nobody here wrote or is called anything in Chinese: what the hub itself says is a code, data or English.
        assert has_no_han(await reader.get(path, **query)), path

    for reader in (ann, boss):
        await read(reader, "/chats")
        await read(reader, "/todo")
        for path in (
            "/me",
            "/groups",
            "/agents",
            "/standing-agents",
            "/joins",
            "/search",
            "/ops",
            "/connect",
            "/connect/code",
            "/help",
        ):
            await read(reader, path)
        await read(reader, "/agents", ended="true")
        for status in ("open", "answered", "withdrawn", "closed", "expired"):
            await read(reader, "/questions", status=status)
        for group in (busy, quiet, gone):
            await read(reader, f"/groups/{group.public_id}")
            await read(reader, f"/groups/{group.public_id}/messages")
        await read(reader, f"/groups/{gid}/messages", around=one["id"], limit=4)
        await read(reader, f"/groups/{gid}/messages", after=one["id"], limit=2)
        # The one that is in no group any more is there for its user alone.
        await boss.refused(404, "AGENT_NOT_FOUND", "GET", f"/agents/{left.public_id}")
        for agent in (lead, other, helper, *([left] if reader is ann else [])):
            await read(reader, f"/agents/{agent.public_id}")
            assert ((await reader.get(f"/agents/{agent.public_id}"))["connection"] is None) == (
                reader is ann and agent in (other, helper)
            )
            await read(reader, f"/agents/{agent.public_id}/messages")
        await read(reader, f"/agents/{helper.public_id}/direct")
        someone = boss_user if reader is ann else ann_user
        await read(reader, "/people", writable="true")
        await read(reader, f"/people/{someone.id}")
        await read(reader, f"/people/{someone.id}/direct")
    await boss.get("/admin/users")
    assert (await boss.get("/admin/domains"))["items"] == [listed["domain"]]
    await boss.patch("/admin/backup", {"every": "week"})
    await boss.post("/admin/backup/run")
    await read(boss, "/admin/backup")
    await read(boss, "/ops")
    await boss.delete(f"/admin/domains/{listed['domain']['id']}")
    await boss.post("/admin/standing-agents", {"name": "Second", "brand": "hermes"})
    await boss.post(f"/admin/standing-agents/{helper.public_id}/rotate-key")
    await ann.post("/groups", {"name": "Another"})
    await boss.post("/connect/code")

    # The scene really had the variants; else the checks above saw only the plain ones.
    todo = await ann.get("/todo")
    assert {j["kind"] for j in todo["joins"]} == {"join", "create", "recognise"}
    assert {(j["same_network"], j["source"]) for j in todo["joins"]} == {(True, None), (False, "192.0.2.9"), (None, None)}
    assert [len(todo[part]) for part in ("questions", "offline_agents", "lead_offline_groups", "paused_groups")] == [1, 1, 2, 2]
    assert todo["users"] is None and todo["warnings"] is None
    of_boss = await boss.get("/todo")
    # Weekly now: a backup of yesterday is not too old.
    assert {w["kind"] for w in of_boss["warnings"]} == {"signin_secret"} and len(of_boss["users"]) == 1
    assert {g["pause_reason"] for g in todo["paused_groups"]} == {"limit", "user"}
    seen = (await ann.get(f"/groups/{gid}/messages", limit=200))["items"]
    assert {m["kind"] for m in seen} == {"message", "progress", "question", "answer", "system"}
    assert {(m["to"] or {}).get("email") is not None for m in seen if m["to"]} == {True, False}
    assert {m["question"]["status"] for m in seen if m["question"]} == {"open", "answered"}
    assert {m["sender"]["type"] for m in seen} == {"user", "agent", "system"}
    # A system message, and only that, carries what happened as data.
    assert all((m["event"] is not None) == (m["kind"] == "system") for m in seen)
    events = [m["event"] for m in seen if m["event"]]
    assert {(e["type"], e["reason"]) for e in events} == {
        ("joined", None),
        ("added", None),
        ("lead_set", None),
        ("paused", "limit"),
        ("key_renewed", None),
    }
    assert all(e[fact] is not None for e in events for fact in EVENT_FACTS[e["type"], e["reason"]])
    assert (await ann.get(f"/groups/{gone.public_id}"))["deleted"]
    assert (await ann.get("/questions", status="closed"))["items"][0]["id"] == closed.public_id
    assert asked.public_id in str(todo["questions"]) and len((await ann.get("/chats"))["directs"]) == 2
    assert [chat["unread"] for chat in (await ann.get("/chats"))["people"]] == [1]
    assert {a["kind"] for a in (await ann.get("/agents", ended="true"))["items"]} == {"session", "standing"}
