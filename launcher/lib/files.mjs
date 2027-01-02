/** The launcher's own files: JSON that outlives a crash, and locks between processes. */
import { randomBytes } from 'node:crypto'
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'

/** @param {unknown} error */
const code = (error) => /** @type {NodeJS.ErrnoException} */ (error)?.code

/** Under another name first, then renamed: never half a file. @param {string} path @param {string} text */
export function writeText(path, text) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const beside = `${path}.${process.pid}.${randomBytes(4).toString('hex')}`
  const file = openSync(beside, 'wx', 0o600)
  try {
    writeSync(file, text)
    fsyncSync(file)
  } finally {
    closeSync(file)
  }
  for (let round = 1; ; round += 1) {
    try {
      return renameSync(beside, path)
    } catch (error) {
      // On Windows a file that somebody reads at this moment, a scanner for one, cannot be replaced.
      if (process.platform === 'win32' && round < 20 && ['EPERM', 'EACCES', 'EBUSY'].includes(code(error) ?? '')) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
        continue
      }
      rmSync(beside, { force: true })
      throw error
    }
  }
}

/** @param {string} path @param {unknown} value */
export const writeJson = (path, value) => writeText(path, JSON.stringify(value, null, 1) + '\n')

/** `missing` when there is no such file. One that cannot be read or understood throws: it is not the same as none.
 * @template T @param {string} path @param {T} missing @returns {T} */
export function readJson(path, missing) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if (code(error) === 'ENOENT' || code(error) === 'ENOTDIR') return missing
    throw error
  }
  return JSON.parse(text)
}

/**
 * @typedef {import('./processes.mjs').Process} Process
 * @typedef {{free: () => void, hand: (to: Process) => void}} Held `hand`: it is another one's from now on, and free when that is gone
 *
 * Takes a lock, or gives null while a living process holds it. One whose holder is gone is taken over.
 * @param {string} path
 * @param {(holder: Process) => Promise<'alive' | 'gone' | 'unknown'>} look
 * @param {Process} me
 * @returns {Promise<Held | null>}
 */
export async function lock(path, look, me) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const marked = (/** @type {Process} */ who) => JSON.stringify({ ...who, mark: randomBytes(8).toString('hex') })
  let mine = marked(me)
  const isMine = () => {
    try {
      return readFileSync(path, 'utf8') === mine
    } catch (error) {
      if (code(error) === 'ENOENT') return false
      throw error
    }
  }
  const held = {
    free: () => {
      if (isMine()) rmSync(path, { force: true })
    },
    hand: (/** @type {Process} */ to) => {
      if (isMine()) writeText(path, (mine = marked(to)))
    }
  }
  for (let round = 0; round < 3; round += 1) {
    const beside = `${path}.${process.pid}.${randomBytes(4).toString('hex')}`
    // Linked when it is whole: nobody ever reads an empty one.
    writeText(beside, mine)
    try {
      linkSync(beside, path)
      return held
    } catch (error) {
      if (code(error) !== 'EEXIST') throw error
    } finally {
      rmSync(beside, { force: true })
    }
    let there
    try {
      there = readFileSync(path, 'utf8')
    } catch (error) {
      if (code(error) === 'ENOENT') continue
      throw error
    }
    let holder
    try {
      holder = JSON.parse(there)
    } catch {
      return null
    }
    if ((await look(holder)) !== 'gone') return null
    const old = `${path}.old.${randomBytes(4).toString('hex')}`
    try {
      renameSync(path, old)
    } catch (error) {
      if (code(error) === 'ENOENT') continue
      throw error
    }
    try {
      // Somebody else was faster, and this is theirs: put it back.
      if (readFileSync(old, 'utf8') !== there) {
        linkSync(old, path)
        return null
      }
    } catch (error) {
      if (code(error) !== 'EEXIST') throw error
      return null
    } finally {
      rmSync(old, { force: true })
    }
  }
  return null
}

/** Takes away a lock that was handed on to this process. @param {string} path @param {number} pid */
export function unlock(path, pid) {
  try {
    if (JSON.parse(readFileSync(path, 'utf8')).pid === pid) rmSync(path, { force: true })
  } catch {
    // None, or one that nobody can read: it holds until somebody looks at it.
  }
}
