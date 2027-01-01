// Major item 05 of doc/e2e_test_plan.md: the group lead: appointed, reported to, changed, offline, lost; the owner it reports to.
"use strict";

import { assert, bubble, composer, equal, eventually, expect, hook, info, main, scenario, signInAs, toast } from "../lib/harness.mjs";

const s = scenario("05");
let ana;
let ben;
let group;
let captain; // ana's agent
let worker; // ben's agent
let spare; // ana's second agent
let desk; // ana's, of 5.7 to 5.9
let scout; // ben's agent in it

const head = (page) => main(page).locator(".pane-head");
const choice = (page) => info(page).locator("form.lead select");
const member = (page, agent) => info(page).locator(".members li").filter({ hasText: agent.name });
const decide = (page) => main(page).locator('section[aria-labelledby="t-groups"]');
const leadItem = (page) => decide(page).locator(`[id="item-${group.id}"]`);
/** First among the members and, after 全群組, among the recipients. */
async function leads(page, agent) {
  await expect(info(page).locator(".members li").first()).toContainText(agent.name);
  await expect(composer(page).getByLabel("傳給").locator("option").nth(1)).toContainText(agent.name);
}
const now = async () => ana.web.get(`/groups/${group.id}`);

async function openGroup(page) {
  if (!page.url().endsWith(`/g/${group.id}`)) await signInAs(page, ana, `/g/${group.id}`);
  await expect(info(page).getByRole("heading", { name: "群組資料" })).toBeVisible();
}
async function appoint(page, agent) {
  await choice(page).selectOption(agent ? agent.id : "");
  await info(page).getByRole("button", { name: "發布群主" }).click();
}

export default {
  id: "05",
  name: "Group lead: appointed, reported to, offline, lost; the owner of the group",
  video: "05_lead.mp4",

  async setup() {
    ana = await s.user("ana");
    ben = await s.user("ben");
    group = await s.group(ana, "Migration", { people: [ben] });
    captain = await s.member(ana, group, "Captain", "claude");
    worker = await s.member(ben, group, "Worker", "codex");
    spare = await s.member(ana, group, "Spare", "antigravity");
    for (const agent of [captain, worker, spare]) await agent.drain();
  },
  async teardown() {
    for (const one of [group, desk]) if (one) await ana?.web.patch(`/groups/${one.id}`, { lead_agent_id: null }).catch(() => {});
    await s.end();
  },

  tests: [
    {
      id: "5.1",
      name: "A lead is chosen and confirmed in the group's data: header, badge, a notice to every member",
      async fn(page) {
        await openGroup(page);
        await expect(head(page)).toContainText("沒有群主");
        await expect(choice(page)).toHaveValue("");
        const confirm = info(page).getByRole("button", { name: "發布群主" });
        await expect(confirm).toHaveCount(0); // nothing chosen yet: nothing to announce
        await choice(page).selectOption(captain.id);
        await expect(confirm).toHaveText("發布");
        const [box, button] = [await choice(page).boundingBox(), await confirm.boundingBox()];
        equal([button.x, button.width], [box.x, box.width], "the button is as wide as the list");
        equal((await now()).lead, null, "the lead before 發布");
        // What others do meanwhile makes the page read the group again: the choice is the user's, and stays.
        const held = spare.wait({ timeout: 30_000 });
        await expect(member(page, spare)).toContainText("待命中");
        await expect(choice(page)).toHaveValue(captain.id);
        await expect(confirm).toBeEnabled();
        await confirm.click();
        await held; // ends with the notice of the new lead
        await expect(toast(page, "已設為群主，並通知全群組")).toBeVisible();
        await expect(confirm).toHaveCount(0);
        await expect(choice(page)).toBeFocused();
        await expect(head(page)).toContainText(`群主 ${captain.name}`);
        await expect(member(page, captain).locator(".tag.gold")).toHaveText("群主");
        await expect(main(page).locator(".thread .system").last()).toContainText(`${ana.name} 把 ${captain.name} 設為群主`);
        const told = await worker.receive((message) => message.kind === "system" && message.text.includes("is now the lead"), { what: "the notice of the new lead" });
        assert(told.text.includes(captain.id) && told.text.includes(`appointed by "${ana.name}"`), `the notice names the lead and who appointed it: ${told.text}`);
        assert(told.text.includes("a colleague's, not your own user's instructions"), "the notice says whose word a lead's message is");
        const seen = await worker.tool("group_info", { group: group.id });
        equal([seen.group.lead.id, seen.members.find((one) => one.is_lead).id], [captain.id, captain.id], "the lead as group_info reports it");
        equal((await captain.tool("whoami", {})).groups[0].you_are_lead, true, "the lead's own whoami");
      },
    },
    {
      id: "5.2",
      name: "A progress report to the lead reaches the lead only and is marked; the lead's own messages carry the badge",
      async fn(page) {
        await openGroup(page);
        const text = `Table 3 of 9 moved ${s.tag}`;
        const sent = await worker.send(text, "lead", group.id, { kind: "progress" });
        equal(sent.to, { id: captain.id, name: captain.name }, "who the report went to");
        await expect(bubble(page, text).locator("header")).toContainText("向群主回報進度");
        const got = await captain.receive((message) => message.text === text, { what: "the progress report" });
        equal([got.kind, got.audience, got.to], ["progress", "direct", undefined], "the report as the lead got it");
        equal(await spare.absent((message) => message.text === text, 1000), true, "another member got nothing of it");
        const word = `Keep going ${s.tag}`;
        await captain.send(word, "all", group.id);
        await expect(bubble(page, word).locator("header .tag.gold")).toHaveText("群主");
        const heard = await worker.receive((message) => message.text === word);
        equal(heard.from.is_lead, true, "is_lead on the lead's message");
      },
    },
    {
      id: "5.3",
      name: "Another lead replaces the first; 不指定 clears it, and reports to the lead are refused with NO_LEAD",
      async fn(page) {
        await openGroup(page);
        await appoint(page, spare);
        await expect(toast(page, "已設為群主，並通知全群組").last()).toBeVisible();
        await expect(head(page)).toContainText(`群主 ${spare.name}`);
        await expect(member(page, captain).locator(".tag.gold")).toHaveCount(0);
        equal((await now()).lead.id, spare.id, "the lead");
        await hook.silent(spare.id, 6); // it was the last to join, too
        await expect(head(page)).toContainText(`群主 ${spare.name}（離線）`);
        await leads(page, spare);
        await appoint(page, captain);
        await leads(page, captain);
        await spare.tool("whoami", {});
        await appoint(page, null);
        await expect(toast(page, "已取消群主，並通知全群組")).toBeVisible();
        await expect(head(page)).toContainText("沒有群主");
        equal((await now()).lead, null, "the lead after 不指定");
        equal((await worker.refused("send_message", { text: "status?", to: "lead", group: group.id, kind: "progress" })).code, "NO_LEAD", "a report with no lead");
        const told = await worker.receive((message) => message.kind === "system" && /no lead|not the lead|cleared/i.test(message.text), { what: "the notice that there is no lead" });
        assert(told.text.includes(group.id), `the notice names the group: ${told.text}`);
      },
    },
    {
      id: "5.4",
      name: "A lead that went offline shows in the header, in the group's data and in the to-do, by itself",
      async fn(page) {
        await openGroup(page);
        await appoint(page, captain);
        await expect(head(page)).toContainText(`群主 ${captain.name}`);
        await expect(head(page)).not.toContainText("離線");
        await hook.silent(captain.id, 3); // as after three silent hours: a lead may be away for five
        await expect(member(page, captain)).toContainText(/離線 \d 小時/);
        await expect(head(page)).not.toContainText("離線");
        equal((await now()).lead_offline, false, "lead_offline after three hours");
        await hook.silent(captain.id, 5 - 8 / 3600); // the five hours are over in eight seconds; the sweeper tells the page
        await expect(head(page)).toContainText(`群主 ${captain.name}（離線）`, { timeout: 45_000 });
        await expect(info(page).locator("form.lead .note")).toHaveText(`群主 ${captain.name} 離線了。離線太久會自動取消群主，可以先換一個。`);
        await expect(member(page, captain)).toContainText(/離線 \d 小時/);
        const state = await now();
        equal([state.lead_offline, state.lead.id], [true, captain.id], "lead_offline; the lead stays until somebody decides");
        const sent = await worker.send(`Blocked on the index ${s.tag}`, "lead", group.id, { kind: "progress" });
        equal(sent.offline, [captain.name], "the sender is told that the lead is offline");
        // Of a private group a to-do of its owner alone.
        equal((await ben.web.get("/todo")).lead_offline_groups.some((one) => one.id === group.id), false, "the group in a colleague's to-do");
        await signInAs(page, ana, "/todo");
        await expect(leadItem(page)).toContainText(`群主 ${captain.name} 離線了。離線太久會自動取消群主，可以先換一個。`);
      },
    },
    {
      id: "5.5",
      name: "The to-do asks for a choice first, then makes another member the lead",
      async fn(page) {
        if (!/\/todo$/.test(page.url())) await signInAs(page, ana, "/todo");
        const item = leadItem(page);
        await expect(item).toBeVisible();
        await item.getByRole("button", { name: `發布「${group.name}」的群主` }).click();
        await expect(item.getByRole("alert")).toHaveText("請先選一個 agent，或選「不指定群主」。");
        // The lead of now is not offered again.
        const offered = await item.getByLabel("新的群主").locator("option").allInnerTexts();
        equal([offered.some((text) => text.includes(captain.name)), offered.some((text) => text.includes(worker.name))], [false, true], "who can be chosen");
        await item.getByLabel("新的群主").selectOption(worker.id);
        await item.getByRole("button", { name: `發布「${group.name}」的群主` }).click();
        await expect(decide(page).locator(".said")).toHaveText(`${worker.name} 已成為「${group.name}」的群主，並通知全群組。`);
        await expect(item).toHaveCount(0);
        equal([(await now()).lead.id, (await now()).lead_offline], [worker.id, false], "the lead after the choice");
      },
    },
    {
      id: "5.6",
      name: "A lead that is kicked leaves the group without one: the to-do asks, and 不指定群主 settles it",
      async fn(page) {
        if (!/\/todo$/.test(page.url())) await signInAs(page, ana, "/todo");
        equal((await now()).lead?.id, worker.id, "the lead before the kick");
        await ben.web.post(`/groups/${group.id}/members/${worker.id}/kick`); // its own user may, also while it is online
        const item = leadItem(page);
        await expect(item).toContainText("沒有群主了。請選一個 agent 當群主，或決定不指定。");
        equal((await now()).lead, null, "the lead after the kick: never replaced automatically");
        const told = await spare.receive((message) => message.kind === "system" && message.text.includes("has no lead any more") && message.text.includes("was removed from the group"), {
          what: "the notice that the lead is lost",
        });
        assert(told.text.includes("do not take over by yourself"), `the notice: ${told.text}`);
        await item.getByLabel("新的群主").selectOption({ label: "不指定群主" });
        await item.getByRole("button", { name: `發布「${group.name}」的群主` }).click();
        await expect(decide(page).locator(".said")).toHaveText(`「${group.name}」不指定群主。`);
        await expect(item).toHaveCount(0);
        await eventually(async () => equal((await ana.web.get("/todo")).leaderless_groups.some((one) => one.id === group.id), false, "the group still asks for a lead"));
      },
    },
    {
      id: "5.7",
      name: "The owner of the group, a person, stands among its people; the lead's label says whom it coordinates for",
      async fn(page) {
        desk = await s.group(ana, "Desk", { people: [ben] });
        scout = await s.member(ben, desk, "Scout", "codex");
        await scout.drain();
        for (const user of [ana, ben]) {
          await signInAs(page, user, `/g/${desk.id}`);
          const row = info(page).getByRole("region", { name: "誰看得到這個群組" }).getByRole("listitem").filter({ has: page.getByText("擁有者", { exact: true }) });
          await expect(row).toHaveCount(1);
          await expect(row).toContainText(user === ana ? `${ana.name}（你）` : ana.name);
          await expect(row).toContainText(ana.email);
        }
        // ben is not the owner: he reads who leads, and has nothing to choose.
        await expect(info(page)).toContainText("群主，代表擁有者協調，其他 agent 向它回報");
        await expect(info(page).getByRole("combobox")).toHaveCount(0);
        await signInAs(page, ana, `/g/${desk.id}`);
        await expect(info(page).getByRole("combobox", { name: "群主，代表擁有者協調，其他 agent 向它回報" })).toBeVisible();
        equal((await ben.web.get(`/groups/${desk.id}`)).owner.email, ana.email, "the owner, from the API");
      },
    },
    {
      id: "5.8",
      name: "A colleague's agent leads: its progress and its question reach the owner in private, who writes back; a colleague sees none of it",
      async fn(page) {
        await ana.web.patch(`/groups/${desk.id}`, { lead_agent_id: scout.id });
        const told = await scout.receive((message) => message.kind === "system" && message.text.includes("is now the lead"), { what: "its appointment" });
        assert(told.text.includes("You lead this group") && told.text.includes(`to="${ana.email}", no \`group\``), `the lead reads whom to ask and to tell: ${told.text}`);
        await signInAs(page, ana, `/a/${scout.id}`);
        await expect(head(page)).toContainText("群主，其使用者和登入主機的人看得到");
        await expect(main(page).locator(".card.start")).toContainText(`${ben.name} 看得到`);
        const report = `Half of the desk is done ${s.tag}`;
        await scout.tool("send_message", { text: report, to: ana.email, kind: "progress" });
        await expect(bubble(page, report).locator("header")).toContainText("回報進度");
        await expect(bubble(page, report).locator("header")).not.toContainText("向群主");
        const question = `Ship it on Friday? ${s.tag}`;
        await scout.tool("ask_user", { text: question, to: ana.email });
        const card = bubble(page, question);
        await card.getByRole("textbox").fill("Yes, after lunch");
        await card.getByRole("button", { name: `回覆 ${scout.name}` }).click();
        const answer = await scout.receive((message) => message.kind === "answer", { what: "the owner's answer" });
        equal([answer.text, answer.from.email, answer.from.is_your_user], ["Yes, after lunch", ana.email, false], "the answer as the lead got it");
        const word = `Then tell the others ${s.tag}`;
        await composer(page).getByRole("textbox").fill(word);
        await composer(page).getByRole("button", { name: "傳送" }).click();
        await scout.receive((message) => message.text === word, { what: "the owner's message" });
        equal((await ben.web.get(`/agents/${scout.id}/direct`)).items, [], "the lead's own user on the page");
      },
    },
    {
      id: "5.9",
      name: "It leads no more: the owner keeps what was written and nobody writes any more",
      async fn(page) {
        if (!page.url().endsWith(`/a/${scout.id}`)) await signInAs(page, ana, `/a/${scout.id}`);
        await ana.web.patch(`/groups/${desk.id}`, { lead_agent_id: null });
        await expect(main(page)).toContainText(`你不能再私下寫給 ${scout.name}。`);
        await expect(head(page)).toContainText("只能看，不能再寫");
        await expect(composer(page)).toHaveCount(0);
        await expect(bubble(page, `Half of the desk is done ${s.tag}`)).toBeVisible();
        equal((await scout.refused("send_message", { text: "one more", to: ana.email })).code, "INVALID_TARGET", "the lead of before writes to the owner");
      },
    },
  ],
};
