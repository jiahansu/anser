/** Where a program lies. Asked for once, at setup: a service does not have the PATH of the user's terminal. */
import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join, sep } from 'node:path'

// Where installers put programs, for when the PATH is a service's own.
const USUAL = process.platform === 'win32' ? [join(homedir(), '.local', 'bin')] : [join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']

/** fnm gives each terminal a link of its own, which a reboot takes away: what it leads to stays. @param {string} folder */
function lasting(folder) {
  const passing = folder.includes('fnm_multishells') || [process.env.XDG_RUNTIME_DIR, '/run/user', tmpdir()].some((one) => one && folder.startsWith(one + sep))
  if (!passing) return folder
  try {
    return realpathSync(folder)
  } catch {
    return folder
  }
}

/** A PATH to be written down. @param {string} path */
export const lastingPath = (path) => path.split(delimiter).map((one) => one && lasting(one)).join(delimiter)

/** @param {string} name @param {string} [path] @param {string[]} [also] @returns {string | null} */
export function find(name, path = process.env.PATH ?? '', also = USUAL) {
  const ends = process.platform === 'win32' ? ['.exe', '.cmd'] : ['']
  for (const folder of [...path.split(delimiter), ...also]) {
    if (!folder) continue
    for (const end of ends) {
      const file = join(lasting(folder), name + end)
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
