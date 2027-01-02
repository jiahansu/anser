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
/** Options of one pane came with it. */
const OLDEST = 3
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
    this.socket = socket
    this.settings = settings
    this.env = env
    this.first = ['-u', '-S', socket, '-f', settings]
  }

  /** @param {string[]} args @param {{cwd?: string, env?: NodeJS.ProcessEnv}} [how] */
  #call(args, { cwd, env = this.env } = {}) {
    return ask(this.program, [...this.first, ...args], { env, cwd })
  }

  isThere() {
    return existsSync(this.program)
  }

  /** @returns {Promise<{version: string, old: boolean} | null>} */
  async version() {
    const text = (await ask(this.program, ['-V'])).out.trim().replace(/^tmux /, '')
    return text ? { version: text, old: Number(/(\d+)\.\d/.exec(text)?.[1] ?? OLDEST) < OLDEST } : null
  }

  /** The folder is this call's own, never `-c`, which is read as a format and could run a command; each argument goes to the program as it is.
   * @param {{name: string, run: string, cwd: string, command: string[], env?: NodeJS.ProcessEnv}} what `env`: all of it
   * @returns {Promise<{pid: number, pane: string}>} throws with tmux's own words when it did not open */
  async open({ name, run, cwd, command, env = this.env }) {
    named(run)
    writeText(this.settings, SETTINGS)
    // A server keeps the environment that it was started with. By name only, for everybody sees arguments: tmux takes the values from this call's own.
    // What it was started with and is not there any more goes too: that is what a name without a value does here.
    // As a shell would read it: only so does a value of many lines show where it ends.
    const old = [...(await this.#call(['show-environment', '-g', '-s'])).out.matchAll(/(?<!\\)"; export (\w+);$/gm)].map(([, one]) => one)
    const wanted = [...new Set([...Object.keys(env), ...old])].filter((one) => /^[A-Za-z_]\w*$/.test(one))
    const names = ['start-server', ';', 'set-option', '-g', 'update-environment', wanted.join(' '), ';']
    // A `;` at the end of an argument would begin a command of tmux's.
    // `env` hides where it runs: with that an agent's own `tmux kill-server` would end all the others.
    const plain = ['/usr/bin/env', '-u', 'TMUX', '-u', 'TMUX_PANE', ...command].map((one) => one.replace(/;$/, '\\;'))
    const args = [...names, 'new-session', '-d', '-s', named(name), '-x', '200', '-y', '50', '-P', '-F', '#{pane_pid} #{pane_id}', '--', ...plain]
    // In one call with the start: a crash between two would leave a session that nobody knows.
    // On the pane, for its user may open more beside it.
    const { out, err } = await this.#call([...args, ';', 'set-option', '-p', '-t', `=${name}:`, '@anser_run', run], { cwd, env })
    const found = /^(\d+) (%\d+)$/.exec(out.trim())
    if (!found) throw new Error(`tmux did not open it: ${err.trim().slice(0, 200) || 'no answer'}`)
    return { pid: Number(found[1]), pane: found[2] }
  }

  /** Every pane; `run`: what it was opened under, empty where its user opened it. Throws when tmux does not say it, or is missing just now: that is
   * not "none". @returns {Promise<{name: string, run: string, pid: number, pane: string}[]>} */
  async list() {
    if (!existsSync(this.socket)) return []
    const { code, out, err } = await this.#call(['list-panes', '-a', '-F', '#{session_name}\t#{@anser_run}\t#{pane_pid}\t#{pane_id}'])
    if (code !== 0) {
      if (/no server running|No such file or directory|Connection refused/i.test(err)) return []
      throw new Error(`tmux: ${err.trim().slice(0, 200) || 'no answer'}`)
    }
    return out.split('\n').flatMap((line) => {
      const [name, run, pid, pane] = line.split('\t')
      return name && pane ? [{ name, run, pid: Number(pid), pane }] : []
    })
  }

  /** @param {string} pane */
  async screen(pane) {
    return (await this.#call(['capture-pane', '-p', '-t', pane])).out
  }

  /** Into the terminal of whoever asks, until they leave it (Ctrl-b d) or it ends. @param {string} name @returns {Promise<number>} */
  show(name) {
    // Asked from inside another tmux it would refuse.
    const env = { ...process.env, TMUX: '' }
    return new Promise((resolve, reject) => {
      const child = spawn(this.program, [...this.first, 'attach-session', '-E', '-t', `=${named(name)}`], { stdio: 'inherit', env })
      child.once('error', reject)
      child.once('close', (code) => resolve(code ?? 1))
    })
  }

  /** Closed, it only tells what runs in it, once, and that may not hear it. */
  tells = true

  /** This one only: windows that its user opened beside it stay. @param {string} pane */
  async close(pane) {
    await this.#call(['kill-pane', '-t', pane])
  }
}
