/** Computers of a user and the launcher on each (contract, section 17): its side is played here. Kept apart from `world.ts`, which hands calls on. */
import type { AgentRef, Brand, CutOffOut, InviteChange, InvitedRun, LaunchedAgent, LaunchRun, LauncherCli, LauncherOut, PairingOut } from '../src/api/types.ts'
import { Refusal, type World } from './world.ts'

const MINUTE = 60_000
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString()
const now = () => new Date().toISOString()
let counted = 0
const id = (letter: string) => `${letter}-${(++counted).toString(36).padStart(4, '2')}${Math.random().toString(36).slice(2, 6)}`

interface Run {
  id: string
  /** Of an agent that is brought back; a new one has none until it has joined. */
  agent: string | null
  name: string
  cli: Brand
  group: string | null
  folder: string | null
  state: LaunchRun['state']
  error: string | null
  waits_for: string | null
  asked_at: string
  opened_at: string | null
  /** It waited for messages once since. */
  back?: boolean
  /** An agent asked for it: what its user said of model and effort, and what was found for it or chosen. */
  asked?: Pick<InvitedRun, 'model' | 'effort' | 'remote_control' | 'said'>
}
interface Known {
  state: LaunchedAgent['state']
  since: string | null
  folder: string | null
  waits_for: string | null
  /** It was cut off, and its user has not said that it may stay so. */
  wanted: boolean
}
interface Computer {
  id: string
  owner: string
  name: string
  computer: string
  system: LauncherOut['system']
  online: boolean
  seen: string
  back: string
  created_at: string
  clis: LauncherCli[]
  folders: LauncherOut['folders']
  more?: boolean
  settings: LauncherOut['settings']
  agents: Map<string, Known>
  runs: Run[]
}
/** The same folder has one id on a computer, whoever names it. */
const folderId = (label: string) => `f-${label}`
const allowed = (...labels: string[]) => labels.map((label) => ({ id: folderId(label), label }))
const bare = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')
/** Model and effort in a person's words. Null: this computer knows no such. */
function understood(cli: LauncherCli, said: string): { model: string | null; effort: string | null } | null {
  if (!said) return { model: null, effort: null }
  for (const { id, label, efforts } of cli.models) for (const effort of [null, ...efforts]) if (bare(label + (effort ?? '')) === bare(said)) return { model: id, effort }
  return null
}
const OPEN = ['asked', 'sent', 'unsure', 'open', 'closing']
const WAITING = ['asked', 'sent', 'unsure']
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const model = (id: string, label: string, efforts = EFFORTS, older = false) => ({ id, label, efforts, older })
const CLAUDE: LauncherCli = {
  cli: 'claude-code',
  version: '2.1.358',
  resume: true,
  new: true,
  new_why: null,
  skips_permissions: 'no',
  models: [model('claude-opus-5-6', 'Opus 5.6'), model('claude-fable-5-2', 'Fable 5.2'), model('claude-sonnet-5-6', 'Sonnet 5.6'), model('claude-haiku-5-5', 'Haiku 5.5'), model('claude-opus-5-5', 'Opus 5.5', EFFORTS, true), model('claude-haiku-4-5', 'Haiku 4.5', [], true)],
  default_efforts: EFFORTS,
}
/** Seen there, and not opened from here. */
const CODEX: LauncherCli = { cli: 'codex', version: '0.180.0', resume: false, new: false, new_why: 'not_supported', skips_permissions: 'no', models: [], default_efforts: [] }
const ANTIGRAVITY: LauncherCli = { cli: 'antigravity', version: '1.1.21', resume: true, new: true, new_why: null, skips_permissions: 'no', models: [model('gemini-3-pro', 'Gemini 3 Pro', ['low', 'high']), model('gemini-3-flash', 'Gemini 3 Flash', [])], default_efforts: [] }

export class Launchers {
  computers: Computer[] = []
  pairings: (PairingOut & { owner: string; code: string })[] = []
  /** The computer answers by itself, a step at a time. A test turns it off and says each step (`said`). */
  plays = true
  readonly world: World
  constructor(world: World) {
    this.world = world
  }

  // --- what the page gets ---

  #hint(owner: string): void {
    this.world.hint('launcher', {}, [owner])
    this.world.hint('todo', {}, [owner])
  }
  of(me: string, lid: string): Computer {
    const found = this.computers.find((one) => one.id === lid && one.owner === me)
    if (!found) throw new Refusal(404, 'LAUNCHER_NOT_FOUND', 'There is no such computer of yours.')
    return found
  }
  #isBack = (computer: Computer, aid: string) => this.#listens(aid) || !!computer.runs.findLast((one) => one.agent === aid)?.back
  #listens = (aid: string | null) => !!aid && this.world.agent(aid).presence === 'listening'
  #run = (run: Run): LaunchRun => ({ id: run.id, state: run.state, listening: !!run.back, error: run.error, waits_for: run.waits_for, asked_at: run.asked_at, opened_at: run.opened_at })
  #agent = (computer: Computer, aid: string): LaunchedAgent => {
    const { state, since, folder, waits_for } = computer.agents.get(aid)!
    const run = computer.runs.findLast((one) => one.agent === aid && one.state !== 'proposed' && one.state !== 'taken_back')
    return { agent: this.world.agentOut(this.world.agent(aid), computer.owner), state, since, folder, folder_id: folder && folderId(folder), waits_for, barred: this.#barred(computer, aid), back: this.#isBack(computer, aid), run: run && run.state !== 'closed' ? this.#run(run) : null }
  }
  #barred(computer: Computer, aid: string): string | null {
    const cli = computer.clis.find((one) => one.cli === this.world.agent(aid).brand)
    if (!cli?.resume) return 'NOT_SUPPORTED'
    if (computer.settings.resume === 'no') return 'NOT_ALLOWED_HERE'
    return cli.skips_permissions === 'refused' ? 'SKIPS_PERMISSIONS' : null
  }
  #there = (computer: Computer) => [...computer.agents.keys()].filter((aid) => !this.world.agent(aid).removed)
  list(me: string): LauncherOut[] {
    return this.computers.filter((one) => one.owner === me).map((one) => this.out(one))
  }
  out(computer: Computer): LauncherOut {
    const known = new Set(this.computers.flatMap((one) => [...one.agents.keys()]))
    return {
      id: computer.id,
      name: computer.name,
      computer: computer.computer,
      system: computer.system,
      version: '1.3.2',
      online: computer.online,
      last_seen_at: computer.online ? now() : computer.seen,
      created_at: computer.created_at,
      clis: computer.clis,
      folders: computer.folders,
      more_folders: !!computer.more,
      settings: computer.settings,
      agents: this.#there(computer).map((aid) => this.#agent(computer, aid)),
      coming: computer.runs.filter((run) => !run.agent && OPEN.concat('failed').includes(run.state)).map((run) => ({ name: run.name, cli: run.cli, group: this.world.groupRef(run.group!), folder: run.folder, run: this.#run(run) })),
      unknown: this.world.agents
        .filter((agent) => agent.owner === computer.owner && agent.kind === 'session' && agent.approved && !agent.removed && !agent.linked && !known.has(agent.id) && computer.clis.some(({ cli, resume }) => resume && cli === agent.brand))
        .map((agent): AgentRef => this.world.agentRef(agent.id)),
    }
  }
  /** One card per computer that is there, until every agent that was cut off listens again or may stay away. */
  cutOff(me: string): CutOffOut[] {
    return this.computers
      .filter((one) => one.owner === me && one.online)
      .flatMap((one) => {
        const there = this.#there(one).filter((aid) => !this.#barred(one, aid))
        const wanted = there.filter((aid) => one.agents.get(aid)!.wanted)
        if (wanted.every((aid) => this.#isBack(one, aid))) return []
        const closed = there.filter((aid) => one.agents.get(aid)!.state === 'closed' && !one.agents.get(aid)!.wanted)
        return [{ launcher: { id: one.id, name: one.name }, since: one.back, agents: wanted.map((aid) => this.#agent(one, aid)), closed: closed.map((aid) => this.#agent(one, aid)) }]
      })
  }
  /** Those stand on the card of their computer, not among the offline ones. */
  holds = (me: string, aid: string) => this.computers.some((one) => one.owner === me && one.agents.has(aid) && !this.#barred(one, aid) && (one.agents.get(aid)!.wanted || one.agents.get(aid)!.state === 'open'))
  pairingsOf = (me: string): PairingOut[] => this.pairings.filter((one) => one.owner === me).map(({ owner: _, code: __, ...out }) => out)

  // --- what the page asks for ---

  approve(me: string, lid: string, code: string): void {
    const asked = this.#pairing(me, lid)
    this.pairings = this.pairings.filter((one) => one !== asked)
    this.#hint(me)
    if (code !== asked.code) throw new Refusal(409, 'WRONG_CODE', 'This is not the code that the computer shows. The request was rejected.')
    this.add(me, asked.computer, [], {}, asked.id)
  }
  reject(me: string, lid: string): void {
    const asked = this.#pairing(me, lid)
    this.pairings = this.pairings.filter((one) => one !== asked)
    this.#hint(me)
  }
  #pairing(me: string, lid: string) {
    const asked = this.pairings.find((one) => one.id === lid && one.owner === me)
    if (!asked) throw new Refusal(404, 'LAUNCHER_NOT_FOUND', 'There is no such computer of yours.')
    return asked
  }
  rename(me: string, lid: string, name: string): void {
    this.of(me, lid).name = name.trim()
    this.#hint(me)
  }
  revoke(me: string, lid: string, close: boolean): void {
    const gone = this.of(me, lid)
    if (close) for (const run of gone.runs) if (run.state === 'open' && run.agent) this.world.setPresence(this.world.agent(run.agent).name, 'offline')
    this.computers = this.computers.filter((one) => one !== gone)
    this.#hint(me)
  }
  restore(me: string, lid: string, aids: string[]): { runs: string[] } {
    const computer = this.#away(this.of(me, lid))
    const runs = aids.map((aid) => {
      if (!computer.agents.has(aid)) throw new Refusal(404, 'AGENT_NOT_FOUND', 'There is no such agent.')
      const open = computer.runs.find((run) => run.agent === aid && WAITING.includes(run.state))
      if (open) return open.id
      const agent = this.world.agent(aid)
      return this.#ask(computer, { agent: aid, name: agent.name, cli: agent.brand, group: null, folder: computer.agents.get(aid)!.folder })
    })
    this.#hint(me)
    this.#play(computer)
    return { runs }
  }
  start(me: string, lid: string, body: Record<string, unknown>): { run: string } {
    const computer = this.#away(this.of(me, lid))
    const said = (key: string) => (typeof body[key] === 'string' ? (body[key] as string) : '')
    const beside = said('beside_agent_id')
    if (beside && !['open', 'cut'].includes(computer.agents.get(beside)?.state ?? '')) throw new Refusal(409, 'NOT_LAUNCHABLE', 'That computer cannot open it from here.', { why: 'FOLDER_NOT_ALLOWED' })
    const folder = beside ? (computer.agents.get(beside)?.folder ?? null) : (computer.folders.find((one) => one.id === body.folder_id)?.label ?? null)
    const run = this.#ask(computer, { agent: null, name: said('name'), cli: said('cli') as Brand, group: said('group_id'), folder })
    this.#hint(me)
    this.#play(computer)
    return { run }
  }

  // --- what an agent asks for ---

  /** New ones beside the agent that asks, and closed ones of its computer; they begin when its user agrees. Null: nothing opens them here. */
  propose(asker: string, group: string, names: string[], as: Record<string, string>, closed: string[]): { computer: string; fresh: Map<string, string>; closed: Map<string, string> } | null {
    const computer = this.computers.find((one) => one.online && one.agents.get(asker)?.state === 'open')
    const agent = this.world.agent(asker)
    const cli = computer?.clis.find((one) => one.cli === agent.brand && one.new)
    if (!computer || !cli) return null
    const { folder } = computer.agents.get(asker)!
    const fresh = names.map((name): [string, string] => {
      const said = as[name] ?? ''
      const found = understood(cli, said)
      return [name, this.#ask(computer, { agent: null, name, cli: cli.cli, group, folder }, { state: found ? 'proposed' : 'handed', asked: { model: null, effort: null, ...found, remote_control: null, said: found ? null : said } })]
    })
    const again = closed.map((name): [string, string] => {
      const one = this.world.named(name)
      return [one.id, this.#ask(computer, { agent: one.id, name, cli: one.brand, group: null, folder: computer.agents.get(one.id)!.folder }, { state: 'proposed', asked: { model: null, effort: null, remote_control: null, said: null } })]
    })
    return { computer: computer.name, fresh: new Map(fresh), closed: new Map(again) }
  }
  #find(rid: string): [Computer, Run] {
    for (const computer of this.computers) for (const run of computer.runs) if (run.id === rid) return [computer, run]
    throw new Refusal(404, 'LAUNCH_NOT_FOUND', 'There is no such start of yours.')
  }
  invited(rid: string): InvitedRun {
    const [computer, run] = this.#find(rid)
    return { ...this.#run(run), launcher_id: computer.id, folder: run.folder, cli: run.cli, ...run.asked! }
  }
  /** Its user agreed, with what they changed for it. */
  agreed(rid: string, change?: InviteChange): void {
    const [computer, run] = this.#find(rid)
    if (change?.cli && !change.by_agent && !computer.clis.find(({ cli }) => cli === change.cli)?.new) throw new Refusal(409, 'NOT_LAUNCHABLE', 'That computer cannot open it from here.', { why: 'NOT_SUPPORTED' })
    run.cli = change?.cli ?? run.cli
    if (change) run.asked = { model: change.model ?? null, effort: change.effort ?? null, remote_control: change.remote_control ?? null, said: null }
    if (run.state === 'proposed' || change) run.state = change?.by_agent ? 'handed' : 'asked'
    this.#hint(computer.owner)
    this.#play(computer)
  }
  notAgreed(rid: string): void {
    const [, run] = this.#find(rid)
    if (['proposed', 'handed', 'asked'].includes(run.state)) run.state = 'taken_back'
  }

  dismiss(me: string, lid: string, aids: string[]): void {
    const computer = this.of(me, lid)
    for (const aid of aids) if (computer.agents.has(aid)) computer.agents.get(aid)!.wanted = false
    this.#hint(me)
  }
  takeBack(me: string, lid: string): void {
    for (const run of this.of(me, lid).runs) if (run.state === 'asked') run.state = 'taken_back'
    this.#hint(me)
  }
  stop(me: string, rid: string): void {
    const computer = this.computers.find((one) => one.owner === me && one.runs.some((run) => run.id === rid))
    if (!computer) throw new Refusal(404, 'LAUNCH_NOT_FOUND', 'There is no such start of yours.')
    const run = computer.runs.find((one) => one.id === rid)!
    run.state = 'closing'
    this.#hint(me)
    if (this.plays) setTimeout(() => this.#closed(computer, run), 900)
  }
  #away(computer: Computer): Computer {
    if (!computer.online) throw new Refusal(409, 'LAUNCHER_AWAY', 'This computer is not connected.')
    return computer
  }
  #ask(computer: Computer, facts: Pick<Run, 'agent' | 'name' | 'cli' | 'group' | 'folder'>, asked: Partial<Run> = {}): string {
    const run: Run = { ...facts, id: id('r'), state: 'asked', error: null, waits_for: null, asked_at: now(), opened_at: null, ...asked }
    computer.runs.push(run)
    return run.id
  }

  // --- the computer's side ---

  #closed(computer: Computer, run: Run): void {
    run.state = 'closed'
    if (run.agent) {
      Object.assign(computer.agents.get(run.agent)!, { state: 'closed', since: now() })
      this.world.setPresence(this.world.agent(run.agent).name, 'offline')
    }
    this.#hint(computer.owner)
  }
  /** Two at a time, each a moment: asked, sent, open, and then it waits for messages. */
  #play(computer: Computer): void {
    if (!this.plays) return
    const busy = computer.runs.filter((run) => run.state === 'sent').length
    for (const run of computer.runs.filter((one) => one.state === 'asked').slice(0, Math.max(0, 2 - busy))) {
      run.state = 'sent'
      setTimeout(() => {
        this.#opened(computer, run)
        setTimeout(() => this.#back(computer, run), 1_200)
        this.#play(computer)
      }, 1_500)
    }
    this.#hint(computer.owner)
  }
  #opened(computer: Computer, run: Run): void {
    Object.assign(run, { state: 'open', opened_at: now() })
    if (run.agent) Object.assign(computer.agents.get(run.agent)!, { state: 'open', since: now() })
    this.#hint(computer.owner)
  }
  #back(computer: Computer, run: Run): void {
    if (!run.agent) {
      if (run.asked) run.agent = this.world.comeInvited(run.name, run.cli)
      else {
        const agent = this.world.addAgent(run.name, run.cli, this.world.user(computer.owner).email, 'listening', now(), computer.clis.find(({ cli }) => cli === run.cli)?.version ?? null)
        Object.assign(agent, { approved: true, linked: true })
        this.world.join(run.group!, agent)
        run.agent = agent.id
      }
      computer.agents.set(run.agent, { state: 'open', since: now(), folder: run.folder, waits_for: null, wanted: false })
    }
    run.back = true
    this.world.setPresence(this.world.agent(run.agent).name, 'listening')
    this.world.settleInvites()
    this.#hint(computer.owner)
  }
  /** One step of one agent, for a test or a picture. `name`: of the agent, or of a new one. */
  said(name: string, state: Run['state'] | 'listening', facts: Partial<Pick<Run, 'error' | 'waits_for'>> = {}): void {
    for (const computer of this.computers) {
      const run = computer.runs.findLast((one) => one.name === name)
      if (!run) continue
      if (state === 'open' || state === 'listening') this.#opened(computer, run)
      else if (state === 'closed') this.#closed(computer, run)
      else run.state = state
      Object.assign(run, { error: null, waits_for: null }, facts)
      if (state === 'listening') this.#back(computer, run)
      this.#hint(computer.owner)
    }
  }
  /** Two computers as a user has them, with a few agents more in the first group. `cut`: one of them was started again just now. */
  scene(email: string, cut = false): string {
    const owner = this.world.userByEmail(email)!.id
    const group = this.world.groups[0]!.id
    const bring = (name: string, brand: Brand, presence: 'listening' | 'offline') => {
      const agent = this.world.addAgent(name, brand, email, presence, ago(presence === 'listening' ? 0 : 12), '2.1.358')
      Object.assign(agent, { approved: true, linked: true })
      this.world.join(group, agent)
    }
    bring('網站', 'claude-code', cut ? 'offline' : 'listening')
    bring('資料整理', 'claude-code', cut ? 'offline' : 'listening')
    bring('報表', 'claude-code', cut ? 'offline' : 'listening')
    bring('簡報', 'claude-code', 'offline')
    bring('審稿', 'codex', 'offline')
    bring('會議記錄', 'claude-code', 'offline')
    this.world.named('會議記錄').linked = false
    const at = cut ? 'cut' : 'open'
    const lid = this.add(
      owner,
      'MacBook-Pro',
      [['網站', 'works/website', at], ['資料整理', 'works/data-tools', at], ['報表', 'works/reports', at], ['簡報', 'works/slides', 'closed'], ['審稿', 'Documents/drafts', cut ? 'cut' : 'seen']],
      { settings: { resume: 'seen', new: 'folders', remote_control: true }, folders: allowed('works', 'works/website', 'works/data-tools', 'works/reports', 'works/slides', 'works/price-list', 'works/shop-app') },
    )
    const runs = this.of(owner, lid).runs
    if (!cut) for (const name of ['網站', '資料整理', '報表']) runs.push({ id: id('r'), agent: this.world.named(name).id, name, cli: 'claude-code', group: null, folder: null, state: 'open', error: null, waits_for: null, asked_at: ago(40), opened_at: ago(39), back: true })
    this.add(owner, 'Mac-Studio', [['claude-文件', 'works/docs', 'closed']], { settings: { resume: 'folders', new: 'folders', remote_control: true }, folders: allowed('works', 'works/docs', 'works/manual'), clis: [ANTIGRAVITY, { ...CLAUDE, new: false, new_why: 'skips_permissions', skips_permissions: 'refused' }] })
    this.add(owner, 'office-pc', [], { online: false, seen: ago(200), system: { os: 'windows', version: '11' } })
    return lid
  }
  add(owner: string, computer: string, agents: [name: string, folder: string, state: Known['state']][], facts: Partial<Computer> = {}, lid = id('l')): string {
    this.computers.push({
      id: lid,
      owner,
      name: computer,
      computer,
      system: { os: 'macos', version: '27.2' },
      online: true,
      seen: now(),
      back: ago(2),
      created_at: ago(60 * 24 * 3),
      clis: [CLAUDE, CODEX],
      folders: [],
      settings: { resume: 'seen', new: 'same-folder', remote_control: true },
      runs: [],
      ...facts,
      agents: new Map(agents.map(([name, folder, state]) => [this.world.named(name).id, { state, since: ago(state === 'closed' ? 300 : 12), folder, waits_for: null, wanted: state === 'cut' || state === 'crashed' }])),
    })
    this.#hint(owner)
    return lid
  }
  /** Antigravity as well is installed on that computer. */
  withAntigravity(computer: string): void {
    const one = this.#named(computer)
    one.clis = [CLAUDE, ANTIGRAVITY, CODEX]
    this.#hint(one.owner)
  }
  set(name: string, settings: Partial<LauncherOut['settings']>): void {
    this.turn(name, { settings: { ...this.#named(name).settings, ...settings } })
  }
  /** Something else of the computer is different now. */
  turn(name: string, facts: Partial<Pick<Computer, 'online' | 'folders' | 'settings'>>): void {
    const computer = Object.assign(this.#named(name), facts)
    this.#hint(computer.owner)
  }
  /** Its user opened this agent there themselves, and it waits for an answer. */
  byHand(computer: string, name: string, waits_for: string): void {
    const one = this.#named(computer)
    const aid = this.world.named(name).id
    one.runs = one.runs.filter(({ agent }) => agent !== aid)
    Object.assign(one.agents.get(aid)!, { state: 'open', waits_for })
    this.world.setPresence(name, 'offline')
    this.#hint(one.owner)
  }
  #named = (name: string): Computer => this.computers.find((one) => one.name === name)!
  /** From now on a test says each step. */
  hold(): void {
    this.plays = false
  }
  scenePair = (email: string) => this.pair(this.world.userByEmail(email)!.id, 'MacBook-Pro')
  pair(owner: string, computer: string, sameNetwork: boolean | null = true): string {
    const code = 'K7M-4QX'
    const lid = id('l')
    this.pairings.push({
      id: lid,
      owner,
      code,
      computer,
      system: { os: 'macos', version: '27.2' },
      codes: ['R2D-9WT', code, 'H5N-3VC'],
      requested_at: ago(1),
      expires_at: ago(-29),
      same_network: sameNetwork,
      source: sameNetwork ? null : '198.51.100.23',
    })
    this.#hint(owner)
    return lid
  }
}
