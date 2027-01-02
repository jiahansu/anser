/** The two packages that terminals on Windows need (lib/holder.mjs): of each what runs, and its licence. */
import { cpSync } from 'node:fs'
import { join } from 'node:path'

/** @type {Record<string, RegExp>} */
const PACKAGES = {
  'node-pty': /^(package\.json|LICENSE|lib(\/(?!.*(\.test\.js|\.map)$).*)?|prebuilds|prebuilds\/win32-(x64|arm64)(\/conpty\.node)?)?$/,
  '@xterm/headless': /^(package\.json|README\.md|lib-headless(\/xterm-headless\.js)?)?$/
}
export const packages = Object.keys(PACKAGES)

/** @param {string} from a folder with `node_modules` @param {string} to */
export function takePackages(from, to) {
  for (const [name, wanted] of Object.entries(PACKAGES)) {
    const source = join(from, 'node_modules', name)
    cpSync(source, join(to, 'node_modules', name), { recursive: true, filter: (path) => wanted.test(path.slice(source.length + 1).replaceAll('\\', '/')) })
  }
}
