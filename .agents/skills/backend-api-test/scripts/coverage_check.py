#!/usr/bin/env python3
"""Coverage gate of the backend API test (doc/architecture.md, section 14): fails when a route, an MCP tool, a JSON-RPC
method, a refusal code or the event type of a system message has no sub-item.

    coverage_check.py                 the plan against the code and the test modules (no stack needed)
    coverage_check.py --run <folder>  also: what a run really exercised (api_test/<run>/coverage.json)

Static: every route of backend/app/api, /files and /healthz, every tool, refusal code and event type stands in a sub-item
row of doc/backend_api_test_plan.md; every sub-item of the plan has a step in scripts/tests and the other way round. A
module that walks the routes with a list of its own says in `route_problems()` what that list lacks or has too much.
From a run: each of them was sent, asserted or held by a sub-item that passed; each tool on both protocol eras.
Also from a run (architecture section 15): every code the web API answered has a text in every language of the page, and
carries no fact the page's types do not know. The page shows the server's own English sentence for any other code.
What cannot be reached from outside is named in OUT_OF_REACH with its reason, and in the plan's section 5.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
BACKEND = ROOT / "backend" / "app"
PLAN = ROOT / "doc" / "backend_api_test_plan.md"
TESTS = HERE / "tests"

MODERN, OLDER = "2026-07-28", "2025-06-18"
# JSON-RPC methods beside tools/call, and the era each exists in.
RPC = {
    "server/discover": (MODERN,),
    "initialize": (OLDER,),
    "tools/list": (MODERN, OLDER),
    "tools/call": (MODERN, OLDER),
    "tasks/get": (MODERN,),
    "tasks/update": (MODERN,),
    "tasks/cancel": (MODERN,),
}
# One route in the code, several in the contract.
EXPAND = {"POST /api/admin/users/{user_id}/{decision}": ("approve", "reject", "disable", "enable")}
# Refusal codes no request from outside can bring about on this stack. The plan's section 5 says where each is tested.
OUT_OF_REACH = {
    "WRONG_TENANT": "needs an ID token signed by Microsoft for another tenant",
    "IDENTITY_CONFLICT": "needs a second genuine Microsoft account with the same address",
    "EMAIL_NOT_VERIFIED": "needs a token of Google",
    "ADDRESS_NOT_PROVEN": "needs genuine accounts of both providers with the same address",
    "SIGN_IN_AS_BEFORE": "the same",
    "REQUEST_UNCONFIRMED": "needs a token of Google",
    "LOGIN_UNAVAILABLE": "needs Microsoft's token endpoint to refuse or fail; the suite sends nothing to Microsoft",
    "LOGIN_METHOD_DISABLED": "the test stack has made-up registrations at both, so the methods are on",
    "INTERNAL": "an unexpected error is a defect, not a rule",
}


def routes() -> list[str]:
    """`METHOD /path` with the parameter names of the code."""
    found: set[str] = set()
    decorated = re.compile(r'@(?:router|app)\.(get|post|put|patch|delete)\(\s*"([^"]+)"')
    sources = [(path, "/api") for path in sorted((BACKEND / "api").glob("*.py"))]
    sources += [(BACKEND / "file_routes.py", "/files"), (BACKEND / "main.py", "")]
    sources += [(BACKEND / "launcher_routes.py", "/api/agent/launcher")]
    for path, prefix in sources:
        for method, route in decorated.findall(path.read_text(encoding="utf-8")):
            name = f"{method.upper()} {prefix}{route}"
            if name in EXPAND:
                found.update(name.replace("{decision}", word) for word in EXPAND[name])
            else:
                found.add(name)
    return sorted(found)


def tools() -> list[str]:
    source = (BACKEND / "mcp_server" / "server.py").read_text(encoding="utf-8")
    block = source[source.index("KINDS = {") : source.index("}\n", source.index("KINDS = {"))]
    return re.findall(r'^\s+"(\w+)":', block, re.M)


def codes() -> list[str]:
    """The service layer's codes, and those of the web layer, the sign-in page and nginx."""
    found = set(re.findall(r'^\s+([A-Z_]+) = "\1"$', (BACKEND / "errors.py").read_text(encoding="utf-8"), re.M))
    for path in (BACKEND / "api").glob("*.py"):
        text = path.read_text(encoding="utf-8")
        found.update(re.findall(r'Problem\(\d+, "([A-Z_]+)"', text))
        found.update(re.findall(r'"(LOGIN_[A-Z_]+)"', text))
    found.update(re.findall(r'_json\(500, \{"code": "([A-Z_]+)"', (BACKEND / "api" / "http.py").read_text(encoding="utf-8")))
    found.update(re.findall(r'"code":"([A-Z_]+)"', (ROOT / "frontend" / "nginx.conf").read_text(encoding="utf-8")))
    return sorted(found)


def events() -> list[str]:
    """The types of system messages that a page words: `Event` of backend/app/texts.py."""
    source = (BACKEND / "texts.py").read_text(encoding="utf-8")
    block = source[source.index("class Event(StrEnum):") : source.index("\n\n\n", source.index("class Event(StrEnum):"))]
    return re.findall(r'^\s+[A-Z_]+ = "([a-z_]+)"', block, re.M)


LOCALES = ROOT / "frontend" / "src" / "locales"
TYPES = ROOT / "frontend" / "src" / "api" / "types.ts"
# What a refusal may carry beside `code` and `message`: `ErrorOut` of frontend/src/api/types.ts.
FACTS = ("field", "limit", "retry_after", "status", "answer", "answered_via", "group", "agent", "own_name", "agent_id", "way_out", "names", "why")


def page_codes() -> list[str]:
    """`ERROR_CODES` of types.ts: the refusal codes the page has a text for."""
    source = TYPES.read_text(encoding="utf-8")
    block = source[source.index("export const ERROR_CODES = [") : source.index("] as const", source.index("export const ERROR_CODES = ["))]
    return re.findall(r"'([A-Z_]+)'", block)


def worded(language: str) -> set[str]:
    """The codes that have a text in `frontend/src/locales/<language>/errors.json`."""
    return set(json.loads((LOCALES / language / "errors.json").read_text(encoding="utf-8"))["errors"])


def plan_rows() -> dict[str, str]:
    """Sub-item id -> its row."""
    rows: dict[str, str] = {}
    if not PLAN.is_file():
        raise SystemExit(f"the plan is missing: {PLAN}")
    for line in PLAN.read_text(encoding="utf-8").splitlines():
        if match := re.match(r"\|\s*(\d+\.\d+)\s*\|", line):
            if match[1] in rows:
                raise SystemExit(f"the plan has the sub-item {match[1]} twice")
            rows[match[1]] = line
    return rows


def modules() -> list:
    loaded = []
    for path in sorted(TESTS.glob("[0-9][0-9]_*.py")):
        spec = importlib.util.spec_from_file_location(f"apitest_{path.stem}", path)
        assert spec and spec.loader
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.__file__ = str(path)
        loaded.append(module)
    return loaded


def static_problems(loaded: list | None = None) -> list[str]:
    rows = plan_rows()
    text = "\n".join(rows.values())
    problems = [f"no sub-item of the plan names the route `{route}`" for route in routes() if f"`{route}`" not in text]
    problems += [f"no sub-item of the plan names the tool `{tool}`" for tool in tools() if f"`{tool}`" not in text]
    problems += [f"no sub-item of the plan names the method `{method}`" for method in RPC if f"`{method}`" not in text]
    whole = PLAN.read_text(encoding="utf-8")
    for code in codes():
        if code in OUT_OF_REACH:
            if f"`{code}`" not in whole:
                problems.append(f"the plan does not say why `{code}` is out of reach")
        elif f"`{code}`" not in text:
            problems.append(f"no sub-item of the plan names the refusal code `{code}`")
    problems += [f"OUT_OF_REACH names `{code}`, which the code no longer has" for code in OUT_OF_REACH if code not in codes()]
    problems += [f"no sub-item of the plan names the event type `{kind}`" for kind in events() if f"`{kind}`" not in text]
    for language in ("zh-TW", "zh-CN", "en"):
        problems += [f"`{code}` of ERROR_CODES has no {language} text for the page" for code in page_codes() if code not in worded(language)]

    steps: dict[str, str] = {}
    allowed: set[str] = set()
    for module in loaded if loaded is not None else modules():
        number = Path(module.__file__).name[:2]
        for step_id, _title, _work in module.STEPS:
            if step_id in steps:
                problems.append(f"the sub-item {step_id} has two steps: {steps[step_id]} and {Path(module.__file__).name}")
            if step_id.split(".")[0] != str(int(number)):
                problems.append(f"{Path(module.__file__).name} holds the sub-item {step_id} of another major item")
            steps[step_id] = Path(module.__file__).name
        allowed.update(getattr(module, "ALLOWED_SKIPS", {}))
        problems += [f"{Path(module.__file__).name}: {problem}" for problem in getattr(module, "route_problems", list)()]
    problems += [f"the plan's sub-item {i} has no step in scripts/tests" for i in rows if i not in steps]
    problems += [f"the step {i} ({steps[i]}) is not in the plan" for i in steps if i not in rows]
    in_plan = {i for i, row in rows.items() if "SKIP allowed" in row}
    problems += [f"{i} may SKIP in its module but the plan does not say so" for i in sorted(allowed - in_plan)]
    problems += [f"the plan lets {i} SKIP but its module does not" for i in sorted(in_plan - allowed)]
    return problems


def pattern(route: str) -> re.Pattern[str]:
    method, path = route.split(" ", 1)
    return re.compile(re.escape(method) + " " + re.sub(r"\\\{[^}]+\\\}", "[^/]+", re.escape(path)) + "/?")


def run_problems(exercised: dict[str, dict[str, list[str]]], passed: set[str]) -> list[str]:
    """`exercised`: kind -> name -> sub-items, as the runner noted it. `passed`: the sub-items that passed."""

    def by_passed(kind: str, name: str) -> bool:
        return any(step in passed for step in exercised.get(kind, {}).get(name, []))

    problems = []
    sent = exercised.get("http", {})
    for route in routes():
        wanted = pattern(route)
        if not any(wanted.fullmatch(name) and any(s in passed for s in steps) for name, steps in sent.items()):
            problems.append(f"no passing sub-item sent `{route}`")
    for tool in tools():
        for era in (MODERN, OLDER):
            if not by_passed("tool", f"{tool} {era}"):
                problems.append(f"no passing sub-item called the tool `{tool}` on protocol {era}")
    for method, eras in RPC.items():
        for era in eras:
            if not by_passed("rpc", f"{method} {era}"):
                problems.append(f"no passing sub-item sent `{method}` on protocol {era}")
    for code in codes():
        if code not in OUT_OF_REACH and not by_passed("code", code):
            problems.append(f"no passing sub-item asserted the refusal code `{code}`")
    for kind in events():
        if not by_passed("event", kind):
            problems.append(f"no passing sub-item held a system message of type `{kind}` against its facts")
    # What the web API really answered, in any sub-item: the page words a code only when it knows it.
    known = set(page_codes())
    for code, steps in sorted(exercised.get("page", {}).items()):
        if code not in known:
            problems.append(f"/api answered `{code}` (sub-item {steps[0]}), which the page has no text for (ERROR_CODES of types.ts)")
    for fact, steps in sorted(exercised.get("fact", {}).items()):
        if fact.split(" ", 1)[1] not in FACTS:
            problems.append(f"/api answered a refusal with a fact the page's types do not know: `{fact}` (sub-item {steps[0]})")
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--run", help="a run's folder: also check what that run exercised")
    args = parser.parse_args()
    problems = static_problems()
    print(f"routes: {len(routes())} | tools: {len(tools())} | refusal codes: {len(codes())} ({len(OUT_OF_REACH)} out of reach) "
          f"| event types: {len(events())} | codes the page words: {len(page_codes())} | sub-items in the plan: {len(plan_rows())}")  # fmt: skip
    if args.run:
        noted = json.loads((Path(args.run) / "coverage.json").read_text(encoding="utf-8"))
        problems += run_problems(noted["exercised"], set(noted["passed"]))
    for problem in problems:
        print(f"  UNCOVERED {problem}")
    print("coverage: complete" if not problems else f"coverage: {len(problems)} gaps")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
