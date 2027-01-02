/** Terminals of its own, as on Windows; on a Mac with ANSER_LAUNCHER_TERMINALS=own. */
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Holders } from '../lib/holders.mjs'
import { own } from '../lib/place.mjs'
import { until, World } from './played/world.mjs'

const alive = (/** @type {number} */ pid) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

const only = { skip: !own && 'terminals of tmux' }
/** @param {World} world @param {string} run */
const held = (world, run) => JSON.parse(readFileSync(join(world.home.terminals, `${run}.json`), 'utf8'))

/** A terminal as its user looks at it: what it shows, and what it has been told. @param {{pipe: string, word: string}} of @param {number} cols @param {number} rows */
async function look({ pipe, word }, cols, rows) {
  const { default: headless } = await import('@xterm/headless')
  const shows = new headless.Terminal({ cols, rows, allowProposedApi: true })
  const socket = connect(pipe).setEncoding('utf8')
  socket.on('error', () => {})
  let told = ''
  socket.on('data', (part) => {
    told += part
    shows.write(String(part))
  })
  socket.write(`${JSON.stringify({ word, do: 'show', cols, rows })}\n`)
  const lines = () => Array.from({ length: rows }, (_, row) => shows.buffer.active.getLine(shows.buffer.active.baseY + row)?.translateToString(true) ?? '')
  return { socket, shows, lines, told: () => told }
}

test('a program that ends at once: its terminal and who held it are gone too', only, async (t) => {
  const world = await World.make(t)
  const place = world.place()
  for (const [round, script] of ['process.exit(1)', 'console.log(1)', 'setTimeout(() => process.exit(3), 300)'].entries()) {
    const run = `r-${round}`
    const began = Date.now()
    const { pid } = await place.open({ name: run, run, cwd: world.folder, command: [process.execPath, '-e', script] })
    const opened = Date.now()
    const file = readdirSync(world.home.terminals).find((name) => name === `${run}.json`)
    const holder = file && JSON.parse(readFileSync(join(world.home.terminals, file), 'utf8')).holder.pid
    await until(() => !alive(pid), 'the end of the program')
    const ended = Date.now()
    assert.deepEqual(await place.list(), [])
    await until(() => !readdirSync(world.home.terminals).includes(`${run}.json`), 'the end of its terminal')
    if (holder) await until(() => !alive(holder), 'the end of its holder')
    t.diagnostic(`${script}: open ${opened - began} ms, ended ${ended - opened} ms, gone ${Date.now() - ended} ms`)
    assert.equal(await place.screen(run), '')
  }
})

test('whoever looks sees what the program has drawn and switched on before, and what it draws from there on', only, async (t) => {
  const world = await World.make(t)
  const place = world.place()
  // Draws as Ink does: some lines again and again, from where it has left the cursor; anew when the size is another one.
  const script = `
    const out = process.stdout
    process.stdin.setRawMode?.(true)
    process.stdin.on('data', (text) => { typed += JSON.stringify(String(text)); draw() })
    let [typed, round] = ['', 0]
    const draw = (first) => { round += 1; out.write((first ? '' : '\\x1b[2A\\r\\x1b[J') + 'round ' + round + '\\r\\n' + typed + '\\r\\n') }
    const all = () => { out.write('\\x1b[2J\\x1b[H'); for (let n = 1; n < 6; n += 1) out.write('history ' + n + '\\r\\n'); draw(true) }
    out.write('\\x1b[?2004h\\x1b[?1h')
    out.on('resize', all)
    all()`
  const { pane } = await place.open({ name: 'a-one', run: 'r-1', cwd: world.folder, command: [process.execPath, '-e', script] })
  await until(async () => (await place.screen(pane)).includes('round 1'), 'its first lines')
  for (const turn of [1, 2, 3]) {
    const at = await look(held(world, 'r-1'), 120, 40)
    await until(() => at.lines().join().includes('round'), 'its picture')
    await sleep(600)
    at.socket.write(`${JSON.stringify({ in: `${turn}` })}\n`)
    await until(() => at.lines().join().includes(`"${turn}"`), 'what was typed')
    assert.equal(at.lines().join('\n').trim(), (await place.screen(pane)).trim(), `look ${turn}`)
    for (let n = 1; n < 6; n += 1) assert.ok(at.lines().includes(`history ${n}`), `history ${n} at look ${turn}:\n${at.lines().join('\n')}`)
    // What Windows itself keeps from us cannot be handed on.
    if (process.platform !== 'win32') assert.deepEqual([at.shows.modes.bracketedPasteMode, at.shows.modes.applicationCursorKeysMode], [true, true])
    at.socket.destroy()
  }
})

test('whatever is sent without the word ends nothing', only, async (t) => {
  const world = await World.make(t)
  const place = world.place()
  const { pid, pane } = await place.open({ name: 'a-one', run: 'r-1', cwd: world.folder, command: [process.execPath, '-e', "console.log('here'); setInterval(() => {}, 1000)"] })
  for (const line of ['null', '1', '"x"', '[]', '{}', 'no', JSON.stringify({ word: 'another', do: 'end' })]) {
    const socket = connect(held(world, 'r-1').pipe)
    let said = ''
    socket.on('data', (part) => (said += part)).on('error', () => {})
    socket.write(`${line}\n`)
    await new Promise((done) => socket.once('close', done))
    assert.equal(said, '', line)
  }
  await sleep(300)
  assert.ok(alive(pid))
  await until(async () => (await place.screen(pane)).includes('here'), 'its screen')
})

test('whoever opened it is gone before it says so: it goes on', only, async (t) => {
  const world = await World.make(t)
  const place = world.place()
  mkdirSync(world.home.terminals, { recursive: true })
  const child = fork(fileURLToPath(new URL('../lib/holder.mjs', import.meta.url)), { detached: true, stdio: 'ignore' })
  const command = [process.execPath, '-e', 'setInterval(() => {}, 1000)']
  child.send({ file: join(world.home.terminals, 'r-1.json'), name: 'a-one', run: 'r-1', cwd: world.folder, command, line: process.platform === 'win32' ? '-e "setInterval(() => {}, 1000)"' : undefined, env: process.env, cols: 100, rows: 30 }, () => child.disconnect())
  child.unref()
  // It may not have come so far that the end of this world knows of it.
  world.atEnd(async () => void child.kill('SIGKILL'))
  await until(async () => (await place.list()).length, 'its terminal')
  await sleep(500)
  assert.equal((await place.list()).length, 1)
})

test('a number that nobody knows spoils nothing: its own pipe tells', only, async (t) => {
  const world = await World.make(t)
  const place = world.place()
  for (const run of ['r-1', 'r-2']) await place.open({ name: run, run, cwd: world.folder, command: [process.execPath, '-e', 'setInterval(() => {}, 1000)'] })
  const file = (/** @type {string} */ run) => join(world.home.terminals, `${run}.json`)
  const { pipe, holder, ...one } = held(world, 'r-2')
  // Nothing is ever told of 0.
  writeFileSync(file('r-2'), JSON.stringify({ ...one, pipe, holder: { pid: 0, start: null, by: Date.now() } }))
  writeFileSync(file('r-3'), JSON.stringify({ ...one, run: 'r-3', pipe: `${pipe}x`, holder: { pid: 0, start: null, by: Date.now() } }))
  assert.deepEqual((await place.list()).map(({ run }) => run).sort(), ['r-1', 'r-2'])
  assert.ok(!existsSync(file('r-3')))
  writeFileSync(file('r-2'), JSON.stringify({ ...one, pipe, holder }))
})

test('one that does not answer is closed by its number', { skip: only.skip || (process.platform === 'win32' && 'nothing can be held still there') }, async (t) => {
  const world = await World.make(t)
  const place = new Holders({ folder: world.home.terminals, copies: join(world.folder, 'holder'), limit: 500 })
  const { pid, pane } = await place.open({ name: 'a-one', run: 'r-1', cwd: world.folder, command: [process.execPath, '-e', 'setInterval(() => {}, 1000)'] })
  const { holder } = held(world, 'r-1')
  process.kill(holder.pid, 'SIGSTOP')
  await assert.rejects(place.screen(pane), /does not answer/)
  await place.close(pane)
  await until(() => !alive(pid) && !alive(holder.pid), 'their end')
  assert.deepEqual(await place.list(), [])
})

test('its output is read by nobody else', { skip: process.platform !== 'win32' && 'a second pipe is there on Windows alone' }, async (t) => {
  const world = await World.make(t)
  await world.place().open({ name: 'a-one', run: 'r-1', cwd: world.folder, command: [process.execPath, '-e', 'setInterval(() => console.log(1), 100)'] })
  const pipes = () => readdirSync('\\\\.\\pipe\\').filter((name) => /^conpty-.*-worker$/.test(name))
  // Those of other tests may just be waiting for their own other end.
  const before = pipes()
  await sleep(2000)
  const all = pipes().filter((name) => before.includes(name))
  for (const name of all) {
    const socket = connect(`\\\\.\\pipe\\${name}`)
    const open = await Promise.race([new Promise((done) => socket.on('error', () => done(false)).once('connect', () => done(true))), sleep(2000, false)])
    socket.destroy()
    assert.equal(open, false, `${name} takes anybody`)
  }
  t.diagnostic(`${all.length} pipes looked at`)
})
