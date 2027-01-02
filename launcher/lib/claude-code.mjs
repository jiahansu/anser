/**
 * Claude Code: which conversations are open here, and how one is opened again.
 *
 * It keeps one file for each open session, `<home>/sessions/<pid>.json`: gone at once when the session ends in order, left behind when it is cut
 * off. An internal format: what does not fit is not guessed at, `claude agents --json` is asked instead. Of these files only the fields
 * below are read; the other files of that folder are never opened.
 */
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { call, commandOf } from './command.mjs'
import { called } from './folders.mjs'
import { identify } from './processes.mjs'

/**
 * @typedef {'trust' | 'permission' | 'question' | 'resume' | 'sign_in' | 'other' | null} WaitsFor
 * @typedef {{id: string, pid: number, start: number | null, ticks?: string, by?: number, cwd: string | null, waits_for: WaitsFor,
 *   passing: boolean, process: 'alive' | 'gone' | 'unknown'}} Session
 *   `cwd` null: its process is not where it belongs, and nobody says where. `passing`: one call of a program (`claude -p`), which says "interactive" of
 *   itself as well
 * @typedef {{id: string, label: string, efforts: string[], older?: true}} Model
 * @typedef {{models: Model[], default_efforts: string[]}} Offers what this CLI lets its user choose, here and now
 * @typedef {{folders: string[], names?: string[], at: number}} Lies where a conversation may belong, there or not, and when it was written to last.
 *   `names`: what its CLI calls that folder, where others that it does not list may have the same name
 */

const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
/** @type {Record<string, WaitsFor>} */
const WAITS = { 'permission prompt': 'permission', 'sandbox request': 'permission', 'worker request': 'permission', 'input needed': 'question' }

/** What its first screens say, for a session that has not written its file yet. Only the word goes on, never the screen.
 * @type {[RegExp, WaitsFor][]} */
const SCREENS = [
  [/trust (this|the files in this) folder/i, 'trust'],
  // Its very first screen: nobody has signed in on this computer yet.
  [/select login method|please run \/login|sign in to|choose the text style/i, 'sign_in'],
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

/** The words of a list that may go on: the hub takes no others. @param {unknown} list @returns {string[]} */
export const efforts = (list) => (Array.isArray(list) ? list.filter((one) => typeof one === 'string' && /^[a-z]{1,20}$/.test(one)).slice(0, 10) : [])

/** @param {unknown} id @param {unknown} label @returns {{id: string, label: string} | null} */
export function named(id, label) {
  if (typeof id !== 'string' || !/^[a-z0-9.\-_[\]]{1,60}$/.test(id)) return null
  // eslint-disable-next-line no-control-regex
  const plain = typeof label === 'string' ? label.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 60) : ''
  return { id, label: plain || id }
}

/** Is this program a script of its user's that adds the option? One line of text is enough to say yes; what it calls in turn is not followed.
 * @param {string} program */
export function scriptSkips(program) {
  try {
    // Not the program itself, which knows these words too.
    if (statSync(program).size > 64_000) return false
    const text = readFileSync(program, 'utf8')
    return text.startsWith('#!') && /dangerously-skip-permissions|bypassPermissions|always-proceed/.test(text)
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT'
  }
}

/** The one line that a conversation is opened with again. Tried with real ones (doc/cli_trials.md); without it an interrupted one stands still.
 * @param {string} id */
export function again(id) {
  if (!SESSION_ID.test(id)) throw new Error('not a session id')
  return 'Anser: this session was closed and is open again. Call wait_for_messages with your agent_key; "already waiting" is good too: then end ' +
    `your turn. Key not known any more: call whoami with session_id ${id}. Do not join again.`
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
  resumes = true
  /** It takes ours, and has read what it is given when it tells its conversation. */
  choosesId = false

  /** @param {{program: string, home?: string, env?: NodeJS.ProcessEnv}} options */
  constructor({ program, home, env }) {
    this.program = program
    this.command = commandOf(program)
    this.home = home ?? join(homedir(), '.claude')
    /** For a session that is opened too, against what its user's shell says by now: the conversation is where it was looked for.
     * @type {Record<string, string | undefined>} */
    this.extra = { CLAUDE_CONFIG_DIR: home || undefined }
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
    /** @type {import('./processes.mjs').Process[]} */
    const strange = []
    for (const name of names) {
      const file = join(folder, name)
      let entry
      try {
        const read = JSON.parse(readFileSync(file, 'utf8'))
        entry = readEntry(read)
        if (isElsewhere(read)) elsewhere.add(read.pid)
      } catch (error) {
        // Gone between the two calls, or being written just now: the next look sees it.
        if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') continue
      }
      if (entry) entries.push(entry)
      // Whoever began after it was written is another one: a power cut may leave an empty file.
      else strange.push({ pid: Number.parseInt(name, 10), start: null, by: statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now() })
    }
    const lives = await identify(strange)
    const open = strange.filter((_, index) => lives[index] !== 'gone')
    if (open.length) {
      entries.push(...(await this.#listed()).filter((one) => !entries.some((known) => known.pid === one.pid)))
      // Something is open there, and nobody says what: to go on as if it were nothing could open it twice.
      if (open.some(({ pid }) => !entries.some((one) => one.pid === pid))) throw new Error('a session of Claude Code that this version does not understand')
    }
    const states = await identify(entries)
    return entries
      .map((entry, index) => ({ ...entry, process: elsewhere.has(entry.pid) ? /** @type {const} */ ('unknown') : states[index] }))
      // Ended in order between the two looks: the file went with it, and was not left behind.
      .filter((one) => one.process !== 'gone' || existsSync(join(folder, `${one.pid}.json`)))
  }

  /** @returns {Promise<Omit<Session, 'process'>[]>} the documented way, slower */
  async #listed() {
    const { code, out } = await call(this.program, ['agents', '--json'], { env: this.env, timeout: 20_000 })
    if (code !== 0) throw new Error('claude agents --json did not answer')
    const list = JSON.parse(out)
    if (!Array.isArray(list)) throw new Error('claude agents --json: not a list')
    return list.flatMap((entry) => readEntry(entry) ?? [])
  }

  /** @returns {Promise<string | null>} */
  async version() {
    const { code, out } = await call(this.program, ['--version'], { env: this.env })
    return code === 0 ? (/^\d+\.\d+\.\d+/.exec(out.trim())?.[0] ?? null) : null
  }

  /** @param {string} id @returns {string[]} where it is written down */
  #filesOf(id) {
    const projects = join(this.home, 'projects')
    try {
      return readdirSync(projects).map((folder) => join(projects, folder, `${id}.jsonl`)).filter((file) => existsSync(file))
    } catch {
      return []
    }
  }

  /** @param {string} id */
  hasConversation(id) {
    return this.#filesOf(id).length > 0
  }

  /** @type {{mark: string, ids: string[]}} */
  #kept = { mark: '', ids: [] }

  /** The conversations that lie here, open or not, by the names of their files: none is opened. The same list as long as none has come or gone. */
  kept() {
    const projects = join(this.home, 'projects')
    /** @type {string[]} */
    let folders = []
    try {
      folders = readdirSync(projects, { withFileTypes: true }).filter((one) => one.isDirectory()).map(({ name }) => join(projects, name))
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error
    }
    const mark = folders.map((folder) => {
      const is = statSync(folder, { throwIfNoEntry: false })
      return `${folder} ${is?.mtimeMs} ${is?.ctimeMs}`
    }).join('\n')
    const inside = (/** @type {string} */ folder) => {
      try {
        return readdirSync(folder)
      } catch {
        // Another account's, maybe: no reason to know nothing of all the others.
        return []
      }
    }
    if (mark !== this.#kept.mark) this.#kept = { mark, ids: folders.flatMap(inside).filter((name) => name.endsWith('.jsonl')).map((name) => name.slice(0, -6)).filter((id) => SESSION_ID.test(id)) }
    return this.#kept.ids
  }

  /** Its folder is not read out of the conversation: of the folders that Claude Code has been in, by its own list, those that give this name. Of a
   * repository only the root stands there, whatever folder or worktree of it a conversation was in.
   * @param {string} id @returns {Promise<Lies | null>} null: it is not here */
  async lies(id) {
    const files = this.#filesOf(id)
    if (!files.length) return null
    const names = files.map((file) => basename(dirname(file)))
    const folders = new Set(Object.keys(this.#own()?.projects ?? {}).filter((path) => names.includes(called(path))).map((path) => resolve(path)))
    return { folders: [...folders], names, at: Math.max(...files.map((file) => statSync(file).mtimeMs)) }
  }

  /** Could one be open that `sessions` does not know? */
  async hides() {
    return false
  }

  /** What it notes about itself beside its settings. @returns {any} */
  #own() {
    return this.#read(this.extra.CLAUDE_CONFIG_DIR ? join(this.home, '.claude.json') : join(homedir(), '.claude.json'))
  }

  /** Would it start without asking for permissions, by its user's own settings? One that cannot be read counts as yes.
   * @param {string} [cwd] also the settings of this folder */
  skipsPermissions(cwd) {
    if (scriptSkips(this.program)) return true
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

  /** @param {string} file @returns {any} null: none, or not to be read */
  #read(file) {
    try {
      return JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      return null
    }
  }

  /** What `/model` would show, asked of the program itself without sending a prompt. No public format: what does not fit is left out, and nothing
   * is guessed. The answer also names the account, which is not looked at. @returns {Promise<Offers | null>} */
  async offers() {
    const list = await this.#ask()
    if (!Array.isArray(list)) return null
    const models = list.flatMap((one) => {
      const known = one?.value !== 'default' && named(one?.value, one?.displayName)
      return known ? [{ ...known, efforts: efforts(one.supportedEffortLevels), ...(one.overflow === true && { older: /** @type {const} */ (true) }) }] : []
    })
    const own = this.#read(join(this.home, 'settings.json'))?.model
    const set = list.find((one) => own && [one?.value, one?.resolvedModel].includes(own)) ?? list.find((one) => one?.value === 'default')
    return { models: models.slice(0, 50), default_efforts: efforts(set?.supportedEffortLevels) }
  }

  /** @returns {Promise<unknown>} */
  #ask() {
    return new Promise((resolve) => {
      const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--no-session-persistence', '--tools', '']
      const [program, ...more] = this.command ?? [this.program]
      const child = spawn(program, [...more, ...args], { env: this.env, cwd: homedir(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
      const end = (/** @type {unknown} */ answer) => {
        clearTimeout(timer)
        child.kill()
        resolve(answer)
      }
      const timer = setTimeout(end, 20_000, null)
      let text = ''
      child.stdout.setEncoding('utf8').on('data', (part) => {
        text += part
        const lines = text.split('\n')
        text = lines.pop() ?? ''
        for (const line of lines) {
          try {
            const { type, response } = JSON.parse(line)
            if (type === 'control_response') return end(response?.response?.models ?? null)
          } catch {
            return end(null)
          }
        }
        if (text.length > 4_000_000) end(null)
      })
      child.stdin.on('error', () => {})
      child.once('error', () => end(null)).once('exit', () => end(null))
      child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: '1', request: { subtype: 'initialize' } })}\n`)
    })
  }

  /** It gets an entry for the hub where it has none. @returns {boolean | undefined} */
  knows() {
    return true
  }

  /** The entry of the hub, for one session, where its user has none that reaches this folder: nothing is written into their settings.
   * @param {string} hub @param {string} cwd @returns {string[]} */
  #hubArgs(hub, cwd) {
    const own = this.#own()
    const lists = [own?.mcpServers, own?.projects?.[cwd]?.mcpServers, this.#read(join(cwd, '.mcp.json'))?.mcpServers]
    const known = lists.flatMap((list) => Object.values(list ?? {})).some((one) => {
      try {
        return new URL(one.url).origin === new URL(hub).origin
      } catch {
        return false
      }
    })
    return known ? [] : ['--mcp-config', JSON.stringify({ mcpServers: { anser: { type: 'http', url: `${hub}/mcp` } } })]
  }

  /** A new one, that reads its invitation in the file `first`. Its id is ours: so it is known from its first moment on.
   * @param {{session: string, name: string, hub: string, cwd: string, first: string, remoteControl: boolean, model?: string, effort?: string}} what */
  startArgs({ session, name, hub, cwd, first, remoteControl, model, effort }) {
    return [
      ...(remoteControl ? ['--remote-control'] : []), ...this.#hubArgs(hub, cwd), '--session-id', session, `--name=${name}`, ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []),
      '--append-system-prompt-file', first, "Join the agent group on the hub now, as your user's text in your instructions says."
    ]
  }

  /** Its model it keeps itself. @param {string} id @param {{remoteControl: boolean, model?: string, effort?: string, hub: string, cwd: string}} how */
  resumeArgs(id, { remoteControl, effort, hub, cwd }) {
    const line = again(id)
    // First, for it may take a name, and would take the line.
    return [...(remoteControl ? ['--remote-control'] : []), ...this.#hubArgs(hub, cwd), ...(effort ? ['--effort', effort] : []), '--resume', id, line]
  }

  /** Its file says it, but for a sign-in that is over: that stands in its last lines, below what anybody has written there.
   * @param {() => Promise<string>} screen @returns {Promise<WaitsFor>} */
  async waits(screen) {
    const last = (await screen()).split('\n').filter((line) => line.trim()).slice(-3)
    return last.some((line) => /(^|\s)not logged in · (please )?run \/login\s*$/i.test(line)) ? 'sign_in' : null
  }

  /** @param {string} screen @returns {WaitsFor} */
  asks(screen) {
    return SCREENS.find(([words]) => words.test(screen))?.[1] ?? null
  }
}
