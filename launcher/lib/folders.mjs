/** Folders, as the hub may know them: an id that tells nothing, and the last two names. A path never leaves this computer. */
import { createHmac, randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { readJson, writeJson } from './files.mjs'

const MOST = 200
/** A look into each folder: seldom, for it may be a slow one. */
const KEEP_MS = 5 * 60_000

/** @typedef {{id: string, label: string, path: string}} Folder */

/** The same way to every folder, for links and capitals can name one in many. @param {string} path @returns {string} itself where it is not there */
export function real(path) {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

/** `works/shop`; only `shop` where it lies right in the home folder. @param {string} path */
export function labelOf(path) {
  const above = dirname(path)
  return above === path || above === dirname(above) || above === real(homedir()) ? basename(path) || path : `${basename(above)}/${basename(path)}`
}

export class Folders {
  /** @type {Folder[] | null} */
  #known = null
  #at = 0
  #of = ''

  /** @param {{path: (name: string) => string}} home */
  constructor(home) {
    /** Of this computer alone, and not its key, which the hub sees with every call: else it could try out paths. @type {{secret: string}} */
    let { secret } = readJson(home.path('secret.json'), { secret: '' })
    if (!secret) writeJson(home.path('secret.json'), { secret: (secret = randomBytes(32).toString('base64url')) })
    this.secret = secret
  }

  /** @param {string} path @returns {Folder} */
  one(path) {
    const where = real(path)
    return { id: `f-${createHmac('sha256', this.secret).update(where).digest('hex').slice(0, 20)}`, label: labelOf(where), path: where }
  }

  /** What was allowed: each folder and those right in it. Hidden ones, links and what package managers fill are none.
   * @param {{path: string}[]} allowed @returns {Promise<{folders: Folder[], more: boolean}>} */
  async all(allowed) {
    const of = JSON.stringify(allowed)
    if (!this.#known || this.#of !== of || Date.now() - this.#at > KEEP_MS) {
      /** @type {Map<string, Folder>} */
      const found = new Map()
      for (const { path } of allowed) {
        const names = await readdir(path, { withFileTypes: true }).catch(() => null)
        if (!names) continue
        const inside = names.filter((one) => one.isDirectory() && !one.name.startsWith('.') && one.name !== 'node_modules').map((one) => join(path, one.name)).sort()
        for (const folder of [path, ...inside].map((one) => this.one(one))) found.set(folder.id, folder)
      }
      this.#known = [...found.values()]
      this.#of = of
      this.#at = Date.now()
    }
    return { folders: this.#known.slice(0, MOST), more: this.#known.length > MOST }
  }

  /** Is it one of them, by where it really lies now? @param {{path: string}[]} allowed @param {string} path */
  reaches(allowed, path) {
    const where = real(path)
    return allowed.some((one) => [where, dirname(where)].includes(real(one.path)))
  }
}
