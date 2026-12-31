// Major item 04 of doc/e2e_test_plan.md: an agent asks a person; the answer comes from the web or from the CLI,
// and the first one wins. 4.1 to 4.9: one plain question. From 4.10 on: forms, one question or several from templates.
"use strict";

import { answersTo, asking, begins, button, cardOf, choice, clean, NOTE, offers, placed, rows, unfolded, words } from "../lib/forms.mjs";
import { assert, BASE_URL, bubble, DESKTOP, equal, eventually, expect, heard, list, main, rail, said, scenario, settled, signInAs, sleep, watch } from "../lib/harness.mjs";

const s = scenario("04");
let ana;
let ben;
let boss; // outside
let group;
let asker; // ana's agent
let tester; // ana's second one: talks while a form is being filled in
let first; // the question of 4.1

/** A window so low that a form is taller than the conversation. */
const LOW = { width: 1280, height: 600 };
/** Four kinds in a row; the last one may be left out. */
const FORM = [
  { question: "用哪個資料庫？", options: [{ label: "PostgreSQL", description: "這裡已經有。" }, { label: "SQLite" }] },
  { question: "先跑哪些檢查？", template: "pick_several", options: [{ label: "單元測試" }, { label: "瀏覽器測試" }, { label: "壓力測試" }] },
  { question: "今晚部署嗎？", template: "yes_no" },
  { question: "用哪個 port？", template: "short_answer", optional: true },
];
const [ONE, TWO, THREE, FOUR] = [1, 2, 3, 4].map((no) => `第 ${no} 題，共 4 題`);

const inTodo = (page) => main(page).locator('section[aria-labelledby="t-questions"]');
const todoItem = (page, text) => inTodo(page).locator(".item").filter({ hasText: text });
const questionOf = async (id, user = ana) => (await user.web.get(`/groups/${group.id}/messages`)).items.find((message) => message.question?.id === id)?.question;

async function openGroup(page, user = ana) {
  await signInAs(page, user, `/g/${group.id}`);
  await expect(main(page).getByRole("form", { name: "傳送訊息" })).toBeVisible();
}

/** A form in the group, after whatever the sub-item before left open. */
async function askForm(no, questions = FORM) {
  await clean(asker, ana);
  const text = `部署前確認 ${no} ${s.tag}`;
  const asked = await asker.tool("ask_user", { text, group: group.id, questions });
  return { ...asked, id: asked.question_id, text };
}
/** One question from a template, in the group. */
async function askOne(text, more) {
  const asked = await asker.tool("ask_user", { text: `${text} ${s.tag}`, group: group.id, ...more });
  return { ...asked, id: asked.question_id, text: `${text} ${s.tag}` };
}
const groupLine = (page) => list(page).locator(`a[href="/g/${group.id}"]`);
const ownAnswer = (page, text) => main(page).locator("article.mine").filter({ hasText: `回答：${text}` });
const unread = async () => (await ana.web.get("/groups")).items.find((item) => item.id === group.id).unread;
const clipboard = (page) => page.evaluate(() => navigator.clipboard.readText());
/** `POST /questions/{id}/answer` of the page itself, as it goes out. */
function sendsOf(page, id) {
  const bodies = [];
  page.on("request", (request) => request.method() === "POST" && request.url().endsWith(`/api/questions/${id}/answer`) && bodies.push(request.postDataJSON()));
  return bodies;
}

export default {
  id: "04",
  name: "Questions to a person: answered on the web and in the CLI",
  video: "04_questions.mp4",

  async setup() {
    ana = await s.user("ana");
    ben = await s.user("ben");
    boss = await s.first(); // outside
    group = await s.group(ana, "Deploy", { people: [ben] });
    asker = await s.member(ana, group, "Deployer", "claude");
    tester = await s.member(ana, group, "Tester", "codex");
    // Both have read what joining told them, the second one's arrival too: a wait starts from an empty inbox.
    for (const agent of [asker, tester]) await agent.drain();
  },
  teardown: () => s.end(),

  tests: [
    {
      id: "4.1",
      name: "ask_user in a group: the question appears in the open conversation with its choices and counts in the to-do",
      async fn(page) {
        await openGroup(page);
        const text = `Deploy to production now? ${s.tag}`;
        const before = (await ana.web.get("/todo")).questions.length;
        const asked = await asker.tool("ask_user", { text, group: group.id, options: ["Yes, deploy", "Not yet"] });
        first = { id: asked.question_id, text };
        equal([asked.asked, asked.group.id], [undefined, group.id], "what ask_user answered");
        assert(/print the question .* in the terminal/.test(asked.next) && /not in your CLI's own question dialog/.test(asked.next), "the agent is told to ask in the terminal too, without a blocking dialog");
        const one = asking(page, text);
        await expect(one.locator("header")).toContainText(asker.name);
        await expect(one.locator("header")).toContainText("問你");
        const question = one.getByRole("group", { name: `${asker.name} 的問題` });
        await expect(question.locator(".tag")).toHaveText("等你回覆");
        equal(await question.getByRole("list", { name: "選項" }).getByRole("button").allInnerTexts(), ["Yes, deploy", "Not yet"], "the choices");
        await expect(question.getByPlaceholder("或自己寫回覆")).toBeVisible();
        await expect(question).toContainText(`這是一個 agent（${asker.name}）問的，不是雁書平台問的。這個群組的使用者都看得到你的回覆。`);
        await expect(question).toContainText("不要在這裡寫密碼、金鑰或驗證碼。");
        equal((await questionOf(first.id)).form, null, "the form of a plain question");
        // Delivered to no agent: a question is for a person.
        equal((await ana.web.get(`/groups/${group.id}/messages`)).items.find((message) => message.text === text).receipt, null, "receipt of a question");
        equal((await ana.web.get("/todo")).questions.length, before + 1, "open questions in the to-do");
        await expect(rail(page).locator(".badge.count")).toBeVisible();
      },
    },
    {
      id: "4.2",
      name: "A choice answers it: the agent's wait ends with the answer, from the person it asked; words in the field go with it",
      async fn(page) {
        await expect(asking(page, first.text)).toBeVisible();
        const held = asker.wait({ timeout: 30_000 });
        const question = asking(page, first.text).getByRole("group", { name: `${asker.name} 的問題` });
        const answered = page.waitForResponse((response) => response.url().endsWith(`/api/questions/${first.id}/answer`));
        await question.getByRole("button", { name: "Yes, deploy" }).click();
        equal((await answered).status(), 204, "POST /questions/{id}/answer");
        await expect(question.locator(".tag")).toHaveText("已在平台回答");
        await heard(page, `已回覆 ${asker.name}`);
        await expect(question.locator(".answered")).toContainText("Yes, deploy");
        // Said once: the page reading the question again, now answered, adds no second announcement.
        equal((await said(page)).filter((text) => text.includes(`${asker.name} 的問題：`)), [], "a second announcement of the same answer");
        await expect(question.getByRole("button", { name: "Not yet" })).toHaveCount(0);
        // The answer is a message of its own, quoting the question.
        const reply = main(page).locator("article.mine").filter({ hasText: `回答：${first.text}` });
        await expect(reply.locator(".text")).toHaveText("Yes, deploy");
        const woke = await held;
        const answer = woke.messages.find((message) => message.kind === "answer");
        equal(
          [answer.question_id, answer.text, answer.from.email, answer.from.is_your_user, answer.note, answer.your_question],
          [first.id, "Yes, deploy", ana.email, true, "From the person you asked, signed in.", first.text],
          "the answer as the waiting agent got it",
        );
        equal((await ana.web.get("/todo")).questions.some((one) => one.id === first.id), false, "the question still waits in the to-do");
        // A condition typed before the tap is not lost: the choice, and on the next line the words.
        const text = `Which day suits you? ${s.tag}`;
        const asked = await asker.tool("ask_user", { text, group: group.id, options: ["Friday", "Monday"] });
        const other = asking(page, text).getByRole("group", { name: `${asker.name} 的問題` });
        await other.getByPlaceholder("或自己寫回覆").fill("but tell QA first");
        await other.getByRole("button", { name: "Friday" }).click();
        await expect(other.locator(".tag")).toHaveText("已在平台回答");
        equal((await answersTo(asker, asked.question_id)).text, "Friday\nbut tell QA first", "the choice and the words, as the agent got them");
        assert((await other.locator(".answered").innerText()).includes("Friday\nbut tell QA first"), "the card shows both, on two lines");
      },
    },
    {
      id: "4.3",
      name: "Web first: resolve_question afterwards gets ALREADY_ANSWERED with the web answer, and nothing changes",
      async fn(page) {
        await expect(asking(page, first.text)).toBeVisible();
        const refusal = await asker.refused("resolve_question", { question_id: first.id, answer: "No, wait" }, "ALREADY_ANSWERED");
        equal([refusal.answer, refusal.answered_via], ["Yes, deploy", "web"], "what the refusal carries");
        const now = await questionOf(first.id);
        equal([now.status, now.answer, now.answered_via], ["answered", "Yes, deploy", "web"], "the question afterwards");
        await expect(asking(page, first.text).locator(".answered")).toContainText("Yes, deploy");
      },
    },
    {
      id: "4.4",
      name: "A private question waits in the to-do: an empty answer is refused, a written one is sent and the item goes",
      async fn(page) {
        await signInAs(page, ana, "/todo");
        const text = `Which region first? ${s.tag}`;
        const asked = await asker.tool("ask_user", { text });
        equal([asked.group, asked.asked], [undefined, undefined], "a question to its own user in private names neither place nor person");
        const item = todoItem(page, text);
        await expect(item).toBeVisible();
        await expect(item).toContainText("私下對話");
        await expect(item.locator(".tag")).toHaveText("等你回覆");
        await expect(list(page).getByRole("link", { name: /待辦/ })).toContainText(`${asker.name} 問：${text}`);
        await item.getByRole("button", { name: `回覆 ${asker.name}` }).click();
        await expect(item.getByRole("alert")).toHaveText("請輸入回覆，或選一個選項。");
        equal((await ana.web.get("/todo")).questions.some((one) => one.id === asked.question_id), true, "still open after the empty try");
        await item.getByPlaceholder("寫下回覆").fill("Taipei first, then Tokyo");
        await item.getByRole("button", { name: `回覆 ${asker.name}` }).click();
        await expect(inTodo(page).locator(".said")).toHaveText(`已回覆 ${asker.name}。`);
        await expect(item).toHaveCount(0);
        const answer = await asker.receive((message) => message.kind === "answer" && message.question_id === asked.question_id, { what: "the answer" });
        equal([answer.text, answer.audience, answer.group], ["Taipei first, then Tokyo", "direct", undefined], "the answer as the agent got it");
        // It lives in the private chat, which only this user sees.
        const chat = (await ana.web.get(`/agents/${asker.id}/direct`)).items;
        equal(chat.find((message) => message.kind === "question" && message.text === text).question.status, "answered", "the question in the private chat");
        equal((await ben.web.refused("GET", `/agents/${asker.id}/direct`)).status >= 400, true, "a colleague cannot read that chat");
      },
    },
    {
      id: "4.5",
      name: "Answered in the CLI: the to-do item goes by itself and the conversation shows what the agent reported",
      async fn(page) {
        await signInAs(page, ana, "/todo");
        const text = `Run the migration tonight? ${s.tag}`;
        const asked = await asker.tool("ask_user", { text, group: group.id, options: ["Tonight", "Tomorrow"] });
        const item = todoItem(page, text);
        await expect(item).toBeVisible();
        await expect(item).toContainText(`在「${group.name}」`);
        const done = await asker.tool("resolve_question", { question_id: asked.question_id, answer: "Tonight, after ten" });
        equal(done.status, "answered", "what resolve_question answered");
        await expect(item).toHaveCount(0);
        await expect(inTodo(page).locator(".said")).toHaveText(`${asker.name} 的問題已在 CLI 回答。`);
        // The web comes second now.
        const late = await ana.web.refused("POST", `/questions/${asked.question_id}/answer`, { text: "Tomorrow" });
        equal([late.status, late.code, late.body.error.answer, late.body.error.answered_via], [409, "QUESTION_CLOSED", "Tonight, after ten", "cli"], "a web answer after the CLI one");
        await openGroup(page);
        const question = asking(page, text).getByRole("group", { name: `${asker.name} 的問題` });
        await expect(question.locator(".tag")).toHaveText("已在 CLI 回答");
        await expect(question.locator(".answered")).toContainText(`${asker.name} 回報的 CLI 回答`);
        await expect(question.locator(".answered")).toContainText("Tonight, after ten");
        await expect(question.getByRole("button")).toHaveCount(0);
      },
    },
    {
      id: "4.6",
      name: "The CLI answers while the user is writing: the item stays with the reported answer and the unsent text",
      async fn(page) {
        await signInAs(page, ana, "/todo");
        const text = `Keep the old tokens valid? ${s.tag}`;
        const asked = await asker.tool("ask_user", { text });
        const item = todoItem(page, text);
        await item.getByPlaceholder("寫下回覆").fill("Yes, for one more week");
        await asker.tool("resolve_question", { question_id: asked.question_id, answer: "No, revoke them" });
        const lost = item.getByRole("alert");
        await expect(lost).toContainText("這個問題剛剛已在 CLI 回答：「No, revoke them」。你寫的內容沒有送出。");
        await expect(lost.locator(".mine")).toHaveText("Yes, for one more week");
        await expect(item.getByPlaceholder("寫下回覆")).toHaveCount(0);
        equal((await ana.web.get(`/agents/${asker.id}/direct`)).items.find((message) => message.question?.id === asked.question_id).question.answer, "No, revoke them", "the answer that counts");
        await lost.getByRole("button", { name: "複製你寫的內容" }).click();
        equal(await page.evaluate(() => navigator.clipboard.readText()), "Yes, for one more week", "the clipboard");
        await lost.getByRole("button", { name: "知道了" }).click();
        // The notice goes; the question stays on this page with how it ended, and no longer counts.
        await expect(item.getByRole("alert")).toHaveCount(0);
        await expect(item.locator(".tag")).toHaveText("已在 CLI 回答");
        await expect(item.locator(".answered")).toContainText("No, revoke them");
        equal((await ana.web.get("/todo")).questions.some((one) => one.id === asked.question_id), false, "the question still counts in the to-do");
      },
    },
    {
      id: "4.7",
      name: "resolve_question(withdrawn) takes the question back: 已撤回, nothing to answer",
      async fn(page) {
        await openGroup(page);
        const text = `Should I wait for QA? ${s.tag}`;
        const asked = await asker.tool("ask_user", { text, group: group.id });
        const question = asking(page, text).getByRole("group", { name: `${asker.name} 的問題` });
        await expect(question.locator(".tag")).toHaveText("等你回覆");
        equal((await asker.tool("resolve_question", { question_id: asked.question_id, withdrawn: true })).status, "withdrawn", "what resolve_question answered");
        await expect(question.locator(".tag")).toHaveText("已撤回");
        await expect(question.getByRole("textbox")).toHaveCount(0);
        equal((await ana.web.get("/todo")).questions.some((one) => one.id === asked.question_id), false, "the question still waits in the to-do");
        equal((await ana.web.refused("POST", `/questions/${asked.question_id}/answer`, { text: "Wait" })).code, "QUESTION_CLOSED", "a web answer to a withdrawn question");
      },
    },
    {
      id: "4.8",
      name: "Somebody who was not asked reads the question as 等 <name> 回覆 and cannot answer it",
      async fn(page) {
        const text = `Who signs off the release? ${s.tag}`;
        const asked = await asker.tool("ask_user", { text, group: group.id });
        await openGroup(page, ben);
        const one = asking(page, text);
        await expect(one.locator("header")).toContainText(`問 ${ana.name}`);
        const question = one.getByRole("group", { name: `${asker.name} 的問題` });
        await expect(question.locator(".tag")).toHaveText(`等 ${ana.name} 回覆`);
        await expect(question.getByRole("textbox")).toHaveCount(0);
        await expect(question.getByRole("button")).toHaveCount(0);
        equal((await ben.web.get("/todo")).questions.some((item) => item.id === asked.question_id), false, "the question is in the colleague's to-do");
        equal((await ben.web.refused("POST", `/questions/${asked.question_id}/answer`, { text: "Me" })).code, "QUESTION_NOT_FOUND", "the colleague's answer through the API");
        equal((await questionOf(asked.question_id)).status, "open", "the question afterwards");
        await asker.tool("resolve_question", { question_id: asked.question_id, withdrawn: true });
      },
    },
    {
      id: "4.9",
      name: "An agent may ask somebody else in its private group: that person answers, and the agent learns who it was",
      async fn(page) {
        await openGroup(page, ben);
        const text = `Ben, is the changelog final? ${s.tag}`;
        equal((await asker.refused("ask_user", { text, group: group.id, to: boss.email })).code, "TARGET_NOT_FOUND", "asking somebody outside");
        const asked = await asker.tool("ask_user", { text, group: group.id, to: ben.email });
        equal(asked.asked, { name: ben.name }, "who was asked");
        const question = asking(page, text).getByRole("group", { name: `${asker.name} 的問題` });
        await expect(asking(page, text).locator("header")).toContainText("問你");
        await question.getByPlaceholder("寫下回覆").fill("Final since noon");
        await question.getByRole("button", { name: `回覆 ${asker.name}` }).click();
        await expect(question.locator(".tag")).toHaveText("已在平台回答");
        const answer = await asker.receive((message) => message.kind === "answer" && message.question_id === asked.question_id, { what: "the answer" });
        equal([answer.text, answer.from.email, answer.from.is_your_user], ["Final since noon", ben.email, false], "the answer as the agent got it");
        await eventually(async () => equal((await ben.web.get("/todo")).questions.length, 0, "the colleague's open questions"));
      },
    },
    {
      id: "4.10",
      name: "A form of four in the group: the conversation opens at its first line; who asks, choices with descriptions, text as text",
      async fn(page) {
        await page.setViewportSize(LOW);
        try {
          const before = (await ana.web.get("/todo")).questions.length;
          // What an agent writes stays text: no markup, no live link.
          const details = "<b>兩個環境</b>用同一份設定：https://example.com/settings";
          const form = await askForm("4.10", [{ ...FORM[0], question: `${FORM[0].question}\n${details}` }, ...FORM.slice(1)]);
          equal([form.asked, form.group.id], [undefined, group.id], "what ask_user answered");
          // For its terminal the agent gets the whole text, in Chinese like the form, numbered as on the page.
          equal(
            form.print,
            [
              form.text,
              "",
              "1. 用哪個資料庫？",
              `   ${details}`,
              "   A) PostgreSQL：這裡已經有。",
              "   B) SQLite",
              "2. 先跑哪些檢查？（可以選好幾個）",
              "   A) 單元測試",
              "   B) 瀏覽器測試",
              "   C) 壓力測試",
              "3. 今晚部署嗎？",
              "   A) 是",
              "   B) 否",
              "4. 用哪個 port？（選填）",
              "",
              `在這裡依題號回答，例如「1 A」，或到 ${BASE_URL}/todo 回答。先答完的那一邊算數。`,
            ].join("\n"),
            "print",
          );
          assert(/^1\. Call wait_for_messages now, before you write anything/.test(form.next) && /Then write your user all of `print`, exactly as it is/.test(form.next), `a client whose wait runs on is told to wait first and print last: ${form.next}`);
          equal((await questionOf(form.id)).form.map(({ template, options, optional }) => [template, options.map(({ label }) => label), optional]), [["pick_one", ["PostgreSQL", "SQLite"], false], ["pick_several", ["單元測試", "瀏覽器測試", "壓力測試"], false], ["yes_no", ["yes", "no"], false], ["short_answer", [], true]], "the form as the hub keeps it");

          await openGroup(page);
          const [one, card] = [asking(page, form.text), cardOf(page, form.text)];
          await expect(card).toBeVisible();
          await eventually(async () => {
            const at = await placed(one);
            assert(at.height > at.room && at.scrolled > 0, `the form is taller than the conversation, which has something above it: ${JSON.stringify(at)}`);
            assert(Math.abs(at.top) <= 24, `the conversation opens ${Math.round(at.top)} px from the first line of the form`);
          });
          await expect(one.locator("header")).toContainText(asker.name);
          await expect(one.locator("header")).toContainText("問你");
          await expect(one.getByRole("group", { name: `${asker.name} 的問題`, exact: true }).locator(".tag").first()).toHaveText("等你回覆");
          await expect(card.getByText(form.text, { exact: true })).toBeVisible();
          await expect(card).toContainText(`這是一個 agent（${asker.name}）問的，不是雁書平台問的。這個群組的使用者都看得到你的回覆。`);
          await expect(card.getByText("不是雁書平台問的")).toHaveCount(1);
          await expect(card.locator("legend")).toContainText(ONE);
          await expect(card.locator("legend")).toContainText("用哪個資料庫？");
          await expect(card.getByText(details, { exact: true })).toBeVisible();
          equal([await card.locator("b").count(), await card.getByRole("link").allTextContents()], [0, ["https://example.com/settings"]], "no HTML of the agent's text, and of its address a link that says where it leads");
          await offers(card, "radio", ["PostgreSQL", "SQLite", "都不是，看我寫的"]);
          await expect(choice(card, "PostgreSQL")).toHaveAccessibleDescription("這裡已經有。");
          await expect(words(card)).toHaveAccessibleName("自己寫，或補充說明");
          await expect(words(card)).toHaveAccessibleDescription("不要在這裡寫密碼、金鑰或驗證碼。");
          await expect(card.getByText("不要在這裡寫密碼、金鑰或驗證碼。")).toBeVisible();
          await expect(button(card, "下一題")).toBeVisible();
          await expect(button(card, "上一題")).toHaveCount(0);

          equal((await ana.web.get("/todo")).questions.length, before + 1, "open questions in the to-do: a form is one");
          await expect(rail(page).locator(".badge.count")).toBeVisible();
          await expect(groupLine(page)).toContainText(`${asker.name}：${form.text}（4 題）`);
          await expect(list(page).getByRole("link", { name: /待辦/ })).toContainText(`${asker.name} 問：${form.text}（4 題）`);

          // A hit of the search stands in the middle; one that has no room there begins at its first line.
          await signInAs(page, ana, `/search?${new URLSearchParams({ q: form.text })}`);
          await main(page).getByRole("list", { name: "搜尋結果" }).getByRole("link").first().click();
          await expect(card).toBeVisible();
          await eventually(async () => {
            const at = await placed(one);
            assert(at.height > at.room && Math.abs(at.top) <= 24, `from the search the form begins at its first line: ${JSON.stringify(at)}`);
          });
        } finally {
          await page.setViewportSize(DESKTOP.viewport);
        }
      },
    },
    {
      id: "4.11",
      name: "Through the questions with 下一題 and 上一題: nothing is forced or lost, a double click passes one, and the form holds still while others write",
      async fn(page) {
        await page.setViewportSize(LOW);
        try {
          const form = await askForm("4.11");
          await openGroup(page);
          const card = cardOf(page, form.text);
          const [next, back] = [button(card, "下一題"), button(card, "上一題")];
          await expect(card.locator("legend")).toContainText(ONE);
          await choice(card, "PostgreSQL").check();
          // Down to the button. Now the end is in view, and everything so far counts as read.
          await page.mouse.wheel(0, 3000);
          await eventually(async () => assert((await placed(next)).toEnd < 2, "the end of the conversation is in view"));
          await eventually(async () => equal(await unread(), 0, "unread with the end in view"));
          const still = await placed(next);
          for (const no of [1, 2, 3]) await tester.send(`Build ${no} is green ${s.tag}`, "all", group.id);
          await expect(main(page).getByRole("button", { name: "3 則新訊息" })).toBeVisible();
          await sleep(500);
          equal(Math.round((await placed(next)).top), Math.round(still.top), "where 下一題 stands after three messages of another agent");
          equal(await unread(), 3, "unread: nobody saw them");

          await next.click();
          await begins(card, TWO, "先跑哪些檢查？");
          await expect(card).toContainText("可以選好幾個");
          await offers(card, "checkbox", ["單元測試", "瀏覽器測試", "壓力測試"]);
          // Nothing entered: it goes on. Two clicks at once pass one question. Not by the mouse: the next step is of another
          // height, and the second click would fall beside the button.
          await expect(next).toBeEnabled(); // rested from the step before
          await next.evaluate((one) => (one.click(), one.click()));
          await begins(card, THREE, "今晚部署嗎？");
          await expect(card.getByRole("alert")).toHaveCount(0);
          await offers(card, "radio", ["是", "否", "都不是，看我寫的"]);
          await back.click();
          await begins(card, TWO, "先跑哪些檢查？");
          await choice(card, "單元測試").check();
          await choice(card, "壓力測試").check();
          await words(card).fill("壓力測試只在晚上跑");
          await back.click();
          await begins(card, ONE, "用哪個資料庫？");
          await expect(choice(card, "PostgreSQL")).toBeChecked();
          await next.click();
          await begins(card, TWO, "先跑哪些檢查？");
          equal(await Promise.all(["單元測試", "瀏覽器測試", "壓力測試"].map((name) => choice(card, name).isChecked())), [true, false, true], "what was picked, after going back and forth");
          await expect(words(card)).toHaveValue("壓力測試只在晚上跑");
          await next.click();
          await next.click();
          await begins(card, FOUR, "用哪個 port？");
          await expect(card.locator("legend")).toContainText("選填");
          await expect(words(card)).toHaveAccessibleName("你的回答");
          await expect(card.getByRole("radio")).toHaveCount(0);
          await expect(next).toHaveCount(0);
          await expect(button(card, "檢查答案")).toBeVisible();
          equal((await questionOf(form.id)).status, "open", "the form: nothing of it was sent");
        } finally {
          await page.setViewportSize(DESKTOP.viewport);
        }
      },
    },
    {
      id: "4.12",
      name: "Review and send: what is missing is named and found, then the answers go once, whole, and the agent's wait ends with them",
      async fn(page) {
        const form = await askForm("4.12");
        await openGroup(page);
        const card = cardOf(page, form.text);
        const next = button(card, "下一題");
        const title = card.locator("[tabindex='-1']").filter({ hasText: "送出前，檢查你的答案" });
        const sent = sendsOf(page, form.id);
        const held = asker.wait({ timeout: 80_000 });
        held.catch(() => {}); // told below, when it is awaited
        await choice(card, "SQLite").check();
        await words(card).fill("先用就好");
        for (let step = 0; step < 3; step++) await next.click();
        await button(card, "檢查答案").click();
        await expect(title).toBeFocused();
        equal(
          await rows(card),
          [["1. 用哪個資料庫？", "SQLite", "先用就好"], ["2. 先跑哪些檢查？", "還沒回答"], ["3. 今晚部署嗎？", "還沒回答"], ["4. 用哪個 port？", "沒有回答"]],
          "the review",
        );
        for (const name of ["修改第 1 題：用哪個資料庫？", "回覆第 2 題：先跑哪些檢查？", "回覆第 3 題：今晚部署嗎？", "修改第 4 題：用哪個 port？"]) {
          await expect(button(card, name)).toHaveAttribute("title", name);
        }
        await expect(card).toContainText("還沒送出：在你按「送出答案」之前，答案只留在這個分頁。");

        await button(card, "送出答案").click();
        await expect(card.getByRole("alert")).toHaveText("還有 2 題沒回答：第 2 題、第 3 題。");
        const second = button(card, "回覆第 2 題：先跑哪些檢查？");
        await expect(second).toBeFocused();
        equal([sent, (await questionOf(form.id)).status], [[], "open"], "what was sent with two answers missing");
        await second.click();
        await begins(card, TWO, "先跑哪些檢查？", { edge: false });
        // Picked from below upwards: the agent gets them in the order it asked.
        await choice(card, "壓力測試").check();
        await choice(card, "單元測試").check();
        await button(card, "回到檢查").click();
        await expect(title).toBeFocused();
        await button(card, "回覆第 3 題：今晚部署嗎？").click();
        await choice(card, "是").check();
        await button(card, "回到檢查").click();
        await expect(button(card, "修改第 3 題：今晚部署嗎？")).toBeVisible();
        await expect(card.getByRole("alert")).toHaveCount(0);

        const answered = page.waitForResponse((response) => response.url().endsWith(`/api/questions/${form.id}/answer`));
        await button(card, "送出答案").click();
        equal((await answered).status(), 204, "POST /questions/{id}/answer");
        await expect(card.locator(".tag").first()).toHaveText("已在平台回答");
        equal(
          sent,
          [{ answers: [{ picked: ["SQLite"], own_words: "先用就好" }, { picked: ["單元測試", "壓力測試"], own_words: null }, { picked: ["yes"], own_words: null }, { picked: [], own_words: null }] }],
          "what the page sent, once",
        );
        await heard(page, `已回覆 ${asker.name}`);
        await expect(card.locator("summary")).toHaveText("看 4 題的答案");
        await expect(card.locator("details")).toHaveJSProperty("open", false);
        await expect(card.getByRole("button")).toHaveCount(0);
        const own = ownAnswer(page, form.text);
        await expect(own).toBeInViewport();
        equal(await rows(own), [["1. 用哪個資料庫？", "SQLite", "先用就好"], ["2. 先跑哪些檢查？", "單元測試、壓力測試"], ["3. 今晚部署嗎？", "是"], ["4. 用哪個 port？", "沒有回答"]], "the person's own message");
        await expect(groupLine(page)).toContainText(`你：回答了「${form.text}」`);

        const woke = await held;
        const answer = woke.messages.find((message) => message.kind === "answer");
        equal(
          answer.answers,
          [
            { number: 1, question: "用哪個資料庫？", picked: ["SQLite"], own_words: "先用就好" },
            { number: 2, question: "先跑哪些檢查？", picked: ["單元測試", "壓力測試"] },
            { number: 3, question: "今晚部署嗎？", picked: ["yes"] },
            { number: 4, question: "用哪個 port？", skipped: true },
          ],
          "the answers as the waiting agent got them",
        );
        equal(
          [answer.question_id, "text" in answer, answer.from.email, answer.from.is_your_user, answer.note, answer.your_question],
          [form.id, false, ana.email, true, NOTE, form.text],
          "the message around them",
        );
        // Said once, also after the page has read the question again.
        equal((await said(page)).filter((text) => text.includes(asker.name)), [`已回覆 ${asker.name}`], "announcements about the answer");
        equal((await ana.web.get("/todo")).questions.some((one) => one.id === form.id), false, "the form still waits in the to-do");
      },
    },
    {
      id: "4.13",
      name: "Single templates: a tap sends nothing; 同意 / 不同意 also for an agent's 核准 / 拒絕; two picks; own words instead of a choice",
      async fn(page) {
        await clean(asker, ana);
        await openGroup(page);
        const answer = (card) => button(card, `回覆 ${asker.name}`);

        // yes_no: the pick alone is no answer.
        const tonight = await askOne("今晚部署 1.4 嗎？", { template: "yes_no" });
        equal(tonight.print, `${tonight.text}\nA) 是\nB) 否\n\n在這裡用代號或自己的話回答，或到 ${BASE_URL}/todo 回答。`, "print of yes_no");
        let card = cardOf(page, tonight.text);
        const sent = sendsOf(page, tonight.id);
        await offers(card, "radio", ["是", "否", "都不是，看我寫的"]);
        await expect(card.getByText(tonight.text)).toHaveCount(1);
        await expect(card).toContainText(`這是一個 agent（${asker.name}）問的，不是雁書平台問的。`);
        await expect(answer(card)).toHaveText("回覆");
        await choice(card, "是").check();
        await sleep(700);
        equal([sent, (await questionOf(tonight.id)).status], [[], "open"], "what a tap on 是 sent");
        await words(card).fill("先通知 QA");
        await answer(card).click();
        await expect(card.locator(".tag").first()).toHaveText("已在平台回答");
        equal((await answersTo(asker, tonight.id)).answers, [{ number: 1, picked: ["yes"], own_words: "先通知 QA" }], "yes with a condition, as the agent got it");
        equal(await rows(ownAnswer(page, tonight.text)), [["是", "先通知 QA"]], "the person's own message");

        // agree_disagree, although the agent wrote the words of the page's own approvals.
        const plan = await askOne("計畫：先停寫舊表，再把資料複製過去。這樣可以嗎？", { template: "agree_disagree", options: ["核准", "拒絕"] });
        card = cardOf(page, plan.text);
        await offers(card, "radio", ["同意", "不同意", "都不是，看我寫的"]);
        await expect(card.getByText("這只是回答它的問題，不會核准平台上的任何申請。")).toBeVisible();
        await expect(words(card)).toHaveAccessibleName("不同意的理由，或補充說明");
        await choice(card, "不同意").check();
        await words(card).fill("舊表先留到一月底");
        await answer(card).click();
        await expect(card.locator(".answered")).toContainText("不同意");
        equal((await answersTo(asker, plan.id)).answers, [{ number: 1, picked: ["disagree"], own_words: "舊表先留到一月底" }], "disagree with a reason, as the agent got it");

        const checks = await askOne("先跑哪些檢查？", { template: "pick_several", options: ["單元測試", "瀏覽器測試", "壓力測試"] });
        card = cardOf(page, checks.text);
        await expect(card).toContainText("可以選好幾個");
        await offers(card, "checkbox", ["單元測試", "瀏覽器測試", "壓力測試"]);
        await choice(card, "瀏覽器測試").check();
        await choice(card, "單元測試").check();
        await answer(card).click();
        equal((await answersTo(asker, checks.id)).answers, [{ number: 1, picked: ["單元測試", "瀏覽器測試"] }], "two picks, as the agent got them");

        // The last radio button is no answer by itself; with words it is the way out of a pick.
        const way = await askOne("要用哪一種方式部署？", { template: "pick_one", options: ["藍綠部署", "原地更新"] });
        card = cardOf(page, way.text);
        await choice(card, "原地更新").check();
        await choice(card, "都不是，看我寫的").check();
        await expect(choice(card, "原地更新")).not.toBeChecked();
        await answer(card).click();
        await expect(card.getByRole("alert")).toHaveText("請在欄位裡寫下你的回答。");
        equal((await questionOf(way.id)).status, "open", "the question after 都不是 without a word");
        // Typed on right away: it goes into the field, picks nothing and sends nothing.
        await expect(words(card)).toBeFocused();
        await page.keyboard.type("not yet, please");
        await page.keyboard.press("Enter");
        await expect(words(card)).toHaveValue("not yet, please\n");
        await expect(choice(card, "都不是，看我寫的")).toBeChecked();
        equal((await questionOf(way.id)).status, "open", "the question after words with a space and Enter");
        await words(card).fill("先部署一半，隔天再換另一半");
        await answer(card).click();
        equal((await answersTo(asker, way.id)).answers, [{ number: 1, own_words: "先部署一半，隔天再換另一半" }], "own words only, as the agent got them");
      },
    },
    {
      id: "4.14",
      name: "Half filled in the to-do, it is the same in the conversation and back, and after a reload; once sent nothing of it comes back",
      async fn(page) {
        const form = await askForm("4.14");
        await signInAs(page, ana, "/todo");
        const item = todoItem(page, form.text);
        await expect(item).toContainText(`在「${group.name}」`);
        await choice(item, "SQLite").check();
        await words(item).fill("先用就好");
        await button(item, "下一題").click();
        await choice(item, "瀏覽器測試").check();

        await item.getByRole("link", { name: `在對話中查看 ${asker.name} 的問題` }).click();
        await expect(page).toHaveURL(new RegExp(`/g/${group.id}$`));
        const card = cardOf(page, form.text);
        await expect(card.locator("legend")).toContainText(TWO);
        await expect(choice(card, "瀏覽器測試")).toBeChecked();
        await button(card, "上一題").click();
        await expect(choice(card, "SQLite")).toBeChecked();
        await expect(words(card)).toHaveValue("先用就好");
        await page.goBack();
        await expect(page).toHaveURL(/\/todo$/);
        await expect(item.locator("legend")).toContainText(ONE);
        await expect(choice(item, "SQLite")).toBeChecked();
        await button(item, "下一題").click();

        // A phone drops a tab in the background; a reload is the same to the page.
        await page.reload();
        await settled(page);
        await expect(item.locator("legend")).toContainText(TWO);
        await expect(choice(item, "瀏覽器測試")).toBeChecked();
        equal((await questionOf(form.id)).status, "open", "the form: what is half filled never leaves the tab");
        await button(item, "下一題").click();
        await choice(item, "否").check();
        await button(item, "下一題").click();
        await words(item).fill("8443");
        await button(item, "檢查答案").click();
        equal((await rows(item)).map((lines) => lines.slice(1)), [["SQLite", "先用就好"], ["瀏覽器測試"], ["否"], ["8443"]], "the review, with what was entered before the reload");
        await button(item, "送出答案").click();
        await expect(inTodo(page).locator('p[role="status"]')).toHaveText(`已回覆 ${asker.name}。`);
        await expect(item).toHaveCount(0);
        equal(
          (await answersTo(asker, form.id)).answers.map(({ picked, own_words }) => [picked ?? null, own_words ?? null]),
          [[["SQLite"], "先用就好"], [["瀏覽器測試"], null], [["no"], null], [null, "8443"]],
          "the answers as the agent got them",
        );

        await page.reload();
        await settled(page);
        await expect(item).toHaveCount(0);
        await openGroup(page);
        await expect(card.locator(".tag").first()).toHaveText("已在平台回答");
        await expect(card.getByRole("alert")).toHaveCount(0);
        equal(await page.evaluate((id) => (sessionStorage.getItem("anser.drafts") ?? "").includes(id), form.id), false, "the tab still keeps something of it");
      },
    },
    {
      id: "4.15",
      name: "The terminal is first: everything entered stays to be copied, the reported answers stand open below, with the choices beside unread letters",
      async fn(page) {
        const form = await askForm("4.15");
        await openGroup(page);
        const card = cardOf(page, form.text);
        await choice(card, "PostgreSQL").check();
        await words(card).fill("資料已經在那裡");
        await button(card, "下一題").click();
        await choice(card, "單元測試").check();

        // As people type it; the hub reads what it can and says how.
        const done = await asker.tool("resolve_question", { question_id: form.id, answers: ["1 B，先用就好", "B 或 A 都可以", "好", ""] });
        equal(
          [done.status, done.answers],
          [
            "answered",
            [
              { number: 1, question: "用哪個資料庫？", picked: ["SQLite"], own_words: "先用就好" },
              { number: 2, question: "先跑哪些檢查？", own_words: "B 或 A 都可以" },
              { number: 3, question: "今晚部署嗎？", picked: ["yes"] },
              { number: 4, question: "用哪個 port？", skipped: true },
            ],
          ],
          "what resolve_question answered",
        );
        const lost = card.getByRole("alert");
        await expect(lost).toContainText("這個問題剛剛已在 CLI 回答。你寫的內容沒有送出。");
        const entered = ["1. 用哪個資料庫？", "PostgreSQL", "資料已經在那裡", "2. 先跑哪些檢查？", "單元測試"];
        for (const line of entered) await expect(lost).toContainText(line);
        await lost.getByRole("button", { name: "複製你寫的內容" }).click();
        equal((await clipboard(page)).split("\n").filter(Boolean), entered, "the clipboard");

        await expect(card.locator(".tag").first()).toHaveText("已在 CLI 回答");
        await expect(card.locator("summary")).toHaveText("看 4 題的答案");
        await expect(card.locator("details")).toHaveJSProperty("open", true);
        await lost.getByRole("button", { name: "知道了" }).click();
        await expect(card.getByRole("alert")).toHaveCount(0);
        await expect(card.locator("details")).toHaveJSProperty("open", true);
        await expect(card.locator("details")).toContainText(`${asker.name} 回報的 CLI 回答`);
        equal(
          await rows(card),
          [["1. 用哪個資料庫？", "SQLite", "先用就好"], ["2. 先跑哪些檢查？", "B 或 A 都可以", "選項：A) 單元測試、B) 瀏覽器測試、C) 壓力測試"], ["3. 今晚部署嗎？", "是"], ["4. 用哪個 port？", "沒有回答"]],
          "the answers that count",
        );
        // The person sent nothing: no message of theirs, and the web comes second.
        await expect(ownAnswer(page, form.text)).toHaveCount(0);
        const late = await ana.web.refused("POST", `/questions/${form.id}/answer`, { answers: [{ picked: ["PostgreSQL"], own_words: null }, { picked: [], own_words: null }, { picked: [], own_words: null }, { picked: [], own_words: null }] });
        equal([late.status, late.code, late.body.error.answered_via, late.body.error.answer], [409, "QUESTION_CLOSED", "cli", null], "a web answer after the CLI one, incomplete at that");

        // Half filled on the to-do the same is said there: once, by the card, with the answers that count.
        const next = await askForm("4.15 b");
        await signInAs(page, ana, "/todo");
        const item = todoItem(page, next.text);
        await choice(item, "PostgreSQL").check();
        await asker.tool("resolve_question", { question_id: next.id, answers: ["B", "A", "好", ""] });
        await expect(item.getByRole("alert")).toContainText("這個問題剛剛已在 CLI 回答。你寫的內容沒有送出。");
        await expect(item.locator(".tag").first()).toHaveText("已在 CLI 回答");
        await expect(item.locator("details")).toContainText("SQLite");
        await expect(inTodo(page).locator('p[role="status"]')).toHaveText("");
      },
    },
    {
      id: "4.16",
      name: "Two tabs of one person: the first send counts, the other tab keeps its own entries and shows the answers; the agent gets one",
      async fn(page, context) {
        const form = await askForm("4.16");
        await openGroup(page);
        const tab = await context.newPage();
        watch(tab);
        try {
          await tab.goto(`${BASE_URL}/g/${group.id}`, { waitUntil: "domcontentloaded" });
          await settled(tab);
          const there = cardOf(tab, form.text);
          await choice(there, "PostgreSQL").check();
          await words(there).fill("資料已經在那裡");
          await page.bringToFront();
          const card = cardOf(page, form.text);
          await expect(card.locator("legend")).toContainText(ONE);
          await expect(choice(card, "PostgreSQL")).not.toBeChecked();
          await choice(card, "SQLite").check();
          await button(card, "下一題").click();
          await choice(card, "單元測試").check();
          await button(card, "下一題").click();
          await choice(card, "否").check();
          await button(card, "下一題").click();
          await button(card, "檢查答案").click();
          await button(card, "送出答案").click();
          await expect(card.locator(".tag").first()).toHaveText("已在平台回答");

          const lost = there.getByRole("alert");
          await expect(lost).toContainText("這個問題剛剛已在平台回答。你寫的內容沒有送出。");
          for (const line of ["1. 用哪個資料庫？", "PostgreSQL", "資料已經在那裡"]) await expect(lost).toContainText(line);
          await expect(there.locator("details")).toHaveJSProperty("open", true);
          equal((await rows(there)).map((lines) => lines.slice(1)), [["SQLite"], ["單元測試"], ["否"], ["沒有回答"]], "the answers that count, in the other tab");
          equal(tab.problems, [], "what the other tab reported");

          const got = await answersTo(asker, form.id);
          equal([got.answers[0].picked, got.answers[2].picked], [["SQLite"], ["no"]], "the answers as the agent got them");
          assert(await asker.absent((message) => message.kind === "answer" && message.question_id === form.id && message.no !== got.no), "the agent got a second answer");
        } finally {
          await tab.close();
        }
      },
    },
    {
      id: "4.17",
      name: "A colleague reads the questions with their choices and cannot answer; withdrawn, the form stays readable",
      async fn(page) {
        const form = await askForm("4.17");
        await openGroup(page, ben);
        const card = cardOf(page, form.text);
        await expect(asking(page, form.text).locator("header")).toContainText(`問 ${ana.name}`);
        await expect(card.locator(".tag").first()).toHaveText(`等 ${ana.name} 回覆`);
        await expect(card.locator("summary")).toHaveText("看 4 個問題");
        await expect(card.locator("details")).toHaveJSProperty("open", false);
        await expect(card).not.toContainText("不是雁書平台問的"); // said to whoever can answer
        const asks = [["1. 用哪個資料庫？", "A) PostgreSQL、B) SQLite"], ["2. 先跑哪些檢查？", "A) 單元測試、B) 瀏覽器測試、C) 壓力測試"], ["3. 今晚部署嗎？", "A) 是、B) 否"], ["4. 用哪個 port？"]];
        equal(await unfolded(card), asks, "the questions, for a colleague");
        for (const role of ["radio", "checkbox", "textbox", "button"]) await expect(card.getByRole(role)).toHaveCount(0);
        equal((await ben.web.get("/todo")).questions.some((one) => one.id === form.id), false, "the form is in the colleague's to-do");
        const all = [{ picked: ["SQLite"], own_words: null }, { picked: ["單元測試"], own_words: null }, { picked: ["yes"], own_words: null }, { picked: [], own_words: null }];
        equal((await ben.web.refused("POST", `/questions/${form.id}/answer`, { answers: all })).code, "QUESTION_NOT_FOUND", "the colleague's answers through the API");
        equal((await questionOf(form.id)).status, "open", "the form afterwards");

        equal((await asker.tool("resolve_question", { question_id: form.id, withdrawn: true })).status, "withdrawn", "what resolve_question answered");
        await expect(card.locator(".tag").first()).toHaveText("已撤回");
        equal(await unfolded(card), asks, "the questions of a form that was withdrawn");
        const late = await ana.web.refused("POST", `/questions/${form.id}/answer`, { answers: all });
        equal([late.status, late.code, late.body.error.status], [409, "QUESTION_CLOSED", "withdrawn"], "a web answer to a withdrawn form");
        equal((await ana.web.get("/todo")).questions.some((one) => one.id === form.id), false, "the form still waits in the to-do");
      },
    },
    {
      id: "4.18",
      name: "What an agent asks is shown formatted, its choices as typed; the answer it gets is the choice as typed",
      async fn(page) {
        await clean(asker, ana);
        const text = `要刪掉 \`orders_v1\` 嗎？ ${s.tag}\n\n- **沒有**任何查詢\n- 有備份`;
        const asked = await asker.tool("ask_user", { text, group: group.id, options: ["**刪掉**", "先留著"] });
        await openGroup(page);
        const card = cardOf(page, `要刪掉 orders_v1 嗎？ ${s.tag}`);
        await expect(card.locator(".text code")).toHaveText("orders_v1");
        await expect(card.locator(".text").getByRole("listitem")).toHaveText(["• 沒有任何查詢", "• 有備份"]);
        await card.getByRole("button", { name: "**刪掉**" }).click();
        await expect(main(page).locator("article.mine").last().locator(".text")).toHaveText("**刪掉**");
        const answer = await asker.receive((message) => message.kind === "answer" && message.question_id === asked.question_id);
        equal(answer.text, "**刪掉**", "the answer as the agent got it");
        equal((await questionOf(asked.question_id)).text, text, "the question in the API");

        // The heading of a form without its marks, what explains it formatted.
        const form = await asker.tool("ask_user", { text: `可以**重啟**[測試資料庫](https://db.example.net/7)嗎？ ${s.tag}\n大約 \`2\` 分鐘。`, group: group.id, template: "agree_disagree" });
        const second = cardOf(page, `可以重啟測試資料庫 (https://db.example.net/7)嗎？ ${s.tag}`);
        await expect(second.locator(".ask")).toHaveText(`可以重啟測試資料庫 (https://db.example.net/7)嗎？ ${s.tag}`);
        await expect(second.locator(".ask").getByRole("link")).toHaveAttribute("href", "https://db.example.net/7");
        await expect(second.locator(".details code")).toHaveText("2");
        await asker.tool("resolve_question", { question_id: form.question_id, withdrawn: true });
      },
    },
  ],
};
