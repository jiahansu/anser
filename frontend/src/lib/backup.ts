/** Regular backups (contract section 11): their wording, and what the page works out from `BackupOut`. */
import type { BackupRun, BackupSettings, BackupTarget } from '../api/types.ts'
import { t, tCode } from '../i18n/index.ts'
import { weekday } from './format.ts'

/** The host itself is a target of a fixed name; every other name was chosen by a person. */
export const targetName = (name: string): string => (name === 'here' ? t('backup.target.here') : name)

/** A period as the log holds it (`OpOut`): `day 0 03:30`, `week 1 03:30`. Null: a form this version does not know. */
export function whenText(period: string): string | null {
  const [, every, number, at] = /^(hours|day|week|month) (\d{1,2}) (\d\d:\d\d)$/.exec(period) ?? []
  if (!every || !at) return null
  const n = Number(number)
  if (every === 'hours') return t('backup.when.hours', { n, at })
  if (every === 'day') return t('backup.when.day', { at })
  return every === 'week' ? t('backup.when.week', { weekday: weekday(n), at }) : t('backup.when.month', { day: n, at })
}

/** Why a run failed, where this version knows the code. */
export const knownProblem = (run: Pick<BackupRun, 'problem'>): string | undefined => tCode('backup.problem', run.problem ?? 'other')
export const problemText = (run: Pick<BackupRun, 'problem'>): string => knownProblem(run) ?? t('backup.problem.other')

/** The host's time zone and its time of now, where it is not this browser's zone. `offset`: `+08:00`. */
export function zoneNote(now: Date, offset: string): string {
  const [, sign, hours, minutes] = /^([+-])(\d\d):(\d\d)$/.exec(offset) ?? []
  const ahead = (Number(hours) * 60 + Number(minutes)) * (sign === '-' ? -1 : 1)
  if (Number.isNaN(ahead) || ahead === -now.getTimezoneOffset()) return ''
  return t('backup.settings.zone', { offset, time: new Date(now.getTime() + ahead * 60_000).toISOString().slice(11, 16) })
}

/** How many a smaller number to keep takes away at most: those by hand and the damaged ones do not count. */
export const surplus = (target: BackupTarget | undefined, keep: number): number =>
  Math.max(0, (target?.generations.filter((item) => item.kind === 'scheduled' && !item.damaged).length ?? 0) - keep)

/** A usable target off the database's disk. */
export const apart = (targets: BackupTarget[]): BackupTarget | undefined => targets.find((item) => item.usable && item.same_disk === false)

export type Question = 'turnOff' | 'fewer' | 'nearer'
/** What has to be asked before `to` is saved. */
export function questions(from: BackupSettings, to: BackupSettings, targets: BackupTarget[]): Question[] {
  const next = targets.find((item) => item.name === to.target)
  const asked: [Question, boolean][] = [
    ['turnOff', from.enabled && !to.enabled],
    ['fewer', to.keep < from.keep && surplus(next, to.keep) > 0],
    ['nearer', to.target !== from.target && next?.same_disk === true && !!apart(targets)],
  ]
  return asked.flatMap(([question, needed]) => (needed ? [question] : []))
}
