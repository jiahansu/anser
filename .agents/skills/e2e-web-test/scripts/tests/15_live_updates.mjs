// Major item 15 of doc/e2e_test_plan.md: what other people and agents do reaches an open page without a reload, and
// the stream behind it carries hints only. A page that lost its stream: major item 16.
"use strict";

import { Web, assert, bubble, composer, equal, eventually, expect, info, list, main, scenario, signInAs } from "../lib/harness.mjs";

const s = scenario("15");
let ana;
let ben;
let group;
let other;
let mine; // ana's agent
let theirs; // ben's agent

const head = (page) => main(page).locator(".pane-head");
const member = (page, agent) => info(page).locator(".members li").filter({ hasText: agent.name });
const entry = (page, id) => list(page).locator(`a[href="/g/${id}"]`);

async function openGroup(page, which = group) {
  await signInAs(page, ana, `/g/${which.id}`);
  await expect(composer(page)).toBeVisible();
  await page.evaluate(() => (window.__sameLoad = true));
}
const sameLoad = (page) => page.evaluate(() => window.__sameLoad === true);

const open = new Set();
const closeAll = () => Promise.all([...open].map((tab) => tab.close()));

/** One more "tab" of a user, read from Node: every frame of its event stream. */
function listen(user) {
  const abort = new AbortController();
  const frames = [];
  const opened = fetch(`${process.env.E2E_BASE_URL}/api/events`, { headers: { accept: "text/event-stream", cookie: `anser_session=${user.web.cookie}` }, signal: abort.signal });
  const done = opened
    .then(async (answer) => {
      const reader = answer.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { done: ended, value } = await reader.read();
        if (ended) return;
        buffer += value;
        let cut;
        while ((cut = buffer.indexOf("\n\n")) >= 0) {
          frames.push(buffer.slice(0, cut));
          buffer = buffer.slice(cut + 2);
        }
      }
    })
    .catch(() => {});
  const tab = { frames, status: opened.then((answer) => answer.status), close: () => (open.delete(tab), abort.abort(), done) };
  open.add(tab);
  return tab;
}

export default {
  id: "15",
  name: "Live updates without a reload, and the stream behind them",
  video: "15_live_updates.mp4",

  async setup() {
    ana = await s.user("ana");
    ben = await s.user("ben");
    group = await s.group(ana, "Control room", { people: [ben] });
    other = await s.group(ana, "Side room");
    mine = await s.member(ana, group, "Watcher", "claude");
    theirs = await s.member(ben, group, "Runner", "codex");
    for (const agent of [mine, theirs]) await agent.drain();
  },
  async teardown() {
    await closeAll();
    await s.end();
  },

  tests: [
    {
      id: "15.1",
      name: "A group shows in the open list at once when somebody invites, and follows a new name; without an invitation nothing of it shows",
      async fn(page) {
        await openGroup(page);
        const made = await ben.web.post("/groups", { name: s.label("Made by Ben") });
        equal((await ana.web.get("/groups")).items.some((one) => one.id === made.id), false, "a colleague's new group");
        await expect(entry(page, made.id)).toHaveCount(0);
        await ben.web.post(`/groups/${made.id}/people`, { email: ana.email });
        await expect(entry(page, made.id)).toContainText(made.name);
        await ben.web.patch(`/groups/${made.id}`, { name: s.label("Renamed by Ben") });
        await expect(entry(page, made.id)).toContainText(s.label("Renamed by Ben"));
        // The open group too: its heading follows a rename in another browser.
        const renamed = s.label("Control room B");
        await ana.web.patch(`/groups/${group.id}`, { name: renamed });
        await expect(main(page).getByRole("heading", { level: 2, name: renamed })).toBeVisible();
        await expect(page).toHaveTitle(new RegExp(`^(\\(\\d+\\) )?${renamed} \\| 雁書$`));
        await expect(main(page).locator(".thread .system").last()).toContainText(renamed);
        group.name = renamed;
        equal(await sameLoad(page), true, "the page was not loaded again");
        await ben.web.delete(`/groups/${made.id}`);
        await expect(entry(page, made.id)).toHaveCount(0);
      },
    },
    {
      id: "15.2",
      name: "A group that is deleted elsewhere while it is open turns read-only at once",
      async fn(page) {
        const doomed = await s.group(ana, "About to go");
        await ana.web.post(`/groups/${doomed.id}/messages`, { text: `Still here ${s.tag}` });
        await openGroup(page, doomed);
        await composer(page).getByRole("textbox").fill("half a sentence");
        await ana.web.delete(`/groups/${doomed.id}`);
        await expect(main(page).getByRole("status").filter({ hasText: "這個群組已經刪除，只能閱讀。Agent 不能再加入，也不能再傳訊息。" })).toBeVisible();
        await expect(composer(page)).toHaveCount(0);
        await expect(head(page)).toContainText("已刪除，只能閱讀");
        await expect(bubble(page, `Still here ${s.tag}`)).toBeVisible();
        await expect(entry(page, doomed.id)).toHaveCount(0);
        await expect(info(page)).toContainText("這個群組已經刪除，只能閱讀。");
        equal(await sameLoad(page), true, "the page was not loaded again");
      },
    },
    {
      id: "15.3",
      name: "Agents and their presence in the open group follow what happens: joined, waiting, done waiting, kicked",
      async fn(page) {
        await openGroup(page);
        await expect(info(page).getByRole("heading", { level: 3, name: / 個 agent$/ })).toHaveText("2 個 agent");
        await expect(head(page)).toContainText("2 / 2 線上");
        const late = s.agent("antigravity", { wait: 840 }); // with the config entry of the connect page: /mcp?wait=840
        await late.join(group.id, ben.email, s.label("Latecomer"));
        await ben.web.approve(late.code); // approved in its own user's browser
        await expect(info(page).getByRole("heading", { level: 3, name: / 個 agent$/ })).toHaveText("3 個 agent");
        await expect(head(page)).toContainText("3 / 3 線上");
        await expect(composer(page).getByLabel("傳給").locator("option").filter({ hasText: late.name })).toHaveCount(1);
        await late.drain();
        await expect(member(page, late)).toContainText("沒在等訊息");
        const held = late.wait({ timeout: 40_000 });
        await expect(member(page, late)).toContainText("待命中");
        await theirs.send(`For the latecomer ${s.tag}`, late.id, group.id);
        await held;
        await expect(member(page, late)).toContainText("沒在等訊息");
        await ben.web.post(`/groups/${group.id}/members/${late.id}/kick`);
        await expect(member(page, late)).toHaveCount(0);
        await expect(info(page).getByRole("heading", { level: 3, name: / 個 agent$/ })).toHaveText("2 個 agent");
        equal(await sameLoad(page), true, "the page was not loaded again");
      },
    },
    {
      id: "15.4",
      name: "The agent a message was meant for leaves meanwhile: the box says so and does not fall back to the whole group",
      async fn(page) {
        await openGroup(page);
        const brief = s.agent("codex");
        await brief.join(group.id, ben.email, s.label("Short stay"));
        await ben.web.approve(brief.code);
        await expect(composer(page).getByLabel("傳給").locator("option").filter({ hasText: brief.name })).toHaveCount(1);
        await composer(page).getByLabel("傳給").selectOption(brief.id);
        await composer(page).getByRole("textbox").fill(`For your eyes only ${s.tag}`);
        await ben.web.post(`/groups/${group.id}/members/${brief.id}/kick`);
        await expect(composer(page).getByRole("alert")).toHaveText(`${brief.name} 已不在這個群組，請重新選擇要傳給誰。`);
        await expect(composer(page).getByRole("button", { name: "傳送" })).toBeDisabled();
        await expect(composer(page).getByRole("textbox")).toHaveValue(`For your eyes only ${s.tag}`);
        await composer(page).getByRole("textbox").press("Enter");
        await page.waitForTimeout(500);
        equal((await ana.web.get(`/groups/${group.id}/messages`)).items.some((message) => message.text === `For your eyes only ${s.tag}`), false, "the text was sent to somebody");
        await composer(page).getByLabel("傳給").selectOption("all");
        await composer(page).getByRole("textbox").fill("");
      },
    },
    {
      id: "15.5",
      name: "What is being written stays while messages arrive, and waits in its conversation while another one is open",
      async fn(page) {
        await openGroup(page);
        const draft = `A thought I have not finished ${s.tag}`;
        await composer(page).getByRole("textbox").fill(draft);
        const text = `Interrupting you ${s.tag}`;
        await theirs.send(text, "all", group.id);
        await expect(bubble(page, text)).toBeVisible();
        await expect(composer(page).getByRole("textbox")).toHaveValue(draft);
        await entry(page, other.id).click();
        await expect(page).toHaveURL(new RegExp(`/g/${other.id}$`));
        await expect(composer(page).getByRole("textbox")).toHaveValue("");
        await entry(page, group.id).click();
        await expect(composer(page).getByRole("textbox")).toHaveValue(draft);
        await composer(page).getByRole("textbox").fill("");
      },
    },
    {
      id: "15.6",
      name: "The event stream opens at once, keeps itself alive, and carries hints only: ids, never a text",
      async fn(page) {
        await openGroup(page);
        const tab = listen(ana);
        // An account that nobody approved hears nothing of the hub: the items beside this one break every other silence.
        const quiet = listen({ web: await Web.signIn(s.email("quiet")) });
        equal([await tab.status, await quiet.status], [200, 200], "GET /events");
        await eventually(async () => equal(tab.frames[0], ": open", "the first frame"));
        const text = `Nobody may read this on the wire ${s.tag}`;
        const sent = await ben.web.post(`/groups/${group.id}/messages`, { text });
        const hint = await eventually(async () => {
          const found = tab.frames.find((frame) => frame.startsWith("event: message") && frame.includes(sent.id));
          assert(found, `a message hint for ${sent.id} arrived; got ${JSON.stringify(tab.frames.slice(-3))}`);
          return found;
        });
        const data = JSON.parse(hint.split("\n").find((line) => line.startsWith("data:")).slice(5));
        equal(Object.keys(data).sort(), ["group_id", "id"], "the fields of a message hint");
        equal(data, { id: sent.id, group_id: group.id }, "its values");
        equal(tab.frames.join("\n").includes("Nobody may read"), false, "the text of the message is in the stream");
        await expect(bubble(page, text)).toBeVisible(); // the page fetched it after the hint
        // Silence of 15 s is filled with a comment, so that nothing on the way closes the connection.
        await eventually(async () => equal(quiet.frames.slice(0, 2), [": open", ": keep-alive"], "the frames of a quiet stream"), { timeout: 45_000, every: 500 });
        await Promise.all([tab.close(), quiet.close()]);
      },
    },
    {
      id: "15.7",
      name: "A sixth tab of one account is told that it will not update by itself, and recovers when another tab closes",
      timeout: 120_000,
      async fn(page) {
        await page.goto("about:blank"); // this page's own stream ends with the page it leaves
        await closeAll(); // and so do those an earlier sub-item may have left
        let tabs = [];
        // The hub lets go of a stream a moment after its tab is gone: the ones of the sub-items before must be out first.
        await eventually(
          async () => {
            tabs = Array.from({ length: 5 }, () => listen(ana));
            const statuses = await Promise.all(tabs.map((tab) => tab.status));
            if (statuses.some((status) => status !== 200)) {
              await Promise.all(tabs.map((tab) => tab.close()));
              tabs = [];
              throw new Error(`five streams of one user: ${statuses}`);
            }
          },
          { timeout: 20_000, every: 1000 },
        );
        const sixth = await fetch(`${process.env.E2E_BASE_URL}/api/events`, { headers: { accept: "text/event-stream", cookie: `anser_session=${ana.web.cookie}` } });
        equal([sixth.status, (await sixth.json()).error.code], [429, "TOO_MANY_STREAMS"], "the sixth stream");
        await signInAs(page, ana, `/g/${group.id}`);
        const banner = page.getByRole("status").filter({ hasText: "這個帳號開了太多分頁" });
        await expect(banner).toHaveText("這個帳號開了太多分頁，這一頁暫時不會自己更新。關掉不用的分頁，它就會恢復。");
        await expect(composer(page)).toBeVisible(); // the page works; only the live part is missing
        await tabs.pop().close();
        await expect(banner).toHaveCount(0, { timeout: 45_000 });
        const text = `Live again ${s.tag}`;
        await theirs.send(text, "all", group.id);
        await expect(bubble(page, text)).toBeVisible();
        await closeAll();
      },
    },
  ],
};
