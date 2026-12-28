// Major item 16 of doc/e2e_test_plan.md: the backend restarts under open pages and waiting agents. Nothing lives in
// its memory, so afterwards everybody is who they were.
//
// Runs alone and last: it stops the backend of the whole test stack, twice.
"use strict";

import { BASE_URL, assert, bubble, composer, equal, eventually, expect, hook, main, rail, scenario, signInAs, sleep } from "../lib/harness.mjs";

const s = scenario("16");
let ana;
let group;
let held; // a Codex agent: its wait is a call the hub holds
let task; // a Claude Code agent: its wait is a task that is polled
let pending; // the held agent's wait across the stop
let polled; // the task agent's wait across the stop and the start
const draft = `Written while the hub was away ${s.tag}`;
const missed = `Posted before your page was back ${s.tag}`;

const lost = (page) => page.getByRole("status").filter({ hasText: "連線中斷，正在重新連線。畫面可能不是最新的。" });
const health = async () => {
  try {
    return (await fetch(`${BASE_URL}/healthz`, { signal: AbortSignal.timeout(3000) })).status;
  } catch {
    return 0;
  }
};
async function backendUp() {
  await hook.service("start", "backend");
  await eventually(async () => equal(await health(), 200, "GET /healthz"), { timeout: 90_000, every: 1000 });
}

export default {
  id: "16",
  name: "A backend restart under open pages and waiting agents",
  video: "16_restart.mp4",
  exclusive: true,
  last: true,

  async setup() {
    ana = await s.user("ana");
    group = await s.group(ana, "Always on");
    held = await s.member(ana, group, "Holder", "codex");
    task = await s.member(ana, group, "Poller", "claude");
    for (const agent of [held, task]) await agent.drain();
  },
  async teardown() {
    await backendUp().catch(() => {}); // whatever happened, the stack is left running
    await s.end();
  },

  tests: [
    {
      id: "16.1",
      name: "The backend stops: held waits end with a notice to come back, the open page says that its connection is lost",
      timeout: 200_000,
      allowProblems: true, // requests fail while the backend is away: that is the item
      async fn(page) {
        await signInAs(page, ana, `/g/${group.id}`);
        await expect(composer(page)).toBeVisible();
        await page.evaluate(() => (window.__sameLoad = true));
        pending = held.wait({ timeout: 100_000 });
        polled = task.wait({ timeout: 240_000 }).catch((error) => ({ failed: String(error.message) }));
        await eventually(async () => equal((await ana.web.get(`/groups/${group.id}`)).members.map((member) => member.presence), ["listening", "listening"], "both agents wait"));
        await hook.service("stop", "backend");
        const ended = await pending;
        equal(ended.status, "hub_restarts", "how the held wait ended");
        assert(/restart/i.test(ended.next) && /wait 5 seconds/i.test(ended.next) && /same agent_key/i.test(ended.next), `the agent is told to wait and to come back with its key: ${ended.next}`);
        await expect(lost(page)).toBeVisible({ timeout: 30_000 });
        // The proxy answers for the backend: at once, or after the 5 s it tries to reach a container that is gone.
        const asked = Date.now();
        const answer = await fetch(`${BASE_URL}/api/me`, { signal: AbortSignal.timeout(30_000) });
        equal([answer.status, (await answer.json()).error.code, answer.headers.get("retry-after")], [503, "UNAVAILABLE", "10"], "an API call meanwhile");
        assert(Date.now() - asked < 8000, `the proxy answered for the backend within its few seconds to connect: ${Date.now() - asked} ms`);
      },
    },
    {
      id: "16.2",
      name: "Writing while it is away fails with a reason next to the box, and the text stays",
      timeout: 150_000,
      allowProblems: true,
      async fn(page) {
        await expect(lost(page)).toBeVisible();
        await composer(page).getByRole("textbox").fill(draft);
        await composer(page).getByRole("button", { name: "廣播" }).click();
        // The proxy answers for the backend, after 5 s at most.
        await expect(composer(page).getByRole("alert")).toHaveText("服務暫時無法使用，請稍後再試。", { timeout: 30_000 });
        await expect(composer(page).getByRole("textbox")).toHaveValue(draft);
        await expect(bubble(page, draft)).toHaveCount(0);
      },
    },
    {
      id: "16.3",
      name: "It is back: the page reconnects by itself, still signed in, shows what it missed and sends what was kept",
      timeout: 180_000,
      allowProblems: true,
      async fn(page, context) {
        // The page is kept off the network until something was written, so that it cannot have heard of it live.
        await context.setOffline(true);
        await backendUp();
        await held.send(missed, "all", group.id); // the same key as before the restart
        await sleep(500);
        await expect(bubble(page, missed)).toHaveCount(0);
        await context.setOffline(false);
        await expect(lost(page)).toHaveCount(0, { timeout: 60_000 });
        await expect(bubble(page, missed)).toBeVisible();
        await expect(rail(page)).toBeVisible();
        await expect(page.getByText("雁書有新版本。")).toHaveCount(0); // the same page is served as before
        equal(await page.evaluate(() => window.__sameLoad === true), true, "the page was not loaded again");
        equal((await ana.web.get("/me")).email, ana.email, "the session from before the restart still works");
        await expect(composer(page).getByRole("textbox")).toHaveValue(draft);
        await composer(page).getByRole("button", { name: "廣播" }).click();
        await expect(bubble(page, draft)).toHaveClass(/mine/);
        await expect(composer(page).getByRole("alert")).toHaveCount(0);
      },
    },
    {
      id: "16.4",
      name: "Agents are who they were: same key, same group, the task from before the restart completes with the new mail",
      timeout: 120_000,
      async fn(page) {
        await expect(bubble(page, draft)).toBeVisible();
        const me = await held.tool("whoami", {});
        equal([me.agent_id, me.groups.map((one) => one.id)], [held.id, [group.id]], "the held agent after the restart");
        const got = await held.receive((message) => message.text === draft, { what: "the message that was kept in the box" });
        equal(got.from.email, ana.email, "who it is from");
        // The Claude Code client kept polling its task through the restart; the message ends it.
        const woke = await polled;
        assert(!woke.failed, `the task survived the restart: ${woke.failed}`);
        equal(woke.status, "messages", "how the task ended");
        assert(woke.messages.some((message) => message.text === missed || message.text === draft), `it carries what was written after the restart: ${woke.messages.map((message) => message.text)}`);
        equal(woke.agent_id, task.id, "the result names its agent");
        await eventually(async () => {
          const members = (await ana.web.get(`/groups/${group.id}`)).members;
          equal(members.length, 2, "members of the group");
          assert(members.every((member) => member.presence !== "offline"), "nobody went offline over the restart");
        });
      },
    },
    {
      id: "16.5",
      name: "A page opened while the backend is away waits, says that it cannot connect, and enters by itself when it can",
      timeout: 300_000,
      allowProblems: true,
      async fn(page) {
        await hook.service("stop", "backend");
        await page.goto("about:blank");
        await signInAs(page, ana, "/chats").catch(() => {});
        const boot = page.locator("main.boot");
        await expect(boot.getByRole("heading", { level: 1, name: "雁書" })).toBeVisible();
        // No error before a try has failed: while the first answer is not there yet the page says 正在連線…. The proxy's
        // try to reach a container that is gone takes up to 5 s or fails at once; then it answers 503 for it.
        await expect(boot.getByText("正在連線…").or(boot.getByRole("alert"))).toBeVisible();
        await expect(rail(page)).toHaveCount(0);
        await expect(boot.getByRole("alert")).toHaveText("連不上伺服器，會自動重試。如果一直連不上，請檢查網路。", { timeout: 40_000 });
        await expect(boot.getByRole("button", { name: "再試一次" })).toBeVisible();
        await page.evaluate(() => (window.__sameLoad = true));
        await backendUp();
        await expect(rail(page)).toBeVisible({ timeout: 100_000 }); // the page knocks every ten seconds
        await expect(page).toHaveURL(/\/chats$/);
        equal(await page.evaluate(() => window.__sameLoad === true), true, "the page was not loaded again");
        await expect(main(page)).toBeVisible();
      },
    },
  ],
};
