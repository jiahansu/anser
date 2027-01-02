/** The launcher at work, with a played hub and a played CLI, in a real tmux. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test as plain } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { tmux, until, World } from './played/world.mjs'

const test = (/** @type {string} */ name, /** @type {(t: import('node:test').TestContext) => Promise<void>} */ body) => plain(name, { skip: !tmux && 'no tmux here' }, body)
const all = (/** @type {World} */ world, /** @type {string} */ state, ...ids) => () => ids.every((id) => world.hub.agent(id)?.state === state)

/** Two agents and a private session are open, then the computer goes: in the order of a power cut, or of a shutdown. */
async function rebooted(t, signal = 'SIGKILL') {
  const world = await World.make(t)
  const [one, two, secret] = [await world.openByHand('shop'), await world.openByHand("it's a [shop] #{pane_pid} $(x);"), await world.openByHand('secret-plans')]
  world.hub.know({ agent_id: 'a-one', session: one.session }, { agent_id: 'a-two', session: two.session }, { agent_id: 'a-away', session: randomUUID() })
  const before = world.launcher()
  await until(all(world, 'open', 'a-one', 'a-two'))
  await Promise.all([one, two, secret].map((each) => each.kill(signal)))
  await before.end()
  return { world, one, two, secret }
}

for (const signal of ['SIGKILL', 'SIGTERM']) {
  test(`after a reboot (${signal}) one press brings back what was open, once, each in its folder`, async (t) => {
    const { world, one, two, secret } = await rebooted(t, signal)
    const { launcher } = world.launcher()
    await until(all(world, 'cut', 'a-one', 'a-two'))
    assert.equal(world.opened().length, 0, 'nothing comes back by itself')
    world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
    world.hub.ask({ run: 'r-2', do: 'resume', agent_id: 'a-two' })
    await until(all(world, 'open', 'a-one', 'a-two'))
    await until(() => world.hub.run('r-1')?.state === 'open' && world.hub.run('r-2')?.state === 'open')
    assert.deepEqual([world.hub.agent('a-one').run, world.hub.agent('a-two').run], ['r-1', 'r-2'])
    const calls = world.opened()
    for (const each of [one, two]) {
      const [call, more] = calls.filter((call) => call.args.includes(each.session))
      assert.equal(more, undefined)
      assert.equal(call.cwd, each.cwd)
      assert.deepEqual(call.args.slice(0, 3), ['--remote-control', '--resume', each.session])
      assert.equal(call.env.DISABLE_AUTOUPDATER, undefined)
    }
    // The same commands once more: the answer to the report was lost.
    world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
    await until(() => !world.hub.commands.length)
    await launcher.look()
    assert.equal(world.opened().length, 2)
    const said = world.hub.bodies.join('\n')
    for (const word of [secret.session, one.session, 'secret-plans', world.folder]) assert.ok(!said.includes(word), `told the hub: ${word}`)
    assert.ok(!readFileSync(world.home.path('seen.json'), 'utf8').includes(secret.session), 'noted what is no agent')
    assert.equal(world.hub.agent('a-away'), undefined)
  })
}

test('what it opened goes on without it, is known again, and is closed on demand', async (t) => {
  const { world, one } = await rebooted(t)
  const first = world.launcher()
  await until(all(world, 'cut', 'a-one'))
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  const pid = await until(() => world.hub.run('r-1')?.state === 'open' && world.pidOf(one.session))
  await first.end()
  world.hub.reports = []
  world.launcher()
  await until(() => world.hub.agent('a-one')?.run === 'r-1')
  world.change(pid, { status: 'waiting', waitingFor: 'permission prompt' })
  await until(() => world.hub.agent('a-one').waits_for === 'permission' && world.hub.run('r-1').waits_for === 'permission')
  world.hub.ask({ run: 'r-1', do: 'stop' })
  await until(() => world.hub.run('r-1').state === 'closed' && world.hub.agent('a-one').state === 'closed')
  assert.ok(!existsSync(world.file(pid)))
  // Asked once more, for the answer was lost: answered once more.
  world.hub.reports = []
  world.hub.ask({ run: 'r-1', do: 'stop' })
  await until(() => world.hub.run('r-1')?.state === 'closed' && !world.hub.commands.length)
  world.hub.ask({ run: 'r-never', do: 'stop' })
  await until(() => world.hub.run('r-never')?.state === 'closed')
})

test('what stands in the way of a resume, each by its word, and nothing is opened', async (t) => {
  const { world, one, two } = await rebooted(t)
  const { launcher } = world.launcher()
  await until(all(world, 'cut', 'a-one', 'a-two'))
  let round = 0
  const refused = async (/** @type {string} */ agent_id, /** @type {string} */ what) => {
    const run = `r-${(round += 1)}`
    world.hub.ask({ run, do: 'resume', agent_id })
    await until(() => ['failed', 'open'].includes(world.hub.run(run)?.state))
    assert.deepEqual([world.hub.run(run).state, world.hub.run(run).error], ['failed', what])
  }
  await refused('a-away', 'NOT_SEEN_HERE')
  await refused('a-nobody', 'NOT_SEEN_HERE')
  world.set({ resume: 'no' })
  await refused('a-one', 'NOT_ALLOWED_HERE')
  world.set({ resume: 'folders', folders: [{ path: two.cwd }] })
  await refused('a-one', 'FOLDER_NOT_ALLOWED')
  world.set({ resume: 'seen', folders: [] })
  const settings = join(world.claudeHome, 'settings.json')
  writeFileSync(settings, '{"permissions":{"defaultMode":"bypassPermissions"}}')
  await refused('a-one', 'SKIPS_PERMISSIONS')
  rmSync(settings)
  const conversation = join(world.claudeHome, 'projects', 'p', `${one.session}.jsonl`)
  rmSync(conversation)
  await refused('a-one', 'CONVERSATION_GONE')
  writeFileSync(conversation, '')
  rmSync(two.cwd, { recursive: true })
  await refused('a-two', 'FOLDER_GONE')
  const place = launcher.place
  launcher.place = Object.assign(Object.create(place), { isThere: () => false })
  await refused('a-one', 'TMUX_MISSING')
  launcher.place = Object.assign(Object.create(place), { list: async () => { throw new Error('odd') } })
  await refused('a-one', 'CANNOT_TELL')
  launcher.place = place
  launcher.times.late = -1
  await refused('a-one', 'EXPIRED')
  launcher.times.late = 60_000
  world.hub.ask({ run: 'r-odd', do: 'dance', agent_id: 'a-one' })
  await until(() => world.hub.run('r-odd')?.error === 'NOT_SUPPORTED')
  assert.equal(world.opened().length, 0)
  world.behave({ fails: true })
  await refused('a-one', 'FAILED')
  world.behave({})
  const byHand = await world.openByHand('shop', one.session)
  await refused('a-one', 'ALREADY_OPEN')
  await byHand.kill('SIGTERM')
  chmodSync(world.program, 0o755)
  rmSync(world.program)
  await refused('a-one', 'CLI_MISSING')
})

test('a question before the session stands is told by its kind; the same agent is not opened beside it', async (t) => {
  const { world } = await rebooted(t)
  const { launcher } = world.launcher()
  await until(all(world, 'cut', 'a-one'))
  world.behave({ asks: 'Do you trust the files in this folder? /a/very/private/path' })
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.run('r-1')?.waits_for === 'trust' && world.hub.run('r-1').state === 'open')
  assert.equal(world.hub.agent('a-one').state, 'cut')
  world.hub.ask({ run: 'r-2', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.run('r-2')?.error === 'CANNOT_TELL')
  writeFileSync(join(world.claudeHome, 'answered'), '')
  await until(() => world.hub.agent('a-one').state === 'open' && world.hub.run('r-1').waits_for === null)
  await launcher.look()
  assert.equal(world.opened().length, 1)
  assert.ok(!world.hub.bodies.join('\n').includes('very/private'))
})

test('another conversation in its terminal is neither told of nor closed', async (t) => {
  const { world, one } = await rebooted(t)
  world.launcher()
  await until(all(world, 'cut', 'a-one'))
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(all(world, 'open', 'a-one'))
  const pid = world.pidOf(one.session)
  const other = randomUUID()
  world.change(pid, { sessionId: other })
  await until(() => world.hub.agent('a-one').state === 'closed' && world.hub.run('r-1').state === 'closed')
  world.hub.ask({ run: 'r-1', do: 'stop' })
  await until(() => !world.hub.commands.length)
  await sleep(200)
  process.kill(pid, 0)
  // Its own conversation again, beside the other one.
  world.hub.ask({ run: 'r-2', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.run('r-2')?.state === 'open' && world.hub.agent('a-one').run === 'r-2')
  assert.ok(existsSync(world.file(pid)) && !world.hub.bodies.join('\n').includes(other))
})

test('opened by its user as well: told, and nothing closes without a press', async (t) => {
  const { world, one } = await rebooted(t)
  world.launcher()
  await until(all(world, 'cut', 'a-one'))
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.agent('a-one').run === 'r-1')
  const pid = world.pidOf(one.session)
  const byHand = await world.openByHand('shop', one.session)
  await sleep(500)
  assert.ok(existsSync(world.file(pid)) && existsSync(world.file(byHand.pid)))
  assert.deepEqual([world.hub.run('r-1').state, world.hub.agent('a-one').run], ['open', 'r-1'])
  world.hub.ask({ run: 'r-1', do: 'stop' })
  await until(() => world.hub.run('r-1').state === 'closed' && !existsSync(world.file(pid)))
  await until(() => world.hub.agent('a-one').state === 'open' && !world.hub.agent('a-one').run)
  assert.ok(existsSync(world.file(byHand.pid)))
})

test('two hubs, one conversation: open once, also while it asks something first', async (t) => {
  const { world, one } = await rebooted(t)
  const other = await world.second()
  other.hub.know({ agent_id: 'a-uno', session: one.session })
  world.launcher()
  world.launcher({}, { home: other.home })
  await until(() => world.hub.agent('a-one')?.state === 'cut' && other.hub.agent('a-uno')?.state === 'cut')
  world.behave({ asks: 'Do you trust the files in this folder?' })
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.run('r-1')?.waits_for === 'trust')
  other.hub.ask({ run: 'r-2', do: 'resume', agent_id: 'a-uno' })
  await until(() => other.hub.run('r-2')?.error === 'CANNOT_TELL')
  writeFileSync(join(world.claudeHome, 'answered'), '')
  await until(() => world.hub.agent('a-one').state === 'open' && other.hub.agent('a-uno').state === 'open')
  other.hub.ask({ run: 'r-3', do: 'resume', agent_id: 'a-uno' })
  await until(() => other.hub.run('r-3')?.error === 'ALREADY_OPEN')
  assert.equal(world.opened().length, 1)
  await sleep(200)
  assert.ok(world.pidOf(one.session), 'the other hub closed it')
  // Closed by the one that opened it: free for the other.
  world.hub.ask({ run: 'r-1', do: 'stop' })
  await until(() => world.hub.run('r-1').state === 'closed')
  other.hub.ask({ run: 'r-4', do: 'resume', agent_id: 'a-uno' })
  await until(() => other.hub.run('r-4')?.state === 'open')
})

test('only what it opened goes: what its user opened beside it in the same terminal stays', async (t) => {
  const { world, one } = await rebooted(t)
  world.launcher()
  await until(all(world, 'cut', 'a-one'))
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.agent('a-one').run === 'r-1')
  const pid = world.pidOf(one.session)
  const beside = [['split-window', '-b'], ['new-window']].map(([how, ...more]) => Number(world.tmux(how, ...more, '-P', '-F', '#{pane_pid}', '-t', '=a-one:', 'sleep', '600')))
  world.hub.ask({ run: 'r-1', do: 'stop' })
  await until(() => world.hub.run('r-1').state === 'closed')
  assert.ok(!existsSync(world.file(pid)))
  for (const each of beside) process.kill(each, 0)
  world.hub.ask({ run: 'r-2', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.agent('a-one').run === 'r-2')
})

test('`claude` is a script around the real one: followed to the conversation, and another one in it is not closed', async (t) => {
  const { world, one } = await rebooted(t)
  world.wrap()
  world.launcher()
  await until(all(world, 'cut', 'a-one'))
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.agent('a-one').run === 'r-1')
  const pid = world.pidOf(one.session)
  world.change(pid, { sessionId: randomUUID() })
  world.hub.ask({ run: 'r-1', do: 'stop' })
  await until(() => world.hub.run('r-1').state === 'closed' && !world.hub.commands.length)
  await sleep(200)
  process.kill(pid, 0)
  world.change(pid, { sessionId: one.session })
  await until(() => world.hub.agent('a-one').run === 'r-1' && world.hub.run('r-1').state === 'open')
  world.hub.ask({ run: 'r-1', do: 'stop' })
  await until(() => world.hub.run('r-1').state === 'closed' && !world.pidOf(one.session))
})

test('a new conversation in its terminal, and the agent goes on in it: its run again, to be closed', async (t) => {
  const { world, one } = await rebooted(t)
  world.launcher()
  await until(all(world, 'cut', 'a-one'))
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.agent('a-one').run === 'r-1')
  const pid = world.pidOf(one.session)
  const cleared = randomUUID()
  world.change(pid, { sessionId: cleared })
  await until(() => world.hub.run('r-1').state === 'closed')
  world.hub.know({ agent_id: 'a-one', session: cleared })
  await until(() => world.hub.agent('a-one')?.run === 'r-1' && world.hub.run('r-1').state === 'open')
  world.hub.ask({ run: 'r-1', do: 'stop' })
  await until(() => world.hub.run('r-1').state === 'closed' && !world.pidOf(cleared))
})

test('a CLI that takes its time to end is waited for, and the hub is not asked without a pause', async (t) => {
  const { world, one } = await rebooted(t)
  world.launcher()
  await until(all(world, 'cut', 'a-one'))
  world.behave({ ends_after: 1500 })
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.agent('a-one').run === 'r-1')
  const { polls } = world.hub
  world.hub.ask({ run: 'r-1', do: 'stop' })
  await until(() => world.hub.run('r-1').state === 'closed')
  assert.ok(!world.pidOf(one.session))
  assert.ok(world.hub.polls - polls <= 20, `${world.hub.polls - polls} polls`)
})

test('nothing can be written: nothing is opened, it is said once, and done when it can be', async (t) => {
  const { world } = await rebooted(t)
  const { log } = world.launcher()
  await until(all(world, 'cut', 'a-one'))
  rmSync(world.home.path('runs.json'), { force: true })
  mkdirSync(join(world.home.path('runs.json'), 'x'), { recursive: true })
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(() => log.some((line) => line.startsWith('not written')))
  await sleep(300)
  assert.equal(world.opened().length, 0)
  rmSync(world.home.path('runs.json'), { recursive: true })
  await until(() => world.hub.agent('a-one').run === 'r-1')
  assert.equal(world.opened().length, 1)
})

test('what came with a list is as old as the list, however long the look at it takes', async (t) => {
  const { world, one } = await rebooted(t)
  const { launcher } = world.launcher({ late: 400 })
  await until(all(world, 'cut', 'a-one'))
  const [cli] = launcher.clis
  const { sessions } = cli
  cli.sessions = async () => {
    await sleep(600)
    return sessions.call(cli)
  }
  world.hub.know({ agent_id: 'a-one', session: one.session })
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.run('r-1')?.error === 'EXPIRED')
  assert.equal(world.opened().length, 0)
})

test('a call of a program with the same conversation is nobody who sits there', async (t) => {
  const { world, one } = await rebooted(t)
  world.launcher()
  await until(all(world, 'cut', 'a-one'))
  const call = await world.openByHand('shop', one.session, 'sdk-cli')
  await sleep(300)
  assert.equal(world.hub.agent('a-one').state, 'cut', 'not back for that')
  world.hub.ask({ run: 'r-0', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.run('r-0')?.error === 'ALREADY_OPEN')
  await call.kill('SIGTERM')
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.agent('a-one').run === 'r-1')
  for (const entry of ['sdk-cli', 'something-new']) {
    const other = await world.openByHand('shop', one.session, entry)
    await sleep(500)
    await other.kill('SIGTERM')
  }
  assert.equal(world.hub.run('r-1').state, 'open')
  assert.equal(world.opened().length, 1)
})

test('what its user exports reaches the agent, also what is new since the first one was opened, and nobody can read it', async (t) => {
  const { world, one, two } = await rebooted(t)
  world.exports({ PROJECT: 'first value;', GONE: 'x' })
  const first = world.launcher()
  await until(all(world, 'cut', 'a-one', 'a-two'))
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.agent('a-one').run === 'r-1')
  await first.end()
  world.exports({ PROJECT: 'second "value"' })
  world.launcher()
  world.hub.ask({ run: 'r-2', do: 'resume', agent_id: 'a-two' })
  await until(() => world.hub.agent('a-two')?.run === 'r-2')
  const env = (/** @type {{session: string}} */ which) => world.opened().find((call) => call.args.includes(which.session)).env
  assert.deepEqual([env(one).PROJECT, env(two).PROJECT], ['first value;', 'second "value"'])
  assert.equal(env(two).TERM, 'tmux-256color')
  for (const name of readdirSync(world.home.folder)) assert.ok(!readFileSync(world.home.path(name), 'utf8').includes('value"'), name)
})

test('a hub that answers at once, whatever it is asked, is not asked without a pause', async (t) => {
  const world = await World.make(t)
  const { session } = await world.openByHand('shop')
  world.hub.know({ agent_id: 'a-one', session })
  world.hub.oddMark = true
  const { log } = world.launcher({ between: 200 })
  await until(all(world, 'open', 'a-one'))
  world.hub.ask({ run: 'not an id!', do: 'resume', agent_id: 'a-one' })
  const { polls } = world.hub
  await sleep(1000)
  assert.ok(world.hub.polls - polls <= 6, `${world.hub.polls - polls} polls in a second`)
  // Its reports are not taken: said once, and not for each.
  world.hub.noReports = true
  world.change((await world.sessions())[0].pid, { status: 'waiting', waitingFor: 'input needed' })
  await until(() => log.some((line) => line === 'report: BAD_STATE'))
  await sleep(600)
  assert.equal(log.filter((line) => line.startsWith('report:')).length, 1)
})

test('broken off in the middle of a start: looked at, never done again', async (t) => {
  const { world, one } = await rebooted(t)
  const first = world.launcher()
  await until(all(world, 'cut', 'a-one', 'a-two'))
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(all(world, 'open', 'a-one'))
  await first.end()
  // As the file stands between the two: one that did open, one that did not.
  const came = Date.now()
  writeFileSync(world.home.path('runs.json'), JSON.stringify({
    'r-1': { run: 'r-1', do: 'resume', agent_id: 'a-one', state: 'starting', came }, 'r-2': { run: 'r-2', do: 'resume', agent_id: 'a-two', state: 'starting', came }
  }))
  world.hub.reports = []
  world.hub.ask({ run: 'r-2', do: 'resume', agent_id: 'a-two' })
  world.launcher()
  await until(() => world.hub.run('r-1')?.state === 'open' && world.hub.run('r-2')?.state === 'unknown')
  assert.equal(world.hub.run('r-2').error, 'CANNOT_TELL')
  assert.equal(world.opened().length, 1)
  world.hub.ask({ run: 'r-1', do: 'stop' })
  await until(() => world.hub.run('r-1').state === 'closed' && !world.pidOf(one.session))
})

test('the hub is away, does not know it, or is none: nothing closes, and all goes on after', async (t) => {
  const { world } = await rebooted(t)
  const { launcher, done } = world.launcher()
  await until(all(world, 'cut', 'a-one'))
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.agent('a-one').run === 'r-1')
  for (const instead of [{ status: 503 }, { status: 401, error: { code: 'LAUNCHER_UNKNOWN' } }, { status: 404 }, { status: 409, error: { code: 'LAUNCHER_TOO_OLD' } }]) {
    world.hub.refuse(instead)
    await until(() => existsSync(world.home.path('trouble.json')), 'trouble noted')
    await launcher.look()
    assert.equal(launcher.agents['a-one'].state, 'open')
    world.hub.instead = null
    world.hub.reports = []
    await until(() => world.hub.agent('a-one')?.run === 'r-1', 'all told again', 15_000)
    await until(() => !existsSync(world.home.path('trouble.json')))
  }
  // Gone from the list: not told any more, and not closed.
  world.hub.know()
  await until(() => world.hub.report.agents.length === 0)
  assert.equal(world.hub.run('r-1').state, 'open')
  assert.equal(await Promise.race([done, sleep(50, 'works')]), 'works')
})

for (const close of [true, false]) {
  test(`revoked, and what it opened ${close ? 'goes' : 'stays'}`, async (t) => {
    const { world, one } = await rebooted(t)
    const byHand = await world.openByHand('by-hand')
    world.hub.know({ agent_id: 'a-one', session: one.session }, { agent_id: 'a-hand', session: byHand.session })
    const { done } = world.launcher()
    await until(all(world, 'cut', 'a-one'))
    world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
    await until(() => world.hub.agent('a-one').run === 'r-1')
    world.hub.refuse({ status: 401, error: { code: 'LAUNCHER_REVOKED', close } })
    assert.equal(await done, 'revoked')
    const { polls } = world.hub
    assert.equal(!world.pidOf(one.session), close)
    assert.ok(existsSync(world.file(byHand.pid)))
    await sleep(200)
    assert.equal(world.hub.polls, polls, 'asked on')
  })
}

test('revoked while tmux says nothing: not noted as done, and closed at the next start', async (t) => {
  const { world, one } = await rebooted(t)
  const { launcher, done } = world.launcher()
  await until(all(world, 'cut', 'a-one'))
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.agent('a-one').run === 'r-1')
  launcher.place = Object.assign(Object.create(launcher.place), { list: async () => { throw new Error('odd') } })
  world.hub.refuse({ status: 401, error: { code: 'LAUNCHER_REVOKED', close: true } })
  assert.equal(await done, 'revoked')
  const noted = () => JSON.parse(readFileSync(world.home.path('revoked.json'), 'utf8')).done
  assert.ok(world.pidOf(one.session) && !noted())
  const next = world.launcher()
  await next.end()
  assert.equal(await next.launcher.closeAll(), true)
  assert.ok(!world.pidOf(one.session) && noted())
})
