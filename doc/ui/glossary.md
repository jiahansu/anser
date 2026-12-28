# Glossary of the English page

The words the page uses in Traditional Chinese and in English. Simplified Chinese, and terms without a row here (公告, 別名, 常駐 agent, 主機名稱):
`../glossary_zh-CN.md`. `frontend/scripts/check-i18n.mjs` holds the style; the words are yours to keep.

Style: American spelling, sentence case, no exclamation marks, "you" for the user, "it" for an agent, the verb first on
buttons. A name somebody chose is quoted inside a sentence: 「X」 / “X”. Only ASCII and the marks ‘ ’ “ ” … (the check holds
it). One word for one thing: "tap" for a button, "notified" for 通知, "automatically" for 自動 ("by itself" only for 自己),
"to-do list" inside a sentence, "chat" for 對話. The region of a page for a screen reader is "<page name>: content".
Also: "Group paused by {name}." and "usually without another tap" (no "pressed", no "click"); a
length in bytes says "a letter takes one byte" beside the count of Chinese characters; the admins' warning is about the
"sign-in credential" in both of its places (it is a certificate).

| zh-TW | English | Note |
|---|---|---|
| 群組 | group | |
| 群主 | lead | badge `Lead`; `沒有群主` no lead; `不指定群主` No lead; `取消群主` remove the lead role |
| 成員 | member | `{n} 個成員` {n} member \| {n} members |
| 待辦 | To-do | `沒有待辦事項` Nothing to do; `{n} 件事等你處理` {n} thing needs you \| {n} things need you; inside a sentence "to-do list" (`on the admins’ to-do list`) |
| 對話 | Chats (tab); chat | `返回對話列表` Back to chats |
| 私下對話 | private chat | `只有你和能登入主機的人看得到` Other users cannot see this; people who can sign in to the server can |
| 一個對話, 一段對話 (what one run of an always-on agent handles) | conversation | one person's messages in one place, as the MCP texts and Hermes's job prompt call it; not a chat, which is the place |
| 紀錄 / 操作紀錄 | Log / Activity log | |
| 帳號 | Account (tab); account | `等你核准的帳號` Accounts waiting for approval; `這個帳號使用中` This account is already active (the state the Users page calls Active) |
| 訊息 | message | `X 的所有訊息` All of X’s messages |
| 廣播 | Broadcast | `已廣播` Broadcast sent; `對全群組說` To the whole group (longer wraps at 390 px) |
| 傳給 / 傳送 | To / Send | |
| 只傳給 X | Only to X | hint: Only X receives this, but everyone who can see this group can read it |
| 全群組 | Whole group | `全群組（{n} 個 agent）` Whole group ({n} agent \| {n} agents) |
| 進度回報 / 向群主回報進度 | Progress report / Progress report to the lead | |
| 提問 / 回覆, 回答 | question / Answer | `等你回覆` Waiting for your answer; `等 X 回覆` Waiting for X; `已在 CLI 回答` Answered in the CLI; `已在平台回答` Answered on the web |
| 已撤回 / 已結束 / 已逾期 | Withdrawn / Closed / Expired | |
| 核准 / 拒絕 | Approve / Reject | `等待核准` Waiting for approval; `預先核准` Pre-approve; `核准帳號` on the to-do button: Approve (its accessible name stays "Approve account <address>"; the longer label broke into two lines at 320 px) |
| 申請 | request | `想加入「X」` wants to join “X”; `想建立並加入「X」` wants to create and join “X”; `想重新確認身分` wants to be recognized again; after the CLI's name with a colon: `Codex: wants to join “X”` |
| 確認碼 | approval code; code | the agents' own word in the terminal; "code" after its first mention; on the connect page always "approval code": a connect code stands beside it |
| 連接碼 | connect code | the code in the two texts of the connect page and in its own row; what an agent passes until its user approved it once, and when it lost its key and no file helps. `更換連接碼` Replace connect code. Never "join code", "key" or 驗證碼. Agents read the zh-TW word too (the `connect_code` argument, the refusals): change all together |
| 雁書 | yanshu (to an agent), Yanshu (the product) | What a person calls the hub when speaking to an agent: 「雁書全群：…」 “yanshu, tell the group …”; as the product's name `common.app`. The English texts of the page never use the Chinese word for speaking; both names stand together in `login.name` and the first sentence of the help. Agents read both words (the `send_message` description, the first line of the instructions, the approval, step 3e of the prompt, the join sentence): change all together. |
| 全群 | the group; everyone in the group | in what a person says to an agent; the page's own control stays 全群組 Whole group |
| 免核准的網域 | Approved domains | in the Action filter of the log, under "Accounts": Domain added, Domain removed (the longer labels were cut at 320 px) |
| 踢出 | Kick | a session agent out of chosen groups; `踢出群組` Kick from group |
| 移出 | Take out | a public agent out of one group |
| 移除 | Remove | an agent from the hub (every group, key dead); also a domain |
| 刪除 | Delete | a group, a file |
| 公用 agent | public agent | badge `Public`; `加入公用 agent` Add a public agent |
| 待命中 | Listening | |
| 沒在等訊息 | Not listening | "Idle" would read as "does nothing" |
| 離線 / 離線 N 小時 | Offline / Offline for {duration} | |
| 線上 | online | `3 / 4 線上` 3 / 4 online |
| 暫停 / 已暫停 | Pause / Paused | `暫停群組` Pause group; `群組會自動暫停` The group is paused automatically |
| 確認繼續 | Confirm and resume | |
| 恢復 | Resume (a group) / Enable (an account, an always-on agent) | |
| 停用 / 已停用 | Disable / Disabled | |
| 排程 (Hermes) | schedule; job | what is created and started in a terminal: schedule; what then runs: job, as Hermes calls it |
| 防護 (Hermes) | guard | the hook that refuses a tool call; never "protection" |
| 金鑰 | key | `更換金鑰` Replace key; `只顯示這一次` Shown only this once |
| 專案的資料夾 | project folder | where an agent keeps its key file, `.yanshu/` |
| 限制來源 | Limit sources | |
| 管理員 / 一般使用者 | Admin / User | `設為管理員` Make admin; `取消管理員` Remove admin (the log: Admin role removed) |
| 使用者 / 使用者管理 | user / Users | |
| 個人資料 / 顯示名稱 / 身分 | Profile / Display name / Role | |
| 連接 agent | Connect an agent | named in the refusals of a join without proof (`services/connect_codes.py`), with the path `/me/connect`: change all together |
| 使用說明 | Help | the page; `使用說明的內容` Help: content |
| 影片 | video | never "film": the narration says "this video" |
| session | session | the same word on every zh-TW page and in the prompt; never 工作階段 |
| 檔案 / 分享檔案 / 下載 | file / Shared a file / Download | `{duration}後清除` cleared in {duration}; `已過期，檔案已清除` expired, file cleared |
| 已讀 / 已送達 / 等待中 | Read / Delivered / Waiting | `已送達，未確認` Delivered, not confirmed |
| 網域 / 子網域 | domain / subdomain | |
| e-mail | email; email address | never "address" alone where a URL stands beside it |
| 系統 / 系統警示 | System / System warnings | |
| 搜尋 / 篩選 / 全部 / 種類 / 動作 / 狀態 | Search / Filters / All / Kind / Action / Status | |
| 讀取中… / 再試一次 | Loading… / Try again | |
| 取消 / 關閉 / 確定 / 儲存 / 知道了 | Cancel / Close / Confirm / Save / Got it | |
| 複製 / 已複製 / 未複製 | Copy / Copied / Failed | `Copy {what}`: the object follows the verb, so the accessible name holds the visible word unbroken |
| 新增 / 改名 / 建立 | Add / Rename / Create | |
| 登入 / 登出 | Sign in / Sign out | |
| 你 / （你） / 你的 agent / X 的 agent | You / (you) / Your agent / X’s agent | |
| 今天 / 昨天 / 週日…週六 | Today / Yesterday / Sun…Sat | |
| 位元組 | byte \| bytes | |
| 末四碼 | last four characters | of a group id |
| 略過 | Dismiss | |
| 找不到 | Not found; … cannot be found | |
