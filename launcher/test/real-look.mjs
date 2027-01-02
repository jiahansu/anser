/** For a while only: what the real Claude Code tells the launcher on a machine where nobody has signed in. */
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ClaudeCode } from '../lib/claude-code.mjs'
import { find } from '../lib/find.mjs'
import { ask } from '../lib/processes.mjs'

const [given] = process.argv.slice(2)
const program = given === 'npm' ? find('claude', process.env.PATH, []) : ['', '.exe'].map((end) => given + end).find((path) => existsSync(path)) ?? null
console.log('found:', program, '| by the launcher itself, with the PATH of this step:', find('claude'), '| without a PATH:', find('claude', ''))
if (!program) process.exit(1)
const timed = async (/** @type {string} */ what, /** @type {() => unknown} */ how) => {
  const begin = Date.now()
  const told = await Promise.resolve().then(how).catch((error) => `threw ${error.message}`)
  console.log(`${what} (${Date.now() - begin} ms):`, JSON.stringify(told)?.slice(0, 1500))
}
const claude = new ClaudeCode({ program, env: process.env })
await timed('version', () => claude.version())
await timed('version, once more', () => claude.version())
await timed('sessions', () => claude.sessions())
await timed('offers', () => claude.offers())
await timed('skips permissions', () => claude.skipsPermissions(process.cwd()))
await timed('agents --json', () => ask(program, ['agents', '--json']))
await timed('auth status', () => ask(program, ['auth', 'status']))
const home = join(homedir(), '.claude')
console.log('its folder:', existsSync(home) ? readdirSync(home).join(' ') : 'none')
