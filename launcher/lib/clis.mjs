/** The CLIs that the hub knows an agent by, under its words for them. */
import { Antigravity } from './antigravity.mjs'
import { ClaudeCode } from './claude-code.mjs'
import { plainEnv } from './environment.mjs'
import { OtherCli } from './other-cli.mjs'

/** @type {Record<string, {name: string, program: string, Cli?: typeof ClaudeCode | typeof Antigravity}>} without `Cli`: only named to the hub */
export const CLIS = {
  'claude-code': { name: 'Claude Code', program: 'claude', Cli: ClaudeCode },
  antigravity: { name: 'Antigravity', program: 'agy', Cli: Antigravity },
  codex: { name: 'Codex', program: 'codex' }
}

/** @param {import('./home.mjs').Settings} settings */
export function clisOf(settings) {
  // With the proxy and the certificate of its company: a list of models comes from outside.
  const env = { ...plainEnv(settings), ...settings.env }
  /** @type {(ClaudeCode | Antigravity)[]} */
  const clis = []
  /** @type {OtherCli[]} */
  const others = []
  for (const [cli, { Cli }] of Object.entries(CLIS)) {
    const own = Object.hasOwn(settings.clis, cli) ? settings.clis[cli] : undefined
    if (own && Cli) clis.push(new Cli({ ...own, env }))
    else if (own) others.push(new OtherCli({ cli, program: own.program, env }))
  }
  return { clis, others }
}
