/** `setup`: lets this computer in on a hub, and asks what may be done here. Once more: what was answered before stays, but for what is asked. */
import { existsSync, readdirSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, resolve } from 'node:path'
import { CLIS, clisOf } from './clis.mjs'
import { find, lastingPath } from './find.mjs'
import { real } from './folders.mjs'
import { FRESH } from './home.mjs'
import { Hub } from './hub.mjs'
import { tagOf } from './key.mjs'
import { t } from './language.mjs'
import { begun, pair } from './pair.mjs'
import { own, placeOf } from './place.mjs'
import { lingers, linger } from './service.mjs'
import { NO, YES } from './terminal.mjs'

/** @typedef {import('./home.mjs').Settings} Settings */

const say = (/** @type {string} */ text) => console.log(text)
const windows = process.platform === 'win32'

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

/** What agents lack to have a terminal. */
export const hint = () => (windows ? t('hint.windows') : process.platform === 'darwin' ? 'brew install tmux' : t('hint.linux'))

/** What a path looks like. */
export const example = windows ? 'C:\\works' : '~/works'

/** As its user typed it. @param {string} path */
export const typed = (path) => real(resolve(path.replace(/^~(?=[/\\]|$)/, homedir())))

/** @param {Settings} settings @param {string} path */
export function addFolder(settings, path) {
  const folder = typed(path)
  try {
    // Read, not only looked at: macOS asks for such a folder now, while somebody sits here.
    readdirSync(folder)
  } catch (error) {
    const { code = '' } = /** @type {NodeJS.ErrnoException} */ (error)
    if (code === 'ENOENT') throw new Error(t('folder.missing', { folder }))
    if (code === 'ENOTDIR') throw new Error(t('folder.file', { folder }))
    if (code === 'EACCES' || code === 'EPERM') throw new Error(t('folder.refused', { folder }))
    throw error
  }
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
    (await cli.sessions().catch(() => [])).flatMap((one) => (one.process === 'alive' && one.cwd !== null && tags.has(tagOf(hub.key, cli.cli, one.id)) ? dirname(real(one.cwd)) : []))))
  return [...new Set(above.flat())].filter((one) => one !== real(homedir()) && one !== dirname(one) && one !== dirname(real(homedir()))).sort()
}

/** Linux: what runs for this account ends with its last sign-out, the agents too, unless it was asked for otherwise.
 * @param {import('./terminal.mjs').Terminal} terminal @param {boolean} [usual] what Enter means */
export async function askLinger(terminal, usual = true) {
  if ((await lingers()) !== false) return
  if (await terminal.yes(t('setup.linger'), usual)) {
    await linger().catch((error) => say(`${error.message}\n${t('setup.linger_failed', { command: `sudo loginctl enable-linger ${userInfo().username}` })}`))
  } else say(t('setup.linger_no'))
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
  if (!place.isThere()) say(t(own ? 'setup.no_windows' : 'setup.no_tmux', { hint: hint() }))
  else if (!own && (await place.version())?.old) say(t('setup.old_tmux', { version: (await place.version())?.version }))
  if (process.env.WSL_DISTRO_NAME) say(t('setup.wsl'))
  const found = Object.entries(settings.clis).map(([cli, { program }]) => `  ${cli.padEnd(12)} ${program}${clisOf(settings).clis.some((one) => one.cli === cli && one.resumes && one.command) ? '' : `  ${t('setup.not_yet')}`}`)
  say(found.length ? `${t('setup.found')}\n${found.join('\n')}` : t('setup.no_clis'))

  if (account === null) {
    account = await begun(home)
    if (account === null) {
      const code = await terminal.line(t('setup.code', { hub: home.hub }))
      account = await pair(home, { code, version, until: terminal.broken, show: (approval) => say(`\n${t('setup.approval', { code: approval, hub: home.hub })}`) })
      say('')
    }
    if (terminal.asks() && !(await terminal.yes(t('setup.right', { account, hub: home.hub }), false))) return null
  } else say(t('setup.known', { account, hub: home.hub }))
  settings.account = account ?? ''

  const { clis } = clisOf(settings)
  if (terminal.asks()) {
    const may = await terminal.pick(t('setup.new'), [t('setup.new_yes'), t('setup.new_no')], settings.new === 'no' ? 1 : 0, [YES, NO])
    if (may === 1) settings.new = 'no'
    else await askFolders(terminal, settings, first, first ? await guessed(home, clis).catch(() => []) : settings.new === 'same-folder' ? [] : settings.folders.map((one) => one.path))
    for (const cli of clis.filter((one) => one.skipsPermissions())) {
      const is = settings.clis[cli.cli].skipped_permissions === 'allowed'
      const yes = await terminal.yes(t('setup.skipped', { cli: CLIS[cli.cli].name }), is)
      settings.clis[cli.cli].skipped_permissions = yes ? 'allowed' : undefined
    }
  }

  const was = (await service?.isThere()) ?? false
  const autostart = service !== null && (await terminal.yes(t('setup.autostart'), first || was, terminal.usual ? first || was : was))
  // It started by itself before, and was not wanted without a sign-in: that stays too.
  if (autostart) await askLinger(terminal, !was)
  terminal.broken.throwIfAborted()
  return { autostart, settings }
}

/** A folder that is dragged into a terminal comes with quotes, or with a backslash before each space. @param {string} text */
const undragged = (text) => /^(['"])(.+)\1$/.exec(text)?.[2] ?? (windows || existsSync(typed(text)) ? text : text.replace(/\\(.)/g, '$1'))

/** @param {import('./terminal.mjs').Terminal} terminal @param {Settings} settings @param {boolean} guessed by us, not set by its user
 * @param {string[]} usual what Enter means: what is set, or a guess where nothing is yet */
async function askFolders(terminal, settings, guessed, usual) {
  const before = settings.folders
  settings.folders = []
  /** @param {string} path */
  const add = (path) => {
    if (typed(path) === real(homedir())) say(`  ${t('setup.folder_home')}`)
    try {
      say(`  ${t('setup.folder_added', { folder: addFolder(settings, path) })}`)
    } catch (error) {
      say(`  ${/** @type {Error} */ (error).message}`)
    }
  }
  say(t('setup.folders'))
  let which = 1
  if (usual.length) {
    say(`${t(guessed ? 'setup.folders_guessed' : 'setup.folders_set')}\n${usual.map((one) => `  ${one}`).join('\n')}`)
    which = await terminal.pick('', [t('setup.folders_these'), t('setup.folders_others'), t('setup.folders_none')], 0, [[...YES, 'these'], ['other', 'others'], [...NO, 'none', '-']])
  }
  if (which === 0 && guessed) usual.forEach(add)
  // As it is set, also a folder that is not there at the moment.
  else if (which === 0) settings.folders = before
  else if (which === 1) {
    for (;;) {
      const path = undragged(await terminal.line(settings.folders.length ? t('setup.folder_more') : t('setup.folder', { example })))
      if (!path || path === '-') break
      // "these", "yes": no path, and whoever typed it is not helped by where it would lie.
      if (!/[\\/~]|^\.+$/.test(path) && !existsSync(path)) say(`  ${t('folder.odd', { text: path, example })}`)
      else add(path)
    }
    // Allowed, without being used now.
    if (!settings.folders.length && !usual.length && before.length) return void Object.assign(settings, { folders: before, new: 'same-folder' })
  }
  settings.new = settings.folders.length ? 'folders' : 'same-folder'
}
