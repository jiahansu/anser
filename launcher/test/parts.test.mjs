import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { ClaudeCode } from '../lib/claude-code.mjs'
import { lock, readJson, unlock, writeJson } from '../lib/files.mjs'
import { Folders, labelOf } from '../lib/folders.mjs'
import { Home, nameOf } from '../lib/home.mjs'
import { address, Hub, Patience, Refused } from '../lib/hub.mjs'
import { judge } from '../lib/judge.mjs'
import { isKey, lockName, makeKey, tagOf } from '../lib/key.mjs'
import { ask, below, identify, parents, self, startedFor } from '../lib/processes.mjs'
import { plain, powershell } from '../lib/windows.mjs'
import { PlayedHub } from './played/hub.mjs'

const ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const OTHER = '11111111-2222-4333-8444-555555555555'

/** @param {import('node:test').TestContext} t */
function folder(t) {
  const path = mkdtempSync(join(tmpdir(), 'anser-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

test('the tag is the one of the contract, and tells each launcher another', () => {
  assert.equal(tagOf(`lk_${'A'.repeat(43)}`, 'claude-code', ID), '21a87663b20ceec8bac705bb8ce14c694624ef8693e9c9aef5d57ee253140164')
  const key = makeKey()
  assert.ok(isKey(key) && makeKey() !== key)
  assert.notEqual(tagOf(key, 'claude-code', ID), tagOf(makeKey(), 'claude-code', ID))
  assert.notEqual(tagOf(key, 'claude-code', ID), tagOf(key, 'codex', ID))
  assert.ok(!lockName('claude-code', ID).includes(ID))
})

test('an address is https, or this computer; two hubs never share a name', () => {
  assert.equal(address('https://Hub.example.com/'), 'https://hub.example.com')
  assert.equal(address('http://127.0.0.1:8080'), 'http://127.0.0.1:8080')
  for (const bad of ['http://hub.example.com', 'https://a:b@hub.example.com', 'https://hub.example.com/?x=1', 'file:///etc', 'hub']) assert.throws(() => address(bad))
  assert.notEqual(nameOf('https://a-b.example.com'), nameOf('https://a.b.example.com'))
  assert.match(nameOf('https://hub.example.com'), /^hub-example-com-[0-9a-f]{6}$/)
})

test('a file is whole or as before, and not readable by others; one that is broken is not "none"', (t) => {
  const path = join(folder(t), 'a', 'one.json')
  assert.equal(readJson(path, null), null)
  writeJson(path, { a: 1 })
  writeJson(path, { a: 2 })
  assert.deepEqual(readJson(path, null), { a: 2 })
  assert.deepEqual(readdirSync(join(path, '..')), ['one.json'])
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600)
  writeFileSync(path, '{"a":')
  assert.throws(() => readJson(path, null))
})

test('a lock holds off others while its holder lives, and only then', async (t) => {
  const path = join(folder(t), 'x.lock')
  const look = async (/** @type {any} */ holder) => (await identify([holder]))[0]
  const me = await self()
  const held = await lock(path, look, me)
  assert.ok(held)
  assert.equal(await lock(path, look, me), null)
  held.free()
  const again = await lock(path, look, me)
  assert.ok(again)
  again.free()
  // The same number, but another program since a reboot.
  writeJson(path, { pid: process.pid, start: 1000 })
  const taken = await Promise.all([1, 2, 3, 4].map(() => lock(path, look, me)))
  assert.equal(taken.filter(Boolean).length, 1)
  held.free()
  assert.equal(await lock(path, look, me), null, 'given back twice, it would have freed the one of another')
  // Handed on to what was opened: it holds until that ends, whatever becomes of the one that took it.
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  await new Promise((done) => child.once('spawn', done))
  taken.find(Boolean)?.hand(await self(child.pid))
  assert.equal(await lock(path, look, me), null)
  unlock(path, process.pid)
  assert.equal(await lock(path, look, me), null, 'freed by the word of another')
  child.kill('SIGKILL')
  await new Promise((done) => child.once('exit', done))
  const last = await lock(path, look, me)
  assert.ok(last)
  last.free()
  writeFileSync(path, 'broken')
  assert.equal(await lock(path, look, me), null)
})

test('a number of before a reboot is told from whatever has it now, also where that is none of ours', async (t) => {
  // Each that runs here, of whichever account.
  const list = async () => (await promisify(execFile)(powershell(), ['-NoProfile', '-NonInteractive', '-Command', '[Diagnostics.Process]::GetProcesses() | % { $_.Id }'], { env: plain() })).stdout.trim().split(/\s+/).map(Number)
  const all = (process.platform === 'win32' ? await list() : [...(await parents([process.pid])).keys()]).filter((pid) => pid > 0).slice(0, 300)
  assert.ok(all.length > 5)
  const old = await identify(all.map((pid) => ({ pid, start: Date.now() - 4000 * 24 * 3600_000 })))
  assert.deepEqual([...new Set(old)], ['gone'])
  const now = await Promise.all(all.map((pid) => self(pid)))
  const dark = now.filter(({ start }) => start === null).length
  t.diagnostic(`${all.length} processes, ${dark} without a time`)
  // Some have just ended.
  const states = await identify(now.filter(({ start }) => start !== null))
  assert.ok(!states.includes('unknown') && states.filter((one) => one === 'alive').length > states.length / 2, states.join())
})

test('a PowerShell that hangs: asked once more, and then no answer, but never an end of the program', { skip: process.platform === 'win32' && 'played by a shell' }, async (t) => {
  const system = folder(t)
  const program = join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  mkdirSync(join(program, '..'), { recursive: true })
  for (const [hangs, answer] of /** @type {const} */ ([[0, '["1 2"]'], [1, '["1 2"]'], [2, 'null']])) {
    rmSync(join(system, 'started'), { force: true })
    writeFileSync(program, `#!/bin/sh\necho >> '${system}/started'\nif [ $(wc -l < '${system}/started') -le ${hangs} ]; then exec sleep 20; fi\nwhile read line; do echo '1 2'; echo .; done\n`, { mode: 0o755 })
    const script = `import { limit, tell } from ${JSON.stringify(new URL('../lib/windows.mjs', import.meta.url).href)}; limit.ms = 1000; console.log(JSON.stringify(await tell('starts', '1')))`
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, SystemRoot: system } })
    let out = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => (out += part))
    const code = await new Promise((done) => child.once('close', done))
    assert.deepEqual([code, out.trim()], [0, answer], `${hangs} hang`)
  }
})

test('what Windows says against a question is kept, and the next one is answered', { skip: process.platform === 'win32' && 'played by a shell' }, async (t) => {
  const system = folder(t)
  const program = join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  mkdirSync(join(program, '..'), { recursive: true })
  writeFileSync(program, `#!/bin/sh\nwhile read one line; do echo '1 2'; if [ $one = with ]; then echo '! ${Buffer.from('Nicht\r\ngefunden ').toString('base64')}'; else echo .; fi; done\n`, { mode: 0o755 })
  const script = `import { mustTell, tell } from ${JSON.stringify(new URL('../lib/windows.mjs', import.meta.url).href)}; console.log(JSON.stringify([await mustTell('with', 'x').catch((error) => error.message), await tell('with', 'x'), await tell('all', 'x')]))`
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, SystemRoot: system } })
  assert.deepEqual(JSON.parse(stdout), ['Nicht gefunden', null, ['1 2']])
})

test('on Windows a number whose time is refused twice is another account\'s, if it was told once; without any answer nothing is known', { skip: process.platform === 'win32' && 'played by a shell' }, async (t) => {
  const system = folder(t)
  const program = join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  mkdirSync(join(program, '..'), { recursive: true })
  const now = Date.now()
  const refused = `echo "${process.pid} -"`
  // Once is not enough: one that runs here may be refused for a moment.
  const then = (/** @type {string} */ later) => `if [ -e "$SystemRoot/asked" ]; then ${later}; else ${refused}; : > "$SystemRoot/asked"; fi`
  for (const [says, answers] of /** @type {const} */ ([[then(`echo "${process.pid} ${now}"`), ['alive', 'unknown', 'unknown']], [then('true'), ['unknown', 'unknown', 'unknown']], [refused, ['gone', 'unknown', 'unknown']], [`echo "${process.pid} ${now}"`, ['alive', 'unknown', 'alive']], ['true', ['unknown', 'unknown', 'unknown']]])) {
    rmSync(join(system, 'asked'), { force: true })
    writeFileSync(program, `#!/bin/sh\nwhile read line; do ${says}; echo .; done\n`, { mode: 0o755 })
    const script = `Object.defineProperty(process, 'platform', { value: 'win32' }); const { identify } = await import(${JSON.stringify(new URL('../lib/processes.mjs', import.meta.url).href)})
      const pid = ${process.pid}; console.log(JSON.stringify(await identify([{ pid, start: ${now} }, { pid, start: null }, { pid, start: null, by: ${now} }])))`
    const { out, err } = await ask(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, SystemRoot: system } })
    assert.deepEqual(out && JSON.parse(out), answers, `${says} ${err}`)
  }
})

test('who started whom, and which were started for a conversation', async (t) => {
  const id = '0dd5fc2f-3a1e-4d0c-9a53-9b1b0a3f7c11'
  const wait = 'setTimeout(() => {}, 60_000)'
  // Each starts the next one.
  const code = `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(wait)}, 'x', '--resume', '${id}'], { stdio: 'ignore' }); console.log(c.pid); ${wait}`
  const child = spawn(process.execPath, ['-e', code])
  t.after(() => child.kill('SIGKILL'))
  const grandchild = Number(await new Promise((done) => child.stdout.once('data', (text) => done(String(text)))))
  t.after(() => process.kill(grandchild, 'SIGKILL'))
  const all = await parents([grandchild, /** @type {number} */ (child.pid)])
  assert.deepEqual([below(grandchild, grandchild, all), below(grandchild, child.pid ?? 0, all), below(grandchild, process.pid, all), below(child.pid ?? 0, process.pid, all), below(process.pid, grandchild, all)], [0, 1, 2, 1, null])
  assert.deepEqual(await startedFor(id), [grandchild])
  assert.deepEqual(await startedFor(id.replace('0', '1')), [])
})

test('a process is the one that it was only with its time', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  await new Promise((done) => child.once('spawn', done))
  const { pid, start } = await self(child.pid)
  assert.ok(start && Math.abs(Date.now() - start) < 60_000, `started ${start && new Date(start).toISOString()}: read in another zone?`)
  const states = () => identify([{ pid, start }, { pid, start: start - 3600_000 }, { pid, start: null }, { pid, start: null, by: start + 3000 }, { pid, start: null, by: start - 60_000 }])
  assert.deepEqual(await states(), ['alive', 'gone', 'unknown', 'alive', 'gone'])
  if (process.platform === 'linux') {
    const { ticks } = await self(child.pid)
    assert.ok(ticks)
    assert.deepEqual(await identify([{ pid, start: start - 3600_000, ticks }, { pid, start, ticks: '1' }]), ['alive', 'gone'], 'its time moves when the clock is set, its ticks do not')
  }
  child.kill('SIGKILL')
  await new Promise((done) => child.once('exit', done))
  assert.deepEqual(new Set(await states()), new Set(['gone']))
})

test('what became of each agent', () => {
  const now = 1_000_000_000
  const at = { now, first: false, last: now - 30_000, stopped: false, tagOf: (/** @type {string} */ _, /** @type {string} */ session) => (session === ID ? 't1' : 't2') }
  const list = [{ agent_id: 'a-1', cli: 'claude-code', tag: 't1' }]
  const session = (/** @type {object} */ more) => ({ cli: 'claude-code', tag: 't1', id: ID, pid: 5, start: 1, cwd: '/p', passing: false, waits_for: null, process: 'alive', ...more })
  const was = (/** @type {string} */ state, since = now - 1000) => ({ 'a-1': { cli: 'claude-code', session: ID, cwd: '/p', state, since, pid: 5 } })
  const table = [
    ['open now', {}, [session()], {}, 'open'],
    ['never seen', {}, [], {}, undefined],
    ['its file was left behind before the launcher came for the first time', {}, [session({ process: 'gone' })], { first: true }, 'cut'],
    ['open at the last look, then the computer went', was('open'), [session({ process: 'gone' })], { first: true }, 'cut'],
    ['the same, and its file is cleared away', was('open'), [], { first: true }, 'cut'],
    ['the launcher was stopped by its user, the end was not seen', was('open'), [], { first: true, stopped: true }, 'seen'],
    ['the launcher was stopped, and the computer went later', was('open'), [session({ process: 'gone' })], { first: true, stopped: true }, 'cut'],
    ['ended by the shutdown, before the launcher was', was('closed', now - 60_000), [], { first: true }, 'cut'],
    ['killed by the shutdown, before the launcher was', was('crashed', now - 60_000), [], { first: true }, 'cut'],
    ['crashed an hour before the shutdown', was('crashed', now - 3600_000), [], { first: true }, 'crashed'],
    ['ended by its user an hour before the shutdown', was('closed', now - 3600_000), [], { first: true }, 'closed'],
    ['ended by its user, then the launcher was updated', was('closed', now - 60_000), [], { first: true, stopped: true }, 'closed'],
    ['ended while the launcher looked on', was('open'), [], {}, 'closed'],
    ['went without order while the launcher looked on', was('open'), [session({ process: 'gone' })], {}, 'crashed'],
    ['the same, and one before it has left its file too', was('open'), [session({ process: 'gone', pid: 4 }), session({ process: 'gone' })], {}, 'crashed'],
    ['ended in order, and one from before had left its file', was('open'), [session({ pid: 4, process: 'gone' })], {}, 'closed'],
    ['cut stays cut', was('cut'), [], {}, 'cut'],
    ['cut, a day and a boot later', was('cut', now - 86_400_000), [], { first: true }, 'cut'],
    ['cut, and open again', was('cut'), [session({ pid: 9 })], {}, 'open'],
    ['the system does not tell', was('open'), [session({ process: 'unknown' })], {}, 'open'],
    ['the system does not tell, nor is it known from before', {}, [session({ process: 'unknown' })], {}, 'seen'],
    ['another conversation goes on in its terminal', was('open'), [session({ id: OTHER, tag: 't2' })], {}, 'closed']
  ]
  // Said only when the process is certainly the one that it was open in.
  const in5 = (/** @type {object} */ since) => ({ 'a-1': { ...was('open')['a-1'], ...since } })
  const other = (/** @type {object} */ more) => [session({ id: OTHER, tag: 't2', start: null, ...more })]
  for (const [what, before, sessions, more, cleared] of /** @type {[string, any, any[], object, boolean][]} */ ([
    ['cleared', in5({ start: 1 }), other({ start: 1 }), {}, true],
    ['cleared on Linux', in5({ start: null, ticks: '77', by: 1 }), other({ ticks: '77', by: 1 }), {}, true],
    ['cleared on Windows', in5({ start: null, by: 9 }), other({ by: 9 }), {}, true],
    ['cleared while the launcher was away', in5({ start: 1 }), other({ start: 1 }), { first: true }, true],
    ['the number is that of another one now', in5({ start: 1 }), other({ start: 3001 }), {}, false],
    ['the same, on Linux', in5({ ticks: '77', by: 1 }), other({ ticks: '78', by: 1 }), {}, false],
    ['nobody noted since when it ran', in5({}), other({ start: 1, by: 9 }), {}, false],
    ['it has ended by now', in5({ start: 1 }), other({ start: 1, process: 'gone' }), {}, false],
    ['the system does not tell', in5({ start: 1 }), other({ start: 1, process: 'unknown' }), {}, false],
    ['ended, and another one is open elsewhere', in5({ start: 1 }), other({ start: 1, pid: 6 }), {}, false],
    ['open in another terminal too', in5({ start: 1 }), [...other({ start: 1 }), session({ pid: 6 })], {}, false],
    ['it was closed before that', { 'a-1': { ...in5({ start: 1 })['a-1'], state: 'closed' } }, other({ start: 1 }), {}, false]
  ])) assert.equal(judge(before, sessions, list, { ...at, ...more })['a-1']?.cleared ?? false, cleared, what)
  const gone = judge(in5({ start: 1 }), other({ start: 1 }), list, at)
  assert.deepEqual([gone['a-1'].state, gone['a-1'].since], ['closed', now])
  assert.deepEqual(judge(gone, other({ start: 1 }), list, { ...at, now: now + 30_000 }), gone, 'the same, as often as it is looked at')
  assert.equal(judge(gone, [], list, { ...at, now: now + 60_000, first: true, last: now + 1000 })['a-1'].state, 'closed', 'its user closed it: not brought back')
  const back = (/** @type {any} */ before, /** @type {any[]} */ ...sessions) => {
    const { state, cleared, returned } = judge(before, sessions, list, { ...at, now: now + 30_000 })['a-1']
    return [state, cleared, returned]
  }
  const noted = JSON.parse(JSON.stringify(gone))
  assert.deepEqual(back(noted, session({ start: 1 })), ['open', undefined, true], 'in the very process, also over a start of the launcher')
  assert.deepEqual(back(noted, session({ start: 3001 })), ['open', undefined, undefined], 'its number is that of another one')
  assert.deepEqual(back(noted, session({ pid: 8, start: 1 })), ['open', undefined, undefined], 'open again elsewhere')
  assert.deepEqual(back(noted, session({ start: 1 }), session({ pid: 8 })), ['open', undefined, undefined], 'in both')
  const returned = judge(noted, [session({ start: 1 })], list, at)
  assert.deepEqual(back(returned, session({ start: 1 })), ['open', undefined, true], 'for as long as it is open there')
  assert.deepEqual(back(returned, session({ pid: 8 })), ['open', undefined, undefined])
  assert.deepEqual(back(returned, ...other({ start: 1 })), ['closed', true, undefined], 'cleared once more')
  const moved = { 'a-1': { ...was('cut')['a-1'], session: OTHER } }
  table.push(['its conversation is another one by now, which was never here', moved, [], {}, undefined], ['the same, and that one is open', moved, [session()], {}, 'open'])
  for (const [what, before, sessions, more, state] of table) assert.equal(judge(before, sessions, list, { ...at, ...more })['a-1']?.state, state, what)
  assert.deepEqual(Object.keys(judge({}, [session({ id: OTHER, tag: 't2' })], list, at)), [], 'no agent of this user: not even noted')
  assert.equal(judge(was('open'), [session()], [], at)['a-1'].state, 'open', 'missing in the list: followed on')
  assert.equal(judge(was('open'), [], [], { ...at, first: true })['a-1'].state, 'cut')
  assert.deepEqual(judge(was('closed', now - 90 * 86_400_000), [], [], at), {}, 'long over')
  assert.equal(judge(was('open', 5), [session()], list, at)['a-1'].since, 5, 'open since then')
})

test('the files of Claude Code', async (t) => {
  const home = folder(t)
  const claude = new ClaudeCode({ program: join(home, 'none'), home })
  assert.deepEqual(await claude.sessions(), [], 'no folder yet')
  mkdirSync(join(home, 'sessions'))
  const put = (/** @type {number | string} */ name, /** @type {unknown} */ entry) => writeFileSync(join(home, 'sessions', `${name}`), JSON.stringify(entry))
  const mine = await self()
  const text = new Date(mine.start).toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, (_, day, date, month, year, time) => `${day} ${month} ${String(+date).padStart(2)} ${time} ${year}`)
  put(`${process.pid}.json`, { pid: process.pid, sessionId: ID, cwd: '/p', procStart: text, startedAt: 1, status: 'waiting', waitingFor: 'permission prompt' })
  put('notes.txt', 'nothing of ours')
  put(`${process.pid}.key`, 'never opened')
  const [one] = await claude.sessions()
  assert.deepEqual([one.id, one.process, one.waits_for, one.passing], [ID, 'alive', 'permission', false])
  put(`${process.pid}.json`, { pid: process.pid, sessionId: ID, cwd: '/p', procStart: 'Thu Jan  1 00:00:01 1998', status: 'waiting', waitingFor: 'something new' })
  const [two] = await claude.sessions()
  assert.deepEqual([two.process, two.waits_for], ['gone', 'other'])
  put(`${process.pid}.json`, { pid: process.pid, sessionId: ID, cwd: '/p', procStart: 'a new way to say it', startedAt: Date.now() })
  assert.equal((await claude.sessions())[0].process, 'alive')
  put(`${process.pid}.json`, { pid: process.pid, sessionId: ID, cwd: '/p', procStart: '1', startedAt: 1, pidDomain: 'linux:x:pid:[1]' })
  assert.equal((await claude.sessions())[0].process, 'unknown', 'in a container with the same home')
  put(`${process.pid}.json`, { pid: process.pid, session: ID })
  await assert.rejects(claude.sessions(), 'another format, and nobody to ask: not "none"')
  if (process.platform === 'win32') return
  const program = join(home, 'silent')
  writeFileSync(program, '#!/bin/sh\necho "[]"\n', { mode: 0o755 })
  const silent = new ClaudeCode({ program, home, env: process.env })
  await assert.rejects(silent.sessions(), 'another format, and its CLI does not name it')
  put(`${process.pid}.json`, { pid: 2 ** 22 + 7, session: ID })
  renameSync(join(home, 'sessions', `${process.pid}.json`), join(home, 'sessions', `${2 ** 22 + 7}.json`))
  assert.deepEqual(await silent.sessions(), [], 'whose it was is gone')
})

test('the line of a resumed session is one argument, and its id is an id', (t) => {
  const home = folder(t)
  const claude = new ClaudeCode({ program: '/x/claude', home })
  const how = { remoteControl: true, hub: 'https://hub.example.com', cwd: home }
  writeFileSync(join(home, '.claude.json'), '{"mcpServers":{"mine":{"type":"http","url":"https://hub.example.com/mcp"}}}')
  const args = claude.resumeArgs(ID, how)
  assert.deepEqual(args.slice(0, 3), ['--remote-control', '--resume', ID])
  assert.ok(args.length === 4 && args[3].includes(ID))
  assert.ok(!claude.resumeArgs(ID, { ...how, remoteControl: false }).includes('--remote-control'))
  for (const bad of ['--dangerously-skip-permissions', '', `${ID} x`, `$(${ID})`]) assert.throws(() => claude.resumeArgs(bad, how))
  // The hub is not in its user's settings, or only for another folder: for this session alone.
  const given = (/** @type {string} */ settings) => {
    writeFileSync(join(home, '.claude.json'), settings)
    const all = claude.resumeArgs(ID, how)
    return all.includes('--mcp-config') && JSON.parse(all[all.indexOf('--mcp-config') + 1]).mcpServers.anser.url
  }
  assert.equal(given('{"mcpServers":{"anser":{"url":"https://other.example.com/mcp"},"x":{"command":"y"}}}'), 'https://hub.example.com/mcp')
  assert.equal(given('broken'), 'https://hub.example.com/mcp')
  assert.equal(given(JSON.stringify({ projects: { '/else': { mcpServers: { a: { url: 'https://hub.example.com/mcp' } } } } })), 'https://hub.example.com/mcp')
  assert.equal(given(JSON.stringify({ projects: { [home]: { mcpServers: { a: { url: 'https://hub.example.com/mcp' } } } } })), false)
  writeFileSync(join(home, '.mcp.json'), '{"mcpServers":{"anser":{"url":"https://hub.example.com/mcp"}}}')
  assert.equal(given('{}'), false)
})

test('a new session: its name cannot be an option, and its invitation is on no command line', (t) => {
  const claude = new ClaudeCode({ program: '/x/claude', home: folder(t) })
  const args = claude.startArgs({ session: ID, name: '--dangerously-skip-permissions', hub: 'https://hub.example.com', cwd: '/p', first: '/x/first', remoteControl: false, model: 'opus', effort: 'max' })
  assert.deepEqual(args.slice(2), ['--session-id', ID, '--name=--dangerously-skip-permissions', '--model', 'opus', '--effort', 'max', '--append-system-prompt-file', '/x/first', args.at(-1)])
})

test('a CLI that skips permissions by any of its settings is found out', (t) => {
  const home = folder(t)
  const project = join(folder(t), 'p')
  mkdirSync(join(project, '.claude'), { recursive: true })
  const claude = new ClaudeCode({ program: 'x', home })
  const put = (/** @type {string} */ path, /** @type {string} */ mode) => writeFileSync(path, JSON.stringify({ permissions: { defaultMode: mode } }))
  assert.equal(claude.skipsPermissions(project), false)
  put(join(home, 'settings.json'), 'auto')
  assert.equal(claude.skipsPermissions(project), false)
  put(join(project, '.claude', 'settings.local.json'), 'bypassPermissions')
  assert.equal(claude.skipsPermissions(), false)
  assert.equal(claude.skipsPermissions(project), true)
  rmSync(join(project, '.claude', 'settings.local.json'))
  writeFileSync(join(home, 'settings.json'), '{')
  assert.equal(claude.skipsPermissions(project), true, 'not readable: not known to be harmless')
})

test('a folder by an id that tells nothing, two names, and what lies right inside', { skip: process.platform === 'win32' && 'links need rights there' }, async (t) => {
  const path = realpathSync(folder(t))
  for (const name of ['works/shop/deep', 'works/.hidden', 'works/node_modules', 'private']) mkdirSync(join(path, name), { recursive: true })
  symlinkSync(join(path, 'private'), join(path, 'works', 'link'))
  writeFileSync(join(path, 'works', 'notes.txt'), '')
  const home = { path: (/** @type {string} */ name) => join(path, 'config', name) }
  const folders = new Folders(home)
  const allowed = [{ path: join(path, 'works') }, { path: join(path, 'gone') }]
  const seen = async (/** @type {{path: string}[]} */ which) => {
    await Promise.all(which.map((one) => folders.now(one.path)))
    return folders.all(which)
  }
  const { folders: all, more } = await seen(allowed)
  assert.deepEqual([all.map(({ label }) => label), more], [[`${basename(path)}/works`, 'works/shop'], false])
  assert.equal(new Folders(home).one(join(path, 'works', 'shop')).id, all[1].id, 'the same after a restart')
  assert.match(all[1].id, /^f-[0-9a-f]{20}$/)
  assert.notEqual(new Folders({ path: (name) => join(path, 'config2', name) }).one(all[1].path).id, all[1].id, 'another computer, another id')
  const reached = await Promise.all(['works', 'works/shop', 'works/shop/deep', 'private', 'works/link', '.'].map((one) => folders.reaches(allowed, join(path, one))))
  assert.deepEqual(reached, [true, true, false, false, false, false])
  assert.equal(labelOf(join(realpathSync(homedir()), 'shop')), 'shop')
  assert.equal(labelOf(realpathSync(homedir())), '~', 'else the name of the account')
  folders.end()
  for (let round = 0; round < 210; round += 1) mkdirSync(join(path, 'many', `${round}`), { recursive: true })
  const many = await seen([{ path: join(path, 'many') }])
  assert.deepEqual([many.folders.length, many.more], [200, true])
})

test('only one answer of the hub is an end; what follows from each', async (t) => {
  const played = await new PlayedHub().open()
  t.after(() => played.close())
  const hub = new Hub(played.address, makeKey())
  const table = [
    [401, 'LAUNCHER_REVOKED', 'revoked'], [401, 'LAUNCHER_UNKNOWN', 'seldom'], [403, 'OWNER_INACTIVE', 'seldom'], [403, 'USER_NOT_ACTIVE', 'seldom'],
    [404, '', 'seldom'], [409, 'LAUNCHER_TOO_OLD', 'seldom'], [429, 'TOO_MANY', 'again'], [503, '', 'again'], [500, 'INTERNAL', 'again'], [400, 'BAD', 'no']
  ]
  for (const [status, code, kind] of table) {
    played.instead = { status, error: code && { code, close: true } }
    await assert.rejects(hub.poll(null), (/** @type {any} */ error) => error instanceof Refused && error.kind === kind && error.close === (kind === 'revoked'), `${status} ${code}`)
  }
  played.instead = { status: 503, headers: { 'Retry-After': '7' } }
  await assert.rejects(hub.poll(null), (/** @type {any} */ error) => error.after === 7000)
  await played.close()
  await assert.rejects(hub.poll(null), (/** @type {any} */ error) => error.kind === 'again')
  await played.open()
})

test('the wait grows, has an end, and is as long as the hub says', () => {
  const most = new Patience(() => 1)
  const waits = (/** @type {Refused} */ refused) => Array.from({ length: 14 }, () => most.next(refused))
  assert.deepEqual([waits(new Refused('again', '')).at(0), waits(new Refused('again', '')).at(-1)], [1000, 60_000])
  most.over()
  assert.deepEqual([most.next(new Refused('seldom', '')), waits(new Refused('seldom', '')).at(-1)], [10_000, 600_000])
  most.over()
  assert.equal(most.next(new Refused('again', '', { after: 7000 })), 7000)
  assert.equal(new Patience(() => 0).next(new Refused('again', '')), 500)
})

test('a key that is none is not used', (t) => {
  process.env.ANSER_LAUNCHER_HOME = folder(t)
  const home = new Home('https://hub.example.com')
  home.keepKey('something')
  assert.throws(() => home.key())
  if (process.platform !== 'win32') assert.equal(statSync(home.path('key')).mode & 0o777, 0o600)
  chmodSync(home.folder, 0o700)
  assert.equal(readFileSync(home.path('key'), 'utf8'), 'something\n')
})
