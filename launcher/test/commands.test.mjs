/** The program itself, as its user and the service start it. */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { Home } from '../lib/home.mjs'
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
  const script = "process.stdin.on('data', (text) => console.log(`got <${String(text).trim()}> at ${process.stdout.getWindowSize()[0]}`)); console.log('\\x1b[31mred\\x1b[0m and 中文')"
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
      await at.sees(/Number \[1\]:/)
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
    await off.sees(/Number \[2\]:/)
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
  await at.sees(/Number \[2\]:/)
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
  const child = spawn(file, [...args, ...(more.length ? more : [world.hub.address])], { env: { ...commandEnv(world), CI: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] })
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
