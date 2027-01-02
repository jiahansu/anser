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
import { isLanguage, isSaid, keepLanguage, pad, speak, spoken, t, widthOf } from './lib/language.mjs'
import { Launcher } from './lib/launcher.mjs'
import { NotLetIn } from './lib/pair.mjs'
import { ask, identify, self } from './lib/processes.mjs'
import { lingers, serviceFor, startDetached } from './lib/service.mjs'
import { nothingOpen, own, placeOf } from './lib/place.mjs'
import { addFolder, askLinger, example, hint, lookAround, setup, typed } from './lib/setup.mjs'
import { fromGitHub, GITHUB, keepSource, newer, newestOf } from './lib/source.mjs'
import { BrokenOff, Terminal } from './lib/terminal.mjs'
import { Tmux } from './lib/tmux.mjs'

/** @type {{version: string}} */
const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8'))
const say = (/** @type {string} */ text) => console.log(text)

/** How it is called, for its user. */
function use() {
  const [hub, agent, folder] = [t('arg.hub'), t('arg.agent'), t('arg.folder')]
  /** @type {[string, string][]} */
  const all = [
    [`setup ${hub}`, t('use.setup')], ['status', t('use.status')], ['doctor', t('use.doctor')], [`open ${agent}`, t('use.open')],
    ['start | stop | restart', t('use.start')], ['autostart on | off', t('use.autostart')], [`allow ${folder} | disallow ${folder}`, t('use.allow')],
    ['set resume seen | folders | no', t('use.resume')], ['set new same-folder | folders | no', t('use.new')], ['set remote-control on | off', t('use.remote')],
    ['set skipped-permissions on | off [claude-code | antigravity]', t('use.skipped')], ['set language auto | zh-TW | zh-CN | en', t('use.language')],
    ['look-again', t('use.look_again')], ['update', t('use.update')], ['reset-identity', t('use.reset')], ['uninstall', t('use.uninstall')]
  ]
  return [t('use.head', { version }), '', ...all.map(([words, what]) => `  ${widthOf(words) > 29 ? `${words}\n${' '.repeat(33)}` : pad(words, 31)}${what}`), '', t('use.more', { address: t('arg.address') })].join('\n')
}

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
  if (state === 'unknown') throw new Error(t('runs.unknown', { pid: holder?.pid }))
  return state === 'alive' ? holder : null
}

/** What a word of the hub means for whoever sits here. @param {string} word @param {Home} home
 * @param {'word.other' | 'word.later'} [other] of any other word: does something here try again? */
function meaning(word, home, other = 'word.other') {
  const key = `word.${word}`
  return t(isSaid(key) ? key : other, { hub: home.hub, launcher: called() })
}

/** The line that lets this computer in. @param {string} hub */
const setupLine = (hub) => `${called()} setup ${hub}`

const HUB = 'https://anser.example.com'
/** Without a hub an address as an example, and it is said that it is one: a shell takes `<address>` for something else. @param {string} [hub] */
const notSetUp = (hub) => (hub ? t('not_set_up', { command: setupLine(hub) }) : t('not_set_up.where', { example: HUB, command: setupLine(HUB) }))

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
  if (!home.isSetUp()) return console.error(t('not_set_up', { command: setupLine(home.hub) }))
  const held = await lock(home.path('running.lock'), async (holder) => (await identify([holder]))[0], /** @type {import('./lib/processes.mjs').Process & {version: string}} */ ({ ...(await self()), version }))
  if (!held) throw new Error(t('runs.already'))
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
      return say(t('revoked', { hub: home.hub, command: setupLine(home.hub) }))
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
  if (!home.isSetUp()) throw new Error(t('not_set_up', { command: setupLine(home.hub) }))
  if (await running(home)) return say(t('runs.already'))
  new Brake(home.path('starts.json')).release()
  const what = whatOf(home)
  const service = await serviceFor(what)
  if (service && (await service.isThere())) {
    // Made by an older version, or for a Node.js that is gone.
    if (!(await service.isCurrent())) await service.install()
    await service.start()
  } else await startDetached(what)
  for (let round = 0; round < 60; round += 1) {
    if (await running(home)) return say(t('runs.now'))
    await sleep(250)
  }
  throw new Error(t('start.failed', { file: what.log }))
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
  if (await running(home)) throw new Error(t('stop.failed'))
}

/** @param {Home} home */
async function facts(home) {
  const settings = home.settings()
  const service = await serviceFor(whatOf(home))
  const seen = readJson(home.path('seen.json'), /** @type {Record<string, import('./lib/judge.mjs').Known>} */ ({}))
  const place = placeOf(home)
  const terminals = await place.list().catch(() => [])
  const holder = await running(home)
  const last = readJson(home.path('last.json'), /** @type {{at: number | null, heard?: true, blind?: string[], lacking?: Record<string, {cwd: string | null, since: number, why: string}>}} */ ({ at: null }))
  const { lacking = {} } = last
  const stays = await lingers()
  return {
    version, hub: home.hub, account: settings.account ?? null, set_up: home.isSetUp(), revoked: existsSync(home.path('revoked.json')),
    running: holder?.pid ?? null, runs_version: holder?.version ?? null, autostart: (await service?.isThere()) ?? false, service_current: (await service?.isCurrent()) ?? true,
    ends_at_sign_out: stays === false, lingers: stays === true, shell_told: readJson(home.path('shell.json'), { ok: true }).ok, terminals: place.isThere() ? await place.version() : null,
    last_look: last.at, hub_answered: last.heard === true, old_services: last.blind ?? [],
    trouble: readJson(home.path('trouble.json'), { word: null }).word, tmux: settings.tmux ?? null, clis: settings.clis,
    resume: settings.resume, new: settings.new, remote_control: settings.remote_control, folders: settings.folders,
    agents: [
      ...Object.entries(seen).map(([agent_id, { state, since, cwd }]) => ({ agent_id, state, since: new Date(since).toISOString(), folder: /** @type {string | null} */ (cwd), why: lacking[agent_id]?.why ?? null })),
      ...Object.entries(lacking).filter(([agent_id]) => !seen[agent_id]).map(([agent_id, { since, cwd, why }]) => ({ agent_id, state: /** @type {const} */ ('seen'), since: new Date(since).toISOString(), folder: cwd, why }))
    ],
    opened_here: terminals.filter(({ run }) => run).map(({ name, run }) => ({ name, run }))
  }
}

/** With the hub that is meant, where there are more. @param {Home} home @param {string} words */
const lineFor = (home, words) => `${called()} ${words}${Home.all().length > 1 ? ` --hub ${home.hub}` : ''}`

/** Which they are, and whether they are used. @param {Home} home @param {{new: string, folders: unknown[]}} settings */
const unused = (home, { new: may, folders }) =>
  may === 'folders' || !folders.length ? [] : [t(may === 'no' ? 'allow.unused_no' : 'allow.unused', { command: lineFor(home, 'set new folders') })]

/** Why one cannot be opened again as it is now. */
const WHY = /** @type {const} */ ({ CONVERSATION_GONE: 'why.conversation', FOLDER_GONE: 'why.folder', FOLDER_UNKNOWN: 'why.unknown', OLD_SERVICE: 'why.service', NOT_SUPPORTED: 'why.system' })

/** @param {Home} home */
const howToAllow = (home) => t('allow.how', { example, command: lineFor(home, `allow ${example}`) })

/** @param {Home} home */
async function status(home) {
  const now = await facts(home)
  if (values.json) return say(JSON.stringify(now, null, 1))
  const allowed = Object.keys(now.clis).filter((cli) => now.clis[cli].skipped_permissions === 'allowed').map((cli) => CLIS[cli]?.name ?? cli)
  const wide = Math.max(...(/** @type {const} */ (['open', 'cut', 'crashed', 'closed', 'seen'])).map((one) => widthOf(t(`state.${one}`)))) + 1
  say([
    t('status.account', { account: now.account ?? t('status.nobody'), hub: now.hub }),
    now.revoked ? t(`status.revoked.${now.autostart ? 'auto' : 'not'}`) : t(`status.${now.running ? 'runs' : 'stopped'}.${!now.autostart ? 'not' : now.lingers ? 'boot' : 'auto'}`),
    ...(now.trouble ? [t('status.trouble', { word: now.trouble, meaning: meaning(now.trouble, home) })] : []),
    ...(now.shell_told ? [] : [t('status.shell')]),
    ...(now.old_services.length ? [t('doctor.old_service'), t('doctor.old_service_ends')] : []),
    t(`status.resume.${now.resume}`),
    [t(`status.new.${now.new}`), ...(now.remote_control ? [] : [t('status.remote_off')]), ...(allowed.length ? [t('status.skipped', { clis: allowed.join(t('and')) })] : [])].join(t('between.sentences')),
    '',
    ...(now.folders.length
      ? [t('status.folders'), ...now.folders.map(({ path }) => `  ${path}`), ...unused(home, now)]
      : [t('status.no_folders'), howToAllow(home)]),
    '',
    t(now.agents.length ? 'status.agents' : 'status.no_agents'),
    ...now.agents.map(({ agent_id, state, folder, why }) => `  ${pad(agent_id, 14)} ${pad(t(`state.${state}`), wide)} ${[folder ?? [], why && why in WHY ? t(WHY[/** @type {keyof typeof WHY} */ (why)]) : []].flat().join('   ')}${now.opened_here.some(({ name }) => name === agent_id) ? `   ${called()} open ${agent_id}` : ''}`)
  ].join('\n'))
}

/** An agent in it can be opened from the hub. @param {ReturnType<typeof clisOf>['clis'][number]} cli */
const opens = (cli) => cli.resumes && cli.command !== null
const toInstall = () => (process.platform === 'win32' ? 'Claude Code' : t('doctor.clis'))

/** After the setup: whatever was said on the way, it is done, and this is left to do. @param {Home} home
 * @param {boolean} heard the hub has answered the launcher itself since */
async function finished(home, heard) {
  const now = await facts(home)
  const { clis } = clisOf(home.settings())
  /** @type {[string, string | null][]} what stands in the way of every agent */
  const first = []
  const apart = now.revoked || now.running === null || now.trouble || !heard
  if (now.revoked) first.push([t('revoked', { hub: home.hub, command: setupLine(home.hub) }), null])
  else if (now.running === null) first.push([t('end.stopped'), lineFor(home, 'start')])
  // On a line of its own: what a word means may end with a command.
  else if (apart) first.push([now.trouble ? t('status.trouble', { word: now.trouble, meaning: meaning(now.trouble, home) }) : t('end.unheard'), null], [t('end.apart'), lineFor(home, 'doctor')])
  if (!clis.some(opens)) first.push([t('end.clis', { clis: toInstall() }), lineFor(home, 'look-again')])
  if (!now.terminals) first.push(own ? [hint(), null] : [t('end.tmux', { hint: hint() }), lineFor(home, 'look-again')])
  else if ('old' in now.terminals && now.terminals.old) first.push([t('end.tmux', { hint: hint() }), lineFor(home, 'look-again')])
  /** @type {[string, string | null][]} */
  const more = []
  if (now.new === 'no') more.push([t('end.new'), lineFor(home, 'set new same-folder')])
  else if (now.new === 'same-folder') more.push([t('end.folders', { example }), lineFor(home, `allow ${example}`)])
  for (const { cli } of clis.filter((one) => one.skipsPermissions() && now.clis[one.cli].skipped_permissions !== 'allowed')) more.push([t('end.skipped', { cli: CLIS[cli].name }), lineFor(home, `set skipped-permissions on ${cli}`)])
  if (!now.autostart && (await serviceFor(whatOf(home)))) more.push([t('end.autostart'), lineFor(home, 'autostart on')])
  const list = (/** @type {[string, string | null][]} */ all) => all.flatMap(([what, command]) => [`  - ${what}`, ...(command ? [`    ${command}`] : [])])
  // In WSL it ends with its last window.
  const close = first.length ? [] : [t(process.env.WSL_DISTRO_NAME ? 'end.close_wsl' : 'end.close')]
  say(['', [t(apart ? 'end.done_apart' : first.length ? 'end.done_not' : 'end.done', { hub: home.hub }), ...close].join(t('between.sentences')), ...list(first), ...(more.length ? ['', t('end.open'), ...list(more)] : [])].join('\n'))
}

/** @param {Home} home */
async function doctor(home) {
  const now = await facts(home)
  /** @type {[boolean, string, string][]} */
  const checks = [
    [now.set_up && !now.revoked, t('doctor.let_in', { hub: home.hub }), setupLine(home.hub)],
    [now.running !== null, t('doctor.runs'), `${called()} start`],
    [now.autostart, t('doctor.autostart'), `${called()} autostart on`],
    [now.shell_told, t('doctor.shell'), t('status.shell')],
    ...Object.entries(now.clis).map(([cli, { program }]) => /** @type {[boolean, string, string]} */ ([existsSync(program), `${cli}: ${program}`, `${called()} look-again`]))
  ]
  const again = (/** @type {string} */ what) => t('then', { what, command: `${called()} look-again` })
  const { version: which = t('missing'), old = false } = now.terminals ?? {}
  if (own) checks.push([now.terminals !== null, t('doctor.terminals'), hint()])
  else checks.push([now.terminals !== null && !old, `tmux ${which}`, old ? t('doctor.old_tmux') : again(hint())])
  if (now.runs_version !== null && now.runs_version !== version) checks.push([false, t('doctor.version', { version, old: now.runs_version }), `${called()} restart`])
  if (now.running !== null && now.old_services.length) checks.push([false, t('doctor.old_service'), t('doctor.old_service_ends')])
  if (now.autostart && !now.service_current) checks.push([false, t('doctor.service'), `${called()} ${now.running === null ? 'start' : 'restart'}`])
  if (!clisOf(home.settings()).clis.some(opens)) checks.push([false, toInstall(), again(t(process.platform === 'win32' ? 'doctor.install_it' : 'doctor.install_one'))])
  if (now.set_up) {
    const word = await new Hub(home.hub, home.key()).pairing().then(({ status }) => status, (error) => (error instanceof Refused ? error.word : 'FAILED'))
    checks.push([word === 'active', t('doctor.hub', { word }), meaning(word.toUpperCase(), home)])
    // What answers here may not answer the launcher: it has another environment.
    const unheard = !now.trouble && !now.hub_answered && now.runs_version === version
    if (now.running !== null) checks.push([!now.trouble && !unheard, `${t('doctor.reaches')}${now.trouble ? `: ${now.trouble}` : ''}`, unheard ? t('end.unheard') : meaning(now.trouble ?? '', home)])
  }
  const wide = Math.max(...(/** @type {const} */ (['doctor.ok', 'doctor.missing', 'doctor.note'])).map((one) => widthOf(t(one)))) + 1
  const below = `\n${' '.repeat(wide + 2)}`
  for (const [good, what, fix] of checks) say(`${pad(t(good ? 'doctor.ok' : 'doctor.missing'), wide)}${what}${good ? '' : `${below}${fix}`}`)
  if (now.autostart && now.ends_at_sign_out) say(`${pad(t('doctor.note'), wide)}${t('doctor.ends')}${below}${t('doctor.ends_not')}`)
  if (checks.some(([good]) => !good)) process.exitCode = 1
}

/** @param {Home} home @param {string} id an agent's, or that of a run whose agent has not joined yet */
async function open(home, id) {
  const place = placeOf(home)
  const terminals = (await place.list()).filter((each) => each.run)
  // The newest first: the older one of the same name holds another conversation by now.
  const one = terminals.find((each) => each.run === id) ?? terminals.findLast((each) => each.name === id || each.name.startsWith(`${id}-`))
  if (!one) throw new Error(t('open.not_here', { name: id }))
  process.exitCode = await place.show(one.name)
}

/** One word of a command, as its user types it. @param {string} one */
const forWords = (one) => (/^[\w./:@+\\-]+$/.test(one) ? one : process.platform === 'win32' ? `"${one}"` : `'${one.replace(/'/g, `'\\''`)}'`)

/** @param {Home} home @param {boolean} on @param {Terminal} terminal */
async function autostart(home, on, terminal) {
  const service = await serviceFor(whatOf(home))
  if (!service) throw new Error(t('service.none', { command: whatOf(home).command.map(forWords).join(' ') }))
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
    if (!['LAUNCHER_REVOKED', 'LAUNCHER_UNKNOWN'].includes(error.word)) say(t('leave.untold', { hub: home.hub, word: error.word }))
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
    if (before) return say(t('nothing.changed'))
    home.remove()
    return say(t('end.not_let_in', { command: `${called()} uninstall` }))
  }
  terminal.close()
  await stop(home)
  // Revoked, and not all of what had to be closed was: done now, for nobody knows of it afterwards.
  if (readJson(home.path('revoked.json'), { done: true }).done === false) await ask(node(), [program(), 'run', '--hub', home.hub], { timeout: 60_000 })
  home.keep(answers.settings)
  home.takeKey()
  const [looked, now] = [() => readJson(home.path('last.json'), /** @type {{at: number | null, heard?: true}} */ ({ at: null })), home.path('shell.json')]
  const { at: last } = looked()
  rmSync(now, { force: true })
  // Its settings are others now, and so is what it is started with.
  const fresh = await serviceFor(whatOf(home))
  if (answers.autostart) await fresh?.install()
  else if (await fresh?.isThere()) await fresh?.remove()
  await start(home)
  // Until the hub has answered it and it has looked with that list in hand, and its user's shell has answered.
  const heard = () => looked().at !== last && looked().heard === true
  for (let round = 0; round < 140 && !(heard() && existsSync(now)); round += 1) await sleep(250)
  say('')
  await status(home)
  await finished(home, heard())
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
      if (!here.length) throw new Error(t('set.cli_missing', { cli: CLIS[which ?? '']?.name ?? t('set.cli_any'), command: `${called()} look-again` }))
      for (const cli of here) settings.clis[cli].skipped_permissions = one === 'on' ? 'allowed' : undefined
      say(`${here.map((cli) => CLIS[cli].name).join(t('between.names'))}: ${one}`)
    }]))
  }
  // `claude` is no name of a CLI here: it is not missing.
  if (what === 'skipped-permissions' && which !== undefined && !CLIS[which]?.Cli) return wrong()
  const act = Object.hasOwn(known, what ?? '') && Object.hasOwn(known[what], to ?? '') ? known[what][to] : null
  if (!act) return wrong()
  act()
  home.keep(settings)
}

/** For this program, called by itself: it is no terminal that it writes to then. */
const inThis = () => ({ ...process.env, ANSER_LAUNCHER_LANGUAGE: spoken() })

/** @param {string} to */
async function setLanguage(to) {
  if (to !== 'auto' && !isLanguage(to)) return wrong()
  keepLanguage(to)
  await speak(to)
  say(t(to === 'auto' ? 'set.language_auto' : 'set.language'))
}

/** @param {Home} home */
function allowedOf(home) {
  const settings = home.settings()
  return settings.folders.length ? [t('allow.list'), ...settings.folders.map((one) => `  ${one.path}`), ...unused(home, settings)] : [t('allow.none')]
}

/** What runs here as another version than this one is started anew: no agent is closed by that. */
async function renew() {
  for (const home of Home.all()) {
    const holder = await running(home)
    if (!holder || holder.version === version) continue
    const { code, err } = await ask(node(), [join(place(), 'anser-launcher.mjs'), 'restart', '--hub', home.hub], { timeout: 120_000, env: inThis() })
    if (code !== 0) throw new Error(`${t('update.restart_failed', { version, hub: home.hub, why: err.trim() })}\n${called()} restart --hub ${home.hub}`)
  }
}

/** @param {Terminal} terminal */
async function update(terminal) {
  const { hub } = values
  const github = Boolean(values['from-github']) || (!hub && fromGitHub())
  // Only from those that its user has let in.
  const hubs = Home.all().map((home) => home.hub)
  const sites = github ? [GITHUB] : hub ? hubs.filter((one) => one === address(hub)) : hubs
  if (!sites.length) throw new Error(notSetUp(hub))
  const { newest, troubles, done } = await newestOf(sites)
  try {
    if (!newest) throw new Error(`${troubles.join('\n')}\n${t('nothing.changed')}`)
    for (const trouble of troubles) say(trouble)
    const { site, version: fresh, folder } = newest
    const from = site === GITHUB ? 'GitHub' : site
    if (!newer(fresh, version)) {
      await renew()
      return say(t(fresh === version ? 'update.newest' : 'update.newer_here', { version, fresh, from }))
    }
    if (!(await terminal.yes(t('update.sure', { version, fresh, from }), true))) return say(t('update.not', { fresh, command: `${called()} update --yes` }))
    // The new one puts itself into its place, and starts anew what runs.
    const { code, out, err } = await ask(node(), [join(folder, 'anser-launcher.mjs'), 'install', ...(github ? ['--from-github'] : [])], { timeout: 300_000, env: inThis() })
    if (out.trim()) say(out.trim())
    if (code !== 0) throw new Error(err.trim() || t('update.failed'))
    say(t('update.done', { fresh }))
  } finally {
    done()
  }
}

/** @param {Home} home @param {Terminal} terminal */
async function uninstall(home, terminal) {
  if (!values.yes && !(await terminal.yes(t('uninstall.sure', { hub: home.hub }), false))) return say(t('uninstall.not', { command: `${called()} uninstall --yes` }))
  const { tmux } = home.settings()
  const place = placeOf(home)
  await takeBack(home)
  const open = (await place.list().catch(() => [])).filter(({ run }) => run)
  if (!Home.all().length) await removeProgram(tmux)
  if (open.length) say([t('uninstall.open', { names: open.map(({ name }) => name).join(t('between.names')) }), place instanceof Tmux ? t('uninstall.see', { command: `${place.program} -S '${home.socket}' attach -t ${open[0].name}` }) : t('uninstall.end')].join(t('between.sentences')))
  say(t('uninstall.done'))
}

/** And its folder, unless agents are still open: what reaches them lies there, also of a hub that was removed before. @param {string} [tmux] */
async function removeProgram(tmux) {
  await inPath(false)
  takeAway()
  keepSource(false)
  keepLanguage('auto')
  if (!(await nothingOpen(tmux))) return
  try {
    rmSync(root(), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (error) {
    say(t('uninstall.left', { folder: root(), code: /** @type {NodeJS.ErrnoException} */ (error).code }))
  }
}

/** The hub that is meant: the one that is named, else the only one. @returns {Home} */
function only() {
  if (values.hub) return new Home(values.hub)
  const [home, more] = Home.all()
  if (!home) throw new Error(notSetUp())
  if (more) throw new Error(`${t('hubs.more')}\n${Home.all().map((one) => `  --hub ${one.hub}`).join('\n')}`)
  return home
}

function wrong() {
  console.error(use())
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
    say(t('stopped'))
  }],
  restart: [0, async () => {
    await stop(only())
    await start(only())
  }],
  autostart: [1, ([word]) => (word === 'on' || word === 'off' ? asking((terminal) => autostart(only(), word === 'on', terminal)) : wrong())],
  allow: [0, ([path]) => {
    const home = only()
    const settings = home.settings()
    if (!path) return say([...allowedOf(home), howToAllow(home)].join('\n'))
    say(addFolder(settings, path))
    if (settings.new === 'same-folder') {
      settings.new = 'folders'
      say(t('allow.folders'))
    } else if (settings.new === 'no') say(t('allow.no', { command: lineFor(home, 'set new folders') }))
    home.keep(settings)
  }],
  disallow: [0, ([path]) => {
    const home = only()
    const settings = home.settings()
    if (!path) return say([...allowedOf(home), ...(settings.folders.length ? [t('allow.how_not', { folder: settings.folders[0].path, command: lineFor(home, `disallow ${forWords(settings.folders[0].path)}`) })] : [])].join('\n'))
    const [named, folder] = [resolve(path), typed(path)]
    // It may be a link by now, or have been one when it was allowed.
    const folders = settings.folders.filter((one) => ![named, folder].includes(one.path) && real(one.path) !== folder)
    const above = folders.find((one) => [folder, dirname(folder)].includes(real(one.path)))
    if (folders.length < settings.folders.length) home.keep({ ...settings, folders })
    else process.exitCode = 1
    if (above) say(t('allow.stays', { folder, above: above.path, command: lineFor(home, `disallow ${forWords(above.path)}`) }))
    else if (process.exitCode) say(t('allow.was_not', { folder }))
    say(allowedOf(home).join('\n'))
  }],
  set: [2, (words) => (words[0] === 'language' ? setLanguage(words[1]) : change(only(), words))],
  'look-again': [0, async () => {
    const home = only()
    const settings = home.settings()
    lookAround(settings)
    home.keep(settings)
    say(`tmux: ${settings.tmux ?? t('missing')}\n${Object.keys(CLIS).map((cli) => `${cli}: ${settings.clis[cli]?.program ?? t('missing')}`).join('\n')}`)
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
    if (!values.yes && !(await terminal.yes(t('uninstall.sure_all'), false))) return say(t('uninstall.not', { command: `${called()} uninstall --yes` }))
    await removeProgram()
    say(t('uninstall.done'))
  })],
  // The two below are the installer's.
  install: [0, async () => {
    const there = installed()
    // Another hub may have an older one, and this one serves all of them.
    if (there && newer(there, version)) return say(t('install.newer_here', { there, version }))
    putInPlace()
    keepSource(Boolean(values['from-github']))
    await inPath(true)
    await renew()
  }],
  next: [0, ([hub]) => say(t('install.next', { file: commandFile(), command: setupLine(hub) }))]
}

const { positionals, values } = (() => {
  try {
    return parseArgs({ allowPositionals: true, options: { json: { type: 'boolean' }, yes: { type: 'boolean' }, hub: { type: 'string' }, version: { type: 'boolean' }, 'from-github': { type: 'boolean' }, log: { type: 'boolean' }, language: { type: 'string' } } })
  } catch {
    return { positionals: [], values: /** @type {{json?: boolean, yes?: boolean, hub?: string, version?: boolean, 'from-github'?: boolean, log?: boolean, language?: string}} */ ({}) }
  }
})()
const [name = '', ...words] = positionals
// For a log, or for a program that reads it: always the same.
await speak(name === 'run' || values.json ? 'en' : values.language)
// A proxy that the environment names: Node.js goes by it only when it is told to, and since 24.14.
try {
  /** @type {any} */ (http).setGlobalProxyFromEnv?.()
} catch (error) {
  console.error(t('proxy.odd', { why: /** @type {Error} */ (error).message }))
}
const { language } = values
if (values.version) say(version)
else if (!Object.hasOwn(COMMANDS, name) || words.length < COMMANDS[name][0] || (language !== undefined && language !== 'auto' && !isLanguage(language))) wrong()
else {
  try {
    mkdirSync(root(), { recursive: true, mode: 0o700 })
    if (language !== undefined && ['install', 'setup'].includes(name)) keepLanguage(language === 'auto' || isLanguage(language) ? language : 'auto')
    await COMMANDS[name][1](words)
  } catch (error) {
    if (error instanceof BrokenOff) process.exitCode = 130
    else {
      console.error(error instanceof NotLetIn ? t('not_let_in', { word: error.word, meaning: meaning(error.word, new Home(words[0]), 'word.later') }) : /** @type {Error} */ (error).message)
      process.exitCode = 1
    }
  }
}
