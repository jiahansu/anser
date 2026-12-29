// Major item 12 of doc/e2e_test_plan.md: the operation log: who did what and when, its filters and pages, and that
// it never carries what was said.
"use strict";

import { Web, admin, assert, CONNECT_CODE, equal, expect, field, main, rail, scenario, signInAs } from "../lib/harness.mjs";

const s = scenario("12");
let ana;
let ben;
let group;
let busy; // a group with more rows than one page
let agent; // ana's
let stray; // an agent whose request a wrong tap rejected
const SECRET = `saffron${s.tag}`; // a word that is only ever said in messages
const codes = {}; // the approval codes the two agents were given
const connect = []; // ana's connect code before and after she replaced it

const rows = (page) => main(page).locator("ol > li");
const filters = (page) => main(page).getByRole("form", { name: "篩選" });
const texts = async (page) => (await rows(page).locator(".what").allInnerTexts()).map((text) => text.trim());

async function openLog(page, query = {}) {
  await signInAs(page, ana, `/log?${new URLSearchParams(query)}`);
  await expect(main(page).getByRole("heading", { level: 1, name: "操作紀錄" })).toBeVisible();
  await expect(rows(page).first()).toBeVisible();
}

export default {
  id: "12",
  name: "Operation log: rows, wording, filters, pages",
  video: "12_operation_log.mp4",

  async setup() {
    ana = await s.user("ana");
    ben = await s.user("ben");
    group = await s.group(ana, "Audit trail", { people: [ben] });
    busy = await s.group(ana, "Busy");
    // Before any agent joins: later it would reject what waits.
    connect.push((await ana.web.get("/connect/code")).connect_code, (await ana.web.post("/connect/code")).connect_code);
    agent = await s.member(ana, group, "Doer", "claude");
    codes.agent = agent.code;
    await agent.drain();
    // A wrong tap, to be told apart from a plain rejection.
    stray = s.agent("codex");
    await stray.join(group.id, ana.email, s.label("Stray"));
    codes.stray = stray.code;
    const join = (await ana.web.get("/joins?status=pending")).items.find((item) => item.agent.id === stray.id);
    await ana.web.refused("POST", `/joins/${join.id}/approve`, { code: join.codes.find((code) => code !== stray.code) });
    await ana.web.patch(`/groups/${group.id}`, { lead_agent_id: agent.id });
    await ana.web.patch(`/groups/${group.id}`, { paused: true });
    await ana.web.patch(`/groups/${group.id}`, { paused: false });
    await ana.web.post(`/groups/${group.id}/messages`, { text: `The password hint is ${SECRET}` });
    await agent.send(`Got it: ${SECRET}`, "all", group.id);
    const asked = await agent.tool("ask_user", { text: `Is ${SECRET} still valid?`, group: group.id });
    await ana.web.post(`/questions/${asked.question_id}/answer`, { text: `Yes, ${SECRET} is` });
    await agent.shareFile({ name: `evidence-${s.tag}.txt`, bytes: Buffer.from("rows"), to: "all", group: group.id });
    // More rows than one page holds, in one group.
    for (let n = 1; n <= 56; n++) await ana.web.patch(`/groups/${busy.id}`, { name: s.label(`Busy ${n}`) });
    busy.name = s.label("Busy 56");
  },
  teardown: () => s.end(),

  tests: [
    {
      id: "12.1",
      name: "紀錄 shows what happened in a group, newest first, in plain sentences with who did it",
      async fn(page) {
        await signInAs(page, ana, "/chats");
        await rail(page).getByRole("link", { name: "紀錄" }).click();
        await expect(page).toHaveURL(/\/log$/);
        await expect(main(page).locator(".pane-head")).toContainText("誰在什麼時候做了什麼。訊息內容請到對話或搜尋裡看。");
        await field(filters(page), "群組").selectOption(group.id);
        await expect(page).toHaveURL(new RegExp(`group=${group.id}`));
        const expected = [
          `${agent.name} 分享檔案「evidence-${s.tag}.txt」到「${group.name}」`,
          `${ana.name} 回答了 ${agent.name} 的提問`,
          `${agent.name} 向使用者提問`,
          `${ana.name} 恢復「${group.name}」`,
          `${ana.name} 暫停「${group.name}」`,
          `${ana.name} 把 ${agent.name} 設為「${group.name}」的群主`,
          `${ana.name} 按了不是 ${stray.name} 畫面上的確認碼，加入「${group.name}」的申請因此被拒絕`,
          `${stray.name} 申請加入「${group.name}」`,
          `${ana.name} 核准 ${agent.name} 加入「${group.name}」`,
          `${agent.name} 申請加入「${group.name}」`,
          `${ana.name} 讓 ${ben.name} 加入「${group.name}」`,
          `${ana.name} 建立「${group.name}」`,
        ];
        await expect(rows(page)).toHaveCount(expected.length);
        equal(await texts(page), expected, "the rows of the group, newest first");
        await expect(main(page).getByRole("region", { name: "今天" }).getByRole("heading", { level: 3 })).toHaveText("今天");
        for (const time of await rows(page).locator("time").allInnerTexts()) assert(/^\d\d:\d\d$/.test(time), `a time of day stands before each row: ${time}`);
        const api = (await ana.web.get(`/ops?group=${group.id}`)).items;
        equal(api.map((row) => row.action), ["file_shared", "question_answered", "question_asked", "group_resumed", "group_paused", "lead_set", "join_rejected", "join_requested", "join_approved", "join_requested", "person_joined", "group_created"], "the actions as GET /ops gives them");
        equal(api.find((row) => row.action === "join_rejected").detail.reason, "wrong_code", "the reason of the rejection");
        // Who is not in a group finds nothing of it.
        equal((await ben.web.get(`/ops?group=${group.id}`)).items.length, api.length, "the rows for somebody in the group");
        equal([(await ben.web.get("/ops?limit=100")).items.some((row) => row.group?.id === busy.id), (await ben.web.raw("GET", `/ops?group=${busy.id}`)).body?.items?.length ?? 0], [false, 0], "rows of a group he is not in");
      },
    },
    {
      id: "12.2",
      name: "The log says that something was said, never what: no message, question or answer text is in it",
      async fn(page) {
        await openLog(page, { group: group.id });
        equal((await main(page).innerText()).includes(SECRET), false, "a word from the messages shows in the log");
        const api = JSON.stringify(await ana.web.get(`/ops?group=${group.id}`));
        equal(api.includes(SECRET), false, "a word from the messages is in what GET /ops returns");
        equal([agent.key, stray.key, codes.agent, codes.stray].map((secret) => api.includes(secret)), [false, false, false, false], "a key or an approval code of this item is in what GET /ops returns");
        equal(/ak_[2-9a-hjkmnp-z]{8}[A-Za-z0-9_-]{8,}/.test(api), false, "anything of the form of a key is in what GET /ops returns");
        // The words are found where they belong.
        equal((await ana.web.get(`/search?q=${SECRET}`)).items.length, 4, "the same word in the search");
      },
    },
    {
      id: "12.3",
      name: "動作, Agent and 使用者 narrow the rows; the address keeps the filters",
      async fn(page) {
        await openLog(page, { group: group.id });
        await field(filters(page), "動作").selectOption("join_requested");
        await expect(page).toHaveURL(/action=join_requested/);
        equal(await texts(page), [`${stray.name} 申請加入「${group.name}」`, `${agent.name} 申請加入「${group.name}」`], "rows with 動作 = 申請加入");
        await field(filters(page), "Agent").selectOption(agent.id);
        equal(await texts(page), [`${agent.name} 申請加入「${group.name}」`], "…and Agent");
        await field(filters(page), "動作").selectOption("");
        await field(filters(page), "群組").selectOption("");
        await expect(rows(page).filter({ hasText: `${agent.name} 分享檔案` })).toBeVisible();
        for (const text of await texts(page)) assert(text.includes(agent.name), `every row is about the chosen agent: ${text}`);
        await field(filters(page), "Agent").selectOption("");
        // Everybody can choose themselves and the people whose agents they see.
        await field(filters(page), "使用者").selectOption({ label: ana.name });
        await expect(page).toHaveURL(new RegExp(`user=${ana.id}`));
        const about = (await ana.web.get(`/ops?user=${ana.id}`)).items;
        assert(about.length > 0 && about.every((row) => row.user?.id === ana.id || row.actor.id === ana.id), "GET /ops?user= gives rows of that user only");
        await expect(rows(page)).toHaveCount(about.length);
        await page.reload();
        await expect(field(filters(page), "使用者")).toHaveValue(ana.id);
        await expect(rows(page)).toHaveCount(about.length);
        await field(filters(page), "動作").selectOption("lead_cleared");
        await expect(main(page).getByText("沒有符合條件的紀錄。")).toBeVisible();
      },
    },
    {
      id: "12.4",
      name: "重新整理 fetches what happened since the page was opened",
      async fn(page) {
        await openLog(page, { group: group.id });
        const before = await rows(page).count();
        await ana.web.patch(`/groups/${group.id}`, { lead_agent_id: null });
        await page.waitForTimeout(500);
        equal(await rows(page).count(), before, "rows before 重新整理: the log does not move by itself");
        await filters(page).getByRole("button", { name: "重新整理" }).click();
        await expect(rows(page)).toHaveCount(before + 1);
        await expect(rows(page).first()).toContainText(`${ana.name} 取消「${group.name}」的群主`);
      },
    },
    {
      id: "12.5",
      name: "More than one page: 載入更早的紀錄 adds the older rows until the first one",
      async fn(page) {
        await openLog(page, { group: busy.id });
        await expect(rows(page)).toHaveCount(50);
        await expect(rows(page).first()).toContainText(`${ana.name} 把「${s.label("Busy 55")}」改名為「${s.label("Busy 56")}」`);
        const more = main(page).getByRole("button", { name: "載入更早的紀錄" });
        const asked = page.waitForResponse((response) => response.url().includes("/api/ops") && response.url().includes("before="));
        await more.click();
        equal((await asked).status(), 200, "GET /ops with before=");
        await expect(rows(page)).toHaveCount(57); // 56 renames and the creation
        await expect(rows(page).last()).toContainText(`${ana.name} 建立`);
        await expect(more).toHaveCount(0);
      },
    },
    {
      id: "12.6",
      name: "Approved domains in the log: added, removed, an account approved by the rule; 動作 has both",
      async fn(page) {
        // An administrator lists a domain, somebody of it signs in for the first time, the domain is removed again.
        const first = await admin();
        const boss = (await first.get("/me")).display_name;
        const domain = s.domain();
        const listed = (await first.post("/admin/domains", { domain })).domain;
        const kai = await Web.signIn(`kai.${s.tag}@${domain}`).finally(() => first.delete(`/admin/domains/${listed.id}`));
        const me = await kai.get("/me");
        equal(me.status, "active", "the account of the listed domain");
        // ana is no administrator: the log is open to every active user.
        await openLog(page);
        const mine = (page) => rows(page).filter({ hasText: domain });
        await field(filters(page), "動作").selectOption({ label: "新增免核准的網域" });
        await expect(page).toHaveURL(/action=domain_added/);
        await expect(mine(page)).toHaveCount(1);
        equal((await mine(page).locator(".what").innerText()).trim(), `${boss} 新增免核准的網域 ${domain}`, "the row of the add");
        for (const text of await texts(page)) assert(/ 新增免核准的網域 \S+$/.test(text), `every row is an add of a domain: ${text}`);
        await field(filters(page), "動作").selectOption({ label: "移除免核准的網域" });
        await expect(page).toHaveURL(/action=domain_removed/);
        await expect(mine(page)).toHaveCount(1);
        equal((await mine(page).locator(".what").innerText()).trim(), `${boss} 移除免核准的網域 ${domain}`, "the row of the removal");
        await field(filters(page), "動作").selectOption("user_approved");
        await expect(mine(page)).toHaveCount(1);
        equal((await mine(page).locator(".what").innerText()).trim(), `${me.display_name} 的帳號自動核准：${domain} 是免核准的網域`, "the row of the account the rule let in");
        const api = (await ana.web.get(`/ops?user=${me.id}`)).items.find((row) => row.action === "user_approved");
        equal([api.actor.type, api.detail], ["system", { email: me.email, domain }], "the same row in GET /ops: by the system, with address and domain");
        const added = (await ana.web.get("/ops?action=domain_added")).items.find((row) => row.detail.domain === domain);
        equal([added.actor.type, added.actor.name, added.detail], ["user", boss, { domain }], "the add in GET /ops");
      },
    },
    {
      id: "12.7",
      name: "更換連接碼 in the log: one row that says who, and neither the old code nor the new one",
      async fn(page) {
        equal([connect.every((code) => CONNECT_CODE.test(code)), connect[0] === connect[1]], [true, false], "ana replaced her connect code in the setup");
        await openLog(page);
        await field(filters(page), "動作").selectOption({ label: "更換連接碼" });
        await expect(page).toHaveURL(/action=connect_code_replaced/);
        await field(filters(page), "使用者").selectOption({ label: ana.name });
        await expect(rows(page)).toHaveCount(1);
        equal(await texts(page), [`${ana.name} 更換了自己的連接碼`], "the row");
        const [row, ...more] = (await ana.web.get(`/ops?action=connect_code_replaced&user=${ana.id}`)).items;
        equal([more.length, row.actor.type, row.user?.id, row.detail], [0, "user", ana.id, {}], "the same row in GET /ops: by her, about her, without a detail");
        // Every row about her, page by page.
        const all = [];
        for (let before = ""; before !== null; ) {
          const some = await ana.web.get(`/ops?user=${ana.id}${before && `&before=${before}`}`);
          all.push(...some.items);
          before = some.next ?? null;
        }
        assert(all.some((one) => one.id === row.id), "the pages of GET /ops?user= reach that row");
        const api = JSON.stringify(all);
        equal([connect.some((code) => api.includes(code)), /cc_[2-9a-hjkmnp-z]{8}/.test(api)], [false, false], "a connect code, or a part of one, is in what GET /ops returns");
      },
    },
  ],
};
