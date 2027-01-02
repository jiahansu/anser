import { describe, expect, it } from 'vitest'
import type { MessageOut } from '../../src/api/types.ts'
import * as f from '../../src/lib/format.ts'
import announcements from './announcement_samples.json'
import { agent, file, formQuestion, group, join, message, own, person, question, sender, todo, user } from './samples.ts'

const now = new Date('2026-03-18T14:30:00+08:00')

describe('times', () => {
  it.each([
    ['2026-03-18T09:05:00+08:00', '09:05'],
    ['2026-03-17T23:59:00+08:00', '昨天'],
    ['2026-03-16T10:00:00+08:00', '週一'],
    ['2026-03-12T10:00:00+08:00', '週四'],
    ['2026-03-11T10:00:00+08:00', '3/11'],
    ['2025-12-03T10:00:00+08:00', '2025/12/3'],
    [null, ''],
  ])('list time of %s is %s', (iso, text) => expect(f.listTime(iso, now)).toBe(text))

  it('names days', () => {
    expect(f.dayLabel('2026-03-18T00:00:00+08:00', now)).toBe('今天')
    expect(f.dayLabel('2026-03-17T00:00:00+08:00', now)).toBe('昨天')
    expect(f.dayLabel('2026-03-02T10:00:00+08:00', now)).toBe('3 月 2 日 週一')
    expect(f.dayLabel('2025-03-02T10:00:00+08:00', now)).toBe('2025 年 3 月 2 日 週日')
  })

  it('says who wrote an announcement, and when', () => {
    const at = { created_at: '2026-03-17T09:05:00+08:00' }
    expect(f.announcedBy(message({ ...at, sender: user('u-2', '陳'), mine: false }), 'u-1', now)).toBe('陳，昨天')
    expect(f.announcedBy(message({ ...at, sender: user('u-1', '林'), mine: true }), 'u-1', now)).toBe('你，昨天')
    expect(f.announcedBy(message({ ...at, sender: sender({ name: 'claude', owner: person('u-2', '陳') }) }), 'u-1', now)).toBe('claude（陳 的 agent），昨天')
  })

  it('leaves out of an announcement what nobody sees, as the server does', () => {
    for (const [typed, said] of announcements.said) {
      expect([typed, f.announcementText(typed!)]).toEqual([typed, said])
      expect(f.announcementText(said!)).toBe(said)
    }
    expect(announcements.said.length).toBeGreaterThan(20)
  })

  it('rounds durations down', () => {
    expect([0, 59_999, 60_000, 3_599_000, 7_500_000, 26 * 3_600_000].map(f.duration)).toEqual(['不到 1 分鐘', '不到 1 分鐘', '1 分鐘', '59 分鐘', '2 小時', '1 天'])
  })
})

describe('presence', () => {
  it('has three states, and only the silent one counts the time', () => {
    const seen = '2026-03-18T14:26:00+08:00'
    expect(f.presence({ presence: 'listening', last_seen_at: seen }, now)).toBe('待命中')
    // Busy for four minutes without a call: neither waiting nor gone.
    expect(f.presence({ presence: 'idle', last_seen_at: seen }, now)).toBe('沒在等訊息')
    expect(f.presence({ presence: 'offline', last_seen_at: '2026-03-15T14:30:00+08:00' }, now)).toBe('離線 3 天')
    expect(f.presence({ presence: 'offline', last_seen_at: null }, now)).toBe('離線')
  })

  const [lin, chen, admin] = [{ id: 'u-1', is_admin: false }, { id: 'u-2', is_admin: false }, { id: 'u-9', is_admin: true }]
  const open = group('g-1', { public: true, owner: person('u-1', 'lin') })

  it('in a public group lets others kick only what is offline, and the own user or an admin at any time', () => {
    const online = agent('a-1', { presence: 'idle', owner: person('u-2', 'chen') })
    expect([lin, chen, admin, null].map((who) => f.canKick(online, open, who))).toEqual([false, true, true, false])
    expect(f.canKick({ ...online, presence: 'offline' }, open, lin)).toBe(true)
    expect([f.canRemove(online, lin), f.canRemove(online, chen), f.canRemove(online, admin)]).toEqual([false, true, true])
    // A public one is taken out by anybody where somebody else brought it in; where its own user let it in, it is kicked.
    const shared = agent('a-2', { public: true, owner: person('u-2', 'chen') })
    const [brought, joined] = [{ ...shared, brought_in: true }, { ...shared, brought_in: false }]
    expect([f.canTakeOut(brought, open, lin), f.canTakeOut(joined, open, lin), f.canTakeOut(joined, open, chen), f.canKick(joined, open, lin), f.canKick(joined, open, chen)]).toEqual([true, false, false, false, true])
    expect([f.canRemove(shared, lin), f.canRemove(shared, chen)]).toEqual([false, true])
    // One without a session is never kicked and never removed: an admin disables it. Not public, its user takes it out.
    const helper = { ...agent('a-3', { kind: 'standing', owner: person('u-2', 'chen') }), brought_in: false }
    expect([f.canKick(helper, open, admin), f.canRemove(helper, chen), f.canTakeOut(helper, open, chen), f.canTakeOut(helper, open, lin)]).toEqual([false, false, true, false])
    expect([f.canTakeOut({ ...helper, public: true }, open, lin), f.canTakeOut({ ...helper, presence: 'offline' }, open, lin)]).toEqual([true, true])
    expect([f.canBringIn(helper, open, 'u-2'), f.canBringIn(helper, open, 'u-1'), f.canBringIn(shared, open, 'u-1'), f.canBringIn(online, open, 'u-2'), f.canBringIn(online, open, 'u-1')]).toEqual([true, false, true, true, false])
    // Its key is dead.
    expect(f.canBringIn({ ...online, removed: true }, open, 'u-2')).toBe(false)
  })

  it('leaves a private group to its owner, and to everybody else their own agents', () => {
    const closed = { ...open, public: false }
    const nobodys = { ...closed, owner: null }
    expect([lin, chen, admin, undefined].map((who) => [f.isOwner(closed, who?.id), f.mayChange(closed, who?.id), f.mayChange(open, who?.id)])).toEqual([
      [true, true, true],
      [false, false, true],
      [false, false, true],
      [false, false, true],
    ])
    expect([f.isOwner(nobodys, 'u-1'), f.isOwner(nobodys, undefined)]).toEqual([false, false])
    // Whether it is online makes no difference there, and an admin is a user like any other.
    const hsus = person('u-3', 'hsu')
    for (const presence of ['listening', 'offline'] as const) {
      const theirs = agent('a-1', { presence, owner: hsus })
      const brought = { ...theirs, public: true, brought_in: true }
      const helper = { ...theirs, kind: 'standing' as const, brought_in: false }
      const everybody = [lin, chen, admin, { id: 'u-3', is_admin: false }]
      expect(everybody.map((who) => f.canKick(theirs, closed, who))).toEqual([true, false, false, true])
      expect(everybody.map((who) => f.canTakeOut(brought, closed, who))).toEqual([true, false, false, true])
      expect(everybody.map((who) => f.canTakeOut(helper, closed, who))).toEqual([true, false, false, true])
      expect(everybody.map((who) => f.canBringIn({ ...theirs, public: true }, closed, who.id))).toEqual([true, false, false, true])
      for (const own of [helper, theirs]) expect(everybody.map((who) => f.canBringIn(own, closed, who.id))).toEqual([false, false, false, true])
    }
  })

  it('leaves the switch "public" to the own user, and to admins only without a session', () => {
    const chens = { owner: person('u-2', 'chen') }
    expect([lin, chen, admin].map((who) => f.canPublish({ ...chens, kind: 'session' }, who))).toEqual([false, true, false])
    expect([lin, chen, admin].map((who) => f.canPublish({ ...chens, kind: 'standing' }, who))).toEqual([false, true, true])
  })

  it('notes what matters about a choice of agent', () => {
    const own = agent('a-1')
    expect([f.agentNote(own), f.agentNote({ ...own, presence: 'idle' }), f.agentNote({ ...own, presence: 'offline' }, true), f.agentNote({ public: true, presence: 'offline' })]).toEqual([
      '',
      '（沒在等訊息）',
      '（群主，離線）',
      '（公用，離線）',
    ])
  })
})

describe('messages', () => {
  it('can be answered but for what the hub says, an announcement, and a question that waits in its card', () => {
    const kinds: MessageOut['kind'][] = ['message', 'progress', 'answer', 'file', 'question', 'system', 'announcement']
    expect(kinds.filter((kind) => f.answerable(message({ kind })))).toEqual(['message', 'progress', 'answer', 'file', 'question'])
    const asked = (status: 'open' | 'answered' | 'withdrawn') => f.answerable(message({ kind: 'question', question: question({ status }) }))
    expect([asked('open'), asked('answered'), asked('withdrawn')]).toEqual([false, true, true])
    // The answer itself carries its question, too.
    expect(f.answerable(message({ kind: 'answer', question: question({ status: 'answered' }) }))).toBe(true)
  })
  const receipt = (audience: MessageOut['audience'], acked: number, offered: number, pending: number, unconfirmed = 0) =>
    f.receiptText({ audience, receipt: { acked, offered, unconfirmed, pending } })
  it('counts receipts of a broadcast and names the state of a message to one agent', () => {
    expect(receipt('group', 3, 0, 1)).toBe('3 個已讀，1 個等待中')
    expect(receipt('group', 0, 2, 0)).toBe('2 個已送達')
    expect(receipt('group', 0, 0, 0)).toBe('沒有其他 agent')
    expect(receipt('direct', 1, 0, 0)).toBe('已讀')
    expect(receipt('direct', 0, 1, 0)).toBe('已送達')
    expect(receipt('direct', 0, 0, 1)).toBe('等待中')
    expect(f.receiptText({ audience: 'group', receipt: null })).toBe('')
  })
  it('says that an agent without a session looks soon, while it does and the message is new', () => {
    const waits = { audience: 'direct' as const, receipt: { acked: 0, offered: 0, unconfirmed: 0, pending: 1 } }
    expect(f.receiptText(waits, true)).toBe('等待中，大約一分鐘內會看到')
    expect(f.receiptText({ ...waits, receipt: { ...waits.receipt, pending: 0, offered: 1 } }, true)).toBe('已送達')
    expect(f.receiptText({ ...waits, receipt: { ...waits.receipt, pending: 0, acked: 1 } }, true)).toBe('已讀')
    const minutes = (n: number) => ({ created_at: new Date(now.getTime() - n * 60_000).toISOString() })
    const helper = { kind: 'standing', presence: 'listening' } as const
    expect([minutes(0), minutes(4.9), minutes(5)].map((sent) => f.readSoon(sent, helper, now))).toEqual([true, true, false])
    expect([{ ...helper, presence: 'idle' }, { ...helper, presence: 'offline' }, { ...helper, kind: 'session' }, undefined].map((to) => f.readSoon(minutes(0), to as typeof helper, now))).toEqual([false, false, false, false])
  })
  it('copies what was written, of a form every question with its choices, and nothing the hub says', () => {
    const text = '## 結論\n\n1. **先不要**部署\n   - 範例'
    expect(f.copiedText(message({ text }))).toBe(text)
    expect(f.copiedText(message({ kind: 'file', text: '對照表' }))).toBe('對照表')
    expect(f.copiedText(message({ text: '可以\u200b\u{e0041}\u{e0042}合併 👩\u200d💻  好' }))).toBe('可以合併 👩\u200d💻  好')
    expect(['system', 'announcement'].map((kind) => f.copiedText(message({ kind: kind as MessageOut['kind'], text })))).toEqual(['', ''])
    const asked = (over: Parameters<typeof question>[0]) => f.copiedText(message({ kind: 'question', text: 'for other clients', question: question(over) }))
    expect(asked({ text: '要合併嗎？', options: [] })).toBe('要合併嗎？')
    expect(asked({ text: '要合併嗎？', options: ['合併', '再等等'] })).toBe('要合併嗎？\n\n- 合併\n- 再等等')
    const form = [
      { ...formQuestion({ question: '哪一個環境？\n設定相同。', options: ['staging', 'production'] }) },
      formQuestion({ question: '可以嗎？', template: 'yes_no', options: ['yes', 'no'] }),
      formQuestion({ question: '還有嗎？' }),
    ]
    form[0]!.options[0]!.description = '沒有客戶在用。'
    expect(asked({ text: '部署前確認', options: [], form })).toBe('部署前確認\n\n1. 哪一個環境？\n設定相同。\nA) staging：沒有客戶在用。\nB) production\n\n2. 可以嗎？\nA) 是\nB) 否\n\n3. 還有嗎？')
    const answers = [{ picked: ['staging'], own_words: null }, { picked: ['yes'], own_words: null }, { picked: [], own_words: null }]
    expect(f.copiedText(message({ kind: 'answer', text: 'yes', question: question({ form, answers }) }))).toBe('1. 哪一個環境？\nstaging\n2. 可以嗎？\n是')
  })
  it('says when mail was taken twice and never confirmed', () => {
    expect(receipt('direct', 0, 1, 0, 1)).toBe('已送達，未確認')
    expect(receipt('group', 1, 2, 0, 1)).toBe('1 個已讀，2 個已送達（1 個未確認）')
  })

  it('measures the limit in bytes, so Chinese text reaches it three times sooner', () => {
    expect(f.lengthNote('a'.repeat(5999))).toEqual({ over: false, text: '' })
    expect(f.lengthNote('字'.repeat(1999))).toEqual({ over: false, text: '' })
    expect(f.lengthNote('字'.repeat(2400))).toEqual({ over: false, text: '快到長度上限：還可以寫約 100 個中文字（300 位元組）。' })
    expect(f.lengthNote('字'.repeat(2500))).toMatchObject({ over: false })
    // The announcement: shorter, a line break counts as two bytes, blanks around it as none; said in characters like its own.
    expect(f.announcementRoom('')).toEqual({ over: false, text: '' })
    expect(f.announcementRoom('字'.repeat(399))).toEqual({ over: false, text: '' })
    expect(f.announcementRoom('字'.repeat(400))).toEqual({ over: false, text: '還可以寫約 100 個字。' })
    expect(f.announcementRoom(f.announcementText(` ${'字'.repeat(498)}\nab\n`))).toEqual({ over: false, text: '還可以寫約 0 個字。' })
    expect(f.announcementRoom('字'.repeat(501))).toEqual({ over: true, text: '太長了，要再刪約 1 個字。' })
    expect(f.announcementRoom('a'.repeat(1300))).toEqual({ over: false, text: '還可以寫約 200 個字。' })
    // 2,501 characters pass a limit of 8,000 characters and are 7,503 bytes.
    expect(f.lengthNote('字'.repeat(2501))).toEqual({ over: true, text: '太長了：超過約 1 個中文字（3 位元組）。請分成幾則傳送。' })
    expect(f.lengthNote('a'.repeat(7501)).over).toBe(true)
    expect(f.lengthNote(`  ${'a'.repeat(7500)}\n`).over).toBe(false)
  })

  it.each([
    ['API v2 遷移', 'API'],
    ['前端改版', '前端'],
    ['label-batch', 'LAB'],
    ['  ', '?'],
    ['每週發版', '每週'],
    ['\u{1f469}\u200d\u{1f4bb} web', '\u{1f469}\u200d\u{1f4bb}'],
    ['\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f} team', '\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}'],
    ['\u{1f680}\u{1f319}', '\u{1f680}'],
  ])('shortens %s to %s', (name, short) => expect(f.shortName(name)).toBe(short))

  it('previews on one line, with the sender unless it is obvious', () => {
    expect(f.preview(message({ text: 'a\n b' }))).toBe('claude-one：a b')
    expect(f.preview(message({ text: 'a' }), true)).toBe('a')
    expect(f.preview(message({ text: 'a', mine: true }), true)).toBe('你：a')
    expect(f.preview(message({ text: 'paused', kind: 'system' }))).toBe('paused')
  })

  it('previews a file by its name, then the note of its sender', () => {
    expect(f.preview(message({ kind: 'file', text: '', file: file() }))).toBe('claude-one：檔案 report.pdf')
    expect(f.preview(message({ kind: 'file', text: 'the\n plan', file: file() }), true)).toBe('檔案 report.pdf：the plan')
    expect(f.arrivalText([message({ kind: 'file', text: '', file: file({ name: 'a.zip' }) })])).toBe('claude-one：檔案 a.zip')
  })

  it('speaks new messages, but not my own', () => {
    expect(f.arrivalText([message({ mine: true })])).toBe('')
    expect(f.arrivalText([message({ text: 'one' })])).toBe('claude-one：one')
    expect(f.arrivalText([message({ text: 'one' }), message({ text: 'x'.repeat(300) })])).toMatch(/^2 則新訊息，最後一則是 claude-one：x+…$/)
  })

  it('knows from the message itself who stands behind it', () => {
    const theirs = sender({ owner: person('u-2', 'chen') })
    expect([f.behind(theirs, 'u-1'), f.behind(theirs, 'u-2')]).toEqual(['chen 的 agent', '你的 agent'])
    expect([f.behind(user('u-2', 'chen'), 'u-1'), f.behind(user('u-2', 'chen'), 'u-2')]).toEqual(['chen@example.com', ''])
  })
})

describe('files', () => {
  it.each([
    [0, '0 位元組'],
    [1023, '1023 位元組'],
    [1024, '1 KB'],
    [1536, '1.5 KB'],
    [10_188, '9.9 KB'],
    [10_200, '10 KB'],
    [1_048_063, '1023 KB'],
    // Never 1024 of a unit: the next one takes over.
    [1_048_300, '1 MB'],
    [50 * 1024 * 1024, '50 MB'],
    [5 * 1024 ** 3, '5 GB'],
  ])('%i bytes are %s', (bytes, text) => expect(f.fileSize(bytes)).toBe(text))

  it('says how long a file can still be had', () => {
    expect(f.fileNote(file({ expires_at: '2026-03-19T14:29:00+08:00' }), now)).toBe('23 小時後清除')
    expect(f.fileNote(file({ expires_at: '2026-03-18T14:30:40+08:00' }), now)).toBe('不到 1 分鐘後清除')
  })

  it('ends a file by the clock, before the server has swept it', () => {
    const due = file({ state: 'ready', expires_at: '2026-03-18T14:30:00+08:00' })
    expect([f.fileState(due, new Date('2026-03-18T14:29:59+08:00')), f.fileState(due, now)]).toEqual(['ready', 'expired'])
    expect(f.fileNote(due, now)).toBe('已過期，檔案已清除')
    expect(f.fileNote(file({ state: 'expired' }), now)).toBe('已過期，檔案已清除')
  })

  it('says who deleted a file, and keeps that when its time is up as well', () => {
    const gone = file({ state: 'deleted', deleted_at: '2026-03-18T10:00:00+08:00', deleted_by: person('u-1', 'lin'), expires_at: '2026-03-18T12:00:00+08:00' })
    expect([f.fileState(gone, now), f.fileNote(gone, now)]).toEqual(['deleted', '已由 lin 刪除'])
    expect(f.fileNote({ ...gone, deleted_by: null }, now)).toBe('已刪除')
  })
})

describe('questions and to-do', () => {
  it('states how a question stands, and whom it waits for', () => {
    expect(f.questionState(question())).toBe('等你回覆')
    expect(f.questionState(question({ can_answer: false }))).toBe('等 lin 回覆')
    expect(f.questionState(question({ status: 'answered', answered_via: 'web' }))).toBe('已在平台回答')
    expect(f.questionState(question({ status: 'answered', answered_via: 'cli' }))).toBe('已在 CLI 回答')
    expect(f.questionState(question({ status: 'withdrawn' }))).toBe('已撤回')
    expect(f.questionState(question({ status: 'closed' }))).toBe('已結束，不需要回答了')
    expect(f.questionState(question({ status: 'expired' }))).toBe('已逾期，沒有人回答')
  })

  it('opens a private chat to the own user, to everybody for a public agent, and to a group’s owner for its lead', () => {
    const own = { public: false, owner: person('u-1', 'lin') }
    const shared = { ...own, public: true }
    expect([f.canChat(own, 'u-1'), f.canChat(own, 'u-2'), f.canChat(own, undefined), f.canChat(shared, 'u-2')]).toEqual([true, false, false, true])
    expect([true, false].map((leads_for_you) => f.canChat({ ...own, leads_for_you }, 'u-2'))).toEqual([true, false])
    expect([f.whose(own.owner, 'u-1'), f.whose(own.owner, 'u-2')]).toEqual(['你的 agent', 'lin 的 agent'])
  })

  it('says why a group is paused from the group itself', () => {
    expect(f.pauseReason(group('g', { paused: true, pause_reason: 'user', paused_by: person('u-1', 'lin') }))).toBe('群組已暫停：lin 按了暫停。')
    expect(f.pauseReason(group('g', { paused: true, pause_reason: 'limit' }))).toBe('群組已自動暫停：agent 一小時內互傳的訊息達到上限。')
    expect(f.pauseReason(group('g', { paused: true, pause_reason: 'user' }))).toBe('群組已暫停。')
  })

  it('words the three kinds of request', () => {
    expect(f.joinTarget(join())).toBe('想加入「Group」')
    expect(f.joinTarget(join({ kind: 'create', group: null, new_group_name: 'New' }))).toBe('想建立並加入「New」')
    expect(f.joinTarget(join({ kind: 'recognise', group: null }))).toBe('想重新確認身分')
  })

  it('tells admins what is wrong and until when', () => {
    expect(f.warningText({ kind: 'backup_old', at: '2026-03-17T03:30:00+08:00' }, now)).toBe('資料庫備份已經 1 天沒有成功，上次是 2026/3/17 03:30。請到「備份」頁面看原因。')
    expect(f.warningText({ kind: 'backup_old', at: null }, now)).toContain('還沒有成功備份過')
    const at = '2026-03-17T03:30:00+08:00'
    expect(f.warningText({ kind: 'backup_off', at }, now)).toBe('定期備份在 2026/3/17 03:30 被關閉了，資料庫不會自動備份。')
    expect(f.warningText({ kind: 'backup_untested', at }, now)).toBe('2026/3/17 03:30 的還原測試沒有成功。成功之前，舊的備份都不會刪。請到「備份」頁面看原因。')
    expect(f.warningText({ kind: 'backup_same_disk', at }, now)).toBe('備份從 2026/3/17 03:30 起放在和資料庫同一個磁碟上，磁碟壞了會一起不見，而另外有別的目的地可以用。請到「備份」頁面改回來。')
    expect(f.warningText({ kind: 'backup_gone', at: null }, now)).toBe('目的地有備份不見了，不是系統刪的。請到「備份」頁面看看。')
    expect(f.warningText({ kind: 'signin_secret', at: '2026-04-01T00:00:00+08:00' }, now)).toContain('再 13 天到期（2026/4/1 00:00）')
    expect(f.warningText({ kind: 'signin_secret', at: '2026-03-01T00:00:00+08:00' }, now)).toContain('已在 2026/3/1 00:00 到期')
  })

  it('counts what is listed, not other people\'s offline agents', () => {
    const night = group('Night', { paused: true, paused_at: '2026-03-18T10:00:00+08:00', pause_reason: 'limit' })
    const list = todo({ others_offline_count: 5 })
    expect([f.todoCount(list), f.todoPreview(list)]).toEqual([0, '沒有待辦事項'])
    list.offline_agents = [own('a-1', { presence: 'offline' })]
    expect([f.todoCount(list), f.todoPreview(list)]).toEqual([1, '你有 1 個 agent 離線'])
    list.lead_offline_groups = [night]
    expect(f.todoPreview(list)).toBe('Night 的群主離線了')
    const there = { folder: null, folder_id: null, waits_for: null, run: null, since: null, barred: null, back: false }
    list.cut_off = [{ launcher: { id: 'l-1', name: 'MacBook' }, since: night.paused_at!, closed: [], agents: [{ ...there, agent: own('a-2'), state: 'cut' }, { ...there, agent: own('a-3', { presence: 'listening' }), state: 'open', back: true }] }]
    expect([f.todoCount({ ...list, lead_offline_groups: [], offline_agents: [] }), f.todoPreview(list)]).toEqual([1, 'MacBook：1 個 agent 沒有回來'])
    list.launchers = [{ id: 'l-2', computer: 'Studio', system: { os: 'macos', version: null }, codes: [], requested_at: '', expires_at: '', same_network: null, source: null }]
    expect(f.todoPreview(list)).toBe('Studio 想連上雁書')
    Object.assign(list, { launchers: [], cut_off: [] })
    list.paused_groups = [night]
    expect(f.todoPreview(list)).toBe('Night 已暫停，等你確認')
    for (const [kind, said] of [['backup_old', '備份太久沒有成功'], ['backup_off', '定期備份已關閉'], ['backup_untested', '備份的還原測試沒有成功'], ['backup_same_disk', '備份和資料庫在同一個磁碟上'], ['backup_gone', '有備份不見了'], ['signin_secret', 'Microsoft 登入的密碼快到期']] as const) {
      list.warnings = [{ kind, at: null }]
      expect(f.todoPreview(list)).toBe(said)
    }
    list.users = []
    list.questions = [question({ text: 'Go?' })]
    expect([f.todoCount(list), f.todoPreview(list)]).toEqual([5, 'claude-one 問：Go?'])
    list.joins = [join({ kind: 'recognise', group: null })]
    expect(f.todoPreview(list)).toBe('claude-one 想重新確認身分')
  })

  it('picks for a notice only what waits for this user', () => {
    const night = group('g-9', { name: 'Night', paused: true, paused_at: '2026-03-18T10:00:00+08:00', pause_reason: 'limit' })
    const items = f.noticeItems(todo({ joins: [join()], questions: [question({ text: 'Go\nnow?' })], paused_groups: [night], offline_agents: [own('a-1')], leaderless_groups: [night], users: [] }))
    expect([...items.keys()]).toEqual(['join:j-1', 'question:q-1', 'paused:g-9:2026-03-18T10:00:00+08:00'])
    // No code leaves the page: none of the three is marked as the agent's, and a notice must not pick one.
    expect(items.get('join:j-1')).toEqual({ title: '有 agent 等你核准', body: 'claude-one 想加入「Group」', group: 'g-1' })
    expect(JSON.stringify([...items.values()])).not.toMatch(/[A-Z0-9]{3}-[A-Z0-9]{3}/)
    expect(items.get('question:q-1')).toEqual({ title: 'claude-one 問你', body: 'Go now?' })
    expect(items.get('paused:g-9:2026-03-18T10:00:00+08:00')!.title).toBe('「Night」已暫停')
  })

  it('makes a notice of what an agent wrote in private, not of its question nor of what the user wrote', () => {
    const chat = (id: string, last: Parameters<typeof message>[0]) => ({ agent: agent(id), last_message: message({ id: `m-${id}`, group: null, audience: 'direct', ...last }), unread: 0, hidden: false })
    const items = f.directNotices([
      chat('a-1', { text: '進度：\n做完了' }),
      chat('a-2', { kind: 'question', question: question({ text: 'Go?' }) }),
      chat('a-3', { kind: 'answer', mine: true, sender: user('u-1', 'lin') }),
      chat('a-4', { kind: 'progress', text: '長'.repeat(300) }),
    ])
    expect(items).toEqual(
      new Map([
        ['message:m-a-1', { title: `${agent('a-1').name} 私訊你`, body: '進度： 做完了', to: '/a/a-1' }],
        ['message:m-a-4', { title: `${agent('a-4').name} 私訊你`, body: '長'.repeat(200), to: '/a/a-4' }],
      ]),
    )
  })
})

describe('a form of questions', () => {
  const form = [formQuestion({ question: '先部署到哪裡？\n兩邊都可以。', options: ['staging', 'production'] }), formQuestion({ question: '通知誰？', template: 'pick_several', options: ['QA', '客服', '主管'] }), formQuestion({ question: '可以刪嗎？', template: 'agree_disagree', options: ['agree', 'disagree'] }), formQuestion({ question: '時段？', optional: true })]
  const answers = [
    { picked: ['staging'], own_words: null },
    { picked: ['QA', '主管'], own_words: '下班前' },
    { picked: ['disagree'], own_words: '先留著' },
    { picked: [], own_words: null },
  ]

  it("words the hub's own choices, and leaves an agent's as they are", () => {
    expect(['agree', 'disagree'].map((code) => f.choiceLabel(form[2]!, code))).toEqual(['同意', '不同意'])
    expect(['yes', 'no'].map((code) => f.choiceLabel(formQuestion({ template: 'yes_no', options: ['yes', 'no'] }), code))).toEqual(['是', '否'])
    // The same letters written by an agent, and a code of a newer server.
    expect([f.choiceLabel(formQuestion({ options: ['yes', 'no'] }), 'yes'), f.choiceLabel(form[2]!, 'later')]).toEqual(['yes', 'later'])
  })

  it('lists the choices with the letters of the terminal, or without them where a label is a letter', () => {
    expect(form.map(f.choicesOf)).toEqual(['A) staging、B) production', 'A) QA、B) 客服、C) 主管', 'A) 同意、B) 不同意', ''])
    expect(f.choicesOf(formQuestion({ options: ['B', '別的'] }))).toBe('B、別的')
  })

  it('writes the answers as text: what was picked, then the own words, and nothing that was left out', () => {
    expect(form.map((item, n) => f.answerOf(item, answers[n]!))).toEqual(['staging', 'QA、主管\n下班前', '不同意\n先留著', ''])
    expect(f.formText({ form }, answers)).toBe('1. 先部署到哪裡？\nstaging\n2. 通知誰？\nQA、主管\n下班前\n3. 可以刪嗎？\n不同意\n先留著')
    expect(f.formText({ form: form.slice(2, 3) }, answers.slice(2, 3))).toBe('不同意\n先留著')
  })

  it('is one line in the list, the to-do and a notice: its heading, and how many when there are several', () => {
    const several = question({ text: '部署前\n確認', form })
    const one = question({ text: '可以刪嗎？', form: [formQuestion({ question: null, template: 'yes_no', options: ['yes', 'no'] })] })
    expect([several, one, question({ text: 'Go\nnow?' })].map(f.questionLine)).toEqual(['部署前 確認（4 題）', '可以刪嗎？', 'Go now?'])
    const asked = { kind: 'question' as const, text: 'the whole form as text' }
    expect(f.preview(message({ ...asked, question: several }))).toBe('claude-one：部署前 確認（4 題）')
    expect(f.todoPreview(todo({ questions: [several] }))).toBe('claude-one 問：部署前 確認（4 題）')
    const long = question({ text: '長'.repeat(300), form })
    expect(f.noticeItems(todo({ questions: [long] })).get('question:q-1')!.body).toBe(`${'長'.repeat(200)}（4 題）`)
    const answered = { kind: 'answer' as const, mine: true, text: 'disagree' }
    expect(f.preview(message({ ...answered, question: { ...several, answers } }))).toBe('你：回答了「部署前 確認」')
    expect(f.preview(message({ ...answered, question: { ...one, answers: [{ picked: ['no'], own_words: '先\n等等' }] } }))).toBe('你：否 先 等等')
    // A plain question's answer is its text.
    expect(f.preview(message({ ...answered, question: question({ answer: 'disagree' }) }))).toBe('你：disagree')
  })
})

describe('approved domain as typed', () => {
  it.each([
    ['example.com', 'example.com'],
    ['  @Example.COM\n', 'Example.COM'],
    // One `@` in front and no more.
    ['@@example.com', '@example.com'],
    // Nothing inside is touched: two names stay two names, for the API to refuse.
    ['example.net tw.example.net', 'example.net tw.example.net'],
    ['example.net\ttw.example.net', 'example.net\ttw.example.net'],
    ['exam ple.com', 'exam ple.com'],
    ['TW. example .com', 'TW. example .com'],
    ['lin@example.com', 'lin@example.com'],
    ['*.example.com', '*.example.com'],
    ['https://Example.com/', 'https://Example.com/'],
    ['   ', ''],
  ])('%j is sent as %j', (typed, sent) => expect(f.domainInput(typed)).toBe(sent))

  it('counts the waiting accounts a domain would let in: the whole domain, any case, no guest names', () => {
    const waiting = ['wang@example.com', 'Lee@Example.COM', 'sub@tw.example.com', 'near@ample.com', 'far@notexample.com', 'example.com@example.net', 'guest_example.net#EXT#@example.com', 'guest_example.net_ext_@example.com'].map((email) => ({ email }))
    expect(['example.com', ' Example.COM ', 'tw.example.com', 'ample.com', 'example.net', 'example.org', ''].map((domain) => f.waitingAt(domain, waiting))).toEqual([2, 2, 1, 1, 1, 0, 0])
    expect(f.waitingAt('example.com', [])).toBe(0)
  })
})
