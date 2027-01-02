/** How a program is started. What npm installs on Windows is a script for its old shell, which takes quotes and percent signs in arguments for its
 * own: it is read for what it starts, and that is started. */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ask } from './processes.mjs'

const isScript = (/** @type {string} */ program) => process.platform === 'win32' && /\.(cmd|bat)$/i.test(program)

/** @param {string} text of a script @param {string} folder where it lies @returns {string[] | null} null: not one of npm's, or changed */
export function read(text, folder) {
  // The last line of it: "what runs it" "what it runs" %*
  const found = /"(%_prog%|%dp0%\\[^"%]+)"\s+(?:"%dp0%\\([^"%]+)"\s+)?%\*\s*$/i.exec(text)
  if (!found) return null
  const beside = (/** @type {string} */ path) => join(folder, ...path.split('\\'))
  const node = beside('node.exe')
  const first = found[1] !== '%_prog%' ? beside(found[1].slice(6)) : existsSync(node) ? node : process.execPath
  return [first, ...(found[2] ? [beside(found[2])] : [])]
}

/** @param {string} program @returns {string[] | null} null: a script that nobody can read here */
export function commandOf(program) {
  if (!isScript(program)) return [program]
  try {
    return read(readFileSync(program, 'utf8'), dirname(program))
  } catch {
    return null
  }
}

/** @param {string} program @param {string[]} args @param {Parameters<typeof ask>[2]} [how] */
export function call(program, args, how) {
  const [first, ...more] = commandOf(program) ?? [program]
  return ask(first, [...more, ...args], how)
}
