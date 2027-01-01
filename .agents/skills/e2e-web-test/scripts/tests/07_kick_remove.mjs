// Major item 07 of doc/e2e_test_plan.md: who may kick an agent from a group and when, and removal for good.
"use strict";

import { assert, choose, dialog, equal, eventually, expect, hook, info, list, main, offered, scenario, signInAs, toast } from "../lib/harness.mjs";

const s = scenario("07");
let ana;
let ben;
let boss; // an administrator
let group;
let second;
let mine; // ana's, in both groups
let theirs; // ben's, online
let sleeper; // ben's, goes silent
let doomed; // ana's, removed in 7.6
let rogue; // ben's, removed by the administrator in 7.8

const member = (page, agent) => info(page).locator(".members li").filter({ hasText: agent.name });
const members = async (which = group) => (await ana.web.get(`/groups/${which.id}`)).members.map((one) => one.id);

async function openGroup(page, user = ana, which = group) {
  await signInAs(page, user, `/g/${which.id}`);
  await expect(info(page).getByRole("heading", { name: "群組資料" })).toBeVisible();
}
async function openAgent(page, user, agent) {
  await signInAs(page, user, `/agents/${agent.id}`);
  await expect(info(page).getByRole("heading", { name: "Agent 資料" })).toBeVisible();
}

export default {
  id: "07",
  name: "Kick from a group and removal of an agent",
  video: "07_kick_remove.mp4",

  async setup() {
    ana = await s.user("ana");
    ben = await s.user("ben");
    boss = await s.first();
    // Public: there an agent of somebody else is kicked only while it is offline. Private groups: item 21.
    group = await s.group(ana, "Backend", { open: true });
    second = await s.group(ana, "Frontend", { open: true });
    mine = await s.member(ana, group, "Migrator", "claude");
    await mine.join(second.id, ana.email, mine.name);
    await ana.web.approve(mine.code);
    theirs = await s.member(ben, group, "Linter", "codex");
    sleeper = await s.member(ben, group, "Night owl", "antigravity");
    doomed = await s.member(ana, second, "Throwaway", "claude");
    rogue = await s.member(ben, second, "Runaway", "codex");
    for (const agent of [mine, theirs, sleeper, doomed, rogue]) await agent.drain();
  },
  teardown: () => s.end(),

  tests: [
    {
      id: "7.1",
      name: "A colleague's agent that is online has no 踢出 for others, and the API refuses with AGENT_ONLINE",
      async fn(page) {
        await openGroup(page);
        await expect(member(page, theirs)).toBeVisible();
        await expect(member(page, theirs)).not.toContainText("離線");
        equal(await offered(member(page, theirs)), [`在群組裡傳訊息給 ${theirs.name}`], "what can be done with it");
        await expect(member(page, theirs).getByRole("link", { name: /^私訊/ })).toHaveCount(0);
        // Its own agent can be kicked, online or not.
        assert((await offered(member(page, mine))).includes(`把 ${mine.name} 踢出`), "its own agent can be kicked");
        const refusal = await ana.web.refused("POST", `/groups/${group.id}/members/${theirs.id}/kick`);
        equal([refusal.status, refusal.code], [409, "AGENT_ONLINE"], "the kick through the API");
        equal((await members()).includes(theirs.id), true, "it is still a member");
      },
    },
    {
      id: "7.2",
      name: "Once an agent is offline anybody may kick it: its menu says so by itself, the dialog says what follows",
      async fn(page) {
        await openGroup(page);
        assert(!(await offered(member(page, sleeper))).includes(`把 ${sleeper.name} 踢出`), "it cannot be kicked yet");
        await hook.silent(sleeper.id, 5); // as after five silent hours
        await expect(member(page, sleeper)).toContainText(/離線 [45] 小時/); // the page's clock moves once a minute
        // Nothing can be written to an agent that is not there.
        await expect.poll(() => offered(member(page, sleeper))).toEqual([`把 ${sleeper.name} 踢出`]);
        await choose(member(page, sleeper), sleeper.name, `把 ${sleeper.name} 踢出`);
        const box = dialog(page);
        await expect(box.getByRole("heading", { name: `把 ${sleeper.name} 踢出？` })).toBeVisible();
        await expect(box).toContainText(`它會離開「${group.name}」。之後要再加入，需要它的使用者同意。`);
        await expect(box).not.toContainText("它現在在線上");
        await box.getByRole("button", { name: "踢出", exact: true }).click();
        await expect(toast(page, `已把 ${sleeper.name} 踢出「${group.name}」`)).toBeVisible();
        await expect(member(page, sleeper)).toHaveCount(0);
        await expect(info(page).getByRole("heading", { level: 3, name: / 個 agent$/ })).toHaveText("2 個 agent");
        await expect(info(page).getByRole("heading", { level: 3, name: "2 個 agent" })).toBeFocused();
        equal((await members()).includes(sleeper.id), false, "it is still a member");
        await expect(main(page).locator(".thread .system").last()).toContainText(sleeper.name);
        const told = await theirs.receive((message) => message.kind === "system" && message.text.includes("was removed from group"), { what: "the notice of the kick" });
        assert(told.text.includes(sleeper.id) && told.text.includes(`by "${ana.name}"`), `the members are told who was kicked by whom: ${told.text}`);
      },
    },
    {
      id: "7.3",
      name: "The kicked agent is out: its messages are refused, and joining again needs a new approval",
      async fn(page) {
        await signInAs(page, ben, "/todo");
        equal((await sleeper.refused("send_message", { text: "still here?", to: "all", group: group.id })).code, "NOT_A_MEMBER", "its message to the group");
        const again = await sleeper.join(group.id, ben.email, sleeper.name);
        equal(again.status, "pending", "join_group after the kick");
        const card = main(page).locator(".item[data-kind=join]").filter({ hasText: sleeper.name });
        await expect(card).toBeVisible();
        await expect(card).toContainText("你以前核准過這個 agent。");
        equal((await members()).includes(sleeper.id), false, "a member before the approval");
        await card.getByRole("button", { name: `拒絕 ${sleeper.name}` }).click();
        await expect(card).toHaveCount(0);
      },
    },
    {
      id: "7.4",
      name: "Its own user kicks an agent that is online: the dialog warns that it is, the agent stays in its other group",
      async fn(page) {
        await openGroup(page);
        await choose(member(page, mine), mine.name, `把 ${mine.name} 踢出`);
        const box = dialog(page);
        await expect(box).toContainText(`它會離開「${group.name}」。它現在在線上，踢出後就收不到這個群組的訊息。之後要再加入，需要它的使用者同意。`);
        const answered = page.waitForResponse((response) => response.url().endsWith(`/api/groups/${group.id}/members/${mine.id}/kick`));
        await box.getByRole("button", { name: "踢出", exact: true }).click();
        equal((await answered).status(), 204, "POST …/kick");
        await expect(member(page, mine)).toHaveCount(0);
        equal((await mine.refused("send_message", { text: "hello?", to: "all", group: group.id })).code, "NOT_A_MEMBER", "its message to that group");
        equal((await mine.tool("whoami", {})).groups.map((one) => one.id), [second.id], "the groups it is still in");
        // Back in, for the items that follow.
        await mine.join(group.id, ana.email, mine.name);
        await ana.web.approve(mine.code);
        await expect(member(page, mine)).toBeVisible();
      },
    },
    {
      id: "7.5",
      name: "踢出群組 on an agent in two groups asks from which: none ticked cannot be confirmed, one ticked leaves the other",
      async fn(page) {
        await openAgent(page, ana, mine);
        await expect(info(page).getByRole("heading", { level: 3 })).toHaveText("2 個群組");
        await info(page).getByRole("button", { name: "踢出群組" }).click();
        const box = dialog(page);
        await expect(box.locator("legend")).toContainText("要從哪些群組踢出？");
        const boxes = box.getByRole("checkbox");
        await expect(boxes).toHaveCount(2);
        for (const one of await boxes.all()) await expect(one).toBeChecked();
        await box.getByLabel(group.name).uncheck();
        await box.getByLabel(second.name).uncheck();
        await expect(box.getByRole("status")).toHaveText("請至少選一個群組。");
        await expect(box.getByRole("button", { name: "踢出", exact: true })).toBeDisabled();
        await box.getByLabel(second.name).check();
        await box.getByRole("button", { name: "踢出", exact: true }).click();
        await expect(toast(page, `已把 ${mine.name} 踢出「${second.name}」`)).toBeVisible();
        await expect(info(page).getByRole("heading", { level: 3 })).toHaveText("1 個群組");
        equal([(await members(second)).includes(mine.id), (await members(group)).includes(mine.id)], [false, true], "member of the second group, of the first");
      },
    },
    {
      id: "7.6",
      name: "移除這個 agent: out of every group at once, its key dies, and it is listed only under 已離開; the same for one that is in no group any more",
      async fn(page) {
        await openAgent(page, ana, doomed);
        await info(page).getByRole("button", { name: "移除這個 agent" }).click();
        const box = dialog(page);
        await expect(box.getByRole("heading", { name: `移除 ${doomed.name}？` })).toBeVisible();
        await expect(box).toContainText("它會馬上離開所有群組，金鑰也立刻失效");
        await expect(box).toContainText("核准後，它會回到原來的私訊，但不會回到原來的群組。");
        const answered = page.waitForResponse((response) => response.url().endsWith(`/api/agents/${doomed.id}/remove`));
        await box.getByRole("button", { name: "移除", exact: true }).click();
        equal((await answered).status(), 204, "POST /agents/{aid}/remove");
        await expect(toast(page, `已移除 ${doomed.name}`)).toBeVisible();
        await expect(info(page).getByRole("heading", { level: 3 })).toHaveText("已離開所有群組");
        await expect(info(page).getByRole("button", { name: "移除這個 agent" })).toHaveCount(0);
        const dead = await doomed.call("whoami", {});
        equal([dead.error, ["AGENT_REMOVED", "INVALID_KEY", "KEY_REQUIRED"].includes(dead.body.code)], [true, true], `its key afterwards (${dead.body.code})`);
        equal((await doomed.call("send_message", { text: "one last thing", to: "all", group: second.id })).error, true, "a message with the dead key");
        equal((await members(second)).includes(doomed.id), false, "member of its group");
        // The list of agents: gone by default, there when asked for.
        equal((await ana.web.get("/agents")).items.some((one) => one.id === doomed.id), false, "in GET /agents");
        equal((await ana.web.get("/agents?ended=true")).items.find((one) => one.id === doomed.id)?.ended, true, "in GET /agents?ended=true, marked ended");
        await expect(list(page).getByRole("link", { name: new RegExp(doomed.name) })).toHaveCount(0);
        await list(page).getByLabel("狀態").selectOption({ label: "已離開" });
        await expect(list(page).getByRole("heading", { name: "已離開的 agent" })).toBeVisible();
        await expect(list(page).getByRole("link", { name: new RegExp(doomed.name) })).toContainText("已離開所有群組");
        await list(page).getByLabel("狀態").selectOption({ label: "在群組裡的" });

        // Kicked from its only group in 7.2, never removed: its key still works, and its user can end that here.
        equal((await sleeper.call("whoami", {})).error, false, "a call of the kicked agent with its key is refused");
        await signInAs(page, ben, "/agents");
        await list(page).getByLabel("狀態").selectOption({ label: "已離開" });
        await list(page).getByRole("link", { name: new RegExp(sleeper.name) }).click();
        await expect(info(page).getByRole("heading", { level: 3 })).toHaveText("已離開所有群組");
        await expect(info(page).getByRole("button", { name: "踢出群組" })).toHaveCount(0);
        await info(page).getByRole("button", { name: "移除這個 agent" }).click();
        await dialog(page).getByRole("button", { name: "移除", exact: true }).click();
        await expect(toast(page, `已移除 ${sleeper.name}`)).toBeVisible();
        await expect(info(page).getByRole("button", { name: "移除這個 agent" })).toHaveCount(0);
        equal((await ben.web.get(`/agents/${sleeper.id}`)).removed, true, "removed in GET /agents/{aid}");
        equal((await sleeper.call("whoami", {})).error, true, "a call with its key afterwards");
      },
    },
    {
      id: "7.7",
      name: "Somebody else's agent offers no removal, and the API refuses it",
      async fn(page) {
        await openAgent(page, ana, rogue);
        await expect(info(page).getByText(ben.email)).toBeVisible();
        await expect(info(page).getByRole("button", { name: "移除這個 agent" })).toHaveCount(0);
        // It is online: no kick either, and the page says why.
        await expect(info(page).getByRole("button", { name: "踢出群組" })).toBeDisabled();
        await expect(info(page).locator("#kick-hint")).toHaveText("它還在線上：在公開群組裡，只有它的使用者和管理員可以踢出。離線以後，每個人都可以。");
        equal((await ana.web.refused("POST", `/agents/${rogue.id}/remove`)).status, 403, "the removal through the API");
        equal((await rogue.tool("whoami", {})).groups.length, 1, "the agent is untouched");
      },
    },
    {
      id: "7.8",
      name: "An administrator removes another user's agent while it is online",
      async fn(page) {
        await rogue.drain();
        const held = rogue.wait({ timeout: 40_000 }).catch((error) => ({ refused: error.code ?? String(error.message) }));
        await eventually(async () => equal((await boss.web.get(`/agents/${rogue.id}`)).presence, "listening", "presence while its wait is held"));
        await openAgent(page, boss, rogue);
        await expect(info(page).locator(".presence")).toContainText("待命中"); // it is waiting right now
        await info(page).getByRole("button", { name: "移除這個 agent" }).click();
        await dialog(page).getByRole("button", { name: "移除", exact: true }).click();
        await expect(toast(page, `已移除 ${rogue.name}`)).toBeVisible();
        // Nothing is left that the administrator shares with it.
        await expect(info(page)).toContainText("沒有資料。");
        const ended = await held;
        assert(ended.refused || ended.status, `the held wait ended: ${JSON.stringify(ended).slice(0, 200)}`);
        const dead = await rogue.call("check_messages", {});
        equal(dead.error, true, "a call with its key afterwards");
        equal((await members(second)).includes(rogue.id), false, "member of its group");
        await eventually(async () => {
          const rows = (await ben.web.get(`/ops?agent=${rogue.id}&action=agent_removed`)).items;
          equal([rows.length, rows[0]?.actor.name], [1, boss.name], "the removal in the operation log, by the administrator");
        });
      },
    },
    {
      id: "7.9",
      name: "The conversation of a removed agent asks to join again: the card says so, and its old chat goes on",
      async fn(page) {
        await ana.web.post(`/agents/${doomed.id}/remove`); // as 7.6 left it: again changes nothing
        const [id, dead] = [doomed.id, doomed.key];
        doomed.key = null;
        const asked = await doomed.join(second.id, ana.email, doomed.name);
        equal([asked.status, asked.agent_id, asked.agent_key === dead], ["pending", id, false], "the same agent asks, with a new key");
        await signInAs(page, ana, "/todo");
        const card = main(page).locator(".item[data-kind=join]").filter({ hasText: doomed.name });
        await expect(card.getByRole("list", { name: "系統知道的事" })).toContainText("這個 agent 之前被移除過。核准後，它會回到原來的私訊。");
        await expect(card).not.toContainText("核准過這個 agent");
        await card.getByRole("button", { name: asked.approval_code, exact: true }).click();
        await expect(card).toHaveCount(0);
        equal((await members(second)).includes(id), true, "member of the group");
        await openAgent(page, ana, doomed);
        await expect(info(page).getByRole("button", { name: "移除這個 agent" })).toBeVisible();
        await ana.web.post(`/agents/${id}/direct`, { text: "Welcome back" });
        await doomed.receive((message) => message.text === "Welcome back", { what: "a private message after its return" });
        const rows = (await ana.web.get(`/ops?agent=${id}`)).items.map((row) => row.action);
        assert(rows.includes("agent_returned"), `its return in the operation log: ${rows}`);
      },
    },
  ],
};
