/** Where the agents live on Mac and Linux: a tmux server of the launcher's own, which goes on without it. */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { ask } from './processes.mjs'
import { writeText } from './files.mjs'

/** Nothing of the user's own tmux setup runs here: the server starts with this file. */
const SETTINGS = `set -g default-terminal "tmux-256color"
set -g history-limit 50000
set -g mouse on
set -g focus-events on
set -g status-right ""
set -g remain-on-exit off
`
/** Ids of the hub and what is made of them: nothing that tmux reads as more than a name. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,129}$/
/** @param {string} name */
const named = (name) => {
  if (!NAME.test(name)) throw new Error('not a name for tmux')
  return name
}

export class Tmux {
  /** The socket lies with the launcher's files: what is in /tmp for some days is cleared away, and the agents would be out of reach.
   * @param {{program: string, socket: string, settings: string, env: NodeJS.ProcessEnv}} options */
  constructor({ program, socket, settings, env }) {
    this.program = program
    this.settings = settings
    this.env = env
    this.first = ['-u', '-S', socket, '-f', settings]
  }

  /** @param {string[]} args @param {string} [cwd] */
  #call(args, cwd) {
    return ask(this.program, [...this.first, ...args], { env: this.env, cwd })
  }

  isThere() {
    return existsSync(this.program)
  }

  /** The folder is this call's own, never `-c`, which is read as a format and could run a command; each argument goes to the program as it is.
   * @param {{name: string, run: string, cwd: string, command: string[], env?: Record<string, string>}} what
   * @returns {Promise<number | null>} the process, null when it did not open */
  async open({ name, run, cwd, command, env = {} }) {
    named(run)
    writeText(this.settings, SETTINGS)
    const more = Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`])
    // A `;` at the end of an argument would begin a command of tmux's.
    const plain = command.map((one) => one.replace(/;$/, '\\;'))
    const args = ['new-session', '-d', '-s', named(name), '-x', '200', '-y', '50', '-P', '-F', '#{pane_pid}', ...more, '--', ...plain]
    // In one call with the start: a crash between two would leave a session that nobody knows.
    const pid = Number((await this.#call([...args, ';', 'set-option', '-t', `=${name}:`, '@anser_run', run], cwd)).out.trim())
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null
  }

  /** Throws when tmux does not say it: that is not "none". @returns {Promise<{name: string, run: string, pid: number}[]>} */
  async list() {
    const { code, out, err } = await this.#call(['list-panes', '-a', '-F', '#{session_name}\t#{@anser_run}\t#{pane_pid}'])
    if (code !== 0) {
      if (/no server running|No such file or directory|Connection refused/i.test(err)) return []
      throw new Error(`tmux: ${err.trim().slice(0, 200) || 'no answer'}`)
    }
    return out.split('\n').flatMap((line) => {
      const [name, run, pid] = line.split('\t')
      return name && pid ? [{ name, run, pid: Number(pid) }] : []
    })
  }

  /** @param {string} name */
  async screen(name) {
    return (await this.#call(['capture-pane', '-p', '-t', `=${named(name)}:`])).out
  }

  /** Into the terminal of whoever asks, until they leave it (Ctrl-b d) or it ends. @param {string} name @returns {Promise<number>} */
  show(name) {
    // Asked from inside another tmux it would refuse.
    const env = { ...process.env, TMUX: '' }
    return new Promise((resolve, reject) => {
      const child = spawn(this.program, [...this.first, 'attach-session', '-t', `=${named(name)}`], { stdio: 'inherit', env })
      child.once('error', reject)
      child.once('close', (code) => resolve(code ?? 1))
    })
  }

  /** @param {string} name */
  async close(name) {
    await this.#call(['kill-session', '-t', `=${named(name)}`])
  }
}
