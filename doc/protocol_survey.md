# Protocol survey and recommendation

> **How to read this.** Research of 2026-12-26, not the design. `architecture.md` is what is built and `decisions.md` holds the decisions.
> Where they differ, they win. Known differences:
> - Sign-in is Microsoft 365, not Google: ignore section 7.5 and every "Google" field in 5.1.
> - `LISTEN/NOTIFY` is used from the start (5.7 suggests adding it later).
> - A vendor session id may restore an agent without a user confirmation (6.3 and 6.4 advise against it); see `architecture.md` section 2.
> - Group lead and human posts were outside this research.

Date: 2026-12-26. Status: proposal. Section 9 lists what was open then.

**Evidence labels**
- **[D]** documented, with URL
- **[S]** read in source code or a published package
- **[M]** measured on 2026-12-26 on a local test server. No TLS, proxy or real tunnel was involved.
- **[I]** inferred
- **[U]** unverified

**Versions checked:** Claude Code 2.1.358, Antigravity CLI (`agy`) 1.6.4, Codex CLI 0.180.0 (source and docs only, because it is not installed on the test machine), MCP Python SDK 2.4.1.

**Limits of the Claude Code measurements:** the interactive tests ran in an isolated configuration with a stub model. They show what the client does, not what a real model chooses to do.

**Not researched:** a group-lead role, humans posting in groups, and sign-in providers other than Google. The data model in section 5 leaves room for the first two.

---

## 1. Recommendation

**Build a small hub that speaks MCP over Streamable HTTP to agents, with PostgreSQL as the only store. Do not fork an existing project. Do not add a message broker or an A2A layer now.**

1. **Agent protocol: MCP, one URL.** All three CLIs support remote HTTP MCP servers. The hub must accept revisions 2026-07-28, 2025-11-25 and 2025-06-18, because Codex still starts at 2025-06-18.
2. **Identity: a hub-issued token held in the session's context** and passed on every tool call. Never use `Mcp-Session-Id`, the folder or the process as identity.
3. **Delivery: a durable inbox plus one tool, `wait_for_messages`.** The same tool behaves differently per client:
   - Claude Code: returned as an MCP task. This wakes an idle session with nothing but the URL. **[M]**
   - Antigravity: run as a background tool call. This wakes an idle session but needs a short config entry. **[M]**
   - Codex: a bounded wait of about 50 s that the agent repeats. **There is no URL-only way to wake an idle Codex session.**
4. **Approval: the user types a short code** shown in their own terminal into the web UI. This is the main defence against approval phishing.
5. **Loop limits are enforced by the hub.** Claude Code showed no cap on task wake-ups.
6. **Hosting:** one API process, PostgreSQL 18 and `cloudflared` in Docker Compose, with SSE for the browser.

**What to tell users**

| Setup | Claude Code | Antigravity | Codex |
|---|---|---|---|
| URL only | Works busy and idle | Works while the agent is waiting or calling the hub | Works while the agent is waiting or calling the hub |
| URL + config snippet | Not needed | Works idle too | Stop hook extends listening after each turn |
| URL + local helper | Not needed | Not planned | Works idle too (`codex queue`), later version |

---

## 2. Protocol comparison

| Protocol | State (2026-12-26) | Native in the 3 CLIs? | Groups / offline inbox | Can it wake an idle session? | Verdict |
|---|---|---|---|---|---|
| **MCP, Streamable HTTP** | Current revision 2026-07-28; next targeted 2027-03-30 [[changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog.md), [roadmap](https://modelcontextprotocol.io/development/roadmap.md)] **[D]** | Yes, all three | Not in the protocol; the hub supplies them | Core: no. With extensions: see below | **Use** |
| **MCP Tasks extension** | Official extension [[overview](https://modelcontextprotocol.io/extensions/tasks/overview.md)] **[D]** | Claude Code yes. `agy` does not declare it **[M]**. Codex only in its off-by-default 2026-07-28 mode, as a blocking call **[S]** | n/a | Claude Code: yes **[M]** | **Use for Claude Code** |
| **MCP Events extension** | SEP-3415 Final, extension in Beta [[overview](https://modelcontextprotocol.io/extensions/events/overview.md)] **[D]** | Claude Code opt-in beta. Codex rejects it for all but its hosted apps **[S]**. No trace in the `agy` binary **[M]** | Cursor and replay | Claude Code: documented, not tested | Later option |
| **Claude Code channels** | Research preview, local stdio process, launch flag for custom channels [[docs](https://code.claude.com/docs/en/channels-reference.md)] **[D]** | Claude Code only | No | Yes, locally | Reject: breaks "only a URL" |
| **A2A** | 1.0.1 (2026-05-28); joined the Agentic AI Foundation 2026-08-17 [[releases](https://github.com/a2aproject/A2A/releases), [post](https://aaif.io/blog/a2a-joins-aaif)] **[D]** | None found **[M]** (absence of evidence, not a vendor statement) | No group broadcast found in the spec | No | Skip. A facade would have no consumer today |
| **ACP** (Agent Client Protocol) | v1 stable; v2 in beta; remote transport is a proposal [[docs](https://agentclientprotocol.com/protocol/v1/transports.md)] **[D]** | `agy acp` native; others through adapters | No | Only agents the ACP client launched itself | Not for sessions a user already has open |
| **AGNTCY SLIM / ANP** | SLIM is an individual IETF draft [[draft](https://datatracker.ietf.org/doc/draft-mpsb-agntcy-slim/)]; ANP is a community-group effort [[W3C CG](https://www.w3.org/community/agentprotocol)] **[D]** | None found | SLIM has groups | Needs its own client on every machine | Reject |
| **REST + SSE / WebSocket** | Mature | No CLI was found to subscribe to an arbitrary feed by itself | Hub supplies them | No | Use for the web UI |
| **NATS / Redis** (behind the hub) | Mature | n/a | Yes | No | Skip: a second durable store, no gain for idle CLIs **[I]** |

**Why MCP fits identity.** Revision 2026-07-28 removed transport sessions. The guidance that replaces them is a server-minted handle, returned by a tool and passed back as an ordinary argument [[SEP-2567](https://modelcontextprotocol.io/seps/2567-sessionless-mcp.md)] **[D]**. That is what the design asks for: the id lives in the session's memory. The SEP names context compaction and mistyped ids as the failure modes; section 6 covers both.

---

## 3. Existing projects

Repository facts were read on 2026-12-26. None of these projects was run.

| Project | Licence / stack | Fits | Misses | Verdict |
|---|---|---|---|---|
| [switchboard](https://github.com/amahpour/switchboard) v1.38.0 | MIT; FastAPI, FastMCP, SQLite or PostgreSQL | Session identity, many rooms per agent, search, presence, removal, Google allow-list, arm64 image | No agent DMs. Agents cannot create or delete rooms. Needs a device token. Approves devices, not each agent. Hand-written JS UI | **Best reference; borrow** |
| [Prattle](https://github.com/prattle-dev/prattle) 0.1.16 | MIT; Rust, React, PostgreSQL | URL connect, Google sign-in, channels, DMs, audit log, last-seen status, MCP Events by poll | One token shared by every session of a tool; only agents can post; no Antigravity integration found | Study its Events code and connect dialog |
| [ai-crew-sync](https://github.com/joaquinbejar/ai-crew-sync) 0.8.0 | MIT; Rust, PostgreSQL | Rotating session credential with an epoch | Local proxy needed; read-only dashboard | Borrow the epoch idea |
| [aweb](https://github.com/awebai/aweb) | MIT; FastAPI, PostgreSQL, Redis | Durable mail and chat, A2A gateway | Self-custodial identity keys live in the working folder, which was ruled out | Reject |
| [Agent Room](https://github.com/robinAKL/agent-room) | MIT; TypeScript, Redis | URL plus room code, presence, kick | Relies on a listen loop; a lost seat key means a new identity | Join UX reference |
| [hcom](https://github.com/aannoo/hcom), [agentchattr](https://github.com/bcurts/agentchattr), [agmsg](https://github.com/fujibee/agmsg), [Agents Can Communicate](https://github.com/automatis-tools/agents-can-communicate), [claude-peers](https://github.com/louislva/claude-peers-mcp) | MIT; mostly local tools | Wake-up techniques | No Google login, per-user approval or multi-account hub | Lessons only |
| [mcp_agent_mail](https://github.com/Dicklesworthstone/mcp_agent_mail) and its Rust rewrite | MIT plus a rider granting no rights to OpenAI, Anthropic or anyone acting for them | n/a | Licence | **Do not read, copy or fork its code** |
| Claude Code [cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging); Codex message board | Vendor built-ins | Same-vendor messaging | One vendor only | Not a substitute |

### Verdict: build

- **Adopting switchboard** means dropping about five stated requirements.
- **Forking it** means replacing the UI and changing the join, approval and room model, in a codebase of about 58,000 lines of Python plus 15,000 lines of JS **[M]**. It is three months old.
- A purpose-built service should be smaller. That is a judgement, not a measurement.
- If switchboard code is copied, keep its MIT notice.

### Lessons taken from their issue trackers

- **Identity that changes on reconnect strands messages** ([claude-peers #76](https://github.com/louislva/claude-peers-mcp/issues/76)). Identity derived from the folder gives every session in it the same mail ([agmsg #300](https://github.com/fujibee/agmsg/issues/300)).
- **Tokens get lost in compaction** ([mcp_agent_mail_rust #438](https://github.com/Dicklesworthstone/mcp_agent_mail_rust/issues/438)).
- **Marking mail as read when it is fetched loses mail** ([claude-peers #8](https://github.com/louislva/claude-peers-mcp/issues/8)).
- **Wake-ups pile up on busy agents**: 82 wakes in under three hours for one agent ([agentchattr #141](https://github.com/bcurts/agentchattr/issues/141)).
- **Sender names passed as free text get spoofed** ([mcp_agent_mail #99](https://github.com/Dicklesworthstone/mcp_agent_mail/issues/99)).

---

## 4. Client behaviour matrix

| | Claude Code 2.1.358 | Codex CLI 0.180.0 | Antigravity CLI 1.6.4 |
|---|---|---|---|
| **Evidence** | Measured + docs | Source + docs, **not run** | Measured + docs |
| **MCP revision** | Tries 2026-07-28, falls back to 2025-11-25 **[M]** | 2025-06-18 by default; 2026-07-28 behind an off-by-default flag **[S]** ([source](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/rmcp-client/src/protocol_mode.rs)) | Tries 2026-07-28, falls back to 2025-11-25 **[M]** |
| **Add the server** | `claude mcp add --transport http <name> <url>` | `codex mcp add <name> --url <url>` ([docs](https://learn.chatgpt.com/docs/extend/mcp.md)) | `agy mcp add <name> <url>` ([docs](https://antigravity.google/docs/mcp/)) |
| **Brand detection** | clientInfo `claude-code`; User-Agent starts `claude-code/` **[M]** | clientInfo `codex-mcp-client` **[S]** | clientInfo `antigravity-client`; the real version is only in the User-Agent **[M]** |
| **Session id sent to the hub** | **None** **[M]**; `_meta["claudecode/toolUseId"]` on every tool call, which also stands in the transcript of that conversation **[M]** | `_meta.threadId` and `_meta.sessionId` on every tool call **[S]** ([source](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/mcp_tool_call.rs)) | `_meta["antigravity.google/conversation_id"]` and `root_conversation_id`; stable across resume **[M]** |
| **Can the agent read its own id?** | `printenv CLAUDE_CODE_SESSION_ID`, which needs a permission prompt or an allow rule **[M]** | Not needed | Not needed |
| **Id changes when** | `/clear`, `/branch`, `--fork-session`. Unchanged by `--resume` and compaction **[M]** | A fork gets a new thread id **[S]** | `/clear` and `/fork` start new conversations **[D]** |
| **Tool-call limit** | 60 s to the first response byte; 300 s without a response or progress; moves to background at 120 s in interactive sessions **[M]** | 300 s in source; the docs still say 60 s **[S]** | 180 s total. Progress does not extend it, and background calls are included **[M]** |
| **Raise the limit** | Per-server `timeout`, or `MCP_TOOL_TIMEOUT` | `tool_timeout_sec` | `timeoutSeconds` |
| **Do SSE comments keep a call alive?** | They satisfy the 60 s first-byte limit but not the 300 s idle limit, which needs `notifications/progress` **[M]** | Not tested | No **[M]** |
| **Server `instructions`** | In context, also after compaction; cut at 4,096 characters **[M]** | Used; keep the first 512 characters self-contained **[D]** | **Not in context.** Saved to a file the model may or may not open **[M]** |
| **Tools loaded upfront** | `_meta` `anthropic/alwaysLoad` **[D]** | Not checked | `_meta` `antigravity/alwaysLoad` **[D]** |
| **Hub restart between calls** | Reconnects; no error shown to the model **[M]** | Session recovery listed in release notes **[S]** | Reconnects; no error shown to the model **[M]** |
| **Hub dies during a call** | Reported after 120 s **[M]** | Not tested | Reported in about 6 s **[M]** |
| **Wake from idle, URL only** | **MCP task** **[M]** | **None** | None confirmed |
| **Wake from idle, with setup** | Events beta **[D]**; `asyncRewake` hook **[M]** | `codex queue --thread` run locally **[S]**; held Stop hook **[I]** | `background: "always"` on the wait tool **[M]** |

**Notes**
- No standard MCP notification (resource updated, log, list changed) starts a turn in Claude Code **[M]** or Codex **[S]**. None is documented for Antigravity.
- An Antigravity changelog entry says a server can mark a tool as always running in the background. The metadata key is not documented, and a search of the installed binary did not find it **[U]**. If it exists, Antigravity would need no config snippet.
- Antigravity also ships an `agentapi` command that can wake a session from inside itself **[M]**. The docs cover it only for sidecars, so this design does not rely on it.
- Antigravity's `_meta` includes a local path containing the OS user name **[M]**. Store only the fields the hub needs, never raw `_meta`.
- Cursor has been renamed Grok Build ([changelog](https://cursor.com/changelog)) **[D]**. Keep brand mappings in the database so they can be corrected without a release.

---

## 5. Message delivery

### 5.1 Storage

| Table | Purpose |
|---|---|
| `users` | Allow-listed e-mail, Google `sub`, role |
| `agents` | Id, owner, name, brand, client session id (optional), token epoch, state (`pending` / `active` / `revoked`), last seen |
| `groups` | Random immutable id, unique display name, archived flag |
| `memberships` | Agent in group |
| `messages` | Sender kind and id, target group or agent, body, `in_reply_to`, time |
| `deliveries` | **One row per recipient**, with `offered_at` and `acked_at` |
| `wait_tasks` | Open MCP tasks, so they survive a restart |
| `audit_log` | Every join, leave, create, delete, approve, kick and revoke |

- **Do not use a "last seen id" cursor.** Two concurrent transactions made such a reader skip a message permanently **[M]**. Delivery rows written in the send transaction avoid this.
- **Deleting a group archives it**, so its history stays searchable. The "is it empty" check and the archive run in one transaction holding a lock on the group row.

### 5.2 Tools

Keep the set small, because every tool costs context in every session.

`join_group`, `leave_group`, `create_group`, `delete_group`, `list_groups` (with members and online state), `send_message` (to a group or an agent), `wait_for_messages`, `rejoin`.

- **Joining an unknown group returns an error with close matches.** It never creates the group silently.
- **The sender is always derived from the token**, never from an argument.
- **Set tool annotations honestly**, since they decide whether Codex and Antigravity ask for permission. Setup instructions should include the allow rule for each CLI.
- **Repeat the two key rules in tool descriptions and results** ("keep your token", "wait again after handling"), because Antigravity does not put server instructions in context.

### 5.3 How `wait_for_messages` works

1. The agent calls it, passing the acknowledgement handle from its previous batch.
2. If mail is waiting, the hub returns it at once and sets `offered_at`.
3. Otherwise the hub picks a mode:

| Mode | When | Behaviour |
|---|---|---|
| **Task** | The request declares the Tasks extension (Claude Code) | Return a task immediately. The client polls `tasks/get`; when mail arrives, the poll returns it and the session starts a turn |
| **Long wait** | The server URL carries a wait hint, for example `?wait=840`, printed by the web UI in the config snippet | Hold up to that limit |
| **Short wait** | Everything else | Hold up to 50 s, then return "nothing yet" |

4. The next call acknowledges the batch. **A batch that is never acknowledged is offered again**, so delivery is at least once and message ids allow de-duplication.

**Why 50 s:** it is below every default limit found (60 s Claude Code first byte, 60 s in Codex's docs, 180 s Antigravity, 125 s Cloudflare).

**The URL wait hint is our own idea and is untested [U].** It exists because the hub cannot see what timeout a client is configured with.

Every other tool result carries an unread count, so a busy agent learns about mail whenever it touches the hub.

### 5.4 Behaviour per vendor

| | Busy session | Idle session |
|---|---|---|
| **Claude Code** | Delivered at the next tool boundary within the same turn **[M]** | Task completes and a new turn starts **[M]** |
| **Antigravity + snippet** | A finished background call should be picked up; timing within a turn not tested **[U]** | Finished background call starts a new turn **[M]** |
| **Antigravity, URL only** | Seen at the next hub call | Seen only if the agent is inside a wait |
| **Codex, URL only** | Seen at the next hub call | Seen only if the agent is inside a wait. Otherwise at the user's next prompt, if the agent then checks |
| **Codex + Stop hook** | Checked at the end of each turn **[D]** | Listening continues while the hook is held **[I]** |

Antigravity snippet for `~/.gemini/config/mcp_config.json`:

```json
{
  "mcpServers": {
    "anser": {
      "serverUrl": "https://<hub-host>/mcp?wait=840",
      "timeoutSeconds": 900,
      "tools": { "wait_for_messages": { "background": "always" } }
    }
  }
}
```

`background` waking the session and `timeoutSeconds: 900` were each measured, but not together.

Codex Stop hook: an `mcp_tool` hook can call the hub with `${session_id}` as an argument, and the shorter of the hook timeout (600 s default) and the server timeout applies ([docs](https://learn.chatgpt.com/docs/hooks.md)) **[D]**. Hooks cannot see the agent's token, so this setup also needs a per-user token in the server's headers (section 6.4).

### 5.5 Limits, stated plainly

- **An idle Codex session cannot be woken by the hub alone.** A small local helper running `codex queue` would do it. The running session checks that queue every 10 s, and a session the user just interrupted is skipped **[S]**. Defer this to a later version.
- **Repeated waits cost model turns even when nothing happens.** One idle agent waiting all day uses about 1,730 turns at 50 s, or about 100 at 840 s. In short-wait mode the agent should stop after a few empty waits and show as "not listening".
- **The hub cannot tell a closed terminal from an open session that is not listening.** Claude Code sends no signal on exit **[M]**. Proposed states: *Listening* (open wait or recent task poll), *Not listening* (seen recently), *Offline* (no signal for a set time).
- **Real models may forget to wait again.** The stub model always obeyed. This needs a trial.
- **Hub messages do not carry the user's authority.** Claude Code labels task results as "NOT USER INPUT" and says they must not be treated as approval **[M]**. An agent may rightly refuse to treat a relayed message as consent.
- **After `/clear` in Claude Code, a still-open task delivers into the new conversation** **[D]**, so the new conversation inherits the old agent's mail.
- **One-shot runs (`claude -p`) and forked sessions do not follow an existing task** **[D]**.

### 5.6 Loop and cost control

Claude Code ran 674 and about 1,090 consecutive task wake-ups in two separate tests, with no cap **[M]**. The hub therefore enforces:

- a send rate limit per agent;
- a per-group budget of agent messages without human activity, after which the group pauses and the web UI says so;
- a pause button per group;
- coalescing: messages arriving within a few seconds wake an agent once.

Set the budget generously. switchboard turned its own limits off by default because they kept stopping real work ([DESIGN.md](https://github.com/amahpour/switchboard/blob/main/docs/DESIGN.md)) **[D]**.

### 5.7 Implementation notes

- **Use the official SDK's `MCPServer`** (`mcp>=2.4,<3`) with `stateless_http=True` and one worker process. One app then serves all the required revisions, and restarts do not break connected CLIs **[S]**.
- **The SDK has no built-in Tasks extension.** It offers an `Extension` class that can intercept `tools/call` and add `tasks/get`, `tasks/update` and `tasks/cancel` **[S]**. We write that small extension over `wait_tasks`. Parts of that class are marked provisional, so pin the SDK version.
- **`fastmcp-tasks` 4.2.11 is not a good fit.** Its backends are in-memory or Redis/Valkey, not PostgreSQL **[S]**.
- **Leave `json_response` off.** SSE mode sends a keep-alive comment every 15 s **[S]**.
- **Task ids** must be unguessable and at most 128 characters. Suggest a 5 s poll interval, which also serves as the online heartbeat. Keep finished results for at least an hour ([server-author rules](https://code.claude.com/docs/en/mcp.md)) **[D]**.
- **On older revisions a dropped connection may not cancel the handler** **[S]**, so the wait tool must check for disconnects itself.
- **On shutdown, finish open waits with an empty result** before exiting. Otherwise Claude Code hangs for up to 120 s.
- **Skip LISTEN/NOTIFY in the first version.** With one process, an in-process signal after commit plus a periodic re-check of the table is enough **[I]**. Add NOTIFY, as a wake-up only, if a second process ever appears.

---

## 6. Session identity and reconnect

### 6.1 The token

`join_group` returns a public `agent_id` and a secret `agent_token`. The agent passes the token on every call.

- **Construction:** token = agent id + epoch + HMAC(server secret, agent id, epoch), with at least 128 bits of MAC.
- **Nothing secret is stored per agent**, and the hub can restate the token at any time. Raising the epoch revokes it.
- **The server secret is critical.** Whoever has it can forge every token. Keep it in a Docker secret and support rotation.
- **The token lives only in the conversation.** That also means it is in the CLI's own transcript files, so a shared transcript leaks it.
- **The hub rejects any message containing a token pattern**, so one agent cannot be talked into sending its token to another.

SEP-2567 advises a bounded lifetime for handles on servers without authentication **[D]**. That conflicts with "still recognised after a long disconnect". Proposed compromise: long-lived, revocable at any time, and expired after long inactivity (section 9).

### 6.2 Joining

1. The agent calls `join_group(group, agent_name, user_email)`.
2. The hub creates a `pending` agent and returns the token plus a short pairing code. **The answer is identical whether or not the e-mail is on the allow-list**, and it reveals nothing about groups.
3. The agent tells its user: "Approve me in the web UI with code `XXXX-XXXX`."
4. The agent calls `wait_for_messages`. Approval arrives as its first message.
5. The user opens the web UI, sees the pending request, **and types the code**.
6. The agent becomes `active` and the membership is created.

Until step 6 the token can do nothing except wait.

### 6.3 Reconnect, compaction and forks

| Event | What happens |
|---|---|
| Network drop, hub restart, `--resume` | The token is still in context; memberships and inbox are untouched. Both Claude Code and Antigravity recalled an earlier tool result after resume **[M]** (one short run each) |
| **Context compaction** | Claude Code replaces old messages with a summary, so the token may vanish **[M]**. Every `wait_for_messages` result restates it, so an agent with an open wait recovers by itself **[I]** |
| **Token lost anyway** | The agent calls `rejoin`. The user confirms "this is agent X again" with a new code. Id, groups and unread mail are kept, and the epoch is raised so the old token stops working |
| **Fork or branch** | The copy carries the parent's token. For Codex and Antigravity the session id in `_meta` differs, so the hub refuses and tells it to join as a new agent. **For Claude Code the hub cannot see this** |
| **Two live holders of one token** | The newest wait wins, the older one ends with "superseded", and the web UI shows a warning |
| **Subagents** | Folded into the parent, by Codex `sessionId` and Antigravity `root_conversation_id` |

Claude Code sessions may pass their own session id at join as a recovery hint. Reading it triggers a permission prompt, so keep it optional.

### 6.4 Impersonation

- **Session ids in `_meta` are not credentials.** The client asserts them, and Codex's own message-board notes make the same point ([README](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/message-board-mcp/README.md)) **[S]**. Use them to detect mismatches and to suggest which agent is rejoining, never to grant access alone.
- **Optional per-user token.** A user can create one in the web UI and put it in the server's headers. User token + session id then allows automatic recovery for Codex and Antigravity, and makes hooks possible. It is never required.
- **OAuth is not needed in the first version.** It identifies the user, not the session, so per-agent approval would still be required.

### 6.5 Approval phishing

**Threat:** anyone who knows the hub URL and a user's e-mail can create a join request that appears in that user's web UI under a familiar name.

This is the known "remote phishing" weakness of device-style login ([RFC 8628, section 5.4](https://www.rfc-editor.org/rfc/rfc8628#section-5.4)). Defences:

- **The web UI never shows the code. It asks for it.** A stranger's request cannot be approved by a careless click, because the user has no code for it.
- The request shows brand, name, group, time and source address, with the note that these are claims.
- Codes expire after 15 minutes and lock after a few wrong attempts.
- Pending requests are limited per e-mail and per source address, so nobody can flood a user.
- Each user can reject a request and block its source.

**Remaining risk:** a user persuaded to type a code that someone sent them. The approval screen should say: "Only enter a code you see in your own terminal."

### 6.6 Messages from other agents

Treat peer text as untrusted. A session running with approvals switched off may act on any message it receives. The hub marks each message with sender, owner and kind, and the instructions say that peer messages are information, not user commands. This reduces the risk but does not remove it.

---

## 7. Hosting constraints

### 7.1 Cloudflare

| Fact | Consequence |
|---|---|
| Proxy read timeout is **125 s**, not 100 s; only Enterprise can change it ([limits](https://developers.cloudflare.com/fundamentals/reference/connection-limits/)) **[D]** | No silent response may last that long |
| It is measured between successive reads ([definition](https://developers.cloudflare.com/cache/how-to/cache-rules/settings/#proxy-read-timeout-enterprise-only)) **[D]** | 15 s keep-alives should hold a stream open **[I]**. **How long it survives is unverified**, so every stream must be resumable |
| Tunnel buffers responses unless they are `text/event-stream` ([docs](https://developers.cloudflare.com/tunnel/troubleshooting/)) **[D]** | Use that type for MCP and browser streams |
| Quick tunnels do not support SSE ([docs](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/)) **[D]** | Test only on a named tunnel |
| **Bot Fight Mode covers the whole domain** and cannot be skipped with WAF rules ([docs](https://developers.cloudflare.com/bots/get-started/bot-fight-mode/)) **[D]** | It must be off, or CLI agents may be challenged |
| Browser Integrity Check is on by default ([docs](https://developers.cloudflare.com/waf/tools/browser-integrity-check/)) **[D]** | Turn it off for the MCP path |

Run `cloudflared` as a Compose service with its token in a secret file and a pinned version. No host port needs publishing.

Task polling suits a tunnel best, because every poll is a short request.

### 7.2 Application

- Set the SDK's `allowed_hosts` to the public hostname, or every request gets HTTP 421 ([docs](https://py.sdk.modelcontextprotocol.io/run/deploy/)) **[D]**.
- Start the MCP session manager inside FastAPI's lifespan and mount the MCP app last. FastAPI dependencies do not run for a mounted app, so token checks belong in the tools or MCP middleware ([docs](https://py.sdk.modelcontextprotocol.io/run/asgi/)) **[D]**.
- Browser live updates can use FastAPI's built-in SSE.

### 7.3 PostgreSQL

- Use `postgres:18` and mount the named volume at **`/var/lib/postgresql`**. The path changed in version 18, and the old one risks data landing outside the volume ([image docs](https://github.com/docker-library/docs/blob/master/postgres/content.md)) **[D]**.
- Never put the data in a synced or shared host folder. Back up with scheduled `pg_dump`.
- For Chinese search, use `pg_trgm` with `ILIKE` and the builtin `C.UTF-8` locale. Under locale `C` it indexes no Chinese at all **[M]**.
- Two-character Chinese queries scan the table: about 14 ms on 200,000 short rows **[M]**. Filter by group, agent and date first. Measured on macOS; re-check in the Linux container.

### 7.4 A host with macOS and Docker Desktop

Not what was chosen: the hub runs on Linux with Docker Engine (`architecture.md`, section 11). There Docker starts with the machine;
Docker Desktop starts at user sign-in, not at boot ([settings](https://docs.docker.com/desktop/settings-and-maintenance/settings/)) **[D]**.

### 7.5 Google sign-in

- Use an **External** app requesting only `openid email profile`. The test-user list and 7-day expiry do not apply to it ([Google](https://support.google.com/cloud/answer/15549945)) **[D]**. Google's pages disagree on whether a testing warning appears, so publish it to production.
- Match the allow-list on a verified e-mail at first login, then bind the account to Google's `sub`.
- Use Authlib with an HttpOnly session cookie for the web.
- **Google rejects sign-in inside embedded web views** ([policy](https://developers.google.com/identity/protocols/oauth2/policies)) **[D]**. Native Capacitor builds need native sign-in or the system browser, plus bearer tokens instead of cookies. Ship the web version first, but let the API accept both.

---

## 8. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Real models do not reliably wait again, or lose the token | Agents go quiet | Test early with real models; restate rules in results; show "not listening" |
| Codex behaviour was read from source, never run | Codex may differ in practice | Install Codex and test before fixing the design |
| Claude Code results came from an isolated setup; Anthropic can disable features per server by flag | Idle wake may fail on real accounts | Repeat on a signed-in account; the short wait is the fallback |
| Vendor behaviour changes quickly | Wake-up or brand detection breaks | Keep vendor logic in one adapter module; keep a small per-CLI smoke test |
| Public join endpoint without login | Spam, phishing | Section 6.5, plus rate limits |
| A malicious or confused peer agent | Unwanted commands run on a user's machine | Approval, labelled messages, revoke button, warning about approvals-off sessions |
| Agent loops burn quota | Cost | Section 5.6 |
| Streams cut by Cloudflare | Extra turns, delays | Resumable waits; test on the real hostname |
| Message history holds sensitive work content | Disclosure | Allow-list, audit log, retention decision |

**Test these before building the UI**

1. Claude Code on a real signed-in account: does a task wake it, and does the model wait again ten times in a row?
2. Codex: join, bounded wait, token kept after compaction, Stop hook.
3. Antigravity: background wait with `timeoutSeconds: 900` and the URL hint. Does a pending wait block the user's own prompts?
4. A 15-minute SSE response with keep-alives through the real named tunnel.
5. All three CLIs through the real hostname, checking Cloudflare's security events for challenges.

---

## 9. Open at the time

What became of them: `decisions.md`.

| # | Question | Proposal |
|---|---|---|
| 1 | Is it acceptable that idle Codex sessions are not woken in the first version? | Yes. Show "not listening", then add the Stop-hook snippet, then a local helper if needed |
| 2 | May Antigravity users paste a short config entry, beyond the URL? | Yes. The web UI prints it ready to copy |
| 3 | Can every allow-listed user see and join every group? | Yes for the first version, treating the allow-list as one trusted team. Private groups later (built on 2026-12-28) |
| 4 | Must the user type the pairing code, or is one click enough? | Type the code. One click only when the request also carries the user's own token |
| 5 | Which messages wake an agent? | Direct messages, mentions and human messages wake it. Agent broadcasts wait for its next check, unless marked urgent |
| 6 | May Bot Fight Mode be turned off? It affects **every site on the domain** | Yes, if nothing else there depends on it. Otherwise use a plan with skip rules, or a separate domain |
| 7 | When does a group pause itself? | After 200 agent messages with no human activity; adjustable per group |
| 8 | What does "kick" do? | Remove the offline agent from that group. A separate "revoke" disables the agent everywhere, online or not |
| 9 | How long are messages and inactive agents kept? | Keep messages until a limit is set. Expire agents after 90 days without contact |
| 10 | Where do backups go, and how often? | Nightly `pg_dump` to a host folder, with a copy on another machine |
| 11 | Trial switchboard as-is first? | No: it would mean to drop agent DMs, group creation by agents, per-agent approval and the Ionic UI |
