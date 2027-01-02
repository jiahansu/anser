// A computer with a launcher (doc/architecture.md, section 17), played against the hub: it calls as the real one does, knows the
// conversations that a test gives it, and opens nothing.
//
//   const desk = new Launcher(base, "desk.local")
//   await desk.pair(code)                    asks to be let in; the answer has the code that its terminal would show
//   desk.has(agent, "open")                  a conversation on that computer, of a scripted agent
//   await desk.report()                      tells how all of it is now, and where the calls stand that it was asked to find
//   await desk.commands(2)                   what it is told to do, asked for until that many came
//   await desk.says(run, "open", { … })      how far that is
//   await desk.up(agent, run)                opened as told: the conversation goes on
//   await desk.down(agent)                   it ended in order, and with it what was opened
"use strict";

import { createHash, createHmac, randomBytes } from "node:crypto";

const sha = (value) => createHash("sha256").update(value).digest();
const model = (id, label, efforts) => ({ id, label, efforts });
const CLIS = [
  {
    cli: "claude-code",
    version: "2.1.358",
    resume: true,
    new: true,
    skips_permissions: "no",
    default_efforts: [],
    models: [model("claude-opus-5-6", "Opus 5.6", ["high", "xhigh"]), model("claude-haiku-4-5", "Haiku 4.5", [])],
  },
  { cli: "codex", version: "0.180.0", resume: false, new: false, new_why: "not_supported", skips_permissions: "no" },
];

export class Launcher {
  constructor(base, computer) {
    this.base = base;
    this.computer = computer;
    this.key = `lk_${randomBytes(32).toString("base64url")}`;
    this.mark = null;
    this.findMark = null;
    this.find = []; // the calls that it is to look for
    this.listed = new Map(); // tag -> agent id
    this.agents = new Map(); // scripted agent -> state
    this.runs = new Map();
    this.opened = new Map(); // scripted agent -> the run that opened it
  }

  /** `{ status, body }`, as it comes. */
  async call(method, path, body) {
    const headers = { authorization: `Bearer ${this.key}`, "content-type": "application/json" };
    const answer = await fetch(`${this.base}/api/agent/launcher/${path}`, { method, headers, body: body && JSON.stringify(body) });
    const text = await answer.text();
    return { status: answer.status, body: text ? JSON.parse(text) : null };
  }

  async ok(method, path, body) {
    const answer = await this.call(method, path, body);
    if (answer.status >= 300) throw new Error(`${method} ${path} of a launcher: HTTP ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  }

  get #self() {
    return { protocol: 1, version: "1.3.2", computer: this.computer, system: { os: "macos", version: "27.2" } };
  }

  pair(connect_code) {
    return this.ok("POST", "pair", { ...this.#self, connect_code });
  }

  paired() {
    return this.ok("GET", "pair");
  }

  #hash(agent) {
    return sha(`claude-code:${agent.session}`);
  }
  /** Worked out from its own key and what is on its computer. */
  tag(agent) {
    return createHmac("sha256", sha(this.key)).update(this.#hash(agent)).digest("hex");
  }

  has(agent, state) {
    this.agents.set(agent, state);
  }

  async report() {
    const agents = [...this.agents].map(([agent, state]) => ({ agent_id: this.listed.get(this.tag(agent)), state, folder: "works/website", folder_id: "f-website" }));
    const state = {
      ...this.#self,
      clis: CLIS,
      folders: [{ id: "f-website", label: "works/website" }, { id: "f-prices", label: "works/price-list" }],
      settings: { resume: "seen", new: "folders", remote_control: true },
      gave_up: false,
      agents: agents.filter((one) => one.agent_id),
      runs: [...this.runs].map(([run, said]) => ({ run, ...said })),
    };
    await this.ok("POST", "report", state);
    const open = [...this.agents].filter(([, how]) => how === "open").map(([agent]) => agent);
    const found = this.find.flatMap((wanted) => open.filter((agent) => agent.calls.has(wanted.call)).map((agent) => ({ ...wanted, session: this.#hash(agent).toString("hex") })));
    if (!found.length) return;
    this.find = [];
    await this.ok("POST", "report", { ...state, found });
    await this.poll();
    await this.report();
  }

  async poll() {
    const answer = await this.ok("POST", "poll", { protocol: 1, list: this.mark, find: this.findMark });
    if (answer.find) {
      this.findMark = answer.find.mark;
      this.find = answer.find.calls;
    }
    if (answer.list) {
      this.mark = answer.list.mark;
      this.listed = new Map(answer.list.agents.map((one) => [one.tag, one.agent_id]));
    }
    if (this.find.length) await this.report();
    return answer.commands;
  }

  async commands(number = 1, timeout = 60_000) {
    const end = Date.now() + timeout;
    const got = new Map();
    while (got.size < number) {
      if (Date.now() > end) throw new Error(`${this.computer}: ${number} commands expected, got ${JSON.stringify([...got.values()])}`);
      for (const command of await this.poll()) got.set(command.run, command);
    }
    return [...got.values()];
  }

  async says(run, state, more = {}) {
    this.runs.set(run, { state, ...more });
    await this.report();
  }

  async up(agent, run) {
    this.has(agent, "open");
    this.opened.set(agent, run);
    await this.says(run, "open");
  }

  async down(agent) {
    this.has(agent, "closed");
    await this.says(this.opened.get(agent), "closed");
  }
}
