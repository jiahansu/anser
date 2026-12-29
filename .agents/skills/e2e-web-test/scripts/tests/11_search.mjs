// Major item 11 of doc/e2e_test_plan.md: finding messages, narrowing by group, agent, kind and day, and opening a
// hit in its conversation, however far back it is.
"use strict";

import { assert, bubble, composer, equal, expect, field, heard, list, main, scenario, signInAs } from "../lib/harness.mjs";

const s = scenario("11");
// Words nothing else on the hub contains.
const WORD = `zephyr${s.tag}`;
const DEEP = `quartz${s.tag}`;
const LONG = `obsidian${s.tag}`;
let ana;
let ben;
let alpha; // group with the scattered hits
let omega; // group with a long history
let gone; // a group that is deleted in setup
let writer; // ana's agent
let helper; // ben's agent

const form = (page) => main(page).getByRole("search", { name: "訊息" });
const hits = (page) => main(page).getByRole("list", { name: "搜尋結果" }).getByRole("listitem");
const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};
const dayBefore = () => {
  const then = new Date(Date.now() - 86_400_000);
  return `${then.getFullYear()}-${String(then.getMonth() + 1).padStart(2, "0")}-${String(then.getDate()).padStart(2, "0")}`;
};

async function search(page, query) {
  await signInAs(page, ana, `/search?${new URLSearchParams(query)}`);
  await expect(main(page).getByRole("heading", { level: 2, name: "搜尋訊息" })).toBeVisible();
}

export default {
  id: "11",
  name: "Search: messages, filters, and a hit opened in its conversation",
  video: "11_search.mp4",

  async setup() {
    ana = await s.user("ana");
    ben = await s.user("ben");
    alpha = await s.group(ana, "Alpha team", { people: [ben] });
    omega = await s.group(ana, "Omega archive");
    gone = await s.group(ana, "Closed project", { people: [ben] });
    writer = await s.member(ana, alpha, "Scribe", "claude");
    helper = await s.member(ben, alpha, "Clerk", "codex");
    await ana.web.post(`/groups/${alpha.id}/messages`, { text: `The ${WORD} release is ready for review` });
    await writer.send(`Noted: ${WORD} goes out on Tuesday`, "all", alpha.id);
    await helper.send(`Progress on ${WORD}: tests pass`, "all", alpha.id, { kind: "progress" });
    await ben.web.post(`/groups/${alpha.id}/messages`, { text: `Different topic entirely ${s.tag}` });
    await ana.web.post(`/groups/${gone.id}/messages`, { text: `Last note about ${WORD} before closing` });
    await ana.web.delete(`/groups/${gone.id}`);
    await ana.web.post(`/agents/${writer.id}/direct`, { text: `Privately: hold ${WORD} until I say so` });
    // A hit far back: seventy newer messages after it.
    await ana.web.post(`/groups/${omega.id}/messages`, { text: `The ${DEEP} decision: keep the old schema` });
    for (let n = 1; n <= 70; n++) await ana.web.post(`/groups/${omega.id}/messages`, { text: `filler ${String(n).padStart(2, "0")} ${s.tag}` });
    await ana.web.post(`/groups/${alpha.id}/messages`, { text: `${"A long preamble that goes on. ".repeat(12)}Then ${LONG} appears. ${"And a long tail follows it. ".repeat(12)}` });
    for (const agent of [writer, helper]) await agent.drain();
  },
  teardown: () => s.end(),

  tests: [
    {
      id: "11.1",
      name: "The box above the chats filters the list as one types and offers to search the messages",
      async fn(page) {
        await signInAs(page, ana, "/chats");
        const box = list(page).getByRole("searchbox", { name: "搜尋群組、agent 或訊息" });
        await box.fill("alpha team");
        await expect(list(page).locator(`a[href="/g/${alpha.id}"]`)).toBeVisible();
        await expect(list(page).locator(`a[href="/g/${omega.id}"]`)).toHaveCount(0);
        await expect(list(page).getByRole("link", { name: /^待辦/ })).toHaveCount(0);
        await box.fill(writer.name.slice(0, 6));
        await expect(list(page).locator(`a[href="/agents/${writer.id}"], a[href="/a/${writer.id}"]`).first()).toBeVisible(); // agents are found by name too
        await box.fill(WORD);
        await list(page).getByRole("button", { name: `在訊息中搜尋「${WORD}」` }).click();
        await expect(page).toHaveURL(new RegExp(`/search\\?q=${WORD}$`));
        await expect(field(form(page), "要找的文字")).toHaveValue(WORD);
      },
    },
    {
      id: "11.2",
      name: "Hits come newest first, with who wrote where and when, the found words marked; private ones only for their reader",
      async fn(page) {
        await search(page, { q: WORD });
        await heard(page, "找到 5 則訊息");
        await expect(hits(page)).toHaveCount(5);
        const api = (await ana.web.get(`/search?q=${WORD}`)).items;
        equal(api.map((message) => message.created_at), [...api.map((message) => message.created_at)].sort().reverse(), "the API's order: newest first");
        const texts = await hits(page).locator(".text").allInnerTexts();
        equal(texts.map((text) => text.trim()), api.map((message) => message.text), "the hits on the page, in the API's order");
        for (const mark of await hits(page).locator("mark").all()) await expect(mark).toHaveText(WORD);
        await expect(hits(page).filter({ hasText: "goes out on Tuesday" })).toContainText(`${writer.name}你的 agent在「${alpha.name}」`);
        await expect(hits(page).filter({ hasText: "tests pass" })).toContainText(`${ben.name} 的 agent`);
        await expect(hits(page).filter({ hasText: "Privately" })).toContainText("私下對話");
        // The same words for a colleague: everything in his groups, nothing of the private chat.
        const forBen = (await ben.web.get(`/search?q=${WORD}`)).items.map((message) => message.text);
        equal([forBen.length, forBen.some((text) => text.startsWith("Privately"))], [4, false], "hits for a colleague");
        equal((await ben.web.get(`/search?q=${DEEP}`)).items, [], "hits in a group that he is not in");
      },
    },
    {
      id: "11.3",
      name: "Agent, 群組 and 種類 narrow the hits; the address carries the filters and a reload keeps them",
      async fn(page) {
        await search(page, { q: WORD });
        // An agent's filter means what it wrote and what it was given.
        await field(form(page), "Agent").selectOption(helper.id);
        await expect(page).toHaveURL(new RegExp(`agent=${helper.id}`));
        await expect(hits(page)).toHaveCount(3);
        await expect(hits(page).filter({ hasText: "Privately" })).toHaveCount(0);
        await field(form(page), "Agent").selectOption(writer.id);
        await expect(hits(page)).toHaveCount(4);
        await expect(hits(page).filter({ hasText: "Privately" })).toHaveCount(1);
        await field(form(page), "群組").selectOption(alpha.id);
        await expect(page).toHaveURL(new RegExp(`group=${alpha.id}`));
        await expect(hits(page)).toHaveCount(3);
        await field(form(page), "種類").selectOption({ label: "進度回報" });
        await expect(page).toHaveURL(/kind=progress/);
        await expect(hits(page)).toHaveCount(1);
        await expect(hits(page)).toContainText("tests pass");
        await page.reload();
        await expect(field(form(page), "種類")).toHaveValue("progress");
        await expect(field(form(page), "群組")).toHaveValue(alpha.id);
        await expect(field(form(page), "Agent")).toHaveValue(writer.id);
        await expect(field(form(page), "要找的文字")).toHaveValue(WORD);
        await expect(hits(page)).toHaveCount(1);
        // A condition alone is a search too: every progress report of that group.
        await field(form(page), "要找的文字").fill("");
        await form(page).getByRole("button", { name: "搜尋", exact: true }).click();
        await expect(page).not.toHaveURL(/q=/);
        await expect(hits(page)).toHaveCount(1);
      },
    },
    {
      id: "11.4",
      name: "從這天 and 到這天: today finds, yesterday does not, and a range that ends before it starts is refused in the form",
      async fn(page) {
        await search(page, { q: WORD });
        await field(form(page), "從這天").fill(today());
        await field(form(page), "到這天").fill(today());
        await form(page).getByRole("button", { name: "搜尋", exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`from=${today()}.*to=${today()}`));
        await expect(hits(page)).toHaveCount(5);
        await field(form(page), "從這天").fill(dayBefore());
        await field(form(page), "到這天").fill(dayBefore());
        await form(page).getByRole("button", { name: "搜尋", exact: true }).click();
        await expect(main(page).getByText("沒有找到訊息。可以換個說法，或放寬條件。")).toBeVisible();
        await field(form(page), "從這天").fill(today());
        await expect(main(page).locator("#range-error")).toHaveText("開始的日期比結束的日期晚。");
        const before = page.url();
        await form(page).getByRole("button", { name: "搜尋", exact: true }).click();
        equal(page.url(), before, "the address after a search with a reversed range");
      },
    },
    {
      id: "11.5",
      name: "Nothing asked shows a hint; nothing found says so",
      async fn(page) {
        await signInAs(page, ana, "/search");
        await expect(main(page).getByText("輸入文字，或選一個條件。新的訊息排在前面。")).toBeVisible();
        await expect(hits(page)).toHaveCount(0);
        await field(form(page), "要找的文字").fill(`no-such-word-${s.tag}`);
        await field(form(page), "要找的文字").press("Enter");
        await expect(main(page).getByText("沒有找到訊息。可以換個說法，或放寬條件。")).toBeVisible();
        await heard(page, "沒有找到訊息");
      },
    },
    {
      id: "11.6",
      name: "A long message is shown around the found word; 顯示全文 opens all of it in the list",
      async fn(page) {
        await search(page, { q: LONG });
        await expect(hits(page)).toHaveCount(1);
        const text = hits(page).locator(".text");
        await expect(text).toContainText(LONG);
        const short = (await text.innerText()).length;
        assert(short < 260 && (await text.innerText()).startsWith("…"), `an excerpt is shown, not the whole text (${short} characters)`);
        const more = hits(page).getByRole("button", { name: /^顯示全文/ });
        await expect(more).toHaveAttribute("aria-expanded", "false");
        await more.click();
        const whole = (await ana.web.get(`/search?q=${LONG}`)).items[0].text;
        await expect(hits(page).locator(".text.all")).toHaveText(whole);
        await hits(page).getByRole("button", { name: /^收起全文/ }).click();
        await expect(hits(page).locator(".text.all")).toHaveCount(0);
      },
    },
    {
      id: "11.7",
      name: "A hit far back opens the conversation around it, with ways on to newer messages and to the newest",
      async fn(page) {
        await search(page, { q: DEEP });
        await expect(hits(page)).toHaveCount(1);
        const window = page.waitForResponse((response) => response.url().includes(`/api/groups/${omega.id}/messages`) && response.url().includes("around="));
        await hits(page).getByRole("link").first().click();
        equal((await window).status(), 200, "the request for the window around the hit");
        await expect(page).toHaveURL(new RegExp(`/g/${omega.id}\\?m=`));
        const found = main(page).locator(".thread .item.found");
        await expect(found).toContainText(`The ${DEEP} decision`);
        await expect(found).toBeInViewport();
        await expect(main(page).getByText("這裡是較早的訊息，後面還有更新的。")).toBeVisible();
        await expect(bubble(page, `filler 70 ${s.tag}`)).toHaveCount(0);
        await main(page).getByRole("button", { name: "跳到最新訊息" }).click();
        await expect(bubble(page, `filler 70 ${s.tag}`)).toBeInViewport();
        await expect(main(page).getByText("這裡是較早的訊息，後面還有更新的。")).toHaveCount(0);
        await expect(composer(page)).toBeVisible();
        // Back to the results, as they were.
        await page.goBack();
        await expect(page).toHaveURL(new RegExp(`/search\\?q=${DEEP}$`));
        await expect(hits(page)).toHaveCount(1);
        // The same address opened directly: step by step to the newer ones.
        const id = (await ana.web.get(`/search?q=${DEEP}`)).items[0].id;
        await signInAs(page, ana, `/g/${omega.id}?m=${id}`);
        await expect(main(page).locator(".thread .item.found")).toContainText(`The ${DEEP} decision`);
        const newer = page.waitForResponse((response) => response.url().includes(`/api/groups/${omega.id}/messages`) && response.url().includes("after="));
        await main(page).getByRole("button", { name: "載入更新的訊息" }).click();
        equal((await newer).status(), 200, "the request for the newer page");
        await expect(bubble(page, `filler 70 ${s.tag}`)).toBeVisible();
        await expect(main(page).getByText("這裡是較早的訊息，後面還有更新的。")).toHaveCount(0);
      },
    },
    {
      id: "11.8",
      name: "A private hit opens the private chat; a hit of a deleted group opens that group read-only",
      async fn(page) {
        await search(page, { q: WORD });
        await hits(page).filter({ hasText: "Privately" }).getByRole("link").first().click();
        await expect(page).toHaveURL(new RegExp(`/a/${writer.id}\\?m=`));
        await expect(main(page).locator(".thread .item.found")).toContainText(`Privately: hold ${WORD}`);
        await page.goBack();
        const old = hits(page).filter({ hasText: "before closing" });
        await expect(old).toContainText(`在「${gone.name}」`);
        await old.getByRole("link").first().click();
        await expect(page).toHaveURL(new RegExp(`/g/${gone.id}\\?m=`));
        await expect(main(page).getByRole("status").filter({ hasText: "這個群組已經刪除，只能閱讀。" })).toBeVisible();
        await expect(main(page).locator(".thread .item.found")).toContainText("before closing");
        await expect(composer(page)).toHaveCount(0);
      },
    },
    {
      id: "11.9",
      name: "A message id that is not in the conversation says so and shows the newest messages instead",
      async fn(page) {
        const foreign = (await ana.web.get(`/search?q=${DEEP}`)).items[0].id; // of the other group
        await signInAs(page, ana, `/g/${alpha.id}?m=${foreign}`);
        await expect(main(page).getByRole("status").filter({ hasText: "找不到這則訊息，它不在這個對話裡。" })).toBeVisible();
        await expect(bubble(page, `Different topic entirely ${s.tag}`)).toBeVisible();
        const refusal = await ana.web.refused("GET", `/groups/${alpha.id}/messages?around=${foreign}&limit=50`);
        equal([refusal.status, refusal.code], [404, "MESSAGE_NOT_FOUND"], "the API for that window");
      },
    },
    {
      id: "11.10",
      name: "A system line is found by a name it shows, marked in the page's own sentence; a word of the hub's English sentence finds none",
      async fn(page) {
        // The agent's name stands in the line about its joining and in nothing anybody wrote.
        await search(page, { q: writer.name, group: alpha.id });
        await expect(hits(page)).toHaveCount(1);
        await expect(hits(page).locator(".text")).toHaveText(`${writer.name} 已加入「${alpha.name}」（${ana.name} 核准）。`);
        await expect(hits(page).locator("mark")).toHaveText(writer.name);
        await expect(hits(page).locator("strong").first()).toHaveText("系統");
        const [hit] = (await ana.web.get(`/search?q=${encodeURIComponent(writer.name)}&group=${alpha.id}`)).items;
        equal([hit.kind, hit.event.type, hit.event.agent], ["system", "joined", writer.name], "the hit, as the API gives it");
        // What the hub stored for agents holds these words, the page's sentence does not: nothing may be found by them.
        assert(/Names are labels/.test(hit.text) && hit.text.includes(alpha.id), `the stored sentence is the agents': ${hit.text}`);
        for (const word of ["labels", "read_history", alpha.id]) {
          equal((await ana.web.get(`/search?q=${word}&group=${alpha.id}`)).items.filter((message) => message.kind === "system").length, 0, `system messages found by "${word}"`);
        }
        await field(form(page), "要找的文字").fill("labels");
        await field(form(page), "要找的文字").press("Enter");
        await expect(page).toHaveURL(/q=labels/);
        await expect(main(page).getByText("沒有找到訊息。可以換個說法，或放寬條件。")).toBeVisible();
      },
    },
    {
      id: "11.11",
      name: "A hit in a formatted message stands without the marks; words that only the typed text has are shown as typed, both marked",
      async fn(page) {
        await writer.send(`## 結論\n\n**可以**合併 marble${s.tag}，見[對照表](https://docs.example.com/slate${s.tag})。`, "all", alpha.id);
        await search(page, { q: `marble${s.tag}` });
        await expect(hits(page)).toHaveCount(1);
        await expect(hits(page).locator(".text")).toHaveText(`結論 可以合併 marble${s.tag}，見對照表。`);
        await expect(hits(page).locator("mark")).toHaveText(`marble${s.tag}`);
        // Words with a mark between them, which the page does not show.
        await search(page, { q: `可以合併 marble${s.tag}` });
        await expect(hits(page).locator("mark")).toHaveText(`可以合併 marble${s.tag}`);
        // The address behind a label is found as well.
        await search(page, { q: `slate${s.tag}` });
        await expect(hits(page).locator(".text")).toContainText(`**可以**合併 marble${s.tag}，見[對照表](https://docs.example.com/slate${s.tag})。`);
        await expect(hits(page).locator("mark")).toHaveText(`slate${s.tag}`);
      },
    },
  ],
};
