// Major item 17 of doc/e2e_test_plan.md: the same site on a phone: one pane at a time, the tabs at the bottom, back
// arrows, touch input, and nothing wider than the screen, down to 320 px.
"use strict";

import { answersTo, asking, begins, button, cardOf, choice, placed, rows, words } from "../lib/forms.mjs";
import { admin, assert, bubble, codeRow, composer, CONNECT_CODE, dialog, equal, eventually, expect, expectLogos, fact, filmAsked, filmStandIn, heard, info, list, main, messageMenu, more, PHONE, rail, runs, scenario, sideways, signInAs, strip, toast, unfold } from "../lib/harness.mjs";
import { thenSave } from "../lib/prompt.mjs";

const s = scenario("17");
let ana;
let group;
let agent; // ana's
let knocking; // an agent whose request waits
let question;
let file;

const back = (page, name) => page.getByRole("button", { name }).locator("visible=true");
const card = (page, name) => main(page).locator(".item[data-kind]").filter({ hasText: name });

/** Each code stands on one line inside its button, and the buttons inside the window. */
async function codesFit(page, name) {
  const buttons = card(page, name).locator("button.code");
  await expect(buttons).toHaveCount(3);
  const width = page.viewportSize().width;
  for (const button of await buttons.all()) {
    const box = await button.boundingBox();
    assert(box.x >= 0 && box.x + box.width <= width + 1, `a code button reaches from ${Math.round(box.x)} to ${Math.round(box.x + box.width)} on a screen ${width} wide`);
    const lines = await button.locator(".join-code").evaluate((code) => {
      const range = document.createRange();
      range.selectNodeContents(code);
      return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
    });
    equal(lines, 1, "lines a code takes");
  }
}

export default {
  id: "17",
  name: "Phone layout: one pane at a time, bottom tabs, touch, 390 and 320 px",
  video: "17_phone.mp4",
  look: PHONE,

  async setup() {
    ana = await s.user("ana");
    group = await s.group(ana, "On the road");
    agent = await s.member(ana, group, "Pocket", "claude");
    await agent.drain();
    await ana.web.post(`/groups/${group.id}/messages`, { text: `Good morning ${s.tag}` });
    await agent.send(`Morning. Three tickets wait ${s.tag}`, "all", group.id);
    const sent = await agent.shareFile({ name: `tickets-${s.tag}.csv`, bytes: Buffer.from("id,title\n1,a\n"), to: "all", group: group.id, note: "The list" });
    file = { id: sent.file_id, name: `tickets-${s.tag}.csv` };
  },
  teardown: () => s.end(),

  tests: [
    {
      id: "17.1",
      name: "The chats are the whole screen, with the five tabs at the bottom and nothing wider than the window",
      async fn(page) {
        await signInAs(page, ana, "/chats");
        await expect(list(page)).toBeVisible();
        await expect(main(page)).toBeHidden();
        await expect(info(page)).toHaveCount(0);
        equal(await rail(page).getByRole("link").allInnerTexts().then((texts) => texts.map((text) => text.trim().split("\n")[0])), ["對話", "待辦", "使用者", "Agents", "帳號"], "the tabs");
        const [bar, screen] = [await rail(page).boundingBox(), page.viewportSize()];
        assert(bar.y > screen.height * 0.8 && Math.round(bar.width) === screen.width, `the tabs lie across the bottom (${Math.round(bar.y)} of ${screen.height}, ${Math.round(bar.width)} wide)`);
        await expectLogos(list(page), "雁書");
        equal(await sideways(page), [], "what reaches outside the window");
      },
    },
    {
      id: "17.2",
      name: "A tap on a group opens the conversation alone; the arrow leads back to the list, to the entry it came from",
      async fn(page) {
        await signInAs(page, ana, "/chats");
        const entry = list(page).locator(`a[href="/g/${group.id}"]`);
        await entry.tap();
        await expect(page).toHaveURL(new RegExp(`/g/${group.id}$`));
        await expect(main(page)).toBeVisible();
        await expect(list(page)).toBeHidden();
        await expect(rail(page)).toBeHidden(); // the tabs make room for the message box
        await expect(bubble(page, `Morning. Three tickets wait ${s.tag}`)).toBeVisible();
        await expect(main(page).getByRole("heading", { level: 2, name: group.name })).toBeFocused();
        equal(await sideways(page), [], "what reaches outside the window");
        await back(page, "返回上一頁").tap();
        await expect(page).toHaveURL(/\/chats$/);
        await expect(list(page)).toBeVisible();
        await expect(entry).toBeFocused();
        // Opened directly there is no page to go back to: the arrow names where it leads.
        await signInAs(page, ana, `/g/${group.id}`);
        await back(page, "返回對話列表").tap();
        await expect(page).toHaveURL(/\/chats$/);
      },
    },
    {
      id: "17.3",
      name: "The group's data is a screen of its own, reached from the conversation and left with its arrow",
      async fn(page) {
        await signInAs(page, ana, `/g/${group.id}`);
        await main(page).getByRole("link", { name: "查看群組資料" }).tap();
        await expect(page).toHaveURL(new RegExp(`/g/${group.id}/info$`));
        await expect(info(page)).toBeVisible();
        await expect(main(page)).toBeHidden();
        await expect(info(page).locator(".id")).toHaveText(group.id);
        await expect(info(page).getByRole("heading", { level: 3, name: / 個 agent$/ })).toHaveText("1 個 agent");
        equal(await sideways(page), [], "what reaches outside the window");
        await expect(info(page).getByRole("heading", { level: 3, name: / 個人$/ })).toHaveText("1 個人");
        // From a member to the box that writes to it alone.
        const row = info(page).locator(".members li").filter({ hasText: agent.name });
        await expect(row.getByRole("link", { name: `私訊 ${agent.name}`, exact: true })).toHaveText("私訊");
        await more(row, agent.name).tap();
        await row.getByRole("menuitem", { name: `在群組裡傳訊息給 ${agent.name}` }).tap();
        await expect(page).toHaveURL(new RegExp(`/g/${group.id}$`));
        await expect(composer(page).getByLabel("傳給")).toHaveValue(agent.id);
        await expect(composer(page).getByRole("textbox")).toBeFocused();
        await composer(page).getByLabel("傳給").selectOption("all");
      },
    },
    {
      id: "17.4",
      name: "On a touch screen Enter starts a new line and the button sends",
      async fn(page) {
        await signInAs(page, ana, `/g/${group.id}`);
        equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true, "the screen counts as touch");
        const [box, send] = [composer(page).getByRole("textbox"), composer(page).getByRole("button", { name: "廣播" })];
        await expect(send).toBeDisabled();
        await box.tap();
        await box.pressSequentially(`Line one ${s.tag}`);
        await box.press("Enter");
        await box.pressSequentially("line two");
        await expect(box).toHaveValue(`Line one ${s.tag}\nline two`);
        equal((await ana.web.get(`/groups/${group.id}/messages`)).items.some((message) => message.text.startsWith(`Line one ${s.tag}`)), false, "Enter sent the message");
        await send.tap();
        await expect(send).toBeDisabled();
        await expect(bubble(page, `Line one ${s.tag}`).locator(".text")).toHaveText(`Line one ${s.tag}\nline two`);
        const got = await agent.receive((message) => message.text.startsWith(`Line one ${s.tag}`));
        equal(got.text, `Line one ${s.tag}\nline two`, "the text as the agent got it");
        equal(await sideways(page), [], "what reaches outside the window");
      },
    },
    {
      id: "17.5",
      name: "The to-do keeps the tabs; its join card shows three codes that fit, and a tap on the agent's code approves",
      async fn(page) {
        await signInAs(page, ana, "/chats");
        knocking = s.agent("codex");
        await knocking.join(group.id, ana.email, s.label("Hitchhiker"));
        await expect(rail(page).locator(".badge.count")).toContainText("1");
        await rail(page).getByRole("link", { name: /待辦/ }).tap();
        await expect(page).toHaveURL(/\/todo$/);
        await expect(rail(page)).toBeVisible();
        await expect(main(page)).toBeVisible();
        const one = card(page, knocking.name);
        await expect(one).toBeVisible();
        await codesFit(page, knocking.name);
        equal(await sideways(page), [], "what reaches outside the window");
        await one.getByRole("button", { name: knocking.code, exact: true }).tap();
        await expect(main(page).locator('section[aria-labelledby="t-joins"] .said')).toHaveText(thenSave("zh-TW", `${knocking.name} 已加入「${group.name}」。`));
        equal(await sideways(page), [], "what reaches outside the window with the line on the terminal");
        equal((await ana.web.get(`/groups/${group.id}`)).members.some((member) => member.id === knocking.id), true, "the agent is a member");
      },
    },
    {
      id: "17.6",
      name: "A question is answered with a tap on a choice; its link opens the conversation and the arrow returns to the to-do",
      async fn(page) {
        await signInAs(page, ana, "/todo");
        const text = `Reply from the train? ${s.tag}`;
        question = await agent.tool("ask_user", { text, group: group.id, options: ["Yes", "Later"] });
        const item = main(page).locator('section[aria-labelledby="t-questions"] .item').filter({ hasText: text });
        await expect(item).toBeVisible();
        equal(await sideways(page), [], "what reaches outside the window");
        await item.getByRole("link", { name: `在對話中查看 ${agent.name} 的問題` }).tap();
        await expect(page).toHaveURL(new RegExp(`/g/${group.id}$`));
        await expect(main(page).locator("article").filter({ has: page.locator(".question"), hasText: text })).toBeVisible();
        await back(page, "返回上一頁").tap();
        await expect(page).toHaveURL(/\/todo$/);
        await item.getByRole("button", { name: "Later" }).tap();
        await expect(main(page).locator('section[aria-labelledby="t-questions"] .said')).toHaveText(`已回覆 ${agent.name}。`);
        const answer = await agent.receive((message) => message.kind === "answer" && message.question_id === question.question_id, { what: "the answer" });
        equal(answer.text, "Later", "the answer as the agent got it");
      },
    },
    {
      id: "17.7",
      name: "Agents, one agent's messages and its data are three screens in a row; the account menu and its pages are two",
      async fn(page) {
        await signInAs(page, ana, "/chats");
        await rail(page).getByRole("link", { name: "Agents" }).tap();
        await expect(list(page).getByRole("heading", { level: 1, name: "Agents" })).toBeVisible();
        await expect(main(page)).toBeHidden();
        await list(page).locator(`a[href="/agents/${agent.id}"]`).tap();
        await expect(main(page).getByRole("heading", { level: 2, name: agent.name })).toBeVisible();
        await expect(bubble(page, `Morning. Three tickets wait ${s.tag}`)).toBeVisible();
        await main(page).getByRole("link", { name: "查看 agent 資料" }).tap();
        await expect(info(page).getByText(agent.id, { exact: true })).toBeVisible();
        await expect(main(page)).toBeHidden();
        equal(await sideways(page), [], "what reaches outside the window");
        await back(page, "返回上一頁").tap();
        await expect(main(page).getByRole("heading", { level: 2, name: agent.name })).toBeVisible();
        await back(page, "返回上一頁").tap();
        await expect(list(page).getByRole("heading", { level: 1, name: "Agents" })).toBeVisible();
        await rail(page).getByRole("link", { name: "帳號" }).tap();
        await expect(list(page).getByRole("heading", { level: 1, name: "帳號" })).toBeVisible();
        await list(page).getByRole("link", { name: "連接 agent" }).tap();
        await expect(main(page).getByRole("heading", { level: 2, name: "連接 agent" })).toBeVisible();
        await expect(list(page)).toBeHidden();
        equal(await sideways(page), [], "what reaches outside the window");
        await back(page, "返回上一頁").tap();
        await expect(list(page).getByRole("link", { name: "個人資料" })).toBeVisible();
        await list(page).getByRole("link", { name: "操作紀錄" }).tap();
        await expect(main(page).getByRole("heading", { level: 1, name: "操作紀錄" })).toBeVisible();
        await expect(rail(page)).toBeHidden();
        equal(await sideways(page), [], "what reaches outside the window");
      },
    },
    {
      id: "17.8",
      name: "Dialogs and a shared file fit the screen: a group is made, a file's card offers its download",
      async fn(page) {
        await signInAs(page, ana, "/chats");
        await list(page).getByRole("button", { name: "建立群組" }).tap();
        const box = dialog(page).locator(".dialog-body");
        await expect(box.getByLabel("群組名稱")).toBeVisible();
        const [rect, screen] = [await box.boundingBox(), page.viewportSize()];
        assert(rect.x >= 0 && rect.x + rect.width <= screen.width && rect.y >= 0 && rect.y + rect.height <= screen.height, `the dialog lies inside the screen: ${JSON.stringify(rect)}`);
        const name = s.label("From the phone");
        await box.getByLabel("群組名稱").fill(name);
        await box.getByRole("button", { name: "建立", exact: true }).tap();
        await expect(main(page).getByRole("heading", { level: 2, name })).toBeVisible();
        await expect(main(page).locator(".card.start")).toBeVisible();
        equal(await sideways(page), [], "what reaches outside the window");
        await signInAs(page, ana, `/g/${group.id}`);
        const shared = main(page).getByRole("group", { name: `檔案 ${file.name}` });
        await shared.scrollIntoViewIfNeeded();
        await expect(shared.getByRole("link", { name: `下載 ${file.name}` })).toHaveAttribute("href", `/api/files/${file.id}`);
        await expect(shared.getByRole("button", { name: `刪除 ${file.name}` })).toBeVisible();
        equal(await sideways(page), [], "what reaches outside the window");
        await shared.getByRole("button", { name: `刪除 ${file.name}` }).tap();
        await dialog(page).getByRole("button", { name: "刪除", exact: true }).tap();
        await expect(toast(page, `已刪除 ${file.name}`)).toBeVisible();
        await expect(shared).toHaveAttribute("data-state", "deleted");
      },
    },
    {
      id: "17.9",
      name: "At 320 px nothing is cut or scrolls sideways: chats, conversation, group data, to-do with a join card, connect page",
      async fn(page) {
        await page.setViewportSize({ width: 320, height: 640 });
        try {
          const late = s.agent("antigravity");
          await late.join(group.id, ana.email, s.label("Narrow one"));
          for (const route of ["/chats", `/g/${group.id}`, `/g/${group.id}/info`, "/todo", "/me/connect", "/agents", "/log", "/me/profile"]) {
            await signInAs(page, ana, route);
            if (route === "/me/connect") {
              // Measured with everything unfolded, and with the connect code in the text and in its row, not with the stand-in.
              for (const label of ["看整段話", "自己動手設定"]) await unfold(page, label);
              await expect(codeRow(page).locator("strong")).toHaveText(CONNECT_CODE);
              for (const name of ["複製連接碼", "更換連接碼"]) await expect(main(page).getByRole("button", { name, exact: true })).toBeVisible();
            }
            equal(await sideways(page), [], `what reaches outside the window on ${route.replace(group.id, "<group>")}`);
          }
          await signInAs(page, ana, "/todo");
          await codesFit(page, late.name);
          await card(page, late.name).getByRole("button", { name: `拒絕 ${late.name}` }).tap();
          await expect(card(page, late.name)).toHaveCount(0);
        } finally {
          await page.setViewportSize(PHONE.viewport);
        }
      },
    },
    {
      id: "17.10",
      name: "免核准的網域 on a phone: field, long entry and dialogs fit at 390 and 320 px",
      async fn(page) {
        // The card is for administrators: ana is one for this sub-item only.
        const first = await admin();
        const domain = s.domain("a-rather-long-subdomain.of-the-phone-item");
        await first.patch(`/admin/users/${ana.id}`, { is_admin: true });
        try {
          await signInAs(page, ana, "/me/users");
          const users = main(page).locator('section[aria-labelledby="u-domains"]');
          const box = users.getByLabel("網域（例如 example.com）");
          const add = users.locator("form").getByRole("button", { name: "新增網域" });
          const inside = async (locator, what) => {
            const [rect, width] = [await locator.boundingBox(), page.viewportSize().width];
            assert(rect.x >= 0 && rect.x + rect.width <= width + 1, `${what} reaches from ${Math.round(rect.x)} to ${Math.round(rect.x + rect.width)} on a screen ${width} wide`);
            return rect;
          };
          await users.scrollIntoViewIfNeeded();
          await expect(users.getByRole("heading", { level: 3, name: "免核准的網域" })).toBeVisible();
          await box.fill(domain);
          const typed = await inside(box, "the field");
          assert(typed.width >= 200, `the field keeps room for a domain as it is typed: ${Math.round(typed.width)} px`);
          await inside(add, "the button");
          equal(await sideways(page), [], "what reaches outside the window with a long domain typed");
          await add.tap();
          await expect(users.locator("form").getByRole("status")).toHaveText(`${domain} 已加入免核准的網域。`);
          const entry = users.getByRole("listitem").filter({ hasText: domain });
          const remove = entry.getByRole("button", { name: `移除 ${domain}` });
          await entry.scrollIntoViewIfNeeded();
          await inside(entry.locator("strong"), "the domain of the entry");
          await inside(remove, "its 移除 button");
          equal(await sideways(page), [], "what reaches outside the window with the entry listed");
          // The same at 320 px, with the dialog.
          await page.setViewportSize({ width: 320, height: 640 });
          await entry.scrollIntoViewIfNeeded();
          await inside(entry.locator("strong"), "the domain of the entry at 320 px");
          await inside(remove, "its 移除 button at 320 px");
          const narrow = await inside(box, "the field at 320 px");
          const beside = await inside(add, "the button at 320 px");
          assert(beside.x >= narrow.x + narrow.width && Math.abs(beside.y - narrow.y) <= 2 && narrow.width >= 150, `at 320 px the icon stands beside the field, which keeps ${Math.round(narrow.width)} px`);
          equal(await sideways(page), [], "what reaches outside the window at 320 px");
          await remove.tap();
          const asks = dialog(page).locator(".dialog-body");
          await expect(asks.getByRole("heading", { name: `移除 ${domain}？` })).toBeVisible();
          const [rect, screen] = [await asks.boundingBox(), page.viewportSize()];
          assert(rect.x >= 0 && rect.x + rect.width <= screen.width && rect.y >= 0 && rect.y + rect.height <= screen.height, `the dialog lies inside the screen: ${JSON.stringify(rect)}`);
          await dialog(page).getByRole("button", { name: "移除", exact: true }).tap();
          await heard(page, `已移除 ${domain}`);
          await expect(entry).toHaveCount(0);
          equal(await sideways(page), [], "what reaches outside the window afterwards");
        } finally {
          await page.setViewportSize(PHONE.viewport);
          for (const one of (await first.get("/admin/domains")).items) if (one.domain === domain) await first.delete(`/admin/domains/${one.id}`).catch(() => {});
          await first.patch(`/admin/users/${ana.id}`, { is_admin: false });
        }
      },
    },
    {
      id: "17.11",
      name: "A form of four by touch at 390 x 664, from the first question to the send, with a keyboard's height gone and at 320 x 568",
      timeout: 120_000,
      async fn(page) {
        const text = `部署前確認 ${s.tag}`;
        const long = "每一位在 2026 年 12 月之後還登入過舊版後台的使用者和他們的主管";
        const [ONE, TWO, THREE, FOUR] = [1, 2, 3, 4].map((no) => `第 ${no} 題，共 4 題`);
        // What a phone's own bars leave of 390 x 844.
        const seen = { width: 390, height: 664 };
        await page.setViewportSize(seen);
        try {
          await signInAs(page, ana, "/todo");
          const form = await agent.tool("ask_user", {
            text,
            group: group.id,
            questions: [
              { question: "先部署到哪一個環境？\n兩個環境用同一份設定，只差資料庫。", options: [{ label: "staging", description: "沒有客戶在用，可以隨時重來。" }, { label: "production", description: "會停機大約兩分鐘，客戶看得到。" }] },
              { question: "部署前要先通知誰？", template: "pick_several", options: ["QA", "前端組", "客服", long].map((label) => ({ label })) },
              { question: "可以順便刪掉舊的 orders_v1 表嗎？\n它從 11 月起沒有任何查詢。", template: "agree_disagree" },
              { question: "有什麼時段不能動？", template: "short_answer", optional: true },
            ],
          });
          const item = main(page).locator('section[aria-labelledby="t-questions"] .item').filter({ hasText: text });
          const card = cardOf(page, text);
          const toChat = async () => {
            await item.getByRole("link", { name: `在對話中查看 ${agent.name} 的問題` }).tap();
            await expect(page).toHaveURL(new RegExp(`/g/${group.id}$`));
            await expect(card).toBeVisible();
          };
          /** How far the way on ends below the window of the conversation, measured before a tap scrolls to it: with its
              edge at the most. The message box leaves 471 px, and a line less where a long name in the group puts 傳給
              above its choice: that line is no fault of the form. */
          const beyond = async (name, most = 10) => {
            const { below, room } = await placed(button(card, name));
            assert(room >= 435, `the message box leaves ${room} px for the conversation`);
            const fine = most + Math.max(0, 471 - room);
            assert(below <= fine, `${name} ends ${Math.round(below)} px below the window of ${room} px, at most ${fine} are fine`);
          };

          await expect(item.locator("legend")).toContainText(ONE);
          equal(await sideways(page), [], "what reaches outside the window in the to-do");
          await toChat();
          const at = await placed(asking(page, text));
          assert(at.height > at.room && Math.abs(at.top) <= 24, `the conversation opens at the first line of the form: ${JSON.stringify(at)}`);
          await button(card, "下一題").tap();
          await begins(card, TWO, "部署前要先通知誰？", { edge: false });
          await beyond("下一題", 60); // four choices, one of three lines: a hand's breadth more
          await button(card, "上一題").tap();
          await begins(card, ONE, "先部署到哪一個環境？", { edge: false });
          await beyond("下一題");
          await choice(card, "staging").tap();
          await button(card, "下一題").tap();
          await begins(card, TWO, "部署前要先通知誰？", { edge: false });
          await choice(card, "QA").tap();
          await choice(card, long).tap();

          // The keyboard comes up and takes 300 px: the field stays in view while somebody writes in it, a second line too,
          // which makes the form taller.
          await words(card).tap();
          await page.setViewportSize({ ...seen, height: seen.height - 300 });
          await page.keyboard.type("下班前就要說");
          await page.keyboard.press("Enter");
          await page.keyboard.type("客服也要");
          await expect(words(card)).toHaveValue("下班前就要說\n客服也要");
          await page.waitForTimeout(500);
          const field = await placed(words(card));
          // Both lines; the browser brings up the line that is written, not the edge under it.
          assert(field.top >= -1 && field.below <= 10, `the field in use lies ${Math.round(field.top)} px from the upper edge, ${Math.round(field.below)} px beyond the lower one`);
          await page.setViewportSize(seen);

          // Back to the to-do by the arrow in the header: the same step, the same entries.
          await back(page, "返回上一頁").tap();
          await expect(page).toHaveURL(/\/todo$/);
          await expect(item.locator("legend")).toContainText(TWO);
          await expect(choice(item, "QA")).toBeChecked();
          await expect(choice(item, "前端組")).not.toBeChecked();
          await expect(words(item)).toHaveValue("下班前就要說\n客服也要");
          await toChat();

          /** On the smallest phone: nothing cut, and everything to touch at least 44 px high. */
          const smallest = async (what) => {
            await page.setViewportSize({ width: 320, height: 568 });
            equal(await sideways(page), [], `what reaches outside the window at 320 px, ${what}`);
            const cut = await card.evaluate((root) => [...root.querySelectorAll("*")].filter((one) => one.clientWidth && one.scrollWidth > one.clientWidth + 1).map((one) => one.textContent.trim().slice(0, 30)));
            equal(cut, [], `what is wider than its place at 320 px, ${what}`);
            for (const part of [card.locator("label").filter({ has: page.locator("input") }), card.getByRole("button")]) {
              for (const one of await part.all()) {
                const box = await one.boundingBox();
                assert(box.height >= 43.5 && box.x >= 0 && box.x + box.width <= 321, `"${(await one.innerText()).slice(0, 20)}" is ${Math.round(box.width)} x ${Math.round(box.height)} px at ${Math.round(box.x)}, ${what}`);
              }
            }
            await page.setViewportSize(seen);
          };
          await smallest("four choices");
          await button(card, "下一題").tap();
          await begins(card, THREE, "可以順便刪掉舊的 orders_v1 表嗎？", { edge: false });
          await beyond("下一題");
          await choice(card, "不同意").tap();
          await words(card).fill("先留到一月底");
          await button(card, "下一題").tap();
          await begins(card, FOUR, "有什麼時段不能動？", { edge: false });
          await beyond("檢查答案");
          await button(card, "檢查答案").tap();
          await expect(card.getByText("送出前，檢查你的答案")).toBeVisible();
          equal(
            (await rows(card)).map((lines) => lines.slice(1)),
            [["staging"], [`QA、${long}`, "下班前就要說", "客服也要"], ["不同意", "先留到一月底"], ["沒有回答"]],
            "the review",
          );
          await smallest("the review");
          await button(card, "送出答案").tap();
          await expect(card.locator(".tag").first()).toHaveText("已在平台回答");
          equal(await sideways(page), [], "what reaches outside the window with the answers in the conversation");
          equal(
            (await answersTo(agent, form.question_id)).answers.map(({ picked, own_words, skipped }) => [picked ?? null, own_words ?? null, skipped ?? false]),
            [[["staging"], null, false], [["QA", long], "下班前就要說\n客服也要", false], [["disagree"], "先留到一月底", false], [null, null, true]],
            "the answers as the agent got them",
          );
          await back(page, "返回上一頁").tap();
          await expect(page).toHaveURL(/\/todo$/);
          await expect(item).toHaveCount(0);
        } finally {
          await page.setViewportSize(PHONE.viewport);
        }
      },
    },
    {
      id: "17.15",
      name: "The help page is reached from the account menu and left with its arrow; the player has 200 px each way, also at 320 px",
      async fn(page) {
        await filmStandIn(page);
        await signInAs(page, ana, "/me");
        equal(await rail(page).getByRole("link").allInnerTexts().then((texts) => texts.map((text) => text.trim().split("\n")[0])), ["對話", "待辦", "使用者", "Agents", "帳號"], "the tabs: no sixth one");
        await expect(list(page).getByRole("listitem")).toHaveText(["個人資料", "連接 agent", "操作紀錄", "使用說明", "關於"]);
        const entry = list(page).getByRole("link", { name: "使用說明" });
        await entry.tap();
        await expect(page).toHaveURL(/\/help$/);
        await expect(main(page).getByRole("heading", { level: 1, name: "使用說明" })).toBeFocused();
        await expect(list(page)).toBeHidden();
        await expect(rail(page)).toBeHidden();
        equal(await sideways(page), [], "what reaches outside the window");
        // A jump inside the page is no page of its own: the arrow still leads out.
        await main(page).getByRole("navigation", { name: "這一頁有什麼" }).getByRole("link", { name: "不順利的時候" }).tap();
        await expect(page).toHaveURL(/\/help#trouble$/);
        await expect(main(page).getByRole("heading", { level: 2, name: "不順利的時候" })).toBeFocused();
        await back(page, "返回上一頁").tap();
        await expect(page).toHaveURL(/\/me$/);
        await expect(entry).toBeFocused();

        const film = main(page).locator('section[aria-labelledby="film"]');
        try {
          for (const [at, size] of [PHONE.viewport, { width: 320, height: 640 }].entries()) {
            await page.setViewportSize(size);
            await signInAs(page, ana, "/help");
            await expect(back(page, "返回帳號選單")).toBeVisible(); // opened directly: the arrow names where it leads
            equal([await sideways(page), page.film.length], [[], at], `what reaches outside the window at ${size.width} px, and requests to YouTube before the press`);
            await film.getByRole("button", { name: "播放影片" }).tap();
            await eventually(async () => equal(page.film.slice(at), [filmAsked({ id: "e2e-film-zh", page: "zh-TW", film: "zh-TW" })], "what the press asked of YouTube"));
            const box = await page.locator("iframe").boundingBox();
            assert(box.width >= 200 && box.height >= 200 && box.x >= 0 && box.x + box.width <= size.width, `the player at ${size.width} px: ${JSON.stringify(box)}`);
            equal(await sideways(page), [], `what reaches outside the window at ${size.width} px, with the player`);
          }
        } finally {
          await page.setViewportSize(PHONE.viewport);
        }
      },
    },
    {
      id: "17.16",
      name: "An agent's data on a phone: closed, the way to remove it is in the window; a long name of its computer and what it opens stay inside, also at 320 px",
      async fn(page) {
        await agent.tellHost(`${"long-name-of-a-computer-".repeat(2)}7.engineering.example.com`);
        try {
          for (const size of [PHONE.viewport, { width: 320, height: 640 }]) {
            await page.setViewportSize(size);
            await signInAs(page, ana, `/agents/${agent.id}/info`);
            await expect(runs(page)).not.toHaveAttribute("open");
            if (size === PHONE.viewport) {
              const box = await info(page).getByRole("button", { name: "移除這個 agent" }).boundingBox();
              assert(box && box.y + box.height <= size.height, `the button that removes it is in the window: ${JSON.stringify(box)}`);
            }
            await expect(fact(page, "主機名稱").locator("bdi")).toContainText("engineering.example.com");
            await runs(page).locator("summary").tap();
            await expect(fact(page, "Session ID").locator("bdi")).toBeVisible();
            equal(await sideways(page), [], `what reaches outside the window at ${size.width} px`);
            const right = await info(page).locator("bdi").evaluateAll((all) => Math.max(...all.flatMap((one) => [...one.getClientRects()].map((rect) => rect.right))));
            assert(right <= size.width, `the values end at ${Math.round(right)} of ${size.width} px`);
            const icons = await runs(page).getByRole("button").evaluateAll((all) => all.map((one) => {
              const [icon, value] = [one.getBoundingClientRect(), one.previousElementSibling.getBoundingClientRect()];
              return { gap: Math.round(icon.left - value.right), width: Math.round(icon.width), right: icon.right };
            }));
            equal([icons.length, new Set(icons.map((one) => one.width)).size], [2, 1], "two copy icons, equally wide");
            assert(icons.every((one) => one.gap >= 0 && one.gap <= 16 && one.right <= size.width), `each right behind its value, in the window: ${JSON.stringify(icons)}`);
          }
        } finally {
          await page.setViewportSize(PHONE.viewport);
        }
      },
    },
    {
      id: "17.17",
      name: "The announcement on a phone: one line, all of it inside its own place, in a paused group too, written with a keyboard up, and Back",
      timeout: 90_000,
      async fn(page) {
        const rules = ["這裡把訂單 API 從 v1 遷到 v2，1 月 8 日上線，之後舊的位址只回 410。", ...Array.from({ length: 14 }, (_, n) => `- 第 ${n + 1} 條`), `對照表：docs/${s.tag}.md`].join("\n");
        await ana.web.put(`/groups/${group.id}/announcement`, { text: rules, replaces: null });
        const inWindow = async (locator, what) => {
          const [box, { height }] = [await locator.boundingBox(), page.viewportSize()];
          assert(box && box.y >= -1 && box.y + box.height <= height + 1, `${what} lies in the window of ${height} px: ${JSON.stringify(box)}`);
        };
        try {
          for (const size of [PHONE.viewport, { width: 320, height: 640 }]) {
            await page.setViewportSize(size);
            await signInAs(page, ana, `/g/${group.id}`);
            const text = strip(page).locator(".text");
            await expect(text).toBeVisible();
            const folded = await strip(page).boundingBox();
            assert(folded.height <= 100, `folded it takes ${Math.round(folded.height)} px at ${size.width} px`);
            await strip(page).getByRole("button", { name: "展開公告" }).tap();
            await expect(text).toContainText(`docs/${s.tag}.md`);
            equal(await text.evaluate((it) => [it.scrollHeight > it.clientHeight, it.scrollTop]), [true, 0], "it scrolls in its own place, from the beginning");
            await inWindow(composer(page).getByRole("textbox"), "the message box");
            equal(await sideways(page), [], `what reaches outside the window at ${size.width} px`);
            // The tallest thing above a chat: the note of a pause.
            await ana.web.patch(`/groups/${group.id}`, { paused: true });
            await expect(main(page).getByRole("button", { name: "確認繼續" })).toBeVisible();
            await inWindow(composer(page).getByRole("button", { name: "廣播" }), "the button beside the message box, in a paused group,");
            await ana.web.patch(`/groups/${group.id}`, { paused: false });
            await expect(main(page).getByRole("button", { name: "確認繼續" })).toHaveCount(0);
            await strip(page).getByRole("button", { name: "收起公告" }).tap();
          }

          await page.setViewportSize(PHONE.viewport);
          await main(page).getByRole("link", { name: "查看群組資料" }).tap();
          await expect(info(page).getByRole("heading", { name: "群組資料" })).toBeVisible();
          await expect(info(page)).not.toContainText("公告");
          await back(page, "返回上一頁").tap();
          await strip(page).getByRole("button", { name: "編輯公告" }).tap();
          await expect(dialog(page)).toBeVisible();
          // The phone's own Back takes the dialog along: nothing dead lies over the page before.
          await page.goBack();
          await expect(dialog(page)).toHaveCount(0);
          await signInAs(page, ana, `/g/${group.id}`);
          await strip(page).getByRole("button", { name: "編輯公告" }).tap();
          const words = dialog(page).getByLabel("公告內容");
          await expect(words).toHaveValue(rules);
          await words.fill(`${rules}\n- 星期五不部署。`);
          // The keyboard takes 300 px.
          await page.setViewportSize({ ...PHONE.viewport, height: PHONE.viewport.height - 300 });
          const publish = dialog(page).getByRole("button", { name: "發布", exact: true });
          await publish.scrollIntoViewIfNeeded();
          await inWindow(publish, "發布 with the keyboard up");
          await publish.tap();
          await expect(toast(page, "公告已發布")).toBeVisible();
          await page.setViewportSize(PHONE.viewport);
          await expect(strip(page)).toContainText("公告 你，");
          equal((await ana.web.get(`/groups/${group.id}`)).announcement.text, `${rules}\n- 星期五不部署。`, "the announcement");
        } finally {
          await ana.web.patch(`/groups/${group.id}`, { paused: false });
          await page.setViewportSize(PHONE.viewport);
        }
      },
    },
    {
      id: "17.18",
      name: "A table and a block of code wider than a phone scroll in themselves, never the page, at 390 and 320 px",
      async fn(page) {
        const wide = `寬的 ${s.tag}\n\n\`\`\`\ncurl -sS -X POST https://api.example.com/v2/refunds -H "Content-Type: application/json"\n\`\`\`\n\n| 端點 | 舊欄位 | 新欄位 | 說明 |\n|---|---|---|---|\n| \`POST /v2/refunds\` | \`amount_usd\` | \`amount\` | 負數是退款，不得超過原訂單金額 |`;
        await agent.send(wide, "all", group.id);
        try {
          for (const size of [PHONE.viewport, { width: 320, height: 640 }]) {
            await page.setViewportSize(size);
            await signInAs(page, ana, `/g/${group.id}`);
            const one = bubble(page, `寬的 ${s.tag}`);
            for (const name of ["程式碼", "表格"]) {
              const box = one.getByRole("group", { name });
              await box.scrollIntoViewIfNeeded();
              const at = await box.boundingBox();
              assert(at.x >= 0 && at.x + at.width <= size.width, `${name} stands in the window of ${size.width} px: ${JSON.stringify(at)}`);
              equal(await box.evaluate((el) => (el.scrollTo(el.scrollWidth, 0), el.scrollLeft > 0)), true, `${name} scrolls in itself`);
            }
            await expect(one.getByRole("button", { name: "複製程式碼" })).toBeVisible();
            equal(await main(page).locator(".scroller").evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true, "the conversation does not scroll sideways");
          }
        } finally {
          await page.setViewportSize(PHONE.viewport);
        }
      },
    },
    {
      id: "17.19",
      name: "A long press opens the menu of a message and nothing else; 選取文字 gives its text to the system; a finger that moves scrolls",
      async fn(page) {
        for (let n = 1; n <= 12; n++) await ana.web.post(`/groups/${group.id}/messages`, { text: `Ticket ${n} is done ${s.tag}` });
        await signInAs(page, ana, `/g/${group.id}`);
        const one = bubble(page, `Ticket 12 is done ${s.tag}`);
        await expect(one).toBeInViewport();
        const at = await one.locator(".text").boundingBox();
        const [x, y] = [Math.round(at.x + 14), Math.round(at.y + at.height / 2)];
        const finger = await page.context().newCDPSession(page);
        const marked = () => page.evaluate(() => getSelection().toString());
        await finger.send("Input.synthesizeTapGesture", { x, y, duration: 900, gestureSourceType: "touch" });
        const menu = page.locator(".message-menu");
        // Still there after the finger was lifted, wholly in the window, each choice large enough for it.
        await expect(menu.getByRole("menuitem")).toHaveText(["回覆", "複製", "選取文字"]);
        await expect(menu).toBeInViewport({ ratio: 1 });
        for (const choice of await menu.getByRole("menuitem").all()) assert((await choice.boundingBox()).height >= 44, "44 px for each choice");
        equal(await marked(), "", "nothing is marked meanwhile");
        await expect(page).toHaveURL(new RegExp(`/g/${group.id}$`));
        await expect(dialog(page)).toHaveCount(0);
        await menu.getByRole("menuitem", { name: "選取文字" }).click();
        await expect.poll(marked).toBe(`Ticket 12 is done ${s.tag}`);
        const top = () => main(page).locator(".scroller").evaluate((el) => el.scrollTop);
        const before = await top();
        await finger.send("Input.synthesizeScrollGesture", { x, y: y - 100, yDistance: 200, gestureSourceType: "touch" });
        await expect.poll(top).toBeLessThan(before - 100);
        await expect(menu).toBeHidden();
        equal(await composer(page).getByRole("button").first().evaluate((el) => getComputedStyle(el).userSelect), "none", "a button's words");
      },
    },
    {
      id: "17.20",
      name: "A reply on a phone: at 390 and 320 px the line above the text field and the quote stay inside the window",
      async fn(page) {
        const long = `Ticket 20 needs a decision before the freeze on Friday, and nobody has taken it yet ${s.tag}`;
        await ana.web.post(`/groups/${group.id}/messages`, { text: long });
        await signInAs(page, ana, `/g/${group.id}`);
        for (const [width, height] of [[390, 844], [320, 640]]) {
          await page.setViewportSize({ width, height });
          const menu = await messageMenu(page, bubble(page, long).first(), { touch: true });
          await menu.getByRole("menuitem", { name: "回覆", exact: true }).click();
          const line = composer(page).locator(".reply");
          await expect(line).toBeInViewport({ ratio: 1 });
          const cross = await line.getByRole("button", { name: "取消回覆" }).boundingBox();
          assert(cross.width >= 44 && cross.height >= 44 && cross.x + cross.width <= width, `the cross at ${width} px`);
          const text = `Mine, at ${width} ${s.tag}`;
          await composer(page).getByLabel("訊息內容").fill(text);
          await composer(page).locator("button.send").click();
          await expect(line).toHaveCount(0);
          const quote = bubble(page, text).getByRole("button", { name: /^回覆的訊息：/ });
          await expect(quote).toBeInViewport({ ratio: 1 });
          const box = await quote.boundingBox();
          assert(box.x >= 0 && box.x + box.width <= width && box.height >= 44, `the quote at ${width} px`);
          equal(await page.evaluate(() => document.scrollingElement.scrollWidth <= innerWidth), true, `no sideways scroll at ${width} px`);
        }
      },
    },
    {
      id: "17.21",
      name: "An agent that wants to bring in others, at 390 and 320 px: names of 40 characters, a long reason and the buttons inside the window",
      async fn(page) {
        const names = [`The one that writes the tests ${s.tag}`, `文件和使用說明都交給它來寫${s.tag}`, "docs", "ui"].map((name) => name.slice(0, 40));
        const open = `The month-end that is open already ${s.tag}`.slice(0, 40);
        await agent.invite(group.id, names, `${"Five parts of the release can be done side by side. ".repeat(5)}See https://example.com/${"plan-".repeat(8)}`.slice(0, 300), [open]);
        await signInAs(page, ana, "/todo");
        const one = card(page, agent.name);
        const fits = async (what) => {
          equal(await sideways(page), [], `what reaches outside the window: ${what}`);
          for (const button of await one.locator("button").all()) {
            const box = await button.boundingBox();
            assert(box.height >= 44 && box.x >= 0 && box.x + box.width <= page.viewportSize().width, `a button: ${what}`);
          }
        };
        for (const [width, height] of [[320, 640], [390, 844]]) {
          await page.setViewportSize({ width, height });
          await expect(one).toBeVisible();
          await fits(`waiting, ${width} px`);
        }
        await one.getByRole("button", { name: `同意 ${agent.name} 帶進 agent` }).tap();
        await expect(main(page).locator('section[aria-labelledby="t-invites"] .item')).toBeFocused();
        await expect(one.getByRole("button", { name: `複製給「${open}」的那一行` })).toBeEnabled();
        for (const [width, height] of [[320, 640], [390, 844]]) {
          await page.setViewportSize({ width, height });
          await fits(`agreed to, ${width} px`);
        }
        await one.getByRole("button", { name: `收回：還沒加入的不能再加入（${agent.name}）` }).tap();
        await expect(one).toHaveCount(0);
      },
    },
    {
      id: "17.22",
      name: "使用者 is the third tab: a tap on a person opens the chat; list, chat and what an update brought stay inside the window, also at 320 px",
      async fn(page) {
        const ben = await s.user("ben");
        await ben.web.put("/me/news", { version: "1.0.0" });
        for (const size of [PHONE.viewport, { width: 320, height: 640 }]) {
          await page.setViewportSize(size);
          await signInAs(page, ana, "/people");
          await list(page).getByRole("searchbox").fill(ben.email);
          await expect(list(page).getByRole("listitem")).toHaveCount(1);
          equal(await sideways(page), [], `the list at ${size.width} px`);
          await list(page).getByText(ben.email).tap({ force: true });
          await expect(main(page).getByRole("heading", { level: 2, name: ben.name })).toBeVisible();
          await expect(rail(page)).toBeHidden();
          await expect(main(page)).toContainText("只有你們兩人和能登入主機或拿到備份的人看得到");
          const words = `At ${size.width} ${s.tag}`;
          await composer(page).getByLabel("訊息內容").fill(words);
          await composer(page).locator("button.send").tap();
          await expect(bubble(page, words)).toBeVisible();
          equal(await sideways(page), [], `the chat at ${size.width} px`);
          await back(page, "返回上一頁").tap();
          await expect(list(page).getByRole("heading", { level: 1, name: "使用者" })).toBeVisible();
        }
        // Still at 320 px: every version since 1.0.0, in a dialog that scrolls in itself under its cross.
        await signInAs(page, ben, "/chats");
        await expect(dialog(page).getByRole("heading", { level: 3 }).last()).toHaveText("版本 1.0.1");
        equal(await sideways(page), [], "the dialog at 320 px");
        await dialog(page).getByRole("heading", { level: 3 }).last().scrollIntoViewIfNeeded();
        const cross = dialog(page).getByRole("button", { name: "關閉" });
        await expect(cross).toBeInViewport({ ratio: 1 });
        await cross.tap();
        await expect(dialog(page)).toHaveCount(0);
        await page.setViewportSize(PHONE.viewport);
      },
    },
    {
      id: "17.23",
      name: "@ on a phone: at 390 and 320 px the list stands over the text field and inside the window, a tap picks, and the marked name stays inside",
      async fn(page) {
        await signInAs(page, ana, `/g/${group.id}`);
        for (const [width, height] of [[390, 844], [320, 640]]) {
          await page.setViewportSize({ width, height });
          const text = composer(page).getByLabel("訊息內容");
          await text.tap();
          await text.pressSequentially("@");
          const names = page.getByRole("listbox", { name: "可以提到的名字" });
          await expect(names).toBeVisible();
          const [over, box] = [await names.boundingBox(), await text.boundingBox()];
          assert(over.y >= 0 && over.y + over.height <= box.y && over.x >= 0 && over.x + over.width <= width, `the list at ${width} px`);
          for (const row of await names.getByRole("option").all()) assert((await row.boundingBox()).height >= 44, `rows of 44 px at ${width} px`);
          await text.pressSequentially(agent.name.slice(0, 4));
          await names.getByRole("option").filter({ hasText: agent.name }).first().tap();
          await expect(text).toBeFocused();
          const name = composer(page).locator(".marks .called");
          await expect(name).toHaveText(`@${agent.name}`);
          const [at, field] = [await name.boundingBox(), await text.boundingBox()];
          assert(at.x >= field.x && at.x + at.width <= field.x + field.width && at.y >= field.y && at.y + at.height <= field.y + field.height, `the coloured name at ${width} px`);
          await text.pressSequentially(`at ${width} ${s.tag}`);
          await composer(page).locator("button.send").tap();
          await expect(bubble(page, `at ${width} ${s.tag}`).locator(".name")).toHaveText(`@${agent.name}`);
          equal(await sideways(page), [], `the chat at ${width} px`);
        }
        await page.setViewportSize(PHONE.viewport);
      },
    },
  ],
};
