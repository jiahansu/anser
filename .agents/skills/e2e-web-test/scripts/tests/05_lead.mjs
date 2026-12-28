// Major item 05 of doc/e2e_test_plan.md: the group lead: appointed, reported to, changed, offline, lost.
"use strict";

import { assert, bubble, equal, eventually, expect, hook, info, main, scenario, signInAs, toast } from "../lib/harness.mjs";

const s = scenario("05");
let ana;
let ben;
let group;
let captain; // ana's agent
let worker; // ben's agent
let spare; // ana's second agent

const head = (page) => main(page).locator(".pane-head");
const choice = (page) => info(page).locator("form.lead select");
const member = (page, agent) => info(page).locator(".members li").filter({ hasText: agent.name });
const decide = (page) => main(page).locator('section[aria-labelledby="t-groups"]');
const leadItem = (page) => decide(page).locator(`[id="item-${group.id}"]`);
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
  name: "Group lead: appointed, reported to, offline, lost",
  video: "05_lead.mp4",

  async setup() {
    ana = await s.user("ana");
    ben = await s.user("ben");
    group = await s.group(ana, "Migration");
    captain = await s.member(ana, group, "Captain", "claude");
    worker = await s.member(ben, group, "Worker", "codex");
    spare = await s.member(ana, group, "Spare", "antigravity");
    for (const agent of [captain, worker, spare]) await agent.drain();
  },
  async teardown() {
    await ana?.web.patch(`/groups/${group.id}`, { lead_agent_id: null }).catch(() => {});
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
        await expect(confirm).toBeDisabled(); // nothing chosen yet: nothing to announce
        await expect(confirm).toHaveText("發布");
        const [box, button] = [await choice(page).boundingBox(), await confirm.boundingBox()];
        equal([button.x, button.width], [box.x, box.width], "the button is as wide as the list");
        await choice(page).selectOption(captain.id);
        await expect(confirm).toBeEnabled();
        equal((await now()).lead, null, "the lead before 發布");
        // What others do meanwhile makes the page read the group again: the choice is the user's, and stays.
        const held = spare.wait({ timeout: 30_000 });
        await expect(member(page, spare)).toContainText("待命中");
        await expect(choice(page)).toHaveValue(captain.id);
        await expect(confirm).toBeEnabled();
        await confirm.click();
        await held; // ends with the notice of the new lead
        await expect(toast(page, "已設為群主，並通知全群組")).toBeVisible();
        await expect(head(page)).toContainText(`群主 ${captain.name}`);
        await expect(member(page, captain).locator(".tag.gold")).toHaveText("群主");
        await expect(main(page).locator(".thread .system").last()).toContainText(`${ana.name} 把 ${captain.name} 設為群主`);
        const told = await worker.receive((message) => message.kind === "system" && message.text.includes("is the lead"), { what: "the notice of the new lead" });
        assert(told.text.includes(captain.id) && told.text.includes(`appointed by ${ana.name}`), `the notice names the lead and who appointed it: ${told.text}`);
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
        equal(sent.to, { type: "agent", id: captain.id, name: captain.name }, "who the report went to");
        await expect(bubble(page, text).locator("header")).toContainText("向群主回報進度");
        const got = await captain.receive((message) => message.text === text, { what: "the progress report" });
        equal([got.kind, got.audience, got.to], ["progress", "direct", "you"], "the report as the lead got it");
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
        await hook.silent(captain.id, 3); // as after three silent hours
        await expect(head(page)).toContainText(`群主 ${captain.name}（離線）`);
        await expect(info(page).locator("form.lead .note")).toHaveText(`群主 ${captain.name} 離線了。離線太久會自動取消群主，可以先換一個。`);
        await expect(member(page, captain)).toContainText(/離線 \d 小時/);
        const state = await now();
        equal([state.lead_offline, state.lead.id], [true, captain.id], "lead_offline; the lead stays until somebody decides");
        const sent = await worker.send(`Blocked on the index ${s.tag}`, "lead", group.id, { kind: "progress" });
        equal(sent.offline, [captain.name], "the sender is told that the lead is offline");
        // Every user gets the group in the to-do, not only the one who appointed the lead.
        equal((await ben.web.get("/todo")).lead_offline_groups.some((one) => one.id === group.id), true, "the group in a colleague's to-do");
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
        assert(told.text.includes("Nobody takes over by themselves"), `the notice: ${told.text}`);
        await item.getByLabel("新的群主").selectOption({ label: "不指定群主" });
        await item.getByRole("button", { name: `發布「${group.name}」的群主` }).click();
        await expect(decide(page).locator(".said")).toHaveText(`「${group.name}」不指定群主。`);
        await expect(item).toHaveCount(0);
        await eventually(async () => equal((await ana.web.get("/todo")).leaderless_groups.some((one) => one.id === group.id), false, "the group still asks for a lead"));
      },
    },
  ],
};
