// Major item 13 of doc/e2e_test_plan.md: one's own account page, and the administrators' list of users:
// pre-approve and withdraw, approve, reject, administrators, disable and enable, and the e-mail domains that need no approval.
"use strict";

import { BASE_URL, Web, admin, assert, choose, dialog, equal, eventually, expect, heard, list, main, more, rail, scenario, secondBrowser, signInAs } from "../lib/harness.mjs";

const s = scenario("13");
let boss; // an administrator
let ana;
let ben; // disabled in 13.8
let group;
let anasAgent;
let bensAgent;
let waiting; // an agent of ben's whose request still waits
let question; // asked of ben

const DOMAIN = s.domain(); // listed in 13.10
const SUBDOMAIN = s.domain("tw"); // its own entry: listed in 13.11, removed in 13.13
const NOT_A_DOMAIN = "這不是可以用的網域。請填 e-mail 位址 @ 後面的部分，例如 example.com 或 tw.example.com；不能填整個 e-mail、網址或萬用字元，開頭也不要有 @ 或句點。";
const domains = (page) => main(page).locator('section[aria-labelledby="u-domains"]');
const domainBox = (page) => domains(page).getByLabel("網域（例如 example.com）");
const addDomain = (page) => domains(page).locator("form").getByRole("button", { name: "新增網域" });
const listed = (page, name) => domains(page).getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });
const listedNow = async () => (await boss.web.get("/admin/domains")).items;
/** This item's own entries: other items list domains of theirs on the same hub meanwhile. */
const mine = async () => (await listedNow()).map((one) => one.domain).filter((name) => name.endsWith(DOMAIN));
/** Requests of the page that change the list, as `METHOD body`. */
function changes(page) {
  const sent = [];
  const note = (request) => request.url().includes("/api/admin/domains") && request.method() !== "GET" && sent.push(`${request.method()} ${request.postData() ?? ""}`.trim());
  page.on("request", note);
  return { sent, stop: () => page.off("request", note) };
}

const users = (page) => main(page).locator('section[aria-labelledby="u-list"]');
const row = (page, email) => users(page).getByRole("listitem").filter({ hasText: email });
const account = async (email) => (await boss.web.get("/admin/users")).items.find((user) => user.email === email);

async function openUsers(page) {
  await signInAs(page, boss, "/me/users");
  await expect(main(page).getByRole("heading", { level: 2, name: "使用者管理" })).toBeVisible();
  await expect(users(page).getByRole("listitem").first()).toBeVisible();
}

export default {
  id: "13",
  name: "Account page and user administration",
  video: "13_accounts_admin.mp4",

  async setup() {
    boss = await s.user("cho", { admin: true });
    ana = await s.user("ana");
    ben = await s.user("ben");
    group = await s.group(ana, "Team room", { people: [ben] });
    anasAgent = await s.member(ana, group, "Listener", "claude");
    bensAgent = await s.member(ben, group, "Talker", "codex");
    await ben.web.post(`/groups/${group.id}/messages`, { text: `Ben was here ${s.tag}` });
    await anasAgent.drain();
    question = await anasAgent.tool("ask_user", { text: `Ben, may I merge? ${s.tag}`, group: group.id, to: ben.email });
    waiting = s.agent("claude");
    await waiting.join(group.id, ben.email, s.label("Latecomer"));
  },
  async teardown() {
    // The list is one for the whole hub: nothing of this item stays on it.
    const first = await admin().catch(() => null);
    for (const one of (await first?.get("/admin/domains").catch(() => null))?.items ?? []) {
      if ([DOMAIN, SUBDOMAIN].includes(one.domain)) await first.delete(`/admin/domains/${one.id}`).catch(() => {});
    }
    // Nor an account that still waits: it would stand in every administrator's to-do.
    for (const user of (await first?.get("/todo").catch(() => null))?.users ?? []) {
      if (user.email.endsWith(`@${SUBDOMAIN}`)) await first.post(`/admin/users/${user.id}/reject`).catch(() => {});
    }
    await s.end();
  },

  tests: [
    {
      id: "13.1",
      name: "個人資料 shows the address agents must name and the role; the display name can be changed, not emptied",
      async fn(page) {
        await signInAs(page, ana, "/me");
        await list(page).getByRole("link", { name: "個人資料" }).click();
        await expect(page).toHaveURL(/\/me\/profile$/);
        const facts = main(page).locator('section[aria-labelledby="account-title"]');
        await expect(facts).toContainText(ana.email);
        await expect(facts).toContainText("一般使用者");
        const box = main(page).getByLabel("顯示名稱，其他使用者和 agent 會看到");
        await expect(box).toHaveValue(ana.name);
        await box.fill("   ");
        await main(page).getByRole("button", { name: "儲存" }).click();
        await expect(main(page).locator("#name-error")).toHaveText("請輸入顯示名稱。");
        equal((await ana.web.get("/me")).display_name, ana.name, "the name after the empty try");
        const renamed = `Ana Lin ${s.tag}`;
        await box.fill(renamed);
        const saved = page.waitForResponse((response) => response.url().endsWith("/api/me") && response.request().method() === "PATCH");
        await main(page).getByRole("button", { name: "儲存" }).click();
        equal((await saved).status(), 204, "PATCH /me");
        await expect(main(page).getByRole("status").filter({ hasText: "已儲存。" })).toBeVisible();
        await expect(list(page).locator(".head")).toContainText(renamed);
        ana.name = renamed;
        // Agents hear the new name with the next message; the address stays what it was.
        await ana.web.post(`/groups/${group.id}/messages`, { text: `Under my new name ${s.tag}` });
        const got = await anasAgent.receive((message) => message.text === `Under my new name ${s.tag}`);
        equal([got.from.name, got.from.email], [renamed, ana.email], "who the message is from, for an agent");
      },
    },
    {
      id: "13.2",
      name: "瀏覽器通知 is a switch per device: on with the browser's permission, off again",
      async fn(page) {
        await signInAs(page, ana, "/me/profile");
        const card = main(page).locator('section[aria-labelledby="notice-title"]');
        await expect(card.getByRole("status")).toHaveText("沒有開啟。");
        await card.getByRole("button", { name: "開啟瀏覽器通知" }).click();
        await expect(card.getByRole("status")).toHaveText("已開啟。");
        equal(await page.evaluate(() => [Notification.permission, localStorage.getItem("anser.notify")]), ["granted", "1"], "the browser's permission and this device's choice");
        await page.reload();
        await expect(card.getByRole("status")).toHaveText("已開啟。"); // remembered on this device
        await card.getByRole("button", { name: "關閉瀏覽器通知" }).click();
        await expect(card.getByRole("status")).toHaveText("沒有開啟。");
        equal(await page.evaluate(() => localStorage.getItem("anser.notify")), null, "this device's choice afterwards");
        await expect(main(page).getByRole("link", { name: /Noto Sans 字型授權/ })).toHaveAttribute("href", "/licenses/noto-sans.txt");
        equal((await page.request.get(`${BASE_URL}/licenses/noto-sans.txt`)).status(), 200, "the licence text is served");
        // Of the decoder only where there is one.
        const decoder = main(page).getByRole("link", { name: /^HEIC 解碼器授權/ });
        await expect(decoder).toHaveCount(process.env.HEIC_DECODER === "1" ? 1 : 0);
        if (await decoder.count()) assert(/GNU LESSER GENERAL PUBLIC LICENSE/.test(await (await page.request.get(BASE_URL + (await decoder.getAttribute("href")))).text()), "the decoder's license");
      },
    },
    {
      id: "13.3",
      name: "使用者管理 is for administrators: everybody else gets a closed page and 403",
      async fn(page) {
        await signInAs(page, ana, "/me/users");
        await expect(main(page).getByText("只有管理員可以管理使用者。")).toBeVisible();
        await expect(users(page)).toHaveCount(0);
        equal((await ana.web.refused("GET", "/admin/users")).status, 403, "GET /admin/users");
        equal((await ana.web.refused("POST", `/admin/users/${ben.id}/disable`)).status, 403, "disabling somebody");
        await openUsers(page);
        await expect(row(page, boss.email)).toContainText("（你）");
        await expect(row(page, boss.email).locator(".tag").filter({ hasText: "管理員" })).toBeVisible();
        await expect(row(page, ana.email).locator(".tag").first()).toHaveText("可以使用");
        await expect(row(page, ana.email)).toContainText(/上次登入 \d{4}\/\d+\/\d+ \d\d:\d\d/);
      },
    },
    {
      id: "13.4",
      name: "預先核准一個 e-mail: checked in the form, then that address signs in and is let in at once",
      async fn(page) {
        await openUsers(page);
        const form = main(page).locator('form[aria-labelledby="u-add"]');
        await form.getByLabel("E-mail").fill("no-at-sign");
        await form.getByRole("button", { name: "預先核准" }).click();
        await expect(form.locator("#add-error")).toHaveText("請輸入完整的 e-mail。");
        const email = s.email("dee");
        await form.getByLabel("E-mail").fill(email);
        await form.getByLabel("顯示名稱（可不填）").fill(`Dee ${s.tag}`);
        await form.getByRole("button", { name: "預先核准" }).click();
        await expect(form.getByRole("status")).toHaveText(`${email} 已預先核准，用這個帳號登入就能使用。`);
        await expect(row(page, email)).toContainText("可以使用");
        await expect(row(page, email)).toContainText("還沒有登入過");
        await expect(form.getByLabel("E-mail")).toHaveValue("");
        const dee = await Web.signIn(email);
        const me = await dee.get("/me");
        equal([me.status, me.display_name, me.is_admin], ["active", `Dee ${s.tag}`, false], "the account after its first sign-in");
        equal((await dee.raw("GET", "/chats")).status, 200, "GET /chats for it");
      },
    },
    {
      id: "13.5",
      name: "A request that waits is rejected and later approved from the list; the person's own page follows",
      async fn(page) {
        const email = s.email("eli");
        const eli = await Web.signIn(email); // somebody new signs in
        equal((await eli.get("/me")).status, "pending", "a new address after signing in");
        await openUsers(page);
        const one = row(page, email);
        await expect(one.locator(".tag.gold")).toHaveText("等待核准");
        // Waiting accounts stand first.
        await expect(users(page).getByRole("listitem").first().locator(".tag").first()).toHaveText("等待核准");
        await one.getByRole("button", { name: `拒絕 ${email}` }).click();
        await heard(page, `已拒絕 ${email}`);
        await expect(one.locator(".tag").first()).toHaveText("已拒絕");
        await expect(one.getByRole("button", { name: `拒絕 ${email}` })).toHaveCount(0);
        equal([(await eli.get("/me")).status, (await eli.raw("GET", "/chats")).body.error.code], ["rejected", "ACCOUNT_REJECTED"], "the account, and what it may open");
        await one.getByRole("button", { name: `核准 ${email}` }).click();
        await heard(page, `已核准 ${email}`);
        await expect(one.locator(".tag").first()).toHaveText("可以使用");
        equal([(await eli.get("/me")).status, (await eli.raw("GET", "/chats")).status], ["active", 200], "the account afterwards");
      },
    },
    {
      id: "13.6",
      name: "設為管理員 and 取消管理員: the account gains and loses the administrators' pages",
      async fn(page) {
        await openUsers(page);
        const one = row(page, ana.email);
        await choose(one, ana.email, `設為管理員：${ana.email}`);
        await heard(page, `${ana.email} 已是管理員`);
        await expect(one.locator(".tag").filter({ hasText: "管理員" })).toBeVisible();
        equal([(await ana.web.get("/me")).is_admin, (await ana.web.raw("GET", "/admin/users")).status], [true, 200], "the account as an administrator");
        await choose(one, ana.email, `取消管理員：${ana.email}`);
        await heard(page, `${ana.email} 不再是管理員`);
        await expect(one.locator(".tag").filter({ hasText: "管理員" })).toHaveCount(0);
        equal([(await ana.web.get("/me")).is_admin, (await ana.web.raw("GET", "/admin/users")).status], [false, 403], "the account afterwards");
        const rows = (await boss.web.get(`/ops?user=${ana.id}`)).items.map((entry) => entry.action);
        assert(rows.includes("admin_granted") && rows.includes("admin_revoked"), `both changes are in the operation log: ${rows.slice(0, 6)}`);
      },
    },
    {
      id: "13.7",
      name: "停用 asks first and then clears out: signed out, agents out of their groups, requests withdrawn, questions closed",
      async fn(page) {
        await openUsers(page);
        equal([(await ben.web.raw("GET", "/me")).status, (await ana.web.get(`/groups/${group.id}`)).members.some((member) => member.id === bensAgent.id)], [200, true], "before: signed in, agent in the group");
        await choose(row(page, ben.email), ben.email, `停用 ${ben.email}`);
        const box = dialog(page);
        await expect(box.getByRole("heading", { name: `停用 ${ben.email}？` })).toBeVisible();
        await expect(box).toContainText("對方會馬上被登出，不能再使用這個網站。");
        await expect(box).toContainText("他的 agent 會離開所有群組，他的群組會交給在裡面最久的人，等他核准的申請會取消，問他的問題也會結束。");
        await box.getByRole("button", { name: "停用", exact: true }).click();
        await heard(page, `已停用 ${ben.email}`);
        await expect(row(page, ben.email).locator(".tag").first()).toHaveText("已停用");
        await expect(row(page, ben.email).getByRole("button", { name: `恢復 ${ben.email}` })).toBeVisible();
        equal((await ben.web.raw("GET", "/me")).status, 401, "the user's session");
        const now = await ana.web.get(`/groups/${group.id}`);
        equal(now.members.map((member) => member.id), [anasAgent.id], "who is left in the group");
        const refused = await bensAgent.call("send_message", { text: "anyone?", to: "all", group: group.id });
        equal(refused.error, true, `the agent of a disabled user is refused (${refused.body.code})`);
        const late = await waiting.call("check_messages", {});
        equal(late.error, true, `so is the one whose request was waiting (${late.body.code})`);
        const told = await anasAgent.receive((message) => message.kind === "system" && message.text.includes(bensAgent.id), { what: "the notice that the agent left" });
        assert(/removed|left|no longer/i.test(told.text), `the others are told: ${told.text}`);
        // What others' agents asked the user ends with the sweeper's next round.
        const closed = await anasAgent.receive((message) => message.kind === "system" && message.text.includes(question.question_id), { what: "the notice about the question", timeout: 40_000 });
        assert(/closed|no longer|disabled/i.test(closed.text), `what the asking agent hears about its question: ${closed.text}`);
        const asked = (await ana.web.get(`/groups/${group.id}/messages`)).items.find((message) => message.question?.id === question.question_id).question;
        equal(asked.status, "closed", "the question that was asked of the user");
      },
    },
    {
      id: "13.8",
      name: "恢復 lets the person sign in again and restores nothing else",
      async fn(page) {
        await openUsers(page);
        equal((await account(ben.email)).status, "disabled", "the account before");
        await row(page, ben.email).getByRole("button", { name: `恢復 ${ben.email}` }).click();
        await heard(page, `已恢復 ${ben.email}`);
        await expect(row(page, ben.email).locator(".tag").first()).toHaveText("可以使用");
        const again = await Web.signIn(ben.email);
        equal([(await again.get("/me")).status, (await again.raw("GET", "/chats")).status], ["active", 200], "the account after signing in again");
        equal((await ana.web.get(`/groups/${group.id}`)).members.map((member) => member.id), [anasAgent.id], "the group's members: the agent did not come back");
        equal((await again.get("/joins?status=pending")).items.length, 0, "requests that wait for the user");
        equal((await again.get("/todo")).questions.length, 0, "questions that wait for the user");
        // The agent may ask again, and that needs the user's approval like the first time.
        const asked = await bensAgent.join(group.id, ben.email, bensAgent.name);
        equal(asked.status, "pending", "join_group after its user is back");
      },
    },
    {
      id: "13.9",
      name: "免核准的網域 is a card of 使用者管理 for administrators only, and says what a listed domain does",
      async fn(page) {
        let asked = 0;
        const count = (request) => request.url().includes("/api/admin/domains") && asked++;
        page.on("request", count);
        await signInAs(page, ana, "/me/users");
        await expect(main(page).getByText("只有管理員可以管理使用者。")).toBeVisible();
        await expect(domains(page)).toHaveCount(0);
        page.off("request", count);
        equal(asked, 0, "requests for the list by a page that may not have it");
        const refusals = [await ana.web.refused("GET", "/admin/domains"), await ana.web.refused("POST", "/admin/domains", { domain: DOMAIN }), await ana.web.refused("DELETE", "/admin/domains/00000000-0000-7000-8000-000000000000")];
        equal(refusals.map((refusal) => [refusal.status, refusal.code]), [[403, "FORBIDDEN"], [403, "FORBIDDEN"], [403, "FORBIDDEN"]], "the three routes for somebody who is no administrator");
        await openUsers(page);
        const card = domains(page);
        await expect(card.getByRole("heading", { level: 3, name: "免核准的網域" })).toBeVisible();
        for (const sentence of [
          "E-mail 是這些網域的人，用公司的 Microsoft 365 帳號登入後就能直接使用，不用等管理員核准。",
          "受邀加入公司 Microsoft 365 的外部帳號（來賓）不算：就算 e-mail 是這些網域，還是要等管理員核准。",
          "只看 e-mail 的 @ 後面，而且要完全一樣：example.com 不包含 tw.example.com，子網域要另外新增。",
          "新增網域時，這個網域正在等待核准的帳號也會馬上可以使用。",
          "移除網域不會影響已經可以使用的帳號，只有之後第一次登入的人要等核准。",
        ]) {
          await expect(card.getByText(sentence, { exact: true })).toBeVisible();
        }
        await expect(domainBox(page)).toHaveValue("");
        await expect(addDomain(page)).toBeEnabled();
        // Other items list domains of their own on the same hub: empty, or a list in which each entry says who and when.
        await expect(card.getByText("還沒有免核准的網域。").or(card.getByRole("listitem").first())).toBeVisible();
        const shown = await card.getByRole("listitem").allInnerTexts();
        const api = await listedNow();
        for (const text of shown) assert(/^\S+\n由 .+ 在 \d{4}\/\d+\/\d+ \d\d:\d\d 新增\n移除$/.test(text.trim()), `an entry: its domain, who added it and when, and 移除: ${JSON.stringify(text)}`);
        equal(api.some((one) => [DOMAIN, SUBDOMAIN].includes(one.domain)), false, "this item's domains before it lists them");
      },
    },
    {
      id: "13.10",
      name: "新增網域: blanks and @ are taken off, the hub stores lower-case, the entry says who and when",
      async fn(page) {
        await openUsers(page);
        const sent = changes(page);
        await domainBox(page).fill(`  @${DOMAIN.toUpperCase()} `);
        const answered = page.waitForResponse((response) => response.url().endsWith("/api/admin/domains") && response.request().method() === "POST");
        await addDomain(page).click();
        const answer = await answered;
        const body = await answer.json();
        equal([answer.status(), body.domain.domain, body.approved], [201, DOMAIN, 0], "POST /admin/domains");
        equal(sent.sent, [`POST ${JSON.stringify({ domain: DOMAIN.toUpperCase() })}`], "what the page sent: the text without its blanks and its @");
        sent.stop();
        await expect(domains(page).locator("form").getByRole("status")).toHaveText(`${DOMAIN} 已加入免核准的網域。`);
        await expect(domainBox(page)).toHaveValue("");
        const entry = listed(page, DOMAIN);
        await expect(entry).toContainText(new RegExp(`由 ${boss.name} 在 \\d{4}/\\d+/\\d+ \\d\\d:\\d\\d 新增`));
        await expect(entry.getByRole("button", { name: `移除 ${DOMAIN}` })).toBeVisible();
        const stored = (await listedNow()).find((one) => one.domain === DOMAIN);
        equal([stored.added_by.email, stored.added_by.name], [boss.email, boss.name], "who added it, as the API says");
        // The list is kept in order.
        const names = await domains(page).locator("li strong").allInnerTexts();
        equal(names, [...names].sort(), "the entries, by domain");
      },
    },
    {
      id: "13.11",
      name: "A colleague waits; the page asks before the add; their waiting page moves on by itself",
      async fn(page) {
        await openUsers(page);
        const wei = `wei.${s.tag}@${SUBDOMAIN}`;
        // The colleague's own browser: the listed domain does not cover its subdomain, so this account waits.
        const other = await secondBrowser(page);
        try {
          await other.page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
          await other.page.getByLabel("E-mail").fill(wei);
          await other.page.getByRole("button", { name: "不用密碼登入" }).click();
          await expect(other.page.getByRole("heading", { level: 1, name: "等待管理員核准" })).toBeVisible();
          await expect(other.page.getByText(`你已經用 ${wei} 登入`)).toBeVisible();
          await other.page.evaluate(() => (window.__sameLoad = true));
          // The administrator's open list shows the request by itself.
          await expect(row(page, wei).locator(".tag.gold")).toHaveText("等待核准");

          const sent = changes(page);
          await domainBox(page).fill(SUBDOMAIN);
          await addDomain(page).click();
          const box = dialog(page);
          await expect(box.getByRole("heading", { name: `新增 ${SUBDOMAIN}？` })).toBeVisible();
          await expect(box).toContainText(`有 1 個 @${SUBDOMAIN} 的帳號正在等待核准。新增這個網域後，這些帳號不用再等管理員核准，馬上就可以使用（受邀的外部來賓帳號除外）。`);
          await expect(box).toContainText("之後就算移除這個網域，這些帳號還是可以使用；要收回，只能在帳號清單裡一個一個停用。");
          equal(sent.sent, [], "what the page sent before the question was answered");
          await box.getByRole("button", { name: "取消" }).click();
          await expect(dialog(page)).toHaveCount(0);
          equal([sent.sent.length, (await account(wei)).status, (await listedNow()).some((one) => one.domain === SUBDOMAIN)], [0, "pending", false], "after 取消: nothing sent, the account waits, the domain is not listed");
          await expect(domainBox(page)).toHaveValue(SUBDOMAIN);

          await addDomain(page).click();
          const answered = page.waitForResponse((response) => response.url().endsWith("/api/admin/domains") && response.request().method() === "POST");
          await dialog(page).getByRole("button", { name: "新增網域" }).click();
          equal([(await answered).status(), (await (await answered).json()).approved], [201, 1], "POST /admin/domains: created, and one waiting account let in");
          sent.stop();
          await expect(domains(page).locator("form").getByRole("status")).toHaveText(`${SUBDOMAIN} 已加入免核准的網域，原本等待核准的 1 個帳號現在可以使用了。`);
          await expect(listed(page, SUBDOMAIN)).toBeVisible();
          // Without a reload: the account list of the administrator, and the colleague's own page.
          await expect(row(page, wei).locator(".tag").first()).toHaveText("可以使用");
          await expect(rail(other.page)).toBeVisible();
          await heard(other.page, "帳號已核准，已進入系統。");
          equal(await other.page.evaluate(() => window.__sameLoad === true), true, "the colleague's page was not loaded again");
          await expect(other.page).toHaveURL(/\/chats$/);
          equal(other.page.problems.filter((problem) => !problem.includes("401")), [], "what the colleague's page reported");
          const logged = (await boss.web.get(`/ops?user=${(await account(wei)).id}`)).items.find((entry) => entry.action === "user_approved");
          equal([logged.actor.type, logged.detail.domain], ["system", SUBDOMAIN], "the approval in the log: by the rule, with the domain");
        } finally {
          await other.close();
        }
        // The next colleague of that domain signs in for the first time: no waiting, and the open list has one more.
        const kai = await Web.signIn(`kai.${s.tag}@${SUBDOMAIN}`);
        equal([(await kai.get("/me")).status, (await kai.raw("GET", "/chats")).status], ["active", 200], "a first sign-in of a listed domain");
        await expect(row(page, kai.email).locator(".tag").first()).toHaveText("可以使用");
        equal((await boss.web.get("/todo")).users.some((user) => [wei, kai.email].includes(user.email)), false, "either of them in the administrators' to-do");
      },
    },
    {
      id: "13.12",
      name: "What is no domain is refused next to the field in the page's words; nothing is added",
      async fn(page) {
        await openUsers(page);
        const before = await mine();
        equal(before, [DOMAIN, SUBDOMAIN], "this item's entries before");
        const refusal = domains(page).locator("#domain-error");
        const tries = [
          [DOMAIN, 409, "DOMAIN_EXISTS", "這個網域已經在清單裡了。"],
          [`amy@${DOMAIN}`, 422, "INVALID_INPUT", NOT_A_DOMAIN],
          [`https://${DOMAIN}`, 422, "INVALID_INPUT", NOT_A_DOMAIN],
          [`*.${DOMAIN}`, 422, "INVALID_INPUT", NOT_A_DOMAIN],
          [`.${DOMAIN}`, 422, "INVALID_INPUT", NOT_A_DOMAIN],
          ["localhost", 422, "INVALID_INPUT", NOT_A_DOMAIN],
          // Two names typed as one go to the hub as typed: nothing is glued together.
          [`${s.domain("a")} ${s.domain("b")}`, 422, "INVALID_INPUT", NOT_A_DOMAIN],
          ["", 422, "INVALID_INPUT", NOT_A_DOMAIN],
        ];
        for (const [typed, status, code, text] of tries) {
          await domainBox(page).fill(typed);
          const answered = page.waitForResponse((response) => response.url().endsWith("/api/admin/domains") && response.request().method() === "POST");
          await addDomain(page).click();
          const answer = await answered;
          const error = (await answer.json()).error;
          equal([answer.status(), error.code, error.field ?? null], [status, code, code === "INVALID_INPUT" ? "domain" : null], `the answer to ${JSON.stringify(typed)}`);
          await expect(refusal).toHaveText(text);
          assert(error.message !== text && /^[\x20-\x7e]+$/.test(error.message), `the hub's own sentence is an English fallback, not what is shown: ${error.message}`);
          await expect(domainBox(page)).toHaveAttribute("aria-invalid", "true");
          await expect(domainBox(page)).toHaveValue(typed);
        }
        equal(await mine(), before, "this item's entries afterwards: nothing of what was typed was added");
        await expect(domains(page).locator("form").getByRole("status")).toHaveText("");
      },
    },
    {
      id: "13.13",
      name: "移除 asks first and changes no account; the focus goes to the card's heading",
      async fn(page) {
        await openUsers(page);
        const entry = listed(page, SUBDOMAIN);
        const button = entry.getByRole("button", { name: `移除 ${SUBDOMAIN}` });
        const id = (await listedNow()).find((one) => one.domain === SUBDOMAIN).id;
        const sent = changes(page);
        await button.click();
        const box = dialog(page);
        await expect(box.getByRole("heading", { name: `移除 ${SUBDOMAIN}？` })).toBeVisible();
        await expect(box).toContainText(`之後第一次用 @${SUBDOMAIN} 的帳號登入的人，要等管理員核准才能使用。`);
        await expect(box).toContainText("已經可以使用的帳號不受影響：不會被停用，也不會被登出。");
        await box.getByRole("button", { name: "取消" }).click();
        await expect(dialog(page)).toHaveCount(0);
        await expect(button).toBeFocused();
        await button.click();
        await expect(dialog(page).getByRole("heading", { name: `移除 ${SUBDOMAIN}？` })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(dialog(page)).toHaveCount(0);
        await expect(entry).toBeVisible();
        equal(sent.sent, [], "what the page sent while nothing was confirmed");
        await button.click();
        const answered = page.waitForResponse((response) => response.url().endsWith(`/api/admin/domains/${id}`));
        await dialog(page).getByRole("button", { name: "移除", exact: true }).click();
        equal((await answered).status(), 204, "DELETE /admin/domains/{id}");
        sent.stop();
        await heard(page, `已移除 ${SUBDOMAIN}`);
        await expect(entry).toHaveCount(0);
        await expect(listed(page, DOMAIN)).toBeVisible();
        // Its button went with the entry: the heading of the card takes the focus.
        await expect(domains(page).getByRole("heading", { level: 3, name: "免核准的網域" })).toBeFocused();
        equal((await listedNow()).some((one) => one.domain === SUBDOMAIN), false, "the domain in GET /admin/domains");
        // The accounts that came in by it stay as they are, and stay signed in.
        for (const who of ["wei", "kai"]) equal((await account(`${who}.${s.tag}@${SUBDOMAIN}`))?.status, "active", `the account of ${who} after the removal`);
        const again = await boss.web.refused("DELETE", `/admin/domains/${id}`);
        equal([again.status, again.code], [404, "DOMAIN_NOT_FOUND"], "removing it a second time");
      },
    },
    {
      id: "13.14",
      name: "收回 a pre-approval that nobody used: asked first, the row goes, the group that invited the address keeps the invitation",
      async fn(page) {
        const email = s.email("fay");
        await boss.web.post("/admin/users", { email });
        await ana.web.post(`/groups/${group.id}/people`, { email });
        await openUsers(page);
        await expect(row(page, email)).toContainText("還沒有登入過");
        // Nobody who has signed in can be withdrawn.
        await more(row(page, ana.email), ana.email).click();
        await expect(row(page, ana.email).getByRole("menuitem")).toHaveText(["設為管理員", "停用"]);
        await page.keyboard.press("Escape");
        const name = `收回 ${email} 的預先核准`;
        await choose(row(page, email), email, name);
        const box = dialog(page);
        await expect(box.getByRole("heading", { name: `${name}？` })).toBeVisible();
        await expect(box).toContainText("這個帳號會刪除。對方之後還是可以自己登入申請。");
        await box.getByRole("button", { name: "取消" }).click();
        await expect(row(page, email)).toBeVisible();
        await choose(row(page, email), email, name);
        await dialog(page).getByRole("button", { name: "收回", exact: true }).click();
        await heard(page, `已收回 ${email} 的預先核准`);
        await expect(row(page, email)).toHaveCount(0);
        await expect(users(page).getByRole("heading", { level: 3, name: "帳號" })).toBeFocused();
        equal(await account(email), undefined, "the account in GET /admin/users");
        const { people, invited } = await ana.web.get(`/groups/${group.id}`);
        equal([people.some((one) => one.email === email), invited.map((one) => one.email)], [false, [email]], "the people of the group, and who is invited");
        const [entry] = (await boss.web.get("/ops?action=user_withdrawn")).items;
        equal([entry.detail.email, entry.actor.email, entry.user], [email, boss.email, null], "the operation log");
      },
    },
  ],
};
