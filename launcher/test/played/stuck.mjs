/** Loaded into the process that looks into folders: the one named in STUCK never answers, and holds a thread, as a dead network drive does. */
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

const { readdir } = fs.promises
fs.promises.readdir = /** @type {any} */ (async (/** @type {string} */ path, /** @type {any} */ options) => {
  // A pipe that nobody writes into.
  if (path.startsWith(process.env.STUCK ?? '\0')) await fs.promises.open(`${process.env.STUCK}.pipe`, 'r')
  return readdir(path, options)
})
syncBuiltinESMExports()
