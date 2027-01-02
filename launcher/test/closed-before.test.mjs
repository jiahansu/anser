/** Agents whose conversation was over before the launcher came: found by the names of the files, and by nothing that stands in them. */
import assert from 'node:assert/strict'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Antigravity } from '../lib/antigravity.mjs'
import { ClaudeCode } from '../lib/claude-code.mjs'
import { readJson } from '../lib/files.mjs'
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
  // Its folder is back, and it is an agent like any other; the other one of two is gone, and nothing is left to guess.
  mkdirSync(moved.cwd)
  rmSync(world.project('works/a b'), { recursive: true })
  await until(() => !why('a-moved')?.[2] && !why('a-twin')?.[2])
  assert.equal(world.hub.agent('a-twin').folder, 'works/a-b')
  world.hub.ask({ run: 'r-4', do: 'resume', agent_id: 'a-moved' })
  await until(() => world.hub.run('r-4')?.state === 'open')
  assert.equal(world.opened()[0].cwd, moved.cwd)
})

test('a folder on a drive that does not answer: nothing is said of it, and nothing else waits for it', { skip: none }, async (t) => {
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
  assert.deepEqual([asked, world.hub.agent('a-away').state, world.hub.agent('a-away').why], [1, 'seen', undefined])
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
