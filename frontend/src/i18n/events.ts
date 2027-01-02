/** A system message in the page's language (doc/architecture.md section 15): worded from `MessageOut.event`, one text
    per type and, where a type has several, per reason. Texts: `events` in the catalogues. */
import type { MessageOut, SystemEvent } from '../api/types.ts'
import { faced, type Face } from '../lib/faces.ts'
import { t, type MessageKey } from './index.ts'

type Fact = 'group' | 'agent' | 'old_name' | 'lead' | 'person' | 'inviter' | 'names' | 'by' | 'limit' | 'days'
/** The text of an event and the facts it names. Null: a type or reason this version has no text for. A reason is
    matched by name, never by "anything else": a reason of a later version must not be told as another one. `apart`: in a
    private chat. */
function chosen({ type, reason, group, inviter }: SystemEvent, apart: boolean): [MessageKey, ...Fact[]] | null {
  switch (type) {
    case 'joined':
      return inviter ? ['events.joined.invited', 'agent', 'group', 'inviter', 'by'] : ['events.joined.other', 'agent', 'group', 'by']
    case 'join_rejected':
      if (reason === 'out') return ['events.join_rejected.out']
      // Not said to whoever does not see the group (any more).
      if (group === null) return ['events.join_rejected.hidden']
      return [reason === 'wrong_code' ? 'events.join_rejected.wrong_code' : 'events.join_rejected.other', 'group']
    case 'join_expired':
      return group === null ? ['events.join_expired.hidden'] : ['events.join_expired.other', 'group']
    case 'invites_approved':
      if (reason === 'handed') return ['events.invites_approved.handed', 'names']
      return group === null ? ['events.invites_approved.hidden', 'by', 'names'] : ['events.invites_approved.other', 'by', 'names', 'group']
    case 'invites_rejected':
      return ['events.invites_rejected', 'names']
    case 'invites_ended':
      if (reason === 'undecided') return ['events.invites_ended.undecided', 'names']
      if (reason === 'late') return ['events.invites_ended.late', 'names']
      if (reason === 'opened') return ['events.invites_ended.opened', 'names']
      return reason === 'withdrawn' ? ['events.invites_ended.withdrawn', 'names'] : null
    case 'recognised':
      return ['events.recognised']
    case 'left':
      return ['events.left', 'agent', 'group']
    case 'kicked':
      if (reason === 'removed') return ['events.kicked.removed', 'by', 'agent', 'group']
      if (reason === 'owner_disabled') return ['events.kicked.owner_disabled', 'agent', 'group']
      if (reason === 'out') return ['events.kicked.out', 'agent', 'group']
      // Null: stored before a kick had a reason.
      return reason === 'kicked' || reason === null ? ['events.kicked.kicked', 'agent', 'by', 'group'] : null
    case 'added':
      return ['events.added', 'by', 'agent', 'group']
    case 'removed':
      if (reason === 'disabled') return ['events.removed.disabled', 'agent', 'group']
      return reason === 'taken_out' || reason === null ? ['events.removed.taken_out', 'by', 'agent', 'group'] : null
    case 'renamed':
      return ['events.renamed', 'old_name', 'group', 'agent']
    case 'aliased':
      if (reason === 'set') return ['events.aliased.set', 'by', 'old_name', 'agent']
      return reason === 'removed' ? ['events.aliased.removed', 'by', 'old_name', 'agent'] : null
    case 'group_renamed':
      return ['events.group_renamed', 'by', 'old_name', 'group']
    case 'lead_set':
      return ['events.lead_set', 'by', 'lead']
    case 'lead_cleared':
      return ['events.lead_cleared', 'by']
    case 'lead_lost':
      if (reason === 'kicked') return ['events.lead_lost.kicked', 'lead']
      if (reason === 'left') return ['events.lead_lost.left', 'lead']
      if (reason === 'lapsed') return ['events.lead_lost.lapsed', 'lead']
      return reason === 'offline' ? ['events.lead_lost.offline', 'lead'] : null
    case 'paused':
      if (reason === 'limit') return ['events.paused.limit', 'limit']
      return reason === 'user' ? ['events.paused.user', 'by'] : null
    case 'resumed':
      return ['events.resumed', 'by']
    case 'question_expired':
      return ['events.question_expired', 'days']
    case 'question_closed':
      // Whoever was asked may still be in the group: the agent leads none of theirs any more.
      if (reason === 'out') return apart ? ['events.question_closed.apart', 'agent'] : ['events.question_closed.out']
      return reason === null ? ['events.question_closed.other'] : null
    case 'made_public':
      return ['events.made_public', 'by', 'agent']
    case 'made_private':
      return ['events.made_private', 'by', 'agent']
    case 'agent_public':
      return ['events.agent_public', 'by', 'agent']
    case 'key_renewed':
      return ['events.key_renewed', 'by', 'agent']
    case 'group_made_public':
      return ['events.group_made_public', 'by']
    case 'group_made_private':
      if (reason === 'restored') return ['events.group_made_private.restored']
      return reason === null ? ['events.group_made_private.user', 'by'] : null
    case 'person_joined':
      return ['events.person_joined', 'by', 'person']
    case 'person_left':
      if (reason === 'left') return ['events.person_left.left', 'person']
      return reason === 'removed' ? ['events.person_left.removed', 'by', 'person'] : null
    case 'owner_set':
      if (reason === 'handed_over') return ['events.owner_set.handed_over', 'by', 'person']
      return reason === 'disabled' ? ['events.owner_set.disabled', 'person'] : null
    default:
      return null
  }
}

/** Worded from `message.event`. What the server sent is shown instead for a message without an event, for an event
    this version does not know, and for one that lacks a fact its sentence names. */
export function eventText(message: Pick<MessageOut, 'text' | 'event'> & Partial<Pick<MessageOut, 'group' | 'to'>>, faces?: Face[]): string {
  const apart = message.group === null
  // The agent of a private chat is known by the chat: not every event there names it.
  const event = message.event && { ...message.event, agent: message.event.agent ?? (apart && message.to ? message.to.name : null) }
  const found = event && chosen(event, apart)
  if (!event || !found) return message.text
  const [key, ...facts] = found
  if (facts.some((fact) => event[fact] === null || event[fact] === undefined)) return message.text
  // `n`: the count that the sentence names, which picks its plural form.
  const named = (name: string | null, picture: string | null) => name && faced(name, { name, picture }, faces)
  const people = { by: named(event.by, event.by_picture), person: named(event.person, event.person_picture) }
  return t(key, { ...event, ...people, n: facts.includes('limit') ? event.limit : event.days })
}
