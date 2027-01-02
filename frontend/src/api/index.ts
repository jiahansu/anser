/** Every route the web UI calls (doc/architecture.md, section 8). Shapes: `./types.ts`. */
import { http, withQuery } from './client.ts'
import type {
  AgentDetail,
  AgentOut,
  ApprovedDomainOut,
  AuthOptions,
  BackupOut,
  BackupSettings,
  Brand,
  ChatsOut,
  ConnectCodeOut,
  ConnectOut,
  DomainAdded,
  FormAnswer,
  GroupColor,
  GroupDetail,
  GroupIcon,
  GroupOut,
  HelpOut,
  InviteChange,
  InviteOut,
  LauncherOut,
  LineOut,
  Leaving,
  List,
  MeOut,
  MessageOut,
  MessagePage,
  Nameable,
  NewKey,
  NewLaunch,
  NewStanding,
  OpOut,
  PersonDetail,
  QuestionOut,
  SignInWay,
  StandingOut,
  Stay,
  TodoOut,
  UploadOut,
  UserOut,
  UserRef,
} from './types.ts'

const enc = encodeURIComponent

/** Which page of a message list: none of the three is the newest page. */
export interface Cursor {
  before?: string | null
  after?: string | null
  around?: string | null
}
const paged = (cursor: Cursor = {}) => ({ ...cursor, limit: 50 })

/** A page load, not a fetch. `silent`: no click while the account there is alive; `/login?error=LOGIN_REQUIRED` otherwise. */
export const signInStart = (way: SignInWay, next: string, silent = false) => withQuery(`/api/auth/${way}/start`, { next, silent: silent ? 1 : null })

/** For a link, not a fetch: the browser saves what comes (section 13), as large as it is. */
export const fileUrl = (fid: string) => `/api/files/${enc(fid)}`
/** For the preview of a file with a `picture`: fetched as a blob, never a link. */
export const pictureUrl = (fid: string) => `/api/files/${enc(fid)}/picture`
/** For the `src` of a `<video>` or `<audio>` of a file with `play`, and nothing else. */
export const playUrl = (fid: string) => `/api/files/${enc(fid)}/play`

export interface SearchQuery {
  q?: string
  group?: string
  agent?: string
  kind?: string
  /** ISO instants; `to` is exclusive. */
  from?: string
  to?: string
  before?: string | null
}

export interface OpsQuery {
  group?: string
  agent?: string
  user?: string
  action?: string
  before?: string | null
}

export const api = {
  authOptions: () => http.get<AuthOptions>('/auth/options'),
  devLogin: (email: string) => http.post('/auth/dev', { email }),
  logout: () => http.post('/auth/logout'),
  me: () => http.get<MeOut>('/me'),
  updateMe: (display_name: string) => http.patch('/me', { display_name }),
  /** By the person's click: then the page goes where the answer says. */
  askForPicture: (way: SignInWay) => http.post<Leaving>('/me/picture', { way }),
  dropPicture: () => http.delete('/me/picture'),
  seeNews: (version: string) => http.put('/me/news', { version }),

  users: (before?: string | null) => http.get<List<UserOut>>('/admin/users', { before }),
  addUser: (body: { email: string; display_name?: string; is_admin?: boolean }) => http.post('/admin/users', body),
  decideUser: (id: string, action: 'approve' | 'reject' | 'disable' | 'enable') =>
    http.post(`/admin/users/${enc(id)}/${action}`),
  withdrawUser: (id: string) => http.delete(`/admin/users/${enc(id)}`),
  setAdmin: (id: string, is_admin: boolean) => http.patch(`/admin/users/${enc(id)}`, { is_admin }),

  /** One complete page (`next` is null), sorted by domain. */
  domains: () => http.get<List<ApprovedDomainOut>>('/admin/domains'),
  /** Also makes the waiting accounts of that domain active. 422 `INVALID_INPUT`, 409 `DOMAIN_EXISTS` or `TOO_MANY_DOMAINS`. */
  addDomain: (domain: string) => http.post<DomainAdded>('/admin/domains', { domain }),
  /** Changes no existing account. 404 `DOMAIN_NOT_FOUND`. */
  removeDomain: (id: string) => http.delete(`/admin/domains/${enc(id)}`),

  backup: () => http.get<BackupOut>('/admin/backup'),
  /** 422 `INVALID_INPUT` with the `field`. The host works with it within a minute (`taken`). */
  updateBackup: (patch: Partial<BackupSettings>) => http.patch('/admin/backup', patch),
  /** Also while the schedule is off. 409 `BACKUP_RUNNING`: one runs, or was asked for within the hour. 409 `BACKUP_HOST_AWAY`. */
  backUpNow: () => http.post('/admin/backup/run'),

  chats: () => http.get<ChatsOut>('/chats'),
  todo: () => http.get<TodoOut>('/todo'),
  /** `code`: the one of the card's three that the user tapped. Another one than the agent's: 409 `WRONG_CODE`, and the request is rejected. */
  approveJoin: (id: string, code: string) => http.post(`/joins/${enc(id)}/approve`, { code }),
  rejectJoin: (id: string) => http.post(`/joins/${enc(id)}/reject`),
  /** An agent's request to bring in new ones, whatever became of it. 409 `JOIN_CLOSED` below: it is over. */
  launchers: () => http.get<List<LauncherOut>>('/launchers'),
  renameLauncher: (id: string, name: string) => http.patch(`/launchers/${enc(id)}`, { name }),
  /** `close`: what it opened is closed too. */
  revokeLauncher: (id: string, close: boolean) => http.delete(`/launchers/${enc(id)}`, { close: String(close) }),
  approveLauncher: (id: string, code: string) => http.post(`/launchers/${enc(id)}/approve`, { code }),
  rejectLauncher: (id: string) => http.post(`/launchers/${enc(id)}/reject`),
  restoreAgents: (id: string, agent_ids: string[]) => http.post(`/launchers/${enc(id)}/restore`, { agent_ids }),
  /** What has not been given to the computer yet. */
  takeBackRuns: (id: string) => http.post(`/launchers/${enc(id)}/take-back`),
  startAgent: (id: string, what: NewLaunch) => http.post(`/launchers/${enc(id)}/start`, what),
  letGo: (id: string, agent_ids: string[]) => http.post(`/launchers/${enc(id)}/dismiss`, { agent_ids }),
  stopRun: (id: string) => http.post(`/runs/${enc(id)}/stop`),
  inviteRequest: (id: string) => http.get<InviteOut>(`/invites/${enc(id)}`),
  inviteLine: (id: string, line: string) => http.get<LineOut>(`/invites/${enc(id)}/lines/${enc(line)}`),
  approveInvite: (id: string, changes: InviteChange[] = []) => http.post(`/invites/${enc(id)}/approve`, { changes }),
  rejectInvite: (id: string) => http.post(`/invites/${enc(id)}/reject`),
  /** After the approval: whoever has not come cannot any more. */
  withdrawInvite: (id: string) => http.post(`/invites/${enc(id)}/withdraw`),
  /** One the caller was asked, whatever became of it: it left the to-do when it ended. */
  question: (id: string) => http.get<QuestionOut>(`/questions/${enc(id)}`),
  answerQuestion: (id: string, text: string) => http.post(`/questions/${enc(id)}/answer`, { text }),
  /** A question with a `form`: one per question, in order, all at once. */
  answerForm: (id: string, answers: FormAnswer[]) => http.post(`/questions/${enc(id)}/answer`, { answers }),

  /** Private, and the caller's own. */
  createGroup: (body: { name: string; icon?: GroupIcon | null; color?: GroupColor }) => http.post<GroupOut>('/groups', body),
  group: (gid: string) => http.get<GroupDetail>(`/groups/${enc(gid)}`),
  /** All of it or nothing. Of a private group only its owner; `public` and `owner_id` (a person in it) of any group only its owner.
      `public: false` with `stay`; 409 `MORE_WOULD_STAY` with `names` when somebody stays who is not in it. */
  updateGroup: (
    gid: string,
    patch: {
      name?: string
      icon?: GroupIcon | null
      color?: GroupColor
      lead_agent_id?: string | null
      paused?: boolean
      public?: boolean
      stay?: Stay
      owner_id?: string
    },
  ) => http.patch(`/groups/${enc(gid)}`, patch),
  /** The others with an active account, sorted by name; `q`: a part of name or address. `next` is null, more than `limit` or not. */
  people: (q: string, limit = 20) => http.get<List<UserRef>>('/people', { q, limit }),
  /** Of them those who signed in once: whoever the caller can write to in private. */
  writablePeople: (q: string, limit = 200) => http.get<List<UserRef>>('/people', { q, limit, writable: 'true' }),
  person: (uid: string) => http.get<PersonDetail>(`/people/${enc(uid)}`),
  /** The first message begins the chat; 429 after 20 begun in an hour. 403 `PERSON_DISABLED`. */
  personMessages: (uid: string, cursor?: Cursor) => http.get<MessagePage>(`/people/${enc(uid)}/direct`, paged(cursor)),
  personNames: (uid: string) => http.get<Nameable>(`/people/${enc(uid)}/direct/names`),
  /** `mentions`: as in `sendToGroup`, of those in `personNames`. */
  sendToPerson: (uid: string, text: string, reply_to?: string, mentions: string[] = []) =>
    http.post<MessageOut>(`/people/${enc(uid)}/direct`, { text, ...(reply_to ? { reply_to } : {}), ...(mentions.length ? { mentions } : {}) }),
  sendFilesToPerson: (uid: string, file_ids: string[], text: string, reply_to?: string, mentions: string[] = []) =>
    http.post<List<MessageOut>>(`/people/${enc(uid)}/direct/files`, { file_ids, text, ...(reply_to ? { reply_to } : {}), ...(mentions.length ? { mentions } : {}) }),
  markPersonRead: (uid: string, message_id: string) => http.post(`/people/${enc(uid)}/direct/read`, { message_id }),
  /** Its owner. An address without an active account is kept as an invitation. The answer is the same for both. */
  invite: (gid: string, email: string) => http.post(`/groups/${enc(gid)}/people`, { email }),
  /** Its owner; or a person who leaves. The agents that person brought go too. */
  removePerson: (gid: string, uid: string) => http.delete(`/groups/${enc(gid)}/people/${enc(uid)}`),
  withdrawInvitation: (gid: string, id: string) => http.delete(`/groups/${enc(gid)}/invitations/${enc(id)}`),
  /** The square that `lib/cutting.ts` made: never the file as it was chosen. */
  setAgentPicture: (aid: string, image: Blob) => http.put(`/agents/${enc(aid)}/picture`, image),
  /** `icon` null: the mark of its CLI. */
  setAgentLook: (aid: string, look: { icon?: GroupIcon | null; color?: GroupColor }) => http.patch(`/agents/${enc(aid)}`, look),
  setGroupPicture: (gid: string, image: Blob) => http.put(`/groups/${enc(gid)}/picture`, image),
  /** `replaces`: the version the writer saw, null for none. Empty `text`: there shall be none. */
  announce: (gid: string, text: string, replaces: string | null) => http.put(`/groups/${enc(gid)}/announcement`, { text, replaces }),
  deleteGroup: (gid: string) => http.delete(`/groups/${enc(gid)}`),
  groupMessages: (gid: string, cursor?: Cursor) => http.get<MessagePage>(`/groups/${enc(gid)}/messages`, paged(cursor)),
  /** `reply_to`, in all four: the message of the same conversation that it answers; of several files the first message has it.
      404 `MESSAGE_NOT_FOUND`. */
  /** `mentions`: ids of agents and people of the group whose `@name` stands in the text. 20 at most, else 422 `INVALID_INPUT` with `field: "mentions"`. */
  sendToGroup: (gid: string, text: string, to_agent_id?: string, reply_to?: string, mentions: string[] = []) =>
    http.post<MessageOut>(`/groups/${enc(gid)}/messages`, { text, ...(to_agent_id ? { to_agent_id } : {}), ...(reply_to ? { reply_to } : {}), ...(mentions.length ? { mentions } : {}) }),
  markRead: (gid: string, message_id: string) => http.post(`/groups/${enc(gid)}/read`, { message_id }),
  /** An offline agent of a public group: any user. Its own user or an admin: also while online. Else 409 `AGENT_ONLINE`. */
  kick: (gid: string, aid: string) => http.post(`/groups/${enc(gid)}/members/${enc(aid)}/kick`),
  /** Its user, of one without a session also an admin: on or off, at once for everybody. A name that another public agent has gets a number. */
  setPublic: (aid: string, isPublic: boolean) => http.patch(`/agents/${enc(aid)}`, { public: isPublic }),
  /** Its user or an admin, at any time: every membership ends and its key dies. */
  removeAgent: (aid: string) => http.post(`/agents/${enc(aid)}/remove`),

  standing: () => http.get<List<StandingOut>>('/standing-agents'),
  addStanding: (name: string, brand: Brand, isPublic: boolean) => http.post<NewStanding>('/admin/standing-agents', { name, brand, public: isPublic }),
  updateStanding: (aid: string, patch: { name?: string; disabled?: boolean; allowed_sources?: string[] }) =>
    http.patch(`/admin/standing-agents/${enc(aid)}`, patch),
  rotateKey: (aid: string) => http.post<NewKey>(`/admin/standing-agents/${enc(aid)}/rotate-key`),
  addMember: (gid: string, agent_id: string) => http.post(`/groups/${enc(gid)}/members`, { agent_id }),
  removeMember: (gid: string, aid: string) => http.delete(`/groups/${enc(gid)}/members/${enc(aid)}`),

  /** One complete page (`next` is null). Also takes `q`, `presence` and `kind`; the page filters by itself. */
  agents: (ended = false) => http.get<List<AgentOut>>('/agents', { ended: ended ? 'true' : null }),
  agent: (aid: string) => http.get<AgentDetail>(`/agents/${enc(aid)}`),
  /** Its own user or an admin. Null: without an alias again. 409 `NAME_TAKEN`, with who has it where one of its groups has
      the name; 409 `INVALID_TARGET` for one without a session, which has one name only; 429 after 20 in an hour. */
  setAlias: (aid: string, alias: string | null) => http.patch(`/agents/${enc(aid)}`, { alias }),
  /** Its own user alone. Null: none. */
  setPurpose: (aid: string, purpose: string | null) => http.patch(`/agents/${enc(aid)}`, { purpose }),
  agentMessages: (aid: string, cursor?: Cursor) => http.get<MessagePage>(`/agents/${enc(aid)}/messages`, paged(cursor)),
  direct: (aid: string, cursor?: Cursor) => http.get<MessagePage>(`/agents/${enc(aid)}/direct`, paged(cursor)),
  directNames: (aid: string) => http.get<Nameable>(`/agents/${enc(aid)}/direct/names`),
  sendDirect: (aid: string, text: string, reply_to?: string, mentions: string[] = []) =>
    http.post<MessageOut>(`/agents/${enc(aid)}/direct`, { text, ...(reply_to ? { reply_to } : {}), ...(mentions.length ? { mentions } : {}) }),
  markDirectRead: (aid: string, message_id: string) => http.post(`/agents/${enc(aid)}/direct/read`, { message_id }),

  /** Its sender, the sending agent's user or an admin: the bytes go at once, the message stays. Before it is sent: its sender,
      and nothing stays. */
  deleteFile: (fid: string) => http.delete(`/files/${enc(fid)}`),
  /** Before its bytes go to `upload_url` (`./upload.ts`). 413 `FILE_TOO_LARGE`, 422 `LOOKS_LIKE_SECRET`, 409 `FILE_QUOTA`, 507 `STORE_FULL`, 429. */
  announceFile: (name: string, size: number) => http.post<UploadOut>('/files', { name, size }),
  /** All of them with the text, or nothing. Repeated after a lost answer: the same messages. 404 `FILE_NOT_FOUND`: upload again. */
  sendFilesToGroup: (gid: string, file_ids: string[], text: string, to_agent_id?: string, reply_to?: string, mentions: string[] = []) =>
    http.post<List<MessageOut>>(`/groups/${enc(gid)}/files`, { file_ids, text, ...(to_agent_id ? { to_agent_id } : {}), ...(reply_to ? { reply_to } : {}), ...(mentions.length ? { mentions } : {}) }),
  sendFilesDirect: (aid: string, file_ids: string[], text: string, reply_to?: string, mentions: string[] = []) =>
    http.post<List<MessageOut>>(`/agents/${enc(aid)}/direct/files`, { file_ids, text, ...(reply_to ? { reply_to } : {}), ...(mentions.length ? { mentions } : {}) }),

  search: (query: SearchQuery) => http.get<List<MessageOut>>('/search', { ...query }),
  ops: (query: OpsQuery) => http.get<List<OpOut>>('/ops', { ...query }),
  help: () => http.get<HelpOut>('/help'),
  connect: () => http.get<ConnectOut>('/connect'),
  connectCode: () => http.get<ConnectCodeOut>('/connect/code'),
  /** Every earlier code is dead at once, and so is what waits that may have been asked for with one: requests of agents this
      user never approved or has removed since, and of agents that lost their key. */
  replaceConnectCode: () => http.post<ConnectCodeOut>('/connect/code'),
}
