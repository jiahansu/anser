/** Folders, as the hub may know them: an id that tells nothing, and the last two names. A path never leaves this computer. */
import { fork } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { readJson, writeJson } from './files.mjs'
import { node } from './install.mjs'
import { look } from './look.mjs'

const MOST = 200
/** A look into each folder: seldom, for it may be a slow one. */
const KEEP_MS = 5 * 60_000
/** How long it is waited for. After that it goes on by itself: while macOS asks its user, a second one would only ask once more. */
const LIMIT_MS = 10_000
/** Whether folders are there is waited for no longer. */
const THERE_MS = 2000

/** @typedef {{id: string, label: string, path: string}} Folder */
/** @typedef {{real: string, code: string, inside: string[]}} Seen `code`: empty, or why it cannot be read; `SLOW`: no answer yet */

/** The same way to every folder, for links and capitals can name one in many. Only where its user sits and waits. @param {string} path
 * @returns {string} itself where it is not there */
export function real(path) {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

const home = real(homedir())

/** `works/shop`; only `shop` where it lies right in the home folder. @param {string} path */
export function labelOf(path) {
  // Its own name is that of the account.
  if (path === home) return '~'
  const above = dirname(path)
  return above === path || above === dirname(above) || above === home ? basename(path) || path : `${basename(above)}/${basename(path)}`
}

export class Folders {
  /** What was seen last. @type {Map<string, Seen & {at: number}>} */
  #seen = new Map()
  /** @type {Map<string, Promise<Seen>>} */
  #under = new Map()
  /** @type {Set<import('node:child_process').ChildProcess>} */
  #lookers = new Set()

  /** `news`: a look that nobody waited for has brought something. @param {{path: (name: string) => string}} home @param {{limit?: number, news?: () => void}} [how] */
  constructor(home, { limit = LIMIT_MS, news = () => {} } = {}) {
    this.limit = limit
    this.news = news
    /** Of this computer alone, and not its key, which the hub sees with every call: else it could try out paths. @type {{secret: string}} */
    let { secret } = readJson(home.path('secret.json'), { secret: '' })
    if (!secret) writeJson(home.path('secret.json'), { secret: (secret = randomBytes(32).toString('base64url')) })
    this.secret = secret
  }

  /** One look for each of them, all in one process. @param {string[]} paths @returns {Promise<Seen>[]} */
  #look(paths) {
    const fresh = [...new Set(paths)].filter((path) => !this.#under.has(path))
    if (fresh.length) {
      /** @type {Map<string, (seen: Seen) => void>} */
      const open = new Map()
      for (const path of fresh) {
        this.#under.set(path, new Promise((resolve) => open.set(path, resolve)).then((/** @type {Seen} */ seen) => {
          const before = this.#seen.get(path)
          this.#seen.set(path, { ...seen, at: Date.now() })
          this.#under.delete(path)
          if (JSON.stringify({ ...before, at: 0 }) !== JSON.stringify({ ...seen, at: 0 })) this.news()
          return seen
        }))
      }
      const looker = fork(fileURLToPath(new URL('look.mjs', import.meta.url)), ['folders'], {
        execPath: node(), execArgv: [], cwd: homedir(), stdio: 'ignore', windowsHide: true, env: { ...process.env, UV_THREADPOOL_SIZE: '64' }
      })
      this.#lookers.add(looker)
      const done = (/** @type {{path: string} & Seen} */ { path, real: where, code, inside }) => {
        open.get(path)?.({ real: where, code, inside })
        open.delete(path)
        if (!open.size) looker.kill('SIGKILL')
      }
      // It could not be started, or fell over: looked at from here, for better that than not at all.
      const end = () => {
        this.#lookers.delete(looker)
        if (!this.#ended) for (const path of open.keys()) void look(path).then(done)
      }
      looker.on('message', done).once('error', end).once('exit', end)
      // Nothing waits for it at the end.
      looker.unref()
      looker.channel?.unref()
      for (const path of fresh) looker.send({ path }, () => {})
    }
    return paths.map((path) => /** @type {Promise<Seen>} */ (this.#under.get(path)))
  }
  #ended = false

  /** @param {string} path @returns {Promise<Seen>} how it is now, or that it does not say */
  async now(path) {
    /** @type {NodeJS.Timeout | undefined} */
    let timer
    const late = new Promise((resolve) => (timer = setTimeout(resolve, this.limit, { real: path, code: 'SLOW', inside: [] })))
    const seen = await Promise.race([this.#look([path])[0], /** @type {Promise<Seen>} */ (late)])
    clearTimeout(timer)
    return seen
  }

  /** Whether each of them was there, by the last answer. @type {Map<string, boolean>} */
  #there = new Map()
  /** @type {Promise<void> | null} */
  #asking = null
  stat = stat

  /** Are they there? Not read, and one after the other: a drive that is gone holds up one thread, and not all that there are.
   * @param {string[]} paths @returns {Promise<Map<string, boolean>>} one that is missing here has not answered */
  async there(paths) {
    this.#asking ??= (async () => {
      this.#there = new Map()
      for (const path of new Set(paths)) this.#there.set(path, await this.stat(path).then(() => true, ({ code }) => code !== 'ENOENT' && code !== 'ENOTDIR'))
    })().finally(() => (this.#asking = null))
    await Promise.race([this.#asking, sleep(THERE_MS, undefined, { ref: false })])
    return this.#there
  }

  /** Looked at soon, and nobody waits. @param {string[]} paths */
  meet(paths) {
    const old = paths.filter((path) => Date.now() - (this.#seen.get(path)?.at ?? 0) > KEEP_MS)
    if (old.length) this.#look(old)
  }

  end() {
    this.#ended = true
    for (const one of this.#lookers) one.kill('SIGKILL')
  }

  /** @param {string} path @returns {Folder} by where it lies, as far as that was seen */
  one(path) {
    return this.#named(this.#seen.get(path)?.real ?? path)
  }

  /** @param {string} where @returns {Folder} */
  #named(where) {
    return { id: `f-${createHmac('sha256', this.secret).update(where).digest('hex').slice(0, 20)}`, label: labelOf(where), path: where }
  }

  /** What was allowed, as it was at the last look: first the folders that its user has named, then those right in them.
   * @param {{path: string}[]} allowed @returns {Folder[]} */
  every(allowed) {
    this.meet(allowed.map(({ path }) => path))
    const seen = allowed.map(({ path }) => this.#seen.get(path)).filter((one) => one && !one.code).map((one) => /** @type {Seen} */ (one))
    const all = [...seen.map((one) => one.real), ...seen.flatMap((one) => one.inside.map((name) => join(one.real, name)))]
    return [...new Set(all)].map((one) => this.#named(one))
  }

  /** As many of them as the hub takes. @param {{path: string}[]} allowed @returns {{folders: Folder[], more: boolean}} */
  all(allowed) {
    const all = this.every(allowed)
    return { folders: all.slice(0, MOST), more: all.length > MOST }
  }

  /** Is it one of them, by where it really lies now? @param {{path: string}[]} allowed @param {string} path @returns {Promise<boolean>} */
  async reaches(allowed, path) {
    const [{ real: where }, ...above] = await Promise.all([path, ...allowed.map((one) => one.path)].map((one) => this.now(one)))
    return above.some((one) => !one.code && [where, dirname(where)].includes(one.real))
  }
}
