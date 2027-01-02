/** A computer of its own for one test: home, CLI, tmux server, hub. Nothing of the real ones is read or touched. */
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join, relative } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Antigravity } from '../../lib/antigravity.mjs'
import { ClaudeCode } from '../../lib/claude-code.mjs'
import { Environment } from '../../lib/environment.mjs'
import { readJson } from '../../lib/files.mjs'
import { find } from '../../lib/find.mjs'
import { Home } from '../../lib/home.mjs'
import { Hub } from '../../lib/hub.mjs'
import { makeKey } from '../../lib/key.mjs'
import { Launcher } from '../../lib/launcher.mjs'
import { own, placeOf } from '../../lib/place.mjs'
import { commandLines, isThere } from '../../lib/processes.mjs'
import { Tmux } from '../../lib/tmux.mjs'
import { PlayedHub } from './hub.mjs'

const windows = process.platform === 'win32'
/** Not where it has terminals of its own: then tests of tmux itself are left out. */
export const tmux = own ? null : find('tmux')
/** Why nothing can be opened here. */
export const none = !own && !tmux && 'no tmux here'
/** Why a test is left out. */
export const unix = { skip: windows ? 'shells and pipes of other systems' : none }
export const ofTmux = { skip: !tmux && 'of tmux alone' }
export const ofAgy = { skip: windows ? 'Antigravity is not opened there' : none }
// npm leaves it so where no script of a package may run.
if (own && process.platform === 'darwin') chmodSync(new URL(`../../node_modules/node-pty/prebuilds/darwin-${process.arch}/spawn-helper`, import.meta.url), 0o755)
export const TIMES = { look: 100, settle: 3000, again: 500, watch: 50, refused: 3000, late: 60_000, between: 20, chance: () => 0, pace: 0.02 }

export const PROGRAM = fileURLToPath(new URL('../../anser-launcher.mjs', import.meta.url))

/** Without the PATH, which Windows writes in another way: two of them would go on. */
const ours = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PATH'))

/** Nothing of whoever runs the tests is looked at. @param {World} world @returns {NodeJS.ProcessEnv} */
export const commandEnv = (world) => ({
  ...ours(), HOME: world.folder, USERPROFILE: world.folder, ANSER_LAUNCHER_HOME: join(world.folder, 'l'), ANSER_LAUNCHER_LANGUAGE: 'en', CLAUDE_CONFIG_DIR: world.claudeHome, XDG_CONFIG_HOME: '', XDG_DATA_HOME: '',
  PATH: [world.bin(), dirname(process.execPath), ...(tmux ? [dirname(tmux)] : []), process.env.PATH].join(delimiter)
})

/** A command of the program, without a terminal. @param {World} world @param {string[]} args @param {string} [input] @param {Record<string, string>} [more] */
export function command(world, args, input, more = {}) {
  const child = spawn(process.execPath, [PROGRAM, ...args], { env: { ...commandEnv(world), ...more }, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => (out += part))
  child.stdin.end(input)
  return { child, out: () => out, done: new Promise((done) => child.once('close', done)) }
}

/** A program as npm installs one on Windows. @param {string} name @param {string} script @param {string} folder @returns {string} */
export function shim(name, script, folder) {
  const file = join(folder, `${name}.cmd`)
  const lines = [
    '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '', 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (',
    '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '', `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${relative(folder, script)}" %*`, ''
  ]
  writeFileSync(file, lines.join('\r\n'))
  return file
}

/** @template T @param {() => T | Promise<T>} what @param {string} [hope] @returns {Promise<NonNullable<T>>} */
export async function until(what, hope = String(what), limit = windows ? 45_000 : 25_000) {
  const end = Date.now() + limit
  for (;;) {
    // A promise alone would be taken for a yes.
    const now = await what()
    if (now) return now
    if (Date.now() > end) throw new Error(`never came: ${typeof hope === 'function' ? hope() : hope}${[...worlds].map((world) => world.told()).join('')}`)
    await sleep(20)
  }
}

/** Those of the test that runs: what is missing is asked of them, for it may have happened on another computer. @type {Set<World>} */
const worlds = new Set()

export class World {
  /** What its launchers ask of the terminals and the CLI, as it goes: [what, when it began, when it was over, how]. @type {[string, number, number?, string?][]} */
  #steps = []
  /** @type {{launcher: Launcher, log: string[]}[]} */
  #launchers = []
  #ends = []
  /** When each began that was ended here, by its number. @type {Map<number, number>} */
  #ended = new Map()
  #children = new Set()
  /** @type {{hub: PlayedHub, home: Home}[]} */
  #others = []

  /** @param {import('node:test').TestContext} t */
  static async make(t) {
    const world = new World()
    worlds.add(world)
    t.after(() => world.end().finally(() => worlds.delete(world)))
    world.folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'anser-')))
    process.env.ANSER_LAUNCHER_HOME = join(world.folder, 'l')
    world.claudeHome = join(world.folder, 'claude-home')
    mkdirSync(join(world.claudeHome, 'sessions'), { recursive: true })
    mkdirSync(join(world.claudeHome, 'projects', 'p'), { recursive: true })
    world.script = join(world.folder, 'claude.mjs')
    copyFileSync(new URL('claude.mjs', import.meta.url), world.script)
    chmodSync(world.script, 0o755)
    world.program = windows ? shim('claude', world.script, world.folder) : world.script
    world.hub = await new PlayedHub().open()
    world.home = new Home(world.hub.address)
    world.home.keepKey(makeKey())
    world.set({ clis: { 'claude-code': { program: world.program } } })
    return world
  }

  /** What runs on the played computer, as far as it is asked. @type {() => Promise<[number, string[]][]>} */
  running = async () => []

  /** A conversation that was closed before anybody looked. @param {string} name of its folder @param {string} [session] */
  closed(name, session = randomUUID()) {
    const cwd = this.project(name)
    const folder = join(this.claudeHome, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, `${session}.jsonl`), '{}\n')
    const file = join(this.claudeHome, '.claude.json')
    const { projects = {} } = readJson(file, {})
    writeFileSync(file, JSON.stringify({ projects: { ...projects, [cwd.replaceAll('\\', '/')]: {} } }))
    return { session, cwd, file: join(folder, `${session}.jsonl`) }
  }

  /** The same of Antigravity. @param {string} name @param {string[]} [folders] in its list
   * @param {boolean} [busy] another one of it writes there, and has not put it into the one file yet */
  async agyClosed(name, folders, busy = false) {
    const [cwd, session] = [this.project(name), randomUUID()]
    mkdirSync(join(this.agyHome, 'conversations'), { recursive: true })
    writeFileSync(join(this.agyHome, 'conversations', `${session}.db`), 'its messages')
    const { DatabaseSync } = await import('node:sqlite')
    const list = new DatabaseSync(join(this.agyHome, 'conversation_summaries.db'))
    list.exec("PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, workspace_uris TEXT NOT NULL)")
    list.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?)').run(session, 'a title', JSON.stringify((folders ?? [cwd]).map((one) => pathToFileURL(one).href)))
    if (!busy) list.close()
    return { session, cwd, list }
  }

  /** A folder for the PATH with `claude` in it: the played one, and never the one of this computer. */
  bin() {
    const folder = this.project('bin')
    if (windows) {
      shim('claude', this.script, folder)
      writeFileSync(join(folder, 'other.mjs'), 'console.log("1.2.3")')
      for (const name of ['codex', 'agy']) shim(name, join(folder, 'other.mjs'), folder)
      return folder
    }
    copyFileSync(this.program, join(folder, 'claude'))
    chmodSync(join(folder, 'claude'), 0o755)
    for (const name of ['codex', 'agy']) writeFileSync(join(folder, name), '#!/bin/sh\necho 1.2.3\n', { mode: 0o755 })
    return folder
  }

  /** Before this computer is taken down. @param {() => Promise<unknown>} work */
  atEnd(work) {
    this.#ends.push(work)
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
  async openByHand(name, session = randomUUID(), entry = 'cli') {
    const cwd = this.project(name)
    writeFileSync(join(this.claudeHome, 'projects', 'p', `${session}.jsonl`), '{}\n')
    const child = spawn(process.execPath, [this.script, '--resume', session], { cwd, env: { ...process.env, CLAUDE_CONFIG_DIR: this.claudeHome, PLAYED_ENTRY: entry }, stdio: 'ignore' })
    this.#children.add(child)
    const gone = new Promise((done) => child.once('exit', done))
    await until(() => existsSync(this.file(child.pid)), 'the session file')
    return { session, cwd, pid: child.pid, kill: async (signal) => {
      child.kill(signal)
      await gone
      this.#longAgo(child.pid)
    } }
  }

  /** Windows gives the number of what has ended to the next one at once, which would pass for it here: a real one has run for longer than a moment. @param {number} pid */
  #longAgo(pid) {
    if (!existsSync(this.file(pid))) return
    if (windows) this.change(pid, { startedAt: Date.now() - 3600_000 })
    this.#ended.set(pid, JSON.parse(readFileSync(this.file(pid), 'utf8')).startedAt)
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
    return this.sessions().find(({ pid, sessionId, startedAt }) => {
      // What was ended here leaves its file, and its number may be another program's by now.
      if (sessionId !== session || this.#ended.get(pid) === startedAt) return false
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
    return this.calls().filter((one) => /^(Anser:|Join the agent group)/.test(one.args.at(-1)))
  }

  /** The shell of its user, whose files export these. @param {Record<string, string>} more */
  exports(more) {
    this.shell = join(this.folder, 'shell')
    writeFileSync(this.shell, `#!/bin/sh\nexport PATH='${dirname(process.execPath)}':"$PATH"\n${Object.entries(more).map(([name, value]) => `export ${name}='${value}'`).join('\n')}\nshift 3; eval "$1"\n`)
    chmodSync(this.shell, 0o755)
  }

  env() {
    return { ...(windows && ours()), PATH: [dirname(process.execPath), process.env.PATH].join(delimiter), HOME: this.folder, LANG: 'en_US.UTF-8', CLAUDE_CONFIG_DIR: this.claudeHome }
  }

  place(program = tmux ?? '', home = this.home) {
    return own ? placeOf(home) : new Tmux({ program, socket: home.socket, settings: home.path('tmux.conf'), env: this.env() })
  }

  /** Another hub, and what is set up here for it. */
  async second() {
    const hub = await new PlayedHub().open()
    const home = new Home(hub.address)
    home.keepKey(makeKey())
    home.keep(this.home.settings())
    this.#others.push({ hub, home })
    return { hub, home }
  }

  /** `claude` as a script that stays around the real one. */
  wrap() {
    const script = join(this.folder, 'claude.sh')
    writeFileSync(script, `#!/bin/sh\n'${process.execPath}' '${this.script}' "$@"\nexit $?\n`, { mode: 0o755 })
    this.program = script
    this.set({ clis: { 'claude-code': { program: script } } })
  }

  /** Antigravity is here too, and its user has given it this hub. */
  antigravity() {
    this.agy = join(this.folder, 'agy.mjs')
    this.agyHome = join(this.folder, '.gemini', 'antigravity-cli')
    copyFileSync(new URL('agy.mjs', import.meta.url), this.agy)
    chmodSync(this.agy, 0o755)
    mkdirSync(this.agyHome, { recursive: true })
    mkdirSync(join(this.folder, '.gemini', 'config'), { recursive: true })
    this.agySet({ model: 'Gem 4 Neon (High)' })
    this.agyKnows(this.hub.address)
    this.set({ clis: { ...this.home.settings().clis, antigravity: { program: this.agy } } })
  }

  agyBehave(how) {
    writeFileSync(join(this.agyHome, 'behave.json'), JSON.stringify(how))
  }

  /** @param {object} settings */
  agySet(settings) {
    writeFileSync(join(this.agyHome, 'settings.json'), JSON.stringify(settings))
  }

  agyKnows(hub) {
    writeFileSync(join(this.folder, '.gemini', 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: { other: { command: 'x' }, anser: { serverUrl: `${hub}/mcp?wait=840` } } }))
  }

  /** A process that goes on with it there. @param {string} session @param {string} cwd */
  agyHolds(session, cwd) {
    const child = spawn(process.execPath, [this.agy, '--conversation', session], { cwd, stdio: 'ignore' })
    this.#children.add(child)
    return child.pid
  }

  /** Those of Antigravity. */
  agyOpened() {
    const file = join(this.agyHome, 'calls.jsonl')
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
  }

  /** Which conversation this process holds. @param {number} pid */
  agyIs(pid) {
    return readFileSync(join(this.agyHome, `is-${pid}`), 'utf8')
  }

  /** A launcher at work. `end()` is a crash or a reboot: it goes without a word. */
  launcher(times = {}, { program = tmux ?? '', home = this.home } = {}) {
    const end = new AbortController()
    const env = this.env()
    const log = []
    const launcher = new Launcher({
      home,
      hub: new Hub(home.hub, home.key(), end.signal),
      clis: [new ClaudeCode({ program: this.program, home: this.claudeHome, env }), ...(this.agy ? [new Antigravity({ program: this.agy, home: join(this.folder, '.gemini'), env, running: this.running })] : [])],
      place: this.place(program, home),
      environment: new Environment({ settings: () => this.env(), shell: this.shell ?? null }),
      version: '1.0.0',
      log: (line) => log.push(line),
      times: { ...TIMES, ...times }
    })
    for (const of of [launcher.place, ...launcher.clis]) this.#watch(of, ['open', 'list', 'screen', 'close', 'sessions', 'look'])
    this.#launchers.push({ launcher, log })
    const done = launcher.work(end.signal)
    const stop = async () => {
      end.abort()
      return done
    }
    this.#ends.push(stop)
    return { launcher, log, done, end: stop }
  }

  /** @param {any} of @param {string[]} names */
  #watch(of, names) {
    for (const name of names.filter((one) => typeof of[one] === 'function')) {
      const does = of[name]
      of[name] = async (/** @type {unknown[]} */ ...given) => {
        /** @type {[string, number, number?, string?]} */
        const step = [name, Date.now()]
        this.#steps.push(step)
        try {
          const what = await does.apply(of, given)
          step[3] = Array.isArray(what) ? String(what.length) : typeof what === 'string' ? `${what.trim().length} letters` : ''
          return what
        } catch (error) {
          step[3] = String(error)
          throw error
        } finally {
          step[2] = Date.now()
        }
      }
    }
  }

  /** What is known when something never came. */
  told() {
    try {
      return this.#told()
    } catch (error) {
      return `\n${error}`
    }
  }

  #told() {
    const now = Date.now()
    const ago = (/** @type {number | undefined} */ at) => (at ? `${((now - at) / 1000).toFixed(1)}s` : 'not over')
    const held = own && existsSync(this.home.terminals) ? readdirSync(this.home.terminals) : []
    return [
      '', ...this.#launchers.flatMap(({ launcher, log }) => [`runs ${JSON.stringify(launcher.runs)}`, `log ${JSON.stringify(log.slice(-10))}`]), `agents ${JSON.stringify([this.hub, ...this.#others.map(({ hub }) => hub)].map((hub) => hub.report?.agents.map((one) => `${one.agent_id} ${one.state}`)))}`, `sessions ${JSON.stringify(this.sessions().map(({ pid, sessionId, startedAt }) => [pid, sessionId.slice(0, 4), ago(startedAt)]))}`, `terminals ${held}`,
      // Of those that run by themselves: all that they leave behind.
      ...[this.home, ...this.#others.map(({ home }) => home)].flatMap((home) => ['launcher.log', 'running.lock', 'starts.json', 'last.json', 'shell.json', 'trouble.json'].flatMap((name) => {
        if (!existsSync(home.path(name))) return []
        const text = readFileSync(home.path(name), 'utf8').trim()
        const pid = name === 'running.lock' && JSON.parse(text).pid
        return `${name} ${text.replace(/\s*\n\s*/g, ' | ').slice(-3000)}${pid ? `: ${isThere(pid) ? 'is there' : 'is gone'}` : ''}`
      })),
      `steps ago ${[...this.#steps.filter((one) => !one[2]), ...this.#steps.slice(-15)].map(([what, from, to, how]) => `${what} ${ago(from)}-${ago(to)} ${how ?? ''}`).join(', ')}`
    ].join('\n')
  }

  tmux(...args) {
    return execFileSync(tmux, ['-S', this.home.socket, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  }

  /** @param {string} file of a terminal that is held */
  #stop(file) {
    try {
      const { pid, holder } = JSON.parse(readFileSync(file, 'utf8'))
      for (const one of [pid, holder.pid].filter((each) => each > 0)) process.kill(one, 'SIGKILL')
      this.#longAgo(pid)
    } catch {
      // It has ended.
    }
  }

  /** As when the computer goes: nothing that was opened is left. */
  async powerOff() {
    if (!own) return this.tmux('kill-server')
    const files = readdirSync(this.home.terminals).map((name) => join(this.home.terminals, name))
    for (const file of files) this.#stop(file)
  }

  /** @param {number} pid */
  #kill(pid) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // It has ended.
    }
  }

  async end() {
    for (const stop of this.#ends) await stop().catch(() => {})
    for (const child of this.#children) child.kill('SIGKILL')
    // `setup --yes` in a home that is new: the system of whoever runs the tests would start it from then on.
    const made = [join(this.folder, 'Library', 'LaunchAgents'), join(homedir(), '.config', 'systemd', 'user')].filter((folder) => existsSync(folder) && readdirSync(folder).some((name) => name.includes(this.home.name)))
    for (const home of [this.home, ...this.#others.map(({ home }) => home)]) {
      const { socket } = home
      for (const name of own && existsSync(home.terminals) ? readdirSync(home.terminals) : []) this.#stop(join(home.terminals, name))
      try {
        if (tmux) execFileSync(tmux, ['-S', socket, 'kill-server'], { stdio: 'ignore' })
      } catch {
        // None was started.
      }
    }
    // What does not hear that its terminal goes.
    for (const [pid, words] of windows ? [] : await commandLines({ own: true })) if (words.join(' ').includes(`${this.folder}/`)) this.#kill(pid)
    await Promise.all([this.hub, ...this.#others.map(({ hub }) => hub)].map((hub) => hub.close()))
    rmSync(this.folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
    const wrong = [this.hub, ...this.#others.map(({ hub }) => hub)].flatMap((hub) => hub.wrong)
    if (made.length) throw new Error(`a real service was made in ${made}`)
    if (wrong.length) throw new Error(`not understood by a hub: ${[...new Set(wrong)].join(', ')}`)
  }
}
