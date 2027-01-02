/** Texts derived from API data, in the language in use: every sentence, date and count comes from the catalogues
    (`time`, `status`, `notices`). Pure but for that language: `now` is always an argument. */
import type { AdminWarning, AgentOut, DirectChat, DirectPerson, FileOut, FileState, FormAnswer, FormQuestion, GroupDetail, GroupOut, InviteOut, JoinOut, MemberOut, Mention, MessageOut, Presence, QuestionOut, QuotedOut, Receipt, Sender, TodoOut, UserRef } from '../api/types.ts'
import { eventText } from '../i18n/events.ts'
import { byName, list, t, tCode, type MessageKey } from '../i18n/index.ts'
import { visible } from './announcement.ts'
import { faced, type Face } from './faces.ts'
import { headOf, isFixed, lettered } from './forms.ts'
import { missing } from './launch.ts'
import { plain } from './markdown.ts'
import { drawn } from './mentions.ts'
import { isShared, sought } from './sought.ts'

export { announcementText } from './announcement.ts'
export { domainInput, ruleDomain, waitingAt } from './domains.ts'

const WEEKDAYS = ['time.weekday.sun', 'time.weekday.mon', 'time.weekday.tue', 'time.weekday.wed', 'time.weekday.thu', 'time.weekday.fri', 'time.weekday.sat'] as const
/** A month as dates name it: its number in Chinese, a short name in English. */
const MONTHS = [
  'time.month.jan',
  'time.month.feb',
  'time.month.mar',
  'time.month.apr',
  'time.month.may',
  'time.month.jun',
  'time.month.jul',
  'time.month.aug',
  'time.month.sep',
  'time.month.oct',
  'time.month.nov',
  'time.month.dec',
] as const
const DAY = 86_400_000
/** By its number, 1 (Monday) to 7. */
export const weekday = (n: number): string => t(WEEKDAYS[n % 7]!)

const pad = (n: number) => String(n).padStart(2, '0')
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
/** Whole calendar days between two instants; rounding absorbs daylight-saving shifts. */
const daysAgo = (d: Date, now: Date) => Math.round((startOfDay(now) - startOfDay(d)) / DAY)
/** What a date pattern may use. Patterns, not `Intl`: two engines print the same options differently. */
const parts = (d: Date) => ({ y: d.getFullYear(), month: t(MONTHS[d.getMonth()]!), d: d.getDate(), weekday: t(WEEKDAYS[d.getDay()]!) })

/** 24 hours in every language. */
export function clock(iso: string): string {
  const d = new Date(iso)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Chat list: the time today, then "yesterday", the weekday, the date, and the year with it once it is another one. */
export function listTime(iso: string | null | undefined, now: Date): string {
  if (!iso) return ''
  const d = new Date(iso)
  const days = daysAgo(d, now)
  if (days <= 0) return clock(iso)
  if (days === 1) return t('time.yesterday')
  if (days < 7) return t(WEEKDAYS[d.getDay()]!)
  return t(d.getFullYear() === now.getFullYear() ? 'time.list.thisYear' : 'time.list.otherYear', parts(d))
}

export function dayLabel(iso: string, now: Date): string {
  const d = new Date(iso)
  const days = daysAgo(d, now)
  if (days === 0) return t('time.today')
  if (days === 1) return t('time.yesterday')
  return t(d.getFullYear() === now.getFullYear() ? 'time.day.thisYear' : 'time.day.otherYear', parts(d))
}

export const dayKey = (iso: string) => String(startOfDay(new Date(iso)))

/** A day as numbers, always with its year. `day`: `YYYY-MM-DD`, the same day everywhere. */
export const date = (day: string): string => t('time.list.otherYear', parts(new Date(`${day}T00:00`)))

export function dateTime(iso: string): string {
  return t('time.dateTime', { ...parts(new Date(iso)), time: clock(iso) })
}

/** A length of time as a noun, rounded down: the sentence around it is the caller's own text. */
export function duration(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return t('time.duration.underMinute')
  if (minutes < 60) return t('time.duration.minutes', { n: minutes })
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? t('time.duration.hours', { n: hours }) : t('time.duration.days', { n: Math.floor(hours / 24) })
}

/** Section 6: waiting for mail, seen lately but not waiting, silent for long. Read at the moment of use, so that a
    list of them follows the language. */
export const PRESENCE: Record<Presence, string> = {
  get listening() {
    return t('status.presence.listening')
  },
  get idle() {
    return t('status.presence.idle')
  },
  get offline() {
    return t('status.presence.offline')
  },
}

export function presence(agent: Pick<AgentOut, 'presence' | 'last_seen_at'>, now: Date): string {
  if (agent.presence !== 'offline' || !agent.last_seen_at) return PRESENCE[agent.presence]
  return t('status.presence.offlineFor', { duration: duration(now.getTime() - Date.parse(agent.last_seen_at)) })
}

/** An agent without a session looks for messages about every minute. Whoever waits is told so while it does; behind a message
    that has waited for long it would be no longer true, also if the agent still looks. */
const SOON = 5 * 60_000
export const readSoon = (message: Pick<MessageOut, 'created_at'>, to: Pick<AgentOut, 'kind' | 'presence'> | undefined, now: Date): boolean =>
  to?.kind === 'standing' && to.presence === 'listening' && now.getTime() - Date.parse(message.created_at) < SOON

/** `unconfirmed`: taken twice or more and still not confirmed, so probably stuck. `soon`: `readSoon`. */
export function receiptText(message: Pick<MessageOut, 'audience' | 'receipt'>, soon = false): string {
  const receipt: Receipt | null = message.receipt
  if (!receipt) return ''
  const direct = message.audience === 'direct'
  const stuck = receipt.unconfirmed > 0
  if (direct) {
    if (receipt.acked > 0) return t('status.receipt.read')
    if (receipt.offered > 0) return t(stuck ? 'status.receipt.deliveredUnconfirmed' : 'status.receipt.delivered')
    return receipt.pending > 0 ? t(soon ? 'status.receipt.waitingSoon' : 'status.receipt.waiting') : t('status.receipt.never')
  }
  const counts = [
    receipt.acked > 0 && t('status.receipt.count.read', { n: receipt.acked }),
    receipt.offered > 0 && (stuck ? t('status.receipt.count.deliveredUnconfirmed', { n: receipt.offered, unconfirmed: receipt.unconfirmed }) : t('status.receipt.count.delivered', { n: receipt.offered })),
    receipt.pending > 0 && t('status.receipt.count.waiting', { n: receipt.pending }),
  ].filter((count): count is string => !!count)
  return counts.length ? counts.join(t('common.comma')) : t('status.receipt.noOthers')
}

export const MAX_BYTES = 7500
const encoder = new TextEncoder()
/** A message is limited in UTF-8 bytes; a Chinese character takes three. Empty until the limit is near. */
export function lengthNote(text: string): { over: boolean; text: string } {
  const left = MAX_BYTES - encoder.encode(text.trim()).length
  // Two counts in one sentence: each is worded with its own unit, so that both agree with their number.
  const sizes = (bytes: number, chars: number) => ({ bytes: t('time.bytes', { n: bytes }), chars: t('status.length.chars', { n: chars }) })
  if (left >= 0) return { over: false, text: left > 1500 ? '' : t('status.length.near', sizes(left, Math.floor(left / 3))) }
  return { over: true, text: t('status.length.over', sizes(-left, Math.ceil(-left / 3))) }
}

export const MAX_ANNOUNCEMENT_BYTES = 1500
/** Of an announcement (`text` as `announcementText` gives it): empty until its limit is near. Counted as the server does, in
    JSON, where a line break takes two bytes; said in characters like the ones it has. */
export function announcementRoom(text: string): { over: boolean; text: string } {
  const size = encoder.encode(JSON.stringify(text)).length - 2
  const left = MAX_ANNOUNCEMENT_BYTES - size
  const chars = (Math.abs(left) * [...text].length) / size
  if (left < 0) return { over: true, text: t('announcement.over', { n: Math.ceil(chars) }) }
  return { over: false, text: left > 300 ? '' : t('announcement.left', { n: Math.floor(chars) }) }
}

/** Cut to a few lines it shall not spend one on an empty line. */
export const folded = (text: string): string => text.replace(/\n\s*\n/g, '\n')

/** Who wrote it, for an agent with whose it is, and when. */
export function announcedBy(message: Pick<MessageOut, 'mine' | 'sender' | 'created_at'>, me: string | undefined, now: Date, faces?: Face[]): string {
  const facts = { who: senderName(message, faces), time: listTime(message.created_at, now) }
  const { owner } = message.sender
  return owner ? t('announcement.byAgent', { ...facts, whose: owner.id === me ? t('announcement.yourAgent') : whose(owner, me, faces) }) : t('announcement.by', facts)
}

/** Two characters of a name in Chinese or the like, the first word up to three letters of a Latin one, or one whole emoji. */
export function shortName(name: string): string {
  const text = name.trim()
  const latin = /^[\p{Script=Latin}\d]+/u.exec(text)?.[0]
  if (latin) return latin.slice(0, 3).toUpperCase()
  const [first = '?', second = ''] = Array.from(new Intl.Segmenter('en').segment(text), ({ segment }) => segment)
  return /^[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(first) ? first : first + second
}

export function senderName(message: Pick<QuotedOut, 'mine' | 'sender'>, faces?: Face[]): string {
  const { sender, mine } = message
  return faced(mine ? t('common.you') : sender.name, sender.type === 'user' ? sender : null, faces)
}

export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
/** What somebody wrote, as one line without its marks: a list, a notice, a quoted question. More than its beginning is never seen. */
export const inShort = (text: string, mentions?: Mention[]) => oneLine(plain(drawn(text.slice(0, 1000), mentions))) || oneLine(text)

/** The size of a file: bytes, then KB, MB, GB with 1,024 to a step and one decimal below ten. */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return t('time.bytes', { n: bytes })
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  const shown = () => (value < 9.95 ? Math.round(value * 10) / 10 : Math.round(value))
  while (shown() >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${shown()} ${units[unit]}`
}

/** Of a video or a sound: 0:07, 12:34, 1:02:03, as players write it in every language. */
export function playTime(seconds: number): string {
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
  return (parts[0] ? parts : parts.slice(1)).map((part, at) => (at ? String(part).padStart(2, '0') : String(part))).join(':')
}

/** As the page shows it: when its time is up a file is expired, whether the server has swept it yet or not. */
export function fileState(file: Pick<FileOut, 'state' | 'expires_at'>, now: Date): FileState {
  return file.state === 'ready' && Date.parse(file.expires_at) <= now.getTime() ? 'expired' : file.state
}

/** How long it can still be had, or why not any more: a note that follows the file's size. */
export function fileNote(file: Pick<FileOut, 'state' | 'expires_at' | 'deleted_by'>, now: Date, faces?: Face[]): string {
  switch (fileState(file, now)) {
    case 'ready':
      return t('status.file.ready', { duration: duration(Date.parse(file.expires_at) - now.getTime()) })
    case 'expired':
      return t('status.file.expired')
    case 'deleted':
      return file.deleted_by ? t('status.file.deletedBy', { name: faced(file.deleted_by.name, file.deleted_by, faces) }) : t('status.file.deleted')
  }
}

/** A message as one line of text: a file by its name, then the sender's note; a system message and a form in the page's words. */
export function lineOf(message: Pick<QuotedOut, 'text' | 'file'> & Partial<Pick<MessageOut, 'kind' | 'event' | 'question' | 'group' | 'to' | 'mentions'>>, faces?: Face[]): string {
  const { kind, question } = message
  if (kind === 'question' && question) return questionLine(question)
  if (kind === 'answer' && question?.answers) return (question.form?.length ?? 0) > 1 ? t('status.line.formAnswer', { text: inShort(question.text) }) : oneLine(formText(question, question.answers))
  if (kind === 'announcement') return message.text ? t('status.line.announcement', { text: inShort(message.text) }) : t('status.line.announcementRemoved')
  const text = message.kind === 'system' ? oneLine(eventText({ ...message, event: message.event ?? null }, faces)) : inShort(message.text, message.mentions)
  if (!message.file) return text
  return text ? t('status.line.fileWithNote', { name: message.file.name, text }) : t('status.line.file', { name: message.file.name })
}

/** Second line of a chat list entry. In a private chat the other side needs no name. */
export function preview(message: MessageOut, inDirectChat = false, faces?: Face[]): string {
  const text = lineOf(message, faces)
  if (message.kind === 'system') return text
  if (inDirectChat && !message.mine) return text
  return t('common.labelled', { label: senderName(message, faces), value: text })
}

/** Whose agent it is. */
export const whose = (owner: UserRef, me: string | undefined, faces?: Face[]) =>
  owner.id === me ? t('status.agent.yours') : t('status.agent.of', { name: faced(owner.name, owner, faces) })
/** Who stands behind a message: the address of a user, or whose agent wrote it. Empty when there is nothing to add. */
export function behind(sender: Sender, me: string | undefined): string {
  if (sender.type === 'user') return sender.id === me ? '' : (sender.email ?? '')
  return sender.owner ? whose(sender.owner, me) : ''
}
/** After a name in a list of choices; in English it brings its own space. */
export function agentNote(agent: Pick<AgentOut, 'presence' | 'public'>, isLead = false): string {
  const notes = [
    isLead && t('status.note.lead'),
    agent.public && t('status.note.public'),
    agent.presence === 'idle' && t('status.note.idle'),
    agent.presence === 'offline' && t('status.note.offline'),
  ].filter((note): note is string => !!note)
  return notes.length ? t('status.agent.note', { notes: notes.join(t('common.comma')) }) : ''
}

type Me = { id: string; is_admin: boolean } | null | undefined
type Place = Pick<GroupOut, 'public' | 'owner'>
/** Who sees the group, handing it over, deleting it: its owner alone, in every group. */
export const isOwner = (group: Pick<GroupOut, 'owner'>, me: string | undefined): boolean => !!me && group.owner?.id === me
/** Everything else that changes the group or concerns other people's agents: everybody in a public one, its owner in a private one.
    Whoever may not sees no button for it. */
export const mayChange = (group: Place, me: string | undefined): boolean => group.public || isOwner(group, me)
/** Its own user and admins: they give it an alias, and remove it. */
export const canManage = (agent: Pick<AgentOut, 'owner'>, me: Me): boolean => !!me && (me.is_admin || agent.owner.id === me.id)
/** The switch "public": its own user, and admins for one without a session. */
export const canPublish = (agent: Pick<AgentOut, 'owner' | 'kind'>, me: Me): boolean => (agent.kind === 'standing' ? canManage(agent, me) : agent.owner.id === me?.id)
/** Out of a private group: its own user and the owner of the group. */
const mayPutOut = (agent: Pick<AgentOut, 'owner'>, group: Place, me: Me): boolean => agent.owner.id === me?.id || isOwner(group, me?.id)
/** Out of a group that it was brought into. In a public one: a public agent by everybody, one without a session also by whoever
    manages it. */
export const canTakeOut = (member: Pick<MemberOut, 'kind' | 'public' | 'owner' | 'presence' | 'brought_in'>, group: Place, me: Me): boolean => {
  if (member.kind !== 'standing' && !(member.public && member.brought_in)) return false
  return group.public ? member.public || member.presence === 'offline' || canManage(member, me) : mayPutOut(member, group, me)
}
/** Where a session joined with its user's approval. In a public group: by anybody while it is offline, by its own user and admins
    at any time. */
export const canKick = (agent: Pick<AgentOut, 'kind' | 'owner' | 'presence'>, group: Place, me: Me): boolean =>
  agent.kind === 'session' && (group.public ? agent.presence === 'offline' || canManage(agent, me) : mayPutOut(agent, group, me))
/** Remove: out of every group, and its key dies. One without a session is disabled instead. */
export const canRemove = (agent: Pick<AgentOut, 'kind' | 'owner'>, me: Me): boolean => agent.kind === 'session' && canManage(agent, me)
/** The agents that leave a private group together with this person: all of them, also those that somebody else brought in. */
export const agentsOf = (group: Pick<GroupDetail, 'members'>, uid: string | undefined): string[] =>
  group.members.filter((member) => member.owner.id === uid).map((member) => member.name)
/** Bring into a group without its asking: one's own, while its key works; a public one of others by whoever may change the group. */
export const canBringIn = (agent: Pick<AgentOut, 'public' | 'owner' | 'removed'>, group: Place, me: string | undefined): boolean =>
  !agent.removed && (agent.owner.id === me || (agent.public && mayChange(group, me)))
/** Who can answer comes first. */
export const PRESENCES: Presence[] = ['listening', 'idle', 'offline']
export const byPresence = (a: Pick<AgentOut, 'presence' | 'name'>, b: Pick<AgentOut, 'presence' | 'name'>): number =>
  PRESENCES.indexOf(a.presence) - PRESENCES.indexOf(b.presence) || byName(a.name, b.name)
/** Write to it in private: its own user, everybody to a public one, and a group's owner to its lead (`AgentDetail`). */
export const canChat = (agent: Pick<AgentOut, 'owner' | 'public'> & { leads_for_you?: boolean }, me: string | undefined): boolean =>
  agent.public || agent.owner.id === me || !!agent.leads_for_you
/** By its name, by what it calls itself or by what it is for. `needle`: `sought`. */
export const isMeant = (agent: Pick<AgentOut, 'name' | 'own_name' | 'purpose' | 'groups'>, needle: string) =>
  [agent.name, agent.own_name ?? '', agent.purpose ?? '', ...agent.groups.map((group) => group.called)].some((name) => sought(name).includes(needle))

export function pauseReason(group: Pick<GroupOut, 'pause_reason' | 'paused_by'>, faces?: Face[]): string {
  if (group.pause_reason === 'limit') return t('status.pause.limit')
  return group.paused_by ? t('status.pause.user', { name: faced(group.paused_by.name, group.paused_by, faces) }) : t('status.pause.other')
}

export function questionState(question: Pick<QuestionOut, 'status' | 'answered_via' | 'can_answer' | 'to'>, faces?: Face[]): string {
  switch (question.status) {
    case 'open':
      return question.can_answer ? t('common.state.waitingForYou') : t('status.question.open', { name: faced(question.to.name, question.to, faces) })
    case 'answered':
      return question.answered_via === 'cli' ? t('status.question.answered.cli') : t('status.question.answered.web')
    case 'withdrawn':
      return t('status.question.withdrawn')
    case 'closed':
      return t('status.question.closed')
    case 'expired':
      return t('status.question.expired')
  }
}

/* --- a form of questions: the agent's words as they are, the hub's own choices in the reader's language --- */

export const choiceLabel = (item: FormQuestion, label: string): string => (isFixed(item) ? tCode('question.fixed', label) : undefined) ?? label
/** All choices of a question as text, with the letters the terminal showed. */
export const choicesOf = (item: FormQuestion): string =>
  list(item.options.map(({ label }, k) => (lettered(item) ? t('question.form.choice', { letter: String.fromCharCode(65 + k), label: choiceLabel(item, label) }) : choiceLabel(item, label))))
/** What was picked, and on a new line the own words. Empty when neither. */
export const answerOf = (item: FormQuestion, { picked, own_words }: FormAnswer): string => [list(picked.map((label) => choiceLabel(item, label))), own_words].filter(Boolean).join('\n')
/** Every answered question with its answer; of a single one the answer alone. */
export function formText({ form }: Pick<QuestionOut, 'form'>, answers: FormAnswer[]): string {
  const said = (form ?? []).map((item, n) => ({ ask: `${n + 1}. ${headOf(item.question ?? '')}`, answer: answers[n] ? answerOf(item, answers[n]) : '' }))
  if (said.length === 1) return said[0]!.answer
  return said.flatMap(({ ask, answer }) => (answer ? [`${ask}\n${answer}`] : [])).join('\n')
}
/** A question as it was put, with all there was to choose from, a line each. */
function askedText({ text, options, form }: Pick<QuestionOut, 'text' | 'options' | 'form'>): string {
  const parts = (form ?? []).map((item, n) => {
    const choices = item.options.map(({ label, description }, k) => {
      const said = choiceLabel(item, label)
      const line = description ? t('common.labelled', { label: said, value: description }) : said
      return lettered(item) ? t('question.form.choice', { letter: String.fromCharCode(65 + k), label: line }) : `- ${line}`
    })
    return [item.question && (form!.length > 1 ? `${n + 1}. ${item.question}` : item.question), ...choices].filter(Boolean).join('\n')
  })
  return [text, options.map((label) => `- ${label}`).join('\n'), ...parts].filter(Boolean).join('\n\n')
}
/** What of a message is copied: the words as they were written, marks and all, without who, when and whether it was read; and
    without what nobody sees, or it would be pasted unnoticed. Empty: nothing to copy, as a file without a note, and what the
    hub itself says. */
export function copiedText({ kind, text, question }: Pick<MessageOut, 'kind' | 'text' | 'question'>): string {
  if (kind === 'system' || kind === 'announcement') return ''
  return visible(kind === 'question' && question ? askedText(question) : kind === 'answer' && question?.answers ? formText(question, question.answers) : text)
}
/** Whether a reply to it can be written: not to what the hub says, and a question that waits has its own place for the answer. */
export const answerable = ({ kind, question }: Pick<MessageOut, 'kind' | 'question'>): boolean => kind !== 'system' && kind !== 'announcement' && !(kind === 'question' && question?.status === 'open')
const askedLine = (text: string, form: QuestionOut['form']): string => (form && form.length > 1 ? t('status.line.form', { text, n: form.length }) : text)
/** What is asked, on one line: the heading, and how many when there are several. */
export const questionLine = ({ text, form }: Pick<QuestionOut, 'text' | 'form'>): string => askedLine(inShort(text), form)

/** What an agent asks its user to approve: what follows the agent's name or its kind. */
export function joinTarget(join: Pick<JoinOut, 'kind' | 'group' | 'new_group_name'>): string {
  if (join.kind === 'recognise') return t('status.join.recognise')
  return join.kind === 'create' ? t('status.join.create', { name: join.new_group_name ?? '' }) : t('status.join.join', { name: join.group?.name ?? '' })
}
/** The same as one sentence about the agent. */
function joinLine(join: Pick<JoinOut, 'kind' | 'group' | 'new_group_name' | 'agent'>): string {
  const agent = join.agent.name
  if (join.kind === 'recognise') return t('notices.preview.join.recognise', { agent })
  return join.kind === 'create' ? t('notices.preview.join.create', { agent, name: join.new_group_name ?? '' }) : t('notices.preview.join.join', { agent, name: join.group?.name ?? '' })
}

/** What the backup became, and when. */
const CHANGED = { backup_off: 'status.warning.backup_off', backup_untested: 'status.warning.backup_untested', backup_same_disk: 'status.warning.backup_same_disk', backup_gone: 'status.warning.backup_gone' } as const
export function warningText(warning: AdminWarning, now: Date): string {
  if (warning.kind === 'signin_secret') {
    if (!warning.at) return t('status.warning.signin_secret.soon')
    const left = Date.parse(warning.at) - now.getTime()
    return left > 0 ? t('status.warning.signin_secret.left', { duration: duration(left), at: dateTime(warning.at) }) : t('status.warning.signin_secret.past', { at: dateTime(warning.at) })
  }
  if (warning.kind !== 'backup_old') return t(CHANGED[warning.kind], { at: warning.at ? dateTime(warning.at) : '?' })
  return warning.at ? t('status.warning.backup_old.since', { duration: duration(now.getTime() - Date.parse(warning.at)), at: dateTime(warning.at) }) : t('status.warning.backup_old.never')
}

/** Those that wait for a decision; the others only stand there. */
const asking = (todo: TodoOut) => todo.invites.filter((invite) => invite.status === 'pending')
const inviteLine = (invite: InviteOut) => t('notices.preview.invite', { agent: invite.agent.name, name: invite.group.name, n: invite.invited.length })

/** Equals `todo_count` of /chats: every listed entry. Other people's offline agents are a number only and do not count. */
export function todoCount(todo: TodoOut): number {
  return (
    todo.joins.length +
    asking(todo).length +
    todo.questions.length +
    todo.offline_agents.length +
    todo.lead_offline_groups.length +
    todo.leaderless_groups.length +
    todo.paused_groups.length +
    (todo.users?.length ?? 0) +
    (todo.warnings?.length ?? 0) +
    todo.launchers.length +
    todo.cut_off.length
  )
}

const WARNED = {
  backup_old: 'notices.preview.backup_old',
  backup_off: 'notices.preview.backup_off',
  backup_untested: 'notices.preview.backup_untested',
  backup_same_disk: 'notices.preview.backup_same_disk',
  backup_gone: 'notices.preview.backup_gone',
  signin_secret: 'notices.preview.signin_secret',
} as const satisfies Record<AdminWarning['kind'], MessageKey>
export function todoPreview(todo: TodoOut): string {
  const join = todo.joins[0]
  if (join) return joinLine(join)
  const invite = asking(todo)[0]
  if (invite) return inviteLine(invite)
  if (todo.launchers[0]) return t('notices.preview.computer', { computer: todo.launchers[0].computer })
  const question = todo.questions[0]
  if (question) return t('notices.preview.question', { agent: question.agent.name, text: questionLine(question) })
  const cut = todo.cut_off[0]
  if (cut) return t('notices.preview.cutOff', { computer: cut.launcher.name, n: missing(cut, new Date()) })
  if (todo.users?.length) return t('notices.preview.users', { n: todo.users.length })
  if (todo.warnings?.length) return t(WARNED[todo.warnings[0]!.kind])
  if (todo.paused_groups[0]) return t('notices.preview.paused', { name: todo.paused_groups[0].name })
  if (todo.leaderless_groups[0]) return t('notices.preview.leaderless', { name: todo.leaderless_groups[0].name })
  if (todo.lead_offline_groups[0]) return t('notices.preview.leadOffline', { name: todo.lead_offline_groups[0].name })
  if (todo.offline_agents.length) return t('notices.preview.offline', { n: todo.offline_agents.length })
  return t('common.empty.todo')
}

/** What is worth a notice outside the page: only what waits for this user, by a key that stays the same while it waits. */
export function noticeItems(todo: TodoOut): Map<string, { title: string; body: string; group?: string }> {
  const items = new Map<string, { title: string; body: string; group?: string }>()
  // Without a code: which of the card's three is the agent's is for the user to see on the agent's screen.
  for (const join of todo.joins) items.set(`join:${join.id}`, { title: t('notices.raise.join'), body: joinLine(join), group: join.group?.id })
  for (const invite of asking(todo)) items.set(`invite:${invite.id}`, { title: t('notices.raise.join'), body: inviteLine(invite), group: invite.group.id })
  for (const question of todo.questions) items.set(`question:${question.id}`, { title: t('notices.raise.question', { agent: question.agent.name }), body: askedLine(inShort(question.text).slice(0, 200), question.form), group: question.group?.id })
  for (const group of todo.paused_groups)
    items.set(`paused:${group.id}:${group.paused_at}`, { title: t('notices.raise.paused', { name: group.name }), body: t('common.sentences', { first: pauseReason(group), second: t('notices.raise.needsConfirm') }), group: group.id })
  return items
}

const bodyOf = (last: MessageOut) => [...preview(last, true)].slice(0, 200).join('')
/** Likewise for what an agent wrote to this user in private. Its questions are notices of the to-do. */
export function directNotices(directs: DirectChat[]): Map<string, { title: string; body: string; to: string }> {
  const items = new Map<string, { title: string; body: string; to: string }>()
  for (const { agent, last_message: last } of directs)
    if (last.sender.type === 'agent' && last.kind !== 'question') items.set(`message:${last.id}`, { title: t('notices.raise.message', { agent: agent.name }), body: bodyOf(last), to: `/a/${agent.id}` })
  return items
}

/** The same of people: what the other one wrote last. */
export function personNotices(people: DirectPerson[]): Map<string, { title: string; body: string; to: string }> {
  const told = people.filter(({ last_message: last }) => !last.mine)
  return new Map(told.map(({ person, last_message: last }) => [`message:${last.id}`, { title: t('notices.raise.message', { agent: isShared(person, people) ? t('status.user.twin', { name: person.name, email: person.email }) : person.name }), body: bodyOf(last), to: `/p/${person.id}` }]))
}

/** Where somebody calls this user by name in a group: for the eye it is no other message, so one notice for the newest of each. */
export function mentionNotices(groups: GroupOut[]): Map<string, { title: string; body: string; to: string; group: string }> {
  const told = groups.flatMap(({ id, name, mentioned }) => (mentioned ? [{ id, name, mentioned }] : []))
  return new Map(told.map(({ id, name, mentioned }) => [`mention:${mentioned.id}`, { title: t('notices.raise.mention', { who: mentioned.sender.name, name }), body: bodyOf(mentioned), to: `/g/${id}`, group: id }]))
}

/** What a screen reader hears when messages arrive in the open conversation. Own messages were already confirmed. */
export function arrivalText(messages: MessageOut[]): string {
  const news = messages.filter((message) => !message.mine)
  const last = news.at(-1)
  if (!last) return ''
  const text = preview(last)
  const short = text.length > 160 ? `${text.slice(0, 160)}…` : text
  return news.length === 1 ? short : t('notices.arrival', { n: news.length, last: short })
}
