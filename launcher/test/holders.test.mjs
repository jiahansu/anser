/** Terminals of its own, as on Windows; on a Mac with ANSER_LAUNCHER_TERMINALS=own. */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { own } from '../lib/place.mjs'
import { until, World } from './played/world.mjs'

const alive = (/** @type {number} */ pid) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

test('a program that ends at once: its terminal and who held it are gone too', { skip: !own && 'terminals of tmux' }, async (t) => {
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
