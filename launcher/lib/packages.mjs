/**
 * The two packages that terminals on Windows need (lib/holder.mjs): of each what runs, and its licence.
 *
 * One change: node-pty hands on what a terminal says through one more pipe, which every account of the computer may read, for as long as the
 * terminal lives. Here it takes nobody any more once its own other end has come.
 */
import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** @type {Record<string, RegExp>} */
const PACKAGES = {
  'node-pty': /^(package\.json|LICENSE|lib(\/(?!.*(\.test\.js|\.map)$).*)?|prebuilds|prebuilds\/win32-(x64|arm64)(\/conpty\.node)?)?$/,
  '@xterm/headless': /^(package\.json|README\.md|lib-headless(\/xterm-headless\.js)?)?$/
}
export const packages = Object.keys(PACKAGES)
const OPEN = 'net_1.createServer(function (workerSocket) {\n'
const SHUT = `${OPEN}        server.close(); workerSocket.on('error', function () { });\n`

/** @param {string} from a folder with `node_modules` @param {string} to */
export function takePackages(from, to) {
  for (const [name, wanted] of Object.entries(PACKAGES)) {
    const source = join(from, 'node_modules', name)
    cpSync(source, join(to, 'node_modules', name), { recursive: true, filter: (path) => wanted.test(path.slice(source.length + 1).replaceAll('\\', '/')) })
  }
  const worker = join(to, 'node_modules', 'node-pty', 'lib', 'worker', 'conoutSocketWorker.js')
  const text = readFileSync(worker, 'utf8')
  if (text.includes(SHUT)) return
  if (!text.includes(OPEN)) throw new Error('This node-pty is another one: who may read its second pipe?')
  writeFileSync(worker, text.replace(OPEN, SHUT))
}
