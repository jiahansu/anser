// Major item 14 of doc/e2e_test_plan.md: the to-do as a whole: empty, counted everywhere, settled elsewhere, offline
// agents, the administrators' part, and the notice outside the page.
//
// Runs alone: several of its lists are the same for every user (paused groups, groups without a lead), and the
// administrators' warnings are the hub's own.
"use strict";

import { BASE_URL, Web, admin, assert, bubble, dialog, equal, eventually, expect, hook, list, main, rail, scenario, signInAs } from "../lib/harness.mjs";

const s = scenario("14");
let boss;
let ana;
let ben;
let group;
let mine; // ana's, asks the question, goes silent in 14.5
let spare; // ana's second, without a session id, removed in 14.6
let theirs; // ben's, goes silent in 14.7
let asked; // the question of 14.2
let knocking; // the agent whose request waits in 14.2

const subtitle = (page) => main(page).locator(".pane-head");
const section = (page, id) => main(page).locator(`section[aria-labelledby="t-${id}"]`);
const badge = (page) => rail(page).locator(".badge.count");
const icon = (page) => page.evaluate(() => [...document.querySelectorAll('link[rel="icon"]')].map((link) => link.getAttribute("href")).join(" "));
const todo = (user) => user.web.get("/todo");

async function openTodo(page, user = ana) {
  await signInAs(page, user, "/todo");
  await expect(main(page).getByRole("heading", { level: 2, name: "待辦" })).toBeVisible();
}

export default {
  id: "14",
  name: "To-do: counts, what settles elsewhere, offline agents, administrators' part, notices",
  video: "14_todo.mp4",
  exclusive: true,

  async setup() {
    // Whatever an interrupted earlier run left in everybody's to-do on a stack that is kept: settled the way a user would.
    const ops = await admin();
    const left = await ops.get("/todo");
    for (const one of left.paused_groups) await ops.patch(`/groups/${one.id}`, { paused: false }).catch(() => {});
    for (const one of [...left.leaderless_groups, ...left.lead_offline_groups]) await ops.patch(`/groups/${one.id}`, { lead_agent_id: null }).catch(() => {});
    await hook.noBackups();

    boss = await s.user("cho", { admin: true });
    ana = await s.user("ana");
    ben = await s.user("ben");
    group = await s.group(ana, "Inbox zero", { people: [ben] });
    mine = await s.member(ana, group, "Sorter", "claude");
    spare = await s.member(ana, group, "Backup", "other");
    theirs = await s.member(ben, group, "Visitor", "antigravity");
    for (const agent of [mine, spare, theirs]) await agent.drain();
  },
  async teardown() {
    await hook.noBackups().catch(() => {});
    await s.end();
  },

  tests: [
    {
      id: "14.1",
      name: "Nothing waits: the page says so, and neither the rail, the title nor the tab icon carries a mark",
      async fn(page) {
        await openTodo(page);
        equal((await ana.web.get("/chats")).todo_count, 0, "todo_count of GET /chats");
        await expect(subtitle(page)).toContainText("沒有待辦事項");
        await expect(main(page).getByText("目前沒有事情等你處理。")).toBeVisible();
        await expect(badge(page)).toHaveCount(0);
        await expect(page).toHaveTitle("待辦 | 雁書");
        equal(await icon(page), "/favicon-96.png /favicon.svg", "the tab icon");
        await expect(list(page).getByRole("link", { name: /^待辦/ })).toContainText("沒有待辦事項");
        const now = await todo(ana);
        equal([now.users, now.warnings], [null, null], "the administrators' parts for somebody who is none");
      },
    },
    {
      id: "14.2",
      name: "A request and a question: counted in the rail, the title, the tab icon and the list, requests first",
      async fn(page) {
        await openTodo(page);
        knocking = s.agent("codex");
        await knocking.join(group.id, ana.email, s.label("Knocker"));
        asked = await mine.tool("ask_user", { text: `Archive last year's threads? ${s.tag}`, group: group.id, options: ["Archive", "Keep"] });
        await expect(badge(page)).toContainText("2");
        await expect(subtitle(page)).toContainText("2 件事等你處理");
        await expect(page).toHaveTitle("(2) 待辦 | 雁書");
        equal(await icon(page), "/favicon-96-marked.png /favicon-marked.svg", "the tab icon");
        await expect(list(page).getByRole("link", { name: /^待辦/ })).toContainText(`${knocking.name} 想加入「${group.name}」`);
        await expect(list(page).getByRole("link", { name: /^待辦/ }).locator(".badge")).toContainText("2");
        equal(await main(page).locator("section.card h3").allInnerTexts(), ["等你核准", "等你回覆"], "the sections, in their order");
        const now = await todo(ana);
        equal([now.joins.length, now.questions.length, (await ana.web.get("/chats")).todo_count], [1, 1, 2], "the same from the API");
      },
    },
    {
      id: "14.3",
      name: "在對話中查看 leads from a question to its conversation, and back again",
      async fn(page) {
        await openTodo(page);
        const item = section(page, "questions").locator(".item").filter({ hasText: `Archive last year's threads? ${s.tag}` });
        await item.getByRole("link", { name: `在對話中查看 ${mine.name} 的問題` }).click();
        await expect(page).toHaveURL(new RegExp(`/g/${group.id}$`));
        await expect(main(page).locator("article").filter({ has: page.locator(".question"), hasText: `Archive last year's threads? ${s.tag}` })).toBeVisible();
        await page.goBack(); // the pane's own back arrow belongs to the narrow layout: 17.4
        await expect(page).toHaveURL(/\/todo$/);
        await expect(item).toBeVisible();
      },
    },
    {
      id: "14.4",
      name: "Settled somewhere else: the items leave the open page by themselves and the marks go",
      async fn(page) {
        await openTodo(page);
        await expect(badge(page)).toContainText("2");
        await ana.web.approve(knocking.code); // the same user, in another tab
        await expect(section(page, "joins").locator(".item")).toHaveCount(0);
        await expect(badge(page)).toContainText("1");
        await expect(page).toHaveTitle("(1) 待辦 | 雁書");
        await mine.tool("resolve_question", { question_id: asked.question_id, answer: "Archive" });
        await expect(section(page, "questions").locator(".said")).toHaveText(`${mine.name} 的問題已在 CLI 回答。`);
        await expect(badge(page)).toHaveCount(0);
        await expect(page).toHaveTitle("待辦 | 雁書");
        equal(await icon(page), "/favicon-96.png /favicon.svg", "the tab icon");
      },
    },
    {
      id: "14.5",
      name: "One's own agent that went offline is listed with how long and where; 踢出 takes it out of its group",
      async fn(page) {
        await openTodo(page);
        await expect(section(page, "offline")).toHaveCount(0);
        await hook.silent(mine.id, 4); // as after four silent hours
        const row = section(page, "offline").locator(".item").filter({ hasText: mine.name });
        await expect(row).toContainText(/離線 [34] 小時/);
        await expect(row).toContainText(group.name);
        await expect(badge(page)).toContainText("1");
        equal((await todo(ana)).offline_agents.map((agent) => agent.id), [mine.id], "offline_agents of GET /todo");
        await row.getByRole("button", { name: `把 ${mine.name} 踢出` }).click();
        await expect(dialog(page)).toContainText(`它會離開「${group.name}」。之後要再加入，需要它的使用者同意。`);
        await dialog(page).getByRole("button", { name: "踢出", exact: true }).click();
        await expect(section(page, "offline").locator(".said")).toHaveText("已踢出。");
        await expect(row).toHaveCount(0);
        equal((await ana.web.get(`/groups/${group.id}`)).members.some((member) => member.id === mine.id), false, "still a member");
        equal((await todo(ana)).offline_agents.length, 0, "offline_agents afterwards: an agent in no group is not asked about");
      },
    },
    {
      id: "14.6",
      name: "移除 from the to-do ends an offline agent for good",
      async fn(page) {
        await openTodo(page);
        await hook.silent(spare.id, 30);
        const row = section(page, "offline").locator(".item").filter({ hasText: spare.name });
        await expect(row).toContainText("離線 1 天");
        await row.getByRole("button", { name: `移除 ${spare.name}` }).click();
        await expect(dialog(page).getByRole("heading", { name: `移除 ${spare.name}？` })).toBeVisible();
        // Its CLI tells no session id: nothing brings this agent back.
        await expect(dialog(page)).toContainText("這不能復原。");
        await expect(dialog(page)).not.toContainText("原來的私訊");
        await dialog(page).getByRole("button", { name: "移除", exact: true }).click();
        await expect(section(page, "offline").locator(".said")).toHaveText("已移除。");
        await expect(row).toHaveCount(0);
        equal((await spare.call("whoami", {})).error, true, "a call with its key afterwards");
        equal((await ana.web.get("/agents?ended=true")).items.find((agent) => agent.id === spare.id)?.ended, true, "the agent in the list of ended ones");
      },
    },
    {
      id: "14.7",
      name: "Other people's offline agents are a number with a link, and do not count",
      async fn(page) {
        await openTodo(page);
        await hook.silent(theirs.id, 6);
        const now = await eventually(async () => {
          const state = await todo(ana);
          assert(state.others_offline_count >= 1, "others_offline_count is at least 1");
          return state;
        });
        const line = main(page).locator(".others");
        await expect(line).toContainText(`另外有 ${now.others_offline_count} 個不是你的 agent 離線，不算在你的待辦裡。`);
        await expect(badge(page)).toHaveCount(0);
        equal((await ana.web.get("/chats")).todo_count, 0, "todo_count");
        // For its own user it is an item.
        equal((await todo(ben)).offline_agents.map((agent) => agent.id), [theirs.id], "the same agent in its own user's to-do");
        await line.getByRole("link", { name: "到 Agents 看離線的" }).click();
        await expect(page).toHaveURL(/\/agents\?presence=offline$/);
        await expect(list(page).getByLabel("狀態")).toHaveValue("offline");
        await expect(list(page).locator(`a[href="/agents/${theirs.id}"]`)).toContainText("離線");
      },
    },
    {
      id: "14.8",
      name: "With 瀏覽器通知 on and the tab out of view, a new request raises a notice without any code, and an agent's private message one that leads to the chat",
      async fn(page, context) {
        // The test's ears: what the page hands to the browser's Notification. The page itself is unchanged.
        await context.addInitScript(() => {
          window.__notices = [];
          const Real = window.Notification;
          window.Notification = class extends Real {
            constructor(title, options) {
              super(title, options);
              window.__notices.push({ title, body: options?.body ?? "", tag: options?.tag ?? "" });
              window.__last = this;
            }
          };
        });
        const teller = await s.member(ana, group, "Teller", "claude");
        await teller.drain();
        await signInAs(page, ana, "/me/profile");
        const card = main(page).locator('section[aria-labelledby="notice-title"]');
        await card.getByRole("button", { name: "開啟瀏覽器通知" }).click();
        await expect(card.getByRole("status")).toHaveText("已開啟。");
        // Somebody who is looking at the page needs no notice.
        const seen = s.agent("claude");
        await seen.join(group.id, ana.email, s.label("Seen"));
        await expect(badge(page)).toContainText("1");
        equal(await page.evaluate(() => window.__notices), [], "notices while the page is in view");
        // Playwright cannot put a tab in the background: the page is told that it has no focus.
        await page.evaluate(() => (document.hasFocus = () => false));
        const unseen = s.agent("claude");
        await unseen.join(group.id, ana.email, s.label("Unseen"));
        await expect(badge(page)).toContainText("2");
        await eventually(async () => {
          const notices = await page.evaluate(() => window.__notices);
          equal(notices.map((notice) => [notice.title, notice.body]), [["有 agent 等你核准", `${unseen.name} 想加入「${group.name}」`]], "the notice");
          // Title and text only: the notice's tag is the request's id, whose digits can look like a code.
          const shown = notices.map((notice) => `${notice.title} ${notice.body}`).join(" ");
          equal(/[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}/.test(shown) || JSON.stringify(notices).includes(unseen.code), false, "the notice carries a code");
        });
        // What an agent writes to its user in private; to the group it is no notice.
        const [told, all] = [s.label("Halfway there"), s.label("To everybody")];
        equal((await teller.send(all, "all", group.id)).sent, true, "a message to the group");
        equal((await teller.send(told, "user")).sent, true, "a message in private");
        await eventually(async () => {
          const last = await page.evaluate(() => window.__notices.slice(1).map(({ title, body }) => [title, body]));
          equal(last, [[`${teller.name} 私訊你`, told]], "the notice of the private message");
        });
        await page.evaluate(() => window.__last.onclick());
        await expect(page).toHaveURL(`${BASE_URL}/a/${teller.id}`);
        await expect(bubble(page, told)).toBeVisible();
        await page.goto(`${BASE_URL}/me/profile`);
        await card.getByRole("button", { name: "關閉瀏覽器通知" }).click();
        for (const agent of [seen, unseen]) await ana.web.post(`/joins/${(await ana.web.get("/joins?status=pending")).items.find((join) => join.agent.id === agent.id).id}/reject`);
      },
    },
    {
      id: "14.9",
      name: "Administrators find new accounts in their to-do: 核准帳號 lets one in, 拒絕 turns one away",
      async fn(page) {
        const [welcome, unwelcome] = [s.email("dee"), s.email("eli")];
        const dee = await Web.signIn(welcome);
        const eli = await Web.signIn(unwelcome);
        await openTodo(page, boss);
        const cards = section(page, "users");
        const first = cards.locator(".item").filter({ hasText: welcome });
        await expect(first).toContainText(/\d{4}\/\d+\/\d+ \d\d:\d\d 申請/);
        await first.getByRole("button", { name: `核准帳號 ${welcome}` }).click();
        await expect(cards.locator(".said")).toHaveText(`已核准 ${welcome}，對方現在可以使用。`);
        await expect(first).toHaveCount(0);
        equal((await dee.get("/me")).status, "active", "the approved account");
        await cards.locator(".item").filter({ hasText: unwelcome }).getByRole("button", { name: `拒絕帳號 ${unwelcome}` }).click();
        await expect(cards.locator(".said")).toHaveText(`已拒絕 ${unwelcome}。之後可以在使用者管理改成核准。`);
        equal((await eli.get("/me")).status, "rejected", "the rejected account");
        equal((await todo(boss)).users.some((user) => [welcome, unwelcome].includes(user.email)), false, "the two still wait");
      },
    },
    {
      id: "14.10",
      name: "Administrators are warned: a sign-in secret that ends soon, and a backup that is too old",
      async fn(page) {
        await openTodo(page, boss);
        const warnings = main(page).locator('section[aria-labelledby="t-warnings"]');
        await expect(warnings.getByRole("heading", { level: 3 })).toHaveText("系統警示，只有管理員看得到");
        // The test stack sets ANSER_AUTH_MICROSOFT_SECRET_EXPIRES ten days ahead; a run may pass midnight UTC.
        await expect(warnings.locator('[data-kind="signin_secret"]')).toContainText(/Microsoft 登入的用戶端密碼或憑證再 (8|9|10) 天到期（\d{4}\/\d+\/\d+ \d\d:\d\d）。到期後沒有人能用 Microsoft 登入，請先到 Entra 換新的。/);
        await expect(warnings.locator('[data-kind="backup_old"]')).toHaveCount(0); // a new installation has a day's grace
        await hook.backupRun({ started_at: Date.now() - 50 * 3_600_000 }); // the host's last good one is two days old
        await expect(warnings.locator('[data-kind="backup_old"]')).toContainText(/資料庫備份已經 2 天沒有成功，上次是 \d{4}\/\d+\/\d+ \d\d:\d\d。請到「備份」頁面看原因。/);
        equal((await todo(boss)).warnings.map((warning) => warning.kind).sort(), ["backup_old", "signin_secret"], "warnings of GET /todo for an administrator");
        equal((await todo(ana)).warnings, null, "warnings for somebody who is none");
        await hook.backupRun(); // tonight's went through
        await expect(warnings.locator('[data-kind="backup_old"]')).toHaveCount(0);
        await expect(warnings.locator('[data-kind="signin_secret"]')).toBeVisible();
      },
    },
  ],
};
