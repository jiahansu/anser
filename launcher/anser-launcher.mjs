#!/usr/bin/env node
/** The commands of the launcher. What it does and never does, for its users: README.md. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, truncateSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { Brake } from './lib/brake.mjs'
import { CLIS, clisOf } from './lib/clis.mjs'
import { Environment, plainEnv } from './lib/environment.mjs'
import { lock, readJson, writeJson } from './lib/files.mjs'
import { Home, root } from './lib/home.mjs'
import { Hub, Refused } from './lib/hub.mjs'
import { called, command as commandFile, newest, node, place, program, putInPlace, takeAway } from './lib/install.mjs'
import { Launcher } from './lib/launcher.mjs'
import { NotLetIn } from './lib/pair.mjs'
import { ask, identify, self } from './lib/processes.mjs'
import { serviceFor, startDetached } from './lib/service.mjs'
import { addFolder, lookAround, setup, TMUX_HINT, typed } from './lib/setup.mjs'
import { Terminal } from './lib/terminal.mjs'
import { Tmux } from './lib/tmux.mjs'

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
  set remote-control on | off
  set skipped-permissions on | off [claude-code | antigravity]    may they be opened where you have set them to ask for none
  look-again                     after another CLI, tmux or Node.js was installed
  update                         to the newest release
  reset-identity                 forget which agents were seen here
  uninstall                      agents that are open stay open

More than one hub is set up here? Then add --hub <address>.`

/** @param {Home} home */
function placeOf(home) {
  const settings = home.settings()
  return new Tmux({ program: settings.tmux ?? '', socket: home.socket, settings: home.path('tmux.conf'), env: plainEnv(settings) })
}

/** @param {Home} home */
const whatOf = (home) => ({
  name: `anser-launcher-${home.name}`, command: [node(), program(), 'run', '--hub', home.hub], log: home.path('launcher.log'),
  env: /** @type {Record<string, string>} */ (process.env.ANSER_LAUNCHER_HOME ? { ANSER_LAUNCHER_HOME: process.env.ANSER_LAUNCHER_HOME } : {})
})

/** @param {Home} home @returns {Promise<number | null>} its process, while it runs */
async function running(home) {
  const holder = readJson(home.path('running.lock'), /** @type {{pid: number, start: number | null} | null} */ (null))
  return holder && (await identify([holder]))[0] === 'alive' ? holder.pid : null
}

/** What a service starts. @param {Home} home */
async function run(home) {
  if (!home.isSetUp()) throw new Error(`Not set up: ${called()} setup ${home.hub}`)
  const held = await lock(home.path('running.lock'), async (holder) => (await identify([holder]))[0], await self())
  if (!held) throw new Error('It runs already.')
  const log = home.path('launcher.log')
  if (existsSync(log) && statSync(log).size > 1_000_000) truncateSync(log)
  const end = new AbortController()
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, () => end.abort())
  const settings = home.settings()
  // Windows starts it without anything to write to.
  const write = process.platform === 'win32' ? (/** @type {string} */ line) => appendFileSync(log, `${line}\n`) : console.error
  const note = (/** @type {string} */ line) => write(`${new Date().toISOString()} ${line}`)
  const launcher = new Launcher({
    home,
    hub: new Hub(home.hub, home.key(), end.signal),
    ...clisOf(settings),
    place: placeOf(home),
    environment: new Environment({ settings: () => home.settings(), log: note }),
    version,
    log: note
  })
  const brake = new Brake(home.path('starts.json'))
  try {
    const revoked = readJson(home.path('revoked.json'), /** @type {{done: boolean} | null} */ (null))
    if (revoked) {
      if (!revoked.done) await launcher.closeAll()
      return say(`Revoked on ${home.hub}. To let it in again: ${called()} setup ${home.hub}`)
    }
    if (!brake.begin(Date.now())) {
      note('It has fallen over again and again, and stops trying.')
      await launcher.giveUp()
      return
    }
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
  if (await service?.isThere()) await service?.start()
  else await startDetached(what)
  for (let round = 0; round < 60; round += 1) {
    if (await running(home)) return say('It runs.')
    await sleep(250)
  }
  throw new Error(`It did not start. What it said: ${what.log}`)
}

/** @param {Home} home */
async function stop(home) {
  // So that what ends from here on is not taken for the computer's going down.
  if (home.isSetUp()) writeJson(home.path('stopped.json'), { at: Date.now() })
  const service = await serviceFor(whatOf(home))
  if (await service?.isThere()) await service?.stop()
  const pid = await running(home)
  if (pid) process.kill(pid, 'SIGTERM')
  for (let round = 0; round < 80 && (await running(home)); round += 1) await sleep(250)
  if (await running(home)) throw new Error('It does not end.')
}

/** @param {Home} home */
async function facts(home) {
  const settings = home.settings()
  const service = await serviceFor(whatOf(home))
  const seen = readJson(home.path('seen.json'), /** @type {Record<string, import('./lib/judge.mjs').Known>} */ ({}))
  const terminals = placeOf(home).isThere() ? await placeOf(home).list().catch(() => []) : []
  return {
    version, hub: home.hub, account: settings.account ?? null, set_up: home.isSetUp(), revoked: existsSync(home.path('revoked.json')),
    running: await running(home), autostart: (await service?.isThere()) ?? false, last_look: readJson(home.path('last.json'), { at: null }).at,
    trouble: readJson(home.path('trouble.json'), { word: null }).word, tmux: settings.tmux ?? null, clis: settings.clis,
    resume: settings.resume, new: settings.new, remote_control: settings.remote_control, folders: settings.folders,
    agents: Object.entries(seen).map(([agent_id, { state, since, cwd }]) => ({ agent_id, state, since: new Date(since).toISOString(), folder: cwd })),
    opened_here: terminals.filter(({ run }) => run).map(({ name, run }) => ({ name, run }))
  }
}

/** @param {Home} home */
async function status(home) {
  const now = await facts(home)
  if (values.json) return say(JSON.stringify(now, null, 1))
  const allowed = Object.keys(now.clis).filter((cli) => now.clis[cli].skipped_permissions === 'allowed').map((cli) => CLIS[cli]?.name ?? cli)
  say(`${now.account ?? 'Nobody'} on ${now.hub} can open agents on this computer.
${now.revoked ? 'Revoked on the hub' : now.running ? 'Runs' : 'Does not run'}${now.autostart ? ', and starts when you sign in' : ', and does not start by itself'}.${now.trouble ? ` The hub does not take it: ${now.trouble}.` : ''}
Open again: ${{ seen: 'what was seen here', folders: 'only in the folders below', no: 'nothing' }[now.resume]}. New ones: ${{ 'same-folder': 'where an agent of yours runs', folders: 'in the folders below', no: 'none' }[now.new]}.${allowed.length ? ` Also where ${allowed.join(' and ')} asks for no permission.` : ''}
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
    [process.platform === 'win32' || (now.tmux !== null && existsSync(now.tmux)), 'tmux', `${TMUX_HINT}; then: ${called()} look-again`],
    ...Object.entries(now.clis).map(([cli, { program }]) => /** @type {[boolean, string, string]} */ ([existsSync(program), `${cli}: ${program}`, `${called()} look-again`]))
  ]
  if (!Object.keys(now.clis).some((cli) => CLIS[cli]?.Cli)) checks.push([false, 'Claude Code or Antigravity', `Install one; then: ${called()} look-again`])
  if (now.set_up) {
    const word = await new Hub(home.hub, home.key()).pairing().then(({ status }) => status, (error) => (error instanceof Refused ? error.word : 'FAILED'))
    checks.push([word === 'active', `the hub answers: ${word}`, `Look at ${home.hub}`])
  }
  for (const [good, what, fix] of checks) say(`${good ? 'ok     ' : 'MISSING'} ${what}${good ? '' : `\n          ${fix}`}`)
  if (checks.some(([good]) => !good)) process.exitCode = 1
}

/** @param {Home} home @param {string} id an agent's, or that of a run whose agent has not joined yet */
async function open(home, id) {
  const place = placeOf(home)
  const terminals = (place.isThere() ? await place.list() : []).filter((each) => each.run)
  // The newest first: the older one of the same name holds another conversation by now.
  const one = terminals.find((each) => each.run === id) ?? terminals.findLast((each) => each.name === id || each.name.startsWith(`${id}-`))
  if (!one) throw new Error(`${id}: not open in a terminal of the launcher`)
  process.exitCode = await place.show(one.name)
}

/** @param {Home} home @param {boolean} on */
async function autostart(home, on) {
  const service = await serviceFor(whatOf(home))
  if (!service) throw new Error(`Nothing is known here that could start it. Have this run when your computer starts: ${whatOf(home).command.join(' ')}`)
  const was = await running(home)
  await stop(home)
  if (on) await service.install()
  else await service.remove()
  if (on || was) await start(home)
}

/** @param {Home} home @param {Terminal} terminal */
async function letIn(home, terminal) {
  const service = await serviceFor(whatOf(home))
  const answers = await setup(home, terminal, { version, service })
  if (!answers) return say('Nothing was left here.')
  await stop(home)
  if (answers.autostart) await service?.install()
  await start(home)
  // Until it has looked with the hub's list in hand.
  for (let round = 0; round < 120 && !readJson(home.path('last.json'), { mark: null }).mark; round += 1) await sleep(250)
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

/** @param {Terminal} terminal */
async function update(terminal) {
  const fresh = await newest()
  try {
    if (fresh.version === version) return say(`${version} is the newest.`)
    if (!(await terminal.yes(`Update ${version} to ${fresh.version}? Agents that are open stay open.`, true))) return say(`There is ${fresh.version}. To update: ${called()} update --yes`)
    const { code, err } = await ask(process.execPath, [join(fresh.folder, 'anser-launcher.mjs'), 'install'], { timeout: 60_000 })
    if (code !== 0) throw new Error(err.trim())
    for (const home of Home.all()) if (await running(home)) await ask(process.execPath, [join(place(), 'anser-launcher.mjs'), 'restart', '--hub', home.hub], { timeout: 120_000 })
    say(`Updated to ${fresh.version}.`)
  } finally {
    fresh.done()
  }
}

/** @param {Home} home @param {Terminal} terminal */
async function uninstall(home, terminal) {
  if (!values.yes && !(await terminal.yes(`Remove the launcher for ${home.hub} from this computer?`, false))) return say(`Nothing was removed. Without a question: ${called()} uninstall --yes`)
  await stop(home)
  await (await serviceFor(whatOf(home)))?.remove()
  if (home.isSetUp()) await new Hub(home.hub, home.key()).leave().catch((error) => {
    if (error.kind !== 'revoked') say(`${home.hub} could not be told (${error.word}): remove this computer there.`)
  })
  const open = (placeOf(home).isThere() ? await placeOf(home).list().catch(() => []) : []).filter(({ run }) => run)
  const tmux = home.settings().tmux
  home.remove()
  if (!Home.all().length) {
    takeAway()
    if (!open.length) rmSync(root(), { recursive: true, force: true })
  }
  if (open.length) say(`Still open: ${open.map(({ name }) => name).join(', ')}. To see one: ${tmux} -S '${home.socket}' attach -t ${open[0].name}`)
  say('Removed.')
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
  autostart: [1, ([word]) => (word === 'on' || word === 'off' ? autostart(only(), word === 'on') : wrong())],
  allow: [1, ([path]) => {
    const home = only()
    const settings = home.settings()
    say(addFolder(settings, path))
    home.keep(settings)
  }],
  disallow: [1, ([path]) => {
    const home = only()
    const settings = home.settings()
    home.keep({ ...settings, folders: settings.folders.filter((one) => one.path !== typed(path)) })
  }],
  set: [2, (words) => change(only(), words)],
  'look-again': [0, async () => {
    const home = only()
    const settings = home.settings()
    lookAround(settings)
    home.keep(settings)
    say(`tmux: ${settings.tmux ?? 'missing'}\n${Object.keys(CLIS).map((cli) => `${cli}: ${settings.clis[cli]?.program ?? 'missing'}`).join('\n')}`)
    if (await running(home)) {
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
  uninstall: [0, () => asking((terminal) => uninstall(only(), terminal))],
  // The two below are the installer's.
  install: [0, () => putInPlace()],
  next: [0, ([hub]) => say(`Installed: ${commandFile()}\nYour user runs this in a terminal of theirs:\n${called()} setup ${hub ?? '<address of the hub>'}`)]
}

const { positionals, values } = (() => {
  try {
    return parseArgs({ allowPositionals: true, options: { json: { type: 'boolean' }, yes: { type: 'boolean' }, hub: { type: 'string' }, version: { type: 'boolean' } } })
  } catch {
    return { positionals: [], values: /** @type {{json?: boolean, yes?: boolean, hub?: string, version?: boolean}} */ ({}) }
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
    console.error(error instanceof NotLetIn ? `Not let in: ${error.word}` : /** @type {Error} */ (error).message)
    process.exitCode = 1
  }
}
