/** The program's own place on this computer. The installers only fetch and unpack: what comes after is the same on every system. */
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readJson } from './files.mjs'
import { find } from './find.mjs'
import { root } from './home.mjs'
import { takePackages } from './packages.mjs'
import { packed, registry, tell } from './windows.mjs'

/** By this line a file of that name is known as ours. */
const MARK = 'anser-launcher: made by its installer'

const windows = process.platform === 'win32'
export const here = dirname(dirname(fileURLToPath(import.meta.url)))
export const place = () => (windows ? join(root(), 'app') : join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'anser-launcher'))
export const command = () => (windows ? join(root(), 'bin', 'anser-launcher.cmd') : join(homedir(), '.local', 'bin', 'anser-launcher'))
/** The version in its place, if there is one. @returns {string | null} */
export const installed = () => readJson(join(place(), 'package.json'), { version: null }).version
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

/** A scanner reads what has just been written, and for that time Windows renames and removes nothing of it. @param {() => void} work */
function patient(work) {
  for (let round = 0; ; round += 1) {
    try {
      return work()
    } catch (error) {
      if (!windows || round > 50) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200)
    }
  }
}

/** On Windows its old shell reads the file with the letters of the console: no folder of the account is written out.
 * @param {string} path */
function forShell(path) {
  for (const name of ['LOCALAPPDATA', 'APPDATA', 'USERPROFILE']) {
    const folder = process.env[name]
    if (folder && path.toLowerCase().startsWith(`${folder.toLowerCase()}\\`)) return `%${name}%${path.slice(folder.length).replaceAll('%', '%%')}`
  }
  return /^[\x20-\x7e]+$/.test(path) ? path.replaceAll('%', '%%') : 'node'
}

/** From where it was unpacked into its place. What runs from there goes on: it has read its files. @param {string} [from] */
export function putInPlace(from = here) {
  const to = place()
  if (existsSync(command()) && !readFileSync(command(), 'utf8').includes(MARK)) throw new Error(`${command()} is there already, and is not from this installer. Move it away first.`)
  if (from !== to) {
    const [fresh, old] = [`${to}.new`, `${to}.old`]
    for (const one of [fresh, old]) patient(() => rmSync(one, { recursive: true, force: true }))
    mkdirSync(dirname(to), { recursive: true })
    cpSync(from, fresh, { recursive: true, filter: (path) => !/[\\/]node_modules$/.test(path) })
    if (windows) takePackages(from, fresh)
    if (existsSync(to)) patient(() => renameSync(to, old))
    try {
      patient(() => renameSync(fresh, to))
    } catch (error) {
      if (existsSync(old)) renameSync(old, to)
      throw error
    }
    try {
      patient(() => rmSync(old, { recursive: true, force: true }))
    } catch {
      // The next one takes it away.
    }
  }
  mkdirSync(dirname(command()), { recursive: true })
  const file = join(to, 'anser-launcher.mjs')
  // npm's own way: the shell has left the file before the program runs, which may take it away, and the program's exit code is the last word.
  const text = windows
    ? [`@rem ${MARK}`, '@setlocal', `@set "ANSER_NODE=${forShell(node())}"`, '@if not exist "%ANSER_NODE%" set "ANSER_NODE=node"', '@endlocal & goto #_undefined_# 2>nul || title %COMSPEC% & "%ANSER_NODE%" "%~dp0..\\app\\anser-launcher.mjs" %*', ''].join('\r\n')
    : `#!/bin/sh\n# ${MARK}\nnode='${node().replace(/'/g, `'\\''`)}'\n[ -x "$node" ] || node=node\nexec "$node" '${file.replace(/'/g, `'\\''`)}' "$@"\n`
  writeFileSync(command(), text)
  chmodSync(command(), 0o755)
}

/** Windows: its folder in the PATH of the account, or not any more. What others wrote there stays as it is, with its variables. Not for a trial in a
 * folder of its own. @param {boolean} wanted */
export async function inPath(wanted) {
  if (!windows || process.env.ANSER_LAUNCHER_HOME) return
  const bin = dirname(command())
  const now = await registry('Environment', 'Path')
  if (now === undefined) return
  const same = (/** @type {string} */ one) => one.replace(/%(\w+)%/g, (all, name) => process.env[name] ?? all).replace(/\\$/, '').toLowerCase() === bin.toLowerCase()
  const all = (now ?? '').split(';').filter(Boolean)
  if (all.some(same) === wanted) return
  await tell('path', packed((wanted ? [...all, bin] : all.filter((one) => !same(one))).join(';')))
}

export function takeAway() {
  if (existsSync(command()) && readFileSync(command(), 'utf8').includes(MARK)) rmSync(command())
  patient(() => rmSync(place(), { recursive: true, force: true }))
}
