#!/usr/bin/env python3
"""Runner of the backend API test (doc/backend_api_test_plan.md): builds the test stack from the files as they are, runs
every major item against it over HTTP, writes the report and the result the release gate reads, removes the stack.

    run_api_tests.py                 the whole run: services.sh ensure, all items, services.sh cleanup
    run_api_tests.py --keep          leave the stack up afterwards, to look at it
    run_api_tests.py --no-ensure     use the stack that is up (services.sh ensure): for working on the tests
    run_api_tests.py --items 05,14   only these major items
    run_api_tests.py --list          the sub-items, without running anything

Output: api_test/<UTC>_<version>/report.md, result.json {version, snapshot, brand, passed, counts} and coverage.json; after a
failed sub-item also stack.log, what the containers said, taken before the stack is removed (git-ignored).
`passed` is true only for a whole run on a stack this run built, with no FAIL, no SKIP the plan does not allow, full
coverage, and files that are still the ones the run started from (deploy/snapshot.sh). `remote.sh code` reads it.
Standard library only: any Python from 3.11.
"""

from __future__ import annotations

import argparse
import contextvars
import importlib.util
import json
import os
import subprocess
import sys
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
sys.path.insert(0, str(HERE))

# No sub-item may hold up the run: the longest ones wait for a held call of 45 s twice.
STEP_CAP = 170
SERVICES = HERE / "services.sh"
_print = threading.Lock()


def say(text: str) -> None:
    with _print:
        print(f"[{time.strftime('%H:%M:%S')}] {text}", flush=True)


def snapshot() -> dict[str, str]:
    """version, snapshot, head and brand of the files as they are, from the deployment's own script."""
    done = subprocess.run([str(ROOT / "deploy" / "snapshot.sh")], capture_output=True, text=True, check=False)
    if done.returncode != 0:
        raise SystemExit(f"deploy/snapshot.sh failed: {done.stderr.strip()}")
    return dict(line.split("=", 1) for line in done.stdout.splitlines() if "=" in line)


def services(command: str) -> None:
    done = subprocess.run(["bash", str(SERVICES), command], check=False)
    if done.returncode != 0:
        raise SystemExit(f"services.sh {command} failed")


def discover(wanted: set[str]) -> list:
    loaded = []
    for path in sorted((HERE / "tests").glob("[0-9][0-9]_*.py")):
        if wanted and path.name[:2] not in wanted:
            continue
        spec = importlib.util.spec_from_file_location(f"apitest_{path.stem}", path)
        assert spec and spec.loader
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.__file__ = str(path)
        loaded.append(module)
    return loaded


def run_step(hub, step_id: str, work) -> tuple[str, str]:
    """PASS / FAIL / SKIP and a note. The step runs in a thread of its own, so that a hung one can be left behind."""
    outcome: list[tuple[str, str]] = []

    def body() -> None:
        hub.STEP.set(step_id)
        try:
            outcome.append(("PASS", str(work() or "")))
        except hub.Skip as reason:
            outcome.append(("SKIP", str(reason)))
        except AssertionError as error:
            outcome.append(("FAIL", str(error) or "assertion failed"))
        except Exception:
            last = traceback.format_exc().strip().splitlines()
            where = next((line.strip() for line in reversed(last) if line.strip().startswith("File") and "/tests/" in line), "")
            outcome.append(("FAIL", f"{last[-1]} [{where}]"))

    thread = threading.Thread(target=contextvars.copy_context().run, args=(body,), daemon=True)
    thread.start()
    thread.join(STEP_CAP)
    if thread.is_alive():
        return "HUNG", f"still running after {STEP_CAP} s"
    return outcome[0]


def run_module(hub, module, results: dict) -> None:
    item = module.ITEM
    rows = results[item] = []
    hung = False
    for step_id, title, work in module.STEPS:
        started = time.monotonic()
        if hung:
            result, note = "FAIL", "not run: an earlier sub-item of this item hung"
        else:
            result, note = run_step(hub, step_id, work)
            if result == "HUNG":
                hung, result = True, "FAIL"
        seconds = time.monotonic() - started
        note = " ".join(note.split())[:400]
        rows.append({"id": step_id, "title": title, "result": result, "seconds": round(seconds, 1), "note": note})
        say(f"{step_id:<6} {result} ({seconds:.1f}s) {title}" + (f" :: {note}" if result != "PASS" and note else ""))


def images() -> str:
    """The images the stack runs, by service and short id."""
    done = subprocess.run(
        ["bash", str(SERVICES), "compose", "images", "--format", "json"], capture_output=True, text=True, check=False
    )
    try:
        found = json.loads(done.stdout)
    except ValueError:
        return "unknown"
    named = {}
    for image in found:
        service = image["Repository"].rsplit("-", 1)[-1] if "apitest" in image["Repository"] else image["Repository"]
        named[service] = image["ID"].removeprefix("sha256:")[:12]
    return ", ".join(f"{service} {short}" for service, short in sorted(named.items()))


def stack_log() -> str:
    """What the containers wrote, for a run that failed: afterwards the stack is gone and nobody can ask it."""
    done = subprocess.run(
        ["bash", str(SERVICES), "compose", "logs", "--no-color", "--timestamps", "--tail", "400", "backend", "web"],
        capture_output=True, text=True, timeout=60, check=False,
    )  # fmt: skip
    return done.stdout + done.stderr


def verdict(files: dict[str, str], stamp: str, seconds: float, counts: dict[str, int], reasons: list[str]) -> dict:
    """result.json: what the release gate reads (deploy/remote.sh, `gate`). deploy/tests/run.sh, group gate, puts what
    this function returns before the real gate, so the two cannot drift apart."""
    return {
        "version": files["version"],
        "snapshot": files["snapshot"],
        # The logo of this installation, or "none": it lies outside git, so the snapshot does not know it.
        "brand": files["brand"],
        "passed": not reasons,
        "counts": counts,
        "head": files["head"],
        "started": stamp,
        "seconds": round(seconds),
        "reasons": reasons,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--items", default="", help="comma list of major items, e.g. 05,14")
    parser.add_argument("--no-ensure", action="store_true", help="use the stack that is up")
    parser.add_argument("--keep", action="store_true", help="do not remove the stack afterwards")
    parser.add_argument("--workers", type=int, default=24, help="major items at a time")
    parser.add_argument("--list", action="store_true")
    args = parser.parse_args()
    wanted = {i.strip().zfill(2) for i in args.items.split(",") if i.strip()}

    if args.list:
        for module in discover(wanted):
            print(f"{module.ITEM}{'  (runs alone, last)' if getattr(module, 'PHASE', '') == 'last' else ''}")
            for step_id, title, _ in module.STEPS:
                print(f"  {step_id:<6} {title}")
        return 0

    before = snapshot()
    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    started = time.time()
    if not args.no_ensure:
        services("ensure")
        # For item 95: every sign-in the stack has seen is one of this run.
        os.environ["API_TEST_FRESH"] = "1"
    import coverage_check
    from lib import hub

    stack = hub.facts()
    reasons: list[str] = []
    if args.no_ensure:
        reasons.append("the stack was not built by this run (--no-ensure)")
    if wanted:
        reasons.append(f"only the items {', '.join(sorted(wanted))} ran")
    if stack.get("snapshot") != before["snapshot"]:
        reasons.append(f"the stack was built from other files (snapshot {stack.get('snapshot', '?')[:12]})")
    if stack.get("brand") != before["brand"]:
        reasons.append("the stack was started with another logo (private/brand)")

    loaded = discover(wanted)
    together = [m for m in loaded if getattr(m, "PHASE", "") != "last"]
    alone = [m for m in loaded if getattr(m, "PHASE", "") == "last"]
    results: dict[str, list[dict]] = {}
    built = images()
    say(f"{len(loaded)} major items, {sum(len(m.STEPS) for m in loaded)} sub-items against {stack['base']} ({stack['version']})")
    try:
        with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
            for job in [pool.submit(contextvars.copy_context().run, run_module, hub, m, results) for m in together]:
                job.result()
        # These use up what all others share (sign-ins per address, the file store) or stop a service.
        for module in alone:
            run_module(hub, module, results)
    finally:
        said = stack_log() if any(row["result"] == "FAIL" for rows in results.values() for row in rows) else ""
        if not args.keep and not args.no_ensure:
            try:
                services("cleanup")
            except SystemExit as error:
                reasons.append(str(error))
    seconds = time.time() - started

    # --- what it adds up to ---
    counts = {"PASS": 0, "FAIL": 0, "SKIP": 0}
    passed_steps: set[str] = set()
    allowed = {i for m in loaded for i in getattr(m, "ALLOWED_SKIPS", {})}
    for rows in results.values():
        for row in rows:
            counts[row["result"]] += 1
            if row["result"] == "PASS":
                passed_steps.add(row["id"])
            if row["result"] == "SKIP" and row["id"] not in allowed:
                reasons.append(f"{row['id']} was skipped, which the plan does not allow")
    if counts["FAIL"]:
        reasons.append(f"{counts['FAIL']} sub-items failed")

    # Requests are kept by the route they hit, not by their ids: the file stays small and can be read.
    patterns = [(route, coverage_check.pattern(route)) for route in coverage_check.routes()]
    exercised: dict[str, dict[str, list[str]]] = {}
    for kind, name, step in hub.NOTES.rows:
        names = [name]
        if kind == "http":
            names = [route for route, pattern in patterns if pattern.fullmatch(name)] or [
                name.split(" ", 1)[0] + " (another address)"
            ]
        for found in names:
            steps = exercised.setdefault(kind, {}).setdefault(found, [])
            if step not in steps:
                steps.append(step)
    gaps = coverage_check.static_problems(loaded if not wanted else None)
    if not wanted:
        gaps += coverage_check.run_problems(exercised, passed_steps)
    if gaps:
        reasons.append(f"coverage has {len(gaps)} gaps")

    after = snapshot()
    if after["snapshot"] != before["snapshot"]:
        reasons.append("the files changed during the run")
    if after["brand"] != before["brand"]:
        reasons.append("the logo (private/brand) changed during the run")
    passed = not reasons
    version = before["version"]
    out = ROOT / "api_test" / f"{stamp}_{version}"
    out.mkdir(parents=True, exist_ok=True)

    lines = [
        f"# Backend API test report — {stamp} @ {version}",
        "",
        f"Result: **{'PASSED' if passed else 'NOT PASSED'}** — PASS {counts['PASS']}, FAIL {counts['FAIL']}, SKIP {counts['SKIP']} "
        f"in {seconds:.0f} s (stack start and removal included).",
        "",
        f"- Files: snapshot `{before['snapshot']}`, tree of HEAD `{before['head']}` "
        f"({'the commit as it is' if before['snapshot'] == before['head'] else 'with changes that are not committed'}).",
        f"- Stack: project `{stack['project']}`, images {built}.",
        "- Plan: `doc/backend_api_test_plan.md`. Runner: `.agents/skills/backend-api-test/scripts/run_api_tests.py`.",
    ]
    lines += [f"- Not a release gate: {reason}." for reason in reasons]
    for module in loaded:
        rows = results.get(module.ITEM, [])
        lines += ["", f"## {module.ITEM}", "", "| § | Sub-item | Result | s | Note |", "|---|---|---|---|---|"]
        lines += [
            f"| {r['id']} | {r['title']} | {r['result']} | {r['seconds']:.1f} | {r['note'].replace('|', '/')} |" for r in rows
        ]
    lines += ["", "## Coverage", ""]
    lines.append(
        f"{len(coverage_check.routes())} routes, {len(coverage_check.tools())} tools on both protocol eras, "
        f"{len(coverage_check.codes()) - len(coverage_check.OUT_OF_REACH)} refusal codes, "
        f"{len(coverage_check.events())} types of system messages: "
        + ("each one sent, asserted or held by a sub-item that passed." if not gaps else f"{len(gaps)} gaps.")
    )
    answered = sorted(exercised.get("page", {}))
    unknown = [code for code in answered if code not in coverage_check.page_codes()]
    lines.append(
        f"The web API answered {len(answered)} refusal codes to browser routes: "
        + (
            "the page has a text for each, in every language."
            if not unknown
            else f"the page has no text for {', '.join(unknown)}."
        )
    )
    lines += [f"- {gap}" for gap in gaps]
    lines += ["", f"**TOTAL** PASS={counts['PASS']} FAIL={counts['FAIL']} SKIP={counts['SKIP']} in {seconds:.0f}s", ""]
    (out / "report.md").write_text("\n".join(lines), encoding="utf-8")
    if said:
        (out / "stack.log").write_text(said, encoding="utf-8")
    result = verdict(before, stamp, seconds, counts, reasons)
    (out / "result.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    (out / "coverage.json").write_text(
        json.dumps({"exercised": exercised, "passed": sorted(passed_steps), "gaps": gaps}, indent=1, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    print(f"report: {out / 'report.md'}")
    for reason in reasons:
        print(f"  not passed: {reason}")
    for gap in gaps[:40]:
        print(f"  UNCOVERED {gap}")
    print(lines[-2])
    # A partial run that found nothing wrong ends well, though it is no gate.
    wrong = counts["FAIL"] or gaps or any("skipped" in reason or "cleanup" in reason for reason in reasons)
    return 1 if wrong else 0


if __name__ == "__main__":
    os.environ.setdefault("PYTHONDONTWRITEBYTECODE", "1")
    sys.exit(main())
