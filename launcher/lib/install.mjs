/** The program's own place on this computer. The installers only fetch and unpack: what comes after is the same on every system. */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { find } from './find.mjs'
import { root } from './home.mjs'
import { ask } from './processes.mjs'

/** The only place that an update comes from. Whoever holds the hub cannot change it. */
const FILES = 'https://github.com/jiahansu/anser/releases/latest/download'
const ARCHIVE = 'anser-launcher.tar.gz'
const SUMS = 'anser-launcher.sha256'
/** By this line a file of that name is known as ours. */
const MARK = 'anser-launcher: made by its installer'

const windows = process.platform === 'win32'
export const here = dirname(dirname(fileURLToPath(import.meta.url)))
export const place = () => (windows ? join(root(), 'app') : join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'anser-launcher'))
export const command = () => (windows ? join(root(), 'bin', 'anser-launcher.cmd') : join(homedir(), '.local', 'bin', 'anser-launcher'))
/** What runs now: in its place, or where it is worked on. */
export const program = () => join(here, 'anser-launcher.mjs')

/** What a terminal calls it by: the name alone where that is found. */
export const called = () => (find('anser-launcher', process.env.PATH, []) === command() ? 'anser-launcher' : /\s/.test(command()) ? `"${command()}"` : command())

/** The name that stays when Node.js is updated: the real path has the version in it. Also when it has just been updated under this process. */
export function node() {
  const real = (/** @type {string} */ path) => (existsSync(path) ? realpathSync(path) : path)
  const names = [find('node'), isAbsolute(process.argv0) ? process.argv0 : null].filter((one) => one !== null)
  return names.find((one) => real(one) !== one && real(one) === real(process.execPath)) ?? (existsSync(process.execPath) ? process.execPath : (names.find(existsSync) ?? process.execPath))
}

/** From where it was unpacked into its place. What runs from there goes on: it has read its files. @param {string} [from] */
export function putInPlace(from = here) {
  const to = place()
  if (existsSync(command()) && !readFileSync(command(), 'utf8').includes(MARK)) throw new Error(`${command()} is there already, and is not from this installer. Move it away first.`)
  if (from !== to) {
    const [fresh, old] = [`${to}.new`, `${to}.old`]
    for (const one of [fresh, old]) rmSync(one, { recursive: true, force: true })
    mkdirSync(dirname(to), { recursive: true })
    cpSync(from, fresh, { recursive: true, filter: (path) => !/[\\/]node_modules$/.test(path) })
    if (existsSync(to)) renameSync(to, old)
    renameSync(fresh, to)
    rmSync(old, { recursive: true, force: true })
  }
  mkdirSync(dirname(command()), { recursive: true })
  const file = join(to, 'anser-launcher.mjs')
  const text = windows ? `@rem ${MARK}\r\n@"${node()}" "${file}" %*\r\n` : `#!/bin/sh\n# ${MARK}\nnode='${node().replace(/'/g, `'\\''`)}'\n[ -x "$node" ] || node=node\nexec "$node" '${file.replace(/'/g, `'\\''`)}' "$@"\n`
  writeFileSync(command(), text)
  chmodSync(command(), 0o755)
}

export function takeAway() {
  if (existsSync(command()) && readFileSync(command(), 'utf8').includes(MARK)) rmSync(command())
  rmSync(place(), { recursive: true, force: true })
}

/** @param {string} name @returns {Promise<Buffer>} */
async function fetched(name) {
  // For trying a release before it is one: a folder on this computer, never another address.
  const folder = process.env.ANSER_LAUNCHER_FILES
  if (folder) return readFileSync(join(folder, name))
  const response = await fetch(`${FILES}/${name}`, { signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error(`${FILES}/${name}: HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

/** The newest release, unpacked into a folder of its own. @returns {Promise<{folder: string, version: string, done: () => void}>} */
export async function newest() {
  const [archive, sums] = await Promise.all([fetched(ARCHIVE), fetched(SUMS)])
  const sum = createHash('sha256').update(archive).digest('hex')
  if (!sums.toString().split('\n').some((line) => line.trim().split(/\s+\*?/).join(' ') === `${sum} ${ARCHIVE}`)) throw new Error(`${ARCHIVE} is not the file that ${SUMS} names. Nothing was changed.`)
  const work = mkdtempSync(join(tmpdir(), 'anser-launcher-'))
  const done = () => rmSync(work, { recursive: true, force: true })
  try {
    writeFileSync(join(work, ARCHIVE), archive)
    const tar = windows ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
    const { code, err } = await ask(tar, ['-xzf', join(work, ARCHIVE), '-C', work], { timeout: 60_000 })
    if (code !== 0) throw new Error(`tar: ${err.trim().slice(0, 200)}`)
    const folder = join(work, 'anser-launcher')
    return { folder, version: JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).version, done }
  } catch (error) {
    done()
    throw error
  }
}
