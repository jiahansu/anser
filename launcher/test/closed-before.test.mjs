/** Agents whose conversation was over before the launcher came: found by the names of the files, and by nothing that stands in them. */
import assert from 'node:assert/strict'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { dirname, join, parse } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Antigravity } from '../lib/antigravity.mjs'
import { ClaudeCode } from '../lib/claude-code.mjs'
import { readJson, writeJson } from '../lib/files.mjs'
import { alike, called } from '../lib/folders.mjs'
import { command, none, until, World } from './played/world.mjs'

const ofAgy = { skip: none || (process.platform === 'win32' && 'not opened there') }

test('closed before the launcher came: told as not open, with the time of its last words, and opened by a press in its own folder', { skip: none }, async (t) => {
  const world = await World.make(t)
  const [shop, other] = [world.closed('works/web shop 中文'), world.closed('secret-plans')]
  const last = new Date('2026-11-05T06:07:08Z')
  utimesSync(shop.file, last, last)
  // Nobody may read what stands in it, and nobody has to.
  if (process.platform !== 'win32') for (const { file } of [shop, other]) chmodSync(file, 0)
  world.hub.know({ agent_id: 'a-one', session: shop.session }, { agent_id: 'a-away', session: '11111111-1111-4111-8111-111111111111' })
  const { launcher, log } = world.launcher()
  await until(() => world.hub.agent('a-one'))
  const { state, since, folder } = world.hub.agent('a-one')
  assert.deepEqual([state, new Date(since).getTime(), folder], ['seen', last.getTime(), 'works/web shop 中文'])
  assert.deepEqual(world.hub.report.agents.map((/** @type {any} */ one) => one.agent_id), ['a-one'])
  if (process.platform !== 'win32') chmodSync(shop.file, 0o600)
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.agent('a-one')?.state === 'open' && world.hub.run('r-1')?.state === 'open')
  const [call, more] = world.opened()
  assert.deepEqual([call.cwd, call.args[call.args.indexOf('--resume') + 1], more], [shop.cwd, shop.session, undefined])
  // One that the hub hears of later, and one that is written later.
  const late = world.closed('works/late')
  world.hub.know(...world.hub.agents, { agent_id: 'a-late', session: late.session })
  await until(() => world.hub.agent('a-late')?.state === 'seen')
  await launcher.look()
  const said = world.hub.bodies.join('\n') + readFileSync(world.home.path('seen.json'), 'utf8') + log.join('\n')
  assert.ok(!said.includes(other.session) && !said.includes('secret-plans'), 'told or noted what is no agent')
  assert.ok(!world.hub.bodies.join('\n').includes(shop.session))
})

test('every folder that it could be, by the list of Claude Code, and none where that names none', async (t) => {
  const world = await World.make(t)
  const claude = new ClaudeCode({ program: world.program, home: world.claudeHome })
  const folders = async (/** @type {string} */ id) => (await claude.lies(id))?.folders.toSorted()
  assert.deepEqual(claude.kept(), [])
  const one = world.closed('works/a-b')
  const ids = claude.kept()
  assert.deepEqual(ids, [one.session])
  assert.equal(claude.kept(), ids, 'not read again as long as nothing is new')
  assert.deepEqual(await folders(one.session), [one.cwd])
  // Another folder of the same name to Claude Code.
  const two = world.closed('works/a b')
  assert.deepEqual(claude.kept().toSorted(), [one.session, two.session].toSorted())
  assert.deepEqual(await folders(one.session), [one.cwd, two.cwd].toSorted())
  writeFileSync(join(world.claudeHome, '.claude.json'), '{}')
  assert.deepEqual(await folders(one.session), [])
  assert.equal(await claude.lies('11111111-1111-4111-8111-111111111111'), null)
  // What a helper of a conversation has written is no conversation.
  writeFileSync(join(world.claudeHome, 'projects', readdirSync(join(world.claudeHome, 'projects')).find((name) => name !== 'p') ?? '', 'agent-abc.jsonl'), '')
  assert.equal(claude.kept().length, 2)
})

test('two folders with Chinese names of one length are one to Claude Code: never opened in the other one, also when its own is away', { skip: none }, async (t) => {
  const world = await World.make(t)
  const [own] = [world.closed('works/甲案'), world.closed('works/乙案')]
  rmSync(own.cwd, { recursive: true })
  world.hub.know({ agent_id: 'a-one', session: own.session })
  const { launcher } = world.launcher()
  const is = () => world.hub.agent('a-one') && [world.hub.agent('a-one').folder, world.hub.agent('a-one').why]
  await until(is)
  assert.deepEqual(is(), [null, 'FOLDER_UNKNOWN'])
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-one' })
  await until(() => world.hub.run('r-1')?.state === 'failed')
  assert.deepEqual([world.hub.run('r-1').error, world.opened().length], ['FOLDER_UNKNOWN', 0])
  mkdirSync(own.cwd)
  await launcher.look()
  await launcher.look()
  assert.deepEqual(is(), [null, 'FOLDER_UNKNOWN'])
  // As it is said to do: opened there by hand once.
  const { kill } = await world.openByHand('works/甲案', own.session)
  await until(() => world.hub.agent('a-one')?.state === 'open')
  await kill('SIGTERM')
  await until(() => world.hub.agent('a-one')?.state !== 'open')
  assert.deepEqual(is(), ['works/甲案', undefined])
})

test('a folder that Claude Code does not list, for it lies in a repository, has the name of one that it lists: not known', { skip: none }, async (t) => {
  const world = await World.make(t)
  const [inside, alone] = [world.closed('works/shop/api'), world.closed('works/shop/web')]
  const beside = world.closed('works/shop-api')
  const file = join(world.claudeHome, '.claude.json')
  const list = (/** @type {string[]} */ ...all) => writeFileSync(file, JSON.stringify({ projects: Object.fromEntries(all.map((one) => [one.replaceAll('\\', '/'), {}])) }))
  list(world.project('works/shop'), beside.cwd)
  world.hub.know({ agent_id: 'a-in', session: inside.session }, { agent_id: 'a-alone', session: alone.session }, { agent_id: 'a-beside', session: beside.session })
  world.launcher()
  const is = (/** @type {string} */ id) => world.hub.agent(id) && [world.hub.agent(id).folder, world.hub.agent(id).why]
  await until(() => is('a-in') && is('a-alone') && is('a-beside'))
  assert.deepEqual(['a-in', 'a-alone', 'a-beside'].map(is), [[null, 'FOLDER_UNKNOWN'], [null, 'FOLDER_UNKNOWN'], [null, 'FOLDER_UNKNOWN']])
  // Listed and gone, while the other one is there: that one may be it.
  rmSync(beside.cwd, { recursive: true })
  await sleep(700)
  assert.deepEqual(is('a-beside'), [null, 'FOLDER_UNKNOWN'])
  rmSync(inside.cwd, { recursive: true })
  await until(() => is('a-beside')?.[1] === 'FOLDER_GONE')
  mkdirSync(beside.cwd)
  await until(() => is('a-beside')?.[1] === undefined)
  assert.equal(is('a-beside')?.[0], 'works/shop-api')
})

test('every folder of one name is found, and what may not be read is no "there is none"', async (t) => {
  const world = await World.make(t)
  const all = ['x/a b/c', 'x/a-b/c', 'x/a/b-c', 'x/a/b/c'].map((name) => world.project(name))
  for (const name of ['x/a b/d', 'x/ab/c', 'x/a']) world.project(name)
  writeFileSync(join(world.folder, 'x', 'a', 'b.c'), '')
  if (process.platform !== 'win32') symlinkSync(all[0], join(world.folder, 'x', 'a', 'b_c'))
  const [name, { root }] = [called(all[0]), parse(all[0])]
  assert.deepEqual((await alike(name, root))?.toSorted(), all.toSorted())
  assert.deepEqual(await alike(`${name}-e`, root), [])
  const no = (/** @type {string} */ code) => /** @type {any} */ (async (/** @type {string} */ path, /** @type {any} */ how) => {
    if (path === join(world.folder, 'x', 'a')) throw Object.assign(new Error(code), { code })
    return readdir(path, how)
  })
  assert.equal(await alike(name, root, no('EPERM')), null)
  assert.equal((await alike(name, root, no('EACCES')))?.length, 2)
})

test('a folder of conversations that cannot be read hides only what lies in it, and is named nowhere', { skip: none || (process.platform === 'win32' && 'rights are others there') || (process.getuid?.() === 0 && 'root may read all') }, async (t) => {
  const world = await World.make(t)
  const [one, secret] = [world.closed('works/one'), world.closed('secret-plans')]
  const folder = dirname(secret.file)
  chmodSync(folder, 0)
  world.atEnd(async () => existsSync(folder) && chmodSync(folder, 0o700))
  world.hub.know({ agent_id: 'a-one', session: one.session }, { agent_id: 'a-two', session: secret.session })
  const { log } = world.launcher()
  await until(() => world.hub.agent('a-one'))
  assert.deepEqual([world.hub.agent('a-one').folder, world.hub.agent('a-two')], ['works/one', undefined])
  chmodSync(folder, 0o700)
  await until(() => world.hub.agent('a-two'))
  assert.ok(!log.join('\n').includes('secret-plans'))
})

test('Antigravity: what its service holds and has several folders, or none, is never opened in the folder of the service', ofAgy, async (t) => {
  const world = await World.make(t)
  world.antigravity()
  const [several, no, one] = [await world.agyClosed('works/a', ['/a', '/b']), await world.agyClosed('works/b', []), await world.agyClosed('works/c')]
  const ids = ['a-several', 'a-none', 'a-one']
  world.hub.know(...[several, no, one].map(({ session }, index) => ({ agent_id: ids[index], cli: 'antigravity', session })))
  // As an earlier launcher has noted it.
  const since = Date.now() - 3600_000
  writeJson(world.home.path('seen.json'), { 'a-several': { cli: 'antigravity', session: several.session, cwd: '/', state: 'closed', since }, 'a-one': { cli: 'antigravity', session: one.session, cwd: '/', state: 'cut', since } })
  /** @type {[number, string[]][]} */
  const services = []
  world.running = async () => services
  world.launcher()
  const is = () => ids.map((id) => [world.hub.agent(id)?.state, world.hub.agent(id)?.folder, world.hub.agent(id)?.why])
  await until(() => world.hub.agent('a-none'))
  await until(() => world.hub.agent('a-one')?.folder)
  assert.deepEqual(is(), [['closed', null, 'FOLDER_UNKNOWN'], ['seen', null, 'FOLDER_UNKNOWN'], ['cut', 'works/c', undefined]])
  // Another one of it, that goes on where it was started.
  const elsewhere = world.project('works/elsewhere')
  const pids = [world.agyHolds(several.session, '/'), world.agyHolds(no.session, elsewhere), world.agyHolds(one.session, elsewhere)]
  mkdirSync(join(world.agyHome, 'daemon'), { recursive: true })
  services.push(...pids.slice(1).map((pid) => /** @type {[number, string[]]} */ ([pid, ['/somewhere/agy', 'server', 'run']])))
  await until(() => is().every(([state]) => state === 'open'))
  assert.deepEqual(is().map(([, folder]) => folder), [null, null, 'works/c'])
  for (const pid of pids) process.kill(pid, 'SIGKILL')
  await until(() => is().every(([state]) => state !== 'open'))
  assert.deepEqual(is().map(([, folder, why]) => [folder, why]), [[null, 'FOLDER_UNKNOWN'], [null, 'FOLDER_UNKNOWN'], ['works/c', undefined]])
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-several' })
  await until(() => world.hub.run('r-1')?.state === 'failed')
  assert.deepEqual([world.hub.run('r-1').error, world.agyOpened().length], ['FOLDER_UNKNOWN', pids.length])
  // Opened by hand in a folder of its user's, and then held by the service once more: that folder is known from then on.
  const mine = world.agyHolds(several.session, world.project('works/mine'))
  await until(() => is()[0][1] === 'works/mine')
  process.kill(mine, 'SIGKILL')
  await until(() => is()[0][0] !== 'open')
  const again = world.agyHolds(several.session, '/')
  await until(() => is()[0][0] === 'open')
  process.kill(again, 'SIGKILL')
  await until(() => is()[0][0] !== 'open')
  assert.deepEqual(is()[0].slice(1), ['works/mine', undefined])
})

test('Antigravity: by its own list of folders, and the look leaves nothing behind', ofAgy, async (t) => {
  const world = await World.make(t)
  world.antigravity()
  const one = await world.agyClosed('works/web shop 中文')
  const two = await world.agyClosed('works/two', ['/a', '/b'])
  world.hub.know({ agent_id: 'a-agy', cli: 'antigravity', session: one.session }, { agent_id: 'a-two', cli: 'antigravity', session: two.session })
  world.launcher()
  await until(() => world.hub.agent('a-agy')?.state === 'seen')
  assert.equal(world.hub.agent('a-agy').folder, 'works/web shop 中文')
  const several = world.hub.agent('a-two')
  assert.deepEqual([several.state, several.folder, several.why], ['seen', null, 'FOLDER_UNKNOWN'])
  assert.deepEqual(readdirSync(world.agyHome).filter((name) => name.startsWith('conversation_summaries')), ['conversation_summaries.db'])
  assert.ok(!world.hub.bodies.join('\n').includes('a title'))
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-agy' })
  await until(() => world.hub.agent('a-agy')?.state === 'open' && world.hub.run('r-1')?.state === 'open')
  const [{ cwd, args }] = world.agyOpened()
  assert.deepEqual([cwd, args[args.indexOf('--conversation') + 1]], [one.cwd, one.session])
})

test('the list of Antigravity while it writes there, and as a power cut leaves it', ofAgy, async (t) => {
  const world = await World.make(t)
  world.antigravity()
  await world.agyClosed('works/before')
  const { session, cwd, list } = await world.agyClosed('works/web shop 中文', undefined, true)
  const agy = (/** @type {string} */ home) => new Antigravity({ program: world.agy, home })
  const after = join(world.folder, 'after')
  cpSync(join(world.folder, '.gemini'), after, { recursive: true, filter: (from) => !from.endsWith('-shm') })
  assert.ok(existsSync(join(after, 'antigravity-cli', 'conversation_summaries.db-wal')))
  for (const home of [join(world.folder, '.gemini'), after]) assert.deepEqual((await agy(home).lies(session))?.folders, [cwd])
  list.close()
})

test('the background service of Antigravity: what it holds lies in the folder of its list; an old one may hold what nobody sees', ofAgy, async (t) => {
  const world = await World.make(t)
  world.antigravity()
  const { session, cwd } = await world.agyClosed('works/report')
  const service = /** @type {[number, string[]]} */ ([4711, ['/somewhere/agy', 'remote-control', 'serve']])
  const daemon = join(world.agyHome, 'daemon')
  mkdirSync(daemon)
  let runs = [service]
  const agy = new Antigravity({ program: world.agy, home: join(world.folder, '.gemini'), running: async () => runs })
  const is = (/** @type {object} */ what) => writeFileSync(join(daemon, 'cli-server.json'), JSON.stringify(what))
  assert.equal(await agy.hides(), true, 'it does not say which version it is')
  for (const [version, hides] of /** @type {[string, boolean][]} */ ([['1.5.29', true], ['1.5.30', false], ['1.5.31', false], ['1.6.0', false], ['1.4.99', true], ['2.0.0', false], ['', true]])) {
    is({ pid: 4711, version })
    assert.equal(await agy.hides(), hides, version)
  }
  is({ pid: 1, version: '1.6.7' })
  assert.equal(await agy.hides(), true, 'that was another one')
  // In a home with a space in its name, as the Mac tells it.
  runs = [[4712, '/Users/some body/.local/bin/agy remote-control serve'.split(' ')]]
  assert.equal(await agy.hides(), true)
  runs = [[4711, ['/somewhere/agy', '--no-server']], [4712, ['vim', 'agy', 'remote-control', 'serve']], [4713, []]]
  assert.equal(await agy.hides(), false)

  world.running = async () => [service]
  is({ pid: 4711, version: '1.5.1' })
  world.hub.know({ agent_id: 'a-agy', cli: 'antigravity', session })
  const { launcher } = world.launcher()
  await until(() => world.hub.report)
  await launcher.look()
  await launcher.look()
  const offer = () => world.hub.report.clis.find((/** @type {any} */ one) => one.cli === 'antigravity').resume
  const agent = () => [world.hub.agent('a-agy')?.state, world.hub.agent('a-agy')?.folder, world.hub.agent('a-agy')?.why, offer()]
  assert.deepEqual(agent(), ['seen', 'works/report', 'OLD_SERVICE', true])
  assert.deepEqual(JSON.parse(readFileSync(world.home.path('last.json'), 'utf8')).blind, ['antigravity'])
  is({ pid: 4711, version: '1.6.4' })
  await until(() => world.hub.agent('a-agy') && !world.hub.agent('a-agy').why)
  assert.deepEqual(agent(), ['seen', 'works/report', undefined, true])
  // An old one again, and a press from before that: not opened, for it may be open there.
  is({ pid: 4711, version: '1.5.1' })
  world.hub.ask({ run: 'r-1', do: 'resume', agent_id: 'a-agy' })
  await until(() => world.hub.run('r-1')?.state === 'failed')
  assert.deepEqual([world.hub.run('r-1').error, world.agyOpened().length], ['CANNOT_TELL', 0])
  is({ pid: 4711, version: '1.6.4' })
  // A newer one that holds it: it runs in the root of the disk.
  const pid = world.agyHolds(session, '/')
  await until(() => world.hub.agent('a-agy')?.state === 'open')
  assert.equal(world.hub.agent('a-agy').folder, 'works/report')
  assert.deepEqual((await agy.sessions()).map((one) => [one.pid, one.cwd]), [[pid, cwd]])
})

test('one that cannot be opened is told too, with the reason, and a press says the same', { skip: none }, async (t) => {
  const world = await World.make(t)
  const [moved, twin, gone] = [world.closed('works/moved'), world.closed('works/a-b'), world.closed('works/gone')]
  world.closed('works/a b')
  rmSync(moved.cwd, { recursive: true })
  world.hub.know({ agent_id: 'a-moved', session: moved.session }, { agent_id: 'a-twin', session: twin.session }, { agent_id: 'a-gone', session: gone.session })
  world.launcher()
  const why = (/** @type {string} */ id) => world.hub.agent(id) && [world.hub.agent(id).state, world.hub.agent(id).folder, world.hub.agent(id).why]
  await until(() => why('a-moved') && why('a-gone'))
  assert.deepEqual([why('a-moved'), why('a-twin'), why('a-gone')], [['seen', 'works/moved', 'FOLDER_GONE'], ['seen', null, 'FOLDER_UNKNOWN'], ['seen', 'works/gone', undefined]])
  // Known by now, and its conversation is taken away.
  rmSync(gone.file)
  await until(() => why('a-gone')?.[2] === 'CONVERSATION_GONE')
  for (const [run, id, error] of [['r-1', 'a-moved', 'FOLDER_GONE'], ['r-2', 'a-twin', 'FOLDER_UNKNOWN'], ['r-3', 'a-gone', 'CONVERSATION_GONE']]) {
    world.hub.ask({ run, do: 'resume', agent_id: id })
    await until(() => world.hub.run(run)?.state === 'failed')
    assert.equal(world.hub.run(run).error, error)
  }
  assert.equal(world.opened().length, 0)
  // What is never told: the two places that it could be.
  for (const word of ['a-b', 'a b', twin.session]) assert.ok(!world.hub.bodies.join('\n').includes(word), word)
  const { done, out } = command(world, ['status'])
  await done
  assert.match(out(), /a-twin +not open +its folder cannot be told: [^]*a-moved +not open +\S.*moved   its folder is gone|a-moved +not open +\S.*moved   its folder is gone[^]*a-twin +not open +its folder cannot be told: /)
  // Its folder is back, and it is an agent like any other. One of two is gone: it may have been the one of this agent.
  mkdirSync(moved.cwd)
  rmSync(twin.cwd, { recursive: true })
  await until(() => !why('a-moved')?.[2])
  assert.deepEqual(why('a-twin'), ['seen', null, 'FOLDER_UNKNOWN'])
  rmSync(world.project('works/a b'), { recursive: true })
  await until(() => why('a-twin')?.[2] === 'FOLDER_GONE')
  assert.ok(!readFileSync(world.home.path('seen.json'), 'utf8').includes('a-twin'))
  world.hub.ask({ run: 'r-4', do: 'resume', agent_id: 'a-moved' })
  await until(() => world.hub.run('r-4')?.state === 'open')
  assert.equal(world.opened()[0].cwd, moved.cwd)
})

test('a folder on a drive that does not answer: it is not known, and nothing else waits for it', { skip: none }, async (t) => {
  const world = await World.make(t)
  const [away, gone] = [world.closed('works/away'), world.closed('works/gone')]
  rmSync(gone.cwd, { recursive: true })
  world.hub.know({ agent_id: 'a-away', session: away.session }, { agent_id: 'a-gone', session: gone.session })
  const { launcher } = world.launcher()
  const { stat } = launcher.folders
  let asked = 0
  let answer = () => {}
  launcher.folders.stat = /** @type {typeof stat} */ (async (/** @type {string} */ path) => {
    if (path !== away.cwd) return stat(path)
    asked += 1
    await new Promise((resolve) => (answer = () => resolve(null)))
    return stat(path)
  })
  await until(() => asked && world.hub.agent('a-away'), undefined, 15_000)
  await launcher.look()
  await launcher.look()
  assert.deepEqual([asked, world.hub.agent('a-away').state, world.hub.agent('a-away').why], [1, 'seen', 'FOLDER_UNKNOWN'])
  rmSync(away.cwd, { recursive: true })
  answer()
  await until(() => world.hub.agent('a-gone')?.why === 'FOLDER_GONE', undefined, 15_000)
  launcher.folders.stat = stat
  answer()
  await until(() => world.hub.agent('a-away')?.why === 'FOLDER_GONE', undefined, 15_000)
})

test('a list that comes while it asks: what is noted with it was judged by it', { skip: none }, async (t) => {
  const world = await World.make(t)
  const [open, shut] = [await world.openByHand('works/open'), world.closed('works/shut')]
  const { launcher } = world.launcher()
  const [cli] = launcher.clis
  let told = false
  cli.hides = async () => {
    // Its second question is on its way: this look is the one of every half minute, and not that of a list.
    if (!told && world.hub.polls > 1) {
      told = true
      world.hub.know({ agent_id: 'a-open', session: open.session }, { agent_id: 'a-shut', session: shut.session })
    }
    await sleep(400)
    return false
  }
  const noted = (/** @type {string} */ name) => readJson(world.home.path(name), /** @type {any} */ ({}))
  await until(() => noted('list.json').agents?.length === 2 && noted('last.json').mark === noted('list.json').mark)
  const seen = noted('seen.json')
  assert.deepEqual([seen['a-open']?.state, seen['a-shut']?.state], ['open', 'seen'])
})
