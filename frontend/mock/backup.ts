/** Regular backups in the mock (contract section 11): what administrators set, and what the host would have written into the
    database. A host with one place on its own disk, or the scene: a folder on a network mount that is in use since a while. */
import type { AdminWarning, BackupGeneration, BackupOut, BackupRun, BackupSettings, BackupTarget, UserRef } from '../src/api/types.ts'

const [MINUTE, HOUR, DAY] = [60_000, 3_600_000, 86_400_000]
const MB = 1024 * 1024
const GB = 1024 * MB
/** The host's zone: the one the tests' browsers are in. */
const OFFSET = '+08:00'

/** What is stored. The rest of `BackupOut` follows from it. */
export interface Backup extends Pick<BackupOut, 'settings' | 'asked_at' | 'taken' | 'waiting_at' | 'last_test' | 'targets' | 'runs'> {
  /** The host's last sign of life. Null: never seen. `true`: alive for good. */
  seen_at: string | true | null
  offset: string
  changed_at: string
  asked_by: UserRef | null
}

const uuid = () => crypto.randomUUID()
const place = (name: string, more: Partial<BackupTarget> = {}): BackupTarget => ({
  name,
  kind: 'folder',
  place: null,
  mounted_from: null,
  usable: true,
  encrypted_to: null,
  hard_links: true,
  same_disk: false,
  key: null,
  free: 812 * GB,
  missing: 0,
  generations: [],
  ...more,
})
const DEFAULTS: BackupSettings = { enabled: true, every: 'day', hours: 6, weekday: 1, monthday: 1, time: '03:30', keep: 5, target: 'here' }

/** Straight after the installation. */
export const installed = (): Backup => ({
  settings: { ...DEFAULTS },
  asked_at: null,
  asked_by: null,
  taken: true,
  waiting_at: null,
  last_test: null,
  targets: [place('here', { kind: 'here', same_disk: true, free: 96 * GB })],
  runs: [],
  seen_at: true,
  offset: OFFSET,
  changed_at: new Date().toISOString(),
})

const stamp = (iso: string) => iso.slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
let count = 41
export function generation(made_at: string, more: Partial<BackupGeneration> = {}): BackupGeneration {
  return { name: `${String(++count).padStart(6, '0')}_${stamp(made_at)}`, made_at, kind: 'scheduled', bytes: 48.2 * MB, added: 2.1 * MB, release: '20261227-1a2b3c4', trial: null, damaged: false, ...more }
}
export function run(started_at: string, more: Partial<BackupRun> = {}): BackupRun {
  const ended_at = new Date(Date.parse(started_at) + 3 * MINUTE).toISOString()
  return { id: uuid(), kind: 'scheduled', state: 'done', target: 'nas', generation: null, started_at, ended_at, bytes: null, added: null, mended: null, problem: null, detail: null, asked_by: null, ...more }
}

/** The last 03:30 of the host, and `days` before that. */
function night(days = 0): string {
  const shift = 8 * HOUR
  const local = Date.now() + shift
  const today = Math.floor(local / DAY) * DAY + 3.5 * HOUR
  return new Date((today > local - 5 * MINUTE ? today - DAY : today) - shift - days * DAY).toISOString()
}

/** Seven nights into a folder of another machine: one of them could not reach it, one more was asked for by `by`. */
export function going(by: UserRef): Backup {
  const nights = [0, 1, 2, 4, 5].map((days) => ({ days, item: generation(night(days), days === 1 ? { trial: 'passed' } : days === 0 ? { added: 1.4 * MB } : {}) }))
  const noon = new Date(Date.parse(night(3)) + 8.7 * HOUR).toISOString()
  const asked = generation(noon, { kind: 'manual', added: 0.9 * MB })
  const generations = [...nights.map(({ item }) => item), asked].sort((a, b) => (a.made_at < b.made_at ? 1 : -1))
  const good = generations.map((item) => run(item.made_at, { kind: item.kind, generation: item.name, bytes: item.bytes, added: item.added, asked_by: item.kind === 'manual' ? by : null }))
  const test = run(new Date(Date.parse(night(1)) + 4 * MINUTE).toISOString(), { kind: 'test' })
  const away = run(night(3), { state: 'failed', problem: 'target_away', detail: 'ssh: connect to host nas.example.com port 22: Operation timed out' })
  return {
    ...installed(),
    settings: { ...DEFAULTS, target: 'nas' },
    last_test: { at: test.ended_at!, result: 'passed' },
    targets: [
      place('nas', { place: '/srv/backup', mounted_from: 'backup@nas.example.com:/volume1/yanshu', generations }),
      place('here', { kind: 'here', same_disk: true, free: 96 * GB }),
    ],
    runs: [...good, test, away].sort((a, b) => (a.started_at < b.started_at ? 1 : -1)),
    changed_at: night(9),
  }
}

/** When the next one is due: the host works it out, never the hub. Here by trying the minutes that can be it. */
function next({ enabled, every, hours, weekday, monthday, time }: BackupSettings): string | null {
  if (!enabled) return null
  const [h, m] = time.split(':').map(Number) as [number, number]
  const shift = 8 * HOUR
  const today = Math.floor((Date.now() + shift) / DAY) * DAY
  const step = every === 'hours' ? hours * HOUR : DAY
  for (let at = today - DAY + h * HOUR + m * MINUTE; ; at += step) {
    const day = new Date(at)
    const last = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).getUTCDate()
    const fits = every === 'week' ? (day.getUTCDay() || 7) === weekday : every === 'month' ? day.getUTCDate() === Math.min(monthday, last) : true
    if (fits && at - shift > Date.now()) return new Date(at - shift).toISOString()
  }
}

export function backupOut({ seen_at, offset, changed_at: _, asked_by: __, ...stored }: Backup): BackupOut {
  const seen = seen_at === true ? new Date().toISOString() : seen_at
  const good = stored.runs.find((item) => item.kind !== 'test' && item.state === 'done')
  return {
    ...stored,
    limits: { min: 5, max: 60, manual: 3, days: 5 },
    host: seen ? { seen_at: seen, alive: Date.now() - Date.parse(seen) < 10 * MINUTE, offset } : null,
    last_good_at: good?.started_at ?? null,
    next_at: seen ? next(stored.settings) : null,
  }
}

/** What administrators are warned about on account of it. `backup_old` is set by hand (`setWarnings`). */
export function backupWarnings({ settings, last_test, targets, changed_at }: Backup): AdminWarning[] {
  const found: AdminWarning[] = []
  if (!settings.enabled) found.push({ kind: 'backup_off', at: changed_at })
  if (last_test && last_test.result !== 'passed') found.push({ kind: 'backup_untested', at: last_test.at })
  const used = targets.find((item) => item.name === settings.target)
  if (used?.missing) found.push({ kind: 'backup_gone', at: null })
  if (used?.same_disk && targets.some((item) => item.usable && item.same_disk === false)) found.push({ kind: 'backup_same_disk', at: changed_at })
  return found
}

const within = (value: unknown, from: number, to: number) => Number.isInteger(value) && (value as number) >= from && (value as number) <= to
/** The first field of a change that the hub refuses. */
export function refusedField(patch: Record<string, unknown>, targets: BackupTarget[]): string | undefined {
  const fits: Record<keyof BackupSettings, (value: unknown) => boolean> = {
    enabled: (value) => typeof value === 'boolean',
    every: (value) => ['hours', 'day', 'week', 'month'].includes(value as string),
    hours: (value) => [1, 2, 3, 4, 6, 8, 12].includes(value as number),
    weekday: (value) => within(value, 1, 7),
    monthday: (value) => within(value, 1, 31),
    time: (value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value)),
    keep: (value) => within(value, 5, 60),
    target: (value) => targets.some((item) => item.usable && item.name === value),
  }
  return Object.entries(patch).find(([field, value]) => !fits[field as keyof BackupSettings]?.(value))?.[0]
}

/** `when` of a log row (`OpOut`). */
export const period = ({ every, hours, weekday, monthday, time }: BackupSettings): string => `${every} ${{ hours, day: 0, week: weekday, month: monthday }[every]} ${time}`
