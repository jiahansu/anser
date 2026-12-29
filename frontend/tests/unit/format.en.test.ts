/** `src/lib/format.ts` in English: the same data as `format.test.ts`, worded by the English catalogue. Dates and counts
    follow the language; the clock, the units of a size and whatever a person wrote do not. */
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import type { MessageOut } from '../../src/api/types.ts'
import { setLocale } from '../../src/i18n/index.ts'
import { BRANDS, brandLook } from '../../src/lib/brand.ts'
import * as f from '../../src/lib/format.ts'
import { useChats } from '../../src/stores/chats.ts'
import { agent, fakeFetch, file, formQuestion, group, join, message, person, question, sender, todo, user } from './samples.ts'

const now = new Date('2026-03-18T14:30:00+08:00')
beforeEach(() => setLocale('en'))

describe('times in English', () => {
  it.each([
    ['2026-03-18T09:05:00+08:00', '09:05'],
    ['2026-03-18T21:40:00+08:00', '21:40'],
    ['2026-03-17T23:59:00+08:00', 'Yesterday'],
    ['2026-03-16T10:00:00+08:00', 'Mon'],
    ['2026-03-12T10:00:00+08:00', 'Thu'],
    ['2026-03-11T10:00:00+08:00', 'Mar 11'],
    ['2025-12-03T10:00:00+08:00', 'Dec 3, 2025'],
    [null, ''],
  ])('list time of %s is %s', (iso, text) => expect(f.listTime(iso, now)).toBe(text))

  it('names days, with the year once it is another one', () => {
    expect(f.dayLabel('2026-03-18T00:00:00+08:00', now)).toBe('Today')
    expect(f.dayLabel('2026-03-17T00:00:00+08:00', now)).toBe('Yesterday')
    expect(f.dayLabel('2026-03-02T10:00:00+08:00', now)).toBe('Mon, Mar 2')
    expect(f.dayLabel('2025-03-02T10:00:00+08:00', now)).toBe('Sun, Mar 2, 2025')
  })

  it('writes a date with a 24-hour clock', () => {
    expect([f.dateTime('2026-03-17T03:30:00+08:00'), f.dateTime('2026-12-03T14:05:00+08:00'), f.clock('2026-03-17T15:07:00+08:00')]).toEqual(['Mar 17, 2026, 03:30', 'Dec 3, 2026, 14:05', '15:07'])
  })

  it('knows every month and weekday', () => {
    const months = Array.from({ length: 12 }, (_, month) => f.listTime(new Date(2024, month, 15, 12).toISOString(), now).replace(/ .*/, ''))
    expect(months).toEqual(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'])
    // 2026-03-12 is a Thursday: the six days before today, oldest first.
    const days = [6, 5, 4, 3, 2].map((ago) => f.listTime(new Date(2026, 2, 18 - ago, 12).toISOString(), now))
    expect(days).toEqual(['Thu', 'Fri', 'Sat', 'Sun', 'Mon'])
  })

  it('rounds durations down, one or several', () => {
    expect([0, 59_999, 60_000, 120_000, 3_599_000, 3_600_000, 7_500_000, 26 * 3_600_000, 50 * 3_600_000].map(f.duration)).toEqual([
      'less than a minute',
      'less than a minute',
      '1 minute',
      '2 minutes',
      '59 minutes',
      '1 hour',
      '2 hours',
      '1 day',
      '2 days',
    ])
  })
})

describe('presence in English', () => {
  it('has three states, and only the silent one counts the time', () => {
    const seen = '2026-03-18T14:26:00+08:00'
    expect(f.presence({ presence: 'listening', last_seen_at: seen }, now)).toBe('Listening')
    expect(f.presence({ presence: 'idle', last_seen_at: seen }, now)).toBe('Not listening')
    expect(f.presence({ presence: 'offline', last_seen_at: '2026-03-15T14:30:00+08:00' }, now)).toBe('Offline for 3 days')
    expect(f.presence({ presence: 'offline', last_seen_at: '2026-03-18T13:29:00+08:00' }, now)).toBe('Offline for 1 hour')
    expect(f.presence({ presence: 'offline', last_seen_at: null }, now)).toBe('Offline')
    expect([f.PRESENCE.listening, f.PRESENCE.idle, f.PRESENCE.offline]).toEqual(['Listening', 'Not listening', 'Offline'])
  })

  it('follows a change of language where it is read, not where it was imported', async () => {
    const states = f.PRESENCE
    await setLocale('zh-TW')
    expect([states.listening, states.idle, states.offline]).toEqual(['待命中', '沒在等訊息', '離線'])
  })

  it('notes what matters about a choice of agent, after a space of its own', () => {
    const own = agent('a-1')
    expect([f.agentNote(own), f.agentNote({ ...own, presence: 'idle' }), f.agentNote({ ...own, presence: 'offline' }, true), f.agentNote({ public: true, presence: 'offline' })]).toEqual([
      '',
      ' (not listening)',
      ' (lead, offline)',
      ' (public, offline)',
    ])
  })
})

describe('messages in English', () => {
  const receipt = (audience: MessageOut['audience'], acked: number, offered: number, pending: number, unconfirmed = 0) =>
    f.receiptText({ audience, receipt: { acked, offered, unconfirmed, pending } })
  it('counts receipts of a broadcast and names the state of a message to one agent', () => {
    expect(receipt('group', 3, 0, 1)).toBe('3 read, 1 waiting')
    expect(receipt('group', 0, 2, 0)).toBe('2 delivered')
    expect(receipt('group', 0, 0, 0)).toBe('No other agents')
    expect(receipt('direct', 1, 0, 0)).toBe('Read')
    expect(receipt('direct', 0, 1, 0)).toBe('Delivered')
    expect(receipt('direct', 0, 0, 1)).toBe('Waiting')
    // What an agent that is no longer public had not seen yet.
    expect(receipt('direct', 0, 0, 0)).toBe('Not received')
    expect(receipt('direct', 0, 1, 0, 1)).toBe('Delivered, not confirmed')
    expect(receipt('group', 1, 2, 0, 1)).toBe('1 read, 2 delivered (1 not confirmed)')
  })

  it('measures the limit in bytes, each count with its own unit', () => {
    expect(f.lengthNote('a'.repeat(5999))).toEqual({ over: false, text: '' })
    expect(f.announcementRoom('a'.repeat(1499))).toEqual({ over: false, text: 'Room for about 1 more character.' })
    expect(f.announcementRoom('a'.repeat(1520))).toEqual({ over: true, text: 'Too long: take out about 20 characters.' })
    expect(f.lengthNote('字'.repeat(2400))).toEqual({ over: false, text: 'Close to the length limit: 300 bytes left (a letter takes one byte; about 100 Chinese characters).' })
    expect(f.lengthNote('a'.repeat(7499))).toEqual({ over: false, text: 'Close to the length limit: 1 byte left (a letter takes one byte; about 0 Chinese characters).' })
    expect(f.lengthNote('a'.repeat(7497))).toEqual({ over: false, text: 'Close to the length limit: 3 bytes left (a letter takes one byte; about 1 Chinese character).' })
    expect(f.lengthNote('字'.repeat(2501))).toEqual({ over: true, text: 'Too long by 3 bytes (a letter takes one byte; about 1 Chinese character). Split it into several messages.' })
    expect(f.lengthNote('a'.repeat(7501))).toEqual({ over: true, text: 'Too long by 1 byte (a letter takes one byte; about 1 Chinese character). Split it into several messages.' })
  })

  it('previews on one line, with the sender unless it is obvious', () => {
    expect(f.preview(message({ text: 'a\n b' }))).toBe('claude-one: a b')
    expect(f.preview(message({ text: 'a' }), true)).toBe('a')
    expect(f.preview(message({ text: 'a', mine: true }), true)).toBe('You: a')
    expect(f.senderName(message({ mine: true }))).toBe('You')
    expect(f.preview(message({ kind: 'file', text: '', file: file() }))).toBe('claude-one: File report.pdf')
    expect(f.preview(message({ kind: 'file', text: 'the\n plan', file: file() }), true)).toBe('File report.pdf: the plan')
  })

  it('previews a system message in English from its event, and as it came without one', () => {
    const event = { type: 'resumed' as const, group: 'Group', agent: null, old_name: null, lead: null, person: null, by: 'lin', reason: null, limit: null, days: null }
    expect(f.preview(message({ kind: 'system', text: 'stored sentence', event }))).toBe('lin resumed the group. Agents can message each other again.')
    expect(f.preview(message({ kind: 'system', text: 'stored\n sentence' }))).toBe('stored sentence')
  })

  it('speaks new messages, but not my own', () => {
    expect(f.arrivalText([message({ mine: true })])).toBe('')
    expect(f.arrivalText([message({ text: 'one' })])).toBe('claude-one: one')
    expect(f.arrivalText([message({ text: 'one' }), message({ text: 'two' })])).toBe('2 new messages. The last one: claude-one: two')
  })

  it('knows from the message itself who stands behind it', () => {
    const theirs = sender({ owner: person('u-2', 'chen') })
    expect([f.behind(theirs, 'u-1'), f.behind(theirs, 'u-2')]).toEqual(['chen’s agent', 'Your agent'])
    expect([f.behind(user('u-2', 'chen'), 'u-1')]).toEqual(['chen@example.com'])
  })
})

describe('files in English', () => {
  it.each([
    [0, '0 bytes'],
    [1, '1 byte'],
    [1023, '1023 bytes'],
    [1024, '1 KB'],
    [1536, '1.5 KB'],
    [50 * 1024 * 1024, '50 MB'],
  ])('%i bytes are %s', (bytes, text) => expect(f.fileSize(bytes)).toBe(text))

  it('notes after the size how long a file can still be had, or why not any more', () => {
    expect(f.fileNote(file({ expires_at: '2026-03-19T14:29:00+08:00' }), now)).toBe('cleared in 23 hours')
    expect(f.fileNote(file({ expires_at: '2026-03-18T14:30:40+08:00' }), now)).toBe('cleared in less than a minute')
    expect(f.fileNote(file({ state: 'expired' }), now)).toBe('expired, file cleared')
    const gone = file({ state: 'deleted', deleted_at: '2026-03-18T10:00:00+08:00', deleted_by: person('u-1', 'lin') })
    expect([f.fileNote(gone, now), f.fileNote({ ...gone, deleted_by: null }, now)]).toEqual(['deleted by lin', 'deleted'])
  })
})

describe('questions and to-do in English', () => {
  it('states how a question stands, and whom it waits for', () => {
    expect(f.questionState(question())).toBe('Waiting for your answer')
    expect(f.questionState(question({ can_answer: false }))).toBe('Waiting for lin')
    expect(f.questionState(question({ status: 'answered', answered_via: 'web' }))).toBe('Answered on the web')
    expect(f.questionState(question({ status: 'answered', answered_via: 'cli' }))).toBe('Answered in the CLI')
    expect(f.questionState(question({ status: 'withdrawn' }))).toBe('Withdrawn')
    expect(f.questionState(question({ status: 'closed' }))).toBe('Closed, no answer needed')
    expect(f.questionState(question({ status: 'expired' }))).toBe('Expired, nobody answered')
  })

  it('says why a group is paused from the group itself', () => {
    expect(f.pauseReason(group('g', { paused: true, pause_reason: 'user', paused_by: person('u-1', 'lin') }))).toBe('Group paused by lin.')
    expect(f.pauseReason(group('g', { paused: true, pause_reason: 'limit' }))).toBe('Group paused automatically: its agents reached the hourly limit of messages to each other.')
    expect(f.pauseReason(group('g', { paused: true, pause_reason: 'user' }))).toBe('Group paused.')
  })

  it('words the three kinds of request, the name quoted', () => {
    expect(f.joinTarget(join())).toBe('wants to join “Group”')
    expect(f.joinTarget(join({ kind: 'create', group: null, new_group_name: 'New' }))).toBe('wants to create and join “New”')
    expect(f.joinTarget(join({ kind: 'recognise', group: null }))).toBe('wants to be recognized again')
  })

  it('tells admins what is wrong and until when', () => {
    expect(f.warningText({ kind: 'backup_old', at: '2026-03-17T03:30:00+08:00' }, now)).toBe(
      'No database backup has succeeded for 1 day. The last one was on Mar 17, 2026, 03:30. The Backup page shows why.',
    )
    expect(f.warningText({ kind: 'backup_old', at: null }, now)).toBe('The database has never been backed up. The Backup page shows why.')
    const at = '2026-03-17T03:30:00+08:00'
    expect(f.warningText({ kind: 'backup_off', at }, now)).toBe('Scheduled backup was turned off on Mar 17, 2026, 03:30. The database is not backed up automatically.')
    expect(f.warningText({ kind: 'backup_untested', at }, now)).toBe('The restore test did not pass on Mar 17, 2026, 03:30. Until one passes, no old backup is deleted. The Backup page shows why.')
    expect(f.warningText({ kind: 'backup_same_disk', at }, now)).toContain('Since Mar 17, 2026, 03:30 the backups have been on the same disk as the database')
    expect(f.warningText({ kind: 'backup_gone', at: null }, now)).toBe('Backups are missing at the destination. The system did not delete them. See the Backup page.')
    expect(f.warningText({ kind: 'signin_secret', at: '2026-04-01T00:00:00+08:00' }, now)).toContain('expires in 13 days (Apr 1, 2026, 00:00)')
    expect(f.warningText({ kind: 'signin_secret', at: '2026-03-01T00:00:00+08:00' }, now)).toContain('expired on Mar 1, 2026, 00:00')
    expect(f.warningText({ kind: 'signin_secret', at: null }, now)).toContain('expires soon')
  })

  it('previews the to-do by what is most urgent, one or several', () => {
    const night = group('Night', { paused: true, paused_at: '2026-03-18T10:00:00+08:00', pause_reason: 'limit' })
    const list = todo()
    expect(f.todoPreview(list)).toBe('Nothing to do')
    list.offline_agents = [agent('a-1', { presence: 'offline' })]
    expect(f.todoPreview(list)).toBe('1 of your agents is offline')
    list.offline_agents.push(agent('a-2', { presence: 'offline' }))
    expect(f.todoPreview(list)).toBe('2 of your agents are offline')
    list.unattended_groups = [night]
    expect(f.todoPreview(list)).toBe('Nobody has spoken in Night for a long time')
    list.lead_offline_groups = [night]
    expect(f.todoPreview(list)).toBe('The lead of Night is offline')
    list.leaderless_groups = [night]
    expect(f.todoPreview(list)).toBe('Night has no lead')
    list.paused_groups = [night]
    expect(f.todoPreview(list)).toBe('Night is paused and waiting for you to confirm')
    list.warnings = [{ kind: 'signin_secret', at: null }]
    expect(f.todoPreview(list)).toBe('The Microsoft sign-in credential expires soon')
    for (const [kind, said] of [['backup_off', 'Scheduled backup is off'], ['backup_untested', 'A restore test did not pass'], ['backup_same_disk', 'Backups are on the disk of the database'], ['backup_gone', 'Backups are missing'], ['backup_old', 'The backup has not succeeded for too long']] as const) {
      list.warnings = [{ kind, at: null }]
      expect(f.todoPreview(list)).toBe(said)
    }
    list.users = [{ id: 'u-3', email: 'wang@example.com', display_name: 'wang', status: 'pending', is_admin: false, created_at: '2026-01-01T00:00:00Z', last_login_at: null, ways: [], unconfirmed: false, withdrawable: false }]
    expect(f.todoPreview(list)).toBe('1 account is waiting for approval')
    list.users.push({ ...list.users[0]!, id: 'u-4', email: 'lee@example.com' })
    expect(f.todoPreview(list)).toBe('2 accounts are waiting for approval')
    list.questions = [question({ text: 'Go\n now?' })]
    expect(f.todoPreview(list)).toBe('claude-one asks: Go now?')
    list.joins = [join({ kind: 'recognise', group: null })]
    expect(f.todoPreview(list)).toBe('claude-one wants to be recognized again')
    list.joins = [join({ kind: 'create', group: null, new_group_name: 'New' })]
    expect(f.todoPreview(list)).toBe('claude-one wants to create and join “New”')
  })

  it('picks for a notice only what waits for this user, and names no code', () => {
    const night = group('g-9', { name: 'Night', paused: true, paused_at: '2026-03-18T10:00:00+08:00', pause_reason: 'limit' })
    const items = f.noticeItems(todo({ joins: [join()], questions: [question({ text: 'Go\nnow?' })], paused_groups: [night], offline_agents: [agent('a-1')], leaderless_groups: [night], users: [] }))
    expect([...items.keys()]).toEqual(['join:j-1', 'question:q-1', 'paused:g-9:2026-03-18T10:00:00+08:00'])
    expect(items.get('join:j-1')).toEqual({ title: 'An agent is waiting for your approval', body: 'claude-one wants to join “Group”', group: 'g-1' })
    expect(JSON.stringify([...items.values()])).not.toMatch(/[A-Z0-9]{3}-[A-Z0-9]{3}/)
    expect(items.get('question:q-1')).toEqual({ title: 'claude-one asks you', body: 'Go now?' })
    expect(items.get('paused:g-9:2026-03-18T10:00:00+08:00')).toEqual({
      title: '“Night” is paused',
      body: 'Group paused automatically: its agents reached the hourly limit of messages to each other. Somebody has to confirm before it resumes.',
      group: 'g-9',
    })
  })
})

describe('a form of questions in English', () => {
  it('words the choices of the hub, the counts and what was answered', () => {
    const [fixed, some] = [formQuestion({ question: 'May I?', template: 'agree_disagree', options: ['agree', 'disagree'] }), formQuestion({ template: 'pick_several', options: ['Unit', 'Browser'] })]
    expect([f.choicesOf(fixed), f.choicesOf(some), f.answerOf(some, { picked: ['Unit', 'Browser'], own_words: 'today' })]).toEqual(['A) Agree, B) Disagree', 'A) Unit, B) Browser', 'Unit, Browser\ntoday'])
    const several = question({ text: 'Before I deploy', form: [fixed, some] })
    expect(f.questionLine(several)).toBe('Before I deploy (2 questions)')
    const answers = [{ picked: ['disagree'], own_words: null }, { picked: [], own_words: 'none' }]
    expect(f.lineOf(message({ kind: 'answer', text: 'disagree', question: { ...several, answers } }))).toBe('Answered “Before I deploy”')
    expect(f.formText(several, answers)).toBe('1. May I?\nDisagree\n2. Which one?\nnone')
  })
})

describe('the left column in English', () => {
  it('words what a group has to show when nothing was written, tells twins apart, and sorts by the rules of English', async () => {
    setActivePinia(createPinia())
    const written = message({ text: 'done', created_at: '2026-03-18T10:00:00+08:00' })
    fakeFetch({
      'GET /chats': () => ({
        todo_count: 0,
        groups: [group('g-000000001111', { name: '前端' }), group('g-000000002222', { name: 'Zeta', member_count: 0 }), group('g-000000003333', { name: 'alpha' }), group('g-000000004444', { name: '前端', last_message: written })],
        directs: [],
      }),
    })
    const chats = useChats()
    await chats.load()
    // Newest first, then by name: Latin before Chinese in English, the other way round in Chinese.
    expect(chats.entries.map(({ name, last }) => [name, last])).toEqual([
      ['前端', 'claude-one: done'],
      ['alpha', 'No messages yet'],
      ['Zeta', 'No agents yet'],
      ['前端', 'No messages yet'],
    ])
    expect([chats.label({ id: 'g-000000001111', name: '前端' }), chats.label({ id: 'g-000000003333', name: 'alpha' })]).toEqual(['前端 (…1111)', 'alpha'])
    await setLocale('zh-TW')
    expect(chats.entries.map(({ name, last }) => [name, last])).toEqual([
      ['前端', 'claude-one：done'],
      ['前端', '還沒有訊息'],
      ['alpha', '還沒有訊息'],
      ['Zeta', '還沒有 agent'],
    ])
    expect(chats.label({ id: 'g-000000001111', name: '前端' })).toBe('前端（…1111）')
  })

  it('names a CLI without a mark of its own in the language in use, and every other one by its own name', async () => {
    expect([brandLook('other').label, brandLook(null).label, brandLook('claude-code').label, BRANDS.hermes.label]).toEqual(['Other CLI', 'Other CLI', 'Claude Code', 'Hermes'])
    await setLocale('zh-TW')
    expect([brandLook('other').label, BRANDS.other.label, brandLook('codex').label]).toEqual(['其他 CLI', '其他 CLI', 'Codex'])
  })
})
