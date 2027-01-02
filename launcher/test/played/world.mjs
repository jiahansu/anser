/** A computer of its own for one test: home, CLI, tmux server, hub. Nothing of the real ones is read or touched. */
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { ClaudeCode } from '../../lib/claude-code.mjs'
import { find } from '../../lib/find.mjs'
import { Home } from '../../lib/home.mjs'
import { Hub } from '../../lib/hub.mjs'
import { makeKey } from '../../lib/key.mjs'
import { Launcher } from '../../lib/launcher.mjs'
import { Tmux } from '../../lib/tmux.mjs'
import { PlayedHub } from './hub.mjs'

export const tmux = process.platform === 'win32' ? null : find('tmux')
export const TIMES = { look: 100, settle: 3000, watch: 30, late: 60_000, chance: () => 0, pace: 0.02 }

/** @template T @param {() => T} what @param {string} [hope] @returns {Promise<NonNullable<T>>} */
export async function until(what, hope = String(what), limit = 10_000) {
  const end = Date.now() + limit
  for (;;) {
    const now = what()
    if (now) return now
    if (Date.now() > end) throw new Error(`never came: ${typeof hope === 'function' ? hope() : hope}`)
    await sleep(20)
  }
}

export class World {
  #ends = []
  #children = new Set()

  /** @param {import('node:test').TestContext} t */
  static async make(t) {
    const world = new World()
    t.after(() => world.end())
    world.folder = realpathSync(mkdtempSync(join(tmpdir(), 'anser-')))
    process.env.ANSER_LAUNCHER_HOME = join(world.folder, 'l')
    world.claudeHome = join(world.folder, 'claude-home')
    mkdirSync(join(world.claudeHome, 'sessions'), { recursive: true })
    mkdirSync(join(world.claudeHome, 'projects', 'p'), { recursive: true })
    world.program = join(world.folder, 'claude.mjs')
    copyFileSync(new URL('claude.mjs', import.meta.url), world.program)
    chmodSync(world.program, 0o755)
    world.hub = await new PlayedHub().open()
    world.home = new Home(world.hub.address)
    world.home.keepKey(makeKey())
    world.set({ clis: { 'claude-code': { program: world.program } } })
    return world
  }

  set(settings) {
    this.home.keep({ ...this.home.settings(), ...settings })
  }

  behave(how) {
    writeFileSync(join(this.claudeHome, 'behave.json'), JSON.stringify(how))
  }

  project(name) {
    const folder = join(this.folder, name)
    mkdirSync(folder, { recursive: true })
    return folder
  }

  /** As if its user had opened it in a terminal. @returns {Promise<{session: string, cwd: string, pid: number, kill: (signal: NodeJS.Signals) => Promise<void>}>} */
  async openByHand(name, session = randomUUID()) {
    const cwd = this.project(name)
    writeFileSync(join(this.claudeHome, 'projects', 'p', `${session}.jsonl`), '{}\n')
    const child = spawn(process.execPath, [this.program, '--resume', session], { cwd, env: { ...process.env, CLAUDE_CONFIG_DIR: this.claudeHome }, stdio: 'ignore' })
    this.#children.add(child)
    const gone = new Promise((done) => child.once('exit', done))
    await until(() => existsSync(this.file(child.pid)), 'the session file')
    return { session, cwd, pid: child.pid, kill: async (signal) => { child.kill(signal); await gone } }
  }

  file(pid) {
    return join(this.claudeHome, 'sessions', `${pid}.json`)
  }

  /** @param {number} pid @param {object} now */
  change(pid, now) {
    writeFileSync(this.file(pid), JSON.stringify({ ...JSON.parse(readFileSync(this.file(pid), 'utf8')), ...now }))
  }

  sessions() {
    return readdirSync(join(this.claudeHome, 'sessions')).map((name) => JSON.parse(readFileSync(join(this.claudeHome, 'sessions', name), 'utf8')))
  }

  /** The living process of this conversation, if there is one. @param {string} session @returns {number | undefined} */
  pidOf(session) {
    return this.sessions().find(({ pid, sessionId }) => {
      if (sessionId !== session) return false
      try {
        return process.kill(pid, 0)
      } catch {
        return false
      }
    })?.pid
  }

  /** How the CLI was started, by whom ever. */
  calls() {
    const file = join(this.claudeHome, 'calls.jsonl')
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
  }

  /** Those of the launcher. */
  opened() {
    return this.calls().filter((one) => one.args.at(-1).startsWith('Anser:'))
  }

  env() {
    return { PATH: [dirname(process.execPath), process.env.PATH].join(delimiter), HOME: this.folder, LANG: 'en_US.UTF-8' }
  }

  place(program = tmux ?? '') {
    return new Tmux({ program, socket: this.home.socket, settings: this.home.path('tmux.conf'), env: this.env() })
  }

  /** A launcher at work. `end()` is a crash or a reboot: it goes without a word. */
  launcher(times = {}, { program = tmux ?? '' } = {}) {
    const end = new AbortController()
    const env = this.env()
    const log = []
    const launcher = new Launcher({
      home: this.home,
      hub: new Hub(this.home.hub, this.home.key(), end.signal),
      clis: [new ClaudeCode({ program: this.program, home: this.claudeHome, env })],
      place: this.place(program),
      version: '1.0.0',
      log: (line) => log.push(line),
      times: { ...TIMES, ...times }
    })
    const done = launcher.work(end.signal)
    const stop = async () => {
      end.abort()
      return done
    }
    this.#ends.push(stop)
    return { launcher, log, done, end: stop }
  }

  tmux(...args) {
    return execFileSync(tmux, ['-S', this.home.socket, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  }

  async end() {
    for (const stop of this.#ends) await stop().catch(() => {})
    for (const child of this.#children) child.kill('SIGKILL')
    try {
      if (tmux) this.tmux('kill-server')
    } catch {
      // None was started.
    }
    await this.hub.close()
    rmSync(this.folder, { recursive: true, force: true })
  }
}
