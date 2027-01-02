/** `setup`: lets this computer in on a hub, and asks what may be done here. Once more: what was answered before stays, but for what is asked. */
import { readdirSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, resolve } from 'node:path'
import { CLIS, clisOf } from './clis.mjs'
import { find, lastingPath } from './find.mjs'
import { real } from './folders.mjs'
import { FRESH } from './home.mjs'
import { Hub } from './hub.mjs'
import { tagOf } from './key.mjs'
import { begun, pair } from './pair.mjs'
import { own, placeOf } from './place.mjs'
import { lingers, linger } from './service.mjs'

/** @typedef {import('./home.mjs').Settings} Settings */

const say = (/** @type {string} */ text) => console.log(text)

/** What a service does not know of itself, and without which it would not reach the hub where a company reads all traffic or has a proxy. */
const NET = ['NODE_EXTRA_CA_CERTS', 'NODE_USE_SYSTEM_CA', 'NODE_USE_ENV_PROXY', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy']

/** What is installed, as this terminal finds it: a service would not. @param {Settings} settings */
export function lookAround(settings) {
  settings.path = lastingPath(process.env.PATH ?? '')
  settings.lang = process.env.LANG
  settings.env = Object.fromEntries(NET.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])))
  settings.tmux = (!own && find('tmux')) || undefined
  for (const [cli, { program: name }] of Object.entries(CLIS)) {
    const program = find(name)
    if (program) settings.clis[cli] = { ...settings.clis[cli], program }
    else delete settings.clis[cli]
  }
  // Also when it is not set any more.
  if (settings.clis['claude-code']) settings.clis['claude-code'].home = process.env.CLAUDE_CONFIG_DIR || undefined
}

export const HINT = process.platform === 'win32' ? 'Windows 10 of 2019 or newer is needed' : process.platform === 'darwin' ? 'brew install tmux' : 'your package manager has it, for example: sudo apt install tmux'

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
 * @param {import('./home.mjs').Home} home @param {ReturnType<typeof clisOf>['clis']} clis @returns {Promise<string[]>} */
async function guessed(home, clis) {
  const hub = new Hub(home.hub, home.key(FRESH))
  const { list } = await hub.poll(null)
  const tags = new Set(list?.agents?.map((/** @type {{tag: string}} */ one) => one.tag))
  const above = await Promise.all(clis.map(async (cli) =>
    (await cli.sessions().catch(() => [])).filter((one) => one.process === 'alive' && tags.has(tagOf(hub.key, cli.cli, one.id))).map((one) => dirname(real(one.cwd)))))
  return [...new Set(above.flat())].filter((one) => one !== real(homedir()) && one !== dirname(one) && one !== dirname(real(homedir()))).sort()
}

/** Linux: what runs for this account ends with its last sign-out, the agents too, unless it was asked for otherwise.
 * @param {import('./terminal.mjs').Terminal} terminal */
export async function askLinger(terminal) {
  if ((await lingers()) !== false) return
  if (await terminal.yes('Also while nobody is signed in, as on a server? Without this, agents opened from the hub end when you sign out. (loginctl enable-linger)', true)) {
    await linger().catch((error) => say(`${error.message}\nAgents opened from the hub end when you sign out. An administrator can change that: sudo loginctl enable-linger ${userInfo().username}`))
  } else say('It starts when you sign in, and agents opened from the hub end when you sign out. To change that: loginctl enable-linger')
}

/**
 * @param {import('./home.mjs').Home} home @param {import('./terminal.mjs').Terminal} terminal
 * @param {{version: string, service: import('./service.mjs').Service | null, account: string | null}} with `account`: it is let in already, for this one
 * @returns {Promise<{autostart: boolean, settings: Settings} | null>} null: its user said no. Nothing is written down but a new key, beside the old one
 */
export async function setup(home, terminal, { version, service, account }) {
  const first = !home.isSetUp()
  const settings = home.settings()
  lookAround(settings)
  const place = placeOf(home, settings)
  if (!place.isThere()) say(`${own ? 'This Windows is too old' : 'tmux is missing'}: no agent can be opened. ${HINT}`)
  else if (!own && (await place.version())?.old) say(`This tmux is ${(await place.version())?.version}, and 3.0 or newer is needed: no agent can be opened.`)
  if (process.env.WSL_DISTRO_NAME) say('This is WSL: agents opened from the hub end when its last window is closed, and it does not start with the computer.')
  const found = Object.entries(settings.clis).map(([cli, { program }]) => `  ${cli.padEnd(12)} ${program}${clisOf(settings).clis.some((one) => one.cli === cli && one.resumes && one.command) ? '' : '  (cannot be opened yet)'}`)
  say(found.length ? `Found:\n${found.join('\n')}` : 'None of the CLIs was found: claude, codex, agy. Install one, then run this again.')

  if (account === null) {
    account = await begun(home)
    if (account === null) {
      const code = await terminal.line(`Connect code, from ${home.hub}: `)
      account = await pair(home, { code, version, until: terminal.broken, show: (approval) => say(`\nApproval code: ${approval}\nOn ${home.hub} press the same one. Waiting ...`) })
      say('')
    }
    if (terminal.asks() && !(await terminal.yes(`${account} on ${home.hub} can then open agents on this computer, as you. Is that right?`, false))) return null
  } else say(`Let in on ${home.hub} already, for ${account}. Enter keeps what is set.`)
  settings.account = account ?? ''

  const { clis } = clisOf(settings)
  if (terminal.asks()) {
    const may = await terminal.pick('May the hub open new agents here too, when you press for it?', ['Yes', 'No: only open again what was open here'], settings.new === 'no' ? 1 : 0)
    if (may === 1) settings.new = 'no'
    else await askFolders(terminal, settings, first ? await guessed(home, clis).catch(() => []) : settings.new === 'same-folder' ? [] : settings.folders.map((one) => one.path))
    for (const cli of clis.filter((one) => one.skipsPermissions())) {
      const is = settings.clis[cli.cli].skipped_permissions === 'allowed'
      const yes = await terminal.yes(`${CLIS[cli.cli].name} is set to run everything without asking for permission. May agents be opened like that from the hub?`, is)
      settings.clis[cli.cli].skipped_permissions = yes ? 'allowed' : undefined
    }
  }

  const was = (await service?.isThere()) ?? false
  const autostart = service !== null && (await terminal.yes('Start the launcher whenever you sign in to this computer?', first || was, terminal.usual ? first || was : was))
  if (autostart) await askLinger(terminal)
  terminal.broken.throwIfAborted()
  return { autostart, settings }
}

/** @param {import('./terminal.mjs').Terminal} terminal @param {Settings} settings @param {string[]} usual what Enter means: what is set, or a guess where nothing is yet */
async function askFolders(terminal, settings, usual) {
  say(`Which folders hold your projects? A new agent may then be opened in each of them and in every folder right inside. The hub is told the names of all these folders, for you to choose from. Beside an agent of yours that is open here, or was when the computer went off, it may be opened in any case.${usual.length ? `\n${usual.map((one) => `  ${one}`).join('\n')}` : ''}`)
  const first = usual.length ? 'Enter: these. Or others in their place, or - for none: ' : 'Folder (Enter: none, only beside an agent of mine): '
  const before = settings.folders
  settings.folders = []
  const add = (/** @type {string} */ one) => {
    if (typed(one) === real(homedir())) say('  That is your whole home folder: each folder in it.')
    try {
      say(`  ${addFolder(settings, one)}`)
    } catch (error) {
      say(`  ${/** @type {Error} */ (error).message}`)
    }
  }
  for (;;) {
    const path = await terminal.line(settings.folders.length ? 'One more (Enter: no more): ' : first)
    if (path && path !== '-') {
      add(path)
      continue
    }
    if (!path && !settings.folders.length) {
      // As it is set, also a folder that is not there at the moment, or one that is allowed without being used now.
      if (before.length) settings.folders = before
      else usual.forEach(add)
      return void (settings.new = usual.length && settings.folders.length ? 'folders' : 'same-folder')
    }
    return void (settings.new = settings.folders.length ? 'folders' : 'same-folder')
  }
}
