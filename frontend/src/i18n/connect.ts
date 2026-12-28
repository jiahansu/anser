/**
 * What the connect page says to an agent and about a CLI, composed in the page's language from the catalogues and the
 * facts of `GET /connect` (doc/architecture.md section 8, "Universal setup prompt"). The server sends no sentence.
 */
import type { ConnectBrand, ConnectOut, ConnectStep } from '../api/types.ts'
import { t, tCode } from './index.ts'

/** What the text takes beside the facts of the server: the group by its id, and the user's connect code. A stand-in for the
    one that is missing: shown, and never copied. */
const given = (group: string, code: string) => ({ group: group || t('connect.group.placeholder'), code: code || t('connect.code.placeholder') })

/** One text for any CLI, pasted before and after the reload: add the server with the one command of that CLI, say how
    it is loaded and stop; with the tools there, join. Lines come from `setup_commands` and from every CLI that has a
    `reload_command`. `connect.prompt.*` is version 16 of the wording, character for character
    (`tests/unit/connect.test.ts` holds it in every language): reword it only together with a trial. */
export function setupPrompt(setup: ConnectOut, group: string, code: string): string {
  const named = { server: setup.server, url: setup.mcp_url, email: setup.email, ...given(group, code) }
  return [
    t('connect.prompt.head', named),
    ...setup.setup_commands.map(({ name, command }) => t('connect.prompt.command', { name, command })),
    t('connect.prompt.afterCommands', named),
    ...setup.items.flatMap((item) => (item.reload_command ? [t('connect.prompt.reload', { name: brandName(item), command: item.reload_command })] : [])),
    t('connect.prompt.rest', named),
  ].join('\n')
}

/** The sentence above a step. A kind this version has no sentence for shows its code. */
export function stepTitle(step: Pick<ConnectStep, 'kind' | 'path'>): string {
  return tCode('connect.step', step.kind, { path: step.path ?? '' }) ?? step.kind
}

/** A CLI as the page calls it: the product's name as sent, with the page's own words where the server has none. */
export const brandName = (item: Pick<ConnectBrand, 'name'>): string => item.name ?? t('components.brand.other')

/** The CLI whose running session loads a new server on a command: its user is told what that command prints. */
export function reloading(setup: ConnectOut): { name: string; command: string } | null {
  const item = setup.items.find((entry) => entry.brand === 'claude-code' && entry.reload_command)
  return item ? { name: brandName(item), command: item.reload_command! } : null
}

/** What the reload command prints when all is well: it counts the servers of plugins, and ours is none. */
export const RELOAD_SAYS = '0 plugin MCP servers'

/** What a person meets in the terminal, for the help page, which asks for no setup facts. `tests/unit/help.test.ts` holds
    server and command against the hub's own answer. `status`: lists the MCP servers of a session with their state. */
export const IN_TERMINAL = { server: 'yanshu', name: 'Claude Code', command: '/reload-plugins', line: RELOAD_SAYS, status: '/mcp' } as const
