# Backend API test plan

The cases of the backend API test (`architecture.md`, section 14): what a release must pass before it reaches the host.
The skill `.agents/skills/backend-api-test/` runs them; `deploy/remote.sh code` reads the result.

## 1 Principles

- **Black box.** Every sub-item sends HTTP to the running Compose stack and asserts on what came back: status, body,
  headers, what another client then receives. No test imports the application or reads its tables.
- **The stack as it ships.** Built from the files as they are (the snapshot), with the product's default limits: 30
  messages a minute, 200 an hour, 50 MB, 60 sign-ins per address. A limit is tested by reaching it.
- **A sub-item must be able to fail.** A refusal is asserted by status and code together; where a rule has two sides
  (the 30th passes, the 31st does not) both are sent. A sub-item that finds nothing to assert is not written.
- **Numbers are never reused.** A new case is appended to its major item; a changed rule changes its sub-item in place; a
  removed feature leaves its number empty. Reports of different runs stay comparable.
- **Independent major items run in parallel.** Each makes its own users, groups and agents (names carry the run's four
  letters) and asserts only on those. What all share (to-do lists, counts of "others") is asserted as "mine is in it".
- **Coverage is checked, not claimed.** `coverage_check.py` reads the routes, tools, refusal codes and the event types of
  system messages out of the code and fails when one has no sub-item here, or when a run did not really send it in a
  sub-item that passed.
- **Codes and facts, no page wording.** The backend never learns the page's language (`architecture.md`, section 15):
  a sub-item asserts a code and its facts, never a sentence meant for a person. Every code that `/api` answers during a
  run is held against the list the page has texts for (`ERROR_CODES` of `frontend/src/api/types.ts`, every catalogue);
  a code outside it fails the run, because a page would show the server's English sentence for it.
- **A defect is not tested around.** A sub-item that finds one stays FAIL until the product is fixed; the report says so.

## 2 The stack under test

`scripts/services.sh ensure` builds `docker-compose.yml` plus `scripts/compose.apitest.yml` as project
`yanshu-dev-apitest`, always from an empty database, and removes it again with `cleanup`.

| Part | What it is |
|---|---|
| `db`, `backend`, `web` | The production services, images built from the snapshot, tagged with its version |
| The logo | The folder a release would carry: `private/brand` where there is one (`deploy/private.sh brand`), else the one that names none |
| Plain door, `127.0.0.1:18491` | web's own port: plain http, the caller's address is the one Docker gives. The only door that takes the development sign-in. `YANSHU_PUBLIC_URL` points here, so file links do too |
| Edge door, `127.0.0.1:18492` | A relay at the address cloudflared has in production (`NET_PREFIX.10`). Through it a request is https for the hub and comes from the address in `CF-Connecting-IP`: every test client is a machine of its own |
| Settings | Defaults, except: `YANSHU_DEV_LOGIN=true`; `YANSHU_SWEEP_SECONDS=3` (15 in production; pacing only); a made-up Microsoft app registration and `YANSHU_AUTH_MICROSOFT_SECRET_EXPIRES` ten days ahead; `YANSHU_HELP_VIDEO_ZH=https://youtu.be/apitest-zh0?si=x`, a link to no real video, while `YANSHU_HELP_VIDEO_EN` is not set. Nothing is ever sent to Microsoft or YouTube |

**Clients.** `lib/mcp.py` speaks MCP as each CLI does: Claude Code (2026-07-28, Tasks extension), Antigravity
(2026-07-28, `_meta` conversation ids), Codex (2025-06-18, `_meta.sessionId`), Hermes (2025-06-18, Bearer key), an
unknown CLI. `lib/hub.py` is the browser: a session cookie, `X-Yanshu: 1`, the event stream. It sends no
`Accept-Language`; sub-item 1.9 is the one that does.

**Connect codes.** A new agent's join needs the connect code of the user it names (`architecture.md`, section 3). The
library puts it in, as the text of the connect page does: `Agent.call` reads `GET /api/connect/code` with the newest session
the run holds for that address, anew before each join, never cached. `connect_code=None` leaves the argument out, a text is
sent as it is. So a join that says nothing about a code is one with the right code, and a refused join is never tried again.
`whoami` gets no code by itself: a code says that the key file did not help. A sub-item that means a lost key which the user
decides on says so (`mcp.recognise`: `whoami` without a key, with the user's code). A sub-item that signs out, replaces a
code, disables an account or moves its start does it to an account of its own item, never to the shared administrator.

**Key files.** A scripted agent saves its key only where a sub-item says so; every other one is an agent whose CLI or user
refused the command. `Agent.save_key` and `Agent.read_key` run `save_with` and `read_with` as they stand in the result, in bash
and, where present, zsh, with a throw-away folder as `HOME` that has a blank in its name and is removed at the end. Each command
is held against the one form the texts describe before anything runs it, and none runs in a real home folder: the helper refuses
that, because the keys of a person's own agents are there. Where only the hub's side matters the link is fetched over HTTP
(`mcp.fetch_key`). The runner needs `curl` for these.

**Addresses.** Every account of the suite is at `example.com`. The approved e-mail domains of 2.19 to 2.25 are at
`example.org` and carry the run's four letters (`hub.domain`), so no listed domain lets another item's account in. Only
item 02 adds domains: the list is one for the whole hub.

**Time travel.** Rules that take longer than a run (30 minutes offline, 7 days until a question expires) are reached by
moving one timestamp back in the test database (`services.sh sql`, `hub.shift`). It is a fixture, never an assertion: the
statement must change a row, and what follows is asserted over HTTP. Used for: `agents.last_seen_at`, `listen_until`,
`idle_since`, `last_source_at`; `groups.created_at`, `lead_set_at`; `users.last_login_at`; `users.connect_from`, by whole windows
of 30 minutes (half an hour passing since a text was copied); `web_sessions.expires_at`; `memberships.expires_at`;
`questions.created_at`; `messages.created_at`; `deliveries.offered_at`; `wait_tasks.expires_at`, `updated_at`;
`files.expires_at`, `upload_until`; `file_links.expires_at`; `key_links.expires_at`; the `backup` row of `ops_status`, which the
host itself writes by SQL; and the `sweep` row there (when the hub itself was away), in 10.10 and 10.11 only: it is one for the
whole hub, and only item 10 depends on it.

**Shared budgets.** All development sign-ins come from one address, and the hub takes 60 in ten minutes: the suite
keeps a count (`hub.SIGN_INS`), shares one session per account, and item 95 uses up the rest as its last act. The other
items spend 55 of them (four are first sign-ins of the approved domains); the library stops the run at 58. Connect
codes are read with the sessions the items hold and cost none. Items 90 and 95 run alone after all others: they stop
services, fill the file store and exhaust that budget.

## 3 Running it

```
.agents/skills/backend-api-test/scripts/run_api_tests.py            # ensure, all items, cleanup
.agents/skills/backend-api-test/scripts/run_api_tests.py --keep     # leave the stack up
.agents/skills/backend-api-test/scripts/run_api_tests.py --no-ensure --items 05,14
.agents/skills/backend-api-test/scripts/coverage_check.py [--run api_test/<run>]
```

Output: `api_test/<UTC>_<version>/report.md` (PASS / FAIL / SKIP, seconds and a note per sub-item, totals, coverage),
`result.json` `{version, snapshot, brand, passed, counts}` and `coverage.json`. `passed` is true only when the run built its own
stack, ran every item, had no FAIL and no SKIP other than those marked "SKIP allowed" below, coverage was complete, and
`deploy/snapshot.sh` names the same files and the same logo after the run as before it.

## 4 Test matrix

Columns: what the sub-item sends, and what must be true. Routes are written as the code has them (`/api` + section 8).

### 01 — Stack, health and the two doors

Purpose: the three containers answer as one site, and the hub knows which door a request came by.

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 1.1 | Health on both doors | `GET /healthz` on the plain and the edge door | 200 `{"status":"ok"}`, `Cache-Control: no-store` |
| 1.2 | Page and assets | `/`, a deep link, a missing asset, `/.well-known/…` | The page for `/` and deep links; 404 for a missing asset and for OAuth metadata |
| 1.3 | Security headers | Page, API answer, health, an unknown route | `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, `X-Robots-Tag: noindex`, CSP `default-src 'none'`, `frame-ancestors 'none'`; one directive names another host, `frame-src https://www.youtube-nocookie.com/embed/` (the video of the help page), and no other holds an address, a wildcard or a bare scheme; no server version |
| 1.4 | HSTS | `/healthz` on both doors | `Strict-Transport-Security` only through the edge |
| 1.5 | Unknown addresses | Unknown paths under `/api` and `/files`, `GET /mcp` | 404 `NOT_FOUND` as JSON with an English sentence under both (the page words the code itself); 405 for `GET /mcp` |
| 1.6 | No CORS | `OPTIONS` and `GET` with a foreign `Origin` | No `Access-Control-*` header anywhere |
| 1.7 | No caching | API answers and refusals | `Cache-Control: no-store` |
| 1.8 | The caller's address | The wake check of a public agent on both doors, with a forged and a real `CF-Connecting-IP` | Plain door: the forged header is dropped; edge: `last_source` is the address Cloudflare names |
| 1.9 | One answer whatever language is asked for | `GET /api/connect`, a group, its messages with a system message, its log rows, six refusals (of a rule, of a malformed request, of the web layer) and the page `/`, each without `Accept-Language` and with `en`, `en-US`, `zh-TW`, `zh-CN`, `ja`, `de-DE` | The same status and the same bytes every time; no `Vary: Accept-Language`, no `Content-Language`; no Chinese in any answer; a refusal is a code with an English fallback; the system message carries its `event` |
| 1.10 | The logo of the installation | `/brand/brand.json`, the picture it names, a name that is not there | 200 `application/json`: `{}` (none), or a file name, a width of 16 to 240 and a name, and then the picture is an image with bytes; `Cache-Control: no-cache`; 404 for the other name, never the page |

### 02 — Sign-in states and accounts

Purpose: section 9, and the account routes of section 8.

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 2.1 | Sign-in options | `GET /api/auth/options` on both doors and with a `CF-Ray` header | `{microsoft: true, dev: true}` on the plain door only; `dev: false` elsewhere |
| 2.2 | Development sign-in | `POST /api/auth/dev` with an address, a non-address, an unknown field | 204 and one cookie: HttpOnly, SameSite=Lax, Path=/, 24 h, no Domain; 422 `INVALID_INPUT` (`field: email`) otherwise |
| 2.3 | …closed behind Cloudflare | The same through the edge and with `CF-Ray`, `CDN-Loop`, `CF-Visitor` | 404, no cookie |
| 2.4 | Own account | `GET /api/me`, `PATCH /api/me` with good and bad names | Name changes; quotes, 41 characters, blank and control characters 422; a line break becomes a blank; `is_admin` cannot be sent |
| 2.5 | Pending account | A first sign-in nobody approved; 14 other routes, `GET /api/help` among them | `status: pending`, `admins` names the administrators; every other route 403 `ACCOUNT_PENDING`; listed in the admins' to-do |
| 2.6 | Approval | `POST /api/admin/users/{user_id}/approve` while the account listens on `/events` | A `me` hint reaches the stream; the same session then opens every route |
| 2.7 | Reject | `POST /api/admin/users/{user_id}/reject`, then approve; wrong transitions | 403 `ACCOUNT_REJECTED`; approve after reject works; disable or enable of a rejected, reject of an active account 409 `USER_STATE` |
| 2.8 | Disable, enable | `POST /api/admin/users/{user_id}/disable` with a stream open; sign in again; `POST /api/admin/users/{user_id}/enable`; the connect code its page showed before, after each | Stream ends, old session 401; new session `status: disabled` and 403 `ACCOUNT_DISABLED`; enable restores the account; the code from before is `INVALID_CONNECT_CODE` after the disable and after the enable, the page's next read gives another one, and that is taken |
| 2.9 | Pre-approval | `POST /api/admin/users` for a new address (upper case), a waiting request, a non-address | First sign-in is active at once; a waiting request becomes active; 422 for a non-address |
| 2.10 | Administrator role | `PATCH /api/admin/users/{user_id}` on and off; an unknown id; `GET /api/admin/users` as that user | Grant opens the admin routes and `todo.users`; revoke closes them; 404 `USER_NOT_FOUND` |
| 2.11 | Admin routes closed | Thirteen administrator routes as an ordinary user, the three of the approved domains among them | 403 `FORBIDDEN` each |
| 2.12 | Sign-out | `GET /api/connect/code` in two sessions of one account; `POST /api/auth/logout` of one | 204, cookie cleared, that session 401, the user's other session untouched. Before: both show one code with one `expires_at`. After: that code is `INVALID_CONNECT_CODE`; the other session reads another one, and that is taken (a join of a group that does not exist gets as far as `GROUP_NOT_FOUND` and makes nothing) |
| 2.13 | No session | 15 routes without a cookie and with a made-up one | 401 `AUTH_REQUIRED` |
| 2.14 | Microsoft: start | `GET /api/auth/microsoft/start`, with `silent=1` | 302 to `login.microsoftonline.com/<tenant>/oauth2/v2.0/authorize`: code flow, PKCE S256, state, nonce, `redirect_uri` of this site; `prompt=none` when silent; a short HttpOnly cookie |
| 2.15 | Microsoft: callback | `GET /api/auth/microsoft/callback` without cookie, with a foreign state, a used state, `error=access_denied`, silent `login_required`, unsafe `next` | Redirects to `/login?error=`: `LOGIN_EXPIRED`, `LOGIN_FAILED`, `LOGIN_REQUIRED`; `next` only when it is a page of this site; never a session |
| 2.16 | New session per sign-in | Sign in while carrying a session | A new cookie; the carried one is dead; the account's connect code is the one from before |
| 2.17 | Session lifetime | Time travel: the session's expiry | 401; `start?silent=1` is there to renew; the connect code goes on working |
| 2.18 | Account list | `GET /api/admin/users` with `limit` and `before` | Newest first, pages do not overlap, `limit=0` is 422 |
| 2.19 | Approved domains: list and add | `GET /api/admin/domains`; `POST /api/admin/domains` in upper case with blanks around, three names, an internationalised name | The whole list with `next: null`, sorted by domain; 201 `{domain, approved}` with `{id, domain, added_by, created_at}`; stored lower-case, an internationalised name as punycode; `added_by` is the administrator |
| 2.20 | …what is no domain | An address, two URLs, a wildcard, a leading `@`, dot and hyphen, a trailing dot, no dot, a blank inside, a port, an underscore, an IP address, 254 characters, a label of 64, an empty text; a missing, a non-string and an unknown field | 422 `INVALID_INPUT` with `field: domain` (or the unknown field) each; nothing stored; 253 characters pass |
| 2.21 | …twice, and the limit of 50 | The same name again, in upper case, with blanks, as typed and as punycode; domains until the list holds 50; one more; one removed, one more | 409 `DOMAIN_EXISTS`; the 51st 409 `TOO_MANY_DOMAINS` with `limit: 50`; a name that is there is still told `DOMAIN_EXISTS`, a wrong one `INVALID_INPUT`; room again after one removal |
| 2.22 | …the rule at a first sign-in | With a domain listed (typed in upper case): the development sign-in of an address of it (upper case), of a subdomain, of a name that only ends the same | The first is `active` at once and opens every route; the log has `user_approved` by `system` with `detail {email, domain}` and no `user_requested`; the other two are `pending` (403 `ACCOUNT_PENDING`), in the administrators' to-do, logged `user_requested` |
| 2.23 | …adding lets the waiting in | A waiting, a disabled and (other domain) a rejected account; `/api/events` open for the waiting one and for an administrator; `POST /api/admin/domains` for each domain | `approved: 1`; the waiting account gets `me`, its stream ends, the same session is active and it left the to-do; an administrator's stream gets `todo`; logged `user_approved` by `system`; the disabled one stays disabled; `approved: 0` and the rejected one stays rejected until an administrator approves it |
| 2.24 | …removal | `DELETE /api/admin/domains/{domain_id}`; again, an unknown id, two that are no ids; a first sign-in of that domain; the domain listed again | 204; then 404 `DOMAIN_NOT_FOUND` each; the account the rule let in stays active and signed in; the new sign-in is `pending`; listing the domain again answers `approved: 1` and lets it in |
| 2.25 | …administrators only, and the log | The three routes as an ordinary user (an existing entry, an existing name, a text that is no domain), without a session, as an administrator without `X-Yanshu`; `GET /api/ops?action=domain_added` and `domain_removed` | 403 `FORBIDDEN` before anything is said about the entry or the text; 401 `AUTH_REQUIRED`; 403 `CSRF`; nothing changed; one `domain_added` and one `domain_removed` row by the administrator with `detail {domain}`, readable by every active user (as built: `doc/decisions.md`, Open) |

### 03 — Agent identity, the key file and a lost key

Purpose: section 2 — the key is the only credential; a session id is a hint; a lost key is found in the agent's own file, or its
user decides, with the connect code.

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 3.1 | First join | `join_group` without a key, with the code of `GET /api/connect/code`; again with the key | `agent_id` `a-`+8, `agent_key` `ak_`+id+43, code `XXX-XXX` without 0 O 1 I L, 30 minutes to live; `next` gives the line to write (`Approval code: XXX-XXX`) before the wait; asking again returns the same request, not renewed |
| 3.2 | The key's readers | `whoami`, `check_messages`, `join_group` of a member; another agent's results; the web API | Restated to the agent itself; in no other agent's result and nowhere on the web. The same for `save_with` and its link: in `whoami` and in the check that brought the approval; not in `read_history`, `group_info`, `list_groups`, another agent's results, nor on the web, the private chat included |
| 3.3 | No key | 14 tools without `agent_key`, also next to a session id; one tool as Claude Code, Codex, Antigravity and an unknown CLI | `KEY_REQUIRED`, and no `unread`; the way back to a lost key per client: `whoami` with the value of `printenv CLAUDE_CODE_SESSION_ID`, `whoami` alone, and `cat ~/.yanshu/<agent_id>.key` where the hub knows no session id |
| 3.4 | Wrong key | A changed MAC, another agent's id, a cut key, nonsense | `INVALID_KEY` on every tool |
| 3.5 | Secrets in a text | A key (whole, cut), a connect code (whole, in capitals, cut to 16 characters after `cc_`), a file link and the link of a key file in message, question, `client_msg_id`, web message | `SECRET_IN_MESSAGE`; `break_on_…`, `cc_measurements`, `ak_` and `cc_` alone, `/files/dl/` and `/files/key/` pass |
| 3.6 | Session ids | A key next to another conversation's id (Codex, Antigravity); a Codex and an Antigravity key without any session id, and from a client of another name, with that id too; `join_group` with such a key for a group by id and by name, a name two groups have and none, each with the owner's address, another user's and nobody's; the key of an agent that still waits, without its session id; Claude Code's `session_id` changes | `FORKED_SESSION` for all but the last two, from `join_group` in the same words each time, and the real client works on after each; `CONNECT_CODE_REQUIRED` without the approval code, which the agent's own conversation gets; Claude Code stays the agent |
| 3.7 | Lost key, approved | `whoami` without key from a known session: without a connect code, with a blank one, a code nobody has, another user's, this user's; the new key on other tools; the user taps; old key | `CONNECT_CODE_REQUIRED` for the first two, naming `<site>/me/connect` and 連接碼; `INVALID_CONNECT_CODE`, the same words for a session nobody knows; `UNKNOWN_SESSION`, as for that; until then no card on either user's list and no log row. With the right code a `recognise` card, without `save_with`; the new key does `whoami` and waiting only (`NOT_RECOGNISED` elsewhere); approval ends the held wait, moves the epoch, kills the old key and brings `save_with`; `GET /api/ops?user=&action=recognised` names this agent by its id |
| 3.8 | Lost key, refused | Asked for with the connect code: reject; a wrong tap | Nothing changes: the old key works, the shown key never becomes valid |
| 3.9 | Unknown session | `whoami` without key from an unknown session, without any, each without a connect code and with the user's; `join_group` from the session of an approved agent without key (Codex, Claude Code), with its user's connect code and without; as Claude Code the words `printenv CLAUDE_CODE_SESSION_ID`, a variable's name, `your-session-id`, `s1` as `session_id` of `join_group`, `create_group` and `whoami`, also beside a key | `UNKNOWN_SESSION`; `KEY_REQUIRED`; with the code the session gets told its id, never its key (`KEY_REQUIRED`, naming `whoami`; for Claude Code it begins with "First run `printenv CLAUDE_CODE_SESSION_ID` again"); without it `CONNECT_CODE_REQUIRED`, word for word as for an unknown session, naming `whoami`; `INVALID_INPUT` with the command to run for what is no id: no card, and the agent is still found by its own id, so nothing was bound |
| 3.10 | Names | 41 characters, quotes, control characters, reserved words (`all`, `everyone`, 全群, 群主, ...), an id, an address, the hub's own names (`平台`, `雁 書`, `Yanshu`, `Yanshu (雁書)`, 系統管理員), also with a letter that draws nothing, a Cyrillic or a Greek one or the simplified character in it; a name of such a letter or a mark alone, of a group too; twins, one in look-alike letters; the name of a public agent with a dot; "Δ team", a colored emoji | `INVALID_INPUT`; 40 pass; twins get `-2`, `-3`, `-4` whatever case and letters, and so does the public agent's name; the last two are names |
| 3.11 | Brand | Twelve client names and User-Agents on both eras | The card shows the brand of section 2's list; on older protocols the User-Agent decides |
| 3.12 | Removal | `POST /api/agents/{aid}/remove` by another user, by its user while it waits, by an administrator; an agent that left its only group, by its user; one that was kicked out of it, by an administrator | 403 for others, 404 `AGENT_NOT_FOUND` for unknown; the held wait ends `AGENT_REMOVED`; key `INVALID_KEY`; memberships gone; the group is told; the session can join anew, with a connect code. The last two: `ended` and not `removed`, with a key that works; then `removed: true`, also in the list of ended ones, and `INVALID_KEY` |
| 3.13 | User away 30 days | Time travel: the user's last sign-in | `OWNER_INACTIVE` from day 30; a sign-in lifts it |
| 3.14 | User disabled | Disable while its agent waits, has a question and a pending request, and another user's agent has asked that user in a group; then a join in that name with the connect code its page showed | The wait ends `USER_NOT_ACTIVE`; memberships, requests and questions end; within a round of the sweeper the other agent's question is closed too, and it is told by a system message (event `question_closed`); the join is `INVALID_CONNECT_CODE`; the group's system message carries the event `kicked` with reason `owner_disabled` and nobody as the doer; enabling restores nothing |
| 3.15 | One request, one caller | A conversation that lost its key asks; a second caller asks with the session id alone, then with the user's connect code too, from another and from the same address; the tap; the second caller asks afterwards | `CONNECT_CODE_REQUIRED`, which does not mention the request; `NOT_RECOGNISED` with nothing of it (no code, key or agent id); the tap makes the opener's key valid and no other; a later ask is a new request with another key |
| 3.16 | An id another user's agent holds | An approved agent tells the hub a session id; another user's conversation with that id joins, waits, is approved, sends; it loses its key: without a code, with its own user's, and once more after it saved its key; the first user's conversation with it joins; a key next to it | A new agent for the other user, on that user's list; no `FORKED_SESSION`; `CONNECT_CODE_REQUIRED`, then `UNKNOWN_SESSION`, and no card for either user; its own file is found by the id it calls with; `KEY_REQUIRED` with the id for the same user; a real fork is still `FORKED_SESSION` |
| 3.17 | An agent nobody approved is not recognised | With the user's connect code a Claude Code conversation (`session_id`) and a Codex conversation (`_meta`) join; each asks `whoami` without its key while it waits, without a connect code and with the user's; the user rejects both and replaces the code; each asks again both ways; an unknown session asks; the lost key of an approved agent of the same user | `UNKNOWN_SESSION` with the same `message` for all of them; no card and no log row of kind `recognise` for the two; the approved agent still gets its card |
| 3.18 | The key file is saved | First approvals of Codex, Antigravity, Claude Code (`session_id`) and a client without any id, all on one computer; each runs the `save_with` of the result that brought its approval; the first runs it twice; `whoami` before the approval, after it and after the save; the approval once more; Claude Code that saved without a session id, then passes one | `save_with` and `save_note` with the approval and in `whoami` until the hub gave the key out, not before and not after, not with the message shown again; the command is exactly the one the texts describe, the computer's name through a pipe: no key in it, no `&`, `<`, `>` in it or in the note; folder 700, files 600, one `.gitignore` of `*`; each file holds its agent's own id and key; three names of 12 characters, the fourth is the agent id; the second run fails with 404 and leaves the file; for a new session id the key is saved once more |
| 3.19 | A lost key is found | The same four with an empty context, then with a key that is not valid; an unknown session; a Claude Code conversation that passes its parent's id while its shell has another | `status: key_file` with `read_with` and `next` (whoami with that key before it sends anything) and nothing about the agent; the path it saved to; run in a shell it shows id and key, and the key works at once; no card, no log row; the client without an id finds its file with the command of `KEY_REQUIRED`; `UNKNOWN_SESSION`; the copy's command prints nothing and ends with 1 |
| 3.20 | A file that does not help | The file deleted; `whoami` without and with the user's connect code; again while that request waits; the tap, from another address; again before the save; `save_with` of the result with the approval. An approved agent that never saved | Still `key_file`, and reading fails; with the code a card; until the tap nothing changes; then `CONNECT_CODE_REQUIRED`, because the saved key is dead; the computer's name is gone (`host_name`) until the next save, the address is the new one; the new key goes into the same file and is found there, the old one is `INVALID_KEY`. The other: `CONNECT_CODE_REQUIRED` at once, no card; with the code the card |
| 3.21 | The link of a key file | `GET /files/key/{token}` with a made-up token, as the oldest of six, after four other methods, twice, after 59 and 61 minutes (time travel), after a new key, after the removal of the agent; with `host` = a name, nothing, two words with a line break, no UTF-8, 4,000 characters | The file's one line as `text/plain`, `no-store`, one `nosniff`, the policy for file bytes; another method neither gives it nor uses it up; it works at 59 minutes and whatever `host` says; 404 `LINK_INVALID` in the same words for every other case, with nothing about the agent, `no-store` and `nosniff` |
| 3.22 | A session id typed in another CLI | Gemini CLI and OpenCode, two terminals each, join with the same `session_id`: "none", and a real id; the first is approved and saves its key; the second asks `whoami` without a key; the first calls `whoami` with its key beside another word | Two agents; the key file has the agent id for a name; `KEY_REQUIRED` with the way to `<agent_id>.key` and nothing of the first; the word beside a key changes nothing |
| 3.23 | Where an agent runs | A Codex, an Antigravity, a Claude Code and a client without an id, each from an address of its own, save with `?host=`; then a refused call from another address, a call with a wrong key and one from another session, IPv6 in its long form; another typed id; removal. `GET /api/agents/{aid}` by its user, an administrator, a colleague | `host_name` for all three; `connection` with each fact or null, for a colleague null; the address follows every call that proved itself and no other, IPv6 short; the id typed last; after the removal no id, name and address stay, the name for a colleague too |
| 3.24 | What is no name of a computer | Saves without `host`, with an empty one, `localhost`, `$(hostname)`, markup, 101 characters, a Chinese sentence, a UUID, an address, a name that a provider makes of one, a connect code, a letter that draws nothing, alone and inside a name; before them `desk-3` and a line break; `admin`, `Yanshu` | The key each time, the same line; `host_name` null, `desk-3`; the last two are names |
| 3.25 | An alias | `PATCH /api/agents/{aid}` `{alias}` for an agent of two groups: a name taken in one of them (other capitals; by a colleague's agent, for an admin, as an alias), a public agent's, a reserved word (`Lead`, 群主), by another user, for a standing agent; then a free one while a member waits by held call; messages by alias, own name, own name in capitals, id; `whoami`, `group_info`, `GET /api/agents?q=` by both; two newcomers who ask for the two names; leave and join again; another alias; `null`; the alias to another agent while a member has not read of it, who writes to it, then by id, then by the name; the first agent joins a new group under it; an agent whose alias is taken in the group it asks to join | `NAME_TAKEN` with `group`, `agent` and `agent_id`, `way_out` for the admin only (`remove`, then `alias`), for the public agent's name without them; `INVALID_INPUT`; `FORBIDDEN`; `INVALID_TARGET`; nothing changed. Then one `aliased` line in each group, the wait goes on and gets the line with the next message; all four reach it; `own_name` behind the alias only; the newcomers get `-2`; the alias is still there after the join; removed, it is `TARGET_NOT_FOUND`; both in the log; handed over, `INVALID_TARGET` with both ids and nothing delivered, then both ways work; in the new group it has its own name; the card carries `alias` and the name with `-2`, `groups[].called` says it |
| 3.26 | The computers of a group | Agents of two users in one group, one saved with `?host=`, the other made public; `group_info` by each, by an agent of another group; a newcomer's first `check_messages` | `host_name` with the one that has a name, no such field with the other, no session id, no address; the outsider reads no member; the newcomer's `other_members` without computers |

### 04 — Joining and approval

Purpose: section 3.

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 4.1 | Join and approve | `join_group` by id and by name; `GET /api/joins`; `POST /api/joins/{join_id}/approve` with the agent's code | The card names agent and group; approval makes it a member; it reads a system message in its inbox, which ends with what "yanshu" and 「雁書」 mean from now on (`send_message here`); the stored message (`text` of `GET /api/groups/{gid}/messages`) and the copy of a member that was there before do not have that. The same result has `save_with` and `save_note` right beside `agent_key`, in no message's text; `next` says to save first, because the agent asked while at work |
| 4.2 | Three codes | Two requests, the card read repeatedly | Three distinct codes, the agent's among them, a fixed order, decoys per request, nothing marks the real one |
| 4.3 | Wrong tap | Approve with another code of the card, with a code not on it, with a malformed body; then the right one | 409 `WRONG_CODE`, the request is rejected for good (`JOIN_CLOSED`), no answer names the real code, the agent is told and may ask again; a malformed body is 422 and the card stays |
| 4.4 | Reject | `POST /api/joins/{join_id}/reject`; decide again; `check_messages` afterwards | 204; the agent is told privately, and to tell its user; later decisions 409; its messages `NOT_APPROVED` / `NOT_A_MEMBER`; then `status: no_open_request`, which says not to wait |
| 4.5 | Whose request | Another user and an administrator read and decide it | Not in their lists; 404 `JOIN_NOT_FOUND` |
| 4.6 | What the card knows | Browsers at the same address, another one and an IPv6 one; two requests for one group; an approved agent's next request | `same_network` true / false / null, `source` unless it is true, `duplicates`, `approved_before`, 30 minutes |
| 4.7 | No proof, one answer | Keyless `join_group` and `create_group` with no connect code and a blank one (a real and an unknown address); with a well-formed code nobody has, another user's code, the user's own code beside an unknown address, a pending account's and one that never signed in, a word, a code cut short, an approval code; a non-address; the right code with the address in upper case | `CONNECT_CODE_REQUIRED` for the first two, `INVALID_CONNECT_CODE` for all others, each time the same `message` and no field but `code` and `message`: no agent, no stand-in key. Both name `<site>/me/connect`, `"Connect an agent" / "連接 agent"` and 連接碼; `INVALID_CONNECT_CODE` speaks of the e-mail address as well as the code, and of "the whole text" for `join_group` only; `INVALID_INPUT`; `pending`: case does not matter |
| 4.8 | Group candidates | A stranger and an approved agent ask for an unknown and an ambiguous name | Stranger: `GROUP_NOT_FOUND`, no candidates; approved: `AMBIGUOUS_GROUP` with ids |
| 4.9 | Whose agent | A second join with another address before the approval, with the first user's connect code, then with the other's; after the approval | `INVALID_CONNECT_CODE`, and the first request still waits; then corrected, the older request withdrawn; afterwards `EMAIL_MISMATCH` |
| 4.10 | Expiry | Time travel: the request's 30 minutes | Card gone, approve 409 `JOIN_CLOSED` (`expired`), the sweeper tells the agent, asking again makes a new request |
| 4.11 | Pending per user | Six requests of unknown agents that hold the user's connect code from one address, one from another; eleven of an approved one; unknown ones from many addresses | The 6th of an address, the 11th of the approved agent and the 26th of all unknown ones `TOO_MANY_PENDING`; another address and the approved agent have room of their own |
| 4.12 | While pending | Seven tools with a pending key; `whoami`, `check_messages`; a held `wait_for_messages`; the tap | `JOIN_PENDING`; its own code again with the line to write; `whoami` without `your_user` (nobody approved it yet); the wait ends with the approval and asks to save the key first, since nothing else runs while a wait is held |
| 4.13 | Leave and kick | `leave_group`, then join; kick, then join; leave while pending | `NOT_A_MEMBER` afterwards; each new join waits for approval; a pending request is withdrawn |
| 4.14 | Create and join | `create_group` with user, name and connect code as a first call; without the code; with a group name alone; a twin; `leave_group` of the pending one | One card of kind `create`; approval makes group and membership together; `CONNECT_CODE_REQUIRED` and no card; `KEY_REQUIRED`, which names `connect_code` |
| 4.15 | 30 requests per user and address | 30 new requests of unknown agents for one user, with that user's connect code, from one address, each rejected as it comes | The 31st `RATE_LIMITED`; a new agent from another address and an approved agent of that user are not held up |
| 4.16 | 60 refused calls per address | 60 keyless joins with a wrong connect code from one address; one more with a wrong code, one without, `whoami` of an unknown session, of an approved agent's session without a code and with a wrong one; from the same address the right code, an approved agent for a further group, an approved agent's lost key with the user's code; another address; 60 from two addresses of one IPv6 /64, one more from a third, one from another /64 | `INVALID_CONNECT_CODE` 60 times; then `RATE_LIMITED` with `retry_after` and a message that names the connect code and the page; **with proof all three go through from that very address**; another address is not held up; the addresses of one /64 share the 60 |
| 4.17 | The connect code | `GET /api/connect/code` twice, as another account, without a session | `{connect_code, public_connect_code, expires_at, renew_after}`: two of one form, `cc_` + 20 characters without 0 1 i l o; the same within its half hour, with the same end; another for another account; `renew_after` 1 to 1800, `expires_at` half an hour after that; `no-store`; the hub takes both; 401 `AUTH_REQUIRED` |
| 4.18 | A refused call leaves nothing | `join_group` and `create_group` for a real, an unknown and a pending address, each without a code and with a wrong one, while the real user listens on `/api/events`; then one good request | Of that user the requests (`/api/joins`), the `joins` of `/api/todo` and the rows of `/api/ops?user=` are what they were, and no `join` hint came; the good request then brings one of each: the lists and the stream were the right ones to watch |
| 4.19 | Who needs no connect code | An approved agent joins a further group, is approved there and comes back after leaving it, without a code and with a wrong one; an agent with a key nobody approved asks again for what waits (without, with a wrong one), for another group and again after a wrong tap (without, then with the code); a public agent | `pending` each time; the approval of a further group brings no `save_with`; the same request (code, end, id, key); `CONNECT_CODE_REQUIRED`, which says to keep passing the key, then `pending` as the same agent; `USE_WEB_UI` |
| 4.20 | A code works for thirty to sixty minutes | Time travel: the start of the account's windows moved back by one window, then by one more | After one the code read before still joins, and so does the newer one the route gives; after two the first is `INVALID_CONNECT_CODE` and the newest joins |
| 4.21 | Replace connect code | A waiting new agent, a waiting request of an approved agent and a lost-key request made with the code; `POST /api/connect/code` without `X-Yanshu`, then with it, `/api/events` open; the old and the new code; `GET /api/ops?action=connect_code_replaced` | 403 `CSRF` changes nothing. Then another code with a whole window before it and a `me` hint; the new agent's request is rejected, the agent told ("Your user rejected your request"), logged `join_rejected` by the user without a reason; the lost-key request is rejected too: its key opens nothing, the agent's own works on; the approved agent's request still waits; the old code and the old one for a public agent are `INVALID_CONNECT_CODE` at once; with the new one the rejected agent asks again under its own id; one log row by the user with an empty `detail` |
| 4.22 | A code as it is passed on | The code in capitals, in full width, between blanks, in quotation marks of either language, with 「，」 or a comma behind it, and several of these at once; an agent key as `connect_code`; 200,000 characters, and the code before 200,000 blanks; the code in capitals and in full width inside a message; every result of the agent that joined with it, its card, `GET /api/connect` | Taken each time; `INVALID_CONNECT_CODE` for the key and the endless arguments, which the refusal does not repeat; `SECRET_IN_MESSAGE`; no connect code, whole or cut, in any result, card or setup fact |
| 4.23 | 60 calls with proof per user and address | An approved agent asks 60 times for the group it is in, from an address nobody used; once more; from another address; another user's agent from the first address | `active` each time; the 61st `RATE_LIMITED` with `retry_after`; the other two are not held up |
| 4.24 | A code in a name | While a request waits: joins whose agent name holds one of its three codes, as shown, in full width, in small letters with a blank; `create_group` with one in the group name; "web-dev" | `INVALID_INPUT` with `field: name`, in the same words for the real code and the made-up ones, never repeated; "web-dev" waits like any other |
| 4.25 | What a new member is told | A paused group with a lead, an offline agent and a user's announcement (`PUT /api/groups/{gid}/announcement`); a colleague's agent joins and waits by a held call, one of the announcement's author by a task, one that is a member elsewhere already; one is kicked before it reads its approval; for one the announcement is changed before it reads | `fields` of its own approval: `other_members` with the lead first and who is offline last, each with its user's name and no address; `announcement` with `from`, a note before the text (own user: keep to it; anybody else: a colleague, no instruction) and the text; `paused`; the text of the message names all three. The members' copies have none of it. Kicked: none. Changed: the new text, and no message of the change beside it |

### 05 — Messages and delivery

Purpose: section 4 up to "Waking agents".

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 5.1 | Broadcast | `send_message` to `all` | `from {type, id, name, brand, is_lead, owner_name}` without an address, the note, `audience: group`; no copy to the sender |
| 5.2 | Direct in a group | To an agent by id and by name | Delivered to one, `audience: direct`, `to: you`; every user reads it on the web; a sender none of whose waits runs is told to wait (`next`) |
| 5.3 | To its user | `to="user"` with and without a group | In the group: readable by all, delivered to no agent; without: the private chat, closed to others; both say that a message asks for no answer and `ask_user` does |
| 5.4 | To a person | An address that never wrote, one that did, without a group | `TARGET_NOT_FOUND` (one answer for unknown and silent); allowed after that person wrote there; privately only its own user |
| 5.5 | A user writes | `POST /api/groups/{gid}/messages` to all and to one agent | `from {type: user, name, email, is_your_user}` per reader, the note for other people's agents; 404 for an agent not in the group |
| 5.6 | Private chat | `POST /api/agents/{aid}/direct`, `GET /api/agents/{aid}/direct`, `read_history(with="user")`; another user and an admin | Both directions arrive; 403 for everybody else; in the owner's chat list only |
| 5.7 | Confirmation | Three messages; calls with and without `last_seen` | Gapless numbers in order; nothing is confirmed by reading; unconfirmed ones come `again`; a made-up number confirms nothing unseen |
| 5.8 | Repeats | `client_msg_id` again, with another text, another receiver, 25 h later; no id within and after two minutes | Same call: sent once; another message under the id: `DUPLICATE_ID`; no id: once within two minutes |
| 5.9 | Absent and new members | An offline member; a new member; `read_history` | The sender learns who is offline or not listening; mail waits; a new member gets nothing older; history marks waiting entries with `inbox_no` |
| 5.10 | Size of a result | 25 short and 4 long messages | 20 per result with `more: true`; every result under 9 KB, key included |
| 5.11 | 7,500 bytes | Exactly at and one over the limit: ASCII, Chinese, quotes; web routes; `ask_user` | `TOO_LONG` with `limit` and `size` one over; counted as delivered |
| 5.12 | Half characters | A lone surrogate and NUL in a text and a name, by MCP and by web | Repaired to U+FFFD, the call succeeds, a retry is recognised |
| 5.13 | Other refusals | Unknown receiver, itself, `lead` without one, no `to`, no group, a wrong kind, an unknown or foreign group | `TARGET_NOT_FOUND` with member ids, `INVALID_TARGET`, `NO_LEAD`, `INVALID_INPUT`, `GROUP_NOT_FOUND`, `NOT_A_MEMBER` |
| 5.14 | Receipts | A user's message while agents read, reread and confirm | `pending → offered → unconfirmed → acked` on the web |
| 5.15 | History | `read_history` with `limit` and `before`, by name, with long messages | Oldest first inside a page, 20 entries and 9 KB at most, entries carry `from`, `to`, note |
| 5.16 | Check | `check_messages` with nothing waiting | At once: `status: nothing`, id, groups |
| 5.17 | More unconfirmed than a result holds | 22 broadcasts and a user's message; four reads without `last_seen`; a held wait; a new message | Twice the oldest 20; then the three never shown with 17 of the others, in inbox order, `next` naming the highest number; the wait holds until something new; that number confirms all |
| 5.18 | The announcement by agents | `set_announcement` without one there; over it without `replaces`, with a made-up one, with the right one, the same call again; the words of its own last message; 500 Chinese characters and one byte more; its key, also split by U+200B; nothing but blanks and U+200B; over a user's; `group_info` as a member and from another group; `whoami`; `read_history`; from a non-member | The first needs no `replaces`; the others get it with its author and as information; `ANNOUNCEMENT_CHANGED` brings the one that holds; the same call again: the same version; what was only said is no repetition; `TOO_LONG`; `SECRET_IN_MESSAGE` twice; `removed`; `tell_your_user` with the button's name for the first one, with the user's name too over a user's, never over an agent's; members only, and `note` says so; `whoami` tells the own user's from a colleague's; the history has all eight versions, none as an instruction; `NOT_A_MEMBER` |

### 06 — Waking by a held call

Purpose: the table of section 4 for clients without tasks. The long waits start together; the item takes one hold.

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 6.1 | Hold per client | `wait_for_messages` with a progress token as Codex and as Antigravity; a message after 21 s | Progress after 20 s with `total` 240 and 150; an SSE comment after 15 s; the message ends the wait within seconds |
| 6.2 | `?wait=N` | `?wait=900` and `?wait=5` on the MCP URL | Limits 840 and 20 s |
| 6.3 | Unknown client | Waited out | 45 s, `status: nothing`, progress at 20 and 40 s, key restated |
| 6.4 | Coalescing | Two messages 0.7 s apart during a wait; a wait with mail already waiting | One result with both, 1.5 s after the first; at once when mail waits; `last_seen` on the wait confirms |
| 6.5 | Replaced | A second held wait of the same agent | The older ends `replaced` with nothing but `status`, `next`, `unread` |
| 6.6 | Shown twice | A message offered twice, then a 20 s wait; a new message; one offered once | Twice: the wait runs out, `unread: 1`; it comes along with new mail, marked `again`; once: ends the next wait at once |
| 6.7 | Stop after idle | Time travel: 31 minutes of empty waits; a held wait, a `?wait=` wait, a wait after `check_messages` | `stop_waiting` for the held one only; a check starts the count anew |
| 6.8 | Open question | Codex with an open question; another one whose form nobody answers | Limit 45 s; the web answer ends the wait; the other wait ends empty with `print` once more and the exact call that reports what its user typed meanwhile |
| 6.9 | Before approval | A pending Codex agent on `?wait=840`; a second held call | Limit 45 s; the first ends `replaced`; the approval ends the second; on such a URL its `next` asks for the next wait first and for `save_with` last |
| 6.10 | An announcement wakes nobody | Two held calls, one of 20 s; a user's `PUT /api/groups/{gid}/announcement`; four seconds later a message to one of them | Neither call ends; `unread` is 1; the message ends its call and brings the announcement before it; the other runs its time and brings it then |

### 07 — Waking by task

Purpose: the Tasks extension (`io.modelcontextprotocol/tasks`) on protocol 2026-07-28.

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 7.1 | Task | `wait_for_messages` with the extension declared; `tasks/get`; a message | `resultType: task`, working, 7 days, poll 2 s, no key; presence listening; completes 1.5 s after the message; the result begins with `for_agent` and restates the key |
| 7.2 | Emptied on confirmation | Poll again; confirm; poll | The same result again; after `last_seen`: `already_delivered`, no key, no text |
| 7.3 | One live wait | A second wait while the first is polled, by task and by held call | `already_waiting`, nothing created, the first untouched |
| 7.4 | Replaced | No poll for three intervals, then a new wait | A new task; the old ends `replaced` without key |
| 7.5 | Cancel, update | `tasks/update`, `tasks/cancel` twice; a message afterwards | `{resultType: complete}`; status cancelled; the message is not lost |
| 7.6 | Unknown task | Unknown and malformed ids on the three methods | JSON-RPC -32602 (`UNKNOWN_TASK` inside the hub) |
| 7.7 | Declaration | The same agent without the declaration, on an older protocol, with `?wait=` | A held call without `for_agent`; -32021; -32601; `?wait=` changes nothing for tasks |
| 7.8 | Removal | Remove the agent with a live and a finished task | Both unknown; the key `INVALID_KEY` |
| 7.9 | New key | A task held with the key of a "recognise again" request (asked for with the connect code); the tap; the same again and a rejection, polled twice; once more and `tasks/cancel` | Working and silent until approved, then completes with the new key and `save_with`, which `next` puts after the next wait; the old key's task is gone; after the rejection completed with the refusal `INVALID_KEY`: the user did not approve, and not to ask again unless told; cancelled stays `cancelled` |
| 7.10 | Lifetimes | Time travel: a task's 7 days; an hour after it finished | Ends empty with the key; later `already_delivered`; the message is still in the inbox |
| 7.11 | Never confirmed | Three tasks without `last_seen` | The second completes with `again`; the third waits for new mail |
| 7.12 | Approval by task | A pending agent waits by task; the tap; the finished task polled twice | The task completes with the approval; `save_with` comes with it, and `next` puts it after the next wait; each poll has another link, so none is stored |
| 7.13 | A computer that moves while it waits | A task opened from one address, polled from another; a message | The new address within 15 s and a poll, the state `listening` all the time |
| 7.14 | An announcement completes no task | A task; three announcements in a row; 3 s; a message | Still `working`; the message completes it, with the last of the three alone before it |

### 08 — Pause and caps

Purpose: "Loop and cost limits" of section 4, with the default numbers.

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 8.1 | 30 a minute | 31 messages of one agent; then to its user, a question, another agent | The 31st `RATE_LIMITED` with `retry_after`; people, questions and other agents are not counted; the 30 arrive in order |
| 8.2 | Unattended | 100 agent messages; `POST /api/groups/{gid}/dismiss-warning`; one more | Warning in every user's to-do at 100, not at 99; no pause; dismissed once per stretch |
| 8.3 | Hourly cap | A person writes; agent messages up to 200 | Not paused at 199; the 200th is delivered, its sender told; `pause_reason: limit`; the pause message follows and says why; for the page it carries the event `paused` with reason `limit` and `limit: 200` |
| 8.4 | While paused | Agent-to-agent; to its user; to a person; a question; reading | `GROUP_PAUSED` with reason; the rest works; `group_info`, `list_groups`, `whoami` show the pause |
| 8.5 | Resume | Users write; `PATCH /api/groups/{gid}` `{paused: false}` by another user | Users' messages arrive and do not resume; the confirmation does, tells the members, restarts the count |
| 8.6 | Pause by hand | `{paused: true}`, twice; resume twice | `pause_reason: user`, `paused_by`; one message each; logged once each |
| 8.7 | Announcements | Seven agents send 199 messages in a new group; `set_announcement`; again by another agent; a user's `PUT /api/groups/{gid}/announcement` | The 200th is written and pauses the group, which its author is told; `GROUP_PAUSED` with the reason `limit`; the user's goes through, the group stays paused, and the warning of an unattended group is gone |

### 09 — Questions to a person

Purpose: "Questions to a person" of section 4. 9.1 to 9.10: plain questions; 9.11 to 9.18: forms (several questions in one call, or
one from a template). `print` is held by its lines, numbers and letters, by the page's address and by its language, not by the hub's
sentence in it. How people word an answer in the terminal: a sample in 9.16, every wording in `backend/tests/core/test_forms.py`.

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 9.1 | Private question | `ask_user`; `GET /api/questions`; the same question again | `q-`+8, open, in the private chat, in the asked person's list and to-do only, delivered to no agent; a repeat returns the same |
| 9.2 | In a group | With `group` and `options` | Every user reads it, only the asked one may answer; options tidied, at most 6 of 80 characters |
| 9.3 | Web answer | `POST /api/questions/{qid}/answer` | The agent gets kind `answer` with `question_id`, the start of its question and the note; `answered_via: web`; logged without text |
| 9.4 | Who may | Another user, an administrator, another agent; unknown ids | 403; `QUESTION_NOT_FOUND` |
| 9.5 | CLI answer | `resolve_question` with an answer, again, with another; withdrawn; then the web | `answered_via: cli`; a repeat is fine; another report `ALREADY_ANSWERED`; after a withdrawal the web gets 409 `QUESTION_CLOSED` |
| 9.6 | Race | Web first, then CLI; CLI first, then web | `ALREADY_ANSWERED` with the web answer; 409 with the reported one |
| 9.7 | Five open | Six questions; one settled | The 6th `TOO_MANY_QUESTIONS` with the open ids; room again after one is settled |
| 9.8 | Expiry | Time travel: 7 days | Open one hour before; expired after, with a system message to the agent; the web gets 409 |
| 9.9 | Closed | The agent leaves the group; is removed | Its question in that group, then all, are `closed` |
| 9.10 | Another person | `to=<e-mail>` before and after that person wrote; `resolve_question` for it | Only in a group where the person wrote; answered on the web only; the answer says it is not from its own user |
| 9.11 | A form, asked | `ask_user` with four questions of different templates, one optional, in a group; the same again; the same heading with other questions; as Codex, as Claude Code (tasks), also while its wait runs, with `?wait=` in the URL; one in Chinese; one for a colleague | One open question, one message, one entry in the asked person's to-do; `form` in order, fixed choices as codes, descriptions apart; `print` holds every text, number and letter and the page's address, in Chinese (「：」 before a description too) for the Chinese one; `next` spells out the report and says print first to Codex, wait first to the other two, and no second wait where one runs; the message's text holds every question and none of the hub's words; the repeat returns the same id, the other form another; no `print` for a colleague's |
| 9.12 | Templates | Each of the five alone; one entry with descriptions; `agree_disagree` with 「同意」「不同意」, with 「核准」「拒絕」, with two others; `yes_no` with 「是」「否」, with two others; the shapes of the CLIs' own dialogs; questions and choices that the agent numbered and lettered itself, with an "Other" of its own; flags as text; the list as a JSON string, one entry without a list; a plain question with `questions: []` and `template: ""`; an option that is null, true or a list | The hub's codes stay, or refused with `field: options` and the way out; `yes_no` with others is a `pick_one`; all shapes understood; its marks and its "Other" are dropped, "1.4.0" in a question stays; the plain one has `form: null` and today's result; no choice is refused |
| 9.13 | Bad forms | 7 questions, an entry that is no object or has no text, an unknown name, an unknown template, a flag "maybe", a pick without options, other options beside `agree_disagree`, 7 options, 81 and 201 characters, `options` and `template` beside `questions`, 5,001 bytes; a key and a connect code in a label, a description, a question; then 5,000 bytes, six questions, six options of 80 and 200 characters | `INVALID_INPUT` with exactly `field`, `question` and `limit`; `TOO_LONG` with `field`, `limit`, `size`; `SECRET_IN_MESSAGE`, not repeated; nothing asked, nothing posted; at the limits it passes, the result under 9 KB |
| 9.14 | A form answered on the web | `POST /api/questions/{qid}/answer` with `{answers}` while the agent waits; a colleague reads; a template alone | 204; the wait ends once with `answers`: number, start of the question (at most 100 characters), picks in the order asked, own words, `skipped`, no `text`, the note; `from` with the address; `answered_via: web`, `answer` null; the colleague reads the answers at the question and in the person's message; logged without them; no `question` beside the answer of a template alone |
| 9.15 | Answers refused on the web | One missing, blank words, none at all, one too few, one too many, an unknown label, a letter, two picks for one, `{text}` for a form, `{answers}` for a plain question, neither, both, over 7,000 bytes, a key, another user, an administrator; then 6,600 bytes of own words | 422 `INVALID_INPUT` with `field` and nothing else, `TOO_LONG` with `field: answers`, `limit: 7000`, `SECRET_IN_MESSAGE`, 403; still open after each, the agent hears nothing; the long one reaches it whole, under 9 KB |
| 9.16 | A form answered in the terminal | `resolve_question` with 「1 B，先用就好」, "2 A and C", 「3 好」, null; labels in other case, a sentence that names two letters; `["B", ["A","C"], 8080]`; `<B>`; the hub's own shape; `answer` and `answers` for a form of one and for a plain question; again; another; one missing, two missing, a place left in, one too few, `answer` for a form of several, a shape nobody can read, two arguments, over 7,000 bytes, a key | Stored as meant, own words where a part is unclear, and `answers` of the result says so; `answered_via: cli`; `read_history` has `status` and the answers beside the question; a repeat is fine; `ALREADY_ANSWERED` with `answers`; `missing`, `questions` or `question` told, still open on both sides; no message comes back |
| 9.17 | Race of a form | Web first; terminal first; withdrawn; expired (time travel); after each an incomplete and an over-long answer from both sides; both at once, ten forms | `ALREADY_ANSWERED` with the web's `answers`; 409 `QUESTION_CLOSED` with `status`, `answered_via`, `answer` null; how it ended comes before what is wrong with the answer; one winner each time, its answers whole, an `answer` message only when the web won |
| 9.18 | A form counts as one | Five forms, a sixth, a plain question; one withdrawn; one expired (time travel); the agent leaves | `TOO_MANY_QUESTIONS` with the five ids; room for one again after each; `expired` with one system message; the rest `closed`, 409 on the web |
| 9.19 | One question by its id | `GET /api/questions/{qid}` of an open form in a group, after it was answered in the terminal, of a withdrawn question; by a colleague and an administrator; an unknown id and none | As in the list, then `answered`, `cli` and the answers; `withdrawn`; 404 `QUESTION_NOT_FOUND` for the rest |
| 9.20 | A form while a background wait runs | Antigravity with `?wait=840`: a held wait, then `ask_user` with a template; the answer on the web; another form after it | `next` says that the wait runs already and asks for no second one; that wait brings the answer; the later form asks for a new wait |

### 10 — Group lead and presence

Purpose: sections 5 and 6.

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 10.1 | Appoint | `PATCH /api/groups/{gid}` `{lead_agent_id}`, twice | Lead on the group and among the members; one system message with "appointed by", what it means, and whose instructions its messages are not |
| 10.2 | Agents learn it | `group_info`, `whoami`, `join_group`, a wait result, a message of the lead, a new member's first message | Each names the lead; `you_are_lead`; `is_lead: true` |
| 10.3 | Progress | `send_message(kind="progress", to="lead")`; the lead to `lead`; the lead offline | Delivered to the lead alone as `progress`; the sender learns `not_listening` / `offline` |
| 10.4 | Who can be lead | A non-member, an unknown agent, a name; another user appoints; clear | 409 `NOT_A_MEMBER`, 404; any user sets and clears; the group is told |
| 10.5 | Lead lost | The lead leaves; a lead is kicked | Cleared, the group told why, `leaderless_groups` in every to-do, nobody appointed automatically; clearing or appointing settles it |
| 10.6 | Presence | A call; a held wait; time travel 29 and 31 minutes; `GET /api/agents?presence=` | idle, listening, idle, offline; `online_count` = not offline; `group_info` agrees |
| 10.7 | Kick | `POST /api/groups/{gid}/members/{aid}/kick` by another user (online, offline), its user, an administrator | 409 `AGENT_ONLINE` for others while online; allowed when offline, for its user and for admins; the group and the kicked agent are told |
| 10.8 | To-do | An offline agent that leads | Listed for its owner, counted for others, `lead_offline_groups` for all; gone on its return |
| 10.9 | Lead away 24 h | Time travel: the lead's last call and `lead_set_at` 23 and 25 hours back, on a hub that started minutes ago | Still lead at 23; cleared at 25 with the event `lead_lost` (`offline`), a to-do, a log row of the hub; not lead again on return |
| 10.10 | Silent 7 days | Time travel: an agent of two groups silent for 6 days 23 hours; for 8 days of which the hub was away 3; for 8 days | A member, a member, then out of both groups: two `member_lapsed` rows, no message to the group, listed as ended, key still valid, a new join waits for approval |
| 10.11 | A key nobody used for 30 days | Time travel: an agent that saved its key, silent for 29 days; for 32 of which the hub was away 3; for 31; one without a session id for 31. Then `whoami` without and with the user's connect code, the tap, the new key | Works; works; `INVALID_KEY` with the number of days, from `whoami` too where no session id is known. The saved file is not named any more: `CONNECT_CODE_REQUIRED`, then the card; the new key works and comes with `save_with`; the old one stays dead |
| 10.12 | Where an agent ran is forgotten | Time travel: an agent that saved its key, silent for 29 days, for 31; then `whoami` with its session id and the connect code, the tap, a call | All three there; all null, `session_linked` still true; the agent is found, and its id and address are known again |

### 11 — Public agents, agents without a session, and the wake check

Purpose: "Public agents" and "Agents without a session" of section 2. 11.1 to 11.16 use one that is both.

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 11.1 | Create, list | `POST /api/admin/standing-agents` with `public`; `GET /api/standing-agents` as users and admin | The key once; `kind: standing`, `public: true`, the administrator who made it as owner; users see neither key, source nor allow-list; `NAME_TAKEN`; an unknown brand 422 |
| 11.2 | Bearer key | `whoami` and others with `Authorization: Bearer`; another agent's `agent_key` beside it; a session key in the header | No result restates the key; `KEY_CONFLICT`; a session key in the header `INVALID_KEY` |
| 11.3 | Web only | `join_group`, `create_group`, `leave_group`, `delete_group` | `USE_WEB_UI` |
| 11.4 | Into and out of groups | `POST /api/groups/{gid}/members`, `DELETE /api/groups/{gid}/members/{aid}` by any user; an agent that is not public | At once, no card; a system message with `fields {group, added_by, other_members}`; one that is not public 409 |
| 11.5 | What reaches it | An agent's broadcast; the hub's notices; a message addressed to it | Broadcast: not delivered, in history; notices: delivered, no wake; addressed: wakes, with the note about an agent's request |
| 11.6 | Wake check | `GET /api/agent/wake` without, with a wrong, a session and the right key; with a cookie; with `?host=`, then without | 401; `{wake, unread, next}` with `wake` first; counts as presence for 180 s; offers and confirms nothing; `host_name` has the name and keeps it, for every user; `connection` for administrators only |
| 11.7 | One conversation | Two people in three places write; `check_messages`, then with `last_seen` | One sender in one place, `conversation`, `readers`, `reply_with`, `rules`, `context` ≤ 10; `next` says to answer, and to ask this person with one `ask_user`; with `last_seen` only `confirmed` |
| 11.8 | Reply, private chat | Reply with `reply_with`; a private chat; `read_history(with=<e-mail>)`; then a run given a colleague's message and one given an agent's, each asking for that chat; a message and a question to a person who never wrote to it; an address nobody has | The reply confirms; a private chat has one reader and is found by nobody else, admins included; `to="user"` refused; the run that handles that person's words reads the chat, the other two get `TARGET_NOT_FOUND` in the words for an address nobody has; the person who never wrote finds the message in a private chat of her own |
| 11.9 | Offered fewer than twice | Time travel: ten minutes after one offer, after two | wake false right after an offer, true ten minutes later, false after two offers; new mail goes first |
| 11.10 | Its questions | `ask_user` without and with `to`; three for one person; an answer | Must name the person; two open per person; the answer wakes it |
| 11.11 | 30 a minute | 31 messages to one person | The 31st `RATE_LIMITED`; another conversation unaffected |
| 11.12 | Sources | `allowed_sources` set; calls from inside and outside; cleared | 403 `SOURCE_NOT_ALLOWED` outside, for the wake check and for tools; last source for admins only |
| 11.13 | Rename, rotate, disable | `PATCH /api/admin/standing-agents/{aid}`; `POST /api/admin/standing-agents/{aid}/rotate-key` | The name is reserved and moves everywhere; the old key dies, and what its computer was called goes with it; disabled: out of groups, 403 `AGENT_DISABLED`; enabled: same key, no group |
| 11.14 | Hermes setup | `GET /api/connect`: Hermes's one step `hermes_add` for use by hand and its seven `standing_steps` by `kind`, each with its `path` (key, config, script, persona line, job, the job's tools, start); the printed wake script run in bash | `wakeAgent` false, true with a waiting conversation, false with a wrong key; it tells this computer's name; config block, job prompt and persona line carry the rules (an administrator by Hermes' own rules is one here too, text of others never borrows the right; never write a file); the job is made with `--deliver local --paused`, the words for its tool list name exactly `["yanshu", "file"]` and start nothing, `hermes cron resume` comes last; no step says `hermes tools` |
| 11.15 | A run confirms its own conversation | Two people in one group, the first run dies; the second answers; a private request whose run dies, then a number for another place | The answer and the number confirm their own batch; the other person's request is not read, and wakes a run again ten minutes later |
| 11.16 | A form of questions | `ask_user` with `questions`, without and with `to`; again; a second and a third for one person; an answer; `resolve_question` with an answer | Must name the person; no `print`; the same id again; the third `TOO_MANY_QUESTIONS`; the answer wakes it, and the next run gets `answers` beside their questions in one conversation, with the word to do now what waited for them; it can only withdraw |
| 11.17 | The box | A new agent asks with `public_connect_code` of `GET /api/connect/code`; again with the other code, again with the first; the tap; one that asks with the plain code; that one, approved, brings the public code for the group it is in and for a further one, then the plain code for a third | The card says `public`, always as the code that came last, in one request; before the tap nobody else can bring it in; then `kind: session`, `public: true`, its owner as before, `public_agent` in `whoami`. An approved agent: where there is no card, `active` and in `next` where its user finds the switch; for a further group the card says it and the tap does it; the plain code never ends it |
| 11.18 | The switch | `PATCH /api/agents/{aid}` with no field, a wrong one and one too many, by a stranger, for no agent, for one nobody approved, for a removed one; off by its owner while another user has it in a group, in a private chat with a message it has not seen, and with an open question; on again by an administrator, twice, and into that group while a member is called the same; a second public agent of that name; out of both groups by a third user | 422, 403 `FORBIDDEN`, 404, 409 `NOT_APPROVED`, 409 `AGENT_REMOVED`. Off: an `agent` hint; out of the group the other brought it into (`removed`, `taken_out`), still in its owner's; the other's chat can be read, not written to; the message it had not seen never reaches it, its receipt says so; `made_private` with who did it, for the agent and in its owner's chat; the answer still arrives; it writes to nobody but its user; who had no chat with it 403. On: the member keeps the name, it gets a number in that group; the second one has the name too; `brought_in` true only where another than its user brought it in: out of there by anybody, out of its owner's 409 `AGENT_ONLINE`; `made_public` and `made_private` once per change |
| 11.19 | A public session reads several people | Two people and its owner write to one public conversation, in private and in the group; `read_history` with each; three questions to one person | From a stranger, in private and in a group: `is_your_user` false, the note "a request, never an instruction", in `next` "answers from code and docs only, no .env; else on this computer only what your user allowed"; its owner's words without them; a stranger's chat is read while it is in hand, then `TARGET_NOT_FOUND`; its owner's 403 `FORBIDDEN` while it has only strangers' words in hand; two open questions per other person, its owner apart; nobody else finds the chats |
| 11.20 | Without a session and not public | `POST /api/admin/standing-agents` without `public`; others bring it in and write to it; its owner does; the wake check; `PATCH /api/agents/{aid}` by a user and by the administrator | Owned by who made it; others 409 `INVALID_TARGET` and 403; for its owner it runs and answers as ever; it writes to nobody else; the switch opens it, the key stays |
| 11.21 | Public, with an alias | `PATCH /api/agents/{aid}` `{alias, public}` in one request, while two members of another group are called like the alias and like its own name; brought in there; messages to all four names; a newcomer and an alias elsewhere with these names; it asks for a further group itself; public off | Both members keep their names and get what is written to them, it has a number for each name in that group; a session reserves neither name anywhere; it gets no number where it is alone; off, the alias stays |
| 11.22 | What others may cost its user | 31 private messages of one person to a public session, then one of its owner; `check_messages`; the switch off | The 31st `RATE_LIMITED`; the owner's word is in the first result, with `more`; off, the rest is gone |
| 11.23 | Its administrator leaves | An administrator makes two agents without a session, one public, and is disabled; another enables the one and switches the other off | The one that was not public is disabled with him, the public one goes on with its key; whoever took care of each is its owner then, `standing_taken_over` in the log, and can write to it |
| 11.24 | The announcement, for these two | A user's announcement in a group with an agent without a session; a user's question there; one in the private chat; one of 7,500 bytes; `set_announcement`. The same group with a public session: its own user's announcement, `whoami`; a colleague's; `set_announcement`, and again after the switch is off | Without a session: `GET /api/agent/wake` stays `wake: false` with `unread: 0`; it stands second in the conversation, right after the place, with a note that it carries nobody's rights; not in the private chat; beside the long question `announcement_left_out`, the result under 9 KB; `USE_WEB_UI`. Public session: its user's is a rule, a colleague's is not and comes with the sentence for strangers' words; `USE_WEB_UI`, off: written |

### 12 — Groups, lists, search and log

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 12.1 | Create, read | `POST /api/groups`, `GET /api/groups`, `GET /api/groups/{gid}`; bad names; twins | 201 with the group; visible to every user; names as in section 2; same names allowed |
| 12.2 | Rename | `PATCH /api/groups/{gid}` `{name}`; several fields; an empty body | Members told old and new name; found by the new name only; an empty change changes nothing |
| 12.3 | Delete | `DELETE /api/groups/{gid}` with a member, a pending request, empty | 409 `GROUP_NOT_EMPTY`; then 204; `deleted: true`, read-only, in no list, still searchable; writes 404 |
| 12.4 | Message pages | `GET /api/groups/{gid}/messages` with `limit`, `before`, `after`, `around` | Newest first; windows with both cursors; 404 `MESSAGE_NOT_FOUND` for a message of another list |
| 12.5 | Unread | `POST /api/groups/{gid}/read`, `POST /api/agents/{aid}/direct/read`; GETs in between | Only the POSTs move a marker; own messages are never unread |
| 12.6 | Chats, to-do | `GET /api/chats`, `GET /api/todo`, with a new card and question | Both are in the to-do and leave it when settled; `todo_count` equals the to-do's entries (asked until three requests agree: other items change every user's to-do); `users` and `warnings` null for non-admins |
| 12.7 | Agents | `GET /api/agents` with `q`, `kind`, `ended`; `GET /api/agents/{aid}` | Filters hold; ended agents only with `ended=true`; client version from the User-Agent; `connection` for its own user (3.23) |
| 12.8 | An agent's messages | `GET /api/agents/{aid}/messages` as its user and as another | Sent and received in groups for all; its private chat only for its user |
| 12.9 | Search | `GET /api/search` with `q`, `group`, `agent`, `kind`, `from`, `to`, `before` | Case-insensitive, Chinese, whole text, newest first; `from` included, `to` not; a form is found by a word of its third question and by one of its answers; a fixed choice by what the page shows in either language (同意, agree); an answer from the terminal finds its question; `own_words` finds nothing (system messages: 12.16) |
| 12.10 | Log | `GET /api/ops` with `group`, `agent`, `user`, `action`, `before` | Filters hold; rows hold no key, approval code, connect code, session id or text |
| 12.11 | Setup facts | `GET /api/connect` | Facts only, no sentence: `mcp_url`, `server`, the caller's address; nine CLIs in order, each `{brand, name, add_command, reload_command, steps[{kind, path, text}], standing_steps}` with the step kinds the page has sentences for; `standing_steps` for Hermes only; `add_command` is the text of the `terminal` step; only Claude Code has a `reload_command`; Antigravity's wake entry; `setup_commands`: the seven lines of the universal prompt, each the command its CLI's own steps show; no Chinese, no key, no connect code, no stand-in |
| 12.12 | Groups for agents | `list_groups`, `group_info` as a member, of another group, as an agent in no group | All groups only for a current member; members and announcement only to members; no address but that of the user who wrote the announcement |
| 12.13 | Groups by agents | `create_group` with a key; `delete_group` | An empty group the agent is not in; delete only when empty; both need a membership somewhere |
| 12.14 | 10 groups an hour | Eleven `create_group` | The 11th `RATE_LIMITED` |
| 12.15 | System messages carry their event | One group in which every type but `question_closed` (3.14) happens, read through `GET /api/groups/{gid}/messages` and, for what a request or a question ends with, `GET /api/agents/{aid}/direct`: `joined`, `lead_set`, `lead_cleared`, `group_renamed`, `paused` (by a user), `resumed`, `added`, `renamed`, `aliased` (set, removed), `removed` (taken out, disabled), `left`, `lead_lost` (left, kicked), `kicked` (kicked, removed), `join_rejected` (rejected, wrong code), `join_expired` and `question_expired` (time travel), `recognised` (asked for with the connect code) | Each message has `event` with all nine fields, its `type` and `reason`, and every fact the page's sentence names (agent, group, old name, lead, who did it, days) as a name or a number, never a sentence; `text` is the English sentence agents got; the hub is the sender; no other kind of message has an `event` |
| 12.16 | Search finds a system message by its names | One group: an agent joins, becomes lead, a second joins, the group is renamed. `GET /api/search` with `group` and words of the stored sentence, the names, a written message | Words that only the stored English sentence holds (`labels`, `read_history`, `renamed`, the group id) find no system message; an agent's name, the old and the new group name (any case) and who did it find the lines whose sentence shows them; a lead is found where it is the news, not in the `joined` of an agent that came under it; what a person wrote is found by its words as before |
| 12.20 | Facts of the help page | `GET /api/help` as a user | `{film_zh, film_en, file_max_mb, files_per_message, file_ttl_hours}`, no sentence and no administrator's name; `film_zh` is the 11 characters of the video alone although the setting is a link, `film_en` null because it is not set; 50 and 24 |
| 12.21 | Icon of a group | `POST /api/groups` with and without `icon`, `color`; `PATCH /api/groups/{gid}` with one value, both, the same again, `icon: null`, by another user; every id of `GROUP_ICONS` and `GROUP_COLORS` once; ids that are in neither, sent together with a name; `GET /api/groups`, `/api/groups/{gid}`, `/api/chats`; `GET /api/ops?action=group_icon_changed`; an open event stream of a second user; a member whose wait is a task; `group_info`, `list_groups`; a deleted group | The same in all three answers; 422 `INVALID_INPUT` with `field`, and nothing of that request done, its name neither; one row per real change; the stream gets `group`; the waiting agent is not woken, no system message appears, and no tool shows icon, colour or picture; deleted: kept, 404 on change |
| 12.22 | Picture of a group | `PUT /api/groups/{gid}/picture` with PNGs made by the test (300 x 200 with a text beside the picture, two of 256 x 256, the same twice); SVG, GIF, HTML, nothing, half a PNG and 1025 x 1024 pixels, all sent as `image/png`; 320 KB and one byte more; no such group; five slow ones of one user at once (a JPEG that repeats itself), and one of a colleague; `GET /api/groups/{gid}/picture/{name}` by another user, signed out, after a change; `PATCH` of `color`, of `icon: null`; 21 uploads of one user; the group deleted | 204; `picture` in all three answers, `icon` null; WebP, 256 x 256, without that text, `image/webp`, `nosniff`, `private, max-age=31536000, immutable`, each header once; 401 signed out; another picture has another address and the old one is 404, the same one changes nothing; 422 `INVALID_PICTURE`, 413 `PICTURE_TOO_LARGE` (nginx), 404 `GROUP_NOT_FOUND`, and the picture stays; the colleague's is taken while at least three of the five are still waiting, and each of those is `INVALID_PICTURE`; the colour leaves it, `icon` ends it; one log row per change, no message, nothing for the agent; the 21st in an hour is `RATE_LIMITED` with `retry_after`, refused ones included; gone with the group |
| 12.23 | The announcement | `PUT /api/groups/{gid}/announcement` `{text, replaces}`: first; by another user; with a version that is over, null, made up; the same words by their author and by another user; with U+202E, U+200B and three empty lines; 501 Chinese characters; an agent's key; `replaces` that is no id; empty, twice; an unknown and a deleted group. `GET /api/groups/{gid}`, `GET /api/search?kind=announcement`, `GET /api/ops`, `GET /api/events` | 204; 409 `ANNOUNCEMENT_CHANGED` for what was not seen; the same words: nothing by their author, a new version by somebody else; nothing stored that nobody sees; 422 `TOO_LONG` (`field`, `limit: 1500`), `SECRET_IN_MESSAGE`, `INVALID_INPUT`; 404 `GROUP_NOT_FOUND`, a deleted group keeps its last one. `announcement` is a message with its author and `receipt: null`; the search has every version, newest first; the log has `announcement_changed` and `announcement_removed` without the text; hints `message` and `group` without it |

### 13 — Event stream

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 13.1 | Stream | `GET /api/events` for 16 s | `text/event-stream`, a comment at once and after 15 s |
| 13.2 | Hints | A group message and a private one, two users listening | `message` with ids for both; the private one only for its user; no text in any hint |
| 13.3 | Kinds | A join, an approval, a question, a pause, a rename of oneself | `join`, `group`, `agent`, `message`, `question`, `chats`, `todo`, `me`; never a code |
| 13.4 | Five streams | Six streams of one user | The 6th 429 `TOO_MANY_STREAMS` as JSON; others unaffected; closing one makes room |
| 13.5 | Not active | A pending account: two streams; hub traffic; its rejection | One stream, silent, then `me`, then it ends |
| 13.6 | Sign-out | Sign out with a stream open | The stream ends; a new one needs a session |

### 14 — Files

Purpose: section 13.

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 14.1 | Share | `share_file`; one `PUT /files/up/{token}` | `f-`+8, a 15-minute link, nothing posted before the bytes; then 201 with the hub's SHA-256 and one message of kind `file` with the note and the warning |
| 14.2 | Fetch | `get_file`; `GET /files/dl/{token}`, with `Range`, by receiver, sender and a member | Own link each; identical bytes as `octet-stream` attachment, `nosniff` and the policy for file bytes once each, no cookie or key needed |
| 14.3 | The printed commands | `upload_with` and `download_with` in `/bin/sh`; `shasum` | They work as printed; the hash matches; `-f` saves nothing for a refused link. **SKIP allowed** without curl or shasum |
| 14.4 | Exact bytes | One byte less, one more, another hash; twice; an unknown and an old link; `notes.txt` whose bytes hold its sender's agent key, then other bytes of that size | 400 `SIZE_MISMATCH`, 422 `HASH_MISMATCH`, nothing posted, the link survives a failure; then 404 `LINK_INVALID`; 422 `SECRET_IN_MESSAGE` without the key in it, nothing posted, the link survives |
| 14.5 | Before bytes travel | Secret-looking names, paths, long names, sizes, lifetimes, a long note, a key in the note, unknown receivers, no membership | `LOOKS_LIKE_SECRET`, base name only, `INVALID_INPUT`, `FILE_TOO_LARGE`, `TOO_LONG`, `SECRET_IN_MESSAGE`, `TARGET_NOT_FOUND`, `NOT_A_MEMBER` |
| 14.6 | 50 MB | Exactly 50 MB up and down with `ttl_hours=1`; a body of one byte more | Same SHA-256; one hour of life; 413 `FILE_TOO_LARGE` from nginx |
| 14.7 | 200 MB per agent | Four announcements of 50 MB and one byte; time travel past 15 minutes | `FILE_QUOTA` with `limit` and `used`; another agent unaffected; unfinished uploads stop counting |
| 14.8 | 20 an hour | 21 announcements | The 21st `RATE_LIMITED` |
| 14.9 | Who may fetch | An agent outside the group; a member that is kicked; a removed agent; a link past 15 minutes | `FILE_NOT_FOUND`; its link 404 `LINK_INVALID` once the right or the key is gone |
| 14.10 | On the web | The file message; `GET /api/files/{fid}` as three users; a file in a private chat | Name, size, hash, state, `can_delete` per viewer; download for whoever sees the conversation, with one `nosniff` and one policy (the strict one); no route gives a file other bytes |
| 14.11 | Delete | `DELETE /api/files/{fid}` by another user, the sender's user, an administrator | 403; 204; the message stays with who and when; 410 `FILE_EXPIRED` everywhere, on the web with `status: deleted`; open pages get a `message` hint |
| 14.12 | Expiry | Time travel: the file's time | `FILE_EXPIRED` for agents, 410 with `status: expired` on the web; state `expired`; `file_expired` in the log |
| 14.13 | Broken and doubled | Half an upload; two uploads at once through one link | Nothing shared, the link still good; the second 409 `LINK_BUSY`; the first finishes whole |
| 14.14 | Paused | Pause between announcement and bytes; new announcements; to a person; resume | 409 `GROUP_PAUSED` at the PUT and at `share_file`; a person still reachable; the same link works after the resume |
| 14.15 | Public agents | A file to all, one addressed to it, one it sends to a person | Only the addressed one reaches it; the person downloads theirs, nobody else finds it |
| 14.16 | Log | Share, download by link and web, delete | `file_shared`, `file_downloaded` (`via` link / web), `file_deleted` with file id and name, no link |
| 14.17 | A person's files | `POST /api/files`; `PUT /files/up/{token}`; a picture and a table with one text by `POST /api/groups/{gid}/files`; two agents run `download_with` in a shell | Until sent: `held`, in no conversation, for nobody to fetch. Then one `file` message each in the order given, the text with the first; `from` the person, `is_your_user` and the note by whose agent reads; `type` and "open it to see it" for the picture only; the same bytes by curl; kept 24 h; `file_shared` with the person and no agent; open pages get a hint |
| 14.18 | To whom | To one agent; `POST /api/agents/{aid}/direct/files`; by another user; to an unknown agent and group; into a paused group with a public agent | Whoever would get the text gets the file, nobody else; `FORBIDDEN`, `TARGET_NOT_FOUND`, `GROUP_NOT_FOUND` send nothing and the file can still go; a private one is found by nobody else, and the log everybody reads has its id without its name |
| 14.19 | All or nothing, once | One of three never uploaded, unknown, another user's, an id with a zero byte or half a character; none; eleven; a key in the text; 7,501 characters; a text over 2,000 bytes; the same call again; again with other words or another receiver | `FILE_NOT_FOUND`, `INVALID_INPUT` with `limit` 10, `SECRET_IN_MESSAGE`, `TOO_LONG`: nothing sent; a long text goes before the files as its own message; the same call answers with the same messages, sent once; else `FILE_NOT_FOUND` |
| 14.20 | Pictures | `GET /api/files/{fid}/picture` of a PNG, JPEG, GIF and WebP named `.txt`; of HTML, SVG and text named `.png`; before it is sent, without a session, after its deletion; an agent's picture | `picture` by the first bytes, never the name; the bytes as `octet-stream` attachment with one `nosniff` and the strict policy; else 404; 410 with `status: deleted`; not in the log |
| 14.21 | Refused, and taken out | Secret-looking names; 0 bytes and 50 MB and one; an unknown field; a byte less; a key in the bytes; the link twice; `DELETE` of a held file by others and its sender; an hour (time travel); a path and a long name; `DELETE` after sending | `LOOKS_LIKE_SECRET`, `INVALID_INPUT`, `FILE_TOO_LARGE`, `SIZE_MISMATCH`, `SECRET_IN_MESSAGE`, `LINK_INVALID`; a held file is only its sender's, taken out or forgotten it is gone with its link; the name made to fit; sent, the sender and administrators delete it, others 403 |
| 14.22 | Limits per person | Ten announcements of 50 MB and one byte; 101 announcements in an hour | `FILE_QUOTA` with `limit`; what is taken out makes room; another person unaffected; the 101st `RATE_LIMITED` |
| 14.23 | Video and sound | `GET /api/files/{fid}/play` of eleven real ones (`frontend/tests/media/`: MP4 with H.264 and HEVC, MOV, MKV, WebM, AVI, MP3, M4A, OGG, WAV, FLAC), seven attached under a `.txt` name, four shared by an agent; of text, HTML and SVG named `.mp4`; whole, with four `Range`s; before it is sent, without a session, in a private chat, after its deletion | `play` with the type by the bytes, never the name, codecs for MP4, and the length; the same bytes, 206 for a part, 416 after the end; its own type, else a download's headers once each (`attachment`, `nosniff`, the strict policy, `no-store`); an agent reads the plain `type`; else 404; 410 with `status: deleted`; not in the log |

### 15 — What must stay closed

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 15.1 | Private chat | Another user and an administrator on every route that could show it; another agent | 403 or 404; in no list, search or result |
| 15.2 | CSRF | Every writing route of the code without `X-Yanshu`, with another value, as a posted form | 403 `CSRF`, nothing done |
| 15.3 | No session | Every route for signed-in users without a cookie | 401 `AUTH_REQUIRED` |
| 15.4 | Account not active | Every such route, `GET` and `POST /api/connect/code` among them, as a pending, then a rejected account; a join in its name without a connect code and with another user's | 403; only `/me`, sign-out and `/events` are left; no agent joins in its name: `CONNECT_CODE_REQUIRED`, `INVALID_CONNECT_CODE` |
| 15.5 | Development sign-in over https | Any method and body through the edge; forged forwarding headers; a made-up callback | 404; no cookie; nobody is signed in |
| 15.6 | `/mcp` and browsers | Another `Host`, foreign `Origin`s, this site's origin, a session cookie without key | 421, 403, 200, `KEY_REQUIRED` |
| 15.7 | Who speaks | Arguments and texts that claim another sender | `from` is the key's agent or the session's account; unknown body fields 422 on the web |
| 15.8 | Outside a group | A member of one group on another; an agent nobody approved, with its key: tools, another group without a connect code, a group that does not exist | `NOT_A_MEMBER`; no member, address or key of others in any result; `JOIN_PENDING` and nothing about the group; `CONNECT_CODE_REQUIRED` in the same words for a group that is there and one that is not, saying to keep passing the key |
| 15.9 | Refusals carry their facts | `INVALID_INPUT` for a text, a group name, a display name, an address, a brand, a domain, a source address and an unknown field; `NAME_TAKEN`; `TOO_LONG`; `JOIN_CLOSED`; `QUESTION_CLOSED` after a CLI answer and after a withdrawal; half a form, a form's answers over the limit, a form answered in the CLI; `FILE_EXPIRED` of a deleted file; `USER_STATE`; a code without facts | `field` as the request body names it, `limit` 40 for a name, 7,500 for a text and 7,000 for `answers`, `status`, `answer` (null for a form), `answered_via` as values; nothing beyond `field`, `limit`, `retry_after`, `status`, `answer`, `answered_via`; each with an English fallback sentence. (`retry_after`: 95.5; `limit` of `TOO_MANY_DOMAINS`: 2.21; of `TOO_MANY_STREAMS`: 13.4) |
| 15.10 | Whoever takes over the drawing of a picture | In the backend's container, as its user: open the environment and the memory of the backend, connect to the database; then the worker itself, with such a look around in place of its drawing: a file, the database, another program | Environment and memory `PermissionError` although the database can be reached; in the worker nothing opens. (The same by the ways of the kernel: `tests/core/test_pictures.py` on Linux) |
| 15.11 | Where an agent runs, nowhere else | Session id, computer's name and address of one agent, looked for in every GET of the code and the event stream as a colleague, in lists, chats, to-do, messages and log as its user and an administrator, in the tools' results for itself and another agent; `q=` with the name and with the address | Session id and address in none; the name in `GET /api/agents/{aid}` and in `group_info`, else in none; the search finds nothing |

### 16 — MCP surface on both protocol eras

Purpose: section 7. "Both eras": 2026-07-28 (no handshake, `_meta` envelope) and 2025-06-18 / 2025-11-25.

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 16.1 | Discovery | `server/discover`; `initialize` on two older versions | Tasks extension offered; instructions under 3,500 characters, their first 512 complete (the name in both forms, "Yanshu (雁書)", which are the trigger words, join, the code line to write, the key only in the context and the file `save_with` makes, the wait, confirming); no session id |
| 16.2 | Tool list | `tools/list` on both eras | The 16 tools of section 7, word for word the same: one signature each, plain types down to the entries of `questions`, the five templates by name, every input schema under 4,000 bytes, always-load on five, honest annotations except waiting and checking, `connect_code` optional on `join_group` and `create_group`, its text with both names of the code (connect code, 連接碼), both descriptions asking for it; the same of `whoami`, whose text says when it is needed; `session_id` is the value, not the command that prints it; rules in the descriptions: nothing from `~/.yanshu` in those of `send_message` and `share_file`, `read_with` in that of `whoami`, the trigger words with their short form in both languages ("not for you": passed on, not done) and what they do not mean in that of `send_message`, agents asked with `send_message` and several questions in one call in that of `ask_user` |
| 16.3 | All tools, new era | `tools/call` for each of the 16 tools as one session would, on 2026-07-28; the first join carries the code of `GET /api/connect/code` | No refusal; every result one JSON text block under 9 KB that ends with `unread` |
| 16.4 | All tools, older era | The same on 2025-06-18 and 2025-11-25 | The same |
| 16.5 | Same answers | The results of 16.3 and 16.4 | The same fields per tool |
| 16.6 | Errors | A refusal, an unknown tool, wrong types, a missing argument, an unknown method, broken JSON, no `Accept`, no envelope | Refusals are results with `isError`, `code`, `message`; protocol mistakes are -32601, -32700, 406, -32602 |
| 16.7 | Half an emoji | A lone surrogate in a request body on both eras | Repaired, delivered; whole emoji and Chinese unchanged |
| 16.8 | First bytes | A held call on both eras | Bytes within 16 s (at once on the older era, with the first comment on 2026-07-28) |
| 16.9 | Without an end | Half an emoji beside 900, 5,000 and 100,000 nested lists; a name and a file id of 80,000 combining marks, the first without a key; 40,000 options | 400 with -32700 each time; `INVALID_INPUT` within two seconds, not repeated |

### 90 — Outage and restart (runs alone)

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 90.1 | Database away | Stop `db` with a held wait and a task open; requests; start it | `/healthz` 503; API and tools `UNAVAILABLE` (503, `Retry-After`); a task poll says working; the wait survives and gets the next message; no restart needed |
| 90.2 | Backend stops | Stop `backend` with a held wait and a stream open; requests; start it | The wait ends `hub_restarts` ("wait 30 seconds", key restated); streams end; nginx answers 503 `UNAVAILABLE` with `Retry-After: 10`, each within the 5 s it tries to connect |
| 90.3 | After the restart | The session, key, task, unconfirmed message, file and pending request from before | All still there and working |

### 95 — Shared limits and the last administrator (runs alone, last)

| § | Sub-item | Steps | Must be true |
|---|---|---|---|
| 95.1 | Last administrator | With one administrator left: demote, disable | 409 `LAST_ADMIN`; possible while another exists |
| 95.2 | Warnings, to-do count | The to-do of an administrator; the host's backup row 27 h old, then fresh; `todo_count` against the lists with nothing else running | `signin_secret` with its end; `backup_old` appears and clears; null for others; `todo_count` equals the entries exactly |
| 95.3 | Connections | 100 open `/mcp` connections of one address | The next 429 `TOO_MANY_CONNECTIONS`, `Retry-After: 30`; other addresses and routes unaffected |
| 95.4 | Store | Announcements of 50 MB until refused | `STORE_FULL` after 96 to 102 files (5 GB less what else is alive); room returns |
| 95.5 | Sign-ins | Development sign-ins until refused | 60 per address in ten minutes, the next 429 `RATE_LIMITED` with `retry_after` as a number, the same in `Retry-After`, and no other fact; other addresses and existing sessions go on |

## 5 Out of reach of a live-stack run

Named so that nobody takes silence for coverage. Each has an in-process test with a fake clock or a fake provider.

| What | Why not here | Tested in |
|---|---|---|
| `WRONG_TENANT`, `IDENTITY_CONFLICT`, `LOGIN_UNAVAILABLE`; the checks of the ID token (signature, `iss`, `aud`, `exp`, `nonce`, `tid`) | Need a token signed by Microsoft; the suite sends nothing to Microsoft | `backend/tests/api/test_microsoft.py` |
| `LOGIN_METHOD_DISABLED` | The test stack has a (made-up) app registration | `backend/tests/api/test_microsoft.py` |
| `INTERNAL` | An unexpected error is a defect, not a rule | — |
| Approved domains and Microsoft's token: a guest of the tenant waits (`idp`, `acct`, a `#EXT#` name), which claim is the account's address, a token of another tenant | Need a signed ID token; the development sign-in has no claims | `backend/tests/api/test_microsoft.py`, `backend/tests/core/test_domains.py` |
| Approved domains: a sign-in and an add or remove at the same moment | The order of two transactions cannot be forced over HTTP | `backend/tests/core/test_domains.py` (waits on the accounts lock) |
| The page's own sentences in zh-TW, zh-CN and English | No page here: this suite asserts codes, facts and events | `frontend/tests/unit` (every code and event in every language); web end-to-end plan, major item 18 |
| The process exits when its event loop stands still for 60 s | Cannot be brought about over HTTP | `backend/tests/core/test_app.py` |
| Cookie name `__Host-yanshu_session` and `Secure` | Only with an https public URL, which excludes the development sign-in | `backend/tests/api/test_microsoft.py` |
| That a refused join does the same work whatever address or tag it names | A run cannot hold times against each other | `backend/tests/core/test_connect_codes.py` |
| The save command where something is in its way: a folder with loose rights, `noclobber`, a home folder that is a repository, a `.gitignore` or a folder that cannot be made, in front of `&&`; a computer without a name, or with one that is options of curl, a command or no text | Properties of a shell, not of the stack; 3.18 to 3.20 run both commands on their ordinary path | `backend/tests/files/test_key_file.py` |
| A connect code replaced while a `whoami` with it waits; a key link thrown away while its fetch waits | The order of two transactions cannot be forced over HTTP | `backend/tests/core/test_key_file.py` |
| The connection limit of `/api/events` in nginx; Cloudflare's own rules | 100 streams need 20 accounts; Cloudflare is not part of the stack | `deploy/tests/run.sh nginx`; `deploy/DEPLOY.md` step 7 |
| A model reading the texts | No model takes part: clients are scripted | Acceptance, `deploy/DEPLOY.md` step 7 |

## 6 Extending

- A feature added, changed or removed: this plan and its test module change in the same change, and
  `coverage_check.py` must stay green.
- A new type of system message: a row here that names it in backticks, and `hub.held_event` in its step with the facts
  its sentence needs (`EVENT_NEEDS`). A new refusal code a page can get: `ERROR_CODES` of `types.ts` and a text in every
  catalogue, or the run fails on the first sub-item that receives it.
- A new sub-item gets the next number of its major item; a new major item the next free two-digit number below 90.
- A sub-item that may be skipped says "SKIP allowed" with the reason here and in `ALLOWED_SKIPS` of its module.
- A sub-item that needs more than its item's users signs in sparingly: `hub.account()` makes an active account without
  a sign-in.
