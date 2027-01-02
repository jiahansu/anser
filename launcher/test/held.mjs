// For a while only: what becomes of the one who holds a terminal, and of the program in it, when it is closed: again and again, as the product does it.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Holders } from '../lib/holders.mjs'

const root = mkdtempSync(join(tmpdir(), 'anser-held-'))
const [folder, copies] = [join(root, 't'), join(root, 'holder')]
mkdirSync(folder, { recursive: true })
const beat = join(root, 'beat.mjs')
writeFileSync(beat, `import { writeFileSync } from 'node:fs'
const [file, how] = process.argv.slice(2)
setInterval(() => { writeFileSync(file, String(process.pid)); console.log('x'.repeat(200)) }, 100)
if (how === 'slow') process.on('SIGHUP', () => setTimeout(() => process.exit(0), 1500))
if (how === 'itself') setTimeout(() => process.exit(0), 900)
`)
const place = new Holders({ folder, copies })
const first = await place.open({ name: 'x', run: 'first', cwd: root, command: [process.execPath, beat, join(root, 'first.txt'), 'live'] })
const program = process.platform === 'win32' ? join(copies, readdirSync(copies)[0], 'holder.mjs') : new URL('../lib/holder.mjs', import.meta.url).pathname
const counts = /** @type {Record<string, number>} */ ({})
const count = (/** @type {string} */ what) => { counts[what] = (counts[what] ?? 0) + 1 }
const odd = []
let n = 0

async function open(/** @type {string} */ how) {
  const run = `r${(n += 1)}`
  const [file, mark] = [join(folder, `${run}.json`), join(root, `${run}.txt`)]
  const child = spawn(process.execPath, [program], { cwd: folder, detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
  const one = { run, file, mark, child, code: /** @type {number | null | undefined} */ (undefined), at: 0, pid: 0 }
  child.once('exit', (code, signal) => { one.code = code ?? /** @type {any} */ (signal); one.at = Date.now() })
  child.send({ file, name: run, run, cwd: root, command: [process.execPath, beat, mark, how], line: process.platform === 'win32' ? `"${beat}" "${mark}" ${how}` : undefined, env: process.env, cols: 200, rows: 50 }, () => {})
  const said = await Promise.race([new Promise((done) => child.once('message', done)), sleep(20_000, {})])
  one.pid = /** @type {any} */ (said).pid ?? 0
  if (child.connected) child.disconnect()
  child.unref()
  return one
}

async function round(/** @type {string} */ how) {
  const one = await open(how)
  if (!one.pid) return count(`${how}: never opened, exit ${one.code}`)
  for (let m = 0; m < 200 && !existsSync(one.mark); m += 1) await sleep(50)
  await sleep(300)
  if (how !== 'itself' && one.code !== undefined) return count(`${how}: GONE BEFORE IT WAS CLOSED, exit ${one.code}`)
  const began = Date.now()
  if (how !== 'itself') {
    const { pipe, word } = JSON.parse(readFileSync(one.file, 'utf8'))
    const socket = connect(pipe)
    socket.on('error', () => {}).on('data', () => {})
    socket.write(`${JSON.stringify({ word, do: 'end' })}\n`)
  }
  for (let m = 0; m < 300 && one.code === undefined; m += 1) await sleep(50)
  await sleep(how === 'slow' ? 2500 : 1000)
  const last = existsSync(one.mark) ? statSync(one.mark).mtimeMs : 0
  await sleep(600)
  const goesOn = (existsSync(one.mark) ? statSync(one.mark).mtimeMs : 0) > last
  const hex = typeof one.code === 'number' && one.code !== 0 ? ` (0x${(one.code >>> 0).toString(16)})` : ''
  count(`${how}: holder exit ${one.code}${hex}, program ${goesOn ? 'GOES ON' : 'ended'}, file ${existsSync(one.file) ? 'LEFT' : 'gone'}`)
  if (one.code !== 0 || goesOn) odd.push(`${how} ${one.run}: exit ${one.code}${hex} ${one.at - began} ms after it was asked, program ${goesOn ? 'GOES ON' : 'ended'}`)
}

const staying = await Promise.all(Array.from({ length: 6 }, () => open('live')))
const end = Date.now() + Number(process.env.HELD_MINUTES ?? 1) * 60_000
const lanes = Number(process.env.HELD_LANES ?? 6)
await Promise.all(Array.from({ length: lanes }, async (_, lane) => {
  for (let m = lane; Date.now() < end; m += 1) await round(['live', 'slow', 'live', 'itself'][m % 4]).catch((error) => count(`error ${error.message}`.slice(0, 120)))
}))
count(`of 6 that stayed open all the time: ${staying.filter((one) => one.code === undefined).length} still held`)
for (const one of staying) if (one.code === undefined) process.kill(one.child.pid ?? 0, 'SIGKILL')
await place.close('first').catch(() => {})
console.log(`HELD ${n} opened\n${Object.entries(counts).sort().map(([what, times]) => `${String(times).padStart(6)}  ${what}`).join('\n')}`)
console.log(odd.slice(0, 40).join('\n'))
process.exit(0)
