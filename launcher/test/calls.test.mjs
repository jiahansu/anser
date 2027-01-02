import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync, closeSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Calls, isCall } from '../lib/calls.mjs'
import { until, World } from './played/world.mjs'

const CALL = 'toolu_01AbCdEfGhIjKlMnOpQrStUv'
const line = (/** @type {string} */ call, more = '') => `${JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: call, name: 'mcp__anser__wait_for_messages', input: {} }] }, more })}\n`
/** What others may have of it: pasted, told of in a log, or the answer to it. */
const spoken = (/** @type {string} */ call) => `${JSON.stringify({ type: 'user', message: { content: `it was ${line(call)}` } })}\n${JSON.stringify({ type: 'user', message: { content: [{ tool_use_id: call, type: 'tool_result', content: call }] } })}\n`

/** @param {import('node:test').TestContext} t */
function folder(t) {
  const path = mkdtempSync(join(tmpdir(), 'anser-'))
  t.after(() => rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }))
  return path
}
/** One conversation for each file, by its name. @param {string} path @param {string[]} names */
const files = (path, ...names) => names.map((name) => ({ files: [join(path, name)], is: name }))

test('in the one conversation that made the call, and not where somebody speaks of it', async (t) => {
  const path = folder(t)
  writeFileSync(join(path, 'one'), `${'{"type":"user"}\n'.repeat(1000)}${line(CALL)}${'{"type":"user"}\n'.repeat(1000)}`)
  writeFileSync(join(path, 'private'), spoken(CALL))
  const calls = new Calls()
  assert.deepEqual([...(await calls.find(files(path, 'one', 'private', 'nothing yet'), [CALL, 'toolu_otherother']))], [[CALL, 'one']])
  assert.equal((await calls.find(files(path, 'private'), [CALL])).size, 0)
  // A copy of it that goes on by itself: which of them it is nobody can tell.
  writeFileSync(join(path, 'copy'), line(CALL))
  assert.equal((await calls.find(files(path, 'one', 'copy'), [CALL])).size, 0)
  for (const odd of ['', 'toolu_', `${CALL} `, 'toolu_a"b"c"d"e', 7, null]) assert.ok(!isCall(odd))
})

test('one that cannot be read may be a second one: nothing is said', async (t) => {
  const path = folder(t)
  writeFileSync(join(path, 'one'), line(CALL))
  mkdirSync(join(path, 'odd'))
  await assert.rejects(new Calls().find(files(path, 'one', 'odd'), [CALL]))
})

test('of a very large file only the end is read, and then what is new', async (t) => {
  const path = folder(t)
  const large = join(path, 'large')
  const file = openSync(large, 'w')
  writeSync(file, line('toolu_farfarfaraway'))
  ftruncateSync(file, 400 * 1024 * 1024)
  closeSync(file)
  const calls = new Calls()
  const began = performance.now()
  assert.equal((await calls.find(files(path, 'large'), ['toolu_farfarfaraway', CALL])).size, 0)
  assert.ok(performance.now() - began < 2000, 'not all of it')
  appendFileSync(large, line(CALL))
  assert.equal((await calls.find(files(path, 'large'), [CALL])).get(CALL), 'large')
})

test('while it is written: half an id is none, and is found when the rest is there, wherever it is cut', async (t) => {
  const path = folder(t)
  const whole = line(CALL)
  const at = whole.indexOf(CALL)
  for (const cut of [at - 3, at + 1, at + 9, at + CALL.length, whole.length - 1]) {
    const name = `cut-${cut}`
    // The end of a piece of a megabyte falls into it too.
    writeFileSync(join(path, name), 'x'.repeat(1024 * 1024 - at - 5) + whole.slice(0, cut))
    const calls = new Calls()
    assert.equal((await calls.find(files(path, name), [CALL])).size, cut > at + CALL.length ? 1 : 0)
    appendFileSync(join(path, name), whole.slice(cut))
    assert.equal((await calls.find(files(path, name), [CALL])).get(CALL), name)
  }
})

/** Everything that the launcher has put down. @param {World} world */
const kept = (world) => readdirSync(world.home.folder, { recursive: true }).map((name) => world.home.path(String(name))).filter((path) => statSync(path).isFile()).map((path) => readFileSync(path, 'utf8')).join('\n')
const hash = (/** @type {string} */ session) => createHash('sha256').update(`claude-code:${session}`).digest('hex')
const conversation = (/** @type {World} */ world, /** @type {string} */ session) => join(world.claudeHome, 'projects', 'p', `${session}.jsonl`)

/** An agent whose user has typed `/clear`, and a private conversation beside it. @param {import('node:test').TestContext} t */
async function cleared(t) {
  const world = await World.make(t)
  const agent = await world.openByHand('shop')
  const secret = await world.openByHand('secret-plans')
  world.hub.know({ agent_id: 'a-one', session: agent.session })
  const { log, launcher } = world.launcher()
  await until(() => world.hub.agent('a-one')?.state === 'open')
  const now = '11111111-2222-4333-8444-555555555555'
  writeFileSync(conversation(world, now), '{}\n')
  world.change(agent.pid, { sessionId: now })
  await until(() => world.hub.agent('a-one')?.state === 'closed')
  world.hub.bodies = []
  let searches = 0
  const cli = launcher.clis.find((one) => 'whoCalled' in one)
  const { whoCalled } = cli
  cli.whoCalled = (calls) => {
    searches += 1
    return whoCalled.call(cli, calls)
  }
  const silent = () => {
    for (const word of [secret.session, hash(secret.session), now, 'secret-plans', 'made of gold']) for (const [where, text] of Object.entries({ hub: world.hub.bodies.join('\n'), files: kept(world), log: log.join('\n') })) assert.ok(!text.includes(word), `${where}: ${word}`)
  }
  return { world, secret, now, silent, searches: () => searches }
}

test('cleared: found by the call that the hub names, told once by a hash, and open again', async (t) => {
  const { world, now, silent, secret, searches } = await cleared(t)
  appendFileSync(conversation(world, secret.session), `{"text":"made of gold"}\n${spoken(CALL)}`)
  await sleep(500)
  assert.equal(searches(), 0, 'nobody has asked for anything')
  // The hub asks first, and the call is written down a moment later.
  world.hub.seek({ agent_id: 'a-one', call: CALL })
  await until(searches)
  await sleep(300)
  silent()
  appendFileSync(conversation(world, now), line(CALL))
  const found = await until(() => world.hub.reports.find((one) => one.found)?.found)
  assert.deepEqual(found, [{ agent_id: 'a-one', call: CALL, session: hash(now) }])
  silent()
  world.hub.know({ agent_id: 'a-one', session: now })
  await until(() => world.hub.agent('a-one').state === 'open')
  assert.equal(world.hub.reports.filter((one) => one.found).length, 1)
  await until(() => world.hub.named === null)
  const before = searches()
  await sleep(1500)
  assert.equal(searches(), before, 'the hub wants nothing any more')
})

test('only in a private conversation, in none or in two: nothing is sent, written down or logged', async (t) => {
  const { world, now, silent, secret, searches } = await cleared(t)
  appendFileSync(conversation(world, secret.session), `{"text":"made of gold"}\n${spoken(CALL)}`)
  const asked = async () => {
    const before = searches()
    world.hub.seek({ agent_id: 'a-one', call: CALL }, { agent_id: 'a-one', call: 'no id' }, { agent_id: 7, call: CALL })
    await until(() => searches() > before + 1)
    await sleep(300)
    assert.ok(!world.hub.reports.some((one) => one.found))
  }
  await asked()
  silent()
  // The same conversation goes on twice.
  for (const session of [now, secret.session]) appendFileSync(conversation(world, session), line(CALL))
  await asked()
  silent()
})

test('a hub that does not take the answer, and asks for good, is not answered for good', async (t) => {
  const { world, now, searches } = await cleared(t)
  world.hub.asksForGood = true
  appendFileSync(conversation(world, now), line(CALL))
  world.hub.seek({ agent_id: 'a-one', call: CALL })
  await until(() => world.hub.reports.some((one) => one.found))
  const before = [searches(), world.hub.polls]
  await until(() => searches() > before[0] + 1)
  assert.ok(world.hub.polls - before[1] < 5, `${world.hub.polls - before[1]} polls`)
  assert.equal(world.hub.reports.filter((one) => one.found).length, 1)
})
