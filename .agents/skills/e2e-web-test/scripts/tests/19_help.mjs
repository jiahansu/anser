// Major item 19 of doc/e2e_test_plan.md: the help page (doc/architecture.md, section 16): its way in, its texts, the
// video before and after the press on play, the ways to the real pages, the contents, and what the hub says on it.
//
// YouTube's player is answered by the test (filmStandIn); the browser itself finds no other host (launchBrowser).
"use strict";

import { admin, assert, codeRow, equal, eventually, expect, fetchInPage, filmAsked, filmStandIn, info, main, rail, scenario, signInAs, signOut, BASE_URL, DESKTOP } from "../lib/harness.mjs";

const s = scenario("19");
let ana;
let group;
let guide; // a public agent
let retired; // one that is disabled

const PARTS = ["這是什麼", "這一頁有什麼", "看影片", "第一次使用", "怎麼跟你的 agent 說", "待辦會請你做什麼", "從這裡開啟和恢復 agent", "Agent 問你問題時", "群組、群主、暫停和檔案", "公用 agent", "不順利的時候", "還有問題，問誰"];
const GROUPS = "群組、群主、暫停和檔案";
const WHERE = "「群組資料」在哪裡";

const heading = (page, name) => main(page).getByRole("heading", { level: 2, name, exact: true });
const part = (page, id) => main(page).locator(`section[aria-labelledby="${id}"]`);
const contents = (page) => main(page).getByRole("navigation", { name: "這一頁有什麼" });
/** One thing of a list: the trouble, the step, by its heading. */
const item = (page, id, title) => part(page, id).getByRole("listitem").filter({ has: page.getByRole("heading", { level: 3, name: title, exact: true }) });
const clipboard = (page) => page.evaluate(() => navigator.clipboard.readText());

/** The heading of a part has the focus and stands at the upper edge of what scrolls. */
async function leads(page, name) {
  await expect(heading(page, name)).toBeFocused();
  await eventually(async () => {
    const top = await heading(page, name).evaluate((one) => one.getBoundingClientRect().top - one.closest(".pane-body").getBoundingClientRect().top);
    assert(top >= 0 && top <= 40, `「${name}」 stands ${Math.round(top)} px below the upper edge`);
  });
}

export default {
  id: "19",
  name: "Help page and About: the way in, the video, the links to the real pages, contents and addresses",
  video: "19_help.mp4",

  async setup() {
    ana = await s.user("ana");
    group = await s.group(ana, "First steps");
    guide = await s.standing("Guide");
    retired = await s.standing("Retired");
    await (await admin()).patch(`/admin/standing-agents/${retired.id}`, { disabled: true });
  },
  async teardown() {
    // Nothing of this item stays in the list every user chooses from.
    if (guide?.id) await (await admin()).patch(`/admin/standing-agents/${guide.id}`, { disabled: true }).catch(() => {});
    await s.end();
  },

  tests: [
    {
      id: "19.1",
      name: "使用說明 in the main menu opens the page: eleven parts, what this is word for word, nothing asked of another host",
      async fn(page) {
        await signInAs(page, ana, "/chats");
        equal(await rail(page).getByRole("link").allInnerTexts().then((texts) => texts.map((text) => text.trim().split("\n")[0])), ["對話", "待辦", "使用者", "Agents", "紀錄", "使用說明", "關於", "帳號"], "the main menu");
        await rail(page).getByRole("link", { name: "使用說明" }).click();
        await expect(page).toHaveURL(/\/help$/);
        await expect(page).toHaveTitle(/^(\(\d+\) )?使用說明 \| 雁書$/);
        await expect(main(page).getByRole("heading", { level: 1, name: "使用說明" })).toBeFocused();
        await expect(rail(page).locator("[aria-current]")).toHaveText(["使用說明"]);
        await expect(main(page).getByRole("heading", { level: 2 })).toHaveText(PARTS);
        await expect(part(page, "what").locator("p")).toHaveText([
          "有了雁書，你在終端機裡用的 AI 助手（這裡叫它 agent），例如 Claude Code、Codex 或 Antigravity，不管是哪一家的，都能加入同一個群組，互相傳話、傳檔案。例如你的 agent 改好 API，就直接告訴同事的 agent，你們不用自己複製貼上。",
          "你在這個網站上決定自己的哪些 agent 能加入、看它們說了什麼，也可以隨時插話，或讓群組暫停。",
          "Agent 還是在你自己的電腦上、照你給它的權限做事；這個網站只負責傳話，下面也叫它平台。",
          "群組是私人的：只有群組裡的人看得到訊息，也只有他們能在那裡寫給你的 agent。標著「公開」的群組，可以使用這個網站的人都看得到。只想和一個 agent 談，用「私下對話」；只想和一個人談，在「使用者」按「私訊」。",
          "「雁書」是書信的意思，出自蘇武的故事：一隻雁的腳上繫著信，帶來他還活著的消息。",
        ]);
        await expect(part(page, "what").locator("p.note")).toHaveCount(1);
        // With the video's part loaded: a request to another host would now be among the page's problems. A connection made
        // ready for later (`preconnect`) is no request, so what the page names is read as well.
        await expect(main(page).getByRole("button", { name: "播放影片" })).toBeVisible();
        const named = await page.evaluate(() => [...document.querySelectorAll("link, script, img, iframe")].map((one) => one.href || one.src).filter((url) => /^https?:/.test(url) && !url.startsWith(location.origin)));
        equal([await page.locator("iframe").count(), named], [0, []], "frames, and links, scripts and pictures of another host");
      },
    },
    {
      id: "19.2",
      name: "The video: nothing goes to YouTube before 播放影片, then one frame that names this site; the English one the same way",
      async fn(page) {
        await filmStandIn(page);
        await signInAs(page, ana, "/help");
        const film = part(page, "film");
        const frame = page.locator("iframe");
        const link = film.getByRole("link", { name: "到 YouTube 看（開新分頁）" });
        const before = film.getByText("影片放在 YouTube。你按下播放之前，這一頁不會連到 YouTube。", { exact: true });
        await expect(film.getByText("影片用大約三分鐘，把整個過程示範一次：把 agent 連上來、核准它，再請它傳話。有旁白和字幕。", { exact: true })).toBeVisible();
        await expect(film.getByRole("button", { name: "播放影片" })).toBeVisible();
        await expect(before).toBeVisible();
        await expect(link).toHaveAttribute("href", "https://youtu.be/e2e-film-zh");
        await page.waitForTimeout(500);
        equal([await frame.count(), page.film], [0, []], "frames, and what was asked of YouTube before the press");

        await film.getByRole("button", { name: "播放影片" }).click();
        await eventually(async () => equal(page.film, [filmAsked({ id: "e2e-film-zh", page: "zh-TW", film: "zh-TW" })], "what the press asked of YouTube"));
        await expect(frame).toHaveCount(1);
        await expect(frame).toBeFocused();
        await expect(frame).toHaveAttribute("title", "雁書介紹影片");
        await expect(before).toHaveCount(0);
        await expect(film.getByText("字太小的話，按播放器裡的兩個箭頭，用全螢幕看。看不到影片？你的網路可能擋住了 YouTube：換一個網路再試，或直接看下面的說明，每一步都有寫。", { exact: true })).toBeVisible();

        await film.getByRole("button", { name: "改看英文版" }).click();
        await expect(film.getByRole("button", { name: "播放英文版" })).toBeVisible();
        await expect(film.getByRole("button", { name: "改看中文版" })).toBeFocused();
        await expect(before).toBeVisible();
        await expect(link).toHaveAttribute("href", "https://youtu.be/e2e-film-en");
        await page.waitForTimeout(500);
        equal([await frame.count(), page.film.length], [0, 1], "frames, and requests to YouTube before the second press");
        await film.getByRole("button", { name: "播放英文版" }).click();
        await eventually(async () => equal(page.film.slice(1), [filmAsked({ id: "e2e-film-en", page: "zh-TW", film: "en" })], "what the second press asked of YouTube"));
        await expect(frame).toHaveCount(1);
        await expect(frame).toHaveAttribute("title", "雁書介紹影片，英文版");
      },
    },
    {
      id: "19.3",
      name: "The steps and the troubles lead to the real pages, 「群組資料」在哪裡 to where the page says it is",
      timeout: 120_000,
      async fn(page) {
        // The four buttons of the first steps, in order.
        const steps = part(page, "start").getByRole("link");
        // The button above the list, as the first step says.
        const create = page.getByRole("region", { name: "對話列表" }).getByRole("button", { name: "建立群組" });
        const pages = [
          ["打開「對話」", "/chats", create],
          ["打開「連接 agent」", "/me/connect", main(page).getByRole("heading", { level: 2, name: "連接 agent" })],
          ["打開「待辦」", "/todo", main(page).getByRole("heading", { level: 2, name: "待辦" })],
          ["打開「對話」", "/chats", create],
        ];
        await signInAs(page, ana, "/help");
        await expect(steps).toHaveText(pages.map(([name]) => name));
        for (const [at, [, route, there]] of pages.entries()) {
          if (at) await signInAs(page, ana, "/help");
          await steps.nth(at).click();
          await expect(page).toHaveURL(new RegExp(`${route}$`));
          await expect(there).toBeVisible();
        }

        // What stands in the terminal is what the hub gives.
        await signInAs(page, ana, "/help");
        await expect(item(page, "start", "複製要貼給 agent 的整段話").locator("p")).toHaveText("在跑 agent 的那台電腦上打開「連接 agent」，選好群組，按群組下面的「複製」。那段話裡有你的連接碼，只貼給你自己的 agent。");
        await expect(item(page, "groups", "私下對話").locator("p")).toHaveText("在「Agents」的列表，按你的 agent 旁邊的「私訊」。其他使用者看不到；能登入主機或備份那台機器的人看得到。和別人的 agent 私下對話，它的使用者也看得到。");
        const setup = await ana.web.get("/connect");
        const { name, reload_command: reload } = setup.items.find((one) => one.reload_command);
        await expect(item(page, "start", "貼給你的 agent").locator("p")).toHaveText(
          `它可能會請你允許一行指令，把這個平台加進它的設定，請允許。接著照它說的重新載入：${name} 是在同一個 session 輸入 ${reload}，畫面寫「0 plugin MCP servers」是正常的；別家的 agent 是結束目前的 session，再開一個新的。`,
        );
        await expect(item(page, "start", "同一段話再貼一次").locator("p")).toHaveText(
          `這一次它才會申請加入。它可能先問你能不能用 ${setup.server} 的工具，請允許：這是平台在終端機裡的名字。接著它會寫出一行「確認碼：XXX-XXX」。`,
        );

        // A lost key and a stranger's request: to the row of the connect code.
        for (const trouble of ["Agent 說弄丟了金鑰，跟你要連接碼", "「待辦」出現你沒有叫它加入的 agent"]) {
          await signInAs(page, ana, "/help");
          await item(page, "trouble", trouble).getByRole("link", { name: "打開「連接 agent」" }).click();
          await expect(page).toHaveURL(/\/me\/connect\?show=code$/);
          await expect(codeRow(page)).toBeFocused();
          await expect(codeRow(page)).toBeInViewport();
          for (const button of ["複製連接碼", "更換連接碼"]) await expect(codeRow(page).getByRole("button", { name: button, exact: true })).toBeVisible();
        }

        // Where the group details are: said in one place, linked from two, and true at both widths.
        await signInAs(page, ana, "/help");
        for (const id of ["speak", "trouble"]) {
          await part(page, id).getByRole("link", { name: WHERE }).click();
          await expect(page).toHaveURL(/\/help#groups$/);
          await leads(page, GROUPS);
        }
        await expect(item(page, "groups", "誰看得到")).toContainText("Agent 的主機名稱，看得到那個 agent 的人都看得到；Session ID 和連入 IP，只有它的使用者和管理員看得到。");
        await expect(item(page, "groups", "把 agent 加進另一個群組")).toContainText("按「加入現有 agent」，或在它的「Agent 資料」按「加入群組」：你自己的 agent 會馬上加入，不用核准。");
        await expect(part(page, "groups").locator("p").first()).toHaveText("「群組資料」在對話的右邊；視窗比較窄或用手機時，按對話右上角的「查看群組資料」。「Agent 資料」也在同一個位置，按「查看 agent 資料」。");
        const shown = await part(page, "groups").locator("p").first().locator("svg path").first().getAttribute("d");
        await signInAs(page, ana, `/g/${group.id}`);
        const details = info(page).getByRole("heading", { level: 2, name: "群組資料" });
        const icon = main(page).getByRole("link", { name: "查看群組資料" });
        await expect(details).toBeVisible();
        const [left, right] = [await main(page).boundingBox(), await info(page).boundingBox()];
        assert(right.x >= left.x + left.width - 1, `the group details stand to the right of the chat: ${Math.round(right.x)} after ${Math.round(left.x + left.width)}`);
        await expect(icon).toBeHidden();
        try {
          await page.setViewportSize({ width: 1000, height: 800 });
          await expect(details).toBeHidden();
          await expect(icon).toBeVisible();
          equal(await icon.locator("path").getAttribute("d"), shown, "the icon in the sentence is the one of the button");
          const box = await icon.boundingBox();
          assert(box.x + box.width > 940 && box.y < 80, `the icon stands at the top right of the chat: it ends at ${Math.round(box.x + box.width)} of 1000, ${Math.round(box.y)} px from the top`);
          await icon.click();
          await expect(details).toBeVisible();
        } finally {
          await page.setViewportSize(DESKTOP.viewport);
        }
      },
    },
    {
      id: "19.4",
      name: "The six sentences for one's agent; 複製 puts exactly the sentence on the clipboard",
      async fn(page) {
        await signInAs(page, ana, "/help");
        const speak = part(page, "speak");
        await expect(speak.locator("p.code")).toHaveText([
          "雁書全群：今天先不要部署，等測試跑完。",
          "雁書 claude-前端：API 的欄位改名了，請更新你那邊。",
          "雁書群主：登入頁做完了，測試都過。",
          "有事要我決定時，用雁書問我，我在手機上回答。",
          "雁書全群：把 docs/api.md 傳給大家。",
          "雁書，有新訊息嗎？",
        ]);
        await page.evaluate(() => navigator.clipboard.writeText("something else"));
        const button = speak.getByRole("listitem").first().getByRole("button");
        await expect(button).toHaveAccessibleName("複製：雁書全群：今天先不要部署，等測試跑完。");
        await button.click();
        await expect(button).toHaveAccessibleName("已複製：雁書全群：今天先不要部署，等測試跑完。");
        equal(await clipboard(page), "雁書全群：今天先不要部署，等測試跑完。", "the clipboard");
      },
    },
    {
      id: "19.5",
      name: "Contents and addresses: focus and place, one step back out of the page, /help#trouble through the sign-in; 401 without one",
      async fn(page) {
        await signInAs(page, ana, "/chats");
        await rail(page).getByRole("link", { name: "使用說明" }).click();
        await expect(contents(page).getByRole("link")).toHaveText(PARTS.slice(2));
        await contents(page).getByRole("link", { name: "不順利的時候" }).click();
        await expect(page).toHaveURL(/\/help#trouble$/);
        await leads(page, "不順利的時候");
        await contents(page).getByRole("link", { name: "第一次使用" }).click();
        await expect(page).toHaveURL(/\/help#start$/);
        await leads(page, "第一次使用");
        await page.goBack();
        await expect(page).toHaveURL(/\/chats$/);

        await signOut(page);
        await page.goto(new URL("/help#trouble", page.url()).href, { waitUntil: "domcontentloaded" });
        await expect(page.getByRole("heading", { level: 2, name: "開發環境登入" })).toBeVisible();
        equal(new URL(page.url()).href.slice(new URL(page.url()).origin.length), "/login?next=/help%23trouble", "the address of the sign-in page");
        equal([(await page.locator("body").innerText()).includes("使用說明"), await page.locator('a[href*="/help"]').count()], [false, 0], "what the sign-in page says of the help page");
        const closed = await fetchInPage(page, "GET", "/help");
        equal([closed.status, closed.body.error.code], [401, "AUTH_REQUIRED"], "GET /help without a session");
        // Her session is put back: the sign-in form is under test in 1.5, and a further sign-in would count.
        await signInAs(page, ana, "/login?next=/help%23trouble");
        await expect(page).toHaveURL(/\/help#trouble$/);
        await leads(page, "不順利的時候");
      },
    },
    {
      id: "19.6",
      name: "What the hub says: the public agents there are, size and lifetime of a file; no administrator is named",
      async fn(page) {
        const first = (await (await admin()).get("/me")).display_name;
        let facts;
        let there;
        // Other items make public agents meanwhile: page and API are read together until they agree.
        await eventually(
          async () => {
            await signInAs(page, ana, "/help");
            facts = await ana.web.get("/help");
            there = (await ana.web.get("/agents")).items.filter((agent) => agent.public && !agent.disabled).map((agent) => agent.name);
            const said = async (id) => (await part(page, id).locator("p").nth(1).innerText()).trim();
            await expect(part(page, "ask").locator("p")).toHaveCount(2);
            await expect(part(page, "public").locator("p")).toHaveCount(6);
            equal(await said("public"), `現在有：${there.join("、")}。`, "the public agents");
          },
          { timeout: 30_000 },
        );
        equal([Object.keys(facts).sort(), JSON.stringify(facts).includes(first)], [["file_max_mb", "file_ttl_hours", "files_per_message", "film_en", "film_zh"], false], "GET /help names no administrator");
        await expect(page.getByRole("main")).not.toContainText(first);
        equal([there.includes(guide.name), there.includes(retired.name)], [true, false], "the public agents: the active one, not the disabled one");
        equal([facts.film_zh, facts.film_en, facts.file_max_mb, facts.file_ttl_hours], ["e2e-film-zh", "e2e-film-en", 50, 24], "the other facts of GET /help");
        await expect(part(page, "groups").getByText("在訊息欄按「附加檔案」，選圖片或檔案")).toContainText("圖片、影片和聲音直接在對話裡看和聽，其他檔案按「下載」。");
        await expect(part(page, "groups").getByText("一個檔案最大 50 MB，最多保留 1 天，之後自動清除。", { exact: true })).toBeVisible();
        await expect(part(page, "ask").locator("p").first()).toHaveText("先問帶你來用的同事。帳號和網站本身的問題，請找管理員。");
        await expect(part(page, "ask").locator("p").last()).toHaveText("告訴對方是哪個群組、哪個 agent、大約什麼時候。不要附上連接碼或金鑰。");
      },
    },
    {
      id: "19.7",
      name: "關於 in the main menu: the version that runs, what each version changed, the notices of others' work",
      async fn(page) {
        await signInAs(page, ana, "/chats");
        await rail(page).getByRole("link", { name: "關於", exact: true }).click();
        await expect(page).toHaveURL(/\/about$/);
        await expect(page).toHaveTitle(/^(\(\d+\) )?關於 \| 雁書$/);
        await expect(main(page).getByRole("heading", { level: 1, name: "關於" })).toBeFocused();
        await expect(rail(page).locator("[aria-current]")).toHaveText(["關於"]);
        const versions = await part(page, "notes-title").getByRole("heading", { level: 3 }).allInnerTexts();
        equal([versions[0], versions.at(-1)], [await main(page).locator("#version-title").innerText(), "版本 1.0.0"], "the newest is the one that runs, the first one is the last");
        await expect(part(page, "notes-title").getByRole("link", { name: "在 GitHub 看完整的更新說明" })).toHaveAttribute("href", "https://github.com/jiahansu/anser/releases");
        await expect(main(page).getByRole("link", { name: /Noto Sans 字型授權/ })).toHaveAttribute("href", "/licenses/noto-sans.txt");
        equal((await page.request.get(`${BASE_URL}/licenses/noto-sans.txt`)).status(), 200, "the licence text is served");
        const packages = main(page).getByRole("link", { name: "網頁所含套件的授權（開新分頁）" });
        const texts = await (await page.request.get(BASE_URL + (await packages.getAttribute("href")))).text();
        for (const name of ["vue", "@ionic/vue"]) assert(texts.includes(name), `the license texts name ${name}`);
        // Of the decoder only where there is one.
        const decoder = main(page).getByRole("link", { name: /^HEIC 解碼器授權/ });
        await expect(decoder).toHaveCount(process.env.HEIC_DECODER === "1" ? 1 : 0);
        if (await decoder.count()) assert(/GNU LESSER GENERAL PUBLIC LICENSE/.test(await (await page.request.get(BASE_URL + (await decoder.getAttribute("href")))).text()), "the decoder's license");
      },
    },
  ],
};
