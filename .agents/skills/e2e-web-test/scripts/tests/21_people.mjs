// Major item 21 of doc/e2e_test_plan.md: the people of a group. Who sees it, who gets in and out, what only its owner may
// do, and a group that is gone for somebody while it is open.
"use strict";

import { admin, assert, BASE_URL, bubble, choose, composer, dialog, equal, eventually, expect, hook, info, list, main, offered, scenario, secondBrowser, signInAs, strip, toast } from "../lib/harness.mjs";

const s = scenario("21");
let ana; // the owner
let ben; // in the group
let cho; // outside, until she is asked in
let group;
let mine; // ana's agent
let theirs; // ben's agent
const PAST = `Before anybody came ${s.tag}`;
const GONE = "找不到這個群組。可能已經刪除，或你不在群組裡。";

const people = (page) => info(page).getByRole("region", { name: "誰看得到這個群組" });
const person = (page, name) => people(page).getByRole("listitem").filter({ hasText: name });
const entry = (page, which) => list(page).locator(`a[href="/g/${which.id}"]`);
const line = (page, text) => main(page).locator(".thread .system").filter({ hasText: text });
const press = (page, name) => dialog(page).getByRole("button", { name, exact: true });
const groupsOf = async (user) => (await user.web.get("/groups")).items.map((one) => one.id);
const inside = async (which = group) => (await ana.web.get(`/groups/${which.id}`)).people.map((one) => one.name);
const letIn = (user) => ana.web.post(`/groups/${group.id}/people`, { email: user.email });
const open = (page, user, which = group) => signInAs(page, user, `/g/${which.id}`);

/** Its owner reads who stays, and confirms it. */
async function makePrivate(user) {
  const { public: open, people: all, members, guests, invited } = await user.web.get(`/groups/${group.id}`);
  if (!open) return;
  const visiting = members.filter((one) => guests.includes(one.id)).map((one) => [one.id, one.owner.id]);
  await user.web.patch(`/groups/${group.id}`, { public: false, stay: { people: all.map((one) => one.id), guests: Object.fromEntries(visiting), invited: invited.map((one) => one.id) } });
}
/** Whatever an earlier sub-item left: private, ana's, with ben and his agent in it. */
async function asItWas() {
  const now = await ana.web.raw("GET", `/groups/${group.id}`);
  if (now.body.owner?.id !== ana.id) await ben.web.patch(`/groups/${group.id}`, { owner_id: ana.id });
  await makePrivate(ana);
  await ana.web.patch(`/groups/${group.id}`, { paused: false });
  if (!(await inside()).includes(ben.name)) await letIn(ben);
  if (!(await ana.web.get(`/groups/${group.id}`)).members.some((one) => one.id === theirs.id)) {
    await theirs.join(group.id, ben.email, theirs.name);
    await ben.web.approve(theirs.code);
  }
  await theirs.drain();
}
/** Something in a browser of `user`'s own, closed afterwards. */
async function elsewhere(page, user, does) {
  const other = await secondBrowser(page);
  try {
    await open(other.page, user);
    await does(other.page);
  } finally {
    await other.close();
  }
}

export default {
  id: "21",
  name: "People of a group: invite, remove, leave, hand over, public, and what others do not see",
  video: "21_people.mp4",

  async setup() {
    ana = await s.user("ana");
    ben = await s.user("ben");
    cho = await s.user("cho");
    group = await s.group(ana, "Product plan", { people: [ben] });
    await ana.web.post(`/groups/${group.id}/messages`, { text: PAST });
    mine = await s.member(ana, group, "Planner", "claude");
    theirs = await s.member(ben, group, "Reviewer", "codex");
    for (const agent of [mine, theirs]) await agent.drain();
  },
  teardown: () => s.end(),

  tests: [
    {
      id: "21.1",
      name: "A new group is its creator's alone: for a colleague it is in no list, and its address is that of a group that never was",
      async fn(page) {
        await signInAs(page, ana, "/chats");
        await list(page).getByRole("button", { name: "建立群組" }).click();
        await expect(dialog(page)).toContainText("建立後只有你看得到，再邀請別人。");
        const name = s.label("Quiet");
        await dialog(page).getByLabel("群組名稱").fill(name);
        await press(page, "建立").click();
        await expect(main(page).getByRole("heading", { level: 2, name })).toBeVisible();
        await expect(main(page).getByRole("button", { name: "邀請同事" })).toBeVisible();
        const made = (await ana.web.get("/groups")).items.find((one) => one.name === name);
        equal([made.public, made.owner.id], [false, ana.id], "private, and hers");
        equal((await groupsOf(ben)).includes(made.id), false, "in a colleague's list");
        const [hidden, never] = [await ben.web.refused("GET", `/groups/${made.id}`), await ben.web.refused("GET", "/groups/g-222222222222")];
        equal([hidden.status, hidden.code], [404, "GROUP_NOT_FOUND"], "its address for a colleague");
        equal(hidden.body, never.body, "the answer, against that for an id that never was");
        await open(page, ben, made);
        await expect(main(page).getByRole("alert")).toHaveText(GONE);
        await expect(page.locator("body")).not.toContainText(name);
      },
    },
    {
      id: "21.2",
      name: "邀請同事: found by a part of the name, in at once, with everything from before",
      async fn(page) {
        await asItWas();
        await open(page, ana);
        const before = (await inside()).length;
        await people(page).getByRole("button", { name: "邀請同事" }).click();
        const box = dialog(page);
        await expect(box.getByRole("heading", { name: `邀請同事加入「${group.name}」` })).toBeVisible();
        await expect(box).toContainText("受邀的人看得到這個群組的所有訊息和檔案，包括以前的。");
        const field = box.getByLabel("名稱或 e-mail");
        equal((await ana.web.get(`/people?limit=200&q=${s.tag}`)).items.map((one) => one.id).sort(), [ben.id, cho.id].sort(), "by the end of the name: everybody but oneself");
        await field.fill(cho.name);
        await box.getByRole("button", { name: `邀請 ${cho.name}`, exact: true }).click();
        await expect(box.getByRole("heading", { name: `已邀請 ${cho.name}` })).toBeVisible();
        await expect(box).toContainText("雁書不會寄信。請把群組網址傳過去：");
        await expect(box).toContainText(`/g/${group.id}`);
        await press(page, "再邀請一位").click();
        await field.fill(cho.name);
        await expect(box.getByRole("status")).toHaveText(`${cho.name} 已經在群組裡。`);
        await page.keyboard.press("Escape");
        await expect(dialog(page)).toHaveCount(0);
        await expect(people(page).getByRole("heading", { level: 3 })).toHaveText(`${before + 1} 個人`);
        await expect(person(page, cho.name)).toContainText(cho.email);
        await expect(line(page, `${ana.name} 邀請 ${cho.name} 加入了群組。`)).toBeVisible();
        equal((await cho.web.get(`/groups/${group.id}/messages`)).items.some((message) => message.text === PAST), true, "what was written before, for her");
        await ana.web.delete(`/groups/${group.id}/people/${cho.id}`);
      },
    },
    {
      id: "21.3",
      name: "Somebody without an account: invited by the whole address, taken back, and in by itself once the account is there",
      async fn(page) {
        await asItWas();
        const [comes, not] = [`later.${s.tag}@example.com`, `never.${s.tag}@example.com`];
        await open(page, ana);
        await people(page).getByRole("button", { name: "邀請同事" }).click();
        for (const address of [comes, not]) {
          const field = dialog(page).getByLabel("名稱或 e-mail");
          await field.fill(address);
          await expect(dialog(page).getByRole("listitem")).toContainText("還沒開始使用雁書");
          await dialog(page).getByRole("button", { name: `邀請 ${address}`, exact: true }).click();
          await press(page, address === comes ? "再邀請一位" : "完成").click();
        }
        await expect(dialog(page)).toHaveCount(0);
        for (const address of [comes, not]) await expect(person(page, address)).toContainText("還沒開始使用雁書");
        await choose(person(page, not), not, `取消邀請：${not}`);
        await expect(person(page, not)).toHaveCount(0);
        equal((await ben.web.get(`/groups/${group.id}`)).invited ?? [], [], "who is invited, for somebody who is not the owner");
        await (await admin()).post("/admin/users", { email: comes, display_name: s.label("Later"), is_admin: false });
        await expect(person(page, s.label("Later"))).toContainText(comes);
        await expect(person(page, "還沒開始使用雁書")).toHaveCount(0);
        equal((await ana.web.get(`/groups/${group.id}`)).invited, [], "invitations that are left");
      },
    },
    {
      id: "21.4",
      name: "Who is not the owner reads, writes and leaves; what only the owner may do is not on the page, and refused by the API",
      async fn(page) {
        await asItWas();
        await ana.web.put(`/groups/${group.id}/announcement`, { text: `Ship on Friday ${s.tag}`, replaces: (await ana.web.get(`/groups/${group.id}`)).announcement?.id ?? null });
        await ana.web.patch(`/groups/${group.id}`, { lead_agent_id: mine.id });
        await open(page, ben);
        await expect(strip(page)).toContainText(`Ship on Friday ${s.tag}`);
        await expect(strip(page).getByRole("button", { name: "編輯公告" })).toHaveCount(0);
        const text = `A word from Ben ${s.tag}`;
        await composer(page).getByRole("textbox").fill(text);
        await composer(page).getByRole("button", { name: "廣播" }).click();
        await expect(bubble(page, text)).toBeVisible();
        await expect(info(page)).toContainText("群主，代表擁有者協調，其他 agent 向它回報");
        await expect(people(page).getByRole("button", { name: "離開群組" })).toBeVisible();
        const row = (agent) => info(page).locator(".members li").filter({ hasText: agent.name });
        assert((await offered(row(theirs))).includes(`把 ${theirs.name} 踢出`), "his own agent can be kicked");
        assert(!(await offered(row(mine))).includes(`把 ${mine.name} 踢出`), "hers cannot");
        await expect(people(page).getByRole("button", { name: /^更多動作/ })).toHaveCount(0);
        for (const name of [/改名/, "換圖示", /公告/, "發布群主", "暫停群組", "邀請同事", "刪除群組"]) await expect(info(page).getByRole("button", { name })).toHaveCount(0);
        for (const role of ["combobox", "checkbox"]) await expect(info(page).getByRole(role)).toHaveCount(0);
        equal(await info(page).locator("button:disabled").count(), 0, "buttons that are greyed out");

        const before = await ana.web.get(`/groups/${group.id}`);
        const route = `/groups/${group.id}`;
        const tries = [
          ["PATCH", route, { name: "Mine now" }],
          ["PATCH", route, { color: "navy" }],
          ["PATCH", route, { lead_agent_id: null }],
          ["PATCH", route, { paused: true }],
          ["PATCH", route, { public: true }],
          ["PATCH", route, { owner_id: ben.id }],
          ["PUT", `${route}/announcement`, { text: "Never mind", replaces: before.announcement.id }],
          ["POST", `${route}/people`, { email: cho.email }],
          ["DELETE", `${route}/people/${ana.id}`],
          ["POST", `${route}/members/${mine.id}/kick`],
          ["DELETE", route],
        ];
        for (const [method, address, body] of tries) equal((await ben.web.refused(method, address, body)).status, 403, `${method} ${address} ${JSON.stringify(body ?? "")}`);
        const { name, color, lead, paused, public: seen, owner, announcement, people: here } = await ana.web.get(route);
        equal([name, color, lead.id, paused, seen, owner.id, announcement.id, here.length], [before.name, before.color, mine.id, false, false, ana.id, before.announcement.id, before.people.length], "the group afterwards");
      },
    },
    {
      id: "21.5",
      name: "An agent of somebody who is not in the group cannot ask to join it, by id or by name",
      async fn(page) {
        await asItWas();
        await signInAs(page, cho, "/todo");
        const stranger = s.agent("codex");
        for (const ref of [group.id, group.name]) {
          const refused = await stranger.refused("join_group", { group: ref, user_email: cho.email, agent_name: s.label("Stranger"), connect_code: (await cho.web.get("/connect/code")).connect_code });
          equal(refused.code, "GROUP_NOT_FOUND", `join_group with ${ref === group.id ? "the id" : "the name"}`);
        }
        equal((await cho.web.get("/joins?status=pending")).items.length, 0, "requests that wait for her");
        await expect(main(page).locator(".item[data-kind=join]")).toHaveCount(0);
      },
    },
    {
      id: "21.6",
      name: "設為擁有者 is asked first; afterwards the buttons are the other one's, and only they can give it back",
      async fn(page) {
        await asItWas();
        await open(page, ana);
        const ask = () => choose(person(page, ben.name), ben.name, `把 ${ben.name} 設為擁有者`);
        await ask();
        await expect(dialog(page).getByRole("heading", { name: `把群組交給 ${ben.name}？` })).toBeVisible();
        await expect(dialog(page)).toContainText("你還在群組裡，但不能再做這些事，也不能自己收回。");
        await press(page, "取消").click();
        await expect(dialog(page)).toHaveCount(0);
        equal((await ana.web.get(`/groups/${group.id}`)).owner.id, ana.id, "the owner after 取消");
        await ask();
        await press(page, "設為擁有者").click();
        await expect(toast(page, `擁有者現在是 ${ben.name}`)).toBeVisible();
        await expect(person(page, ben.name)).toContainText("擁有者");
        await expect(line(page, `${ana.name} 把群組交給 ${ben.name}：擁有者現在是 ${ben.name}。`).last()).toBeVisible();
        for (const name of ["邀請同事", "暫停群組", "刪除群組"]) await expect(info(page).getByRole("button", { name })).toHaveCount(0);
        await expect(people(page).getByRole("button", { name: /^更多動作/ })).toHaveCount(0);
        equal((await ana.web.refused("PATCH", `/groups/${group.id}`, { owner_id: ana.id })).status, 403, "taken back by the one before");
        await ben.web.patch(`/groups/${group.id}`, { owner_id: ana.id });
        await expect(people(page).getByRole("button", { name: "邀請同事" })).toBeVisible();
      },
    },
    {
      id: "21.7",
      name: "移出 while the group is open there: gone at once with its agents, the unsent line left to copy; the chat with that agent stays to read",
      async fn(page) {
        await asItWas();
        await ana.web.patch(`/groups/${group.id}`, { lead_agent_id: theirs.id });
        const report = `Half of the plan is done ${s.tag}`;
        await theirs.tool("send_message", { text: report, to: ana.email, kind: "progress" });
        await theirs.drain();
        await open(page, ana);
        const unsent = `not finished yet ${s.tag}`;
        await elsewhere(page, ben, async (his) => {
          await composer(his).getByRole("textbox").fill(unsent);
          await choose(person(page, ben.name), ben.name, `把 ${ben.name} 移出`);
          await expect(dialog(page)).toContainText(`${ben.name} 會馬上看不到這個群組。已經看過或下載的，收不回來。`);
          await expect(dialog(page)).toContainText(`一起離開的 agent：${theirs.name}。`);
          await press(page, "移出").click();
          await expect(main(his).getByRole("alert")).toHaveText(GONE);
          await expect(main(his)).toContainText(unsent);
          await expect(bubble(his, PAST)).toHaveCount(0);
          await expect(entry(his, group)).toHaveCount(0);
          await open(his, ben);
          await expect(main(his).getByRole("alert")).toHaveText(GONE);
          await expect(main(his)).not.toContainText(unsent);
        });
        await expect(person(page, ben.name)).toHaveCount(0);
        await expect(info(page).locator(".members li").filter({ hasText: theirs.name })).toHaveCount(0);
        await expect(line(page, `${ana.name} 把 ${ben.name} 移出群組。`).last()).toBeVisible();
        const told = await theirs.receive((message) => message.kind === "system" && message.text.includes(group.id), { what: "that it is out" });
        assert(!told.text.includes(PAST), `the notice: ${told.text}`);
        equal((await theirs.refused("send_message", { text: "still here?", to: "all", group: group.id })).code, "GROUP_NOT_FOUND", "its message to the group");
        const [gone, never] = [await theirs.refused("group_info", { group: group.id }), await theirs.refused("group_info", { group: "g-222222222222" })];
        equal(gone, never, "its group_info, against that of an id that never was");
        equal((await ben.web.get(`/search?q=${encodeURIComponent(PAST)}`)).items, [], "his search");
        // The chat with the lead of before: ana shares no group with it any more.
        await signInAs(page, ana, `/a/${theirs.id}`);
        await expect(bubble(page, report)).toBeVisible();
        await expect(main(page)).toContainText("只能看：你看不到這個 agent 了");
        await expect(composer(page)).toHaveCount(0);
      },
    },
    {
      id: "21.8",
      name: "離開群組 is asked first and ends in the list; the owner stays until the group is somebody else's",
      async fn(page) {
        await asItWas();
        await open(page, ben);
        await people(page).getByRole("button", { name: "離開群組" }).click();
        await expect(dialog(page).getByRole("heading", { name: `離開「${group.name}」？` })).toBeVisible();
        await expect(dialog(page)).toContainText(`一起離開的 agent：${theirs.name}。`);
        await press(page, "離開群組").click();
        await expect(page).toHaveURL(/\/chats$/);
        await expect(toast(page, `已離開「${group.name}」`)).toBeVisible();
        await expect(entry(page, group)).toHaveCount(0);
        equal([(await groupsOf(ben)).includes(group.id), (await inside()).includes(ben.name)], [false, false], "in his list, among its people");
        await open(page, ana);
        await expect(line(page, `${ben.name} 離開了群組。`).last()).toBeVisible();
        await expect(people(page).getByRole("button", { name: "離開群組" })).toHaveCount(0);
        const refused = await ana.web.refused("DELETE", `/groups/${group.id}/people/${ana.id}`);
        equal([refused.status, refused.code], [409, "OWNER_STAYS"], "the owner leaves through the API");
      },
    },
    {
      id: "21.9",
      name: "A pause: who is not the owner reads whom to ask in the chat, has no button for it, and no to-do",
      async fn(page) {
        await asItWas();
        await ana.web.patch(`/groups/${group.id}`, { paused: true });
        await open(page, ben);
        const banner = main(page).getByRole("region", { name: "群組已暫停" });
        await expect(banner).toContainText(`請擁有者（${ana.name}）恢復。`);
        await expect(banner.getByRole("button")).toHaveCount(0);
        equal((await Promise.all([ben, ana].map((user) => user.web.get("/todo")))).map((todo) => todo.paused_groups.some((one) => one.id === group.id)), [false, true], "the group in his to-do, in hers");
        equal((await ben.web.refused("PATCH", `/groups/${group.id}`, { paused: false })).status, 403, "resumed by him through the API");
        await ana.web.patch(`/groups/${group.id}`, { paused: false });
        await expect(banner).toHaveCount(0);
      },
    },
    {
      id: "21.10",
      name: "公開群組 is asked first and opens it to everybody; 改回私人 names who stays and who is invited, asks again when somebody came meanwhile, and the others lose it at once",
      async fn(page) {
        await asItWas();
        await open(page, ana);
        const box = people(page).getByRole("checkbox", { name: "公開群組" });
        await expect(box).not.toBeChecked();
        await box.click();
        await expect(dialog(page)).toContainText("可以使用這個網站的人，都會看得到所有訊息和檔案，包括以前的；也能在裡面傳訊息、加入 agent。");
        await expect(box).not.toBeChecked();
        await press(page, "公開").click();
        await expect(box).toBeChecked();
        await expect(people(page).getByRole("heading", { level: 3 })).toHaveText("所有人都看得到");
        await expect(entry(page, group)).toContainText("公開");
        await expect(people(page).getByRole("listitem")).toHaveCount((await inside()).length);
        await expect(people(page)).toContainText("改回私人時會留下。");
        const waits = `waits.${s.tag}@example.com`;
        const count = await people(page).getByText("改回私人時會留下。").textContent();
        await ana.web.post(`/groups/${group.id}/people`, { email: waits });
        await expect(person(page, waits)).toContainText("還沒開始使用雁書");
        await expect(people(page)).toContainText(count);
        await elsewhere(page, cho, async (hers) => {
          await expect(entry(hers, group)).toContainText("公開");
          await expect(bubble(hers, PAST)).toBeVisible();
          await expect(info(hers).getByRole("button", { name: "暫停群組" })).toBeVisible();
          await expect(info(hers).getByRole("button", { name: "刪除群組" })).toHaveCount(0);
          await expect(people(hers).getByRole("listitem")).toHaveCount(1);
          await expect(people(hers)).not.toContainText(waits);
          await expect(people(hers).getByRole("button")).toHaveCount(0);
          equal((await cho.web.refused("DELETE", `/groups/${group.id}`)).status, 403, "deleted by her through the API");
          await box.click();
          await expect(dialog(page).getByRole("heading", { name: `把「${group.name}」改回私人？` })).toBeVisible();
          await expect(dialog(page).getByRole("listitem").filter({ hasText: ben.name })).toHaveCount(1);
          const herName = dialog(page).getByRole("listitem").filter({ hasText: cho.name });
          await expect(herName).toHaveCount(0);
          await expect(dialog(page)).toContainText("已邀請的人，登入後也看得到，包括以前的訊息：");
          await expect(dialog(page).getByRole("listitem").filter({ hasText: waits })).toHaveCount(1);

          // She writes while the question stands there: not kept unseen.
          await cho.web.post(`/groups/${group.id}/messages`, { text: `Just now ${s.tag}` });
          await press(page, "改回私人").click();
          await expect(dialog(page).getByRole("alert")).toHaveText(`還沒改回私人：改回後 ${cho.name} 也看得到這個群組。請再看一次名單。`);
          await expect(herName).toHaveCount(1);
          equal((await ana.web.get(`/groups/${group.id}`)).public, true, "still public");
          const old = await ana.web.refused("PATCH", `/groups/${group.id}`, { public: false });
          equal([old.status, old.code], [409, "MORE_WOULD_STAY"], "as a page from before the update asks");

          await ana.web.delete(`/groups/${group.id}/people/${cho.id}`);
          await expect(herName).toHaveCount(0);
          await press(page, "改回私人").click();
          await expect(main(hers).getByRole("alert")).toHaveText(GONE);
          await expect(entry(hers, group)).toHaveCount(0);
        });
        await expect(box).not.toBeChecked();
        equal([(await inside()).includes(ben.name), (await inside()).includes(cho.name)], [true, false], "who is in it now");
        await choose(person(page, waits), waits, `取消邀請：${waits}`);
        await expect(person(page, waits)).toHaveCount(0);
      },
    },
    {
      id: "21.11",
      name: "A public agent of somebody outside: the owner alone brings it in, and reads by name who will read along",
      async fn(page) {
        await asItWas();
        const helper = await s.standing("Helper");
        s.later(async () => (await admin()).patch(`/admin/standing-agents/${helper.id}`, { disabled: true }));
        const user = (await ana.web.get("/standing-agents")).items.find((one) => one.id === helper.id).owner.name;
        equal((await ben.web.refused("POST", `/groups/${group.id}/members`, { agent_id: helper.id })).status, 403, "brought in by somebody who is not the owner");
        await open(page, ana);
        await info(page).getByRole("button", { name: "加入現有 agent" }).click();
        const row = dialog(page).getByRole("listitem").filter({ hasText: helper.name });
        await expect(row).toContainText(`${user} 不在群組裡。加入後，${user} 也看得到這個群組的訊息，包括以前的。`);
        await row.getByRole("button", { name: `加入 ${helper.name}` }).click();
        await expect(toast(page, `已把 ${helper.name} 加進群組`)).toBeVisible();
        await eventually(async () => equal((await helper.tool("whoami", {})).groups.map((one) => one.id), [group.id], "the groups it is in"));
        equal((await inside()).includes(user), false, "its user is no person of the group");

        // Public and back: it stays, and before that it is said who reads along.
        const box = people(page).getByRole("checkbox", { name: "公開群組" });
        await box.click();
        await press(page, "公開").click();
        await expect(box).toBeChecked();
        await box.click();
        await expect(dialog(page)).toContainText("公用 agent 會留下，它的使用者也看得到群組內容：");
        await expect(dialog(page).getByRole("listitem").filter({ hasText: `${helper.name}（${user}）` })).toHaveCount(1);
        await press(page, "改回私人").click();
        await expect(box).not.toBeChecked();
        equal((await ana.web.get(`/groups/${group.id}`)).members.find((one) => one.id === helper.id)?.brought_in, true, "the agent, brought in by the owner");
      },
    },
    {
      id: "21.12",
      name: "The owner of a public group: who is taken off its list reads on until it turns private; handed over, the box is the other one's",
      async fn(page) {
        await asItWas();
        await ana.web.patch(`/groups/${group.id}`, { public: true });
        await open(page, ana);
        await expect(person(page, ben.name)).toContainText(ben.email);
        await expect(person(page, cho.name)).toHaveCount(0);
        await cho.web.post(`/groups/${group.id}/messages`, { text: `I read along ${s.tag}` });
        await expect(person(page, cho.name)).toContainText(cho.email);
        await expect(people(page)).toContainText(`群組裡有 ${(await inside()).length} 個人，改回私人時會留下。`);

        await choose(person(page, ben.name), ben.name, `把 ${ben.name} 移出`);
        await expect(dialog(page)).toContainText(`群組是公開的，所以 ${ben.name} 還是看得到，agent 也會留下。`);
        await expect(dialog(page)).not.toContainText("一起離開的 agent");
        await press(page, "移出").click();
        await expect(person(page, ben.name)).toHaveCount(0);
        const members = async (user) => (await user.web.get(`/groups/${group.id}`)).members.map((one) => one.id);
        equal((await members(ben)).includes(theirs.id), true, "his agent, read by him, who is off the list");

        await choose(person(page, cho.name), cho.name, `把 ${cho.name} 設為擁有者`);
        await expect(dialog(page)).toContainText(`之後只有 ${cho.name} 能移出人、換擁有者、改回私人和刪除群組。`);
        await press(page, "設為擁有者").click();
        await expect(toast(page, `擁有者現在是 ${cho.name}`)).toBeVisible();
        await expect(people(page).getByRole("listitem")).toHaveCount(1);
        await expect(person(page, cho.name)).toContainText("擁有者");
        await expect(people(page).getByRole("checkbox")).toHaveCount(0);
        equal((await ana.web.refused("PATCH", `/groups/${group.id}`, { public: false })).status, 403, "made private by the owner of before");

        await makePrivate(cho);
        equal((await ben.web.refused("GET", `/groups/${group.id}`)).status, 404, "read by him now that it is private");
        await expect(info(page).locator(".members li").filter({ hasText: theirs.name })).toHaveCount(0);
        equal((await members(ana)).includes(theirs.id), false, "his agent");
        await cho.web.patch(`/groups/${group.id}`, { owner_id: ana.id });
        await ana.web.delete(`/groups/${group.id}/people/${cho.id}`);
      },
    },
    {
      id: "21.13",
      name: "A person's picture: at every name of hers, and gone everywhere with 不顯示",
      async fn(page) {
        await asItWas();
        await ana.web.post(`/groups/${group.id}/messages`, { text: `Seen with a face ${s.tag}` });
        const address = await hook.picture(ana.email);
        const faces = (where) => where.locator(`.avatar.user img[src="/api${address}"]`);
        const loaded = async (where) => {
          await expect(faces(where).first()).toHaveJSProperty("naturalWidth", 1);
          await expect(faces(where).first()).toHaveAttribute("alt", "");
        };
        await open(page, ana);
        await loaded(person(page, ana.name));
        await loaded(info(page).locator(".members li").filter({ hasText: mine.name }));
        await loaded(entry(page, group));
        await expect(entry(page, group)).toContainText("你：");
        await elsewhere(page, ben, async (his) => {
          await loaded(entry(his, group));
          await loaded(bubble(his, `Seen with a face ${s.tag}`));
          await page.goto(`${BASE_URL}/me/profile`);
          const card = main(page).getByRole("region", { name: "大頭照" });
          await loaded(card);
          await expect(card).toContainText("照片會存在這個平台和它的備份裡，登入時會更新，最多每週一次。");
          await card.getByRole("button", { name: "不顯示" }).click();
          await expect(card.locator(".said")).toHaveText("照片已經刪除，現在顯示名字的第一個字。");
          await expect(card.locator("img")).toHaveCount(0);
          await expect(card.locator(".avatar")).toHaveAttribute("data-letter", ana.name[0].toUpperCase());
          equal((await ben.web.refused("GET", address)).status, 404, "its address");
          // At once, on the page that ben has open.
          await expect(faces(his.locator("body"))).toHaveCount(0);
          await expect(bubble(his, `Seen with a face ${s.tag}`).locator(".avatar.user").first()).toHaveAttribute("data-letter", ana.name[0].toUpperCase());
        });
        await open(page, ana);
        await expect(entry(page, group)).toContainText("你：");
        await expect(entry(page, group).locator(".avatar.user")).toHaveAttribute("data-letter", ana.name[0].toUpperCase());
        await expect(faces(page.locator("body"))).toHaveCount(0);
      },
    },
  ],
};
