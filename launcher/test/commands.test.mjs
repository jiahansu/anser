/** The program itself, as its user and the service start it. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Home } from '../lib/home.mjs'
import { pair } from '../lib/pair.mjs'
import { tmux, until, World } from './played/world.mjs'

const PROGRAM = fileURLToPath(new URL('../anser-launcher.mjs', import.meta.url))

/** @param {World} world @param {string[]} args @param {string} [input] */
function command(world, args, input) {
  // Nothing of whoever runs the tests is looked at.
  const env = { ...process.env, HOME: world.folder, USERPROFILE: world.folder, ANSER_LAUNCHER_HOME: join(world.folder, 'l'), CLAUDE_CONFIG_DIR: world.claudeHome, PATH: [world.bin(), dirname(process.execPath), process.env.PATH].join(process.platform === 'win32' ? ';' : ':') }
  const child = spawn(process.execPath, [PROGRAM, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => (out += part))
  child.stdin.end(input)
  return { child, out: () => out, done: new Promise((done) => child.once('close', done)) }
}

test('let in with the connect code: shown what to press, told whose agents may come, and at work at once', async (t) => {
  const world = await World.make(t)
  rmSync(world.home.folder, { recursive: true })
  const { session } = await world.openByHand('shop')
  world.hub.know({ agent_id: 'a-one', session })
  let asked = 0
  world.hub.pairing = () => (asked++ ? { status: 'active', account: 'someone@example.com' } : { status: 'pending' })
  world.atEnd(() => command(world, ['stop']).done)
  const wrong = command(world, ['setup', world.hub.address], 'cc_wrong\n')
  assert.equal(await wrong.done, 1)
  assert.match(wrong.out(), /Not let in: CONNECT_CODE_INVALID/)
  const { out, done } = command(world, ['setup', `${world.hub.address}/`], 'cc_right\n')
  assert.equal(await done, 0, out())
  assert.match(out(), /Approval code: ABC-DEF[^]*It runs\.[^]*someone@example\.com on http:\/\/127\.0\.0\.1:\d+ can open agents on this computer[^]*a-one +open /)
  assert.match(out(), /does not start by itself/, 'nobody was asked')
  assert.equal(world.hub.key, world.home.key())
  assert.ok(!out().includes(world.home.key()) && !out().includes('cc_right'))
  assert.deepEqual(Object.keys(world.hub.paired).sort(), ['computer', 'connect_code', 'protocol', 'system', 'version'])
  await until(() => world.hub.agent('a-one')?.state === 'open')
  const again = command(world, ['start'])
  await again.done
  assert.match(again.out(), /runs already/)
  const doctor = command(world, ['doctor'])
  await doctor.done
  assert.match(doctor.out(), /ok +let in[^]*ok +runs\nMISSING starts when you sign in[^]*ok +the hub answers: active/)
  assert.equal(await command(world, ['stop']).done, 0)
  assert.ok(existsSync(world.home.path('stopped.json')))
  const last = command(world, ['uninstall', '--yes'])
  await last.done
  assert.match(last.out(), /Removed/)
  assert.ok(world.hub.left && !existsSync(world.home.folder))
})

test('what is set here, and what is not understood changes nothing', async (t) => {
  const world = await World.make(t)
  const ran = async (/** @type {string[]} */ ...args) => {
    const one = command(world, args)
    return [await one.done, one.out()]
  }
  assert.equal((await ran('set', 'resume', 'no'))[0], 0)
  assert.equal((await ran('set', 'new', 'folders'))[0], 0)
  assert.equal((await ran('set', 'remote-control', 'off'))[0], 0)
  assert.equal((await ran('set', 'skipped-permissions', 'on'))[0], 0)
  assert.equal((await ran('allow', world.project('works')))[0], 0)
  assert.equal((await ran('allow', world.project('works')))[0], 0)
  assert.equal((await ran('allow', join(world.folder, 'none')))[0], 1)
  const { resume, new: fresh, remote_control, clis, folders } = world.home.settings()
  assert.deepEqual([resume, fresh, remote_control, clis['claude-code'].skipped_permissions, folders], ['no', 'folders', false, 'allowed', [{ path: join(world.folder, 'works') }]])
  for (const args of [[], ['dance'], ['setup'], ['toString'], ['set', 'resume', 'all'], ['set', 'constructor', 'x'], ['set', 'resume'], ['autostart', 'maybe'], ['status', '--odd']]) assert.equal((await ran(...args))[0], 2, args.join(' '))
  assert.deepEqual(world.home.settings().resume, 'no')
  assert.equal((await ran('disallow', join(world.folder, 'works')))[0], 0)
  assert.deepEqual(world.home.settings().folders, [])
  assert.equal((await ran('setup', 'http://hub.example.com'))[0], 1)
  new Home('https://hub.example.com').keep(world.home.settings())
  const [code, out] = await ran('status')
  assert.equal(code, 1)
  assert.match(out, /--hub http:\/\/127[^]*--hub https:\/\/hub\.example\.com|--hub https:\/\/hub\.example\.com[^]*--hub http:\/\/127/)
  assert.equal((await ran('status', '--hub', world.hub.address))[0], 0)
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
  const first = command(world, ['run'])
  await until(() => world.hub.agent('a-one')?.state === 'open', undefined, 20_000)
  const second = command(world, ['run'])
  assert.equal(await second.done, 1)
  assert.match(second.out(), /runs already/)
  const status = command(world, ['status', '--json'])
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

test('its folder taken away by hand: it ends, and makes nothing again', async (t) => {
  const world = await World.make(t)
  const { done } = world.launcher()
  await until(() => world.hub.report)
  rmSync(world.home.folder, { recursive: true })
  assert.equal(await done, 'stopped')
  assert.ok(!existsSync(world.home.folder))
})
