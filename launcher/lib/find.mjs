/** Where a program lies. Asked for once, at setup: a service does not have the PATH of the user's terminal. */
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

// Where installers put programs, for when the PATH is a service's own.
const USUAL = process.platform === 'win32' ? [join(homedir(), '.local', 'bin')] : [join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']

/** @param {string} name @param {string} [path] @param {string[]} [also] @returns {string | null} */
export function find(name, path = process.env.PATH ?? '', also = USUAL) {
  const ends = process.platform === 'win32' ? ['.exe', '.cmd'] : ['']
  for (const folder of [...path.split(delimiter), ...also]) {
    if (!folder) continue
    for (const end of ends) {
      const file = join(folder, name + end)
      try {
        accessSync(file, constants.X_OK)
        if (statSync(file).isFile()) return file
      } catch {
        // Not here.
      }
    }
  }
  return null
}
