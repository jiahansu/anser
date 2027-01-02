/** How an agent on a computer is, in words: what the launcher told, and what the hub sees of it itself. */
import { NEW_WHY, WAITS_FOR, type CutOffOut, type LaunchedAgent, type LauncherCli, type LauncherOut, type LaunchRun } from '../api/types.ts'
import { t, tCode, type MessageKey } from '../i18n/index.ts'
import { brandLook } from './brand.ts'

/** As long as this an agent that was opened may take until it waits for messages. */
const SOON = 3 * 60_000
const WAITING: LaunchRun['state'][] = ['asked', 'sent', 'unsure']

export interface Standing {
  text: string
  /** `back`: done. `busy`: goes on by itself. `you`: its user has to do something. `off`: not open. */
  kind: 'back' | 'busy' | 'you' | 'off'
  /** What its CLI asks there: a word of `WAITS_FOR`. */
  waits?: string
}
/** Typed in a terminal of that computer, it shows the window of what the launcher opened. */
export const openLine = (id: string) => `anser-launcher open ${id}`
/** Typed there, it lets new agents into one folder more. */
export const allowLine = () => `anser-launcher allow <${t('computer.launch.folder')}>`
/** On its way: a second press would do nothing. */
export const isBusy = (run: LaunchRun | null) => !!run && (WAITING.includes(run.state) || run.state === 'closing')
const asks = (waits: string): string => tCode('computer.waits', WAITS_FOR.find((one) => one === waits) ?? 'other') ?? t('computer.waits.other')

/** Why an opening failed. */
export const errorOf = (error: string | null): string => (error && tCode('computer.error', error)) || t('computer.error.FAILED')
/** `back`: the word for one that waits for messages again. */
export function runStanding(run: LaunchRun, now: Date, back: MessageKey = 'status.presence.listening'): Standing | null {
  if (run.listening && run.state !== 'closing') return { text: t(back), kind: 'back' }
  if (run.waits_for && run.state !== 'closing') return { text: asks(run.waits_for), kind: 'you', waits: run.waits_for }
  switch (run.state) {
    case 'asked':
      return { text: t('computer.state.asked'), kind: 'busy' }
    case 'sent':
      return { text: t('computer.state.sent'), kind: 'busy' }
    case 'unsure':
      return { text: t('computer.state.unsure'), kind: 'busy' }
    case 'closing':
      return { text: t('computer.state.closing'), kind: 'busy' }
    case 'failed':
      return { text: errorOf(run.error), kind: 'you' }
    case 'open':
      return run.opened_at && now.getTime() - Date.parse(run.opened_at) > SOON ? { text: t('computer.state.late'), kind: 'you' } : { text: t('computer.state.open'), kind: 'busy' }
    default:
      return null
  }
}
const STATES = { open: 'computer.state.running', cut: 'computer.state.cut', crashed: 'computer.state.crashed', closed: 'computer.state.closed', seen: 'computer.state.seen' } as const satisfies Record<LaunchedAgent['state'], MessageKey>
/** It waited for messages once since it was opened again or was told to be cut off, here or elsewhere. */
export const isBack = ({ back, run }: LaunchedAgent) => back || !!run?.listening
/** `back`: the word for one that is back, wherever that is; without it the line is about this computer. A run that is over its
    beginning says nothing more: from then on it counts how the agent is now. */
export function standing(entry: LaunchedAgent, now: Date, back?: MessageKey): Standing {
  const { run, state } = entry
  const begins = run && (!run.listening || run.state === 'closing')
  if (!begins && state === 'open' && entry.agent.presence === 'listening') return { text: t(back ?? 'status.presence.listening'), kind: 'back' }
  const waits = run?.state === 'closing' ? null : (run?.waits_for ?? entry.waits_for)
  if (waits) return { text: asks(waits), kind: 'you', waits }
  if (back && isBack(entry)) return { text: t(back), kind: 'back' }
  return (begins && runStanding(run, now)) || { text: t(STATES[state] ?? STATES.seen), kind: state === 'open' ? 'back' : 'off' }
}
/** The agent whose window the launcher can show there: only one that it opened. */
export const windowOf = ({ agent, run }: LaunchedAgent): string | null => (run && run.state !== 'failed' && run.state !== 'closed' ? agent.id : null)
/** How many of those that were cut off are not back. */
export const missing = (cut: CutOffOut): number => cut.agents.filter((entry) => !isBack(entry)).length
/** Why no new agent can be opened on this computer now. */
export function noNewThere(one: LauncherOut): string | null {
  if (!one.online) return t('computer.launch.away')
  if (one.settings.new === 'no') return t('computer.launch.notAllowed')
  return one.clis.some((cli) => cli.new) ? null : t('computer.launch.noCli')
}
/** One that is there and opens no new ones says why. */
export function cliName(one: LauncherCli): string {
  const label = brandLook(one.cli).label
  return one.new ? label : t('computer.launch.cannot', { computer: label, why: tCode('computer.newWhy', NEW_WHY.find((why) => why === one.new_why) ?? 'not_supported')! })
}
/** A system as people call it; one that this page does not know by its own word. */
const SYSTEMS: Record<string, string> = { macos: 'macOS', linux: 'Linux', windows: 'Windows' }
export const systemName = ({ os, version }: { os: string; version: string | null }) => [SYSTEMS[os] ?? os, version].filter(Boolean).join(' ')
