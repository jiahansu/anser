---
name: e2e-web-test
description: >-
  Run the Anser (雁書) web end-to-end suite of doc/e2e_test_plan.md: headless Chromium (Playwright) against the
  live Compose stack built from the working tree, agents played by scripted MCP clients, one continuous recording
  per major item converted to a macOS-playable HEVC MP4 (tag hvc1), and a report.md with PASS/FAIL and duration per
  sub-item. Use when asked to "run the web e2e / end-to-end test / 跑端對端測試", to regression-test the web UI on
  the real backend, to record test evidence videos, or to add or change a sub-item or major item (sign-in and
  account states, connect page with the universal prompt, connect code and join card, group chat, questions and
  question forms, lead, pause, kick and remove, public agents, files, agents, search, operation log, accounts and
  approved e-mail domains, to-do, live updates, restart, phone layout, the three UI languages with the app in
  English, the help page with its video, the administrators' backup page).
---

# Web end-to-end test

Spec of every major item and sub-item: `doc/e2e_test_plan.md`.
Contract: `doc/architecture.md` section 14.

## Run

```bash
node .agents/skills/e2e-web-test/scripts/run_e2e.mjs            # everything
node .agents/skills/e2e-web-test/scripts/run_e2e.mjs --only 03,09
node .agents/skills/e2e-web-test/scripts/run_e2e.mjs --list     # major items and sub-items
node .agents/skills/e2e-web-test/scripts/run_e2e.mjs --check    # plan and tests name the same sub-items
```

Needs: Docker running, Node 24+, `frontend/node_modules` (`npm ci` there, then `npx playwright install chromium`), `ffmpeg` and `ffprobe` with `libx265` or
`hevc_videotoolbox`.

`run_e2e.mjs` = plan check → `services.sh ensure` → major items three at a time, each in its own process with its
own recording → `.webm` to HEVC, `ffprobe` check, `.webm` removed → `report.md` after every major item → the items
that run alone → `services.sh cleanup`. Cleanup also runs
after an error or Ctrl-C. Exit code 0 only when every sub-item passed. A complete run takes about six minutes.

On a Mac it first reads how many ports WindowServer holds (`frontend/scripts/mac-browsers.ts`): too many ⇒ it does not start, tell the user. One complete
run at a time on a Mac; while you work, `--only` what you changed.

| Variable | Default | Meaning |
|---|---|---|
| `E2E_KEEP` | 0 | 1: leave the stack up; the next run rebuilds what changed and reuses the data |
| `E2E_JOBS` / `--jobs` | 3 | Major items at a time |
| `E2E_BEAT_MS` | 1500 | Pause after each sub-item, so that its end state can be seen |
| `E2E_SLOWMO_MS` | 250 | Playwright's slow motion: a recording nobody can follow is no evidence |
| `E2E_HEVC_ENCODER` | chosen | Force `libx265` or `hevc_videotoolbox` |
| `E2E_DUMP_ANSWERS` | off | A folder: every JSON answer of `/api` that a page got, as lines of `<pid>.jsonl`, to hold against `frontend/src/api/types.ts`; `[removed]` in place of a connect code |
| `HEIC_DECODER` | 0 | 1: the stack is built with the decoder for HEIC pictures, and 9.18 and 13.1 expect it (compiled once, some minutes) |
| `E2E_PROJECT`, `E2E_WEB_PORT`, `E2E_NET_PREFIX`, `E2E_STATE_DIR` | see `services.sh` | Where the stack lives |

## Stack

`scripts/services.sh ensure | cleanup | down | info | sql <statement> | stop|start|restart <service> | exec <service> <cmd…>`

- Compose project `anser-dev-e2e`: `docker-compose.yml` + `deploy/compose.local.yml`, images built from the working
  tree, empty database, first free port from 18197 on 127.0.0.1.
- Its `.env` is generated under `$TMPDIR` (never in the repository): development sign-in, `admin@example.com`, and the
  settings of plan section 2.2 (hourly limit 12, sweeper every 2 s, two made-up video ids, …).
- `cleanup` removes containers, volumes and images only when this `ensure` created them. `down` removes them always.

## Output

`e2e_test/<UTC>_<version>/`: `NN_<slug>.mp4`, `NN_<slug>.log`, `fail_N_M.png`, `report.md`. None of it is
tracked: evidence stays on the machine that ran it, videos of the newest three complete runs only (a complete run removes older
ones; reports and logs stay). `<version>` = `deploy/snapshot.sh version`.

Each video: HEVC, tag `hvc1`, yuv420p, faststart; one chapter per sub-item; a strip under the picture with
PASS/FAIL, number and title. Never convert to H.264.

## Major items

`scripts/tests/NN_<slug>.mjs`, one per major item of plan section 6:

| NN | Major item | Runs alone |
|---|---|---|
| 01 | Sign-in and account states | |
| 02 | Connecting an agent, the connect code, the join card and approval | |
| 03 | Group chat: broadcast, one agent, receipts, group settings | |
| 04 | Questions to a person: one, and forms of several from templates | |
| 05 | Group lead | |
| 06 | Pause: by hand, hourly cap, confirmation | |
| 07 | Kick and removal | |
| 08 | Public agents, agents without a session | |
| 09 | Files | |
| 10 | Agents: list, presence, history, private chat | |
| 11 | Search | |
| 12 | Operation log | |
| 13 | Account page and user administration | |
| 14 | To-do | yes |
| 15 | Live updates | |
| 16 | Backend restart | yes, last (`last: true`) |
| 17 | Phone layout | |
| 18 | Languages: zh-TW, zh-CN and English, the switch, the app in English, a journey in zh-CN (recorded in English) | |
| 19 | Help page: the way in, the video, the links to the real pages, contents and addresses | |
| 20 | Backup: the administrators' page, its settings, destinations, failures and warnings; the host is played | yes |
| 21 | People of a group: invite, remove, leave, hand over, public, and what others do not see | |
| 22 | People in private: whom one can write to, the chat of two, what others do not see, what an update brought | |

## Add or change a sub-item

1. Plan first: `#### N.M <title>` with what is done and what must be true, in `doc/e2e_test_plan.md` section 6.
   Numbers are never reused; a sub-item that goes stays as `(retired <date>)`.
2. The module: an entry in `tests[]` of `scripts/tests/NN_<slug>.mjs`; a new major item from `_TEMPLATE.mjs`.
3. `--check`, then `--only NN` with `E2E_KEEP=1`, then look at the video.

Rules of a sub-item:
- Real assertions on what the hub answered: the page, and the other side (the agent's inbox, the API as this user and as
  a colleague, the log). No stubbed pass, no intercepted response; the one exception is YouTube's player
  (`filmStandIn`), which is no part of this product.
- It makes its own precondition true (`signInAs` = a fresh page load): the one before may have failed.
- Names through `scenario(NN)`: they carry the item's number and the run token, so items do not meet and a kept stack
  can be used again.
- Other people act through their own session (`user.web`), agents through `lib/agent.mjs`.
- What every user sees (paused public groups, public ones without a lead, public agents, administrators' warnings) is cleared in
  `teardown()`, or the item is `exclusive`.

## Helpers

- `scripts/lib/harness.mjs` — browser and recording, `LOCALE` (the suite's one language pin), `scenario()`, `Web` (a
  user's API session), `signInAs`, `secondBrowser` (another person's own browser), `heard` (the live region), `field`,
  `hook` (plan section 7), `newestCode` and `codeRow` (the connect code: from the hub, and its row on the page),
  `noChinese` (an English screen), `noTraditional` (a zh-CN one), `filmStandIn` and `filmAsked` (the video of the help page), locators of the app's parts.
- `scripts/lib/prompt.mjs` — what the connect page says, quoted in every language: the universal prompt
  with the places the page fills, where an agent keeps its key, how to speak to it, the steps for Hermes by hand and without a session.
  `thenSave(language, done)`: the to-do's line after a first approval or "recognise again". `factsIn(text)`: what an
  agent takes out of a copied text. The prompt and the sentence stand byte for byte in the catalogues and in
  `frontend/tests/unit/connect.test.ts` too: change all together.
- `scripts/lib/forms.mjs` — a form of questions on the page, by role and in any language: `cardOf`, `choice`, `words`, `button`,
  `begins` (a step: number, question, focus, place), `rows` (questions with their answers), `placed`, `answersTo`; `clean(agent,
  user)` before a form is asked.
- `scripts/lib/agent.mjs` — `Agent`: Claude Code (tasks), Codex, Antigravity, Hermes (public), other; `join`,
  `createGroup`, `tool`, `refused`, `receive`, `absent`, `drain`, `wait`, `shareFile`, `fetchFile`, `fetchByShell` (the printed
  `curl`, run), `wake`.
- `scripts/lib/launcher.mjs` — a computer with a launcher, played: `pair`, `has`, `report`, `commands`, `says`, `up`.
- `scripts/lib/pictures.mjs` — a real PNG, videos and sounds (`frontend/tests/media/`), files for a picker, the colour the page drew.
- `scripts/lib/video.mjs` — encoder choice, chapters, caption strip, `ffprobe` check.

## Gotchas

- **Sign-ins are counted**: 60 per ten minutes and address, in the hub's code. One session per user and run
  (`scenario().user()`), the first administrator's is handed down by the runner. The runner forgets the count before every
  major item (plan 2.3), so only what runs at one time adds up; the report says how many that were at most.
- **Connect codes**: `join` and `createGroup` pass the user's own, read anew from a session the item holds; a fourth
  argument is another code, `null` none. `tool("join_group", …)`, `refused("join_group", …)` and `whoami` add nothing.
  `CONNECT_CODE_REQUIRED` where none was expected: the item holds no live session of that address. Sign-out,
  `POST /connect/code` and `hook.connectCodeAged` end codes and replacing also rejects waiting new agents: only for an
  account of the item itself. A text is compared after `newestCode(user)`, which waits when the next code is due.
- **Key file**: `agent.saveWith` is the command an agent was given. Compare it, never run it: it would write into
  this repository, and the home folder of this machine is a person's own. So a lost key here always needs `whoami` with `connect_code`.
- **No test reaches YouTube**: the browser finds no host but the stack's own (`launchBrowser`), and a request to another one
  fails the sub-item. One that presses play on the help page calls `filmStandIn(page)` first: it answers the player until the
  sub-item ends, and `page.film` holds each request with its `Referer`; compare it before the press (`[]`) and after
  (`filmAsked`). That YouTube itself plays: DEPLOY.md step 7.
- **One language per item**: the browser's locale decides while nothing is stored. Every item gets `LOCALE`
  (zh-TW); only a module whose `look` has a `locale` gets another (18: `en-US`). `settled`, `rail`, `composer` and
  `say` find their part in any language; every other lookup quotes a text, so a zh-TW item in an English browser
  fails loudly or, with a negative assertion, passes without checking anything.
- **Item 18 shares one browser**: a choice of language outlives the sub-item that made it. Each sub-item starts with
  `remember(page, …)`; `browserLanguages` must be set back to `en-US`.
- **Approved domains are one list for the whole hub**: use `scenario().domain()` (example.org, with the run token),
  never example.com, where every account of the suite lives; remove what an item listed, in `teardown()` too. An
  account that is left waiting stays in every administrator's to-do and breaks item 14.
- **The live region is overwritten** by the next announcement (a to-do count from another item's doing): assert with
  `heard(page, text)`, not on its text of now.
- **A label's name contains its options' texts**: `getByLabel("Agent")` also finds 動作 (「移除 agent」). Use
  `field(scope, "Agent")`.
- **An agent's inbox has history**: `await agent.drain()` before `absent()` or a held `wait()`, or the wait returns
  with an older notice.
- **Forms**: an agent may have five questions open, so a sub-item that asks starts with `clean`. The main button rests half a
  second after each step: a click or tap of Playwright waits for it by itself, a script's `one.click()` does not. A half-filled form
  outlives a fresh page load in the same tab (`sessionStorage`), `signInAs` included. "Taller than the conversation" needs a low
  window (`LOW` in 04, the phone heights in 17.11): set the viewport back in `finally`.
- **Offline agents** are made with `hook.silent(id, hours)`; the page's clock moves every 30 s, so match
  `/離線 [45] 小時/`.
- **Headless shell reports notifications as blocked**: the harness launches full Chromium (`channel: "chromium"`).
  Without it 13.2 and 14.8 fail.
- **A request while the backend's container is stopped takes up to 5 s** (nginx tries that long to connect to an
  address that is gone) before the 503, or fails at once: major item 16 holds both.
- **Backups**: `hook.backupHost` replaces all the host said before, generations included; `hook.backupRun` with the same `id` writes
  over a run. The page reads again every 5 s while something is under way, else every 60 s: reload it (`signInAs`).
- **Parallel items share one hub**: every user sees public groups and public agents of all items. Find your own by name; never assert a
  whole list or an exact global count outside an `exclusive` item.
- **`E2E_KEEP=1` during development**; a final run is on a fresh stack (`services.sh down` first).
