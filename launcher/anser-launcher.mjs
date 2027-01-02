#!/usr/bin/env node
/** The commands of the launcher. */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { ClaudeCode } from './lib/claude-code.mjs'
import { lock, readJson } from './lib/files.mjs'
import { find } from './lib/find.mjs'
import { cleanEnv, Home } from './lib/home.mjs'
import { Hub } from './lib/hub.mjs'
import { Launcher } from './lib/launcher.mjs'
import { NotLetIn, pair } from './lib/pair.mjs'
import { identify, self } from './lib/processes.mjs'
import { Tmux } from './lib/tmux.mjs'

/** @type {{version: string}} */
const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8'))
const USE = `anser-launcher setup <address of the hub>
anser-launcher status | run [address]
anser-launcher open <agent or run> [address]    shows a session that was opened here; Ctrl-b d leaves it, and it goes on
The address is needed only where more than one hub is set up.`

/** @param {Home} home */
function placeOf(home) {
  const settings = home.settings()
  return new Tmux({ program: settings.tmux ?? '', socket: home.socket, settings: home.path('tmux.conf'), env: cleanEnv(settings) })
}

/** @param {Home} home @param {AbortSignal} until */
function launcherOf(home, until) {
  const settings = home.settings()
  const env = cleanEnv(settings)
  const claude = settings.clis['claude-code']
  return new Launcher({
    home,
    hub: new Hub(home.hub, home.key(), until),
    clis: claude ? [new ClaudeCode({ ...claude, env })] : [],
    place: placeOf(home),
    version,
    log: (line) => console.error(`${new Date().toISOString()} ${line}`)
  })
}

/** @param {Home} home */
async function setup(home) {
  const settings = home.settings()
  const claude = find('claude')
  settings.path = process.env.PATH
  settings.lang = process.env.LANG
  settings.tmux = find('tmux') ?? undefined
  if (claude) settings.clis['claude-code'] = { ...settings.clis['claude-code'], program: claude, ...(process.env.CLAUDE_CONFIG_DIR && { home: process.env.CLAUDE_CONFIG_DIR }) }
  console.log(`Claude Code: ${claude ?? 'not found'}\ntmux: ${settings.tmux ?? 'not found; agents cannot be opened without it'}`)
  home.keep(settings)
  const input = createInterface({ input: process.stdin, output: process.stderr })
  const code = (await input.question(`Connect code (on ${home.hub}): `)).trim()
  input.close()
  const show = (/** @type {string} */ approval) => console.log(`Approval code: ${approval}\nPress the same one on ${home.hub}. Waiting ...`)
  const account = await pair(home, { code, version, show })
  home.keep({ ...home.settings(), account })
  console.log(`${account} on ${home.hub} can open agents on this computer.`)
}

/** @param {Home} home */
async function run(home) {
  if (!home.isSetUp()) throw new Error(`Not set up: anser-launcher setup ${home.hub}`)
  if (existsSync(home.path('revoked.json'))) return console.log('Its access was revoked. To let it in again: anser-launcher setup ' + home.hub)
  const free = await lock(join(home.folder, 'running.lock'), async (holder) => (await identify([holder]))[0], await self())
  if (!free) throw new Error('It runs already.')
  const end = new AbortController()
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, () => end.abort())
  try {
    await launcherOf(home, end.signal).work(end.signal)
  } finally {
    free()
  }
}

/** @param {Home} home */
async function status(home) {
  const settings = home.settings()
  const last = readJson(home.path('last.json'), { at: null })
  const trouble = readJson(home.path('trouble.json'), null)
  const agents = Object.entries(readJson(home.path('seen.json'), {})).map(([agent_id, { state, since, cwd }]) => ({ agent_id, state, since, cwd }))
  console.log(JSON.stringify({ hub: home.hub, account: settings.account ?? null, set_up: home.isSetUp(), revoked: existsSync(home.path('revoked.json')), last, trouble, agents }, null, 1))
}

/** @param {Home} home @param {string} id an agent's, or that of a run whose agent has not joined yet */
async function open(home, id) {
  const place = placeOf(home)
  const terminals = place.isThere() ? await place.list() : []
  // The newest first: the older one of the same name holds another conversation by now.
  const one = terminals.find((each) => each.run === id) ?? terminals.findLast((each) => each.name === id || each.name.startsWith(`${id}-`))
  if (!one) throw new Error(`${id}: not open in a terminal of the launcher`)
  process.exitCode = await place.show(one.name)
}

/** @param {string | undefined} hub @returns {Home} */
function homeOf(hub) {
  if (hub) return new Home(hub)
  const [home, more] = Home.all()
  if (!home) throw new Error('Not set up: anser-launcher setup <address of the hub>')
  if (more) throw new Error(`More than one hub is set up here; add its address: ${Home.all().map((one) => one.hub).join(', ')}`)
  return home
}

const { positionals } = parseArgs({ allowPositionals: true, options: { json: { type: 'boolean' } } })
const [command, ...rest] = positionals
/** @type {Record<string, () => Promise<void>>} */
const commands = {
  setup: async () => setup(new Home(rest[0])),
  run: async () => run(homeOf(rest[0])),
  status: async () => status(homeOf(rest[0])),
  open: async () => open(homeOf(rest[1]), rest[0])
}
if (!Object.hasOwn(commands, command) || (['setup', 'open'].includes(command) && !rest[0])) {
  console.error(USE)
  process.exitCode = 2
} else {
  try {
    await commands[command]()
  } catch (error) {
    console.error(error instanceof NotLetIn ? `Not let in: ${error.word}` : /** @type {Error} */ (error).message)
    process.exitCode = 1
  }
}
