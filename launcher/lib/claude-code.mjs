/**
 * Claude Code: which conversations are open here, and how one is opened again.
 *
 * It keeps one file for each open session, `<home>/sessions/<pid>.json`: gone at once when the session ends in order, left behind when it is cut
 * off. An internal format: what does not fit is not guessed at, `claude agents --json` is asked instead. Of these files only the fields
 * below are read; the other files of that folder are never opened.
 */
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ask, identify } from './processes.mjs'

/**
 * @typedef {'trust' | 'permission' | 'question' | 'resume' | 'sign_in' | 'other' | null} WaitsFor
 * @typedef {{id: string, pid: number, start: number | null, ticks?: string, by?: number, cwd: string, waits_for: WaitsFor,
 *   passing: boolean, process: 'alive' | 'gone' | 'unknown'}} Session
 *   `passing`: one call of a program (`claude -p`), which says "interactive" of itself as well
 */

const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
/** @type {Record<string, WaitsFor>} */
const WAITS = { 'permission prompt': 'permission', 'sandbox request': 'permission', 'worker request': 'permission', 'input needed': 'question' }

/** What its first screens say, for a session that has not written its file yet. Only the word goes on, never the screen.
 * @type {[RegExp, WaitsFor][]} */
const SCREENS = [
  [/trust (this|the files in this) folder/i, 'trust'],
  [/select login method|please run \/login|sign in to/i, 'sign_in'],
  [/resume from summary|resume this conversation/i, 'resume']
]

/** @param {any} entry @returns {Omit<Session, 'process'> | null} */
function readEntry(entry) {
  if (!entry || !Number.isSafeInteger(entry.pid) || !SESSION_ID.test(entry.sessionId) || typeof entry.cwd !== 'string') return null
  const text = typeof entry.procStart === 'string' ? entry.procStart : ''
  // Linux: the system's ticks. Mac: a time in UTC, without a word of that.
  const ticks = /^\d+$/.test(text) ? text : undefined
  const exact = !ticks && text ? Date.parse(`${text} UTC`) : NaN
  const start = Number.isFinite(exact) ? exact : null
  const by = Number.isFinite(entry.startedAt) ? entry.startedAt : undefined
  const waits_for = entry.status === 'waiting' ? (WAITS[entry.waitingFor] ?? 'other') : null
  const passing = String(entry.entrypoint ?? '').startsWith('sdk')
  return { id: entry.sessionId, pid: entry.pid, start, ticks, by, cwd: entry.cwd, passing, waits_for }
}

/** A container with the same home has processes of its own, and their numbers mean nothing here. @param {any} entry */
function isElsewhere(entry) {
  const domain = String(entry?.pidDomain ?? '')
  if (['linux', 'darwin', 'win32'].some((one) => one !== process.platform && domain.startsWith(one))) return true
  const space = /pid:\[\d+\]$/.exec(domain)?.[0]
  if (!space || process.platform !== 'linux') return false
  try {
    return readlinkSync('/proc/self/ns/pid') !== space
  } catch {
    return false
  }
}

export class ClaudeCode {
  cli = 'claude-code'

  /** @param {{program: string, home?: string, env?: NodeJS.ProcessEnv}} options */
  constructor({ program, home, env }) {
    this.program = program
    this.home = home ?? join(homedir(), '.claude')
    /** For a session that is opened too. @type {Record<string, string>} */
    this.extra = home ? { CLAUDE_CONFIG_DIR: home } : {}
    // A mere look changes nothing on this computer.
    this.env = { ...env, ...this.extra, DISABLE_AUTOUPDATER: '1' }
  }

  /** Every session that has a file, the left-behind ones too. Throws when it cannot be known.
   * Looked at before `claude` is called for the first time after a reboot: that call clears away what was left behind.
   * @returns {Promise<Session[]>} */
  async sessions() {
    const folder = join(this.home, 'sessions')
    /** @type {string[]} */
    let names = []
    try {
      names = readdirSync(folder).filter((name) => /^\d+\.json$/.test(name))
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error
    }
    /** @type {Omit<Session, 'process'>[]} */
    const entries = []
    /** @type {Set<number>} */
    const elsewhere = new Set()
    /** @type {number[]} */
    const strange = []
    for (const name of names) {
      let entry
      try {
        const read = JSON.parse(readFileSync(join(folder, name), 'utf8'))
        entry = readEntry(read)
        if (isElsewhere(read)) elsewhere.add(read.pid)
      } catch (error) {
        // Gone between the two calls, or being written just now: the next look sees it.
        if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') continue
      }
      if (entry) entries.push(entry)
      else strange.push(Number.parseInt(name, 10))
    }
    if (strange.length) {
      entries.push(...(await this.#listed()).filter((one) => !entries.some((known) => known.pid === one.pid)))
      const open = (await identify(strange.map((pid) => ({ pid, start: null })))).filter((state, index) => state !== 'gone' && !entries.some((one) => one.pid === strange[index]))
      // Something is open there, and nobody says what: to go on as if it were nothing could open it twice.
      if (open.length) throw new Error('a session of Claude Code that this version does not understand')
    }
    const states = await identify(entries)
    return entries
      .map((entry, index) => ({ ...entry, process: elsewhere.has(entry.pid) ? /** @type {const} */ ('unknown') : states[index] }))
      // Ended in order between the two looks: the file went with it, and was not left behind.
      .filter((one) => one.process !== 'gone' || existsSync(join(folder, `${one.pid}.json`)))
  }

  /** @returns {Promise<Omit<Session, 'process'>[]>} the documented way, slower */
  async #listed() {
    const { code, out } = await ask(this.program, ['agents', '--json'], { env: this.env, timeout: 20_000 })
    if (code !== 0) throw new Error('claude agents --json did not answer')
    const list = JSON.parse(out)
    if (!Array.isArray(list)) throw new Error('claude agents --json: not a list')
    return list.flatMap((entry) => readEntry(entry) ?? [])
  }

  /** @returns {Promise<string | null>} */
  async version() {
    const { code, out } = await ask(this.program, ['--version'], { env: this.env })
    return code === 0 ? (/^\d+\.\d+\.\d+/.exec(out.trim())?.[0] ?? null) : null
  }

  /** @param {string} id */
  hasConversation(id) {
    const projects = join(this.home, 'projects')
    try {
      return readdirSync(projects).some((folder) => existsSync(join(projects, folder, `${id}.jsonl`)))
    } catch {
      return false
    }
  }

  /** Would it start without asking for permissions, by its user's own settings? One that cannot be read counts as yes.
   * @param {string} [cwd] also the settings of this folder */
  skipsPermissions(cwd) {
    const managed = { darwin: '/Library/Application Support/ClaudeCode', win32: 'C:\\Program Files\\ClaudeCode' }
    const files = [join(managed[/** @type {'darwin'} */ (process.platform)] ?? '/etc/claude-code', 'managed-settings.json'), join(this.home, 'settings.json')]
    if (cwd) files.push(join(cwd, '.claude', 'settings.json'), join(cwd, '.claude', 'settings.local.json'))
    return files.some((file) => {
      try {
        return JSON.parse(readFileSync(file, 'utf8'))?.permissions?.defaultMode === 'bypassPermissions'
      } catch (error) {
        return /** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT'
      }
    })
  }

  /** The one line it is opened with again. Tried with real sessions (doc/cli_trials.md); without it an interrupted one stands still.
   * @param {string} id @param {boolean} remoteControl */
  resumeArgs(id, remoteControl) {
    if (!SESSION_ID.test(id)) throw new Error('not a session id')
    const line =
      'Anser: this session was closed and is open again. Call wait_for_messages with your agent_key; "already waiting" is good too: then end ' +
      `your turn. Key not known any more: call whoami with session_id ${id}. Do not join again.`
    // First, for it may take a name, and would take the line.
    return [...(remoteControl ? ['--remote-control'] : []), '--resume', id, line]
  }

  /** @param {string} screen @returns {WaitsFor} */
  asks(screen) {
    return SCREENS.find(([words]) => words.test(screen))?.[1] ?? null
  }
}
