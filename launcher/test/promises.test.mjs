/** What README and contract promise, in the cases in which a review found it broken. */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test as plain } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { pair } from '../lib/pair.mjs'
import { Untold } from '../lib/windows.mjs'
import { none, ofTmux, tmux, unix, until, World } from './played/world.mjs'

const test = (/** @type {string} */ name, /** @type {(t: import('node:test').TestContext) => Promise<void>} */ body, options = { skip: none }) => plain(name, options, body)
const alive = (/** @type {number} */ pid) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

/** Agents `a-0`, `a-1` ... were open, then the computer went off. */
async function cut(t, count = 1) {
  const world = await World.make(t)
  const open = []
  for (let index = 0; index < count; index += 1) open.push(await world.openByHand(`shop-${index}`))
  world.hub.know(...open.map(({ session }, index) => ({ agent_id: `a-${index}`, session })))
  const before = world.launcher()
  await until(() => open.every((_, index) => world.hub.agent(`a-${index}`)?.state === 'open'))
  await before.end()
  for (const one of open) await one.kill('SIGKILL')
  world.hub.reports = []
  return { world, open }
}
const resume = (/** @type {World} */ world, run = 'r-1', agent_id = 'a-0') => world.hub.ask({ run, do: 'resume', agent_id })
const is = (/** @type {World} */ world, /** @type {string} */ run, /** @type {string} */ state) => until(() => world.hub.run(run)?.state === state, () => `${run} ${state}: ${JSON.stringify(world.hub.run(run))}`)

test('a script around `claude`, and another conversation in its terminal before anybody looked: left open', async (t) => {
  const { world } = await cut(t)
  world.wrap()
  world.behave({ asks: 'Do you trust the files in this folder?' })
  const { launcher } = world.launcher({ look: 60_000 })
  await until(() => world.hub.agent('a-0')?.state === 'cut')
  resume(world)
  await until(() => world.hub.run('r-1')?.waits_for === 'trust')
  writeFileSync(join(world.claudeHome, 'answered'), '')
  const { pid } = await until(() => world.sessions().find((one) => alive(one.pid)))
  world.change(pid, { sessionId: randomUUID() })
  await launcher.look()
  await is(world, 'r-1', 'closed')
  world.hub.ask({ run: 'r-1', do: 'stop' })
  await until(() => !world.hub.commands.length)
  await sleep(200)
  assert.ok(alive(pid))
}, unix)

test('cleared before anybody looked: its first conversation is free, and comes back beside the other one', async (t) => {
  const { world } = await cut(t)
  world.behave({ asks: 'Do you trust the files in this folder?' })
  const { launcher } = world.launcher({ look: 60_000 })
  await until(() => world.hub.agent('a-0')?.state === 'cut')
  resume(world)
  await until(() => world.hub.run('r-1')?.waits_for === 'trust')
  world.behave({})
  writeFileSync(join(world.claudeHome, 'answered'), '')
  const { pid } = await until(() => world.sessions().find((one) => alive(one.pid)))
  world.change(pid, { sessionId: randomUUID() })
  await launcher.look()
  await is(world, 'r-1', 'closed')
  resume(world, 'r-2')
  await is(world, 'r-2', 'open')
  assert.ok(alive(pid))
})

test('the same when nothing is known of the run any more, and this computer is revoked with closing', async (t) => {
  const { world, open } = await cut(t)
  world.wrap()
  const first = world.launcher()
  await until(() => world.hub.agent('a-0')?.state === 'cut')
  resume(world)
  await is(world, 'r-1', 'open')
  const pid = world.pidOf(open[0].session)
  world.change(pid, { sessionId: randomUUID() })
  await is(world, 'r-1', 'closed')
  await first.end()
  rmSync(world.home.path('runs.json'))
  const { done } = world.launcher()
  await until(() => world.hub.polls > 2)
  world.hub.refuse({ status: 401, error: { code: 'LAUNCHER_REVOKED', message: '', close: true } })
  assert.equal(await done, 'revoked')
  assert.ok(alive(pid))
}, unix)

test('a broken file that a power cut left behind stands in nobody\'s way', async (t) => {
  const { world } = await cut(t)
  // Its number is that of another program by now: this one.
  const file = world.file(process.pid)
  writeFileSync(file, '')
  utimesSync(file, 1, 1)
  world.launcher()
  await until(() => world.hub.agent('a-0')?.state === 'cut')
  resume(world)
  await is(world, 'r-1', 'open')
})

test('before the first look has succeeded nothing is told to be open', async (t) => {
  const { world } = await cut(t)
  writeFileSync(world.file(process.pid), '')
  const { log } = world.launcher()
  await until(() => world.hub.agent('a-0'))
  assert.equal(world.hub.agent('a-0').state, 'seen')
  assert.ok(log.some((line) => line.startsWith('look: claude-code: ')))
  rmSync(world.file(process.pid))
  await until(() => world.hub.agent('a-0').state === 'cut')
})

test('folders that do not answer hold up neither report nor poll', async (t) => {
  const { world } = await cut(t, 5)
  const stuck = join(world.folder, 'shop-')
  execFileSync('mkfifo', [`${stuck}.pipe`])
  Object.assign(process.env, { NODE_OPTIONS: `--import=${new URL('played/stuck.mjs', import.meta.url)}`, STUCK: stuck })
  t.after(() => ['NODE_OPTIONS', 'STUCK'].forEach((name) => delete process.env[name]))
  world.set({ new: 'folders', folders: [{ path: join(world.folder, 'shop-0') }, { path: world.project('fine') }] })
  world.project('fine/one')
  const { done } = world.launcher({ folder: 400 })
  await until(() => world.hub.agent('a-0')?.state === 'cut' && world.hub.report.folders.length)
  assert.ok(world.hub.report.folders.every(({ label }) => label.includes('fine')))
  for (const index of [0, 1, 2, 3, 4]) resume(world, `r-${index}`, `a-${index}`)
  for (const index of [0, 1, 2, 3, 4]) {
    await is(world, `r-${index}`, 'failed')
    assert.equal(world.hub.run(`r-${index}`).error, 'FOLDER_NOT_ALLOWED')
  }
  // A name has to be looked up again: that needs one of the same threads.
  world.hub.server.closeAllConnections()
  const { polls } = world.hub
  await until(() => world.hub.polls > polls + 1)
  assert.equal(world.opened().length, 0)
  assert.equal(await Promise.race([done, sleep(50, 'works')]), 'works')
}, unix)

test('closed by a press, and then the computer goes: not something to be brought back', async (t) => {
  const { world, open } = await cut(t, 2)
  const first = world.launcher()
  await until(() => world.hub.agent('a-1')?.state === 'cut')
  for (const index of [0, 1]) resume(world, `r-${index}`, `a-${index}`)
  for (const index of [0, 1]) await is(world, `r-${index}`, 'open')
  world.hub.ask({ run: 'r-0', do: 'stop' })
  await until(() => world.hub.agent('a-0').state === 'closed')
  // The other one goes by itself: that may be the shutdown.
  // Windows has no such signal: what goes in order there goes with its terminal.
  if (process.platform === 'win32') await first.launcher.place.close('r-1')
  else process.kill(world.pidOf(open[1].session) ?? 0, 'SIGTERM')
  await until(() => world.hub.agent('a-1').state === 'closed')
  await first.end()
  world.hub.reports = []
  world.launcher()
  await until(() => world.hub.agent('a-1')?.state === 'cut')
  assert.equal(world.hub.agent('a-0').state, 'closed')
  // Opened again, and cut off: then it is.
  resume(world, 'r-2')
  await is(world, 'r-2', 'open')
  assert.ok(!('pressed' in JSON.parse(readFileSync(world.home.path('seen.json'), 'utf8'))['a-0']))
})

test('told to end while it waits for an opening: at once, and the next one finds it, with its question', async (t) => {
  const { world } = await cut(t)
  world.behave({ asks: 'something new' })
  const first = world.launcher({ settle: 30_000 })
  await until(() => world.hub.agent('a-0')?.state === 'cut')
  resume(world)
  await until(() => world.opened().length && JSON.parse(readFileSync(world.home.path('runs.json'), 'utf8'))['r-1'].pid)
  const begin = Date.now()
  await first.end()
  assert.ok(Date.now() - begin < 3000)
  world.hub.reports = []
  world.launcher()
  await until(() => world.hub.run('r-1')?.state === 'open' && world.hub.run('r-1').waits_for === 'other')
  assert.equal(world.opened().length, 1)
})

test('the trust question is still told after the launcher has started anew', async (t) => {
  const { world } = await cut(t)
  world.behave({ asks: 'Do you trust the files in this folder?' })
  const first = world.launcher()
  await until(() => world.hub.agent('a-0')?.state === 'cut')
  resume(world)
  await until(() => world.hub.run('r-1')?.waits_for === 'trust')
  await first.end()
  // As a crash in the middle of it leaves it.
  const runs = JSON.parse(readFileSync(world.home.path('runs.json'), 'utf8'))
  writeFileSync(world.home.path('runs.json'), JSON.stringify({ 'r-1': { ...runs['r-1'], state: 'starting', waits_for: undefined, told: undefined } }))
  world.hub.reports = []
  world.launcher()
  await until(() => world.hub.run('r-1')?.state === 'open' && world.hub.run('r-1').waits_for === 'trust')
})

test('the power goes while an agent is being opened: it has failed, and can be pressed again at once', async (t) => {
  const { world } = await cut(t)
  world.behave({ asks: 'something new' })
  const first = world.launcher({ settle: 30_000 })
  await until(() => world.hub.agent('a-0')?.state === 'cut')
  resume(world)
  await until(() => world.opened().length && JSON.parse(readFileSync(world.home.path('runs.json'), 'utf8'))['r-1'].pid)
  await first.end()
  await world.powerOff()
  world.behave({})
  world.hub.reports = []
  world.launcher()
  await is(world, 'r-1', 'failed')
  assert.equal(world.hub.run('r-1').error, 'FAILED')
  resume(world, 'r-2')
  await is(world, 'r-2', 'open')
})

test('opened by hand and still at its first question: not opened beside it', async (t) => {
  const { world, open: [{ session, cwd }] } = await cut(t)
  world.launcher()
  await until(() => world.hub.agent('a-0')?.state === 'cut')
  world.behave({ asks: 'Do you trust the files in this folder?' })
  const child = spawn(process.execPath, [world.script, '--resume', session], { cwd, env: { ...process.env, CLAUDE_CONFIG_DIR: world.claudeHome }, stdio: 'ignore' })
  t.after(() => child.kill('SIGKILL'))
  await until(() => world.calls().some((one) => one.pid === child.pid))
  resume(world)
  await is(world, 'r-1', 'failed')
  assert.equal(world.hub.run('r-1').error, 'CANNOT_TELL')
  // What its user looks at is not what runs.
  const reads = spawn(process.execPath, ['-e', 'setInterval(() => {}, 999)', join(world.claudeHome, 'projects', 'p', `${session}.jsonl`)], { stdio: 'ignore' })
  t.after(() => reads.kill())
  child.kill('SIGKILL')
  await new Promise((done) => child.once('exit', done))
  world.behave({})
  resume(world, 'r-2')
  await is(world, 'r-2', 'open')
})

test('what has just ended may still be listed: looked at again before it is said that nobody can tell, and the log says why', async (t) => {
  const { world, open: [{ session }] } = await cut(t)
  const { log } = world.launcher({ again: 10_000 })
  await until(() => world.hub.agent('a-0')?.state === 'cut')
  const ending = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)', 'x', '--resume', session], { stdio: 'ignore' })
  t.after(() => ending.kill('SIGKILL'))
  resume(world)
  await until(() => world.hub.run('r-1')?.state === 'starting')
  await sleep(800)
  assert.equal(world.hub.run('r-1').state, 'starting')
  ending.kill('SIGKILL')
  await is(world, 'r-1', 'open')
  assert.equal(world.opened().length, 1)
  // One that stays is named.
  const { world: other, open: [one] } = await cut(t)
  const stays = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)', 'x', '--resume', one.session], { stdio: 'ignore' })
  t.after(() => stays.kill('SIGKILL'))
  const second = other.launcher()
  await until(() => other.hub.agent('a-0')?.state === 'cut')
  resume(other)
  await until(() => other.hub.run('r-1')?.error === 'CANNOT_TELL')
  assert.match(second.log.join('\n'), new RegExp(`^resume a-0: CANNOT_TELL: process ${stays.pid} was started for its conversation`, 'm'))
  assert.deepEqual([log.filter((line) => line.includes('CANNOT')), other.opened().length], [[], 0])
})

test('the system refuses to tell what runs: asked again after a while, and not for ever', async (t) => {
  for (const [lasts, state] of /** @type {const} */ ([[700, 'open'], [Infinity, 'failed']])) {
    const { world } = await cut(t)
    const { launcher, log } = world.launcher({ again: 0, refused: 2400 })
    await until(() => world.hub.agent('a-0')?.state === 'cut')
    const list = launcher.place.list.bind(launcher.place)
    const since = Date.now()
    launcher.place.list = async () => {
      if (Date.now() - since > lasts) return list()
      throw new Untold('Quota violation')
    }
    resume(world)
    await is(world, 'r-1', state)
    assert.equal(world.opened().length, state === 'open' ? 1 : 0)
    if (state === 'failed') assert.ok(Date.now() - since > 2400 && world.hub.run('r-1').error === 'CANNOT_TELL' && log.includes('resume a-0: CANNOT_TELL: not known what runs: Quota violation'), log.join())
  }
})

test('a terminal that is found late holds its conversation against another hub too', async (t) => {
  const { world, open: [{ session }] } = await cut(t)
  const other = await world.second()
  other.hub.know({ agent_id: 'a-0', session })
  writeFileSync(other.home.path('seen.json'), readFileSync(world.home.path('seen.json')))
  world.behave({ asks: 'Do you trust the files in this folder?' })
  const { launcher, log } = world.launcher()
  await until(() => world.hub.agent('a-0')?.state === 'cut')
  const open = launcher.place.open.bind(launcher.place)
  launcher.place.open = async (what) => {
    await open(what)
    throw new Error('no answer')
  }
  resume(world)
  await until(() => world.hub.run('r-1')?.state === 'open')
  // The opening has given the lock back, and what was found has taken it again.
  const held = () => readdirSync(join(world.folder, 'l', 'locks')).some((name) => JSON.parse(readFileSync(join(world.folder, 'l', 'locks', name), 'utf8')).pid === launcher.runs['r-1'].pid)
  await until(held, () => `the lock: ${log.join('; ')} ${JSON.stringify(launcher.runs)} ${readdirSync(join(world.folder, 'l', 'locks'))}`)
  const second = world.launcher({}, { home: other.home })
  await until(() => other.hub.agent('a-0')?.state === 'cut')
  other.hub.ask({ run: 'r-9', do: 'resume', agent_id: 'a-0' })
  await until(() => other.hub.run('r-9')?.error === 'CANNOT_TELL')
  await second.end()
  assert.equal(world.opened().length, 1)
})

test('a script of its user that skips permissions counts as that, and nothing is opened before it was allowed here', async (t) => {
  const { world } = await cut(t)
  const script = join(world.folder, 'claude.sh')
  writeFileSync(script, `#!/bin/sh\nexec '${process.execPath}' '${world.program}' "$@" --dangerously-skip-permissions\n`, { mode: 0o755 })
  world.program = script
  world.set({ clis: { 'claude-code': { program: script } } })
  world.launcher()
  await until(() => world.hub.agent('a-0')?.state === 'cut')
  assert.equal(world.hub.report.clis[0].skips_permissions, 'refused')
  resume(world)
  await is(world, 'r-1', 'failed')
  assert.equal(world.hub.run('r-1').error, 'SKIPS_PERMISSIONS')
  assert.equal(world.opened().length, 0)
}, unix)

test('its folder out of reach for a moment: it goes on', async (t) => {
  const { world } = await cut(t)
  const { done } = world.launcher()
  await until(() => world.hub.agent('a-0')?.state === 'cut')
  chmodSync(world.home.folder, 0)
  await sleep(400)
  chmodSync(world.home.folder, 0o700)
  assert.equal(await Promise.race([done, sleep(500, 'works')]), 'works')
  resume(world)
  await is(world, 'r-1', 'open')
}, unix)

test('revoked with closing while tmux is missing: not noted as done, and closed at the next start', async (t) => {
  const { world, open: [{ session }] } = await cut(t)
  const program = join(world.folder, 'tmux')
  symlinkSync(tmux ?? '', program)
  const first = world.launcher({}, { program })
  await until(() => world.hub.agent('a-0')?.state === 'cut')
  resume(world)
  await is(world, 'r-1', 'open')
  const pid = world.pidOf(session) ?? 0
  rmSync(program)
  world.hub.refuse({ status: 401, error: { code: 'LAUNCHER_REVOKED', message: '', close: true } })
  assert.equal(await first.done, 'revoked')
  assert.deepEqual([alive(pid), JSON.parse(readFileSync(world.home.path('revoked.json'), 'utf8')).done], [true, false])
  assert.ok(first.log.some((line) => line.startsWith('not all could be closed')))
  symlinkSync(tmux ?? '', program)
  const next = world.launcher({}, { program })
  await next.end()
  assert.equal(await next.launcher.closeAll(), true)
  assert.ok(!alive(pid))
}, ofTmux)

test('the names of folders are told only where one of them may be chosen', async (t) => {
  const { world } = await cut(t)
  world.project('works/merger')
  world.set({ new: 'folders', folders: [{ path: join(world.folder, 'works') }] })
  const { launcher } = world.launcher()
  await until(() => world.hub.report?.folders.some(({ label }) => label === 'works/merger'))
  for (const fresh of ['same-folder', 'no']) {
    world.set({ new: fresh })
    await launcher.look()
    await until(() => world.hub.report.settings.new === fresh)
    assert.deepEqual(world.hub.report.folders, [])
  }
})

plain('the hub says when to ask again, and it is asked then', async (t) => {
  const world = await World.make(t)
  let asked = 0
  world.hub.instead = { status: 429, headers: { 'retry-after': '1' } }
  const answer = world.hub.server.listeners('request')[0]
  world.hub.server.removeAllListeners('request').on('request', (request, response) => {
    if (request.method === 'GET') asked += 1
    answer(request, response)
  })
  const end = new AbortController()
  const letIn = pair(world.home, { code: 'cc_right', version: '1.0.0', show: () => {}, every: 10, until: end.signal })
  await sleep(700)
  assert.equal(asked, 1)
  world.hub.instead = null
  assert.equal(await letIn, 'someone@example.com')
})
