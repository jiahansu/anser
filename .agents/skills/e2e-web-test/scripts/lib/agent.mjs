// Scripted MCP clients: the agents of the web end-to-end test. Raw HTTP against /mcp with the headers and `_meta`
// each CLI really sends (doc/protocol_survey.md; the Python twin is backend/tests/mcp/clients.py). Nothing is mocked:
// every answer comes from the hub.
//
//   const a = new Agent({ base, brand: "claude" })     claude | codex | antigravity | hermes | other
//   await a.join(group, email, name)                   -> { status, approval_code, ... }; keeps a.id, a.key, a.code.
//                                                         Passes that user's connect code; a fourth argument is another
//                                                         code, null none
//   await a.tool("send_message", { text, to, group })  -> the result body; throws Refused when the hub refuses
//   a.saveWith                                         -> the newest `save_with` it was given. Read, never run: no key file
//                                                         is ever made here, so a lost key needs its user's connect code
//   await a.tellHost("desk-7.example.com")             -> fetches that command's link as `hostname | curl` would, once per key
//   await a.refused("send_message", {...})             -> the refusal body { code, message }; throws when it worked
//   await a.receive((m) => ..., { timeout })           -> polls check_messages, confirms what it read
//   await a.absent((m) => ..., ms)                     -> true when nothing that fits arrives in that time
//   const held = a.wait(); ... await held              -> one wait_for_messages as that CLI does it (task or held call)
"use strict";

import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const MODERN = "2026-07-28";
const OLDER = "2025-06-18";
const TASKS = "io.modelcontextprotocol/tasks";
const ENVELOPE = "io.modelcontextprotocol/";
const AGY = "antigravity.google/";

const PROFILES = {
  claude: { client: "claude-code", agent: "claude-code/2.1.358 (cli)", version: MODERN, tasks: true, meta: () => ({ "claudecode/toolUseId": `toolu_${randomUUID().replaceAll("-", "").slice(0, 24)}` }) },
  codex: { client: "codex-mcp-client", agent: "codex-mcp-client/0.180.0 (Mac OS)", version: OLDER, meta: (s) => ({ sessionId: s, threadId: `thread-of-${s}` }) },
  antigravity: {
    client: "antigravity-client",
    agent: "antigravity-client/1.6.4 (darwin)",
    version: MODERN,
    meta: (s) => ({ [`${AGY}root_conversation_id`]: s, [`${AGY}conversation_id`]: `sub-of-${s}` }),
  },
  hermes: { client: "hermes-agent", agent: "hermes-agent/1.0", version: OLDER, meta: () => ({}) },
  other: { client: "e2e-client", agent: "e2e-client/1.0", version: OLDER, meta: () => ({}) },
};

/** The web sessions this process holds, per address, the newest first (`Web` of harness.mjs puts itself in). */
export const SESSIONS = new Map();

export class Refused extends Error {
  constructor(tool, body) {
    super(`${tool} was refused: ${body.code}: ${body.message}`);
    this.code = body.code;
    this.body = body;
  }
}

/** The link of a file stands in its command alone: the end of `upload_with` and `download_with`. */
export const linkIn = (command) => /"(https?:[^"]+)"$/.exec(command)[1];

/** What the hub calls a newcomer: a member reads it in `your_name`, a request says it in the words for the user alone. */
const calledIn = (body) =>
  body.your_name ?? /: agent a-\w+ \("(.+?)"\) asks to (?:join group g-|create the group )/.exec(body.tell_your_user ?? "")?.[1].replace(/\\(.)/g, "$1");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let ids = 0;

/** All JSON-RPC messages of an answer, whether it is JSON or an event stream. */
function messagesOf(contentType, text) {
  if (!String(contentType).startsWith("text/event-stream")) return [JSON.parse(text)];
  return text.split(/\r?\n/).filter((line) => line.startsWith("data:") && line.slice(5).trim()).map((line) => JSON.parse(line.slice(5)));
}

/** What the model reads: the one text block, which is JSON. */
function told(result) {
  const block = result?.content?.[0];
  if (!block || block.type !== "text") throw new Error(`not a tool result: ${JSON.stringify(result).slice(0, 300)}`);
  return { error: !!result.isError, body: JSON.parse(block.text), bytes: Buffer.byteLength(block.text) };
}

export class Agent {
  /**
   * @param base    the site, e.g. http://localhost:18197
   * @param brand   which CLI it plays
   * @param key     a public agent's key (brand "hermes"): sent as a Bearer header, never as an argument
   * @param inside  a function (args) => Promise<stdout> that runs a command inside the web container: the call then
   *                comes from another address than the browser's (the join card's "different network")
   */
  constructor({ base, brand = "claude", key = null, session = null, inside = null, wait = null }) {
    if (!PROFILES[brand]) throw new Error(`unknown brand ${brand}`);
    this.base = base.replace(/\/$/, "");
    this.brand = brand;
    this.profile = PROFILES[brand];
    this.session = session ?? randomUUID();
    this.standing = brand === "hermes";
    this.key = key;
    this.id = null;
    this.name = null;
    this.code = null;
    this.saveWith = null;
    this.inside = inside;
    /** `?wait=` of the MCP URL (Antigravity's config entry). */
    this.urlWait = wait;
    /** Highest inbox number this agent has read; passed as `last_seen` to confirm. */
    this.seen = 0;
    this.inbox = [];
    /** What its conversation holds: the id of each tool call (Claude Code). */
    this.calls = new Set();
    this.aborts = new Set();
    this.closed = 0;
  }

  // --- wire ---

  #request(method, params) {
    const { profile } = this;
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "user-agent": profile.agent,
      "mcp-protocol-version": profile.version,
    };
    const meta = { ...profile.meta(this.session) };
    if (meta["claudecode/toolUseId"]) this.calls.add(meta["claudecode/toolUseId"]);
    if (profile.version === MODERN) {
      headers["mcp-method"] = method;
      const named = params.name ?? params.taskId;
      if (named) headers["mcp-name"] = named;
      meta[`${ENVELOPE}protocolVersion`] = profile.version;
      meta[`${ENVELOPE}clientInfo`] = { name: profile.client, version: "1.0" };
      meta[`${ENVELOPE}clientCapabilities`] = profile.tasks ? { extensions: { [TASKS]: {} } } : {};
    }
    if (this.standing && this.key) headers.authorization = `Bearer ${this.key}`;
    const body = { jsonrpc: "2.0", id: ++ids, method, params: Object.keys(meta).length ? { ...params, _meta: meta } : params };
    return { headers, body };
  }

  async rpc(method, params = {}, { timeout = 30_000 } = {}) {
    const { headers, body } = this.#request(method, params);
    const url = `${this.base}/mcp${this.urlWait ? `?wait=${this.urlWait}` : ""}`;
    if (this.inside) {
      const args = ["wget", "-q", "-O", "-", "-T", String(Math.ceil(timeout / 1000))];
      for (const [name, value] of Object.entries(headers)) args.push("--header", `${name}: ${value}`);
      args.push("--post-data", JSON.stringify(body), "http://127.0.0.1:8080/mcp");
      const out = await this.inside(args);
      const kind = out.trimStart().startsWith("{") ? "application/json" : "text/event-stream";
      return messagesOf(kind, out).at(-1);
    }
    const abort = new AbortController();
    this.aborts.add(abort);
    const timer = setTimeout(() => abort.abort(new Error(`${method} took longer than ${timeout} ms`)), timeout);
    try {
      const answer = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: abort.signal });
      const text = await answer.text();
      if (!text.trim()) throw new Error(`${method}: HTTP ${answer.status} with an empty body`);
      let messages;
      try {
        messages = messagesOf(answer.headers.get("content-type"), text);
      } catch {
        throw new Error(`${method}: HTTP ${answer.status}: ${text.slice(0, 300)}`);
      }
      return messages.at(-1);
    } finally {
      clearTimeout(timer);
      this.aborts.delete(abort);
    }
  }

  async #result(method, params, options) {
    const message = await this.rpc(method, params, options);
    if (!message || !("result" in message)) throw new Error(`${method}: ${JSON.stringify(message).slice(0, 400)}`);
    return message.result;
  }

  /** One tool call, as it comes: `{ error, body }`. The key travels the way this kind of agent sends it. */
  async call(tool, args = {}, options) {
    const sent = { ...args };
    if (!this.standing && this.key && !("agent_key" in sent)) sent.agent_key = this.key;
    for (const name of Object.keys(sent)) if (sent[name] === undefined || sent[name] === null) delete sent[name];
    const answer = told(await this.#result("tools/call", { name: tool, arguments: sent }, options));
    this.#learn(answer.body);
    return answer;
  }

  /** The result body; throws when the hub refused. */
  async tool(tool, args, options) {
    const answer = await this.call(tool, args, options);
    if (answer.error) throw new Refused(tool, answer.body);
    return answer.body;
  }

  /** The refusal; throws when the hub did what was asked. `code`: the one that is expected. */
  async refused(tool, args, code = null) {
    const answer = await this.call(tool, args);
    if (!answer.error) throw new Error(`${tool} should have been refused${code ? ` with ${code}` : ""}, but answered ${JSON.stringify(answer.body).slice(0, 300)}`);
    if (code && answer.body.code !== code) throw new Error(`${tool}: expected ${code}, got ${answer.body.code}: ${answer.body.message}`);
    return answer.body;
  }

  #learn(body) {
    if (typeof body.agent_id === "string") this.id = body.agent_id;
    if (typeof body.agent_key === "string" && !this.standing) this.key = body.agent_key;
    if (typeof body.save_with === "string") this.saveWith = body.save_with;
    for (const message of body.messages ?? []) {
      if (typeof message.no !== "number") continue;
      if (!this.inbox.some((known) => known.no === message.no)) this.inbox.push(message);
      this.seen = Math.max(this.seen, message.no);
    }
  }

  // --- joining ---

  /**
   * The connect code that user's page would put into the text for the agent. Read anew each time: a replaced code, a
   * sign-out or a time shift ends an earlier one. Null when no session of that address gives one.
   */
  static async codeFor(email) {
    for (const web of SESSIONS.get(String(email).toLowerCase()) ?? []) {
      const { status, body } = await web.raw("GET", "/connect/code");
      if (status === 200) return body.connect_code;
      if (status === 403) return null; // the account is not active, whichever session asks
      if (status !== 401) throw new Error(`GET /connect/code as ${email}: HTTP ${status} ${JSON.stringify(body).slice(0, 200)}`);
    }
    return null;
  }

  /** `code`: the connect code to pass. Left out: the user's own; null: none. */
  async join(group, email, name, code) {
    const connect_code = code === undefined ? await Agent.codeFor(email) : code;
    const body = await this.tool("join_group", { group, user_email: email, agent_name: name, connect_code, session_id: this.brand === "claude" ? this.session : undefined });
    this.name = calledIn(body) ?? name;
    this.code = body.approval_code ?? null;
    return body;
  }

  async createGroup(groupName, email, name, code) {
    const connect_code = code === undefined ? await Agent.codeFor(email) : code;
    const body = await this.tool("create_group", { group_name: groupName, user_email: email, agent_name: name, connect_code });
    this.name = calledIn(body) ?? name;
    this.code = body.approval_code ?? null;
    return body;
  }

  /** Asks to bring others into `group`, `names` for new sessions, `running` for open ones; the user presses on the web page. */
  invite(group, names, reason, running = []) {
    return this.tool("invite_agents", { group, reason, running_sessions: running, new_sessions: names });
  }

  /** The line for each of them, by its name, once the user has agreed. */
  async invitations(timeout) {
    const told = await this.receive((message) => message.fields?.new_agents?.length, { timeout, what: "the lines for the new agents" });
    return Object.fromEntries(told.fields.new_agents.map((one) => [one.name, one.paste]));
  }

  /** A session follows the line that was typed or pasted into it. */
  async follow(line) {
    const [, group, user_email, agent_name, connect_code] = /with group (\S+), user_email (\S+), agent_name (.+), connect_code (ic_\w+) /.exec(line);
    const body = await this.tool("join_group", { group, user_email, agent_name, connect_code, session_id: this.brand === "claude" ? this.session : undefined });
    this.name = agent_name;
    return body;
  }

  /** What the hub learns of a save: that the key was fetched, and what the computer calls itself. No file is made of it. */
  async tellHost(host) {
    const link = this.saveWith.match(/'(http[^']+)'/)[1];
    const answer = await fetch(`${link}?host=${encodeURIComponent(host)}`);
    if (answer.status !== 200) throw new Error(`the link of save_with: HTTP ${answer.status}`);
  }

  // --- messages ---

  send(text, to, group, more = {}) {
    return this.tool("send_message", { text, to, group, ...more });
  }

  /** Takes what waits (the hub marks it offered) without confirming it. */
  async take() {
    const body = await this.tool("check_messages", {});
    return body.messages ?? [];
  }

  /** Confirms everything read so far: `last_seen` on the next call. */
  async confirm() {
    return this.tool("check_messages", { last_seen: this.seen });
  }

  /**
   * Asks the hub until a message fits; confirms what it read on the way (`ack: false` leaves it unconfirmed).
   * A public agent gets one conversation per call, so it confirms with a call of its own.
   */
  async receive(fits, { timeout = 15_000, ack = true, what = "a message" } = {}) {
    const end = Date.now() + timeout;
    for (;;) {
      const found = this.inbox.find((message) => !message.matched && fits(message));
      if (found) {
        found.matched = true;
        return found;
      }
      if (Date.now() > end) {
        const seen = this.inbox.map((m) => `#${m.no} ${m.kind ?? "message"} ${JSON.stringify(String(m.text ?? JSON.stringify(m.answers)).slice(0, 60))}`).join("; ");
        throw new Error(`${this.name ?? this.id}: ${what} did not arrive within ${timeout} ms. In its inbox: ${seen || "nothing"}`);
      }
      const before = this.seen;
      if (this.standing) {
        await this.tool("check_messages", {});
        if (ack && this.seen > before) await this.tool("check_messages", { last_seen: this.seen });
      } else {
        await this.tool("check_messages", ack && this.seen ? { last_seen: this.seen } : {});
        if (ack && this.seen > before) await this.tool("check_messages", { last_seen: this.seen });
      }
      if (this.seen === before) await sleep(250);
    }
  }

  /** True when no message that fits arrives within `ms`. What does arrive stays unconfirmed. */
  async absent(fits, ms = 1500) {
    const end = Date.now() + ms;
    for (;;) {
      await this.tool("check_messages", {});
      if (this.inbox.some((message) => fits(message))) return false;
      if (Date.now() > end) return true;
      await sleep(300);
    }
  }

  /** Reads and confirms everything that waits: the next sub-item starts from an empty inbox. */
  async drain() {
    for (let round = 0; round < 20; round++) {
      const before = this.seen;
      await this.tool("check_messages", this.seen ? { last_seen: this.seen } : {});
      if (this.seen === before) break;
    }
    if (this.seen) await this.tool("check_messages", { last_seen: this.seen });
    for (const message of this.inbox) message.matched = true;
  }

  /**
   * One `wait_for_messages` the way this CLI does it: with the Tasks extension a task that is polled until it ends,
   * otherwise a call that the hub holds. Resolves with the result body.
   */
  async wait({ timeout = 60_000, confirm = true } = {}) {
    const args = confirm && this.seen ? { last_seen: this.seen } : {};
    if (!this.standing && this.key) args.agent_key = this.key;
    const result = await this.#result("tools/call", { name: "wait_for_messages", arguments: args }, { timeout });
    if (result.resultType !== "task") {
      const answer = told(result);
      this.#learn(answer.body);
      if (answer.error) throw new Refused("wait_for_messages", answer.body);
      return answer.body;
    }
    this.task = result.taskId;
    const end = Date.now() + timeout;
    const { closed } = this;
    let pace = result.pollIntervalMs ?? 2000;
    for (;;) {
      if (Date.now() > end) throw new Error(`${this.name}: the wait task did not end within ${timeout} ms`);
      await sleep(Math.min(pace, 1000));
      if (closed !== this.closed) throw new Error("closed");
      let polled;
      try {
        polled = await this.#result("tasks/get", { taskId: this.task });
      } catch (error) {
        // As a client does while the hub restarts: ask again. An unknown task is an answer, not an outage.
        if (/-32602|unknown task/i.test(String(error.message))) throw error;
        continue;
      }
      pace = polled.pollIntervalMs ?? pace;
      if (polled.status === "working") continue;
      if (!polled.result) return { status: polled.status };
      const answer = told(polled.result);
      this.#learn(answer.body);
      if (answer.error) throw new Refused("wait_for_messages", answer.body);
      return answer.body;
    }
  }

  // --- files: the bytes go over plain HTTP, as an agent's curl sends them ---

  async shareFile({ name, bytes, to, group, note, ttl_hours, sha256 }) {
    const announced = await this.tool("share_file", { name, size: bytes.length, to, group, note, ttl_hours, sha256 });
    const put = await fetch(linkIn(announced.upload_with), { method: "PUT", body: bytes });
    const text = await put.text();
    let answer;
    try {
      answer = JSON.parse(text);
    } catch {
      answer = { raw: text.slice(0, 300) };
    }
    return { ...announced, status: put.status, uploaded: answer };
  }

  async fetchFile(fileId) {
    const link = await this.tool("get_file", { file_id: fileId });
    const got = await fetch(linkIn(link.download_with));
    const bytes = Buffer.from(await got.arrayBuffer());
    return { ...link, status: got.status, bytes, sha256: createHash("sha256").update(bytes).digest("hex"), headers: Object.fromEntries(got.headers) };
  }

  /** The bytes as the agent's own shell gets them: `download_with` as it stands. */
  async fetchByShell(fileId) {
    const link = await this.tool("get_file", { file_id: fileId });
    const folder = await mkdtemp(path.join(tmpdir(), "anser-e2e-"));
    try {
      const target = path.join(folder, "fetched");
      await run("/bin/sh", ["-c", link.download_with.replace("PATH_TO_SAVE_IT", target)]);
      return { ...link, bytes: await readFile(target) };
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  // --- a public agent's cron check ---

  async wake(host = null) {
    const answer = await fetch(`${this.base}/api/agent/wake${host ? `?host=${host}` : ""}`, { headers: { authorization: `Bearer ${this.key}`, "user-agent": this.profile.agent } });
    const text = await answer.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text.slice(0, 300) };
    }
    return { status: answer.status, ...body };
  }

  /** Ends calls that are still held, so that the process can exit. */
  /** Its terminal is gone, and with it what it waited for. */
  close() {
    this.closed++;
    for (const abort of this.aborts) abort.abort(new Error("closed"));
    this.aborts.clear();
  }
}

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** For `inside`: runs a command in a container of the test stack (services.sh exec). */
export function insideOf(servicesSh, service) {
  return async (args) => (await run("bash", [servicesSh, "exec", service, ...args], { maxBuffer: 8 * 1024 * 1024 })).stdout;
}
