// Major item 22 of doc/e2e_test_plan.md: two people who write to each other in private, and the dialog that says once what
// an update brought.
"use strict";

import { admin, assert, bubble, composer, dialog, equal, eventually, expect, info, list, main, messageMenu, quarters, quartersOf, rail, scenario, secondBrowser, signInAs, Web } from "../lib/harness.mjs";

const s = scenario("22");
let ana;
let ben;
let cho; // has nothing to do with it
let group; // of ana, with ben and cho
const SEEN = "只有你們兩人和能登入主機或拿到備份的人看得到";
const ASKED = `Lunch at noon ${s.tag}?`;

const text = (page) => composer(page).getByRole("textbox");
const send = async (page, words) => {
  await text(page).fill(words);
  await composer(page).locator("button.send").click();
  await expect(bubble(page, words)).toBeVisible();
};
const entry = (page, user) => list(page).locator(`a[href="/p/${user.id}"]`);
const write = (from, to, words) => from.web.post(`/people/${to.id}/direct`, { text: words });
/** Something in a browser of `user`'s own, closed afterwards. */
async function elsewhere(page, user, route, does) {
  const other = await secondBrowser(page);
  try {
    await signInAs(other.page, user, route);
    await does(other.page);
  } finally {
    await other.close();
  }
}
const versions = (page) => dialog(page).getByRole("heading", { level: 3 });

export default {
  id: "22",
  name: "People in private: whom one can write to, the chat of two, what others do not see, and what an update brought",
  video: "22_private_chats.mp4",

  async setup() {
    ana = await s.user("ana");
    ben = await s.user("ben");
    cho = await s.user("cho");
    group = await s.group(ana, "Lunch", { people: [ben, cho] });
  },
  teardown: () => s.end(),

  tests: [
    {
      id: "22.1",
      name: "使用者: everybody who signed in once, found by name or address; a press on the row opens the chat, and what both write arrives by itself",
      async fn(page) {
        const never = `never.${s.tag}@example.com`;
        await (await admin()).post("/admin/users", { email: never, display_name: `Never ${s.tag}` });
        await signInAs(page, ana, "/chats");
        await rail(page).getByRole("link", { name: "使用者", exact: true }).click();
        await expect(list(page).getByRole("heading", { level: 1, name: "使用者" })).toBeFocused();
        const box = list(page).getByRole("searchbox");
        for (const nobody of [never, ana.email]) {
          await box.fill(nobody);
          await expect(list(page)).toContainText("找不到符合的使用者。");
        }
        await box.fill(ben.email.slice(0, -4));
        await expect(list(page).getByRole("listitem")).toHaveCount(1);
        await list(page).getByText(ben.email).click({ force: true });
        await expect(page).toHaveURL(new RegExp(`/p/${ben.id}$`));
        await expect(main(page).getByRole("heading", { level: 2, name: ben.name })).toBeFocused();
        await expect(main(page)).toContainText(SEEN);
        await send(page, ASKED);
        await expect(bubble(page, ASKED)).not.toContainText("已讀");
        await elsewhere(page, ben, "/chats", async (other) => {
          await expect(entry(other, ana)).toContainText(ASKED);
          equal((await ben.web.get("/chats")).people.map((one) => [one.person.id, one.unread]), [[ana.id, 1]], "unread for him");
          await entry(other, ana).click();
          await expect(bubble(page, ASKED)).toContainText("已讀");
          await send(other, `At noon ${s.tag}.`);
          await expect(bubble(page, `At noon ${s.tag}.`)).toBeVisible();
        });
      },
    },
    {
      id: "22.2",
      name: "「私訊」 in the details of a group, beside everybody but oneself; there is no agent and no question in such a chat",
      async fn(page) {
        await signInAs(page, ana, `/g/${group.id}/info`);
        const people = info(page).getByRole("region", { name: "誰看得到這個群組" });
        equal((await people.getByRole("link").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")))).sort(), [`私訊 ${ben.name}`, `私訊 ${cho.name}`].sort(), "the buttons");
        await people.getByRole("link", { name: `私訊 ${cho.name}` }).click();
        await expect(main(page).getByRole("heading", { level: 2, name: cho.name })).toBeVisible();
        await expect(main(page)).toContainText(SEEN);
        await expect(main(page)).toContainText(cho.email);
        await expect(composer(page).getByText("傳給")).toHaveCount(0);
        equal((await ana.web.get("/chats")).people.some((one) => one.person.id === cho.id), false, "a chat without a message is none");
      },
    },
    {
      id: "22.3",
      name: "A reply, a file and a picture; the search leads back into the chat",
      async fn(page) {
        const plan = `Plan ${s.tag}`;
        await write(ben, ana, `Which table ${s.tag}?`);
        await signInAs(page, ana, `/p/${ben.id}`);
        const asked = bubble(page, `Which table ${s.tag}?`);
        await (await messageMenu(page, asked)).getByRole("menuitem", { name: "回覆", exact: true }).click();
        await main(page).locator("input[type=file]").first().setInputFiles({ name: `table.${s.tag}.txt`, mimeType: "text/plain", buffer: Buffer.from("by the window") });
        await send(page, plan);
        await expect(main(page)).toContainText(`table.${s.tag}.txt`);
        await expect(bubble(page, plan)).toContainText("Which table");
        const sent = (await ben.web.get(`/people/${ana.id}/direct`)).items.find((one) => one.file);
        equal([sent.text, sent.reply_to.text, sent.file.can_delete], [plan, `Which table ${s.tag}?`, false], "what ben has");
        const shot = `window.${s.tag}.png`;
        await elsewhere(page, ben, `/p/${ana.id}`, async (his) => {
          await main(his).locator("input[type=file]").first().setInputFiles({ ...quarters(), name: shot });
          await composer(his).locator("button.send").click();
          await expect(main(his).getByRole("button", { name: `放大 ${shot}` })).toBeVisible();
        });
        await main(page).getByRole("button", { name: `放大 ${shot}` }).click();
        const drawn = dialog(page).getByRole("img", { name: shot });
        await eventually(async () => equal(new Set(await quartersOf(drawn)).size, 4, "its four colours"));
        await page.keyboard.press("Escape");
        await signInAs(page, ana, `/search?q=${encodeURIComponent(plan)}`);
        const hit = main(page).getByRole("link", { name: new RegExp(plan) });
        await expect(hit).toHaveCount(1);
        await hit.click();
        await expect(page).toHaveURL(new RegExp(`/p/${ben.id}\\?m=${sent.id}`));
        await expect(bubble(page, plan)).toBeInViewport();
      },
    },
    {
      id: "22.4",
      name: "Nobody else sees it: not a colleague in the same group, not an administrator, not an agent of the two",
      async fn(page) {
        const secret = `Only you ${s.tag}`;
        const agent = await s.member(ana, group, "Helper", "claude");
        await agent.drain();
        const { id } = await write(ana, ben, secret);
        for (const web of [cho.web, await admin()]) {
          for (const route of ["/chats", "/todo", "/ops?limit=200", `/search?q=${encodeURIComponent(secret)}`, `/people/${ana.id}/direct`, `/people/${ben.id}/direct`]) {
            equal(JSON.stringify(await web.get(route)).includes(secret), false, `GET ${route}`);
          }
          equal((await web.refused("GET", `/people/${ana.id}/direct?around=${id}`)).code, "MESSAGE_NOT_FOUND", "by its id");
        }
        equal(JSON.stringify(await agent.call("check_messages")).includes(secret), false, "what ana's agent gets");
        await signInAs(page, cho, `/p/${ana.id}`);
        await expect(main(page).getByRole("heading", { level: 2, name: ana.name })).toBeVisible();
        await expect(main(page)).not.toContainText(secret);
      },
    },
    {
      id: "22.5",
      name: "An account that is disabled while the chat is open: all of it stays to read, the message box makes room for one sentence",
      async fn(page) {
        const words = `Still here ${s.tag}`;
        await write(ben, ana, words);
        await signInAs(page, ana, `/p/${ben.id}`);
        await expect(text(page)).toBeVisible();
        const boss = await admin();
        await boss.post(`/admin/users/${ben.id}/disable`);
        try {
          await expect(main(page)).toContainText(`${ben.name} 的帳號已停用，不能再傳訊息。`);
          await expect(text(page)).toHaveCount(0);
          await expect(bubble(page, words)).toBeVisible();
          equal((await ana.web.refused("POST", `/people/${ben.id}/direct`, { text: "hello" })).code, "PERSON_DISABLED", "by the API");
        } finally {
          await boss.post(`/admin/users/${ben.id}/enable`);
        }
        // A disabled account is signed out everywhere.
        ben.web = await Web.signIn(ben.email);
        await expect(text(page)).toBeVisible();
      },
    },
    {
      id: "22.6",
      name: "What is new: once for an account that comes back after an update, every version it missed, closed by the cross or Escape alone",
      async fn(page) {
        // A new account has seen everything.
        await signInAs(page, cho, "/chats");
        await expect(list(page).getByRole("heading", { level: 1 })).toBeVisible();
        await expect(dialog(page)).toHaveCount(0);
        const dora = await s.user("dora");
        await dora.web.put("/me/news", { version: "1.1.0" });
        await signInAs(page, dora, "/chats");
        await expect(dialog(page).getByRole("heading", { level: 2, name: "更新內容" })).toBeFocused();
        const listed = await versions(page).allInnerTexts();
        assert(listed.length > 3 && listed.at(-1) === "版本 1.1.1", `every version after 1.1.0: ${listed.join(", ")}`);
        await page.mouse.click(4, 4);
        await page.waitForTimeout(500);
        await expect(versions(page)).toHaveCount(listed.length);
        await dialog(page).getByRole("button", { name: "關閉" }).click();
        await expect(dialog(page)).toHaveCount(0);
        equal(`版本 ${(await dora.web.get("/me")).news_seen}`, listed[0], "what the account has seen");
        await elsewhere(page, dora, "/about", async (other) => {
          await expect(main(other)).toContainText(listed[0]);
          await expect(dialog(other)).toHaveCount(0);
        });
      },
    },
    {
      id: "22.7",
      name: "「@」 in a private chat: the list has the groups of both and who is in them, the name is marked for both, and who is called hears nothing",
      async fn(page) {
        const names = page.getByRole("listbox", { name: "可以提到的名字" });
        const open = await s.member(ana, group, `helper ${s.tag}`);
        const alone = await s.group(ana, "Apart");
        const apart = await s.member(ana, alone, `apart ${s.tag}`);
        await signInAs(page, ana, `/p/${ben.id}`);
        await text(page).pressSequentially("@");
        await expect(names).toContainText(cho.email);
        await expect(names).toContainText(open.name);
        await expect(names.getByRole("option").first().locator(".who")).toHaveText(`${group.name}群組`);
        for (const nobody of [ana.email, ben.email, apart.name, alone.name]) await expect(names).not.toContainText(nobody);
        await names.getByRole("option", { name: new RegExp(cho.email) }).click();
        await expect(text(page)).toHaveValue(`@${cho.name} `);
        await text(page).pressSequentially(`joins us ${s.tag}`);
        await composer(page).locator("button.send").click();
        const said = `joins us ${s.tag}`;
        await expect(bubble(page, said).locator(".name")).toHaveText(`@${cho.name}`);
        await elsewhere(page, ben, `/p/${ana.id}`, async (his) => expect(bubble(his, said).locator(".name")).toHaveText(`@${cho.name}`));
        const hers = await cho.web.get("/chats");
        equal([JSON.stringify(hers).includes(said), hers.groups.filter((one) => one.mentioned).length], [false, 0], "what cho has of it");
        const before = (await ana.web.get(`/groups/${group.id}/messages`)).items[0].id;
        await text(page).pressSequentially("@");
        await names.getByRole("option").first().click();
        await text(page).pressSequentially(`is full ${s.tag}`);
        await composer(page).locator("button.send").click();
        await expect(bubble(page, `is full ${s.tag}`).locator(".name")).toHaveText(`@${group.name}`);
        equal((await ana.web.get(`/groups/${group.id}/messages`)).items[0].id, before, "what the group that is called gets");
        // An agent reads the words, and no field that could turn the message to somebody else.
        await signInAs(page, ana, `/a/${open.id}`);
        await text(page).pressSequentially("@");
        await names.getByRole("option", { name: new RegExp(cho.email) }).click();
        await text(page).pressSequentially(`is asked ${s.tag}`);
        await composer(page).locator("button.send").click();
        await expect(bubble(page, `is asked ${s.tag}`).locator(".name")).toHaveText(`@${cho.name}`);
        const got = (await open.tool("check_messages")).messages.find((one) => one.text.includes(`is asked ${s.tag}`));
        equal([got.text, got.mentions], [`@${cho.name} is asked ${s.tag}`, undefined], "what the agent has");
      },
    },
  ],
};
