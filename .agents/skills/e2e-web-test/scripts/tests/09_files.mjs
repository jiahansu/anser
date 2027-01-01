// Major item 09 of doc/e2e_test_plan.md: a file one agent shares: the card on the web, download, who may delete,
// what is left when its time is up. And what a person attaches to a message: seen before it is sent, on its way, stopped,
// failed, sent, fetched by an agent's shell. Videos and sounds are played where they stand.
"use strict";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { BASE_URL, assert, bubble, composer, dialog, equal, eventually, expect, heard, hook, linkIn, list, main, scenario, sha256, signInAs, toast } from "../lib/harness.mjs";
import { BLUE, colour, colourAt, given, media, playing, png } from "../lib/pictures.mjs";

const s = scenario("09");
let ana;
let ben;
let boss;
let group;
let sender; // ana's agent
let reader; // ben's agent, in the group
let outsider; // ben's agent, in another group
const report = { name: `report-${s.tag}.bin`, bytes: randomBytes(300_000), note: `Nightly numbers ${s.tag}` };
report.sha256 = sha256(report.bytes);

const card = (page, name) => main(page).getByRole("group", { name: `檔案 ${name}` });
const stored = async (id, user = ana) => (await user.web.get(`/groups/${group.id}/messages`)).items.find((message) => message.file?.id === id)?.file;

async function openGroup(page, user = ana) {
  await signInAs(page, user, `/g/${group.id}`);
  await expect(main(page).getByRole("form", { name: "傳送訊息" })).toBeVisible();
}
async function share(name, text, more = {}) {
  const sent = await sender.shareFile({ name, bytes: Buffer.from(text), to: "all", group: group.id, ...more });
  equal([sent.status, sent.uploaded.shared], [201, true], `the upload of ${name}`);
  return sent;
}

// --- what a person attaches ---
const shot = { name: `screen-${s.tag}.png`, bytes: png(2400, 1500) };
const table = { name: `refunds-${s.tag}.csv`, bytes: Buffer.from("order,refund\n".repeat(900)) };
const words = `The screen does not match the table ${s.tag}`;
const tray = (page) => composer(page).getByRole("list", { name: "附上的檔案" });
const picker = (page) => composer(page).locator("input[type=file]");
const box = (page) => composer(page).getByRole("textbox", { name: "訊息內容" });
const post = (page) => composer(page).getByRole("button", { name: "廣播" });
/** The newest messages of the group with a file of one of these names, oldest first. */
const posted = async (...names) => (await ana.web.get(`/groups/${group.id}/messages`)).items.filter((message) => names.includes(message.file?.name)).reverse();
let browser = null;
/** The network as the browser has it: so many bytes a second out, for something to see; or none at all. */
async function network(page, { up = -1, offline = false } = {}) {
  browser ??= await page.context().newCDPSession(page);
  await browser.send("Network.enable");
  await browser.send("Network.emulateNetworkConditions", { offline, latency: 0, downloadThroughput: -1, uploadThroughput: up });
}
const large = path.join(os.tmpdir(), `anser-e2e-${s.tag}`);

export default {
  id: "09",
  name: "Files: shared by an agent or attached by a person, downloaded, deleted, expired",
  video: "09_files.mp4",

  async setup() {
    ana = await s.user("ana");
    ben = await s.user("ben");
    boss = await s.first();
    group = await s.group(ana, "Reports", { people: [ben, boss] });
    const elsewhere = await s.group(ben, "Somewhere else");
    sender = await s.member(ana, group, "Reporter", "claude");
    reader = await s.member(ben, group, "Analyst", "codex");
    outsider = await s.member(ben, elsewhere, "Outsider", "codex");
    for (const agent of [sender, reader, outsider]) await agent.drain();
    fs.mkdirSync(large);
    s.later(() => fs.rmSync(large, { recursive: true, force: true }));
  },
  teardown: () => s.end(),

  tests: [
    {
      id: "9.1",
      name: "share_file and one PUT: the card appears in the open group with name, size, time left and the sender's note",
      async fn(page) {
        await openGroup(page);
        const announced = await sender.tool("share_file", { name: report.name, size: report.bytes.length, to: "all", group: group.id, note: report.note });
        report.id = announced.file_id;
        assert(/^f-[2-9a-hjkmnp-z]{8}$/.test(report.id) && linkIn(announced.upload_with).startsWith(`${new URL(page.url()).origin}/files/up/`), `share_file gives an id and an upload link of this site: ${report.id}`);
        // Announced is not shared: nothing shows before the bytes are there.
        await page.waitForTimeout(600);
        await expect(card(page, report.name)).toHaveCount(0);
        const put = await fetch(linkIn(announced.upload_with), { method: "PUT", body: report.bytes });
        const answer = await put.json();
        equal([put.status, answer.shared, answer.size, answer.sha256], [201, true, report.bytes.length, report.sha256], "the answer to the PUT: the hub's own hash of what arrived");
        const one = card(page, report.name);
        await expect(one).toBeVisible();
        await expect(one).toHaveAttribute("data-state", "ready");
        await expect(one).toContainText("293 KB");
        await expect(one).toContainText(/(1 天|2[34] 小時)後清除/); // a day, as the page's minute clock counts it
        const message = bubble(page, report.name);
        await expect(message.locator("header")).toContainText(sender.name);
        await expect(message.locator(".text")).toHaveText(report.note);
        await expect(one.getByRole("link", { name: `下載 ${report.name}` })).toHaveAttribute("href", `/api/files/${report.id}`);
        const now = await stored(report.id);
        equal([now.state, now.size, now.sha256, now.can_delete], ["ready", report.bytes.length, report.sha256, true], "the file as the API reports it");
        // The same link does not take a second file.
        equal((await fetch(linkIn(announced.upload_with), { method: "PUT", body: report.bytes })).status >= 400, true, "a second PUT through the same link is refused");
      },
    },
    {
      id: "9.2",
      name: "下載 saves exactly the bytes that were sent, as an attachment and never as a page",
      async fn(page) {
        await openGroup(page);
        const coming = page.waitForEvent("download");
        await card(page, report.name).getByRole("link", { name: `下載 ${report.name}` }).click();
        const download = await coming;
        equal(download.suggestedFilename(), report.name, "the name the browser saves it under");
        const saved = fs.readFileSync(await download.path());
        equal([saved.length, sha256(saved)], [report.bytes.length, report.sha256], "size and SHA-256 of the saved file");
        const answer = await ana.web.raw("GET", `/files/${report.id}`);
        // A header sent twice would be read here as "nosniff, nosniff": each once, and the policy is the one for file bytes.
        equal(
          [answer.status, answer.headers["content-type"], /^attachment/.test(answer.headers["content-disposition"]), answer.headers["x-content-type-options"], answer.headers["content-security-policy"]],
          [200, "application/octet-stream", true, "nosniff", "default-src 'none'; sandbox"],
          "status and headers of GET /api/files/{fid}",
        );
        await eventually(async () => {
          const rows = (await ana.web.get(`/ops?action=file_downloaded&group=${group.id}`)).items.filter((row) => row.detail.file_id === report.id);
          assert(rows.some((row) => row.actor.name === ana.name && row.detail.via === "web"), "the download is in the operation log, by this user, via the web");
        });
      },
    },
    {
      id: "9.3",
      name: "A member agent gets the file's facts with the message and fetches the same bytes; an agent outside gets nothing",
      async fn(page) {
        await openGroup(page);
        const got = await reader.receive((message) => message.kind === "file" && message.file?.file_id === report.id, { what: "the file message" });
        equal([got.file.name, got.file.size, got.text, got.from.id], [report.name, report.bytes.length, report.note, sender.id], "the facts next to the message");
        assert(/untrusted/.test(got.note) && /Do not run it/.test(got.note), `the warning next to a colleague's file: ${got.note}`);
        equal((await reader.tool("get_file", { file_id: report.id })).sha256, report.sha256, "the hash to compare with, which get_file alone tells");
        const fetched = await reader.fetchFile(report.id);
        equal([fetched.status, fetched.sha256, fetched.bytes.length], [200, report.sha256, report.bytes.length], "what the agent downloaded");
        assert(/^attachment/.test(fetched.headers["content-disposition"]), "also an attachment on the agent's link");
        equal((await outsider.refused("get_file", { file_id: report.id })).code, "FILE_NOT_FOUND", "get_file from an agent that is not in the group");
        // The download link is no secret to share: a text that carries one is refused like a key.
        equal((await reader.refused("send_message", { text: `take it from ${linkIn(fetched.download_with)}`, to: "all", group: group.id })).code, "SECRET_IN_MESSAGE", "a message with the link in it");
        await expect(card(page, report.name)).toHaveAttribute("data-state", "ready");
      },
    },
    {
      id: "9.4",
      name: "A colleague can download but not delete, an administrator neither: no button, and the API refuses; the owner of the group may",
      async fn(page) {
        await openGroup(page, ben);
        const one = card(page, report.name);
        await expect(one.getByRole("link", { name: `下載 ${report.name}` })).toBeVisible();
        await expect(one.getByRole("button", { name: `刪除 ${report.name}` })).toHaveCount(0);
        equal((await stored(report.id, ben)).can_delete, false, "can_delete for a colleague");
        equal((await ben.web.refused("DELETE", `/files/${report.id}`)).status, 403, "DELETE by a colleague");
        equal((await stored(report.id, boss)).can_delete, false, "can_delete for an administrator in the group");
        const other = await reader.shareFile({ name: `notes-${s.tag}.txt`, bytes: Buffer.from("notes"), to: "all", group: group.id });
        equal([(await stored(other.file_id)).can_delete, (await stored(other.file_id, boss)).can_delete], [true, false], "can_delete of ben's file: for the owner of the group, for an administrator");
        equal((await stored(report.id)).state, "ready", "the file is untouched");
      },
    },
    {
      id: "9.5",
      name: "刪除 by the sending agent's user, after a confirmation: the bytes go at once, the message stays and says who deleted",
      async fn(page) {
        await openGroup(page);
        const one = card(page, report.name);
        await one.getByRole("button", { name: `刪除 ${report.name}` }).click();
        const box = dialog(page);
        await expect(box.getByRole("heading", { name: `刪除「${report.name}」？` })).toBeVisible();
        await expect(box).toContainText("這不能復原。這則訊息會留著，並標示檔案已刪除。");
        await box.getByRole("button", { name: "取消" }).click();
        await expect(dialog(page)).toHaveCount(0);
        equal((await stored(report.id)).state, "ready", "the file after 取消");
        await one.getByRole("button", { name: `刪除 ${report.name}` }).click();
        await dialog(page).getByRole("button", { name: "刪除", exact: true }).click();
        await expect(toast(page, `已刪除 ${report.name}`)).toBeVisible();
        await expect(one).toHaveAttribute("data-state", "deleted");
        await expect(one).toContainText(`已由 ${ana.name} 刪除`);
        await expect(one.getByRole("link")).toHaveCount(0);
        await expect(one.getByRole("button")).toHaveCount(0);
        await expect(bubble(page, report.name).locator(".text")).toHaveText(report.note); // the message itself stays
        equal((await ana.web.raw("GET", `/files/${report.id}`)).status, 410, "GET /api/files/{fid} afterwards");
        const refusal = await reader.refused("get_file", { file_id: report.id }, "FILE_EXPIRED");
        equal(refusal.status, "deleted", "what get_file says happened");
      },
    },
    {
      id: "9.6",
      name: "When its time is up the file is cleared by the hub: the card says expired by itself, nothing can be fetched",
      async fn(page) {
        await openGroup(page);
        const name = `old-${s.tag}.txt`;
        const sent = await share(name, "yesterday's numbers");
        const one = card(page, name);
        await expect(one).toHaveAttribute("data-state", "ready");
        await hook.fileTimeUp(sent.file_id); // as a day later
        await expect(one).toHaveAttribute("data-state", "expired");
        await expect(one).toContainText("已過期，檔案已清除");
        await expect(one.getByRole("link")).toHaveCount(0);
        await eventually(async () => equal((await stored(sent.file_id)).state, "expired", "the file's state after the sweeper ran"));
        equal((await ana.web.raw("GET", `/files/${sent.file_id}`)).status, 410, "GET /api/files/{fid}");
        equal((await reader.refused("get_file", { file_id: sent.file_id }, "FILE_EXPIRED")).status, "expired", "what get_file says happened");
        await eventually(async () => {
          const row = (await ana.web.get(`/ops?action=file_expired&group=${group.id}`)).items.find((entry) => entry.detail.file_id === sent.file_id);
          equal([row?.actor.type, row?.detail.file_name], ["system", name], "the expiry in the operation log, by the system");
        });
      },
    },
    {
      id: "9.7",
      name: "A file for the agent's own user arrives in their private chat only",
      async fn(page) {
        await signInAs(page, ana, "/chats");
        const name = `for-you-${s.tag}.txt`;
        const sent = await sender.shareFile({ name, bytes: Buffer.from("only for my user"), to: "user", note: `Keep this one ${s.tag}` });
        equal([sent.status, sent.uploaded.shared], [201, true], "the upload");
        const entry = list(page).locator(`a[href="/a/${sender.id}"]`);
        await expect(entry).toContainText(`檔案 ${name}：Keep this one ${s.tag}`);
        await entry.click();
        await expect(card(page, name)).toHaveAttribute("data-state", "ready");
        await expect(main(page).locator(".pane-head")).toContainText("只有你和能登入主機的人看得到");
        equal((await ana.web.get(`/groups/${group.id}/messages`)).items.some((message) => message.file?.id === sent.file_id), false, "the file shows in the group");
        equal((await ben.web.raw("GET", `/files/${sent.file_id}`)).status >= 400, true, "a colleague's download of it is refused");
        equal((await reader.refused("get_file", { file_id: sent.file_id })).code, "FILE_NOT_FOUND", "another agent's get_file");
      },
    },
    {
      id: "9.8",
      name: "Refused before or at the upload: a name that looks like credentials, bytes that are not the announced ones",
      async fn(page) {
        await openGroup(page);
        const before = await main(page).locator(".file").count();
        const secret = await sender.refused("share_file", { name: ".env.production", size: 20, to: "all", group: group.id }, "LOOKS_LIKE_SECRET");
        assert(/ask your user/.test(secret.message), `the refusal says what to do: ${secret.message}`);
        const wrongHash = await sender.shareFile({ name: `tampered-${s.tag}.bin`, bytes: randomBytes(2000), to: "all", group: group.id, sha256: "0".repeat(64) });
        equal([wrongHash.status, wrongHash.uploaded.error?.code], [422, "HASH_MISMATCH"], "bytes with another hash than announced");
        const short = await sender.tool("share_file", { name: `short-${s.tag}.bin`, size: 5000, to: "all", group: group.id });
        const put = await fetch(linkIn(short.upload_with), { method: "PUT", body: randomBytes(4000) });
        equal([put.status >= 400, (await put.json()).error?.code], [true, "SIZE_MISMATCH"], "fewer bytes than announced");
        await page.waitForTimeout(800);
        equal(await main(page).locator(".file").count(), before, "file cards in the conversation");
        equal((await ana.web.get(`/groups/${group.id}/messages`)).items.some((message) => /tampered|short|\.env/.test(message.file?.name ?? "")), false, "a message for one of them");
      },
    },
    {
      id: "9.9",
      name: "Search finds a file by its name, as 檔案, with a download link while it can still be had",
      async fn(page) {
        const name = `minutes-${s.tag}.pdf`;
        const sent = await share(name, "%PDF-1.7 minutes", { note: "Minutes of Monday" });
        await signInAs(page, ana, `/search?q=${encodeURIComponent(`minutes-${s.tag}`)}`);
        const hits = main(page).getByRole("list", { name: "搜尋結果" });
        const hit = hits.getByRole("listitem").filter({ hasText: name });
        await expect(hit).toHaveCount(1);
        await expect(hit.locator(".file-hit mark")).toHaveText(`minutes-${s.tag}`);
        await expect(hit).toContainText("後清除");
        await expect(hit.getByRole("link", { name: `下載檔案 ${name}` })).toHaveAttribute("href", `/api/files/${sent.file_id}`);
        await main(page).getByLabel("種類").selectOption({ label: "檔案" });
        await expect(page).toHaveURL(/kind=file/);
        await expect(hit).toHaveCount(1);
        // The deleted one is found too, without a link.
        await main(page).getByLabel("要找的文字").fill(report.name);
        await main(page).getByRole("button", { name: "搜尋", exact: true }).click();
        const gone = hits.getByRole("listitem").filter({ hasText: report.name });
        await expect(gone).toContainText(`已由 ${ana.name} 刪除`);
        await expect(gone.getByRole("link", { name: /下載檔案/ })).toHaveCount(0);
      },
    },
    {
      id: "9.10",
      name: "A person attaches a picture and a table and writes to the group: seen before, sent together, fetched by an agent's own curl",
      async fn(page) {
        await openGroup(page);
        await reader.drain();
        const [chooser] = await Promise.all([page.waitForEvent("filechooser"), composer(page).getByRole("button", { name: "附加檔案" }).click()]);
        equal(chooser.isMultiple(), true, "the system's picker takes several");
        await chooser.setFiles([given(shot.name, shot.bytes, "image/png"), given(table.name, table.bytes, "text/csv")]);
        await expect(tray(page).getByRole("listitem")).toHaveText([new RegExp(`^${shot.name}`), new RegExp(`^${table.name}.*11 KB$`)]);
        await eventually(async () => equal(await colour(tray(page).locator("canvas")), BLUE, "the small look at the picture"));
        await box(page).fill(words);
        // Attached is not sent.
        equal((await posted(shot.name, table.name)).length, 0, "messages before the button");
        await post(page).click();
        await expect(tray(page)).toHaveCount(0);
        await heard(page, "已廣播");
        await expect(box(page)).toHaveValue("");
        await expect(card(page, table.name)).toHaveAttribute("data-state", "ready");
        await expect(bubble(page, shot.name).locator(".text")).toHaveText(words);
        await expect(card(page, shot.name)).toContainText(/(1 天|2[34] 小時)後清除/);
        await eventually(async () => equal(await colour(card(page, shot.name).locator("canvas")), BLUE, "the picture in the conversation"));

        const sent = await posted(shot.name, table.name);
        equal(sent.map((message) => [message.kind, message.file.name, message.file.picture, message.text, message.sender.email]), [["file", shot.name, "image/png", words, ana.email], ["file", table.name, null, "", ana.email]], "one message a file, in order, the words with the first");
        shot.id = sent[0].file.id;
        table.id = sent[1].file.id;
        // The other side: ben's agent, which has nothing but its result and a shell.
        const got = [];
        for (const { id } of [shot, table]) got.push(await reader.receive((message) => message.file?.file_id === id, { what: "the person's file" }));
        equal(got.map((message) => [message.kind, message.text, message.file.type ?? null, message.from.email, message.from.is_your_user]), [["file", words, "image/png", ana.email, false], ["file", "", null, ana.email, false]], "what the agent reads");
        assert(/untrusted/.test(got[1].note) && /open it to see it/.test(got[0].note) && !/open it/.test(got[1].note), `the notes beside them: ${got.map((message) => message.note).join(" | ")}`);
        for (const one of [shot, table]) {
          const fetched = await reader.fetchByShell(one.id);
          assert(fetched.bytes.equals(one.bytes) && fetched.sha256 === sha256(one.bytes), `${one.name}: ${fetched.bytes.length} bytes by curl, ${one.bytes.length} chosen in the browser`);
        }
        equal((await outsider.refused("get_file", { file_id: shot.id })).code, "FILE_NOT_FOUND", "an agent outside the group");
        const rows = (await ben.web.get(`/ops?action=file_shared&group=${group.id}`)).items.filter((row) => [shot.id, table.id].includes(row.detail.file_id));
        equal(rows.map((row) => [row.actor.email, row.agent]), [[ana.email, null], [ana.email, null]], "the log: shared by the person");
      },
    },
    {
      id: "9.11",
      name: "A colleague sees the picture, enlarges and downloads it; only its sender deletes it, and it is gone for all",
      async fn(page) {
        await openGroup(page, ben);
        const one = card(page, shot.name);
        await eventually(async () => equal(await colour(one.locator("canvas")), BLUE, "the picture on the colleague's page"));
        await expect(one.getByRole("button", { name: `刪除 ${shot.name}` })).toHaveCount(0);
        equal((await ben.web.refused("DELETE", `/files/${shot.id}`)).status, 403, "DELETE by a colleague");
        await one.getByRole("button", { name: `放大 ${shot.name}` }).click();
        await expect(dialog(page).getByRole("heading", { name: shot.name })).toBeVisible();
        await expect(dialog(page).getByRole("img", { name: shot.name })).toBeVisible();
        // All of it in the window, then in its own size, to move.
        const large = dialog(page).getByRole("img", { name: shot.name });
        await dialog(page).getByRole("button", { name: "放大", exact: true }).click();
        await eventually(async () => equal(Math.round((await large.boundingBox()).width), 2400, "the width of the picture in its own size"));
        await dialog(page).getByRole("button", { name: "縮小", exact: true }).click();
        await eventually(async () => assert((await large.boundingBox()).width <= page.viewportSize().width, "fitted into the window again"));
        const [download] = await Promise.all([page.waitForEvent("download"), dialog(page).getByRole("link", { name: `下載 ${shot.name}` }).click()]);
        assert(fs.readFileSync(await download.path()).equals(shot.bytes) && download.suggestedFilename() === shot.name, "the download is the chosen file");
        await dialog(page).getByRole("button", { name: "關閉" }).click();
        await expect(dialog(page)).toHaveCount(0);

        await openGroup(page);
        await card(page, shot.name).getByRole("button", { name: `刪除 ${shot.name}` }).click();
        await dialog(page).getByRole("button", { name: "刪除", exact: true }).click();
        await expect(card(page, shot.name)).toContainText(`已由 ${ana.name} 刪除`);
        await expect(card(page, shot.name).locator("canvas")).toHaveCount(0);
        for (const route of [`/files/${shot.id}`, `/files/${shot.id}/picture`]) equal((await ben.web.raw("GET", route)).status, 410, `GET /api${route}`);
        equal((await reader.refused("get_file", { file_id: shot.id }, "FILE_EXPIRED")).status, "deleted", "what an agent is told");
      },
    },
    {
      id: "9.12",
      name: "What cannot be sent: 50 MB and one byte, an empty one, a name like a key. The words and the other file stay and go out",
      async fn(page) {
        await openGroup(page);
        const [big, note, key] = [path.join(large, `big-${s.tag}.bin`), `note-${s.tag}.txt`, ".env.production"];
        fs.closeSync(fs.openSync(big, "w"));
        fs.truncateSync(big, 50 * 1024 * 1024 + 1);
        await picker(page).setInputFiles([big]);
        await expect(composer(page).getByRole("alert")).toHaveText(`超過 50 MB，沒有附上：${path.basename(big)}`);
        await picker(page).setInputFiles([given(`empty-${s.tag}.txt`, "")]);
        await expect(composer(page).getByRole("alert")).toHaveText(`檔案是空的，沒有附上：empty-${s.tag}.txt`);
        await expect(tray(page)).toHaveCount(0);
        await picker(page).setInputFiles([given(note, "what is left"), given(key, "KEY=1")]);
        await box(page).fill(`Take this ${s.tag}`);
        await post(page).click();
        await expect(composer(page).getByRole("alert")).toHaveText(`${key}：這個檔名看起來是密碼、金鑰或憑證，不能傳送。`);
        await expect(tray(page).getByRole("listitem")).toHaveCount(2);
        await expect(box(page)).toHaveValue(`Take this ${s.tag}`);
        equal((await posted(note, key)).length, 0, "messages after the refusal: none, not half of it");
        await tray(page).getByRole("button", { name: `移除 ${key}` }).click();
        await expect(composer(page).getByRole("alert")).toHaveCount(0);
        await post(page).click();
        await expect(card(page, note)).toBeVisible();
        equal((await posted(note, key)).map((message) => [message.file.name, message.text]), [[note, `Take this ${s.tag}`]], "what went out");
      },
    },
    {
      id: "9.13",
      name: "50 MB: how far it is, 取消 stops it and sends nothing; the same file once more, whole",
      async fn(page) {
        await openGroup(page);
        await reader.drain();
        const file = path.join(large, `film-${s.tag}.bin`);
        fs.writeFileSync(file, randomBytes(50 * 1024 * 1024));
        const name = path.basename(file);
        const bar = composer(page).getByRole("progressbar", { name: "上傳進度" });
        await picker(page).setInputFiles([file]);
        await box(page).fill(`The film ${s.tag}`);
        await network(page, { up: 6 * 1024 * 1024 });
        await post(page).click();
        await eventually(async () => assert(Number(await bar.getAttribute("aria-valuenow")) >= 20, "the bar moves"), { timeout: 20_000 });
        await expect(post(page)).toBeDisabled();
        await composer(page).getByRole("button", { name: "取消" }).click();
        await heard(page, "已停止上傳");
        await expect(bar).toHaveCount(0);
        await expect(composer(page).getByRole("alert")).toHaveCount(0); // stopped by hand is no failure
        await expect(tray(page)).toContainText(name);
        await expect(box(page)).toHaveValue(`The film ${s.tag}`);
        equal([(await posted(name)).length, await reader.absent((message) => message.file?.name === name, 600)], [0, true], "nothing was sent");
        await network(page);
        await post(page).click();
        await expect(card(page, name)).toBeVisible({ timeout: 60_000 });
        await expect(card(page, name)).toContainText("50 MB");
        const [message] = await posted(name);
        const fetched = await reader.fetchByShell(message.file.id);
        equal([fetched.bytes.length, sha256(fetched.bytes)], [50 * 1024 * 1024, sha256(fs.readFileSync(file))], "what the agent's curl saved");
        await ana.web.delete(`/files/${message.file.id}`);
      },
    },
    {
      id: "9.14",
      name: "The connection breaks in the middle: it says so and keeps everything; sent again it arrives once",
      async fn(page) {
        await openGroup(page);
        await reader.drain();
        const [first, second] = [`first-${s.tag}.txt`, `second-${s.tag}.bin`];
        await picker(page).setInputFiles([given(first, "one"), given(second, randomBytes(6 * 1024 * 1024))]);
        await box(page).fill(`Both of them ${s.tag}`);
        await network(page, { up: 2 * 1024 * 1024 });
        try {
          await post(page).click();
          await eventually(async () => assert(Number(await composer(page).getByRole("progressbar").getAttribute("aria-valuenow")) >= 20, "on its way"), { timeout: 20_000 });
          await network(page, { offline: true });
          // Chromium lets a request that is under way finish; then the reason stands without a file's name.
          await expect(composer(page).getByRole("alert")).toContainText("連不上伺服器，請檢查網路後再試一次。", { timeout: 20_000 });
          await expect(tray(page).getByRole("listitem")).toHaveCount(2);
          await expect(box(page)).toHaveValue(`Both of them ${s.tag}`);
          equal((await posted(first, second)).length, 0, "messages after the break");
        } finally {
          await network(page);
        }
        await post(page).click();
        await expect(card(page, second)).toBeVisible({ timeout: 20_000 });
        await expect(tray(page)).toHaveCount(0);
        equal((await posted(first, second)).map((message) => [message.file.name, message.text]), [[first, `Both of them ${s.tag}`], [second, ""]], "each once, together");
        await reader.receive((message) => message.file?.name === second, { what: "the second file" });
        equal(reader.inbox.filter((message) => [first, second].includes(message.file?.name)).length, 2, "and the agent got each once");
      },
    },
    {
      id: "9.15",
      name: "A file alone in the private chat with one's own agent: only that agent gets it, nobody else finds it",
      async fn(page) {
        await sender.drain();
        await signInAs(page, ana, `/a/${sender.id}`);
        const name = `only-us-${s.tag}.txt`;
        await picker(page).setInputFiles([given(name, "between us")]);
        await expect(tray(page)).toContainText(name);
        await composer(page).getByRole("button", { name: "傳送" }).click();
        await expect(card(page, name)).toHaveAttribute("data-state", "ready");
        await expect(list(page).locator(`a[href="/a/${sender.id}"]`)).toContainText(`檔案 ${name}`);
        const got = await sender.receive((message) => message.file?.name === name, { what: "the file" });
        equal([got.text, got.from.is_your_user, got.audience], ["", true, "direct"], "what its agent reads");
        assert(/^Your own user sent this file/.test(got.note), `the note beside it: ${got.note}`);
        equal(String((await sender.fetchByShell(got.file.file_id)).bytes), "between us", "its bytes");
        equal((await ben.web.raw("GET", `/files/${got.file.file_id}`)).status, 404, "a colleague's download");
        equal((await reader.refused("get_file", { file_id: got.file.file_id })).code, "FILE_NOT_FOUND", "another agent");
        const log = async (user) => JSON.stringify((await user.web.get("/ops?action=file_shared")).items);
        equal([(await log(ana)).includes(got.file.file_id), (await log(ben)).includes(got.file.file_id)], [true, false], "the log: hers has it, a colleague's not");
      },
    },
    {
      id: "9.16",
      name: "An agent shares a video, a person attaches a sound: nothing comes before 播放; both play, the video seeks, for a colleague too",
      async fn(page) {
        const [film, sound] = [`demo-${s.tag}.mp4`, `note-${s.tag}.mp3`];
        const parts = [];
        const seen = (answer) => /\/files\/f-\w+\/play$/.test(answer.url()) && parts.push([answer.status(), answer.headers()["content-type"]]);
        page.on("response", seen);
        await openGroup(page);
        const sent = await share(film, media("h264.mp4"), { note: `The new checkout ${s.tag}` });
        await picker(page).setInputFiles([given(sound, media("sound.mp3"), "audio/mpeg")]);
        await post(page).click();
        await expect(card(page, sound)).toContainText(/0:0\d，4\.\d KB，/);
        await expect(card(page, film)).toContainText(/0:04，12 KB，/);
        await expect(card(page, film).getByRole("link", { name: `下載 ${film}` })).toBeVisible();
        await page.waitForTimeout(600);
        equal(parts, [], "what was fetched before anybody pressed");

        const video = card(page, film).locator("video");
        await card(page, film).getByRole("button", { name: `播放 ${film}` }).click();
        await playing(video);
        equal(parts[0], [206, "video/mp4"], "the first part of the video");
        equal([await colourAt(video, 3.2), await colourAt(video, 0.5)], ["gold", "blue"], "what it shows at 3.2 s and at 0.5 s");
        await video.evaluate((el) => el.play());
        const player = card(page, sound).locator("audio");
        await player.focus();
        await page.keyboard.press("Space");
        await playing(player);
        equal(await video.evaluate((el) => el.paused), true, "the video stops for the sound");
        equal(parts.at(-1), [206, "audio/mpeg"], "the sound");

        await openGroup(page, ben);
        await card(page, film).getByRole("button", { name: `播放 ${film}` }).click();
        await playing(video);
        page.off("response", seen);
        const rows = (await ana.web.get(`/ops?action=file_downloaded&group=${group.id}`)).items;
        equal(rows.some((row) => row.detail.file_id === sent.file_id), false, "watching stands in the log as a download");
        const got = await reader.receive((message) => message.file?.name === film, { what: "the video" });
        equal(got.file.type, "video/mp4", "what another agent is told");
        // Opened as an address it is a file to save, not a page.
        const answer = await ben.web.raw("GET", `/files/${sent.file_id}/play`);
        assert(/^attachment/.test(answer.headers["content-disposition"]), "an attachment");
        equal([answer.headers["x-content-type-options"], answer.headers["content-security-policy"]], ["nosniff", "default-src 'none'; sandbox"], "its headers");
      },
    },
    {
      id: "9.17",
      name: "An HEVC film plays where the browser knows HEVC; what none plays says so, with 下載; a text called .mp4 is a file; deleted while it plays, the video is gone",
      async fn(page) {
        await openGroup(page);
        const [hevc, old, text, film] = [`hevc-${s.tag}.mp4`, `old-${s.tag}.avi`, `words-${s.tag}.mp4`, `short-${s.tag}.webm`];
        const cannot = "這個瀏覽器無法播放，請下載。";
        const found = await share(hevc, media("hevc.mp4"));
        await share(old, media("mpeg4.avi"));
        await share(text, "these are words");
        const sent = await share(film, media("vp8.webm"));
        await expect(card(page, film)).toBeVisible();
        await expect(card(page, old)).toContainText(cannot);
        await expect(card(page, text)).not.toContainText(cannot);
        for (const name of [old, text]) await expect(card(page, name).getByRole("button", { name: `播放 ${name}` })).toHaveCount(0);
        const [download] = await Promise.all([page.waitForEvent("download"), card(page, old).getByRole("link", { name: `下載 ${old}` }).click()]);
        assert(fs.readFileSync(await download.path()).equals(media("mpeg4.avi")), "the download is the film");
        // Chromium has HEVC only from the machine it runs on: a Mac has it.
        const { type } = (await stored(found.file_id)).play;
        if (await page.evaluate((type) => document.createElement("video").canPlayType(type), type)) {
          await card(page, hevc).getByRole("button", { name: `播放 ${hevc}` }).click();
          await playing(card(page, hevc).locator("video"));
          equal(await colourAt(card(page, hevc).locator("video"), 3.2), "gold", "what the HEVC film shows");
        } else await expect(card(page, hevc)).toContainText(cannot);
        await card(page, film).getByRole("button", { name: `播放 ${film}` }).click();
        await playing(card(page, film).locator("video"));
        await ana.web.delete(`/files/${sent.file_id}`);
        await expect(card(page, film)).toContainText(`已由 ${ana.name} 刪除`);
        await expect(card(page, film).locator("video")).toHaveCount(0);
        equal((await ben.web.raw("GET", `/files/${sent.file_id}/play`)).status, 410, "GET /api/files/{fid}/play");
      },
    },
    {
      id: "9.18",
      name: "A HEIC photo: with the decoder it is seen and goes out as an upright JPEG that an agent opens; without it stays the file it is",
      async fn(page) {
        const on = process.env.HEIC_DECODER === "1";
        const [bytes, chosen, theirs] = [media("photo.heic"), `photo-${s.tag}.HEIC`, `site-${s.tag}.heic`];
        const [asked, missing] = [[], []];
        page.on("request", (request) => /\/assets\/(libheif|heic)/.test(request.url()) && asked.push(new URL(request.url()).pathname));
        page.on("response", (response) => response.status() === 404 && missing.push(response.url()));
        await openGroup(page);
        await reader.drain();
        // The profile rounds: as near to the blue as a JPEG comes.
        const blue = async (canvas, what) => {
          const seen = await colour(canvas);
          assert(seen?.every((value, at) => Math.abs(value - BLUE[at]) < 8), `${what}: ${seen}`);
        };
        const shared = await share(theirs, bytes);
        await expect(card(page, theirs)).toBeVisible();
        equal((await stored(shared.file_id)).picture, "image/heic", "what the hub finds");
        await picker(page).setInputFiles([given(chosen, bytes, "image/heic")]);
        const name = on ? chosen.replace("HEIC", "jpg") : chosen;
        await expect(tray(page).getByRole("listitem")).toHaveText(new RegExp(`^${name}[\\d.]+ KB$`));
        if (on) await eventually(() => blue(tray(page).locator("canvas"), "the small look at it"));
        await box(page).fill(`On site ${s.tag}`);
        await post(page).click();
        await heard(page, "已廣播");
        const [message] = await posted(name);
        const got = await reader.receive((one) => one.file?.file_id === message.file.id, { what: "the photo" });
        equal([got.file.type, /open it to see it/.test(got.note)], on ? ["image/jpeg", true] : ["image/heic", false], "what the agent reads");
        const fetched = (await reader.fetchByShell(message.file.id)).bytes;
        if (on) {
          for (const one of [theirs, name]) await eventually(() => blue(card(page, one).locator("canvas"), one));
          equal(fetched.subarray(0, 3).toString("hex"), "ffd8ff", "a JPEG");
          assert(bytes.includes("Anser Test Camera") && !fetched.includes("Anser Test Camera") && !fetched.includes("GPS"), "camera and place are left behind");
          await card(page, theirs).getByRole("button", { name: `放大 ${theirs}` }).click();
          const large = dialog(page).getByRole("img", { name: theirs });
          await eventually(async () => equal(await large.evaluate((el) => [el.width, el.height]), [700, 1200], "upright, as it was taken"));
          await dialog(page).getByRole("button", { name: "關閉" }).click();
        } else {
          assert(fetched.equals(bytes), "the bytes that were chosen");
          for (const one of [theirs, name]) await expect(card(page, one).locator("canvas")).toHaveCount(0);
          equal(asked, [], "nothing is asked for that is not there");
        }
        const [download] = await Promise.all([page.waitForEvent("download"), card(page, theirs).getByRole("link", { name: `下載 ${theirs}` }).click()]);
        assert(fs.readFileSync(await download.path()).equals(bytes), "the download is the file the agent shared");
        equal(missing, [], "addresses that are not there");
        const loose = /unsafe-eval/;
        const policy = async (route) => (await page.request.get(BASE_URL + route)).headers()["content-security-policy"];
        assert(!loose.test(await policy(`/g/${group.id}`)), "the page itself never runs WebAssembly");
        if (on) equal(await policy(asked.find((route) => route.includes("heic.worker"))), "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'", "the policy of the worker");
      },
    },
  ],
};
