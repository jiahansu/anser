/** The files of a release, installed for real, with the real service of the system: only on a machine that is thrown away afterwards. */
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { delimiter, join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { nameOf } from '../lib/home.mjs'
import { plain, powershell, registry } from '../lib/windows.mjs'
import { PlayedHub } from './played/hub.mjs'
import { shim, until } from './played/world.mjs'

const FILES = process.env.ANSER_LAUNCHER_FILES ?? ''
const windows = process.platform === 'win32'
const config = windows ? join(process.env.LOCALAPPDATA ?? '', 'anser-launcher') : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'anser-launcher')
const program = windows ? join(config, 'bin', 'anser-launcher.cmd') : join(homedir(), '.local', 'bin', 'anser-launcher')
const app = windows ? join(config, 'app') : join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'anser-launcher')
/** @type {PlayedHub} */
let hub
const tools = realpathSync.native(mkdtempSync(join(tmpdir(), 'anser-tools-')))
/** The settings of the played CLI. */
const played = join(tools, 'claude home')
const script = join(tools, 'claude.mjs')
/** Which PowerShell runs the installer: the one of Windows, unless told. */
const shell = process.env.ANSER_LAUNCHER_SHELL || 'powershell.exe'

/** Not in one go: the played hub answers in this very process.
 * @param {string} file @param {string[]} args @param {{input?: string, env?: object}} [how] @returns {Promise<{code: number | null, out: string, last: string}>} */
function ran(file, args, { input = '', env = {} } = {}) {
  return new Promise((done, failed) => {
    // As somebody types it: each word in quotes, and its old shell takes them away.
    const [first, words] = file.endsWith('.cmd') ? ['cmd.exe', ['/d', '/s', '/c', `"${[file, ...args].map((one) => `"${one}"`).join(' ')}"`]] : [file, args]
    const child = spawn(first, words, { windowsVerbatimArguments: first !== file, timeout: 120_000, env: { ...process.env, PATH: [tools, process.env.PATH].join(delimiter), CLAUDE_CONFIG_DIR: played, ...env } })
    let [stdout, all] = ['', '']
    child.stdout.on('data', (part) => { stdout += part; all += part })
    child.stderr.on('data', (part) => { all += part })
    child.once('error', failed)
    // "exit", not "close": what it leaves running may hold its output.
    child.once('exit', (code) => setTimeout(() => done({ code, out: all, last: stdout.trim().split(/\r?\n/).at(-1) ?? '' }), 100))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

/** The very line that the page of a hub shows. @param {string} [address] @param {string} [language] named, and what it says is then read as UTF-8 */
const installer = (address = hub.address, language = '') => windows
  ? ran(shell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `${language && '[Console]::OutputEncoding = [Text.Encoding]::UTF8; '}& ([scriptblock]::Create((irm ${hub.address}/launcher/install.ps1))) ${address}${language && ` -Language ${language}`}`])
  : ran('sh', ['-c', `curl -fsSL ${hub.address}/launcher/install.sh | sh -s -- ${address}${language && ` --language ${language}`}`])
const running = async () => JSON.parse((await ran(program, ['status', '--json'])).out).running

async function comes(/** @type {() => Promise<unknown>} */ what, /** @type {string} */ hope) {
  for (let round = 0; round < 60; round += 1) {
    if (await what()) return
    await sleep(1000)
  }
  throw new Error(`never came: ${hope}`)
}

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
  for (const name of ['sessions', 'projects/p']) mkdirSync(join(played, name), { recursive: true })
  copyFileSync(new URL('played/claude.mjs', import.meta.url), script)
  if (windows) shim('claude', script, tools)
  else copyFileSync(script, join(tools, 'claude'))
  if (!windows) spawnSync('chmod', ['755', join(tools, 'claude')])
  hub = await new PlayedHub().open()
  hub.files = FILES
})
after(() => hub?.close())

test('installed from its hub by an agent: its last line is what the user runs', async () => {
  const { code, out, last } = await installer()
  assert.equal(code, 0, out)
  assert.ok(/anser-launcher(\.cmd)?"? setup http/.test(last) && last.endsWith(hub.address), last)
  assert.ok(existsSync(program) && existsSync(join(app, 'lib', 'launcher.mjs')) && existsSync(join(app, 'LICENSE')))
  assert.ok(!existsSync(join(app, 'test')) && !existsSync(join(app, 'pack.sh')))
  assert.match((await ran(program, ['--version'])).out, /^\d+\.\d+\.\d+\s*$/)
  assert.equal((await ran(program, ['dance'])).code, 2)
})

test('another file than the one that the sums name is not installed', async () => {
  const bad = join(tools, 'bad')
  mkdirSync(bad)
  for (const name of readdirSync(FILES)) writeFileSync(join(bad, name), readFileSync(join(FILES, name)))
  writeFileSync(join(bad, 'anser-launcher.tar.gz'), 'something else')
  hub.files = bad
  const { code, out } = await installer()
  hub.files = FILES
  assert.notEqual(code, 0)
  assert.match(out.replace(/\s+/g, ' '), /is not the file that/)
})

test('in Chinese when that is named, whatever letters the download is taken for', async () => {
  // As GitHub gives it: no word about its letters.
  hub.letters = ''
  const wrong = await installer('http://hub.example.com', 'zh-TW')
  assert.notEqual(wrong.code, 0)
  assert.match(wrong.out.replace(/\s+/g, ''), /雁書的網址要用https:\/\/開頭，後面不要加別的：/)
  // PowerShell tells no small letters from capitals, and the program does.
  const right = await installer(hub.address, windows ? 'zh-cn' : 'zh-CN')
  hub.letters = '; charset=utf-8'
  assert.equal(right.code, 0, right.out)
  assert.match(right.out, /请用户自己在终端运行这一行：/)
  assert.ok(/anser-launcher(\.cmd)?"? setup http/.test(right.last) && right.last.endsWith(hub.address), right.last)
  // It stays so, until somebody says otherwise.
  assert.match((await ran(program, ['dance'])).out, /卸载启动器/)
  assert.equal((await ran(program, ['set', 'language', 'en'])).code, 0)
  assert.match((await ran(program, ['dance'])).out, /agents that are open stay open/)
})

/** What stands in the registry for the sign-in, or nothing. */
const atSignIn = async () => (await registry('Software\\Microsoft\\Windows\\CurrentVersion\\Run', `anser-launcher-${nameOf(hub.address)}`)) ?? ''

/** What a power cut and the next sign-in do to the launcher. @param {number[]} more what ends with it @param {() => Promise<void>} meanwhile */
async function off(more = [], meanwhile = async () => {}) {
  const pid = await running()
  for (const one of [pid, ...more]) process.kill(one, 'SIGKILL')
  await meanwhile()
  if (windows) execFileSync(powershell(), ['-NoProfile', '-NonInteractive', '-Command', `$null = ([wmiclass]'Win32_Process').Create($env:LINE)`], { env: { ...plain(), LINE: await atSignIn() } })
  await comes(async () => ![null, pid].includes(await running()), 'started again by the system')
}
const sessions = () => readdirSync(join(played, 'sessions')).map((name) => JSON.parse(readFileSync(join(played, 'sessions', name), 'utf8')))
const alive = (/** @type {number} */ pid) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
/** The living process of a conversation. @param {string} session */
const pidOf = (session) => sessions().find((one) => one.sessionId === session && alive(one.pid))?.pid
const is = (/** @type {string} */ run, /** @type {string} */ state) => until(() => hub.run(run)?.state === state, () => `${run} ${state}: ${JSON.stringify(hub.run(run))}\n${readFileSync(join(config, readdirSync(config).find((name) => name.startsWith('127')) ?? '', 'launcher.log'), 'utf8')}`, 90_000)

test('let in, started by the system, and back after a hard end', async () => {
  const { code, out } = await ran(program, ['setup', hub.address, '--yes'], { input: 'cc_right\n' })
  assert.equal(code, 0, out)
  assert.match(out, /starts when you sign in/)
  await until(() => hub.report, 'its first report', 30_000)
  assert.ok(await running())
  // The network is not there yet when it starts: it says so, and goes on asking.
  const { port } = new URL(hub.address)
  await off([], () => hub.close())
  const folder = readdirSync(config).find((name) => name.startsWith('127')) ?? ''
  await until(() => readFileSync(join(config, folder, 'launcher.log'), 'utf8').includes('hub: NO_CONNECTION'), 'a word of it in its log', 60_000)
  hub.reports = []
  await hub.open(Number(port))
  await until(() => hub.report, 'its first report after that', 90_000)
  assert.equal((await ran(program, ['restart'])).code, 0)
  assert.match((await ran(program, ['update', '--yes'])).out, /is the newest/)
  const doctor = (await ran(program, ['doctor'])).out
  for (const line of [/ok +runs/, /ok +starts when you sign in/, windows ? /ok +terminals of its own/ : /ok +tmux/]) assert.match(doctor, line)
})

const SESSION = randomUUID()
const shop = join(tools, 'web shop 中文')

test('after a power cut its agents come back by one press, a new one is opened, and an update ends none of them', async () => {
  mkdirSync(shop)
  writeFileSync(join(played, 'projects', 'p', `${SESSION}.jsonl`), '{}\n')
  const byHand = spawn(process.execPath, [script, '--resume', SESSION], { cwd: shop, env: { ...process.env, CLAUDE_CONFIG_DIR: played }, stdio: 'ignore' })
  hub.know({ agent_id: 'a-one', session: SESSION })
  await until(() => hub.agent('a-one')?.state === 'open', () => JSON.stringify(hub.report), 60_000)
  await off([byHand.pid ?? 0])
  await until(() => hub.agent('a-one')?.state === 'cut', () => JSON.stringify(hub.report), 60_000)
  hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await is('r-1', 'open')
  // What came back from there goes the same way.
  const holders = windows ? readdirSync(config).filter((name) => name.endsWith('.terminals')).flatMap((name) => readdirSync(join(config, name)).map((file) => JSON.parse(readFileSync(join(config, name, file), 'utf8')).holder.pid)) : []
  assert.equal(holders.length, windows ? 1 : 0)
  await off([pidOf(SESSION), ...holders])
  await until(() => hub.agent('a-one')?.state === 'cut', () => JSON.stringify(hub.report), 60_000)
  hub.ask({ run: 'r-2', do: 'resume', agent_id: 'a-one' })
  await is('r-2', 'open')
  const [call] = readFileSync(join(played, 'calls.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)).slice(-1)
  assert.deepEqual([realpathSync.native(call.cwd), call.args[call.args.indexOf('--resume') + 1]], [shop, SESSION])
  hub.ask({ run: 'r-3', do: 'start', cli: 'claude-code', name: 'web ✨', beside: 'a-one', join: { group: 'g-abc123', address: 'someone@example.com', code: 'ic_aninvitation' } })
  await is('r-3', 'open')
  // For a while only: was one opened twice, or has a program that is none of them the number of one that has ended?
  const byNumber = sessions().map(({ pid }) => pid).filter(alive)
  const calls = readFileSync(join(played, 'calls.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const ofOne = calls.filter(({ args }) => args.includes(SESSION)).length
  const open = calls.slice(-2).map(({ pid }) => pid)
  console.log(`THREE by number ${byNumber.length}, starts ${calls.length}, of a-one ${ofOne} (1 by hand, 2 by a press), of others ${calls.length - ofOne}, last two alive ${open.filter(alive).length}`)
  if (byNumber.length !== 2 || calls.length !== 4) {
    const now = () => byNumber.map((pid) => `${pid} ${alive(pid) ? 'there' : 'gone'}`).join(', ')
    const before = now()
    let who = ''
    if (windows) {
      const ask = `foreach ($p in ([wmisearcher]'select ProcessId, CreationDate, CommandLine from Win32_Process where ${byNumber.map((pid) => `ProcessId = ${pid}`).join(' or ')}').Get()) { [Console]::Out.WriteLine("  $($p.ProcessId) since $($p.CreationDate): $($p.CommandLine)") }`
      try { who = execFileSync(powershell(), ['-NoProfile', '-NonInteractive', '-Command', ask], { encoding: 'utf8', timeout: 20_000 }) } catch (error) { who = String(error) }
    }
    console.log(['THREE ODD', `  starts: ${calls.map(({ pid, args }) => `${pid} ${args.includes(SESSION) ? 'a-one' : 'new'}`).join(', ')}`, `  first look: ${before}`, `  after the question: ${now()}`, ...who.trimEnd().split(/\r?\n/).map((line) => line.slice(0, 300)), `  session files: ${JSON.stringify(sessions().map(({ pid, sessionId, startedAt }) => ({ pid, sessionId, startedAt })))}`, `  now ${Date.now()}`, 'THREE END'].join('\n'))
  }
  assert.equal(calls.length, 4, 'opened more often than asked')
  assert.equal(open.filter(alive).length, 2)
  for (const id of ['a-one', 'r-3']) assert.match((await ran(program, ['open', id])).out, /not a terminal|Only in a terminal/, id)

  // The next version: the same files but for its number.
  const next = join(tools, 'next')
  mkdirSync(next)
  const tar = windows ? join(process.env.SystemRoot ?? '', 'System32', 'tar.exe') : 'tar'
  // With no folder in its words: it may not know the letters.
  copyFileSync(join(FILES, 'anser-launcher.tar.gz'), join(next, 'anser-launcher.tar.gz'))
  execFileSync(tar, ['-xzf', 'anser-launcher.tar.gz'], { cwd: next })
  const file = join(next, 'anser-launcher', 'package.json')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), version: '9.9.9' }))
  execFileSync(tar, ['-czf', 'anser-launcher.tar.gz', 'anser-launcher'], { cwd: next })
  writeFileSync(join(next, 'anser-launcher.sha256'), `${createHash('sha256').update(readFileSync(join(next, 'anser-launcher.tar.gz'))).digest('hex')}  anser-launcher.tar.gz\n`)
  hub.files = next
  const update = await ran(program, ['update', '--yes'])
  assert.match(update.out, /Updated to 9\.9\.9/)
  assert.match((await ran(program, ['--version'])).out, /9\.9\.9/)
  assert.ok(open.every(alive), 'an update ended them')
  // Known again by the new one, and closed when somebody presses.
  for (const run of ['r-2', 'r-3']) {
    hub.ask({ run, do: 'stop' })
    await is(run, 'closed')
  }
  assert.deepEqual(open.filter(alive), [])
})

test('taken off the sign-in, and gone without a trace', async () => {
  assert.equal((await ran(program, ['autostart', 'off'])).code, 0)
  assert.ok(await running(), 'taking it off the sign-in ended it')
  assert.match((await ran(program, ['doctor'])).out, /MISSING starts when you sign in/)
  assert.equal((await ran(program, ['autostart', 'on'])).code, 0)
  const last = await running()
  const removed = await ran(program, ['uninstall', '--yes'])
  assert.match(removed.out, /Removed/)
  assert.ok(hub.left)
  assert.throws(() => process.kill(last, 0))
  const left = [program, app, config, ...(process.platform === 'darwin' ? readdirSync(join(homedir(), 'Library', 'LaunchAgents')).filter((name) => name.includes('anser')) : [])]
  assert.deepEqual(left.filter((path) => existsSync(path) || path.endsWith('.plist')), [], removed.out)
  if (process.platform === 'linux') assert.ok(!(await ran('systemctl', ['--user', 'list-unit-files'])).out.includes('anser'))
  if (windows) {
    assert.equal(await atSignIn(), '')
    assert.ok(!execFileSync('reg.exe', ['query', 'HKCU\\Environment'], { encoding: 'utf8' }).includes('anser-launcher'), 'still in the PATH')
  }
  rmSync(tools, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
})
