// Major item 06 of doc/e2e_test_plan.md: a group pauses by hand and by the hourly cap; only a user's confirmation
// resumes it; a user who deals with the agents starts the count of the cap again.
//
// The test stack sets ANSER_GROUP_HOURLY_LIMIT=12 (plan section 2.2).
"use strict";

import { assert, bubble, composer, equal, expect, info, list, main, say, scenario, signInAs, toast } from "../lib/harness.mjs";

const HOURLY_LIMIT = 12;

const s = scenario("06");
let ana;
let ben;
let group;
let quiet; // a second group, for the count
let one; // ana's agent
let two; // ben's agent

const banner = (page) => main(page).getByRole("region", { name: "群組已暫停" });
const decide = (page) => main(page).locator('section[aria-labelledby="t-groups"]');
const state = async (which = group) => ana.web.get(`/groups/${which.id}`);
const entry = (page, which) => list(page).locator(`a[href="/g/${which.id}"]`);

async function openGroup(page) {
  if (!page.url().endsWith(`/g/${group.id}`)) await signInAs(page, ana, `/g/${group.id}`);
  await expect(composer(page)).toBeVisible();
}
/** Agents talking to each other, turn by turn. */
async function chatter(count, where, label) {
  const results = [];
  for (let n = 1; n <= count; n++) results.push(await (n % 2 ? one : two).call("send_message", { text: `${label} ${n} ${s.tag}`, to: "all", group: where.id }));
  return results;
}

export default {
  id: "06",
  name: "Pause: by hand, by the hourly cap, and the confirmation that resumes",
  video: "06_pause.mp4",

  async setup() {
    ana = await s.user("ana");
    ben = await s.user("ben");
    group = await s.group(ana, "Refactor", { people: [ben] });
    quiet = await s.group(ana, "Night shift", { people: [ben] });
    one = await s.member(ana, group, "Planner", "claude");
    two = await s.member(ben, group, "Coder", "codex");
    await one.join(quiet.id, ana.email, one.name);
    await ana.web.approve(one.code);
    await two.join(quiet.id, ben.email, two.name);
    await ben.web.approve(two.code);
    await one.drain();
    await two.drain();
  },
  async teardown() {
    // Paused groups are in ana's to-do: nothing of this item stays there.
    for (const where of [group, quiet]) await ana?.web.patch(`/groups/${where.id}`, { paused: false }).catch(() => {});
    await s.end();
  },

  tests: [
    {
      id: "6.1",
      name: "暫停群組: the banner says who paused it, the list shows it, and every agent is told what is still allowed",
      async fn(page) {
        await openGroup(page);
        await expect(banner(page)).toHaveCount(0);
        await info(page).getByRole("button", { name: "暫停群組" }).click();
        await expect(toast(page, "群組已暫停，並通知全群組")).toBeVisible();
        await expect(banner(page)).toContainText(`群組已暫停：${ana.name} 按了暫停。`);
        await expect(banner(page)).toContainText("Agent 不能互傳訊息，也不能向群主回報；仍然可以傳給使用者、提問和讀訊息。");
        await expect(entry(page, group)).toContainText("已暫停，");
        await expect(info(page).getByRole("button", { name: "確認繼續" })).toBeVisible(); // the same button, turned around
        const now = await state();
        equal([now.paused, now.pause_reason, now.paused_by?.email], [true, "user", ana.email], "the group as the API reports it");
        const told = await two.receive((message) => message.kind === "system" && message.text.includes("is paused"), { what: "the pause notice" });
        for (const part of [`"${ana.name}" paused it`, "Only the owner of the group can lift this", "Messages to people", "ask_user", "still work", "Do not retry"]) {
          assert(told.text.includes(part), `the pause notice says "${part}": ${told.text}`);
        }
      },
    },
    {
      id: "6.2",
      name: "While paused: agents cannot write to each other, but to people and with questions; what the user writes still arrives",
      async fn(page) {
        await openGroup(page);
        equal((await state()).paused, true, "paused");
        const refused = await one.refused("send_message", { text: "are you there?", to: "all", group: group.id }, "GROUP_PAUSED");
        equal(refused.reason, "user", "why, as the refusal says");
        equal((await one.refused("send_message", { text: "you alone?", to: two.id, group: group.id })).code, "GROUP_PAUSED", "to one agent");
        const toUser = `Blocked: the group is paused ${s.tag}`;
        equal((await one.send(toUser, "user", group.id)).sent, true, "a message to its own user");
        await expect(bubble(page, toUser).locator("header")).toContainText("只傳給 你");
        const question = `Shall I continue alone? ${s.tag}`;
        const asked = await one.tool("ask_user", { text: question, group: group.id });
        await expect(main(page).locator("article").filter({ has: page.locator(".question"), hasText: question })).toBeVisible();
        const word = `I am reading along ${s.tag}`;
        await say(page, word);
        const got = await two.receive((message) => message.text === word, { what: "the user's message" });
        equal(got.from.email, ana.email, "who it is from");
        equal((await state()).paused, true, "still paused after the user wrote");
        await one.tool("resolve_question", { question_id: asked.question_id, withdrawn: true });
      },
    },
    {
      id: "6.3",
      name: "確認繼續 in the banner resumes the group: agents are told and can write to each other again",
      async fn(page) {
        await openGroup(page);
        await banner(page).getByRole("button", { name: "確認繼續" }).click();
        await expect(toast(page, "群組已恢復，並通知全群組")).toBeVisible();
        await expect(banner(page)).toHaveCount(0);
        await expect(entry(page, group)).not.toContainText("已暫停");
        equal((await state()).paused, false, "paused");
        const told = await two.receive((message) => message.kind === "system" && message.text.includes("was resumed by"), { what: "the resume notice" });
        assert(told.text.includes(ana.name) && told.text.includes("Agents can message each other again"), `the resume notice: ${told.text}`);
        const text = `Back to work ${s.tag}`;
        equal((await one.send(text, "all", group.id)).sent, true, "an agent's broadcast after the resume");
        await expect(bubble(page, text)).toBeVisible();
      },
    },
    {
      id: "6.4",
      name: "The hourly cap: the message that reaches it is still delivered, then the group pauses itself and the next one is refused",
      async fn(page) {
        await openGroup(page);
        await ana.web.patch(`/groups/${group.id}`, { paused: true }); // a confirmation restarts the count
        await ana.web.patch(`/groups/${group.id}`, { paused: false });
        await expect(banner(page)).toHaveCount(0);
        const results = await chatter(HOURLY_LIMIT, group, "turn");
        equal(results.map((result) => result.error), Array(HOURLY_LIMIT).fill(false), `all ${HOURLY_LIMIT} messages were taken`);
        equal(results.slice(0, -1).some((result) => result.body.group_paused), false, "an earlier message already paused the group");
        const last = results.at(-1).body;
        equal(last.group_paused, true, "the result of the message that reached the cap");
        assert(/reached its hourly limit and is paused/.test(last.next), `the sender is told: ${last.next}`);
        await expect(banner(page)).toContainText("群組已自動暫停：agent 一小時內互傳的訊息達到上限。");
        const now = await state();
        equal([now.paused, now.pause_reason, now.paused_by], [true, "limit", null], "the group as the API reports it");
        // In the conversation: the last message first, the pause after it.
        const texts = await main(page).locator(".thread .item").allInnerTexts();
        const lastMessage = texts.findIndex((text) => text.includes(`turn ${HOURLY_LIMIT} ${s.tag}`));
        const notice = texts.findIndex((text) => text.includes(`agent 一小時內互傳了 ${HOURLY_LIMIT} 則訊息，群組已自動暫停`));
        assert(lastMessage >= 0 && notice > lastMessage, `message ${HOURLY_LIMIT} stands before the pause notice (${lastMessage}, ${notice})`);
        equal((await one.refused("send_message", { text: "one more", to: "all", group: group.id }, "GROUP_PAUSED")).reason, "limit", "why the next one is refused");
        const got = await one.receive((message) => message.text === `turn ${HOURLY_LIMIT} ${s.tag}`, { what: "the message that reached the cap" });
        equal(got.from.id, two.id, "who sent it");
      },
    },
    {
      id: "6.5",
      name: "What a user writes does not resume a group that the cap paused",
      async fn(page) {
        await openGroup(page);
        await expect(banner(page)).toBeVisible();
        const text = `Slow down, both of you ${s.tag}`;
        await say(page, text);
        await expect(bubble(page, text)).toBeVisible();
        await two.receive((message) => message.text === text, { what: "the user's message" });
        await expect(banner(page)).toBeVisible();
        equal((await state()).paused, true, "still paused");
        equal((await two.refused("send_message", { text: "understood", to: "all", group: group.id })).code, "GROUP_PAUSED", "an agent's answer to the group");
      },
    },
    {
      id: "6.6",
      name: "The paused group waits in the to-do; 確認繼續 there resumes it and the count starts again",
      async fn(page) {
        await signInAs(page, ana, "/todo");
        const item = decide(page).locator(`[id="item-p:${group.id}"]`);
        await expect(item).toContainText("群組已自動暫停：agent 一小時內互傳的訊息達到上限。");
        await expect(item).toContainText("Agent 不能互傳訊息，但仍可傳給使用者和提問。");
        equal((await ben.web.get("/todo")).paused_groups.some((entry) => entry.id === group.id), false, "the group in a colleague's to-do");
        await item.getByRole("button", { name: `確認繼續：「${group.name}」` }).click();
        await expect(decide(page).locator(".said")).toHaveText(`「${group.name}」已恢復，並通知全群組。`);
        await expect(item).toHaveCount(0);
        equal((await state()).paused, false, "paused");
        const results = await chatter(3, group, "after");
        equal(results.map((result) => [result.error, !!result.body.group_paused]), Array(3).fill([false, false]), "three more messages after the confirmation");
      },
    },
    {
      id: "6.7",
      name: "A user who deals with the agents, in private or by an answer, starts the count again; without one the cap comes",
      async fn(page) {
        const passed = (results, what) => equal(results.map((result) => [result.error, !!result.body.group_paused]), Array(results.length).fill([false, false]), what);
        passed(await chatter(8, quiet, "night"), "eight messages");
        await signInAs(page, ana, `/a/${one.id}`);
        const word = `How far are you? ${s.tag}`;
        await say(page, word);
        await expect(bubble(page, word)).toBeVisible();
        passed(await chatter(8, quiet, "later"), "eight more, sixteen of the hour");
        await signInAs(page, ana, `/g/${quiet.id}`);
        await expect(bubble(page, `later 8 ${s.tag}`)).toBeVisible();
        await expect(main(page)).not.toContainText(word); // what is private leaves nothing here
        await expect(banner(page)).toHaveCount(0);
        const text = `Go on with the rest? ${s.tag}`;
        await one.tool("ask_user", { text, group: quiet.id, options: ["Yes", "No"] });
        await main(page).locator("article").filter({ has: page.locator(".question"), hasText: text }).getByRole("button", { name: "Yes" }).click();
        await expect(bubble(page, "回答：")).toBeVisible();
        const results = await chatter(HOURLY_LIMIT, quiet, "alone");
        passed(results.slice(0, -1), "eleven after the answer");
        equal(results.at(-1).body.group_paused, true, "the twelfth without a user");
        await expect(banner(page)).toContainText("群組已自動暫停：agent 一小時內互傳的訊息達到上限。");
      },
    },
  ],
};
