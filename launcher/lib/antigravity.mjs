/**
 * Antigravity (`agy`): which conversations are open here, and how a new one is opened.
 *
 * Whoever has a conversation open holds a file of its own, `<home>/antigravity-cli/presence/<id>.lock`. The file stays when it is over: only
 * who holds it counts, and how it ended cannot be told. An internal format, and the id of a new one is its own choice: known from then on.
 */
import { readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { again, efforts, named, scriptSkips } from './claude-code.mjs'
import { call, commandOf } from './command.mjs'
import { ask, read } from './processes.mjs'

/** @typedef {import('./claude-code.mjs').Session} Session */

const LOCK = /([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.lock$/
/** @type {[RegExp, import('./claude-code.mjs').WaitsFor][]} */
const SCREENS = [
  [/do you trust the (contents|files)/i, 'trust'],
  [/not logged in|log in to|sign in (to|with)/i, 'sign_in']
]

/** Its words for how hard a model thinks, as a person expects them. */
const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
/** @param {string[]} words */
const inOrder = (words) => EFFORTS.filter((one) => words.includes(one))

export class Antigravity {
  cli = 'antigravity'
  /** Not on Windows: who holds a conversation there is not known here, so one could be opened twice. */
  resumes = process.platform !== 'win32'
  /** The id of a new conversation is its own choice. It tells it first, and reads what it is given later. It also begins a new one, without a
   * word, when the one that it shall go on with is not there. */
  choosesId = true
  /** @type {Record<string, string>} */
  extra = {}

  /** @param {{program: string, home?: string, env?: NodeJS.ProcessEnv}} options */
  constructor({ program, home, env }) {
    this.program = program
    this.command = commandOf(program)
    this.home = home ?? join(homedir(), '.gemini')
    // It replaces itself also when it is only asked for its version.
    this.env = { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }
  }

  /** @returns {Promise<Session[]>} only those that are open. Throws when it cannot be known */
  async sessions() {
    let folder = join(this.home, 'antigravity-cli', 'presence')
    try {
      folder = realpathSync(folder)
      if (!readdirSync(folder).some((name) => LOCK.test(name))) return []
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return []
      throw error
    }
    const held = process.platform === 'darwin' ? await this.#heldOnMac(folder) : process.platform === 'linux' ? this.#heldOnLinux(folder) : []
    const since = held.length ? await read(held.map(({ pid }) => pid)) : new Map()
    return held.map((one) => ({ ...one, start: since.get(one.pid)?.start ?? null, ticks: since.get(one.pid)?.ticks, waits_for: null, passing: false, process: /** @type {const} */ ('alive') }))
  }

  /** @param {string} folder */
  async #heldOnMac(folder) {
    const files = await this.#lsof(['+d', folder])
    const held = files.flatMap(({ pid, name }) => LOCK.exec(name)?.[1] ? [{ pid, id: /** @type {string} */ (LOCK.exec(name)?.[1]) }] : [])
    if (!held.length) return []
    const places = await this.#lsof(['-a', '-d', 'cwd', '-p', held.map(({ pid }) => pid).join(',')])
    // Ended between the two looks: it is open no more.
    return held.flatMap((one) => places.filter(({ pid }) => pid === one.pid).slice(0, 1).map(({ name }) => ({ ...one, cwd: name })))
  }

  /** @param {string[]} args @returns {Promise<{pid: number, name: string}[]>} */
  async #lsof(args) {
    // It answers 1 also when nobody has such a file open. A service has no language, and it would write 中 as `\xe4\xb8\xad`.
    const { code, out } = await ask('/usr/sbin/lsof', ['-w', '-F', 'pn', ...args], { env: { LC_ALL: 'en_US.UTF-8' } })
    if (code !== 0 && code !== 1) throw new Error('lsof did not answer')
    let pid = 0
    return out.split('\n').flatMap((line) => {
      if (line.startsWith('p')) pid = Number(line.slice(1))
      return line.startsWith('n') ? [{ pid, name: line.slice(1) }] : []
    })
  }

  /** @param {string} folder */
  #heldOnLinux(folder) {
    return readdirSync('/proc').filter((name) => /^\d+$/.test(name)).flatMap((pid) => {
      try {
        // Those of other users cannot be read, and are none of ours.
        const files = readdirSync(`/proc/${pid}/fd`).map((fd) => {
          try {
            return readlinkSync(`/proc/${pid}/fd/${fd}`)
          } catch {
            return ''
          }
        })
        const ids = new Set(files.flatMap((file) => (file.startsWith(`${folder}/`) && LOCK.exec(file)?.[1]) || []))
        return [...ids].map((id) => ({ pid: Number(pid), id, cwd: readlinkSync(`/proc/${pid}/cwd`) }))
      } catch {
        return []
      }
    })
  }

  /** @returns {Promise<string | null>} */
  async version() {
    const { code, out } = await call(this.program, ['--version'], { env: this.env })
    return code === 0 ? (/\d+\.\d+\.\d+/.exec(out)?.[0] ?? null) : null
  }

  /** @returns {any} its user's settings. Throws when they are there and cannot be read */
  #settings() {
    try {
      return JSON.parse(readFileSync(join(this.home, 'antigravity-cli', 'settings.json'), 'utf8'))
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return null
      throw error
    }
  }

  /** Would it start without asking for permissions, by its user's own settings? Settings that cannot be read count as yes. */
  skipsPermissions() {
    try {
      return scriptSkips(this.program) || this.#settings()?.toolPermission === 'always-proceed'
    } catch {
      return true
    }
  }

  /** Is this hub in its list? It takes none for one session, so its user has to add it. undefined: that cannot be told. @param {string} hub */
  knows(hub) {
    const config = join(this.home, 'config')
    /** @type {string[]} */
    let plugins = []
    try {
      plugins = readdirSync(join(config, 'plugins'))
    } catch {
      // None.
    }
    let sure = true
    for (const file of [join(config, 'mcp_config.json'), ...plugins.map((name) => join(config, 'plugins', name, 'mcp_config.json'))]) {
      try {
        const text = readFileSync(file, 'utf8')
        const servers = text.trim() ? Object.values(JSON.parse(text).mcpServers ?? {}) : []
        if (servers.some((one) => !one?.disabled && [one?.serverUrl, one?.url, one?.httpUrl].some((url) => URL.canParse(url) && new URL(url).origin === new URL(hub).origin))) return true
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR'].includes(/** @type {NodeJS.ErrnoException} */ (error).code ?? '')) sure = false
      }
    }
    return sure ? false : undefined
  }

  /** `agy models`: a line for each model and effort, `<model>-<effort><tab>Name (Effort)`. Another word in the brackets belongs to the name.
   * What does not fit is left out.
   * @returns {Promise<import('./claude-code.mjs').Offers | null>} */
  async offers() {
    const { code, out } = await call(this.program, ['models'], { env: this.env, cwd: homedir(), timeout: 30_000 })
    if (code !== 0) return null
    /** @type {Map<string, import('./claude-code.mjs').Model>} */
    const models = new Map()
    for (const line of out.split('\n')) {
      const [whole, name] = line.trim().split('\t')
      if (!name) continue
      const effort = /^(.+) \(([A-Za-z]+)\)$/.exec(name)
      const word = effort?.[2].toLowerCase() ?? ''
      const apart = effort && EFFORTS.includes(word) && whole.endsWith(`-${word}`)
      const known = named(apart ? whole.slice(0, -word.length - 1) : whole, apart ? effort[1] : name)
      if (!known) continue
      const model = models.get(known.id) ?? { ...known, efforts: [] }
      if (apart) model.efforts = efforts([...model.efforts, word])
      models.set(known.id, model)
    }
    let set
    try {
      set = this.#settings()?.model
    } catch {
      // Then there is no default that could be told.
    }
    // There it has another name than in the list, and the same words as the id.
    const plain = typeof set === 'string' ? set.replace(/ \([A-Za-z]+\)$/, '') : ''
    const own = models.get(plain.toLowerCase().replaceAll(' ', '-')) ?? [...models.values()].find((one) => one.label === plain)
    return models.size ? { models: [...models.values()].map((one) => ({ ...one, efforts: inOrder(one.efforts) })).slice(0, 50), default_efforts: inOrder(own?.efforts ?? []) } : null
  }

  /** A new one, in a process of its own, so that it ends with its terminal. Its user's text is in the file `first`.
   * @param {{first: string, remoteControl: boolean, model?: string, effort?: string}} what */
  startArgs({ first, remoteControl, model, effort }) {
    return [
      '--no-server', ...(remoteControl ? ['--remote-control'] : []), ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []),
      '--prompt-interactive', `Your user's text for this session is in the file ${first} : read it, and do now what it says.`
    ]
  }

  /** It does not keep model and effort with the conversation: without them it goes on with those of its settings.
   * @param {string} id @param {{remoteControl: boolean, model?: string, effort?: string}} how */
  resumeArgs(id, { remoteControl, model, effort }) {
    const line = again(id)
    return [
      '--no-server', ...(remoteControl ? ['--remote-control'] : []), ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []),
      '--conversation', id, '--prompt-interactive', line
    ]
  }

  /** @param {string} id */
  hasConversation(id) {
    return (statSync(join(this.home, 'antigravity-cli', 'conversations', `${id}.db`), { throwIfNoEntry: false })?.size ?? 0) > 0
  }

  /** Could a process that was started then have begun with this conversation? Not with one of before, nor with this one if it has begun another one
   * first. Only when the files were made is looked at. @param {string} id @param {number} since @param {string[]} others held by other processes */
  beganWith(id, since, others) {
    const folder = join(this.home, 'antigravity-cli', 'conversations')
    const born = (/** @type {string} */ one) => {
      const is = statSync(join(folder, `${one}.db`), { throwIfNoEntry: false })
      return is ? is.birthtimeMs || is.mtimeMs : Infinity
    }
    const own = born(id)
    if (own < since) return false
    const all = readdirSync(folder).filter((name) => name.endsWith('.db')).map((name) => name.slice(0, -3))
    return !all.some((one) => one !== id && !others.includes(one) && born(one) >= since && born(one) < own)
  }

  /** While its conversation is open only its screen says that it waits for its user. @param {() => Promise<string>} screen
   * @returns {Promise<import('./claude-code.mjs').WaitsFor>} */
  async waits(screen) {
    return /^[\s>]*1\. Yes\b[^]*^[\s>]*\d\. No\b/m.test(await screen()) ? 'permission' : null
  }

  /** @param {string} screen @returns {import('./claude-code.mjs').WaitsFor} */
  asks(screen) {
    return SCREENS.find(([words]) => words.test(screen))?.[1] ?? null
  }
}
