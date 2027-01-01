// Runner of the web end-to-end test (doc/architecture.md section 14; spec doc/e2e_test_plan.md).
//
//   1. find scripts/tests/NN_*.mjs (one file = one major item) and hold their sub-items against the plan
//   2. services.sh ensure: the Compose stack built from the files as they are
//   3. OUT = <repo>/e2e_test/<UTC>_<version>/
//   4. each major item in a process of its own: headless Chromium, one continuous recording, its sub-items in order
//   5. .webm -> HEVC .mp4 (tag hvc1), checked with ffprobe, .webm removed; report.md rewritten after every major item
//   6. a complete run removes the videos of old runs (lib/kept.mjs)
//   7. services.sh cleanup, also after an error or Ctrl-C
//
//   node run_e2e.mjs [--only 03,07] [--jobs N] [--list] [--check]
//
// E2E_KEEP=1 leaves the stack up; E2E_JOBS, E2E_BEAT_MS, E2E_HEVC_ENCODER: see ../SKILL.md.
"use strict";

import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const SERVICES_SH = path.join(HERE, "services.sh");
const TESTS_DIR = path.join(HERE, "tests");
const ROOT = path.resolve(HERE, "../../../..");
const PLAN = path.join(ROOT, "doc", "e2e_test_plan.md");
const MAJOR_LIMIT_MS = 15 * 60 * 1000;
// The hub takes this many sign-in attempts per ten minutes and address (backend/app/api/auth.py), and every sign-in
// of a run comes from one address.
const SIGN_IN_LIMIT = 60;

/** For the hub's count of sign-ins, before every major item (plan 2.3). In one statement: those of an item that runs are counted once. */
function passTenMinutes(meta) {
  try {
    const gone = "WITH gone AS (DELETE FROM rate_events WHERE bucket LIKE 'login:%' RETURNING 1) SELECT count(*) FROM gone";
    const made = Number(execFileSync("bash", [SERVICES_SH, "sql", gone], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
    meta.signIns = { all: (meta.signIns?.all ?? 0) + made, most: Math.max(meta.signIns?.most ?? 0, made) };
  } catch (error) {
    console.log(`The sign-ins so far still count: ${String(error.message).split("\n")[0]}`);
  }
}

const utcStamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
const lib = (name) => import(pathToFileURL(path.join(HERE, "lib", name)).href);

function fmtMs(ms) {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  return `${Math.floor(s / 60)}m ${(s - Math.floor(s / 60) * 60).toFixed(1)}s`;
}
const clockAt = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`;
const cell = (text) => String(text ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

function git(...args) {
  try {
    return execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}
function snapshot(name) {
  try {
    return execFileSync(path.join(ROOT, "deploy", "snapshot.sh"), [name], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return name === "version" ? git("rev-parse", "--short", "HEAD") || "nogit" : "";
  }
}

async function loadModules(only) {
  const files = fs.readdirSync(TESTS_DIR).filter((name) => /^\d\d_.*\.mjs$/.test(name)).sort();
  const mods = [];
  for (const name of files) {
    const file = path.join(TESTS_DIR, name);
    const mod = (await import(pathToFileURL(file).href)).default;
    if (!mod || !Array.isArray(mod.tests)) throw new Error(`${name} does not export { id, name, video, tests }`);
    if (!name.startsWith(`${mod.id}_`) || mod.video !== name.replace(/\.mjs$/, ".mp4")) throw new Error(`${name}: id and video must follow the file name (NN_<slug>)`);
    mods.push({ file, id: mod.id, name: mod.name, video: mod.video, exclusive: !!mod.exclusive, last: !!mod.last, locale: mod.look?.locale ?? null, tests: mod.tests.map((test) => ({ id: test.id, name: test.name })) });
  }
  return only ? mods.filter((mod) => only.includes(mod.id)) : mods;
}

/** The plan is the spec: a sub-item exists in both places under the same number, or the run does not start. */
function againstPlan(mods, complete) {
  if (!fs.existsSync(PLAN)) return [`${path.relative(ROOT, PLAN)} is missing`];
  const text = fs.readFileSync(PLAN, "utf8");
  const planned = new Map();
  for (const match of text.matchAll(/^#### (\d+\.\d+) +(.+)$/gm)) planned.set(match[1], match[2].trim());
  const retired = new Set([...text.matchAll(/^#### (\d+\.\d+) .*\(retired\b/gm)].map((match) => match[1]));
  const problems = [];
  const seen = new Set();
  for (const mod of mods) {
    for (const test of mod.tests) {
      if (!/^\d+\.\d+$/.test(test.id ?? "")) problems.push(`${mod.id}: a sub-item has no number ("${test.name}")`);
      else if (Number(test.id.split(".")[0]) !== Number(mod.id)) problems.push(`${test.id} stands in major item ${mod.id}`);
      else if (seen.has(test.id)) problems.push(`${test.id} is there twice`);
      else if (!planned.has(test.id)) problems.push(`${test.id} "${test.name}" is not in the plan`);
      else if (retired.has(test.id)) problems.push(`${test.id} is retired in the plan but still has a test`);
      seen.add(test.id);
    }
  }
  if (complete) for (const id of planned.keys()) if (!seen.has(id) && !retired.has(id)) problems.push(`${id} "${planned.get(id)}" is in the plan but has no test`);
  return problems;
}

function writeReport(outDir, meta, sections, planned, totalMs, done) {
  const L = [];
  const rows = [];
  let passAll = 0;
  let totalAll = 0;
  const body = [];
  for (const mod of planned) {
    const section = sections.get(mod.id);
    const results = section?.results ?? [];
    const pass = results.filter((result) => result.pass).length;
    passAll += pass;
    totalAll += mod.tests.length;
    body.push(`## ${mod.id} ${mod.name}`, "");
    if (!section) {
      body.push(`- Sub-total: **0 / ${mod.tests.length}** passed (this major item ${done ? "never started" : "has not run yet"})`, "");
      body.push("| Sub-item | Result | Duration | In the video at | Detail |", "|---|---|---:|---:|---|");
      for (const test of mod.tests) body.push(`| ${test.id} ${cell(test.name)} | NOT RUN | - | - | |`);
      body.push("");
      rows.push(`| ${mod.id} ${cell(mod.name)} | 0 / ${mod.tests.length} | - | not run |`);
      continue;
    }
    const video = section.video;
    const facts = video.facts ? ` (${video.facts.codec}/${video.facts.tag}, ${video.facts.width}x${video.facts.height}, ${fmtMs(video.facts.duration * 1000)}, ${video.facts.chapters} chapters)` : "";
    body.push(`- Video: \`${mod.video}\`${facts}${video.note ? ` - ${video.note}` : ""}`);
    if (mod.locale) body.push(`- Language of the browser: ${mod.locale} (every other major item: ${meta.locale})`);
    body.push(`- Duration: ${fmtMs(section.durationMs)}`);
    body.push(`- Sub-total: **${pass} / ${mod.tests.length}** passed`, "");
    if (section.fatal) body.push(`> FATAL: ${cell(section.fatal)}`, "");
    body.push("| Sub-item | Result | Duration | In the video at | Detail |", "|---|---|---:|---:|---|");
    for (const test of mod.tests) {
      const result = results.find((one) => one.id === test.id);
      if (!result) body.push(`| ${test.id} ${cell(test.name)} | NOT RUN | - | - | the major item stopped before it |`);
      else body.push(`| ${test.id} ${cell(test.name)} | ${result.pass ? "PASS" : "FAIL"} | ${fmtMs(result.durationMs)} | ${clockAt(result.at)} | ${cell(result.error ?? "").slice(0, 400)} |`);
    }
    body.push("");
    rows.push(`| ${mod.id} ${cell(mod.name)} | ${pass} / ${mod.tests.length} | ${fmtMs(section.durationMs)} | \`${mod.video}\`${video.facts ? "" : " (missing)"} |`);
  }
  const failed = totalAll - passAll;
  L.push("# Anser web end-to-end test report", "");
  L.push(`- **UTC time:** ${meta.utc}`);
  L.push(`- **Version:** \`${meta.version}\`${meta.version.endsWith("-dirty") ? " (the files differ from that commit)" : ""}, snapshot \`${meta.snapshot || "unknown"}\``);
  const database = meta.fresh ? "a new, empty database" : "the database of an earlier run (a kept stack)";
  L.push(`- **Stack:** ${meta.url}, Compose project \`${meta.project}\`, images built from these files, ${database}, development sign-in`);
  L.push(`- **Browser:** ${meta.browser}, language ${meta.locale}${meta.others ? ` (${meta.others})` : ""}`);
  if (meta.signIns) L.push(`- **Sign-ins:** ${meta.signIns.all}; at most ${meta.signIns.most} from one major item's start to the next one's, of the ${SIGN_IN_LIMIT} the hub takes per ten minutes and address`);
  L.push(`- **Video:** HEVC (\`${meta.encoder}\`), tag \`hvc1\`, in \`e2e_test/${path.basename(outDir)}/\` on the machine that ran it (not in git)`);
  L.push(`- **Scope:** ${meta.only ? `only major item(s) ${meta.only.join(", ")}` : "all major items"}; plan \`doc/e2e_test_plan.md\``);
  L.push(`- **Total elapsed:** ${fmtMs(totalMs)}${done ? "" : " (the run has not finished)"}`);
  L.push(`- **Result:** ${passAll} / ${totalAll} sub-items passed${failed ? `, **${failed} did not**` : ""}${done ? "" : " so far"}`, "");
  L.push("| Major item | Passed | Duration | Video |", "|---|---:|---:|---|", ...rows, "");
  L.push(...body);
  L.push("---", "", `## Overall: ${passAll} / ${totalAll} sub-items passed (total ${fmtMs(totalMs)})${done ? "" : " - RUN DID NOT FINISH"}`, "");
  fs.writeFileSync(path.join(outDir, "report.md"), L.join("\n"));
  return { passAll, totalAll };
}

// ---------- one major item, in this process ----------

async function childMain(moduleFile, recDir, resultPath, outDir) {
  const { launchBrowser, withRecordedContext, makeSuite, watch, DESKTOP } = await lib("harness.mjs");
  const mod = (await import(pathToFileURL(moduleFile).href)).default;
  let results = [];
  let webm = null;
  let fatal = null;
  const persist = () => {
    try {
      fs.writeFileSync(resultPath, JSON.stringify({ results, webm, fatal }));
    } catch {
      // The parent says that there was no result.
    }
  };
  process.on("uncaughtException", (error) => {
    fatal = `uncaught: ${error.message}`;
    persist();
    process.exit(3);
  });
  process.on("unhandledRejection", (error) => {
    fatal = `unhandled: ${(error && error.message) || error}`;
    persist();
    process.exit(3);
  });
  try {
    // Off camera: users, groups and agents the sub-items start from.
    if (typeof mod.setup === "function") {
      console.log("  setup");
      await mod.setup();
    }
    const browser = await launchBrowser();
    try {
      webm = await withRecordedContext(browser, recDir, mod.look ?? DESKTOP, async (page, context, startedAt) => {
        let current = page;
        let suite = makeSuite(current, startedAt, outDir);
        results = suite.results;
        for (const test of mod.tests) {
          console.log(`  ${test.id} ${test.name}`);
          await suite.test(test, () => test.fn(current, context));
          const last = results.at(-1);
          console.log(`    ${last.pass ? "PASS" : `FAIL: ${last.error}`}`);
          persist();
          // A crashed renderer takes the page with it, not the browser: the rest goes on in a new one.
          if (!last.pass && /Target crashed|Page crashed|Target closed|has been closed/i.test(last.error ?? "")) {
            await current.close({ runBeforeUnload: false }).catch(() => {});
            current = await context.newPage();
            watch(current);
            const next = makeSuite(current, startedAt, outDir);
            next.results.push(...results);
            results = next.results;
            suite = next;
          }
        }
      });
    } finally {
      await browser.close().catch(() => {});
    }
  } catch (error) {
    fatal = error.stack?.split("\n").slice(0, 3).join(" ") ?? String(error);
  } finally {
    if (typeof mod.teardown === "function") await Promise.resolve(mod.teardown()).catch((error) => console.error("  teardown:", error.message));
  }
  persist();
  process.exit(fatal ? 2 : 0);
}

// ---------- the whole run ----------

function runChild(mod, outDir, env) {
  return new Promise((resolve) => {
    const started = Date.now();
    const recDir = path.join(outDir, `.rec_${mod.id}`);
    const resultPath = path.join(outDir, `.result_${mod.id}.json`);
    const log = fs.createWriteStream(path.join(outDir, mod.video.replace(/\.mp4$/, ".log")));
    const child = spawn(process.execPath, [SELF, "--child", mod.file, "--rec", recDir, "--result", resultPath, "--out", outDir], { env, stdio: ["ignore", "pipe", "pipe"] });
    const tell = (chunk) => {
      log.write(chunk);
      for (const line of String(chunk).split("\n")) if (line.trim()) console.log(`[${mod.id}] ${line}`);
    };
    child.stdout.on("data", tell);
    child.stderr.on("data", tell);
    const timer = setTimeout(() => child.kill("SIGKILL"), MAJOR_LIMIT_MS);
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      log.end();
      let data = { results: [], webm: null, fatal: null };
      try {
        data = JSON.parse(fs.readFileSync(resultPath, "utf8"));
        fs.rmSync(resultPath, { force: true });
      } catch {
        data.fatal = `the major item's process left no result (exit ${status ?? "?"}${signal ? `, ${signal}` : ""})`;
      }
      if (!data.fatal && status !== 0) data.fatal = `the major item's process ended with ${status ?? signal}`;
      resolve({ ...data, recDir, durationMs: Date.now() - started });
    });
  });
}

async function convert(mod, outcome, outDir) {
  const { toHevc } = await lib("video.mjs");
  const video = { facts: null, note: "" };
  const recorded = fs.existsSync(outcome.recDir) ? fs.readdirSync(outcome.recDir).filter((name) => name.endsWith(".webm")).map((name) => path.join(outcome.recDir, name)) : [];
  // The page the sub-items ran on; a crashed process leaves it under another name.
  const first = outcome.webm && fs.existsSync(outcome.webm) ? outcome.webm : recorded.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0];
  if (!first) {
    video.note = "no recording";
    fs.rmSync(outcome.recDir, { recursive: true, force: true });
    return video;
  }
  try {
    video.facts = toHevc(first, path.join(outDir, mod.video), outcome.results);
    // Converted and checked: the .webm goes, with those of pages a sub-item opened beside the recorded one.
    fs.rmSync(outcome.recDir, { recursive: true, force: true });
  } catch (error) {
    video.note = `conversion failed: ${String(error.message).split("\n")[0].slice(0, 200)}; the .webm is kept in ${path.basename(outcome.recDir)}/`;
  }
  return video;
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
  if (argv.includes("--child")) return childMain(arg("--child"), arg("--rec"), arg("--result"), arg("--out"));

  const only = arg("--only")?.split(",").map((id) => id.padStart(2, "0")) ?? null;
  const jobs = Math.max(1, Number(arg("--jobs") ?? process.env.E2E_JOBS ?? 3));
  const mods = await loadModules(only);
  if (!mods.length) throw new Error(`no major item found in ${TESTS_DIR}${only ? ` for --only ${only}` : ""}`);
  if (argv.includes("--list")) {
    for (const mod of mods) {
      console.log(`${mod.id} ${mod.name}${mod.exclusive ? " (runs alone)" : ""}`);
      for (const test of mod.tests) console.log(`   ${test.id} ${test.name}`);
    }
    console.log(`${mods.length} major items, ${mods.reduce((sum, mod) => sum + mod.tests.length, 0)} sub-items`);
    return;
  }
  const mismatch = againstPlan(mods, !only);
  if (mismatch.length) {
    console.error(`doc/e2e_test_plan.md and scripts/tests/ do not agree:\n  ${mismatch.join("\n  ")}`);
    process.exit(2);
  }
  if (argv.includes("--check")) return console.log(`plan and tests agree: ${mods.reduce((sum, mod) => sum + mod.tests.length, 0)} sub-items in ${mods.length} major items`);

  const { beforeBrowsers } = await import(pathToFileURL(path.join(ROOT, "frontend", "scripts", "mac-browsers.ts")).href);
  beforeBrowsers(!only);

  const { encoder } = await lib("video.mjs");
  const hevc = encoder(); // before anything is started: without an encoder there is no evidence

  const logo = spawnSync(path.join(ROOT, "deploy", "private.sh"), ["brand"], { encoding: "utf8" });
  if (logo.status !== 0) { // the logo that has to be shown is not there
    console.error(logo.stderr?.trim() || logo.error);
    process.exit(1);
  }

  const utc = utcStamp();
  const version = snapshot("version");
  const outDir = path.join(ROOT, "e2e_test", `${utc}_${version}`);
  fs.mkdirSync(outDir, { recursive: true });
  const meta = { utc, version, snapshot: snapshot("snapshot"), only, encoder: hevc.name, url: "", project: "", browser: "", fresh: false, locale: "", others: "", signIns: null };
  const sections = new Map();
  const t0 = Date.now();
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      execFileSync("bash", [SERVICES_SH, "cleanup"], { stdio: "inherit" });
    } catch (error) {
      console.error("cleanup:", error.message);
    }
  };
  const finish = (done) => writeReport(outDir, meta, sections, mods, Date.now() - t0, done);
  process.on("SIGINT", () => {
    finish(false);
    cleanup();
    process.exit(130);
  });

  let total = { passAll: 0, totalAll: 0 };
  try {
    const told = execFileSync("bash", [SERVICES_SH, "ensure"], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    const fact = (name) => new RegExp(`^${name}=(.*)$`, "m").exec(told)?.[1] ?? "";
    meta.url = fact("url");
    meta.project = fact("project");
    meta.fresh = fact("fresh") === "1";

    const env = { ...process.env, E2E_BASE_URL: meta.url, E2E_ADMIN_EMAIL: fact("admin"), E2E_RUN: Date.now().toString(36).slice(-4) };
    Object.assign(process.env, env);
    const { Web, ADMIN_EMAIL, LOCALE, launchBrowser } = await lib("harness.mjs");
    meta.locale = LOCALE;
    meta.others = mods.filter((mod) => mod.locale).map((mod) => `major item ${mod.id}: ${mod.locale}`).join(", ");
    // One session of the first administrator for every major item: sign-ins are counted per address.
    env.E2E_ADMIN_COOKIE = (await Web.signIn(ADMIN_EMAIL, meta.url)).cookie;
    const browser = await launchBrowser();
    meta.browser = `Chromium ${browser.version()} headless (Playwright)`;
    await browser.close();
    finish(false);

    const queue = mods.filter((mod) => !mod.exclusive);
    const alone = mods.filter((mod) => mod.exclusive).sort((a, b) => a.last - b.last);
    const one = async (mod) => {
      passTenMinutes(meta);
      console.log(`\n=== ${mod.id} ${mod.name} (${mod.tests.length} sub-items) ===`);
      const outcome = await runChild(mod, outDir, env);
      const video = await convert(mod, outcome, outDir);
      sections.set(mod.id, { results: outcome.results, fatal: outcome.fatal, durationMs: outcome.durationMs, video });
      const pass = outcome.results.filter((result) => result.pass).length;
      console.log(`=== ${mod.id}: ${pass} / ${mod.tests.length} passed in ${fmtMs(outcome.durationMs)}${outcome.fatal ? `, FATAL: ${outcome.fatal}` : ""}${video.note ? `, video: ${video.note}` : ""}`);
      finish(false);
    };
    const worker = async () => {
      for (let mod = queue.shift(); mod; mod = queue.shift()) await one(mod);
    };
    await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, worker));
    // These stop or change what every other item needs; one that restarts the hub comes last.
    for (const mod of alone) await one(mod);
    passTenMinutes(meta);
    if (meta.signIns) console.log(`Sign-ins of this run: ${meta.signIns.all}, at most ${meta.signIns.most} of ${SIGN_IN_LIMIT} at a time`);
  } finally {
    total = finish(true);
    cleanup();
  }
  console.log(`\nReport: ${path.join(outDir, "report.md")}`);
  if (!only) {
    const { KEPT_RUNS, oldVideos } = await lib("kept.mjs");
    const old = oldVideos(path.dirname(outDir));
    for (const file of old) fs.rmSync(file, { force: true });
    if (old.length) console.log(`Removed ${old.length} videos of older runs; the newest ${KEPT_RUNS} complete runs keep theirs`);
  }
  console.log(`${total.passAll} / ${total.totalAll} sub-items passed`);
  process.exit(total.passAll === total.totalAll ? 0 : 1);
}

main().catch((error) => {
  console.error("FATAL:", error.stack || error.message);
  process.exit(1);
});
