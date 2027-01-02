import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { Brake } from '../lib/brake.mjs'
import { find, lastingPath } from '../lib/find.mjs'
import { takePackages } from '../lib/packages.mjs'
import { forWindows, launchAgent, quoted, startScript, unit } from '../lib/service.mjs'
import { PROGRAM } from './played/world.mjs'

const WHAT = { name: 'anser-launcher-hub-example-com-123456', command: ['/opt/my node/bin/node', '/home/u/50% "odd" $HOME & <co>/anser-launcher.mjs', 'run', '--hub', 'https://hub.example.com'], log: '/home/u/a b/launcher.log', env: { ANSER_LAUNCHER_HOME: '/home/u/a & b' } }

/** @param {import('node:test').TestContext} t */
function folder(t) {
  const path = mkdtempSync(join(tmpdir(), 'anser-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

test('the file for launchd says what was meant, and lets the agents live on', { skip: process.platform !== 'darwin' && 'plutil is a Mac\'s' }, (t) => {
  const path = join(folder(t), 'x.plist')
  writeFileSync(path, launchAgent(WHAT))
  const read = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path], { encoding: 'utf8' }))
  assert.deepEqual(read.ProgramArguments, WHAT.command)
  assert.deepEqual(read.EnvironmentVariables, WHAT.env)
  assert.deepEqual([read.Label, read.AbandonProcessGroup, read.RunAtLoad, read.KeepAlive, read.StandardErrorPath], [WHAT.name, true, true, { SuccessfulExit: false }, WHAT.log])
})

test('the file for systemd', (t) => {
  const text = unit(WHAT)
  assert.match(text, /^KillMode=process$/m)
  assert.match(text, /^ExecStart="\/opt\/my node\/bin\/node" "\/home\/u\/50%% \\"odd\\" \$\$HOME & <co>\/anser-launcher\.mjs" "run" "--hub" "https:\/\/hub\.example\.com"$/m)
  assert.match(text, /^Environment="ANSER_LAUNCHER_HOME=\/home\/u\/a & b"$/m)
  assert.equal(quoted('a\\b'), '"a\\\\b"')
  const verify = process.platform === 'linux' && find('systemd-analyze')
  if (!verify) return
  const path = join(folder(t), 'anser-launcher-x.service')
  writeFileSync(path, unit({ ...WHAT, command: [process.execPath, ...WHAT.command.slice(1)] }))
  // It looks for the folder of a signed-in account, which a container has not.
  const { status, stdout, stderr } = spawnSync(verify, ['verify', '--user', path], { encoding: 'utf8', env: { ...process.env, XDG_RUNTIME_DIR: folder(t) } })
  assert.deepEqual([status, (stdout + stderr).split('\n').filter((line) => line.includes('anser-launcher-x'))], [0, []], stderr)
})

test('an argument as Windows takes it apart', () => {
  for (const [text, line] of [['C:\\a b\\node.exe', '"C:\\a b\\node.exe"'], ['a"b', '"a\\"b"'], ['C:\\a\\', '"C:\\a\\\\"'], ['x\\"y', '"x\\\\\\"y"']]) assert.equal(forWindows(text), line)
})

test('the sixth fall within a quarter of an hour is not followed by a seventh', (t) => {
  const brake = new Brake(join(folder(t), 'starts.json'))
  const begin = 1_000_000_000
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((round) => brake.begin(begin + round * 11_000)), [true, true, true, true, true, true, false, false])
  assert.equal(brake.begin(begin + 3600_000), true)
  for (const round of [1, 2, 3, 4, 5]) brake.begin(begin + 3600_000 + round)
  brake.release()
  assert.equal(brake.begin(begin + 3600_010), true)
  writeFileSync(brake.path, 'broken')
  assert.equal(brake.begin(begin), true)
})

test('a program of the system is found as the terminal finds it', { skip: process.platform === 'win32' && 'other rights there' }, (t) => {
  const path = realpathSync(folder(t))
  mkdirSync(join(path, 'a', 'tool'), { recursive: true })
  mkdirSync(join(path, 'b'))
  writeFileSync(join(path, 'b', 'tool'), '', { mode: 0o755 })
  writeFileSync(join(path, 'tool'), '', { mode: 0o644 })
  assert.equal(find('tool', [join(path, 'a'), path, '', join(path, 'b')].join(':'), []), join(path, 'b', 'tool'))
  assert.equal(find('tool', path, []), null)
  // fnm: a link of this one terminal, gone with the next reboot.
  mkdirSync(join(path, 'fnm_multishells'))
  symlinkSync(path, join(path, 'fnm_multishells', '12_34'))
  const passing = join(path, 'fnm_multishells', '12_34', 'b')
  assert.equal(find('tool', passing, []), join(path, 'b', 'tool'))
  assert.equal(lastingPath(`${passing}:/usr/bin::/no/such`), `${join(path, 'b')}:/usr/bin::/no/such`)
})

test('the program put into its place, over an older one, and taken away', async (t) => {
  // Letters that no old shell has in its own code page.
  const home = join(folder(t), '王 小明')
  mkdirSync(home)
  const names = /** @type {const} */ (['HOME', 'USERPROFILE', 'XDG_DATA_HOME', 'ANSER_LAUNCHER_HOME'])
  const was = names.map((name) => process.env[name])
  Object.assign(process.env, { HOME: home, USERPROFILE: home, ANSER_LAUNCHER_HOME: join(home, 'config') })
  delete process.env.XDG_DATA_HOME
  t.after(() => names.forEach((name, index) => (was[index] === undefined ? delete process.env[name] : (process.env[name] = was[index]))))
  const { command, place, putInPlace, takeAway } = await import('../lib/install.mjs')
  const from = join(home, 'unpacked')
  mkdirSync(join(from, 'lib'), { recursive: true })
  takePackages(dirname(PROGRAM), from)
  mkdirSync(join(from, 'node_modules', 'other'), { recursive: true })
  writeFileSync(join(from, 'anser-launcher.mjs'), 'console.log("one", ...process.argv.slice(2))')
  writeFileSync(join(from, 'lib', 'old.mjs'), '')
  putInPlace(from)
  const say = () => (process.platform === 'win32'
    ? execFileSync('cmd.exe', ['/d', '/s', '/c', `""${command()}" "a b" "$x""`], { encoding: 'utf8', windowsVerbatimArguments: true })
    : execFileSync(command(), ['a b', '$x'], { encoding: 'utf8' })).trim()
  assert.equal(say(), 'one a b $x')
  rmSync(join(from, 'lib', 'old.mjs'))
  writeFileSync(join(from, 'anser-launcher.mjs'), 'console.log("two")')
  putInPlace(from)
  assert.equal(say(), 'two')
  // What it ends with is what its caller hears, also when it has taken itself away.
  writeFileSync(join(from, 'anser-launcher.mjs'), 'import { rmSync } from "node:fs"; rmSync(process.argv[2]); process.exitCode = 7')
  putInPlace(from)
  const ends = process.platform === 'win32'
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', `""${command()}" "${command()}""`], { encoding: 'utf8', windowsVerbatimArguments: true }) : spawnSync(command(), [command()], { encoding: 'utf8' })
  assert.deepEqual([ends.status, ends.stderr], [7, ''])
  putInPlace(from)
  assert.ok(!existsSync(join(place(), 'lib', 'old.mjs')) && (process.platform === 'win32' || !existsSync(join(place(), 'node_modules'))) && !existsSync(`${place()}.old`))
  if (process.platform !== 'win32') assert.ok(statSync(command()).mode & 0o100)
  takeAway()
  assert.ok(!existsSync(command()) && !existsSync(place()))
  writeFileSync(command(), 'something of its user')
  assert.throws(() => putInPlace(from), /not from this installer/)
  takeAway()
  assert.equal(readFileSync(command(), 'utf8'), 'something of its user')
})

test('what a sign-in starts on Windows: read in UTF-8, each word as it was meant', { skip: process.platform !== 'win32' && 'its shell is of Windows' }, (t) => {
  const home = join(folder(t), '王 小明 50% & co')
  mkdirSync(home)
  const script = join(home, 'say.mjs')
  writeFileSync(script, 'import { writeFileSync } from "node:fs"; writeFileSync(new URL("said.txt", import.meta.url), JSON.stringify([process.argv.slice(2), process.env.ODD]))')
  const file = join(home, 'start.cmd')
  const words = ['a b', '100%', 'https://hub.example.com/a?b=c&d']
  writeFileSync(file, startScript({ name: 'x', command: [process.execPath, script, ...words], log: join(home, 'log.txt'), env: { ODD: 'x & 王 %y%' } }))
  execFileSync('cmd.exe', ['/d', '/s', '/c', `""${file}""`], { windowsVerbatimArguments: true })
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'said.txt'), 'utf8')), [words, 'x & 王 %y%'])
})
