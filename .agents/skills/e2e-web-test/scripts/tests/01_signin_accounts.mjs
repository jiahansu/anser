// Major item 01 of doc/e2e_test_plan.md: the development sign-in and the pages an account stops at.
"use strict";

import { admin, ADMIN_EMAIL, BASE_URL, codeRow, CONNECT_CODE, equal, expect, expectLogos, fetchInPage, heard, list, lostConnection, rail, scenario, settled, signInAs, signOut, sleep } from "../lib/harness.mjs";

const s = scenario("01");
let ops; // the first administrator, from Node
let adminName;
let ana; // an active account
let cho; // one more, whose session ends under the page
const stranger = s.email("new");
const turnedAway = s.email("gus");

const heading = (page, name) => page.getByRole("heading", { level: 1, name });
const userId = async (email) => (await ops.get("/admin/users")).items.find((user) => user.email === email).id;

async function openSignIn(page, route = "/") {
  await signOut(page);
  await page.goto(BASE_URL + route, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { level: 2, name: "開發環境登入" })).toBeVisible();
}
async function devSignIn(page, email) {
  await page.getByLabel("E-mail").fill(email);
  await page.getByRole("button", { name: "不用密碼登入" }).click();
}

export default {
  id: "01",
  name: "Sign-in and account states",
  video: "01_signin_accounts.mp4",

  async setup() {
    ops = await admin();
    adminName = (await ops.get("/me")).display_name;
    ana = await s.user("ana");
    cho = await s.user("cho");
  },
  teardown: () => s.end(),

  tests: [
    {
      id: "1.1",
      name: "Sign-in page: the logos, development form, no button of a provider while none is set up",
      async fn(page) {
        await openSignIn(page);
        await expect(page).toHaveURL(/\/login$/);
        await expect(heading(page, "雁書")).toBeVisible();
        await expectLogos(page, "雁書");
        await expect(page.getByRole("link", { name: /Microsoft|Google/ })).toHaveCount(0);
        equal((await fetchInPage(page, "GET", "/auth/options")).body, { microsoft: false, google: false, dev: true }, "GET /auth/options");
      },
    },
    {
      id: "1.2",
      name: "Empty address: the form says so and sends nothing",
      async fn(page) {
        await openSignIn(page);
        let sent = 0;
        const count = (request) => request.url().endsWith("/api/auth/dev") && sent++;
        page.on("request", count);
        await page.getByRole("button", { name: "不用密碼登入" }).click();
        await expect(page.locator("#dev-error")).toHaveText("請輸入 e-mail。");
        await expect(page.getByLabel("E-mail")).toHaveAttribute("aria-invalid", "true");
        page.off("request", count);
        equal(sent, 0, "requests to /api/auth/dev");
      },
    },
    {
      id: "1.3",
      name: "Not an address: the server's refusal is shown, the page stays",
      async fn(page) {
        await openSignIn(page);
        const answered = page.waitForResponse((response) => response.url().endsWith("/api/auth/dev"));
        await devSignIn(page, "not-an-address");
        equal((await answered).status(), 422, "status of POST /auth/dev");
        await expect(page.locator("#dev-error")).toHaveText("這不是正確的 e-mail。");
        await expect(page).toHaveURL(/\/login$/);
      },
    },
    {
      id: "1.4",
      name: "The first administrator signs in: the chats open, the session cookie is HttpOnly",
      async fn(page) {
        await openSignIn(page);
        await devSignIn(page, ADMIN_EMAIL);
        await expect(page).toHaveURL(/\/chats$/);
        await expect(rail(page)).toBeVisible();
        await expect(page.getByRole("heading", { level: 1, name: "雁書", exact: true })).toBeVisible();
        await expectLogos(page, "雁書");
        const cookie = (await page.context().cookies()).find((one) => one.name === "anser_session");
        equal({ httpOnly: cookie?.httpOnly, sameSite: cookie?.sameSite, path: cookie?.path }, { httpOnly: true, sameSite: "Lax", path: "/" }, "the session cookie");
        equal(await page.evaluate(() => document.cookie.includes("anser_session")), false, "scripts can read the cookie");
        const me = (await fetchInPage(page, "GET", "/me")).body;
        equal({ email: me.email, status: me.status, is_admin: me.is_admin }, { email: ADMIN_EMAIL, status: "active", is_admin: true }, "GET /me");
      },
    },
    {
      id: "1.5",
      name: "A deep link without a session goes to the sign-in page and comes back after it",
      async fn(page) {
        await signOut(page);
        await page.goto(`${BASE_URL}/log`, { waitUntil: "domcontentloaded" });
        await expect(page).toHaveURL(/\/login\?next=(%2F|\/)log$/);
        await expect(rail(page)).toHaveCount(0);
        await devSignIn(page, ana.email);
        await expect(page).toHaveURL(/\/log$/);
        await expect(heading(page, "操作紀錄")).toBeVisible();
      },
    },
    {
      id: "1.6",
      name: "An address nobody approved stops at the waiting page, which names the administrators",
      async fn(page) {
        await openSignIn(page);
        await devSignIn(page, stranger);
        await expect(heading(page, "等待管理員核准")).toBeVisible();
        await expect(heading(page, "等待管理員核准")).toBeFocused();
        await expectLogos(page, "雁書");
        await expect(page.getByText(`你已經用 ${stranger} 登入`)).toBeVisible();
        await expect(page.locator(".note")).toContainText(`請自己告訴其中一位：`);
        await expect(page.locator(".note")).toContainText(adminName);
        await expect(rail(page)).toHaveCount(0);
        const me = (await fetchInPage(page, "GET", "/me")).body;
        equal(me.status, "pending", "GET /me status");
        equal(me.admins.includes(adminName), true, "GET /me names the administrators");
        const closed = await fetchInPage(page, "GET", "/chats");
        equal([closed.status, closed.body?.error?.code], [403, "ACCOUNT_PENDING"], "GET /chats for a waiting account");
        // The administrators learn of it in their to-do, and nowhere else.
        equal((await ops.get("/todo")).users.some((user) => user.email === stranger), true, "the request is in the administrator's to-do");
      },
    },
    {
      id: "1.7",
      name: "再檢查一次 on the waiting page asks again and says that it still waits",
      async fn(page) {
        await expect(heading(page, "等待管理員核准")).toBeVisible();
        const asked = page.waitForResponse((response) => response.url().endsWith("/api/me"));
        await page.getByRole("button", { name: "再檢查一次" }).click();
        equal((await asked).status(), 200, "GET /me");
        await expect(page.getByRole("status").filter({ hasText: "檢查過" })).toHaveText(/^\d\d:\d\d 檢查過，還在等待核准。$/);
      },
    },
    {
      id: "1.8",
      name: "An approval moves the open waiting page into the app by itself",
      async fn(page) {
        await expect(heading(page, "等待管理員核准")).toBeVisible();
        await page.evaluate(() => (window.__sameLoad = true));
        await ops.post(`/admin/users/${await userId(stranger)}/approve`);
        await expect(rail(page)).toBeVisible();
        await heard(page, "帳號已核准，已進入系統。");
        equal(await page.evaluate(() => window.__sameLoad === true), true, "the page was not loaded again");
        equal((await fetchInPage(page, "GET", "/chats")).status, 200, "GET /chats after the approval");
        // The hub ends the stream of an account that changes; the page opens a new one without a word about it.
        await sleep(3000);
        equal(await lostConnection(page), 0, "the line about a lost connection, on the way in");
        // The first entry is always 待辦; other items of the run may have made groups by now.
        await expect(page.getByText("還沒有群組。").or(page.locator(".pane.list .entry").nth(1)).first()).toBeVisible();
      },
    },
    {
      id: "1.9",
      name: "A rejection turns the open waiting page into 申請沒有通過; a later approval lets the account in",
      async fn(page) {
        await openSignIn(page);
        await devSignIn(page, turnedAway);
        await expect(heading(page, "等待管理員核准")).toBeVisible();
        const id = await userId(turnedAway);
        await ops.post(`/admin/users/${id}/reject`);
        await expect(heading(page, "申請沒有通過")).toBeVisible();
        await expect(page.getByText(`管理員拒絕了 ${turnedAway} 的使用申請`)).toBeVisible();
        const closed = await fetchInPage(page, "GET", "/chats");
        equal([closed.status, closed.body?.error?.code], [403, "ACCOUNT_REJECTED"], "GET /chats for a rejected account");
        await page.getByRole("button", { name: "再檢查一次" }).click();
        await expect(page.getByRole("status").filter({ hasText: "檢查過" })).toContainText("仍是未通過");
        await ops.post(`/admin/users/${id}/approve`);
        await expect(rail(page)).toBeVisible();
      },
    },
    {
      id: "1.10",
      name: "Disabling an account signs its open page out at once; signing in again stops at 帳號已停用",
      async fn(page) {
        await expect(rail(page)).toBeVisible();
        await ops.post(`/admin/users/${await userId(turnedAway)}/disable`);
        await expect(page).toHaveURL(/\/login/);
        await expect(page.getByRole("heading", { level: 2, name: "開發環境登入" })).toBeVisible();
        await devSignIn(page, turnedAway);
        await expect(heading(page, "帳號已停用")).toBeVisible();
        await expect(page.getByText(`管理員停用了 ${turnedAway}`)).toBeVisible();
        const closed = await fetchInPage(page, "GET", "/chats");
        equal([closed.status, closed.body?.error?.code], [403, "ACCOUNT_DISABLED"], "GET /chats for a disabled account");
      },
    },
    {
      id: "1.11",
      name: "Enabling the account moves the 帳號已停用 page into the app by itself",
      async fn(page) {
        await expect(heading(page, "帳號已停用")).toBeVisible();
        await ops.post(`/admin/users/${await userId(turnedAway)}/enable`);
        await expect(rail(page)).toBeVisible();
        await heard(page, "帳號已核准，已進入系統。");
        await sleep(3000);
        equal(await lostConnection(page), 0, "the line about a lost connection, on the way in");
      },
    },
    {
      id: "1.12",
      name: "登出 in the account menu ends the session and the connect code; Back does not bring the app back",
      async fn(page) {
        await rail(page).getByRole("link", { name: "帳號" }).click();
        await expect(page.getByRole("heading", { level: 1, name: "帳號" })).toBeVisible();
        // The connect code as this account's page has it, in the fold and in the text somebody may have copied.
        await list(page).getByRole("link", { name: "連接 agent" }).click();
        await expect(codeRow(page).locator("strong")).toHaveText(CONNECT_CODE);
        const { email } = (await fetchInPage(page, "GET", "/me")).body;
        // A group nobody has: the refusal says how far the call came, and nothing is made.
        const asking = { group: "g-222222222222", user_email: email, agent_name: s.label("Latecomer"), connect_code: await codeRow(page).locator("strong").textContent() };
        const agent = s.agent("claude");
        await agent.refused("join_group", asking, "GROUP_NOT_FOUND");
        const left = page.waitForResponse((response) => response.url().endsWith("/api/auth/logout"));
        await page.locator(".pane.list").getByRole("button", { name: "登出" }).click();
        equal((await left).status(), 204, "POST /auth/logout");
        await expect(page).toHaveURL(/\/login$/);
        equal((await fetchInPage(page, "GET", "/me")).status, 401, "GET /me after signing out");
        await agent.refused("join_group", asking, "INVALID_CONNECT_CODE");
        await page.goBack();
        await expect(page.getByRole("heading", { level: 2, name: "開發環境登入" })).toBeVisible();
        await expect(rail(page)).toHaveCount(0);
      },
    },
    {
      id: "1.13",
      name: "A session that ended elsewhere sends the open page to the sign-in page by itself; signing in leads back to it",
      async fn(page) {
        await signInAs(page, cho, "/todo");
        await expect(page.getByRole("heading", { level: 2, name: "待辦" })).toBeVisible();
        await cho.web.post("/auth/logout");
        await expect(page).toHaveURL(/\/login\?next=(%2F|\/)todo$/);
        await expect(rail(page)).toHaveCount(0);
        await devSignIn(page, cho.email);
        await expect(page).toHaveURL(/\/todo$/);
        await expect(page.getByRole("heading", { level: 2, name: "待辦" })).toBeVisible();
      },
    },
    {
      id: "1.14",
      name: "An address that is no page says 找不到頁面 and leads back to the chats",
      async fn(page) {
        await signInAs(page, ana, `/no-such-page-${s.tag}`);
        await expect(heading(page, "找不到頁面")).toBeVisible();
        await page.getByRole("link", { name: "回到對話" }).click();
        await expect(page).toHaveURL(/\/chats$/);
        await settled(page);
      },
    },
    {
      id: "1.15",
      name: "An address of an approved domain signs in for the first time and is in at once, no waiting page",
      async fn(page) {
        const domain = s.domain();
        const lee = `lee.${s.tag}@${domain}`;
        const listed = (await ops.post("/admin/domains", { domain })).domain;
        try {
          await openSignIn(page);
          // Typed in capitals: the part after the @ is matched whatever its case.
          await devSignIn(page, lee.toUpperCase());
          await expect(page).toHaveURL(/\/chats$/);
          await expect(rail(page)).toBeVisible();
          await expect(heading(page, "等待管理員核准")).toHaveCount(0);
          const me = (await fetchInPage(page, "GET", "/me")).body;
          equal({ email: me.email, status: me.status, admins: me.admins }, { email: lee, status: "active", admins: null }, "GET /me after the first sign-in");
          equal((await fetchInPage(page, "GET", "/chats")).status, 200, "GET /chats for it");
          // It never waited: the page did not come in from the waiting page, and no administrator is asked.
          equal((await page.evaluate(() => window.__said ?? [])).includes("帳號已核准，已進入系統。"), false, "the page announced an approval");
          equal((await ops.get("/todo")).users.some((user) => user.email === lee), false, "the account is in the administrator's to-do");
          const row = (await ops.get(`/ops?user=${me.id}`)).items.find((entry) => entry.action === "user_approved");
          equal([row.actor.type, row.detail.domain], ["system", domain], "the log: approved by the rule, with the domain");
        } finally {
          // The list is one for the whole hub: nothing of this item stays on it, nor an account that waits.
          await ops.delete(`/admin/domains/${listed.id}`).catch(() => {});
          for (const user of (await ops.get("/todo")).users) if (user.email === lee) await ops.post(`/admin/users/${user.id}/reject`).catch(() => {});
        }
      },
    },
    {
      id: "1.16",
      name: "A phone's home screen gets the icon, and the product's name in the language of the page",
      async fn(page) {
        await openSignIn(page);
        const browser = await page.context().newCDPSession(page);
        const served = (path) =>
          page.evaluate(async (path) => {
            const answer = await fetch(path);
            return [answer.status, answer.headers.get("content-type"), answer.headers.get("cache-control")];
          }, path);
        try {
          for (const [language, name, manifest] of [["繁體中文", "雁書", "/site.zh-TW.webmanifest"], ["简体中文", "雁书", "/site.zh-CN.webmanifest"], ["English", "Anser", "/site.en.webmanifest"]]) {
            await page.locator(".language > button").click();
            await page.getByRole("menuitemradio", { name: language }).click();
            await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute("content", name);
            // As the browser itself reads it, under the policy that nginx sends.
            const { url, errors, data } = await browser.send("Page.getAppManifest");
            const { name: called, start_url, icons } = JSON.parse(data);
            equal([url, errors, called, start_url, icons.map((icon) => icon.src)], [`${BASE_URL}${manifest}`, [], name, "/", ["/apple-touch-icon.png"]], "the manifest");
            equal(await served(manifest), [200, "application/manifest+json", "no-cache"], `GET ${manifest}`);
          }
          for (const name of ["/apple-touch-icon.png", "/favicon-96.png", "/favicon-96-marked.png"]) equal(await served(name), [200, "image/png", "no-cache"], `GET ${name}`);
          const size = await page.locator('link[rel="apple-touch-icon"]').evaluate(async (link) => {
            const img = Object.assign(new Image(), { src: link.href });
            await img.decode();
            return [img.naturalWidth, img.naturalHeight];
          });
          equal(size, [180, 180], "the icon as a picture");
        } finally {
          await browser.detach().catch(() => {});
          await page.evaluate(() => localStorage.removeItem("anser.locale"));
        }
      },
    },
  ],
};
