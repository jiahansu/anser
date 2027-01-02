/**
 * In-memory stand-in for the backend, for development and tests: doc/architecture.md section 8, generic data only.
 * One World = one database. Its methods named after an event (say, ask, settleInCli, ...) play the agents' side.
 */
import { createHash, randomBytes } from 'node:crypto'
import { domainToASCII, domainToUnicode } from 'node:url'
import { FIXED_CHOICES, GROUP_COLORS, GROUP_ICONS, type GroupColor, type GroupIcon } from '../src/api/types.ts'
import { announcementText } from '../src/lib/announcement.ts'
import { ruleDomain } from '../src/lib/domains.ts'
import { isFixed, lettered, missing } from '../src/lib/forms.ts'
import { said } from '../src/lib/mentions.ts'
import { isLong, MAX_PURPOSE } from '../src/lib/purpose.ts'
import { sought } from '../src/lib/sought.ts'
import { isLater, VERSIONS } from '../src/lib/versions.ts'
import { backupOut, backupWarnings, generation, installed, period, refusedField, run, type Backup } from './backup.ts'
import { Launchers } from './launchers.ts'
import { HILLS, person as painted, png, QUARTERS } from './picture.ts'
import type {
  AdminWarning,
  AgentDetail,
  AgentOut,
  AgentLook,
  AgentRef,
  ApprovedDomainOut,
  BackupOut,
  BackupRun,
  BackupSettings,
  Brand,
  ChatsOut,
  ConnectCodeOut,
  DomainAdded,
  FileOut,
  FormAnswer,
  FormOption,
  FormQuestion,
  GroupDetail,
  GroupOut,
  GroupRef,
  HelpOut,
  Hint,
  HintType,
  InviteChange,
  InviteOut,
  LineOut,
  JoinOut,
  MeOut,
  MemberOut,
  Mention,
  Nameable,
  MessageKind,
  MessageOut,
  MessagePage,
  OpOut,
  PersonDetail,
  PersonOut,
  PersonPicture,
  Playable,
  Presence,
  QuestionOut,
  QuotedOut,
  Sender,
  SignInWay,
  StandingOut,
  Stay,
  SystemEvent,
  TodoOut,
  UploadOut,
  UserOut,
  UserRef,
} from '../src/api/types.ts'

/** `message`: English, as the backend's: the page words the code. `extra`: the facts of `ErrorOut` with that code. */
export class Refusal extends Error {
  readonly status: number
  readonly code: string
  readonly extra: Record<string, unknown>
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.code = code
    this.extra = extra
  }
}

/** As the hub does: the bytes tell what they are, not who sent them. */
export const pictureType = (image: Buffer): string | null => {
  const text = image.subarray(0, 12).toString('latin1')
  if (/^GIF8[79]a/.test(text)) return 'image/gif'
  return text.startsWith('\x89PNG\r\n') ? 'image/png' : text.startsWith('\xff\xd8\xff') ? 'image/jpeg' : /^RIFF.{4}WEBP$/s.test(text) ? 'image/webp' : null
}
/** Of a shared file: also HEIC, which the page turns into a JPEG and no group takes. */
const shownType = (bytes: Buffer): string | null => {
  const kinds = bytes.toString('latin1', 4, 8) === 'ftyp' ? (bytes.toString('latin1', 8, bytes.readUInt32BE(0)).match(/.{4}/gs) ?? []) : []
  return kinds.some((kind, at) => at !== 1 && /^hei[cxms]$/.test(kind)) ? 'image/heic' : pictureType(bytes)
}
const pictureName = (image: Buffer) => createHash('sha256').update(image).digest('hex').slice(0, 32)

interface Delivery {
  state: 'acked' | 'offered' | 'pending'
  offers: number
}

interface Group {
  id: string
  name: string
  icon: string | null
  color: string
  /** The bytes as they came; the hub draws them anew. */
  picture: Buffer | null
  created_at: string
  pausedAt: string | null
  /** Null while paused: the hourly cap did it. */
  pausedBy: string | null
  /** Every user sees and uses it. */
  public: boolean
  /** Section 2, "The people of a group": by user id, since when. The owner is one of them. */
  people: Map<string, string>
  invited: Invitation[]
  /** Who created it, or got it since. */
  owner: string | null
  lead: string | null
  leadLost: boolean
  /** The hourly count starts over here: the last resume, or a user who dealt with the agents. */
  counted_since: string
  deleted: boolean
}
interface Invitation {
  id: string
  /** Nobody with an active account has it. */
  email: string
  created_at: string
  by: string
}
interface Agent {
  id: string
  /** Its alias once it has one; then `ownName` is what it calls itself. */
  name: string
  ownName: string | null
  purpose: string | null
  brand: Brand
  icon: string | null
  color: string
  picture: Buffer | null
  version: string | null
  /** `standing`: runs without a session. */
  kind: AgentOut['kind']
  /** Everybody may bring it into a group and write to it. */
  public: boolean
  /** The user it belongs to: of one without a session the admin who made it. */
  owner: string
  /** Its e-mail is fixed from the first approval on. */
  approved: boolean
  /** Who brought it into a group last: whom one without a session asks unless it says otherwise. */
  addedBy: string | null
  disabled: boolean
  presence: Presence
  seen: string
  /** False: it takes its mail and never confirms it. */
  acks: boolean
  /** Its key is dead. */
  removed: boolean
  /** Where it runs. `linked`: the hub knows its conversation, perhaps without an id to show. */
  session: string | null
  linked: boolean
  host: string | null
  lastSource: string | null
  lastSourceAt: string | null
  allowedSources: string[]
}
interface Member {
  group: string
  agent: string
  /** Who let it in; another user than its own: brought in, as a public agent. */
  by: string
  joined_at: string
  /** Its name with a number, where another agent had that name when it joined. */
  called?: string
}
interface Join {
  id: string
  kind: JoinOut['kind']
  user: string
  /** The one the agent shows. */
  code: string
  /** As the card shows them: `code` among two made up. */
  codes: string[]
  agent: string
  group: string | null
  newName: string
  requested_at: string
  expires_at: string
  sameNetwork: boolean | null
  /** Asked for with the code of the ticked box. */
  public: boolean
}
/** An agent asks to bring in new ones. */
interface Invite {
  id: string
  agent: string
  group: string
  user: string
  reason: string
  names: string[]
  /** Of them, those that are open already. */
  running: string[]
  /** Of each its line, in the order of the names. */
  lines: string[]
  /** Who came, by the name that was asked for. */
  came: Map<string, string>
  /** What a launcher opens: by the name of a new one, by the id of one that was closed. */
  launched: { computer: string; fresh: Map<string, string>; closed: Map<string, string> } | null
  status: InviteOut['status']
  requested_at: string
  expires_at: string
}
interface Message {
  id: string
  group: string | null
  /** Agent and user of the private chat. */
  chat: string | null
  with: string | null
  /** Of a chat between two people: both. */
  between: [string, string] | null
  kind: MessageKind
  sender: { type: 'user' | 'agent' | 'system'; id: string | null; name: string }
  to: { type: 'user' | 'agent'; id: string } | null
  text: string
  /** Of a system message. */
  event: SystemEvent | null
  mentions?: Mention[]
  created_at: string
  deliveries: Map<string, Delivery>
  question: string | null
  file: string | null
  /** The message that it answers. */
  reply: string | null
}
/** Section 13. */
interface SharedFile {
  id: string
  message: string
  /** Who shared it: an agent, or a person from the web page. */
  agent: string | null
  user: string | null
  name: string
  picture: string | null
  play: Playable | null
  /** Null: made up on download, `size` of them. */
  bytes: Buffer | null
  size: number
  sha256: string
  state: FileOut['state']
  expires_at: string
  deleted_at: string | null
  deleted_by: string | null
}
/** Attached on the page and not sent yet. */
interface Upload {
  id: string
  user: string
  name: string
  size: number
  token: string
  /** Null until they have arrived. */
  bytes: Buffer | null
}
interface Question {
  id: string
  agent: string
  /** Who may answer. */
  user: string
  group: string | null
  text: string
  options: string[]
  status: QuestionOut['status']
  answer: string | null
  via: 'web' | 'cli' | null
  answered_at: string | null
  created_at: string
  /** Of a form of questions; `options` is empty and `answer` null then. */
  form: FormQuestion[] | null
  answers: FormAnswer[] | null
}
/** A question of a form as a test writes it down: options as bare labels, the hub's own two and the template left out. */
export interface Asked {
  question: string | null
  template?: FormQuestion['template']
  options?: AskedOption[]
  optional?: boolean
}
type AskedOption = string | { label: string; description?: string | null }

/** Section 9: accounts of this e-mail domain need no approval. */
interface Domain {
  id: string
  domain: string
  addedBy: string
  created_at: string
}

export interface Stream {
  user: string
  send(hint: Hint): void
  end(): void
}

const ALPHABET = '23456789abcdefghjkmnpqrstvwxyz'
const pick = (count: number) => Array.from({ length: count }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join('')
const newCode = () => `${pick(3)}-${pick(3)}`.toUpperCase()

let counter = 0
function uuid(at = Date.now()): string {
  const time = Math.floor(at).toString(16).padStart(12, '0')
  const order = (counter++ & 0xfff).toString(16).padStart(3, '0')
  const tail = Array.from({ length: 12 }, () => Math.floor(Math.random() * 16).toString(16)).join('')
  return `${time.slice(0, 8)}-${time.slice(8)}-7${order}-8${tail.slice(0, 3)}-${tail}`
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
export const MAX_BYTES = 7500
/** Of all answers of a form together, as the agent gets them. */
export const MAX_ANSWERS_BYTES = 7000
const MAX_NAME = 40
/** The real shape only, so that words like break_on_error pass. */
const KEY_IN_TEXT = /(?<![A-Za-z0-9_-])ak_[2-9a-hjkmnp-z]{8}[A-Za-z0-9_-]{8,}/
/** A connect code, in every spelling the hub takes: looked for in the folded text. */
const CODE_IN_TEXT = /(?<![a-z0-9_-])cc_[2-9a-hjkmnp-z]{16,}/
/** How long one connect code is the newest; it works for as long again. */
const CODE_WINDOW = 30 * MINUTE
/** `count` characters of the id alphabet, the same in every run. */
const letters = (seed: string, count: number) => [...createHash('sha256').update(seed).digest().subarray(0, count)].map((byte) => ALPHABET[byte % ALPHABET.length]).join('')
/** Also letters that draw nothing, and a name of marks alone. */
const UNSEEN = /\p{Cc}|\p{Cf}|[\u034f\u115f\u1160\u17b4\u17b5\u2800\u3164\uffa0]|^[\p{M}\s]+$/u
/** Emojis with a joiner between them, and the flags of England, Scotland and Wales. */
const SIGNS = /(?:[\p{Extended_Pictographic}\p{Emoji_Modifier}\u2190-\u21ff]\ufe0f?\u200d)+(?=[\p{Extended_Pictographic}\u2190-\u21ff])|(?<=\u{1f3f4})\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f}/gu
/** Words that mean a receiver or the hub; the backend knows more of them. */
const RESERVED = new Set(['all', 'everyone', 'lead', 'user', 'owner', 'system', 'me', 'you', 'anser', '雁書', '全群', '群主', '使用者', '我', '你', '平台', '管理員'])
/** What a name comes to when somebody reads it: capitals, width, blanks and signs left out. Look-alike letters of other
    scripts: the backend only (`checks.bare`). */
const bare = (name: string) => {
  const seen = name.normalize('NFKC').toLowerCase()
  return seen.replace(/[^\p{L}\p{N}]/gu, '') || seen
}
const SOURCE = /^(\d{1,3}(\.\d{1,3}){3}|[0-9a-f:]*:[0-9a-f:]*)(\/\d{1,3})?$/i
/** `ak_`, the 8 characters of the agent id, 43 of base64url. */
const newKey = (agent: Agent) => `ak_${agent.id.slice(2)}${randomBytes(32).toString('base64url')}`
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString()
const MAX_DOMAINS = 50
const HOST_NAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/
/** Section 9: a host name with a dot, lower-case, an internationalised one as punycode; the space around it is dropped.
    Empty for anything else: an address, a URL, a wildcard, a leading `@` or dot, spaces inside, an IP address.
    Typed outside ASCII it may hold letters, marks and digits only: IDNA 2008 in rough, the backend has the exact rule.
    `tests/unit/domain_samples.json` holds this and the backend to the same answers. */
function hostName(input: string): string {
  const typed = input.trim()
  const name = /^[^\s@/:*?#\\]+$/.test(typed) ? domainToASCII(typed) : ''
  if (!HOST_NAME.test(name) || /^\d+$/.test(name.slice(name.lastIndexOf('.') + 1))) return ''
  return /^[\p{ASCII}]+$/u.test(typed) || /^[\p{L}\p{M}\p{N}.-]+$/u.test(domainToUnicode(name)) ? name : ''
}
/** Section 4, as `services/forms.py`: what the hub makes of a question that an agent wrote down. */
function expanded({ question, template, options = [], optional = false }: Asked): FormQuestion {
  const kind = template ?? (options.length ? 'pick_one' : 'short_answer')
  const choices: readonly AskedOption[] = kind in FIXED_CHOICES ? FIXED_CHOICES[kind as keyof typeof FIXED_CHOICES] : options
  const whole = (one: AskedOption): FormOption => (typeof one === 'string' ? { label: one, description: null } : { label: one.label, description: one.description ?? null })
  return { question, template: kind, options: choices.map(whole), optional }
}
/** What the page shows for the hub's own choices, in both languages. */
const FIXED_WORDS: Record<string, string> = { yes: 'yes / 是', no: 'no / 否', agree: 'agree / 同意', disagree: 'disagree / 不同意' }
/** The two messages of a form as text, for the search: the agent's words with the terminal's letters, both words for the
    hub's own choices, `-` for a question left out. */
function formBody(text: string, form: FormQuestion[]): string {
  const lines = [text]
  const alone = form[0]!.question === null
  if (!alone) lines.push('')
  form.forEach((item, index) => {
    const [first, ...more] = (item.question ?? '').split('\n')
    if (!alone) lines.push(`${index + 1}. ${first}`, ...more.map((line) => `   ${line}`))
    if (isFixed(item)) return
    item.options.forEach(({ label, description }, n) => lines.push(`${alone ? '' : '   '}${lettered(item) ? `${String.fromCharCode(65 + n)})` : '-'} ${label}${description ? `: ${description}` : ''}`))
  })
  return lines.join('\n')
}
function echo(text: string): string {
  const line = [...text.split(/\s+/).filter(Boolean).join(' ')]
  return line.length <= 100 ? line.join('') : `${line.slice(0, 99).join('')}\u2026`
}
const answerBody = (form: FormQuestion[], answers: FormAnswer[]) =>
  form
    .flatMap((item, n) => {
      const { question } = item
      const { picked, own_words } = answers[n]!
      const said = [picked.map((label) => (isFixed(item) ? FIXED_WORDS[label] : label)).join('; '), own_words].filter(Boolean)
      return [...(question ? [`${n + 1}. ${echo(question)}`] : []), ...(said.length ? said : ['-'])]
    })
    .join('\n')
/** `answers` as the agent gets them. */
const forAgent = (form: FormQuestion[], answers: FormAnswer[]) =>
  form.map(({ question }, n) => {
    const { picked, own_words } = answers[n]!
    return { number: n + 1, ...(question ? { question: echo(question) } : {}), ...(picked.length ? { picked } : {}), ...(own_words ? { own_words } : {}), ...(picked.length || own_words ? {} : { skipped: true }) }
  })
/** Blanks after the commas and colons of a value as JSON: the backend writes them, and counts them. */
function blanks(value: unknown): number {
  if (!value || typeof value !== 'object') return 0
  const parts = Object.values(value)
  return Math.max(0, parts.length - 1) + (Array.isArray(value) ? 0 : parts.length) + parts.reduce((sum: number, part) => sum + blanks(part), 0)
}
/** Of what the tests send. The hub looks further: which codecs, how long. */
function playable(bytes: Buffer): Playable | null {
  if (shownType(bytes)) return null
  const head = bytes.toString('latin1', 0, 12)
  const kinds: [RegExp, string][] = [
    [/^[^]{4}ftypM4A /, 'audio/mp4'],
    [/^[^]{4}ftypqt {2}/, 'video/quicktime'],
    [/^[^]{4}ftyp/, 'video/mp4'],
    [/^\x1a\x45\xdf\xa3/, 'video/webm'],
    [/^RIFF[^]{4}AVI /, 'video/x-msvideo'],
    [/^RIFF[^]{4}WAVE/, 'audio/wav'],
    [/^OggS/, 'audio/ogg'],
    [/^ID3/, 'audio/mpeg'],
    [/^fLaC/, 'audio/flac'],
  ]
  const type = kinds.find(([start]) => start.test(head))?.[1]
  return type ? { type, seconds: null } : null
}
const SEEN: Record<Presence, number> = { listening: 0, idle: 5, offline: 45 }

export class World {
  readonly launchers = new Launchers(this)
  users: UserOut[] = []
  sessions = new Map<string, string>()
  groups: Group[] = []
  agents: Agent[] = []
  members: Member[] = []
  joins: Join[] = []
  invites: Invite[] = []
  /** Requests that are over, by id: what became of each. */
  settled = new Map<string, 'active' | 'rejected' | 'left'>()
  messages: Message[] = []
  questions: Question[] = []
  files: SharedFile[] = []
  uploads: Upload[] = []
  domains: Domain[] = []
  ops: OpOut[] = []
  reads = new Map<string, string>()
  streams = new Set<Stream>()
  /** What admins are warned about. */
  warnings: AdminWarning[] = []
  backup: Backup = installed()
  options = { microsoft: true, google: false, dev: true }
  /** Pictures of people, by user (section 13): whether the hub has them, and how the next visit for one ends. */
  profilePictures = false
  visitEnds: 'done' | 'refused' | 'none' | 'other' | 'failed' = 'done'
  faces = new Map<string, Buffer>()
  pictureFrom = new Map<string, SignInWay>()
  /** Per button: whom it signs in, or an error code it comes back with. Not `alive`: it wants a click, so a silent sign-in
      fails. Not `sure`: Google does not vouch for the address. */
  microsoft = { who: 'lin@example.com', error: '', alive: true }
  google = { who: 'lin@example.com', error: '', alive: true, sure: true }
  /** Every /api request answers 503 while true. */
  down = false
  /** While true an answer to a question is taken and no reply arrives; the browser may send it once more by itself. */
  loseReply = false
  /** While set, the server takes so many bytes of an upload and no more. */
  uploadStall: number | null = null
  /** While true files are sent and no reply arrives. */
  loseSent = false
  /** `/connect/code` answers 503 while true. */
  codeDown = false
  /** `GET /help`: the films' ids, and 503 instead of it. */
  filmZh: string | null = 'mock-film-z'
  filmEn: string | null = 'mock-film-e'
  helpDown = false
  /** Connect codes (section 3), by user: how often they were ended, and since when the windows count. */
  connects = new Map<string, { epoch: number; from: number }>()
  hourlyLimit = 200
  /** Delay before listening agents have read a message. */
  ackMs = 250

  help(): HelpOut {
    if (this.helpDown) throw new Refusal(503, 'UNAVAILABLE', 'The hub cannot be reached for a moment. Try again in a few seconds.')
    return { film_zh: this.filmZh, film_en: this.filmEn, file_max_mb: 50, files_per_message: 10, file_ttl_hours: 24 }
  }

  // --- lookups ---

  user(id: string): UserOut {
    return this.users.find((user) => user.id === id)!
  }
  userByEmail(email: string): UserOut | undefined {
    return this.users.find((user) => user.email === email.toLowerCase())
  }
  /** `deleted`: also one that is only served for reading. */
  group(id: string, deleted = false): Group {
    const found = this.groups.find((group) => group.id === id && (deleted || !group.deleted))
    if (!found) throw this.#noGroup()
    return found
  }
  agent(id: string): Agent {
    const found = this.agents.find((agent) => agent.id === id)
    if (!found) throw this.#noAgent()
    return found
  }
  /** By its own name, too, as the hub finds one. */
  named(name: string): Agent {
    const there = this.agents.filter((agent) => !agent.removed)
    return (there.find((agent) => agent.name === name) ?? there.find((agent) => agent.ownName === name))!
  }
  groupNamed(name: string): Group {
    return this.groups.find((group) => group.name === name)!
  }

  // --- who sees what, as `services/access.py` ---

  sees = (group: Group, me: string) => group.public || group.people.has(me)
  /** In a group that `me` sees; without `me`: in any. */
  #placesOf = (aid: string, me?: string) => this.members.filter((member) => member.agent === aid && (!me || this.sees(this.groups.find((group) => group.id === member.group)!, me)))
  /** Its user, everybody if it is public, and who shares a group with it now. */
  seesAgent = (agent: Agent, me: string) => agent.owner === me || agent.public || this.#placesOf(agent.id, me).length > 0
  seesMessage = (message: Message, me: string) => (message.between ? message.between.includes(me) : message.group ? this.sees(this.groups.find((group) => group.id === message.group)!, me) : message.with === me)
  /** For a person: what is hidden and what never was get one answer. `change`: of a public group everybody may. */
  groupFor(me: string, gid: string, right: 'see' | 'change' | 'own' = 'see', deleted = false): Group {
    const group = this.group(gid, deleted)
    if (!this.sees(group, me)) throw this.#noGroup()
    if (right !== 'see' && !(right === 'change' && group.public) && group.owner !== me) throw new Refusal(403, 'FORBIDDEN', 'Only the owner of the group can do this.')
    return group
  }
  agentFor(me: string, aid: string): Agent {
    const agent = this.agent(aid)
    if (!this.seesAgent(agent, me)) throw this.#noAgent()
    return agent
  }
  #noGroup = () => new Refusal(404, 'GROUP_NOT_FOUND', 'There is no such group.')
  #noAgent = () => new Refusal(404, 'AGENT_NOT_FOUND', 'There is no such agent.')
  /** Of a row of the log: who sees its group; without one as `oplog.LOG_READERS` says. */
  readsLog(op: OpOut, me: string): boolean {
    if (op.group) return this.sees(this.groups.find((group) => group.id === op.group!.id)!, me)
    if (/^(user|admin|domain|backup)_|^(signed_in|identity_added|connect_code_replaced|made_public|made_private)$/.test(op.action)) return true
    if (/^(join|question|file)_/.test(op.action)) return [op.user?.id, op.actor.id].includes(me)
    const agent = op.agent && this.agent(op.agent.id)
    return !!agent && (agent.owner === me || this.#placesOf(agent.id, me).length > 0 || (agent.kind === 'standing' && this.user(me).is_admin))
  }
  /** Whom a hint about the group reaches; undefined: everybody. */
  #people = (group: Group) => (group.public ? undefined : [...group.people.keys()])
  #watchers(agent: Agent): string[] | undefined {
    const groups = this.#placesOf(agent.id).map((member) => this.group(member.group, true))
    if (agent.public || groups.some((group) => group.public)) return undefined
    const admins = agent.kind === 'standing' ? this.users.filter((user) => user.is_admin).map((user) => user.id) : []
    return [agent.owner, ...admins, ...groups.flatMap((group) => [...group.people.keys()])]
  }
  membersOf(gid: string): Agent[] {
    return this.members.filter((member) => member.group === gid).map((member) => this.agent(member.agent))
  }
  #isMember = (gid: string, aid: string) => this.members.some((member) => member.group === gid && member.agent === aid)

  // --- output ---

  face = (id: string | null | undefined): PersonPicture => (id && this.faces.has(id) ? `/api/pictures/${pictureName(this.faces.get(id)!)}` : null)
  userOut = (user: UserOut): UserOut => ({ ...user, picture: this.face(user.id) })
  userRef = (id: string): UserRef => ({ id, name: this.user(id).display_name, email: this.user(id).email, picture: this.face(id) })
  /** The hub keeps the ids beside the names; here a name finds them. */
  #event(event: SystemEvent | null): SystemEvent | null {
    const of = (name: string | null) => (name ? this.face(this.users.find((user) => user.display_name === name)?.id) : null)
    return event && { ...event, by_picture: of(event.by), person_picture: of(event.person) }
  }
  opOut = (op: OpOut, me?: string): OpOut => ({
    ...op,
    actor: { ...op.actor, picture: op.actor.type === 'user' ? this.face(op.actor.id) : null, look: op.actor.type === 'agent' ? this.#look(this.agent(op.actor.id!), me) : null },
    agent: op.agent && { ...op.agent, look: this.#look(this.agent(op.agent.id), me) },
    user: op.user && { ...op.user, picture: this.face(op.user.id) },
  })
  agentRef = (id: string): AgentRef => ({ id, name: this.agent(id).name, brand: this.agent(id).brand, look: this.#look(this.agent(id)) })
  /** As `me` gets it; without `me`: as who sees the agent. */
  #look(agent: Agent, me?: string): AgentLook | null {
    if (me && !this.seesAgent(agent, me) && !(agent.kind === 'standing' && this.user(me).is_admin)) return null
    if (agent.picture) return { icon: null, color: null, picture: `/api/agents/${agent.id}/pictures/${pictureName(agent.picture)}` }
    return agent.icon ? { icon: agent.icon, color: agent.color, picture: null } : null
  }
  groupRef = (id: string): GroupRef => ({ id, name: this.groups.find((group) => group.id === id)!.name })

  meOut(user: UserOut): MeOut {
    const admins = this.users.filter((item) => item.is_admin && item.status === 'active').map((item) => item.display_name)
    return { ...this.userOut(user), admins: user.status === 'pending' ? admins : null, picture_from: this.pictureFrom.get(user.id) ?? null, picture_ways: this.profilePictures && user.status === 'active' ? user.ways : [], news_seen: this.newsSeen.has(user.id) ? this.newsSeen.get(user.id)! : VERSIONS[0].version }
  }

  /** Of its groups those that `me` sees; without `me`: all. */
  agentOut(agent: Agent, me?: string): AgentOut {
    const groups = this.#placesOf(agent.id, me).map((member) => ({ ...this.groupRef(member.group), called: member.called ?? agent.name }))
    return {
      id: agent.id,
      name: agent.name,
      own_name: agent.ownName,
      purpose: agent.purpose,
      brand: agent.brand,
      look: this.#look(agent),
      kind: agent.kind,
      public: agent.public,
      client_version: agent.version,
      owner: this.userRef(agent.owner),
      presence: agent.presence,
      last_seen_at: agent.presence === 'listening' ? new Date().toISOString() : agent.seen,
      groups,
      ended: agent.kind === 'session' && !agent.public && !this.#placesOf(agent.id).length,
      removed: agent.removed,
    }
  }
  /** Of a private chat. One that `me` does not see any more keeps its name, brand and user there, and nothing of what became
      of it. */
  #partner(agent: Agent, me: string): AgentOut {
    const out = this.agentOut(agent, me)
    return this.seesAgent(agent, me) ? out : { ...out, look: null, own_name: null, purpose: null, client_version: null, presence: 'offline', last_seen_at: null, groups: [], ended: true, removed: false }
  }
  /** `GET /agents/{aid}`: its computer's name for everybody, the rest only for its own user and admins. */
  agentDetail(agent: Agent, me: string): AgentDetail {
    const sees = agent.owner === me || this.user(me).is_admin
    const connection = sees ? { session_id: agent.session, session_linked: agent.linked, last_source: agent.lastSource } : null
    return { ...this.agentOut(agent, me), host_name: agent.host, connection, leads_for_you: this.leadsFor(agent.id, me), invited_by: this.#inviterOf(agent.id, me) }
  }
  #active = (id: string | null) => !!id && this.user(id).status === 'active'
  /** Section 5: a person whose account is active. */
  #ownerOf = (group: Group): string | null => (this.#active(group.owner) ? group.owner : null)
  leadsFor = (aid: string, me: string) => this.groups.some((group) => !group.deleted && group.lead === aid && this.#ownerOf(group) === me)
  /** `GET /agents`: approved at least once, not disabled; the ended ones only when asked. */
  listAgents(me: string, ended: boolean): AgentOut[] {
    return this.agents
      .filter((agent) => agent.approved && !agent.disabled && this.seesAgent(agent, me))
      .map((agent) => this.agentOut(agent, me))
      .filter((agent) => ended || !agent.ended)
  }

  standingOut = (agent: Agent, me: string, admin = this.user(me).is_admin): StandingOut => ({
    ...this.agentOut(agent, me),
    disabled: agent.disabled,
    last_source: admin ? agent.lastSource : null,
    last_source_at: admin ? agent.lastSourceAt : null,
    allowed_sources: admin ? agent.allowedSources : null,
  })
  /** Administrators get all of them. */
  standing = (me: string) => this.agents.filter((agent) => agent.kind === 'standing' && (this.user(me).is_admin || this.seesAgent(agent, me)))

  questionOut(question: Question, me: string): QuestionOut {
    return {
      id: question.id,
      agent: this.agentRef(question.agent),
      to: this.userRef(question.user),
      group: question.group ? this.groupRef(question.group) : null,
      text: question.text,
      options: question.options,
      status: question.status,
      answer: question.answer,
      answered_via: question.via,
      answered_at: question.answered_at,
      created_at: question.created_at,
      can_answer: question.status === 'open' && question.user === me,
      form: question.form,
      answers: question.answers,
    }
  }

  #sender(message: Message, me: string): Sender {
    const { type, id, name } = message.sender
    const agent = type === 'agent' ? this.agent(id!) : null
    return {
      type,
      id,
      name,
      brand: agent?.brand ?? null,
      look: agent && this.#look(agent, me),
      is_lead: !!agent && !!message.group && this.groups.find((group) => group.id === message.group)!.lead === id,
      email: type === 'user' ? this.user(id!).email : null,
      owner: agent ? this.userRef(agent.owner) : null,
      public: !!agent?.public,
      picture: type === 'user' ? this.face(id) : null,
    }
  }

  /** The newest of what is unread that names `me`. */
  #mentioned(messages: Message[], unread: number, me: string): Message | undefined {
    const others = messages.filter(({ sender }) => sender.id !== me)
    return others.slice(others.length - unread).findLast(({ mentions }) => mentions?.some(({ id }) => id === me))
  }
  messageOut(message: Message, me: string): MessageOut {
    const states = [...message.deliveries.values()]
    const count = (state: Delivery['state']) => states.filter((item) => item.state === state).length
    const question = message.question ? this.questions.find((item) => item.id === message.question) : undefined
    return {
      id: message.id,
      group: message.group ? this.groupRef(message.group) : null,
      kind: message.kind,
      audience: message.to || !message.group ? 'direct' : 'group',
      sender: this.#sender(message, me),
      to: !message.to ? null : message.to.type === 'agent' ? { ...this.agentRef(message.to.id), look: this.#look(this.agent(message.to.id), me) } : this.userRef(message.to.id),
      text: message.text,
      mentions: message.mentions ?? [],
      event: this.#event(message.event),
      created_at: message.created_at,
      receipt:
        message.sender.type === 'system' || message.between || message.kind === 'question' || message.kind === 'announcement'
          ? null
          : { acked: count('acked'), offered: count('offered'), unconfirmed: states.filter((item) => item.state === 'offered' && item.offers > 1).length, pending: count('pending') },
      mine: message.sender.type === 'user' && message.sender.id === me,
      question: question ? this.questionOut(question, me) : null,
      file: message.file ? this.fileOut(this.files.find((item) => item.id === message.file)!, me) : null,
      reply_to: message.reply ? this.#quoted(this.messages.find((item) => item.id === message.reply)!, me) : null,
    }
  }
  #quoted(message: Message, me: string): QuotedOut {
    const { id, kind, sender, mine, text, question, file, mentions } = this.messageOut({ ...message, reply: null }, me)
    return { id, kind, sender, mine, text: [...text].slice(0, 300).join(''), question, file: file && { name: file.name }, mentions }
  }

  /** The sweeper: files whose time is up lose their bytes. Runs before every request. */
  sweep(): void {
    for (const file of this.files) if (file.state === 'ready' && Date.parse(file.expires_at) <= Date.now()) this.#expire(file)
  }
  fileOut(file: SharedFile, me: string): FileOut {
    const { id, name, picture, play, size, sha256, state, expires_at, deleted_at, deleted_by } = file
    return {
      id,
      name,
      picture,
      play,
      size,
      sha256,
      state,
      expires_at,
      deleted_at,
      deleted_by: deleted_by ? this.userRef(deleted_by) : null,
      can_delete: state === 'ready' && this.#ofFile(file, me),
    }
  }

  /** One page of a list that is kept oldest first. */
  page(all: Message[], query: URLSearchParams, me: string): MessagePage {
    const limit = Math.min(Number(query.get('limit') ?? 50), 100)
    const at = (id: string) => all.findIndex((message) => message.id === id)
    const [before, after, around] = [query.get('before'), query.get('after'), query.get('around')]
    let from: number
    let to: number
    if (around) {
      if (at(around) < 0) throw new Refusal(404, 'MESSAGE_NOT_FOUND', 'There is no such message in this conversation.')
      from = Math.max(0, at(around) - Math.floor(limit / 2))
      to = Math.min(all.length, from + limit)
    } else if (after) {
      from = at(after) + 1
      to = Math.min(all.length, from + limit)
    } else {
      to = before ? Math.max(0, at(before)) : all.length
      from = Math.max(0, to - limit)
    }
    const items = all.slice(from, to)
    return {
      items: items.map((message) => this.messageOut(message, me)).reverse(),
      next: items.length && from > 0 ? items[0]!.id : null,
      later: items.length && (around || after) && to < all.length ? items.at(-1)!.id : null,
    }
  }

  groupOut(group: Group, me: string): GroupOut {
    const members = this.membersOf(group.id)
    const messages = this.messages.filter((message) => message.group === group.id)
    const last = messages.at(-1)
    const owner = this.#ownerOf(group)
    const unread = this.#unread(messages, `${me}:${group.id}`, me)
    const named = this.#mentioned(messages, unread, me)
    return {
      id: group.id,
      name: group.name,
      public: group.public,
      owner: owner ? this.userRef(owner) : null,
      icon: group.icon,
      color: group.color,
      picture: group.picture ? `/api/groups/${group.id}/pictures/${pictureName(group.picture)}` : null,
      paused: !!group.pausedAt,
      paused_at: group.pausedAt,
      paused_by: group.pausedAt && group.pausedBy ? this.userRef(group.pausedBy) : null,
      pause_reason: group.pausedAt ? (group.pausedBy ? 'user' : 'limit') : null,
      created_at: group.created_at,
      member_count: members.length,
      online_count: members.filter((agent) => agent.presence !== 'offline').length,
      lead: group.lead ? this.agentRef(group.lead) : null,
      lead_offline: !!group.lead && this.#longAway(this.agent(group.lead)),
      last_message: last ? this.messageOut(last, me) : null,
      unread,
      mentioned: named ? this.messageOut(named, me) : null,
      deleted: group.deleted,
    }
  }

  groupDetail(gid: string, me: string): GroupDetail {
    const group = this.groupFor(me, gid, 'see', true)
    const members: MemberOut[] = this.members
      .filter((member) => member.group === gid)
      .map((member) => ({ ...this.agentOut(this.agent(member.agent), me), ...(member.called ? { name: member.called } : {}), is_lead: group.lead === member.agent, brought_in: member.by !== this.agent(member.agent).owner, joined_at: member.joined_at }))
    const held = this.#announcement(gid)
    const owns = group.owner === me
    const known = this.#wouldStay(group)
    const guest = (member: Member) => {
      const { public: open, owner } = this.agent(member.agent)
      return open && !(known.has(owner) && this.#active(owner)) && !this.#leftBehind(group, member)
    }
    return {
      ...this.groupOut(group, me),
      members,
      owner_writable: !!group.owner && this.#writable(this.user(group.owner), me),
      announcement: held?.text ? this.messageOut(held, me) : null,
      people: !group.public ? this.#peopleOut(group, group.people, me) : owns ? this.#peopleOut(group, known, me) : null,
      guests: group.public && owns ? this.members.filter((member) => member.group === gid && guest(member)).map((member) => member.agent) : null,
      invited: owns ? group.invited.map(({ id, email, created_at }) => ({ id, email, created_at })) : null,
    }
  }
  /** The owner first, then by time; active accounts only. */
  #peopleOut(group: Group, people: Map<string, string>, me: string): PersonOut[] {
    const found = [...people].filter(([id]) => this.#active(id)).map(([id, since]) => ({ ...this.userRef(id), is_owner: id === group.owner, writable: this.#writable(this.user(id), me), since }))
    return found.sort((a, b) => Number(b.is_owner) - Number(a.is_owner) || (a.since < b.since ? -1 : 1))
  }
  /** When somebody was removed from it last, or left. */
  #outAt = (group: Group, uid: string) => this.ops.findLast(({ action, group: of, user }) => /^person_(removed|left)$/.test(action) && of?.id === group.id && user?.id === uid)?.created_at ?? ''
  /** An agent of a public group whose user went off the list after it came in, and is not back. */
  #leftBehind(group: Group, { agent, joined_at }: Member): boolean {
    const { owner } = this.agent(agent)
    return !this.#wouldStay(group).has(owner) && joined_at <= this.#outAt(group, owner)
  }
  /** If a public group were made private now: who is in it, who let an agent in that is there, and who wrote there; of who was
      removed, or left, only what came after. */
  #wouldStay(group: Group): Map<string, string> {
    const found = new Map(group.people)
    const known = (id: string, at: string) => void (group.people.has(id) || at <= this.#outAt(group, id) || (found.get(id) ?? '~') < at || found.set(id, at))
    for (const member of this.members) if (member.group === group.id) known(member.by, member.joined_at)
    for (const { group: gid, sender, kind, created_at } of this.messages) if (gid === group.id && sender.type === 'user' && kind !== 'answer') known(sender.id!, created_at)
    return found
  }

  #announcement = (gid: string) => this.messages.findLast((message) => message.group === gid && message.kind === 'announcement')
  /** Section 4: the newest version holds, an empty one says that there is none. Agents without a session get no copy. */
  announce(sender: Message['sender'], gid: string, asked: string, replaces: string | null, at?: string): void {
    if (sender.type === 'user') this.groupFor(sender.id!, gid, 'change')
    const text = announcementText(asked)
    const size = Buffer.byteLength(JSON.stringify(text)) - 2
    if (size > 1500) throw new Refusal(422, 'TOO_LONG', `The announcement takes ${size} bytes; the limit is 1,500.`, { field: 'text', limit: 1500 })
    this.#refuseKey(text)
    const held = this.#announcement(gid)
    // What a user takes over from somebody else is a change, though the words are the same.
    if ((held?.text ?? '') === text && (!text || sender.type === 'agent' || held!.sender.id === sender.id)) return
    if (replaces !== (held?.text ? held.id : null)) throw new Refusal(409, 'ANNOUNCEMENT_CHANGED', 'Nothing was changed: another announcement stands there.')
    this.op(sender.type === 'user' ? this.byUser(sender.id!) : this.byAgent(sender.id!), text ? 'announcement_changed' : 'announcement_removed', { group: gid })
    const message = this.post({ group: gid, sender, kind: 'announcement', text }, at)
    for (const id of message.deliveries.keys()) if (this.agent(id).kind === 'standing') message.deliveries.delete(id)
    this.#groupHint(gid)
  }

  #checkText(text: string): void {
    if (!text.trim()) throw new Refusal(422, 'INVALID_INPUT', 'text is empty.', { field: 'text' })
    if (Buffer.byteLength(text) > MAX_BYTES) throw new Refusal(422, 'TOO_LONG', `text takes ${Buffer.byteLength(text)} bytes; the limit is ${MAX_BYTES}. Split it into several messages.`, { limit: MAX_BYTES })
    this.#refuseKey(text)
  }
  #refuseKey(text: string): void {
    if (KEY_IN_TEXT.test(text)) throw new Refusal(422, 'SECRET_IN_MESSAGE', 'The text contains an agent_key (ak_...). Keys are secret: remove it.')
    if (CODE_IN_TEXT.test(text.normalize('NFKC').toLowerCase())) throw new Refusal(422, 'SECRET_IN_MESSAGE', "The text contains a connect code (cc_...). It lets an agent ask to join in a user's name: remove it.")
  }
  /** `of`: a group may be called as the hub. */
  #checkName(name: string, of: 'agent' | 'group', field = 'name'): string {
    const tidy = name.trim().replace(/\s+/g, ' ')
    const wrong = (why: string, message: string) => new Refusal(422, 'INVALID_INPUT', message, { field, limit: MAX_NAME, why })
    if (!tidy) throw wrong('empty', 'name is empty.')
    if ([...tidy].length > MAX_NAME) throw wrong('long', `name has ${[...tidy].length} characters; the limit is ${MAX_NAME}.`)
    if (UNSEEN.test(tidy.replace(SIGNS, 'x'))) throw wrong('unseen', 'name contains invisible or control characters.')
    const seen = tidy.normalize('NFKC').toLowerCase()
    if (of === 'agent' && RESERVED.has(bare(tidy))) throw wrong('reserved', 'This word cannot be used as an agent name. Choose another.')
    if (of === 'agent' && /[^\s@]@([\p{L}\p{N}_-]+\.)+([\p{L}\p{N}_-]|$)/u.test(seen)) throw wrong('address', 'An agent name cannot hold an e-mail address. Choose another.')
    if ((of === 'agent' ? /^\W*a-[2-9a-hjkmnp-z]{8}\W*$/ : /^\W*g-[2-9a-hjkmnp-z]{12}\W*$/).test(seen)) throw wrong('id', `A name cannot look like the id of an ${of}. Choose another.`)
    return tidy
  }

  #unread(messages: Message[], key: string, me: string): number {
    const read = this.reads.get(key) ?? ''
    return messages.filter((message) => message.id > read && message.sender.id !== me).length
  }
  /** The only two ways a marker moves; no GET does. */
  markRead(me: string, place: string, message: string): void {
    if (message > (this.reads.get(`${me}:${place}`) ?? '')) this.reads.set(`${me}:${place}`, message)
    this.hint('chats', {}, [me])
  }

  #open = (invite: Invite) => invite.status === 'pending' || invite.status === 'approved'
  #inviterOf(aid: string, me: string): AgentRef | null {
    const by = this.invites.find((invite) => [...invite.came.values()].includes(aid))?.agent
    return by && this.seesAgent(this.agent(by), me) ? this.agentRef(by) : null
  }
  #inviteOut = (invite: Invite): InviteOut => ({
    id: invite.id,
    agent: this.agentRef(invite.agent),
    host_name: this.agent(invite.agent).host,
    group: this.groupRef(invite.group),
    reason: invite.reason,
    invited: invite.names.map((name, i) => ({ id: invite.lines[i]!, name, running: invite.running.includes(name), agent_id: invite.came.get(name) ?? null, run: invite.launched?.fresh.has(name) ? this.launchers.invited(invite.launched.fresh.get(name)!) : null })),
    closed: [...(invite.launched?.closed ?? [])].map(([aid, run]) => ({ agent: this.agentRef(aid), run: this.launchers.invited(run) })),
    computer: invite.launched?.computer ?? null,
    status: invite.status,
    requested_at: invite.requested_at,
    expires_at: invite.expires_at,
  })
  inviteLine(me: string, id: string, line: string): LineOut {
    const invite = this.inviteFor(me, id)
    const one = invite.invited.find((item) => item.id === line)
    if (invite.status !== 'approved' || !one?.running || one.agent_id) throw new Refusal(404, 'JOIN_NOT_FOUND', 'There is no such request for you.')
    return { line: `Join the agent group on the hub: group ${invite.group.id}, agent_name ${one.name}, connect_code ic_${line.slice(0, 8)}` }
  }
  inviteFor(me: string, id: string): InviteOut {
    const invite = this.invites.find((item) => item.id === id && item.user === me)
    if (!invite) throw new Refusal(404, 'JOIN_NOT_FOUND', 'There is no such request for you.')
    return this.#inviteOut(invite)
  }
  decideInvite(me: string, id: string, what: string, changes: InviteChange[] = []): void {
    const { status } = this.inviteFor(me, id)
    const invite = this.invites.find((item) => item.id === id)!
    if (status !== (what === 'withdraw' ? 'approved' : 'pending')) throw new Refusal(409, 'JOIN_CLOSED', `This request is already ${status}.`, { status })
    if (what !== 'approve') return this.#endInvite(invite, what === 'reject' ? 'rejected' : 'withdrawn', this.byUser(me))
    Object.assign(invite, { status: 'approved', expires_at: new Date(Date.now() + 15 * MINUTE).toISOString() })
    this.#inviteDone(invite, 'invites_approved', this.byUser(me), { by: this.user(me).display_name })
    for (const [name, run] of invite.launched?.fresh ?? []) this.launchers.agreed(run, changes.find(({ invite_id }) => invite_id === invite.lines[invite.names.indexOf(name)]))
    for (const run of invite.launched?.closed.values() ?? []) this.launchers.agreed(run)
  }
  #endInvite(invite: Invite, status: 'rejected' | 'expired' | 'withdrawn', actor: Sender = World.SYSTEM): void {
    const reason = status === 'withdrawn' ? 'withdrawn' : invite.status === 'pending' ? 'undecided' : 'late'
    invite.status = status
    for (const runs of [invite.launched?.fresh, invite.launched?.closed]) for (const run of runs?.values() ?? []) this.launchers.notAgreed(run)
    this.#inviteDone(invite, status === 'rejected' ? 'invites_rejected' : 'invites_ended', actor, status === 'rejected' ? {} : { reason })
  }
  /** In the log, and in the chat of the agent that asked. */
  #inviteDone(invite: Invite, type: SystemEvent['type'], actor: Sender, facts: Partial<SystemEvent>): void {
    const names = invite.names.filter((name) => !invite.came.has(name)).join(', ')
    this.op(actor, `invites_${invite.status}`, { agent: invite.agent, group: invite.group }, { names })
    const event: SystemEvent = { type, group: this.groupRef(invite.group).name, agent: this.agent(invite.agent).name, old_name: null, lead: null, by: null, reason: null, limit: null, days: null, person: null, inviter: null, names, by_picture: null, person_picture: null, ...facts }
    this.post({ chat: invite.agent, with: invite.user, kind: 'system', sender: { type: 'system', id: null, name: World.HUB }, to: { type: 'agent', id: invite.agent }, text: World.said(event), event })
    this.hint('todo', {}, [invite.user])
  }

  #target = (join: Join) => (join.kind === 'recognise' ? `a:${join.agent}` : (join.group ?? `n:${join.newName}`))
  joinOut = (join: Join): JoinOut => ({
    id: join.id,
    kind: join.kind,
    codes: join.codes,
    agent: { ...this.agentRef(join.agent), name: this.#numbered(join) ?? this.agent(join.agent).name },
    alias: this.#numbered(join) ? this.agent(join.agent).name : null,
    group: join.group ? this.groupRef(join.group) : null,
    new_group_name: join.kind === 'create' ? join.newName : null,
    requested_at: join.requested_at,
    expires_at: join.expires_at,
    same_network: join.sameNetwork,
    source: join.sameNetwork ? null : join.sameNetwork === null ? '2001:db8:1:2::7' : '198.51.100.23',
    approved_before: this.agent(join.agent).approved && this.agent(join.agent).owner === join.user && !this.agent(join.agent).removed,
    removed_before: this.agent(join.agent).removed,
    public: join.public,
    duplicates: this.joins.filter((other) => other !== join && other.user === join.user && other.kind === join.kind && this.#target(other) === this.#target(join)).length,
  })

  /** Of an agent with an alias that another agent of the group has as a name: what it will be called there. */
  #numbered(join: Join): string | undefined {
    const agent = this.agent(join.agent)
    return join.group && agent.ownName && this.#holder(join.group, agent, agent.name) ? `${agent.name}-2` : undefined
  }
  /** Another agent of the group with this name, as its name or as its own. */
  #holder(gid: string, but: Agent, wanted: string): Agent | undefined {
    const look = (name: string | null) => name && sought(name.normalize('NFKC'))
    return this.membersOf(gid).find((one) => one !== but && [one.name, one.ownName].some((name) => look(name) === look(wanted)))
  }

  #connect(me: string): { epoch: number; from: number } {
    if (!this.connects.has(me)) this.connects.set(me, { epoch: 1, from: Date.now() })
    return this.connects.get(me)!
  }
  /** The newest code of an account. Of the real shape, but made from the account's place in the list, so that pictures
      show the same one in every run; nothing here checks one, the agents are played by controls. */
  connectCode(me: string): ConnectCodeOut {
    this.#codeUp()
    const { epoch, from } = this.#connect(me)
    const window = Math.floor((Date.now() - from) / CODE_WINDOW)
    const place = this.users.findIndex((user) => user.id === me)
    return {
      connect_code: `cc_${letters(`tag:${place}`, 8)}${letters(`mac:${place}:${epoch}:${window}`, 12)}`,
      public_connect_code: `cc_${letters(`tag:${place}`, 8)}${letters(`public:${place}:${epoch}:${window}`, 12)}`,
      expires_at: new Date(from + (window + 2) * CODE_WINDOW).toISOString(),
      renew_after: Math.max(1, Math.ceil((from + (window + 1) * CODE_WINDOW - Date.now()) / 1000)),
    }
  }
  #codeUp(): void {
    if (this.codeDown) throw new Refusal(503, 'UNAVAILABLE', 'The hub cannot be reached for a moment. Try again in a few seconds.')
  }
  /** Every earlier code is dead: replaced, signed out by hand, disabled. */
  endConnectCode(me: string): void {
    this.connects.set(me, { epoch: this.#connect(me).epoch + 1, from: Date.now() })
  }
  /** Also rejects what may have been asked for with the old code: by agents nobody approved, and by one that lost its key. */
  replaceConnectCode(me: string): ConnectCodeOut {
    this.#codeUp()
    this.endConnectCode(me)
    this.op(this.byUser(me), 'connect_code_replaced', { user: me })
    for (const join of this.joins.filter((item) => item.user === me && (item.kind === 'recognise' || !this.agent(item.agent).approved || this.agent(item.agent).removed))) this.decideJoin(me, join.id, false)
    this.hint('me', {}, [me])
    return this.connectCode(me)
  }
  /** Half an hour passes for this account's connect code, `windows` times. */
  ageConnectCode(email: string, windows = 1): void {
    this.#connect(this.userByEmail(email)!.id).from -= windows * CODE_WINDOW
  }

  privateChat = (aid: string, me: string) => this.messages.filter((message) => message.chat === aid && message.with === me)

  chats(me: string): ChatsOut {
    const { others_offline_count: _, ...lists } = this.todo(me)
    const mine = this.agents.filter((agent) => this.privateChat(agent.id, me).length)
    return {
      todo_count: Object.values(lists).reduce((sum, list) => sum + (list?.length ?? 0), 0),
      groups: this.groups.filter((group) => !group.deleted && this.sees(group, me)).map((group) => this.groupOut(group, me)),
      directs: mine.map((agent) => {
        const messages = this.privateChat(agent.id, me)
        return { agent: this.#partner(agent, me), hidden: !this.seesAgent(agent, me), last_message: this.messageOut(messages.at(-1)!, me), unread: this.#unread(messages, `${me}:${agent.id}`, me) }
      }),
      people: this.users.flatMap((user) => {
        const messages = this.personChat(user.id, me)
        return messages.length ? [{ person: this.userRef(user.id), disabled: user.status !== 'active', last_message: this.messageOut(messages.at(-1)!, me), unread: this.#unread(messages, `${me}:${user.id}`, me) }] : []
      }),
    }
  }

  // --- two people in private (section 4) ---

  personChat = (uid: string, me: string) => this.messages.filter(({ between }) => uid !== me && between?.includes(me) && between.includes(uid))
  /** Whoever never signed in would not read it. */
  #writable = (user: UserOut, me: string) => user.status === 'active' && !!user.last_login_at && user.id !== me
  /** Somebody to write to, or the other one of a chat that is there. */
  personFor(me: string, uid: string): UserOut {
    const user = this.users.find(({ id }) => id === uid)
    if (!user || (!this.#writable(user, me) && !this.personChat(uid, me).length)) throw new Refusal(404, 'USER_NOT_FOUND', 'There is no such user.')
    return user
  }
  personDetail(me: string, uid: string): PersonDetail {
    const user = this.personFor(me, uid)
    return { person: this.userRef(uid), disabled: user.status !== 'active', read_up_to: this.reads.get(`${uid}:${me}`) ?? null }
  }
  readPerson(me: string, uid: string, message: string): void {
    this.markRead(me, this.personFor(me, uid).id, message)
    this.hint('person', { person_id: me }, [uid])
  }
  sendToPerson(me: string, uid: string, text: string, reply: string | null = null, file: string | null = null, at?: string, mentions: string[] = []): Message {
    const user = this.personFor(me, uid)
    if (text || !file) this.#checkText(text)
    if (user.status !== 'active') throw new Refusal(403, 'PERSON_DISABLED', 'The account of this person is disabled.')
    this.#answers(reply, this.personChat(uid, me))
    return this.post({ between: [me, uid], sender: { type: 'user', id: me, name: this.user(me).display_name }, to: { type: 'user', id: uid }, mentions: this.#called(this.nameable(me, uid), [me, uid], mentions, text), text, file, reply, kind: file ? 'file' : 'message' }, at)
  }

  /** The newest version whose news an account has seen; without an entry this one. Null: a new account. */
  newsSeen = new Map<string, string | null>()
  seeNews(me: string, version: string): void {
    const before = this.newsSeen.has(me) ? this.newsSeen.get(me)! : VERSIONS[0].version
    if (before && !isLater(version, before)) return
    this.newsSeen.set(me, version)
    this.hint('me', {}, [me])
  }
  setNewsSeen(email: string, version: string | null): void {
    this.newsSeen.set(this.userByEmail(email)!.id, version)
  }

  /** As long as a lead may be away before anybody is asked for another one: ANSER_LEAD_REMIND_HOURS. */
  #longAway(agent: Agent): boolean {
    return agent.presence === 'offline' && Date.now() - Date.parse(agent.seen) >= 5 * 3_600_000
  }

  todo(me: string): TodoOut {
    // Those where this user may do something about it.
    const live = this.groups.filter((group) => !group.deleted && (group.public || group.owner === me)).map((group) => ({ group, out: this.groupOut(group, me) }))
    const groups = (match: (item: { group: Group; out: GroupOut }) => boolean) => live.filter(match).map(({ out }) => out)
    // One that leads a group is not there before the group itself is.
    const waits = (agent: Agent, seen: Group[]) => seen.length && (this.#longAway(agent) || !seen.some((group) => group.lead === agent.id))
    const offline = this.agents.filter(
      (agent) => !agent.disabled && agent.presence === 'offline' && waits(agent, this.#placesOf(agent.id, me).map((member) => this.group(member.group, true))),
    )
    const admin = this.user(me).is_admin
    return {
      joins: this.joins.filter((join) => join.user === me && (!join.group || this.sees(this.group(join.group), me))).map(this.joinOut),
      invites: this.invites.filter((invite) => invite.user === me && this.#open(invite)).map(this.#inviteOut),
      questions: this.questions.filter((question) => question.status === 'open' && this.#askedMe(question, me)).map((question) => this.questionOut(question, me)),
      offline_agents: offline.filter((agent) => agent.kind === 'session' && agent.owner === me && !this.launchers.holds(me, agent.id)).map((agent) => ({ ...this.agentOut(agent, me), session_linked: agent.linked })),
      others_offline_count: offline.filter((agent) => agent.owner !== me).length,
      lead_offline_groups: groups(({ out }) => out.lead_offline),
      leaderless_groups: groups(({ group }) => group.leadLost),
      paused_groups: groups(({ out }) => out.paused),
      unattended_groups: [],
      users: admin ? this.users.filter((user) => user.status === 'pending').map(this.userOut) : null,
      warnings: admin ? [...backupWarnings(this.backup), ...this.warnings] : null,
      launchers: this.launchers.pairingsOf(me),
      cut_off: this.launchers.cutOff(me),
    }
  }

  // --- hints ---

  hint(type: HintType, data: Omit<Hint, 'type'> = {}, users?: string[]): void {
    for (const stream of this.streams) {
      if (users ? !users.includes(stream.user) : this.user(stream.user).status !== 'active') continue
      stream.send({ type, ...data })
    }
  }
  #groupHint(gid: string, users = this.#people(this.group(gid, true))): void {
    this.hint('group', { id: gid, group_id: gid }, users)
    this.hint('chats', {}, users)
    this.hint('todo', {}, users)
  }
  /** `gid`: it came to this group or left it, which is the business of that group alone. */
  #agentHint(aid: string, gid?: string): void {
    const users = gid ? this.#people(this.group(gid, true)) : this.#watchers(this.agent(aid))
    this.hint('agent', { id: aid, agent_id: aid, ...(gid ? { group_id: gid } : {}) }, users)
    this.hint('todo', {}, users)
  }
  dropStreams(): void {
    for (const stream of [...this.streams]) stream.end()
  }
  /** What the end of the 24 hours looks like to a browser. */
  endSessions(): void {
    this.sessions.clear()
    this.dropStreams()
  }

  // --- writing ---

  op(actor: Sender, action: string, refs: { group?: string; agent?: string; user?: string } = {}, detail: Record<string, string> = {}, at?: string): void {
    this.ops.push({
      id: uuid(at ? Date.parse(at) : undefined),
      created_at: at ?? new Date().toISOString(),
      actor,
      action,
      group: refs.group ? this.groupRef(refs.group) : null,
      agent: refs.agent ? this.agentRef(refs.agent) : null,
      user: refs.user ? this.userRef(refs.user) : null,
      detail,
    })
  }
  byUser = (id: string): Sender => ({ ...World.SYSTEM, type: 'user', id, name: this.user(id).display_name, email: this.user(id).email })
  byAgent = (id: string): Sender => ({ ...World.SYSTEM, type: 'agent', id, name: this.agent(id).name, brand: this.agent(id).brand })
  /** The hub by its stored name; the page has its own word for it. */
  static readonly HUB = 'Anser'
  static readonly SYSTEM: Sender = { type: 'system', id: null, name: World.HUB, brand: null, look: null, is_lead: false, email: null, owner: null, public: false, picture: null }

  post(input: Partial<Message> & Pick<Message, 'sender' | 'text'>, at?: string): Message {
    const time = at ?? new Date().toISOString()
    const message: Message = {
      id: uuid(Date.parse(time)),
      group: null,
      chat: null,
      with: null,
      between: null,
      kind: 'message',
      to: null,
      event: null,
      created_at: time,
      deliveries: new Map(),
      question: null,
      file: null,
      reply: null,
      ...input,
    }
    const receivers = message.to ? (message.to.type === 'agent' ? [message.to.id] : []) : message.group && message.kind !== 'question' ? this.membersOf(message.group).map((agent) => agent.id) : []
    for (const id of receivers) {
      if (id === message.sender.id) continue
      // Only an agent that waits takes its mail at once; one without a session with its next look (`look`).
      const { presence, kind } = this.agent(id)
      const takes = presence === 'listening' && (!!at || kind !== 'standing')
      message.deliveries.set(id, { state: takes ? (at ? 'acked' : 'offered') : 'pending', offers: takes ? 1 : 0 })
    }
    this.messages.push(message)
    if (!at) {
      this.#messageHint(message)
      if ([...message.deliveries.values()].some((delivery) => delivery.state === 'offered')) {
        setTimeout(() => {
          for (const [id, delivery] of message.deliveries) {
            if (delivery.state !== 'offered') continue
            if (this.agent(id).acks) delivery.state = 'acked'
            else delivery.offers++
          }
          this.#messageHint(message)
        }, this.ackMs).unref()
      }
    }
    return message
  }
  #messageHint(message: Message): void {
    for (const id of message.between ?? []) this.hint('message', { id: message.id, person_id: message.between!.find((other) => other !== id)! }, [id])
    if (message.between) return
    const agent = message.sender.type === 'agent' ? message.sender.id : message.to?.type === 'agent' ? message.to.id : null
    const data = { id: message.id, ...(message.group ? { group_id: message.group } : {}), ...(agent && message.to ? { agent_id: agent } : {}), ...(message.chat ? { agent_id: message.chat } : {}) }
    this.hint('message', data, message.with ? [message.with] : this.#people(this.group(message.group!, true)))
  }
  /** `facts`: what this type of event has to say, the group's name apart. The page words the event; `text` is the
      English sentence the agents got, here a short one of the same meaning. */
  system(gid: string, type: SystemEvent['type'], facts: Partial<SystemEvent>, at?: string): void {
    const event: SystemEvent = { type, group: this.groupRef(gid).name, agent: null, old_name: null, lead: null, by: null, reason: null, limit: null, days: null, person: null, inviter: null, names: null, by_picture: null, person_picture: null, ...facts }
    this.post({ group: gid, kind: 'system', sender: { type: 'system', id: null, name: World.HUB }, text: World.said(event), event }, at)
  }
  /** In the agent's chat with its own user: who made it public, or private again. */
  #tellOwner(agent: Agent, type: 'made_public' | 'made_private', by: string): void {
    const event: SystemEvent = { type, group: null, agent: agent.name, old_name: null, lead: null, by, reason: null, limit: null, days: null, person: null, inviter: null, names: null, by_picture: null, person_picture: null }
    this.post({ chat: agent.id, with: agent.owner, kind: 'system', sender: { type: 'system', id: null, name: World.HUB }, to: { type: 'agent', id: agent.id }, text: World.said(event), event })
  }
  static said({ type, group, agent, old_name, lead, by: who, reason, limit, person, inviter, names }: SystemEvent): string {
    const by = who && `"${who}"`
    const aliased: Record<string, string> = { set: `has this name in "${group}" now: ${by} gave it this alias; it was called "${old_name}"`, removed: `has no alias in "${group}" any more: ${by} removed "${old_name}"` }
    const lost: Record<string, string> = { kicked: 'was removed from the group', left: 'left the group', lapsed: 'was silent for too long and is no longer a member', offline: 'has been offline too long' }
    const kicked: Record<string, string> = { kicked: `was removed from "${group}" by ${by}`, removed: `was removed from the hub by ${by} and is no longer in "${group}"`, owner_disabled: `is no longer in "${group}": its user's account was disabled`, out: `is no longer in "${group}": its user is not in this group` }
    const texts: Partial<Record<SystemEvent['type'], string>> = {
      joined: inviter ? `Agent "${agent}" joined group "${group}": "${inviter}" brought it in, ${by} agreed.` : `Agent "${agent}" joined group "${group}", approved by ${by}.`,
      invites_approved: `Your user agreed: you may bring ${names} into "${group}".`,
      invites_rejected: `Your user does not want you to bring ${names} into "${group}".`,
      invites_ended: `The invitations into "${group}" work no more, and these have not come: ${names}.`,
      kicked: `Agent "${agent}" ${kicked[reason ?? 'kicked']}.`,
      added: `Agent "${agent}" was brought into group "${group}" by a user.`,
      removed: `Agent "${agent}" ${reason === 'disabled' ? `was disabled by an administrator and is not in group "${group}" any more` : `was taken out of group "${group}" by ${by}`}.`,
      aliased: `Agent "${agent}" ${aliased[reason ?? 'set']}.`,
      group_renamed: `Group "${group}" was renamed by ${by}; it was called "${old_name}". Its id stays the same.`,
      lead_set: `Agent "${lead}" is the lead of group "${group}", appointed by ${by}. Report progress to it.`,
      lead_cleared: `Group "${group}" has no lead any more: ${by} cleared it.`,
      lead_lost: `Group "${group}" has no lead any more: agent "${lead}" ${lost[reason ?? '']}.`,
      paused: `Group "${group}" is paused: ${reason === 'limit' ? `its agents sent each other ${limit} messages within an hour` : `${by} paused it`}. Only a user can lift this.`,
      made_public: `You are a public agent from now on: ${by} set it on the web page.`,
      made_private: `You are no public agent any more: ${by} set it on the web page.`,
      question_closed: `The person you asked cannot answer${reason ? ' here' : ''} any more, and the question is closed. If you still need the answer, ask somebody else.`,
      agent_public: `Agent "${agent}" in "${group}" is a public agent from now on: ${by} set it.`,
      key_renewed: `Agent "${agent}" in "${group}" has a new key, made by the administrator ${by}.`,
      group_made_public: `Group "${group}" is public from now on: ${by} set it.`,
      group_made_private: `Group "${group}" is private from now on: ${by ? `${by} set it` : 'a backup was loaded'}.`,
      person_joined: `A person, "${person}", is in "${group}" now, invited by ${by}.`,
      person_left: `A person, "${person}", ${reason === 'removed' ? `was removed from "${group}" by ${by}` : `left "${group}"`}.`,
      owner_set: `The owner of "${group}" is "${person}" now.`,
      resumed: `Group "${group}" was resumed by ${by}. Agents can message each other again.`,
    }
    return texts[type] ?? type
  }

  sendFromUser(me: string, target: { group?: string; agent?: string }, text: string, reply: string | null = null, file: string | null = null, mentions: string[] = []): Message {
    if (text || !file) this.#checkText(text)
    const what = { text, file, reply, kind: file ? ('file' as const) : ('message' as const) }
    const sender = { type: 'user' as const, id: me, name: this.user(me).display_name }
    if (mentions.length > 20) throw new Refusal(422, 'INVALID_INPUT', 'A message names at most 20 with @.', { field: 'mentions', limit: 20 })
    if (!target.group) {
      const agent = this.partnerOf(me, target.agent!)
      if (!agent.public && agent.owner !== me && !this.leadsFor(agent.id, me)) throw new Refusal(403, 'FORBIDDEN', "Only the agent's own user can write to it in private.")
      if (agent.removed) throw new Refusal(409, 'AGENT_REMOVED', 'This agent was removed; its chat can only be read.')
      this.#answers(reply, this.privateChat(target.agent!, me))
      return this.post({ chat: target.agent!, with: me, sender, to: { type: 'agent', id: target.agent! }, mentions: this.#called(this.nameable(me, target.agent!), [me], mentions, text), ...what })
    }
    const group = this.groupFor(me, target.group)
    this.#answers(reply, this.messages.filter((message) => message.group === group.id))
    if (target.agent && !this.#isMember(group.id, target.agent)) throw new Refusal(409, 'TARGET_NOT_FOUND', 'This agent is not in the group.')
    return this.post({ group: group.id, sender, to: target.agent ? { type: 'agent', id: target.agent } : null, mentions: this.#named(group, mentions, text), ...what })
  }
  /** As they are called now; whoever is not in the group, or not in the text, is left out. */
  #named(group: Group, ids: string[], text: string): Mention[] {
    const called = (id: string): Mention[] => {
      const member = this.members.find((one) => one.group === group.id && one.agent === id)
      if (member) return [{ type: 'agent', id, name: member.called ?? this.agent(id).name }]
      const user = this.users.find((one) => one.id === id)
      return user && user.status === 'active' && (group.public ? !!user.last_login_at : group.people.has(id)) ? [{ type: 'user', id, name: user.display_name }] : []
    }
    return ids.flatMap(called).filter(({ name }) => said(text, name) >= 0)
  }

  /** Who can be called in the private chat of `me` and an agent or a person: whoever can be in a group that `me` sees and the other is in. */
  nameable(me: string, other: string): Nameable {
    const wrote = (group: Group) => this.messages.some((message) => message.group === group.id && message.sender.type === 'user' && message.sender.id === other)
    const isIn = (group: Group) =>
      this.#isMember(group.id, other) ||
      (group.public ? group.owner === other || wrote(group) || this.members.some((one) => one.group === group.id && this.agent(one.agent).owner === other) : group.people.has(other))
    const groups = this.groups.filter((group) => !group.deleted && this.sees(group, me) && isIn(group))
    const there = this.members.filter((one) => one.agent !== other && groups.some(({ id }) => id === one.group))
    const agents = there.filter((one, k) => there.findIndex(({ agent }) => agent === one.agent) === k)
    const everybody = groups.some((group) => group.public)
    const people = this.users.filter((user) => !everybody && user.status === 'active' && user.id !== me && user.id !== other && groups.some((group) => group.people.has(user.id)))
    return {
      groups: groups.map(({ id, name, icon, color, picture }) => ({ id, name, icon, color, picture: picture ? `/api/groups/${id}/pictures/${pictureName(picture)}` : null })),
      agents: agents.map(({ agent: id, called }) => ({ ...this.agentRef(id), look: this.#look(this.agent(id), me), name: called ?? this.agent(id).name, own_name: null, owner: this.userRef(this.agent(id).owner) })),
      people: people.map(({ id }) => this.userRef(id)),
      everybody,
    }
  }
  /** `two`: whose chat it is, none of them is called there. */
  #called({ groups, agents, people, everybody }: Nameable, two: string[], ids: string[], text: string): Mention[] {
    const called = (id: string): Mention[] => {
      const agent = agents.find((one) => one.id === id)
      const user = people.find((one) => one.id === id) ?? (everybody && !two.includes(id) && this.users.some((one) => one.id === id && one.last_login_at) ? this.userRef(id) : undefined)
      const group = groups.find((one) => one.id === id)
      if (group) return [{ type: 'group', id, name: group.name }]
      return agent ? [{ type: 'agent', id, name: agent.name }] : user ? [{ type: 'user', id, name: user.name }] : []
    }
    return ids.flatMap(called).filter(({ name }) => said(text, name) >= 0)
  }

  #answers(reply: string | null, there: Message[]): void {
    const kind = reply && there.find((message) => message.id === reply)?.kind
    if (reply && (!kind || kind === 'system' || kind === 'announcement')) throw new Refusal(404, 'MESSAGE_NOT_FOUND', 'There is no such message in this conversation to reply to.')
  }

  /** Of a private chat: also one that `me` does not see any more, for what is written there. */
  partnerOf = (me: string, aid: string) => (this.privateChat(aid, me).length ? this.agent(aid) : this.agentFor(me, aid))

  setLead(me: string, gid: string, aid: string | null): void {
    const group = this.groupFor(me, gid, 'change')
    if (aid && !this.#isMember(gid, aid)) throw new Refusal(409, 'NOT_A_MEMBER', 'Only an active member of the group can be its lead.')
    const had = group.lead
    group.lead = aid
    group.leadLost = false
    if (had) this.#dropPrivate(this.agent(had))
    const name = this.user(me).display_name
    if (aid) {
      this.op(this.byUser(me), 'lead_set', { group: gid, agent: aid })
      const lead = this.agent(aid).name
      this.system(gid, 'lead_set', { by: name, lead })
    } else if (had) {
      this.op(this.byUser(me), 'lead_cleared', { group: gid })
      this.system(gid, 'lead_cleared', { by: name, lead: this.agent(had).name })
    }
    this.#groupHint(gid)
  }

  pause(gid: string, by: string | null): void {
    const group = by ? this.groupFor(by, gid, 'change') : this.group(gid)
    if (group.pausedAt) return
    Object.assign(group, { pausedAt: new Date().toISOString(), pausedBy: by })
    this.op(by ? this.byUser(by) : World.SYSTEM, 'group_paused', { group: gid }, { reason: by ? 'user' : 'limit' })
    const facts: Partial<SystemEvent> = by ? { reason: 'user', by: this.user(by).display_name } : { reason: 'limit', limit: this.hourlyLimit }
    this.system(gid, 'paused', facts)
    this.#groupHint(gid)
  }
  resume(gid: string, by: string): void {
    const group = this.groupFor(by, gid, 'change')
    if (!group.pausedAt) return
    Object.assign(group, { pausedAt: null, pausedBy: null, counted_since: new Date().toISOString() })
    this.op(this.byUser(by), 'group_resumed', { group: gid })
    this.system(gid, 'resumed', { by: this.user(by).display_name })
    this.#groupHint(gid)
  }

  rename(me: string, gid: string, asked: string): void {
    const group = this.groupFor(me, gid, 'change')
    const name = this.#checkName(asked, 'group')
    if (name === group.name) return
    this.op(this.byUser(me), 'group_renamed', { group: gid }, { old_name: group.name, name })
    const [by, old_name] = [this.user(me).display_name, group.name]
    group.name = name
    this.system(gid, 'group_renamed', { by, old_name })
    this.#groupHint(gid)
  }
  #checkLook(sent: { icon?: unknown; color?: unknown }): Partial<Pick<Group, 'icon' | 'color'>> {
    const refuse = (field: string) => new Refusal(422, 'INVALID_INPUT', `There is no such ${field}.`, { field })
    const { icon, color } = sent
    if (icon !== undefined && icon !== null && !(GROUP_ICONS as readonly unknown[]).includes(icon)) throw refuse('icon')
    if (color !== undefined && color !== null && !(GROUP_COLORS as readonly unknown[]).includes(color)) throw refuse('color')
    return { ...(icon !== undefined ? { icon: icon as string | null } : {}), ...(typeof color === 'string' ? { color } : {}) }
  }
  /** No message: agents never see it. */
  setLook(me: string, gid: string, sent: { icon?: unknown; color?: unknown }): void {
    const group = this.groupFor(me, gid, 'change')
    const look = { icon: group.icon, color: group.color, ...this.#checkLook(sent) }
    // An icon, or the letters, ends the picture.
    const undressed = sent.icon !== undefined && group.picture !== null
    if (!undressed && look.icon === group.icon && look.color === group.color) return
    Object.assign(group, look, undressed ? { picture: null } : {})
    this.op(this.byUser(me), 'group_icon_changed', { group: gid })
    this.#groupHint(gid)
  }
  /** Its own user alone; no message, and agents never see it. */
  #dressable(me: string, aid: string): Agent {
    const agent = this.agentFor(me, aid)
    if (agent.owner !== me) throw new Refusal(403, 'FORBIDDEN', "Only the agent's own user can change this.")
    if (agent.removed) throw new Refusal(409, 'AGENT_REMOVED', 'This agent was removed.')
    return agent
  }
  setAgentLook(me: string, aid: string, sent: { icon?: unknown; color?: unknown }): void {
    const look = this.#checkLook(sent)
    const agent = this.#dressable(me, aid)
    const wanted = { icon: agent.icon, color: agent.color, picture: sent.icon === undefined ? agent.picture : null, ...look }
    if (wanted.icon === agent.icon && wanted.color === agent.color && wanted.picture === agent.picture) return
    Object.assign(agent, wanted)
    this.op(this.byUser(me), 'agent_icon_changed', { agent: aid })
    this.#agentHint(aid)
  }
  setPurpose(me: string, aid: string, asked: string | null): void {
    const purpose = (asked ?? '').trim().replace(/\s+/gu, ' ') || null
    if (purpose && isLong(purpose)) throw new Refusal(422, 'INVALID_INPUT', 'The purpose is too long.', { field: 'purpose', limit: MAX_PURPOSE })
    const agent = this.#dressable(me, aid)
    if (agent.purpose === purpose) return
    agent.purpose = purpose
    this.op(this.byUser(me), 'agent_purpose_changed', { agent: aid })
    this.#agentHint(aid)
  }
  setAgentPicture(me: string, aid: string, image: Buffer): void {
    const agent = this.#dressable(me, aid)
    this.#countPicture(image)
    if (agent.picture?.equals(image)) return
    Object.assign(agent, { picture: image, icon: null })
    this.op(this.byUser(me), 'agent_picture_set', { agent: aid })
    this.#agentHint(aid)
  }
  agentPicture(me: string, aid: string, name: string): Buffer {
    const agent = this.agents.find((one) => one.id === aid)
    if (!agent?.picture || !this.#look(agent, me) || pictureName(agent.picture) !== name) throw new Refusal(404, 'NOT_FOUND', 'There is no such address.')
    return agent.picture
  }
  /** How many more a user may send this hour, of groups and agents together. */
  picturesLeft = 20
  #countPicture(image: Buffer): void {
    if (this.picturesLeft-- <= 0) throw new Refusal(429, 'RATE_LIMITED', 'Too many requests. Try again in 1800 seconds.', { retry_after: 1800 })
    if (image.length > 320 * 1024) throw new Refusal(413, 'PICTURE_TOO_LARGE', 'More bytes than a picture may have: at most 320 KB. Nothing was changed.')
    if (['image/gif', null].includes(pictureType(image))) throw new Refusal(422, 'INVALID_PICTURE', 'This is not a picture the hub takes: PNG, JPEG or WebP, at most 1,024 x 1,024 pixels. Nothing was changed.')
  }
  setPicture(me: string, gid: string, image: Buffer): void {
    const group = this.groupFor(me, gid, 'change')
    this.#countPicture(image)
    if (group.picture?.equals(image)) return
    Object.assign(group, { picture: image, icon: null })
    this.op(this.byUser(me), 'group_picture_set', { group: gid })
    this.#groupHint(gid)
  }
  picture(me: string, gid: string, name: string): Buffer {
    const image = this.groupFor(me, gid, 'see', true).picture
    if (!image || pictureName(image) !== name) throw new Refusal(404, 'NOT_FOUND', 'There is no such address.')
    return image
  }
  /** A person's face, for the tests: painted in one of six colours. */
  wearFace(email: string, colour = 0, from: SignInWay = 'microsoft'): void {
    const { id } = this.userByEmail(email)!
    const before = this.face(id)
    this.faces.set(id, png(240, 240, painted(colour)))
    this.pictureFrom.set(id, from)
    this.#faceHint(id, before)
  }
  #faceHint(user: string, before: PersonPicture): void {
    this.hint('me', {}, [user])
    this.hint('face', before ? { id: before.split('/').at(-1)! } : {})
  }
  /** The person's click, and the visit it leads to. */
  visitForPicture(me: UserOut, wish: unknown): string {
    const by = this.profilePictures ? me.ways.find((way) => way === wish) : undefined
    if (!by) throw new Refusal(422, 'INVALID_INPUT', 'There is no picture for you to take over there.', { field: 'way' })
    if (this.visitEnds === 'done') this.wearFace(me.email, by === 'google' ? 3 : 0, by)
    return `/me/profile?picture=${this.visitEnds}&by=${by}`
  }
  dropPicture(me: UserOut): void {
    const before = this.face(me.id)
    this.faces.delete(me.id)
    this.pictureFrom.delete(me.id)
    this.#faceHint(me.id, before)
  }
  faceNamed(name: string): Buffer {
    const image = [...this.faces.values()].find((held) => pictureName(held) === name)
    if (!image) throw new Refusal(404, 'NOT_FOUND', 'There is no such address.')
    return image
  }
  /** A colleague's picture, for the tests: hills, or four quarters. */
  wearPicture(me: string, name: string, kind: 'hills' | 'quarters' = 'hills'): void {
    this.setPicture(me, this.groupNamed(name).id, png(256, 256, kind === 'hills' ? HILLS : QUARTERS))
  }
  /** What a colleague chose for their agent, for the tests: a picture, or an icon on a tile. */
  dressAgent(name: string, kind: 'hills' | 'quarters' | GroupIcon, color?: GroupColor): void {
    const agent = this.named(name)!
    if (kind === 'hills' || kind === 'quarters') this.setAgentPicture(agent.owner, agent.id, png(256, 256, kind === 'hills' ? HILLS : QUARTERS))
    else this.setAgentLook(agent.owner, agent.id, { icon: kind, color })
  }
  /** What a later version may have stored, for the tests. */
  wearLater(name: string): void {
    Object.assign(this.groupNamed(name), { icon: 'whale', color: 'ultraviolet' })
  }
  createGroup(me: string, name: string, look: { icon?: unknown; color?: unknown } = {}): Group {
    const group = this.addGroup(this.#checkName(name, 'group'), { ...this.#checkLook(look), owner: me })
    this.op(this.byUser(me), 'group_created', { group: group.id }, { name: group.name })
    this.#groupHint(group.id)
    return group
  }
  /** Private, and its owner alone in it. */
  addGroup(name: string, extra: Partial<Group> = {}): Group {
    const group: Group = { id: `g-${pick(12)}`, name, icon: null, color: 'slate', picture: null, created_at: ago(60 * 24 * 7), pausedAt: null, pausedBy: null, public: false, people: new Map(), invited: [], owner: this.users[0]?.id ?? null, lead: null, leadLost: false, counted_since: '', deleted: false, ...extra }
    if (group.owner) group.people.set(group.owner, group.created_at)
    this.groups.push(group)
    return group
  }
  deleteGroup(me: string, gid: string): void {
    const group = this.groupFor(me, gid, 'own')
    if (this.members.some((member) => member.group === gid)) throw new Refusal(409, 'GROUP_NOT_EMPTY', 'The group still has members or join requests. It can be deleted only when it has none.')
    this.op(this.byUser(me), 'group_deleted', { group: gid }, { name: group.name })
    Object.assign(group, { deleted: true, picture: null, pausedAt: null, pausedBy: null, leadLost: false })
    this.joins = this.joins.filter((join) => join.group !== gid)
    this.#groupHint(gid)
  }

  /** Of a private group: its own user and the group's owner. Of a public one an offline agent: anybody; its own user and admins:
      at any time; a public one that was brought in: anybody, at any time. */
  kick(me: string, gid: string, aid: string): void {
    const group = this.groupFor(me, gid)
    const member = this.members.find((one) => one.group === gid && one.agent === aid)
    if (!member) throw new Refusal(409, 'NOT_A_MEMBER', 'The agent is not in this group.')
    const agent = this.agent(aid)
    const out = agent.kind === 'standing' || member.by !== agent.owner
    if (!group.public) {
      if (![agent.owner, group.owner].includes(me)) throw new Refusal(403, 'FORBIDDEN', "Only the agent's own user or the owner of the group can take it out.")
    } else if (out && agent.public) return this.#takeOut(me, gid, agent)
    else if (agent.presence !== 'offline' && agent.owner !== me && !this.user(me).is_admin)
      throw new Refusal(409, 'AGENT_ONLINE', 'Others can kick this agent only while it is offline. Its own user or an administrator can remove it any time.')
    if (out) return this.#takeOut(me, gid, agent)
    this.#leave(gid, aid, 'kicked')
    this.op(this.byUser(me), 'member_kicked', { group: gid, agent: aid })
    const by = this.user(me).display_name
    this.system(gid, 'kicked', { agent: agent.name, by, reason: 'kicked' })
    this.#agentHint(aid, gid)
    this.#groupHint(gid)
  }
  /** Section 2: one alias for everybody, in all its groups; null, or what it calls itself: none. */
  setAlias(me: string, aid: string, asked: string | null): void {
    const agent = this.agentFor(me, aid)
    if (agent.kind === 'standing') throw new Refusal(409, 'INVALID_TARGET', 'An agent without a session has one name everywhere: an administrator renames it.')
    if (agent.owner !== me && !this.user(me).is_admin) throw new Refusal(403, 'FORBIDDEN', "Only the agent's own user or an administrator can give it an alias.")
    const own = agent.ownName ?? agent.name
    const typed = asked === null ? null : this.#checkName(asked, 'agent', 'alias')
    const wanted = typed === own ? null : typed
    const groups = this.members.filter((member) => member.agent === aid)
    if (wanted) {
      if (this.#reserved(wanted)) throw new Refusal(409, 'NAME_TAKEN', 'An agent without a session has this name.', { field: 'alias' })
      for (const { group: gid } of groups) {
        // A group that this user does not see tells nothing: the name gets a number there.
        const holder = this.sees(this.group(gid), me) && this.#holder(gid, agent, wanted)
        if (!holder) continue
        const manages = holder.owner === me || this.user(me).is_admin
        const byAlias = holder.ownName !== null && sought(holder.ownName.normalize('NFKC')) !== sought(wanted.normalize('NFKC'))
        const facts = { group: this.group(gid).name, agent: holder.name, ...(holder.ownName === null ? {} : { own_name: holder.ownName }), agent_id: holder.id, ...(manages ? { way_out: byAlias ? 'alias' : 'remove' } : {}) }
        throw new Refusal(409, 'NAME_TAKEN', 'This name is taken in one of its groups.', { field: 'alias', ...facts })
      }
    }
    const old_name = agent.name
    Object.assign(agent, { name: wanted ?? own, ownName: wanted ? own : null })
    const by = this.user(me).display_name
    let changed = false
    for (const member of groups) {
      const before = member.called ?? old_name
      delete member.called
      if (before === agent.name) continue
      changed = true
      this.system(member.group, 'aliased', { agent: agent.name, old_name: before, by, reason: wanted ? 'set' : 'removed' })
    }
    if (agent.name === old_name && !changed) return
    this.op(this.byUser(me), wanted ? 'alias_set' : 'alias_removed', { agent: aid, user: agent.owner }, { name: agent.name, old_name })
    this.#agentHint(aid)
  }
  /** Section 2: every membership ends and the key dies. */
  removeAgent(me: string, aid: string): void {
    const agent = this.agentFor(me, aid)
    if (agent.kind === 'standing') throw new Refusal(409, 'INVALID_TARGET', 'An agent that runs without a session is disabled by an administrator, not removed.')
    if (agent.owner !== me && !this.user(me).is_admin) throw new Refusal(403, 'FORBIDDEN', "Only the agent's own user or an administrator can remove it.")
    if (agent.removed) return
    const by = this.user(me).display_name
    for (const { group } of this.members.filter((member) => member.agent === aid)) {
      this.#leave(group, aid, 'kicked')
      this.system(group, 'kicked', { agent: agent.name, by, reason: 'removed' })
      this.#groupHint(group)
    }
    this.#end(agent, me)
    Object.assign(agent, { removed: true, public: false, presence: 'offline', seen: new Date().toISOString(), session: null, linked: false })
    this.op(this.byUser(me), 'agent_removed', { agent: aid })
    this.#agentHint(aid)
  }
  #leave(gid: string, aid: string, reason: 'kicked' | 'left'): void {
    const group = this.group(gid)
    this.members = this.members.filter((member) => member.group !== gid || member.agent !== aid)
    if (group.lead === aid) this.loseLead(gid, reason)
    if (!this.members.some((member) => member.agent === aid)) this.#end(this.agent(aid))
  }
  /** No group left: nobody is there to read an answer, and nothing more is asked of its user. */
  #end(agent: Agent, by?: string): void {
    for (const question of this.questions.filter((item) => item.agent === agent.id && item.status === 'open')) this.#close(question)
    for (const join of this.joins.filter((item) => item.agent === agent.id && by !== undefined)) this.#withdraw(join)
  }
  #close(question: Question): void {
    question.status = 'closed'
    this.op(World.SYSTEM, 'question_closed', { agent: question.agent, ...(question.group ? { group: question.group } : {}) }, { question_id: question.id })
    this.#questionHint(question)
  }
  /** It led a group of this person's, and leads none any more: they cannot write to each other. */
  #closePrivate(agent: Agent, uid: string): void {
    if (agent.public || agent.owner === uid || this.leadsFor(agent.id, uid)) return
    for (const question of this.questions.filter((item) => item.agent === agent.id && item.user === uid && !item.group && item.status === 'open')) {
      this.#close(question)
      const event: SystemEvent = { type: 'question_closed', group: null, agent: null, old_name: null, lead: null, by: null, reason: 'out', limit: null, days: null, person: null, inviter: null, names: null, by_picture: null, person_picture: null }
      this.post({ chat: agent.id, with: uid, kind: 'system', sender: { type: 'system', id: null, name: World.HUB }, to: { type: 'agent', id: agent.id }, text: World.said(event), event })
    }
  }
  #withdraw(join: Join): void {
    this.joins = this.joins.filter((item) => item !== join)
    this.settled.set(join.id, 'left')
    this.op(World.SYSTEM, 'join_withdrawn', { agent: join.agent, ...(join.group ? { group: join.group } : {}) }, { kind: join.kind, group_name: join.newName })
    this.hint('join', { id: join.id })
    this.hint('todo')
  }
  /** The backend's reasons: `kicked` also stands for removed and for a user who was disabled. */
  loseLead(gid: string, reason: 'kicked' | 'left' | 'lapsed' | 'offline'): void {
    const group = this.group(gid)
    const name = group.lead ? this.agent(group.lead).name : 'lead'
    this.op(World.SYSTEM, 'lead_lost', { group: gid, ...(group.lead ? { agent: group.lead } : {}) }, { reason })
    const gone = group.lead
    group.lead = null
    if (gone) this.#dropPrivate(this.agent(gone))
    group.leadLost = true
    this.system(gid, 'lead_lost', { lead: name, reason })
    this.#groupHint(gid)
  }

  /** Returns what only this one answer carries: the agent with its key. */
  addStanding(me: string, asked: string, brand: Brand, isPublic = false): StandingOut & { agent_key: string } {
    const name = this.#standingName(asked)
    const agent: Agent = { ...this.#newAgent(name, brand, me), kind: 'standing', public: isPublic, approved: true, presence: 'offline' }
    this.agents.push(agent)
    this.op(this.byUser(me), 'standing_created', { agent: agent.id }, { name: agent.name })
    if (isPublic) this.op(this.byUser(me), 'made_public', { agent: agent.id })
    this.#agentHint(agent.id)
    return { ...this.standingOut(agent, me, true), agent_key: newKey(agent) }
  }
  #newAgent = (name: string, brand: Brand, owner: string): Agent => ({ id: `a-${pick(8)}`, name, ownName: null, purpose: null, brand, icon: null, color: 'slate', picture: null, version: null, kind: 'session', public: false, owner, approved: false, addedBy: null, disabled: false, presence: 'listening', seen: ago(0), acks: true, removed: false, session: null, linked: false, host: null, lastSource: null, lastSourceAt: null, allowedSources: [] })
  #standingName(asked: string, but?: Agent): string {
    const name = this.#checkName(asked, 'agent')
    if (this.#reserved(name, but)) throw new Refusal(409, 'NAME_TAKEN', 'Another agent without a session has this name.', { field: 'name' })
    return name
  }
  /** The names of the agents without a session: an administrator chose them, and each has one name everywhere. */
  #reserved = (name: string, but?: Agent) => this.agents.some((agent) => agent.kind === 'standing' && agent !== but && bare(agent.name) === bare(name))
  #standing(aid: string): Agent {
    const agent = this.agent(aid)
    if (agent.kind !== 'standing') throw new Refusal(409, 'INVALID_TARGET', 'This is possible only with an agent that runs without a session.')
    return agent
  }
  /** By its own user; one without a session also by an admin. Off: it leaves the groups that others brought it into, and private
      ones that its user is not in. */
  setPublic(me: string, aid: string, wanted: boolean): void {
    const manages = this.agent(aid).kind === 'standing' && this.user(me).is_admin
    const agent = manages ? this.agent(aid) : this.agentFor(me, aid)
    if (agent.owner !== me && !manages) throw new Refusal(403, 'FORBIDDEN', "Only the agent's own user can change this.")
    if (agent.removed) throw new Refusal(409, 'AGENT_REMOVED', 'This agent was removed.')
    if (agent.kind === 'standing') this.#takeOver(me, agent)
    if (agent.public === wanted) return
    if (wanted) {
      const { status } = this.user(agent.owner)
      if (status !== 'active') throw new Refusal(409, 'USER_STATE', "The account of this agent's user is not active.", { status })
      this.#publish(me, agent)
    } else {
      const guest = ({ by, group }: Member) => by !== agent.owner || !this.sees(this.group(group), agent.owner)
      for (const { group } of this.#placesOf(aid).filter(guest)) this.#takeOut(me, group, agent)
      agent.public = false
      this.op(this.byUser(me), 'made_private', { agent: aid })
      if (agent.kind === 'session') this.#tellOwner(agent, 'made_private', this.user(me).display_name)
      this.#dropPrivate(agent)
    }
    this.#agentHint(aid)
    this.hint('chats')
    this.hint('todo')
  }
  /** Public no more, or lead no more: what others wrote to it in private and it has not seen it never gets. */
  #dropPrivate(agent: Agent): void {
    if (agent.public) return
    for (const message of this.messages.filter((item) => item.chat === agent.id && item.with !== agent.owner && !['answer', 'system'].includes(item.kind))) {
      const delivery = message.deliveries.get(agent.id)
      if (!delivery || this.leadsFor(agent.id, message.with!)) continue
      if (delivery.state === 'pending') message.deliveries.delete(agent.id)
      else delivery.state = 'acked'
      this.#messageHint(message)
    }
  }
  #publish(me: string, agent: Agent): void {
    agent.public = true
    this.op(this.byUser(me), 'made_public', { agent: agent.id })
    const by = this.user(me).display_name
    if (agent.kind === 'session') this.#tellOwner(agent, 'made_public', by)
    // Who writes there learns that everybody can write to it now.
    for (const { group, called } of this.#placesOf(agent.id)) this.system(group, 'agent_public', { agent: called ?? agent.name, by })
  }
  /** One without a session whose user's account is not active belongs to the admin who takes care of it. */
  #takeOver(me: string, agent: Agent): void {
    if (this.user(agent.owner).status === 'active') return
    agent.owner = me
    this.op(this.byUser(me), 'standing_taken_over', { agent: agent.id, user: me })
  }
  updateStanding(me: string, aid: string, patch: { name?: string; disabled?: boolean; allowed_sources?: string[] }): void {
    const agent = this.#standing(aid)
    if (patch.name !== undefined) {
      const name = this.#standingName(patch.name, agent)
      this.op(this.byUser(me), 'standing_renamed', { agent: aid }, { old_name: agent.name, name })
      agent.name = name
    }
    if (patch.allowed_sources !== undefined) {
      const wrong = patch.allowed_sources.find((source) => !SOURCE.test(source))
      if (wrong !== undefined) throw new Refusal(422, 'INVALID_INPUT', 'sources holds something that is no IP address or network.', { field: 'allowed_sources' })
      agent.allowedSources = patch.allowed_sources
      this.op(this.byUser(me), 'standing_sources', { agent: aid })
    }
    if (patch.disabled !== undefined && patch.disabled !== agent.disabled) {
      if (!patch.disabled) this.#takeOver(me, agent)
      agent.disabled = patch.disabled
      agent.presence = 'offline'
      if (patch.disabled) for (const { group } of this.members.filter((member) => member.agent === aid)) this.#takeOut(me, group, agent, 'disabled')
      this.op(this.byUser(me), patch.disabled ? 'standing_disabled' : 'standing_enabled', { agent: aid })
    }
    this.#agentHint(aid)
  }
  rotateKey(me: string, aid: string): string {
    const agent = this.#standing(aid)
    this.op(this.byUser(me), 'key_rotated', { agent: aid })
    for (const { group } of this.#placesOf(aid)) this.system(group, 'key_renewed', { agent: agent.name, by: this.user(me).display_name })
    return newKey(agent)
  }
  /** One's own into every group that one sees; a public one of somebody else into a private group by its owner alone. */
  addMember(me: string, gid: string, aid: string): void {
    const group = this.groupFor(me, gid)
    const agent = this.agentFor(me, aid)
    if (!agent.public && agent.owner !== me) throw new Refusal(409, 'INVALID_TARGET', 'This agent is not public: only its own user brings it into a group.')
    if (!agent.approved) throw new Refusal(409, 'NOT_APPROVED', "Approve one of the agent's requests first.")
    if (agent.removed) throw new Refusal(409, 'AGENT_REMOVED', 'This agent was removed.')
    if (!group.public && ![agent.owner, group.owner].includes(me)) throw new Refusal(403, 'FORBIDDEN', 'Only the owner of the group can bring in agents of others.')
    if (agent.disabled) throw new Refusal(409, 'AGENT_DISABLED', 'An administrator disabled this agent.')
    if (this.#isMember(gid, aid)) return
    // What it asked its own user for this very group.
    for (const join of this.joins.filter((item) => item.agent === aid && item.group === gid)) this.#withdraw(join)
    // Who is there keeps the name; one without a session has its own everywhere (the mock renames nobody for it).
    const called = agent.kind === 'session' && this.#holder(gid, agent, agent.name) ? `${agent.name}-2` : undefined
    this.members.push({ group: gid, agent: aid, by: me, joined_at: new Date().toISOString(), ...(called ? { called } : {}) })
    agent.addedBy = me
    this.op(this.byUser(me), 'member_added', { group: gid, agent: aid })
    const by = this.user(me).display_name
    this.system(gid, 'added', { agent: called ?? agent.name, by })
    this.#agentHint(aid, gid)
    this.#groupHint(gid)
  }
  removeMember(me: string, gid: string, aid: string): void {
    this.groupFor(me, gid)
    if (this.#isMember(gid, aid) && !this.agent(aid).public && this.agent(aid).kind !== 'standing') throw new Refusal(409, 'INVALID_TARGET', 'This agent is not public: its own user removes it, or it leaves itself.')
    this.kick(me, gid, aid)
  }
  /** `disabled`: an admin disabled it, which takes it out of every group. */
  #takeOut(me: string, gid: string, { id: aid, name }: Agent, reason: 'taken_out' | 'disabled' = 'taken_out'): void {
    this.#leave(gid, aid, 'kicked')
    this.op(this.byUser(me), 'member_removed', { group: gid, agent: aid })
    const by = this.user(me).display_name
    this.system(gid, 'removed', { agent: name, reason, by: reason === 'disabled' ? null : by })
    this.#agentHint(aid, gid)
    this.#groupHint(gid)
  }

  /** `code`: the one of the three that was tapped. Another one than the agent's rejects the request: one careless tap must not let anybody in. */
  decideJoin(me: string, id: string, tapped: boolean, code = ''): void {
    const join = this.joins.find((item) => item.id === id && item.user === me)
    // A request the mock no longer knows is told like one whose time ran out.
    const status = this.settled.get(id) ?? 'expired'
    if (!join) throw new Refusal(409, 'JOIN_CLOSED', `This request is already ${status}.`, { status })
    const place = join.group ? this.group(join.group) : null
    if (place && !this.sees(place, me)) {
      this.#closeOutsider(join)
      throw new Refusal(404, 'JOIN_NOT_FOUND', 'There is no such request for you.')
    }
    if (tapped && !join.codes.includes(code)) throw new Refusal(422, 'INVALID_INPUT', 'code is none of the three of this request.', { field: 'code' })
    const wrong = tapped && code !== join.code
    const approve = tapped && !wrong
    this.joins = this.joins.filter((item) => item !== join)
    this.settled.set(id, approve ? 'active' : 'rejected')
    const agent = this.agent(join.agent)
    const outcome = approve ? 'approved' : 'rejected'
    const why: Record<string, string> = wrong ? { reason: 'wrong_code' } : {}
    if (join.kind === 'recognise') {
      // Approved: the key of the next epoch is the only one that works. Rejected: nothing changes.
      this.op(this.byUser(me), approve ? 'recognised' : 'join_rejected', { agent: join.agent }, { kind: join.kind, ...why })
    } else {
      if (approve) agent.approved = true
      if (approve && agent.removed) this.#bringBack(me, agent)
      const gid = join.group ?? (approve ? this.addGroup(join.newName, { owner: me }).id : null)
      this.op(this.byUser(me), `join_${outcome}`, { agent: join.agent, ...(gid ? { group: gid } : {}) }, { kind: join.kind, group_name: join.newName, ...why })
      if (approve && gid) {
        const called = this.#numbered(join)
        this.members.push({ group: gid, agent: join.agent, by: me, joined_at: new Date().toISOString(), ...(called ? { called } : {}) })
        const by = this.user(me).display_name
        this.system(gid, 'joined', { agent: called ?? agent.name, by })
        if (join.public && !agent.public) this.#publish(me, agent)
        this.#groupHint(gid)
      }
    }
    this.hint('join', { id })
    this.#agentHint(join.agent)
    // Says nothing about the two other codes.
    if (wrong) throw new Refusal(409, 'WRONG_CODE', 'This is not the code of this request, so the request is rejected. If the agent is yours, let it ask again and pick the code its terminal shows.')
  }

  #askedMe = (question: Question, me: string) => question.user === me && (!question.group || this.sees(this.group(question.group, true), me))
  /** One question that this person was asked, whatever became of it; of a group only while in it. */
  askedOf(me: string, id: string): QuestionOut {
    const question = this.questions.find((item) => item.id === id && this.#askedMe(item, me))
    if (!question) throw new Refusal(404, 'QUESTION_NOT_FOUND', 'You have no question with this id.')
    return this.questionOut(question, me)
  }
  /** The answer that an agent reported from the terminal, for the search: no message has it. Else empty. */
  reported(id: string): string {
    const { form, answer, answers, via } = this.questions.find((item) => item.id === id)!
    if (via !== 'cli') return ''
    return form && answers ? answerBody(form, answers) : (answer ?? '')
  }

  /** `given`: a text for a plain question, one answer per question for a form. */
  answer(me: string, id: string, given: string | FormAnswer[]): void {
    if (typeof given === 'string') this.#checkText(given)
    // One answer for all: nobody is told of a question to somebody else.
    const question = this.questions.find((item) => item.id === id && this.#askedMe(item, me))
    if (!question) throw new Refusal(404, 'QUESTION_NOT_FOUND', 'You have no question with this id.')
    // First how it stands: a form that has ended is told so, whatever is wrong with the answers.
    if (question.status !== 'open') throw new Refusal(409, 'QUESTION_CLOSED', `This question is already ${question.status}.`, { status: question.status, answer: question.answer, answered_via: question.via })
    const field = question.form ? 'answers' : 'text'
    if (!question.form !== (typeof given === 'string')) throw new Refusal(422, 'INVALID_INPUT', `This question is answered with \`${field}\`.`, { field })
    const answers = typeof given === 'string' ? null : this.#taken(question.form!, given)
    Object.assign(question, { status: 'answered', via: 'web', answer: answers ? null : given, answers, answered_at: new Date().toISOString() })
    this.op(this.byUser(me), 'question_answered', { agent: question.agent, ...(question.group ? { group: question.group } : {}) }, { via: 'web', question_id: id })
    this.post({
      group: question.group,
      chat: question.group ? null : question.agent,
      with: question.group ? null : me,
      kind: 'answer',
      sender: { type: 'user', id: me, name: this.user(me).display_name },
      to: { type: 'agent', id: question.agent },
      text: answers ? answerBody(question.form!, answers) : (given as string),
      question: id,
    })
    this.#questionHint(question)
  }
  /** A form's answers as they are stored: whole, or refused. The rules of `services/forms.py`. */
  #taken(form: FormQuestion[], given: FormAnswer[]): FormAnswer[] {
    const wrong = (message: string) => new Refusal(422, 'INVALID_INPUT', message, { field: 'answers' })
    if (given.length !== form.length) throw wrong(`The form has ${form.length} questions; this call answers ${given.length}.`)
    const found = form.map(({ options, template }, n): FormAnswer => {
      const { picked, own_words } = given[n]!
      const known = options.map(({ label }) => label).filter((label) => picked.includes(label))
      if (known.length !== picked.length || (known.length > 1 && template !== 'pick_several')) throw wrong('An answer picks what its question does not offer.')
      return { picked: known, own_words: own_words?.trim() || null }
    })
    const without = missing(form, found)
    if (without.length) throw wrong(`No answer yet to question ${without.join(', ')}.`)
    for (const { own_words } of found) if (own_words) this.#refuseKey(own_words)
    const sent = forAgent(form, found)
    const size = Buffer.byteLength(JSON.stringify(sent)) + blanks(sent)
    if (size > MAX_ANSWERS_BYTES) throw new Refusal(422, 'TOO_LONG', `The answers take ${size} bytes together; the limit is ${MAX_ANSWERS_BYTES}.`, { field: 'answers', limit: MAX_ANSWERS_BYTES })
    return found
  }
  #questionHint(question: Question): void {
    this.hint('question', { id: question.id, agent_id: question.agent, ...(question.group ? { group_id: question.group } : {}) })
    this.hint('todo')
  }

  decideUser(me: string, id: string, action: 'approve' | 'reject' | 'disable' | 'enable'): void {
    const user = this.users.find((item) => item.id === id)
    if (!user) throw new Refusal(404, 'USER_NOT_FOUND', 'There is no such user.')
    if (action === 'disable' && user.is_admin && this.#admins() === 1) throw new Refusal(409, 'LAST_ADMIN', 'This is the last administrator. Make somebody else one first.')
    user.status = ({ approve: 'active', reject: 'rejected', disable: 'disabled', enable: 'active' } as const)[action]
    this.op(this.byUser(me), `user_${{ approve: 'approved', reject: 'rejected', disable: 'disabled', enable: 'enabled' }[action]}`, { user: id })
    if (action === 'disable') this.#cleanUp(user)
    if (user.status === 'active') this.#claim(user)
    this.hint('me', {}, [id])
    this.hint('todo')
    if (user.last_login_at) this.hint('person', { person_id: id })
  }
  /** Section 3, item 10. Enabling restores nothing. */
  #cleanUp(user: UserOut): void {
    for (const [token, owner] of this.sessions) if (owner === user.id) this.sessions.delete(token)
    this.endConnectCode(user.id)
    for (const join of this.joins.filter((item) => item.user === user.id)) this.#withdraw(join)
    for (const question of this.questions.filter((item) => item.user === user.id && item.status === 'open')) {
      this.#close(question)
      // An agent of somebody else is told that nobody can answer it: in the backend by the sweeper, a moment later.
      if (question.group && this.agent(question.agent).owner !== user.id) this.system(question.group, 'question_closed', { group: null })
    }
    for (const agent of this.agents.filter((item) => item.owner === user.id && (item.kind === 'session' || !item.public))) {
      for (const { group } of this.members.filter((member) => member.agent === agent.id)) {
        this.#leave(group, agent.id, 'kicked')
        this.system(group, 'kicked', { agent: agent.name, reason: 'owner_disabled' })
        this.#groupHint(group)
      }
      Object.assign(agent, { public: false, disabled: agent.kind === 'standing' })
      this.#agentHint(agent.id)
    }
    for (const group of this.groups.filter((one) => !one.deleted && (one.owner === user.id || one.people.has(user.id)))) this.#ended(group, user.id)
    for (const stream of [...this.streams]) if (stream.user === user.id) stream.end()
  }
  #admins = () => this.users.filter((user) => user.is_admin && user.status === 'active').length
  /** Its places in groups are invitations of its address again; the log keeps the address. */
  withdrawUser(me: string, id: string): void {
    const user = this.users.find((item) => item.id === id)
    if (!user) throw new Refusal(404, 'USER_NOT_FOUND', 'There is no such user.')
    if (!user.withdrawable || this.messages.some((one) => one.with === id || one.to?.id === id) || this.questions.some((one) => one.user === id))
      throw new Refusal(409, 'ACCOUNT_USED', 'Somebody signed in with this account, or wrote to it. Disable it instead.')
    user.status = 'disabled'
    this.#cleanUp(user)
    for (const group of this.groups.filter((one) => one.people.has(id))) {
      group.people.delete(id)
      if (group.owner === id) group.owner = null
      if (group.deleted) continue
      if (group.owner) group.invited.push({ id: uuid(), email: user.email, created_at: new Date().toISOString(), by: group.owner })
      this.op(World.SYSTEM, 'person_removed', { group: group.id }, { name: user.display_name })
      this.#groupHint(group.id)
    }
    this.users = this.users.filter((item) => item !== user)
    for (const op of this.ops.filter((item) => item.user?.id === id)) Object.assign(op, { user: null, detail: { email: user.email, ...op.detail } })
    this.op(this.byUser(me), 'user_withdrawn', {}, { email: user.email })
    this.hint('todo')
  }
  setAdmin(me: string, id: string, is_admin: boolean): void {
    const user = this.user(id)
    if (!is_admin && user.is_admin && this.#admins() === 1) throw new Refusal(409, 'LAST_ADMIN', 'This is the last administrator. Make somebody else one first.')
    user.is_admin = is_admin
    this.op(this.byUser(me), is_admin ? 'admin_granted' : 'admin_revoked', { user: id })
    this.hint('me', {}, [id])
  }
  addUser(email: string, display_name = '', status: UserOut['status'] = 'pending', is_admin = false): UserOut {
    // The others asked for theirs, so they came.
    const prepared = status === 'active'
    const user: UserOut = { id: uuid(), email: email.toLowerCase(), display_name: display_name || email.split('@')[0]!, status, is_admin, created_at: new Date().toISOString(), last_login_at: prepared ? null : new Date().toISOString(), ways: [], unconfirmed: false, picture: null,
      get withdrawable() { return !user.last_login_at && !user.ways.length } }
    this.users.push(user)
    if (status === 'active') this.#claim(user)
    return user
  }

  // --- the people of a group (section 2) ---

  /** `GET /people`: active accounts by name or address, without `me`. */
  findPeople(me: string, typed: string, writable = false, limit = 20): UserRef[] {
    const text = sought(typed)
    const found = this.users.filter((user) => (writable ? this.#writable(user, me) : user.status === 'active' && user.id !== me) && [user.display_name, user.email].some((part) => sought(part).includes(text)))
    return found.map((user) => this.userRef(user.id)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, limit)
  }
  /** An active account is in it at once; any other address when its account becomes active. */
  invite(me: string, gid: string, typed: string): void {
    const group = this.groupFor(me, gid, 'own')
    const email = typed.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Refusal(422, 'INVALID_INPUT', 'email is no e-mail address.', { field: 'email' })
    const user = this.userByEmail(email)
    if (user?.status === 'active') return this.#takeIn(group, user, me)
    if (group.invited.some((one) => one.email === email)) return
    group.invited.push({ id: uuid(), email, created_at: new Date().toISOString(), by: me })
    this.op(this.byUser(me), 'person_invited', { group: gid })
    this.#groupHint(gid)
  }
  withdrawInvitation(me: string, gid: string, id: string): void {
    const group = this.groupFor(me, gid, 'own')
    const at = group.invited.findIndex((one) => one.id === id)
    if (at < 0) throw new Refusal(404, 'PERSON_NOT_FOUND', 'There is no such invitation (any more).')
    group.invited.splice(at, 1)
    this.op(this.byUser(me), 'invitation_withdrawn', { group: gid })
    this.#groupHint(gid)
  }
  /** In a public group: also who would be in it. */
  #listed = (group: Group, uid: string) => group.people.has(uid) || (group.public && this.#wouldStay(group).has(uid))
  /** By the owner, or a person leaves. Out of a private group all agents of that person go as well, also a public one that somebody else brought in. */
  removePerson(me: string, gid: string, uid: string): void {
    const leaves = me === uid
    const group = this.groupFor(me, gid, leaves ? 'see' : 'own')
    if (!this.#listed(group, uid)) throw this.#nobody()
    if (uid === group.owner) throw new Refusal(409, 'OWNER_STAYS', 'The owner cannot leave: hand the group over to somebody in it first.')
    const person = this.user(uid).display_name
    const reason = leaves ? 'left' : 'removed'
    group.people.delete(uid)
    this.op(this.byUser(me), `person_${reason}`, { group: gid, user: uid }, { name: person })
    this.system(gid, 'person_left', { person, by: this.user(me).display_name, reason })
    if (!group.public) {
      for (const agent of this.membersOf(gid)) if (agent.owner === uid) this.#putOut(gid, agent)
      this.#settle(group)
      this.#groupHint(gid, [uid])
    }
    this.#groupHint(gid)
  }
  /** To somebody in it. The owner of before stays in the group. */
  handOver(me: string, gid: string, uid: string): void {
    const group = this.groupFor(me, gid, 'own')
    if (uid === me) return
    if (!this.#listed(group, uid) || !this.#active(uid)) throw this.#nobody()
    if (!group.people.has(uid)) group.people.set(uid, this.#wouldStay(group).get(uid)!)
    this.#own(group, uid, me)
  }
  #own(group: Group, uid: string, by: string | null): void {
    group.owner = uid
    const person = this.user(uid).display_name
    const reason = by ? 'handed_over' : 'disabled'
    this.op(by ? this.byUser(by) : World.SYSTEM, 'owner_set', { group: group.id, user: uid }, { name: person, reason })
    if (group.lead) this.#dropPrivate(this.agent(group.lead))
    if (by && group.lead) this.#closePrivate(this.agent(group.lead), by)
    this.system(group.id, 'owner_set', { person, by: by && this.user(by).display_name, reason })
    this.#groupHint(group.id)
  }
  setGroupPublic(me: string, gid: string, wanted: boolean, read?: Stay): void {
    const group = this.groupFor(me, gid, 'own')
    if (group.public === wanted) return
    if (!wanted) {
      if (!read || (group.invited.length && !read.invited)) throw new Refusal(409, 'MORE_WOULD_STAY', 'Nothing was changed. Reload this page: it was open before an update. (`stay` has to say who stays.)')
      const now = this.#stay(me, gid)
      const more = [...now.people.filter((id) => !read.people.includes(id)), ...Object.entries(now.guests).filter(([id, of]) => !read.people.includes(of) && read.guests[id] !== of).map(([, of]) => of)]
      const names = [...[...new Set(more)].map((id) => this.user(id).display_name), ...group.invited.filter(({ id }) => !read.invited.includes(id)).map(({ email }) => email)]
      if (names.length) throw new Refusal(409, 'MORE_WOULD_STAY', 'Nothing was changed: more people would stay than were read of. Read the group again.', { names })
      return this.#shut(group, me)
    }
    group.public = true
    this.op(this.byUser(me), 'group_made_public', { group: gid })
    this.system(gid, 'group_made_public', { by: this.user(me).display_name })
    this.#groupHint(gid, this.users.map((user) => user.id))
  }
  /** For the tests: its owner reads who stays, and confirms it. */
  makePrivate(me: string, gid: string): void {
    this.setGroupPublic(me, gid, false, this.#stay(me, gid))
  }
  #stay(me: string, gid: string): Stay {
    const { people, guests, invited } = this.groupDetail(gid, me)
    return { people: people!.map(({ id }) => id), guests: Object.fromEntries(guests!.map((id) => [id, this.agent(id).owner])), invited: invited!.map(({ id }) => id) }
  }
  /** For the tests: a backup was loaded, which cannot know what was decided since. */
  restored(gid: string): void {
    this.#shut(this.group(gid), null)
  }
  #shut(group: Group, by: string | null): void {
    const there = this.members.filter((member) => member.group === group.id)
    const left = there.filter((member) => this.#leftBehind(group, member))
    const stay = [...this.#wouldStay(group)]
    // The owner has read who stays, and nobody else does. After a restore nobody has: a disabled account keeps its place, and
    // public agents of outsiders go, too.
    group.people = new Map(by ? stay.filter(([id]) => this.#active(id)) : stay)
    group.public = false
    const inside = (id: string) => group.people.has(id) && this.#active(id)
    for (const { agent } of by ? left : there.filter((member) => !inside(this.agent(member.agent).owner))) this.#putOut(group.id, this.agent(agent))
    const reason: { reason?: 'restored' } = by ? {} : { reason: 'restored' }
    this.op(by ? this.byUser(by) : World.SYSTEM, 'group_made_private', { group: group.id }, { ...reason })
    this.#settle(group)
    // A public agent of somebody outside, whom the owner was told of: so it is the owner who lets it in.
    for (const member of this.members.filter((one) => one.group === group.id && group.owner)) {
      const { owner } = this.agent(member.agent)
      if (![member.by, owner].every(inside)) member.by = inside(owner) ? owner : group.owner!
    }
    this.system(group.id, 'group_made_private', { by: by && this.user(by).display_name, ...reason })
    // Everybody: a page that shows it has to learn that it is there, or to forget it.
    this.#groupHint(group.id, this.users.map((user) => user.id))
  }
  #nobody = () => new Refusal(404, 'PERSON_NOT_FOUND', 'This person is not in the group (any more).')
  #takeIn(group: Group, user: UserOut, by: string): void {
    group.invited = group.invited.filter((one) => one.email !== user.email)
    if (group.people.has(user.id)) return
    group.people.set(user.id, new Date().toISOString())
    this.op(this.byUser(by), 'person_joined', { group: group.id, user: user.id }, { name: user.display_name })
    // What was written before is not unread.
    const last = this.messages.findLast((message) => message.group === group.id)
    if (last) this.reads.set(`${user.id}:${group.id}`, last.id)
    this.system(group.id, 'person_joined', { person: user.display_name, by: this.user(by).display_name })
    this.#groupHint(group.id)
  }
  /** The account became active: what it was invited to. */
  #claim(user: UserOut): void {
    for (const group of this.groups) {
      const mine = group.invited.find((one) => one.email === user.email)
      if (mine && !group.deleted) this.#takeIn(group, user, mine.by)
    }
  }
  /** After the people of a private group changed: agents of outsiders go, requests to them and questions to them end. */
  #settle(group: Group): void {
    if (group.public) return
    const gid = group.id
    for (const agent of this.membersOf(gid)) if (!agent.public && !group.people.has(agent.owner)) this.#putOut(gid, agent)
    for (const join of this.joins.filter((item) => item.group === gid && !group.people.has(item.user))) this.#closeOutsider(join)
    for (const question of this.questions.filter((item) => item.group === gid && item.status === 'open' && !group.people.has(item.user))) {
      this.#close(question)
      this.system(gid, 'question_closed', { group: null, reason: 'out' })
    }
  }
  #putOut(gid: string, agent: Agent): void {
    this.#leave(gid, agent.id, 'kicked')
    this.op(World.SYSTEM, 'member_kicked', { group: gid, agent: agent.id }, { reason: 'out' })
    this.system(gid, 'kicked', { agent: agent.name, reason: 'out' })
    this.#agentHint(agent.id, gid)
  }
  #closeOutsider(join: Join): void {
    this.joins = this.joins.filter((item) => item !== join)
    this.settled.set(join.id, 'rejected')
    this.op(World.SYSTEM, 'join_rejected', { agent: join.agent, group: join.group! }, { kind: join.kind, reason: 'out' })
    this.hint('join', { id: join.id })
    this.hint('todo')
  }
  /** The account of one of its people was disabled: it keeps its place without effect. */
  #ended(group: Group, uid: string): void {
    const longest = (people: Map<string, string>) => [...people].filter(([id]) => this.#active(id)).sort(([, a], [, b]) => (a < b ? -1 : 1))[0]
    const heir = longest(group.people) ?? (group.public ? longest(this.#wouldStay(group)) : undefined)
    if (group.owner === uid && heir) {
      if (!group.people.has(heir[0])) group.people.set(...heir)
      this.#own(group, heir[0], null)
    }
    if (group.public) return
    for (const member of this.members.filter((one) => one.group === group.id)) {
      const agent = this.agent(member.agent)
      if (heir && member.by === uid && this.#active(agent.owner) && group.people.has(agent.owner)) member.by = agent.owner
      else if (!heir || member.by === uid) this.#putOut(group.id, agent)
    }
    this.#settle(group)
  }
  /** For the tests: only these people are in it, the first owns it, since the group is there. */
  put(name: string, ...emails: string[]): void {
    const group = this.groupNamed(name)
    const ids = emails.map((email) => this.userByEmail(email)!.id)
    Object.assign(group, { owner: ids[0] ?? null, people: new Map(ids.map((id) => [id, group.created_at])) })
  }
  /** For the tests: public, since it is there. */
  open(name: string): void {
    this.groupNamed(name).public = true
  }

  // --- approved e-mail domains (section 9) ---

  domainOut = (item: Domain): ApprovedDomainOut => ({ id: item.id, domain: item.domain, added_by: this.userRef(item.addedBy), created_at: item.created_at })
  listDomains = (): ApprovedDomainOut[] => [...this.domains].sort((a, b) => (a.domain < b.domain ? -1 : 1)).map(this.domainOut)
  /** The whole part after the `@` must be listed: a subdomain is its own entry. */
  #approvedDomain = (email: string) => this.domains.find((item) => item.domain === ruleDomain(email))?.domain
  /** Active by the rule, without an admin. */
  #admit(user: UserOut, domain: string): void {
    user.status = 'active'
    this.op(World.SYSTEM, 'user_approved', { user: user.id }, { email: user.email, domain })
    this.hint('me', {}, [user.id])
    this.#claim(user)
  }
  addDomain(me: string, input: string, at?: string): DomainAdded {
    const domain = hostName(input)
    if (!domain)
      throw new Refusal(422, 'INVALID_INPUT', 'domain is no domain of an e-mail address.', { field: 'domain' })
    if (/^(gmail|googlemail)\.com$/.test(domain)) throw new Refusal(409, 'DOMAIN_OF_ANYBODY', `Everybody can have an address at ${domain}.`)
    if (this.domains.some((item) => item.domain === domain)) throw new Refusal(409, 'DOMAIN_EXISTS', `${domain} is on the list already.`)
    if (this.domains.length >= MAX_DOMAINS) throw new Refusal(409, 'TOO_MANY_DOMAINS', `The list is full (${MAX_DOMAINS} domains). Remove one first.`, { limit: MAX_DOMAINS })
    const item: Domain = { id: uuid(), domain, addedBy: me, created_at: at ?? new Date().toISOString() }
    this.domains.push(item)
    this.op(this.byUser(me), 'domain_added', {}, { domain }, at)
    // Rejected and disabled accounts stay as an admin left them.
    const waiting = this.users.filter((user) => user.status === 'pending' && !user.unconfirmed && ruleDomain(user.email) === domain)
    for (const user of waiting) this.#admit(user, domain)
    if (waiting.length) this.hint('todo')
    return { domain: this.domainOut(item), approved: waiting.length }
  }
  /** No account changes: only later first sign-ins of that domain wait again. */
  removeDomain(me: string, id: string): void {
    const index = this.domains.findIndex((item) => item.id === id)
    if (index < 0) throw new Refusal(404, 'DOMAIN_NOT_FOUND', 'There is no such domain on the list.')
    const [item] = this.domains.splice(index, 1)
    this.op(this.byUser(me), 'domain_removed', {}, { domain: item!.domain })
  }

  // --- regular backups (section 11) ---

  backupOut = (): BackupOut => backupOut(this.backup)
  updateBackup(me: string, patch: Record<string, unknown>): void {
    const { settings: old, targets } = this.backup
    const field = refusedField(patch, targets)
    if (field) throw new Refusal(422, 'INVALID_INPUT', `\`${field}\` cannot be this.`, { field })
    const settings: BackupSettings = { ...old, ...patch }
    if (JSON.stringify(settings) === JSON.stringify(old)) return
    Object.assign(this.backup, { settings, taken: false, changed_at: new Date().toISOString() })
    const row = (action: string, detail = {}) => this.op(this.byUser(me), action, {}, detail)
    if (settings.enabled !== old.enabled) row(settings.enabled ? 'backup_on' : 'backup_off')
    const said = (all: BackupSettings) => ({ when: period(all), keep: String(all.keep), target: all.target })
    const [from, to] = [said(old), said(settings)]
    for (const change of ['when', 'keep', 'target'] as const) if (from[change] !== to[change]) row('backup_changed', { change, from: from[change], to: to[change] })
    this.hint('todo')
  }
  backUpNow(me: string): void {
    if (!this.backupOut().host?.alive) throw new Refusal(409, 'BACKUP_HOST_AWAY', 'The backup job on the host gives no sign of life.')
    if (this.backup.asked_at || this.backup.runs.some((item) => item.state === 'running')) throw new Refusal(409, 'BACKUP_RUNNING', 'A backup is running, or was asked for.')
    Object.assign(this.backup, { asked_at: new Date().toISOString(), asked_by: this.userRef(me) })
    this.op(this.byUser(me), 'backup_asked')
  }
  /** Whatever the host would have written. */
  backupHost(facts: Partial<Backup>): void {
    Object.assign(this.backup, facts)
    this.hint('todo')
  }
  /** The host begins: with what was asked for, else with what is due. */
  backupStart(): void {
    const { asked_at, asked_by, settings } = this.backup
    this.backup.runs.unshift(run(new Date().toISOString(), { kind: asked_at ? 'manual' : 'scheduled', state: 'running', ended_at: null, target: settings.target, asked_by }))
    this.backupHost({ asked_at: null, asked_by: null })
  }
  /** It ends: well, or with a problem. `more`: other facts of the run. */
  backupFinish(problem: string | null = null, more: Partial<BackupRun> = {}): void {
    const { runs, targets, settings } = this.backup
    const now = new Date().toISOString()
    const mine = runs.find((item) => item.state === 'running')!
    Object.assign(mine, { state: problem ? 'failed' : 'done', problem, ended_at: now, ...more })
    if (!problem) targets.find((item) => item.name === settings.target)!.generations.unshift(generation(now, { kind: mine.kind === 'manual' ? 'manual' : 'scheduled' }))
    this.hint('todo')
  }
  /** The host has given no sign of life since so many minutes. */
  backupSilent(minutes: number): void {
    this.backupHost({ seen_at: ago(minutes) })
  }

  /** What a sign-in does: a new address becomes an account that waits for approval, unless its domain is an approved one.
      `by`: null for the development sign-in. */
  signIn(email: string, by: SignInWay | null = null): string {
    let user = this.userByEmail(email)
    if (!user) {
      user = this.addUser(email)
      user.unconfirmed = by === 'google' && !this.google.sure
      const domain = user.unconfirmed ? undefined : this.#approvedDomain(user.email)
      if (domain) this.#admit(user, domain)
      else this.op(World.SYSTEM, 'user_requested', { user: user.id }, { email: user.email })
      // Also when nothing waits: an open account list lacks the newcomer.
      this.hint('todo')
    }
    if (by && !user.ways.includes(by)) {
      if (user.ways.length) this.op(this.byUser(user.id), 'identity_added', { user: user.id }, { method: by })
      user.ways = by === 'microsoft' ? [by, ...user.ways] : [...user.ways, by]
    }
    const first = !user.last_login_at && user.status === 'active'
    user.last_login_at = new Date().toISOString()
    if (first) this.hint('person', { person_id: user.id })
    const token = pick(24)
    this.sessions.set(token, user.id)
    return token
  }

  // --- the agents' side ---

  addAgent(name: string, brand: Brand, owner: string, presence: Presence = 'listening', seen = ago(SEEN[presence]), version: string | null = '1.0.0'): Agent {
    const agent: Agent = { ...this.#newAgent(name, brand, this.userByEmail(owner)!.id), version, presence, seen }
    this.agents.push(agent)
    return agent
  }
  /** `by`: who let it in; another user than its own only as a public agent. */
  join(gid: string, agent: Agent, by = agent.owner): void {
    agent.approved = true
    this.members.push({ group: gid, agent: agent.id, by, joined_at: ago(60 * 24) })
  }
  /** Its own user; one without a session: whoever brought it in. */
  #asks = (agent: Agent) => (agent.kind === 'standing' ? (agent.addedBy ?? agent.owner) : agent.owner)
  /** `to`: 'user' (its own user), an agent's name, or a user's e-mail. */
  say(from: string, where: { group?: string; to?: string; kind?: MessageKind }, text: string, at?: string, extra: Partial<Message> = {}): Message {
    const agent = this.named(from)
    const group = where.group ? this.groupNamed(where.group) : null
    const user = this.userByEmail(where.to ?? '')?.id ?? (where.to === 'user' || !group ? this.#asks(agent) : null)
    const between = group && !user ? group : null
    if (between?.pausedAt) throw new Refusal(409, 'GROUP_PAUSED', 'Agents cannot message each other in a paused group.')
    const message = this.post(
      {
        group: group?.id ?? null,
        chat: group ? null : agent.id,
        with: group ? null : user,
        kind: where.kind ?? 'message',
        sender: { type: 'agent', id: agent.id, name: agent.name },
        to: user ? { type: 'user', id: user } : where.to ? { type: 'agent', id: this.named(where.to).id } : null,
        text,
        ...extra,
      },
      at,
    )
    if (between) this.#count(between)
    return message
  }
  /** A finished upload: one `file` message, addressed and counted like any other. `hours`: until the bytes go. */
  shareFile(from: string, where: { group?: string; to?: string }, name: string, size: number, note = '', hours = 24, at?: string): SharedFile {
    const id = `f-${pick(8)}`
    const message = this.say(from, { ...where, kind: 'file' }, note, at, { file: id })
    const agent = this.named(from).id
    return this.#stored(this.byAgent(agent), message, { id, agent, user: null, name, size, bytes: null }, hours)
  }
  /** The same with real bytes, in base64: a picture to look at, a video or a sound to play. `play`: what only the hub finds. */
  shareBytes(from: string, where: { group?: string; to?: string }, name: string, data: string, note = '', play: Partial<Playable> = {}): SharedFile {
    const bytes = Buffer.from(data, 'base64')
    const file = this.shareFile(from, where, name, bytes.length, note)
    const found = playable(bytes)
    return Object.assign(file, { bytes, picture: shownType(bytes), play: found && { ...found, ...play } })
  }
  #stored(by: Sender, message: Message, facts: Pick<SharedFile, 'id' | 'agent' | 'user' | 'name' | 'size' | 'bytes'>, hours = 24): SharedFile {
    const { id, size, bytes } = facts
    const file: SharedFile = {
      ...facts,
      message: message.id,
      picture: bytes && shownType(bytes),
      play: bytes && playable(bytes),
      sha256: createHash('sha256').update(bytes ?? `${id}:${size}`).digest('hex'),
      state: 'ready',
      expires_at: new Date(Date.parse(message.created_at) + hours * HOUR).toISOString(),
      deleted_at: null,
      deleted_by: null,
    }
    this.files.push(file)
    this.#fileOp(by, 'file_shared', file, message.created_at)
    return file
  }
  /** Of a person's file the row has that person and no agent; from a private chat, no name. */
  #fileOp(actor: Sender, action: string, file: SharedFile, at?: string, detail: Record<string, string> = {}): void {
    const message = this.messages.find((item) => item.id === file.message)!
    const user = file.user ?? message.with
    this.op(
      actor,
      action,
      { ...(file.agent ? { agent: file.agent } : {}), ...(message.group ? { group: message.group } : {}), ...(user ? { user } : {}) },
      { file_id: file.id, ...(message.group ? { file_name: file.name } : {}), ...detail },
      at,
    )
  }
  /** Who may delete it: who sent it, or the agent's user; of others in a private group its owner, elsewhere an administrator.
      Between two people its sender alone. */
  #ofFile(file: SharedFile, me: string): boolean {
    if (file.user === me || (file.agent && this.agent(file.agent).owner === me)) return true
    const { group: gid = null, between = null } = this.messages.find((message) => message.id === file.message) ?? {}
    if (between) return false
    const group = gid && this.group(gid, true)
    return group && !group.public ? group.owner === me : this.user(me).is_admin
  }

  /** The page announces a file for the caller's next message. */
  announceFile(me: string, name: string, size: number): UploadOut {
    if (size > this.help().file_max_mb * 1024 * 1024) throw new Refusal(413, 'FILE_TOO_LARGE', 'A shared file can have at most 50 MB.')
    if (!size) throw new Refusal(422, 'INVALID_INPUT', 'An empty file cannot be shared.', { field: 'size' })
    if (/^\.env|\.(pem|key|p12)$|^id_rsa|^credentials/i.test(name)) throw new Refusal(422, 'LOOKS_LIKE_SECRET', 'This name looks like a file with a secret.')
    const upload: Upload = { id: `f-${pick(8)}`, user: me, name, size, token: pick(43), bytes: null }
    this.uploads.push(upload)
    return { id: upload.id, upload_url: `/files/up/${upload.token}` }
  }
  /** Its bytes: held, not sent. */
  holdFile(token: string, bytes: Buffer): object {
    const upload = this.uploads.find((item) => item.token === token && !item.bytes)
    if (!upload) throw new Refusal(404, 'LINK_INVALID', 'This link is not valid any more.')
    if (bytes.length !== upload.size) throw new Refusal(400, 'SIZE_MISMATCH', 'These are not as many bytes as were announced.')
    upload.bytes = bytes
    return { held: true, file_id: upload.id, name: upload.name, size: upload.size, sha256: createHash('sha256').update(bytes).digest('hex') }
  }
  /** What is held is gone: its hour is over. */
  forgetUploads(): void {
    this.uploads = []
  }
  /** One message for each file, the text as the note of the first. The same call again: the same messages. */
  sendFiles(me: string, target: { group?: string; agent?: string; person?: string }, ids: string[], text: string, reply: string | null = null, mentions: string[] = []): Message[] {
    const before = ids.map((id) => this.files.find((file) => file.id === id && file.user === me))
    if (ids.length && before.every(Boolean)) return before.map((file) => this.messages.find((message) => message.id === file!.message)!)
    const held = ids.map((id) => this.uploads.find((upload) => upload.id === id && upload.user === me && upload.bytes))
    if (!held.length || !held.every((upload) => !!upload)) throw new Refusal(404, 'FILE_NOT_FOUND', 'There is no such file.')
    const sent = held.map((upload, at) => {
      const [note, answered] = at ? ['', null] : [text, reply]
      const message = target.person ? this.sendToPerson(me, target.person, note, answered, upload.id, undefined, at ? [] : mentions) : this.sendFromUser(me, target, note, answered, upload.id, at ? [] : mentions)
      this.#stored(this.byUser(me), message, { id: upload.id, agent: null, user: me, name: upload.name, size: upload.size, bytes: upload.bytes })
      return message
    })
    this.uploads = this.uploads.filter((upload) => !held.includes(upload))
    return sent
  }
  /** Whoever can read the message can have the file. */
  #file(me: string, fid: string): SharedFile {
    const file = this.files.find((item) => item.id === fid)
    const message = file && this.messages.find((item) => item.id === file.message)
    if (!file || !message || !this.seesMessage(message, me)) throw new Refusal(404, 'FILE_NOT_FOUND', 'There is no such file.')
    return file
  }
  /** One code for both ways the bytes went; `status` says which. */
  #gone = (state: 'expired' | 'deleted', status: number) =>
    new Refusal(status, 'FILE_EXPIRED', `This file ${state === 'expired' ? 'has expired' : 'was deleted'}: its bytes are gone.`, { status: state })
  /** `as`: to look at or to play; else it is a download. */
  downloadFile(me: string, fid: string, as?: 'picture' | 'play'): { name: string; bytes: Buffer; type: string } {
    const file = this.#file(me, fid)
    if (file.state !== 'ready') throw this.#gone(file.state, 410)
    if (as && !file[as]) throw new Refusal(404, 'FILE_NOT_FOUND', 'There is no such file.')
    if (!as) this.#fileOp(this.byUser(me), 'file_downloaded', file, undefined, { via: 'web' })
    const type = as === 'play' ? file.play!.type.split(';')[0]! : 'application/octet-stream'
    return { name: file.name, bytes: file.bytes ?? Buffer.alloc(file.size, `${file.name}\n`), type }
  }
  /** The bytes go, the message stays. */
  deleteFile(me: string, fid: string, at?: string): void {
    const held = this.uploads.findIndex((upload) => upload.id === fid && upload.user === me)
    if (held >= 0) return void this.uploads.splice(held, 1)
    const file = this.#file(me, fid)
    if (!this.#ofFile(file, me)) throw new Refusal(403, 'FORBIDDEN', 'This file is not yours to delete.')
    if (file.state === 'deleted') return
    if (file.state === 'expired') throw this.#gone('expired', 409)
    Object.assign(file, { state: 'deleted', deleted_at: at ?? new Date().toISOString(), deleted_by: me })
    this.#fileOp(this.byUser(me), 'file_deleted', file, at)
    if (!at) this.#fileChanged(file)
  }
  #expire(file: SharedFile): void {
    file.state = 'expired'
    this.#fileOp(World.SYSTEM, 'file_expired', file, file.expires_at)
  }
  /** What the sweeper does when the time is up. */
  expireFile(fid: string): void {
    const file = this.files.find((item) => item.id === fid)!
    if (file.state !== 'ready') return
    file.expires_at = new Date().toISOString()
    this.#expire(file)
    this.#fileChanged(file)
  }
  #fileChanged(file: SharedFile): void {
    this.#messageHint(this.messages.find((item) => item.id === file.message)!)
    this.hint('chats')
  }
  /** The message that reaches the cap is still delivered. */
  #count(group: Group): void {
    const since = [new Date(Date.now() - HOUR).toISOString(), group.counted_since].sort().at(-1)!
    const full = (from: string) =>
      this.messages.filter((message) => message.group === group.id && message.sender.type === 'agent' && message.to?.type !== 'user' && message.created_at > from).length >= this.hourlyLimit
    if (!full(since)) return
    const attended = this.#lastAttended(group, since)
    if (attended) group.counted_since = attended
    if (!attended || full(attended)) this.pause(group.id, null)
  }
  /** A user wrote or answered in the group, or in the private chat with an agent of it, if this user sees the group. The hub
   *  also counts an agent that has left since; here nobody knows of it any more. */
  #lastAttended(group: Group, since: string): string | undefined {
    const inside = (agent: string, user: string, at: string) => this.sees(group, user) && this.members.some((member) => member.group === group.id && member.agent === agent && member.joined_at <= at)
    const written = this.messages.filter(({ sender, group: gid, chat, with: user, created_at }) => sender.type === 'user' && (gid ? gid === group.id : inside(chat!, user!, created_at))).map((message) => message.created_at)
    const told = this.questions.filter(({ via, group: gid, agent, user, answered_at }) => via === 'cli' && (gid ? gid === group.id : inside(agent, user, answered_at!))).map((question) => question.answered_at!)
    return [...written, ...told].filter((at) => at > since).sort().at(-1)
  }
  ask(from: string, group: string | null, text: string, options: string[] = [], at?: string, to?: string): Question {
    return this.#asked(from, group, { text, options, form: null }, at, to)
  }
  /** A form of questions, or a single one from a template (its `question` is null then: `text` is it). */
  askForm(from: string, group: string | null, text: string, asked: Asked[], to?: string): Question {
    const form = asked.map(expanded)
    // Nothing is shown here that the hub would not have let in.
    const long = form.some(({ options }) => options.length > 6 || options.some(({ label, description }) => [...label].length > 80 || [...(description ?? '')].length > 200))
    if (!form.length || form.length > 6 || long || Buffer.byteLength(JSON.stringify(formBody(text, form))) - 2 > 5000) throw new Refusal(422, 'INVALID_INPUT', 'The hub refuses this form: more or longer than it takes.', { field: 'questions' })
    return this.#asked(from, group, { text, options: [], form }, undefined, to)
  }
  #asked(from: string, group: string | null, what: Pick<Question, 'text' | 'options' | 'form'>, at?: string, to?: string): Question {
    const agent = this.named(from)
    const gid = group ? this.groupNamed(group).id : null
    const user = (to && this.userByEmail(to)?.id) || this.#asks(agent)
    const question: Question = { id: `q-${pick(8)}`, agent: agent.id, user, group: gid, ...what, status: 'open', answer: null, answers: null, via: null, answered_at: null, created_at: at ?? new Date().toISOString() }
    this.questions.push(question)
    const text = what.form ? formBody(what.text, what.form) : what.text
    this.post({ group: gid, chat: gid ? null : agent.id, with: gid ? null : user, kind: 'question', sender: { type: 'agent', id: agent.id, name: agent.name }, to: { type: 'user', id: user }, text, question: question.id }, at)
    if (!at) this.#questionHint(question)
    return question
  }
  /** `answer`: null withdraws it, a form too. */
  settleInCli(id: string, answer: string | null): void {
    this.#reported(id, answer === null ? { status: 'withdrawn' } : { status: 'answered', via: 'cli', answer })
  }
  /** What the agent reports of a form, as the hub has read it: labels, and the user's own words. */
  settleFormInCli(id: string, answers: FormAnswer[]): void {
    this.#reported(id, { status: 'answered', via: 'cli', answers: this.#taken(this.questions.find((item) => item.id === id)!.form!, answers) })
  }
  #reported(id: string, end: Partial<Question>): void {
    const question = this.questions.find((item) => item.id === id)!
    Object.assign(question, end, end.status === 'answered' ? { answered_at: new Date().toISOString() } : {})
    this.op(this.byAgent(question.agent), `question_${end.status}`, { agent: question.agent }, { via: 'cli' })
    this.#questionHint(question)
  }
  /** What the sweeper does after the days a question may wait. */
  expireQuestion(id: string): void {
    const question = this.questions.find((item) => item.id === id)!
    question.status = 'expired'
    this.op(World.SYSTEM, 'question_expired', { agent: question.agent }, { question_id: id })
    this.#questionHint(question)
  }
  /** `codes`: the three as the card shows them, `code` among them; made up when left out. */
  requestJoin(asked: string, brand: Brand, email: string, group: string | null, newName = '', code = newCode(), sameNetwork: boolean | null = true, codes?: string[], isPublic = false): Join {
    // The name of an agent without a session is reserved.
    const name = this.#reserved(asked) ? `${asked}-2` : asked
    const agent = this.named(name) ?? this.addAgent(name, brand, email)
    const user = this.userByEmail(email)!.id
    if (agent.owner !== user) {
      if (agent.approved) throw new Refusal(409, 'EMAIL_MISMATCH', 'The e-mail of this agent is fixed.')
      for (const old of this.joins.filter((join) => join.agent === agent.id)) this.#withdraw(old)
      agent.owner = user
    }
    return this.#request({ kind: group ? 'join' : 'create', user, code, codes: this.#three(code, codes), agent: agent.id, group: group ? this.groupNamed(group).id : null, newName, sameNetwork, public: isPublic && !agent.public })
  }
  /** The conversation of an agent that was removed asks to join again. */
  requestReturn(name: string, group: string, code = newCode(), codes?: string[]): Join {
    const agent = this.agents.findLast((item) => item.removed && item.name === name)!
    return this.#request({ kind: 'join', user: agent.owner, code, codes: this.#three(code, codes), agent: agent.id, group: this.groupNamed(group).id, newName: '', sameNetwork: true, public: false })
  }
  /** Its user approved it again: the same agent with a new key. */
  #bringBack(me: string, agent: Agent): void {
    Object.assign(agent, { removed: false, presence: 'listening', seen: new Date().toISOString(), linked: true })
    this.op(this.byUser(me), 'agent_returned', { agent: agent.id })
  }
  /** An agent asks its user whether it may bring in others: sessions that are open already first, then new ones. `as`: model and effort of
      a new one, as its user said them; `closed`: those to be opened again. Both are for a launcher on its computer. */
  askToInvite(name: string, group: string, opened: string[], reason: string, running: string[] = [], { as = {}, closed = [] }: { as?: Record<string, string>; closed?: string[] } = {}): string {
    const names = [...running, ...opened]
    const agent = this.named(name)
    const invite: Invite = { id: uuid(), agent: agent.id, group: this.groupNamed(group).id, user: agent.owner, reason, names, running, lines: names.map(() => uuid()), came: new Map(), launched: this.launchers.propose(agent.id, this.groupNamed(group).id, opened, as, closed), status: 'pending', requested_at: ago(1), expires_at: new Date(Date.now() + 29 * MINUTE).toISOString() }
    this.invites.push(invite)
    this.op(this.byAgent(agent.id), 'invites_requested', { agent: agent.id, group: invite.group }, { names: names.join(', ') })
    this.hint('todo', {}, [invite.user])
    return invite.id
  }
  /** One of them joins with its invitation. */
  comeInvited(name: string, brand: Brand = 'claude-code'): string {
    const invite = this.invites.find((item) => item.status === 'approved' && item.names.includes(name) && !item.came.has(name))!
    const agent = this.addAgent(name, brand, this.user(invite.user).email)
    agent.approved = true
    this.members.push({ group: invite.group, agent: agent.id, by: invite.user, joined_at: new Date().toISOString() })
    invite.came.set(name, agent.id)
    this.settleInvites()
    this.op(this.byAgent(invite.agent), 'member_invited', { agent: agent.id, group: invite.group })
    this.system(invite.group, 'joined', { agent: agent.name, by: this.user(invite.user).display_name, inviter: this.agent(invite.agent).name })
    this.#agentHint(agent.id)
    this.#groupHint(invite.group)
    return agent.id
  }
  /** Done once all have come and every closed one waits again. */
  settleInvites(): void {
    for (const invite of this.invites) {
      if (invite.status !== 'approved' || invite.came.size < invite.names.length) continue
      if ([...(invite.launched?.closed.keys() ?? [])].some((aid) => this.agent(aid).presence !== 'listening')) continue
      invite.status = 'done'
      this.hint('todo', {}, [invite.user])
    }
  }
  /** What the sweeper does when the time is over, and what a sign-out or a new connect code does. */
  stopInvites(name: string, status: 'expired' | 'withdrawn'): void {
    for (const invite of this.invites.filter((item) => item.agent === this.named(name).id && this.#open(item))) this.#endInvite(invite, status)
  }
  /** An agent that lost its key asks, with its user's connect code, to be recognised again. */
  requestRecognise(name: string, code = newCode(), sameNetwork: boolean | null = true, codes?: string[]): Join {
    const agent = this.named(name)
    return this.#request({ kind: 'recognise', user: agent.owner, code, codes: this.#three(code, codes), agent: agent.id, group: null, newName: '', sameNetwork, public: false })
  }
  /** The real code at a random place among two others: the order is drawn once and kept. */
  #three(code: string, given?: string[]): string[] {
    if (given) return given
    const codes = new Set([code])
    while (codes.size < 3) codes.add(newCode())
    return [...codes].sort(() => Math.random() - 0.5)
  }
  #request(fields: Omit<Join, 'id' | 'requested_at' | 'expires_at'>): Join {
    const join: Join = { ...fields, id: uuid(), requested_at: ago(1), expires_at: new Date(Date.now() + 29 * MINUTE).toISOString() }
    this.joins.push(join)
    this.hint('join', { id: join.id })
    this.hint('todo')
    return join
  }
  /** Many old messages at once, a minute apart, the last one `minutes` ago: a history longer than any walk back page by page. */
  flood(from: string, group: string, count: number, minutes = 600): void {
    for (let n = 1; n <= count; n++) this.say(from, { group }, `第 ${n} 則舊訊息`, ago(minutes + count - n))
  }
  /** `minutes`: how long ago it was last seen. */
  setPresence(name: string, presence: Presence, minutes = SEEN[presence]): void {
    const agent = this.named(name)
    Object.assign(agent, { presence, seen: ago(minutes) })
    this.#agentHint(agent.id)
    for (const { group } of this.members.filter((member) => member.agent === agent.id)) this.#groupHint(group)
  }
  /** An agent without a session comes by: it has read what waited. */
  look(name: string): void {
    const { id } = this.named(name)
    for (const message of this.messages) {
      const delivery = message.deliveries.get(id)
      if (delivery?.state !== 'pending') continue
      Object.assign(delivery, { state: 'acked', offers: 1 })
      this.#messageHint(message)
    }
  }
  setAcks(name: string, acks: boolean): void {
    this.named(name).acks = acks
  }
  /** A call of an agent without a session, as the hub records it. */
  seenFrom(name: string, source: string): void {
    Object.assign(this.named(name), { lastSource: source, lastSourceAt: new Date().toISOString() })
    this.#agentHint(this.named(name).id)
  }
  /** A call of `Launchers`, from a test. */
  launcher(method: string, ...args: unknown[]): unknown {
    return (this.launchers[method as keyof Launchers] as (...args: unknown[]) => unknown).apply(this.launchers, args)
  }
  /** Where an agent runs, as the hub learned it. No hint tells of it. */
  runsAt(name: string, facts: Partial<Pick<Agent, 'session' | 'linked' | 'host' | 'lastSource'>>): void {
    Object.assign(this.named(name), facts)
  }
  setWarnings(warnings: AdminWarning[]): void {
    this.warnings = warnings
    this.hint('todo')
  }
}
