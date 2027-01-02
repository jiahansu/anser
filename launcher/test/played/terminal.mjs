import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { commandEnv, PROGRAM, tmux, until } from './world.mjs'

const [{ spawn }, { default: headless }] = tmux ? [/** @type {any} */ ({}), /** @type {any} */ ({})] : await Promise.all([import('node-pty'), import('@xterm/headless')])
const KEYS = { 'C-b': '\x02', 'C-c': '\x03', 'C-d': '\x04' }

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
