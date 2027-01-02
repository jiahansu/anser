/** The launcher at work: looks at the computer, tells the hub, and does what the hub may ask for (contract, section 17). */
import { existsSync, realpathSync, rmSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { lock, readJson, writeJson } from './files.mjs'
import { computer, isIn, system } from './home.mjs'
import { Patience, Refused } from './hub.mjs'
import { judge } from './judge.mjs'
import { lockName, tagOf } from './key.mjs'
import { identify, self } from './processes.mjs'

/**
 * @typedef {import('./judge.mjs').Known} Known
 * @typedef {import('./judge.mjs').Tagged} Tagged
 * @typedef {import('./claude-code.mjs').ClaudeCode} Cli
 * @typedef {'starting' | 'open' | 'closed' | 'failed' | 'unknown'} RunState
 * @typedef {{run: string, do: string, came: number, state: RunState, agent_id?: string, cli?: string, session?: string, name?: string,
 *   pid?: number, start?: number | null, error?: string, waits_for?: string | null, told?: RunState, ended?: number}} Run
 *   `told`: the state that the hub has taken in
 * @typedef {{look: number, settle: number, watch: number, late: number, chance: () => number, pace: number}} Times
 */

const KEEP_RUNS_MS = 7 * 24 * 3600_000
/** @param {RunState} state */
const isOver = (state) => state === 'closed' || state === 'failed' || state === 'unknown'

/** Its message is a word of the contract. */
class Failed extends Error {}

export class Launcher {
  #wake = new AbortController()
  #dirty = false
  #sent = ''
  #first = true
  /** One look at a time: two would each judge from what the other has not written yet. @type {Promise<void>} */
  #looking = Promise.resolve()
  /** What the last look saw of this user's agents. @type {Tagged[]} */
  #sessions = []
  /** Every conversation of the last look, by its process: never written down, never told. @type {Map<number, string>} */
  #conversations = new Map()
  /** @type {Map<string, string>} */
  #versions = new Map()
  /** @type {Map<string, Promise<void>>} */
  #jobs = new Map()
  /** @type {Set<string>} */
  #stopping = new Set()

  /**
   * @param {{home: import('./home.mjs').Home, hub: import('./hub.mjs').Hub, clis: Cli[], place: import('./tmux.mjs').Tmux, version: string,
   *   log?: (line: string) => void, times?: Partial<Times>}} parts
   */
  constructor({ home, hub, clis, place, version, log = () => {}, times = {} }) {
    this.home = home
    this.hub = hub
    this.clis = clis
    this.place = place
    this.version = version
    this.log = log
    /** @type {Times} */
    this.times = { look: 30_000, settle: 60_000, watch: 500, late: 60_000, chance: Math.random, pace: 1, ...times }
    /** @type {Record<string, Known>} */
    this.agents = readJson(home.path('seen.json'), {})
    /** @type {{mark: string | null, agents: import('./judge.mjs').Listed[]}} */
    this.list = readJson(home.path('list.json'), { mark: null, agents: [] })
    /** @type {Record<string, Run>} */
    this.runs = readJson(home.path('runs.json'), {})
    /** @type {number | null} */
    this.last = readJson(home.path('last.json'), { at: null }).at
    this.stopped = existsSync(home.path('stopped.json'))
    this.revoked = false
  }

  /** Until `until` is aborted, or the key is revoked. @param {AbortSignal} until @returns {Promise<'stopped' | 'revoked'>} */
  async work(until) {
    const end = new AbortController()
    const stop = () => end.abort()
    until.addEventListener('abort', stop, { once: true })
    if (until.aborted) stop()
    await this.#pickUp()
    const others = [this.#looks(end.signal), this.#reports(end.signal)]
    try {
      await this.#polls(end.signal)
    } finally {
      until.removeEventListener('abort', stop)
      end.abort()
      this.#wake.abort()
      await Promise.all([...others, ...this.#jobs.values()])
    }
    return this.revoked ? 'revoked' : 'stopped'
  }

  // --- what is so on this computer ---

  look() {
    const next = this.#looking.then(() => this.#look())
    this.#looking = next.catch(() => {})
    return next
  }

  async #look() {
    /** @type {Tagged[]} */
    const sessions = []
    for (const cli of this.clis) {
      for (const one of await cli.sessions()) sessions.push({ ...one, cli: cli.cli, tag: tagOf(this.hub.key, cli.cli, one.id) })
    }
    const now = Date.now()
    const after = judge(this.agents, sessions, this.list.agents, { now, first: this.#first, last: this.last, stopped: this.stopped })
    if (JSON.stringify(after) !== JSON.stringify(this.agents)) writeJson(this.home.path('seen.json'), after)
    this.agents = after
    this.#sessions = sessions.filter((one) => Object.values(after).some((agent) => agent.cli === one.cli && agent.session === one.id))
    this.#conversations = new Map(sessions.filter((one) => one.process === 'alive').map((one) => [one.pid, one.id]))
    this.last = now
    writeJson(this.home.path('last.json'), { at: now })
    if (this.#first) rmSync(this.home.path('stopped.json'), { force: true })
    this.#first = false
    await this.#lookAtRuns()
    this.#tell()
  }

  /** What the launcher opened: does it still run that conversation, does it ask something, is it open a second time? */
  async #lookAtRuns() {
    const open = Object.values(this.runs).filter((run) => run.state === 'open')
    const processes = await identify(open.map((run) => ({ pid: run.pid ?? 0, start: run.start ?? null })))
    for (const [index, run] of open.entries()) {
      const agent = this.agents[run.agent_id ?? '']
      if (processes[index] === 'gone') this.#set(run, { state: 'closed', waits_for: null })
      if (processes[index] !== 'alive' || !agent) continue
      const same = this.#sessions.filter((one) => one.cli === agent.cli && one.id === agent.session && one.process === 'alive')
      const mine = same.find((one) => one.pid === run.pid)
      if (!mine) {
        // Another conversation goes on in its terminal: that one is not the launcher's to close or to tell of.
        if (this.#sessionOf(run) === 'other') this.#set(run, { state: 'closed', waits_for: null })
        continue
      }
      // The user opened it as well: theirs stays, the launcher's goes as soon as it does nothing.
      if (same.length > 1 && mine.idle && !open.some((other) => other !== run && same.some((one) => one.pid === other.pid))) {
        if (await this.#close(run)) this.#set(run, { state: 'closed', waits_for: null })
      } else this.#set(run, { session: agent.session, waits_for: mine.waits_for })
    }
  }

  /** @param {Run} run @returns {'same' | 'other' | 'none'} none: its CLI has not said yet */
  #sessionOf(run) {
    const id = this.#conversations.get(run.pid ?? 0)
    return id === undefined ? 'none' : id === run.session ? 'same' : 'other'
  }

  /** @param {AbortSignal} end */
  async #looks(end) {
    while (!end.aborted) {
      try {
        await this.look()
      } catch (error) {
        // Not known is not "nothing open": what was known stays.
        this.log(`look: ${/** @type {Error} */ (error).message}`)
        this.#tell()
      }
      await sleep(this.times.look, undefined, { signal: end }).catch(() => {})
    }
  }

  // --- to and from the hub ---

  /** Something may be new: the whole state is made, and sent if it is. @param {boolean} [all] also if it is not */
  #tell(all = false) {
    if (all) this.#sent = ''
    this.#dirty = true
    this.#wake.abort()
    this.#wake = new AbortController()
  }

  /** @param {Cli} cli */
  async #versionOf(cli) {
    try {
      const real = realpathSync(cli.program)
      const key = `${real} ${statSync(real).mtimeMs}`
      const known = this.#versions.get(key) ?? (await cli.version())
      if (known) this.#versions.set(key, known)
      return known ?? ''
    } catch {
      return null
    }
  }

  async state() {
    const settings = this.home.settings()
    const clis = []
    for (const cli of this.clis) {
      const version = await this.#versionOf(cli)
      if (version === null) continue
      const skips = !cli.skipsPermissions() ? 'no' : settings.clis[cli.cli]?.skipped_permissions === 'allowed' ? 'allowed' : 'refused'
      clis.push({ cli: cli.cli, version, resume: settings.resume !== 'no' && this.place.isThere(), new: false, skips_permissions: skips, models: [], efforts: [] })
    }
    const runs = Object.values(this.runs)
    return {
      version: this.version,
      computer: computer(),
      system: await system(),
      clis,
      folders: settings.folders.map(({ id, label }) => ({ id, label })),
      settings: { resume: settings.resume, new: settings.new, remote_control: settings.remote_control },
      gave_up: false,
      agents: this.list.agents.flatMap(({ agent_id }) => {
        const one = this.agents[agent_id]
        if (!one) return []
        const run = one.state === 'open' && runs.find((each) => each.agent_id === agent_id && each.state === 'open' && each.pid === one.pid)
        const since = new Date(one.since).toISOString()
        return [{ agent_id, state: one.state, since, folder: basename(one.cwd), waits_for: one.waits_for ?? null, ...(run && { run: run.run }) }]
      }),
      runs: runs
        .filter((run) => !isOver(run.state) || run.told !== run.state)
        .map(({ run, state, error, waits_for }) => ({ run, state, ...(error && { error }), waits_for: waits_for ?? null }))
    }
  }

  /** @param {AbortSignal} end */
  async #reports(end) {
    const patience = new Patience(this.times.chance, this.times.pace)
    while (!end.aborted) {
      if (!this.#dirty) {
        await sleep(3600_000, undefined, { signal: this.#wake.signal }).catch(() => {})
        continue
      }
      this.#dirty = false
      try {
        const state = await this.state()
        const text = JSON.stringify(state)
        if (text === this.#sent) continue
        await this.hub.report(state)
        this.#sent = text
        patience.over()
        for (const { run, state: told } of state.runs) if (this.runs[run]) this.runs[run].told = told
        if (state.runs.length) this.#keepRuns()
      } catch (error) {
        this.#dirty = true
        const refused = error instanceof Refused ? error : new Refused('again', '')
        if (!(error instanceof Refused)) this.log(`report: ${/** @type {Error} */ (error).stack}`)
        // The next poll hears it too, and does what follows from it.
        if (refused.kind === 'revoked') return
        await sleep(patience.next(refused), undefined, { signal: end }).catch(() => {})
      }
    }
  }

  /** @param {AbortSignal} end */
  async #polls(end) {
    const patience = new Patience(this.times.chance, this.times.pace)
    let trouble = ''
    while (!end.aborted) {
      let answer
      try {
        answer = await this.hub.poll(this.list.mark)
      } catch (error) {
        if (end.aborted) return
        if (!(error instanceof Refused)) throw error
        if (error.kind === 'revoked') return this.#revoked(error.close)
        if (trouble !== error.word) this.log(`hub: ${error.word}`)
        trouble = error.word
        writeJson(this.home.path('trouble.json'), { at: Date.now(), word: trouble })
        await sleep(patience.next(error), undefined, { signal: end }).catch(() => {})
        continue
      }
      if (trouble) {
        // Maybe another hub than before, from a backup: it is told everything again.
        trouble = ''
        rmSync(this.home.path('trouble.json'), { force: true })
        this.#tell(true)
      }
      patience.over()
      if (Array.isArray(answer.list?.agents)) await this.#take(answer.list)
      for (const command of Array.isArray(answer.commands) ? answer.commands : []) this.#begin(command)
    }
  }

  /** @param {{mark: unknown, agents: any[]}} list */
  async #take({ mark, agents }) {
    const fit = agents.filter((one) => /^a-[a-z0-9]{1,32}$/.test(one?.agent_id) && typeof one.cli === 'string' && /^[0-9a-f]{64}$/.test(one.tag))
    this.list = { mark: typeof mark === 'string' ? mark : null, agents: fit.map(({ agent_id, cli, tag }) => ({ agent_id, cli, tag })) }
    writeJson(this.home.path('list.json'), this.list)
    await this.look().catch((error) => this.log(`look: ${error.message}`))
  }

  /** The only end there is: after everything else it is asked again. @param {boolean} close */
  async #revoked(close) {
    this.revoked = true
    this.log(`hub: LAUNCHER_REVOKED, ${close ? 'closes' : 'leaves'} what it opened`)
    writeJson(this.home.path('revoked.json'), { at: Date.now(), close })
    await Promise.all(this.#jobs.values())
    if (!close) return
    await Promise.all(Object.values(this.runs).filter((run) => run.state === 'open').map(async (run) => {
      if (await this.#close(run)) this.#set(run, { state: 'closed' })
    }))
  }

  // --- what the hub asks for ---

  /** Written down before anything is done: the same run again is answered, not done again. @param {any} command */
  #begin(command) {
    const { run: id, do: what } = command ?? {}
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/.test(id)) return
    const known = this.runs[id]
    if (what === 'stop') {
      if (this.#stopping.has(id)) return
      this.#stopping.add(id)
      const run = known ?? (this.runs[id] = { run: id, do: 'stop', came: Date.now(), state: 'unknown' })
      const before = this.#jobs.get(id)
      this.#work(id, async () => {
        await before
        const closed = await this.#close(run).catch((error) => this.log(`stop: ${error.message}`))
        run.told = undefined
        if (closed) this.#set(run, { state: 'closed', error: undefined, waits_for: null })
        this.#stopping.delete(id)
        await this.look().catch(() => {})
      })
      return
    }
    if (known) {
      known.told = undefined
      this.#tell(true)
      return
    }
    /** @type {Run} */
    const run = { run: id, do: what === 'resume' ? what : 'other', came: Date.now(), state: 'starting', agent_id: what === 'resume' ? String(command.agent_id) : undefined }
    this.runs[id] = run
    this.#keepRuns()
    this.#tell()
    this.#work(id, async () => {
      try {
        if (what !== 'resume') throw new Failed('NOT_SUPPORTED')
        this.#set(run, await this.#resume(run))
      } catch (error) {
        if (!(error instanceof Failed)) this.log(`${what}: ${/** @type {Error} */ (error).stack}`)
        this.#set(run, { state: 'failed', error: error instanceof Failed ? error.message : 'FAILED' })
      }
      await this.look().catch(() => {})
    })
  }

  /** @param {string} id @param {() => Promise<void>} work */
  #work(id, work) {
    const job = work().catch((error) => this.log(`run: ${error.stack}`)).finally(() => {
      if (this.#jobs.get(id) === job) this.#jobs.delete(id)
      this.#tell(true)
    })
    this.#jobs.set(id, job)
  }

  /** @param {Run} run @returns {Promise<Partial<Run>>} */
  async #resume(run) {
    const settings = this.home.settings()
    if (settings.resume === 'no') throw new Failed('NOT_ALLOWED_HERE')
    await this.look().catch(() => {})
    const agent = this.agents[run.agent_id ?? '']
    if (!agent || !this.list.agents.some((one) => one.agent_id === run.agent_id)) throw new Failed('NOT_SEEN_HERE')
    const cli = this.clis.find((one) => one.cli === agent.cli)
    if (!cli || !existsSync(cli.program)) throw new Failed('CLI_MISSING')
    if (!this.place.isThere()) throw new Failed('TMUX_MISSING')
    if (!existsSync(agent.cwd)) throw new Failed('FOLDER_GONE')
    if (settings.resume === 'folders' && !isIn(settings.folders, agent.cwd)) throw new Failed('FOLDER_NOT_ALLOWED')
    if (!cli.hasConversation(agent.session)) throw new Failed('CONVERSATION_GONE')
    if (cli.skipsPermissions(agent.cwd) && settings.clis[cli.cli]?.skipped_permissions !== 'allowed') throw new Failed('SKIPS_PERMISSIONS')
    const free = await lock(join(this.home.locks, lockName(agent.cli, agent.session)), async (holder) => (await identify([holder]))[0], await self())
    if (!free) throw new Failed('CANNOT_TELL')
    try {
      const name = await this.#nameFor(run, agent, cli)
      if (Date.now() - run.came > this.times.late) throw new Failed('EXPIRED')
      if (this.#stopping.has(run.run)) return { state: 'closed' }
      const command = [cli.program, ...cli.resumeArgs(agent.session, settings.remote_control)]
      const pid = await this.place.open({ name, run: run.run, cwd: agent.cwd, command, env: cli.extra })
      if (pid === null) throw new Failed('FAILED')
      this.#set(run, { cli: agent.cli, session: agent.session, name, pid, start: (await self(pid)).start })
      return await this.#settle(run, cli)
    } finally {
      free()
    }
  }

  /** The last look before the start: the conversation is open nowhere, neither as its CLI says nor in a terminal where it has not said so yet.
   * @param {Run} run @param {Known} agent @param {Cli} cli @returns {Promise<string>} a name for its terminal that is free */
  async #nameFor(run, agent, cli) {
    let sessions, terminals
    try {
      sessions = await cli.sessions()
      terminals = await this.place.list()
    } catch (error) {
      this.log(`resume: ${/** @type {Error} */ (error).message}`)
      throw new Failed('CANNOT_TELL')
    }
    const here = sessions.filter((one) => one.id === agent.session)
    if (here.some((one) => one.process === 'alive')) throw new Failed('ALREADY_OPEN')
    if (here.some((one) => one.process === 'unknown')) throw new Failed('CANNOT_TELL')
    const name = run.agent_id ?? ''
    const own = terminals.filter((one) => one.name === name || one.name.startsWith(`${name}-`))
    if (own.some((terminal) => !sessions.some((one) => one.pid === terminal.pid && one.process === 'alive'))) throw new Failed('CANNOT_TELL')
    return own.length ? `${name}-${run.run}` : name
  }

  /** Until the CLI says that this conversation is open, or the screen that it asks something first.
   * @param {Run} run @param {Cli} cli @returns {Promise<Partial<Run>>} */
  async #settle(run, cli) {
    const end = Date.now() + this.times.settle
    for (;;) {
      await sleep(this.times.watch)
      if ((await identify([{ pid: run.pid ?? 0, start: run.start ?? null }]))[0] === 'gone') return { state: 'failed', error: 'FAILED' }
      const here = (await cli.sessions().catch(() => [])).find((one) => one.pid === run.pid && one.id === run.session)
      if (here) return { state: 'open', waits_for: here.waits_for }
      const asks = cli.asks(await this.place.screen(run.name ?? ''))
      if (asks) return { state: 'open', waits_for: asks }
      if (Date.now() > end || this.#stopping.has(run.run)) return { state: 'open', waits_for: 'other' }
    }
  }

  /** Closes what was opened under this run if it is still that: the same process with the same conversation. If another one goes on there, it is
   * left. @param {Run} run @returns {Promise<boolean>} this agent is not open there any more */
  async #close(run) {
    const terminal = (await this.place.list()).find((one) => one.run === run.run)
    // After a crash the process is known from there.
    if (!run.pid && terminal) Object.assign(run, { name: terminal.name, pid: terminal.pid, start: (await self(terminal.pid)).start })
    if (!run.pid) return true
    const me = { pid: run.pid, start: run.start ?? null }
    const [process] = await identify([me])
    if (process === 'gone') return true
    if (process === 'unknown' || terminal?.pid !== run.pid) return false
    for (const cli of this.clis) {
      const session = (await cli.sessions()).find((one) => one.pid === run.pid)
      if (session && run.session && session.id !== run.session) return true
    }
    await this.place.close(terminal.name)
    for (let round = 0; round < 40; round += 1) {
      if ((await identify([me]))[0] === 'gone') return true
      await sleep(250)
    }
    return false
  }

  /** Runs that a crash broke off: what is there is looked at, nothing is done again. */
  async #pickUp() {
    const broken = Object.values(this.runs).filter((run) => run.state === 'starting')
    if (!broken.length) return
    const terminals = await this.place.list().catch(() => [])
    for (const run of broken) {
      const open = terminals.find((one) => one.run === run.run)
      const session = run.session ?? this.agents[run.agent_id ?? '']?.session
      if (open) this.#set(run, { state: 'open', name: open.name, pid: open.pid, start: (await self(open.pid)).start, session })
      else this.#set(run, { state: 'unknown', error: 'CANNOT_TELL' })
    }
  }

  /** @param {Run} run @param {Partial<Run>} now */
  #set(run, now) {
    const before = JSON.stringify(run)
    Object.assign(run, now)
    if (isOver(run.state)) run.ended ??= Date.now()
    if (JSON.stringify(run) !== before) this.#keepRuns()
  }

  #keepRuns() {
    for (const [id, run] of Object.entries(this.runs)) if (run.ended && run.told === run.state && Date.now() - run.ended > KEEP_RUNS_MS) delete this.runs[id]
    writeJson(this.home.path('runs.json'), this.runs)
  }
}
