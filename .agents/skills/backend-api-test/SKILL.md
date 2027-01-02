---
name: backend-api-test
description: >-
  Run the Anser (雁書) backend API test of doc/backend_api_test_plan.md: 22 major items (stack and doors, sign-in,
  accounts and approved e-mail domains, agent identity with the key file and a lost key, joining with connect and approval
  code, messages and delivery, waking by held call and by task, pause and caps, questions and question forms, lead and presence,
  public agents, agents without a session and the wake check, groups, lists, search, log and the facts of the connect and the help page, the event stream,
  files, private groups, computers that open agents, what must stay closed, the MCP surface on both protocol eras, the settings and warnings of the backups, outage and restart, shared limits; codes, facts
  and events instead of page wording) as black-box HTTP against the Compose stack built from the files as they are,
  producing api_test/<UTC>_<version>/report.md with PASS/FAIL/SKIP per sub-item and the result.json that
  `remote.sh code` requires. Use when asked to "run the API test / backend test on the live stack / 跑後端 API 測試",
  before a deployment, to regression-test the backend or nginx after a change, or to add or change a sub-item or major
  item.
---

# Backend API test

Spec of every major item and sub-item: `doc/backend_api_test_plan.md`. Contract: `doc/architecture.md` section 14.

## Run

```bash
python3 .agents/skills/backend-api-test/scripts/run_api_tests.py            # build, all items, remove the stack
python3 .agents/skills/backend-api-test/scripts/run_api_tests.py --keep     # leave the stack up afterwards
python3 .agents/skills/backend-api-test/scripts/run_api_tests.py --list     # major items and sub-items
python3 .agents/skills/backend-api-test/scripts/coverage_check.py           # plan against code and tests, no stack
```

Needs: Docker running, Python 3.11+ (standard library only; `backend/.venv/bin/python` works), git, `curl` (3.18 to 3.20 FAIL
without it, 14.3 SKIPs), `shasum` (14.3 SKIPs without it), ports 18491 and 18492 free on 127.0.0.1.

`run_api_tests.py` = `deploy/snapshot.sh` → `services.sh ensure` (images from the working tree, empty database) →
all major items in parallel → the items marked `PHASE = "last"` alone, in order → coverage from what was really sent
→ `deploy/snapshot.sh` again → `report.md`, `result.json`, `coverage.json` → `services.sh cleanup`. A whole run
takes about three minutes with built images. Exit code 0 only without FAIL, unplanned SKIP or coverage gap. After a
FAIL the run folder also holds `stack.log` (git-ignored): what backend and nginx wrote, taken before the stack went.

Working on the tests:

```bash
bash .agents/skills/backend-api-test/scripts/services.sh ensure
python3 .agents/skills/backend-api-test/scripts/run_api_tests.py --no-ensure --items 05,14
bash .agents/skills/backend-api-test/scripts/services.sh cleanup
```

A run with `--no-ensure` or `--items` never gates a release (`passed: false`, the reason in `result.json`).

| Variable | Default | Meaning |
|---|---|---|
| `API_TEST_PROJECT` | `anser-dev-apitest` | Compose project; must start with `anser-dev-` |
| `API_TEST_PORT` / `API_TEST_EDGE_PORT` | 18491 / 18492 | The two doors on 127.0.0.1 |
| `API_TEST_NET_PREFIX` | `10.213.91` | The stack's own networks |
| `API_TEST_STATE` | `$TMPDIR/<project>` | Generated settings and state; never in the repository |

## The gate

`result.json` = `{version, snapshot, brand, passed, counts: {PASS, FAIL, SKIP}, head, started, seconds, reasons}`.
`passed` is true only for a run that built its own stack, ran every item, had no FAIL, no SKIP outside
`ALLOWED_SKIPS`, complete coverage, and the same snapshot and logo before and after. `deploy/remote.sh code` takes the newest
result whose `snapshot` equals the tree of `HEAD` and whose `brand` is the logo in `private/brand` (`none` without one): commit first or after, but change nothing in between.

## The stack (plan, section 2)

- `docker-compose.yml` + `scripts/compose.apitest.yml`: the production services with their default limits, plus two
  doors. **Plain door** (18491): web's port, the only one that takes the development sign-in. **Edge door** (18492):
  a relay at cloudflared's address; through it a request is https and comes from the address in `CF-Connecting-IP`.
- Agents call through the edge with an address of their own (`hub.new_ip()`), people sign in at the plain door.
- `ANSER_SWEEP_SECONDS=3` is the one pacing knob. Do not lower limits to make a sub-item cheaper: reach them.

## Rules that keep it honest

1. **Assert status and code together**, through `Web.refused`, `Agent.refused` or `refused_put`: only those note the
   code for the coverage check. A status alone passes on the wrong refusal.
2. **One sign-in per account.** All development sign-ins come from one address and the hub takes 60 in ten
   minutes: `hub.person()` caches, `hub.account()` makes an account without one, `sign_in(fresh=True)` only where
   the session itself is the subject. The run stops at 58; 95.5 uses up the rest and must stay the last sub-item.
3. **Own everything you assert on.** Items run in parallel on one hub: names carry `hub.RUN`, lists are searched for
   "mine", never compared whole; hints are filtered by the item's own group id.
4. **Empty the inbox before a wait.** A join is told to every member: `mcp.drain(agent)` first, or the wait returns
   at once. Long waits of one item start together (item 06: `waits()`), and nothing joins their group meanwhile.
5. **Time travel is a fixture.** `hub.shift(...)` must change a row; what follows is asserted over HTTP. Never read
   a table to decide PASS.
6. **The host is played by its own statements**: `hub.host_says(do, **values)` = `deploy/backup_hub.sql`. What it says is one
   for the whole hub, so only items that run alone use it, each step from `hub.no_backups()` on.
7. **Serial items stop only this stack.** `hub.compose(...)` goes through `services.sh`, which knows one project.
8. **A product defect stays FAIL** until the product is fixed; do not bend the assertion to the defect.
9. **Codes, facts and events, never a sentence for a person.** The backend does not know the page's language: assert
   `code` with its facts (`field`, `limit`, `status`, …) and, for a system message, `hub.held_event(message, type,
   reason, **facts)`. A code that `/api` answers and the page has no text for fails the run (`ERROR_CODES`).
10. **Approved domains live in item 02 only.** The list is one for the whole hub and 2.21 fills it to its limit of 50.
   Domains come from `hub.domain(tag)` (example.org); every account of the suite is at example.com.
11. **A join brings its user's connect code by itself.** `Agent.call` reads it for `user_email` (`hub.code_for`: the
    newest session of the run that still answers, anew each time); `connect_code=None` leaves it out, a text is sent as it
    is. No session for the address: no code. `mcp.code_taken` / `mcp.code_refused` ask whether the hub takes a code
    without making anything. Never retry a refused join: a retry hides a defect. Sign out, replace, disable and
    `hub.age_connect_code` only for an account of the item's own; keep codes out of notes and failure texts (`expect`
    with a sentence, not `eq` on two codes).
12. **`whoami` gets no connect code by itself:** with one the hub asks the user instead of naming the key file.
    `mcp.recognise(agent, user)` is the lost key that the user decides on. An agent saves its key only where a step says so:
    `agent.save_key(home, told)` runs `save_with` as it stands, `agent.read_key(home, command)` `read_with`,
    `mcp.fetch_key(told)` fetches the link alone. `home` = `mcp.throw_away_home()`, with a project in it, a git
    repository, where the commands run (`within=` a folder below); the helpers refuse a real home folder
    and any command that is not exactly the one the texts describe (`SAVE_WITH`, `READ_WITH`): change those two together
    with the hub's command, never loosen them.

## Structure

```
scripts/
  run_api_tests.py     runner: phases, report.md, result.json, coverage.json
  services.sh          ensure | cleanup | status | sql | compose   (state in $API_TEST_STATE)
  compose.apitest.yml  the two doors
  coverage_check.py    routes, tools, refusal codes, event types: plan <-> code <-> tests <-> what a run sent;
                       every code /api answered <-> the page's ERROR_CODES and every catalogue
  lib/hub.py           HTTP, sessions, connect codes, event streams, notes for coverage, time travel
  lib/mcp.py           the CLIs as scripted MCP clients, both protocol eras, tasks, the key file's commands in a shell
  tests/NN_<slug>.py   one module per major item; _TEMPLATE.py to copy
```

A module has `ITEM = "NN name"`, `STEPS = [(id, title, function), ...]`, optionally `PHASE = "last"` and
`ALLOWED_SKIPS = {id: reason}`. A step returns a short note of what it saw (PASS), raises `AssertionError` (FAIL) or
`hub.Skip` (SKIP). Fixtures are `@once` functions: made by the first step that needs them.

## Extending

Plan first: append the sub-item to its major item in `doc/backend_api_test_plan.md` (numbers are never reused), name
the routes, tools, refusal codes and event types it covers in backticks, then write the step with the same id. A new
route, tool, `Code` or `Event` without a sub-item fails `coverage_check.py`, and so fails the run and the backend's tests
(`tests/access/test_wire.py`). A module with a list of routes of its own checks it in `route_problems()`. A code that no
request can bring about goes into `OUT_OF_REACH` with its reason and into the plan's section 5.

`API_TEST_DUMP_REFUSALS=<file>` (off by default) appends every refusal of a browser route and every held event to
that file as JSON lines: real answers to feed to the page's own wording (`frontend/src/i18n/errors.ts`, `events.ts`).
