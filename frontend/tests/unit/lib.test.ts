import { describe, expect, it, vi } from 'vitest'
import type { List } from '../../src/api/types.ts'
import { coalesce } from '../../src/lib/coalesce.ts'
import { isMeant } from '../../src/lib/format.ts'
import { fresh } from '../../src/lib/notify.ts'
import { ACTION_GROUPS, describeOp } from '../../src/lib/ops.ts'
import { usePaged } from '../../src/lib/paged.ts'
import { dayRange, excerpt } from '../../src/lib/search.ts'
import { safeNext } from '../../src/stores/session.ts'
import { agent, op, person, sender, SYSTEM } from './samples.ts'

const one = { id: 'a', name: 'one', brand: 'codex' as const, look: null }

describe('an agent that is looked for', () => {
  it('is found by the alias, by what it calls itself and by what it is for', () => {
    const named = { ...agent('後端'), own_name: 'API-Dev' }
    expect(['後', 'api-d', 'web'].map((needle) => isMeant(named, needle))).toEqual([true, true, false])
    expect(isMeant(agent('web'), 'api')).toBe(false)
    // And by what one group calls it.
    expect(isMeant(agent('web', { groups: [{ id: 'g-1', name: 'Group', called: 'Web-2' }] }), 'web-2')).toBe(true)
    expect(isMeant(agent('web', { purpose: 'The API and its docs' }), 'api')).toBe(true)
  })
})

describe('coalesce', () => {
  it('runs once more after calls that came during a run, not once per call', async () => {
    let runs = 0
    let finish = () => {}
    const load = coalesce(() => {
      runs++
      return new Promise((resolve) => (finish = resolve))
    })
    const first = load()
    const second = load()
    const third = load()
    expect([runs, second === third]).toEqual([1, true])
    finish()
    await first
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve))
    expect(runs).toBe(2)
    finish()
    await second
    expect(runs).toBe(2)
  })
})

describe('search helpers', () => {
  it('cuts around the first hit and keeps its spelling', () => {
    expect(excerpt('Say Hello  there', 'hello')).toEqual({ before: 'Say ', hit: 'Hello', after: ' there', cut: false })
    expect(excerpt(`${'a'.repeat(200)}X${'b'.repeat(200)}`, 'x', 5)).toEqual({ before: '…aaaaa', hit: 'X', after: 'bbbbb…', cut: true })
    expect(excerpt('no such word', 'zz')).toEqual({ before: 'no such word', hit: '', after: '', cut: false })
    expect(excerpt('anything', '')).toEqual({ before: 'anything', hit: '', after: '', cut: false })
    expect(excerpt('a'.repeat(200), '', 5)).toEqual({ before: 'aaaaaaaaaa…', hit: '', after: '', cut: true })
  })
  it('turns local days into a half-open range', () => {
    expect(dayRange('2026-03-01', '2026-03-31')).toEqual({ from: '2026-02-28T16:00:00.000Z', to: '2026-03-31T16:00:00.000Z' })
    expect(dayRange('', '')).toEqual({})
    expect(dayRange('garbage', '2026-03-31')).toEqual({ to: '2026-03-31T16:00:00.000Z' })
  })
})

describe('paged lists', () => {
  it('appends pages and drops an answer that a newer request overtook', async () => {
    const waiting: ((page: List<number>) => void)[] = []
    const asked: (string | null)[] = []
    const list = usePaged<number>((before) => {
      asked.push(before)
      return new Promise((resolve) => waiting.push(resolve))
    })
    const slow = list.reload()
    const fast = list.reload()
    waiting[1]!({ items: [3, 2], next: 'c' })
    await fast
    waiting[0]!({ items: [9], next: null })
    await slow
    expect(list.items.value).toEqual([3, 2])
    const more = list.more()
    waiting[2]!({ items: [1], next: null })
    await more
    expect([list.items.value, list.next.value, asked]).toEqual([[3, 2, 1], null, [null, null, 'c']])
    await list.more()
    expect(asked).toHaveLength(3)
  })
  it('keeps what it has when a page fails', async () => {
    let fail = false
    const list = usePaged<number>(async () => {
      if (fail) throw new Error('x')
      return { items: [1], next: 'n' }
    })
    await list.reload()
    fail = true
    await list.more()
    expect([list.items.value, list.loading.value, list.error.value !== '']).toEqual([[1], false, true])
  })
})

describe('operation log', () => {
  it('words the actions the contract cares about', () => {
    expect(describeOp(op({ action: 'group_paused', actor: SYSTEM, detail: { reason: 'limit' } }))).toBe('「Group」一小時內 agent 互傳的訊息達到上限，自動暫停')
    expect(describeOp(op({ action: 'group_paused' }))).toBe('lin 暫停「Group」')
    // Of an earlier version: not written any more, still read.
    expect(describeOp(op({ action: 'warning_dismissed' }))).toBe('lin 略過「Group」很久沒有人發言的提醒')
    expect(describeOp(op({ action: 'group_renamed', detail: { old_name: 'A', name: 'B' } }))).toBe('lin 把「A」改名為「B」')
    // Closed ones that are not in the group are not named there.
    expect(describeOp(op({ action: 'invites_requested', agent: one, detail: { names: '' } }))).toBe('one 想帶 agent 進「Group」')
    expect(describeOp(op({ action: 'lead_lost', agent: one, detail: { reason: 'offline' } }))).toBe('「Group」沒有群主了：one 離線太久')
    expect(describeOp(op({ action: 'lead_lost', agent: one, detail: { reason: 'kicked' } }))).toBe('「Group」沒有群主了：one 被移出群組')
    expect(describeOp(op({ action: 'alias_set', group: null, agent: one, detail: { old_name: 'codex-1', name: 'one' } }))).toBe('lin 為 codex-1 取了別名「one」')
    expect(describeOp(op({ action: 'alias_removed', group: null, agent: one, detail: { old_name: '後端', name: 'one' } }))).toBe('lin 移除了別名「後端」，agent 恢復原名 one')
    expect(describeOp(op({ action: 'key_rotated', agent: one }))).toBe('lin 更換 one 的金鑰')
    expect(describeOp(op({ action: 'key_rotated', actor: sender({ name: 'one' }), agent: one }))).toBe('one 換了新的金鑰')
    expect(describeOp(op({ action: 'question_answered', agent: one, detail: { via: 'cli' } }))).toBe('one 的提問已在 CLI 回答')
    expect(describeOp(op({ action: 'connect_code_replaced', group: null, user: person('u-1', 'lin') }))).toBe('lin 更換了自己的連接碼')
    expect(describeOp(op({ action: 'backup_on', group: null, detail: {} }))).toBe('lin 開啟定期備份')
    expect(describeOp(op({ action: 'backup_off', group: null, detail: {} }))).toBe('lin 關閉定期備份')
    expect(describeOp(op({ action: 'backup_asked', group: null, detail: {} }))).toBe('lin 要求立即備份')
    expect(describeOp(op({ action: 'backup_changed', group: null, detail: { change: 'when', from: 'day 0 03:30', to: 'month 15 04:00' } }))).toBe('lin 把備份時間改為每月 15 日 04:00')
    expect(describeOp(op({ action: 'backup_changed', group: null, detail: { change: 'keep', from: '14', to: '5' } }))).toBe('lin 把備份保留的代數從 14 改為 5')
    expect(describeOp(op({ action: 'backup_changed', group: null, detail: { change: 'target', from: 'here', to: 'nas' } }))).toBe('lin 把備份目的地從「這台主機」改為「nas」')
    expect(describeOp(op({ action: 'backup_changed', group: null, detail: { change: 'when', from: 'day 0 03:30', to: 'year 1 03:30' } }))).toBe('lin 改了備份設定')
    expect(describeOp(op({ action: 'agent_removed', group: null, agent: one }))).toBe('lin 移除 one：離開所有群組，金鑰失效')
    expect(describeOp(op({ action: 'agent_returned', group: null, agent: one }))).toBe('lin 重新核准之前移除的 one：回到原來的私訊，換新的金鑰')
    expect(describeOp(op({ action: 'recognised', group: null, agent: one }))).toBe('lin 核准 one 重新確認身分，舊的金鑰失效')
    // One action for the three kinds of request: `detail.kind` says which.
    expect(describeOp(op({ action: 'join_requested', actor: sender({ name: 'one' }), agent: one, detail: { kind: 'join' } }))).toBe('one 申請加入「Group」')
    expect(describeOp(op({ action: 'join_requested', group: null, agent: one, detail: { kind: 'create', group_name: 'New' } }))).toBe('one 申請建立並加入「New」')
    expect(describeOp(op({ action: 'join_rejected', group: null, agent: one, detail: { kind: 'recognise' } }))).toBe('lin 拒絕 one 重新確認身分')
    expect(describeOp(op({ action: 'join_approved', agent: one }))).toBe('lin 核准 one 加入「Group」')
  })
  it('says that a wrong code rejected a request, apart from a plain refusal', () => {
    expect(describeOp(op({ action: 'join_rejected', agent: one, detail: { kind: 'join', reason: 'wrong_code' } }))).toBe('lin 按了不是 one 畫面上的確認碼，加入「Group」的申請因此被拒絕')
    expect(describeOp(op({ action: 'join_rejected', group: null, agent: one, detail: { kind: 'recognise', reason: 'wrong_code' } }))).toBe('lin 按了不是 one 畫面上的確認碼，重新確認身分的申請因此被拒絕')
    expect(describeOp(op({ action: 'join_rejected', agent: one, detail: { kind: 'join' } }))).toBe('lin 拒絕 one 加入「Group」')
  })
  it('words what happens to a shared file, with its name in quotes', () => {
    const detail = { file_id: 'f-23456789', file_name: 'report.pdf' }
    const shared = { actor: sender({ name: 'one' }), agent: one, detail }
    expect(describeOp(op({ action: 'file_shared', ...shared }))).toBe('one 分享檔案「report.pdf」到「Group」')
    // In a private chat: to that person.
    expect(describeOp(op({ action: 'file_shared', ...shared, group: null, user: person('u-1', 'lin') }))).toBe('one 分享檔案「report.pdf」給 lin')
    expect(describeOp(op({ action: 'file_downloaded', agent: one, detail }))).toBe('lin 下載了 one 分享的檔案「report.pdf」')
    expect(describeOp(op({ action: 'file_downloaded', actor: sender({ id: 'a-2', name: 'two' }), agent: one, detail }))).toBe('two 下載了 one 分享的檔案「report.pdf」')
    expect(describeOp(op({ action: 'file_expired', actor: SYSTEM, agent: one, detail }))).toBe('one 分享的檔案「report.pdf」過期，已清除')
    // From the web page: the row has the person who sent it and no agent.
    const theirs = { agent: null, user: person('u-1', 'lin') }
    expect(describeOp(op({ action: 'file_shared', ...shared, ...theirs }))).toBe('lin 分享檔案「report.pdf」到「Group」')
    expect(describeOp(op({ action: 'file_downloaded', actor: sender({ id: 'a-2', name: 'two' }), ...theirs, detail }))).toBe('two 下載了 lin 分享的檔案「report.pdf」')
    expect(describeOp(op({ action: 'file_expired', actor: SYSTEM, ...theirs, detail }))).toBe('lin 分享的檔案「report.pdf」過期，已清除')
    expect(describeOp(op({ action: 'file_deleted', agent: one, detail }))).toBe('lin 刪除了 one 分享的檔案「report.pdf」')
    // A row without the name still says which file.
    expect(describeOp(op({ action: 'file_deleted', agent: one, detail: { file_id: 'f-23456789' } }))).toBe('lin 刪除了 one 分享的檔案「f-23456789」')
  })
  it('words the approved domains, and an account that one of them let in apart from an admin\'s approval', () => {
    const wang = person('u-3', 'wang')
    expect(describeOp(op({ action: 'domain_added', group: null, detail: { domain: 'tw.example.org' } }))).toBe('lin 新增免核准的網域 tw.example.org')
    expect(describeOp(op({ action: 'domain_removed', group: null, detail: { domain: 'tw.example.org' } }))).toBe('lin 移除免核准的網域 tw.example.org')
    expect(describeOp(op({ action: 'user_approved', actor: SYSTEM, group: null, user: wang, detail: { domain: 'example.org' } }))).toBe('wang 的帳號自動核准：example.org 是免核准的網域')
    // An admin's click stays what it was, also when a row carries more than it needs.
    expect(describeOp(op({ action: 'user_approved', group: null, user: wang }))).toBe('lin 核准 wang 的帳號')
    expect(describeOp(op({ action: 'user_approved', group: null, user: wang, detail: { domain: 'example.org' } }))).toBe('lin 核准 wang 的帳號')
    expect(describeOp(op({ action: 'user_approved', actor: SYSTEM, group: null, user: wang }))).toBe('系統 核准 wang 的帳號')
    // A row without the domain is still a sentence.
    expect(describeOp(op({ action: 'domain_added', group: null }))).toBe('lin 新增免核准的網域')
    expect(ACTION_GROUPS.find((group) => group.label === '帳號')!.actions).toMatchObject({ domain_added: '新增免核准的網域', domain_removed: '移除免核准的網域' })
  })
  it('has a sentence for every action it offers as a filter, and shows unknown ones by name', () => {
    for (const { actions } of ACTION_GROUPS) for (const action of Object.keys(actions)) expect(describeOp(op({ action }))).not.toContain(action)
    expect(describeOp(op({ action: 'brand_new' }))).toBe('lin：brand_new')
  })
})

describe('address after sign-in', () => {
  it.each([
    ['/g/g-1?m=2', '/g/g-1?m=2'],
    ['//evil.example.com', '/'],
    ['/\\evil.example.com', '/'],
    ['https://evil.example.com', '/'],
    ['/login?next=/x', '/'],
    ['/api/auth/logout', '/'],
    ['/logs', '/logs'],
    [undefined, '/'],
    [['/a'], '/'],
  ])('%j becomes %s', (next, safe) => expect(safeNext(next)).toBe(safe))
})

describe('notices outside the page', () => {
  it('raise only what is new since the last look, and nothing at the first one', () => {
    const now = new Map([
      ['join:1', 'a'],
      ['question:2', 'b'],
    ])
    expect(fresh(null, now)).toEqual([])
    expect(fresh(new Set(['join:1']), now)).toEqual([['question:2', 'b']])
    expect(fresh(new Set(['join:1', 'question:2', 'gone']), now)).toEqual([])
  })

  it('are closed with the group they are about', async () => {
    const shown: { title: string; close: () => void; onclose?: () => void }[] = []
    class Shown {
      static permission = 'granted'
      static requestPermission = async () => 'granted'
      onclose?: () => void
      close = vi.fn(() => this.onclose?.())
      title: string
      constructor(title: string) {
        this.title = title
        shown.push(this)
      }
    }
    vi.stubGlobal('Notification', Shown)
    vi.resetModules()
    const { notify } = await import('../../src/lib/notify.ts')
    await notify.turnOn()
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    for (const gid of ['g-1', 'g-2', undefined]) notify.raise(`k:${gid}`, { title: String(gid), body: '' }, () => {}, gid)
    notify.closeOf('g-1')
    notify.closeOf('g-1')
    expect(shown.map(({ title, close }) => [title, vi.mocked(close).mock.calls.length])).toEqual([['g-1', 1], ['g-2', 0], ['undefined', 0]])
    notify.turnOff()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
})
