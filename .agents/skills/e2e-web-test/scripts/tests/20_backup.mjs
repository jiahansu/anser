// Major item 20 of doc/e2e_test_plan.md: the administrators' page 「備份」: how the backups stand, what is set, what is there,
// and what every administrator is warned about.
//
// The host is played by its own statements (`hook.backupHost`, `hook.backupRun`, plan section 7): no backup is made here.
// Runs alone: the settings, the host's words and the warnings are one for the whole hub.
"use strict";

import { admin, assert, dialog, equal, expect, field, heard, hook, list, main, noChinese, scenario, sideways, signInAs } from "../lib/harness.mjs";

const s = scenario("20");
const [MINUTE, HOUR, DAY] = [60_000, 3_600_000, 86_400_000];
const PATH = "/me/backup";
let boss; // the recorded page's; no administrator before 20.1 is done
let other; // the first administrator, by the API

const card = (page, name) => main(page).getByRole("region", { name, exact: true });
const state = (page) => card(page, "現況");
const note = (page) => state(page).locator(".note");
const form = (page) => main(page).getByRole("form", { name: "設定" });
const save = (page) => form(page).getByRole("button", { name: "儲存" }).click();
const saved = (page) => form(page).getByRole("status");
const rows = (page, name) => card(page, name).getByRole("listitem");
const press = (page, name) => dialog(page).getByRole("button", { name, exact: true }).click();

const PLACE = "/srv/backup";
const FROM = "backup@nas.example.com:/volume1/yanshu";
const HERE = { name: "here", kind: "here", same_disk: true, free: 96_000_000_000 };
const NAS = { name: "nas", kind: "folder", place: PLACE, mounted_from: FROM, free: 812_000_000_000 };
/** `n` scheduled ones, a day apart, the newest an hour old. */
const nights = (n, more = {}) => Array.from({ length: n }, (_, i) => ({ name: `${String(n - i).padStart(6, "0")}_night`, made_at: Date.now() - HOUR - i * DAY, ...more }));

const read = () => boss.web.get("/admin/backup");
const warned = async (user = other) => (await user.get("/todo")).warnings.map((warning) => warning.kind).filter((kind) => kind.startsWith("backup"));
const logged = async (count) => (await other.get(`/ops?limit=${count}`)).items.map((row) => [row.action, row.detail.change ?? null, row.detail.to ?? null]);
/** Settings as after the installation but for `patch`, a good run an hour ago, and `targets` on the host. */
async function hub(patch = {}, targets = [NAS, HERE], more = {}) {
  await hook.noBackups();
  await hook.backupHost({ targets });
  if (Object.keys(patch).length) await boss.web.patch("/admin/backup", patch);
  await hook.backupRun({ started_at: Date.now() - HOUR, target: patch.target ?? "here" });
  await hook.backupHost({ targets, next: Date.now() + 5 * HOUR, ...more });
}
async function open(page) {
  await signInAs(page, boss, PATH);
  await expect(state(page)).toBeVisible();
}

export default {
  id: "20",
  name: "Backup: the administrators' page, its settings, destinations, failures and warnings",
  video: "20_backup.mp4",
  exclusive: true,

  async setup() {
    boss = await s.user("ana");
    other = await admin();
    await hook.noBackups();
  },
  async teardown() {
    await hook.noBackups().catch(() => {});
    await s.end();
  },

  tests: [
    {
      id: "20.1",
      name: "Menu entry and page are for administrators only: anybody else gets one sentence, and 403 from the API",
      async fn(page) {
        await other.patch(`/admin/users/${boss.id}`, { is_admin: false });
        const asked = [];
        page.on("request", (request) => void (request.url().includes("/admin/backup") && asked.push(request.url())));
        await signInAs(page, boss, "/me");
        await expect(list(page).getByRole("link", { name: "使用說明" })).toBeVisible();
        await expect(list(page).getByRole("link", { name: "備份" })).toHaveCount(0);
        await signInAs(page, boss, PATH);
        await expect(main(page).getByText("只有管理員可以看備份。")).toBeVisible();
        equal(asked, [], "what the page asked of the backups");
        for (const [method, route, body] of [["GET", "/admin/backup"], ["PATCH", "/admin/backup", { keep: 9 }], ["POST", "/admin/backup/run"]]) {
          const { status, code } = await boss.web.refused(method, route, body);
          equal([status, code], [403, "FORBIDDEN"], `${method} ${route} for somebody who is no administrator`);
        }
        await other.patch(`/admin/users/${boss.id}`, { is_admin: true });
        await signInAs(page, boss, "/me");
        await list(page).getByRole("link", { name: "備份" }).click();
        await expect(page).toHaveURL(/\/me\/backup$/);
        await expect(state(page)).toBeVisible();
      },
    },
    {
      id: "20.2",
      name: "A new installation: the host has not reported; then every day at 03:30 on its own disk, and the page says so",
      async fn(page) {
        await hook.noBackups();
        await open(page);
        await expect(note(page)).toContainText("主機還沒有回報過，現在不會備份。請管理主機的人在部署用的電腦執行 deploy/remote.sh status。");
        await hook.backupHost({ targets: [HERE], next: Date.now() + 5 * HOUR });
        await open(page);
        await expect(state(page).locator("dl")).toHaveText(/上次成功\s*還沒有\s*下次備份\s*\d{4}\/\d+\/\d+ \d\d:\d\d\s*還原測試\s*還沒有/);
        await expect(note(page)).toHaveText("備份和資料庫在同一個磁碟上，磁碟壞了會一起不見。請管理主機的人加一個別的目的地。");
        await expect(form(page).getByRole("checkbox", { name: "定期備份" })).toBeChecked();
        for (const [label, value] of [["多久一次", "day"], ["時間", "03:30"], ["保留幾代", "5"], ["目的地", "here"]]) await expect(field(form(page), label)).toHaveValue(value);
        await expect(card(page, "現有的備份")).toContainText("還沒有備份。");
        await expect(card(page, "最近的紀錄")).toContainText("還沒有紀錄。");
        await expect(rows(page, "目的地")).toHaveText([/這台主機\s*使用中\s*剩餘 89 GB\s*0 代，沒有加密，和資料庫在同一個磁碟上/]);
        equal(await warned(), [], "warnings on a new installation");
      },
    },
    {
      id: "20.3",
      name: "Every week on Sunday at 04:15, 7 generations: saved, taken by the host, there after a reload, two rows in the log",
      async fn(page) {
        await hub();
        await open(page);
        await field(form(page), "多久一次").selectOption({ label: "每週" });
        await field(form(page), "星期").selectOption({ label: "週日" });
        await field(form(page), "時間").fill("04:15");
        await field(form(page), "保留幾代").fill("7");
        await save(page);
        await expect(saved(page)).toHaveText("已儲存，一分鐘內生效。");
        await hook.backupHost({ targets: [NAS, HERE] }); // its next look
        await expect(saved(page)).toHaveText("已儲存。"); // the page looks again every 5 s
        await open(page);
        for (const [label, value] of [["多久一次", "week"], ["星期", "7"], ["時間", "04:15"], ["保留幾代", "7"]]) await expect(field(form(page), label)).toHaveValue(value);
        equal(await logged(2), [["backup_changed", "keep", "7"], ["backup_changed", "when", "week 7 04:15"]], "the newest rows of the log");
        await signInAs(page, boss, "/log");
        const log = main(page).getByRole("listitem");
        await expect(log.nth(0)).toContainText(`${boss.name} 把備份保留的代數從 5 改為 7`);
        await expect(log.nth(1)).toContainText(`${boss.name} 把備份時間改為每週日 04:15`);
      },
    },
    {
      id: "20.4",
      name: "Every month on day 31 and every 6 hours bring their own fields; 4 generations and an empty time are refused",
      async fn(page) {
        await hub();
        await open(page);
        const before = (await read()).settings;
        await field(form(page), "多久一次").selectOption({ label: "每月" });
        await field(form(page), "日期").selectOption({ label: "31 日" });
        await expect(form(page)).toContainText("沒有這一天的月份，用最後一天。");
        await field(form(page), "多久一次").selectOption({ label: "每隔幾小時" });
        await expect(field(form(page), "間隔")).toHaveValue("6");
        await expect(field(form(page), "從幾點算起")).toHaveValue("03:30");
        await expect(form(page).getByText("日期")).toHaveCount(0);
        await field(form(page), "保留幾代").fill("4");
        await save(page);
        await expect(form(page).getByRole("alert")).toHaveText("保留的代數要在可以填的範圍內。");
        await expect(field(form(page), "保留幾代")).toHaveAttribute("aria-invalid", "true");
        await field(form(page), "保留幾代").fill("5");
        await field(form(page), "從幾點算起").fill("");
        await save(page);
        await expect(form(page).getByRole("alert")).toHaveText("請填時間。");
        equal((await read()).settings, before, "the settings after what was refused");
        equal((await boss.web.refused("PATCH", "/admin/backup", { keep: 4 })).body.error.field, "keep", "the hub refuses it too, and names the field");
      },
    },
    {
      id: "20.5",
      name: "Fewer generations: asked first, with how many go; cancel keeps the number",
      async fn(page) {
        await hub({ keep: 7 }, [NAS, { ...HERE, generations: nights(7) }]);
        await open(page);
        await expect(form(page)).toContainText("5 到 60 代，手動的另外留 3 代。最近 5 個有備份的日子，每天最後一份一定會留。");
        await field(form(page), "保留幾代").fill("5");
        await save(page);
        await expect(dialog(page)).toContainText("只保留 5 代？");
        await expect(dialog(page)).toContainText("下次備份成功後，最多會刪掉 2 代舊的，刪掉就拿不回來。");
        await press(page, "取消");
        await expect(dialog(page)).toHaveCount(0);
        await expect(field(form(page), "保留幾代")).toHaveValue("7");
        equal((await read()).settings.keep, 7, "the number after the cancel");
        await field(form(page), "保留幾代").fill("5");
        await save(page);
        await press(page, "減少");
        await expect(saved(page)).toHaveText(/^已儲存/);
        equal((await read()).settings.keep, 5, "the number after the yes");
      },
    },
    {
      id: "20.6",
      name: "Off: asked first; every administrator is warned until it is on again; two rows in the log",
      async fn(page) {
        await hub({ target: "nas" });
        await open(page);
        equal(await warned(), [], "warnings before");
        await form(page).getByRole("checkbox", { name: "定期備份" }).uncheck();
        await save(page);
        await expect(dialog(page)).toContainText("關閉定期備份？");
        await expect(dialog(page)).toContainText("之後不會自動備份，現有的備份會留著。");
        await expect(dialog(page)).toContainText("所有管理員都會收到提醒。");
        await press(page, "關閉");
        await expect(note(page)).toHaveText("定期備份已關閉。");
        await expect(state(page).locator("dl")).not.toContainText("下次備份");
        equal(await warned(), ["backup_off"], "warnings of the other administrator");
        await signInAs(page, boss, "/todo");
        await expect(main(page).locator('[data-kind="backup_off"]')).toHaveText(/^定期備份在 \d{4}\/\d+\/\d+ \d\d:\d\d 被關閉了，資料庫不會自動備份。$/);
        await open(page);
        await form(page).getByRole("checkbox", { name: "定期備份" }).check();
        await save(page);
        await expect(note(page)).toHaveCount(0);
        equal(await warned(), [], "warnings after it is on again");
        equal(await logged(2), [["backup_on", null, null], ["backup_off", null, null]], "the newest rows of the log");
      },
    },
    {
      id: "20.7",
      name: "Destinations: where each is, what it can; one for restoring only is no choice; no field takes a place; the command",
      async fn(page) {
        const key = "ssh-ed25519 AAAAexample yanshu-backup";
        const office = { name: "office", kind: "ssh", place: "backup@office.example.com:/backup", free: 3_300_000_000, encrypted_to: "age1example", hard_links: false, public_key: key, limited: true };
        const old = { name: "old-host", kind: "folder", place: "/srv/old", usable: false, same_disk: null, free: 5_000_000_000 };
        await hub({ target: "nas" }, [{ ...NAS, generations: nights(6) }, HERE, office, old]);
        await open(page);
        await expect(rows(page, "目的地")).toHaveText([
          /nas\s*使用中\s*剩餘 756 GB\s*\/srv\/backup\s*資料在 backup@nas\.example\.com:\/volume1\/yanshu\s*6 代，沒有加密$/,
          /這台主機\s*剩餘 89 GB\s*0 代，沒有加密，和資料庫在同一個磁碟上$/,
          /office\s*剩餘 3\.1 GB\s*backup@office\.example\.com:\/backup\s*0 代，加密，公鑰 age1example，每一代都佔完整的空間/,
          /old-host\s*剩餘 4\.7 GB\s*\/srv\/old\s*0 代，沒有加密，只供還原，不能選$/,
        ]);
        await rows(page, "目的地").nth(2).locator("summary").click();
        await expect(rows(page, "目的地").nth(2)).toContainText("這把金鑰只能存取那個備份資料夾。");
        await rows(page, "目的地").nth(2).getByRole("button").click();
        equal(await page.evaluate(() => navigator.clipboard.readText()), key, "the public key on the clipboard");
        equal(await field(form(page), "目的地").locator("option").allTextContents(), ["nas", "這台主機", "office"], "what can be chosen");
        equal(await main(page).locator("input, textarea").evaluateAll((all) => all.map((one) => one.type)), ["checkbox", "time", "number"], "the fields of the page: none takes a place");
        for (const body of [{ target: "old-host" }, { target: PLACE }, { place: PLACE }]) equal((await boss.web.refused("PATCH", "/admin/backup", body)).code, "INVALID_INPUT", `PATCH ${JSON.stringify(body)}`);
        await card(page, "目的地").getByText("新增或修改目的地").click();
        await expect(card(page, "目的地")).toContainText("為了安全，網頁上不能改。請管理主機的人在部署用的電腦執行：");
        await page.getByRole("button", { name: "複製目的地的指令" }).click();
        equal(await page.evaluate(() => navigator.clipboard.readText()), "deploy/remote.sh backup target", "the command on the clipboard");
      },
    },
    {
      id: "20.8",
      name: "From another machine back to the database's own disk: asked first, then warned about; gone when it is changed back",
      async fn(page) {
        await hub({ target: "nas" });
        await open(page);
        await field(form(page), "目的地").selectOption({ label: "這台主機" });
        await save(page);
        await expect(dialog(page)).toContainText("改用同一個磁碟上的目的地？");
        await expect(dialog(page)).toContainText("「這台主機」和資料庫在同一個磁碟上，磁碟壞了會一起不見。");
        await press(page, "還是要改用");
        await expect(note(page)).toHaveText("備份和資料庫在同一個磁碟上，磁碟壞了會一起不見。可以改用「nas」。");
        equal(await warned(), ["backup_same_disk"], "warnings of the other administrator");
        await field(form(page), "目的地").selectOption({ label: "nas" });
        await save(page);
        await expect(note(page)).toHaveCount(0);
        equal(await warned(), [], "warnings after it was changed back");
        equal((await logged(1))[0], ["backup_changed", "target", "nas"], "the newest row of the log");
        assert(!JSON.stringify((await other.get("/ops?limit=50")).items).includes(FROM), "the log, which everybody reads, says where a destination is");
      },
    },
    {
      id: "20.9",
      name: "立即備份: asked for, running, done, a new row on top; a second press meanwhile is refused in words",
      async fn(page) {
        await hub({ target: "nas" });
        await open(page);
        const now = state(page).getByRole("button", { name: "立即備份" });
        await now.click();
        await expect(state(page).getByRole("status")).toHaveText("已要求備份，主機會在一分鐘內開始。");
        await now.click();
        await expect(state(page).getByRole("alert")).toHaveText("已經有一個備份在進行，或正在等主機開始。");
        const id = await hook.backupRun({ state: "running", target: "nas", answers: true });
        await expect(state(page).getByRole("status")).toHaveText("正在備份。");
        await expect(rows(page, "最近的紀錄").first()).toHaveText(new RegExp(`進行中\\s*${boss.name} 手動備份$`));
        equal((await boss.web.refused("POST", "/admin/backup/run")).code, "BACKUP_RUNNING", "asked for while it runs");
        await hook.backupRun({ id, target: "nas", kind: "manual", asked_by: boss.id, generation: "000001_by_hand", bytes: 50_000_000, added: 1_000_000 });
        await hook.backupHost({ targets: [{ ...NAS, generations: [{ name: "000001_by_hand", kind: "manual", made_at: Date.now() }] }, HERE] });
        await expect(state(page).getByRole("status")).toHaveText("");
        await heard(page, `${boss.name} 手動備份：成功`);
        await expect(rows(page, "最近的紀錄").first()).toHaveText(new RegExp(`成功\\s*${boss.name} 手動備份，1 分鐘$`));
        await expect(rows(page, "現有的備份").first()).toHaveText(/48 MB\s*新增 1\.9 MB\s*手動/);
        equal((await logged(1))[0][0], "backup_asked", "the newest row of the log");
      },
    },
    {
      id: "20.10",
      name: "What failed is said in words, with the tool's own line on demand; a copy waits on the host while the destination is away",
      async fn(page) {
        await hub({ target: "nas" });
        const line = "ssh: connect to host nas.example.com port 22: Operation timed out <b>x</b>";
        let minutes = 9; // each newer than the one before: two of one second have no order
        const fail = (problem, detail) => hook.backupRun({ state: "failed", target: "nas", problem, detail, started_at: Date.now() - minutes-- * MINUTE });
        await fail("target_away", line);
        await hook.backupHost({ targets: [NAS, HERE], waiting: Date.now() });
        await open(page);
        await expect(note(page).locator("p")).toHaveText([/^\d{4}\/\d+\/\d+ \d\d:\d\d 的備份沒有成功。目的地連不上、沒有掛上，或不能寫入。$/, /的備份先放在主機上，目的地恢復後會自動複製過去。$/]);
        const top = rows(page, "最近的紀錄").first();
        await expect(top).toContainText("失敗");
        await expect(top.getByText("Operation timed out")).toBeHidden();
        await top.getByText("技術訊息").click();
        await expect(top.locator("pre")).toHaveText(line);
        for (const [problem, said] of [
          ["host_changed", "目的地那台機器的主機金鑰變了：可能重灌過，也可能是別的機器冒充。沒有傳送任何資料。"],
          ["no_room", "目的地的空間不夠，舊的備份都還在。請管理主機的人刪掉一代舊的。"],
          ["not_encrypted", "這個目的地要加密，但主機上的公鑰不見了或不能用。沒有傳送任何資料。"],
          ["a_newer_code", "的備份沒有成功。"],
        ]) {
          await fail(problem);
          await hook.backupHost({ targets: [NAS, HERE] });
          await open(page);
          await expect(note(page)).toContainText(said);
        }
        await hook.backupRun({ target: "nas" });
        await open(page);
        await expect(note(page)).toHaveCount(0);
      },
    },
    {
      id: "20.11",
      name: "A trial restore that failed: said, marked, warned about, nothing old goes; a damaged generation; files a run repaired",
      async fn(page) {
        const [first, second, ...rest] = nights(5);
        await hub({ target: "nas" }, [{ ...NAS, generations: [{ ...first, trial: "failed" }, { ...second, damaged: true }, ...rest] }, HERE]);
        await hook.backupRun({ target: "nas", started_at: Date.now() - 30 * MINUTE, mended: 4 });
        await hook.backupRun({ kind: "test", state: "failed", target: "nas", problem: "test_failed", started_at: Date.now() - 20 * MINUTE });
        await open(page);
        await expect(state(page).locator("dl")).toContainText(/還原測試\s*\d{4}\/\d+\/\d+ \d\d:\d\d，失敗/);
        await expect(note(page)).toHaveText("還原測試成功之前，舊的備份都不會刪。");
        await expect(rows(page, "現有的備份").nth(0)).toContainText("還原測試失敗");
        await expect(rows(page, "現有的備份").nth(1)).toContainText("有檔案壞了，修不好。不算在保留的代數裡。");
        await expect(rows(page, "最近的紀錄").nth(0)).toContainText("備份存好了，但還原時讀不回來，或筆數不對。");
        await expect(rows(page, "最近的紀錄").nth(1)).toContainText("修好了 4 個壞掉的檔案");
        equal(await warned(), ["backup_untested"], "warnings of the other administrator");
        await hook.backupRun({ kind: "test", target: "nas" });
        await open(page);
        await expect(note(page)).toHaveCount(0);
        equal(await warned(), [], "warnings after one that passed");
      },
    },
    {
      id: "20.12",
      name: "The host is silent for 11 minutes: said, and 立即備份 is refused in words",
      async fn(page) {
        await hub({ target: "nas" });
        await hook.backupSilent(11);
        await open(page);
        await expect(note(page)).toHaveText(/^主機已經 11 分鐘沒有動靜，現在不會備份。請管理主機的人在部署用的電腦執行 deploy\/remote\.sh status。$/);
        await expect(state(page).locator("dl")).not.toContainText("下次備份");
        await state(page).getByRole("button", { name: "立即備份" }).click();
        await expect(state(page).getByRole("alert")).toHaveText("主機上的備份工作沒有動靜，按了也不會開始。請先請管理主機的人檢查。");
        equal((await read()).asked_at, null, "nothing was asked for");
      },
    },
    {
      id: "20.13",
      name: "At 390 and 320 px, with the text at 200%, and in English: nothing cut, no text left in Chinese",
      async fn(page) {
        const size = page.viewportSize();
        await hub({ target: "nas" }, [{ ...NAS, generations: nights(6, { trial: "passed" }) }, HERE]);
        try {
          for (const language of ["zh-TW", "en"]) {
            await page.evaluate((choice) => localStorage.setItem("yanshu.locale", choice), language);
            for (const width of [390, 320]) {
              await page.setViewportSize({ width, height: 844 });
              await signInAs(page, boss, PATH);
              await expect(main(page).getByRole("form")).toBeVisible();
              for (const fold of await main(page).locator("summary:visible").all()) await fold.click();
              equal(await sideways(page), [], `what reaches outside the window at ${width} px in ${language}`);
              await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
              equal(await sideways(page), [], `what reaches outside the window at ${width} px in ${language}, text at 200%`);
              if (language === "en") await noChinese(page);
            }
          }
          await page.setViewportSize(size);
          await signInAs(page, boss, PATH);
          await expect(main(page).getByRole("region", { name: "Status", exact: true }).locator("dl")).toHaveText(/Last good\s*\w{3} \d+, \d{4}, \d\d:\d\d\s*Next\s*\w{3} \d+, \d{4}, \d\d:\d\d\s*Last test\s*None yet/);
        } finally {
          await page.setViewportSize(size);
          await page.evaluate(() => localStorage.removeItem("yanshu.locale"));
        }
      },
    },
    {
      id: "20.14",
      name: "Backups that are gone, and a folder that lost its mark: said, warned about; what was odd about a good run is there folded",
      async fn(page) {
        await hub({ target: "nas" }, [{ ...NAS, missing: 2 }, HERE]);
        await open(page);
        await expect(note(page)).toHaveText("目的地有 2 代備份不見了，不是系統刪的。");
        equal(await warned(), ["backup_gone"], "warnings of the other administrator");
        await signInAs(page, boss, "/todo");
        await expect(main(page).getByText("目的地有備份不見了，不是系統刪的。請到「備份」頁面看看。")).toBeVisible();
        const odd = ".DS_Store in 000012_20270102-033000 is not ours and was left alone";
        await hook.backupRun({ target: "nas", started_at: Date.now() - 5 * MINUTE, detail: odd });
        await hook.backupHost({ targets: [NAS, HERE] });
        await open(page);
        await expect(note(page)).toHaveCount(0);
        equal(await warned(), [], "warnings once they are no longer counted");
        const top = rows(page, "最近的紀錄").first();
        await expect(top).toContainText("成功");
        await expect(top.locator("pre")).toBeHidden();
        await top.getByText("技術訊息").click();
        await expect(top.locator("pre")).toHaveText(odd);
        await hook.backupRun({ state: "failed", target: "nas", problem: "no_mark", started_at: Date.now() - MINUTE });
        await open(page);
        await expect(note(page)).toContainText("目的地的資料夾少了辨認用的檔案，所以沒有動它。請管理主機的人補回來。");
      },
    },
  ],
};
