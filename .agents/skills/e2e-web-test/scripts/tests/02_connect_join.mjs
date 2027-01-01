// Major item 02 of doc/e2e_test_plan.md: the connect page with its universal prompt and the user's connect code (the box
// for a public agent: 8.14; an agent without a session: 8.13), the join card with its three codes, and what each tap does; agents that an agent brings in.
"use strict";

import { Agent, BASE_URL, clockOf, codeRow, CONNECT_CODE, dialog, equal, eventually, expect, fact, field, heard, hook, list, main, newestCode, rail, scenario, signInAs, unfold, assert } from "../lib/harness.mjs";
import { factsIn, KEY_FILE, prompt, SAVE_BEGINS, SPEAK, thenSave } from "../lib/prompt.mjs";

const s = scenario("02");
let ana;
let ben; // an active colleague: sees the groups, never another user's requests
let group;
let second;
let first; // the agent that 2.4 lets ask and 2.5 lets in

const CODE = /^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/;
/** The card of one request, found by what the agent calls itself. */
const card = (page, name) => main(page).locator(".item[data-kind]").filter({ hasText: name });
// The connect page: what everybody sees; under BY_HAND the steps of a CLI and the connect code by itself.
const [WHOLE, BY_HAND] = ["看整段話", "自己動手設定"];
const quickest = (page) => main(page).locator('section[aria-labelledby="c0"]');
const byHand = (page) => main(page).locator('section[aria-labelledby="c1"]');
/** The connect page of ana with her newest connect code on it, the manual way unfolded; resolves with what the hub says
    about that code. */
async function toConnect(page, route = "/me/connect") {
  const code = await newestCode(ana);
  await signInAs(page, ana, route);
  await expect(codeRow(page).locator("strong")).toHaveText(code.connect_code);
  await unfold(page, BY_HAND);
  return code;
}
/** What the to-do says after a request of an agent nobody approved was turned down, and its way to the code's row. */
const STRANGER = "不是你叫它加入的？那就是有人拿到了你的連接碼：請更換連接碼。";
const stranger = (scope) => scope.locator("p").filter({ hasText: "不是你叫它加入的？" });
const clipboard = (page) => page.evaluate(() => navigator.clipboard.readText());
/** A CLI as the page calls it: the product's name as the hub sends it, the page's own words where it sends none. */
const called = (item) => item.name ?? "其他 CLI";
const IN_A_TERMINAL = "在終端機執行這行，再開新的 session";
const said = (page) => main(page).locator('section[aria-labelledby="t-joins"] .said');
const waiting = async (user = ana) => (await user.web.get("/joins?status=pending")).items;
/** The agent was given the command the page speaks of: it begins as the page quotes it, fetches from this hub, holds no key. */
function mayAsk(agent, when) {
  const command = agent.saveWith ?? "";
  equal([command.startsWith(SAVE_BEGINS), command.includes(`'${BASE_URL}/files/key/`), command.includes("ak_")], [true, true, false], `save_with ${when}`);
}

async function toTodo(page) {
  if (!/\/todo$/.test(page.url())) await signInAs(page, ana, "/todo");
  await expect(page.getByRole("heading", { level: 2, name: "待辦" })).toBeVisible();
}

export default {
  id: "02",
  name: "Connecting an agent, the join card and approval",
  video: "02_connect_join.mp4",

  async setup() {
    ana = await s.user("ana");
    ben = await s.user("ben");
    group = await s.group(ana, "Release notes");
    second = await s.group(ana, "Docs");
  },
  teardown: () => s.end(),

  tests: [
    {
      id: "2.1",
      name: "連接 agent shows the MCP address and each CLI's own setup command; 複製 puts it on the clipboard",
      async fn(page) {
        await signInAs(page, ana, "/me/connect");
        const setup = await ana.web.get("/connect");
        equal(setup.mcp_url, `${BASE_URL}/mcp`, "mcp_url of GET /connect");
        // Folded until it is asked for: most people only choose, copy and paste.
        await expect(byHand(page)).toBeHidden();
        await expect(main(page).locator("summary").filter({ hasText: BY_HAND })).toContainText("每個 CLI 的步驟、核准之後的事，和你的連接碼");
        await unfold(page, BY_HAND);
        await expect(byHand(page).getByRole("heading", { level: 3, name: "1. 在 CLI 加入這個 MCP 伺服器" })).toBeVisible();
        await expect(byHand(page).getByText(setup.mcp_url, { exact: true })).toBeVisible();
        const names = await byHand(page).locator("label.pick").allInnerTexts();
        equal(names.map((name) => name.trim()), setup.items.map(called), "the CLIs to choose from");
        const codex = setup.items.find((item) => item.brand === "codex");
        equal([codex.steps[0].kind, codex.steps[0].text, codex.add_command.includes(setup.mcp_url)], ["terminal", codex.add_command, true], "the Codex command of GET /connect names this hub's address");
        await byHand(page).locator("label.pick", { hasText: "Codex" }).click();
        const steps = byHand(page).getByRole("group", { name: "Codex", exact: true });
        // The hub sends the kind of a step; the sentence above it is the page's.
        await expect(steps).toContainText(IN_A_TERMINAL);
        await expect(steps.locator("pre.code")).toHaveText(codex.add_command);
        await steps.getByRole("button", { name: `複製：${IN_A_TERMINAL}` }).click();
        await expect(steps.getByRole("button", { name: `已複製：${IN_A_TERMINAL}` })).toBeVisible();
        equal(await clipboard(page), codex.add_command, "the clipboard");
        // Antigravity's second step is the config entry that lets an idle agent be woken.
        await byHand(page).locator("label.pick", { hasText: "Antigravity" }).click();
        const wake = byHand(page).getByRole("group", { name: "Antigravity", exact: true });
        await expect(wake).toContainText("想讓閒置的 agent 也能被訊息叫醒：把 ~/.gemini/config/mcp_config.json 裡的這一項換成這樣");
        await expect(wake.locator("pre.code").nth(1)).toContainText(`${setup.mcp_url}?wait=840`);
      },
    },
    {
      id: "2.2",
      name: "The page has one text for an agent: the last step by hand is the text at the top, with the user's own address and connect code and the chosen group's id",
      async fn(page) {
        const { connect_code: code } = await toConnect(page);
        const setup = await ana.web.get("/connect");
        equal([setup.email, setup.server, "prompt" in setup, /cc_[2-9a-z]/.test(JSON.stringify(setup))], [ana.email, "anser", false, false], "GET /connect: the address and the server's name as facts, no sentence, no connect code");
        await expect(main(page).getByRole("heading", { level: 3, name: "2. 把這一頁最上面的那段話貼給它" })).toBeVisible();
        await unfold(page, WHOLE);
        // The page composes it from its own words and those facts; nothing else on the page asks an agent to join.
        const text = main(page).locator("pre.code").filter({ hasText: "join_group" });
        await expect(text).toHaveCount(1);
        equal(await text.textContent(), prompt("zh-TW", { url: setup.mcp_url, email: ana.email, code }), "the text while no group is chosen");
        await expect(main(page).getByRole("button", { name: /e-mail/ })).toHaveCount(0);
        // With the stand-in in it the text is there to read: an agent that got it would have to ask for the group.
        const copy = quickest(page).getByRole("button", { name: "複製整段話" });
        await expect(copy).toBeDisabled();
        await expect(quickest(page)).toContainText("先選要加入的群組，才能複製。");
        await field(quickest(page), "要加入的群組").selectOption(group.id);
        await expect(quickest(page)).not.toContainText("先選要加入的群組");
        await copy.click();
        equal(await clipboard(page), prompt("zh-TW", { url: setup.mcp_url, email: ana.email, group: group.id, code }), "the clipboard");
      },
    },
    {
      id: "2.3",
      name: "Hermes as an own agent, and what it is not made for that way; where an agent keeps its key, how to speak to it; the way to the to-do",
      async fn(page) {
        const hermes = (await ana.web.get("/connect")).items.find((item) => item.brand === "hermes");
        equal([hermes.name, hermes.steps.map((step) => step.kind)], ["Hermes", ["hermes_add"]], "Hermes in GET /connect: its name alone, and one step for an agent of one's own");
        await signInAs(page, ana, "/me/connect?brand=hermes");
        const steps = byHand(page).getByRole("group", { name: "Hermes", exact: true });
        await expect(steps).toContainText("在終端機執行這行。它問這個伺服器要不要驗證時答「不用」，問要不要啟用工具時答「全部」，再開新的對話");
        await expect(steps.locator("pre.code")).toHaveText(`hermes mcp add anser --url ${BASE_URL}/mcp`);
        await expect(steps).toContainText("這樣加入的 Hermes，只有在這段對話開著時才收得到訊息。想讓它不開對話也能回答，要由管理員設成常駐 agent。");
        await expect(steps.getByRole("link")).toHaveCount(0); // the way to the steps is for administrators: 8.13
        // The connect code and the approval stand under it as for every other CLI.
        await expect(codeRow(page)).toBeVisible();
        await expect(main(page).getByRole("heading", { name: "3. 核准它加入" })).toBeVisible();
        await expect(main(page).getByText("待辦上會有三組，按下和它畫面上一樣的那一組就核准了")).toBeVisible();
        const approval = main(page).locator('section[aria-labelledby="c3"] p');
        await expect(approval.filter({ hasText: ".anser" })).toHaveText(KEY_FILE["zh-TW"]);
        await expect(approval.filter({ hasText: "開頭說「雁書」就行" })).toHaveText(SPEAK["zh-TW"]);
        // Up in the first card, for whoever never opens the rest.
        await quickest(page).getByRole("link", { name: "到待辦" }).click();
        await expect(page).toHaveURL(/\/todo$/);
      },
    },
    {
      id: "2.4",
      name: "An agent's join_group puts a card on the open to-do: who, where to, what the hub knows, three codes",
      async fn(page) {
        await toTodo(page);
        const name = s.label("Scribe");
        await expect(card(page, name)).toHaveCount(0);
        first = s.agent("claude");
        const asked = await first.join(group.id, ana.email, name);
        equal([asked.status, CODE.test(asked.approval_code), asked.tell_your_user.includes(asked.approval_code)], ["pending", true, true], "what join_group answered");
        const one = card(page, name);
        await expect(one).toBeVisible(); // no reload: the stream's hint fetched it
        await expect(one).toHaveAttribute("data-kind", "join");
        await expect(one).toContainText(`Claude Code，想加入「${group.name}」`);
        const known = one.getByRole("list", { name: "系統知道的事" });
        await expect(known).toContainText(/前提出，\d+ 分鐘後失效。/);
        await expect(known).toContainText("和你這個瀏覽器在同一個網路。");
        await expect(known).toContainText("你沒有核准過這個 agent。請確認是你剛剛叫它加入的。");
        const [join] = (await waiting()).filter((item) => item.agent.id === first.id);
        equal(await one.locator("button.code").allInnerTexts(), join.codes, "the three codes, in the order the hub gives them");
        equal([join.codes.length, new Set(join.codes).size, join.codes.every((code) => CODE.test(code)), join.codes.includes(first.code)], [3, 3, true, true], "three different codes, the agent's among them");
        await expect(one.getByRole("group")).toContainText(`${name} 的畫面上是哪一組確認碼？按下那一組，就核准它加入。`);
        await expect(one).toContainText("只有一組是它的。按到另外兩組，這個申請會直接被拒絕。");
        // The rail counts it, and the page title with it.
        await eventually(async () => {
          const count = (await ana.web.get("/chats")).todo_count;
          await expect(rail(page).locator(".badge.count")).toContainText(String(count), { timeout: 1000 });
          assert((await page.title()).startsWith(`(${count}) `), `the title starts with (${count})`);
        });
        // Nobody else gets the card: a request is its user's business.
        equal((await waiting(ben)).length, 0, "requests in a colleague's list");
      },
    },
    {
      id: "2.5",
      name: "Tapping the code the agent shows approves: it is a member, it is told, and the to-do sends its user to the terminal",
      async fn(page) {
        await toTodo(page);
        const one = card(page, first.name);
        const answered = page.waitForResponse((response) => /\/api\/joins\/.+\/approve$/.test(response.url()));
        await one.getByRole("button", { name: first.code, exact: true }).click();
        equal((await answered).status(), 204, "POST /joins/{id}/approve");
        // Its first approval: the page says that its CLI may ask about the key, because the agent now gets that command.
        await expect(said(page)).toHaveText(thenSave("zh-TW", `${first.name} 已加入「${group.name}」。`));
        await expect(one).toHaveCount(0);
        const detail = await ana.web.get(`/groups/${group.id}`);
        equal(detail.members.map((member) => [member.id, member.owner?.email]), [[first.id, ana.email]], "members of the group");
        const told = await first.receive((message) => message.kind === "system", { what: "the approval notice" });
        assert(told.text.includes(`${first.id}`) && told.text.includes("joined group") && told.text.includes(`approved by "${ana.name}"`), `the agent was told: ${told.text}`);
        mayAsk(first, "with its first approval");
        const seen = await first.tool("group_info", { group: group.id });
        equal(seen.members.map((member) => [member.id, member.is_you, member.owner_name]), [[first.id, true, ana.name]], "group_info as the agent sees it");
      },
    },
    {
      id: "2.6",
      name: "Tapping another code rejects the request for good; the notice stays until 知道了, never names the right code and leads to 更換連接碼",
      async fn(page) {
        await toTodo(page);
        const name = s.label("Stray");
        const agent = s.agent("codex");
        await agent.join(group.id, ana.email, name);
        const one = card(page, name);
        await expect(one).toBeVisible();
        const [join] = (await waiting()).filter((item) => item.agent.id === agent.id);
        const other = join.codes.find((code) => code !== agent.code);
        const answered = page.waitForResponse((response) => response.url().endsWith(`/api/joins/${join.id}/approve`));
        await one.getByRole("button", { name: other, exact: true }).click();
        const answer = await answered;
        equal([answer.status(), (await answer.json()).error.code], [409, "WRONG_CODE"], "the answer to the wrong tap");
        const notice = page.locator(`#rejected-${join.id}`);
        await expect(notice).toBeVisible();
        await expect(notice).toBeFocused();
        await expect(notice).toContainText("這個申請已經被拒絕。");
        await expect(notice).toContainText(`你按的 ${other} 不是 ${name} 畫面上的確認碼，所以它沒有加入。`);
        // Nobody approved this agent before: either it is the user's, or somebody has the connect code.
        await expect(notice).toContainText("如果這是你的 agent，請它再申請一次，然後按它畫面上顯示的那一組。");
        await expect(notice).not.toContainText("不是你的 agent，就不用再做什麼");
        await expect(notice).toContainText(STRANGER);
        await expect(one).toHaveCount(0);
        equal((await page.locator("body").innerText()).includes(agent.code), false, "the page still shows the right code somewhere");
        equal((await waiting()).some((item) => item.id === join.id), false, "the request still waits");
        equal((await ana.web.get(`/groups/${group.id}`)).members.some((member) => member.id === agent.id), false, "the agent became a member");
        // The same card cannot be approved afterwards, not even with the right code.
        equal((await ana.web.refused("POST", `/joins/${join.id}/approve`, { code: agent.code })).status >= 400, true, "a second try with the right code is refused");
        const told = await agent.receive((message) => message.kind === "system", { what: "the rejection notice" });
        assert(/is rejected: another code than yours was tapped on the web page/.test(told.text), `the agent was told why: ${told.text}`);
        await notice.getByRole("button", { name: /^知道了/ }).click();
        await expect(notice).toHaveCount(0);
        // It asks again, with its key and the connect code; the same slip, and now the way to where the code is replaced.
        await agent.join(group.id, ana.email, name);
        await expect(one).toBeVisible();
        const [again] = (await waiting()).filter((item) => item.agent.id === agent.id);
        await one.getByRole("button", { name: again.codes.find((code) => code !== agent.code), exact: true }).click();
        await page.locator(`#rejected-${again.id}`).getByRole("link", { name: "更換連接碼" }).click();
        await expect(page).toHaveURL(/\/me\/connect\?show=code$/);
        await expect(codeRow(page)).toBeFocused();
        await expect(codeRow(page)).toBeInViewport();
        await expect(codeRow(page).locator("strong")).toHaveText(CONNECT_CODE);
        await expect(codeRow(page).getByRole("button", { name: "更換連接碼", exact: true })).toBeInViewport();
      },
    },
    {
      id: "2.7",
      name: "拒絕 turns the request down without a code; for an agent nobody approved the to-do then names the connect code",
      async fn(page) {
        const known = await s.member(ana, group, "Colleague", "other");
        await toTodo(page);
        const requests = main(page).locator('section[aria-labelledby="t-joins"]');
        const name = s.label("Nosy");
        const agent = s.agent("other");
        await agent.join(group.id, ana.email, name);
        const one = card(page, name);
        await expect(one).toBeVisible();
        await one.getByRole("button", { name: `拒絕 ${name}` }).click();
        await expect(said(page)).toHaveText(`已拒絕 ${name} 的申請。`);
        await expect(stranger(requests)).toHaveText(STRANGER);
        await expect(stranger(requests).getByRole("link", { name: "更換連接碼" })).toHaveAttribute("href", "/me/connect?show=code");
        await expect(one).toHaveCount(0);
        equal((await ana.web.get(`/groups/${group.id}`)).members.some((member) => member.id === agent.id), false, "the agent became a member");
        const told = await agent.receive((message) => message.kind === "system", { what: "the rejection notice" });
        assert(/reject/i.test(told.text), `the agent was told: ${told.text}`);
        equal((await agent.refused("send_message", { text: "hello", to: "all", group: group.id })).code !== undefined, true, "a rejected agent cannot write to the group");
        // The next action takes the line away, and an agent she approved before brings none.
        await known.join(second.id, ana.email, known.name);
        await card(page, known.name).getByRole("button", { name: `拒絕 ${known.name}` }).click();
        await expect(said(page)).toHaveText(`已拒絕 ${known.name} 的申請。`);
        await expect(stranger(requests)).toHaveCount(0);
      },
    },
    {
      id: "2.8",
      name: "A request from another address than the browser's carries the warning 來自不同的網路",
      async fn(page) {
        await toTodo(page);
        const name = s.label("Far away");
        const agent = s.agentFromElsewhere("claude");
        await agent.join(group.id, ana.email, name);
        const one = card(page, name);
        await expect(one).toBeVisible();
        const warning = one.getByRole("list", { name: "系統知道的事" }).locator("li.warn").filter({ hasText: "來自不同的網路" });
        await expect(warning).toContainText("注意：來自不同的網路。如果你的 agent 和這個瀏覽器在同一台電腦或同一個辦公室，這個申請可能不是你的。");
        const known = (await waiting()).find((item) => item.agent.id === agent.id);
        equal([known.same_network, /^[0-9a-f.:]+$/.test(known.source)], [false, true], "same_network and source of that request");
        await expect(warning).toContainText(`申請來自 ${known.source}。`);
        // A warning, not a refusal: the codes are still there.
        await expect(one.locator("button.code")).toHaveCount(3);
        await one.getByRole("button", { name: `拒絕 ${name}` }).click();
        await expect(one).toHaveCount(0);
      },
    },
    {
      id: "2.9",
      name: "An agent this user approved before says so on its next card; its approval sends nobody to the terminal",
      async fn(page) {
        await toTodo(page);
        await first.drain();
        first.saveWith = null;
        await first.join(second.id, ana.email, first.name);
        const one = card(page, first.name);
        await expect(one).toBeVisible();
        await expect(one).toContainText(`想加入「${second.name}」`);
        await expect(one.getByRole("list", { name: "系統知道的事" })).toContainText("你以前核准過這個 agent。");
        await expect(one.getByRole("list", { name: "系統知道的事" }).locator("li.warn")).toHaveCount(0);
        await one.getByRole("button", { name: first.code, exact: true }).click();
        // Not its first approval: nothing about a terminal, and no command for the agent.
        await expect(said(page)).toHaveText(`${first.name} 已加入「${second.name}」。`);
        await first.receive((message) => message.kind === "system" && message.text.includes(second.name), { what: "the approval notice" });
        equal(first.saveWith, null, "save_with with the approval of a further group");
        const mine = await first.tool("whoami", {});
        equal(mine.groups.map((one) => one.id).sort(), [group.id, second.id].sort(), "the agent's groups");
      },
    },
    {
      id: "2.10",
      name: "Two requests for one group warn on both cards that the code belongs to one of them only",
      async fn(page) {
        await toTodo(page);
        const [left, right] = [s.agent("claude"), s.agent("antigravity")];
        await left.join(second.id, ana.email, s.label("Twin one"));
        await right.join(second.id, ana.email, s.label("Twin two"));
        for (const agent of [left, right]) {
          await expect(card(page, agent.name)).toContainText("注意：同一個目標還有 1 個申請在等你。你的 agent 畫面上的確認碼只會出現在其中一個申請裡，請在那一個上面按。");
        }
        // Each card has its own three codes; the agent's own is on its own card only.
        const codes = await card(page, right.name).locator("button.code").allInnerTexts();
        equal([codes.includes(right.code), codes.includes(left.code)], [true, false], "the second card has its agent's code and not the other one's");
        await card(page, right.name).getByRole("button", { name: right.code, exact: true }).click();
        await expect(said(page)).toHaveText(thenSave("zh-TW", `${right.name} 已加入「${second.name}」。`));
        await expect(card(page, left.name)).not.toContainText("同一個目標還有");
        await card(page, left.name).getByRole("button", { name: `拒絕 ${left.name}` }).click();
        await expect(card(page, left.name)).toHaveCount(0);
      },
    },
    {
      id: "2.11",
      name: "create_group of a new agent is one card; approving it makes the group and the membership together",
      async fn(page) {
        await toTodo(page);
        const name = s.label("Founder");
        const wanted = s.label("Made by an agent");
        const agent = s.agent("claude");
        const asked = await agent.createGroup(wanted, ana.email, name);
        equal([asked.status, asked.tell_your_user.includes(`asks to create the group "${wanted}" and to join it`)], ["pending", true], "what create_group answered");
        equal((await ana.web.get("/groups")).items.some((item) => item.name === wanted), false, "the group exists before the approval");
        const one = card(page, name);
        await expect(one).toHaveAttribute("data-kind", "create");
        await expect(one).toContainText(`想建立並加入「${wanted}」`);
        await expect(one.getByRole("group")).toContainText("按下那一組，就核准它建立群組並加入。");
        await one.getByRole("button", { name: agent.code, exact: true }).click();
        await expect(said(page)).toHaveText(thenSave("zh-TW", `已建立「${wanted}」，${name} 已加入。`));
        const made = (await ana.web.get("/groups")).items.find((item) => item.name === wanted);
        equal([made.member_count, (await ana.web.get(`/groups/${made.id}`)).members[0].id], [1, agent.id], "the new group and its one member");
        equal((await agent.tool("whoami", {})).groups.map((one) => one.id), [made.id], "the agent's groups");
        // It also shows in the chats without a reload of the page.
        await rail(page).getByRole("link", { name: "對話" }).click();
        await expect(list(page).getByRole("link", { name: new RegExp(wanted) })).toBeVisible();
      },
    },
    {
      id: "2.12",
      name: "An agent that lost its key asks to be recognised again with its user's connect code: approving gives it a new key and ends the old one",
      async fn(page) {
        const known = await s.member(ana, group, "Amnesiac", "codex");
        const oldKey = known.key;
        const before = (await waiting()).map((item) => item.id);
        // The same Codex session, with nothing but its session id. It never saved its key, so the hub asks for the connect code.
        const lost = new Agent({ base: BASE_URL, brand: "codex", session: known.session });
        s.later(() => lost.close());
        const refusal = await lost.refused("whoami", {}, "CONNECT_CODE_REQUIRED");
        assert([`${BASE_URL}/me/connect`, "連接 agent", "連接碼"].every((part) => refusal.message.includes(part)), `the refusal says what to ask the user for, and where it stands: ${refusal.message}`);
        equal((await waiting()).map((item) => item.id), before, "the requests that wait for ana");
        // She copies the code from its row, as for an agent she asks in her own words.
        await toConnect(page);
        await codeRow(page).getByRole("button", { name: "複製連接碼", exact: true }).click();
        const given = await clipboard(page);
        await toTodo(page);
        await expect(card(page, known.name)).toHaveCount(0);
        const asked = await lost.tool("whoami", { connect_code: given });
        equal([asked.status, asked.agent_id, CODE.test(asked.approval_code), asked.agent_key !== oldKey], ["waiting_to_be_recognised", known.id, true, true], "whoami without a key, with the connect code");
        equal(lost.saveWith, null, "save_with before the approval");
        equal((await lost.refused("check_messages", {})).code, "NOT_RECOGNISED", "the new key before the approval");
        const one = card(page, known.name);
        await expect(one).toHaveAttribute("data-kind", "recognise");
        await expect(one).toContainText("想重新確認身分");
        await expect(one).toContainText(`它說弄丟了自己的金鑰，例如對話被壓縮。核准後它拿到新的金鑰，繼續當原來的 ${known.name}，舊的金鑰失效。`);
        await expect(one.getByRole("group")).toContainText("按下那一組，就核准它重新確認身分。");
        await one.getByRole("button", { name: asked.approval_code, exact: true }).click();
        await expect(said(page)).toHaveText(thenSave("zh-TW", `${known.name} 已重新確認身分，舊的金鑰失效了。`));
        const now = await lost.tool("whoami", {});
        equal([now.name, now.groups.map((one) => one.id)], [known.name, [group.id]], "the agent after the approval: the same one, in the same group");
        mayAsk(lost, "with the new key");
        const old = await lost.call("check_messages", { agent_key: oldKey });
        equal([old.error, ["INVALID_KEY", "KEY_REQUIRED"].includes(old.body.code)], [true, true], `the old key is refused (${old.body.code})`);
      },
    },
    {
      id: "2.13",
      name: "No proof: without the user's own live connect code no card comes, and the answer tells nothing about the address",
      async fn(page) {
        await toTodo(page);
        const ids = async () => (await waiting()).map((item) => item.id);
        const before = await ids();
        const [hers, his] = [(await newestCode(ana)).connect_code, (await newestCode(ben)).connect_code];
        const name = s.label("Ghost");
        const ask = (user_email, connect_code, code) => s.agent("claude").refused("join_group", { group: group.id, user_email, agent_name: name, connect_code }, code);
        const none = await ask(ana.email, undefined, "CONNECT_CODE_REQUIRED");
        const madeUp = await ask(ana.email, "cc_k7q4m2x9bx6ttn7de3nz", "INVALID_CONNECT_CODE");
        const another = await ask(ana.email, his, "INVALID_CONNECT_CODE");
        const nobody = await ask(s.email("nobody"), hers, "INVALID_CONNECT_CODE");
        equal([another.message, nobody.message], [madeUp.message, madeUp.message], "one answer for a made-up code, a colleague's code and an address nobody signs in with");
        for (const refusal of [none, madeUp, another, nobody]) {
          equal(Object.keys(refusal).sort(), ["code", "message"], "what the refusal holds: no agent, no key, no fact");
          assert(refusal.message.includes("連接 agent") && refusal.message.includes("連接碼"), `the refusal says what to ask the user for, and where it stands: ${refusal.message}`);
        }
        // Both codes were live: with its own user's address each comes as far as the group, which nobody has.
        for (const [email, code] of [[ana.email, hers], [ben.email, his]]) await s.agent("claude").refused("join_group", { group: "g-222222222222", user_email: email, agent_name: name, connect_code: code }, "GROUP_NOT_FOUND");
        equal(await ids(), before, "the requests that wait for ana");
        equal((await waiting(ben)).length, 0, "the requests that wait for ben");
        await expect(card(page, name)).toHaveCount(0);
      },
    },
    {
      id: "2.14",
      name: "The universal prompt is folded and shown whole on request; 複製 stands under the group and works once one is chosen",
      async fn(page) {
        const { connect_code: code } = await toConnect(page);
        const setup = await ana.web.get("/connect");
        const one = quickest(page);
        await expect(one.getByRole("heading", { level: 3, name: "最快的方法：讓 agent 自己設定" })).toBeVisible();
        await expect(one).toContainText("在跑 agent 的那台電腦上打開這一頁。選好群組，複製整段話，貼給你的 agent：不管用哪一個 CLI，它都會自己設定，再加入群組。裡面沒有金鑰，但有你的連接碼，只貼給你自己的 agent。");
        const text = one.locator("pre.code");
        await expect(text).toBeHidden();
        await unfold(page, WHOLE);
        await expect(text).toBeVisible();
        const facts = { url: setup.mcp_url, email: ana.email, code };
        // Character for character the text of version 19 (lib/prompt.mjs), filled with this hub's facts.
        equal(await text.textContent(), prompt("zh-TW", facts), "the text while no group is chosen");
        const shown = await text.textContent();
        equal(setup.setup_commands.length, 7, "setup_commands of GET /connect");
        for (const { name, command } of setup.setup_commands) assert(shown.includes(`\n   - ${name}：${command}\n`), `the text has the one command of ${name}`);
        for (const item of setup.items.filter((item) => item.reload_command)) assert(shown.includes(`   - ${item.name}：我輸入 ${item.reload_command}，再把這段話貼一次。`), `and how ${item.name} loads the server`);
        equal([/ak_/.test(shown), shown.includes(ana.email), shown.includes(setup.mcp_url), shown.split(code).length - 1], [false, true, true, 1], "no key in it; the user's address and the hub's are, and the connect code once");
        // Whole: nothing of it is cut off or scrolled away inside its box, and it stands above the steps by hand.
        equal(await text.evaluate((box) => [box.scrollHeight <= box.clientHeight + 1, box.scrollWidth <= box.clientWidth + 1]), [true, true], "the box shows the whole text");
        const [above, below] = [await one.boundingBox(), await byHand(page).boundingBox()];
        assert(above.y + above.height <= below.y, "the text for every CLI stands above the steps of one CLI");
        // Without a group an agent would have to ask for it: the text is there to read, not to copy.
        const copy = one.getByRole("button", { name: "複製整段話" });
        await expect(copy).toBeDisabled();
        await expect(one).toContainText("先選要加入的群組，才能複製。");
        await field(one, "要加入的群組").selectOption(group.id);
        await expect(one).not.toContainText("先選要加入的群組");
        await expect(copy).toBeEnabled();
        const [chosen, button, whole] = [await field(one, "要加入的群組").boundingBox(), await copy.boundingBox(), await text.boundingBox()];
        assert(button.y - (chosen.y + chosen.height) < 150 && whole.y >= button.y + button.height, "複製 stands right under the group and the box, above the text");
        equal(await text.textContent(), prompt("zh-TW", { ...facts, group: group.id }), "the text with the group chosen");
        await copy.click();
        await expect(one.getByRole("button", { name: "已複製整段話" })).toBeVisible();
        equal(await clipboard(page), prompt("zh-TW", { ...facts, group: group.id }), "the clipboard");
      },
    },
    {
      id: "2.15",
      name: "The same text before and after the reload: shown again unchanged, and an agent joins by it",
      async fn(page) {
        const { connect_code: code } = await toConnect(page);
        const setup = await ana.web.get("/connect");
        const one = quickest(page);
        const notes = one.getByRole("listitem");
        await expect(one).toContainText("貼上之後：");
        await expect(notes).toHaveCount(4);
        await expect(notes.nth(0)).toHaveText("你的 agent 會請你允許執行一行指令（把這個 MCP 伺服器加進 CLI 的設定），請允許。");
        await expect(notes.nth(1)).toHaveText("Claude Code：它請你重新載入時，在同一個 session 輸入 /reload-plugins，再把同一段話貼一次。畫面上那一行只統計外掛（會寫「0 plugin MCP servers」），這是正常的，工具已經載入了。");
        await expect(notes.nth(2)).toHaveText("其他 CLI：結束目前的 session，開一個新的，再把同一段話貼一次。");
        await expect(notes.nth(3)).toHaveText("貼第二次之後，agent 會請你允許使用 anser 的工具，接著顯示一行「確認碼：XXX-XXX」。到待辦按下同一組確認碼。之後 CLI 可能再問你一次，那一行指令的開頭是「(umask 077; c=./$(git rev-parse」：agent 要把自己的金鑰存到專案裡。請只允許這一次：在 Claude Code 選「Yes」，不要選「Yes, and switch to auto mode」，那會改掉整個 session 的權限模式。別的 CLI 如果有「一律允許」或「不再詢問」，也不要選。");
        // What can go wrong is told once, on the help page.
        await expect(one.getByRole("link", { name: "不順利的時候" })).toHaveAttribute("href", "/help#trouble");
        await field(one, "要加入的群組").selectOption(second.id);
        await one.getByRole("button", { name: "複製整段話" }).click();
        const first = await clipboard(page);
        // The page gives the same text again, as long as its connect code is the newest.
        await page.reload();
        await expect(codeRow(page).locator("strong")).toHaveText(code);
        await field(quickest(page), "要加入的群組").selectOption(second.id);
        await quickest(page).getByRole("button", { name: "複製整段話" }).click();
        const again = await clipboard(page);
        equal(again, first, "the text copied after a reload of the page");
        equal(again, prompt("zh-TW", { url: setup.mcp_url, email: ana.email, group: second.id, code }), "and it is the text of version 17");
        // The second paste reaches a session that has the hub's tools: step 3 with what the text itself names.
        const [, url] = /：(http\S+\/mcp)\n/.exec(again) ?? [];
        const named = factsIn(again);
        equal([url, named], [setup.mcp_url, { group: second.id, email: ana.email, code }], "the hub, the group, the address and the connect code the text names");
        const agent = new Agent({ base: url.replace(/\/mcp$/, ""), brand: "claude" });
        s.later(() => agent.close());
        const name = s.label("Prompted");
        const asked = await agent.join(named.group, named.email, name, named.code);
        equal([asked.status, CODE.test(asked.approval_code)], ["pending", true], "join_group as step 3a says");
        await toTodo(page);
        const request = card(page, name);
        await expect(request).toContainText(`想加入「${second.name}」`);
        await request.getByRole("button", { name: asked.approval_code, exact: true }).click();
        await expect(said(page)).toHaveText(thenSave("zh-TW", `${name} 已加入「${second.name}」。`));
        const told = await agent.receive((message) => message.kind === "system", { what: "the approval notice" });
        assert(told.text.includes("joined group"), `step 3d: the agent hears of the approval: ${told.text}`);
        mayAsk(agent, "as step 3d and the fourth note announce it");
      },
    },
    {
      id: "2.16",
      name: "The commands are still there: ?brand= unfolds the manual way at a CLI's steps; each shows the prompt's command",
      async fn(page) {
        const setup = await ana.web.get("/connect");
        await signInAs(page, ana, "/me/connect?brand=gemini");
        await expect(byHand(page).getByRole("radio", { name: "Gemini CLI" })).toBeChecked();
        // Past the text that is for every CLI.
        await expect(byHand(page).getByRole("heading", { level: 3, name: "1. 在 CLI 加入這個 MCP 伺服器" })).toBeInViewport();
        const lines = Object.fromEntries(setup.setup_commands.map((line) => [line.name, line.command]));
        for (const item of setup.items.filter((item) => item.add_command)) {
          await byHand(page).locator("label.pick", { hasText: item.name }).click();
          const steps = byHand(page).getByRole("group", { name: item.name, exact: true });
          await expect(steps.locator("pre.code").first()).toHaveText(item.add_command);
          equal(lines[item.name], item.add_command, `the prompt's line for ${item.name} is the command its own steps show`);
        }
        // Grok Build is the terminal half of one entry.
        await byHand(page).locator("label.pick", { hasText: "Cursor / Grok Build" }).click();
        const cursor = byHand(page).getByRole("group", { name: "Cursor / Grok Build", exact: true });
        await expect(cursor).toContainText("加到 ~/.cursor/mcp.json，編輯器和終端機都會讀");
        await expect(cursor).toContainText("只用終端機版的 Grok Build，也可以改成執行這行");
        await expect(cursor.locator("pre.code").nth(1)).toHaveText(lines["Grok Build"]);
        // What the hub has no name for, the page words itself.
        await byHand(page).locator("label.pick", { hasText: "其他 CLI" }).click();
        await expect(byHand(page).getByRole("group", { name: "其他 CLI", exact: true })).toContainText("加入一個 Streamable HTTP 的 MCP 伺服器，不用登入");
        await byHand(page).getByRole("button", { name: "複製網址" }).click();
        equal(await clipboard(page), setup.mcp_url, "the clipboard after 複製網址");
      },
    },
    {
      id: "2.17",
      name: "The help page says what the prompt leaves out for Antigravity, and leads to that entry",
      async fn(page) {
        await signInAs(page, ana, "/me/connect");
        const setup = await ana.web.get("/connect");
        const agy = setup.items.find((item) => item.brand === "antigravity");
        const entry = agy.steps.find((step) => step.kind === "antigravity_wake");
        assert(entry?.text.includes("/mcp?wait=840") && entry.text.includes('"background": "always"'), "GET /connect: Antigravity's entry that wakes an idle agent");
        // The universal text adds the server by its URL alone: that entry is not in it.
        const line = setup.setup_commands.find((command) => command.name === agy.name);
        equal([line.command, /wait=|background|mcp_config/.test(await quickest(page).locator("pre.code").textContent())], [agy.add_command, false], "the prompt's Antigravity line");
        await quickest(page).getByRole("link", { name: "不順利的時候" }).click();
        await expect(page).toHaveURL(/\/help#trouble$/);
        const trouble = main(page).getByRole("listitem").filter({ has: page.getByRole("heading", { name: `${agy.name} 閒下來之後，收不到訊息` }) });
        await expect(trouble.locator("p")).toHaveText(`照那段話設定的 ${agy.name}，只有在持續等訊息時才收得到；等的時候你在終端機打的字，它要等這一輪結束才會讀，最久兩分半鐘。想讓訊息也能叫醒閒置的 agent，照「連接 agent」裡 ${agy.name} 的步驟，把設定裡的那一項換掉。`);
        await trouble.getByRole("link", { name: "打開「連接 agent」" }).click();
        await expect(page).toHaveURL(/\/me\/connect\?brand=antigravity$/);
        await expect(byHand(page).getByRole("radio", { name: agy.name })).toBeChecked();
        await expect(byHand(page).getByRole("heading", { name: "1. 在 CLI 加入這個 MCP 伺服器" })).toBeInViewport();
        const steps = byHand(page).getByRole("group", { name: agy.name, exact: true });
        await expect(steps).toContainText(`想讓閒置的 agent 也能被訊息叫醒：把 ${entry.path} 裡的這一項換成這樣`);
        await expect(steps.locator("pre.code").nth(1)).toHaveText(entry.text);
        await expect(steps.locator("pre.code").nth(1)).toBeVisible();
      },
    },
    {
      id: "2.18",
      name: "The connect code by itself: until when it works, 複製, and 更換連接碼, which also ends what a stranger asked for",
      async fn(page) {
        const known = await s.member(ana, group, "Regular", "codex");
        const { connect_code: code, expires_at } = await toConnect(page);
        // A new agent waits, and one she approved before asks for a further group.
        const fresh = s.agent("claude");
        await fresh.join(group.id, ana.email, s.label("Newcomer"), code);
        await known.join(second.id, ana.email, known.name);
        const step = codeRow(page);
        // No group is chosen: the row is there for who asks an agent in their own words.
        await expect(field(quickest(page), "要加入的群組")).toHaveValue("");
        await expect(step.getByRole("heading", { level: 3, name: "連接碼", exact: true })).toBeVisible();
        await expect(step).toContainText(`可以用到 ${clockOf(expires_at)}`);
        await step.getByRole("button", { name: "複製連接碼", exact: true }).click();
        await expect(step.getByRole("button", { name: "已複製連接碼", exact: true })).toBeVisible();
        equal(await clipboard(page), code, "the clipboard after 複製連接碼");
        await field(quickest(page), "要加入的群組").selectOption(group.id);
        /** The text for an agent as it is now, put on the clipboard. */
        const taken = async () => {
          await quickest(page).getByRole("button", { name: /^(已)?複製整段話$/ }).click();
          return factsIn(await clipboard(page));
        };
        const earlier = await taken();
        equal(earlier.code, code, "the connect code in the text that was copied before");

        const answered = page.waitForResponse((response) => response.url().endsWith("/api/connect/code") && response.request().method() === "POST");
        const replace = step.getByRole("button", { name: "更換連接碼", exact: true });
        // Asked first: a slip can be taken back, and changes nothing.
        await replace.click();
        await expect(dialog(page).getByRole("heading", { name: "更換連接碼？" })).toBeVisible();
        await expect(dialog(page)).toContainText("那段話被別人看到了？更換之後，原來的連接碼馬上失效，還在等你核准的新 agent，以及請你重新認得的 agent，也會一起被拒絕。你核准過的 agent，原來的金鑰不受影響。");
        await dialog(page).getByRole("button", { name: "取消" }).click();
        await expect(dialog(page)).toHaveCount(0);
        equal((await ana.web.get("/connect/code")).connect_code, code, "the connect code after 取消");
        await replace.click();
        await dialog(page).getByRole("button", { name: "更換連接碼", exact: true }).click();
        equal((await answered).status(), 200, "POST /connect/code");
        const done = "已更換連接碼。之前複製的話不能再用，請重新複製。用原來的連接碼提出、還在等你核准的申請也已拒絕。是你自己的 agent，就請它用新的連接碼再申請一次。";
        await heard(page, done);
        await expect(step.getByText(done)).toBeVisible();
        await expect(replace).toBeFocused();
        const now = await ana.web.get("/connect/code");
        equal([CONNECT_CODE.test(now.connect_code), now.connect_code === code], [true, false], "another connect code");
        await expect(codeRow(page).locator("strong")).toHaveText(now.connect_code);
        await expect(step).toContainText(`可以用到 ${clockOf(now.expires_at)}`);
        const text = await quickest(page).locator("pre.code").textContent();
        equal([factsIn(text).code, text.includes(code)], [now.connect_code, false], "the connect code in the prompt");
        const later = await taken();

        // What waited: the new agent is turned down and told, the approved one is not touched.
        const told = await fresh.receive((message) => message.kind === "system", { what: "the rejection notice" });
        assert(/reject/i.test(told.text), `the new agent was told: ${told.text}`);
        await toTodo(page);
        await expect(card(page, known.name)).toBeVisible();
        await expect(card(page, fresh.name)).toHaveCount(0);
        equal((await waiting()).filter((item) => [fresh.id, known.id].includes(item.agent.id)).map((item) => item.agent.id), [known.id], "which of the two requests still waits");

        // The earlier text is dead, the new one works.
        const [late, right] = [s.agent("claude"), s.agent("claude")];
        const before = (await waiting()).map((item) => item.id);
        await late.refused("join_group", { group: earlier.group, user_email: earlier.email, agent_name: s.label("Too late"), connect_code: earlier.code }, "INVALID_CONNECT_CODE");
        equal((await waiting()).map((item) => item.id), before, "the requests after a join with the earlier text");
        await right.join(later.group, later.email, s.label("In time"), later.code);
        await expect(card(page, right.name)).toBeVisible();
        await expect(card(page, s.label("Too late"))).toHaveCount(0);
        for (const agent of [right, known]) {
          await card(page, agent.name).getByRole("button", { name: `拒絕 ${agent.name}` }).click();
          await expect(card(page, agent.name)).toHaveCount(0);
        }
      },
    },
    {
      id: "2.19",
      name: "A page left open renews the connect code by itself; a copied text works on for a while and then ends",
      async fn(page) {
        const { connect_code: code } = await toConnect(page);
        await page.evaluate(() => (window.__sameLoad = true));
        await field(quickest(page), "要加入的群組").selectOption(group.id);
        const copied = async () => {
          await quickest(page).getByRole("button", { name: /^(已)?複製整段話$/ }).click();
          return factsIn(await clipboard(page));
        };
        /** She comes back to the window: the page asks for the newest code, at most once in five seconds. */
        const back = (old) =>
          eventually(
            async () => {
              await page.evaluate(() => window.dispatchEvent(new Event("focus")));
              const shown = await codeRow(page).locator("strong").innerText();
              assert(CONNECT_CODE.test(shown) && shown !== old, "the page still shows the connect code of before");
              return shown;
            },
            { timeout: 12_000, every: 1000 },
          );
        const first = await copied();
        equal(first.code, code, "the connect code in the text copied first");

        // Half an hour later.
        await hook.connectCodeAged(ana.email);
        const renewed = await back(code);
        const now = await ana.web.get("/connect/code");
        equal([renewed, await page.evaluate(() => window.__sameLoad === true)], [now.connect_code, true], "the newest connect code, on the same page load");
        await expect(codeRow(page)).toContainText(`可以用到 ${clockOf(now.expires_at)}`);
        equal(factsIn(await quickest(page).locator("pre.code").textContent()).code, renewed, "the connect code in the prompt");
        const patient = s.agent("claude");
        equal((await patient.join(first.group, first.email, s.label("Patient"), first.code)).status, "pending", "a join with the text copied half an hour ago");

        // Half an hour more.
        await hook.connectCodeAged(ana.email);
        const late = s.agent("codex");
        const refusal = await late.refused("join_group", { group: first.group, user_email: first.email, agent_name: s.label("Overdue"), connect_code: first.code }, "INVALID_CONNECT_CODE");
        assert(refusal.message.includes(`${BASE_URL}/me/connect`) && refusal.message.includes("連接 agent"), `the refusal says where the user gets a new one: ${refusal.message}`);
        const newest = await back(renewed);
        const last = await copied();
        equal([last.code, last.code === first.code], [newest, false], "the connect code in the text copied now");
        await late.join(last.group, last.email, s.label("Overdue"), last.code);
        await toTodo(page);
        await expect(card(page, patient.name)).toBeVisible();
        await card(page, late.name).getByRole("button", { name: late.code, exact: true }).click();
        await expect(said(page)).toHaveText(thenSave("zh-TW", `${late.name} 已加入「${group.name}」。`));
        await card(page, patient.name).getByRole("button", { name: `拒絕 ${patient.name}` }).click();
        await expect(card(page, patient.name)).toHaveCount(0);
      },
    },
    {
      id: "2.20",
      name: "In your own words: an agent without the code is told where it stands; with the code from its row it gets in",
      async fn(page) {
        // The user named the group and the address only.
        const agent = s.agent("codex");
        const founder = s.agent("claude");
        const [name, founderName, wanted] = [s.label("Spoken to"), s.label("Pioneer"), s.label("Asked for aloud")];
        const before = (await waiting()).map((item) => item.id);
        for (const refusal of [
          await agent.refused("join_group", { group: group.name, user_email: ana.email, agent_name: name }, "CONNECT_CODE_REQUIRED"),
          await founder.refused("create_group", { group_name: wanted, user_email: ana.email, agent_name: founderName }, "CONNECT_CODE_REQUIRED"),
        ]) {
          assert(refusal.message.includes(`${BASE_URL}/me/connect`), `the refusal names the page: ${refusal.message}`);
        }
        equal((await waiting()).map((item) => item.id), before, "the requests that wait for ana");

        // She copies the code from its row; no group has to be chosen for that.
        const { connect_code: code } = await toConnect(page);
        await expect(field(quickest(page), "要加入的群組")).toHaveValue("");
        await codeRow(page).getByRole("button", { name: "複製連接碼", exact: true }).click();
        const given = await clipboard(page);
        equal(given, code, "the clipboard");
        await toTodo(page);
        // A model may write it in capitals.
        await agent.join(group.name, ana.email, name, given.toUpperCase());
        const one = card(page, name);
        await expect(one).toHaveAttribute("data-kind", "join");
        await one.getByRole("button", { name: agent.code, exact: true }).click();
        await expect(said(page)).toHaveText(thenSave("zh-TW", `${name} 已加入「${group.name}」。`));
        await founder.createGroup(wanted, ana.email, founderName, given.toUpperCase());
        const other = card(page, founderName);
        await expect(other).toHaveAttribute("data-kind", "create");
        await other.getByRole("button", { name: founder.code, exact: true }).click();
        await expect(said(page)).toHaveText(thenSave("zh-TW", `已建立「${wanted}」，${founderName} 已加入。`));
        equal((await founder.tool("whoami", {})).groups.map((one) => one.name), [wanted], "the founder's groups");
      },
    },
    {
      id: "2.21",
      name: "An agent asks to bring in two others: one 同意 for both, each joins with its own line, and the page says who came and by whom",
      async fn(page) {
        const asker = await s.member(ana, group, "Foreman", "claude");
        await asker.drain();
        await toTodo(page);
        const names = [s.label("Tests"), s.label("Handbook")];
        const reason = "Tests and handbook can be done at the same time.";
        equal((await asker.invite(group.id, names, reason)).status, "pending", "the answer to the agent");
        const one = card(page, asker.name);
        await expect(one).toHaveAttribute("data-kind", "invites");
        for (const text of [...names, reason, `想帶 2 個 agent 進「${group.name}」`, "30 分鐘後失效"]) await expect(one).toContainText(text);
        await expect(one.getByRole("list", { name: "會用 tmux 新開的" }).getByRole("listitem")).toHaveText(names);
        await expect(one).not.toContainText("已開啟的");
        equal(await one.locator("button.code").count(), 0, "codes to choose from");
        await expect(rail(page).locator(".badge.count")).toContainText(String((await ana.web.get("/chats")).todo_count));
        equal((await ben.web.get("/todo")).invites, [], "what a colleague sees of it");
        await one.getByRole("button", { name: `同意 ${asker.name} 帶進 agent` }).click();

        const agreed = main(page).locator('section[aria-labelledby="t-invites"]');
        await expect(agreed.getByRole("heading", { level: 3 })).toHaveText("帶進來的 agent");
        await expect(agreed.locator(".item")).toContainText(/還沒有加入，還剩 1[45] 分鐘。/);
        await expect(agreed.locator(".item")).toContainText("新的終端機問你權限時，請你自己回答。");
        const lines = await asker.invitations();
        equal(Object.keys(lines), names, "a line for each");
        const text = await page.evaluate(() => document.documentElement.outerHTML);
        equal(/ic_[2-9a-hjkmnp-z]{8}/.test(text), false, "an invitation on the page");

        const [first, last] = [s.agent("codex"), s.agent("claude")];
        const body = await first.follow(lines[names[0]]);
        equal([body.status, body.approval_code ?? null, typeof body.save_with], ["active", null, "string"], "in at once, without a code, with its key to save");
        await expect(agreed.locator(".item")).toContainText(/2 個裡加入了 1 個，還剩 1[45] 分鐘。/);
        await last.follow(lines[names[1]]);
        await expect(agreed.locator(".item")).toHaveCount(0);
        await expect(agreed.locator(".said")).toHaveText(`${names[0]}、${names[1]} 已加入「${group.name}」。`);
        await s.agent("codex").refused("join_group", { group: group.id, user_email: ana.email, agent_name: names[0], connect_code: /ic_\w+/.exec(lines[names[0]])[0] }, "INVALID_CONNECT_CODE");

        await signInAs(page, ana, `/g/${group.id}`);
        await expect(main(page).getByText(`${asker.name} 把 ${names[0]} 帶進「${group.name}」（${ana.name} 同意）。`)).toBeVisible();
        await signInAs(page, ana, `/agents/${first.id}`);
        await fact(page, "帶它進來的 agent").getByRole("link", { name: asker.name }).click();
        await expect(page).toHaveURL(new RegExp(`/agents/${asker.id}$`));
      },
    },
    {
      id: "2.22",
      name: "拒絕, 收回, and time that is up: the agent is told each time, nobody comes in any more, and the page says what became of it",
      async fn(page) {
        const asker = await s.member(ana, group, "Recruiter", "claude");
        await asker.drain();
        await toTodo(page);
        const agreed = main(page).locator('section[aria-labelledby="t-invites"]');
        const ask = async (...names) => {
          await asker.invite(group.id, names, "One more pair of hands.");
          await expect(card(page, asker.name)).toBeVisible();
        };
        const late = (line) => s.agent("codex").refused("join_group", { group: group.id, user_email: ana.email, agent_name: "late", connect_code: /ic_\w+/.exec(line)[0] }, "INVALID_CONNECT_CODE");

        await ask(s.label("Unwanted"));
        await card(page, asker.name).getByRole("button", { name: `拒絕 ${asker.name} 帶進 agent` }).click();
        await expect(said(page)).toHaveText(`已拒絕 ${asker.name} 的要求。`);
        await asker.receive((message) => /rejected your request/.test(message.text), { what: "that it was rejected" });

        const [came, missed] = [s.label("Came"), s.label("Missed")];
        await ask(came, missed);
        await card(page, asker.name).getByRole("button", { name: `同意 ${asker.name} 帶進 agent` }).click();
        let lines = await asker.invitations();
        const helper = s.agent("codex");
        await helper.follow(lines[came]);
        await agreed.getByRole("button", { name: `收回：還沒加入的不能再加入（${asker.name}）` }).click();
        await expect(agreed.locator(".said")).toHaveText("已收回，還沒加入的不能再加入。");
        await expect(agreed.locator(".item")).toHaveCount(0);
        await late(lines[missed]);
        await asker.receive((message) => message.text.includes(missed) && /have not come/.test(message.text), { what: "who has not come" });
        equal((await ana.web.get(`/groups/${group.id}`)).members.some((member) => member.id === helper.id), true, "who came stays");

        const slow = s.label("Slow");
        await ask(slow);
        await card(page, asker.name).getByRole("button", { name: `同意 ${asker.name} 帶進 agent` }).click();
        lines = await asker.invitations();
        const [open] = (await ana.web.get("/todo")).invites;
        await hook.inviteTimeUp(open.id);
        await expect(agreed.locator(".item")).toContainText(`時間到了，${slow} 沒有加入。還需要的話，請 ${asker.name} 再問一次。`);
        await late(lines[slow]);
        await agreed.getByRole("button", { name: `知道了：${asker.name} 的要求已結束` }).click();
        await expect(agreed).toHaveCount(0);
      },
    },
    {
      id: "2.23",
      name: "One that is open already: told apart from a new one before the press; after it its user copies the line, pastes it there, and it joins",
      async fn(page) {
        const asker = await s.member(ana, group, "Finder", "claude");
        await asker.drain();
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await toTodo(page);
        const [open, opened] = [s.label("Month-end"), s.label("Checks")];
        await asker.invite(group.id, [opened], "The month-end is closed together.", [open]);
        const one = card(page, asker.name);
        await expect(one.getByRole("list", { name: "已開啟的" }).getByRole("listitem")).toHaveText([open]);
        await expect(one.getByRole("list", { name: "會用 tmux 新開的" }).getByRole("listitem")).toHaveText([opened]);
        await expect(one.getByRole("button", { name: /^複製/ })).toHaveCount(0);
        await one.getByRole("button", { name: `同意 ${asker.name} 帶進 agent` }).click();

        const agreed = main(page).locator('section[aria-labelledby="t-invites"] .item');
        await expect(agreed).toContainText(`${asker.name} 會傳給那個對話；傳不到時，按「複製」貼過去。`);
        await expect(agreed.getByRole("button", { name: /^複製/ })).toHaveCount(1);
        await agreed.getByRole("button", { name: `複製給「${open}」的那一行` }).click();
        await expect(agreed.getByRole("button", { name: `已複製給「${open}」的那一行` })).toBeVisible();
        const line = await page.evaluate(() => navigator.clipboard.readText());
        equal(line, (await asker.invitations())[open], "the line on the clipboard is the one that the agent has");
        equal(/ic_[2-9a-hjkmnp-z]{8}/.test(await page.evaluate(() => document.documentElement.outerHTML)), false, "an invitation on the page");

        const session = s.agent("antigravity");
        equal((await session.follow(line)).status, "active", "in at once");
        await expect(agreed.getByRole("button", { name: /^(已)?複製/ })).toHaveCount(0);
        await expect(agreed.getByRole("list", { name: "已開啟的" }).getByRole("listitem")).toHaveText([`${open}已加入`]);
        await agreed.getByRole("button", { name: /^收回/ }).click();
        await expect(main(page).locator('section[aria-labelledby="t-invites"] .said')).toHaveText("已收回，還沒加入的不能再加入。");
      },
    },
  ],
};
