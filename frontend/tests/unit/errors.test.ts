/** A refusal in words (doc/architecture.md section 15): every code of `ERROR_CODES` from the page's own catalogues, in
    both languages, with the facts the server sends beside it; the server's sentence only for a code without a text. */
import { describe, expect, it } from 'vitest'
import { ApiError, errorText, http } from '../../src/api/client.ts'
import { ERROR_CODES } from '../../src/api/types.ts'
import { refusalText } from '../../src/i18n/errors.ts'
import { setLocale } from '../../src/i18n/index.ts'
import { useChats } from '../../src/stores/chats.ts'
import { useDirectory } from '../../src/stores/directory.ts'
import { useThreads } from '../../src/stores/threads.ts'
import { usePaged } from '../../src/lib/paged.ts'
import { createPinia, setActivePinia } from 'pinia'
import { fakeFetch, Reply } from './samples.ts'

type Facts = Record<string, unknown>
/** The server's own sentence: what a page must not show for a code it knows. */
const SERVER = 'English from the server.'

/** Code, facts, zh-TW, English. Every code at least once; a code with several sentences once for each. */
const CASES: [string, Facts, string, string][] = [
  ['AUTH_REQUIRED', {}, '請先登入。', 'Sign in first.'],
  ['CSRF', {}, '缺少 X-Anser 標頭。', 'The X-Anser header is missing.'],
  ['NOT_FOUND', {}, '沒有這個網址。', 'There is no such address.'],
  ['INTERNAL', {}, '伺服器發生錯誤，請稍後再試一次。', 'The server had an error. Try again later.'],
  ['TOO_MANY_CONNECTIONS', {}, '這個網路位址同時開啟的連線太多，請稍後再試。', 'Too many connections are open from this network address. Try again later.'],
  ['ACCOUNT_PENDING', {}, '這個帳號還在等管理員核准。', 'This account is still waiting for an admin to approve it.'],
  ['ACCOUNT_REJECTED', {}, '管理員沒有核准這個帳號。', 'An admin did not approve this account.'],
  ['ACCOUNT_DISABLED', {}, '這個帳號已被管理員停用。', 'An admin disabled this account.'],
  ['FORBIDDEN', {}, '你沒有權限這麼做。', 'You are not allowed to do this.'],
  ['INVALID_INPUT', { field: 'email' }, '這不是正確的 e-mail。', 'This is not a valid email address.'],
  ['INVALID_INPUT', { field: 'text' }, '內容不能空白。', 'The text cannot be empty.'],
  ['INVALID_INPUT', { field: 'brand' }, '沒有這個種類的 agent。', 'There is no agent of this kind.'],
  [
    'INVALID_INPUT',
    { field: 'domain' },
    '這不是可以用的網域。請填 e-mail 位址 @ 後面的部分，例如 example.com 或 tw.example.com；不能填整個 e-mail、網址或萬用字元，開頭也不要有 @ 或句點。',
    'This domain cannot be used. Enter the part of an email address after the @, such as example.com or tw.example.com. Do not enter a whole email address, a URL or a wildcard, and do not start with @ or a period.',
  ],
  ['INVALID_INPUT', { field: 'allowed_sources' }, '來源要填 IP 位址或網段，例如 203.0.113.7 或 203.0.113.0/24。', 'A source must be an IP address or a network, such as 203.0.113.7 or 203.0.113.0/24.'],
  ['INVALID_INPUT', { field: 'time' }, '請填時間。', 'Enter a time.'],
  ['INVALID_INPUT', { field: 'keep' }, '保留的代數要在可以填的範圍內。', 'The number of backups to keep must be within the limits.'],
  [
    'INVALID_INPUT',
    { field: 'target' },
    '不能用這個目的地：可能已經在主機上移除了，或只供還原。',
    'This destination cannot be used. It may have been removed on the host, or it is for restoring only.',
  ],
  ['INVALID_INPUT', { field: 'name', limit: 40, why: 'empty' }, '請填名稱。', 'Enter a name.'],
  ['INVALID_INPUT', { field: 'name', limit: 40, why: 'long' }, '名稱太長了，最多 40 個字。', 'This name is too long. The limit is 40 characters.'],
  ['INVALID_INPUT', { field: 'alias', limit: 40, why: 'unseen' }, '名稱裡有看不見的字元，請整個重打一次。', 'This name has characters that cannot be seen. Type it again.'],
  ['INVALID_INPUT', { field: 'display_name', limit: 40, why: 'quotes' }, '名稱不能有引號。', 'A name cannot have quotation marks.'],
  [
    'INVALID_INPUT',
    { field: 'alias', limit: 40, why: 'reserved' },
    '這個詞指的是平台或收件人，不能當作名稱。請換一個。',
    'This word cannot be a name: it means the platform or a receiver. Choose another.',
  ],
  ['INVALID_INPUT', { field: 'name', limit: 40, why: 'address' }, '名稱裡不能有 e-mail 位址。', 'A name cannot have an email address in it.'],
  ['INVALID_INPUT', { field: 'name', limit: 40, why: 'id' }, '名稱不能和 ID 長得一樣。', 'A name cannot look like an ID.'],
  // A reason of a later version, and one without the server's number.
  ['INVALID_INPUT', { field: 'name', limit: 40, why: 'later' }, '這個名稱不能用。', 'This name cannot be used.'],
  ['INVALID_INPUT', { field: 'name', why: 'long' }, '這個名稱不能用。', 'This name cannot be used.'],
  ['INVALID_INPUT', { field: 'name' }, '這個名稱不能用。', 'This name cannot be used.'],
  // A field the page has no sentence for, and no field at all.
  ['INVALID_INPUT', { field: 'code' }, '這個內容不能用。', 'This value cannot be used.'],
  ['INVALID_INPUT', {}, '這個內容不能用。', 'This value cannot be used.'],
  ['INVALID_INPUT', { field: 'name.x' }, '這個內容不能用。', 'This value cannot be used.'],
  ['TOO_LONG', { limit: 7500 }, '內容太長了，最多 7,500 位元組（約 2,500 個中文字）。請分成幾則傳送。', 'This is too long. The limit is 7,500 bytes (a letter takes one byte; about 2,500 Chinese characters). Split it into several messages.'],
  [
    'SECRET_IN_MESSAGE',
    {},
    '內容裡有 agent 的金鑰（ak_ 開頭）、連接碼（cc_ 開頭）或檔案的上傳、下載連結，沒有送出。請先把它拿掉。',
    'This contains an agent key (it starts with ak_), a connect code (it starts with cc_) or an upload or download link of a file, so it was not sent. Remove it first.',
  ],
  ['RATE_LIMITED', { retry_after: 42 }, '次數太多了，請等 42 秒再試。', 'Too many attempts. Wait 42 seconds and try again.'],
  ['RATE_LIMITED', { retry_after: 1 }, '次數太多了，請等 1 秒再試。', 'Too many attempts. Wait 1 second and try again.'],
  ['RATE_LIMITED', { retry_after: 3412 }, '次數太多了，請等 57 分鐘再試。', 'Too many attempts. Wait 57 minutes and try again.'],
  ['PICTURE_TOO_LARGE', {}, '這張圖片太大了，請換一張。', 'This picture is too large. Choose another one.'],
  ['INVALID_PICTURE', {}, '這張圖片無法使用，請換一張 JPEG、PNG 或 WebP 圖片。', 'This picture cannot be used. Choose a JPEG, PNG or WebP image.'],
  ['TOO_MANY_STREAMS', { limit: 5 }, '這個帳號開了太多分頁，請關掉幾個。', 'This account has too many tabs open. Close a few of them.'],
  ['UNAVAILABLE', { retry_after: 10 }, '服務暫時無法使用，請稍後再試。', 'The service is temporarily unavailable. Try again later.'],
  ['GROUP_NOT_FOUND', {}, '找不到這個群組。可能已經刪除，或你不在群組裡。', 'This group cannot be found. It may have been deleted, or you are not in it.'],
  ['GROUP_NOT_EMPTY', {}, '群組裡還有 agent 或待核准的申請，全部離開後才能刪除。', 'The group still has agents or requests waiting for approval. It can be deleted once all of them are gone.'],
  ['OWNER_STAYS', {}, '擁有者不能離開群組：請先把群組交給別人。', 'The owner cannot leave the group. Hand it over to somebody first.'],
  ['MORE_WOULD_STAY', { names: ['wu', 'tsai'] }, '還沒改回私人：改回後 wu、tsai 也看得到這個群組。請再看一次名單。', 'Still public, because more people would stay: wu, tsai. Look at the list again.'],
  ['PERSON_NOT_FOUND', {}, '這個人不在群組裡了。', 'This person is no longer in the group.'],
  ['ANNOUNCEMENT_CHANGED', {}, '你編輯的時候，有人改了公告。沒有發布，請先看過現在的公告。', 'Somebody changed the announcement while you were editing. Yours was not published: look at the present one first.'],
  ['NOT_A_MEMBER', {}, '這個 agent 不在群組裡。', 'This agent is not in the group.'],
  ['AGENT_NOT_FOUND', {}, '找不到這個 agent。', 'This agent cannot be found.'],
  ['AGENT_ONLINE', {}, '它又上線了。線上的 agent 只有它的使用者或管理員可以踢出。', 'It is online again. Only its user or an admin can kick an agent that is online.'],
  ['AGENT_DISABLED', {}, '這個 agent 已停用。', 'This agent is disabled.'],
  ['AGENT_REMOVED', {}, '這個 agent 已經被移除。', 'This agent was removed.'],
  ['TARGET_NOT_FOUND', {}, '這個 agent 已經不在群組裡，訊息沒有送出。', 'This agent is no longer in the group, so the message was not sent.'],
  [
    'INVALID_TARGET',
    {},
    '這個 agent 不是公用的：由它的使用者讓它加入或離開群組。',
    'This agent is not public: its user has it join or leave a group.',
  ],
  ['NOT_APPROVED', {}, '請先核准這個 agent 的申請。', 'Approve this agent’s request first.'],
  ['NAME_TAKEN', { field: 'name' }, '已經有同名的常駐 agent。', 'There is already an always-on agent with this name.'],
  [
    'NAME_TAKEN',
    { field: 'alias', group: 'API v2', agent: 'codex-1' },
    '在「API v2」裡，這個名稱已經有 agent 在用：codex-1。請換一個。',
    'In “API v2” this name already belongs to codex-1. Choose another one.',
  ],
  // Under an alias it may be new to the reader, who typed the name that it calls itself.
  [
    'NAME_TAKEN',
    { field: 'alias', group: 'API v2', agent: '後端', own_name: 'codex-1', agent_id: 'a-1' },
    '在「API v2」裡，這個名稱已經有 agent 在用：後端（原名 codex-1）。請換一個。',
    'In “API v2” this name already belongs to 後端 (calls itself codex-1). Choose another one.',
  ],
  [
    'NAME_TAKEN',
    { field: 'alias', group: 'API v2', agent: '後端', own_name: 'codex-1', agent_id: 'a-1', way_out: 'alias' },
    '在「API v2」裡，這個別名已經有 agent 在用：後端（原名 codex-1）。請換一個，或先移除它的別名。',
    'In “API v2” this is the alias of 後端 (calls itself codex-1). Choose another one, or remove that alias first.',
  ],
  [
    'NAME_TAKEN',
    { field: 'alias', group: 'API v2', agent: 'codex-1', agent_id: 'a-1', way_out: 'remove' },
    '在「API v2」裡，這個名稱已經有 agent 在用：codex-1。請換一個；那個 agent 不再用了的話，可以先踢出或移除它。',
    'In “API v2” this name already belongs to codex-1. Choose another one; if that agent is no longer used, you can kick or remove it first.',
  ],
  ['MESSAGE_NOT_FOUND', {}, '找不到這則訊息。', 'This message cannot be found.'],
  ['QUESTION_NOT_FOUND', {}, '找不到這個問題。', 'This question cannot be found.'],
  // No full stop: the question card goes on with what became of the text that was typed.
  ['QUESTION_CLOSED', { status: 'answered', answer: '合法', answered_via: 'cli' }, '這個問題剛剛已在 CLI 回答：「合法」', 'This question was just answered in the CLI: “合法”'],
  ['QUESTION_CLOSED', { status: 'answered', answer: 'yes', answered_via: 'web' }, '這個問題剛剛已在網頁上回答：「yes」', 'This question was just answered on the web: “yes”'],
  ['QUESTION_CLOSED', { status: 'withdrawn', answer: null, answered_via: null }, 'agent 已經收回這個問題，不需要回答了', 'The agent withdrew this question, so it needs no answer'],
  ['QUESTION_CLOSED', { status: 'closed', answer: null, answered_via: null }, 'agent 已經離開，這個問題已關閉', 'The agent has left, so this question is closed'],
  ['QUESTION_CLOSED', { status: 'expired', answer: null, answered_via: null }, '這個問題放太久，已經逾期', 'This question waited too long and has expired'],
  ['QUESTION_CLOSED', { status: 'answered', answer: null, answered_via: null }, '這個問題已經結束了', 'This question is already closed'],
  ['QUESTION_CLOSED', {}, '這個問題已經結束了', 'This question is already closed'],
  // A status that is no status: never a sentence with its answer missing.
  ['QUESTION_CLOSED', { status: 'answered.cli' }, '這個問題已經結束了', 'This question is already closed'],
  ['JOIN_NOT_FOUND', {}, '找不到這個申請。', 'This request cannot be found.'],
  ['JOIN_CLOSED', { status: 'active' }, '這個申請已經核准過了。', 'This request was already approved.'],
  ['JOIN_CLOSED', { status: 'rejected' }, '這個申請已經拒絕過了。', 'This request was already rejected.'],
  ['JOIN_CLOSED', { status: 'expired' }, '這個申請已經逾期了。', 'This request has already expired.'],
  // Withdrawn by the agent, or a status this version does not know.
  ['JOIN_CLOSED', { status: 'left' }, '這個申請已經處理過了。', 'This request was already settled.'],
  ['JOIN_CLOSED', {}, '這個申請已經處理過了。', 'This request was already settled.'],
  [
    'WRONG_CODE',
    {},
    '按下的確認碼不是這個申請的，申請已經被拒絕。如果是你的 agent，請它重新申請，再按它畫面上顯示的那一組。',
    'The code you tapped is not the one for this request, so the request was rejected. If the agent is yours, have it ask again, then tap the code it shows on its screen.',
  ],
  ['FILE_NOT_FOUND', {}, '找不到這個檔案。', 'This file cannot be found.'],
  ['FILE_EXPIRED', { status: 'deleted' }, '這個檔案已經被刪除了。', 'This file was already deleted.'],
  ['FILE_EXPIRED', { status: 'expired' }, '這個檔案已經過期，內容已清除。', 'This file has expired and its content was cleared.'],
  ['FILE_EXPIRED', { status: 'lost' }, '這個檔案已經過期，內容已清除。', 'This file has expired and its content was cleared.'],
  ['FILE_TOO_LARGE', {}, '這個檔案太大了。', 'This file is too large.'],
  ['FILE_QUOTA', {}, '你的檔案已達容量上限。請先刪除幾個，或等它們清除後再傳。', 'Your files take up all the space you have. Delete some of them, or wait until they are cleared.'],
  ['STORE_FULL', {}, '放檔案的空間滿了，請稍後再試。', 'There is no space for files right now. Try again later.'],
  ['LOOKS_LIKE_SECRET', {}, '這個檔名看起來是密碼、金鑰或憑證，不能傳送。', 'This file name looks like a password, a key or a certificate, so the file cannot be sent.'],
  ['LINK_INVALID', {}, '上傳的時限過了，請再傳一次。', 'The time for this upload is over. Send it again.'],
  ['LINK_BUSY', {}, '這個檔案還在上傳，請稍後再試。', 'This file is still being uploaded. Try again later.'],
  ['PERSON_DISABLED', {}, '對方的帳號已停用，不能再傳訊息。', 'This person’s account is disabled. You can no longer send them messages.'],
  ['SIZE_MISMATCH', {}, '檔案沒有完整送達，請再傳一次。', 'The file did not arrive complete. Send it again.'],
  ['USER_NOT_FOUND', {}, '找不到這個帳號。', 'This account cannot be found.'],
  ['USER_STATE', { status: 'pending' }, '這個帳號還在等待核准，不能這麼做。', 'This account is still waiting for approval, so this cannot be done.'],
  ['USER_STATE', { status: 'active' }, '這個帳號使用中，不能這麼做。', 'This account is already active, so this cannot be done.'],
  ['USER_STATE', { status: 'rejected' }, '這個帳號已被拒絕，不能這麼做。', 'This account was rejected, so this cannot be done.'],
  ['USER_STATE', { status: 'disabled' }, '這個帳號已停用，不能這麼做。', 'This account is disabled, so this cannot be done.'],
  ['USER_STATE', {}, '這個帳號的狀態不對，不能這麼做。', 'This account is not in the right state for this.'],
  [
    'ACCOUNT_USED',
    {},
    '已經有人用這個帳號登入過，或有訊息給他，所以不能收回。停用帳號，對方就不能使用。',
    'Somebody has signed in with this account, or there are messages for them, so it cannot be withdrawn. While it is disabled, nobody can use it.',
  ],
  ['LAST_ADMIN', {}, '這是最後一位管理員，要先設另一位才能這麼做。', 'This is the last admin. Make somebody else an admin first.'],
  [
    'REQUEST_UNCONFIRMED',
    {},
    '已經有人用這個 e-mail 申請，但 Google 沒有證實這個 e-mail 是對方的。請先向本人確認，再到清單裡核准。',
    'Someone already asked for access with this email address, and Google does not confirm that it is theirs. Check with the person, then approve them in the list.',
  ],
  ['DOMAIN_EXISTS', {}, '這個網域已經在清單裡了。', 'This domain is already on the list.'],
  [
    'DOMAIN_OF_ANYBODY',
    {},
    '誰都可以申請這個網域的 e-mail，加進來等於每個人都不用核准，所以不能新增。',
    'Anyone can get an email address in this domain, so everyone would get in without approval. It cannot be added.',
  ],
  [
    'TOO_MANY_DOMAINS',
    { limit: 50 },
    '免核准的網域最多 50 個，要先移除用不到的才能再新增。',
    'There can be at most 50 approved domains. Remove one you no longer need before you add another.',
  ],
  ['DOMAIN_NOT_FOUND', {}, '找不到這個網域，可能已經被移除了。', 'This domain cannot be found. It may have been removed already.'],
  ['BACKUP_RUNNING', {}, '已經有一個備份在進行，或正在等主機開始。', 'A backup is already running, or waiting for the host to start it.'],
  [
    'BACKUP_HOST_AWAY',
    {},
    '主機上的備份工作沒有動靜，按了也不會開始。請先請管理主機的人檢查。',
    'The backup job on the host gives no sign of life, so a backup would not start. Ask whoever runs the host to check it first.',
  ],
  ['LAUNCHER_NOT_FOUND', {}, '找不到這台電腦，可能已經移除了。', 'This computer cannot be found. It may have been removed.'],
  ['LAUNCHER_AWAY', {}, '這台電腦沒有連線，什麼都沒有開。', 'This computer is not connected. Nothing was opened.'],
  ['TOO_MANY_LAUNCHERS', { limit: 10 }, '最多 10 台電腦，已經滿了。先移除一台，再按一次。', 'The limit is 10 computers. Remove one, then press again.'],
  ['LAUNCH_NOT_FOUND', {}, '找不到這次啟動，可能已經結束了。', 'This start cannot be found. It may be over.'],
  ['NOT_LAUNCHABLE', { why: 'FOLDER_NOT_ALLOWED' }, '這台電腦不允許在這個資料夾開啟。', 'This computer does not allow that folder.'],
  ['NOT_LAUNCHABLE', { why: 'NEW_WORD' }, '這台電腦不能從這裡開啟它。', 'This computer cannot open it from here.'],
  // The page's own: no answer at all.
  ['UNREADABLE', {}, '讀不到這個檔案，可能已經移動或刪除。請移除後重新附上。', 'This file cannot be read. It may have been moved or deleted. Remove it and attach it again.'],
  ['NETWORK', {}, '連不上伺服器，請檢查網路後再試一次。', 'Cannot reach the server. Check your network and try again.'],
]

describe('a refusal in words', () => {
  it('has a case here for every code the server sends', () => {
    const covered = new Set(CASES.map(([code]) => code))
    expect(ERROR_CODES.filter((code) => !covered.has(code))).toEqual([])
  })

  it.each(CASES)('%s %j in zh-TW, whatever sentence the server sent', (code, facts, zh) => {
    expect(errorText(new ApiError(409, code, SERVER, { code, message: SERVER, ...facts }))).toBe(zh)
  })

  it.each(CASES)('%s %j in English', async (code, facts, _zh, en) => {
    await setLocale('en')
    expect(errorText(new ApiError(409, code, SERVER, { code, message: SERVER, ...facts }))).toBe(en)
  })

  it('shows the server\'s sentence only for a code the catalogue lacks, and the general one when there is none', async () => {
    expect(errorText(new ApiError(409, 'GROUP_PAUSED', SERVER, { code: 'GROUP_PAUSED', message: SERVER }))).toBe(SERVER)
    expect(errorText(new ApiError(502, 'HTTP_502', ''))).toBe('伺服器暫時無法處理，請稍後再試一次。')
    expect([errorText(new Error('boom')), errorText(undefined), errorText('text')]).toEqual(Array(3).fill('伺服器暫時無法處理，請稍後再試一次。'))
    // Only a code is looked up: no other key of the catalogue can be reached through one.
    for (const code of ['INVALID_INPUT.email', 'QUESTION_CLOSED.answered', 'fallback', 'toString']) expect([code, errorText(new ApiError(409, code, SERVER))]).toEqual([code, SERVER])
    await setLocale('en')
    expect(errorText(new ApiError(502, 'HTTP_502', ''))).toBe('The server cannot handle this right now. Try again later.')
    expect(errorText(new Error('boom'))).toBe('The server cannot handle this right now. Try again later.')
    expect(refusalText('')).toBe('The server cannot handle this right now. Try again later.')
  })

  it('never shows a sentence with a hole: without the number it names, the server\'s sentence stands in', () => {
    for (const code of ['TOO_LONG', 'RATE_LIMITED', 'TOO_MANY_DOMAINS', 'TOO_MANY_LAUNCHERS']) {
      expect([code, errorText(new ApiError(409, code, SERVER, { code }))]).toEqual([code, SERVER])
      expect([code, errorText(new ApiError(409, code, '', { code, limit: 'many', retry_after: null }))]).toEqual([code, '伺服器暫時無法處理，請稍後再試一次。'])
    }
  })

  it('keeps what the server sent on the error itself', async () => {
    fakeFetch({ 'GET /a': () => new Reply(409, { error: { code: 'LAST_ADMIN', message: SERVER } }), 'GET /b': () => new Reply(500, '<html>') })
    const failed = (path: string): Promise<ApiError> =>
      http.get(path).then(
        () => Promise.reject(new Error(`${path} was answered`)),
        (reason: unknown) => reason as ApiError,
      )
    const refused = await failed('/a')
    expect([refused.code, refused.message, refused.detail, errorText(refused)]).toEqual(['LAST_ADMIN', SERVER, { code: 'LAST_ADMIN', message: SERVER }, '這是最後一位管理員，要先設另一位才能這麼做。'])
    const broken = await failed('/b')
    expect([broken.code, broken.message, errorText(broken)]).toEqual(['HTTP_500', '', '伺服器暫時無法處理，請稍後再試一次。'])
    const offline = await failed('/offline')
    expect([offline.code, offline.message, errorText(offline)]).toEqual(['NETWORK', '', '連不上伺服器，請檢查網路後再試一次。'])
  })
})

describe('a failure a store keeps', () => {
  it('is said again in the new language when the language changes', async () => {
    setActivePinia(createPinia())
    fakeFetch({
      'GET /chats': () => new Reply(503, { error: { code: 'UNAVAILABLE', message: SERVER, retry_after: 10 } }),
      'GET /groups/g-1': () => new Reply(404, { error: { code: 'GROUP_NOT_FOUND', message: SERVER } }),
    })
    const [chats, directory] = [useChats(), useDirectory()]
    await chats.load().catch(() => {})
    await directory.loadGroup('g-1').catch(() => {})
    expect([chats.error, directory.failures.get('g:g-1')]).toEqual(['服務暫時無法使用，請稍後再試。', '找不到這個群組。可能已經刪除，或你不在群組裡。'])
    await setLocale('en')
    expect([chats.error, directory.failures.get('g:g-1')]).toEqual(['The service is temporarily unavailable. Try again later.', 'This group cannot be found. It may have been deleted, or you are not in it.'])
    // Nothing comes back with a language once it is gone.
    chats.reset()
    directory.reset()
    await setLocale('zh-TW')
    expect([chats.error, directory.failures.size]).toEqual(['', 0])
  })

  it('of a conversation or of a list read page by page follows the language too', async () => {
    setActivePinia(createPinia())
    fakeFetch({
      'GET /groups/g-1/messages': () => new Reply(404, { error: { code: 'GROUP_NOT_FOUND', message: SERVER } }),
      'GET /ops': () => new Reply(403, { error: { code: 'FORBIDDEN', message: SERVER } }),
    })
    const threads = useThreads()
    await threads.refresh('g:g-1').catch(() => {})
    const list = usePaged(() => http.get<{ items: never[]; next: null }>('/ops'))
    await list.reload()
    expect([threads.thread('g:g-1').error, list.error.value]).toEqual(['找不到這個群組。可能已經刪除，或你不在群組裡。', '你沒有權限這麼做。'])
    await setLocale('en')
    expect([threads.thread('g:g-1').error, list.error.value]).toEqual(['This group cannot be found. It may have been deleted, or you are not in it.', 'You are not allowed to do this.'])
  })
})
