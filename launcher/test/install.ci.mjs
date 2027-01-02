/** The files of a release, installed for real, with the real service of the system: only on a machine that is thrown away afterwards. */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { delimiter, join } from 'node:path'
import { after, before, test } from 'node:test'
import { PlayedHub } from './played/hub.mjs'
import { until } from './played/world.mjs'

const FILES = process.env.ANSER_LAUNCHER_FILES ?? ''
const windows = process.platform === 'win32'
const config = windows ? join(process.env.LOCALAPPDATA ?? '', 'anser-launcher') : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'anser-launcher')
const program = windows ? join(config, 'bin', 'anser-launcher.cmd') : join(homedir(), '.local', 'bin', 'anser-launcher')
const app = windows ? join(config, 'app') : join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'anser-launcher')
/** @type {PlayedHub} */
let hub
const tools = mkdtempSync(join(tmpdir(), 'anser-tools-'))

/** @param {string} file @param {string[]} args @param {{input?: string, env?: object}} [how] */
function ran(file, args, { input = '', env = {} } = {}) {
  const { status, stdout, stderr, error } = spawnSync(file, args, { input, encoding: 'utf8', shell: windows && file.endsWith('.cmd'), timeout: 120_000, env: { ...process.env, PATH: [tools, process.env.PATH].join(delimiter), ...env } })
  if (error) throw error
  return { code: status, out: stdout + stderr, last: stdout.trim().split(/\r?\n/).at(-1) }
}

const installer = (/** @type {string[]} */ ...args) => windows
  ? ran('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(FILES, 'anser-launcher-install.ps1'), ...args])
  : ran('sh', [join(FILES, 'anser-launcher-install.sh'), ...args])
const running = () => JSON.parse(ran(program, ['status', '--json']).out).running

before(async () => {
  assert.equal(process.env.CI, 'true', 'This installs the launcher on the computer it runs on: only for machines of a CI.')
  assert.ok(existsSync(join(FILES, 'anser-launcher.tar.gz')), 'ANSER_LAUNCHER_FILES: the folder with the files of a release')
  assert.ok(!existsSync(config), `${config} is there already`)
  if (process.platform === 'linux' && spawnSync('systemctl', ['--user', 'show-environment']).status !== 0) {
    // Nobody is signed in on such a machine: the manager of the account comes with this.
    spawnSync('sudo', ['loginctl', 'enable-linger', userInfo().username])
    Object.assign(process.env, { XDG_RUNTIME_DIR: `/run/user/${userInfo().uid}`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${userInfo().uid}/bus` })
    await until(() => spawnSync('systemctl', ['--user', 'show-environment']).status === 0, 'the manager of the account')
  }
  if (!windows) writeFileSync(join(tools, 'claude'), '#!/bin/sh\necho 9.8.7\n', { mode: 0o755 })
  hub = await new PlayedHub().open()
})
after(() => hub?.close())

test('installed by an agent: its last line is what the user runs', () => {
  const { code, out, last } = installer('https://hub.example.com')
  assert.equal(code, 0, out)
  assert.match(last, /anser-launcher(\.cmd)?"? setup https:\/\/hub\.example\.com$/)
  assert.ok(existsSync(program) && existsSync(join(app, 'lib', 'launcher.mjs')) && existsSync(join(app, 'LICENSE')))
  assert.ok(!existsSync(join(app, 'test')) && !existsSync(join(app, 'pack.sh')))
  assert.match(ran(program, ['--version']).out, /^\d+\.\d+\.\d+\s*$/)
  assert.equal(ran(program, ['dance']).code, 2)
})

test('another file than the one that the sums name is not installed', () => {
  const bad = join(tools, 'bad')
  mkdirSync(bad)
  for (const name of readdirSync(FILES)) writeFileSync(join(bad, name), readFileSync(join(FILES, name)))
  writeFileSync(join(bad, 'anser-launcher.tar.gz'), 'something else')
  const script = join(FILES, `anser-launcher-install.${windows ? 'ps1' : 'sh'}`)
  const env = { ANSER_LAUNCHER_FILES: bad }
  const { code, out } = windows ? ran('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { env }) : ran('sh', [script], { env })
  assert.notEqual(code, 0)
  assert.match(out.replace(/\s+/g, ' '), /is not the file that/)
  const update = ran(program, ['update', '--yes'], { env })
  assert.equal(update.code, 1)
  assert.match(update.out, /is not the file that/)
})

test('let in, started by the system, back after a hard end, and gone without a trace', async () => {
  const { code, out } = ran(program, ['setup', hub.address, '--yes'], { input: 'cc_right\n' })
  assert.equal(code, 0, out)
  assert.match(out, /starts when you sign in/)
  await until(() => hub.report, 'its first report', 30_000)
  const pid = running()
  assert.ok(pid)
  if (!windows) {
    process.kill(pid, 'SIGKILL')
    await until(() => ![null, pid].includes(running()), 'started again by the system', 60_000)
  } else {
    // As the sign-in does it.
    assert.equal(ran(program, ['stop']).code, 0)
    const value = execFileSync('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'], { encoding: 'utf8' }).split(/\r?\n/).find((line) => line.includes('anser-launcher'))?.split('REG_SZ')[1].trim() ?? ''
    execFileSync('powershell.exe', ['-NoProfile', '-Command', `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='${value.replace(/'/g, "''")}'} | Out-Null`])
    await until(() => running(), 'started as at a sign-in', 60_000)
  }
  assert.equal(ran(program, ['restart']).code, 0)
  assert.match(ran(program, ['update', '--yes']).out, /is the newest/)
  const doctor = ran(program, ['doctor']).out
  assert.match(doctor, /ok +runs/)
  assert.match(doctor, /ok +starts when you sign in/)
  assert.equal(ran(program, ['autostart', 'off']).code, 0)
  assert.ok(running(), 'taking it off the sign-in ended it')
  assert.match(ran(program, ['doctor']).out, /MISSING starts when you sign in/)
  assert.equal(ran(program, ['autostart', 'on']).code, 0)
  const last = running()
  const removed = ran(program, ['uninstall', '--yes'])
  assert.match(removed.out, /Removed/)
  assert.ok(hub.left)
  assert.throws(() => process.kill(last, 0))
  const left = [program, app, config, ...(process.platform === 'darwin' ? readdirSync(join(homedir(), 'Library', 'LaunchAgents')).filter((name) => name.includes('anser')) : [])]
  assert.deepEqual(left.filter((path) => existsSync(path) || path.endsWith('.plist')), [])
  if (process.platform === 'linux') assert.ok(!ran('systemctl', ['--user', 'list-unit-files']).out.includes('anser'))
  if (windows) assert.ok(!execFileSync('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'], { encoding: 'utf8' }).includes('anser'))
  rmSync(tools, { recursive: true, force: true })
})
