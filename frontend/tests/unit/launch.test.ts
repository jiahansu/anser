import { describe, expect, it } from 'vitest'
import { LAUNCH_ERRORS, WAITS_FOR, type CutOffOut, type LaunchedAgent, type LauncherCli, type LauncherOut, type LaunchRun } from '../../src/api/types.ts'
import { t } from '../../src/i18n/index.ts'
import { errorOf, missing, noNewThere, runStanding, standing, systemName, windowOf } from '../../src/lib/launch.ts'
import { closable, startable } from '../../src/lib/launching.ts'
import { own } from './samples.ts'

const now = new Date('2027-01-02T10:00:00Z')
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString()
const run = (over: Partial<LaunchRun> = {}): LaunchRun => ({ id: 'r-1', state: 'open', listening: false, error: null, waits_for: null, asked_at: ago(60), opened_at: ago(30), ...over })
const there = (over: Partial<LaunchedAgent> = {}): LaunchedAgent => ({ agent: own('a-1', { presence: 'offline' }), state: 'cut', since: null, folder: 'works/website', folder_id: 'f-1', waits_for: null, barred: null, back: false, run: null, ...over })
const computer = (over: Partial<LauncherOut> = {}): LauncherOut => ({
  id: 'l-1', name: 'Studio', computer: 'studio.local', system: { os: 'macos', version: '27' }, version: '1.0.0', online: true, last_seen_at: ago(5), created_at: ago(9000),
  clis: [{ cli: 'claude-code', new: true } as LauncherCli], folders: [], more_folders: false, settings: { resume: 'seen', new: 'folders', remote_control: true }, agents: [], coming: [], unknown: [], ...over,
})

describe('how an opening is', () => {
  it('goes on by itself until it is open, and needs its user when it is late', () => {
    for (const state of ['asked', 'sent', 'unsure', 'closing'] as const) expect(runStanding(run({ state }), now)).toEqual({ text: t(`computer.state.${state}`), kind: 'busy' })
    expect(runStanding(run({ opened_at: ago(179) }), now)).toEqual({ text: t('computer.state.open'), kind: 'busy' })
    expect(runStanding(run({ opened_at: ago(181) }), now)).toEqual({ text: t('computer.state.late'), kind: 'you' })
    expect(runStanding(run({ state: 'closed' }), now)).toBeNull()
  })

  it('is done once the agent waits for messages, whatever else was told', () => {
    expect(runStanding(run({ listening: true, waits_for: 'trust', opened_at: ago(900) }), now, 'computer.state.back')).toEqual({ text: t('computer.state.back'), kind: 'back' })
  })

  it('says what its CLI asks, in one general word where it knows no better, and not of one that is being closed', () => {
    for (const waits_for of WAITS_FOR) expect(runStanding(run({ waits_for }), now)).toMatchObject({ kind: 'you', waits: waits_for })
    expect(runStanding(run({ waits_for: 'of_a_later_launcher' }), now)).toEqual({ text: t('computer.waits.other'), kind: 'you', waits: 'of_a_later_launcher' })
    expect(runStanding(run({ state: 'closing', waits_for: 'trust' }), now)!.kind).toBe('busy')
  })

  it('has words of its own for every error, and the general ones for a word of a later launcher', () => {
    const said = LAUNCH_ERRORS.map((error) => runStanding(run({ state: 'failed', error }), now)!)
    expect(said.every(({ kind, text }) => kind === 'you' && !!text && !text.startsWith('computer.'))).toBe(true)
    expect(errorOf('OF_A_LATER_LAUNCHER')).toBe(t('computer.error.FAILED'))
    expect(errorOf(null)).toBe(t('computer.error.FAILED'))
  })
})

describe('how an agent on a computer is', () => {
  it('is told by its run first, then by what the hub sees, then by the launcher', () => {
    const listens = own('a-1', { presence: 'listening' })
    expect(standing(there({ run: run({ state: 'sent' }) }), now)).toMatchObject({ kind: 'busy' })
    expect(standing(there({ run: run({ state: 'closed' }), state: 'closed' }), now)).toEqual({ text: t('computer.state.closed'), kind: 'off' })
    expect(standing(there({ state: 'open', agent: listens, waits_for: 'permission' }), now)).toEqual({ text: t('status.presence.listening'), kind: 'back' })
    expect(standing(there({ state: 'open', waits_for: 'permission' }), now)).toMatchObject({ kind: 'you', waits: 'permission' })
    // Somebody else of that name may listen elsewhere: here it is not open.
    expect(standing(there({ agent: listens }), now)).toEqual({ text: t('computer.state.cut'), kind: 'off' })
    expect(standing(there({ state: 'of_a_later_launcher' as 'seen' }), now)).toEqual({ text: t('computer.state.seen'), kind: 'off' })
  })

  it('was back once and asks something now: that is what its user has to know, until it waits for messages again', () => {
    const back = (presence: 'listening' | 'offline', waits_for: string | null) => there({ agent: own('a-1', { presence }), state: 'open', waits_for, back: true, run: run({ listening: true, waits_for, opened_at: ago(3600) }) })
    expect(standing(back('offline', 'permission'), now)).toMatchObject({ kind: 'you', waits: 'permission' })
    expect(standing(back('offline', null), now)).toEqual({ text: t('computer.state.running'), kind: 'back' })
    expect(standing(back('offline', null), now, 'computer.state.back')).toEqual({ text: t('computer.state.back'), kind: 'back' })
    expect(standing(back('listening', 'permission'), now)).toEqual({ text: t('status.presence.listening'), kind: 'back' })
    // Of a wait from before it was opened again: the run knows better.
    expect(standing(there({ agent: own('a-1', { presence: 'listening' }), state: 'open', run: run() }), now)).toMatchObject({ kind: 'busy' })
    expect(runStanding(run({ state: 'closing', listening: true }), now)).toMatchObject({ kind: 'busy' })
  })

  it('counts as missing until it is back, wherever that was', () => {
    const agents = [there(), there({ run: run({ state: 'asked' }) }), there({ run: run({ listening: true }) }), there({ back: true }), there({ state: 'open' })]
    expect(missing({ agents, closed: [there({ state: 'closed' })] } as unknown as CutOffOut)).toBe(3)
    expect(standing(there({ back: true }), now, 'computer.state.back')).toEqual({ text: t('computer.state.back'), kind: 'back' })
    expect(standing(there({ back: true }), now)).toEqual({ text: t('computer.state.cut'), kind: 'off' })
  })

  it('has a window that the launcher can show only while what it opened is open', () => {
    expect([there({ state: 'open', run: run() }), there({ state: 'open', run: run({ state: 'unsure' }) }), there({ state: 'open' }), there({ run: run({ state: 'failed' }) })].map(windowOf)).toEqual(['a-1', 'a-1', null, null])
  })
})

describe('what can be pressed', () => {
  it('starts what is not open and not on its way, where the computer is there and did not rule it out', () => {
    expect(startable(computer(), there())).toBe(true)
    expect(startable(computer(), there({ run: run({ state: 'failed' }) }))).toBe(true)
    expect(startable(computer({ online: false }), there())).toBe(false)
    for (const over of [{ barred: 'SKIPS_PERMISSIONS' }, { state: 'open' }, { run: run({ state: 'asked' }) }, { run: run({ state: 'closing' }) }] as Partial<LaunchedAgent>[]) expect(startable(computer(), there(over))).toBe(false)
  })

  it('closes only what was opened from here', () => {
    expect(closable(computer(), there({ state: 'open', run: run() }))).toBe('r-1')
    expect(closable(computer(), there({ state: 'open' }))).toBe('')
    expect(closable(computer(), there({ state: 'closed', run: run() }))).toBe('')
    expect(closable(computer(), there({ state: 'open', run: run({ state: 'closing' }) }))).toBe('')
    expect(closable(computer({ online: false }), there({ state: 'open', run: run() }))).toBe('')
  })

  it('says why no new agent can be opened on a computer, the nearest reason first', () => {
    const none = { clis: [{ cli: 'codex', new: false } as LauncherCli] }
    const no = { settings: { resume: 'seen', new: 'no', remote_control: true } } as const
    expect(noNewThere(computer())).toBeNull()
    expect(noNewThere(computer(none))).toBe(t('computer.launch.noCli'))
    expect(noNewThere(computer({ ...none, ...no }))).toBe(t('computer.launch.notAllowed'))
    expect(noNewThere(computer({ ...none, ...no, online: false }))).toBe(t('computer.launch.away'))
  })
})

it('calls a system as people do', () => {
  expect([{ os: 'macos', version: '27' }, { os: 'windows', version: null }, { os: 'haiku', version: '1' }].map(systemName)).toEqual(['macOS 27', 'Windows', 'haiku 1'])
})
