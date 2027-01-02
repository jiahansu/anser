import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { commandEnv, PROGRAM, tmux, until } from './world.mjs'

/** @typedef {import('./world.mjs').World} World */

/** A command of the program at a terminal, where somebody types. @param {World} world @param {string[]} args @param {Record<string, string>} [more] */
export function typed(world, args, more = {}) {
  const socket = join(world.folder, 't')
  const env = { ...commandEnv(world), ...more }
  const run = (/** @type {string[]} */ ...words) => execFileSync(tmux ?? '', ['-S', socket, '-f', '/dev/null', ...words], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] })
  const name = `t${(typed.count += 1)}`
  run('new-session', '-d', '-s', name, '-x', '300', '-y', '100', 'sh', '-c', `'${process.execPath}' '${PROGRAM}' ${args.map((one) => `'${one}'`).join(' ')}; echo "exit $?"; exec sleep 600`)
  world.atEnd(async () => run('kill-server'))
  const screen = () => run('capture-pane', '-p', '-J', '-t', name).trim()
  return {
    screen,
    /** @param {RegExp} what */
    sees: (what) => until(() => what.test(screen()), () => `${what} in\n${screen()}`, 20_000),
    press: (/** @type {string} */ key) => run('send-keys', '-t', name, key),
    type: (/** @type {string} */ text) => run('send-keys', '-t', name, text, 'Enter')
  }
}
typed.count = 0
