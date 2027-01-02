/** The program itself, as its user and the service start it. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { pair } from '../lib/pair.mjs'
import { tmux, until, World } from './played/world.mjs'

const PROGRAM = fileURLToPath(new URL('../anser-launcher.mjs', import.meta.url))

/** @param {World} world @param {string[]} args @param {string} [input] */
function command(world, args, input) {
  const env = { ...process.env, ANSER_LAUNCHER_HOME: join(world.folder, 'l'), CLAUDE_CONFIG_DIR: world.claudeHome, PATH: [dirname(process.execPath), process.env.PATH].join(process.platform === 'win32' ? ';' : ':') }
  const child = spawn(process.execPath, [PROGRAM, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => (out += part))
  child.stdin.end(input)
  return { child, out: () => out, done: new Promise((done) => child.once('close', done)) }
}

test('let in with the connect code: shown what to press, told whose agents may come', async (t) => {
  const world = await World.make(t)
  let asked = 0
  world.hub.pairing = () => (asked++ ? { status: 'active', account: 'someone@example.com' } : { status: 'pending' })
  const { out, done } = command(world, ['setup', `${world.hub.address}/`], 'cc_right\n')
  assert.equal(await done, 0, out())
  assert.match(out(), /Approval code: ABC-DEF[^]*someone@example\.com on http:\/\/127\.0\.0\.1:\d+ can open agents on this computer/)
  assert.equal(world.hub.keys[0], world.home.key())
  assert.ok(!out().includes(world.home.key()))
  assert.deepEqual(Object.keys(world.hub.paired).sort(), ['computer', 'connect_code', 'protocol', 'system', 'version'])
  const wrong = command(world, ['setup', world.hub.address], 'cc_wrong\n')
  assert.equal(await wrong.done, 1)
  assert.match(wrong.out(), /Not let in: CONNECT_CODE_INVALID/)
  for (const args of [[], ['dance', world.hub.address], ['setup'], ['toString', world.hub.address]]) assert.equal(await command(world, args).done, 2)
  assert.equal(await command(world, ['setup', 'http://hub.example.com']).done, 1)
})

test('the same key as long as it lives, a new one after that', async (t) => {
  const world = await World.make(t)
  const how = { code: 'cc_right', version: '1.0.0', show: () => {}, every: 10 }
  const key = world.home.key()
  await pair(world.home, how)
  await pair(world.home, how)
  assert.deepEqual(world.hub.keys, [key, key])
  for (const status of ['rejected', 'expired']) {
    world.hub.pairing = { status }
    await assert.rejects(pair(world.home, how), { word: status.toUpperCase() })
  }
  world.hub.pairing = { status: 'active', account: 'x' }
  assert.equal(world.home.key(), key)
  world.hub.revokedKey = key
  await pair(world.home, how)
  assert.notEqual(world.home.key(), key)
  const second = world.home.key()
  writeFileSync(world.home.path('revoked.json'), '{}')
  await pair(world.home, how)
  assert.notEqual(world.home.key(), second)
  assert.ok(!existsSync(world.home.path('revoked.json')))
})

test('at work as a service starts it: one at a time, and it goes when it is told to', async (t) => {
  const world = await World.make(t)
  const { session, pid } = await world.openByHand('shop')
  world.hub.know({ agent_id: 'a-one', session })
  world.set({ clis: { 'claude-code': { program: world.program, home: world.claudeHome } } })
  const first = command(world, ['run', world.hub.address])
  await until(() => world.hub.agent('a-one')?.state === 'open', undefined, 20_000)
  const second = command(world, ['run', world.hub.address])
  assert.equal(await second.done, 1)
  assert.match(second.out(), /runs already/)
  const status = command(world, ['status'])
  await status.done
  const said = JSON.parse(status.out())
  assert.deepEqual([said.set_up, said.revoked, said.agents[0].state], [true, false, 'open'])
  first.child.kill('SIGTERM')
  await first.done
  assert.equal(first.out(), '', 'says nothing when all is well')
  assert.ok(existsSync(world.file(pid)))
  if (process.platform !== 'win32') assert.ok(!existsSync(join(world.home.folder, 'running.lock')))
  assert.ok(!readFileSync(world.home.path('last.json'), 'utf8').includes('null'))
})

test('a session is found by its agent and by its run', { skip: !tmux && 'no tmux here' }, async (t) => {
  const world = await World.make(t)
  world.set({ tmux })
  const open = (/** @type {string} */ id) => command(world, ['open', id])
  const none = open('a-one')
  assert.equal(await none.done, 1)
  assert.match(none.out(), /a-one: not open/)
  const place = world.place()
  for (const name of ['a-one', 'r-3', 'a-oneself']) {
    assert.ok(await place.open({ name, run: name === 'a-one' ? 'r-1' : name, cwd: world.folder, command: [process.execPath, '-e', 'setInterval(() => {}, 999);'] }))
  }
  assert.deepEqual((await place.list()).map((one) => `${one.name} ${one.run}`).sort(), ['a-one r-1', 'a-oneself a-oneself', 'r-3 r-3'])
  // Without a terminal tmux does not show it, and says so: it was found.
  for (const id of ['a-one', 'r-1', 'r-3']) {
    const found = open(id)
    assert.equal(await found.done, 1)
    assert.match(found.out(), /not a terminal/, id)
  }
})
