/**
 * Wire types of the web API: THE source of field shapes (doc/architecture.md, section 8). Routes: `./index.ts`.
 *
 * Rules that no type can carry:
 * - snake_case JSON. Instants are ISO 8601 with an offset. A field is always present; "nothing" is `null`, never left out.
 * - `id` is the public id of a group (`g-`), an agent (`a-`) and a question (`q-`), and a UUID of everything else.
 * - No answer depends on a language (section 15): what the hub itself says travels as a code or as data, and the page
 *   words it from its catalogues. A text is what somebody typed, or an English one that other clients read.
 * - Errors: `{"error": ErrorOut}`. What the page acts on: 401 anywhere but under `/auth/` (to the sign-in), 403
 *   `ACCOUNT_*` (to the account page), 404 for a group or agent (gone), 409 `QUESTION_CLOSED`, 409 `WRONG_CODE` (the
 *   tapped code was not the agent's: that request is rejected now), 429 on `/events`.
 * - Messages, search hits and log rows come newest first. `next` is passed back as `before` for the page of older items;
 *   `null` at the oldest.
 * - A write answers 204, except: `POST /groups` (GroupOut), the two message POSTs (MessageOut), the two that send files
 *   (201, a list of MessageOut), `POST /files` (201, UploadOut), creating an agent without a session (NewStanding), `rotate-key`
 *   (NewKey) and `POST /admin/domains` (201, DomainAdded). `POST /admin/backup/run` answers 202 without a body: the host takes
 *   the request within a minute.
 * - `GET /files/{fid}` is opened as a link, not fetched: the bytes as `application/octet-stream` with `Content-Disposition:
 *   attachment`, for every user who can see the file's message. `GET /files/{fid}/picture`: the same answer for a file with a
 *   `picture`, fetched for its preview; `GET /files/{fid}/play`: of a file with `play`, in the parts (`Range`) a player asks
 *   for, with its own type. Neither is logged as a download.
 * - An attached file goes to its `upload_url` with one PUT of exactly its bytes: 201 when the hub holds them, else `ErrorOut`
 *   as from any route. It is sent when a message names it, within an hour; `DELETE /files/{fid}` takes it back before that.
 * - What the caller may not see answers like what is not there: 404 `GROUP_NOT_FOUND`, `AGENT_NOT_FOUND` and so on, and no list,
 *   count or name in another answer tells of it. A private group is seen by the people in it, a public one by everybody.
 * - `PUT /groups/{gid}/picture`: the body is the picture itself, PNG, JPEG or WebP, at most 320 KB and 1024 x 1024 pixels;
 *   the hub draws it anew. It ends `icon`. 413 `PICTURE_TOO_LARGE`, 422 `INVALID_PICTURE`, 429 `RATE_LIMITED`. A `PATCH` of the
 *   group with `icon`, null too, ends the picture; one with `color` alone does not. `PUT /agents/{aid}/picture`, and a `PATCH` of
 *   the agent with `icon` or `color`: the same, by the agent's own user alone.
 * - `GET /search`: `q` is looked for in the text of a message, for a `file` message also in the file's name, for a `question`
 *   also in the answer its agent reported from the terminal, which no message carries.
 * - `GET /questions/{qid}`: one QuestionOut that the caller was asked, in any state; anybody else's is 404 `QUESTION_NOT_FOUND`.
 * - A failed sign-in ends at `/login?error=<CODE>&by=<SignInWay>&next=<path>`: `WRONG_TENANT`, `IDENTITY_CONFLICT`,
 *   `EMAIL_NOT_VERIFIED`, `ADDRESS_NOT_PROVEN`, `SIGN_IN_AS_BEFORE` (`&way=<SignInWay>`: the one that leads to the account),
 *   `LOGIN_METHOD_DISABLED`, `LOGIN_UNAVAILABLE`, `LOGIN_EXPIRED`, `LOGIN_FAILED`, `RATE_LIMITED`, and `LOGIN_REQUIRED` when
 *   `silent=1` was asked and the provider wants the user to act.
 */

/* --- refusals --- */

/** Every code a page can get from `/api` or for an upload, nginx's own included: each has a text in every catalogue. */
export const ERROR_CODES = [
  'AUTH_REQUIRED',
  'CSRF',
  'NOT_FOUND',
  'INTERNAL',
  'TOO_MANY_CONNECTIONS',
  'ACCOUNT_PENDING',
  'ACCOUNT_REJECTED',
  'ACCOUNT_DISABLED',
  'FORBIDDEN',
  'INVALID_INPUT',
  'TOO_LONG',
  'SECRET_IN_MESSAGE',
  'RATE_LIMITED',
  'TOO_MANY_STREAMS',
  'UNAVAILABLE',
  'GROUP_NOT_FOUND',
  'GROUP_NOT_EMPTY',
  'ANNOUNCEMENT_CHANGED',
  'NOT_A_MEMBER',
  'AGENT_NOT_FOUND',
  'AGENT_ONLINE',
  'AGENT_DISABLED',
  'AGENT_REMOVED',
  'OWNER_STAYS',
  'MORE_WOULD_STAY',
  'PERSON_NOT_FOUND',
  'PERSON_DISABLED',
  'TARGET_NOT_FOUND',
  'INVALID_TARGET',
  'NOT_APPROVED',
  'NAME_TAKEN',
  'MESSAGE_NOT_FOUND',
  'QUESTION_NOT_FOUND',
  'QUESTION_CLOSED',
  'JOIN_NOT_FOUND',
  'JOIN_CLOSED',
  'WRONG_CODE',
  'FILE_NOT_FOUND',
  'FILE_EXPIRED',
  'PICTURE_TOO_LARGE',
  'INVALID_PICTURE',
  'FILE_TOO_LARGE',
  'FILE_QUOTA',
  'STORE_FULL',
  'LOOKS_LIKE_SECRET',
  'LINK_INVALID',
  'LINK_BUSY',
  'SIZE_MISMATCH',
  'USER_NOT_FOUND',
  'USER_STATE',
  'ACCOUNT_USED',
  'LAST_ADMIN',
  'REQUEST_UNCONFIRMED',
  'DOMAIN_EXISTS',
  'TOO_MANY_DOMAINS',
  'DOMAIN_OF_ANYBODY',
  'DOMAIN_NOT_FOUND',
  'BACKUP_RUNNING',
  'BACKUP_HOST_AWAY',
  'LAUNCHER_NOT_FOUND',
  'LAUNCHER_AWAY',
  'TOO_MANY_LAUNCHERS',
  'LAUNCH_NOT_FOUND',
  'NOT_LAUNCHABLE',
] as const

/** `{"error": ErrorOut}`. The page words `code` with the facts beside it; a fact is there only when the refusal has it.
    `message`: one English sentence for clients without a catalogue, and for a code the page has no text for. */
export interface ErrorOut {
  code: string
  message: string
  /** `INVALID_INPUT`, `NAME_TAKEN`: the refused field, under its name in the request body (`text`, `answers`, `name`,
      `alias`, `display_name`, `email`, `brand`, `domain`, `allowed_sources`, one of BackupSettings, or whatever a malformed
      request got wrong). */
  field?: string
  /** `TOO_LONG`: bytes. `INVALID_INPUT` of a name: characters. `TOO_MANY_DOMAINS`, `TOO_MANY_LAUNCHERS`: entries. `TOO_MANY_STREAMS`: streams. */
  limit?: number
  /** Seconds; also the `Retry-After` header. */
  retry_after?: number
  /** `QUESTION_CLOSED`: the question's status, always there. `JOIN_CLOSED`: `active`, `rejected`, `expired`, `left`.
      `FILE_EXPIRED`: `expired`, `deleted`, `lost`. `USER_STATE`: the account's status. */
  status?: string | null
  /** The two: `QUESTION_CLOSED` only, always there; `answer` is null for a form, whose answers come with the refetch. */
  answer?: string | null
  answered_via?: 'web' | 'cli' | null
  /** The five: `NAME_TAKEN` of an alias that is taken in a group: that group; who has the name there, and what it calls itself
      beside an alias. */
  group?: string
  agent?: string
  own_name?: string
  /** Its id, unless it waits for its first approval: no page shows it before. */
  agent_id?: string
  /** For its own user and admins: what they can take away there so that the name is free, its `alias`, or (`remove`) only the
      agent. */
  way_out?: 'alias' | 'remove'
  /** What is wrong with a name: `long`, `reserved` … (`checks.py` of the backend). `NOT_LAUNCHABLE`: a word of `LAUNCH_ERRORS`. */
  why?: string
  /** `MORE_WOULD_STAY`: of whom the owner has not read yet; of an invitation the address. */
  names?: string[]
}

export type Brand = 'claude-code' | 'antigravity' | 'codex' | 'hermes' | 'gemini' | 'opencode' | 'cursor' | 'copilot' | 'other'

export interface List<T> {
  items: T[]
  next: string | null
}

export interface GroupRef {
  id: string
  name: string
}
/** A group of an agent. */
export interface PlaceRef extends GroupRef {
  /** What the agent is called there: its name, or that with a number where the group had one of that name. */
  called: string
}
export interface AgentRef {
  id: string
  /** As it is called in that group, or was when the message was sent. */
  name: string
  brand: Brand
  look: AgentLook | null
}
/** Who can be called by name in a private chat. */
export interface Nameable {
  /** What `GroupOut` says of each. */
  groups: NameableGroup[]
  agents: NameableAgent[]
  people: UserRef[]
  /** Also whoever is in the list of people, but for the two of the chat; `people` is empty then. */
  everybody: boolean
}
export interface NameableGroup extends GroupRef {
  icon: string | null
  color: string
  picture: string | null
}
export interface NameableAgent extends AgentRef {
  own_name: string | null
  owner: UserRef
  is_lead?: boolean
}
/** What an agent is seen by, chosen by its user: its own picture (an address as of a group's), or one of `GROUP_ICONS` on a tile
    in one of `GROUP_COLORS`. Null in its place: the mark of its CLI, also for who reads what it wrote but does not see it. */
export interface AgentLook {
  icon: string | null
  color: string | null
  picture: string | null
}
export interface UserRef {
  id: string
  name: string
  email: string
  picture: PersonPicture
}
/** Address of a person's own picture, another one for each picture; null: the letters of the name. */
export type PersonPicture = string | null

/* --- accounts --- */

export type UserStatus = 'pending' | 'active' | 'rejected' | 'disabled'

export interface UserOut {
  id: string
  email: string
  display_name: string
  status: UserStatus
  is_admin: boolean
  created_at: string
  last_login_at: string | null
  /** How this person has signed in so far, Microsoft first. */
  ways: SignInWay[]
  /** Google does not vouch for the address, so the account may be somebody else's. */
  unconfirmed: boolean
  /** An administrator prepared it, and nobody has used it yet: `DELETE /admin/users/{id}`. */
  withdrawable: boolean
  picture: PersonPicture
}

export type SignInWay = 'microsoft' | 'google'
/** Where the page goes for the person's picture. Ends at `/me/profile?picture=<how>&by=<SignInWay>`. */
export interface Leaving {
  to: string
}

/** `GET /me`, `PATCH /me`. */
export interface MeOut extends UserOut {
  /** Display names of the active admins, for an account that is `pending`: nobody is told, so the page says whom to ask. Else null. */
  admins: string[] | null
  /** Where `picture` came from; null without one. */
  picture_from: SignInWay | null
  /** Where this person can take one over from: `/api/auth/<way>/picture`, a page load. `DELETE /me/picture` ends it. */
  picture_ways: SignInWay[]
  /** The newest version whose news this person has seen, as `1.3.0`; null for a new account: nothing is new to it.
      `PUT /me/news {version}` moves it, forwards only. */
  news_seen: string | null
}

/** What this hub offers; its settings decide. */
export interface AuthOptions {
  microsoft: boolean
  google: boolean
  /** Development only: sign in with an e-mail address and nothing else. */
  dev: boolean
}

/** Section 9: an e-mail domain whose accounts are active from their first sign-in, kept by admins. Accounts of the
    tenant itself only: a guest it invited waits for an admin whatever its address.
    `GET /admin/domains`: one complete page (`next` is null), sorted by `domain`. */
export interface ApprovedDomainOut {
  id: string
  /** Lower-case, an internationalised name as punycode. Compared whole with what follows the `@`: a subdomain is its own entry. */
  domain: string
  added_by: UserRef
  created_at: string
}

/** `POST /admin/domains {domain}`. Refused with 422 `INVALID_INPUT` (`field: "domain"`), 409 `DOMAIN_EXISTS`, 409
    `TOO_MANY_DOMAINS`; `DELETE /admin/domains/{id}` with 404 `DOMAIN_NOT_FOUND`. */
export interface DomainAdded {
  domain: ApprovedDomainOut
  /** Accounts of that domain that waited and are active now. */
  approved: number
}

/* --- messages --- */

export type MessageKind = 'message' | 'progress' | 'question' | 'answer' | 'file' | 'announcement' | 'system'

export interface Sender {
  type: 'user' | 'agent' | 'system'
  /** Agent: its public id. User: UUID. System: null. */
  id: string | null
  /** Agent: its name in that group when it wrote. System: `Anser`; the page has its own word for the hub. */
  name: string
  /** Agents only. */
  brand: Brand | null
  /** Agents only: as it is now. */
  look: AgentLook | null
  /** An agent that is the lead of the message's group now. */
  is_lead: boolean
  /** An agent that is public now. */
  public: boolean
  /** Users only: of the signed-in account. */
  email: string | null
  /** Users only: as it is now. */
  picture: PersonPicture
  /** Agents only: whose agent it is. */
  owner: UserRef | null
}

/** Deliveries of a message to agents. All 0 in a private chat: the agent stopped being public before it saw the message. */
export interface Receipt {
  acked: number
  /** Offered and not confirmed yet. */
  offered: number
  /** Those of `offered` that were offered twice or more: delivered, not confirmed. */
  unconfirmed: number
  pending: number
}

/** The kinds of system message. Each has a text in every catalogue, per `reason` where the type has several. */
export const SYSTEM_EVENTS = [
  'joined',
  'join_rejected',
  'join_expired',
  'invites_approved',
  'invites_rejected',
  'invites_ended',
  'recognised',
  'left',
  'kicked',
  'added',
  'removed',
  'renamed',
  'aliased',
  'group_renamed',
  'lead_set',
  'lead_cleared',
  'lead_lost',
  'paused',
  'resumed',
  'question_expired',
  'question_closed',
  'made_public',
  'made_private',
  'agent_public',
  'key_renewed',
  'group_made_public',
  'group_made_private',
  'person_joined',
  'person_left',
  'owner_set',
] as const

/** The reasons a system message is sent with, per type that has any; `join_rejected`, `question_closed` and
    `group_made_private` also come without one. `out`: a person is not in the group (any more). The page has a text for each (`events.<type>.<reason>`); the backend holds the same table (`texts.REASONS`). */
export const EVENT_REASONS = {
  join_rejected: ['wrong_code', 'out'],
  invites_approved: ['handed'],
  invites_ended: ['undecided', 'late', 'withdrawn', 'opened'],
  kicked: ['kicked', 'removed', 'owner_disabled', 'out'],
  removed: ['taken_out', 'disabled'],
  aliased: ['set', 'removed'],
  lead_lost: ['kicked', 'left', 'lapsed', 'offline'],
  paused: ['limit', 'user'],
  question_closed: ['out'],
  person_left: ['left', 'removed'],
  owner_set: ['handed_over', 'disabled'],
  group_made_private: ['restored'],
} as const

/** What a system message reports, as data: the page words it. Every field is there, null where the type has nothing to
    say. Names are as they were then: labels that others chose, shown as text only. */
export interface SystemEvent {
  type: (typeof SYSTEM_EVENTS)[number]
  /** The group it is about; for `group_renamed` its new name. Also set in a private chat (a request that ended), there null
      while the caller does not see that group. */
  group: string | null
  /** The agent it is about, as it is called in that group; for `renamed` and `aliased` its new name. */
  agent: string | null
  /** `renamed`, `aliased`: the agent's name before. `group_renamed`: the group's name before. */
  old_name: string | null
  /** `lead_set`, `lead_lost`: that lead. `lead_cleared`: the one that was. Null for every other type. */
  lead: string | null
  /** `person_joined`, `person_left`, `owner_set`: display name of the person it is about. Null for every other type. */
  person: string | null
  /** `joined`: the agent that brought it in, which its user had agreed to. Null: it asked for itself. */
  inviter: string | null
  /** `invites_…`: whom that agent asked to bring in, in one text; of an ended one only who did not come. Null for every other
      type. */
  names: string | null
  /** Display name of the user who did it. Null: nobody did (a limit, a disabled account, the sweeper). */
  by: string | null
  /** Of the people named in `by` and `person`, as they are now; null also in a notice from before they were kept. */
  by_picture: PersonPicture
  person_picture: PersonPicture
  /** One of `EVENT_REASONS` for its type; null for a type without reasons, and where there was none to tell. */
  reason: (typeof EVENT_REASONS)[keyof typeof EVENT_REASONS][number] | null
  /** `paused` with reason `limit`: agent messages in an hour. */
  limit: number | null
  /** `question_expired`: days without an answer. */
  days: number | null
}

export interface MessageOut {
  id: string
  /** Null: a private chat, with an agent or between two people: then a user wrote it, and `to` is a user. */
  group: GroupRef | null
  kind: MessageKind
  /** `direct` inside a group: delivered to one agent, readable by whoever sees the group. */
  audience: 'group' | 'direct'
  sender: Sender
  to: AgentRef | UserRef | null
  /** What was written. Of a `system` message: the stored English sentence the agents got, a fallback for other clients. Of a
      form's two messages: the whole as text, for other clients; the page draws them from `question`. Of an `announcement`:
      that version of it; empty: it was removed. */
  text: string
  /** Set for kind `system` and only there: what the page words the message from. */
  event: SystemEvent | null
  created_at: string
  /** Null where no agent is meant to receive it or to act on it: system messages, questions, announcements, and what two people
      write to each other. */
  receipt: Receipt | null
  /** The caller wrote it. */
  mine: boolean
  /** On `question` and `answer` messages, in its state of now. */
  question: QuestionOut | null
  /** On `file` messages, in its state of now. Their `text` is the sender's note, empty when there is none. */
  file: FileOut | null
  /** The message of the same conversation that this one answers. */
  reply_to: QuotedOut | null
  /** Who is called by name in what a person wrote, in the order of the text: `lib/mentions.ts`. */
  mentions: Mention[]
}

/** `name`: as they were called then, and as `text` says it behind an `@`. */
export interface Mention {
  /** `group`: in private chats alone. */
  type: 'agent' | 'user' | 'group'
  id: string
  name: string
}

/** What is shown of a message above the reply to it. */
export interface QuotedOut {
  id: string
  kind: MessageKind
  sender: Sender
  mine: boolean
  /** Its beginning, as in `MessageOut`. */
  text: string
  question: QuestionOut | null
  /** Its name alone, also when it is gone. */
  file: { name: string } | null
  mentions: Mention[]
}

/** `ready`: the bytes can be downloaded. `expired`: its time was up, they are gone. `deleted`: a user removed them early.
    An upload that never finished has no message. */
export type FileState = 'ready' | 'expired' | 'deleted'

/** A file announced for the caller's next message. */
export interface UploadOut {
  /** `f-` + 8 characters: what the message names in `file_ids`. */
  id: string
  /** A path of this site, a secret, good for one upload within 15 minutes. */
  upload_url: string
}

/** Of a video or a sound, read by the hub from the bytes. */
export interface Playable {
  /** `video/...` or `audio/...` as `canPlayType` takes it: of an MP4 or QuickTime with `codecs`. */
  type: string
  /** How long it plays; null when that was not to be seen at a look. */
  seconds: number | null
}

/** Section 13: a file that an agent shared or a person sent, kept for a limited time. The message stays when the bytes are gone. */
export interface FileOut {
  /** `f-` + 8 characters: `GET /files/{id}` downloads, `DELETE /files/{id}` removes the bytes early. */
  id: string
  /** Base name as the sender gave it: a label chosen by an agent or a person, shown as text only. */
  name: string
  /** `image/png`, `image/jpeg`, `image/gif`, `image/webp` or `image/heic`, read by the hub from the first bytes; null for everything else. */
  picture: string | null
  /** What a player can be made for; null for everything else. */
  play: Playable | null
  /** Bytes. */
  size: number
  /** Lowercase hex, computed by the hub. */
  sha256: string
  state: FileState
  /** When the bytes go. From this instant on the page shows a `ready` file as expired, swept or not. */
  expires_at: string
  /** The two are set for `deleted` only. */
  deleted_at: string | null
  deleted_by: UserRef | null
  /** `ready`, and the caller sent it, is the sending agent's user or an admin. */
  can_delete: boolean
}

/**
 * The three message lists: `/groups/{gid}/messages`, `/agents/{aid}/messages`, `/agents/{aid}/direct`.
 * `?limit=50` and one of: nothing (the newest page), `before=<next>`, `after=<later>`, `around=<message id>` (that message
 * with half a page on each side; 404 `MESSAGE_NOT_FOUND` when it is not in this list).
 */
export interface MessagePage extends List<MessageOut> {
  /** Passed back as `after` for the page of newer messages. Set only on an `after=` or `around=` page that does not
      reach the newest message; null on every other page, also on a `before=` page: going back names no way forward. */
  later: string | null
}

/** What an agent can ask with; the backend holds the same list (`forms.TEMPLATES`). */
export const QUESTION_TEMPLATES = ['yes_no', 'agree_disagree', 'pick_one', 'pick_several', 'short_answer'] as const
/** The hub's own choices: their `label` is this code, and the page words it (`question.fixed.<code>`). */
export const FIXED_CHOICES = { yes_no: ['yes', 'no'], agree_disagree: ['agree', 'disagree'] } as const

export interface FormOption {
  /** Written by the agent, or a code of `FIXED_CHOICES`: text only, unique within its question. Sent back as it is. */
  label: string
  description: string | null
}
/** One question of a form. Its number is its place in the list, from 1: page, terminal and agent count alike. */
export interface FormQuestion {
  /** Text only; the first line is the question, further lines are details. Null: `text` of the question is it, and this
      is the only one. */
  question: string | null
  template: (typeof QUESTION_TEMPLATES)[number]
  /** Empty for `short_answer`. */
  options: FormOption[]
  /** May stay without an answer. */
  optional: boolean
}
/** The answer to one of them. Both empty: an optional one that was left out. */
export interface FormAnswer {
  /** Labels of its question, in their order; at most one unless `pick_several`. */
  picked: string[]
  /** The whole answer when nothing is picked, else a remark. */
  own_words: string | null
}

export type QuestionStatus = 'open' | 'answered' | 'withdrawn' | 'closed' | 'expired'

export interface QuestionOut {
  id: string
  agent: AgentRef
  /** Who was asked; only this person can answer on the web. */
  to: UserRef
  /** Null: asked in the private chat. */
  group: GroupRef | null
  text: string
  options: string[]
  status: QuestionStatus
  answer: string | null
  /** `cli`: the answer is what the agent reported, not what the user typed here. */
  answered_via: 'web' | 'cli' | null
  answered_at: string | null
  created_at: string
  /** Open, and asked of the caller. */
  can_answer: boolean
  /** Null: a plain question (`text`, `options`, `answer`). Else a form, 1 to 6 questions: `text` is its heading, `options` is
      empty and `answer` null. */
  form: FormQuestion[] | null
  /** Of an answered form: one per question, in order. Else null. */
  answers: FormAnswer[] | null
}

/* --- groups and agents --- */

/** What a group's tile can show in place of the letters of its name, in the order of the picker, and the colours of the
    tile. The backend holds the same two lists (`checks.GROUP_ICONS`, `checks.GROUP_COLORS`) and takes nothing else. An
    answer may carry a value that is not here: a later version's. */
export const GROUP_ICONS = [
  'code', 'terminal', 'branch', 'bug', 'flask', 'wrench',
  'chip', 'server', 'database', 'cloud', 'globe', 'screen',
  'rocket', 'box', 'loop', 'bolt', 'moon', 'bar_chart',
  'bulb', 'book', 'pen', 'palette', 'video', 'megaphone',
  'calendar', 'briefcase', 'building', 'flag',
] as const
export const GROUP_COLORS = ['slate', 'graphite', 'navy', 'white'] as const
export type GroupIcon = (typeof GROUP_ICONS)[number]
export type GroupColor = (typeof GROUP_COLORS)[number]

export interface GroupOut {
  id: string
  name: string
  /** Every user sees it. Else: the people in it, which includes the caller. */
  public: boolean
  /** Of a private group the only one who may do more than read, write and bring in own agents. Of a public one: whom its lead
      works for, and who may make it private or delete it. Null: nobody is left who could be. */
  owner: UserRef | null
  /** One of `GROUP_ICONS`; null: the first letters of the name. One this page does not know is shown as the letters. */
  icon: string | null
  /** One of `GROUP_COLORS`. One this page does not know is shown as `slate`. */
  color: string
  /** Its own picture, shown instead of both: the address of a square image, for whoever sees the group. Another picture has
      another address, and what lies behind one never changes. */
  picture: string | null
  paused: boolean
  /** The three are null while not paused. `paused_by` is null for the hourly cap too. */
  paused_at: string | null
  paused_by: UserRef | null
  pause_reason: 'limit' | 'user' | null
  created_at: string
  member_count: number
  /** Members that are not `offline`. */
  online_count: number
  lead: AgentRef | null
  /** There is a lead and it is `offline`. */
  lead_offline: boolean
  last_message: MessageOut | null
  /** Messages after the caller's marker that the caller did not write. */
  unread: number
  /** The newest of these in which the caller is called by name. */
  mentioned: MessageOut | null
  /** Still served by `GET /groups/{gid}` and its messages, read-only; in no list. */
  deleted: boolean
}

/** Section 6. Kick by others, the to-do and the lead rule look at `offline` only. */
export type Presence = 'listening' | 'idle' | 'offline'

export interface AgentOut {
  id: string
  /** What everybody calls it: its alias once it has one, else its own name. In a `MemberOut` as in that group. */
  name: string
  /** With an alias: what it calls itself, which still reaches it. Null: no alias, `name` is its own. */
  own_name: string | null
  /** What it is for, as its own user wrote it: one paragraph of at most 200 characters. Null: nobody did. */
  purpose: string | null
  brand: Brand
  look: AgentLook | null
  /** `standing`: it runs without a session, started when something waits for it; made and managed by admins. */
  kind: 'session' | 'standing'
  /** Every active user may write to it in private and bring it into a group. */
  public: boolean
  client_version: string | null
  owner: UserRef
  presence: Presence
  last_seen_at: string | null
  /** Active memberships. */
  groups: PlaceRef[]
  /** A session agent in no group any more: left, kicked, lapsed or removed. `GET /agents` lists these only with `ended=true`. */
  ended: boolean
  /** Its user or an admin removed it: its key is dead, and only its user's approval of a new request brings it back. An ended
      one that is not removed can still come back with its key. */
  removed: boolean
}

/** What only some may see of where an agent runs. Null: not known. */
export interface Connection {
  /** The id of its conversation: from its CLI, or (Claude Code) as its model typed it. Null for one without a session. */
  session_id: string | null
  /** The hub knows a conversation of this agent, also where it has no id to show. */
  session_linked: boolean
  /** The address of its last call, as the hub saw it: IPv4, or IPv6 in its short form. */
  last_source: string | null
}

/** In the to-do of its own user. */
export interface OwnAgentOut extends AgentOut {
  /** As in `Connection`. */
  session_linked: boolean
}

/** `GET /agents/{aid}` alone: no list and no `MemberOut` has the two. */
export interface AgentDetail extends AgentOut {
  /** What its computer calls itself, for every active user: a claim, shown as text only. Null: not known. */
  host_name: string | null
  /** Null for everybody but the agent's own user and admins. */
  connection: Connection | null
  /** It is the lead of a group whose owner is the caller: the two may write to each other in private. */
  leads_for_you: boolean
  /** The agent that brought it in. Null: none did, or the caller does not see that one. */
  invited_by: AgentRef | null
}

export interface MemberOut extends AgentOut {
  is_lead: boolean
  /** By another user than its own: as a public agent. */
  brought_in: boolean
  joined_at: string
}

/** Somebody who is in a group. */
export interface PersonOut extends UserRef {
  is_owner: boolean
  /** The caller can write to them in private: not to oneself, and not to whoever never signed in. */
  writable: boolean
  since: string
}

/** An address that was asked in and has no active account yet: it comes in when it signs in and is let in, within 30 days. */
export interface InvitationOut {
  id: string
  email: string
  created_at: string
}

/** What the owner of a public group has read of who stays when it turns private: the ids in `people`; of each agent in `guests`
    its id and its user's; the ids in `invited`. */
export interface Stay {
  people: string[]
  guests: Record<string, string>
  invited: string[]
}

export interface GroupDetail extends GroupOut {
  /** Empty for a deleted group. */
  members: MemberOut[]
  /** As `writable` in `people`: this user can write to the owner in private. */
  owner_writable: boolean
  /** The version that holds: its author, time and text. Null: none was ever written, or the last one was removed. Changed by
      `PUT /groups/{gid}/announcement` `{text, replaces}`: `replaces` is the `id` the writer saw, null for none; an empty
      `text` removes it; 409 `ANNOUNCEMENT_CHANGED` when another one stands there by now. All versions, newest first:
      `GET /search?group={gid}&kind=announcement`. */
  announcement: MessageOut | null
  /** The owner first, then as they came. Of a public group: who would stay in it if it were made private now, for its owner
      alone; null for everybody else. */
  people: PersonOut[] | null
  /** Of a public group, for its owner alone, else null: ids of public agents that would stay then though their user is none of
      `people`. That user reads along through the agent. */
  guests: string[] | null
  /** For its owner alone, else null. */
  invited: InvitationOut[] | null
}

/** `GET /standing-agents`: every agent that runs without a session, the disabled ones too. */
export interface StandingOut extends AgentOut {
  disabled: boolean
  /** Where its last call came from and when. Null for callers who are not admins, and before its first call. */
  last_source: string | null
  last_source_at: string | null
  /** Addresses or networks (CIDR) its key works from; empty: from anywhere. Null for callers who are not admins. */
  allowed_sources: string[] | null
}

/** Rotate: one of the two answers that carry a key, once. */
export interface NewKey {
  agent_key: string
}
/** Create: the other one. */
export interface NewStanding extends StandingOut {
  agent_key: string
}

/* --- to-do --- */

export interface JoinOut {
  id: string
  /** `create`: a new group and the membership in one. `recognise`: an agent that lost its key and has no key file that
      helps asks, with the user's connect code, to be itself again; `approved_before` is then always true. */
  kind: 'join' | 'create' | 'recognise'
  /** Three codes in an order that stays the same for this request: the one the agent shows its user and two made up. The
      user taps the one on the agent's screen (`POST /joins/{id}/approve {code}`). No answer says which one is real. */
  codes: string[]
  agent: AgentRef
  /** Its alias, where another agent has that name already: `agent.name` is then what it will be called there. Else null. */
  alias: string | null
  /** `join` only. */
  group: GroupRef | null
  /** `create` only: the name the group will get. */
  new_group_name: string | null
  requested_at: string
  expires_at: string
  /** The request came from the address this browser has now. Null: one is unknown, or one is IPv4 and the other IPv6. */
  same_network: boolean | null
  /** Where the request came from, as far as the hub knows; null with `same_network` true. */
  source: string | null
  /** This user approved this agent before, and it is not removed. */
  approved_before: boolean
  /** It was removed: approving brings the same agent back, with its private chats and without its groups. */
  removed_before: boolean
  /** Other requests that wait for this user with the same target: group, new name, or agent to recognise. */
  duplicates: number
  /** Its user gave it the text with the box for a public agent ticked: approving makes it one. */
  public: boolean
}

/** For admins. `at`: `backup_old`: the last good backup, null when there was none; `backup_off`, `backup_same_disk`: when the
    settings were changed; `backup_untested`: when the trial restore ended; `backup_gone`: null; `signin_secret`: when it ends. */
export interface AdminWarning {
  kind: 'backup_old' | 'backup_off' | 'backup_untested' | 'backup_same_disk' | 'backup_gone' | 'signin_secret'
  at: string | null
}

/** What the caller, who agreed, pastes into a session that runs. `GET /invites/{id}/lines/{line_id}`: of one that is `running` and
    has not come, while the request is `approved`; else 404. Nothing else has it. */
export interface LineOut {
  line: string
}

/** An agent asks its user to bring others into a group that it is in. `GET /invites/{id}`: also once it left the to-do. */
export interface InviteOut {
  id: string
  /** That asks. */
  agent: AgentRef
  /** What its computer calls itself: a claim. New ones will run there, too. */
  host_name: string | null
  group: GroupRef
  /** Its own words, one line. */
  reason: string
  /** As they were named, or as they are called in the group since they came. `running`: a session that is open already, by that
      agent's word; else a new one is opened. `id`: of its line. `run`: where a launcher could open it, or does. */
  invited: { id: string; name: string; running: boolean; agent_id: string | null; run: InvitedRun | null }[]
  /** Agents of its user that are to be opened again. */
  closed: { agent: AgentRef; run: InvitedRun }[]
  /** Name of the computer whose launcher opens some of them. */
  computer: string | null
  /** `approved`: the invitations work. `done`: all came. `withdrawn`: by the user, or by what ends them. */
  status: 'pending' | 'approved' | 'done' | 'rejected' | 'expired' | 'withdrawn'
  requested_at: string
  /** While `pending`: until when the user can decide. From then on: until when the invitations work. */
  expires_at: string
}

export interface TodoOut {
  joins: JoinOut[]
  /** `pending` and `approved` ones. The latter wait for nothing and do not count. */
  invites: InviteOut[]
  /** Open questions asked of the caller, oldest first. */
  questions: QuestionOut[]
  /** The caller's own agents that are `offline` and still in a group. */
  offline_agents: OwnAgentOut[]
  /** Agents in that state that are not the caller's: other users' and public ones. */
  others_offline_count: number
  /** The lead is offline; it loses the role when that lasts. */
  lead_offline_groups: GroupOut[]
  /** The lead was lost and nobody chose another or cleared it. */
  leaderless_groups: GroupOut[]
  paused_groups: GroupOut[]
  /** Always empty: read by a page that was open before the update. */
  unattended_groups: GroupOut[]
  /** Accounts to approve. Null for callers who are not admins, as is `warnings`. */
  users: UserOut[] | null
  warnings: AdminWarning[] | null
  /** Computers of the caller that ask to be let in. */
  launchers: PairingOut[]
  /** One per computer, each counts as one; its agents are not in `offline_agents`. */
  cut_off: CutOffOut[]
}

/* --- computers: the launcher on a computer of the caller, which opens agents there (contract, section 17). Its user alone sees any of it. --- */

/** What became of one agent that was to be opened. `asked`: waits its turn. `sent`: the computer has it. `unsure`: and says nothing. `handed`: the agent
    that asked opens it itself. */
/** What an agent asked for and a launcher opens. `proposed` until its user decides; `handed`: the agent that asked opens it. */
export interface InvitedRun extends LaunchRun {
  launcher_id: string
  folder: string | null
  cli: Brand | null
  /** Null: as set on that computer. */
  model: string | null
  effort: string | null
  remote_control: boolean | null
  /** Words for model and effort that the computer knows no match for; else null. */
  said: string | null
}

/** Body of `POST /invites/{id}/approve`, which may be left out: how one new agent is opened. */
export interface InviteChange {
  invite_id: string
  by_agent?: boolean
  /** One that opens new ones there, or any that is there if the agent opens it. */
  cli?: Brand
  model?: string | null
  effort?: string | null
  remote_control?: boolean | null
}

export type LaunchState = 'proposed' | 'asked' | 'sent' | 'unsure' | 'open' | 'closing' | 'closed' | 'failed' | 'taken_back' | 'handed'

export interface LaunchRun {
  id: string
  state: LaunchState
  /** It is back: a sign of life of its wait since it was opened. */
  listening: boolean
  /** `failed` only: one of `LAUNCH_ERRORS`, or one that this page does not know. */
  error: string | null
  /** What its CLI asks its user, there on the computer: one of `WAITS_FOR`, or another word. */
  waits_for: string | null
  asked_at: string
  opened_at: string | null
}
export const LAUNCH_ERRORS = [
  'NOT_SEEN_HERE',
  'FOLDER_GONE',
  'FOLDER_NOT_ALLOWED',
  'FOLDER_NOT_TRUSTED',
  'CONVERSATION_GONE',
  'CLI_MISSING',
  'TMUX_MISSING',
  'SKIPS_PERMISSIONS',
  'NOT_ALLOWED_HERE',
  'NOT_SUPPORTED',
  'LIMIT',
  'EXPIRED',
  'ALREADY_OPEN',
  'CANNOT_TELL',
  'FAILED',
] as const
export const NEW_WHY = ['skips_permissions', 'not_supported', 'no_hub', 'off'] as const
export const WAITS_FOR = ['trust', 'permission', 'question', 'resume', 'sign_in'] as const

/** An agent of the caller as the launcher knows it. `cut`: open when the computer went down. `crashed`: ended without order.
    `closed`: ended in order. `seen`: was open once. */
export interface LaunchedAgent {
  agent: AgentOut
  state: 'open' | 'cut' | 'crashed' | 'closed' | 'seen'
  since: string | null
  /** The last two names of its folder. By the id the same folder is known again on that computer: two may be called alike. */
  folder: string | null
  folder_id: string | null
  waits_for: string | null
  /** Why it cannot be opened from here, as far as the computer told beforehand: a word of `LAUNCH_ERRORS`. Such a one stays among the
      offline ones of the to-do and is on no `CutOffOut`. */
  barred: string | null
  /** It was there since it is told to be like this: it waited or called, or another computer has it open. */
  back: boolean
  /** The newest one, while it says more than `state`. */
  run: LaunchRun | null
}
/** One that was asked for on this page and has not joined yet. */
export interface LaunchedNew {
  name: string
  cli: Brand
  /** Null: the caller sees that group no more. */
  group: GroupRef | null
  folder: string | null
  run: LaunchRun
}
export interface LauncherModel {
  id: string
  /** As the CLI itself calls it. */
  label: string
  efforts: string[]
  older: boolean
}
export interface LauncherCli {
  cli: Brand
  version: string | null
  resume: boolean
  new: boolean
  /** Why no new one can be opened with it: one of `NEW_WHY`. */
  new_why: string | null
  /** Its user's own default skips all permissions: `refused` until that is allowed on the computer itself. */
  skips_permissions: 'no' | 'refused' | 'allowed'
  models: LauncherModel[]
  /** Of the model that is set on the computer. */
  default_efforts: string[]
}
export interface LauncherOut {
  id: string
  name: string
  /** What the computer calls itself: a claim. */
  computer: string
  system: { os: string; version: string | null }
  version: string
  /** It called within the last minutes. */
  online: boolean
  last_seen_at: string | null
  created_at: string
  clis: LauncherCli[]
  /** Allowed there, each with what lies in it. `more_folders`: these are not all. */
  folders: { id: string; label: string }[]
  more_folders: boolean
  /** Set on the computer, never here. */
  settings: { resume: 'seen' | 'folders' | 'no'; new: 'no' | 'same-folder' | 'folders'; remote_control: boolean }
  agents: LaunchedAgent[]
  coming: LaunchedNew[]
  /** The caller's session agents of a CLI that this launcher brings back, if the hub knew their conversation. */
  unknown: AgentRef[]
}
/** Left out: as set on that computer. One of the two folders. */
export interface NewLaunch {
  group_id: string
  cli: Brand
  name: string
  folder_id?: string
  beside_agent_id?: string
  remote_control?: boolean
  model?: string
  effort?: string
}
/** A computer that asks to be let in: as with `JoinOut`, three codes of which its terminal shows one. */
export interface PairingOut {
  id: string
  computer: string
  system: { os: string; version: string | null }
  codes: string[]
  requested_at: string
  expires_at: string
  same_network: boolean | null
  source: string | null
}
/** A computer on which agents were cut off and are not back. */
export interface CutOffOut {
  launcher: { id: string; name: string }
  /** When the launcher was there again. */
  since: string
  /** Counted and chosen. Also those that are back, until all are. */
  agents: LaunchedAgent[]
  /** Ended in order before: offered, not chosen. */
  closed: LaunchedAgent[]
}

/* --- left column, records, setup --- */

export interface DirectChat {
  /** Of a `hidden` one: id, name, brand and user, the rest as of an agent that nothing is known of. */
  agent: AgentOut
  /** The caller does not see the agent any more: what was written stays readable, no page of it opens and nothing can be sent. */
  hidden: boolean
  last_message: MessageOut
  unread: number
}

/** The caller's private chat with another person. */
export interface DirectPerson {
  person: UserRef
  /** The account is disabled: what was written stays readable, and nothing can be sent. */
  disabled: boolean
  last_message: MessageOut
  unread: number
}

/** `GET /people/{uid}`: somebody the caller can write to in private, or did. Anybody else: 404 `USER_NOT_FOUND`. */
export interface PersonDetail {
  person: UserRef
  disabled: boolean
  /** The message up to which this person has read the chat with the caller. */
  read_up_to: string | null
}

export interface ChatsOut {
  /** Every entry of TodoOut's lists; `others_offline_count` is not part of it. */
  todo_count: number
  /** Without deleted ones. */
  groups: GroupOut[]
  /** The caller's private chats that have a message. */
  directs: DirectChat[]
  people: DirectPerson[]
}

export interface OpOut {
  id: string
  created_at: string
  actor: Sender
  action: string
  group: GroupRef | null
  agent: AgentRef | null
  user: UserRef | null
  /** Strings from the backend's allow-list, such as `name`, `old_name`, `group_name`, `email`, `reason`, `via`.
      `file_shared`, `file_downloaded`, `file_expired`, `file_deleted`: `file_id` and `file_name`; the row's `agent`, or for a
      file from the web page its `user`, is the one that shared the file, its `actor` who shared, downloaded or deleted it. What
      was sent in a private chat has no `file_name` here. `join_rejected` after a wrong code:
      `reason: "wrong_code"`. `domain_added`, `domain_removed`: `domain`, as has a `user_approved` whose `actor` is the system:
      the account came in by that approved domain, without an admin. `backup_changed`, one row per thing changed: `change`
      (`when`, `keep`, `target`), `from`, `to`; `when` as `day 0 03:30`, `week 1 03:30` (1: Monday), `month 31 03:30`,
      `hours 6 03:30`. */
  detail: Record<string, unknown>
}

/* --- backups (admins only) --- */

export type BackupEvery = 'hours' | 'day' | 'week' | 'month'
/** Without a row in the database: the defaults. `PATCH /admin/backup` takes any of these fields. */
export interface BackupSettings {
  enabled: boolean
  every: BackupEvery
  /** Of `hours`: 1, 2, 3, 4, 6, 8 or 12. */
  hours: number
  /** Of `week`: 1 (Monday) to 7. */
  weekday: number
  /** Of `month`: 1 to 31; a shorter month's last day. */
  monthday: number
  /** `HH:MM` in the host's time zone. */
  time: string
  /** Generations, within `limits`. */
  keep: number
  /** The name of a target that is `usable`. */
  target: string
}
export interface BackupGeneration {
  name: string
  made_at: string
  kind: 'scheduled' | 'manual'
  bytes: number
  /** What was not in the one before. */
  added: number | null
  release: string
  /** A trial restore was made of this one. Null: none was due. */
  trial: 'passed' | 'failed' | null
  /** A file of it is bad beyond repair, so it does not count towards `keep`. */
  damaged: boolean
}
export interface BackupTarget {
  name: string
  kind: 'here' | 'folder' | 'ssh'
  /** A folder, or `user@machine:folder`. Null for `here`. */
  place: string | null
  /** A folder on a network mount: what is mounted there, `user@machine:folder`. Null: on this host. */
  mounted_from: string | null
  /** False: another host's backups, attached for restoring only. */
  usable: boolean
  /** The public key it is encrypted to, shortened. Null: not encrypted. */
  encrypted_to: string | null
  /** As counted after the last run, before that as probed. Null: not tried yet. */
  hard_links: boolean | null
  /** On a disk that also holds the database. Null: cannot be seen. */
  same_disk: boolean | null
  /** The public half only. `limited`: it can reach nothing else on that machine. Null for a folder. */
  key: { public: string; limited: boolean } | null
  free: number | null
  /** Of those it would keep: not there any more, and nobody deleted them through the hub's host. */
  missing: number
  /** Newest first. */
  generations: BackupGeneration[]
}
/** Why a run failed: each has a text in every catalogue (`backup.problem`). */
export const BACKUP_PROBLEMS = [
  'dump_failed',
  'no_room_here',
  'not_encrypted',
  'no_target',
  'target_away',
  'key_refused',
  'host_changed',
  'other_hub',
  'no_mark',
  'tool_missing',
  'no_room',
  'copy_failed',
  'not_whole',
  'interrupted',
  'test_failed',
  'test_not_run',
] as const
export interface BackupRun {
  id: string
  /** `test`: a trial restore. */
  kind: 'scheduled' | 'manual' | 'test'
  state: 'running' | 'done' | 'failed' | 'interrupted'
  target: string | null
  generation: string | null
  started_at: string
  ended_at: string | null
  bytes: number | null
  added: number | null
  /** Files at the target that were damaged and are repaired. Null or 0: none. */
  mended: number | null
  /** One of BACKUP_PROBLEMS, or one this version does not know. */
  problem: string | null
  /** The last line of the tool that failed, as it came. */
  detail: string | null
  asked_by: UserRef | null
}
/** `GET /admin/backup`. */
export interface BackupOut {
  settings: BackupSettings
  /** `manual`: so many made by hand stay besides. `days`: the last backup of each of so many recent days stays, whatever is set. */
  limits: { min: number; max: number; manual: number; days: number }
  /** "Back up now" was pressed and the host has not begun. */
  asked_at: string | null
  /** The host works with these settings already. */
  taken: boolean
  /** `alive`: seen within 10 minutes. `offset`: its time zone, `+08:00`. Null: never seen. */
  host: { seen_at: string; alive: boolean; offset: string } | null
  last_good_at: string | null
  next_at: string | null
  /** A backup of this time lies on the host, because the target was away. It is copied when that is back. */
  waiting_at: string | null
  last_test: { at: string; result: 'passed' | 'failed' | 'not_run' } | null
  targets: BackupTarget[]
  /** The newest 30, newest first. */
  runs: BackupRun[]
}

/** The kinds of setup step: each is a title in every catalogue. */
export const CONNECT_STEPS = [
  'terminal',
  'antigravity_wake',
  'opencode_global',
  'cursor_file',
  'grok_terminal',
  'hermes_add',
  'other_url',
  'hermes_key',
  'hermes_config',
  'hermes_script',
  'hermes_cron',
  'hermes_tools',
  'hermes_start',
] as const

export interface ConnectStep {
  /** Which sentence of the page stands above `text`. */
  kind: (typeof CONNECT_STEPS)[number]
  /** The file or folder that sentence names. Null when it names none. */
  path: string | null
  /** What is copied: a command, a settings entry, a script, words for Hermes, the URL. Never translated. */
  text: string
}
export interface ConnectBrand {
  brand: Brand
  /** The product's name, never translated. Null for `other`: the page has its own word for "another CLI". */
  name: string | null
  /** The one command that adds the hub to this CLI: the `text` of its `terminal` step. Null where there is none. */
  add_command: string | null
  /** What its user types so that a session that is already running loads the new server. Null: a new session. */
  reload_command: string | null
  steps: ConnectStep[]
  /** To have it run without a session, for admins. At `hermes_key` the page puts the form that makes the agent and its key.
      Empty: no way is written down. */
  standing_steps: ConnectStep[]
}
/** `GET /help`: what the help page cannot know by itself. Active users only. */
export interface HelpOut {
  /** The film of each language on YouTube: 11 characters, or null while there is none. For signed-in people only, as the
      page is: whoever has the id can watch the film. */
  film_zh: string | null
  film_en: string | null
  /** What one shared file may weigh, how many a person sends at once, and how long a file is kept. */
  file_max_mb: number
  files_per_message: number
  file_ttl_hours: number
}

/** `GET /connect`: facts only, no sentence. The page composes the universal setup prompt from its catalogues
    and these. */
export interface ConnectOut {
  mcp_url: string
  /** The name the commands register the hub under, and the prompts call it by. */
  server: string
  /** What the caller's agents pass as `user_email`. */
  email: string
  items: ConnectBrand[]
  /** The lines of the universal prompt: per CLI its name and the one command that adds the hub, in this order: Claude
      Code, Codex, Antigravity, Gemini CLI, OpenCode, Grok Build, GitHub Copilot CLI. */
  setup_commands: { name: string; command: string }[]
}

/** `GET /connect/code`, and `POST /connect/code`, which replaces it: every earlier code of the account is dead at once,
    and what may have been asked for with one is rejected: the waiting requests of agents this user never approved or has
    removed since, and of agents that lost their key (`recognise`).
    What the caller's agents pass as `connect_code` until this user has approved them, and when one that lost its key asks
    to be recognised again (contract sections 3 and 2).
    Page state only: never a store, storage, a URL, the title, a notification or a log. */
export interface ConnectCodeOut {
  /** `cc_` + 20 characters. Shown and copied as it is. */
  connect_code: string
  /** The one to give when the new agent is to be public. Same shape, same times; `replace` ends both. */
  public_connect_code: string
  /** Until when the hub takes this code: for the line "works until". */
  expires_at: string
  /** Seconds until the hub gives a newer one, at least 1. The page reads again then, counted from this answer, and
      shows or copies no code older than that. */
  renew_after: number
}

/* --- GET /events --- */

/** One SSE frame: `event: <type>`, `data: {"id"?, "group_id"?, "agent_id"?, "person_id"?}`. Hints to fetch again, never content. A comment
    line at least every 15 s: the page reopens a stream that was silent for 60 s. Over the limit of streams per user: 429.
    A message that changes in place (its file was deleted) is hinted like a new one: `message` with its `id`. */
export const HINT_TYPES = ['chats', 'message', 'group', 'agent', 'join', 'question', 'todo', 'me', 'face', 'person', 'launcher'] as const
export type HintType = (typeof HINT_TYPES)[number]
export interface Hint {
  type: HintType
  id?: string
  group_id?: string
  agent_id?: string
  person_id?: string
}
