/**
 * In which conversation was a tool called? Claude Code writes the id of each call into the file of the conversation that made it, and the hub asks
 * for one that it knows nowhere else: after `/clear` an agent goes on in another conversation without a word.
 *
 * The only place where the launcher reads what stands in conversations, private ones among them. Bytes are compared with that id: nothing else of
 * them is looked at, kept, logged or handed on.
 */
import { open } from 'node:fs/promises'

/** From the end: the call has just been made, and such a file may have hundreds of MB. */
const TAIL = 8 * 1024 * 1024
const PIECE = 1024 * 1024

export const isCall = (/** @type {unknown} */ call) => typeof call === 'string' && /^toolu_[A-Za-z0-9]{8,64}$/.test(call)

/** As the call itself stands there. Where somebody only speaks of it, or has pasted it, its quotes are written in another way. */
const written = (/** @type {string} */ call) => Buffer.from(`"id":"${call}"`)

export class Calls {
  /** Up to where a file was looked through for a call, and whether it was there. @type {Map<string, {to: number, there: boolean}>} */
  #seen = new Map()

  /** @param {string} path @param {string[]} calls @returns {Promise<string[]>} those that were made there. Throws when it cannot be read */
  async #in(path, calls) {
    let file
    try {
      file = await open(path, 'r')
    } catch (error) {
      // A conversation that nobody has said anything in has none yet.
      if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return []
      throw error
    }
    try {
      const is = await file.stat()
      // Windows opens a folder too, with nothing in it.
      if (!is.isFile()) throw new Error('no file')
      const { size } = is
      const wanted = calls.map((call) => {
        const before = this.#seen.get(`${path} ${call}`)
        // Shorter than before: it is another one.
        const known = before && before.to <= size ? before : undefined
        const sought = written(call)
        // The last time it may have been written just then.
        const from = Math.max(0, known ? known.to - sought.length : size - TAIL)
        return { call, sought, from, there: known?.there ?? false }
      })
      const longest = Math.max(...wanted.map(({ sought }) => sought.length))
      const piece = Buffer.alloc(PIECE)
      for (let at = Math.min(...wanted.map(({ from, there }) => (there ? size : from))); at < size; ) {
        const { bytesRead } = await file.read(piece, 0, Math.min(PIECE, size - at), at)
        if (!bytesRead) break
        const read = piece.subarray(0, bytesRead)
        for (const one of wanted) one.there ||= read.includes(one.sought)
        if (at + bytesRead >= size || wanted.every(({ there }) => there)) break
        at += Math.max(1, bytesRead - longest)
      }
      for (const { call, there } of wanted) this.#seen.set(`${path} ${call}`, { to: size, there })
      return wanted.filter(({ there }) => there).map(({ call }) => call)
    } finally {
      await file.close()
    }
  }

  /** @template T @param {{files: string[], is: T}[]} conversations all that are open, or may be @param {string[]} calls
   * @returns {Promise<Map<string, T>>} only where exactly one of them has it. Throws when one cannot be read: it could be a second one */
  async find(conversations, calls) {
    for (const key of this.#seen.keys()) if (!calls.includes(key.slice(key.lastIndexOf(' ') + 1))) this.#seen.delete(key)
    /** @type {Map<string, T[]>} */
    const found = new Map(calls.map((call) => [call, []]))
    for (const { files, is } of conversations) {
      const there = new Set((await Promise.all(files.map((path) => this.#in(path, calls)))).flat())
      for (const call of there) found.get(call)?.push(is)
    }
    return new Map([...found].flatMap(([call, all]) => (all.length === 1 ? [[call, all[0]]] : [])))
  }
}
