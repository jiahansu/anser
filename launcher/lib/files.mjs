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
  try {
    renameSync(beside, path)
  } catch (error) {
    rmSync(beside, { force: true })
    throw error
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
 * Takes a lock, or gives null while a living process holds it. One whose holder is gone is taken over.
 * @param {string} path
 * @param {(holder: {pid: number, start: number | null}) => Promise<'alive' | 'gone' | 'unknown'>} look
 * @param {{pid: number, start: number | null}} me
 * @returns {Promise<(() => void) | null>} gives it back
 */
export async function lock(path, look, me) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const mine = JSON.stringify({ ...me, mark: randomBytes(8).toString('hex') })
  const give = () => {
    try {
      if (readFileSync(path, 'utf8') === mine) rmSync(path, { force: true })
    } catch (error) {
      if (code(error) !== 'ENOENT') throw error
    }
  }
  for (let round = 0; round < 3; round += 1) {
    const beside = `${path}.${process.pid}.${randomBytes(4).toString('hex')}`
    // Linked when it is whole: nobody ever reads an empty one.
    writeText(beside, mine)
    try {
      linkSync(beside, path)
      return give
    } catch (error) {
      if (code(error) !== 'EEXIST') throw error
    } finally {
      rmSync(beside, { force: true })
    }
    let held
    try {
      held = readFileSync(path, 'utf8')
    } catch (error) {
      if (code(error) === 'ENOENT') continue
      throw error
    }
    let holder
    try {
      holder = JSON.parse(held)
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
      if (readFileSync(old, 'utf8') !== held) {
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
