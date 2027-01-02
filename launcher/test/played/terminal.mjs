import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { takePackages } from '../../lib/packages.mjs'
import { commandEnv, PROGRAM, tmux, until } from './world.mjs'

/** On Windows the changed one: whoever looks for a pipe that takes anybody finds none of ours. What runs cannot be removed there, so it stays. */
function terminals() {
  const modules = join(dirname(PROGRAM), 'node_modules')
  const to = join(modules, '.cache', `terminal-${createRequire(import.meta.url)('node-pty/package.json').version}`)
  if (process.platform === 'win32' && !existsSync(to)) {
    const fresh = mkdtempSync(join(modules, '.terminal-'))
    takePackages(dirname(PROGRAM), fresh)
    mkdirSync(dirname(to), { recursive: true })
    try {
      renameSync(fresh, to)
    } catch (error) {
      rmSync(fresh, { recursive: true, force: true })
      if (!existsSync(to)) throw error
    }
  }
  const from = createRequire(process.platform === 'win32' ? join(to, 'x.js') : import.meta.url)
  return [from('node-pty'), from('@xterm/headless')]
}

/** For a while: whom does a late end hit? node-pty ends the number of its program some seconds after it is gone. @type {string[]} */
export const killed = []
const late = { all: 0, hit: 0 }
if (process.platform === 'win32') {
  const real = process.kill.bind(process)
  process.kill = (pid, signal) => {
    if (signal === 0) return real(pid, 0)
    const pty = /windowsPtyAgent/.test(new Error().stack ?? '')
    let who = ''
    if (pty) {
      late.all += 1
      let there = false
      try { there = real(pid, 0) } catch {}
      if (there) {
        late.hit += 1
        // Asked at once it would hold up the played hub, which lives here too.
        if (process.env.LATE_QUIET) who = 'somebody'
        else try {
          const ask = `foreach ($p in ([wmisearcher]'select CreationDate, CommandLine from Win32_Process where ProcessId = ${pid}').Get()) { [Console]::Out.WriteLine("$($p.CreationDate) $($p.CommandLine)") }`
          who = execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', ask], { encoding: 'utf8', timeout: 20_000 }).trim().slice(0, 400)
        } catch (error) { who = `? ${error}`.slice(0, 200) }
      }
    }
    killed.push(`${new Date().toISOString()} ${pid} ${signal ?? 'SIGTERM'} ${pty ? `by node-pty, ${who ? `HITS ${who}` : 'nobody there'}` : 'by a test'}`)
    appendFileSync(process.env.LATE_LOG ?? 'late.log', `${new Date().toISOString()} ${process.pid} ends ${pid}${pid === process.pid || !pid ? ' ITSELF' : ''}, ${killed.at(-1)}\n`)
    return real(pid, signal)
  }
  process.on('exit', () => { if (late.all) console.error(`LATE ENDS ${late.all}, hit somebody ${late.hit}\n${killed.filter((one) => one.includes('HITS')).join('\n')}`) })
}
/** @type {any} */ (globalThis).killed = killed

const [{ spawn }, headless] = tmux ? [/** @type {any} */ ({}), /** @type {any} */ ({})] : terminals()
const KEYS = { 'C-b': '\x02', 'C-c': '\x03', 'C-d': '\x04', BSpace: '\x7f' }

/** @typedef {import('./world.mjs').World} World */
let count = 0

/** A command of the program at a terminal, where somebody types. @param {World} world @param {string[]} args @param {Record<string, string>} [more] */
export function typed(world, args, more = {}) {
  const env = { ...commandEnv(world), ...more }
  return tmux ? inTmux(world, args, env) : inOwn(world, args, env)
}

/** @param {() => string} screen */
const sees = (screen) => (/** @type {RegExp} */ what) => until(() => what.test(screen()), () => `${what} in\n${screen()}`, 40_000)

/** @param {World} world @param {string[]} args @param {NodeJS.ProcessEnv} env */
function inOwn(world, args, env) {
  const size = { cols: 300, rows: 100 }
  const terminal = spawn(process.execPath, [PROGRAM, ...args], { ...size, name: 'xterm-256color', cwd: world.folder, env })
  const shown = new headless.Terminal({ ...size, allowProposedApi: true })
  let [over, left] = [false, '']
  // As the product: nothing is ended by its number.
  if (process.env.LATE_NONE && terminal._agent) terminal._agent._getConsoleProcessList = async () => []
  const kill = terminal.kill.bind(terminal)
  let kills = 0
  terminal.kill = () => { appendFileSync(process.env.LATE_LOG ?? 'late.log', `${new Date().toISOString()} ${process.pid} kill ${terminal.pid}, time ${(kills += 1)}, over ${over}\n`); kill() }
  terminal.onData((/** @type {string} */ text) => shown.write(text))
  shown.onData((/** @type {string} */ text) => over || terminal.write(text))
  terminal.onExit((/** @type {{exitCode: number}} */ { exitCode }) => {
    over = true
    // What it said last may still be on its way.
    setTimeout(() => (left = `\nexit ${exitCode}`), 300)
  })
  world.atEnd(async () => over || terminal.kill())
  const screen = () => {
    const { active } = shown.buffer
    return Array.from({ length: active.length }, (_, row) => active.getLine(row).translateToString(true)).join('\n').trim() + left
  }
  return { screen, sees: sees(screen), close: async () => terminal.kill(), press: (/** @type {keyof typeof KEYS} */ key) => terminal.write(KEYS[key]), keys: (/** @type {string} */ text) => terminal.write(text), type: (/** @type {string} */ text) => terminal.write(`${text}\r`) }
}

/** @param {World} world @param {string[]} args @param {NodeJS.ProcessEnv} env */
function inTmux(world, args, env) {
  const socket = join(world.folder, 't')
  const run = (/** @type {string[]} */ ...words) => execFileSync(tmux ?? '', ['-S', socket, '-f', '/dev/null', ...words], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] })
  const name = `t${(count += 1)}`
  run('new-session', '-d', '-s', name, '-x', '300', '-y', '100', 'sh', '-c', `'${process.execPath}' '${PROGRAM}' ${args.map((one) => `'${one}'`).join(' ')}; echo "exit $?"; exec sleep 600`)
  world.atEnd(async () => run('kill-server'))
  const screen = () => run('capture-pane', '-p', '-J', '-t', name).trim()
  return {
    screen,
    sees: sees(screen),
    /** As when its window is closed. */
    close: async () => run('kill-session', '-t', name),
    press: (/** @type {string} */ key) => run('send-keys', '-t', name, key),
    keys: (/** @type {string} */ text) => run('send-keys', '-t', name, text),
    type: (/** @type {string} */ text) => run('send-keys', '-t', name, text, 'Enter')
  }
}
