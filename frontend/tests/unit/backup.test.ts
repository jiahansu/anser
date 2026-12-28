/** Regular backups: what the page works out, and that the mock keeps the rules of contract section 11 the page relies on. */
import { describe, expect, it, vi } from 'vitest'
import { installed } from '../../mock/backup.ts'
import { seed } from '../../mock/seed.ts'
import type { Refusal } from '../../mock/world.ts'
import { BACKUP_PROBLEMS, type BackupGeneration, type BackupTarget, type Hint } from '../../src/api/types.ts'
import { setLocale } from '../../src/i18n/index.ts'
import { knownProblem, problemText, questions, surplus, targetName, whenText, zoneNote } from '../../src/lib/backup.ts'

const target = (name: string, more: Partial<BackupTarget> = {}): BackupTarget => ({ ...installed().targets[0]!, name, same_disk: false, ...more })
const kept = (n: number, more: Partial<BackupGeneration> = {}): BackupGeneration[] =>
  Array.from({ length: n }, (_, i) => ({ name: `g${i}`, made_at: '2026-03-17T03:30:00+08:00', kind: 'scheduled', bytes: 1, added: 1, release: '20260317-1a2b3c4', trial: null, damaged: false, ...more }))

describe('the words of a backup', () => {
  it('tell a period, in every language', async () => {
    const all = () => ['hours 1 00:30', 'hours 6 03:30', 'day 0 03:30', 'week 1 03:30', 'week 7 23:05', 'month 31 03:30'].map(whenText)
    expect(all()).toEqual(['每 1 小時，從 00:30 算起', '每 6 小時，從 03:30 算起', '每天 03:30', '每週一 03:30', '每週日 23:05', '每月 31 日 03:30'])
    await setLocale('en')
    expect(all()).toEqual(['every 1 hour, counted from 00:30', 'every 6 hours, counted from 03:30', 'every day at 03:30', 'every Mon at 03:30', 'every Sun at 23:05', 'on day 31 of every month at 03:30'])
    await setLocale('zh-CN')
    expect(all()).toEqual(['每 1 小时，从 00:30 算起', '每 6 小时，从 03:30 算起', '每天 03:30', '每周一 03:30', '每周日 23:05', '每月 31 日 03:30'])
    for (const unknown of ['', 'day', 'year 1 03:30', 'day 0 3:30', 'week 1 03:30 x']) expect(whenText(unknown)).toBeNull()
  })

  it('have a reason for every code, none twice, and one for a code that is not known here', async () => {
    for (const [locale, other] of [['zh-TW', '備份沒有成功。'], ['zh-CN', '备份没有成功。'], ['en', 'The backup did not succeed.']] as const) {
      await setLocale(locale)
      const said = BACKUP_PROBLEMS.map((problem) => problemText({ problem }))
      expect(new Set(said).size).toBe(BACKUP_PROBLEMS.length)
      expect(said.filter((text) => /_/.test(text))).toEqual([])
      expect(knownProblem({ problem: 'made_up_later' })).toBeUndefined()
      expect(problemText({ problem: 'made_up_later' })).toBe(other)
    }
  })

  it('name the host itself, and leave a chosen name alone', () => {
    expect([targetName('here'), targetName('nas')]).toEqual(['這台主機', 'nas'])
  })

  it('tell the time of the host only where its zone is another one', () => {
    const now = new Date('2026-03-18T14:30:00+08:00')
    vi.spyOn(now, 'getTimezoneOffset').mockReturnValue(-480)
    expect(zoneNote(now, '+08:00')).toBe('')
    expect(zoneNote(now, '+00:00')).toBe('主機的時間（UTC+00:00），那裡現在是 06:30。')
    expect(zoneNote(now, '-03:30')).toBe('主機的時間（UTC-03:30），那裡現在是 03:00。')
    expect(zoneNote(now, '+05:45')).toContain('12:15')
    expect(zoneNote(now, '')).toBe('')
  })
})

describe('what is asked before saving', () => {
  const from = installed().settings
  it('counts what a smaller number takes away: neither those by hand nor the damaged', () => {
    const nas = target('nas', { generations: [...kept(7), ...kept(2, { kind: 'manual' }), ...kept(1, { damaged: true })] })
    expect([5, 7, 9].map((keep) => surplus(nas, keep))).toEqual([2, 0, 0])
    expect(surplus(undefined, 5)).toBe(0)
  })

  it('asks for what takes something away or is less safe, and for nothing else', () => {
    const [here, nas] = [target('here', { same_disk: true }), target('nas', { generations: kept(7) })]
    const all = [here, nas]
    const base = { ...from, keep: 8, target: 'nas' }
    expect(questions(base, { ...base, every: 'week', time: '01:00', keep: 9 }, all)).toEqual([])
    expect(questions(base, { ...base, keep: 7 }, all)).toEqual([])
    expect(questions(base, { ...base, keep: 5 }, all)).toEqual(['fewer'])
    expect(questions(base, { ...base, enabled: false }, all)).toEqual(['turnOff'])
    expect(questions({ ...base, enabled: false }, base, all)).toEqual([])
    expect(questions(base, { ...base, target: 'here' }, all)).toEqual(['nearer'])
    expect(questions({ ...base, target: 'here' }, base, all)).toEqual([])
    expect(questions(base, { ...base, enabled: false, keep: 5, target: 'here' }, all)).toEqual(['turnOff', 'nearer'])
    // Nowhere better that could be used: no warning would follow, so nothing is asked.
    expect(questions(base, { ...base, target: 'here' }, [here, { ...nas, usable: false }])).toEqual([])
  })
})

describe('backups in the mock', () => {
  const scene = (kind: 'full' | 'empty' = 'full') => {
    const world = seed(kind)
    const lin = world.userByEmail('lin@example.com')!.id
    const hints: Hint[] = []
    world.streams.add({ user: lin, send: (hint) => hints.push(hint), end: () => {} })
    return { world, lin, hints, warned: () => world.todo(lin).warnings!.map(({ kind }) => kind) }
  }
  const refusal = (act: () => unknown) => {
    try {
      act()
    } catch (error) {
      const { status, code, extra } = error as Refusal
      return [status, code, extra?.field]
    }
  }

  it('start daily at 03:30 on the host itself, with nothing there and no warning', () => {
    const { world, warned } = scene('empty')
    const out = world.backupOut()
    expect(out.settings).toEqual({ enabled: true, every: 'day', hours: 6, weekday: 1, monthday: 1, time: '03:30', keep: 5, target: 'here' })
    expect([out.taken, out.host?.alive, out.last_good_at, out.last_test, out.runs, out.targets.map(({ name }) => name)]).toEqual([true, true, null, null, [], ['here']])
    expect(warned()).toEqual([])
  })

  it('in the scene stand well: as many as are kept and one by hand, in the order of their time, no warning', () => {
    const { world, warned } = scene()
    const { targets, runs, settings, last_good_at } = world.backupOut()
    const [nas] = targets
    expect([settings.target, nas!.generations.length, surplus(nas, 0)]).toEqual(['nas', 6, 5])
    for (const times of [nas!.generations.map(({ made_at }) => made_at), runs.map(({ started_at }) => started_at)]) expect(times).toEqual([...times].sort().reverse())
    expect(last_good_at).toBe(runs[0]!.started_at)
    expect(warned()).toEqual([])
  })

  it('refuse a value and name its field; what is refused changes nothing', () => {
    const { world, lin } = scene()
    const before = structuredClone(world.backup)
    const wrong = { enabled: 'yes', every: 'year', hours: 5, weekday: 0, monthday: 32, time: '24:00', keep: 4, target: 'nowhere', at: '03:30' }
    for (const [field, value] of Object.entries(wrong)) expect(refusal(() => world.updateBackup(lin, { [field]: value }))).toEqual([422, 'INVALID_INPUT', field])
    for (const keep of [61, 5.5, '6', null]) expect(refusal(() => world.updateBackup(lin, { keep }))).toEqual([422, 'INVALID_INPUT', 'keep'])
    expect(world.backup).toEqual(before)
  })

  it('log one row per thing that changed, and none for a value that was there', () => {
    const { world, lin, hints } = scene()
    const rows = world.ops.length
    world.updateBackup(lin, { every: 'day', keep: 5 })
    expect([world.ops.length - rows, world.backupOut().taken]).toEqual([0, true])
    world.updateBackup(lin, { every: 'week', weekday: 3, keep: 9, target: 'here', enabled: false })
    expect(world.ops.slice(rows).map(({ action, detail }) => ({ action, ...detail }))).toEqual([
      { action: 'backup_off' },
      { action: 'backup_changed', change: 'when', from: 'day 0 03:30', to: 'week 3 03:30' },
      { action: 'backup_changed', change: 'keep', from: '5', to: '9' },
      { action: 'backup_changed', change: 'target', from: 'nas', to: 'here' },
    ])
    expect(world.backupOut().taken).toBe(false)
    expect(hints.map(({ type }) => type)).toContain('todo')
  })

  it('warn administrators while something is wrong, and nobody else', () => {
    const { world, lin, warned } = scene()
    const { targets } = world.backupOut()
    // Not of one that is not in use.
    world.backupHost({ targets: targets.map((item) => ({ ...item, missing: item.name === 'here' ? 0 : 2 })) })
    expect(warned()).toEqual(['backup_gone'])
    world.updateBackup(lin, { enabled: false, target: 'here' })
    world.backupHost({ last_test: { at: new Date().toISOString(), result: 'not_run' } })
    expect(warned()).toEqual(['backup_off', 'backup_untested', 'backup_same_disk'])
    expect(world.todo(world.userByEmail('chen@example.com')!.id).warnings).toBeNull()
    world.updateBackup(lin, { enabled: true, target: 'nas' })
    world.backupHost({ targets, last_test: { at: new Date().toISOString(), result: 'passed' } })
    expect(warned()).toEqual([])
  })

  it('are asked for once: not while one is asked for or running, not while the host is silent', () => {
    const { world, lin } = scene()
    world.backUpNow(lin)
    expect(refusal(() => world.backUpNow(lin))?.slice(0, 2)).toEqual([409, 'BACKUP_RUNNING'])
    world.backupStart()
    expect([world.backupOut().asked_at, world.backupOut().runs[0]]).toMatchObject([null, { kind: 'manual', state: 'running', asked_by: { name: 'lin' } }])
    expect(refusal(() => world.backUpNow(lin))?.slice(0, 2)).toEqual([409, 'BACKUP_RUNNING'])
    world.backupFinish()
    expect(world.backupOut().targets[0]!.generations[0]!.kind).toBe('manual')
    world.backupSilent(11)
    expect(world.backupOut().host?.alive).toBe(false)
    expect(refusal(() => world.backUpNow(lin))?.slice(0, 2)).toEqual([409, 'BACKUP_HOST_AWAY'])
  })

  it('say when the next one is due, by the clock of the host', () => {
    vi.useFakeTimers({ now: new Date('2026-02-10T12:00:00+08:00') })
    try {
      const { world, lin } = scene()
      const next = (patch: Record<string, unknown>) => {
        world.updateBackup(lin, patch)
        const at = world.backupOut().next_at
        return at && new Date(Date.parse(at) + 8 * 3_600_000).toISOString().slice(0, 16)
      }
      expect(next({ every: 'day', time: '03:30' })).toBe('2026-02-11T03:30')
      expect(next({ time: '12:01' })).toBe('2026-02-10T12:01')
      expect(next({ every: 'hours', hours: 6, time: '03:30' })).toBe('2026-02-10T15:30')
      expect(next({ every: 'week', weekday: 1 })).toBe('2026-02-16T03:30')
      expect(next({ every: 'month', monthday: 31 })).toBe('2026-02-28T03:30')
      expect(next({ enabled: false })).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
