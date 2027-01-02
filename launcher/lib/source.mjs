/**
 * Where the program comes from: the hub that its user has let in, which already says what is opened here. From GitHub only where its user said so,
 * and that is kept (`from.json`). Fetched only when its user calls for it: no hub can ask for it, and nothing looks by itself.
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readJson, writeJson } from './files.mjs'
import { root } from './home.mjs'
import { ask } from './processes.mjs'
import { inSystem } from './windows.mjs'

export const GITHUB = 'https://github.com/jiahansu/anser/releases/latest/download'
const ARCHIVE = 'anser-launcher.tar.gz'
const SUMS = 'anser-launcher.sha256'

const note = () => join(root(), 'from.json')
export const fromGitHub = () => readJson(note(), { github: false }).github === true
/** @param {boolean} github */
export const keepSource = (github) => (github ? writeJson(note(), { github }) : rmSync(note(), { force: true }))

/** @param {string} one @param {string} other @returns {boolean} is the first version the newer one */
export const newer = (one, other) => one.localeCompare(other, 'en', { numeric: true }) > 0

/** @param {string} site a hub, or GITHUB @param {string} name @returns {Promise<Buffer | null>} null: it has none */
async function fetched(site, name) {
  let response
  try {
    // A hub gives them itself; GitHub sends on to where they lie.
    response = await fetch(site === GITHUB ? `${site}/${name}` : `${site}/launcher/${name}`, {
      redirect: site === GITHUB ? 'follow' : 'manual', headers: { 'User-Agent': 'anser-launcher' }, signal: AbortSignal.timeout(120_000)
    })
    if (response.ok) return Buffer.from(await response.arrayBuffer())
  } catch {
    throw new Error(`${site} cannot be reached from here.`)
  }
  if (response.status >= 500 || response.status === 429) throw new Error(`${site} does not give the launcher just now (HTTP ${response.status}).`)
  return null
}

/** The sum of its archive. An older hub answers with its page, whatever it is asked for. @param {string} site */
async function sumOf(site) {
  const line = /^([0-9a-f]{64}) [ *]anser-launcher\.tar\.gz$/m.exec((await fetched(site, SUMS))?.toString() ?? '')
  if (!line) throw new Error(`${site} has no launcher to give yet: it is of an older version.`)
  return line[1]
}

/** @typedef {{site: string, version: string, folder: string}} Release unpacked */

/** @param {string} site @param {string} sum @param {string} work @returns {Promise<Release>} */
async function unpacked(site, sum, work) {
  const archive = await fetched(site, ARCHIVE)
  if (!archive || createHash('sha256').update(archive).digest('hex') !== sum) throw new Error(`${site}: ${ARCHIVE} is not the file that ${SUMS} names.`)
  const to = mkdtempSync(join(work, 'of-'))
  writeFileSync(join(to, ARCHIVE), archive)
  // By its bare name: on Windows tar knows only the letters of the system's code page.
  const { code, err } = await ask(process.platform === 'win32' ? inSystem('tar.exe') : 'tar', ['-xzf', ARCHIVE], { timeout: 60_000, cwd: to })
  if (code !== 0) throw new Error(`tar: ${err.trim().slice(0, 200)}`)
  const folder = join(to, 'anser-launcher')
  return { site, folder, version: JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).version }
}

/** The newest that these have. One that gives none keeps the others from nothing. @param {string[]} sites
 * @returns {Promise<{newest: Release | null, troubles: string[], done: () => void}>} */
export async function newestOf(sites) {
  const work = mkdtempSync(join(tmpdir(), 'anser-launcher-'))
  /** @type {string[]} */
  const troubles = []
  const none = (/** @type {Error} */ error) => (troubles.push(error.message), null)
  const sums = await Promise.all(sites.map((site) => sumOf(site).catch(none)))
  // The same one from several hubs is fetched once.
  const all = await Promise.all(sites.map((site, index) => {
    const sum = sums[index]
    return sum && sums.indexOf(sum) === index ? unpacked(site, sum, work).catch(none) : null
  }))
  const newest = all.reduce((best, one) => (one && (!best || newer(one.version, best.version)) ? one : best), null)
  return { newest, troubles, done: () => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) }
}
