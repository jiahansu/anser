/** `setup`: lets this computer in on a hub, and asks what may be done here. Once more: what was answered before stays, but for what is asked. */
import { readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { ClaudeCode } from './claude-code.mjs'
import { plainEnv } from './environment.mjs'
import { find } from './find.mjs'
import { real } from './folders.mjs'
import { Hub } from './hub.mjs'
import { tagOf } from './key.mjs'
import { pair } from './pair.mjs'
import { lingers, linger } from './service.mjs'

/** @typedef {import('./home.mjs').Settings} Settings */

const say = (/** @type {string} */ text) => console.log(text)
/** Programs of each CLI that the hub knows an agent by. Only the first can be opened by this version. */
export const CLIS = { 'claude-code': 'claude', codex: 'codex', antigravity: 'agy' }

/** What is installed, as this terminal finds it: a service would not. @param {Settings} settings */
export function lookAround(settings) {
  settings.path = process.env.PATH
  settings.lang = process.env.LANG
  settings.tmux = find('tmux') ?? undefined
  for (const [cli, name] of Object.entries(CLIS)) {
    const program = find(name)
    if (program) settings.clis[cli] = { ...settings.clis[cli], program }
    else delete settings.clis[cli]
  }
  if (settings.clis['claude-code'] && process.env.CLAUDE_CONFIG_DIR) settings.clis['claude-code'].home = process.env.CLAUDE_CONFIG_DIR
}

export const TMUX_HINT = process.platform === 'darwin' ? 'brew install tmux' : 'your package manager has it, for example: sudo apt install tmux'

/** As its user typed it. @param {string} path */
export const typed = (path) => real(resolve(path.replace(/^~(?=[/\\]|$)/, homedir())))

/** @param {Settings} settings @param {string} path */
export function addFolder(settings, path) {
  const folder = typed(path)
  // Read, not only looked at: macOS asks for such a folder now, while somebody sits here.
  readdirSync(folder)
  if (!settings.folders.some((one) => one.path === folder)) settings.folders.push({ path: folder })
  return folder
}

/** Where its user keeps projects, as far as the agents that are open here tell: the folders above theirs.
 * @param {import('./home.mjs').Home} home @param {ClaudeCode} claude @returns {Promise<string[]>} */
async function guessed(home, claude) {
  const hub = new Hub(home.hub, home.key())
  const { list } = await hub.poll(null)
  const tags = new Set(list?.agents?.map((/** @type {{tag: string}} */ one) => one.tag))
  const above = (await claude.sessions()).filter((one) => one.process === 'alive' && tags.has(tagOf(hub.key, claude.cli, one.id))).map((one) => dirname(real(one.cwd)))
  return [...new Set(above)].filter((one) => one !== real(homedir()) && one !== dirname(one) && one !== dirname(real(homedir()))).sort()
}

/**
 * @param {import('./home.mjs').Home} home @param {import('./terminal.mjs').Terminal} terminal
 * @param {{version: string, service: import('./service.mjs').Service | null}} with
 * @returns {Promise<{autostart: boolean} | null>} null: its user said no
 */
export async function setup(home, terminal, { version, service }) {
  const settings = home.settings()
  lookAround(settings)
  if (!settings.tmux && process.platform !== 'win32') say(`tmux is missing: no agent can be opened until it is there. ${TMUX_HINT}`)
  const found = Object.entries(settings.clis).map(([cli, { program }]) => `  ${cli.padEnd(12)} ${program}${cli === 'claude-code' ? '' : '  (cannot be opened yet)'}`)
  say(found.length ? `Found:\n${found.join('\n')}` : 'None of the CLIs was found: claude, codex, agy. Install one, then run this again.')
  home.keep(settings)

  const code = await terminal.line(`Connect code, from ${home.hub}: `)
  const account = await pair(home, { code, version, show: (approval) => say(`\nApproval code: ${approval}\nOn ${home.hub} press the same one. Waiting ...`) })
  say('')
  if (terminal.asks() && !(await terminal.yes(`${account} on ${home.hub} can then open agents on this computer, as you. Is that right?`, false))) {
    await new Hub(home.hub, home.key()).leave().catch(() => say(`It could not be taken back: remove this computer on ${home.hub}.`))
    home.remove()
    return null
  }
  settings.account = account

  const claude = settings.clis['claude-code']
  const cli = claude && new ClaudeCode({ ...claude, env: plainEnv(settings) })
  const may = await terminal.pick('May the hub open new agents here too, when you press for it?', ['Yes', 'No: only open again what was open here'])
  settings.new = may === 1 ? 'no' : 'same-folder'
  if (may === 0 && terminal.asks()) {
    const guess = cli && !settings.folders.length ? await guessed(home, cli).catch(() => []) : settings.folders.map((one) => one.path)
    say(`Which folders hold your projects? A new agent may then be opened in each of them and in every folder right inside.${guess.length ? `\n${guess.map((one) => `  ${one}`).join('\n')}` : ''}`)
    const words = { first: guess.length ? 'Enter: these. Or a folder of yours, or - for none: ' : 'Folder (Enter: only where an agent of mine runs already): ', more: 'One more (Enter: no more): ' }
    settings.folders = []
    for (;;) {
      const path = await terminal.line(settings.folders.length ? words.more : words.first)
      const chosen = path && path !== '-' ? [path] : !path && !settings.folders.length ? guess : []
      for (const one of chosen) {
        if (typed(one) === real(homedir())) say('  That is your whole home folder: each folder in it.')
        try {
          say(`  ${addFolder(settings, one)}`)
        } catch (error) {
          say(`  ${/** @type {Error} */ (error).message}`)
        }
      }
      if (!path || path === '-') break
    }
    if (settings.folders.length) settings.new = 'folders'
  }
  if (claude && cli?.skipsPermissions()) {
    const may = await terminal.yes('Claude Code is set to run everything without asking for permission. May agents be opened like that from the hub?', false)
    claude.skipped_permissions = may ? 'allowed' : undefined
  }
  home.keep(settings)

  const autostart = service !== null && (await terminal.yes('Start the launcher whenever you sign in to this computer?', true))
  if (autostart && (await lingers()) === false) {
    if (await terminal.yes('Also when it starts and nobody has signed in yet, as on a server? (loginctl enable-linger)', true)) {
      await linger().catch((error) => say(`${error.message}\nAsk an administrator: sudo loginctl enable-linger ${process.env.USER ?? ''}`))
    } else say('After a reboot it starts when you sign in. For a server: loginctl enable-linger')
  }
  return { autostart }
}
