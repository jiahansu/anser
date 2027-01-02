/**
 * The environment that a terminal of its user would have. A service has next to none, and an agent that comes back without what its user
 * exports in their shell's files finds neither its tools nor its accounts. Kept in memory only: no file, no log, no command line holds a value.
 */
import { spawn } from 'node:child_process'
import { homedir, userInfo } from 'node:os'

const KEEP_MS = 10 * 60_000
/** One that did not answer is asked again sooner, but not for each of many agents. */
const AGAIN_MS = 60_000
/** Right after a reboot the network that its files wait for may not be there yet. */
const LIMIT_MS = 30_000
const MARK = '<<anser>>'

/** What a program needs to find its way at all. Nothing else is handed on from the launcher's own: it may have been started by an agent, and
 * would tell the next one that it is that one. */
const PLAIN = /^(HOME|USER|LOGNAME|SHELL|TMPDIR|TZ|SSH_AUTH_SOCK|DBUS_SESSION_BUS_ADDRESS|DISPLAY|WAYLAND_DISPLAY|XDG_.+|LC_.+|__CF_USER_TEXT_ENCODING)$/
/** What a new terminal window begins with. With the PATH of the setup a file that adds a folder only where it is missing would add nothing, and the
 * order would be another one. */
const BARE = process.platform === 'darwin' ? '/usr/bin:/bin:/usr/sbin:/sbin' : '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
/** What belongs to one terminal or one conversation. */
const OWN = /^(TMUX|TMUX_PANE|STY|TERM|TERM_PROGRAM|TERM_PROGRAM_VERSION|TERM_SESSION_ID|COLUMNS|LINES|SHLVL|PWD|OLDPWD|_|WINDOWID|VSCODE_RESOLVING_ENVIRONMENT|CLAUDECODE|CLAUDE_CODE_SESSION_ID|CLAUDE_CODE_ENTRYPOINT|CODEX_THREAD_ID|ANSER_LAUNCHER_.+)$/i

/** @param {NodeJS.ProcessEnv} from @param {(name: string) => boolean} wanted @returns {Record<string, string>} */
function only(from, wanted) {
  /** @type {Record<string, string>} */
  const to = {}
  // Names as shells write them: a function that bash exports has another one.
  for (const [name, value] of Object.entries(from)) if (value !== undefined && /^[A-Za-z_][A-Za-z0-9_()]*$/.test(name) && wanted(name)) to[name] = value
  return to
}

/** @param {{path?: string, lang?: string}} settings as they were in the terminal of the setup @returns {Record<string, string>} */
export function plainEnv({ path, lang }) {
  // Windows has one environment for all that its user starts.
  if (process.platform === 'win32') return only(process.env, (name) => !OWN.test(name))
  return { ...only(process.env, (name) => PLAIN.test(name)), PATH: path || process.env.PATH || '/usr/bin:/bin', LANG: lang || process.env.LANG || 'en_US.UTF-8' }
}

export class Environment {
  /** @type {Promise<Record<string, string>> | null} */
  #known = null
  #until = 0

  /** `told`: whether the shell answered, each time. @param {{settings: () => {path?: string, lang?: string}, shell?: string | null, limit?: number, told?: (ok: boolean) => void, log?: (line: string) => void}} options */
  constructor({ settings, shell = userInfo().shell, limit = LIMIT_MS, told = () => {}, log = () => {} }) {
    this.settings = settings
    this.shell = shell
    this.limit = limit
    this.told = told
    this.log = log
  }

  /** @returns {Promise<Record<string, string>>} */
  now() {
    if (!this.#known || Date.now() > this.#until) {
      this.#until = Date.now() + KEEP_MS
      this.#known = this.#ask()
    }
    return this.#known
  }

  async #ask() {
    const plain = plainEnv(this.settings())
    if (process.platform === 'win32' || !this.shell) {
      this.told(true)
      return plain
    }
    const told = await shellEnv(this.shell, { ...plain, PATH: BARE }, this.limit)
    this.told(Boolean(told))
    if (!told) {
      this.log(`environment: ${this.shell} did not tell it; agents get only what the launcher knows`)
      this.#until = Date.now() + AGAIN_MS
      return plain
    }
    return { ...plain, ...only(told, (name) => !OWN.test(name)) }
  }
}

/** As a new terminal window does it: a login shell that reads all its files. @param {string} shell @param {Record<string, string>} env
 * @param {number} limit @returns {Promise<NodeJS.ProcessEnv | null>} */
function shellEnv(shell, env, limit) {
  // Not with Node.js: an update takes away the one that runs here. csh takes `-l` only alone.
  const script = `printf '${MARK}'; /usr/bin/env -0; printf '${MARK}'`
  const args = [...(/csh$/.test(shell) ? ['-i'] : ['-i', '-l']), '-c', script]
  return new Promise((resolve) => {
    // In a group of its own, without a terminal: what its files may start ends with it. Many files leave out their slow parts for this name.
    const child = spawn(shell, args, {
      cwd: homedir(), env: { ...env, VSCODE_RESOLVING_ENVIRONMENT: '1' }, detached: true, stdio: ['ignore', 'pipe', 'ignore']
    })
    let out = ''
    const end = () => {
      clearTimeout(timer)
      child.stdout.destroy()
      // Without a number it never began, and 0 would be the launcher's own group.
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          // All of it is over.
        }
      }
      const [, all, after] = out.split(MARK)
      resolve(after === undefined || !all ? null : Object.fromEntries(all.split('\0').filter(Boolean).map((one) => [one.slice(0, one.indexOf('=')), one.slice(one.indexOf('=') + 1)])))
    }
    const timer = setTimeout(end, limit)
    child.stdout.setEncoding('utf8').on('data', (part) => {
      out += part
      // What its files left running may hold the line open for good.
      if (out.split(MARK).length > 2) end()
    })
    child.once('error', end)
    child.once('close', end)
  })
}
