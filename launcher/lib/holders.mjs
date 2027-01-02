/** Where the agents live on Windows: a process for each (lib/holder.mjs), which goes on without the launcher. The same five calls as lib/tmux.mjs.
 * ANSER_LAUNCHER_TERMINALS=own: the same on another system, to try it there. */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { release } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { t } from './language.mjs'
import { identify, isThere } from './processes.mjs'
import { node } from './install.mjs'
import { packages, takePackages } from './packages.mjs'
import { forWindows } from './service.mjs'

const windows = process.platform === 'win32'
const here = dirname(dirname(fileURLToPath(import.meta.url)))
/** The first Windows whose own terminal can be held without a window. */
const OLDEST = 18309
const LIMIT_MS = 20_000
/** What a program may have left switched on: another screen, the mouse, pasting in brackets, other keys, no cursor. */
const PLAIN = '\x1b[?1049l\x1b[?1l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1006l\x1b[?2004l\x1b[?2026l\x1b[<u\x1b[>4m\x1b[?25h\x1b[0m\r\n'

/** @typedef {{name: string, run: string, pid: number, holder: import('./processes.mjs').Process, pipe: string, word: string}} Held */

/** Does anybody hold this pipe? Its name was made up for one holder, so that is then the one. @param {string} pipe @returns {Promise<boolean>} */
const isHeld = (pipe) =>
  new Promise((resolve) => {
    const socket = connect(pipe)
    const say = (/** @type {boolean} */ is) => {
      socket.destroy()
      resolve(is)
    }
    socket.setTimeout(3000, () => say(true)).once('connect', () => say(true))
      .on('error', (error) => say(!['ENOENT', 'ECONNREFUSED'].includes(/** @type {NodeJS.ErrnoException} */ (error).code ?? '')))
  })

export class Holders {
  /** @param {{folder: string, copies: string, limit?: number}} where `folder`: a file for each terminal; `copies`: what they run from */
  constructor({ folder, copies, limit = LIMIT_MS }) {
    this.folder = folder
    this.copies = copies
    this.limit = limit
  }

  isThere() {
    return !windows || Number(release().split('.')[2]) >= OLDEST
  }

  async version() {
    return { version: release(), old: !this.isThere() }
  }

  /** What runs cannot be replaced on Windows: an update would fail on it. So it is a copy, one for each version. */
  #program() {
    if (!windows) return join(here, 'lib', 'holder.mjs')
    const own = readFileSync(join(here, 'lib', 'holder.mjs'))
    const hash = createHash('sha256').update(own)
    for (const name of packages) hash.update(readFileSync(join(here, 'node_modules', name, 'package.json')))
    const to = join(this.copies, hash.digest('hex').slice(0, 12))
    if (!existsSync(to)) {
      const fresh = `${to}.${process.pid}`
      rmSync(fresh, { recursive: true, force: true })
      mkdirSync(fresh, { recursive: true })
      takePackages(here, fresh)
      cpSync(join(here, 'lib', 'holder.mjs'), join(fresh, 'holder.mjs'))
      try {
        renameSync(fresh, to)
      } catch (error) {
        rmSync(fresh, { recursive: true, force: true })
        if (!existsSync(to)) throw error
      }
      this.#clear(to)
    }
    return join(to, 'holder.mjs')
  }

  /** Those of other versions, as far as nothing runs from them. @param {string} [but] */
  #clear(but) {
    for (const name of existsSync(this.copies) ? readdirSync(this.copies) : []) {
      const old = join(this.copies, name)
      if (old === but) continue
      try {
        // This one is refused while it is in use: then all of it stays.
        for (const kind of ['x64', 'arm64']) rmSync(join(old, 'node_modules', 'node-pty', 'prebuilds', `win32-${kind}`, 'conpty.node'), { force: true })
        rmSync(old, { recursive: true, force: true })
      } catch {
        // Next time.
      }
    }
  }

  /** @param {{name: string, run: string, cwd: string, command: string[], env?: NodeJS.ProcessEnv}} what @returns {Promise<{pid: number, pane: string}>} */
  open({ name, run, cwd, command, env = process.env }) {
    mkdirSync(this.folder, { recursive: true, mode: 0o700 })
    const program = this.#program()
    return new Promise((resolve, reject) => {
      // By itself: it lives on when this process ends, and has no window.
      const child = spawn(node(), [program], { cwd: this.folder, detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
      const done = (/** @type {{pid?: number, error?: string}} */ { pid, error }) => {
        clearTimeout(timer)
        if (child.connected) child.disconnect()
        child.unref()
        if (pid) resolve({ pid, pane: run })
        else reject(new Error(`no terminal: ${error}`))
      }
      const timer = setTimeout(done, LIMIT_MS, { error: 'no answer' })
      child.once('message', done).once('error', (error) => done({ error: error.message })).once('exit', (code) => done({ error: `it ended with ${code}` }))
      const line = windows ? command.slice(1).map(forWindows).join(' ') : undefined
      child.send({ file: join(this.folder, `${run}.json`), name, run, cwd, command, line, env, cols: 200, rows: 50 }, () => {})
    })
  }

  /** One whose program has ended is only about to go. @returns {Promise<Held[]>} */
  async #held() {
    const held = (existsSync(this.folder) ? readdirSync(this.folder) : []).filter((name) => name.endsWith('.json')).flatMap((name) => {
      try {
        return [{ file: join(this.folder, name), .../** @type {Held} */ (JSON.parse(readFileSync(join(this.folder, name), 'utf8'))) }]
      } catch {
        // It has just ended.
        return []
      }
    })
    const states = held.length ? await identify(held.map(({ holder }) => holder)) : []
    const there = await Promise.all(held.map(({ pipe }, index) => (states[index] === 'unknown' ? isHeld(pipe) : states[index] === 'alive')))
    return held.filter((one, index) => (there[index] ? isThere(one.pid) : rmSync(one.file, { force: true })))
  }

  /** @returns {Promise<{name: string, run: string, pid: number, pane: string}[]>} */
  async list() {
    return (await this.#held()).map(({ name, run, pid }) => ({ name, run, pid, pane: run }))
  }

  /** @param {(one: Held) => boolean} which @param {object} what @returns {Promise<import('node:net').Socket | null>} */
  async #asked(which, what) {
    const one = (await this.#held()).find(which)
    if (!one) return null
    const socket = connect(one.pipe).setEncoding('utf8')
    socket.write(`${JSON.stringify({ word: one.word, ...what })}\n`)
    return socket
  }

  /** @param {string} pane @param {string} what @returns {Promise<string>} */
  async #answer(pane, what) {
    const socket = await this.#asked(({ run }) => run === pane, { do: what })
    if (!socket) return ''
    return new Promise((resolve, reject) => {
      let text = ''
      socket.setTimeout(this.limit, () => socket.destroy(new Error(t('terminal.silent'))))
      socket.on('data', (part) => (text += part)).once('end', () => resolve(text)).once('error', reject).once('close', () => reject(new Error(t('terminal.gone'))))
    })
  }

  /** @param {string} pane */
  screen(pane) {
    return this.#answer(pane, 'screen')
  }

  /** One that does not answer is ended by its number: whoever asks has looked whose it is. @param {string} pane */
  async close(pane) {
    try {
      await this.#answer(pane, 'end')
    } catch {
      for (const { pid, holder } of (await this.#held()).filter(({ run }) => run === pane)) {
        // 0 would be this very process and all around it.
        for (const one of [pid, holder.pid].filter((each) => each > 0 && isThere(each))) process.kill(one, 'SIGKILL')
      }
    }
  }

  /** Into the terminal of whoever asks, until they leave it (Ctrl-b d, as in tmux) or it ends. @param {string} name @returns {Promise<number>} */
  async show(name) {
    const { stdin, stdout } = process
    const size = () => ({ cols: stdout.columns, rows: stdout.rows })
    if (!stdin.isTTY || !stdout.isTTY) throw new Error(t('open.no_terminal'))
    const socket = await this.#asked((one) => one.name === name, { do: 'show', ...size() })
    if (!socket) return 1
    const say = (/** @type {object} */ what) => socket.write(`${JSON.stringify(what)}\n`)
    let waits = false
    const typed = (/** @type {string} */ text) => {
      let send = ''
      // Ctrl-b, where the program has asked for keys of the longer kind.
      for (const key of text.replace(/\x1b\[(?:98;5u|27;5;98~)/g, '\x02')) {
        if (waits && key === 'd') return socket.end()
        if (!waits && key === '\x02') waits = true
        else {
          send += waits && key !== '\x02' ? `\x02${key}` : key
          waits = false
        }
      }
      if (send) say({ in: send })
    }
    const sized = () => say(size())
    stdin.setRawMode(true).setEncoding('utf8').on('data', typed).resume()
    stdout.on('resize', sized)
    let shown = false
    let why = t('open.nothing_said')
    await new Promise((resolve) => {
      socket.on('data', (part) => {
        shown = true
        stdout.write(part)
      }).on('error', (error) => (why = error.message)).once('close', resolve)
    })
    stdout.off('resize', sized)
    stdin.off('data', typed).setRawMode(false).pause()
    // EPERM: it was opened by a launcher with the rights of an administrator.
    if (!shown) throw new Error([t('open.silent', { name, why }), ...(/EPERM|EACCES/.test(why) ? [t('open.administrator')] : [])].join(t('between.sentences')))
    stdout.write(PLAIN)
    return 0
  }
}
