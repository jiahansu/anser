/** The real Claude Code, in an empty folder for its settings, so that nobody is signed in: found, asked, opened, its first screens known. Not one
 * prompt is answered. `ANSER_REAL_CLAUDE`: where it is; what was left out is said. */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ClaudeCode } from '../lib/claude-code.mjs'
import { none, until, World } from './played/world.mjs'

const program = process.env.ANSER_REAL_CLAUDE ?? ''
const options = { skip: program ? none : 'ANSER_REAL_CLAUDE names none' }

/** @param {import('node:test').TestContext} t @param {(world: World) => object} [config] what it has kept from before */
async function real(t, config) {
  const world = await World.make(t)
  world.program = program
  world.set({ clis: { 'claude-code': { program, home: world.claudeHome } }, new: 'folders', folders: [{ path: world.project('works') }] })
  world.project('works/web shop 中文')
  writeFileSync(join(world.claudeHome, 'settings.json'), JSON.stringify({ env: { DISABLE_AUTOUPDATER: '1' } }))
  if (config) writeFileSync(join(world.claudeHome, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark', ...config(world) }))
  const { launcher, log } = world.launcher({ look: 500, settle: 40_000 })
  const seen = () => JSON.stringify([log, world.hub.report?.clis, world.hub.report?.runs])
  await until(() => world.hub.report?.folders.some(({ label }) => label.endsWith('中文')), seen, 60_000)
  const start = () => world.hub.ask({
    run: 'r-1', do: 'start', cli: 'claude-code', name: 'web', remote_control: false, folder: world.hub.report.folders.find(({ label }) => label.endsWith('中文')).id,
    join: { group: 'g-abc123', address: 'someone@example.com', code: 'ic_aninvitation' }
  })
  const waits = async (/** @type {string} */ what) => {
    const screen = async () => launcher.place.screen(launcher.runs['r-1']?.pane ?? '').catch((error) => error.message)
    await until(() => world.hub.run('r-1')?.waits_for === what || world.hub.run('r-1')?.error, seen, 60_000)
    assert.equal(world.hub.run('r-1').waits_for, what, `${seen()}\n${await screen()}`)
    assert.equal(world.hub.run('r-1').state, 'open')
  }
  return { world, launcher, start, waits, seen }
}

test('its version, and the models and efforts that it offers', options, async (t) => {
  const world = await World.make(t)
  const claude = new ClaudeCode({ program, home: world.claudeHome, env: process.env })
  assert.match((await claude.version()) ?? 'none', /^\d+\.\d+\.\d+$/)
  const offers = await claude.offers()
  t.diagnostic(JSON.stringify(offers))
  assert.ok(offers && offers.models.length > 1 && offers.models.some(({ efforts }) => efforts.includes('low')))
})

test('never used on this computer: its first screen is told as a missing sign-in, and it is closed from the hub', options, async (t) => {
  const { world, launcher, start, waits } = await real(t)
  start()
  await waits('sign_in')
  const [{ pid }] = await launcher.place.list()
  world.hub.ask({ run: 'r-1', do: 'stop' })
  await until(() => world.hub.run('r-1').state === 'closed', undefined, 40_000)
  assert.deepEqual(await launcher.place.list(), [])
  assert.throws(() => process.kill(pid, 0))
})

test('a folder that it does not trust yet', options, async (t) => {
  const { start, waits } = await real(t, () => ({}))
  start()
  await waits('trust')
})

test('signed out: open, its conversation known by the id that we gave it, and the missing sign-in told', options, async (t) => {
  const { world, launcher, start, waits } = await real(t, (world) => {
    const folder = join(world.folder, 'works', 'web shop 中文')
    return { projects: Object.fromEntries([folder, folder.replaceAll('\\', '/')].map((one) => [one, { hasTrustDialogAccepted: true }])) }
  })
  start()
  await waits('sign_in')
  const [session] = (await launcher.clis[0].sessions()).filter((one) => one.process === 'alive')
  assert.equal(session?.id, launcher.runs['r-1'].session)
  assert.equal(launcher.runs['r-1'].seen, true)
  world.hub.ask({ run: 'r-1', do: 'stop' })
  await until(() => world.hub.run('r-1').state === 'closed', undefined, 40_000)
  assert.deepEqual((await launcher.clis[0].sessions()).filter((one) => one.process === 'alive'), [])
})
