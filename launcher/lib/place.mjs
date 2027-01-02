/** Where agents live on this system. */
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { plainEnv } from './environment.mjs'
import { find } from './find.mjs'
import { Holders } from './holders.mjs'
import { root } from './home.mjs'
import { Tmux } from './tmux.mjs'

/** @typedef {Tmux | Holders} Place */

/** Not tmux, but terminals of its own. */
export const own = process.platform === 'win32' || process.env.ANSER_LAUNCHER_TERMINALS === 'own'
const copies = () => join(root(), 'holder')

/** @param {import('./home.mjs').Home} home @param {import('./home.mjs').Settings} [settings] @returns {Place} */
export const placeOf = (home, settings = home.settings()) =>
  own ? new Holders({ folder: home.terminals, copies: copies() }) : new Tmux({ program: settings.tmux ?? '', socket: home.socket, settings: home.path('tmux.conf'), env: plainEnv(settings) })

/** Of hubs that are gone from here as well: takes away what leads to nothing any more. @param {string} [tmux] @returns {Promise<boolean>} nothing is
 * open. Not known is not "nothing" */
export async function nothingOpen(tmux = find('tmux') ?? '') {
  const all = existsSync(root()) ? readdirSync(root()).filter((one) => one.endsWith(own ? '.terminals' : '.tmux')).map((one) => join(root(), one)) : []
  const states = await Promise.all(all.map((path) => (own ? new Holders({ folder: path, copies: copies() }) : new Tmux({ program: tmux, socket: path, settings: '', env: process.env })).list().catch(() => null)))
  for (const [index, path] of all.entries()) if (states[index]?.length === 0) rmSync(path, { recursive: true, force: true })
  return states.every((one) => one?.length === 0)
}
