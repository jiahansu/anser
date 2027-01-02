/** Where the launcher keeps its things, and what was set on this computer. One folder for each hub: a second one never meets the first. */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { homedir, hostname, release } from 'node:os'
import { join } from 'node:path'
import { readJson, writeJson, writeText } from './files.mjs'
import { isKey } from './key.mjs'
import { t } from './language.mjs'
import { address } from './hub.mjs'
import { ask } from './processes.mjs'

/**
 * @typedef {{program: string, home?: string, skipped_permissions?: 'allowed'}} CliSettings
 * @typedef {{hub: string, launcher_id?: string, account?: string, path?: string, lang?: string, tmux?: string, env?: Record<string, string>, clis: Record<string, CliSettings>,
 *   folders: {path: string}[], resume: 'seen' | 'folders' | 'no', new: 'no' | 'same-folder' | 'folders',
 *   remote_control: boolean, max_running: number, max_starts_per_hour: number}} Settings `max_...`: for new agents, never for those that come back
 */

/** @returns {Omit<Settings, 'hub'>} */
export const defaults = () => ({ clis: {}, folders: [], resume: 'seen', new: 'same-folder', remote_control: true, max_running: 12, max_starts_per_hour: 30 })

export const root = () =>
  process.env.ANSER_LAUNCHER_HOME ||
  (process.platform === 'win32' ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'anser-launcher') : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'anser-launcher'))

/** A name for folder, service and tmux server that a person knows again, and that no two hubs share. @param {string} hub */
export function nameOf(hub) {
  const { host, pathname } = new URL(hub)
  const plain = (host + pathname).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
  return `${plain}-${createHash('sha256').update(hub).digest('hex').slice(0, 6)}`
}

/** A key that is not this computer's yet: its user has not answered all questions. */
export const FRESH = 'key.new'

export class Home {
  /** @param {string} hub */
  constructor(hub) {
    this.hub = address(hub)
    this.name = nameOf(this.hub)
    this.folder = join(root(), this.name)
    this.locks = join(root(), 'locks')
    // Short: the path of a socket has about a hundred characters, all in all.
    this.socket = join(root(), `${this.name.slice(-6)}.tmux`)
    this.terminals = join(root(), `${this.name.slice(-6)}.terminals`)
  }

  /** Every hub that was set up here. @returns {Home[]} */
  static all() {
    try {
      return readdirSync(root()).flatMap((name) => {
        const { hub } = readJson(join(root(), name, 'config.json'), { hub: '' })
        return hub ? [new Home(hub)] : []
      })
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return []
      throw error
    }
  }

  /** @param {string} name */
  path(name) {
    return join(this.folder, name)
  }

  isSetUp() {
    return existsSync(this.path('key'))
  }

  /** Taken away by hand, and not only out of reach for a moment. */
  isGone() {
    try {
      statSync(this.path('key'))
      return false
    } catch (error) {
      return ['ENOENT', 'ENOTDIR'].includes(/** @type {NodeJS.ErrnoException} */ (error).code ?? '')
    }
  }

  /** @returns {Settings} */
  settings() {
    return { ...defaults(), ...readJson(this.path('config.json'), {}), hub: this.hub }
  }

  /** @param {Settings} settings */
  keep(settings) {
    writeJson(this.path('config.json'), { ...settings, hub: this.hub })
  }

  /** @returns {string} */
  key(name = 'key') {
    const key = readFileSync(this.path(name), 'utf8').trim()
    if (!isKey(key)) throw new Error(t('key.odd', { file: this.path(name) }))
    return key
  }

  /** @param {string} key */
  keepKey(key, name = 'key') {
    writeText(this.path(name), `${key}\n`)
  }

  /** All is answered: from here on the new key is this computer's. */
  takeKey() {
    if (!existsSync(this.path(FRESH))) return
    // What belonged to the old one: its list has other tags.
    for (const name of ['revoked.json', 'list.json', 'trouble.json', 'runs.json']) rmSync(this.path(name), { force: true })
    writeText(this.path('key'), readFileSync(this.path(FRESH), 'utf8'))
    rmSync(this.path(FRESH))
  }

  /** What belongs to this hub, and nothing of another. */
  remove() {
    rmSync(this.folder, { recursive: true, force: true })
  }
}

/** As an agent names its computer. */
export const computer = () => hostname().replace(/\.local$/i, '').slice(0, 64) || 'computer'

/** @returns {Promise<{os: 'macos' | 'linux' | 'windows', version: string}>} */
export async function system() {
  if (process.platform === 'darwin') return { os: 'macos', version: (await ask('/usr/bin/sw_vers', ['-productVersion'])).out.trim() || release() }
  if (process.platform === 'win32') return { os: 'windows', version: release() }
  let text = ''
  try {
    text = readFileSync('/etc/os-release', 'utf8')
  } catch {
    // Not every Linux has one.
  }
  /** @param {string} name */
  const word = (name) => new RegExp(`^${name}="?([^"\\n]*)"?$`, 'm').exec(text)?.[1] ?? ''
  return { os: 'linux', version: `${word('NAME')} ${word('VERSION_ID')}`.trim().slice(0, 64) || release() }
}
