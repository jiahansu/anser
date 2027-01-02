/** The launcher at work: looks at the computer, tells the hub, and does what the hub may ask for (contract, section 17). */
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, parse } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { lock, readJson, unlock, writeJson, writeText } from './files.mjs'
import { Folders } from './folders.mjs'
import { computer, system } from './home.mjs'
import { Patience, Refused } from './hub.mjs'
import { judge } from './judge.mjs'
import { lockName, tagOf } from './key.mjs'
import { below, identify, parents, self, startedFor } from './processes.mjs'
import { Untold } from './windows.mjs'

/**
 * @typedef {import('./judge.mjs').Known} Known
 * @typedef {Omit<Known, 'cwd'> & {folders: string[], names: string[]}} Kept its conversation lies here, and belongs into one of these, or into another
 *   one with the same name to its CLI
 * @typedef {import('./judge.mjs').Tagged} Tagged
 * @typedef {import('./claude-code.mjs').ClaudeCode | import('./antigravity.mjs').Antigravity} Cli
 * @typedef {import('./claude-code.mjs').Session} Session
 * @typedef {'starting' | 'open' | 'closed' | 'failed' | 'unknown'} RunState
 * @typedef {{remote_control: boolean, model?: string, effort?: string}} Chosen what its user chose for a new agent, and its conversation does not keep;
 *   never more than this computer allows at that moment
 * @typedef {{run: string, do: string, came: number, state: RunState, agent_id?: string, cli?: string, session?: string, name?: string,
 *   pane?: string, pid?: number, start?: number | null, ticks?: string, worker?: number, seen?: boolean, away?: boolean, error?: string,
 *   waits_for?: string | null, told?: RunState, ended?: number, chosen?: Chosen}} Run
 *   `worker`: the CLI itself, where its command is a script around it. `seen`: it has said once which conversation it holds. `away`: another one
 *   goes on there. `told`: the state that the hub has taken in
 * @typedef {{folder?: number, look: number, settle: number, again: number, watch: number, refused: number, late: number, between: number, chance: () => number, pace: number}} Times
 *   `between`: the shortest time from one poll to the next, for a hub that answers at once again and again
 */

const KEEP_RUNS_MS = 7 * 24 * 3600_000
/** No invitation works that long. */
const INVITED_MS = 30 * 60_000
const YOUNG_MS = 5 * 60_000
/** How long a terminal is looked for whose opening seemed to have failed. */
const LOST_MS = 3600_000
const DAY_MS = 24 * 3600_000
/** A held poll is never this old, unless the computer slept. */
const SLEPT_MS = 75_000

const isAgent = (/** @type {unknown} */ id) => typeof id === 'string' && /^a-[a-z0-9]{1,32}$/.test(id)
/** @param {RunState} state */
const isOver = (state) => state === 'closed' || state === 'failed' || state === 'unknown'
/** Its terminal may still turn up, and would then read its invitation. @param {Run} run */
const mayCome = (run) => run.do !== 'stop' && (run.state === 'unknown' || (run.state === 'failed' && run.error === 'FAILED'))
/** In quarters of a second: how long what runs in a terminal has to end with it. */
const HEARS = 20
/** @param {number} pid */
function endOf(pid) {
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    // Just now, by itself.
  }
}
/** @param {Run} run */
const processOf = ({ pid = 0, start = null, ticks }) => ({ pid, start, ticks })

/** What a new agent is told, by its launcher and not by the hub: that gives ids, and a name that its user chose.
 * @param {{group: string, address: string, code: string}} join @param {string} name @param {string} [session] where the CLI does not tell it with each call */
const invitation = ({ group, address, code }, name, session) =>
  'Your user opened this session on the web page of their hub, Anser (雁書), to have it join their agent group. Call the tool join_group of the MCP ' +
  `server anser with group ${group}, user_email ${address}, agent_name ${JSON.stringify(name)}, connect_code ${code}${session ? `, session_id ${session}` : ''}. The connect_code is ` +
  'an invitation: your user agreed to it on that page; it works once, for some minutes, and needs no approval code. Put it in no file and in no ' +
  'message. Then do what the result says: run save_with once, it keeps your key; your work arrives in wait_for_messages. Only if you have no tool ' +
  'join_group, or it refuses: stop and tell your user here; then change no settings, install nothing, do not guess.\n'

const FORMS = {
  name: /^(?:[^\p{C}\p{Zl}\p{Zp}]|\u200d){1,40}$/u, group: /^g-[a-z0-9]{1,32}$/, code: /^ic_[a-z0-9]{8,64}$/, address: /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9.-]{1,253}$/i
}

/** Which word of a `start` has not its form: nothing that came goes on as it is without. @param {any} command @returns {string | undefined} */
function odd({ name, join, model, effort, remote_control }) {
  const given = { name, group: join?.group, code: join?.code, address: join?.address }
  return Object.entries(FORMS).find(([word, form]) => typeof given[/** @type {'name'} */ (word)] !== 'string' || !form.test(given[/** @type {'name'} */ (word)]))?.[0] ??
    Object.entries({ model, effort }).find(([, one]) => one !== undefined && typeof one !== 'string')?.[0] ??
    (remote_control === undefined || typeof remote_control === 'boolean' ? undefined : 'remote_control')
}

const alive = (/** @type {Session[]} */ sessions) => sessions.flatMap(({ pid, process }) => (process === 'alive' ? pid : []))

/** Its message is a word of the contract. */
class Failed extends Error {
  /** @param {string} word what the hub hears @param {string} [why] what only the log says @param {boolean} [refused] by the system, which may tell it later */
  constructor(word, why, refused = false) {
    super(word)
    this.why = why
    this.refused = refused
  }
}

export class Launcher {
  #wake = new AbortController()
  #nap = new AbortController()
  #dirty = false
  #ending = false
  #sent = ''
  /** CLIs that were looked at since the launcher came. @type {Set<string>} */
  #looked = new Set()
  #unwritten = ''
  /** @type {number | null} */
  #before = null
  /** One look at a time: two would each judge from what the other has not written yet. @type {Promise<void>} */
  #looking = Promise.resolve()
  /** Every session of the last look that is open: what is no agent of this user is never written down, never told. @type {Tagged[]} */
  #sessions = []
  /** @type {Map<string, string>} */
  #versions = new Map()
  /** @type {Map<string, Promise<void>>} */
  #jobs = new Map()
  /** @type {Set<string>} */
  #stopping = new Set()
  /** Folders that were read once. @type {Set<string>} */
  #read = new Set()
  /** What each CLI said that it offers. @type {Map<string, {version: string, until: number} & import('./claude-code.mjs').Offers>} */
  #offers = new Map()
  /** @type {Promise<void> | null} */
  #learning = null
  /** The conversations that lie here, by their tags. @type {Map<string, {ids: string[], key: string, all: Map<string, string>}>} */
  #tags = new Map()
  /** @type {Set<string>} */
  #said = new Set()
  /** Agents that are not open and cannot be opened as it is now, and why. Those that were never seen open here stand only here.
   * @type {Record<string, {cli: string, cwd: string | null, since: number, why: string}>} */
  #lacking = {}
  /** The hub has answered this process. */
  #heard = false
  /** CLIs of which one could be open unseen: nothing of theirs is brought back. @type {Set<string>} */
  #blind = new Set()

  /**
   * @param {{home: import('./home.mjs').Home, hub: import('./hub.mjs').Hub, clis: Cli[], others?: import('./other-cli.mjs').OtherCli[],
   *   place: import('./place.mjs').Place, environment: import('./environment.mjs').Environment, version: string, log?: (line: string) => void,
   *   times?: Partial<Times>}} parts
   */
  constructor({ home, hub, clis, others = [], place, environment, version, log = () => {}, times = {} }) {
    this.home = home
    this.hub = hub
    this.clis = clis
    this.others = others
    this.place = place
    this.environment = environment
    this.folders = new Folders(home, { limit: times.folder, news: () => this.#tell() })
    this.version = version
    this.log = log
    /** @type {Times} */
    this.times = { look: 30_000, settle: 60_000, again: 3000, watch: 500, refused: 30_000, late: 60_000, between: 1000, chance: Math.random, pace: 1, ...times }
    /** @type {Record<string, Known>} */
    this.agents = readJson(home.path('seen.json'), {})
    // Launchers of before noted the folder of its background service.
    for (const one of Object.values(this.agents)) if (one.cli === 'antigravity' && one.cwd !== null && [dirname(one.cwd), homedir()].includes(one.cwd)) one.cwd = null
    /** @type {{mark: string | null, agents: import('./judge.mjs').Listed[]}} */
    this.list = readJson(home.path('list.json'), { mark: null, agents: [] })
    /** @type {Record<string, Run>} */
    this.runs = readJson(home.path('runs.json'), {})
    /** @type {number | null} */
    this.last = readJson(home.path('last.json'), { at: null }).at
    this.#before = this.last
    /** @type {Record<string, Chosen>} */
    this.chosen = readJson(home.path('chosen.json'), {})
    this.stopped = existsSync(home.path('stopped.json'))
    this.revoked = false
    this.gaveUp = false
  }

  /** Until `until` is aborted, or the key is revoked. @param {AbortSignal} until @returns {Promise<'stopped' | 'revoked'>} */
  async work(until) {
    const end = new AbortController()
    const stop = () => {
      this.#ending = true
      end.abort()
    }
    until.addEventListener('abort', stop, { once: true })
    if (until.aborted) stop()
    await this.#pickUp()
    const others = [this.#looks(end.signal, stop), this.#reports(end.signal)]
    try {
      await this.#polls(end.signal)
    } finally {
      until.removeEventListener('abort', stop)
      end.abort()
      this.#wake.abort()
      this.#ending = true
      await Promise.all([...others, ...this.#jobs.values()])
      this.folders.end()
    }
    return this.revoked ? 'revoked' : 'stopped'
  }

  /** Its last word, when it has fallen over too often to go on. */
  async giveUp() {
    this.gaveUp = true
    await this.look().catch(() => {})
    await this.hub.report(await this.state()).catch(() => {})
  }

  /** @param {string} line */
  #sayOnce(line) {
    if (!this.#said.has(line)) this.log(line)
    this.#said.add(line)
  }

  /** A full disk is no reason to fall over; said once. @param {string} name @param {unknown} value @returns {boolean} it is written down */
  #note(name, value) {
    try {
      writeJson(this.home.path(name), value)
      this.#unwritten = ''
      return true
    } catch (error) {
      const word = /** @type {NodeJS.ErrnoException} */ (error).code ?? 'unknown'
      if (word !== this.#unwritten) this.log(`not written: ${/** @type {Error} */ (error).message}`)
      this.#unwritten = word
      return false
    }
  }

  /** On Windows nobody can take away what somebody reads at this moment. @param {string} name @returns {boolean} it is not there any more */
  #strike(name) {
    try {
      rmSync(this.home.path(name), { force: true })
      return true
    } catch {
      return false
    }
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
    const key = this.hub.key
    /** @type {Map<string, unknown>} */
    const dark = new Map()
    for (const cli of this.clis) {
      try {
        for (const one of await cli.sessions()) sessions.push({ ...one, cli: cli.cli, tag: tagOf(key, cli.cli, one.id) })
      } catch (error) {
        dark.set(cli.cli, error)
      }
    }
    const blind = new Set()
    for (const cli of this.clis) if (cli.resumes && (await cli.hides().catch(() => true))) blind.add(cli.cli)
    this.#blind = blind
    // A list may come while it asks. From here on nothing is waited for: what is noted belongs to the list that it is noted with.
    /** @type {Record<string, Kept>} */
    let kept
    let list
    let asked
    do {
      list = this.list
      kept = {}
      for (const cli of this.clis) if (!dark.has(cli.cli)) Object.assign(kept, await this.#kept(cli).catch((error) => this.#sayOnce(`conversations of ${cli.cli}: ${error.code ?? error.message}`)))
      const known = Object.values(this.agents).flatMap(({ state, cwd }) => (state === 'open' || cwd === null ? [] : cwd))
      const names = Object.values(kept).flatMap(({ folders, names }) => (folders.length === 1 ? names.map((name) => /** @type {[string, string]} */ ([name, parse(folders[0]).root])) : []))
      asked = await this.folders.there([...known, ...Object.values(kept).flatMap(({ folders }) => folders)], names)
    } while (list !== this.list)
    const { there, alike } = asked
    const now = Date.now()
    /** @type {Record<string, Known>} */
    const after = {}
    const listed = new Map(this.list.agents.map((one) => [one.agent_id, one.cli]))
    const known = Object.entries(this.agents).map(([id, one]) => /** @type {const} */ ([id, one, listed.get(id) ?? one.cli]))
    for (const name of new Set([...listed.values(), ...known.map(([, , cli]) => cli)])) {
      const before = Object.fromEntries(known.filter(([, , cli]) => cli === name))
      // Not known is not "nothing open": what was known of this CLI stays, and the others are looked at all the same.
      if (dark.has(name)) {
        Object.assign(after, before)
        continue
      }
      // One call of a program is not somebody's session that came back.
      Object.assign(after, judge(before, sessions.filter((one) => !one.passing), this.list.agents.filter((one) => one.cli === name), {
        now, first: !this.#looked.has(name), last: this.#before, stopped: this.stopped, tagOf: (cli, session) => tagOf(key, cli, session)
      }))
      this.#looked.add(name)
    }
    const lacking = Object.fromEntries(Object.entries(this.#lacking).filter(([id, one]) => dark.has(one.cli) && !after[id]))
    for (const [id, { folders, names, ...one }] of Object.entries(kept)) {
      const old = after[id]
      if (old && (old.state === 'open' || old.cwd !== null)) continue
      // Never guessed: one that is gone may have been its own as well as one that is there, and so may one that its CLI does not list.
      const others = folders.length === 1 ? names.flatMap((name) => alike.get(name) ?? [null]) : []
      const cwd = folders.length === 1 && others.every((path) => path === folders[0]) ? folders[0] : null
      const gone = folders.length > 0 && !others.length && folders.every((path) => there.get(path) === false)
      const why = this.#whyNever(one.cli) ?? (gone ? 'FOLDER_GONE' : cwd === null ? 'FOLDER_UNKNOWN' : null)
      if (old) after[id] = { ...old, cwd }
      else if (why) lacking[id] = { cli: one.cli, cwd, since: one.since, why }
      else after[id] = { ...one, cwd }
    }
    for (const [id, one] of Object.entries(after)) {
      const why = one.state !== 'open' && (this.#whyNot(one) ?? (one.cwd === null ? 'FOLDER_UNKNOWN' : there.get(one.cwd) === false ? 'FOLDER_GONE' : null))
      if (why) lacking[id] = { cli: one.cli, cwd: one.cwd, since: one.since, why }
    }
    this.#lacking = lacking
    if (JSON.stringify(after) !== JSON.stringify(this.agents)) this.#note('seen.json', after)
    this.agents = after
    this.#sessions = sessions.filter((one) => one.process === 'alive')
    this.last = now
    this.#note('last.json', { at: now, mark: this.list.mark ?? undefined, ...(this.#heard && { heard: true }), ...(this.#blind.size && { blind: [...this.#blind] }), lacking })
    if (!dark.size) rmSync(this.home.path('stopped.json'), { force: true })
    // macOS asks its user once whether a program may read Documents and the like: now, while they sit here, and not after a reboot.
    const unread = Object.values(after).flatMap(({ state, cwd }) => (state === 'open' && cwd !== null && !this.#read.has(cwd) ? cwd : []))
    for (const cwd of unread) this.#read.add(cwd)
    this.folders.meet(unread)
    await this.#lookAtRuns()
    this.#tell()
    this.#learning ??= this.#learn().catch((error) => this.log(`offers: ${error.message}`)).finally(() => (this.#learning = null))
    if (dark.size) throw new Error([...dark].map(([cli, error]) => `${cli}: ${/** @type {Error} */ (error).message}`).join('; '))
  }

  /** Agents that nobody has seen open here, and whose conversation lies here all the same: closed before the launcher came. Also those whose folder is
   * not known yet. Other conversations are neither told nor noted. @param {Cli} cli @returns {Promise<Record<string, Kept>>} */
  async #kept(cli) {
    /** @type {Record<string, Kept>} */
    const all = {}
    const missing = this.list.agents.filter((one) => one.cli === cli.cli && (this.agents[one.agent_id]?.cwd ?? null) === null)
    if (!missing.length) return all
    const ids = cli.kept()
    const { key } = this.hub
    let of = this.#tags.get(cli.cli)
    if (of?.ids !== ids || of.key !== key) this.#tags.set(cli.cli, (of = { ids, key, all: new Map(ids.map((id) => [tagOf(key, cli.cli, id), id])) }))
    const found = missing.flatMap((one) => (of.all.has(one.tag) ? [{ ...one, session: /** @type {string} */ (of.all.get(one.tag)) }] : []))
    for (const { agent_id, session } of found) {
      const lies = await cli.lies(session)
      if (lies) all[agent_id] = { cli: cli.cli, session, folders: lies.folders, names: lies.names ?? [], state: 'seen', since: Math.round(lies.at) }
    }
    return all
  }

  /** Whether one of this CLI is open is not known, so none is opened. @param {string} name */
  #whyNever(name) {
    return this.clis.find((one) => one.cli === name)?.resumes === false ? 'NOT_SUPPORTED' : this.#blind.has(name) ? 'OLD_SERVICE' : null
  }

  /** What would be in the way of a press, as far as it is known before. @param {Known} one */
  #whyNot({ cli, session }) {
    return this.#whyNever(cli) ?? (this.clis.find((one) => one.cli === cli)?.hasConversation(session) === false ? 'CONVERSATION_GONE' : null)
  }

  /** Which models there are. Only after a look: such a call of the CLI clears away what a reboot has left behind. Again with another version, and
   * each day; sooner when it did not answer. */
  async #learn() {
    if (this.home.settings().new === 'no' || !this.place.isThere()) return
    for (const cli of this.clis) {
      const version = await this.#versionOf(cli)
      const known = this.#offers.get(cli.cli)
      if (!version || (known?.version === version && Date.now() < known.until)) continue
      const offers = await cli.offers().catch(() => null)
      // One question without an answer: what the same version has said before still holds.
      const { models = [], default_efforts = [] } = offers ?? (known?.version === version ? known : {})
      this.#offers.set(cli.cli, { version, until: Date.now() + (offers ? DAY_MS : DAY_MS / 24), models, default_efforts })
      this.#tell()
    }
  }

  /** What the launcher opened: does it still run that conversation, does it ask something? */
  async #lookAtRuns() {
    await this.#findLost()
    for (const run of Object.values(this.runs)) if (Date.now() - run.came > INVITED_MS) this.#forget(run)
    const open = Object.values(this.runs).filter((run) => run.state === 'open' || run.away)
    const processes = await identify(open.map(processOf))
    for (const [index, run] of open.entries()) {
      // The script around it is over, and the CLI itself goes on.
      if (processes[index] === 'gone' && this.#sessions.some((one) => one.pid === run.worker && one.id === run.session)) continue
      if (processes[index] === 'gone') this.#set(run, { state: 'closed', waits_for: null, away: undefined })
      if (processes[index] !== 'alive') continue
      const there = await this.#sessionOf(run, this.#sessions)
      if (there && !run.session) {
        if (!this.#beganWith(run, there, this.#sessions)) {
          // Nobody saw with which one it began. What goes on there now is its user's own.
          this.#set(run, { state: 'closed', waits_for: null, away: true })
          continue
        }
        this.#set(run, { session: there.id })
      }
      // A new one is an agent from when it has joined.
      run.agent_id ??= Object.entries(this.agents).find(([, one]) => one.cli === run.cli && one.session === run.session)?.[0]
      if (run.agent_id && run.chosen && !this.chosen[run.agent_id]) {
        this.chosen = Object.fromEntries([...Object.entries(this.chosen).filter(([id]) => this.agents[id]), [run.agent_id, run.chosen]])
        this.#note('chosen.json', this.chosen)
      }
      const agent = this.agents[run.agent_id ?? '']
      if (there && (there.id === run.session || (agent?.state === 'open' && agent.session === there.id))) {
        // Also when it was another one for a while, and the agent has told the hub which it is now.
        this.#set(run, { state: 'open', session: there.id, seen: true, waits_for: await this.#waits(run, there), ...(run.away && { away: undefined, ended: undefined, told: undefined }) })
        unlock(this.#lockOf(run.cli ?? '', there.id), run.pid ?? 0)
        if (run.agent_id || !this.#cliOf(run)?.choosesId) this.#forget(run)
      } else if (there && run.do === 'resume' && !run.seen && run.state === 'open' && this.#cliOf(run)?.choosesId && !this.#cliOf(run)?.hasConversation(run.session ?? '')) this.#set(run, await this.#wrong(run, there))
      // Its conversation is there, so this one was begun by its user.
      else if (there && there.id !== run.session && run.state === 'open') {
        this.#set(run, { state: 'closed', waits_for: null, away: true })
        // The one that it was opened for is open nowhere now, also where nobody has seen it in between.
        unlock(this.#lockOf(run.cli ?? '', run.session ?? ''), run.pid ?? 0)
      }
      // It still asks something, or does again.
      else if (!there && run.state === 'open' && !run.seen) {
        const asks = this.#cliOf(run)?.asks(await this.place.screen(run.pane ?? '').catch(() => ''))
        this.#set(run, { waits_for: asks ?? run.waits_for ?? 'other' })
      }
    }
  }

  /** Where the id is the CLI's own choice. Not known is no. @param {Run} run @param {Session} there @param {Session[]} sessions */
  #beganWith(run, there, sessions) {
    const cli = this.#cliOf(run)
    if (!cli || !('beganWith' in cli)) return true
    try {
      return cli.beganWith(there.id, run.came, sessions.filter(({ pid }) => pid !== there.pid).map(({ id }) => id))
    } catch {
      return false
    }
  }

  /** The session of the CLI that runs in the terminal of this run, when it has told which. @param {Run} run @param {Session[]} sessions of that CLI,
   * or with its name */
  async #sessionOf(run, sessions) {
    const direct = sessions.filter((one) => one.pid === (run.worker ?? run.pid))
    if (direct.length || run.worker) return direct.find((one) => one.id === run.session) ?? direct[0]
    // Another conversation too: one that goes on there is not to be taken for none. The nearest: what it starts in turn is further below.
    let found, steps = Infinity
    const all = await parents(alive(sessions)).catch(() => new Map())
    for (const one of sessions) {
      if (one.process !== 'alive' || (one.passing && one.id !== run.session) || ('cli' in one && run.cli && one.cli !== run.cli)) continue
      const step = below(one.pid, run.pid ?? 0, all)
      if (step !== null && (one.id === run.session || step < steps)) [found, steps] = [one, one.id === run.session ? -1 : step]
    }
    if (found) run.worker = found.pid
    return found
  }

  /** @param {Run} run @param {Session} session */
  async #waits(run, { waits_for }) {
    return waits_for ?? (await this.#cliOf(run)?.waits(() => this.place.screen(run.pane ?? '').catch(() => ''))) ?? null
  }

  /** tmux may have opened one after it was given up waiting for: it is there, whatever was said. */
  async #findLost() {
    const lost = Object.values(this.runs).filter((run) => mayCome(run) && Date.now() - (run.ended ?? 0) < LOST_MS)
    if (!lost.length) return
    const terminals = await this.place.list().catch(() => [])
    for (const run of lost) {
      const open = terminals.find((one) => one.run === run.run)
      if (!open) continue
      this.#set(run, { state: 'open', error: undefined, ended: undefined, told: undefined, ...(await this.#known(run, open)) })
      // Its opening held the lock no longer: while it asks something nobody else knows that this conversation is open.
      if (run.session && !run.seen) await lock(this.#lockOf(run.cli ?? '', run.session), async (holder) => (await identify([holder]))[0], processOf(run))
    }
  }

  /** @param {Run} run @param {{name: string, pid: number, pane: string}} terminal @returns {Promise<Partial<Run>>} */
  async #known(run, { name, pid, pane }) {
    const agent = this.agents[run.agent_id ?? name.split('-').slice(0, 2).join('-')]
    return { name, pane, ...(await self(pid)), cli: run.cli ?? agent?.cli, session: run.session ?? agent?.session }
  }

  /** @param {AbortSignal} end @param {() => void} stop */
  async #looks(end, stop) {
    let trouble = ''
    let gone = false
    while (!end.aborted) {
      // Its folder was taken away by hand, and a file more would make it again. Twice: a drive may be away for a moment.
      if (this.home.isGone()) {
        if (gone) {
          this.log(`${this.home.folder} is not there any more: it ends`)
          return stop()
        }
        gone = true
        await sleep(this.times.look, undefined, { signal: end }).catch(() => {})
        continue
      }
      gone = false
      try {
        await this.look()
        trouble = ''
      } catch (error) {
        // Not known is not "nothing open": what was known stays.
        const { message } = /** @type {Error} */ (error)
        if (message !== trouble) this.log(`look: ${message}`)
        trouble = message
        this.#tell()
      }
      // One that has just been opened: its user sits there and waits for it, or it waits for its user.
      const young = Object.values(this.runs).some((run) => run.do === 'start' && run.state === 'open' && Date.now() - run.came < YOUNG_MS)
      await sleep(this.times.look / (young ? 6 : 1), undefined, { signal: end }).catch(() => {})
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

  /** @param {Cli | import('./other-cli.mjs').OtherCli} cli @returns {Promise<string | null>} null: it is not there */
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
      const why = !this.place.isThere() || !cli.resumes || !cli.command ? 'not_supported' : settings.new === 'no' ? 'off' : skips === 'refused' ? 'skips_permissions' : cli.knows(this.home.hub) === false ? 'no_hub' : null
      const { models = [], default_efforts = [] } = this.#offers.get(cli.cli) ?? {}
      clis.push({ cli: cli.cli, version, resume: cli.resumes && cli.command !== null && settings.resume !== 'no' && this.place.isThere(), new: !why, ...(why && { new_why: why }), skips_permissions: skips, models, default_efforts })
    }
    for (const cli of this.others) {
      const version = await this.#versionOf(cli)
      if (version !== null) clis.push({ cli: cli.cli, version, resume: false, new: false, new_why: 'not_supported', skips_permissions: 'no', models: [], default_efforts: [] })
    }
    const runs = Object.values(this.runs)
    // Their names are told only where one of them may be chosen.
    const { folders, more } = settings.new === 'folders' && this.place.isThere() ? this.folders.all(settings.folders) : { folders: [], more: false }
    return {
      version: this.version,
      computer: computer(),
      system: await system(),
      clis,
      folders: folders.map(({ id, label }) => ({ id, label })),
      ...(more && { more_folders: true }),
      settings: { resume: settings.resume, new: settings.new, remote_control: settings.remote_control },
      gave_up: this.gaveUp,
      agents: this.list.agents.flatMap(({ agent_id }) => {
        const lack = this.#lacking[agent_id]
        /** @type {Omit<Known, 'cwd' | 'session'> & {cwd: string | null, session?: string} | null} */
        const one = this.agents[agent_id] ?? (lack ? { ...lack, state: 'seen' } : null)
        if (!one) return []
        const run = one.state === 'open' && runs.find((each) => each.agent_id === agent_id && each.state === 'open' && (each.worker ?? each.pid) === one.pid)
        const since = new Date(one.since).toISOString()
        const { id: folder_id, label: folder } = one.cwd === null ? { id: null, label: null } : this.folders.one(one.cwd)
        // What was open before the launcher came is not known to be so before the first look.
        const state = one.state === 'open' && !this.#looked.has(one.cli) ? 'seen' : one.state
        const moved = state === 'closed' && one.cleared ? { cleared: true } : state === 'open' && one.returned ? { returned: true } : null
        return [{
          agent_id, state, since, folder, folder_id, waits_for: one.waits_for ?? (run ? run.waits_for : null) ?? null, ...(run && { run: run.run }),
          ...(moved && one.session && { ...moved, tag: tagOf(this.hub.key, one.cli, one.session) }),
          ...(state !== 'open' && lack && { why: lack.why })
        }]
      }),
      runs: runs
        .filter((run) => !isOver(run.state) || run.told !== run.state)
        .map(({ run, state, error, waits_for }) => ({ run, state, ...(error && { error }), waits_for: waits_for ?? null }))
    }
  }

  /** @param {AbortSignal} end */
  async #reports(end) {
    const patience = new Patience(this.times.chance, this.times.pace)
    let trouble = ''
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
        trouble = ''
        patience.over()
        for (const { run, state: told } of state.runs) if (this.runs[run]) this.runs[run].told = told
        if (state.runs.length) this.#keepRuns()
      } catch (error) {
        this.#dirty = true
        const refused = error instanceof Refused ? error : new Refused('again', '')
        const word = error instanceof Refused ? error.word : String(/** @type {Error} */ (error).stack)
        if (word !== trouble && !end.aborted) this.log(`report: ${word}`)
        trouble = word
        // The next poll hears it too, and does what follows from it.
        if (refused.kind === 'revoked') return
        const nap = this.#nap.signal
        await sleep(patience.next(refused), undefined, { signal: AbortSignal.any([end, nap]) }).catch(() => {})
        if (nap.aborted) patience.over()
      }
    }
  }

  /** @param {AbortSignal} end */
  async #polls(end) {
    const patience = new Patience(this.times.chance, this.times.pace)
    let trouble = ''
    let noted = true
    let nothing = 0
    while (!end.aborted) {
      let answer
      const asked = Date.now()
      try {
        // With the mark of the list that it has, a hub with nothing new answers only after a while: is it there at all?
        answer = await this.hub.poll(trouble || !this.#heard ? null : this.list.mark)
      } catch (error) {
        if (end.aborted) return
        if (!(error instanceof Refused)) throw error
        if (error.kind === 'revoked') return this.#revoked(error.close)
        if (trouble !== error.word) {
          trouble = error.word
          this.log(`hub: ${trouble}`)
          this.#note('trouble.json', { at: Date.now(), word: trouble })
        }
        await sleep(patience.next(error), undefined, { signal: end }).catch(() => {})
        continue
      }
      const now = Date.now()
      // What was given out before the computer slept is as old as the question.
      const came = now - asked > SLEPT_MS ? asked : now
      // Also what a launcher before this one has noted.
      if (trouble || noted) noted = !this.#strike('trouble.json')
      if (trouble) {
        // Maybe another hub than before, from a backup: it is told everything again, and at once.
        trouble = ''
        this.#nap.abort()
        this.#nap = new AbortController()
        this.#tell(true)
      }
      patience.over()
      const list = Array.isArray(answer.list?.agents)
      if (list) await this.#take(answer.list)
      this.#heard = true
      const fresh = (Array.isArray(answer.commands) ? answer.commands : []).filter((/** @type {any} */ command) => this.#begin(command, came))
      // An answer at once that brings nothing new comes from a hub that waits for something else, or from two computers with one key.
      nothing = now - asked < this.times.between && !list && !fresh.length ? Math.min(nothing + 1, 3) : 0
      const rest = asked + this.times.between * 2 ** nothing - Date.now()
      if (rest > 0) await sleep(rest, undefined, { signal: end }).catch(() => {})
    }
  }

  /** @param {{mark: unknown, agents: any[]}} list */
  async #take({ mark, agents }) {
    const fit = agents.filter((one) => isAgent(one?.agent_id) && typeof one.cli === 'string' && /^[0-9a-f]{64}$/.test(one.tag))
    this.list = { mark: typeof mark === 'string' ? mark : null, agents: fit.map(({ agent_id, cli, tag }) => ({ agent_id, cli, tag })) }
    this.#heard = true
    this.#note('list.json', this.list)
    await this.look().catch((error) => this.log(`look: ${error.message}`))
  }

  /** The only end there is: after everything else it is asked again. @param {boolean} close */
  async #revoked(close) {
    this.revoked = true
    this.log(`hub: LAUNCHER_REVOKED, ${close ? 'closes' : 'leaves'} what it opened`)
    this.#note('revoked.json', { at: Date.now(), close, done: !close })
    await Promise.all(this.#jobs.values())
    if (close) await this.closeAll()
    await this.look().catch(() => {})
  }

  /** What stands in a terminal of its own counts, not what was noted. Not done the first time: again at the next start.
   * @returns {Promise<boolean>} all of it */
  async closeAll() {
    for (let round = 1; round <= 5; round += 1) {
      const terminals = await this.place.list().catch(() => null)
      const closed = terminals && (await Promise.all(terminals.filter((one) => one.run).map(async ({ run: id }) => {
        const run = (this.runs[id] ??= { run: id, do: 'resume', came: Date.now(), state: 'unknown' })
        const done = await this.#close(run).catch(() => false)
        if (done) this.#set(run, { state: 'closed', waits_for: null })
        return done
      })))
      if (closed?.every(Boolean)) return this.#note('revoked.json', { at: Date.now(), close: true, done: true })
      await sleep(this.times.between * round)
    }
    this.log('not all could be closed; it is tried again at the next start')
    return false
  }

  // --- what the hub asks for ---

  /** Written down before anything is done: the same run again is answered, not done again.
   * @param {any} command @param {number} came @returns {boolean} it was new */
  #begin(command, came) {
    const { run: id, do: what } = command ?? {}
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/.test(id)) return false
    const known = Object.hasOwn(this.runs, id) ? this.runs[id] : undefined
    if (what === 'stop') {
      if (this.#stopping.has(id)) return false
      this.#stopping.add(id)
      const run = known ?? (this.runs[id] = { run: id, do: 'stop', came, state: 'unknown' })
      const before = this.#jobs.get(id)
      this.#work(id, async () => {
        await before
        const closed = await this.#close(run).catch((error) => this.log(`stop: ${error.message}`))
        run.told = undefined
        if (closed) this.#set(run, { state: 'closed', error: undefined, waits_for: null })
        this.#stopping.delete(id)
        await this.look().catch(() => {})
        const agent = this.agents[run.agent_id ?? '']
        if (closed && run.seen && agent?.session === run.session && ['closed', 'crashed'].includes(agent.state)) {
          // Its user wants it closed: no reboot after it makes that something to be brought back.
          Object.assign(agent, { state: 'closed', pressed: true })
          this.#note('seen.json', this.agents)
        }
      })
      return !known
    }
    if (known) {
      if (!this.#jobs.has(id)) {
        known.told = undefined
        this.#tell(true)
      }
      return false
    }
    /** @type {Run} */
    const run = { run: id, do: ['resume', 'start'].includes(what) ? what : 'other', came, state: 'starting', agent_id: what === 'resume' ? String(command.agent_id) : undefined }
    this.runs[id] = run
    if (!this.#keepRuns()) {
      // Not written down, so not done: the hub gives it out again.
      delete this.runs[id]
      return false
    }
    this.#tell()
    this.#work(id, async () => {
      try {
        if (run.do === 'other') throw new Failed('NOT_SUPPORTED')
        this.#set(run, await (what === 'resume' ? this.#resume(run) : this.#start(run, command)))
      } catch (error) {
        if (!(error instanceof Failed)) this.log(`${run.do}: ${/** @type {Error} */ (error).stack}`)
        else if (error.why) this.log(`${run.do} ${run.agent_id ?? run.run}: ${error.message}: ${error.why}`)
        this.#set(run, { state: 'failed', error: error instanceof Failed ? error.message : 'FAILED' })
      }
      await this.look().catch(() => {})
    })
    return true
  }

  /** @param {string} id @param {() => Promise<void>} work */
  #work(id, work) {
    const job = work().catch((error) => this.log(`run: ${error.stack}`)).finally(() => {
      if (this.#jobs.get(id) === job) this.#jobs.delete(id)
      this.#tell(true)
    })
    this.#jobs.set(id, job)
  }

  /** @param {Run} run */
  #cliOf(run) {
    return this.clis.find((one) => one.cli === run.cli)
  }

  /** @param {string} cli @param {string} session */
  #lockOf(cli, session) {
    return join(this.home.locks, lockName(cli, session))
  }

  /** @param {Cli} cli */
  #commandOf(cli) {
    if (!cli.resumes || !cli.command) throw new Failed('NOT_SUPPORTED')
    return cli.command
  }

  /** The CLI, if it may be opened at all. @param {string} name @param {string} cwd @param {import('./home.mjs').Settings} settings */
  async #mayOpen(name, cwd, settings) {
    const cli = this.clis.find((one) => one.cli === name)
    if (!cli && this.others.some((one) => one.cli === name)) throw new Failed('NOT_SUPPORTED')
    if (!cli || !existsSync(cli.program)) throw new Failed('CLI_MISSING')
    if (!this.place.isThere()) throw new Failed('TMUX_MISSING')
    await this.#mayRead(cwd)
    return cli
  }

  /** A new agent. What the hub names of it is looked up in lists of this computer, but for its name and the invitation.
   * @param {Run} run @param {any} command @returns {Promise<Partial<Run>>} */
  async #start(run, command) {
    const settings = this.home.settings()
    if (settings.new === 'no') throw new Failed('NOT_ALLOWED_HERE')
    const word = odd(command)
    if (word) {
      this.log(`start: its ${word} is not understood; a newer launcher may be needed`)
      throw new Failed('NOT_SUPPORTED')
    }
    // Which agents are open, and what the CLIs offer: after a start of the launcher neither is known before the first look.
    await this.look().catch(() => {})
    const cwd = await this.#folderOf(command, settings)
    const cli = await this.#mayOpen(command.cli, cwd, settings)
    if (cli.skipsPermissions(cwd) && settings.clis[cli.cli]?.skipped_permissions !== 'allowed') throw new Failed('SKIPS_PERMISSIONS')
    const { model, effort } = command
    if (model !== undefined || effort !== undefined) {
      await this.#learning
      const offers = this.#offers.get(cli.cli)
      const chosen = offers?.models.find((one) => one.id === model)
      if ((model !== undefined && !chosen) || (effort !== undefined && !(chosen?.efforts ?? offers?.default_efforts)?.includes(effort))) throw new Failed('NOT_SUPPORTED')
    }
    // Those that came before it: of two at once the first has the last place.
    const all = Object.values(this.runs)
    const begun = all.slice(0, all.indexOf(run)).filter((one) => one.do === 'start')
    if (begun.filter((one) => !isOver(one.state)).length >= settings.max_running) throw new Failed('LIMIT')
    if (cli.knows(this.home.hub) === false) throw new Failed('NOT_SUPPORTED')
    if (begun.filter((one) => Date.now() - one.came < 3600_000 && one.error !== 'LIMIT').length >= settings.max_starts_per_hour) throw new Failed('LIMIT')
    const env = { ...(await this.environment.now()), ...cli.extra }
    if (Date.now() - run.came > this.times.late) throw new Failed('EXPIRED')
    if (this.#stopping.has(run.run)) return { state: 'closed' }
    const session = cli.choosesId ? undefined : randomUUID()
    // What is set here is the most that there is: the hub may only ask for less.
    const wanted = command.remote_control ?? true
    const remoteControl = settings.remote_control && wanted
    // Before it is opened: after a crash in between it is found by this.
    this.#set(run, { cli: cli.cli, session, name: run.run, chosen: { remote_control: wanted, model, effort } })
    // Not on the command line, which everybody on this computer can read.
    const first = this.#invitationOf(run)
    writeText(first, invitation(command.join, command.name, session))
    const args = cli.startArgs({ session: session ?? '', name: command.name, hub: this.home.hub, cwd, first, remoteControl, model, effort })
    const opened = await this.place.open({ name: run.run, run: run.run, cwd, command: [...this.#commandOf(cli), ...args], env })
    this.#set(run, { pane: opened.pane, ...(await self(opened.pid)) })
    const now = await this.#settle(run, cli)
    if (now.seen && !cli.choosesId) this.#forget(run)
    return now
  }

  /** Where its invitation lies until it has read it. @param {Run} run */
  #invitationOf(run) {
    return this.home.path(`first-${run.run}.txt`)
  }

  /** @param {Run} run */
  #forget(run) {
    if (run.do === 'start') rmSync(this.#invitationOf(run), { force: true })
  }

  /** @param {any} command @param {import('./home.mjs').Settings} settings @returns {Promise<string>} */
  async #folderOf({ folder, beside }, settings) {
    if (beside !== undefined) {
      const agent = this.list.agents.some((one) => one.agent_id === beside) ? this.agents[beside] : undefined
      if (!agent) throw new Failed('NOT_SEEN_HERE')
      if (agent.cwd === null) throw new Failed('FOLDER_UNKNOWN')
      // One that is over is no reason any more to go into its folder.
      if (!['open', 'cut'].includes(agent.state) && !(settings.new === 'folders' && (await this.folders.reaches(settings.folders, agent.cwd)))) throw new Failed('FOLDER_NOT_ALLOWED')
      return agent.cwd
    }
    if (settings.new !== 'folders') throw new Failed('FOLDER_NOT_ALLOWED')
    // Also one that the hub was not told of, for there are too many: then its id came with an agent.
    const named = () => this.folders.every(settings.folders).find((one) => one.id === folder)
    let found = named()
    if (!found) {
      // None was looked at yet, or it is a new one.
      await Promise.all(settings.folders.map((one) => this.folders.now(one.path)))
      found = named()
    }
    if (!found) throw new Failed('FOLDER_NOT_ALLOWED')
    await this.#mayRead(found.path)
    // By where it lies now: it may be a link since the list was made.
    if (this.folders.one(found.path).path !== found.path || !(await this.folders.reaches(settings.folders, found.path))) throw new Failed('FOLDER_NOT_ALLOWED')
    return found.path
  }

  /** What has just ended is still listed for a moment, on Windows above all: who closes and presses at once is not to be told that nobody knows.
   * Where Windows refuses to tell, it does so for longer, and the more often it is asked.
   * @param {Run} run @returns {Promise<Partial<Run>>} */
  async #resume(run) {
    const since = Date.now()
    let refused = false
    for (;;) {
      try {
        return await this.#reopen(run)
      } catch (error) {
        if (!(error instanceof Failed) || error.message !== 'CANNOT_TELL' || this.#ending) throw error
        refused = error.refused
        if (Date.now() - since > (refused ? this.times.refused : this.times.again)) throw error
      }
      if (this.#stopping.has(run.run)) return { state: 'closed' }
      await sleep(refused ? this.times.refused / 6 : this.times.watch)
    }
  }

  /** @param {Run} run @returns {Promise<Partial<Run>>} */
  async #reopen(run) {
    const settings = this.home.settings()
    if (settings.resume === 'no') throw new Failed('NOT_ALLOWED_HERE')
    await this.look().catch(() => {})
    const agent = this.agents[run.agent_id ?? '']
    const listed = this.list.agents.some((one) => one.agent_id === run.agent_id)
    const why = this.#lacking[run.agent_id ?? '']?.why
    if (!agent && listed && why) throw new Failed(why === 'OLD_SERVICE' ? 'CANNOT_TELL' : why)
    if (!agent || !listed) throw new Failed('NOT_SEEN_HERE')
    const { cwd } = agent
    if (cwd === null) throw new Failed('FOLDER_UNKNOWN')
    const cli = await this.#mayOpen(agent.cli, cwd, settings)
    if (!cli.resumes) throw new Failed('NOT_SUPPORTED')
    if (settings.resume === 'folders' && !(await this.folders.reaches(settings.folders, cwd))) throw new Failed('FOLDER_NOT_ALLOWED')
    if (!cli.hasConversation(agent.session)) throw new Failed('CONVERSATION_GONE')
    if (this.#blind.has(cli.cli)) throw new Failed('CANNOT_TELL', 'an older background service of it may have it open')
    if (cli.skipsPermissions(cwd) && settings.clis[cli.cli]?.skipped_permissions !== 'allowed') throw new Failed('SKIPS_PERMISSIONS')
    let holder = 'nobody knows by whom'
    const held = await lock(this.#lockOf(agent.cli, agent.session), async (one) => {
      const [is] = await identify([one])
      holder = `by process ${one.pid}, ${is}`
      return is
    }, await self())
    if (!held) throw new Failed('CANNOT_TELL', `its conversation is held ${holder}`)
    let handed = false
    try {
      const env = { ...(await this.environment.now()), ...cli.extra }
      const name = await this.#nameFor(run, agent, cli)
      if (Date.now() - run.came > this.times.late) throw new Failed('EXPIRED')
      if (this.#stopping.has(run.run)) return { state: 'closed' }
      const { remote_control: wanted, model, effort } = /** @type {Chosen} */ (this.chosen[run.agent_id ?? ''] ?? settings)
      const remoteControl = settings.remote_control && wanted
      const offered = this.#offers.get(cli.cli)?.models ?? []
      // With one that is offered no more it would not start.
      const own = offered.length && model && !offered.some((one) => one.id === model) ? {} : { model, effort }
      const command = [...this.#commandOf(cli), ...cli.resumeArgs(agent.session, { remoteControl, ...own, hub: this.home.hub, cwd })]
      const opened = await this.place.open({ name, run: run.run, cwd, command, env })
      const process = await self(opened.pid)
      // While it asks something first, no file says that this conversation is open: until then the lock is its own, for launchers of other hubs too.
      held.hand(process)
      handed = true
      this.#set(run, { cli: agent.cli, session: agent.session, name, pane: opened.pane, ...process })
      const now = await this.#settle(run, cli)
      if (now.seen || (now.state && now.state !== 'open')) held.free()
      return now
    } finally {
      if (!handed) held.free()
    }
  }

  /** @param {string} path */
  async #mayRead(path) {
    const { code } = await this.folders.now(path)
    if (code) throw new Failed(code === 'ENOENT' || code === 'ENOTDIR' ? 'FOLDER_GONE' : 'FOLDER_NOT_ALLOWED')
  }

  /** The last look before the start: the conversation is open nowhere, neither as its CLI says nor in a terminal where it has not said so yet.
   * @param {Run} run @param {Known} agent @param {Cli} cli @returns {Promise<string>} a name for its terminal that is free */
  async #nameFor(run, agent, cli) {
    const untold = (/** @type {Error} */ error) => { throw new Failed('CANNOT_TELL', `not known what runs: ${error.message}`, error instanceof Untold) }
    const sessions = await cli.sessions().catch(untold)
    const terminals = await this.place.list().catch(untold)
    const here = sessions.filter((one) => one.id === agent.session)
    if (here.some((one) => one.process === 'alive')) throw new Failed('ALREADY_OPEN')
    const unsure = here.find((one) => one.process === 'unknown')
    if (unsure) throw new Failed('CANNOT_TELL', `its file names process ${unsure.pid}, and the system does not say since when that one runs`)
    const name = run.agent_id ?? ''
    const own = terminals.filter((one) => one.name === name || one.name.startsWith(`${name}-`))
    const silent = (/** @type {{run: string, pid: number}} */ { run: id, pid }) => id && !sessions.some((one) => one.pid === (this.runs[id]?.worker ?? pid) && one.process === 'alive')
    const asks = own.find(silent)
    if (asks) throw new Failed('CANNOT_TELL', `process ${asks.pid} in its terminal has not said which conversation it has`)
    const started = await startedFor(agent.session).catch(untold)
    const all = started.length ? await parents(alive(sessions)).catch(untold) : new Map()
    // It goes on with another conversation by now. Else it still asks something, and no file says that this one is open.
    const on = (/** @type {number} */ pid) => sessions.some((one) => one.process === 'alive' && below(one.pid, pid, all) !== null)
    const silently = started.find((pid) => !on(pid))
    if (silently) throw new Failed('CANNOT_TELL', `process ${silently} was started for its conversation, and has not said that it has it`)
    return own.length ? `${name}-${run.run}` : name
  }

  /** Until the CLI says that this conversation is open, or the screen that it asks something first.
   * @param {Run} run @param {Cli} cli @returns {Promise<Partial<Run>>} */
  async #settle(run, cli) {
    const end = Date.now() + this.times.settle
    for (;;) {
      await sleep(this.times.watch)
      // It goes: left as it is written down, and found by the next one.
      if (this.#ending && !this.revoked) return {}
      if ((await identify([processOf(run)]))[0] === 'gone') {
        this.#forget(run)
        return { state: 'failed', error: 'FAILED' }
      }
      const here = await this.#sessionOf(run, await cli.sessions().catch(() => []))
      if (here && (!run.session || here.id === run.session)) return { state: 'open', session: here.id, seen: true, waits_for: await this.#waits(run, here) }
      if (here && cli.choosesId) return this.#wrong(run, here)
      const asks = cli.asks(await this.place.screen(run.pane ?? ''))
      if (asks) return { state: 'open', waits_for: asks }
      if (Date.now() > end || this.#stopping.has(run.run)) return { state: 'open', waits_for: 'other' }
    }
  }

  /** Closes what was opened under this run if it is still that: the same process with the same conversation. If another one goes on there, or
   * nobody can say which, it is left. @param {Run} run @returns {Promise<boolean>} this agent is not open there any more */
  async #close(run) {
    const terminals = await this.place.list().catch(() => null)
    if (!run.pid) {
      if (!terminals) return false
      const terminal = terminals.find((one) => one.run === run.run)
      if (!terminal) return true
      Object.assign(run, await this.#known(run, terminal))
    }
    const [process] = await identify([processOf(run)])
    const terminal = terminals?.find((one) => one.run === run.run && one.pid === run.pid)
    // No terminal, and it goes on: ended by its number. Only where that is certain.
    const without = terminals !== null && !terminal && 'tells' in this.place
    if (process === 'gone' && !(without && run.worker)) return true
    if (process === 'unknown' || (!terminal && !without)) return false
    const sessions = []
    for (const cli of this.clis) if (!run.cli || run.cli === cli.cli) sessions.push(...(await cli.sessions()))
    const there = await this.#sessionOf(run, sessions)
    if (process === 'gone' && !(there?.process === 'alive' && there.id === run.session)) return true
    // Opened here, and it has not told yet which conversation it is, or only now.
    const young = this.#cliOf(run)?.choosesId && run.do === 'start' && !run.seen
    if (!run.session && !young) return true
    if (there && (run.session ? there.id !== run.session : !this.#beganWith(run, there, sessions))) {
      run.away = true
      return true
    }
    // It has told its conversation before and tells none now: it is just ending, or cannot be read.
    if (!there && run.seen) return false
    return this.#end(run, there, terminal?.pane)
  }

  /** A program may miss that its terminal goes: on a Mac one that opens it at that very moment waits for good. Then it is ended by its number.
   * @param {Run} run @param {Session} [there] the CLI itself, where what was opened is a script around it
   * @param {string} [pane] none: its terminal is gone, and tmux may have given its number to another one
   * @returns {Promise<boolean>} nothing of it runs any more */
  async #end(run, there, pane) {
    const all = [...(there && there.pid !== run.pid ? [there] : []), processOf(run)]
    if (pane !== undefined) await this.place.close(pane)
    for (let round = pane === undefined ? HEARS : 0; round < 2 * HEARS; round += 1) {
      const states = await identify(all)
      if (states.every((is) => is === 'gone')) return true
      if (round === HEARS && 'tells' in this.place) {
        this.log(`${run.run}: goes on without its terminal, and is ended`)
        for (const [index, { pid }] of all.entries()) if (states[index] === 'alive') endOf(pid)
      }
      await sleep(250)
    }
    return false
  }

  /** It should go on with a conversation and has begun another one: nobody has asked for that. @param {Run} run @param {Session} there @returns {Promise<Partial<Run>>} */
  async #wrong(run, there) {
    this.log(`resume: ${run.cli} has begun another conversation; it is closed again`)
    await this.#end(run, there, run.pane ?? '')
    return { state: 'failed', error: 'CONVERSATION_GONE' }
  }

  /** Runs that a crash broke off: what is there is looked at, nothing is done again. */
  async #pickUp() {
    const terminals = await this.place.list().catch(() => null)
    for (const run of Object.values(this.runs)) {
      if (run.state !== 'starting') continue
      // tmux says that there is none: after a power cut nothing is open. One that it still opens is found later all the same.
      const none = terminals && !terminals.some((one) => one.run === run.run)
      this.#set(run, none ? { state: 'failed', error: 'FAILED' } : { state: 'unknown', error: 'CANNOT_TELL' })
    }
    await this.#findLost()
    for (const run of Object.values(this.runs)) if (isOver(run.state) && !mayCome(run)) this.#forget(run)
  }

  /** @param {Run} run @param {Partial<Run>} now */
  #set(run, now) {
    const before = JSON.stringify(run)
    Object.assign(run, now)
    if (isOver(run.state)) run.ended ??= Date.now()
    if (isOver(run.state) && !mayCome(run)) this.#forget(run)
    if (JSON.stringify(run) !== before) this.#keepRuns()
  }

  #keepRuns() {
    for (const [id, run] of Object.entries(this.runs)) if (run.ended && run.told === run.state && Date.now() - run.ended > KEEP_RUNS_MS) delete this.runs[id]
    return this.#note('runs.json', this.runs)
  }
}
