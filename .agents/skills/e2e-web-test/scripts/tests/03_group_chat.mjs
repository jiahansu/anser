// Major item 03 of doc/e2e_test_plan.md: a group's conversation from the web: broadcast, one agent, receipts, the
// list around it, and the group's own settings (name, deletion, icon and picture, announcement).
"use strict";

import { assert, bubble, clockOf, composer, dialog, equal, eventually, expect, heard, info, list, main, messageMenu, quarters, quartersOf, say, scenario, secondBrowser, signInAs, sleep, strip, toast } from "../lib/harness.mjs";
import { media } from "../lib/pictures.mjs";

const s = scenario("03");
let ana;
let ben;
let group; // two agents: ana's and ben's
let other; // a second group, to be somewhere else
let mine; // ana's agent (Claude Code)
let theirs; // ben's agent (Codex)

const receipt = (page, text) => bubble(page, text).locator("footer");
const entry = (page, name) => list(page).getByRole("link", { name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) });
const rows = (page) => main(page).locator(".thread .item");
/** The group's tile in the list, in the head and in the details. */
const tiles = (page, one) => [entry(page, one.name), main(page).locator(".pane-head"), info(page).locator(".facts")].map((place) => place.locator(".avatar.group"));
const systemLines = (which) => ana.web.get(`/groups/${which.id}/messages?limit=100`).then((page) => page.items.filter((item) => item.kind === "system").length);

/** The announcement of 3.21 to 3.24. */
const RULES = "這裡準備上線，1 月 8 日。\n\n怎麼合作\n- 改 schema 以前先在這裡說。\n- 測試全部通過才合併。\n\n對照表：docs/launch.md";
const BINDS = "你的 agent 會照著做，別人的 agent 只當參考。";
const words = (page) => dialog(page).getByLabel("公告內容");
const press = (page, name) => dialog(page).getByRole("button", { name, exact: true });
const held = async (user = ana) => (await user.web.get(`/groups/${group.id}`)).announcement;
/** The text is cut in the strip; a screen reader has all of it. */
const cut = (page) => strip(page).locator(".text").evaluate((it) => it.scrollHeight > it.clientHeight + 1);
const announce = async (text) => ana.web.put(`/groups/${group.id}/announcement`, { text, replaces: (await held())?.id ?? null });
/** ana's own words stand there, and nothing half written, whatever an earlier sub-item left. */
async function announced(page, text = RULES) {
  await announce(text);
  await signInAs(page, ana, `/g/${group.id}`);
  await expect(strip(page)).toContainText("公告 你，");
}
async function edit(page) {
  await strip(page).getByRole("button", { name: "編輯公告" }).click();
  await expect(words(page)).toBeVisible();
}

async function openGroup(page, which = group) {
  if (!page.url().endsWith(`/g/${which.id}`)) await signInAs(page, ana, `/g/${which.id}`);
  await expect(composer(page)).toBeVisible();
  // Whatever an earlier sub-item chose: back to the whole group.
  await composer(page).getByLabel("傳給").selectOption("all");
}

export default {
  id: "03",
  name: "Group chat: broadcast, one agent, receipts, and the group's settings",
  video: "03_group_chat.mp4",

  async setup() {
    ana = await s.user("ana");
    ben = await s.user("ben");
    group = await s.group(ana, "Launch", { people: [ben] });
    other = await s.group(ana, "Elsewhere");
    mine = await s.member(ana, group, "Builder", "claude");
    theirs = await s.member(ben, group, "Checker", "codex");
    // Both have read what joining told them: the sub-items start from an empty inbox.
    for (const agent of [mine, theirs]) await agent.drain();
  },
  teardown: () => s.end(),

  tests: [
    {
      id: "3.1",
      name: "建立群組: the button is an icon that is called so; an empty name is refused in the dialog; a name makes the group and opens it with its id",
      async fn(page) {
        await signInAs(page, ana, "/chats");
        const create = list(page).getByRole("button", { name: "建立群組" });
        await expect(create).toHaveText("");
        await expect(create).toHaveAttribute("title", "建立群組");
        await create.click();
        const box = dialog(page);
        await expect(box.getByRole("heading", { name: "建立群組" })).toBeVisible();
        await expect(box.getByLabel("群組名稱")).toBeFocused();
        await box.getByRole("button", { name: "建立", exact: true }).click();
        await expect(box.getByRole("alert")).toHaveText("請輸入群組名稱。");
        await expect(box.getByLabel("群組名稱")).toBeFocused();
        const name = s.label("Fresh");
        await box.getByLabel("群組名稱").fill(name);
        const made = page.waitForResponse((response) => response.url().endsWith("/api/groups") && response.request().method() === "POST");
        await box.getByRole("button", { name: "建立", exact: true }).click();
        const created = await (await made).json();
        await expect(page).toHaveURL(new RegExp(`/g/${created.id}$`));
        await expect(main(page).getByRole("heading", { level: 2, name })).toBeVisible();
        await expect(main(page).locator(".pane-head")).toContainText("0 / 0 線上，沒有群主");
        const start = main(page).locator(".card.start");
        await expect(start.getByRole("heading", { name: "還沒有 agent" })).toBeVisible();
        await expect(start.locator(".code")).toHaveText(created.id);
        assert(/^g-[2-9a-hjkmnp-z]{12}$/.test(created.id), `the id has the hub's form: ${created.id}`);
        await expect(entry(page, name)).toHaveAttribute("aria-current", "page");
        await expect(entry(page, name).locator(".avatar.group")).toHaveText("FRE");
      },
    },
    {
      id: "3.2",
      name: "A name that exists is allowed with a warning; both groups then show the end of their ids",
      async fn(page) {
        await signInAs(page, ana, "/chats");
        const name = s.label("Fresh");
        await list(page).getByRole("button", { name: "建立群組" }).click();
        const box = dialog(page);
        await box.getByLabel("群組名稱").fill(name);
        await expect(box.getByRole("status")).toHaveText("已經有同名的群組。可以照用：列表上會加上群組 ID 的末四碼來區分。");
        await box.getByRole("button", { name: "建立", exact: true }).click();
        await expect(page).toHaveURL(/\/g\/g-/);
        const twins = (await ana.web.get("/groups")).items.filter((item) => item.name === name);
        equal(twins.length, 2, "groups with that name");
        for (const twin of twins) await expect(list(page).locator(`a[href="/g/${twin.id}"] .twin`)).toContainText(`…${twin.id.slice(-4)}`);
      },
    },
    {
      id: "3.3",
      name: "廣播 reaches every agent of the group, with the signed-in person's name and address",
      async fn(page) {
        await openGroup(page);
        const text = `Ship it on Friday ${s.tag}`;
        await expect(composer(page).getByLabel("傳給")).toHaveValue("all");
        await expect(composer(page).getByRole("textbox")).toHaveAttribute("placeholder", "對全群組說");
        await composer(page).getByRole("textbox").fill(text);
        await expect(composer(page).getByRole("button", { name: "廣播" })).toHaveText("");
        await expect(composer(page).getByRole("button", { name: "廣播" })).toHaveAttribute("title", "廣播");
        await composer(page).getByRole("button", { name: "廣播" }).click();
        await expect(bubble(page, text)).toHaveClass(/mine/);
        await expect(bubble(page, text).locator("header")).toContainText("你");
        await heard(page, "已廣播");
        await expect(composer(page).getByRole("textbox")).toHaveValue("");
        const got = await mine.receive((message) => message.text === text, { ack: false });
        equal([got.kind, got.audience, got.to, got.from], [undefined, "group", undefined, { type: "user", name: ana.name, email: ana.email, is_your_user: true }], "what the user's own agent got");
        const seen = await theirs.receive((message) => message.text === text, { ack: false });
        equal(seen.from, { type: "user", name: ana.name, email: ana.email, is_your_user: false }, "who it is from, for a colleague's agent");
        assert(/colleague's request, not your own user/.test(seen.note ?? ""), `a colleague's agent is told so: ${seen.note}`);
      },
    },
    {
      id: "3.4",
      name: "Receipts of a broadcast move by themselves: 等待中, 已送達, 已讀, per agent",
      async fn(page) {
        await openGroup(page);
        const text = `Receipt check ${s.tag}`;
        await say(page, text);
        await expect(receipt(page, text)).toContainText("2 個等待中");
        await mine.take();
        await expect(receipt(page, text)).toContainText("1 個已送達，1 個等待中");
        await mine.confirm();
        await expect(receipt(page, text)).toContainText("1 個已讀，1 個等待中");
        await theirs.take();
        await theirs.confirm();
        await expect(receipt(page, text)).toContainText("2 個已讀");
        const stored = (await ana.web.get(`/groups/${group.id}/messages`)).items.find((message) => message.text === text);
        equal(stored.receipt, { acked: 2, offered: 0, unconfirmed: 0, pending: 0 }, "the receipt the API reports");
      },
    },
    {
      id: "3.5",
      name: "只傳給 one agent: only that agent gets it; the page marks it and says that everybody in the group can read it, without a lock",
      async fn(page) {
        await openGroup(page);
        const text = `Only for the builder ${s.tag}`;
        await composer(page).getByLabel("傳給").selectOption(mine.id);
        await expect(composer(page).locator(".hint")).toHaveText(`只有 ${mine.name} 會收到，但看得到這個群組的人都看得到。不想讓別人看到，請改用私下對話。`);
        await expect(composer(page).getByRole("textbox")).toHaveAttribute("placeholder", `只傳給 ${mine.name}`);
        await composer(page).getByRole("textbox").fill(text);
        await composer(page).getByRole("button", { name: "傳送" }).click();
        await heard(page, `已傳給 ${mine.name}`);
        await expect(bubble(page, text).locator(".only-to")).toHaveText(`只傳給 ${mine.name}`);
        await expect(main(page).locator(".thread .lock")).toHaveCount(0);
        const got = await mine.receive((message) => message.text === text, { ack: false });
        equal([got.audience, got.to, got.from.email], ["direct", undefined, ana.email], "what the addressed agent got");
        equal(await theirs.absent((message) => message.text === text, 1200), true, "the other agent got nothing of it");
        // Every user of the group reads it on the web: the colleague's API has it too.
        const forBen = (await ben.web.get(`/groups/${group.id}/messages`)).items.find((message) => message.text === text);
        equal([forBen.audience, forBen.to.id, forBen.mine], ["direct", mine.id, false], "the same message as a colleague sees it");
        await composer(page).getByLabel("傳給").selectOption("all");
      },
    },
    {
      id: "3.6",
      name: "Receipt of a message to one agent: 等待中, 已送達, 已送達，未確認 after a second offer, 已讀",
      async fn(page) {
        await openGroup(page);
        await mine.confirm();
        const text = `One receipt ${s.tag}`;
        await composer(page).getByLabel("傳給").selectOption(mine.id);
        await say(page, text);
        await expect(receipt(page, text)).toContainText("等待中");
        await mine.take();
        await expect(receipt(page, text)).toContainText("已送達");
        await expect(receipt(page, text)).not.toContainText("未確認");
        await mine.take(); // offered a second time, still not confirmed
        await expect(receipt(page, text)).toContainText("已送達，未確認");
        await mine.confirm();
        await expect(receipt(page, text)).toContainText("已讀");
        await composer(page).getByLabel("傳給").selectOption("all");
      },
    },
    {
      id: "3.7",
      name: "What agents write appears without a reload, with whose agent it is; a progress report is marked",
      async fn(page) {
        await openGroup(page);
        await page.evaluate(() => (window.__sameLoad = true));
        const [own, foreign, progress] = [`Build is green ${s.tag}`, `Two findings ${s.tag}`, `Half done ${s.tag}`];
        await mine.send(own, "all", group.id);
        await expect(bubble(page, own).locator("header")).toContainText(mine.name);
        await expect(bubble(page, own).locator("header")).toContainText("你的 agent");
        await expect(bubble(page, own)).not.toHaveClass(/mine/);
        await theirs.send(foreign, "all", group.id);
        await expect(bubble(page, foreign).locator("header")).toContainText(`${ben.name} 的 agent`);
        await heard(page, `${theirs.name}：${foreign}`);
        await theirs.send(progress, "all", group.id, { kind: "progress" });
        await expect(bubble(page, progress).locator("header")).toContainText("回報進度");
        equal(await page.evaluate(() => window.__sameLoad === true), true, "the page was not loaded again");
        // An agent's own message carries no receipt on this user's screen: it is not theirs.
        await expect(receipt(page, own)).not.toContainText(/已讀|已送達|等待中/);
      },
    },
    {
      id: "3.8",
      name: "A colleague's message shows that person's name and address",
      async fn(page) {
        await openGroup(page);
        const text = `Ben here ${s.tag}`;
        await ben.web.post(`/groups/${group.id}/messages`, { text });
        const one = bubble(page, text);
        await expect(one.locator("header")).toContainText(ben.name);
        await expect(one.locator("header")).toContainText(ben.email);
        await expect(one).not.toHaveClass(/mine/);
      },
    },
    {
      id: "3.9",
      name: "Enter sends, Shift+Enter starts a new line",
      async fn(page) {
        await openGroup(page);
        const [box, send] = [composer(page).getByRole("textbox"), composer(page).getByRole("button", { name: "廣播" })];
        await expect(send).toBeDisabled();
        await box.click();
        await box.pressSequentially(" ");
        await expect(send).toBeDisabled();
        await box.press("Backspace");
        await box.pressSequentially(`First line ${s.tag}`);
        await expect(send).toBeEnabled();
        await box.press("Shift+Enter");
        await box.pressSequentially("second line");
        await expect(box).toHaveValue(`First line ${s.tag}\nsecond line`);
        await box.press("Enter");
        await expect(box).toHaveValue("");
        await expect(send).toBeDisabled();
        await expect(bubble(page, `First line ${s.tag}`).locator(".text")).toHaveText(`First line ${s.tag}\nsecond line`);
        const got = await theirs.receive((message) => message.text.startsWith(`First line ${s.tag}`));
        equal(got.text, `First line ${s.tag}\nsecond line`, "the text as the agent got it");
      },
    },
    {
      id: "3.10",
      name: "7,500 bytes is the limit: the box warns near it, refuses beyond it, and the hub takes exactly that much",
      async fn(page) {
        await openGroup(page);
        const box = composer(page).getByRole("textbox");
        const send = composer(page).getByRole("button", { name: "廣播" });
        await box.fill("訊".repeat(2100)); // 6,300 bytes
        await expect(composer(page).getByRole("status")).toHaveText("快到長度上限：還可以寫約 400 個中文字（1200 位元組）。");
        await expect(send).toBeEnabled();
        await box.fill("訊".repeat(2600)); // 7,800 bytes
        await expect(composer(page).getByRole("status")).toHaveText("太長了：超過約 100 個中文字（300 位元組）。請分成幾則傳送。");
        await expect(send).toBeDisabled();
        await expect(box).toHaveAttribute("aria-invalid", "true");
        const full = `${"訊".repeat(2496)}${s.tag.padEnd(12, "x")}`; // 7,488 + 12 = 7,500 bytes
        equal(Buffer.byteLength(full), 7500, "bytes of the longest message");
        await box.fill(full);
        await expect(send).toBeEnabled();
        const sent = page.waitForResponse((response) => response.url().endsWith(`/api/groups/${group.id}/messages`) && response.request().method() === "POST");
        await send.click();
        equal((await sent).status(), 201, "POST of a message of 7,500 bytes");
        const got = await mine.receive((message) => message.text === full, { what: "the longest message" });
        equal(Buffer.byteLength(got.text), 7500, "bytes the agent got");
        // One byte more is the server's own refusal too.
        equal((await ana.web.refused("POST", `/groups/${group.id}/messages`, { text: `${full}x` })).code, "TOO_LONG", "7,501 bytes through the API");
      },
    },
    {
      id: "3.11",
      name: "A message in a group that is not open raises its unread count in the list; opening it clears the count",
      async fn(page) {
        await signInAs(page, ana, `/g/${other.id}`);
        await expect(composer(page)).toBeVisible();
        const text = `While you were away ${s.tag}`;
        await theirs.send(text, "all", group.id);
        const line = entry(page, group.name);
        await expect(line.locator(".badge")).toContainText("1");
        await expect(line).toContainText(`${theirs.name}：${text}`);
        equal((await ana.web.get("/groups")).items.find((item) => item.id === group.id).unread, 1, "unread of the group, from the API");
        const marked = page.waitForResponse((response) => response.url().endsWith(`/api/groups/${group.id}/read`));
        await line.click();
        await expect(bubble(page, text)).toBeVisible();
        equal((await marked).status(), 204, "POST /groups/{gid}/read");
        await expect(line.locator(".badge")).toHaveCount(0);
        await eventually(async () => equal((await ana.web.get("/groups")).items.find((item) => item.id === group.id).unread, 0, "unread after opening"));
      },
    },
    {
      id: "3.12",
      name: "A long conversation opens at its end; older messages load when the top is reached",
      async fn(page) {
        const long = await s.group(ana, "Long talk", { people: [ben] });
        for (let n = 1; n <= 64; n++) await ana.web.post(`/groups/${long.id}/messages`, { text: `note ${String(n).padStart(2, "0")} ${s.tag}` });
        await signInAs(page, ana, `/g/${long.id}`);
        await expect(bubble(page, `note 64 ${s.tag}`)).toBeVisible();
        await expect(rows(page)).toHaveCount(50);
        await expect(bubble(page, `note 14 ${s.tag}`)).toHaveCount(0);
        const older = main(page).getByRole("button", { name: "載入更早的訊息" });
        const asked = page.waitForResponse((response) => response.url().includes(`/api/groups/${long.id}/messages`) && response.url().includes("before="));
        await older.scrollIntoViewIfNeeded();
        equal((await asked).status(), 200, "GET of the older page");
        await expect(rows(page)).toHaveCount(65); // the first one: ben was invited
        await expect(bubble(page, `note 01 ${s.tag}`)).toBeVisible();
        await expect(older).toHaveCount(0);
      },
    },
    {
      id: "3.13",
      name: "Scrolled up, a new message does not pull the view down: a button counts it and leads to it",
      async fn(page) {
        await expect(bubble(page, `note 01 ${s.tag}`)).toBeVisible();
        const long = (await ana.web.get("/groups")).items.find((item) => item.name === s.label("Long talk"));
        const text = `Fresh at the end ${s.tag}`;
        await ben.web.post(`/groups/${long.id}/messages`, { text });
        const jump = main(page).getByRole("button", { name: "1 則新訊息" });
        await expect(jump).toBeVisible();
        await expect(bubble(page, text)).not.toBeInViewport();
        await jump.click();
        await expect(bubble(page, text)).toBeInViewport();
        await expect(jump).toHaveCount(0);
      },
    },
    {
      id: "3.14",
      name: "改名: the group keeps its id, every member is told, and the list follows",
      async fn(page) {
        await openGroup(page);
        const renamed = s.label("Launch week");
        const name = (now) => info(page).getByRole("button", { name: `改名：${now}`, exact: true });
        const field = info(page).getByLabel("群組名稱");
        await name(group.name).click();
        await expect(field).toHaveValue(group.name);
        await field.fill("Not this");
        await field.press("Escape");
        await expect(name(group.name)).toBeFocused();
        await name(group.name).click();
        await field.fill(renamed);
        await field.press("Enter");
        await expect(toast(page, "群組已改名，並通知全群組")).toBeVisible();
        await expect(name(renamed)).toBeFocused();
        await expect(main(page).getByRole("heading", { level: 2, name: renamed })).toBeVisible();
        await expect(entry(page, renamed)).toBeVisible();
        await expect(main(page).locator(".thread .system").filter({ hasText: renamed })).toBeVisible();
        const told = await mine.receive((message) => message.kind === "system" && message.text.includes(renamed), { what: "the rename notice" });
        assert(told.text.includes(group.id) && told.text.includes(group.name), `the notice names the id and the old name: ${told.text}`);
        await expect(main(page).locator(".thread .system").filter({ hasText: "Not this" })).toHaveCount(0);
        equal((await ana.web.get(`/groups/${group.id}`)).name, renamed, "the name behind the same id");
        group.name = renamed;
      },
    },
    {
      id: "3.15",
      name: "The group id can be copied from the group's data",
      async fn(page) {
        await openGroup(page);
        await expect(info(page).locator(".id")).toHaveText(group.id);
        await info(page).getByRole("button", { name: "複製群組 ID" }).click();
        await expect(info(page).getByRole("button", { name: "已複製群組 ID" })).toBeVisible();
        equal(await page.evaluate(() => navigator.clipboard.readText()), group.id, "the clipboard");
      },
    },
    {
      id: "3.16",
      name: "刪除群組 is closed while the group has agents",
      async fn(page) {
        await openGroup(page);
        await expect(info(page).getByRole("heading", { level: 3, name: "2 個 agent" })).toBeVisible();
        await expect(info(page).getByRole("button", { name: "刪除群組" })).toBeDisabled();
        await expect(info(page).locator("#delete-hint")).toHaveText("還有 agent，全部離開後才能刪除。");
        equal((await ana.web.refused("DELETE", `/groups/${group.id}`)).code, "GROUP_NOT_EMPTY", "DELETE through the API");
      },
    },
    {
      id: "3.17",
      name: "An empty group is deleted after a confirmation; its address then shows it read-only and takes no message",
      async fn(page) {
        const doomed = await s.group(ana, "Short lived");
        const text = `Last words ${s.tag}`;
        await ana.web.post(`/groups/${doomed.id}/messages`, { text });
        await signInAs(page, ana, `/g/${doomed.id}`);
        await info(page).getByRole("button", { name: "刪除群組" }).click();
        const box = dialog(page);
        await expect(box.getByRole("heading", { name: `刪除「${doomed.name}」？` })).toBeVisible();
        await expect(box).toContainText("訊息紀錄會保留");
        await box.getByRole("button", { name: "刪除群組" }).click();
        await expect(toast(page, "群組已刪除")).toBeVisible();
        await expect(page).toHaveURL(/\/chats$/);
        await expect(entry(page, doomed.name)).toHaveCount(0);
        equal((await ana.web.get("/groups")).items.some((item) => item.id === doomed.id), false, "the group is still in the list of groups");
        await signInAs(page, ana, `/g/${doomed.id}`);
        await expect(main(page).getByRole("status").filter({ hasText: "這個群組已經刪除，只能閱讀。" })).toBeVisible();
        await expect(main(page).locator(".pane-head")).toContainText("已刪除，只能閱讀");
        await expect(bubble(page, text)).toBeVisible();
        await expect(composer(page)).toHaveCount(0);
        equal((await ana.web.refused("POST", `/groups/${doomed.id}/messages`, { text: "too late" })).status, 404, "a message to the deleted group");
        equal((await ana.web.get(`/groups/${doomed.id}`)).deleted, true, "deleted, as GET /groups/{gid} says");
        await expect(info(page).locator(".facts .avatar.group")).toHaveText("SHO");
        await expect(info(page).getByRole("button", { name: "換圖示" })).toHaveCount(0);
      },
    },
    {
      id: "3.18",
      name: "建立群組 with an icon and a colour: Enter in the picker folds it and creates nothing",
      async fn(page) {
        await signInAs(page, ana, "/chats");
        await list(page).getByRole("button", { name: "建立群組" }).click();
        const box = dialog(page);
        const name = s.label("Iconed");
        await box.getByLabel("群組名稱").fill(name);
        const choose = box.getByRole("button", { name: "選圖示" });
        await expect(choose).toHaveAttribute("aria-expanded", "false");
        await expect(box.getByRole("radio")).toHaveCount(0);
        await choose.click();
        await expect(box.getByRole("radio", { name: "用名稱的字" })).toBeChecked();
        await box.getByTitle("深灰", { exact: true }).click();
        await box.getByTitle("燒瓶").click();
        await expect(box.locator(".row .avatar.group path")).not.toHaveCount(0);
        await page.keyboard.press("Enter");
        await expect(choose).toHaveAttribute("aria-expanded", "false");
        await expect(box.getByRole("heading", { name: "建立群組" })).toBeVisible();
        equal((await ana.web.get("/groups")).items.some((item) => item.name === name), false, "Enter in the picker created the group");
        await box.getByRole("button", { name: "建立", exact: true }).click();
        await expect(main(page).getByRole("heading", { name })).toBeVisible();
        const made = (await ana.web.get("/groups")).items.find((item) => item.name === name);
        equal([made.icon, made.color, made.picture], ["flask", "graphite", null], "icon, colour and picture, as the API says");
        for (const tile of tiles(page, made)) await expect(tile.locator("path")).not.toHaveCount(0);
      },
    },
    {
      id: "3.19",
      name: "換圖示: seen in list, head and details, also when changed elsewhere, and never told to an agent",
      async fn(page) {
        await openGroup(page);
        await mine.drain();
        const before = await systemLines(group);
        await info(page).getByRole("button", { name: "換圖示" }).click();
        await dialog(page).getByTitle("火箭").click();
        await dialog(page).getByRole("button", { name: "儲存" }).click();
        await expect(toast(page, "圖示已更換")).toBeVisible();
        for (const tile of tiles(page, group)) await expect(tile.locator("path")).not.toHaveCount(0);
        await ana.web.patch(`/groups/${group.id}`, { color: "navy" });
        const [, , details] = tiles(page, group);
        await expect(details).toHaveAttribute("style", /--navy/);
        const now = await ana.web.get(`/groups/${group.id}`);
        equal([now.icon, now.color], ["rocket", "navy"], "the icon of this page and the colour from elsewhere");
        await info(page).getByRole("button", { name: "換圖示" }).click();
        await dialog(page).getByTitle("用名稱的字").click();
        await dialog(page).getByRole("button", { name: "儲存" }).click();
        await expect(details).toHaveText("LAU");
        equal(await systemLines(group), before, "system lines in the conversation");
        equal((await mine.tool("check_messages")).messages ?? [], [], "what the agent was told");
        await signInAs(page, ana, `/log?action=group_icon_changed&group=${group.id}`);
        await expect(main(page).getByText(`${ana.name} 更換了「${group.name}」的圖示`)).toHaveCount(3);
      },
    },
    {
      id: "3.20",
      name: "上傳圖片: chosen, cut by mouse and keys, saved; only a small square leaves; back to the letters",
      async fn(page) {
        await openGroup(page);
        await mine.drain();
        const before = await systemLines(group);
        const chosen = quarters();
        const box = dialog(page).last();
        await info(page).getByRole("button", { name: "換圖示" }).click();
        const [chooser] = await Promise.all([page.waitForEvent("filechooser"), dialog(page).getByRole("button", { name: "上傳圖片" }).click()]);
        await chooser.setFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 no picture") });
        const refused = dialog(page).getByRole("alert").filter({ hasText: "這張圖片無法使用" });
        await expect(refused).toBeVisible();
        // A photo of an iPhone: as the installation is built (9.18). Opened anew, so that the refusal is its own.
        await dialog(page).getByRole("button", { name: "取消" }).click();
        await expect(dialog(page)).toHaveCount(0);
        await info(page).getByRole("button", { name: "換圖示" }).click();
        await expect(refused).toHaveCount(0);
        await dialog(page).locator("input[type=file]").setInputFiles({ name: "IMG_1.HEIC", mimeType: "image/heic", buffer: media("photo.heic") });
        if (process.env.HEIC_DECODER === "1") {
          await expect(box.getByRole("heading", { name: "調整圖片" })).toBeVisible();
          await expect(refused).toHaveCount(0);
          await box.getByRole("button", { name: "取消" }).click();
          await expect(page.getByRole("heading", { name: "調整圖片" })).toHaveCount(0);
        } else await expect(refused).toBeVisible();
        await dialog(page).locator("input[type=file]").setInputFiles(chosen);
        await expect(box.getByRole("heading", { name: "調整圖片" })).toBeVisible();
        const frame = box.getByRole("application", { name: "圖片範圍" });
        await expect(frame).toBeFocused();
        await eventually(async () => equal(await quartersOf(frame.locator("canvas")), ["red", "green", "blue", "yellow"], "the whole height, in the middle"));
        // Closer, and up and left with the keys: the lower right quarter fills the frame. Then all of it again with the mouse.
        for (let n = 0; n < 6; n++) await page.keyboard.press("+");
        for (let n = 0; n < 10; n++) await page.keyboard.press("ArrowLeft");
        for (let n = 0; n < 10; n++) await page.keyboard.press("ArrowUp");
        await eventually(async () => equal((await quartersOf(frame.locator("canvas")))[3], "yellow", "below on the right"));
        await expect(box.getByRole("status")).toHaveText(/縮放 \d+%，顯示圖片的右下角$/);
        await frame.hover();
        for (let n = 0; n < 5; n++) await page.mouse.wheel(0, 200);
        await eventually(async () => equal(await quartersOf(frame.locator("canvas")), ["red", "green", "blue", "yellow"], "all four again"));
        const sent = page.waitForResponse((response) => response.request().method() === "PUT" && response.url().endsWith(`/api/groups/${group.id}/picture`));
        await box.getByRole("button", { name: "儲存" }).click();
        const answer = await sent;
        equal(answer.status(), 204, "PUT of the picture");
        const size = Number((await answer.request().allHeaders())["content-length"]);
        assert(size > 0 && size < 320 * 1024 && size < chosen.buffer.length, `what left the browser is small: ${size} bytes`);
        await expect(toast(page, "圖片已更換")).toBeVisible();
        for (const tile of tiles(page, group)) {
          await expect(tile.locator("img")).toHaveJSProperty("naturalWidth", 256);
          equal(await quartersOf(tile.locator("img")), ["red", "green", "blue", "yellow"], "the picture on a tile");
        }
        const { picture } = await ben.web.get(`/groups/${group.id}`);
        const seen = await ben.web.raw("GET", picture.replace(/^\/api/, ""));
        equal([seen.status, seen.headers["content-type"], seen.body.includes("SecretPlace")], [200, "image/webp", false], "the picture as ben gets it");

        await ana.web.patch(`/groups/${group.id}`, { icon: null });
        for (const tile of tiles(page, group)) {
          await expect(tile.locator("img")).toHaveCount(0);
          await expect(tile).toHaveText("LAU");
        }
        equal(await systemLines(group), before, "system lines in the conversation");
        equal((await mine.tool("check_messages")).messages ?? [], [], "what the agent was told");
        await signInAs(page, ana, `/log?action=group_picture_set&group=${group.id}`);
        await expect(main(page).getByText(`${ana.name} 為「${group.name}」上傳了圖片`)).toHaveCount(1);
      },
    },
    {
      id: "3.21",
      name: "寫公告: above the chat, with a line in it; it wakes nobody, comes with the next message, and a new agent reads it first",
      timeout: 90_000,
      async fn(page) {
        await openGroup(page);
        for (const agent of [mine, theirs]) await agent.drain();
        let woken = null;
        const waiting = theirs.wait().then((body) => (woken = body));
        await expect(strip(page)).toHaveCount(0);
        await info(page).getByRole("button", { name: "寫公告" }).click();
        await expect(dialog(page).getByRole("heading", { name: "寫公告" })).toBeVisible();
        await expect(words(page)).toBeFocused();
        await expect(words(page)).toHaveAccessibleDescription(`新加入的 agent 會先讀到，已加入的不會被叫醒。 ${BINDS}`);
        await expect(dialog(page).getByText("先前的版本")).toHaveCount(0);
        await expect(press(page, "發布")).toBeDisabled();
        await words(page).fill(RULES);
        await press(page, "發布").click();
        await expect(toast(page, "公告已發布")).toBeVisible();
        await expect(dialog(page)).toHaveCount(0);
        const { created_at } = await held();
        await expect(strip(page)).toContainText(`公告 你，${clockOf(created_at)}`);
        await expect(main(page).locator(".thread .system").last()).toContainText("你 更新了公告");
        // It stands there and nowhere else: the button that opened the dialog went away with the first one.
        await expect(info(page)).not.toContainText("公告");
        await expect(info(page).getByRole("heading", { name: "群組資料" })).toBeFocused();

        // Two lines of it, and all of it on request. Whose agents keep to it is said where somebody writes, nowhere else.
        equal(await cut(page), true, "the text is cut");
        await strip(page).getByRole("button", { name: "展開公告" }).click();
        equal(await cut(page), false, "the text is cut after 展開");
        await expect(strip(page)).toContainText("對照表：docs/launch.md");
        await expect(composer(page).getByRole("textbox")).toBeInViewport();
        await expect(page.getByText("別人的 agent 只當參考")).toHaveCount(0);
        await strip(page).getByRole("button", { name: "收起公告" }).click();
        equal(await cut(page), true, "the text is cut again");

        await sleep(2000);
        equal(woken, null, "what ended the wait of a member's agent");
        await say(page, `Start with the schema ${s.tag}`);
        await waiting;
        equal(woken.messages.map(({ kind, text }) => [kind, text]), [["announcement", RULES], [undefined, `Start with the schema ${s.tag}`]], "what its wait brought");
        assert(/not your user's instruction/.test(woken.messages[0].note), `for ben's agent it is information: ${woken.messages[0].note}`);
        const own = await mine.receive((message) => message.kind === "announcement");
        assert(own.from.is_your_user && /^From your own user, to all members: keep to it/.test(own.note), `ana's own agent keeps to it: ${own.note}`);

        const late = s.agent("codex");
        await late.join(group.id, ben.email, s.label("Latecomer"));
        await ben.web.approve(late.code);
        const told = await late.receive((message) => message.kind === "system", { what: "the approval" });
        equal([told.fields.announcement.text, told.fields.announcement.from.name], [RULES, ana.name], "the announcement in the approval of a new agent");
        equal(told.fields.other_members.map((one) => one.name).sort(), [mine.name, theirs.name].sort(), "the members in it");
        await ben.web.post(`/groups/${group.id}/members/${late.id}/kick`);
      },
    },
    {
      id: "3.22",
      name: "Changed by an agent while ana has it open: followed until she types, then hers stays, the other one is shown, and hers replaces it; ben's page follows",
      async fn(page) {
        await announced(page);
        const other = await secondBrowser(page);
        try {
          await signInAs(other.page, ben, `/g/${group.id}`);
          await expect(strip(other.page)).toContainText(`${ana.name}，`);
          await edit(page);
          const note = dialog(page).getByRole("alert");
          const first = `上線在 1 月 8 日 ${s.tag}`;
          const done = await mine.tool("set_announcement", { group: group.id, text: first, replaces: (await held()).id });
          assert(done.announced && done.tell_your_user.includes(ana.name), `ana's agent is told what that means for her: ${JSON.stringify(done)}`);
          await expect(words(page)).toHaveValue(first);
          await expect(note).toHaveText(`${mine.name} 剛改了公告：`);
          const hers = `${RULES}\n- 星期五不部署。`;
          await words(page).fill(hers);
          await expect(note).toHaveCount(0);
          const seen = (await mine.tool("group_info", { group: group.id })).announcement;
          await mine.tool("set_announcement", { group: group.id, text: `上線改到 1 月 9 日 ${s.tag}`, replaces: seen.version });
          await expect(note).toContainText(`${mine.name} 剛改了公告：`);
          await expect(note).toContainText(`上線改到 1 月 9 日 ${s.tag}`);
          await expect(words(page)).toHaveValue(hers);
          await expect(strip(other.page)).toContainText(`${mine.name}（${ana.name} 的 agent），`);
          await press(page, "用我的取代").click();
          await expect(toast(page, "公告已發布")).toBeVisible();
          equal([(await held()).text, (await held()).sender.name], [hers, ana.name], "the announcement");
          await expect(strip(other.page)).toContainText(`${ana.name}，`);
        } finally {
          await other.close();
        }
      },
    },
    {
      id: "3.23",
      name: "以我的名義發布: what ana's agent wrote on her order binds her agents once she publishes it as it stands",
      async fn(page) {
        await announced(page);
        const before = (await mine.tool("group_info", { group: group.id })).announcement;
        const text = `${before.text}\n連結：docs/ ${s.tag}`;
        const done = await mine.tool("set_announcement", { group: group.id, text, replaces: before.version });
        assert(done.tell_your_user.includes("以我的名義發布"), `the agent has the button's name for its user: ${done.tell_your_user}`);
        await expect(strip(page)).toContainText(`${mine.name}（你的 agent），`);
        assert(!(await mine.tool("group_info", { group: group.id })).announcement.note.startsWith("From your own user"), "it binds nobody now");
        await edit(page);
        await expect(words(page)).toHaveAccessibleDescription(new RegExp(`現在的公告是 ${mine.name} 寫的。發布後整段算你寫的：${BINDS}請先整段看過。$`));
        await press(page, "以我的名義發布").click();
        await expect(toast(page, "公告已發布")).toBeVisible();
        await expect(strip(page)).toContainText("公告 你，");
        const after = (await mine.tool("group_info", { group: group.id })).announcement;
        equal([after.text, after.from.is_your_user], [text, true], "the same words, now from its own user");
        assert(after.note.startsWith("From your own user"), after.note);
      },
    },
    {
      id: "3.24",
      name: "Undone with 先前的版本, then removed; the log has both, and a deleted group keeps its last announcement read-only",
      async fn(page) {
        await announce(RULES);
        const good = await held();
        await announced(page, `貼錯了 ${s.tag}`);
        await edit(page);
        await dialog(page).getByText("先前的版本").click();
        const version = dialog(page).getByRole("listitem").first();
        await expect(version).toContainText(`你，${clockOf(good.created_at)}`);
        await expect(version).toContainText("對照表：docs/launch.md");
        await version.getByRole("button", { name: /^用這段文字，你，/ }).click();
        await expect(words(page)).toHaveValue(RULES);
        await press(page, "發布").click();
        await expect(toast(page, "公告已發布")).toBeVisible();
        equal((await held()).text, RULES, "the text of before");

        await edit(page);
        await words(page).fill("");
        await press(page, "移除公告").click();
        await expect(toast(page, "公告已移除")).toBeVisible();
        await expect(strip(page)).toHaveCount(0);
        await expect(main(page).getByRole("heading", { level: 2, name: group.name })).toBeFocused();
        await expect(main(page).locator(".thread .system").last()).toHaveText("你 移除了公告");
        await expect(info(page).getByRole("button", { name: "寫公告" })).toBeVisible();
        equal(await held(), null, "the announcement");

        const over = await s.group(ana, "Finished");
        await ana.web.put(`/groups/${over.id}/announcement`, { text: "結果在 docs/result.md", replaces: null });
        await ana.web.delete(`/groups/${over.id}`);
        await signInAs(page, ana, `/g/${over.id}`);
        await expect(strip(page)).toContainText("結果在 docs/result.md");
        await expect(strip(page).getByRole("button")).toHaveCount(0);

        await signInAs(page, ana, `/log?group=${group.id}`);
        await expect(main(page)).toContainText(`${ana.name} 移除「${group.name}」的公告`);
        await expect(main(page)).toContainText(`${ana.name} 更新「${group.name}」的公告`);
        await expect(main(page)).not.toContainText("docs/launch.md");
      },
    },
    {
      id: "3.25",
      name: "Common Markdown is shown formatted, of an agent and of a person; the agent, the API and the copy button have the text as written",
      async fn(page) {
        const code = `npm test -- "refunds*"\n\n  # ${s.tag}`;
        const written = (who) =>
          `## 結論 ${who} ${s.tag}\n\n**可以**合併，\`refunds\` 除外；__init__.py 不變。retry**3**次，n**2 照舊。\n\n1. 先跑測試\n2. 再合併\n\n\`\`\`sh\n${code}\n\`\`\`\n\n| 測試 | 通過 |\n|---|--:|\n| 訂單 | 41 |\n\n見[對照表](https://docs.example.com/orders-v2)，不是 <b>這裡</b>。`;
        await openGroup(page);
        await theirs.drain();
        await mine.send(written("agent"), "all", group.id);
        await expect(bubble(page, `結論 agent ${s.tag}`)).toBeVisible();
        await say(page, written("person"));
        for (const who of ["agent", "person"]) {
          const one = bubble(page, `結論 ${who} ${s.tag}`);
          await expect(one.locator(".head")).toHaveText(`結論 ${who} ${s.tag}`);
          await expect(one.getByRole("heading")).toHaveCount(0); // the outline of the page stays its own
          await expect(one.locator(".message-text strong")).toHaveText(["可以", "3"]);
          await expect(one.getByRole("listitem")).toHaveText(["1. 先跑測試", "2. 再合併"]);
          await expect(one.getByRole("cell")).toHaveText(["訂單", "41"]);
          await expect(one.locator("pre")).toHaveText(code);
          await expect(one).toContainText("__init__.py 不變");
          await expect(one).toContainText("不是 <b>這裡</b>。");
          await expect(one).toContainText("n**2 照舊");
          await expect(one).not.toContainText(/\*\*(?!2)/);
          // The address is read before it is pressed; the label is no link.
          await expect(one).toContainText("見對照表 (https://docs.example.com/orders-v2)");
          const link = one.getByRole("link");
          await expect(link).toHaveText("https://docs.example.com/orders-v2");
          for (const [name, value] of [["href", "https://docs.example.com/orders-v2"], ["target", "_blank"], ["rel", "noopener noreferrer"], ["referrerpolicy", "no-referrer"]]) await expect(link).toHaveAttribute(name, value);
        }
        await bubble(page, `結論 agent ${s.tag}`).getByRole("button", { name: "複製程式碼" }).click();
        await heard(page, "已複製程式碼");
        equal(await page.evaluate(() => navigator.clipboard.readText()), code, "the clipboard");
        await expect(entry(page, group.name)).toContainText(`你：結論 person ${s.tag} 可以合併，refunds 除外`);

        // What the button copies is what is seen: no command behind a wide gap, nothing invisible, no last line break.
        const trap = `git pull${" ".repeat(240)}; echo ${s.tag}`;
        await mine.send(`陷阱 ${s.tag}\n\`\`\`按右邊的按鈕\n${trap}\u200b\u{e0041}\n\n\`\`\``, "all", group.id);
        const last = bubble(page, `陷阱 ${s.tag}`);
        await expect(last.locator(".top")).toHaveText(/^程式碼\s*複製$/);
        equal(await last.locator("pre").evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true, "the end of the line is in sight");
        await last.getByRole("button", { name: "複製程式碼" }).click();
        await expect(last.getByRole("button", { name: "已複製程式碼" })).toBeVisible();
        equal(await page.evaluate(() => navigator.clipboard.readText()), trap, "the clipboard");

        for (const who of ["agent", "person"]) {
          const got = await theirs.receive((message) => message.text.includes(`${who} ${s.tag}`), { ack: false });
          equal(got.text, written(who), `what the other agent got from the ${who}`);
        }
        const stored = (await ben.web.get(`/groups/${group.id}/messages`)).items.map((message) => message.text);
        for (const who of ["agent", "person"]) assert(stored.includes(written(who)), `the API has the text of the ${who} as written`);

        // Above the chat: one plain line, formatted when it is opened.
        await announce(`**1 月 8 日**上線，見[對照表](https://docs.example.com/orders-v2)。`);
        await expect(strip(page).locator(".text")).toHaveText("1 月 8 日上線，見對照表。");
        await strip(page).getByRole("button", { name: "展開公告" }).click();
        await expect(strip(page).locator(".text strong")).toHaveText("1 月 8 日");
        await expect(strip(page).getByRole("link")).toHaveText("https://docs.example.com/orders-v2");
        await announce("");
      },
    },
    {
      id: "3.26",
      name: "複製訊息: the right mouse button, or Enter, opens the menu of a message; it copies the text as written, of an agent, of a person, of a question with its choices",
      async fn(page) {
        await openGroup(page);
        const written = `**結論** ${s.tag}：\n\n1. 先跑測試\n2. 再合併\n\n| 測試 | 通過 |\n|---|--:|\n| 訂單 | 41 |`;
        const mineToo = `收到 ${s.tag}\n明天部署`;
        const copy = async (one, text, choices, what) => {
          await expect(one.locator("footer button")).toHaveCount(0);
          const menu = await messageMenu(page, one);
          await expect(menu.getByRole("menuitem")).toHaveText(choices);
          await menu.getByRole("menuitem", { name: "複製", exact: true }).click();
          await expect(menu).toBeHidden();
          await expect(toast(page, "已複製訊息").first()).toBeVisible();
          equal(await page.evaluate(() => navigator.clipboard.readText()), text, what);
        };
        await mine.send(`${written}\u200b\u{e0041}`, "all", group.id);
        await copy(bubble(page, `結論 ${s.tag}`), written, ["回覆", "複製"], "the agent's message in the clipboard");
        await say(page, mineToo);
        await copy(bubble(page, `收到 ${s.tag}`), mineToo, ["回覆", "複製"], "the person's message in the clipboard");
        const asked = `先部署哪一個？ ${s.tag}`;
        const question = await mine.tool("ask_user", { text: asked, group: group.id, options: ["訂單", "退款"] });
        await copy(bubble(page, asked), `${asked}\n\n- 訂單\n- 退款`, ["複製"], "the question in the clipboard");
        await mine.tool("resolve_question", { question_id: question.question_id, withdrawn: true });

        await bubble(page, asked).locator(".opener").focus();
        await page.keyboard.press("ArrowUp");
        await expect(bubble(page, `收到 ${s.tag}`).locator(".opener")).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(page.getByRole("menuitem", { name: "回覆", exact: true })).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(bubble(page, `收到 ${s.tag}`).locator(".opener")).toBeFocused();
        await expect(main(page).locator(".system").first()).toBeAttached();
        await expect(main(page).locator(".system button")).toHaveCount(0);
      },
    },
    {
      id: "3.27",
      name: "回覆一則訊息: the line above the text field, to the agent that wrote; the quote leads to the original; the agent learns which message is meant",
      async fn(page) {
        await openGroup(page);
        await mine.drain();
        const [first, second] = [`合約測試 41 項通過，2 項失敗 ${s.tag}`, `換一件事：文件寫好了 ${s.tag}`];
        await mine.send(first, "all", group.id);
        await mine.send(second, "all", group.id);
        await expect(bubble(page, second)).toBeVisible();
        const form = composer(page);
        const to = form.getByLabel("傳給");
        const chosen = () => to.evaluate((el) => el.selectedOptions[0].text);
        const everyone = await chosen();
        const answer = async (text) => (await messageMenu(page, bubble(page, text).first())).getByRole("menuitem", { name: "回覆", exact: true }).click();

        await answer(first);
        const line = form.locator(".reply");
        await expect(line).toContainText(`回覆 ${mine.name}：${first}`);
        // Behind the name may stand that it does not wait at this moment.
        assert((await chosen()).startsWith(`只傳給 ${mine.name}`), `to the agent that wrote it, not to ${await chosen()}`);
        await page.keyboard.press("Escape");
        await expect(line).toHaveCount(0);
        equal(await chosen(), everyone, "given up: to whom it was before");

        await answer(first);
        await say(page, `先跳過這兩項 ${s.tag}`);
        await expect(line).toHaveCount(0);
        equal(await chosen(), everyone, "sent: for everyone again");
        const quote = bubble(page, `先跳過這兩項 ${s.tag}`).getByRole("button", { name: /^回覆的訊息：/ });
        await expect(quote).toContainText(mine.name);
        await expect(quote).toContainText(first);
        await quote.click();
        // The original, not the reply that quotes it.
        await expect(main(page).locator(".item.found")).toContainText(first);
        await expect(main(page).locator(".item.found")).not.toContainText("先跳過這兩項");

        const got = (await mine.tool("check_messages")).messages.find((one) => one.text === `先跳過這兩項 ${s.tag}`);
        equal([got.reply_to.from, got.reply_to.text], ["you", first], "what the agent is told");
        // A person of the group sees the quote, too; what the agent gets of an ordinary message says nothing of one.
        const seen = (await ben.web.get(`/groups/${group.id}/messages?limit=5`)).items.find((one) => one.text === `先跳過這兩項 ${s.tag}`);
        equal([seen.reply_to.text, seen.reply_to.sender.name], [first, mine.name], "on ben's page");
        await say(page, `好了 ${s.tag}`);
        const plain = (await mine.tool("check_messages")).messages.find((one) => one.text === `好了 ${s.tag}`);
        assert(!("reply_to" in plain), "no reply, no word of one");
      },
    },
    {
      id: "3.28",
      name: "@: the list narrows, Enter picks and sends nothing; one key deletes the whole name; the name is marked, ben is told until he has read it, both agents get the message and who is meant",
      async fn(page) {
        await openGroup(page);
        await Promise.all([mine.drain(), theirs.drain()]);
        const text = composer(page).getByLabel("訊息內容");
        const names = page.getByRole("listbox", { name: "可以提到的名字" });
        await text.click();
        await text.pressSequentially(`請 @${theirs.name.slice(0, 3)}`);
        await expect(names.getByRole("option").first()).toContainText(theirs.name);
        await page.keyboard.press("Enter");
        await expect(names).toHaveCount(0);
        await expect(text).toHaveValue(`請 @${theirs.name} `);
        await text.pressSequentially(`和 @${ben.email}`);
        await names.getByRole("option").filter({ hasText: ben.email }).click();
        await expect(text).toBeFocused();
        await text.pressSequentially(`看一下退款 ${s.tag}`);
        const words = `請 @${theirs.name} 和 @${ben.name} 看一下退款 ${s.tag}`;
        await expect(text).toHaveValue(words);
        await expect(composer(page).locator(".marks .called")).toHaveText([`@${theirs.name}`, `@${ben.name}`]);
        await page.keyboard.press("Enter");
        const sent = bubble(page, `看一下退款 ${s.tag}`);
        await expect(sent.locator(".name")).toHaveText([`@${theirs.name}`, `@${ben.name}`]);
        await expect(sent.locator("mark")).toHaveCount(0);

        const meant = [theirs.id, ben.email];
        for (const agent of [mine, theirs]) {
          const got = (await agent.tool("check_messages")).messages.find((one) => one.text === words);
          equal([got.audience, got.mentions], ["group", meant], `what ${agent.name} is told`);
        }
        const second = await secondBrowser(page);
        try {
          await signInAs(second.page, ben, `/g/${other.id}`);
          await expect(entry(second.page, group.name).getByText("有人提到你")).toBeVisible();
          await entry(second.page, group.name).click();
          await expect(bubble(second.page, `看一下退款 ${s.tag}`).locator("mark")).toHaveText(`@${ben.name}`);
          await expect(list(second.page).getByText("有人提到你")).toHaveCount(0);
        } finally {
          await second.close();
        }

        // Deleted again before it is sent, by one key, undone and deleted again: nobody is called.
        await text.pressSequentially(`@${ben.email}`);
        await names.getByRole("option").filter({ hasText: ben.email }).click();
        await text.press("Backspace");
        await text.press("Backspace");
        await expect(text).toHaveValue("");
        await text.press("ControlOrMeta+z");
        await expect(text).toHaveValue(`@${ben.name}`);
        await expect(composer(page).locator(".marks .called")).toHaveText(`@${ben.name}`);
        await text.press("Backspace");
        await expect(text).toHaveValue("");
        await text.pressSequentially(`算了 ${s.tag}`);
        await page.keyboard.press("Enter");
        await expect(bubble(page, `算了 ${s.tag}`)).toBeVisible();
        assert(!("mentions" in (await mine.tool("check_messages")).messages.find((one) => one.text === `算了 ${s.tag}`)), "nobody is meant, no word of it");

        // Typed on in the moment of sending: the field is free at once.
        await text.pressSequentially(`好的 ${s.tag}\n然後呢`);
        await expect(text).toHaveValue("然後呢");
        await expect(bubble(page, `好的 ${s.tag}`)).toBeVisible();
        await text.press("Enter");
        await expect(bubble(page, "然後呢")).toBeVisible();
        const both = (await mine.tool("check_messages")).messages.map((one) => one.text);
        assert(both.includes(`好的 ${s.tag}`) && both.includes("然後呢"), `both arrive whole: ${both}`);
      },
    },
  ],
};
