#!/usr/bin/env node
/** The commands of the launcher. What it does and never does, for its users: README.md. */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, truncateSync } from 'node:fs'
import http from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { Brake } from './lib/brake.mjs'
import { CLIS, clisOf } from './lib/clis.mjs'
import { Environment, plainEnv } from './lib/environment.mjs'
import { lock, readJson, writeJson } from './lib/files.mjs'
import { real } from './lib/folders.mjs'
import { FRESH, Home, root } from './lib/home.mjs'
import { address, Hub, Refused } from './lib/hub.mjs'
import { find } from './lib/find.mjs'
import { called, command as commandFile, inPath, installed, node, place, program, putInPlace, takeAway } from './lib/install.mjs'
import { Launcher } from './lib/launcher.mjs'
import { NotLetIn } from './lib/pair.mjs'
import { ask, identify, self } from './lib/processes.mjs'
import { lingers, serviceFor, startDetached } from './lib/service.mjs'
import { nothingOpen, own, placeOf } from './lib/place.mjs'
import { addFolder, askLinger, HINT, lookAround, setup, typed } from './lib/setup.mjs'
import { fromGitHub, GITHUB, keepSource, newer, newestOf } from './lib/source.mjs'
import { BrokenOff, Terminal } from './lib/terminal.mjs'
import { Tmux } from './lib/tmux.mjs'

// A proxy that the environment names: Node.js goes by it only when it is told to, and since 24.14.
try {
  /** @type {any} */ (http).setGlobalProxyFromEnv?.()
} catch (error) {
  console.error(`The proxy in HTTPS_PROXY or HTTP_PROXY is not understood, and not used: ${/** @type {Error} */ (error).message}`)
}

/** @type {{version: string}} */
const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8'))
const say = (/** @type {string} */ text) => console.log(text)

const USE = `anser-launcher ${version}: opens your agents again after a reboot, and new ones, when you press for it on your hub.

  setup <address of the hub>     let this computer in, and say what may be done here
  status                         what it does, what it sees, what it may (--json)
  doctor                         what is missing, and the command for it
  open <agent or run>            show a session that was opened here; Ctrl-b d leaves it, and it goes on
  start | stop | restart         the launcher alone: no agent is closed
  autostart on | off             whenever you sign in to this computer
  allow <folder> | disallow <folder>    where new agents may be opened: in it, and in each folder right inside
  set resume seen | folders | no
  set new same-folder | folders | no
  set remote-control on | off    off: never, whatever is chosen on the page
  set skipped-permissions on | off [claude-code | antigravity]    may they be opened where you have set them to ask for none
  look-again                     after another CLI, tmux or Node.js was installed
  update                         to the newest version that your hubs have; --from-github: to the one on GitHub
  reset-identity                 forget which agents were seen here
  uninstall                      agents that are open stay open

More than one hub is set up here? Then add --hub <address>.`

/** @param {Home} home */
const whatOf = (home) => ({
  name: `anser-launcher-${home.name}`, command: [node(), program(), 'run', '--hub', home.hub, ...(process.platform === 'win32' ? ['--log'] : [])], log: home.path('launcher.log'),
  // A service has not what a shell exports, this folder neither.
  env: { ANSER_LAUNCHER_HOME: root(), ...home.settings().env }
})

/** @param {Home} home @returns {Promise<{pid: number, version?: string} | null>} its process, while it runs */
async function running(home) {
  const holder = readJson(home.path('running.lock'), /** @type {{pid: number, start: number | null, version?: string} | null} */ (null))
  const [state] = holder ? await identify([holder]) : ['gone']
  // Never "it does not run" where that is not known.
  if (state === 'unknown') throw new Error(`The system does not say whether the launcher runs (process ${holder?.pid}). Try again.`)
  return state === 'alive' ? holder : null
}

/** What a word of the hub means for whoever sits here. @param {string} word @param {Home} home */
const meaning = (word, home) => ({
  NO_CONNECTION: `${home.hub} cannot be reached from here.`,
  NOT_A_HUB: `What answers at ${home.hub} is no hub.`,
  NO_LAUNCHERS_HERE: 'This hub knows nothing of launchers yet: it has to be updated.',
  LAUNCHER_TOO_OLD: `A newer launcher is needed: ${called()} update`,
  LAUNCHER_UNKNOWN: `The hub does not know this computer any more. To let it in again: ${called()} setup ${home.hub}`,
  LAUNCHER_REVOKED: `Revoked on the hub. To let it in again: ${called()} setup ${home.hub}`,
  INVALID_CONNECT_CODE: 'That connect code is not valid. The page of the hub shows the one of now.',
  CONNECT_CODE_REQUIRED: 'The connect code is missing. The page of the hub shows it.',
  OWNER_INACTIVE: 'Your account on the hub sleeps until you sign in there again. This computer then goes on by itself.',
  USER_NOT_ACTIVE: 'Your account on the hub is not active. Once it is, this computer goes on by itself.',
  TOO_MANY_LAUNCHERS: 'This account has as many computers as it can have. Remove one on the page of the hub first.',
  REJECTED: 'It was refused on the page of the hub.',
  EXPIRED: 'Nobody pressed in time. Run this again.'
})[word] ?? 'It tries again by itself.'

/** Windows starts it with nothing to write to, and would keep a file that its shell writes to from everybody else. @param {string} file */
function sayTo(file) {
  const write = (/** @type {string} */ line) => {
    try {
      appendFileSync(file, `${line}\n`)
    } catch {
      // Its folder is gone.
    }
  }
  console.log = console.error = write
  process.on('uncaughtExceptionMonitor', (error) => write(String(error?.stack ?? error)))
}

/** What a service starts. @param {Home} home */
async function run(home) {
  if (values.log) sayTo(home.path('launcher.log'))
  // Said and ended in order: what starts it again after a fall would do so for good.
  if (!home.isSetUp()) return console.error(`Not set up: ${called()} setup ${home.hub}`)
  const held = await lock(home.path('running.lock'), async (holder) => (await identify([holder]))[0], /** @type {import('./lib/processes.mjs').Process & {version: string}} */ ({ ...(await self()), version }))
  if (!held) throw new Error('It runs already.')
  const log = home.path('launcher.log')
  try {
    if (statSync(log).size > 1_000_000) truncateSync(log)
  } catch {
    // None yet, or somebody else holds it: no reason not to work.
  }
  const end = new AbortController()
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, () => end.abort())
  const settings = home.settings()
  const note = (/** @type {string} */ line) => console.error(`${new Date().toISOString()} ${line}`)
  const brake = new Brake(home.path('starts.json'))
  // Before anything that can fall over.
  const goes = brake.begin(Date.now())
  const environment = new Environment({
    settings: () => home.settings(), log: note, told: (ok) => home.isSetUp() && writeJson(home.path('shell.json'), { at: Date.now(), ok })
  })
  const make = () => new Launcher({
    home,
    hub: new Hub(home.hub, home.key(), end.signal),
    ...clisOf(settings),
    place: placeOf(home),
    environment,
    version,
    log: note
  })
  try {
    if (!goes) {
      note('It has fallen over again and again, and stops trying.')
      await (async () => make().giveUp())().catch((error) => note(error.message))
      return
    }
    const launcher = make()
    const revoked = readJson(home.path('revoked.json'), /** @type {{done: boolean} | null} */ (null))
    if (revoked) {
      if (!revoked.done) await launcher.closeAll()
      return say(`Revoked on ${home.hub}. To let it in again: ${called()} setup ${home.hub}`)
    }
    // Now, and not at the first press: after a reboot its files may take their time.
    void environment.now()
    const calm = setTimeout(() => brake.release(), 15 * 60_000)
    await launcher.work(end.signal)
    clearTimeout(calm)
    brake.release()
  } finally {
    held.free()
  }
}

/** @param {Home} home */
async function start(home) {
  if (!home.isSetUp()) throw new Error(`Not set up: ${called()} setup ${home.hub}`)
  if (await running(home)) return say('It runs already.')
  new Brake(home.path('starts.json')).release()
  const what = whatOf(home)
  const service = await serviceFor(what)
  if (service && (await service.isThere())) {
    // Made by an older version, or for a Node.js that is gone.
    if (!(await service.isCurrent())) await service.install()
    await service.start()
  } else await startDetached(what)
  for (let round = 0; round < 60; round += 1) {
    if (await running(home)) return say('It runs.')
    await sleep(250)
  }
  throw new Error(`It did not start. What it said: ${what.log}`)
}

/** @param {Home} home */
async function stop(home) {
  // So that what ends from here on is not taken for the computer's going down. If it does not run, what has ended did so before.
  if ((await running(home)) && home.isSetUp()) writeJson(home.path('stopped.json'), { at: Date.now() })
  const service = await serviceFor(whatOf(home))
  if (await service?.isThere()) await service?.stop()
  const holder = await running(home)
  if (holder) process.kill(holder.pid, 'SIGTERM')
  for (let round = 0; round < 80 && (await running(home)); round += 1) await sleep(250)
  if (await running(home)) throw new Error('It does not end.')
}

/** @param {Home} home */
async function facts(home) {
  const settings = home.settings()
  const service = await serviceFor(whatOf(home))
  const seen = readJson(home.path('seen.json'), /** @type {Record<string, import('./lib/judge.mjs').Known>} */ ({}))
  const place = placeOf(home)
  const terminals = await place.list().catch(() => [])
  const holder = await running(home)
  return {
    version, hub: home.hub, account: settings.account ?? null, set_up: home.isSetUp(), revoked: existsSync(home.path('revoked.json')),
    running: holder?.pid ?? null, runs_version: holder?.version ?? null, autostart: (await service?.isThere()) ?? false, service_current: (await service?.isCurrent()) ?? true,
    ends_at_sign_out: (await lingers()) === false, shell_told: readJson(home.path('shell.json'), { ok: true }).ok, terminals: place.isThere() ? await place.version() : null,
    last_look: readJson(home.path('last.json'), { at: null }).at,
    trouble: readJson(home.path('trouble.json'), { word: null }).word, tmux: settings.tmux ?? null, clis: settings.clis,
    resume: settings.resume, new: settings.new, remote_control: settings.remote_control, folders: settings.folders,
    agents: Object.entries(seen).map(([agent_id, { state, since, cwd }]) => ({ agent_id, state, since: new Date(since).toISOString(), folder: cwd })),
    opened_here: terminals.filter(({ run }) => run).map(({ name, run }) => ({ name, run }))
  }
}

const SILENT_SHELL = 'Your login shell did not tell what it exports: an agent opened now lacks it. Does one of its files wait for something, or start another program?'

/** @param {Home} home */
async function status(home) {
  const now = await facts(home)
  if (values.json) return say(JSON.stringify(now, null, 1))
  const allowed = Object.keys(now.clis).filter((cli) => now.clis[cli].skipped_permissions === 'allowed').map((cli) => CLIS[cli]?.name ?? cli)
  say(`${now.account ?? 'Nobody'} on ${now.hub} can open agents on this computer.
${now.revoked ? 'Revoked on the hub' : now.running ? 'Runs' : 'Does not run'}${now.autostart ? ', and starts when you sign in' : ', and does not start by itself'}.${now.trouble ? `\nThe hub does not take it: ${now.trouble}. ${meaning(now.trouble, home)}` : ''}${now.shell_told ? '' : `\n${SILENT_SHELL}`}
Open again: ${{ seen: 'what was seen here', folders: 'only in the folders below', no: 'nothing' }[now.resume]}. New ones: ${{ 'same-folder': 'beside an agent of yours that is open, or was when the computer went off', folders: 'in the folders below, and beside an agent of yours that is open, or was when the computer went off', no: 'none' }[now.new]}.${now.remote_control ? '' : ' Never with Remote Control.'}${allowed.length ? ` Also where ${allowed.join(' and ')} asks for no permission.` : ''}
${now.folders.map(({ path }) => `  ${path}\n`).join('')}${now.agents.length ? 'Agents seen here:' : 'No agent was seen here yet.'}`)
  for (const { agent_id, state, folder } of now.agents) say(`  ${agent_id.padEnd(14)} ${state.padEnd(8)} ${folder}${now.opened_here.some(({ name }) => name === agent_id) ? `   ${called()} open ${agent_id}` : ''}`)
}

/** @param {Home} home */
async function doctor(home) {
  const now = await facts(home)
  /** @type {[boolean, string, string][]} */
  const checks = [
    [now.set_up && !now.revoked, `let in on ${home.hub}`, `${called()} setup ${home.hub}`],
    [now.running !== null, 'runs', `${called()} start`],
    [now.autostart, 'starts when you sign in', `${called()} autostart on`],
    [now.shell_told, 'your login shell tells what it exports', SILENT_SHELL],
    ...Object.entries(now.clis).map(([cli, { program }]) => /** @type {[boolean, string, string]} */ ([existsSync(program), `${cli}: ${program}`, `${called()} look-again`]))
  ]
  const { version: which = 'missing', old = false } = now.terminals ?? {}
  if (own) checks.push([now.terminals !== null, 'terminals of its own', HINT])
  else checks.push([now.terminals !== null && !old, `tmux ${which}`, old ? 'tmux 3.0 or newer is needed.' : `${HINT}; then: ${called()} look-again`])
  if (now.runs_version !== null && now.runs_version !== version) checks.push([false, `${version} is installed, and ${now.runs_version} still runs`, `${called()} restart`])
  if (now.autostart && !now.service_current) checks.push([false, 'what starts it is of an older version, or names a Node.js that is gone', `${called()} ${now.running === null ? 'start' : 'restart'}`])
  if (!Object.keys(now.clis).some((cli) => CLIS[cli]?.Cli)) checks.push([false, 'Claude Code or Antigravity', `Install one; then: ${called()} look-again`])
  if (now.set_up) {
    const word = await new Hub(home.hub, home.key()).pairing().then(({ status }) => status, (error) => (error instanceof Refused ? error.word : 'FAILED'))
    checks.push([word === 'active', `the hub answers: ${word}`, meaning(word.toUpperCase(), home)])
    // What answers here may not answer the launcher: it has another environment.
    if (now.running !== null) checks.push([!now.trouble, `the launcher reaches the hub${now.trouble ? `: ${now.trouble}` : ''}`, meaning(now.trouble ?? '', home)])
  }
  for (const [good, what, fix] of checks) say(`${good ? 'ok     ' : 'MISSING'} ${what}${good ? '' : `\n          ${fix}`}`)
  if (now.autostart && now.ends_at_sign_out) say('note    agents opened from the hub end when you sign out\n          Not with: loginctl enable-linger')
  if (checks.some(([good]) => !good)) process.exitCode = 1
}

/** @param {Home} home @param {string} id an agent's, or that of a run whose agent has not joined yet */
async function open(home, id) {
  const place = placeOf(home)
  const terminals = (await place.list()).filter((each) => each.run)
  // The newest first: the older one of the same name holds another conversation by now.
  const one = terminals.find((each) => each.run === id) ?? terminals.findLast((each) => each.name === id || each.name.startsWith(`${id}-`))
  if (!one) throw new Error(`${id}: not open in a terminal of the launcher`)
  process.exitCode = await place.show(one.name)
}

/** One word of a command, as its user types it. @param {string} one */
const forWords = (one) => (/^[\w./:@+\\-]+$/.test(one) ? one : process.platform === 'win32' ? `"${one}"` : `'${one.replace(/'/g, `'\\''`)}'`)

/** @param {Home} home @param {boolean} on @param {Terminal} terminal */
async function autostart(home, on, terminal) {
  const service = await serviceFor(whatOf(home))
  if (!service) throw new Error(`Nothing is known here that could start it. Have this run when your computer starts: ${whatOf(home).command.map(forWords).join(' ')}`)
  if (on) await askLinger(terminal)
  const was = await running(home)
  await stop(home)
  if (on) await service.install()
  else await service.remove()
  if (on || was) await start(home)
}

/** @param {Home} home @returns {Promise<string | null>} the account that it is let in for, null when it is not */
async function letInFor(home) {
  if (!home.isSetUp() || existsSync(home.path('revoked.json'))) return null
  try {
    const { status: word, account } = await new Hub(home.hub, home.key()).pairing()
    return word === 'active' ? (account ?? home.settings().account ?? '') : null
  } catch (error) {
    if (!(error instanceof Refused)) throw error
    // Its key is dead only then. Anything else may pass, and a new one would help nobody.
    if (['LAUNCHER_UNKNOWN', 'LAUNCHER_REVOKED'].includes(error.word)) return null
    throw new NotLetIn(error.word)
  }
}

/** The hub forgets this key. @param {Home} home @param {string} [name] */
async function leave(home, name) {
  if (!existsSync(home.path(name ?? 'key'))) return
  await new Hub(home.hub, home.key(name)).leave().catch((error) => {
    if (!['LAUNCHER_REVOKED', 'LAUNCHER_UNKNOWN'].includes(error.word)) say(`${home.hub} could not be told (${error.word}): remove this computer there.`)
  })
}

/** All that belongs to this hub, but for agents that are open. @param {Home} home */
async function takeBack(home) {
  await stop(home)
  await (await serviceFor(whatOf(home)))?.remove()
  for (const name of [undefined, FRESH]) await leave(home, name)
  home.remove()
}

/** @param {Home} home @param {Terminal} terminal */
async function letIn(home, terminal) {
  const service = await serviceFor(whatOf(home))
  const before = home.isSetUp()
  const account = await letInFor(home)
  if (account !== null) {
    // Left by one that was broken off while the old key was not taken: now it is, and nobody may have let the other one in.
    await leave(home, FRESH)
    rmSync(home.path(FRESH), { force: true })
  }
  let answers = null
  try {
    answers = await setup(home, terminal, { version, service, account })
  } catch (error) {
    if (!(error instanceof BrokenOff) && !terminal.broken.aborted) throw error
    say('')
    process.exitCode = 130
  }
  if (!answers) {
    await leave(home, FRESH)
    rmSync(home.path(FRESH), { force: true })
    if (before) return say('Nothing was changed.')
    home.remove()
    return say(`This computer is not let in, and nothing starts here. The program stays; to remove it too: ${called()} uninstall`)
  }
  terminal.close()
  await stop(home)
  // Revoked, and not all of what had to be closed was: done now, for nobody knows of it afterwards.
  if (readJson(home.path('revoked.json'), { done: true }).done === false) await ask(node(), [program(), 'run', '--hub', home.hub], { timeout: 60_000 })
  home.keep(answers.settings)
  home.takeKey()
  const [looked, now] = [() => readJson(home.path('last.json'), /** @type {{at: number | null, mark?: string}} */ ({ at: null })), home.path('shell.json')]
  const { at: last } = looked()
  rmSync(now, { force: true })
  // Its settings are others now, and so is what it is started with.
  const fresh = await serviceFor(whatOf(home))
  if (answers.autostart) await fresh?.install()
  else if (await fresh?.isThere()) await fresh?.remove()
  await start(home)
  // Until it has looked with the hub's list in hand, and its user's shell has answered.
  for (let round = 0; round < 140 && !(looked().at !== last && looked().mark && existsSync(now)); round += 1) await sleep(250)
  say('')
  await status(home)
  say('\nDone. You can close this terminal.')
}

/** @param {Home} home @param {string[]} words */
function change(home, [what, to, which]) {
  const settings = home.settings()
  /** @type {Record<string, Record<string, () => void>>} */
  const known = {
    resume: Object.fromEntries(/** @type {const} */ (['seen', 'folders', 'no']).map((one) => [one, () => void (settings.resume = one)])),
    new: Object.fromEntries(/** @type {const} */ (['same-folder', 'folders', 'no']).map((one) => [one, () => void (settings.new = one)])),
    'remote-control': { on: () => void (settings.remote_control = true), off: () => void (settings.remote_control = false) },
    'skipped-permissions': Object.fromEntries(['on', 'off'].map((one) => [one, () => {
      const here = Object.keys(settings.clis).filter((cli) => CLIS[cli]?.Cli && (which === undefined || cli === which))
      if (!here.length) throw new Error(`${CLIS[which ?? '']?.name ?? 'Claude Code or Antigravity'} is not here. Install it; then: ${called()} look-again`)
      for (const cli of here) settings.clis[cli].skipped_permissions = one === 'on' ? 'allowed' : undefined
      say(`${here.map((cli) => CLIS[cli].name).join(', ')}: ${one}`)
    }]))
  }
  const act = Object.hasOwn(known, what ?? '') && Object.hasOwn(known[what], to ?? '') ? known[what][to] : null
  if (!act) return wrong()
  act()
  home.keep(settings)
}

/** What runs here as another version than this one is started anew: no agent is closed by that. */
async function renew() {
  for (const home of Home.all()) {
    const holder = await running(home)
    if (!holder || holder.version === version) continue
    const { code, err } = await ask(node(), [join(place(), 'anser-launcher.mjs'), 'restart', '--hub', home.hub], { timeout: 120_000 })
    if (code !== 0) throw new Error(`${version} is installed, but the launcher for ${home.hub} was not started anew: ${err.trim()}\n${called()} restart --hub ${home.hub}`)
  }
}

/** @param {Terminal} terminal */
async function update(terminal) {
  const { hub } = values
  const github = Boolean(values['from-github']) || (!hub && fromGitHub())
  // Only from those that its user has let in.
  const hubs = Home.all().map((home) => home.hub)
  const sites = github ? [GITHUB] : hub ? hubs.filter((one) => one === address(hub)) : hubs
  if (!sites.length) throw new Error(`Not set up: ${called()} setup ${hub ?? '<address of the hub>'}`)
  const { newest, troubles, done } = await newestOf(sites)
  try {
    if (!newest) throw new Error(`${troubles.join('\n')}\nNothing was changed.`)
    for (const trouble of troubles) say(trouble)
    const { site, version: fresh, folder } = newest
    const from = site === GITHUB ? 'GitHub' : site
    if (!newer(fresh, version)) {
      await renew()
      return say(fresh === version ? `${version} is the newest.` : `${version} is newer than ${fresh}, the newest from ${from}. Nothing was changed.`)
    }
    if (!(await terminal.yes(`Update ${version} to ${fresh}, from ${from}? Agents that are open stay open.`, true))) return say(`There is ${fresh}. To update: ${called()} update --yes`)
    // The new one puts itself into its place, and starts anew what runs.
    const { code, out, err } = await ask(node(), [join(folder, 'anser-launcher.mjs'), 'install', ...(github ? ['--from-github'] : [])], { timeout: 300_000 })
    if (out.trim()) say(out.trim())
    if (code !== 0) throw new Error(err.trim() || 'It could not be put into its place.')
    say(`Updated to ${fresh}.`)
  } finally {
    done()
  }
}

/** @param {Home} home @param {Terminal} terminal */
async function uninstall(home, terminal) {
  if (!values.yes && !(await terminal.yes(`Remove the launcher for ${home.hub} from this computer?`, false))) return say(`Nothing was removed. Without a question: ${called()} uninstall --yes`)
  const { tmux } = home.settings()
  const place = placeOf(home)
  await takeBack(home)
  const open = (await place.list().catch(() => [])).filter(({ run }) => run)
  if (!Home.all().length) await removeProgram(tmux)
  if (open.length) say(`Still open: ${open.map(({ name }) => name).join(', ')}.${place instanceof Tmux ? ` To see one: ${place.program} -S '${home.socket}' attach -t ${open[0].name}` : ' They end when you sign out.'}`)
  say('Removed.')
}

/** And its folder, unless agents are still open: what reaches them lies there, also of a hub that was removed before. @param {string} [tmux] */
async function removeProgram(tmux) {
  await inPath(false)
  takeAway()
  keepSource(false)
  if (!(await nothingOpen(tmux))) return
  try {
    rmSync(root(), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (error) {
    say(`${root()} could not be taken away whole (${/** @type {NodeJS.ErrnoException} */ (error).code}): delete it after the next sign-in.`)
  }
}

/** The hub that is meant: the one that is named, else the only one. @returns {Home} */
function only() {
  if (values.hub) return new Home(values.hub)
  const [home, more] = Home.all()
  if (!home) throw new Error(`Not set up: ${called()} setup <address of the hub>`)
  if (more) throw new Error(`More than one hub is set up here. Add one of these:\n${Home.all().map((one) => `  --hub ${one.hub}`).join('\n')}`)
  return home
}

function wrong() {
  console.error(USE)
  process.exitCode = 2
}

/** @param {(terminal: Terminal) => Promise<void>} work */
async function asking(work) {
  const terminal = new Terminal(values.yes)
  try {
    await work(terminal)
  } finally {
    terminal.close()
  }
}

/** Each with the number of words that it needs. @type {Record<string, [number, (words: string[]) => unknown]>} */
const COMMANDS = {
  setup: [1, ([hub]) => asking((terminal) => letIn(new Home(hub), terminal))],
  run: [0, () => run(only())],
  status: [0, () => status(only())],
  doctor: [0, () => doctor(only())],
  open: [1, ([id]) => open(only(), id)],
  start: [0, () => start(only())],
  stop: [0, async () => {
    await stop(only())
    say('Stopped. Agents that are open stay open.')
  }],
  restart: [0, async () => {
    await stop(only())
    await start(only())
  }],
  autostart: [1, ([word]) => (word === 'on' || word === 'off' ? asking((terminal) => autostart(only(), word === 'on', terminal)) : wrong())],
  allow: [1, ([path]) => {
    const home = only()
    const settings = home.settings()
    say(addFolder(settings, path))
    if (settings.new === 'same-folder') {
      settings.new = 'folders'
      say('New agents may now be opened in the folders that you have allowed, and the hub is told the names of these and of those right inside.')
    } else if (settings.new === 'no') say(`But this computer allows no new agents. To change that: ${called()} set new folders`)
    home.keep(settings)
  }],
  disallow: [1, ([path]) => {
    const home = only()
    const settings = home.settings()
    const [named, folder] = [resolve(path), typed(path)]
    // It may be a link by now, or have been one when it was allowed.
    const folders = settings.folders.filter((one) => ![named, folder].includes(one.path) && real(one.path) !== folder)
    const above = folders.find((one) => [folder, dirname(folder)].includes(real(one.path)))
    if (folders.length < settings.folders.length) home.keep({ ...settings, folders })
    else process.exitCode = 1
    if (above) say(`${folder} stays allowed, for it lies in ${above.path}. To take that away: ${called()} disallow ${forWords(above.path)}`)
    else if (process.exitCode) say(`${folder} was not allowed. Nothing was changed.`)
    say(folders.length ? `Allowed:\n${folders.map((one) => `  ${one.path}`).join('\n')}` : 'No folder is allowed now.')
  }],
  set: [2, (words) => change(only(), words)],
  'look-again': [0, async () => {
    const home = only()
    const settings = home.settings()
    lookAround(settings)
    home.keep(settings)
    say(`tmux: ${settings.tmux ?? 'missing'}\n${Object.keys(CLIS).map((cli) => `${cli}: ${settings.clis[cli]?.program ?? 'missing'}`).join('\n')}`)
    // Also where it does not run because the Node.js that it was started with is gone.
    if ((await running(home)) || (!existsSync(home.path('revoked.json')) && (await (await serviceFor(whatOf(home)))?.isThere()))) {
      await stop(home)
      await start(home)
    }
  }],
  update: [0, () => asking(update)],
  'reset-identity': [0, async () => {
    const home = only()
    const was = await running(home)
    await stop(home)
    for (const name of ['seen.json', 'chosen.json']) rmSync(home.path(name), { force: true })
    if (was) await start(home)
  }],
  uninstall: [0, () => asking(async (terminal) => {
    if (values.hub || Home.all().length || !existsSync(commandFile())) return uninstall(only(), terminal)
    // Installed, and never set up.
    if (!values.yes && !(await terminal.yes('Remove the launcher from this computer?', false))) return say(`Nothing was removed. Without a question: ${called()} uninstall --yes`)
    await removeProgram()
    say('Removed.')
  })],
  // The two below are the installer's.
  install: [0, async () => {
    const there = installed()
    // Another hub may have an older one, and this one serves all of them.
    if (there && newer(there, version)) return say(`${there} is here already, and newer than this ${version}: it stays.`)
    putInPlace()
    keepSource(Boolean(values['from-github']))
    await inPath(true)
    await renew()
  }],
  next: [0, ([hub]) => say(`Installed: ${commandFile()}\nYour user runs this in a terminal of theirs:\n${called()} setup ${hub ?? '<address of the hub>'}`)]
}

const { positionals, values } = (() => {
  try {
    return parseArgs({ allowPositionals: true, options: { json: { type: 'boolean' }, yes: { type: 'boolean' }, hub: { type: 'string' }, version: { type: 'boolean' }, 'from-github': { type: 'boolean' }, log: { type: 'boolean' } } })
  } catch {
    return { positionals: [], values: /** @type {{json?: boolean, yes?: boolean, hub?: string, version?: boolean, 'from-github'?: boolean, log?: boolean}} */ ({}) }
  }
})()
const [name = '', ...words] = positionals
if (values.version) say(version)
else if (!Object.hasOwn(COMMANDS, name) || words.length < COMMANDS[name][0]) wrong()
else {
  try {
    mkdirSync(root(), { recursive: true, mode: 0o700 })
    await COMMANDS[name][1](words)
  } catch (error) {
    if (error instanceof BrokenOff) process.exitCode = 130
    else {
      console.error(error instanceof NotLetIn ? `Not let in: ${error.word}. ${meaning(error.word, new Home(words[0]))}` : /** @type {Error} */ (error).message)
      process.exitCode = 1
    }
  }
}
