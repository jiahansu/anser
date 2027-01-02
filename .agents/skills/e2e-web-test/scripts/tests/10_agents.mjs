// Major item 10 of doc/e2e_test_plan.md: the list of agents with its presence states and filters, one agent's
// messages from everywhere, its data, and the private chat with one's own agent.
"use strict";

import { assert, BASE_URL, bubble, composer, dialog, equal, eventually, expect, fact, heard, hook, info, list, main, quarters, quartersOf, rail, runs, scenario, signInAs, toast } from "../lib/harness.mjs";

const s = scenario("10");
let boss;
let ana;
let ben;
let one; // group with alpha and beta
let two; // group with alpha and gamma
let alpha; // ana's, Claude Code, in both groups
let beta; // ben's, Codex
let gamma; // ana's, Antigravity, goes silent
let oracle; // a public agent

const line = (page, agent) => list(page).locator(`a[href="/agents/${agent.id}"]`);
const shown = async (page) => list(page).locator(".entries a.entry").count();
const status = (page) => list(page).getByLabel("狀態");
/** By role: an agent of an unknown client, which other items make too, has a mark called 其他 CLI. */
const cli = (page) => list(page).getByRole("combobox", { name: /^CLI/ });

async function openList(page, route = "/agents") {
  await signInAs(page, ana, route);
  await expect(list(page).getByRole("heading", { level: 1, name: "Agents" })).toBeVisible();
  await expect(list(page).getByRole("status")).toContainText("個 agent");
}

export default {
  id: "10",
  name: "Agents: the list, presence, one agent's history and the private chat with it",
  video: "10_agents.mp4",

  async setup() {
    boss = await s.first();
    ana = await s.user("ana");
    ben = await s.user("ben");
    one = await s.group(ana, "Payments", { people: [ben, boss] });
    two = await s.group(ana, "Billing");
    alpha = await s.member(ana, one, "Ledger", "claude");
    await alpha.join(two.id, ana.email, alpha.name);
    await ana.web.approve(alpha.code);
    beta = await s.member(ben, one, "Auditor", "codex");
    gamma = await s.member(ana, two, "Archivist", "antigravity");
    oracle = await s.standing("Oracle");
    await oracle.wake();
    for (const agent of [alpha, beta, gamma]) await agent.drain();
    // Something to read in the history: both groups and the private chat.
    await alpha.send(`Invoice run finished ${s.tag}`, "all", one.id);
    await alpha.send(`Rates table updated ${s.tag}`, "all", two.id);
    await ana.web.post(`/agents/${alpha.id}/direct`, { text: `Only between us ${s.tag}` });
    await alpha.drain();
    await alpha.send(`Understood, in private ${s.tag}`, "user");
    await hook.silent(gamma.id, 26); // silent for more than a day
  },
  async teardown() {
    if (oracle?.id) await boss.web.patch(`/admin/standing-agents/${oracle.id}`, { disabled: true }).catch(() => {});
    await s.end();
  },

  tests: [
    {
      id: "10.1",
      name: "The Agents tab lists public agents and all others apart, each with whose it is and where; the count matches",
      async fn(page) {
        await signInAs(page, ana, "/chats");
        await rail(page).getByRole("link", { name: "Agents" }).click();
        await expect(page).toHaveURL(/\/agents$/);
        const publicOnes = list(page).getByRole("region", { name: "公用 agent" });
        const owned = list(page).getByRole("region", { name: "其他 agent" });
        await expect(publicOnes.locator(`a[href="/agents/${oracle.id}"]`)).toContainText(oracle.name);
        // Beside every one that ana may write to in private, and beside no other.
        await expect(publicOnes.getByRole("link", { name: `私訊 ${oracle.name}`, exact: true })).toHaveText("私訊");
        await expect(owned.getByRole("link", { name: `私訊 ${alpha.name}`, exact: true })).toHaveAttribute("href", `/a/${alpha.id}`);
        await expect(owned.getByRole("link", { name: `私訊 ${beta.name}`, exact: true })).toHaveCount(0);
        await expect(owned.locator(`a[href="/agents/${alpha.id}"]`)).toContainText(`${ana.name}，`);
        for (const group of [one, two]) await expect(line(page, alpha)).toContainText(group.name);
        await expect(owned.locator(`a[href="/agents/${beta.id}"]`)).toContainText(`${ben.name}，${one.name}`);
        await expect(publicOnes.locator(`a[href="/agents/${alpha.id}"]`)).toHaveCount(0);
        await eventually(async () => equal(await list(page).getByRole("status").innerText(), `${await shown(page)} 個 agent`, "the count line against the rows on the screen"));
        const api = (await ana.web.get("/agents")).items;
        equal(["session", "session", "session"], [alpha, beta, gamma].map((agent) => api.find((item) => item.id === agent.id)?.kind), "the three in GET /agents");
        await expect(list(page).locator(".head").getByRole("link", { name: "連接新 agent" })).toBeVisible();
        // From the details of a group that has members: that group is chosen.
        await page.goto(`${BASE_URL}/g/${one.id}/info`);
        const connect = info(page).getByRole("link", { name: "連接新 agent" });
        const [existing, further] = [await info(page).getByRole("button", { name: "加入現有 agent" }).boundingBox(), await connect.boundingBox()];
        assert(existing.x < further.x && existing.y === further.y, `the existing agents to the left, a new one to the right: ${JSON.stringify([existing, further])}`);
        await connect.click();
        await expect(page).toHaveURL(`${BASE_URL}/me/connect?group=${one.id}`);
        await expect(main(page).getByLabel("要加入的群組")).toHaveValue(one.id);
      },
    },
    {
      id: "10.2",
      name: "Three presence states: 待命中 while a wait is held, 沒在等訊息 after it, 離線 with how long; they change by themselves",
      async fn(page) {
        await openList(page);
        await alpha.drain();
        await expect(line(page, alpha)).toContainText("沒在等訊息");
        await expect(line(page, beta)).toContainText("沒在等訊息");
        await expect(line(page, gamma)).toContainText("離線 1 天");
        const held = alpha.wait({ timeout: 40_000 });
        await expect(line(page, alpha)).toContainText("待命中");
        equal((await ana.web.get(`/agents/${alpha.id}`)).presence, "listening", "presence while the wait is held");
        await beta.send(`Wake up, Ledger ${s.tag}`, alpha.id, one.id);
        const woke = await held;
        equal(woke.messages.some((message) => message.text === `Wake up, Ledger ${s.tag}`), true, "the wait ended with the message");
        // A task counts as a wait for three polls (6 s) after the last one; then the sweeper (2 s here) tells the page.
        await expect(line(page, alpha)).toContainText("沒在等訊息", { timeout: 15_000 });
        equal((await ana.web.get(`/agents/${gamma.id}`)).presence, "offline", "presence of the silent one");
        // A silent agent comes back by calling.
        await gamma.tool("whoami", {});
        await expect(line(page, gamma)).toContainText("沒在等訊息");
        await hook.silent(gamma.id, 26);
        await expect(line(page, gamma)).toContainText("離線 1 天");
      },
    },
    {
      id: "10.3",
      name: "狀態, CLI and 使用者 narrow the list, and so does the search box by agent or group name",
      async fn(page) {
        await openList(page);
        await status(page).selectOption({ label: "離線" });
        await expect(line(page, gamma)).toBeVisible();
        await expect(line(page, alpha)).toHaveCount(0);
        await expect(line(page, beta)).toHaveCount(0);
        await status(page).selectOption({ label: "在群組裡的" });
        await cli(page).selectOption({ label: "Codex" });
        await expect(line(page, beta)).toBeVisible();
        await expect(line(page, alpha)).toHaveCount(0);
        await expect(line(page, oracle)).toHaveCount(0);
        await cli(page).selectOption({ label: "全部" });
        await list(page).locator("label.owner select").selectOption({ label: `${ana.name}（你）` });
        await expect(line(page, alpha)).toBeVisible();
        await expect(line(page, gamma)).toBeVisible();
        await expect(line(page, beta)).toHaveCount(0);
        await expect(line(page, oracle)).toHaveCount(0); // it belongs to the administrator who made it
        equal(await list(page).getByRole("status").innerText(), "2 個 agent", "the count with 使用者 set to this user");
        await list(page).locator("label.owner select").selectOption({ label: "全部" });
        const box = list(page).getByRole("searchbox", { name: "搜尋 agent 或群組名稱" });
        await box.fill(two.name);
        await expect(line(page, alpha)).toBeVisible();
        await expect(line(page, gamma)).toBeVisible();
        await expect(line(page, beta)).toHaveCount(0);
        await box.fill(beta.name.toLowerCase());
        await expect(line(page, beta)).toBeVisible();
        await expect(line(page, alpha)).toHaveCount(0);
        await box.fill(`nothing-like-this-${s.tag}`);
        await expect(list(page).getByText("沒有符合條件的 agent。")).toBeVisible();
        equal(await list(page).getByRole("status").innerText(), "0 個 agent", "the count with nothing found");
      },
    },
    {
      id: "10.4",
      name: "The to-do's link opens the list with 離線 already chosen",
      async fn(page) {
        await openList(page, "/agents?presence=offline");
        await expect(status(page)).toHaveValue("offline");
        await expect(line(page, gamma)).toBeVisible();
        await expect(line(page, alpha)).toHaveCount(0);
      },
    },
    {
      id: "10.5",
      name: "One agent's page shows all it wrote and got, from every group and the private chat, each marked with its place",
      async fn(page) {
        await openList(page);
        await line(page, alpha).click();
        await expect(page).toHaveURL(new RegExp(`/agents/${alpha.id}$`));
        await expect(main(page).getByRole("heading", { level: 2, name: alpha.name })).toBeVisible();
        await expect(main(page).locator(".pane-head")).toContainText(`Claude Code，${ana.name}，`);
        await expect(bubble(page, `Invoice run finished ${s.tag}`).locator("footer")).toContainText(`在「${one.name}」`);
        await expect(bubble(page, `Rates table updated ${s.tag}`).locator("footer")).toContainText(`在「${two.name}」`);
        await expect(bubble(page, `Understood, in private ${s.tag}`).locator("footer")).toContainText("私下對話");
        await expect(bubble(page, `Only between us ${s.tag}`).locator("footer")).toContainText("私下對話");
        await expect(bubble(page, `Wake up, Ledger ${s.tag}`).locator("header")).toContainText(beta.name); // what was addressed to it
        await expect(main(page).getByRole("form", { name: "傳送訊息" })).toHaveCount(0); // a record, not a place to write
        // A colleague sees the group messages there, and nothing of the private chat.
        const forBen = (await ben.web.get(`/agents/${alpha.id}/messages`)).items.map((message) => message.text);
        equal([forBen.includes(`Invoice run finished ${s.tag}`), forBen.some((text) => text.includes("in private") || text.includes("Only between us"))], [true, false], "the same list for a colleague: group messages, no private ones");
        // New ones arrive here too.
        await alpha.send(`One more for the record ${s.tag}`, "all", two.id);
        await expect(bubble(page, `One more for the record ${s.tag}`)).toBeVisible();
      },
    },
    {
      id: "10.6",
      name: "Agent 資料: its id to copy, CLI and version, whose it is with the address, and its groups as links",
      async fn(page) {
        await signInAs(page, ana, `/agents/${alpha.id}`);
        const pane = info(page);
        await expect(pane.getByRole("heading", { name: "Agent 資料" })).toBeVisible();
        await expect(pane.getByText(alpha.id, { exact: true })).toBeVisible();
        await pane.getByRole("button", { name: "複製 Agent ID" }).click();
        equal(await page.evaluate(() => navigator.clipboard.readText()), alpha.id, "the clipboard");
        await expect(pane.locator(".facts")).toContainText("Claude Code 2.1.358");
        await expect(pane.locator(".facts")).toContainText(`${ana.name}（你）`);
        await expect(pane.locator(".facts")).toContainText(ana.email);
        await expect(runs(page).locator("summary")).toHaveText("連線資訊");
        await expect(runs(page)).not.toHaveAttribute("open"); // a picture of the page gives nothing away
        await expect(pane.getByRole("heading", { level: 3 })).toHaveText("2 個群組");
        equal((await ana.web.get(`/agents/${alpha.id}`)).groups.map((group) => group.id).sort(), [one.id, two.id].sort(), "its groups, from the API");
        await pane.getByRole("link", { name: one.name }).click();
        await expect(page).toHaveURL(new RegExp(`/g/${one.id}$`));
      },
    },
    {
      id: "10.7",
      name: "私下對話 with one's own agent: only the two read it; the agent gets it as its user's word and answers there",
      async fn(page) {
        await signInAs(page, ana, `/agents/${alpha.id}`);
        await alpha.drain();
        // Below its messages, where one writes in a chat.
        await main(page).locator(".foot").getByRole("link", { name: `私訊 ${alpha.name}`, exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/a/${alpha.id}$`));
        await expect(main(page).locator(".pane-head")).toContainText("只有你和能登入主機的人看得到");
        await expect(main(page).locator(".pane-head .lock")).toBeVisible();
        const text = `What did the auditor ask you? ${s.tag}`;
        await expect(composer(page).getByLabel("傳給")).toHaveCount(0); // one reader, nothing to choose
        await composer(page).getByRole("textbox").fill(text);
        await composer(page).getByRole("button", { name: "傳送" }).click();
        await heard(page, `已傳給 ${alpha.name}`);
        const got = await alpha.receive((message) => message.text === text, { what: "the private message" });
        equal([got.audience, got.to, got.group, got.from.is_your_user, got.from.email], ["direct", undefined, undefined, true, ana.email], "the message as the agent got it");
        await expect(bubble(page, text).locator("footer")).toContainText("已讀");
        const answer = `Only about the wake-up call ${s.tag}`;
        const sent = await alpha.send(answer, "user");
        equal(sent.to, { name: ana.name }, "where the answer went");
        await expect(bubble(page, answer).locator("header")).toContainText(alpha.name);
        equal((await ben.web.get(`/search?q=${encodeURIComponent(`wake-up call ${s.tag}`)}`)).items.length, 0, "search hits for a colleague");
      },
    },
    {
      id: "10.8",
      name: "A colleague's agent has no private chat for this user: the page says whose it is and leads to its group messages",
      async fn(page) {
        await signInAs(page, ana, `/a/${beta.id}`);
        await expect(main(page).getByText(`你不能私下寫給 ${beta.name}。`)).toBeVisible();
        await expect(composer(page)).toHaveCount(0);
        equal((await ana.web.refused("POST", `/agents/${beta.id}/direct`, { text: "psst" })).status, 403, "writing to it through the API");
        equal((await ana.web.refused("GET", `/agents/${beta.id}/direct`)).status, 403, "reading that chat through the API");
        await main(page).getByRole("link", { name: "看它在群組裡的訊息" }).click();
        await expect(page).toHaveURL(new RegExp(`/agents/${beta.id}$`));
        await expect(bubble(page, `Wake up, Ledger ${s.tag}`)).toBeVisible();
      },
    },
    {
      id: "10.9",
      name: "A private message that arrives while the chat is closed counts as unread in the chats list until it is opened",
      async fn(page) {
        await signInAs(page, ana, `/g/${two.id}`);
        const entry = list(page).locator(`a[href="/a/${alpha.id}"]`);
        await expect(entry).toBeVisible();
        const text = `Ping from your agent ${s.tag}`;
        await alpha.send(text, "user");
        await expect(entry.locator(".badge")).toContainText("1");
        await expect(entry).toContainText(text);
        equal((await ana.web.get("/chats")).directs.find((chat) => chat.agent.id === alpha.id).unread, 1, "unread of the private chat, from the API");
        const marked = page.waitForResponse((response) => response.url().endsWith(`/api/agents/${alpha.id}/direct/read`));
        await entry.click();
        equal((await marked).status(), 204, "POST /agents/{aid}/direct/read");
        await expect(bubble(page, text)).toBeVisible();
        await expect(entry.locator(".badge")).toHaveCount(0);
        await eventually(async () => equal((await ana.web.get("/chats")).directs.find((chat) => chat.agent.id === alpha.id).unread, 0, "unread after opening"));
        assert((await ana.web.get(`/agents/${alpha.id}/direct`)).items.length >= 4, "the chat keeps all its messages");
      },
    },
    {
      id: "10.10",
      name: "主機名稱 of one's own agent once it saved its key, why there is none before; 連線資訊: address and session ID to copy",
      async fn(page) {
        await signInAs(page, ana, `/agents/${alpha.id}`);
        await expect(fact(page, "主機名稱")).toHaveText("主機名稱不知道 Agent 存金鑰檔時會回報。");
        await expect(info(page).getByText(alpha.session)).toBeHidden();
        await alpha.tellHost("Ledger-PC.example.com");
        await runs(page).locator("summary").click(); // the agent is read again when it opens
        await expect(runs(page).locator(".fact > .tiny:first-child")).toHaveText(["連入 IP，最後一次呼叫的來源", "Session ID"]);
        await expect(fact(page, "主機名稱")).toHaveText("主機名稱，由它的電腦回報，沒有查證Ledger-PC.example.com");
        await expect(fact(page, "Session ID").locator("bdi")).toHaveText(alpha.session);
        await expect(fact(page, "Session ID")).toContainText("agent 自己填的，平台沒有查證。清除對話（/clear）之後，可能還是前一個對話的。要在別的地方接續這個對話，請先關掉它的終端機。");
        const { host_name, connection } = await ana.web.get(`/agents/${alpha.id}`);
        equal([host_name, connection.session_id, connection.session_linked], ["Ledger-PC.example.com", alpha.session, true], "host_name and connection, from the API");
        await expect(fact(page, "連入 IP").locator("bdi")).toHaveText(connection.last_source);
        await expect(runs(page)).toContainText("只有你和管理員看得到。");
        for (const [label, value] of [["Session ID", connection.session_id], ["連入 IP", connection.last_source]]) {
          await fact(page, label).getByRole("button", { name: "複製" }).click();
          equal(await page.evaluate(() => navigator.clipboard.readText()), value, `the clipboard after 複製 beside ${label}`);
        }
        // Another agent's page starts closed.
        await line(page, gamma).click();
        await expect(info(page).getByText(gamma.id, { exact: true })).toBeVisible();
        await expect(runs(page)).not.toHaveAttribute("open");
      },
    },
    {
      id: "10.11",
      name: "A colleague sees 主機名稱 and not a word about the rest; an administrator sees both; the agents of the group read the name",
      async fn(page) {
        await signInAs(page, ben, `/agents/${alpha.id}`);
        await expect(info(page).getByText(alpha.id, { exact: true })).toBeVisible();
        await expect(fact(page, "主機名稱")).toHaveText("主機名稱，由它的電腦回報，沒有查證Ledger-PC.example.com");
        await expect(runs(page)).toHaveCount(0);
        for (const word of ["連線資訊", "Session ID", "連入 IP"]) await expect(info(page)).not.toContainText(word);
        const told = await ben.web.get(`/agents/${alpha.id}`);
        equal([told.host_name, told.connection], ["Ledger-PC.example.com", null], "host_name and connection, from the API");
        const { members } = await beta.tool("group_info", { group: one.id });
        equal(members.map((member) => [member.id, member.host_name]), [[alpha.id, "Ledger-PC.example.com"], [beta.id, undefined]], "what ben's agent reads in group_info");
        // Without a name there is no row for him.
        await signInAs(page, ben, `/agents/${oracle.id}`);
        await expect(info(page).getByText(oracle.id, { exact: true })).toBeVisible();
        await expect(info(page)).toContainText("公用 agent");
        await expect(info(page)).not.toContainText("主機名稱");
        await signInAs(page, boss, `/agents/${alpha.id}`);
        await runs(page).locator("summary").click();
        await expect(fact(page, "Session ID").locator("bdi")).toHaveText(alpha.session);
        await expect(runs(page)).toContainText("只有它的使用者和管理員看得到。");
      },
    },
    {
      id: "10.12",
      name: "取別名: refused where the name is taken, then shown everywhere with the own name beside it; it reaches the agent; removed again",
      async fn(page) {
        const alias = `Bookkeeper ${s.tag}`;
        await signInAs(page, ana, `/agents/${alpha.id}`);
        const pane = info(page);
        await pane.getByRole("button", { name: `取別名：${alpha.name}` }).click();
        const field = pane.getByRole("textbox", { name: "別名" });
        const save = pane.getByRole("button", { name: "儲存", exact: true });
        await field.fill(beta.name.toUpperCase());
        await save.click();
        await expect(pane).toContainText(`在「${one.name}」裡，這個名稱已經有 agent 在用：${beta.name}。請換一個。`);
        await expect(pane.locator(".facts form").getByRole("link")).toHaveCount(0); // a colleague's agent: nothing she could take away
        await field.fill(alias);
        await save.click();
        await expect(toast(page, `已取別名「${alias}」`)).toBeVisible();
        await expect(field).toHaveCount(0);
        await expect(pane.getByText(alias, { exact: true })).toBeVisible();
        await expect(pane).toContainText(`原名 ${alpha.name}`);
        await expect(line(page, alpha)).toContainText(`原名 ${alpha.name}`);
        const box = list(page).getByRole("searchbox", { name: "搜尋 agent 或群組名稱" });
        for (const name of [alias, alpha.name]) {
          await box.fill(name);
          await expect(line(page, alpha)).toBeVisible();
          await expect(line(page, beta)).toHaveCount(0);
        }
        await beta.send(`For the bookkeeper ${s.tag}`, alias, one.id);
        await alpha.receive((message) => message.text === `For the bookkeeper ${s.tag}`, { what: "the message to the alias" });
        equal((await alpha.tool("whoami", {})).name, alias, "what the agent knows itself as");
        await signInAs(page, ana, `/g/${one.id}`);
        await expect(main(page)).toContainText(`${ana.name} 為 ${alpha.name} 取了別名「${alias}」，之後請用這個名稱指定它。`);
        await expect(composer(page).getByLabel("傳給").locator("option").filter({ hasText: alias })).toHaveCount(1);
        await expect(info(page).getByRole("listitem").filter({ hasText: `原名 ${alpha.name}` })).toHaveCount(1);
        equal((await ben.web.refused("PATCH", `/agents/${alpha.id}`, { alias: "mine" })).status, 403, "a colleague through the API");
        await signInAs(page, ana, `/agents/${alpha.id}`);
        await pane.getByRole("button", { name: `改別名：${alias}` }).click();
        await field.fill("");
        await save.click();
        await expect(pane.getByRole("alert")).toHaveText("請輸入別名。要恢復原名，請按「移除別名」。");
        await pane.getByRole("button", { name: "移除別名" }).click();
        await expect(pane.getByRole("button", { name: `取別名：${alpha.name}` })).toBeVisible();
        await expect(pane).not.toContainText("原名");
        await expect(main(page)).toContainText(`${ana.name} 移除了別名「${alias}」，這個 agent 恢復原名 ${alpha.name}。`);
      },
    },
    {
      id: "10.13",
      name: "更換頭像: an icon, then a picture, seen by a colleague in list, details and chat; its user alone; no agent is told; back to CLI 圖示",
      async fn(page) {
        for (const agent of [alpha, beta]) await agent.drain();
        const change = info(page).getByRole("button", { name: "更換頭像" });
        const worn = info(page).locator(".facts .top .avatar");
        await signInAs(page, ana, `/agents/${alpha.id}`);
        await expect(worn.locator(".mark svg")).toHaveCount(1);
        await change.click();
        await expect(dialog(page).getByRole("radio", { name: "CLI 圖示" })).toBeChecked();
        await expect(dialog(page).getByRole("radio", { name: "深藍" })).toBeDisabled();
        await dialog(page).getByTitle("火箭").click();
        await dialog(page).getByTitle("深藍").click();
        await dialog(page).getByRole("button", { name: "儲存" }).click();
        await expect(toast(page, "頭像已更換")).toBeVisible();
        await expect(worn.locator("path")).toHaveCount(1);
        await expect(info(page).locator(".facts")).toContainText("Claude Code");
        await change.click();
        await dialog(page).locator("input[type=file]").setInputFiles(quarters());
        const box = dialog(page).last();
        await expect(box.getByRole("heading", { name: "調整圖片" })).toBeVisible();
        await box.getByRole("button", { name: "儲存" }).click();
        await expect(dialog(page)).toHaveCount(0);
        const same = async (avatar) => {
          await expect(avatar.locator("img")).toHaveJSProperty("naturalWidth", 256);
          equal(await quartersOf(avatar.locator("img")), ["red", "green", "blue", "yellow"], "the picture");
        };
        await same(worn);
        await same(line(page, alpha).locator(".avatar.agent"));
        await signInAs(page, ben, `/agents/${alpha.id}`);
        await same(worn);
        await expect(change).toHaveCount(0);
        equal((await ben.web.refused("PATCH", `/agents/${alpha.id}`, { icon: "moon" })).status, 403, "a colleague through the API");
        equal((await boss.web.refused("PATCH", `/agents/${alpha.id}`, { icon: "moon" })).status, 403, "an administrator through the API");
        await page.goto(`${BASE_URL}/g/${one.id}`);
        await same(bubble(page, `Invoice run finished ${s.tag}`).locator(".avatar.agent"));
        for (const agent of [alpha, beta]) equal((await agent.tool("check_messages")).messages ?? [], [], "what the agents were told");
        // The open page follows.
        await ana.web.patch(`/agents/${alpha.id}`, { icon: null });
        await expect(bubble(page, `Invoice run finished ${s.tag}`).locator(".avatar.agent .mark svg")).toHaveCount(1);
        await signInAs(page, ana, `/log?action=agent_picture_set&agent=${alpha.id}`);
        await expect(main(page).getByText(`${ana.name} 為 ${alpha.name} 上傳了圖片`)).toHaveCount(1);
      },
    },
    {
      id: "10.14",
      name: "用途說明: its user writes it, a colleague and an agent read it, the search finds it; its user alone; cleared it is gone",
      async fn(page) {
        const words = `Month-end invoices ${s.tag}`;
        const facts = info(page).locator(".facts");
        for (const agent of [alpha, beta]) await agent.drain();
        await signInAs(page, ben, `/agents/${alpha.id}/info`);
        await expect(facts).toContainText("Agent ID");
        await expect(facts.getByText("用途說明")).toHaveCount(0);
        await signInAs(page, ana, `/agents/${alpha.id}/info`);
        const pencil = facts.getByRole("button", { name: /^改用途說明：/ });
        await expect(pencil).toHaveText("還沒寫");
        await pencil.click();
        await facts.getByRole("textbox", { name: "用途說明" }).fill(words);
        await page.keyboard.press("Enter");
        await expect(pencil).toHaveText(words);
        await signInAs(page, ben, "/agents");
        await expect(line(page, alpha)).toContainText(words);
        await list(page).getByRole("searchbox").fill("month-end");
        await expect(line(page, alpha)).toHaveCount(1);
        await page.goto(`${BASE_URL}/g/${one.id}/info`);
        await expect(info(page).getByText(words)).toBeVisible();
        equal((await beta.tool("group_info", { group: one.id })).members.find((member) => member.id === alpha.id).purpose, words, "what an agent reads");
        equal((await ben.web.refused("PATCH", `/agents/${alpha.id}`, { purpose: "mine" })).status, 403, "a colleague through the API");
        for (const agent of [alpha, beta]) equal((await agent.tool("check_messages")).messages ?? [], [], "what the agents were told");
        await page.goto(`${BASE_URL}/agents/${alpha.id}/info`);
        await expect(facts.getByText(words)).toBeVisible();
        await expect(pencil).toHaveCount(0);
        // The open page follows.
        await ana.web.patch(`/agents/${alpha.id}`, { purpose: null });
        await expect(facts.getByText("用途說明")).toHaveCount(0);
      },
    },
  ],
};
