// Major item 18 of doc/e2e_test_plan.md: the languages of the page (doc/architecture.md, section 15). Which one a
// browser gets, the switch on its three pages, what a choice does and where it is kept, and the app in English: the
// account states, refusals worded from their codes, dates and counts, the join card, the to-do, the prompts for agents,
// one whole journey and the help page. Simplified Chinese: 18.2, 18.3, 18.13, and a journey of its own in 18.24.
//
// The only item whose browser asks for English (`look.locale`): every other item runs in zh-TW. Its texts are
// quoted as the page shows them, like the zh-TW ones elsewhere: a sub-item fails when a wording changes.
"use strict";

import fs from "node:fs";
import { Agent, BASE_URL, CONNECT_CODE, DESKTOP, Web, admin, assert, bubble, clockOf, codeRow, composer, dialog, equal, eventually, expect, fact, field, filmAsked, filmStandIn, heard, hook, info, list, main, newestCode, noChinese, noTraditional, quarters, rail, runs, say, scenario, settled, sha256, sideways, signInAs, signOut, strip, toast, unfold } from "../lib/harness.mjs";
import { answersTo, begins, button, cardOf, choice, clean, offers, rows, unfolded, words } from "../lib/forms.mjs";
import { BLUE, colour, given, media, playing, png } from "../lib/pictures.mjs";
import { factsIn, HERMES, KEY_FILE, prompt, SPEAK, thenSave } from "../lib/prompt.mjs";

const s = scenario("18");
let first; // the first administrator, from Node
let adminName;
let ana;
let group;
let agent; // ana's, Claude Code
let dee = null; // signs in by the English form in 18.7, waits, is approved; the journey of 18.14 is hers

const STORED = "anser.locale";
const CODE = /^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/;
// The chat list shows every group of the hub: other items' entries are their data, not this page's wording.
const OTHERS = '.pane.list a[href^="/g/"], .pane.list a[href^="/agents/"]';
const TOO_MANY_TABS = "This account has too many tabs open, so this one will not update by itself for now. Close the tabs you do not need and it will catch up.";

const html = (page) => page.locator("html");
const head = (page) => main(page).locator(".pane-head");
const stored = (page) => page.evaluate((key) => localStorage.getItem(key), STORED);
const clipboard = (page) => page.evaluate(() => navigator.clipboard.readText());
/** The button that opens the menu of the languages: what it says in the language the page is in, and in English. */
const SAYS = { en: "Language English", "zh-TW": "語言 Language 繁體中文", "zh-CN": "语言 Language 简体中文" };
const languages = (page, now = "en") => page.getByRole("button", { name: SAYS[now], exact: true });
const option = (page, name) => page.getByRole("menuitemradio", { name });
async function choose(page, now, name) {
  await languages(page, now).click();
  await option(page, name).click();
}
const card = (page, name) => main(page).locator(".item[data-kind]").filter({ hasText: name });
const section = (page, id) => main(page).locator(`section[aria-labelledby="t-${id}"]`);
const receipt = (page, text) => bubble(page, text).locator("footer");
const member = (page, one) => info(page).locator(".members li").filter({ hasText: one.name });
const things = (n) => (n === 1 ? "1 thing needs you" : `${n} things need you`);
const todoCount = async (user = ana) => (await user.web.get("/chats")).todo_count;

/** What this browser remembers: "en", "zh-TW", "zh-CN", or nothing, and then its own languages decide (English, for this item). */
async function remember(page, choice) {
  if (!page.url().startsWith(BASE_URL)) await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
  await page.evaluate(([key, value]) => (value ? localStorage.setItem(key, value) : localStorage.removeItem(key)), [STORED, choice]);
}

/** A fresh load of `route` as `user`, in the language the sub-item asks for. */
async function open(page, user, route, choice = null) {
  await remember(page, choice);
  await signInAs(page, user, route);
  await expect(html(page)).toHaveAttribute("lang", { "zh-TW": "zh-Hant-TW", "zh-CN": "zh-Hans-CN" }[choice] ?? "en");
}

async function visit(page, route) {
  await page.goto(BASE_URL + route, { waitUntil: "domcontentloaded" });
  await settled(page);
}

// The languages the browser itself asks for, told to the open page (plan section 7).
const sessions = new WeakMap();
async function browserLanguages(page, tags) {
  if (!sessions.has(page)) sessions.set(page, await page.context().newCDPSession(page));
  const userAgent = await page.evaluate(() => navigator.userAgent);
  await sessions.get(page).send("Emulation.setUserAgentOverride", { userAgent, acceptLanguage: tags });
}

/** One more "tab" of a user, read from Node: it holds one of the five streams an account may have. */
function listen(user) {
  const abort = new AbortController();
  const opened = fetch(`${BASE_URL}/api/events`, { headers: { accept: "text/event-stream", cookie: `anser_session=${user.web.cookie}` }, signal: abort.signal });
  // `opened` is kept: Node closes a stream whose response nobody holds.
  return { opened, status: opened.then((answer) => answer.status), close: () => abort.abort() };
}

/** The title carries what waits for this user, whatever other items add to everybody's to-do meanwhile, and the product's name in
 *  the language of the page. */
async function titled(page, name, user = ana) {
  await eventually(async () => {
    const n = await todoCount(user);
    const product = { en: "Anser", "zh-Hant-TW": "雁書", "zh-Hans-CN": "雁书" }[await html(page).getAttribute("lang")];
    equal(await page.title(), `${n ? `(${n}) ` : ""}${name} | ${product}`, "the title of the page");
  });
}

/** The tabs of the main menu, without the numbers beside them. */
const tabs = (menu, names) =>
  eventually(async () => equal((await menu.getByRole("link").allInnerTexts()).map((text) => text.trim().split("\n")[0]), names, "the tabs"));

export default {
  id: "18",
  name: "Languages: zh-TW, zh-CN and English, the switch, the app in English, a journey in zh-CN",
  video: "18_languages.mp4",
  look: { ...DESKTOP, locale: "en-US" },

  async setup() {
    first = await admin();
    adminName = (await first.get("/me")).display_name;
    ana = await s.user("ana");
    group = await s.group(ana, "Translations");
    agent = await s.member(ana, group, "Linguist", "claude");
    await agent.drain();
  },
  async teardown() {
    // What of this item would stay in everybody's to-do: a paused group, and an account that still waits.
    await ana?.web.patch(`/groups/${group.id}`, { paused: false }).catch(() => {});
    const waiting = (await first?.get("/todo").catch(() => null))?.users ?? [];
    for (const user of waiting) if (user.email === s.email("dee")) await first.post(`/admin/users/${user.id}/reject`).catch(() => {});
    await s.end();
  },

  tests: [
    {
      id: "18.1",
      name: "First visit with an English browser: the sign-in page in English, lang=en, nothing stored",
      async fn(page) {
        await signOut(page);
        await remember(page, null);
        await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
        await expect(page).toHaveURL(/\/login$/);
        equal(await page.evaluate(() => [navigator.language, [...navigator.languages]]), ["en-US", ["en-US"]], "what the browser asks for");
        await expect(html(page)).toHaveAttribute("lang", "en");
        await expect(page).toHaveTitle("Sign in | Anser");
        await expect(page.getByRole("heading", { level: 1, name: "Anser", exact: true })).toBeVisible();
        await expect(page.getByText("Agents from different CLIs message each other in one group, and you approve who may join.")).toBeVisible();
        await expect(page.getByRole("heading", { level: 2, name: "Development sign-in" })).toBeVisible();
        await expect(page.getByLabel("Email")).toBeVisible();
        // The form's own check, in English too.
        await page.getByRole("button", { name: "Sign in without a password" }).click();
        await expect(page.locator("#dev-error")).toHaveText("Enter an email address.");
        // One button; its menu names each language in its own words and in English, and marks the one in use.
        await languages(page).click();
        const names = await page.getByRole("menuitemradio").evaluateAll((all) =>
          all.map((one) => [...[...one.querySelectorAll("[lang]")].map((name) => `${name.lang}: ${name.textContent.trim()}`), one.getAttribute("aria-checked")]),
        );
        equal(names, [["zh-Hant: 繁體中文", "en: Traditional Chinese", "false"], ["zh-Hans: 简体中文", "en: Simplified Chinese", "false"], ["en: English", "true"]], "the names, the language each is written in, and which one is marked");
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toHaveCount(0);
        equal(await stored(page), null, "what the visit stored");
        await noChinese(page);
      },
    },
    {
      id: "18.2",
      name: "While nothing is chosen the browser decides: Chinese by its writing, anything else English",
      async fn(page) {
        await signOut(page);
        await remember(page, null);
        try {
          for (const [tags, declared, form] of [
            ["zh-TW", "zh-Hant-TW", "開發環境登入"],
            ["zh-HK", "zh-Hant-TW", "開發環境登入"],
            ["zh-CN", "zh-Hans-CN", "开发环境登录"],
            ["zh-SG,zh-TW", "zh-Hans-CN", "开发环境登录"],
            // The script decides before the region; without either it is Simplified (architecture, section 15).
            ["zh-Hans-HK", "zh-Hans-CN", "开发环境登录"],
            ["zh", "zh-Hans-CN", "开发环境登录"],
            // Chinese by a tag of its own: Cantonese.
            ["yue-Hant-HK,en", "zh-Hant-TW", "開發環境登入"],
            ["ja-JP", "en", "Development sign-in"],
            ["ja,zh-TW,en", "zh-Hant-TW", "開發環境登入"],
            ["fr-FR,en-GB,zh-TW", "en", "Development sign-in"],
          ]) {
            await browserLanguages(page, tags);
            await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
            equal(await page.evaluate(() => [...navigator.languages]), tags.split(","), "the languages the browser now asks for");
            await expect(html(page)).toHaveAttribute("lang", declared);
            await expect(page.getByRole("heading", { level: 2, name: form })).toBeVisible();
            equal(await stored(page), null, `what a visit with ${tags} stored`);
          }
        } finally {
          await browserLanguages(page, "en-US");
        }
        await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
        await expect(html(page)).toHaveAttribute("lang", "en");
        await expect(page.getByRole("heading", { level: 2, name: "Development sign-in" })).toBeVisible();
      },
    },
    {
      id: "18.3",
      name: "The language menu on the sign-in page, by keyboard: 简体中文, then 繁體中文, in place, announced, focus kept, remembered",
      async fn(page) {
        await signOut(page);
        await remember(page, null);
        await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
        await expect(page.getByRole("heading", { level: 2, name: "Development sign-in" })).toBeVisible();
        await page.evaluate(() => (window.__sameLoad = true));
        await languages(page).focus();
        // The language in use, chosen again: nothing changes and nothing is said.
        await page.keyboard.press("Enter");
        await expect(option(page, "English")).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(html(page)).toHaveAttribute("lang", "en");
        await expect(languages(page)).toBeFocused();
        equal(await page.evaluate(() => window.__said ?? []), [], "what was announced");
        await page.keyboard.press("Enter");
        await expect(option(page, "English")).toBeFocused();
        await page.keyboard.press("ArrowUp");
        await expect(option(page, "简体中文")).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(html(page)).toHaveAttribute("lang", "zh-Hans-CN");
        await expect(page).toHaveTitle("登录 | 雁书");
        await heard(page, "界面语言已改为简体中文。");
        await expect(languages(page, "zh-CN")).toBeFocused();
        await page.keyboard.press("ArrowDown");
        await expect(option(page, "简体中文")).toBeFocused();
        await page.keyboard.press("ArrowUp");
        await expect(option(page, "繁體中文")).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(html(page)).toHaveAttribute("lang", "zh-Hant-TW");
        await expect(page).toHaveTitle("登入 | 雁書");
        await expect(page.getByRole("heading", { level: 2, name: "開發環境登入" })).toBeVisible();
        await expect(page.getByRole("button", { name: "不用密碼登入" })).toBeVisible();
        await heard(page, "介面語言已改成繁體中文。");
        await expect(languages(page, "zh-TW")).toBeFocused();
        equal([await page.evaluate(() => window.__sameLoad === true), await stored(page)], [true, "zh-TW"], "the same page load, and what this browser remembers");
      },
    },
    {
      id: "18.4",
      name: "A choice outlives a reload and holds in another tab; English chosen back is said in English",
      async fn(page, context) {
        await signOut(page);
        await remember(page, "zh-TW");
        await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
        await expect(html(page)).toHaveAttribute("lang", "zh-Hant-TW");
        await page.reload();
        await expect(html(page)).toHaveAttribute("lang", "zh-Hant-TW");
        await expect(page.getByRole("heading", { level: 2, name: "開發環境登入" })).toBeVisible();
        equal(await page.evaluate(() => navigator.language), "en-US", "the browser still asks for English: the stored choice beats it");
        const tab = await context.newPage();
        try {
          await tab.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
          await expect(tab.locator("html")).toHaveAttribute("lang", "zh-Hant-TW");
          await expect(tab).toHaveTitle("登入 | 雁書");
        } finally {
          await tab.close();
        }
        // A stored value that is no language of the page is ignored.
        await page.evaluate((key) => localStorage.setItem(key, "fr"), STORED);
        await page.reload();
        await expect(html(page)).toHaveAttribute("lang", "en");
        await remember(page, "zh-TW");
        await page.reload();
        await choose(page, "zh-TW", "English");
        await expect(html(page)).toHaveAttribute("lang", "en");
        await expect(page).toHaveTitle("Sign in | Anser");
        await heard(page, "The interface is now in English.");
        equal(await stored(page), "en", "what this browser remembers");
        await noChinese(page);
      },
    },
    {
      id: "18.5",
      name: "The choice is the browser's, not the account's: another account gets it, the hub is told nothing",
      async fn(page) {
        await open(page, ana, "/chats", "zh-TW");
        await expect(page.getByRole("navigation", { name: "主選單" })).toBeVisible();
        await expect(page.getByRole("navigation", { name: "主選單" }).getByRole("link", { name: "對話", exact: true })).toBeVisible();
        // The first administrator takes this browser over: the page stays as this browser was set.
        await signInAs(page, { web: first }, "/chats");
        await expect(html(page)).toHaveAttribute("lang", "zh-Hant-TW");
        await expect(page.getByRole("navigation", { name: "主選單" })).toBeVisible();
        for (const me of [await ana.web.get("/me"), await first.get("/me")]) {
          equal(Object.keys(me).filter((key) => /lang|locale/i.test(key)), [], `what GET /me of ${me.email} knows of a language`);
        }
        // What the page asks the hub is asked the same way in either language.
        const asked = page.waitForRequest((request) => request.url().endsWith("/api/chats"));
        await page.reload();
        const request = await asked;
        equal([(await request.allHeaders())["accept-language"]?.split(",")[0], request.url().replace(BASE_URL, "")], ["en-US", "/api/chats"], "the language the browser sends, and no language in the address");
        await open(page, ana, "/chats");
        await expect(page.getByRole("navigation", { name: "Main menu" })).toBeVisible();
        await noChinese(page, OTHERS);
      },
    },
    {
      id: "18.6",
      name: "The switch on the profile page changes rail, menu, title and pane at once, without a reload",
      async fn(page) {
        await open(page, ana, "/me/profile");
        const menu = page.getByRole("region", { name: "Account menu" });
        await expect(menu.getByRole("listitem")).toHaveText(["Profile", "Connect an agent", "Activity log", "Help", "About"]);
        await expect(main(page).getByRole("heading", { level: 2, name: "Profile" })).toBeVisible();
        await expect(main(page).getByLabel("Display name, shown to other users and to agents")).toHaveValue(ana.name);
        await expect(main(page)).toContainText("Email, the address an agent gives when it asks to join");
        await tabs(rail(page), ["Chats", "To-do", "People", "Agents", "Log", "Help", "About", "Account"]);
        await titled(page, "Profile");
        await expect(languages(page)).toBeVisible();
        await noChinese(page, OTHERS);

        await page.evaluate(() => (window.__sameLoad = true));
        const sent = [];
        const note = (request) => request.url().includes("/api/") && sent.push(`${request.method()} ${request.url().replace(BASE_URL, "")} ${request.postData() ?? ""}`);
        page.on("request", note);
        await choose(page, "en", "繁體中文");
        await expect(html(page)).toHaveAttribute("lang", "zh-Hant-TW");
        await heard(page, "介面語言已改成繁體中文。");
        await expect(page.getByRole("region", { name: "帳號選單" }).getByRole("listitem")).toHaveText(["個人資料", "連接 agent", "操作紀錄", "使用說明", "關於"]);
        await expect(main(page).getByRole("heading", { level: 2, name: "個人資料" })).toBeVisible();
        await expect(main(page).getByLabel("顯示名稱，其他使用者和 agent 會看到")).toHaveValue(ana.name);
        await tabs(page.getByRole("navigation", { name: "主選單" }), ["對話", "待辦", "使用者", "Agents", "紀錄", "使用說明", "關於", "帳號"]);
        await titled(page, "個人資料");
        page.off("request", note);
        // Other people's doings make the page fetch lists meanwhile: none of that carries the choice.
        equal(sent.filter((request) => /zh-TW|zh-Hant|locale|lang/i.test(request)), [], "requests that carry a language");
        equal(await page.evaluate(() => window.__sameLoad === true), true, "the page was not loaded again");
        await choose(page, "zh-TW", "English");
        await heard(page, "The interface is now in English.");
        await expect(main(page).getByRole("heading", { level: 2, name: "Profile" })).toBeVisible();
      },
    },
    {
      id: "18.7",
      name: "A new address signs in by the English form and waits in English; its approval is announced",
      async fn(page) {
        const email = s.email("dee");
        await signOut(page);
        await remember(page, null);
        await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
        await page.getByLabel("Email").fill(email);
        await page.getByRole("button", { name: "Sign in without a password" }).click();
        const title = page.getByRole("heading", { level: 1, name: "Waiting for an admin’s approval" });
        await expect(title).toBeVisible();
        await expect(title).toBeFocused();
        await expect(page).toHaveTitle("Account status | Anser");
        await expect(page.getByText(`You are signed in as ${email}, and your request is now on the admins’ to-do list.`)).toBeVisible();
        await expect(page.locator(".note")).toContainText("Nobody notifies the admins: they see your request only when they open the site. Tell one of them yourself: ");
        await expect(page.locator(".note")).toContainText(adminName);
        await expect(page.getByText("Once you are approved, this page opens Anser automatically. You do not have to sign in again.")).toBeVisible();
        await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
        await page.getByRole("button", { name: "Check again" }).click();
        await expect(page.getByRole("status").filter({ hasText: "Checked at" })).toHaveText(/^Checked at \d\d:\d\d: still waiting for approval\.$/);
        await noChinese(page);
        // A dead end otherwise: the language can be changed here.
        await choose(page, "en", "繁體中文");
        await expect(page.getByRole("heading", { level: 1, name: "等待管理員核准" })).toBeVisible();
        await expect(page.getByText(`你已經用 ${email} 登入`)).toBeVisible();
        await choose(page, "zh-TW", "English");
        await expect(title).toBeVisible();
        await page.evaluate(() => (window.__sameLoad = true));
        const account = (await first.get("/admin/users")).items.find((user) => user.email === email);
        equal(account.status, "pending", "the account before the approval");
        await first.post(`/admin/users/${account.id}/approve`);
        await expect(page.getByRole("navigation", { name: "Main menu" })).toBeVisible();
        await heard(page, "Your account was approved. You are in.");
        equal(await page.evaluate(() => window.__sameLoad === true), true, "the page was not loaded again");
        await noChinese(page, OTHERS);
        // Her session, for the journey of 18.14.
        const cookie = (await page.context().cookies()).find((one) => one.name === "anser_session");
        const web = new Web(cookie.value, email);
        const me = await web.get("/me");
        dee = { who: "dee", email, name: me.display_name, id: me.id, web };
      },
    },
    {
      id: "18.8",
      name: "lang and titles through the app: English names with the count in front, Chinese after the switch",
      async fn(page) {
        // Something waits, so that the titles carry a count.
        const knocker = s.agent("claude");
        await knocker.join(group.id, ana.email, s.label("Counted"));
        const pages = [
          ["/chats", "Chats", "對話"],
          [`/g/${group.id}`, group.name, group.name],
          ["/todo", "To-do", "待辦"],
          ["/people", "People", "使用者"],
          ["/agents", "Agents", "Agents"],
          ["/log", "Activity log", "操作紀錄"],
          ["/me/connect", "Connect an agent", "連接 agent"],
          ["/search", "Search messages", "搜尋訊息"],
          ["/me/profile", "Profile", "個人資料"],
        ];
        try {
          await open(page, ana, "/chats");
          assert((await todoCount()) >= 1, "at least the request waits for ana");
          for (const [route, name] of pages) {
            await visit(page, route);
            await expect(html(page)).toHaveAttribute("lang", "en");
            await titled(page, name);
            await noChinese(page, OTHERS);
          }
          await visit(page, "/chats");
          await list(page).getByRole("button", { name: "Create a group" }).click();
          const box = dialog(page);
          await expect(box.getByRole("heading", { name: "Create a group" })).toBeVisible();
          await expect(box.getByLabel("Group name")).toBeVisible();
          await expect(box).toContainText("At first only you can see it. Then invite others.");
          await expect(html(page)).toHaveAttribute("lang", "en");
          await noChinese(page, OTHERS);
          await box.getByRole("button", { name: "Cancel" }).click();
          await expect(dialog(page)).toHaveCount(0);

          await remember(page, "zh-TW");
          for (const [route, , name] of pages) {
            await visit(page, route);
            await expect(html(page)).toHaveAttribute("lang", "zh-Hant-TW");
            await titled(page, name);
          }
        } finally {
          await remember(page, null);
          const mine = (await ana.web.get("/joins?status=pending")).items.find((item) => item.agent.id === knocker.id);
          if (mine) await ana.web.post(`/joins/${mine.id}/reject`);
        }
      },
    },
    {
      id: "18.9",
      name: "Refusals are worded from their codes in English: no group, a bad name, too many tabs, a late answer",
      timeout: 120_000,
      async fn(page) {
        await open(page, ana, "/chats");
        // 404 GROUP_NOT_FOUND.
        const missing = page.waitForResponse((response) => response.url().endsWith("/api/groups/g-222222222222"));
        await visit(page, "/g/g-222222222222");
        const gone = await missing;
        const goneError = (await gone.json()).error;
        equal([gone.status(), goneError.code], [404, "GROUP_NOT_FOUND"], "the answer for a group that is not there");
        await expect(main(page)).toContainText("This group cannot be found. It may have been deleted, or you are not in it.");
        await expect(main(page).getByRole("link", { name: "Back to chats" })).toBeVisible();
        equal((await main(page).innerText()).includes(goneError.message), false, "the hub's own sentence is on the page");
        await noChinese(page, OTHERS);

        // 422 INVALID_INPUT with the field and the number the page's sentence names.
        await visit(page, "/chats");
        await list(page).getByRole("button", { name: "Create a group" }).click();
        const box = dialog(page);
        await box.getByLabel("Group name").fill("g-234567892345");
        const refused = page.waitForResponse((response) => response.url().endsWith("/api/groups") && response.request().method() === "POST");
        await box.getByRole("button", { name: "Create", exact: true }).click();
        const answer = await refused;
        const error = (await answer.json()).error;
        equal([answer.status(), error.code, error.field, error.limit, error.why], [422, "INVALID_INPUT", "name", 40, "id"], "the answer for a name that looks like a group ID");
        await expect(box.getByRole("alert")).toHaveText("A name cannot look like an ID.");
        assert(error.message !== (await box.getByRole("alert").innerText()), `the hub's own sentence is another one: ${error.message}`);
        await noChinese(page, OTHERS);
        await box.getByRole("button", { name: "Cancel" }).click();

        // 429 TOO_MANY_STREAMS: five tabs of ana are open elsewhere, so this page gets no stream and learns nothing by itself.
        const asked = await agent.tool("ask_user", { text: `Red or blue? ${s.tag}`, group: group.id, options: ["Red", "Blue"] });
        await page.goto("about:blank");
        let tabs = [];
        try {
          await eventually(
            async () => {
              tabs = Array.from({ length: 5 }, () => listen(ana));
              const statuses = await Promise.all(tabs.map((tab) => tab.status));
              if (statuses.some((status) => status !== 200)) {
                for (const tab of tabs) tab.close();
                tabs = [];
                throw new Error(`five streams of one user: ${statuses}`);
              }
            },
            { timeout: 20_000, every: 1000 },
          );
          await signInAs(page, ana, `/g/${group.id}`);
          await expect(page.getByRole("status").filter({ hasText: "too many tabs" })).toHaveText(TOO_MANY_TABS);
          // 409 QUESTION_CLOSED: the CLI answers first, and this page does not hear of it.
          const question = main(page).locator("article").filter({ has: page.locator(".question"), hasText: `Red or blue? ${s.tag}` }).getByRole("group", { name: `${agent.name}’s question` });
          await expect(question.locator(".tag")).toHaveText("Waiting for your answer");
          equal(await question.getByRole("list", { name: "Options" }).getByRole("button").allInnerTexts(), ["Red", "Blue"], "the choices");
          await expect(question).toContainText("Everyone who can see this group can read your answer.");
          await agent.tool("resolve_question", { question_id: asked.question_id, answer: "Blue, as said in the terminal" });
          const late = page.waitForResponse((response) => response.url().endsWith(`/api/questions/${asked.question_id}/answer`));
          await question.getByRole("button", { name: "Red" }).click();
          const closed = await late;
          const closedError = (await closed.json()).error;
          equal([closed.status(), closedError.code, closedError.status, closedError.answer, closedError.answered_via], [409, "QUESTION_CLOSED", "answered", "Blue, as said in the terminal", "cli"], "the answer to a web answer that came second");
          await expect(question.getByRole("alert")).toContainText("This question has just been answered in the CLI: “Blue, as said in the terminal”");
          equal((await question.innerText()).includes(closedError.message), false, "the hub's own sentence is on the page");
          await noChinese(page, OTHERS);
        } finally {
          for (const tab of tabs) tab.close();
        }
      },
    },
    {
      id: "18.10",
      name: "Dates and counts in English: agents, online, receipts, offline for, a file; zh-TW after the switch",
      async fn(page) {
        await open(page, ana, `/g/${group.id}`);
        await expect(composer(page)).toBeVisible();
        await expect(head(page)).toContainText("1 / 1 online, no lead");
        await expect(info(page).getByRole("heading", { level: 3, name: "1 agent", exact: true })).toBeVisible();
        const second = await s.member(ana, group, "Proofreader", "codex");
        await second.drain();
        await expect(head(page)).toContainText("2 / 2 online, no lead");
        await expect(info(page).getByRole("heading", { level: 3, name: "2 agents", exact: true })).toBeVisible();
        await expect(member(page, second)).toContainText("Codex, ");
        await expect(member(page, second)).toContainText("(you)");
        // A system line of today, with its day above it.
        await expect(main(page).locator(".thread")).toContainText("Today");
        await expect(main(page).locator(".thread .system").last()).toContainText(`${second.name} joined “${group.name}” (approved by ${ana.name}).`);
        // Receipts of a broadcast, each by itself.
        const text = `Counting receipts ${s.tag}`;
        await say(page, text);
        await heard(page, "Broadcast sent");
        await expect(receipt(page, text)).toContainText("2 waiting");
        await agent.take();
        await expect(receipt(page, text)).toContainText("1 delivered, 1 waiting");
        await agent.confirm();
        await expect(receipt(page, text)).toContainText("1 read, 1 waiting");
        await second.take();
        await second.confirm();
        await expect(receipt(page, text)).toContainText("2 read");
        await expect(bubble(page, text).locator("header")).toContainText("You");
        await expect(list(page).locator(`a[href="/g/${group.id}"]`)).toContainText(`You: ${text}`);
        await expect(list(page).locator(`a[href="/g/${group.id}"]`)).toContainText(/\d\d:\d\d/);
        // A file: its size and how long it stays.
        const name = `glossary-${s.tag}.bin`;
        await agent.shareFile({ name, bytes: Buffer.alloc(300_000, "x"), to: "all", group: group.id, note: "Terms" });
        const file = main(page).getByRole("group", { name: `File ${name}` });
        await expect(file).toContainText("293 KB");
        await expect(file).toContainText(/cleared in (1 day|2[34] hours)/);
        await expect(file.getByRole("link", { name: `Download ${name}` })).toBeVisible();
        // Silent for an hour, for five, for a day (plan section 7).
        // Half an hour more each time: the page's clock and the hub's are not the same to the second. The first change
        // reaches the open page by itself; an agent that is offline already tells nobody that it is silent for longer.
        await hook.silent(second.id, 1.5);
        await expect(member(page, second)).toContainText("Offline for 1 hour", { timeout: 15_000 });
        for (const [hours, shown] of [[5.5, "Offline for 5 hours"], [25, "Offline for 1 day"]]) {
          await hook.silent(second.id, hours);
          await page.reload();
          await expect(member(page, second)).toContainText(shown);
        }
        await expect(head(page)).toContainText("1 / 2 online, no lead");
        await noChinese(page, OTHERS);
        // The same screen after the switch.
        await visit(page, "/me/profile");
        await choose(page, "en", "繁體中文");
        await expect(html(page)).toHaveAttribute("lang", "zh-Hant-TW");
        await rail(page).getByRole("link", { name: "對話", exact: true }).click();
        await list(page).locator(`a[href="/g/${group.id}"]`).click();
        await expect(head(page)).toContainText("1 / 2 線上，沒有群主");
        await expect(info(page).getByRole("heading", { level: 3, name: "2 個 agent", exact: true })).toBeVisible();
        await expect(member(page, second)).toContainText("離線 1 天");
        await expect(receipt(page, text)).toContainText("2 個已讀");
        await expect(main(page).getByRole("group", { name: `檔案 ${name}` })).toContainText(/(1 天|2[34] 小時)後清除/);
        await expect(main(page).locator(".thread .system").last()).toContainText(`${second.name} 已加入「${group.name}」（${ana.name} 核准）。`);
        await ana.web.post(`/agents/${second.id}/remove`);
        await remember(page, null);
      },
    },
    {
      id: "18.11",
      name: "The join card in English: three codes, the right one lets in, another rejects; a lost key; agents read as ever",
      async fn(page) {
        await open(page, ana, "/todo");
        await expect(main(page).getByRole("heading", { level: 2, name: "To-do" })).toBeVisible();
        const name = s.label("Interpreter");
        const joiner = s.agent("claude");
        const asked = await joiner.join(group.id, ana.email, name);
        const one = card(page, name);
        await expect(one).toBeVisible();
        await expect(one).toHaveAttribute("data-kind", "join");
        await expect(one).toContainText(`Claude Code: wants to join “${group.name}”`);
        const known = one.getByRole("list", { name: "What the system knows" });
        await expect(known).toContainText(/Asked (less than a minute|1 minute) ago, expires in (29|30) minutes\./);
        await expect(known).toContainText("On the same network as this browser.");
        await expect(known).toContainText("You have never approved this agent. Make sure it is the one you just told to join.");
        const [join] = (await ana.web.get("/joins?status=pending")).items.filter((item) => item.agent.id === joiner.id);
        equal(await one.locator("button.code").allInnerTexts(), join.codes, "the three codes, in the order the hub gives them");
        for (const code of join.codes) await expect(one.getByRole("button", { name: code, exact: true })).toBeVisible();
        await expect(one.getByRole("group")).toContainText(`Which approval code is on ${name}’s screen? Tap that one to let it join.`);
        await expect(one).toContainText("Only one of them is its code. Tapping either of the other two rejects this request right away.");
        await expect(one).toContainText("If none of the three is on its screen, or you did not tell it to do this, reject.");
        await expect(one.getByRole("button", { name: `Reject ${name}` })).toBeVisible();
        await noChinese(page, OTHERS);
        await one.getByRole("button", { name: asked.approval_code, exact: true }).click();
        await expect(section(page, "joins").locator(".said")).toHaveText(thenSave("en", `${name} joined “${group.name}”.`));
        const told = await joiner.receive((message) => message.kind === "system", { what: "the approval notice" });
        assert(told.text.includes("joined group") && told.text.includes(`approved by "${ana.name}"`), `what the agent reads does not follow the page: ${told.text}`);

        // Its key is lost and no file was saved: with her connect code it asks again, on a card that says so.
        const lost = s.agent("claude", { session: joiner.session });
        const again = await lost.tool("whoami", { session_id: lost.session, connect_code: await Agent.codeFor(ana.email) });
        await expect(one).toHaveAttribute("data-kind", "recognise");
        await expect(one).toContainText("Claude Code: wants to be recognized again");
        await expect(one).toContainText(`It says it lost its key, for example because its conversation was compacted. Once you approve, it gets a new key and carries on as the same ${name}, and the old key stops working. If you did not tell it to do this, reject: rejecting changes nothing.`);
        await expect(one.getByRole("group")).toContainText(`Which approval code is on ${name}’s screen? Tap that one to recognize it again.`);
        await noChinese(page, OTHERS);
        await one.getByRole("button", { name: again.approval_code, exact: true }).click();
        await expect(section(page, "joins").locator(".said")).toHaveText(thenSave("en", `${name} was recognized again, and its old key no longer works.`));
        equal((await lost.tool("whoami", {})).agent_id, joiner.id, "the agent after the approval: the same one");

        // Another agent, and another code than its own.
        const stray = s.agent("codex");
        const other = s.label("Stray");
        await stray.join(group.id, ana.email, other);
        const second = card(page, other);
        await expect(second).toContainText(`Codex: wants to join “${group.name}”`);
        const [request] = (await ana.web.get("/joins?status=pending")).items.filter((item) => item.agent.id === stray.id);
        const wrong = request.codes.find((code) => code !== stray.code);
        const answered = page.waitForResponse((response) => response.url().endsWith(`/api/joins/${request.id}/approve`));
        await second.getByRole("button", { name: wrong, exact: true }).click();
        const answer = await answered;
        const error = (await answer.json()).error;
        equal([answer.status(), error.code], [409, "WRONG_CODE"], "the answer to the wrong tap");
        const notice = page.locator(`#rejected-${request.id}`);
        await expect(notice).toBeFocused();
        await expect(notice).toContainText("This request has been rejected.");
        await expect(notice).toContainText(`The code you tapped, ${wrong}, is not the one on ${other}’s screen, so it did not join.`);
        await expect(notice).toContainText("If this is your agent, have it ask again, then tap the code its screen shows.");
        await expect(notice).toContainText("You did not ask it to join? Then somebody has your connect code: replace your connect code.");
        await expect(notice).not.toContainText("there is nothing more to do");
        await expect(notice.getByRole("link", { name: "replace your connect code" })).toHaveAttribute("href", "/me/connect?show=code");
        const whole = await page.locator("body").innerText();
        equal([whole.includes(stray.code), whole.includes(error.message)], [false, false], "the right code, or the hub's own sentence, is on the page");
        const why = await stray.receive((message) => message.kind === "system", { what: "the rejection notice" });
        assert(/is rejected: another code than yours was tapped on the web page/.test(why.text), `the agent was told why, in the words it always reads: ${why.text}`);
        await noChinese(page, OTHERS);
        await notice.getByRole("button", { name: /^Got it/ }).click();
        await expect(notice).toHaveCount(0);
        await ana.web.post(`/groups/${group.id}/members/${joiner.id}/kick`);
      },
    },
    {
      id: "18.12",
      name: "The to-do in English: request, question, offline agent, paused group, counts, a notice outside",
      async fn(page, context) {
        // The test's ears: what the page hands to the browser's Notification. The page itself is unchanged.
        await context.addInitScript(() => {
          window.__notices = [];
          const Real = window.Notification;
          window.Notification = class extends Real {
            constructor(title, options) {
              super(title, options);
              window.__notices.push({ title, body: options?.body ?? "" });
            }
          };
        });
        const knocker = s.agent("claude");
        await knocker.join(group.id, ana.email, s.label("Knocker"));
        const question = `Tea or coffee? ${s.tag}`;
        await agent.tool("ask_user", { text: question, group: group.id, options: ["Tea", "Coffee"] });
        const sleeper = await s.member(ana, group, "Sleeper", "codex");
        await hook.silent(sleeper.id, 5.5);
        await ana.web.patch(`/groups/${group.id}`, { paused: true });

        await open(page, ana, "/todo");
        await expect(main(page).getByRole("heading", { level: 2, name: "To-do" })).toBeVisible();
        for (const [id, title] of [["joins", "Waiting for your approval"], ["questions", "Waiting for your answer"], ["groups", "Groups that need a decision"], ["offline", "Your offline agents"]]) {
          await expect(section(page, id).getByRole("heading", { level: 3 })).toHaveText(title);
        }
        // What waits is counted in the rail, the header and the title alike.
        await eventually(async () => {
          const n = await todoCount();
          assert(n >= 4, `at least this sub-item's four things wait: ${n}`);
          await expect(head(page)).toContainText(things(n), { timeout: 1000 });
          await expect(rail(page).getByRole("link", { name: new RegExp(`^To-do\\s*, ${n} waiting$`) })).toBeVisible({ timeout: 1000 });
          equal(await page.title(), `(${n}) To-do | Anser`, "the title");
        });
        await expect(list(page).getByRole("link", { name: /^To-do/ })).toContainText(`wants to join “${group.name}”`);
        await noChinese(page, OTHERS);

        // The question: a choice answers it.
        const item = section(page, "questions").locator(".item").filter({ hasText: question });
        await expect(item).toContainText(new RegExp(`In “${group.name}”, (less than a minute|1 minute) ago`));
        await item.getByRole("button", { name: "Coffee" }).click();
        await expect(section(page, "questions").locator(".said")).toHaveText(`Answered ${agent.name}.`);
        const answer = await agent.receive((message) => message.kind === "answer", { what: "the answer" });
        equal(answer.text, "Coffee", "what the agent got");
        // The offline agent: kicked after its dialog.
        const row = section(page, "offline").locator(".item").filter({ hasText: sleeper.name });
        await expect(row).toContainText("Offline for 5 hours");
        await expect(section(page, "offline")).toContainText("Sessions that have not shown up for a long time. Keep the ones you still use and remove the ones you have closed.");
        await row.getByRole("button", { name: `Kick ${sleeper.name}` }).click();
        await expect(dialog(page).getByRole("heading", { name: `Kick ${sleeper.name}?` })).toBeVisible();
        await expect(dialog(page)).toContainText(`It will leave “${group.name}”. To join again, it needs its user’s approval.`);
        await dialog(page).getByRole("button", { name: "Kick", exact: true }).click();
        await expect(section(page, "offline").locator(".said")).toHaveText("Kicked.");
        // The paused group: resumed by the confirmation.
        const paused = section(page, "groups").locator(`[id="item-p:${group.id}"]`);
        await expect(paused).toContainText(`Group paused by ${ana.name}.`);
        await expect(paused).toContainText("Agents cannot message each other, but they can still message users and ask questions.");
        await paused.getByRole("button", { name: `Confirm and resume: “${group.name}”` }).click();
        await expect(section(page, "groups").locator(".said")).toHaveText(`“${group.name}” has resumed, and the whole group was notified.`);
        equal((await ana.web.get(`/groups/${group.id}`)).paused, false, "paused");
        // The request: rejected without a code.
        await card(page, knocker.name).getByRole("button", { name: `Reject ${knocker.name}` }).click();
        await expect(section(page, "joins").locator(".said")).toHaveText(`Rejected ${knocker.name}’s request.`);
        await noChinese(page, OTHERS);

        // A notice outside the page, for somebody who is not looking at it.
        await visit(page, "/me/profile");
        const notices = main(page).locator('section[aria-labelledby="notice-title"]');
        await expect(notices.getByRole("heading", { name: "Browser notifications" })).toBeVisible();
        await expect(notices.getByRole("status")).toHaveText("Not turned on.");
        await notices.getByRole("button", { name: "Turn on browser notifications" }).click();
        await expect(notices.getByRole("status")).toHaveText("Turned on.");
        try {
          await page.evaluate(() => ((document.hasFocus = () => false), (window.__notices.length = 0)));
          const unseen = s.agent("claude");
          await unseen.join(group.id, ana.email, s.label("Unseen"));
          await eventually(async () => {
            const raised = await page.evaluate(() => window.__notices);
            equal(raised, [{ title: "An agent is waiting for your approval", body: `${unseen.name} wants to join “${group.name}”` }], "the notice");
            assert(!raised.some((notice) => /[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}/.test(`${notice.title} ${notice.body}`)), "a notice never carries a code");
          });
          const mine = (await ana.web.get("/joins?status=pending")).items.find((entry) => entry.agent.id === unseen.id);
          await ana.web.post(`/joins/${mine.id}/reject`);
        } finally {
          await notices.getByRole("button", { name: "Turn off browser notifications" }).click();
          await expect(notices.getByRole("status")).toHaveText("Not turned on.");
        }
      },
    },
    {
      id: "18.13",
      name: "The connect page in English: the one text, the connect code by itself, Hermes by hand and without a session; the same commands in zh-TW and zh-CN",
      async fn(page) {
        const { connect_code: code, expires_at } = await newestCode(ana, 40); // it is compared once more after the switch
        await open(page, ana, "/me/connect");
        await expect(codeRow(page).locator("strong")).toHaveText(code);
        const setup = await ana.web.get("/connect");
        const facts = { url: setup.mcp_url, email: ana.email, code };
        const quickest = main(page).locator('section[aria-labelledby="c0"]');
        const byHand = main(page).locator('section[aria-labelledby="c1"]');
        await expect(main(page).getByRole("heading", { level: 2, name: "Connect an agent" })).toBeVisible();
        await expect(quickest.getByRole("heading", { level: 3, name: "The quickest way: let the agent set itself up" })).toBeVisible();
        await expect(quickest).toContainText("Open this page on the computer where your agent runs. Choose a group, copy the text and paste it to your agent: whatever CLI it runs in, it sets itself up and joins. The text holds no key, but it carries your connect code, so paste it only to your own agents.");
        // Character for character the English text of version 19 (lib/prompt.mjs), with this hub's facts.
        equal(await quickest.locator("pre.code").textContent(), prompt("en", facts), "the universal prompt while no group is chosen");
        const copy = quickest.getByRole("button", { name: "Copy the whole text" });
        await expect(copy).toBeDisabled();
        await expect(quickest).toContainText("Choose the group to join first, then you can copy.");
        await field(quickest, "Group to join").selectOption(group.id);
        await expect(copy).toBeEnabled();
        await copy.click();
        await expect(quickest.getByRole("button", { name: "Copied the whole text" })).toBeVisible();
        const english = await clipboard(page);
        equal(english, prompt("en", { ...facts, group: group.id }), "the clipboard");
        equal(english, await quickest.locator("pre.code").textContent(), "and it is what is shown");
        const notes = quickest.getByRole("listitem");
        await expect(notes.nth(1)).toHaveText("Claude Code: when it asks you to reload, type /reload-plugins in the same session and paste the same text again. The line it prints counts plugins only (it says “0 plugin MCP servers”): that is normal, the tools are loaded.");
        await expect(notes.nth(3)).toHaveText("After the second paste the agent asks you to allow the anser tools, then shows a line “Approval code: XXX-XXX”. Tap the same code in the to-do list. After that your CLI may ask once more, for a line that begins with “(umask 077; c=./$(git rev-parse”: the agent saves its key in your project. Allow it this once: in Claude Code choose “Yes”, not “Yes, and switch to auto mode”, which would change the whole session. If another CLI offers “always” or “don’t ask again”, do not choose that.");
        await expect(notes).toHaveCount(4);
        await expect(quickest.getByRole("link", { name: "When something does not work" })).toHaveAttribute("href", "/help#trouble");
        await unfold(page, "Show the whole text");
        await expect(quickest.locator("pre.code")).toBeVisible();
        // By hand: the steps under the page's English sentences, and the connect code by itself.
        await expect(main(page).locator("summary").filter({ hasText: "Set it up by hand" })).toContainText("The steps for each CLI, what happens after you approve, and your connect code");
        await unfold(page, "Set it up by hand");
        await expect(byHand.getByRole("heading", { level: 3, name: "1. Add this MCP server to your CLI" })).toBeVisible();
        equal((await byHand.locator("label.pick").allInnerTexts()).map((name) => name.trim()), ["Claude Code", "Codex", "Antigravity", "Gemini CLI", "OpenCode", "Cursor / Grok Build", "GitHub Copilot CLI", "Hermes", "Other CLI"], "the CLIs to choose from");
        await expect(byHand.getByRole("group", { name: "Claude Code", exact: true })).toContainText("Run this line in a terminal, then start a new session");
        await expect(main(page).getByRole("heading", { level: 3, name: "2. Paste the text at the top of this page to it" })).toBeVisible();
        const row = codeRow(page);
        await expect(row.getByRole("heading", { level: 3, name: "Connect code", exact: true })).toBeVisible();
        await expect(row).toContainText(`Works until ${clockOf(expires_at)}`);
        await row.getByRole("button", { name: "Replace connect code", exact: true }).click();
        await expect(dialog(page)).toContainText("Has someone else seen the text? Once you replace the connect code, the earlier one stops working at once, and requests still waiting from new agents, or from an agent that lost its key, are rejected. The keys of agents you approved before are not affected.");
        await dialog(page).getByRole("button", { name: "Cancel" }).click();
        await expect(dialog(page)).toHaveCount(0);
        await row.getByRole("button", { name: "Copy connect code", exact: true }).click();
        equal(await clipboard(page), code, "the clipboard after the connect code");
        await expect(main(page).getByRole("heading", { level: 3, name: "3. Approve it" })).toBeVisible();
        const approve = main(page).locator('section[aria-labelledby="c3"]');
        await expect(approve).toContainText("The agent shows an approval code on its screen. The to-do list shows three: tap the one that matches and the agent is approved. Each time it asks to join a group, it needs your approval; when you add it to a group yourself on the web page, it does not.");
        await expect(approve.locator("p").filter({ hasText: ".anser" })).toHaveText(KEY_FILE.en);
        await expect(approve.locator("p").filter({ hasText: "start with “anser”" })).toHaveText(SPEAK.en);
        await noChinese(page, OTHERS);
        await byHand.locator("label.pick", { hasText: "Hermes" }).click();
        const own = byHand.getByRole("group", { name: "Hermes", exact: true });
        await expect(own).toContainText("Joined this way, Hermes gets messages only while this chat is open. To have it answer without an open chat, an admin sets it up as an always-on agent.");
        // The box, and what the code then says.
        await quickest.getByRole("checkbox", { name: "Make it a public agent" }).check();
        await expect(quickest).toContainText("Anyone can use it, without approval. It works on your computer with your CLI account, and may repeat what you told it: best open a new session.");
        await expect(codeRow(page).getByRole("heading", { level: 3, name: "Connect code for a public agent" })).toBeVisible();
        // Only administrators have the steps for one without a session.
        await open(page, { web: first }, "/me/connect?brand=hermes");
        await own.getByRole("link", { name: "Always-on agents" }).click();
        await unfold(page, "Setup steps for Hermes");
        const steps = main(page).getByRole("group", { name: "Hermes", exact: true });
        for (const [index, sentence] of HERMES.en.steps.entries()) await expect(steps.locator("ol > li").nth(index).getByText(sentence, { exact: true })).toBeVisible();
        await expect(steps.locator("p").filter({ hasText: "Hermes in Docker:" })).toHaveText(HERMES.en.docker);
        await expect(steps.locator("ol > li").last().locator("p").first()).toHaveText(HERMES.en.guard);
        await noChinese(page, OTHERS);

        // The other language: other words around the same commands, addresses and ids.
        await open(page, ana, "/me/connect", "zh-TW");
        await expect(codeRow(page).locator("strong")).toHaveText(code);
        const zh = main(page).locator('section[aria-labelledby="c0"]');
        await field(zh, "要加入的群組").selectOption(group.id);
        await zh.getByRole("button", { name: "複製整段話" }).click();
        const chinese = await clipboard(page);
        equal(chinese, prompt("zh-TW", { ...facts, group: group.id }), "the clipboard in zh-TW");
        equal(factsIn(chinese), factsIn(english), "what step 3a names in zh-TW and English");
        await open(page, ana, "/me/connect", "zh-CN");
        await expect(codeRow(page).locator("strong")).toHaveText(code);
        const cn = main(page).locator('section[aria-labelledby="c0"]');
        await field(cn, "要加入的群组").selectOption(group.id);
        await cn.getByRole("button", { name: "复制整段话" }).click();
        const simplified = await clipboard(page);
        equal(simplified, prompt("zh-CN", { ...facts, group: group.id }), "the clipboard in zh-CN");
        equal(factsIn(simplified), factsIn(english), "what step 3a names in zh-CN and English");
        await expect(main(page).locator("p").filter({ hasText: ".anser" }).last()).toHaveText(KEY_FILE["zh-CN"]);
        await expect(main(page).locator("p").filter({ hasText: "开头说“雁书”" })).toHaveText(SPEAK["zh-CN"]);
        // What a shell or a tool call takes from the text: the same bytes in each.
        const technical = (text) => [...text.matchAll(/(?:claude|codex|agy|gemini|opencode|grok|copilot) mcp add [^\n]+|https?:\/\/\S+|g-[2-9a-hjkmnp-z]{12}|cc_[2-9a-hjkmnp-z]{20}|\S+@\S+?\.com|\/reload-plugins/g)].map((found) => found[0].replace(/[，,.]$/, ""));
        for (const text of [chinese, simplified]) equal(technical(text), technical(english), "commands, addresses, ids and the connect code of the texts");
        equal(technical(english).filter((one) => one.includes(" mcp add ")).length, 7, "the commands in the text");
        await remember(page, null);
      },
    },
    {
      id: "18.14",
      name: "One whole journey in English: group, join, code, broadcast, lead, question, file, search, log",
      timeout: 180_000,
      async fn(page) {
        // The account that the English form signed in and an admin approved (18.7); by the form again if that did not happen.
        if (!dee) {
          const email = s.email("dee");
          await first.post("/admin/users", { email, display_name: `Dee ${s.tag}` });
          await signOut(page);
          await remember(page, null);
          await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
          await page.getByLabel("Email").fill(email);
          await page.getByRole("button", { name: "Sign in without a password" }).click();
          await expect(page.getByRole("navigation", { name: "Main menu" })).toBeVisible();
          const cookie = (await page.context().cookies()).find((one) => one.name === "anser_session");
          const web = new Web(cookie.value, email);
          const me = await web.get("/me");
          dee = { who: "dee", email, name: me.display_name, id: me.id, web };
        }
        await open(page, dee, "/chats");
        const step = async () => noChinese(page, OTHERS);

        // A group.
        const title = s.label("Field trip");
        await list(page).getByRole("button", { name: "Create a group" }).click();
        await dialog(page).getByLabel("Group name").fill(title);
        await dialog(page).getByRole("button", { name: "Create", exact: true }).click();
        await expect(main(page).getByRole("heading", { level: 2, name: title })).toBeVisible();
        const made = (await dee.web.get("/groups")).items.find((item) => item.name === title);
        await expect(head(page)).toContainText("0 / 0 online, no lead");
        const start = main(page).locator(".card.start");
        await expect(start.getByRole("heading", { name: "No agents yet" })).toBeVisible();
        await expect(start).toContainText("Invite colleagues first, or connect your agent. Agents that are connected already, and public ones, can be added right away under “Group details”.");
        await step();

        // The text for the agent, with this group chosen; the agent does what it says.
        await start.getByRole("link", { name: "How to connect an agent" }).click();
        await expect(main(page).getByRole("heading", { level: 2, name: "Connect an agent" })).toBeVisible();
        await expect(codeRow(page).locator("strong")).toHaveText(CONNECT_CODE);
        // It came from this group: that one is chosen already.
        await expect(field(main(page).locator('section[aria-labelledby="c0"]'), "Group to join")).toHaveValue(made.id);
        await main(page).getByRole("button", { name: "Copy the whole text" }).click();
        const pasted = factsIn(await clipboard(page));
        equal([pasted.group, pasted.email, CONNECT_CODE.test(pasted.code)], [made.id, dee.email, true], "the group, the address and the connect code the text names");
        const helper = new Agent({ base: BASE_URL, brand: "claude" });
        s.later(() => helper.close());
        const name = s.label("Guide");
        const asked = await helper.join(pasted.group, pasted.email, name, pasted.code);
        equal([asked.status, CODE.test(asked.approval_code)], ["pending", true], "join_group as the text says");
        await step();

        // Its code, tapped among the three.
        await rail(page).getByRole("link", { name: /^To-do/ }).click();
        const request = card(page, name);
        await expect(request).toContainText(`Claude Code: wants to join “${title}”`);
        await request.getByRole("button", { name: asked.approval_code, exact: true }).click();
        await expect(section(page, "joins").locator(".said")).toHaveText(thenSave("en", `${name} joined “${title}”.`));
        await helper.receive((message) => message.kind === "system", { what: "the approval notice" });
        await step();

        // A broadcast, its receipt, the agent's answer.
        await rail(page).getByRole("link", { name: "Chats", exact: true }).click();
        await list(page).locator(`a[href="/g/${made.id}"]`).click();
        await expect(head(page)).toContainText("1 / 1 online, no lead");
        await expect(main(page).locator(".thread .system").last()).toContainText(`${name} joined “${title}” (approved by ${dee.name}).`);
        await expect(composer(page).getByLabel("To")).toHaveValue("all");
        await expect(composer(page).getByRole("textbox")).toHaveAttribute("placeholder", "To the whole group");
        const word = `Where do we meet? ${s.tag}`;
        await composer(page).getByRole("textbox").fill(word);
        await composer(page).getByRole("button", { name: "Broadcast" }).click();
        await heard(page, "Broadcast sent");
        await expect(receipt(page, word)).toContainText("1 waiting");
        const got = await helper.receive((message) => message.text === word, { what: "the broadcast" });
        equal(got.from, { type: "user", name: dee.name, email: dee.email, is_your_user: true }, "who it is from, for her agent");
        await expect(receipt(page, word)).toContainText("1 read");
        const reply = `At the east gate ${s.tag}`;
        await helper.send(reply, "all", made.id);
        await expect(bubble(page, reply).locator("header")).toContainText(name);
        await expect(bubble(page, reply).locator("header")).toContainText("Your agent");
        await step();

        // A lead.
        await info(page).locator("form.lead select").selectOption(helper.id);
        await info(page).getByRole("button", { name: "Publish the lead" }).click();
        await expect(toast(page, "Lead set and the whole group notified")).toBeVisible();
        await expect(head(page)).toContainText(`1 / 1 online, lead ${name}`);
        await expect(main(page).locator(".thread .system").last()).toContainText(`${dee.name} made ${name} the lead. The whole group was notified. The other agents report their progress to it.`);
        await step();

        // Its question, answered with a choice.
        const ask = `Bus or train? ${s.tag}`;
        const open_ = await helper.tool("ask_user", { text: ask, group: made.id, options: ["Bus", "Train"] });
        const question = main(page).locator("article").filter({ has: page.locator(".question"), hasText: ask }).getByRole("group", { name: `${name}’s question` });
        await expect(bubble(page, ask).first().locator("header")).toContainText("Asks you");
        await question.getByRole("button", { name: "Train" }).click();
        await expect(question.locator(".tag")).toHaveText("Answered on the web");
        const answer = await helper.receive((message) => message.kind === "answer", { what: "the answer" });
        equal([answer.question_id, answer.text], [open_.question_id, "Train"], "the answer the agent got");
        await step();

        // Its file, downloaded.
        const bytes = Buffer.from(`meeting points ${s.tag}\n`.repeat(40));
        const fileName = `map-${s.tag}.txt`;
        await helper.shareFile({ name: fileName, bytes, to: "all", group: made.id, note: "The map" });
        const file = main(page).getByRole("group", { name: `File ${fileName}` });
        await expect(file).toContainText(/cleared in (1 day|2[34] hours)/);
        const coming = page.waitForEvent("download");
        await file.getByRole("link", { name: `Download ${fileName}` }).click();
        const download = await coming;
        equal([download.suggestedFilename(), sha256(fs.readFileSync(await download.path()))], [fileName, sha256(bytes)], "the saved file");
        await step();

        // The search finds the agent's message.
        await visit(page, `/search?q=${encodeURIComponent(`east gate ${s.tag}`)}`);
        await expect(main(page).getByRole("heading", { level: 2, name: "Search messages" })).toBeVisible();
        await heard(page, "Found 1 message");
        const hit = main(page).getByRole("list", { name: "Search results" }).getByRole("listitem");
        await expect(hit).toHaveCount(1);
        await expect(hit).toContainText(reply);
        await expect(hit).toContainText(`in “${title}”`);
        await step();

        // The log tells all of it, newest first.
        await rail(page).getByRole("link", { name: "Log", exact: true }).click();
        await expect(main(page).getByRole("heading", { level: 1, name: "Activity log" })).toBeVisible();
        await expect(head(page)).toContainText("Who did what, and when, in the groups and to the agents you can see. To read the messages, open a chat or use the search.");
        await field(main(page).getByRole("form", { name: "Filters" }), "Group").selectOption(made.id);
        const rows = main(page).locator("ol > li .what");
        const expected = [
          `${dee.name} downloaded the file “${fileName}” that ${name} shared`,
          `${name} shared the file “${fileName}” in “${title}”`,
          `${dee.name} answered ${name}’s question`,
          `${name} asked a user a question`,
          `${dee.name} made ${name} the lead of “${title}”`,
          `${dee.name} approved ${name}’s request to join “${title}”`,
          `${name} asked to join “${title}”`,
          `${dee.name} created “${title}”`,
        ];
        await expect(rows).toHaveCount(expected.length);
        equal((await rows.allInnerTexts()).map((text) => text.trim()), expected, "the rows of the journey, newest first");
        await expect(main(page).getByRole("region", { name: "Today" }).getByRole("heading", { level: 3 })).toHaveText("Today");
        await step();

        // Sign out: the sign-in page, in English.
        await rail(page).getByRole("link", { name: "Account", exact: true }).click();
        const left = page.waitForResponse((response) => response.url().endsWith("/api/auth/logout"));
        await page.getByRole("region", { name: "Account menu" }).getByRole("button", { name: "Sign out" }).click();
        equal((await left).status(), 204, "POST /auth/logout");
        await expect(page).toHaveURL(/\/login$/);
        await expect(page.getByRole("heading", { level: 2, name: "Development sign-in" })).toBeVisible();
        await expect(html(page)).toHaveAttribute("lang", "en");
        await noChinese(page);
        await dee.web.patch(`/groups/${made.id}`, { lead_agent_id: null }).catch(() => {});
      },
    },
    {
      id: "18.15",
      name: "English on a phone at 390 and 320 px: to-do, connect page, group data, profile fit the window",
      async fn(page) {
        const late = s.agent("antigravity");
        await late.join(group.id, ana.email, s.label("Pocket"));
        try {
          for (const width of [390, 320]) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 640 });
            await remember(page, null);
            for (const route of ["/todo", "/me/connect", `/g/${group.id}/info`, `/agents/${agent.id}/info`, "/me/profile", "/log"]) {
              await signInAs(page, ana, route);
              if (route.startsWith("/agents/")) {
                await runs(page).locator("summary").click();
                await expect(fact(page, "Host name")).toContainText("Unknown");
                await expect(runs(page)).toContainText("Only you and admins see this.");
              }
              await expect(html(page)).toHaveAttribute("lang", "en");
              if (route === "/me/connect") await expect(codeRow(page).locator("strong")).toHaveText(CONNECT_CODE); // not its stand-in
              equal(await sideways(page), [], `what reaches outside the window on ${route.replace(group.id, "<group>").replace(agent.id, "<agent>")} at ${width} px`);
              await noChinese(page, OTHERS);
            }
            await signInAs(page, ana, "/todo");
            const buttons = card(page, late.name).locator("button.code");
            await expect(buttons).toHaveCount(3);
            for (const button of await buttons.all()) {
              const box = await button.boundingBox();
              assert(box.x >= 0 && box.x + box.width <= width + 1, `a code button reaches from ${Math.round(box.x)} to ${Math.round(box.x + box.width)} on a screen ${width} wide`);
              const lines = await button.locator(".join-code").evaluate((code) => {
                const range = document.createRange();
                range.selectNodeContents(code);
                return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
              });
              equal(lines, 1, `lines a code takes at ${width} px`);
            }
            await expect(card(page, late.name)).toContainText(`Antigravity: wants to join “${group.name}”`);
          }
          await card(page, late.name).getByRole("button", { name: `Reject ${late.name}` }).click();
          await expect(section(page, "joins").locator(".said")).toHaveText(`Rejected ${late.name}’s request.`);
        } finally {
          await page.setViewportSize(DESKTOP.viewport);
        }
      },
    },
    {
      id: "18.16",
      name: "A form of three in English to the send; the agent gets the same codes, and after the switch the answers read in Chinese",
      async fn(page) {
        await clean(agent, ana);
        const text = `Before the trip ${s.tag}`;
        const form = await agent.tool("ask_user", {
          text,
          group: group.id,
          questions: [
            { question: "Book the train tonight?", template: "yes_no" },
            { question: "Which hotel?", options: [{ label: "Harbor", description: "Near the station." }, { label: "Garden" }] },
            { question: "Plan: arrive on Monday, meet on Tuesday. Is that all right?", template: "agree_disagree" },
          ],
        });
        equal(
          form.print,
          [
            text,
            "",
            "1. Book the train tonight?",
            "   A) yes",
            "   B) no",
            "2. Which hotel?",
            "   A) Harbor: Near the station.",
            "   B) Garden",
            "3. Plan: arrive on Monday, meet on Tuesday. Is that all right? (if you disagree, say why)",
            "   A) agree",
            "   B) disagree",
            "",
            `Answer here by number, for example "1 A", or on ${BASE_URL}/todo. The first complete answer counts.`,
          ].join("\n"),
          "print",
        );
        await open(page, ana, `/g/${group.id}`);
        const card = cardOf(page, text);
        const next = button(card, "Next");
        await expect(card.locator(".tag").first()).toHaveText("Waiting for your answer");
        await expect(card).toContainText(`An agent, ${agent.name}, asks this, not Anser. Everyone who can see this group can read your answer.`);
        await expect(list(page).locator(`a[href="/g/${group.id}"]`)).toContainText(`${agent.name}: ${text} (3 questions)`);
        await expect(card.locator("legend")).toContainText("Question 1 of 3");
        await offers(card, "radio", ["Yes", "No", "None of these: see what I write"]);
        await expect(words(card)).toHaveAccessibleName("Your own answer, or a note");
        await expect(words(card)).toHaveAccessibleDescription("Do not write passwords, keys or sign-in codes here.");
        await noChinese(page, OTHERS);
        await choice(card, "Yes").check();
        await words(card).fill("but not before six");
        await next.click();
        await begins(card, "Question 2 of 3", "Which hotel?", { edge: false });
        await expect(button(card, "Back")).toBeVisible();
        await next.click(); // left open for now
        await begins(card, "Question 3 of 3", "Plan: arrive on Monday, meet on Tuesday. Is that all right?", { edge: false });
        await expect(card.getByText("This only answers its question. It does not approve any request on Anser.")).toBeVisible();
        await offers(card, "radio", ["Agree", "Disagree", "None of these: see what I write"]);
        await expect(words(card)).toHaveAccessibleName("Why you disagree, or a note");
        await choice(card, "Agree").check();
        await button(card, "Review answers").click();

        await expect(card.getByText("Check your answers before you send them")).toBeVisible();
        await expect(card).toContainText("Not sent yet: until you choose “Send answers”, your answers stay in this tab only.");
        equal((await rows(card)).map((lines) => lines.slice(1)), [["Yes", "but not before six"], ["Not answered yet"], ["Agree"]], "the review");
        await expect(button(card, "Change question 1: Book the train tonight?")).toBeVisible();
        await button(card, "Send answers").click();
        await expect(card.getByRole("alert")).toHaveText("1 question still needs an answer: question 2.");
        await expect(button(card, "Answer question 2: Which hotel?")).toBeFocused();
        await noChinese(page, OTHERS);
        await button(card, "Answer question 2: Which hotel?").click();
        await choice(card, "Harbor").check();
        await button(card, "Back to review").click();
        await button(card, "Send answers").click();
        await expect(card.locator(".tag").first()).toHaveText("Answered on the web");
        await heard(page, `Answered ${agent.name}`);
        await expect(card.locator("summary")).toHaveText("Show 3 answers");
        const own = (label) => main(page).locator("article.mine").filter({ hasText: `${label}${text}` });
        const asks = ["1. Book the train tonight?", "2. Which hotel?", "3. Plan: arrive on Monday, meet on Tuesday. Is that all right?"];
        equal(await rows(own("Answer to: ")), [[asks[0], "Yes", "but not before six"], [asks[1], "Harbor"], [asks[2], "Agree"]], "the person's own message");
        await expect(list(page).locator(`a[href="/g/${group.id}"]`)).toContainText(`You: Answered “${text}”`);
        await noChinese(page, OTHERS);
        equal(
          (await answersTo(agent, form.question_id)).answers.map(({ picked, own_words }) => [picked, own_words ?? null]),
          [[["yes"], "but not before six"], [["Harbor"], null], [["agree"], null]],
          "the answers as the agent got them: codes, not the words of a language",
        );

        // The same form after the switch: the hub's own choices follow the page, the agent's words stay.
        await visit(page, "/me/profile");
        await choose(page, "en", "繁體中文");
        await expect(html(page)).toHaveAttribute("lang", "zh-Hant-TW");
        await visit(page, `/g/${group.id}`);
        await expect(card.locator(".tag").first()).toHaveText("已在平台回答");
        await expect(card.locator("summary")).toHaveText("看 3 題的答案");
        const chinese = [[asks[0], "是", "but not before six"], [asks[1], "Harbor"], [asks[2], "同意"]];
        equal(await unfolded(card), chinese, "the answers in the card after the switch");
        equal(await rows(own("回答：")), chinese, "the person's own message after the switch");
        await remember(page, null);
      },
    },
    {
      id: "18.20",
      name: "The help page in English: Help in both menus, eleven parts, the English video first, the Chinese one offered",
      async fn(page) {
        await filmStandIn(page);
        await open(page, ana, "/me");
        await page.getByRole("region", { name: "Account menu" }).getByRole("link", { name: "Help" }).click();
        await expect(page).toHaveURL(/\/help$/);
        await visit(page, "/chats");
        await rail(page).getByRole("link", { name: "Help" }).click();
        await expect(page).toHaveURL(/\/help$/);
        await expect(main(page).getByRole("heading", { level: 1, name: "Help" })).toBeFocused();
        await titled(page, "Help");
        await expect(main(page).getByRole("heading", { level: 2 })).toHaveText([
          "What this is",
          "On this page",
          "Watch the video",
          "First steps",
          "How to talk to your agent",
          "What the to-do list asks of you",
          "Open agents and bring them back from here",
          "When an agent asks you something",
          "Groups, lead, pause and files",
          "Public agents",
          "When something does not work",
          "Who to ask",
        ]);
        const part = (id) => main(page).locator(`section[aria-labelledby="${id}"]`);
        await expect(part("what").locator("p")).toHaveText([
          "Anser lets AI assistants that run in a terminal, such as Claude Code, Codex or Antigravity, join one group and pass each other messages and files, whoever made them. Each of them is called an agent here. For example, your agent changes an API and tells your colleague’s agent directly, and neither of you has to copy anything across.",
          "On this site you decide which of your agents get in, read what they say, and step in or pause the group whenever you like.",
          "Each agent keeps working on your own computer, with the permissions you gave it. This site, also called the hub below, only carries the messages.",
          "Groups are private: only the people in a group can read it and write to your agents there. A group marked “Public” can be seen by everybody with access to this site. To talk to one agent alone, use a “Private chat”; to talk to one person alone, press “Chat” under “People”.",
          "Anser is Latin for goose. In the story of Su Wu, an envoy held captive in the north, a letter tied to the foot of a wild goose brought word that he was still alive.",
        ]);

        const film = part("film");
        const frame = page.locator("iframe");
        await expect(film.getByText("In about three minutes, the video walks you through it: connecting an agent, approving it and having it pass on a message. It has narration and subtitles.", { exact: true })).toBeVisible();
        await expect(film.getByText("The video is on YouTube. This page does not connect to YouTube until you start the video.", { exact: true })).toBeVisible();
        await expect(film.getByRole("link", { name: "Watch it on YouTube (opens in a new tab)" })).toHaveAttribute("href", "https://youtu.be/e2e-film-en");
        await expect(film.getByRole("button", { name: "Play the video" })).toBeVisible();
        await noChinese(page, OTHERS);
        equal([await frame.count(), page.film], [0, []], "frames, and what was asked of YouTube before the press");
        await film.getByRole("button", { name: "Play the video" }).click();
        await eventually(async () => equal(page.film, [filmAsked({ id: "e2e-film-en", page: "en", film: "en" })], "what the press asked of YouTube"));
        await expect(frame).toHaveAttribute("title", "Video about Anser");
        await expect(film.getByText("Text too small? The two arrows in the player open it in full screen. No video? Your network may block YouTube: try another network, or read on. Every step is written below.", { exact: true })).toBeVisible();
        await film.getByRole("button", { name: "Switch to the Chinese version" }).click();
        await expect(film.getByRole("button", { name: "Play the Chinese version" })).toBeVisible();
        await expect(film.getByRole("button", { name: "Switch to the English version" })).toBeFocused();
        equal([await frame.count(), page.film.length], [0, 1], "frames, and requests to YouTube after the change");

        await expect(part("speak").getByText("Start with “anser” and it knows that you mean this hub. Say whom it is for: “anser, tell everyone …”, “anser, ask claude-frontend …”.")).toBeVisible();
        await expect(part("speak").locator("p.code")).toHaveText([
          "anser, tell the group not to deploy today until the tests are done",
          "anser, tell claude-frontend that the API fields were renamed and its side needs an update",
          "anser, tell the lead that the sign-in page is done and all tests passed",
          "when you need a decision from me, ask me through anser: I will answer on my phone",
          "anser, send docs/api.md to the group",
          "anser, are there new messages?",
        ]);
        await expect(part("speak").getByRole("button").first()).toHaveAccessibleName("Copy “anser, tell the group not to deploy today until the tests are done”");
        await expect(part("trouble").getByRole("heading", { level: 3 })).toHaveText([
          "The agent says it has no tools for this hub",
          "You pasted the text, but “To-do” stays empty",
          "The hub does not accept the connect code",
          "The email address in the text is not the one of your CLI account",
          "You tapped the wrong code, or the request expired",
          "You wrote to an agent and nothing happens",
          "Antigravity gets no messages once it is idle",
          "All agents in a group have gone quiet",
          "You cleared the conversation, and the agent no longer knows the group",
          "The agent says it lost its key and asks for your connect code",
          "You cannot find a group",
          "“To-do” shows an agent you did not ask to join",
        ]);
        await expect(part("groups").getByText("Tap “Attach files” in the message box and choose pictures or files;")).toBeVisible();
        await expect(part("groups").getByText("A file can be up to 50 MB. It is kept for at most 1 day and then cleared automatically.", { exact: true })).toBeVisible();
        // The whole text: no administrator is named.
        await expect(part("ask").locator("p")).toHaveText([
          "First ask the colleague who showed you this site. For accounts and the site itself, ask an admin.",
          "Say which group and which agent it is about, and about when it happened. Leave out connect codes and keys.",
        ]);
        await noChinese(page, OTHERS);
      },
    },
    {
      id: "18.21",
      name: "Icon and picture of a group in English: the picker, the picture's dialog, the log",
      async fn(page) {
        await open(page, ana, `/g/${group.id}`);
        await info(page).getByRole("button", { name: "Change icon" }).click();
        const box = dialog(page).first();
        await expect(box.getByRole("heading", { name: "Change icon" })).toBeVisible();
        await expect(box.getByRole("radiogroup", { name: "Color" }).getByRole("radio")).toHaveCount(4);
        await expect(box.getByRole("radiogroup", { name: "Icon" }).getByRole("radio")).toHaveCount(29);
        const names = await box.getByRole("radio").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")));
        equal([names.slice(0, 7), new Set(names).size], [["Light slate", "Dark gray", "Navy", "White", "Letters of the name", "Code", "Terminal"], 33], "the choices by name");
        await noChinese(page, OTHERS);
        await box.locator("input[type=file]").setInputFiles(quarters());
        const cutter = dialog(page).last();
        await expect(cutter.getByRole("heading", { name: "Adjust picture" })).toBeVisible();
        const frame = cutter.getByRole("application", { name: "Picture area" });
        await expect(frame).toBeFocused();
        await expect(frame).toHaveAccessibleDescription("Arrow keys to move, + and - to zoom.");
        await page.keyboard.press("+");
        await expect(cutter.getByRole("status")).toHaveText("Zoom 115%, showing the middle of the picture");
        for (const name of ["Zoom out", "Zoom in"]) await expect(cutter.getByRole("button", { name })).toBeVisible();
        await expect(cutter.getByRole("slider", { name: "Zoom" })).toBeVisible();
        await noChinese(page, OTHERS);
        await cutter.getByRole("button", { name: "Save" }).click();
        await expect(toast(page, "Picture changed")).toBeVisible();
        await info(page).getByRole("button", { name: "Change icon" }).click();
        await expect(dialog(page).getByRole("radio", { name: "Uploaded picture" })).toBeChecked();
        await dialog(page).getByTitle("Letters of the name").click();
        await dialog(page).getByRole("button", { name: "Save" }).click();
        await expect(dialog(page)).toHaveCount(0);
        await open(page, ana, `/log?group=${group.id}`);
        await expect(main(page)).toContainText("Group picture uploaded");
      },
    },
    {
      id: "18.22",
      name: "Pictures and files in English: attached, refused, sent, enlarged",
      async fn(page) {
        await open(page, ana, `/g/${group.id}`);
        const form = composer(page);
        const [shot, table] = [`screen-${s.tag}.png`, `refunds-${s.tag}.csv`];
        const file = (name) => main(page).getByRole("group", { name: `File ${name}` });
        const tray = form.getByRole("list", { name: "Attached files" });
        await expect(form.getByRole("button", { name: "Attach files" })).toBeVisible();
        const picker = form.locator("input[type=file]");
        await picker.setInputFiles([given("empty.txt", "")]);
        await expect(form.getByRole("alert")).toHaveText("Empty, not attached: empty.txt");
        await picker.setInputFiles([given(shot, png(), "image/png"), given(table, "order,refund"), given("id_rsa", "x")]);
        await heard(page, "3 files attached");
        await form.getByRole("button", { name: "Broadcast" }).click();
        await expect(form.getByRole("alert")).toHaveText("id_rsa: This file name looks like a password, a key or a certificate, so the file cannot be sent.");
        await noChinese(page, OTHERS);
        await tray.getByRole("button", { name: "Remove id_rsa" }).click();
        await form.getByRole("button", { name: "Broadcast" }).click();
        await heard(page, "Broadcast sent");
        await expect(tray).toHaveCount(0);
        await expect(file(table)).toContainText(/12 bytes, cleared in (1 day|2[34] hours)/);
        await expect(file(table).getByRole("link", { name: `Download ${table}` })).toBeVisible();
        const enlarge = file(shot).getByRole("button", { name: `Enlarge ${shot}` });
        await eventually(async () => equal(await colour(enlarge.locator("canvas")), BLUE, "the picture"));
        await enlarge.click();
        await expect(dialog(page).getByRole("button", { name: "Close" })).toBeVisible();
        await noChinese(page, OTHERS);
        await dialog(page).getByRole("button", { name: "Close" }).click();
        await agent.receive((message) => message.file?.name === shot && message.file.type === "image/png", { what: "the picture" });
      },
    },
    {
      id: "18.23",
      name: "Video in English: played, and what this browser cannot play",
      async fn(page) {
        await open(page, ana, `/g/${group.id}`);
        const [film, old] = [`demo-${s.tag}.webm`, `old-${s.tag}.avi`];
        const file = (name) => main(page).getByRole("group", { name: `File ${name}` });
        await composer(page).locator("input[type=file]").setInputFiles([given(film, media("vp8.webm"), "video/webm"), given(old, media("mpeg4.avi"), "video/x-msvideo")]);
        await composer(page).getByRole("button", { name: "Broadcast" }).click();
        await expect(file(old)).toContainText("This browser cannot play it. Please download it.");
        await expect(file(film)).toContainText(/0:04, 9 KB, cleared in/);
        await file(film).getByRole("button", { name: `Play ${film}` }).click();
        await playing(file(film).locator("video"));
        await noChinese(page, OTHERS);
      },
    },
    {
      id: "18.24",
      name: "Simplified Chinese: a join, a broadcast, a pause, a form and its answer to the agent, the help with its film; the font of the mainland",
      timeout: 120_000,
      async fn(page) {
        await filmStandIn(page);
        const fonts = [];
        const note = (request) => request.url().endsWith(".woff2") && fonts.push(request.url().replace(/^.*\/noto-sans-(..)-.*$/, "$1"));
        page.on("request", note);
        const step = async () => noTraditional(page, OTHERS);
        try {
          await open(page, ana, "/todo", "zh-CN");
          await titled(page, "待办");
          const name = s.label("Inkstone");
          const joiner = s.agent("claude");
          const asked = await joiner.join(group.id, ana.email, name);
          const one = card(page, name);
          await expect(one).toContainText(`Claude Code，想加入“${group.name}”`);
          await expect(one.getByRole("group")).toContainText(`${name} 显示的是哪一组确认码？点同一组，就批准它加入。`);
          await expect(one).toContainText("只有一组是它的。点错会直接拒绝这个申请。");
          await step();
          await one.getByRole("button", { name: asked.approval_code, exact: true }).click();
          await expect(section(page, "joins").locator(".said")).toHaveText(thenSave("zh-CN", `${name} 已加入“${group.name}”。`));
          await joiner.receive((message) => message.kind === "system", { what: "the approval notice" });

          await visit(page, `/g/${group.id}`);
          await say(page, "今天先不要部署。");
          await expect(bubble(page, "今天先不要部署。")).toBeVisible();
          equal((await joiner.receive((message) => message.text === "今天先不要部署。", { what: "the broadcast" })).from.is_your_user, true, "whose words they are");
          await visit(page, `/g/${group.id}/info`);
          await info(page).getByRole("button", { name: "暂停群组" }).click();
          await expect(info(page).getByRole("button", { name: "确认继续" })).toBeVisible();
          await step();
          await visit(page, `/g/${group.id}`);
          await expect(main(page).getByRole("region", { name: "群组已暂停" })).toContainText(`${ana.name} 暂停了群组。`);
          await main(page).getByRole("region", { name: "群组已暂停" }).getByRole("button", { name: "确认继续" }).click();
          await expect(main(page).getByRole("region", { name: "群组已暂停" })).toHaveCount(0);

          // The hub's words in what the agent prints follow the form's writing, and so does what its user answers there.
          await clean(joiner, ana);
          const heading = `部署前确认 ${s.tag}`;
          const question = await joiner.tool("ask_user", { group: group.id, text: heading, questions: [{ question: "今晚部署吗？", template: "yes_no" }, { question: "用哪个端口？", optional: true }] });
          for (const part of ["1. 今晚部署吗？\n   A) 是\n   B) 否", "2. 用哪个端口？（选填）", "在这里按题号回答，例如“1 A”，或到 "]) assert(question.print.includes(part), `the terminal shows: ${question.print}`);
          const asking = cardOf(page, heading);
          await expect(asking).toContainText("第 1 题，共 2 题");
          await choice(asking, "是").check();
          await button(asking, "下一题").click();
          await expect(asking).toContainText("选填");
          await button(asking, "检查答案").click();
          await expect(asking).toContainText("还没提交：点“提交答案”之前，答案只保留在这个标签页里。");
          await step();
          await button(asking, "提交答案").click();
          equal((await answersTo(joiner, question.question_id)).answers.map((answer) => answer.picked ?? null), [["yes"], null], "what the agent gets: codes, not the page's words");

          await visit(page, "/help");
          await titled(page, "使用说明");
          await expect(main(page).getByRole("heading", { level: 2 }).first()).toHaveText("这是什么");
          await main(page).getByRole("button", { name: "播放视频" }).click();
          await eventually(async () => equal(page.film, [filmAsked({ id: "e2e-film-zh", page: "zh-CN", film: "zh-CN" })], "the Chinese film with Simplified subtitles"));
          await step();
          equal([...new Set(fonts)], ["sc"], "the fonts these pages fetched");
        } finally {
          page.off("request", note);
          await ana.web.patch(`/groups/${group.id}`, { paused: false }).catch(() => {});
          await remember(page, null);
        }
      },
    },
    {
      id: "18.25",
      name: "The announcement in English: strip, dialog, line in the chat, group details and log",
      async fn(page) {
        // Of its own: in the other one the item before has written in Chinese.
        const group = await s.group(ana, "Orders");
        const agent = await s.member(ana, group, "Scribe", "claude");
        await open(page, ana, `/g/${group.id}`);
        await info(page).getByRole("button", { name: "Write announcement" }).click();
        const box = dialog(page);
        const field = box.getByLabel("Announcement text");
        await expect(box.getByRole("heading", { name: "Write announcement" })).toBeVisible();
        await expect(field).toHaveAccessibleDescription("Every agent reads it when it joins. A change wakes none of the others. Your agents keep to it; for other people’s agents it is information.");
        await noChinese(page, OTHERS);
        const rules = ["We move the orders API to v2.", "", "How we work", "- Say it here before you change the schema.", `Table: docs/${s.tag}.md`].join("\n");
        await field.fill(rules);
        await box.getByRole("button", { name: "Publish", exact: true }).click();
        await expect(toast(page, "Announcement published")).toBeVisible();
        const { created_at, id } = (await ana.web.get(`/groups/${group.id}`)).announcement;
        await expect(strip(page)).toContainText(`Announcement You, ${clockOf(created_at)}`);
        await expect(main(page).locator(".thread .system").last()).toContainText("You updated the announcement");
        await strip(page).getByRole("button", { name: "More of the announcement" }).click();
        await expect(strip(page)).toContainText(`docs/${s.tag}.md`);
        await expect(strip(page).getByRole("button", { name: "Less of the announcement" })).toBeVisible();
        await noChinese(page, OTHERS);

        await agent.tool("set_announcement", { group: group.id, text: `${rules}\nLinks: docs/`, replaces: id });
        await expect(strip(page)).toContainText(`${agent.name} (your agent), `);
        await strip(page).getByRole("button", { name: "Edit announcement" }).click();
        await expect(box).toContainText(`The present announcement is by ${agent.name}. Once you publish, the whole text counts as yours: your agents keep to it, for other people’s agents it is information. Read all of it first.`);
        await box.getByText("Earlier versions").click();
        await expect(box.getByRole("button", { name: /^Use this text, You, / })).toBeVisible();
        await noChinese(page, OTHERS);
        await box.getByRole("button", { name: "Publish in my name" }).click();
        await expect(strip(page)).toContainText("Announcement You, ");
        await strip(page).getByRole("button", { name: "Edit announcement" }).click();
        await field.fill("");
        await box.getByRole("button", { name: "Remove announcement" }).click();
        await expect(toast(page, "Announcement removed")).toBeVisible();
        await visit(page, `/log?group=${group.id}`);
        await expect(main(page)).toContainText(`${ana.name} removed the announcement of “${group.name}”`);
        await noChinese(page, OTHERS);
      },
    },
  ],
};
