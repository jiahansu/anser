// Helpers of the web end-to-end test (ESM). Spec: doc/e2e_test_plan.md; how to run: ../../SKILL.md.
//
// Playwright is taken from the current folder's node_modules, else from <repo>/frontend/node_modules.
//
//   launchBrowser(), withRecordedContext()   headless Chromium, one continuous recording; THE place of the UI language
//   secondBrowser(page)                      another person's own browser beside the recorded one (not recorded)
//   makeSuite()                              collects { id, name, pass, error, durationMs, at } per sub-item
//   expect, assert, equal, eventually        expect = Playwright's, it retries until its timeout
//   Web                                      one user's web API session from Node (another person's browser, or setup)
//   scenario(major)                          users, groups and agents of one major item, named with the run token
//   signInAs(page, user, path)               puts that user's session into the recorded page
//   filmStandIn(page), filmAsked({…})        YouTube's player, answered here for one sub-item; what one press on play must ask of it
//   hook                                     the suite's steps behind the product (plan section 7)
//   newestCode(user), codeRow(page)          the connect code of a user as the hub gives it; its row on the connect page
//   unfold(page, label)                      opens a folded part of a page by the line that stands over it
//   runs(page), fact(page, label)            the folded part of an agent's pane; one fact of the pane, also of that part
//   list, main, info, bubble, composer, dialog, toast, rail, field   locators of the app's parts
//   messageMenu(page, bubble, {touch})       the menu of a message, by the right mouse button or a long press
//   heard(page, text)                        what the live region announced, also when something else was said after it
//   said(page), lostConnection(page)         all it announced; how often "the connection is lost" came up on this page load
//   noChinese(page), foreign(page)           an English screen holds no Chinese text (major item 18)
//   noTraditional(page)                      a zh-CN screen holds no text of the zh-TW catalogue (18.24)
"use strict";

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import zlib from "node:zlib";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { Agent, insideOf, linkIn, Refused, SESSIONS, sha256 } from "./agent.mjs";

export { Agent, linkIn, Refused, sha256 };

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, "../../../../..");
export const SERVICES_SH = path.join(HERE, "..", "services.sh");

function playwright() {
  for (const from of [process.cwd(), path.join(ROOT, "frontend")]) {
    try {
      return createRequire(path.join(from, "__resolve__.cjs"))("@playwright/test");
    } catch {
      // The next place.
    }
  }
  console.error("FATAL: @playwright/test not found. Run `npm ci` in frontend/ (and `npx playwright install chromium`).");
  process.exit(1);
}
const { chromium, expect } = playwright();
export { expect };

export const BASE_URL = (process.env.E2E_BASE_URL || "http://localhost:18197").replace(/\/$/, "");
export const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || "admin@example.com";
/** Part of every name this run makes, so that a kept stack can be used again. */
export const RUN = process.env.E2E_RUN || Date.now().toString(36).slice(-4);
/** Seen at the end of every sub-item, so that a viewer can read the result. */
const BEAT_MS = Number(process.env.E2E_BEAT_MS ?? 1500);
/** Every step of the browser a little slower: a recording that nobody can follow is no evidence. */
const SLOW_MS = Number(process.env.E2E_SLOWMO_MS ?? 250);
const COOKIE = "anser_session";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function assert(condition, message) {
  if (!condition) throw new Error(message || "assertion failed");
}
export function equal(actual, expected, what = "value") {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== b) throw new Error(`${what}: expected ${b}, got ${a}`);
}
/** Runs `check` until it stops throwing. For what the hub does a moment later (sweeper, deliveries). */
export async function eventually(check, { timeout = 10_000, every = 250, what = "" } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > end) throw new Error(`${what ? `${what}: ` : ""}${error.message} (after ${timeout} ms)`);
      await sleep(every);
    }
  }
}

// --- browser and recording ---

/** The browser finds no host but the stack's own: a page with a defect reaches nobody else, YouTube least of all. */
const ALONE = `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${new URL(BASE_URL).hostname}`;

/**
 * Headless, but the whole Chromium ("new headless"), not the cut-down headless shell: the shell reports
 * `Notification.permission` as denied whatever was granted. Where only the shell is installed it is used, and 13.2 and
 * 14.8 then fail and say so.
 */
export async function launchBrowser() {
  const options = { headless: true, slowMo: SLOW_MS, args: [ALONE] };
  try {
    return await chromium.launch({ ...options, channel: "chromium" });
  } catch {
    return chromium.launch(options);
  }
}

export const DESKTOP = { viewport: { width: 1280, height: 800 } };
export const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
/**
 * The language every major item's browser asks for: the page follows the browser while nothing is stored, and every
 * context starts with an empty storage. The one pin of the suite; only a `look` with its own `locale` (major item 18)
 * gets another.
 */
export const LOCALE = "zh-TW";

/**
 * Runs fn(page, context) in a context that records its first page from start to end; returns the .webm path and what
 * went wrong on the page. Pages opened later are recorded too; the caller removes those files.
 */
export async function withRecordedContext(browser, videoDir, look, fn) {
  fs.mkdirSync(videoDir, { recursive: true });
  const { viewport } = look;
  const context = await browser.newContext({
    ...look,
    locale: look.locale ?? LOCALE,
    timezoneId: "Asia/Taipei",
    acceptDownloads: true,
    permissions: ["clipboard-read", "clipboard-write", "notifications"],
    // The size of the viewport: a larger one is not filled, the page stays in its corner. video.mjs enlarges a phone's.
    recordVideo: { dir: videoDir, size: viewport },
  });
  context.setDefaultTimeout(10_000);
  await context.addInitScript(recordSaid);
  const page = await context.newPage();
  const startedAt = Date.now();
  const video = page.video();
  watch(page);
  try {
    await fn(page, context, startedAt);
  } finally {
    await context.close(); // writes the .webm
  }
  return video ? await video.path() : null;
}

/**
 * What the page's live region says, one after the other: a later announcement (the to-do count of another item's
 * doing, say) replaces the text, but not this record of it. Read by heard().
 */
function recordSaid() {
  window.__said = [];
  // Every time the line "the connection is lost" came up, however briefly. Read by lostConnection().
  window.__lost = 0;
  let last = "";
  let broken = false;
  new MutationObserver(() => {
    // Untrimmed: the page repeats a text by adding a no-break space, and that is an announcement of its own.
    const text = [...document.querySelectorAll("[aria-live=polite]")].map((region) => region.textContent).filter((said) => said.trim()).at(-1) ?? "";
    if (text !== last) {
      last = text;
      if (text) window.__said.push(text.trim());
    }
    const now = !!document.querySelector("p.broken");
    if (now && !broken) window.__lost += 1;
    broken = now;
  }).observe(document, { subtree: true, childList: true, characterData: true });
}

/**
 * Another person's own browser beside the recorded one: its own cookies and storage, so somebody else can be signed
 * in there at the same time. Not recorded; what its page shows is asserted like the recorded one's. `close()` it.
 */
export async function secondBrowser(page, { locale = LOCALE, viewport = DESKTOP.viewport } = {}) {
  const context = await page.context().browser().newContext({ viewport, locale, timezoneId: "Asia/Taipei" });
  context.setDefaultTimeout(10_000);
  await context.addInitScript(recordSaid);
  const other = await context.newPage();
  watch(other);
  return { page: other, context, close: () => context.close().catch(() => {}) };
}

/** The one other host the page may ask, and only after a press on play: the video of the help page. */
const PLAYER = "https://www.youtube-nocookie.com/embed/";

/**
 * YouTube's player, answered here with an empty page until the sub-item ends: `page.film` lists what was asked of it and
 * with which `Referer`. A sub-item that has not called this fails on such a request, as on one to any other host; one that
 * has compares `page.film`, before the press ([]) and after it.
 */
export async function filmStandIn(page) {
  page.film = [];
  await page.route(`${PLAYER}**`, async (route) => {
    page.film.push({ url: route.request().url(), referer: await route.request().headerValue("referer") });
    await route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="en"><title>film</title><body></body></html>' });
  });
}
async function filmStandInEnds(page) {
  if (page.film) await page.unroute(`${PLAYER}**`).catch(() => {});
  page.film = null;
}

/** What one press on play asks: video `id`, the player's own words in the page's language, the film's subtitles in its
    own; and the address of this site, without which YouTube plays nothing, but no path. */
export const filmAsked = ({ id, page, film }) => ({
  url: `${PLAYER}${id}?autoplay=1&playsinline=1&rel=0&hl=${page}&cc_load_policy=1&cc_lang_pref=${film}`,
  referer: `${BASE_URL}/`,
});

/** Script errors, console errors and requests to other hosts: a sub-item fails when its page had one. */
export function watch(page) {
  page.problems = [];
  page.film = null;
  page.on("pageerror", (error) => page.problems.push(`page error: ${String(error.message ?? error).slice(0, 300)}`));
  page.on("console", (message) => {
    // A refused request is part of many sub-items; everything else (Vue warnings, the CSP) is a defect.
    if (!["error", "warning"].includes(message.type()) || message.text().startsWith("Failed to load resource")) return;
    page.problems.push(`console ${message.type()}: ${message.text().slice(0, 300)}`);
  });
  page.on("request", (request) => {
    const url = request.url();
    if (!/^(data|blob|about):/.test(url) && !url.startsWith(BASE_URL) && !(page.film && url.startsWith(PLAYER))) page.problems.push(`request to another host: ${url.slice(0, 200)}`);
  });
  if (DUMP_ANSWERS) page.on("response", dumpAnswer);
}

/**
 * E2E_DUMP_ANSWERS=<folder>, off by default: every JSON answer of /api that a page got, one line each in
 * <folder>/<process id>.jsonl as {method, path, status, body}. For holding what the live stack answers against the
 * page's own types (frontend/src/api/types.ts) with the backend's reader of them, tests/api/contract.py. A connect
 * code is a secret while it lasts: `[removed]` stands in its place.
 */
const DUMP_ANSWERS = process.env.E2E_DUMP_ANSWERS || "";
export const dumped = (entry) => JSON.stringify(entry, (key, value) => (key === "connect_code" ? "[removed]" : value));
function dumpAnswer(response) {
  const url = new URL(response.url());
  if (!url.pathname.startsWith("/api/") || url.pathname === "/api/events") return;
  const entry = { method: response.request().method(), path: url.pathname.slice(4), status: response.status() };
  const write = (body) => fs.appendFileSync(path.join(DUMP_ANSWERS, `${process.pid}.jsonl`), `${dumped({ ...entry, body })}\n`);
  // A 204 may still be labelled JSON: no body is no body. A body the page left before it came is no answer at all.
  if ((response.headers()["content-type"] ?? "").includes("json") && response.status() !== 204) response.json().then(write, () => {});
  else write(null);
}

export function makeSuite(page, startedAt, shotDir) {
  const results = [];
  async function test(spec, fn) {
    const t0 = Date.now();
    const entry = { id: spec.id, name: spec.name, pass: false, error: null, durationMs: 0, at: t0 - startedAt };
    page.problems.length = 0;
    await page.evaluate(() => window.__said && (window.__said.length = 0)).catch(() => {});
    let timer;
    try {
      const limit = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`took longer than ${spec.timeout ?? 90_000} ms`)), spec.timeout ?? 90_000);
      });
      await Promise.race([fn(), limit]);
      if (page.problems.length && !spec.allowProblems) throw new Error(`the page reported: ${[...new Set(page.problems)].join(" | ")}`);
      entry.pass = true;
    } catch (error) {
      entry.error = String((error && error.message) || error).replace(/\u001b\[[0-9;]*m/g, "");
      if (shotDir) await page.screenshot({ path: path.join(shotDir, `fail_${spec.id.replace(/\W/g, "_")}.png`) }).catch(() => {});
    } finally {
      clearTimeout(timer);
      await filmStandInEnds(page);
    }
    entry.durationMs = Date.now() - t0;
    results.push(entry);
    await page.waitForTimeout(BEAT_MS).catch(() => {});
    entry.until = Date.now() - startedAt;
  }
  return { test, results };
}

// --- the web API from Node ---

export class ApiFailure extends Error {
  constructor(method, route, status, body) {
    super(`${method} ${route}: HTTP ${status} ${JSON.stringify(body).slice(0, 300)}`);
    this.status = status;
    this.code = body?.error?.code ?? null;
    this.body = body;
  }
}

export class Web {
  constructor(cookie, email) {
    this.cookie = cookie;
    this.email = email;
    // An agent of this user takes its connect code from here (Agent.codeFor).
    const address = email.toLowerCase();
    SESSIONS.set(address, [this, ...(SESSIONS.get(address) ?? [])]);
  }

  /** The development sign-in (plan section 2.3). Each one counts against 60 per ten minutes and address. `base`: for the
   *  runner, which loads this file before it knows where the stack is. */
  static async signIn(email, base = BASE_URL) {
    const answer = await fetch(`${base}/api/auth/dev`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-anser": "1" },
      body: JSON.stringify({ email }),
    });
    const cookie = (answer.headers.getSetCookie?.() ?? []).map((line) => line.split(";")[0]).find((pair) => pair.startsWith(`${COOKIE}=`));
    if (answer.status !== 204 || !cookie) throw new Error(`development sign-in of ${email}: HTTP ${answer.status} ${(await answer.text()).slice(0, 200)}`);
    return new Web(cookie.slice(COOKIE.length + 1), email);
  }

  /** `{ status, body, headers }`, whatever the status. */
  async raw(method, route, body, more = {}) {
    const headers = { accept: "application/json", cookie: `${COOKIE}=${this.cookie}`, ...more };
    if (method !== "GET") headers["x-anser"] = "1";
    if (body !== undefined) headers["content-type"] = "application/json";
    const answer = await fetch(`${BASE_URL}/api${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
    const kind = answer.headers.get("content-type") ?? "";
    const data = kind.includes("json") ? await answer.json().catch(() => null) : Buffer.from(await answer.arrayBuffer());
    return { status: answer.status, body: data, headers: Object.fromEntries(answer.headers) };
  }

  async #ok(method, route, body) {
    const answer = await this.raw(method, route, body);
    if (answer.status >= 400) throw new ApiFailure(method, route, answer.status, answer.body);
    return answer.body;
  }
  get = (route) => this.#ok("GET", route);
  post = (route, body) => this.#ok("POST", route, body);
  put = (route, body) => this.#ok("PUT", route, body);
  patch = (route, body) => this.#ok("PATCH", route, body);
  delete = (route) => this.#ok("DELETE", route);

  /** The refusal `{ status, code, message }`; throws when the call went through. */
  async refused(method, route, body) {
    const answer = await this.raw(method, route, body);
    if (answer.status < 400) throw new Error(`${method} ${route} should have been refused, but answered ${answer.status}`);
    return { status: answer.status, code: answer.body?.error?.code, message: answer.body?.error?.message, body: answer.body };
  }

  /** Taps the agent's own code on its join card, or rejects it. */
  async approve(code) {
    const { items } = await this.get("/joins?status=pending");
    const join = items.find((item) => item.codes.includes(code));
    if (!join) throw new Error(`${this.email} has no waiting request with the code ${code}`);
    await this.post(`/joins/${join.id}/approve`, { code });
    return join;
  }
}

let adminSession = null;
/** The first administrator of the test stack. One session for the whole run: the parent signs in and hands it down. */
export async function admin() {
  if (!adminSession) adminSession = process.env.E2E_ADMIN_COOKIE ? new Web(process.env.E2E_ADMIN_COOKIE, ADMIN_EMAIL) : await Web.signIn(ADMIN_EMAIL);
  return adminSession;
}

/** Puts a user's session into the recorded page and opens `route` as a fresh page load. */
export async function signInAs(page, user, route = "/chats") {
  // Over the one that is there: a moment without any, and what the page still asks for sends it to the sign-in page,
  // in the middle of the load below.
  const context = page.context();
  await context.addCookies([{ name: COOKIE, value: user.web.cookie, url: BASE_URL, httpOnly: true, sameSite: "Lax" }]);
  await page.goto(BASE_URL + route, { waitUntil: "domcontentloaded" });
  await settled(page);
}

export async function signOut(page) {
  await page.context().clearCookies();
}

/**
 * Loaded, and nothing on the screen still says that it is reading. In any language: a wait for a text the page
 * never shows would pass at once and wait for nothing.
 */
export async function settled(page) {
  await page.waitForLoadState("load");
  await expect(page.getByText(/^(讀取中…|加载中…|Loading…)$/).locator("visible=true")).toHaveCount(0);
}

// --- the connect code of a user ---

export const CONNECT_CODE = /^cc_[2-9a-hjkmnp-z]{20}$/;

/**
 * `{ connect_code, expires_at, renew_after }` as the hub gives it now. Read before the page is opened: when a newer code
 * is due within `spare` seconds it waits for that one, so that what a sub-item compares does not change under it.
 */
export async function newestCode(user, spare = 20) {
  const now = await user.web.get("/connect/code");
  if (now.renew_after >= spare) return now;
  await sleep((now.renew_after + 1) * 1000);
  return user.web.get("/connect/code");
}

/** The row of the connect page that shows the code by itself. */
export const codeRow = (page) => page.locator("#connect-code");

/** Opens a folded part, unless it is open: `label` is its line, 「看整段話」 or 「自己動手設定」 on the connect page. */
export async function unfold(page, label) {
  const line = main(page).locator("summary").filter({ hasText: label });
  if (!(await line.evaluate((one) => one.parentElement.open))) await line.click();
  await expect(line.locator("xpath=..")).toHaveAttribute("open", "");
}

/** The "⋯" of one row, and what is chosen from it by its whole name. */
export const more = (row, entry) => row.getByRole("button", { name: `更多動作：${entry}`, exact: true });
/** What it holds, open or not. */
export const offered = (row) => row.locator("[role=menuitem]").evaluateAll((items) => items.map((item) => item.ariaLabel));
export async function choose(row, entry, name) {
  await more(row, entry).click();
  await row.getByRole("menuitem", { name, exact: true }).click();
}

/** 連線資訊 of an agent's pane, and one fact of the pane by the words that stand over it: 主機名稱 stands open, the others in there. */
export const runs = (page) => info(page).locator("details.fold");
export const fact = (page, label) => info(page).locator(".facts > div, .fact").filter({ has: page.locator(".tiny", { hasText: label }) });

/** A time of the hub as the page writes it, HH:MM in the browser's time zone (withRecordedContext). */
export const clockOf = (iso) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Taipei" }).format(new Date(iso));

// --- one major item's cast ---

const NAMES = { ana: "Ana", ben: "Ben", cho: "Cho", dee: "Dee", eli: "Eli", fay: "Fay", gus: "Gus", hal: "Hal" };

/**
 * Users, groups and agents of one major item. Their names carry the major's number and the run token, so that items
 * do not meet each other's data and a stack can be used twice.
 */
export function scenario(major) {
  const tag = `${major}${RUN}`;
  const agents = [];
  const closers = [];
  const made = {
    tag,
    email: (who) => `${who}.${tag}@example.com`,
    label: (text) => `${text} ${tag}`,
    /** An e-mail domain of this item, for the approved domains. Every account of the suite is at example.com, so no
        listed domain lets another item's account in. */
    domain: (sub = "") => `${sub}${sub ? "." : ""}d${tag}.example.org`,

    /** An account an administrator approved beforehand, signed in. `raw`: not approved, as a stranger arrives. */
    async user(who, { admin: isAdmin = false, raw = false } = {}) {
      const email = made.email(who);
      const name = `${NAMES[who] ?? who} ${tag}`;
      if (!raw) await (await admin()).post("/admin/users", { email, display_name: name, is_admin: isAdmin });
      const web = await Web.signIn(email);
      const me = await web.get("/me");
      return { who, email, name: me.display_name, id: me.id, web, isAdmin };
    },

    /** The first administrator as one of the cast: the session of the whole run, so no sign-in (plan 2.3). */
    async first() {
      const web = await admin();
      const me = await web.get("/me");
      return { who: "admin", email: me.email, name: me.display_name, id: me.id, web, isAdmin: true };
    },

    /** Private, with the `people` its owner invites, or `open` to everybody. */
    async group(user, name, { people = [], open = false } = {}) {
      const group = await user.web.post("/groups", { name: made.label(name) });
      for (const person of people) await user.web.post(`/groups/${group.id}/people`, { email: person.email });
      if (open) await user.web.patch(`/groups/${group.id}`, { public: true });
      return group;
    },

    agent(brand = "claude", options = {}) {
      const agent = new Agent({ base: BASE_URL, brand, ...options });
      agents.push(agent);
      return agent;
    },

    /** An agent whose calls come from inside the web container: another address than the browser's. */
    agentFromElsewhere(brand = "claude") {
      return made.agent(brand, { inside: insideOf(SERVICES_SH, "web") });
    },

    /** Joins and is approved by its user's tap on the right code, through the API: for setup, not for what is under test. */
    async member(user, group, name, brand = "claude") {
      const agent = made.agent(brand);
      await agent.join(group.id, user.email, made.label(name));
      await user.web.approve(agent.code);
      // The approval reaches the agent as a system message; nothing of it is left for the sub-items.
      await agent.receive((message) => message.kind === "system", { what: "the approval notice" });
      return agent;
    },

    /** A public agent that runs without a session, made by the administrator. */
    async standing(name, brand = "hermes") {
      const created = await (await admin()).post("/admin/standing-agents", { name: made.label(name), brand, public: true });
      const agent = made.agent("hermes", { key: created.agent_key });
      agent.id = created.id;
      agent.name = created.name;
      return agent;
    },

    later(close) {
      closers.push(close);
    },

    async end() {
      for (const agent of agents) agent.close();
      for (const close of closers) await Promise.resolve(close()).catch(() => {});
    },
  };
  return made;
}

// --- behind the product: only what no screen, tool or setting can bring about in minutes (plan section 7) ---

async function sql(statement) {
  const { stdout } = await run("bash", [SERVICES_SH, "sql", statement], { maxBuffer: 4 * 1024 * 1024 });
  return stdout.trim();
}
const quoted = (text) => `'${String(text).replace(/'/g, "''")}'`;

/** The host's own statements, run as its backup job runs them (deploy/backup_hub.sql says what each takes). */
async function hostSays(what, values = {}) {
  const given = Object.entries({ do: what, ...values }).flatMap(([name, value]) => ["-v", `${name}=${value}`]);
  const psql = run("bash", [SERVICES_SH, "exec", "db", "psql", "-qX", "-U", "anser", "-d", "anser", ...given]);
  psql.child.stdin.end(fs.readFileSync(path.join(ROOT, "deploy", "backup_hub.sql")));
  return (await psql).stdout.split("\n")[0].split("\t");
}
/** The fields of one line of the host. */
const told = (...fields) => fields.map((field) => ({ true: "t", false: "f", null: "-", undefined: "-" })[field] ?? String(field)).join("\t");
const seconds = (ms) => (ms == null ? null : Math.floor(ms / 1000));
/** What the host reads of the settings: who asked for a backup and when, and the mark of the last change. */
async function standing() {
  const read = await hostSays("settings");
  const [asked, asked_by, changed] = read.slice(8, 11).map((field) => (field === "-" ? null : field));
  return { asked, asked_by, changed };
}

export const hook = {
  sql,
  /** As if the person had taken over a picture, one pixel in size: its address under /api. */
  async picture(email) {
    const name = randomUUID().replaceAll("-", "");
    const image = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64").toString("hex");
    await sql(`INSERT INTO user_pictures (user_id, image) SELECT id, decode('${image}', 'hex') FROM users WHERE email = ${quoted(email)}`);
    await sql(`UPDATE users SET picture = '${name}', picture_from = 'microsoft' WHERE email = ${quoted(email)}`);
    return `/pictures/${name}`;
  },
  /** As if the agent had been silent for that long: its own row, the way a silent agent's looks. */
  silent: (agentId, hours = 2) =>
    sql(`UPDATE agents SET last_seen_at = now() - interval '${Number(hours)} hours', listen_until = NULL WHERE public_id = ${quoted(agentId)} RETURNING public_id`),
  /** As if the file's time were up: the sweeper then removes the bytes as it does every time. */
  fileTimeUp: (fileId) => sql(`UPDATE files SET expires_at = now() - interval '1 minute' WHERE public_id = ${quoted(fileId)} AND state = 'ready' RETURNING public_id`),
  /** As if half an hour (one window of the connect code) had passed since the user copied a text, `windows` times.
      Whole windows only: by anything else the outcome would hang on when the code was read. */
  connectCodeAged: (email, windows = 1) =>
    sql(`UPDATE users SET connect_from = connect_from - interval '${Number(windows) * 30} minutes' WHERE email = ${quoted(email)} RETURNING email`),
  /**
   * The backup job of the host looked around just now. `targets`: its destinations as `GET /admin/backup` words them (`key` as
   * `public_key`, `limited`), each with its `generations` (`made_at` in ms). `next`, `waiting`: ms. `taken`: it works with
   * the settings of now.
   */
  async backupHost({ targets = [], next = null, waiting = null, offset = "+08:00", taken = true } = {}) {
    const changed = taken ? (await standing()).changed : null;
    const lines = targets.map((t) => told(t.name, t.kind, t.place, t.mounted_from, t.usable ?? true, t.encrypted_to, t.hard_links ?? true, t.same_disk ?? false, t.public_key, t.limited, t.free, seconds(Date.now()), t.missing ?? 0));
    const kept = targets.flatMap((t) => (t.generations ?? []).map((g) => told(t.name, g.name, seconds(g.made_at), g.kind ?? "scheduled", g.bytes ?? 50_000_000, g.added ?? 2_000_000, "1a2b3c4", g.trial, g.damaged ?? false)));
    await hostSays("seen", { changed: told(changed), offset, next: told(seconds(next)), waiting: told(seconds(waiting)), targets: lines.join("\n"), generations: kept.join("\n") });
  },
  /** One run in the host's journal, over the one with the same `id`; times in ms. `answers`: it is what somebody asked for. Returns the id. */
  async backupRun({ id = randomUUID(), kind = "scheduled", state = "done", target = "here", started_at = Date.now(), ended_at = started_at + 60_000, answers = false, ...more } = {}) {
    const now = answers ? await standing() : {};
    const ended = state === "running" ? null : seconds(ended_at);
    const line = told(id, answers ? "manual" : kind, state, target, more.generation, seconds(started_at), ended, more.bytes, more.added, more.mended, more.problem, more.asked_by ?? now.asked_by, more.detail);
    await hostSays("runs", { fresh: "f", asked: told(now.asked), lines: line });
    return id;
  },
  /** As if the host had said nothing since. */
  backupSilent: (minutes) => sql(`UPDATE ops_status SET at = now() - interval '${Number(minutes)} minutes' WHERE name = 'backup_host' RETURNING name`),
  /** As on a new installation: nothing set, no run, and a host that never said anything. */
  noBackups: () => sql("WITH a AS (DELETE FROM backup_runs), b AS (DELETE FROM backup_settings) DELETE FROM ops_status WHERE name = 'backup_host'"),
  /** As if the time of a request to bring in agents were up: to press for it, or, after the press, to join. */
  inviteTimeUp: (inviteId) => sql(`UPDATE invite_requests SET expires_at = now() - interval '1 second' WHERE id = ${quoted(inviteId)} RETURNING id`),
  service: (action, name) => run("bash", [SERVICES_SH, action, name]),
};

// --- the app's parts ---

// rail, composer and say find their part in any language of the page: they bring a sub-item to a screen and assert
// no wording. What a part is called is asserted where it is under test.
export const rail = (page) => page.getByRole("navigation", { name: /^(主選單|主菜单|Main menu)$/ });
export const list = (page) => page.locator(".pane.list");
export const main = (page) => page.locator("main");
export const info = (page) => page.locator(".pane.info");
export const bubble = (page, text) => main(page).locator("article").filter({ hasText: text });
/** The menu of a message, opened as a hand does it: the right mouse button, on a touch screen a finger that stays. */
export async function messageMenu(page, message, { touch = false } = {}) {
  const [menu, on] = [page.locator(".message-menu"), message.locator("time").last()];
  await on.scrollIntoViewIfNeeded();
  if (touch) {
    const box = await on.boundingBox();
    const finger = await page.context().newCDPSession(page);
    await finger.send("Input.synthesizeTapGesture", { x: Math.round(box.x + 6), y: Math.round(box.y + box.height / 2), duration: 700, gestureSourceType: "touch" });
    await finger.detach();
  } else await on.click({ button: "right" });
  await expect(menu).toBeVisible();
  return menu;
}
export const composer = (page) => page.getByRole("form", { name: /^(傳送訊息|发送消息|Send a message)$/ });
/** Ionic keeps the dialog role on a shadow-DOM wrapper; its content is slotted, so it is found through the host. */
export const dialog = (page) => page.locator("ion-modal:visible");
export const toast = (page, text) => page.locator("ion-toast").filter({ hasText: text });

/** A file to choose as a group's picture: red and green above, blue and yellow below, with a note in it that must not travel. */
export function quarters(width = 1200, height = 900) {
  const chunk = (kind, body) => {
    const head = Buffer.concat([Buffer.from(kind, "latin1"), body]);
    const size = Buffer.alloc(4);
    const sum = Buffer.alloc(4);
    size.writeUInt32BE(body.length);
    sum.writeUInt32BE(zlib.crc32(head));
    return Buffer.concat([size, head, sum]);
  };
  const row = (left, right) => Buffer.from([0, ...Array.from({ length: width }, (_, x) => (x < width / 2 ? left : right)).flat()]);
  const [above, below] = [row([220, 30, 30], [30, 160, 60]), row([30, 60, 220], [240, 200, 20])];
  const size = Buffer.alloc(13);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  size.set([8, 2], 8);
  const rows = Buffer.concat(Array.from({ length: height }, (_, y) => (y < height / 2 ? above : below)));
  const parts = [chunk("IHDR", size), chunk("tEXt", Buffer.from("Comment\0SecretPlace")), chunk("IDAT", zlib.deflateSync(rows)), chunk("IEND", Buffer.alloc(0))];
  return { name: "IMG_0042.png", mimeType: "image/png", buffer: Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), ...parts]) };
}

/** The colours in the middle of the four quarters of a picture on the page, by name. */
export const quartersOf = (image) =>
  image.evaluate((shown) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(shown, 0, 0, 64, 64);
    const known = { red: [220, 30, 30], green: [30, 160, 60], blue: [30, 60, 220], yellow: [240, 200, 20] };
    return [[16, 16], [48, 16], [16, 48], [48, 48]].map(([x, y]) => {
      const seen = context.getImageData(x, y, 1, 1).data;
      return Object.keys(known).find((name) => Math.hypot(...known[name].map((value, i) => value - seen[i])) < 40) ?? `rgb(${seen.slice(0, 3)})`;
    });
  });

/** A select or input by the words its label starts with. A label's name also holds its options' texts, so a plain search by label finds too many. */
export const field = (scope, label) =>
  scope
    .locator("label")
    .filter({ hasText: new RegExp(`^\\s*${label}`) })
    .locator("select, input, textarea")
    .first();

/** The page's live region said this since the sub-item began (or since the page loaded), whatever it says now. */
export async function heard(page, text) {
  const fits = (said) => (text instanceof RegExp ? text.test(said) : said === text);
  await eventually(
    async () => {
      const said = await page.evaluate(() => window.__said ?? []);
      if (!said.some(fits)) throw new Error(`the live region did not say ${text}; it said: ${JSON.stringify(said.slice(-5))}`);
    },
    { timeout: 6000, every: 150 },
  );
}

/** Everything the live region said since the page loaded, in order. */
export const said = (page) => page.evaluate(() => window.__said ?? []);

/** How often this page load showed the line that the connection is lost, however briefly. */
export const lostConnection = (page) => page.evaluate(() => window.__lost ?? 0);

/** The announcement above the conversation. */
export const strip = (page) => main(page).getByRole("region", { name: /^(群組公告|Group announcement)$/ });

/** Writes in the open conversation and sends with the button. */
export async function say(page, text) {
  const form = composer(page);
  await form.getByRole("textbox").fill(text);
  await form.getByRole("button", { name: /^(廣播|傳送|广播|发送|Broadcast|Send)$/ }).click();
}

// Chinese as the catalogues write it: Han characters, their punctuation, full-width forms.
const CHINESE = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/;

/**
 * Every text a person reads or hears on the screen as it is now: what is drawn, and the labels, titles and
 * placeholders of what is drawn. `skip`: a CSS selector of parts that hold other people's data.
 */
export async function shownTexts(page, skip = "") {
  return page.evaluate((skip) => {
    const found = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
      if (!element || (skip && element.closest(skip)) || element.closest("script, style, noscript")) continue;
      if (node.nodeType === Node.TEXT_NODE) {
        // A name of a language stands in its own language on purpose.
        if (node.textContent.trim() && !element.closest("[lang]:not(html)")) found.push(node.textContent.trim());
        continue;
      }
      for (const name of ["aria-label", "title", "placeholder", "alt"]) if (node.getAttribute(name)?.trim()) found.push(node.getAttribute(name).trim());
    }
    return [document.title, ...found];
  }, skip);
}

/**
 * The texts on an English screen that are Chinese. This suite's own data is ASCII, so each one is a text the page
 * failed to word in English, or a sentence that came from the server. `skip`: parts that show other items' data.
 */
export async function foreign(page, skip = "") {
  return (await shownTexts(page, skip)).filter((text) => CHINESE.test(text));
}
export async function noChinese(page, skip = "") {
  equal(await foreign(page, skip), [], `texts on an English screen that are Chinese (${page.url().replace(BASE_URL, "")})`);
}

/** Characters of Traditional writing alone, as `npm run check:i18n` knows them. */
const TRADITIONAL = new Set(JSON.parse(fs.readFileSync(new URL("../../../../../frontend/scripts/writing.json", import.meta.url), "utf8")).traditional);
/** The texts on a zh-CN screen that hold one: this suite's own data there is ASCII or Simplified. */
export async function noTraditional(page, skip = "") {
  const found = (await shownTexts(page, skip)).filter((text) => [...text].some((letter) => TRADITIONAL.has(letter)));
  equal(found, [], `texts on a zh-CN screen in Traditional characters (${page.url().replace(BASE_URL, "")})`);
}

/** What a request of the page itself answers: for the status behind what the screen shows. */
export async function fetchInPage(page, method, route, body) {
  return page.evaluate(
    async ({ method, route, body }) => {
      const headers = { accept: "application/json" };
      if (method !== "GET") headers["x-anser"] = "1";
      if (body !== undefined) headers["content-type"] = "application/json";
      const answer = await fetch(`/api${route}`, { method, headers, credentials: "same-origin", body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await answer.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = text.slice(0, 200);
      }
      return { status: answer.status, body: data, headers: Object.fromEntries(answer.headers) };
    },
    { method, route, body },
  );
}

/** The logos inside `scope`: the product's mark beside its name, without one of its own; above it the installation's, as `/brand/brand.json` of this
    stack says, or none. All loaded. */
export async function expectLogos(scope, name) {
  const drawn = (img) => img.evaluate((el) => ({ loaded: el.complete && el.naturalWidth > 0, name: el.alt, width: el.getBoundingClientRect().width }));
  const [product, own] = [scope.locator(".product"), scope.locator("img.logo")];
  await expect(product).toHaveText(name);
  await expect.poll(async () => (await drawn(product.locator("img"))).loaded).toBe(true);
  equal(await product.getByRole("img").count(), 0, "pictures with a name in the product's logo");
  const told = await (await (scope.page?.() ?? scope).request.get(`${BASE_URL}/brand/brand.json`)).json();
  await expect(own).toHaveCount(told.logo ? 1 : 0);
  if (!told.logo) return;
  await expect.poll(async () => (await drawn(own)).loaded).toBe(true);
  equal(await drawn(own), { loaded: true, name: told.name, width: told.width }, "the installation's logo");
}

/** No part of the page is wider than the window (the phone items). */
export async function sideways(page) {
  return page.evaluate(() => {
    const found = [];
    const width = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > width + 1) found.push(`the page scrolls sideways: ${document.documentElement.scrollWidth} > ${width}`);
    for (const el of document.querySelectorAll("button, a, input, select, textarea, h1, h2, h3, p, strong")) {
      if (!el.getClientRects().length || getComputedStyle(el).visibility === "hidden" || el.closest(".sr-only, .skip")) continue;
      const box = el.getBoundingClientRect();
      if (box.right > width + 1 || box.left < -1) found.push(`${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 30)}" reaches from ${Math.round(box.left)} to ${Math.round(box.right)}`);
    }
    return found;
  });
}
