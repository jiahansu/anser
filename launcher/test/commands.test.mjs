/** The program itself, as its user and the service start it. */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Home } from '../lib/home.mjs'
import { makeKey } from '../lib/key.mjs'
import { takePackages } from '../lib/packages.mjs'
import { pair } from '../lib/pair.mjs'
import { inSystem, powershell } from '../lib/windows.mjs'
import { typed } from './played/terminal.mjs'
import { command, commandEnv, none as nowhere, PROGRAM, tmux, until, World } from './played/world.mjs'

const windows = process.platform === 'win32'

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
  assert.match(wrong.out(), /Not let in: INVALID_CONNECT_CODE/)
  const { out, done } = command(world, ['setup', `${world.hub.address}/`], 'cc_right\n')
  assert.equal(await done, 0, out())
  assert.match(out(), /Approval code: ABC-DEF[^]*It runs\.[^]*someone@example\.com on http:\/\/127\.0\.0\.1:\d+ can open agents on this host[^]*a-one +open [^]*The installation is complete: /)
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
  for (const args of [[], ['dance'], ['setup'], ['toString'], ['set', 'resume', 'all'], ['set', 'constructor', 'x'], ['set', 'resume'], ['autostart', 'maybe'], ['set', 'skipped-permissions', 'on', 'claude'], ['set', 'skipped-permissions', 'on', 'codex'], ['status', '--odd']]) assert.equal((await ran(...args))[0], 2, args.join(' '))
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

test('allowed by the line that the page shows, and not allowed any more: each says what it has done', async (t) => {
  const world = await World.make(t)
  const ran = async (/** @type {string[]} */ ...args) => {
    const one = command(world, args)
    return [await one.done, one.out()]
  }
  const works = world.project('works')
  world.project('works/web')
  const now = () => [world.home.settings().new, ...world.home.settings().folders.map(({ path }) => path)]
  const [code, out] = await ran('allow', works)
  assert.equal(code, 0)
  assert.match(out, /may now be opened in the folders that you have allowed/)
  assert.deepEqual(now(), ['folders', works])
  for (const [folder, why] of [[join(works, 'web'), /stays allowed, for it lies in .*works\. To take that away: .* disallow/], [join(world.folder, 'wroks'), /was not allowed\. Nothing was changed/]]) {
    const [code, out] = await ran('disallow', String(folder))
    assert.equal(code, 1)
    assert.match(out, /** @type {RegExp} */ (why))
    assert.ok(out.includes(`Allowed:\n  ${works}`), out)
  }
  assert.deepEqual(now(), ['folders', works])
  // Moved to another drive, with a link in its place: taken away by either name.
  renameSync(works, join(world.folder, 'drive'))
  symlinkSync(join(world.folder, 'drive'), works, 'junction')
  const moved = world.home.settings()
  for (const name of ['works', 'drive']) {
    world.home.keep(moved)
    const [code, out] = await ran('disallow', join(world.folder, name))
    assert.equal(code, 0, out)
    assert.match(out, /No folder is allowed now/)
    assert.deepEqual(now(), ['folders'])
  }
  world.set({ new: 'no' })
  assert.match((await ran('allow', join(world.folder, 'drive')))[1], /allows no new agents. To change that: .*set new folders/)
  assert.equal(now()[0], 'no')
})

test('a new key lies beside the old one until all is answered, the same as long as it lives', async (t) => {
  const world = await World.make(t)
  const how = { code: 'cc_right', version: '1.0.0', show: () => {}, every: 10 }
  const fresh = () => readFileSync(world.home.path('key.new'), 'utf8').trim()
  const old = world.home.key()
  await pair(world.home, how)
  const key = fresh()
  await pair(world.home, how)
  assert.deepEqual(world.hub.keys, [key, key])
  for (const status of ['rejected', 'expired']) {
    world.hub.pairing = { status }
    await assert.rejects(pair(world.home, how), { word: status.toUpperCase() })
  }
  world.hub.pairing = { status: 'active', account: 'x' }
  assert.equal(fresh(), key)
  world.hub.revokedKey = key
  await pair(world.home, how)
  assert.notEqual(fresh(), key)
  assert.equal(world.home.key(), old)
  writeFileSync(world.home.path('revoked.json'), '{}')
  const last = fresh()
  world.home.takeKey()
  assert.equal(world.home.key(), last)
  assert.ok(!existsSync(world.home.path('revoked.json')) && !existsSync(world.home.path('key.new')))
})

test('at work as a service starts it: one at a time, and it goes when it is told to', async (t) => {
  const world = await World.make(t)
  const { session, pid } = await world.openByHand('shop')
  world.hub.know({ agent_id: 'a-one', session })
  world.set({ clis: { 'claude-code': { program: world.program, home: world.claudeHome } } })
  // Left by a power cut, and its number is one of the system's by now: of another account, which tells us little.
  writeFileSync(world.home.path('running.lock'), JSON.stringify({ pid: process.platform === 'win32' ? 4 : 1, start: Date.now() - 400 * 24 * 3600_000, version: '1.0.0' }))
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

test('a session is found by its agent and by its run', { skip: nowhere }, async (t) => {
  const world = await World.make(t)
  if (tmux) world.set({ tmux })
  const open = (/** @type {string} */ id) => command(world, ['open', id])
  const none = open('a-one')
  assert.equal(await none.done, 1)
  assert.match(none.out(), /a-one: not open/)
  const place = world.place()
  for (const name of ['a-one', 'r-3', 'a-oneself']) {
    assert.ok(await place.open({ name, run: name === 'a-one' ? 'r-1' : name, cwd: world.folder, command: [process.execPath, '-e', 'setInterval(() => {}, 999);'] }))
  }
  assert.deepEqual((await place.list()).map((one) => `${one.name} ${one.run}`).sort(), ['a-one r-1', 'a-oneself a-oneself', 'r-3 r-3'])
  // Without a terminal it is not shown, and that is said: it was found.
  for (const id of ['a-one', 'r-1', 'r-3']) {
    const found = open(id)
    assert.equal(await found.done, 1)
    assert.match(found.out(), /not a terminal|Only in a terminal/, id)
  }
})

test('an agent is looked at and typed to in the terminal of its user, and goes on when they leave', { skip: nowhere }, async (t) => {
  const world = await World.make(t)
  if (tmux) world.set({ tmux })
  const place = world.place()
  const script = "process.stdin.on('data', (text) => console.log(`got <${String(text).trim()}> at ${size()}`)); const size = () => { process.stdout._refreshSize(); return process.stdout.columns }; console.log('\\x1b[31mred\\x1b[0m and 中文')"
  const { pid, pane } = await place.open({ name: 'a-one', run: 'r-1', cwd: world.folder, command: [process.execPath, '-e', script] })
  await until(() => place.screen(pane).then((text) => text.includes('中文')), 'its first line')
  const at = typed(world, ['open', 'a-one'])
  await at.sees(/red and 中文/)
  at.type('hello')
  await at.sees(/got <hello> at 300/)
  at.press('C-b')
  at.keys('d')
  await at.sees(/exit 0/)
  process.kill(pid, 0)
  assert.match(await place.screen(pane), /got <hello>/)
  // Once more, and it ends meanwhile.
  const again = typed(world, ['open', 'r-1'])
  await again.sees(/got <hello>/)
  await place.close(pane)
  await again.sees(/exit \d/)
  assert.deepEqual(await place.list(), [])
})

test('its folder taken away by hand: it ends, and makes nothing again', async (t) => {
  const world = await World.make(t)
  const { done } = world.launcher()
  await until(() => world.hub.report)
  rmSync(world.home.folder, { recursive: true })
  assert.equal(await done, 'stopped')
  assert.ok(!existsSync(world.home.folder))
})

const atTerminal = { skip: nowhere }

for (const [key, where] of [['C-c', 'the last question'], ['C-d', 'the last question'], ['C-c', 'the account'], ['C-c', 'the wait for the press']]) {
  test(`broken off with ${key} at ${where}: no answer, and nothing is left`, atTerminal, async (t) => {
    const world = await World.make(t)
    rmSync(world.home.folder, { recursive: true })
    world.hub.pairing = { status: where === 'the wait for the press' ? 'pending' : 'active', account: 'someone@example.com' }
    const at = typed(world, ['setup', world.hub.address])
    await at.sees(/Connect code/)
    at.type('cc_right')
    await at.sees(/Waiting \.\.\./)
    if (where !== 'the wait for the press') await at.sees(/Is that right\?/)
    if (where === 'the last question') {
      at.type('y')
      await at.sees(/Enter key for 1:/)
    }
    at.press(key)
    await at.sees(/exit 130/)
    assert.match(at.screen(), /not let in, and nothing starts here/)
    assert.ok(!existsSync(world.home.folder) && world.hub.left)
  })
}

test('set up once more: no code, what was set stays, and breaking off changes nothing', atTerminal, async (t) => {
  const world = await World.make(t)
  world.hub.pairing = { status: 'active', account: 'someone@example.com' }
  world.atEnd(() => command(world, ['stop']).done)
  world.set({ new: 'no', remote_control: false, clis: { 'claude-code': { program: world.program, home: world.claudeHome, skipped_permissions: 'allowed' } } })
  const was = [readFileSync(world.home.path('config.json'), 'utf8'), world.home.key()]
  for (const key of ['C-c', 'C-d']) {
    const off = typed(world, ['setup', world.hub.address])
    await off.sees(/Enter key for 2:/)
    off.press(key)
    await off.sees(/exit 130/)
    assert.match(off.screen(), /Nothing was changed/)
    assert.deepEqual([readFileSync(world.home.path('config.json'), 'utf8'), world.home.key()], was)
  }
  assert.ok(!world.hub.left && !world.hub.paired)
  const kept = () => {
    const { new: fresh, remote_control, clis } = world.home.settings()
    return [fresh, remote_control, clis['claude-code'].skipped_permissions, world.home.key()]
  }
  const same = kept()
  const at = typed(world, ['setup', world.hub.address])
  await at.sees(/Enter key for 2:/)
  at.type('')
  // Not asked where nothing could start it, as in a container.
  await at.sees(/Start the launcher whenever|exit 0/)
  if (!/exit 0/.test(at.screen())) at.type('')
  await at.sees(/exit 0/)
  assert.deepEqual(kept(), same)
  // Nobody there to be asked.
  for (const more of [[], ['--yes']]) {
    const silent = command(world, ['setup', world.hub.address, ...more])
    // With `--yes` a first setup would have it start at the sign-in; this one has not, and keeps that.
    assert.equal(await silent.done, 0, silent.out())
    assert.match(silent.out(), /does not start by itself/)
    assert.deepEqual(kept(), same)
  }
})

test('not taken by the hub any more: broken off, all stays as it was; and for the moment only, no code is asked for', atTerminal, async (t) => {
  const world = await World.make(t)
  const works = world.project('works')
  world.set({ new: 'folders', folders: [{ path: works }], account: 'someone@example.com' })
  writeFileSync(world.home.path('seen.json'), '{}')
  const key = world.home.key()
  const all = () => Object.fromEntries(readdirSync(world.home.folder).filter((name) => name !== 'secret.json').map((name) => [name, readFileSync(world.home.path(name), 'utf8')]))
  const was = all()
  for (const code of ['OWNER_INACTIVE', 'USER_NOT_ACTIVE', 'LAUNCHER_TOO_OLD', 'NO_LAUNCHERS_HERE']) {
    world.hub.says = { [key]: { status: 403, error: { code } } }
    const one = command(world, ['setup', world.hub.address])
    assert.equal(await one.done, 1)
    assert.match(one.out(), new RegExp(`Not let in: ${code}\\. .*`))
    assert.deepEqual(all(), was, code)
  }
  world.hub.says = { [key]: { status: 403, error: { code: 'RATE_LIMITED' } } }
  const late = command(world, ['setup', world.hub.address])
  assert.equal(await late.done, 1)
  assert.match(late.out(), /Not let in: RATE_LIMITED\. Wait a while, then run this again\./, 'nothing here tries again')
  for (const code of ['LAUNCHER_UNKNOWN', 'LAUNCHER_REVOKED']) {
    world.hub.says = { [key]: { status: 401, error: { code } } }
    const off = typed(world, ['setup', world.hub.address])
    await off.sees(/Connect code/)
    off.press('C-c')
    await off.sees(/exit 130/)
    assert.match(off.screen(), /Nothing was changed/)
    assert.deepEqual(all(), was, code)
    // Let in anew, and then it is the account of somebody else: the new key goes, the old one stays.
    world.hub.left = false
    world.hub.pairing = { status: 'active', account: 'stranger@example.com' }
    const no = typed(world, ['setup', world.hub.address])
    await no.sees(/Connect code/)
    no.type('cc_right')
    await no.sees(/stranger@example\.com on .* Is that right\?/)
    no.type('')
    await no.sees(/exit 0/)
    assert.match(no.screen(), /Nothing was changed/)
    assert.deepEqual(all(), was, code)
    assert.ok(world.hub.left && world.hub.forgot !== key)
  }
})

test('the window is closed after the press on the page: the next setup asks whose account it is, and for no code', atTerminal, async (t) => {
  const world = await World.make(t)
  rmSync(world.home.folder, { recursive: true })
  world.atEnd(() => command(world, ['stop', '--hub', world.hub.address]).done)
  world.hub.pairing = { status: 'active', account: 'stranger@example.com' }
  const first = typed(world, ['setup', world.hub.address])
  await first.sees(/Connect code/)
  first.type('cc_right')
  await first.sees(/Is that right\?/)
  await first.close()
  await sleep(500)
  const status = command(world, ['status'])
  assert.equal(await status.done, 1)
  assert.match(status.out(), /Not set up/)
  // The end of its input may come before the end of its terminal: that is a setup broken off, as with Ctrl-D.
  if (!existsSync(world.home.path('key.new'))) return assert.ok(world.hub.left && !existsSync(world.home.folder))
  const key = readFileSync(world.home.path('key.new'), 'utf8').trim()
  const next = typed(world, ['setup', world.hub.address])
  await next.sees(/stranger@example\.com on .* Is that right\?/)
  assert.doesNotMatch(next.screen(), /Connect code|it stays as it is set/)
  next.type('y')
  await next.sees(/Enter key for 1:/)
  next.type('')
  await next.sees(/Path of a folder, such as/)
  next.type('')
  await next.sees(/whenever you sign in to this host\? \[y\/n, the Enter key means y\]|exit 0/)
  if (!/exit 0/.test(next.screen())) next.type('n')
  await next.sees(/exit 0/)
  assert.equal(world.home.key(), key)
  assert.ok(!existsSync(world.home.path('key.new')))
})

test('behind a proxy: that is the way to the hub, and one that nobody understands is named', { skip: !('setGlobalProxyFromEnv' in http) && 'this Node.js goes by none' }, async (t) => {
  const world = await World.make(t)
  let calls = 0
  const proxy = createServer((socket) => {
    calls += 1
    socket.on('error', () => {}).destroy()
  })
  await new Promise((done) => proxy.listen(0, '127.0.0.1', () => done(undefined)))
  t.after(() => proxy.close())
  const { port } = /** @type {import('node:net').AddressInfo} */ (proxy.address())
  const one = command(world, ['setup', world.hub.address], '', { HTTP_PROXY: `http://127.0.0.1:${port}`, NO_PROXY: '', no_proxy: '' })
  assert.equal(await one.done, 1)
  assert.match(one.out(), /NO_CONNECTION/)
  assert.ok(calls)
  const odd = command(world, ['status'], '', { HTTPS_PROXY: 'http://u:p%1@proxy:1' })
  assert.equal(await odd.done, 0)
  assert.match(odd.out(), /is not understood, and not used/)
})

test('a key that nobody let in, left beside one that is taken again, never takes its place', async (t) => {
  const world = await World.make(t)
  world.set({ account: 'someone@example.com' })
  world.hub.pairing = { status: 'active', account: 'someone@example.com' }
  const key = world.home.key()
  const other = makeKey()
  writeFileSync(world.home.path('key.new'), `${other}\n`)
  world.hub.says = { [other]: { status: 401, error: { code: 'LAUNCHER_UNKNOWN' } } }
  world.atEnd(() => command(world, ['stop']).done)
  const setup = command(world, ['setup', world.hub.address, '--yes'])
  assert.equal(await setup.done, 0, setup.out())
  assert.equal(world.home.key(), key)
  assert.ok(!existsSync(world.home.path('key.new')))
  await until(() => world.hub.report)
})

test('at the end of the setup: connected only when the hub answers the launcher itself, and why not', async (t) => {
  const world = await World.make(t)
  world.atEnd(() => command(world, ['stop']).done)
  world.hub.pairing = () => {
    world.hub.instead = { status: 403, error: { code: 'OWNER_INACTIVE' } }
    return { status: 'active', account: 'someone@example.com' }
  }
  const { out, done } = command(world, ['setup', world.hub.address, '--yes'])
  assert.equal(await done, 0, out())
  assert.match(out(), /this host is not connected to http\S+ yet: see below\.\n +- The hub does not take it: OWNER_INACTIVE\. .*\n +- To see how it is:\n +\S.* doctor\n/)
  assert.doesNotMatch(out(), /is complete|is connected|close this terminal/)
})

test('a later setup: what was noted of the hub before is no news, and a list of before is no answer', async (t) => {
  const world = await World.make(t)
  const before = world.launcher()
  await until(() => world.hub.report && existsSync(world.home.path('list.json')))
  await before.end()
  world.atEnd(() => command(world, ['stop']).done)
  world.hub.pairing = { status: 'active', account: 'someone@example.com' }
  // As the real one: longer than the setup waits.
  world.hub.holds = 45_000
  writeFileSync(world.home.path('trouble.json'), JSON.stringify({ at: 1, word: 'RESTARTING' }))
  const good = command(world, ['setup', world.hub.address, '--yes'])
  assert.equal(await good.done, 0, good.out())
  assert.match(good.out(), /The installation is complete: this host is connected/)
  assert.ok(!existsSync(world.home.path('trouble.json')))
  const doctor = command(world, ['doctor'])
  await doctor.done
  assert.match(doctor.out(), /ok +the launcher reaches the hub\n/)

  world.hub.pairing = () => {
    world.hub.silent = true
    return { status: 'active', account: 'someone@example.com' }
  }
  const bad = command(world, ['setup', world.hub.address, '--yes'])
  assert.equal(await bad.done, 0, bad.out())
  assert.match(bad.out(), /this host is not connected to http\S+ yet: see below\.\n +- The hub has not answered it yet\.\n +- To see how it is:\n +\S.* doctor\n/)
  const again = command(world, ['doctor'])
  assert.equal(await again.done, 1)
  assert.match(again.out(), /MISSING +the launcher reaches the hub\n +The hub has not answered it yet\.\n/)
})

test('what an earlier launcher has noted of the hub is gone with the first answer', async (t) => {
  const world = await World.make(t)
  writeFileSync(world.home.path('trouble.json'), JSON.stringify({ at: 1, word: 'RESTARTING' }))
  world.launcher()
  await until(() => world.hub.polls && !existsSync(world.home.path('trouble.json')))
})

test('in WSL nobody is told to close the terminal', async (t) => {
  const world = await World.make(t)
  world.hub.pairing = { status: 'active', account: 'someone@example.com' }
  world.atEnd(() => command(world, ['stop']).done)
  for (const [WSL_DISTRO_NAME, what] of /** @type {const} */ ([['Ubuntu', /is complete: .*\. Keep one window of WSL open/], ['', /is complete: .*\. You can close this terminal\./]])) {
    const { out, done } = command(world, ['setup', world.hub.address, '--yes'], '', { WSL_DISTRO_NAME })
    assert.equal(await done, 0, out())
    assert.match(out(), what)
    assert.equal(/close this terminal/.test(out()), !WSL_DISTRO_NAME)
  }
})

test('what is typed before it is asked stands before what is typed then', atTerminal, async (t) => {
  const world = await World.make(t)
  rmSync(world.home.folder, { recursive: true })
  world.atEnd(() => command(world, ['stop', '--hub', world.hub.address]).done)
  let pressed = false
  world.hub.pairing = () => (pressed ? { status: 'active', account: 'someone@example.com' } : { status: 'pending' })
  const at = typed(world, ['setup', world.hub.address])
  await at.sees(/Connect code/)
  at.type('cc_right')
  await at.sees(/Approval code: ABC-DEF/)
  at.keys('y')
  await at.sees(/^y$/m)
  pressed = true
  await at.sees(/Is that right\?.*y$/m)
  at.type('es')
  await at.sees(/Enter key for 1:|Please type y/)
  assert.doesNotMatch(at.screen(), /Please type y/)
  at.press('C-c')
  await at.sees(/exit 130/)
})

test('an address that is none leaves nothing that is in the way later', async (t) => {
  const world = await World.make(t)
  const one = command(world, ['setup', 'http://127.0.0.1:9'], 'cc_right\n')
  assert.equal(await one.done, 1)
  assert.match(one.out(), /NO_CONNECTION/)
  assert.equal(await command(world, ['status']).done, 0)
  for (const odd of ['hub.example.com', 'hub.example.com:8443', 'http://hub.example.com', '']) {
    const two = command(world, ['setup', odd])
    assert.equal(await two.done, 1, odd)
    assert.match(two.out(), /begins with https:\/\//, odd)
  }
})

test('Enter at each question of a later setup changes nothing, whatever is open', atTerminal, async (t) => {
  const world = await World.make(t)
  world.atEnd(() => command(world, ['stop']).done)
  world.hub.pairing = { status: 'active', account: 'someone@example.com' }
  const { session } = await world.openByHand('works/shop')
  world.project('works/merger')
  world.hub.know({ agent_id: 'a-one', session })
  const away = join(world.folder, 'away')
  const clis = { 'claude-code': { program: world.program, home: world.claudeHome } }
  for (const [what, folders] of /** @type {const} */ ([['same-folder', []], ['same-folder', [{ path: away }]], ['folders', [{ path: world.project('works') }, { path: away }]]])) {
    world.set({ new: what, folders, clis })
    const at = typed(world, ['setup', world.hub.address])
    await at.sees(/Enter key for 1:/)
    at.type('')
    await at.sees(/Path of a folder, such as|1\) These folders[^]*Enter key for 1:/)
    at.type('')
    await at.sees(/whenever you sign in to this host\?|exit 0/)
    if (!/exit 0/.test(at.screen())) at.type('')
    await at.sees(/exit 0/)
    const now = world.home.settings()
    assert.deepEqual([now.new, now.folders], [what, folders])
  }
})

/** Somebody's first setup, up to the first question after that for the account. @param {World} world @param {Record<string, string>} [more] */
async function firstSetup(world, more = {}) {
  rmSync(world.home.folder, { recursive: true, force: true })
  world.atEnd(() => command(world, ['stop', '--hub', world.hub.address]).done)
  world.hub.pairing = { status: 'active', account: 'someone@example.com' }
  const { session } = await world.openByHand('works/shop')
  world.hub.know({ agent_id: 'a-one', session })
  const at = typed(world, ['setup', world.hub.address], more)
  await at.sees(/(Connect code, from|請輸入連接碼).*[:：]/)
  at.type('cc_right')
  await at.sees(/Is that right\?|這是你的帳號嗎？/)
  return at
}
/** @param {Awaited<ReturnType<typeof firstSetup>>} at @param {string} [answer] */
async function toTheEnd(at, answer = '') {
  await at.sees(/whenever you sign in to this host\?|要自動執行啟動器嗎|exit 0/)
  // Not asked where nothing could start it, as in a container.
  if (!/exit 0/.test(at.screen())) at.type(answer)
  await at.sees(/exit 0/)
}

test('answers in words are understood, others are told what to type, and a Backspace leaves the question', atTerminal, async (t) => {
  const world = await World.make(t)
  const at = await firstSetup(world)
  at.keys('maybex')
  await at.sees(/maybex/)
  at.press('BSpace')
  await at.sees(/Is that right\? \[y\/n, the Enter key means n\] maybe$/m)
  at.type('')
  await at.sees(/Please type y for yes or n for no, or only press the Enter key for no\./)
  at.type('YES')
  await at.sees(/Enter key for 1:/)
  at.type('7')
  await at.sees(/“7” is none of these\. Type a number from 1 to 2, or only press the Enter key for 1\./)
  at.type('Yes')
  await at.sees(/Your agents work in these:\n.*works\n +1\) These folders[^]*Enter key for 1:/)
  at.type('these')
  await at.sees(/Allowed: .*works/)
  await toTheEnd(at, 'n')
  assert.deepEqual([world.home.settings().new, world.home.settings().folders], ['folders', [{ path: join(world.folder, 'works') }]])
})

test('folders that are none: said in plain words, asked again, and at the end it is complete, with what is left to do', atTerminal, async (t) => {
  const world = await World.make(t)
  const at = await firstSetup(world)
  at.type('y')
  await at.sees(/Enter key for 1:/)
  at.type('1')
  await at.sees(/1\) These folders[^]*Enter key for 1:/)
  at.type('others')
  await at.sees(/Path of a folder, such as/)
  at.type('these')
  await at.sees(/“these” is not the path of a folder\. A path looks like this: .*works/)
  at.type(join(world.folder, 'none'))
  await at.sees(/This folder is not there: .*none/)
  at.type(world.program)
  await at.sees(/This is a file, not a folder: /)
  at.type('')
  await toTheEnd(at, 'n')
  const screen = at.screen()
  assert.doesNotMatch(screen, /ENOENT|ENOTDIR|scandir/)
  assert.match(screen, /The installation is complete: this host is connected to [^]*Not switched on\. When you want it, run the line below it:\n +- New agents in a folder of your own: put it in place of (\S+)\. [^\n]*\n +\S.* allow \1\n/)
  assert.deepEqual([world.home.settings().new, world.home.settings().folders], ['same-folder', []])
})

test('the whole setup in Chinese, with no English sentence in it', atTerminal, async (t) => {
  const world = await World.make(t)
  const at = await firstSetup(world, { ANSER_LAUNCHER_LANGUAGE: 'zh-TW' })
  at.type('ｙ')
  await at.sees(/可以在這台主機上開新的 agent 嗎？\n +1\) 可以\n +2\) 不可以[^]*直接按 Enter 鍵選 1：/)
  at.type('不')
  await at.sees(/沒有「不」這個選項|要自動執行啟動器嗎|exit 0/)
  await toTheEnd(at, '否')
  const screen = at.screen()
  assert.match(screen, /安裝完成，這台主機已經連上 [^]*- 開新的 agent\n +\S.* set new same-folder/)
  assert.match(screen, /a-one +開著 /)
  assert.deepEqual(screen.split('\n').filter((line) => /[a-z]{2,} [a-z]{2,} [a-z]{2,}/i.test(line) && !/anser-launcher|^exit/.test(line)), [])
  assert.equal(world.home.settings().new, 'no')
})

test('the language: of the system, for this once, or from now on', async (t) => {
  const world = await World.make(t)
  const ran = async (/** @type {string[]} */ args, more = {}) => {
    const one = command(world, args, undefined, { ANSER_LAUNCHER_LANGUAGE: '', LC_ALL: 'zh_CN.UTF-8', TERM: 'xterm', ...more })
    return [await one.done, one.out()]
  }
  // Windows itself is asked there, and where it writes to no terminal it is English.
  if (!windows) {
    assert.match((await ran(['status']))[1], /启动器没有在运行/)
    assert.match((await ran(['status'], { LC_ALL: 'zh_HK.UTF-8' }))[1], /啟動器沒有在執行/)
    assert.match((await ran(['status'], { LC_ALL: 'zh_TW.Big5' }))[1], /Does not run/)
  }
  const file = join(world.folder, 'l', 'language.json')
  const [code, out] = await ran(['set', 'language', 'zh-TW'])
  assert.deepEqual([code, out.trim()], [0, '從現在起使用繁體中文。'])
  assert.match((await ran(['status']))[1], /啟動器沒有在執行/)
  assert.match((await ran(['status', '--language', 'en']))[1], /Does not run/)
  assert.match((await ran(['status']))[1], /啟動器沒有在執行/, 'the other one was for once')
  assert.equal(JSON.parse((await ran(['status', '--json']))[1]).new, 'same-folder')
  assert.match((await ran(['dance']))[1], /移除啟動器/)
  assert.equal((await ran(['set', 'language', 'klingon']))[0], 2)
  assert.equal((await ran(['status', '--language', 'klingon']))[0], 2)
  assert.ok(existsSync(file))
  await ran(['set', 'language', 'auto'])
  assert.ok(!existsSync(file))
  // Named at the installation it stays, and goes with the program.
  assert.equal((await ran(['install', '--language', 'zh-CN']))[0], 0)
  assert.match((await ran(['status']))[1], /启动器没有在运行/)
  assert.match((await ran(['uninstall', '--yes']))[1], /已卸载/)
  assert.ok(!existsSync(file))
})

test('which folders are allowed: shown by the status, and by allow and disallow with none named', async (t) => {
  const world = await World.make(t)
  const ran = async (/** @type {string[]} */ ...args) => {
    const one = command(world, args)
    return [await one.done, one.out()]
  }
  assert.match((await ran('status'))[1], /Folders where new agents may be opened: none\.\nTo add one, with your own folder in place of (\S+): \S.* allow \1\n/)
  for (const word of ['allow', 'disallow']) {
    const [code, out] = await ran(word)
    assert.equal(code, 0)
    assert.match(out, /^No folder is allowed now\./)
    assert.equal(/To add one, .* allow \S+works/.test(out), word === 'allow')
    assert.doesNotMatch(out, /[<>]/, 'a shell takes them for something else')
  }
  const works = world.project('works')
  await ran('allow', works)
  assert.ok((await ran('status'))[1].includes(`Folders where new agents may be opened:\n  ${works}\n\n`))
  assert.ok((await ran('allow'))[1].startsWith(`Allowed:\n  ${works}\nTo add one, `))
  const [code, out] = await ran('disallow')
  assert.equal(code, 0)
  assert.ok(out.startsWith(`Allowed:\n  ${works}\nTo take away ${works}: `) && / disallow .*works["']?\n/.test(out), out)
  assert.deepEqual(world.home.settings().folders, [{ path: works }])
  world.set({ new: 'same-folder' })
  assert.match((await ran('allow'))[1], /They are not used now: .* set new folders/)
})

test('the first question answered with no: taken back, and the program can be removed', atTerminal, async (t) => {
  const world = await World.make(t)
  rmSync(world.home.folder, { recursive: true })
  const install = command(world, ['install'])
  assert.equal(await install.done, 0, install.out())
  const at = typed(world, ['setup', world.hub.address])
  await at.sees(/Connect code/)
  at.type('cc_right')
  await at.sees(/Is that right\?/)
  at.type('')
  await at.sees(/exit 0/)
  assert.ok(!existsSync(world.home.folder) && world.hub.left)
  const file = windows ? join(world.folder, 'l', 'bin', 'anser-launcher.cmd') : join(world.folder, '.local', 'bin', 'anser-launcher')
  assert.ok(existsSync(file))
  const away = command(world, ['uninstall', '--yes'])
  assert.equal(await away.done, 0, away.out())
  assert.ok(!existsSync(file) && !existsSync(join(world.folder, 'l')))
})

/** The files of a release, as a hub gives them. @param {World} world @param {string} version @param {import('./played/hub.mjs').PlayedHub} [hub] */
function release(world, version, hub = world.hub) {
  const files = world.project(`files ${version}`)
  const app = join(world.project(`unpacked ${version}`), 'anser-launcher')
  cpSync(dirname(PROGRAM), app, { recursive: true, filter: (path) => !/node_modules|[\\/]test/.test(path) })
  takePackages(dirname(PROGRAM), app)
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'anser-launcher', version, type: 'module' }))
  // The one of Windows, for that of Git takes `C:` for a computer; with no folder in its words, whose letters it may not know.
  execFileSync(windows ? inSystem('tar.exe') : 'tar', ['-czf', 'anser-launcher.tar.gz', 'anser-launcher'], { cwd: dirname(app) })
  renameSync(join(dirname(app), 'anser-launcher.tar.gz'), join(files, 'anser-launcher.tar.gz'))
  writeFileSync(join(files, 'anser-launcher.sha256'), `${createHash('sha256').update(readFileSync(join(files, 'anser-launcher.tar.gz'))).digest('hex')}  anser-launcher.tar.gz\n`)
  for (const kind of ['sh', 'ps1']) cpSync(join(dirname(PROGRAM), `install.${kind}`), join(files, `anser-launcher-install.${kind}`))
  hub.files = files
  return files
}

test('updated only when its user says so, and what ran is then the new one', atTerminal, async (t) => {
  const world = await World.make(t)
  world.atEnd(() => command(world, ['stop']).done)
  release(world, '9.9.9')
  assert.equal(await command(world, ['start']).done, 0)
  const version = () => JSON.parse(readFileSync(world.home.path('running.lock'), 'utf8')).version
  const before = version()
  const at = typed(world, ['update'])
  await at.sees(/Update .* to 9\.9\.9, from http:.*\?/)
  at.press('C-c')
  await at.sees(/exit 130/)
  const app = windows ? join(world.folder, 'l', 'app') : join(world.folder, '.local', 'share', 'anser-launcher')
  assert.ok(!existsSync(app))
  const yes = typed(world, ['update'])
  await yes.sees(/Update .* to 9\.9\.9, from/)
  yes.type('y')
  await yes.sees(/exit \d/)
  assert.match(yes.screen(), /Updated to 9\.9\.9/)
  assert.notEqual(before, '9.9.9')
  assert.equal(version(), '9.9.9')
})

test('several hubs: the newest that one of them has, never an older one, and none that is not let in', async (t) => {
  const world = await World.make(t)
  world.atEnd(() => command(world, ['stop', '--hub', world.hub.address]).done)
  const other = await world.second()
  const app = windows ? join(world.folder, 'l', 'app') : join(world.folder, '.local', 'share', 'anser-launcher')
  const now = () => (existsSync(app) ? JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).version : null)
  const update = async (/** @type {string[]} */ ...more) => {
    const one = command(world, ['update', '--yes', ...more])
    return { code: await one.done, out: one.out() }
  }
  // Both are older than the launcher, and answer with their page.
  let said = await update()
  assert.equal(said.code, 1)
  for (const { address } of [world.hub, other.hub]) assert.ok(said.out.includes(`${address} has no launcher to give yet`), said.out)
  release(world, '0.9.0')
  said = await update()
  assert.match(said.out, /is newer than 0\.9\.0/)
  assert.ok(said.out.includes(`${other.hub.address} has no launcher`), said.out)
  release(world, '1.9.0')
  release(world, '1.10.0', other.hub)
  assert.match((await update('--hub', 'https://strange.example.com')).out, /Not set up/)
  assert.equal(now(), null)
  said = await update()
  assert.ok(said.code === 0 && said.out.includes('Updated to 1.10.0'), said.out)
  assert.equal(now(), '1.10.0')
  // The installer of a hub that has an older one.
  const files = release(world, '1.9.0')
  const older = await installed(world)
  assert.match(older, /1\.10\.0 is here already, and newer/)
  assert.equal(now(), '1.10.0')
  // Another file than the one that the sums name.
  writeFileSync(join(files, 'anser-launcher.tar.gz'), 'something else')
  said = await update('--hub', world.hub.address)
  assert.ok(said.code === 1 && /is not the file that/.test(said.out), said.out)
})

/** With the installer of its hub, as an agent runs it. @param {World} world @param {string[]} more @returns {Promise<string>} what it says */
async function installed(world, ...more) {
  const script = join(dirname(PROGRAM), `install.${windows ? 'ps1' : 'sh'}`)
  const [file, args] = windows ? [powershell(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script]] : ['sh', [script]]
  const child = spawn(file, [...args, ...(more.length ? more : [world.hub.address])], { env: { ...commandEnv(world), CI: 'true', LC_ALL: 'en_US.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => (out += part))
  const code = await new Promise((done) => child.once('close', done))
  // PowerShell breaks the lines of an error.
  return `${code} ${windows && code ? out.replace(/\s+/g, ' ') : out}`
}

test('installed from its hub: the program of that one, and what is wrong is said', async (t) => {
  const world = await World.make(t)
  const program = windows ? join(world.folder, 'l', 'bin', 'anser-launcher.cmd') : join(world.folder, '.local', 'bin', 'anser-launcher')
  for (const [address, word] of [['http://hub.example.com', /begins with https/], ['http://localhost:1@hub.example.com', /begins with https/], ['hub.example.com', /begins with https/], ['', /Which hub/]]) {
    assert.match(await installed(world, .../** @type {string[]} */ ([address])), /** @type {RegExp} */ (word))
  }
  assert.match(await installed(world), /^1 [^]*has no launcher to give yet: it is of an older version/)
  const files = release(world, '9.9.9')
  rmSync(join(files, 'anser-launcher.sha256'))
  assert.match(await installed(world), /^1 [^]*has no launcher to give/)
  assert.ok(!existsSync(program))
  release(world, '9.9.9')
  world.hub.fetched = []
  const said = await installed(world)
  assert.match(said, /^0 /)
  assert.ok(said.trimEnd().endsWith(`setup ${world.hub.address}`), said)
  assert.deepEqual(world.hub.fetched, ['/launcher/anser-launcher.sha256', '/launcher/anser-launcher.tar.gz'])
  assert.ok(existsSync(program))
})

test('a shell that says nothing is named to its user, and a word of the hub explained', async (t) => {
  const world = await World.make(t)
  writeFileSync(world.home.path('shell.json'), JSON.stringify({ at: 1, ok: false }))
  writeFileSync(world.home.path('trouble.json'), JSON.stringify({ at: 1, word: 'LAUNCHER_TOO_OLD' }))
  for (const name of ['status', 'doctor']) {
    const one = command(world, [name])
    await one.done
    assert.match(one.out(), /login shell/, name)
    if (name === 'status') assert.match(one.out(), /A newer launcher is needed: .*update/)
  }
})

test('not set up: said, and ended in order, so that nothing starts it again and again', async (t) => {
  const world = await World.make(t)
  rmSync(world.home.path('key'))
  const one = command(world, ['run', '--hub', world.hub.address])
  assert.equal(await one.done, 0)
  assert.match(one.out(), /Not set up/)
})

test('removed on the page first: it can be removed here all the same, and says nothing that is not so', async (t) => {
  const world = await World.make(t)
  world.hub.revokedKey = world.home.key()
  writeFileSync(world.home.path('revoked.json'), JSON.stringify({ at: Date.now(), close: false, done: true }))
  // What the next sign-in starts: it ends in order, and is not started again.
  const run = command(world, ['run'])
  assert.equal(await run.done, 0)
  assert.match(run.out(), /Revoked on/)
  const last = command(world, ['uninstall', '--yes'])
  assert.equal(await last.done, 0, last.out())
  assert.equal(last.out().trim(), 'Removed.')
  assert.ok(!existsSync(world.home.folder))
})

test('the last hub is removed, and agents of one removed before are still in reach', atTerminal, async (t) => {
  const world = await World.make(t)
  if (tmux) world.set({ tmux })
  // As if of another hub, by another name.
  const gone = Object.assign(new Home('https://hub.example.com'), { socket: join(world.folder, 'l', 'abcdef.tmux'), terminals: join(world.folder, 'l', 'abcdef.terminals') })
  const old = world.place(undefined, gone)
  mkdirSync(gone.folder, { recursive: true })
  await old.open({ name: 'a-one', run: 'r-1', cwd: world.folder, command: [process.execPath, '-e', 'setInterval(() => {}, 999);'] })
  rmSync(gone.folder, { recursive: true })
  const [{ pane }] = await old.list()
  world.atEnd(() => old.close(pane))
  const last = command(world, ['uninstall', '--yes'])
  assert.equal(await last.done, 0, last.out())
  assert.ok(!existsSync(world.home.folder))
  assert.deepEqual((await old.list()).map(({ name }) => name), ['a-one'])
})
