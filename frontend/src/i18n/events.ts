/** A system message in the page's language (doc/architecture.md section 15): worded from `MessageOut.event`, one text
    per type and, where a type has several, per reason. Texts: `events` in the catalogues. */
import type { MessageOut, SystemEvent } from '../api/types.ts'
import { t, type MessageKey } from './index.ts'

type Fact = 'group' | 'agent' | 'old_name' | 'lead' | 'by' | 'limit' | 'days'
/** The text of an event and the facts it names. Null: a type or reason this version has no text for. A reason is
    matched by name, never by "anything else": a reason of a later version must not be told as another one. */
function chosen({ type, reason }: SystemEvent): [MessageKey, ...Fact[]] | null {
  switch (type) {
    case 'joined':
      return ['events.joined', 'agent', 'group', 'by']
    case 'join_rejected':
      return [reason === 'wrong_code' ? 'events.join_rejected.wrong_code' : 'events.join_rejected.other', 'group']
    case 'join_expired':
      return ['events.join_expired', 'group']
    case 'recognised':
      return ['events.recognised']
    case 'left':
      return ['events.left', 'agent', 'group']
    case 'kicked':
      if (reason === 'removed') return ['events.kicked.removed', 'by', 'agent', 'group']
      if (reason === 'owner_disabled') return ['events.kicked.owner_disabled', 'agent', 'group']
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
      return ['events.question_closed']
    case 'made_public':
      return ['events.made_public', 'by', 'agent']
    case 'made_private':
      return ['events.made_private', 'by', 'agent']
    default:
      return null
  }
}

/** Worded from `message.event`. What the server sent is shown instead for a message without an event, for an event
    this version does not know, and for one that lacks a fact its sentence names. */
export function eventText(message: Pick<MessageOut, 'text' | 'event'>): string {
  const event = message.event
  const found = event && chosen(event)
  if (!event || !found) return message.text
  const [key, ...facts] = found
  if (facts.some((fact) => event[fact] === null || event[fact] === undefined)) return message.text
  // `n`: the count that the sentence names, which picks its plural form.
  return t(key, { ...event, n: facts.includes('limit') ? event.limit : event.days })
}
