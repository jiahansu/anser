// For a while only: terminals are closed, a launcher is started within the 5 s until node-pty ends their numbers, and the numbers are compared.
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { killed, typed } from './played/terminal.mjs'
import { command, World } from './played/world.mjs'

const count = { rounds: 0, same: 0, same_and_no_report: 0, no_report: 0, gone: 0, gone_without_same: 0 }
const there = (/** @type {number} */ pid) => { try { return process.kill(pid, 0) } catch { return false } }

test('late ends', { timeout: 3_000_000 }, async (all) => {
  const end = Date.now() + Number(process.env.LATE_MINUTES ?? 1) * 60_000
  while (Date.now() < end && count.same < 4) {
    await all.test(`round ${count.rounds + 1}`, { timeout: 120_000 }, async (t) => {
      const old = await World.make(t)
      old.hub.pairing = { status: 'active', account: 'someone@example.com' }
      const shown = Array.from({ length: 4 }, () => typed(old, ['setup', old.hub.address]))
      await Promise.all(shown.map((one) => one.sees(/\S/)))
      const from = killed.length
      await Promise.all(shown.map((one) => one.close()))
      const closed = Date.now()
      await sleep(1500 + 500 * (count.rounds % 5))
      const world = await World.make(t)
      world.set({ account: 'someone@example.com' })
      world.hub.pairing = { status: 'active', account: 'someone@example.com' }
      world.atEnd(() => command(world, ['stop']).done)
      const setup = command(world, ['setup', world.hub.address, '--yes'])
      // Its number, as soon as it holds its place: it may be gone when the setup is over.
      let pid = 0
      for (let round = 0; round < 1500 && !pid; round += 1) {
        try { pid = JSON.parse(readFileSync(world.home.path('running.lock'), 'utf8')).pid } catch { await sleep(10) }
      }
      const began = Date.now() - closed
      await sleep(Math.max(0, closed + 9000 - Date.now()))
      count.rounds += 1
      const ended = killed.slice(from).filter((one) => one.includes('by node-pty'))
      const same = ended.filter((one) => one.split(' ')[1] === String(pid))
      const lives = there(pid)
      const reports = world.hub.reports.length
      if (!reports) count.no_report += 1
      if (!lives) count.gone += 1
      if (!lives && !same.length) count.gone_without_same += 1
      if (same.length) { count.same += 1; if (!reports) count.same_and_no_report += 1 }
      if (same.length || !lives || !reports) {
        let log = ''
        try { log = readFileSync(world.home.path('launcher.log'), 'utf8').slice(-3000) } catch (error) { log = String(error) }
        console.error([`=== ROUND ${count.rounds}: launcher ${pid}, held its place ${began} ms after the closing, is ${lives ? 'there' : 'GONE'}, reports ${reports}`, '--- ends by node-pty', ...ended, '--- of them with its number', ...same, '--- launcher.log', log, '--- asked of its hub', ...world.hub.asked, `--- files ${readdirSync(world.home.folder).join(' ')}`, '=== END'].join('\n'))
      }
      // The setup waits for a launcher that is gone: not for its end.
      setup.child.kill()
    })
  }
  console.error(`COUNT ${JSON.stringify({ ...count, late_ends: killed.filter((one) => one.includes('by node-pty')).length, hit_somebody: killed.filter((one) => one.includes('HITS')).length })}`)
})
