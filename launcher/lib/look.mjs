/** Looks into folders, in a process of its own: what does not answer (a network drive that is gone, macOS asking its user) holds up nothing else
 * there. Gets {path}, answers {path, real, code, inside}: `code` is empty when it could be read. */
import { readdir, realpath } from 'node:fs/promises'

/** @param {string} path */
export async function look(path) {
  try {
    const real = await realpath(path)
    const names = await readdir(path, { withFileTypes: true })
    // Hidden ones, links and what package managers fill are none.
    return { path, real, code: '', inside: names.filter((one) => one.isDirectory() && !one.name.startsWith('.') && one.name !== 'node_modules').map((one) => one.name).sort() }
  } catch (error) {
    return { path, real: path, code: /** @type {NodeJS.ErrnoException} */ (error).code ?? 'EIO', inside: [] }
  }
}

if (process.send && process.argv[2] === 'folders') {
  process.on('message', async (/** @type {{path: string}} */ { path }) => process.send?.(await look(path)))
  process.on('disconnect', () => process.exit())
}
