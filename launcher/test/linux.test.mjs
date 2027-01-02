/** Started by a manager that knows nothing of what a shell exports. The real systemd: install.ci.mjs. */
import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, existsSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { typed } from './played/terminal.mjs'
import { command, until, World } from './played/world.mjs'

const options = { skip: process.platform !== 'linux' && 'systemd is of Linux' }

/** @param {import('node:test').TestContext} t */
async function managed(t) {
  const world = await World.make(t)
  const bin = world.bin()
  for (const name of ['systemctl', 'loginctl']) {
    copyFileSync(new URL('played/systemctl.mjs', import.meta.url), join(bin, name))
    chmodSync(join(bin, name), 0o755)
  }
  world.atEnd(() => command(world, ['stop']).done)
  const unit = join(world.folder, '.config', 'systemd', 'user', `anser-launcher-${world.home.name}.service`)
  return { world, bin, unit, link: join(dirname(unit), 'default.target.wants', `anser-launcher-${world.home.name}.service`) }
}

test('at work with what only a shell exports: where its files lie, and whom to trust', options, async (t) => {
  const { world, unit, link } = await managed(t)
  const env = { ANSER_LAUNCHER_HOME: '', XDG_CONFIG_HOME: join(world.folder, '.cfg'), NODE_EXTRA_CA_CERTS: '/etc/co.pem', HTTPS_PROXY: 'http://u:p%1@proxy:1' }
  const setup = command(world, ['setup', world.hub.address, '--yes'], 'cc_right\n', env)
  assert.equal(await setup.done, 0, setup.out())
  assert.match(setup.out(), /Runs, and starts with this host\./)
  const text = readFileSync(unit, 'utf8')
  for (const line of [`"ANSER_LAUNCHER_HOME=${world.folder}/.cfg/anser-launcher"`, '"NODE_EXTRA_CA_CERTS=/etc/co.pem"', '"HTTPS_PROXY=http://u:p%%1@proxy:1"']) assert.ok(text.includes(`Environment=${line}`), line)
  assert.ok(existsSync(link) && world.hub.report)
  // From a terminal without them the same file is right, and stays.
  const again = command(world, ['restart'], '', { ...env, NODE_EXTRA_CA_CERTS: '', HTTPS_PROXY: '' })
  assert.equal(await again.done, 0, again.out())
  assert.equal(readFileSync(unit, 'utf8'), text)
  const doctor = command(world, ['doctor'], '', env)
  await doctor.done
  assert.doesNotMatch(doctor.out(), /older version/)
  await command(world, ['uninstall', '--yes'], '', env).done
  assert.ok(!existsSync(unit) && !existsSync(link))
})

test('the Node.js that it was set up with is gone: said, and a restart mends it', options, async (t) => {
  const { world, unit } = await managed(t)
  await command(world, ['autostart', 'on']).done
  await command(world, ['stop']).done
  writeFileSync(unit, readFileSync(unit, 'utf8').replace(process.execPath, '/gone/node'))
  const doctor = command(world, ['doctor'])
  await doctor.done
  assert.match(doctor.out(), /MISSING what starts it is of an older version, or names a Node\.js that is gone\n.*start/)
  const mended = command(world, ['restart'])
  assert.equal(await mended.done, 0, mended.out())
  assert.ok(!readFileSync(unit, 'utf8').includes('/gone/node'))
})

test('the Node.js went with an update, and then the computer: whatever is run first, what was open is still to be brought back', options, async (t) => {
  const { world, unit } = await managed(t)
  world.set({ clis: { 'claude-code': { program: world.program, home: world.claudeHome } } })
  const one = await world.openByHand('shop')
  world.hub.know({ agent_id: 'a-one', session: one.session })
  await command(world, ['autostart', 'on']).done
  await until(() => world.hub.agent('a-one')?.state === 'open')
  const off = async () => {
    const { pid } = JSON.parse(readFileSync(world.home.path('running.lock'), 'utf8'))
    process.kill(pid, 'SIGKILL')
    await until(() => !existsSync(`/proc/${pid}`) || readFileSync(`/proc/${pid}/stat`, 'utf8').includes(') Z'), 'the end of the launcher')
  }
  await off()
  await one.kill('SIGTERM')
  writeFileSync(unit, readFileSync(unit, 'utf8').replace(process.execPath, '/gone/node'))
  const files = [unit, ...readdirSync(world.home.folder).map((name) => world.home.path(name))].map((path) => /** @type {const} */ ([path, readFileSync(path, 'utf8')]))
  for (const words of [['start'], ['restart'], ['look-again'], ['autostart', 'on'], ['setup', world.hub.address, '--yes']]) {
    for (const [path, text] of files) writeFileSync(path, text)
    world.hub.reports = []
    const does = command(world, words)
    assert.equal(await does.done, 0, does.out())
    await until(() => world.hub.agent('a-one'), () => `${words}: a report\n${does.out()}`)
    assert.equal(world.hub.agent('a-one').state, 'cut', words.join(' '))
    assert.ok(!readFileSync(unit, 'utf8').includes('/gone/node'), words.join(' '))
    await off()
  }
})

test('no start at the sign-in any more, after a second setup', options, async (t) => {
  const { world, unit, link } = await managed(t)
  await command(world, ['autostart', 'on']).done
  assert.ok(existsSync(unit))
  const at = typed(world, ['setup', world.hub.address])
  await at.sees(/Enter key for 1/)
  at.type('2')
  await at.sees(/whenever you sign in/)
  at.type('n')
  await at.sees(/exit 0/)
  assert.match(at.screen(), /does not start by itself/)
  assert.ok(!existsSync(unit) && !existsSync(link))
})

test('the end at the sign-out is told', options, async (t) => {
  const { world, bin } = await managed(t)
  const on = command(world, ['autostart', 'on'])
  await on.done
  assert.match(on.out(), /end when you sign out/)
  const doctor = command(world, ['doctor'])
  await doctor.done
  assert.match(doctor.out(), /note +agents opened from the hub end when you sign out\n.*enable-linger/)
  writeFileSync(join(bin, 'lingers'), '')
  const fine = command(world, ['doctor'])
  await fine.done
  assert.doesNotMatch(fine.out(), /sign out/)
  const runs = command(world, ['status'])
  await runs.done
  assert.match(runs.out(), /Runs, and starts with this host\./)
  await command(world, ['stop']).done
  const stopped = command(world, ['status'])
  await stopped.done
  assert.match(stopped.out(), /Does not run, and starts when this host starts again\./)
})

test('only Enter at each question of a later setup: nothing runs without a sign-in that did not before', options, async (t) => {
  const { world, bin } = await managed(t)
  await command(world, ['autostart', 'on']).done
  const at = typed(world, ['setup', world.hub.address])
  await at.sees(/Enter key for 1/)
  at.type('2')
  await at.sees(/whenever you sign in/)
  at.type('')
  await at.sees(/nobody is signed in.*means n\]/)
  at.type('')
  await at.sees(/exit 0/)
  assert.ok(!existsSync(join(bin, 'lingers')))
})

test('removed also where the manager cannot be reached', options, async (t) => {
  const { world, bin, unit, link } = await managed(t)
  await command(world, ['autostart', 'on']).done
  await until(() => existsSync(world.home.path('running.lock')))
  writeFileSync(join(bin, 'no-bus'), '')
  const away = command(world, ['uninstall', '--yes'])
  assert.equal(await away.done, 0, away.out())
  assert.ok(!existsSync(unit) && !existsSync(link) && !existsSync(world.home.folder))
  assert.match(away.out(), /Removed/)
})

test('with fnm: what is written down outlives the terminal', options, async (t) => {
  const { world, unit } = await managed(t)
  rmSync(world.home.folder, { recursive: true })
  // Node.js where fnm keeps it, and the link of this one terminal.
  const kept = world.project('versions/bin')
  symlinkSync(process.execPath, join(kept, 'node'))
  symlinkSync(dirname(kept), join(world.project('fnm_multishells'), '1_2'))
  const passing = join(world.folder, 'fnm_multishells', '1_2', 'bin')
  const env = { PATH: [passing, world.bin(), '/usr/bin:/bin'].join(':') }
  await command(world, ['install'], '', env).done
  const setup = command(world, ['setup', world.hub.address, '--yes'], 'cc_right\n', env)
  assert.equal(await setup.done, 0, setup.out())
  assert.ok(existsSync(unit), setup.out())
  for (const file of [unit, join(world.folder, '.local', 'bin', 'anser-launcher'), world.home.path('config.json')]) assert.ok(!readFileSync(file, 'utf8').includes('fnm_multishells'), file)
  rmSync(join(world.folder, 'fnm_multishells'), { recursive: true })
  const mended = command(world, ['restart'])
  assert.equal(await mended.done, 0, mended.out())
})
