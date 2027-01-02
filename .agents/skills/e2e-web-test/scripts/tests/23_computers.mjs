// Major item 23 of doc/e2e_test_plan.md: computers that open agents. The launcher is played (lib/launcher.mjs): what it is told to
// do is read as the real one reads it, and the agents that it "opens" are scripted clients like all others.
"use strict";

import { Launcher } from "../lib/launcher.mjs";
import { assert, BASE_URL, choose, dialog, equal, eventually, expect, info, list, main, scenario, secondBrowser, signInAs } from "../lib/harness.mjs";

const s = scenario("23");
let ana;
let ben; // in the group, and sees nothing of her computer
let group;
let desk;
let api; // three of hers on it
let docs;
let web;
const DESK = `desk-${s.tag}`;

const item = (page, kind) => main(page).locator(`.item[data-kind=${kind}]`);
const card = (page, title) => main(page).getByRole("region", { name: title, exact: true });
const row = (page, agent) => card(page, "這台電腦上的 agent").getByRole("listitem").filter({ hasText: agent.name });
const mine = async () => (await ana.web.get("/launchers")).items[0];
/** They wait for messages as an agent does that is open: after each one again, until its terminal is closed. */
function waits(...agents) {
  for (const agent of agents) {
    const { closed } = agent;
    void (async () => {
      while (closed === agent.closed) await agent.wait({ timeout: 600_000 });
    })().catch(() => {});
  }
}
/** The computer went down with all that was open there, and is up again. */
async function reboot() {
  for (const agent of desk.agents.keys()) {
    agent.close();
    desk.has(agent, "cut");
  }
  await desk.report();
}

export default {
  id: "23",
  name: "Computers that open agents: letting one in, what a reboot cut off, start and close, a new agent, one that an agent asks for",
  video: "23_computers.mp4",

  async setup() {
    ana = await s.user("ana");
    ben = await s.user("ben");
    group = await s.group(ana, "Website", { people: [ben] });
    [api, docs, web] = [await s.member(ana, group, "api"), await s.member(ana, group, "docs"), await s.member(ana, group, "web")];
    desk = new Launcher(BASE_URL, `${DESK}.local`);
  },
  teardown: () => s.end(),

  tests: [
    {
      id: "23.1",
      name: "加一台電腦: the line and the connect code of the page; the code of its terminal on the to-do lets it in, and it is there without a reload",
      async fn(page) {
        await signInAs(page, ana, "/agents");
        await list(page).getByRole("link", { name: "電腦", exact: true }).click();
        await list(page).getByRole("link", { name: "加一台電腦" }).last().click();
        await main(page).getByRole("radio", { name: "macOS / Linux" }).check();
        await expect(main(page).locator("pre")).toContainText(`curl -fsSL ${BASE_URL}/launcher/install.sh | sh -s -- ${BASE_URL}`);
        const code = (await main(page).locator("strong").filter({ hasText: /^cc_/ }).innerText()).trim();
        const asked = await desk.pair(code);
        equal(asked.status, "pending", "before the press");
        await main(page).getByRole("link", { name: "到待辦" }).click();
        const asking = item(page, "launchers");
        await expect(asking).toContainText(DESK);
        await expect(asking.getByRole("button", { name: /^[0-9A-Z]{3}-[0-9A-Z]{3}$/ })).toHaveCount(3);
        await asking.getByRole("button", { name: asked.approval_code }).click();
        await expect(asking).toHaveCount(0);
        equal((await desk.paired()).status, "active", "what its terminal hears");
        await desk.poll();
        for (const agent of [api, docs, web]) {
          assert(desk.listed.get(desk.tag(agent)) === agent.id, `${agent.name} is known to it by a tag`);
          desk.has(agent, "open");
        }
        await desk.report();
        waits(api, docs, web);
        await page.goto(`${BASE_URL}/computers`);
        await list(page).getByRole("link", { name: new RegExp(DESK) }).click();
        for (const agent of [api, docs, web]) await expect(row(page, agent)).toContainText("待命中");
      },
    },
    {
      id: "23.2",
      name: "After a reboot: one card, one press; two are opened at a time, each says how far it is, and the card goes by itself",
      async fn(page) {
        await signInAs(page, ana, "/todo");
        await reboot();
        const cut = item(page, "cut_off");
        await expect(cut).toContainText("3 個 agent 沒有回來");
        await cut.getByRole("button", { name: new RegExp(`^恢復 3 個：${DESK}`) }).click();
        const first = await desk.commands(2);
        equal(first.map((one) => one.do), ["resume", "resume"], "what it is told");
        const by = (id) => [api, docs, web].find((agent) => agent.id === id);
        const line = (agent) => cut.getByRole("listitem").filter({ hasText: agent.name });
        await expect(line(by(first[0].agent_id))).toContainText("正在開啟…");
        for (const one of first) {
          await desk.up(by(one.agent_id), one.run);
          waits(by(one.agent_id));
        }
        await expect(cut).toContainText("已恢復 2 個，共 3 個");
        const [last] = await desk.commands(1);
        await desk.says(last.run, "open", { waits_for: "permission" });
        await expect(line(by(last.agent_id))).toContainText("在電腦上等你回答");
        await desk.up(by(last.agent_id), last.run);
        waits(by(last.agent_id));
        await expect(cut).toHaveCount(0, { timeout: 20_000 });
        await expect(main(page).getByText(/上的 agent 都回來了。$/)).toBeVisible();
      },
    },
    {
      id: "23.3",
      name: "The page of the computer: one is closed and started again; /clear closes one, and what was sent to it waits until it is started; another name",
      async fn(page) {
        const { id } = await mine();
        await signInAs(page, ana, `/computers/${id}`);
        await choose(row(page, docs), docs.name, `關閉視窗：${docs.name}`);
        const [stop] = await desk.commands(1);
        equal(stop.do, "stop", "what it is told");
        docs.close();
        await desk.down(docs);
        await row(page, docs).getByRole("button", { name: `啟動 ${docs.name}` }).click();
        const [again] = await desk.commands(1);
        equal([again.do, again.agent_id], ["resume", docs.id], "what it is told then");
        await desk.up(docs, again.run);
        waits(docs);
        await expect(row(page, docs)).toContainText("待命中", { timeout: 20_000 });

        // `/clear`: its terminal stays open with another conversation, and its client still asks for what the agent waited for.
        await desk.clear(api);
        await expect(row(page, api)).toContainText("已關閉");
        const text = `For the one before ${s.tag}.`;
        await docs.send(text, api.name, group.id);
        await row(page, api).getByRole("button", { name: `啟動 ${api.name}` }).press("Enter");
        await expect(row(page, api)).toBeFocused();
        await expect(page.locator(".sr-only[aria-live=polite]")).toContainText(`${api.name}：`);
        const [back] = await desk.commands(1);
        equal([back.do, back.agent_id], ["resume", api.id], "what it is told after /clear");
        const returned = s.agent("claude");
        Object.assign(returned, { key: api.key, id: api.id, name: api.name, session: api.session, seen: api.seen });
        const got = await returned.wait();
        assert(got.messages?.some((one) => one.text === text), `what was kept for it: ${JSON.stringify(got).slice(0, 300)}`);
        assert(!api.inbox.some((one) => one.text === text), "nothing of it in the new conversation");
        api.close();
        api.seen = returned.seen;
        await desk.up(api, back.run);
        waits(api);
        await expect(row(page, api)).toContainText("待命中", { timeout: 20_000 });

        await main(page).getByRole("button", { name: new RegExp(`^改名：`) }).click();
        await main(page).getByLabel("電腦名稱").fill(s.label("Desk"));
        await main(page).getByLabel("電腦名稱").press("Enter");
        await expect(list(page).getByRole("link", { name: new RegExp(s.label("Desk")) })).toBeVisible();
      },
    },
    {
      id: "23.4",
      name: "A new agent from the group: computer, folder, model; it joins by itself, once, and everybody in the group reads who brought it",
      async fn(page) {
        await signInAs(page, ana, `/g/${group.id}/info`);
        await info(page).getByRole("button", { name: "連接新 agent" }).click();
        await page.getByRole("menuitem", { name: "在電腦上開新的" }).click();
        const field = (name) => dialog(page).getByRole(name === "名稱" ? "textbox" : "combobox", { name, exact: true });
        await field("名稱").fill(`tests ${s.tag}`);
        await field("資料夾").selectOption({ label: "works/price-list" });
        await field("模型").selectOption({ label: "Opus 5.6" });
        await field("思考強度").selectOption("xhigh");
        await dialog(page).getByRole("button", { name: "開啟", exact: true }).click();
        await expect(dialog(page)).toHaveCount(0);
        const [start] = await desk.commands(1);
        equal([start.do, start.cli, start.folder, start.model, start.effort], ["start", "claude-code", "f-prices", "claude-opus-5-6", "xhigh"], "what it is told");
        const tests = s.agent("claude");
        const { join } = start;
        const body = await tests.join(join.group, join.address, `tests ${s.tag}`, join.code);
        equal(body.status, "active", "no approval");
        await expect(info(page)).toContainText(`tests ${s.tag}`);
        await desk.poll();
        await desk.up(tests, start.run);
        waits(tests);
        await s.agent("claude").refused("join_group", { group: join.group, user_email: join.address, agent_name: "second", connect_code: join.code }, "INVALID_CONNECT_CODE");
      },
    },
    {
      id: "23.5",
      name: "An agent asks for another: the card says where it is opened; after the press the computer opens it, and the agent is told, without a line to paste",
      async fn(page) {
        await signInAs(page, ana, "/todo");
        await web.drain();
        await web.tool("invite_agents", { group: group.id, reason: "The release notes need somebody", new_sessions: [{ name: `notes ${s.tag}`, as: "haiku 4.5" }] });
        const asking = item(page, "invites");
        await expect(asking).toContainText("Claude Code · Haiku 4.5");
        await expect(asking).toContainText(s.label("Desk"));
        await asking.getByRole("button", { name: `同意 ${web.name} 帶進 agent` }).click();
        const [start] = await desk.commands(1);
        equal([start.do, start.name, start.model], ["start", `notes ${s.tag}`, "claude-haiku-4-5"], "what it is told");
        const notes = s.agent("claude");
        await notes.join(start.join.group, start.join.address, `notes ${s.tag}`, start.join.code);
        await desk.poll();
        await desk.up(notes, start.run);
        waits(notes);
        await expect(card(page, "帶進來的 agent").getByRole("status")).toContainText(`notes ${s.tag}`);
        await web.receive((message) => JSON.stringify(message).includes(`notes ${s.tag}`), { what: "word of the new one" });
        assert(!web.inbox.some((message) => message.fields?.new_agents?.length), "no line that it would have to paste");
      },
    },
    {
      id: "23.6",
      name: "Nobody else sees any of it; removed, the computer's key is dead, and the agents stay",
      async fn(page) {
        const { id } = await mine();
        const other = await secondBrowser(page);
        try {
          await signInAs(other.page, ben, `/agents/${api.id}/info`);
          await expect(info(other.page)).toContainText(api.name);
          await expect(info(other.page)).not.toContainText(s.label("Desk"));
          await other.page.goto(`${BASE_URL}/computers/${id}`);
          await expect(main(other.page)).toContainText("找不到這台電腦。");
        } finally {
          await other.close();
        }
        equal((await ben.web.get("/launchers")).items, [], "his list");
        await signInAs(page, ana, `/computers/${id}`);
        await main(page).getByRole("button", { name: "移除這台電腦" }).click();
        await dialog(page).getByRole("button", { name: "移除", exact: true }).click();
        await expect(page).toHaveURL(/\/computers$/);
        await expect(list(page)).not.toContainText(s.label("Desk"));
        const answer = await eventually(async () => {
          const got = await desk.call("POST", "poll", { protocol: 1, list: desk.mark });
          assert(got.status === 401, `HTTP ${got.status}`);
          return got.body.error;
        });
        equal([answer.code, answer.close], ["LAUNCHER_REVOKED", false], "what it is told: leave them open");
        await api.send(`Still here ${s.tag}.`, "all", group.id);
      },
    },
  ],
};
