/** Wording of operation log rows, in the page's language. Action names and `detail` keys: backend/app/services/oplog.py, and
    for the file rows `OpOut` in ../api/types.ts. An action this version does not know still shows, by its own name. */
import type { OpOut } from '../api/types.ts'
import { t, tCode, type MessageKey } from '../i18n/index.ts'
import { targetName, whenText } from './backup.ts'
import { faced, type Face } from './faces.ts'
import { errorOf } from './launch.ts'
import { wayName, wayOf } from './ways.ts'

/** A heading of the filter with its actions. Worded when read, so that a list drawn from it follows the language. */
const heading = (label: () => string, actions: readonly string[]) => ({
  get label() {
    return label()
  },
  get actions() {
    // Without a label of its own an action is offered by its name.
    return Object.fromEntries(actions.map((action) => [action, tCode('ops.action', action) ?? action]))
  },
})

export const ACTION_GROUPS: { label: string; actions: Record<string, string> }[] = [
  heading(
    () => t('ops.group.joins'),
    ['join_requested', 'join_approved', 'join_rejected', 'join_expired', 'join_withdrawn', 'invites_requested', 'invites_approved', 'invites_rejected', 'invites_expired', 'invites_withdrawn', 'member_invited', 'recognised', 'member_left', 'member_lapsed', 'member_kicked', 'agent_removed', 'agent_returned', 'alias_set', 'alias_removed', 'agent_icon_changed', 'agent_picture_set', 'agent_purpose_changed', 'member_added', 'member_removed', 'made_public', 'made_private'],
  ),
  heading(
    () => t('ops.group.groups'),
    ['group_created', 'group_renamed', 'group_icon_changed', 'group_picture_set', 'group_deleted', 'group_made_public', 'group_made_private', 'owner_set', 'person_invited', 'person_joined', 'person_removed', 'person_left', 'invitation_withdrawn', 'invitation_expired', 'group_paused', 'group_resumed', 'announcement_changed', 'announcement_removed', 'warning_dismissed', 'lead_set', 'lead_cleared', 'lead_lost'],
  ),
  heading(() => t('ops.group.questions'), ['question_asked', 'question_answered', 'question_withdrawn', 'question_closed', 'question_expired']),
  heading(() => t('ops.group.files'), ['file_shared', 'file_downloaded', 'file_expired', 'file_deleted']),
  heading(
    () => t('common.label.accounts'),
    ['signed_in', 'identity_added', 'connect_code_replaced', 'user_requested', 'user_added', 'user_withdrawn', 'user_approved', 'user_rejected', 'user_disabled', 'user_enabled', 'admin_granted', 'admin_revoked', 'domain_added', 'domain_removed'],
  ),
  heading(() => t('common.page.standing'), ['standing_created', 'standing_renamed', 'standing_disabled', 'standing_enabled', 'standing_taken_over', 'standing_sources', 'key_rotated']),
  heading(() => t('computer.tab'), ['launcher_paired', 'launcher_revoked', 'launch_asked', 'launch_opened', 'launch_failed', 'launch_closed']),
  heading(() => t('common.page.backup'), ['backup_on', 'backup_off', 'backup_changed', 'backup_asked']),
]

/** What a request asks for: `detail.kind` is `join`, `create` or `recognise`. Each is a sentence of its own. */
type Kind = 'join' | 'create' | 'recognise'
const REQUEST = {
  join_requested: { join: 'ops.text.join_requested.join', create: 'ops.text.join_requested.create', recognise: 'ops.text.join_requested.recognise' },
  join_approved: { join: 'ops.text.join_approved.join', create: 'ops.text.join_approved.create', recognise: 'ops.text.join_approved.recognise' },
  join_rejected: { join: 'ops.text.join_rejected.join', create: 'ops.text.join_rejected.create', recognise: 'ops.text.join_rejected.recognise' },
  join_wrong_code: { join: 'ops.text.join_wrong_code.join', create: 'ops.text.join_wrong_code.create', recognise: 'ops.text.join_wrong_code.recognise' },
  join_expired: { join: 'ops.text.join_expired.join', create: 'ops.text.join_expired.create', recognise: 'ops.text.join_expired.recognise' },
  join_withdrawn: { join: 'ops.text.join_withdrawn.join', create: 'ops.text.join_withdrawn.create', recognise: 'ops.text.join_withdrawn.recognise' },
} as const satisfies Record<string, Record<Kind, MessageKey>>
/** Why a group lost its lead: `detail.reason`. */
const LOST: Record<string, MessageKey> = {
  kicked: 'ops.text.lead_lost.kicked',
  left: 'ops.text.lead_lost.left',
  lapsed: 'ops.text.lead_lost.lapsed',
  offline: 'ops.text.lead_lost.offline',
}

/** One row per thing that was changed: `detail.change`. */
function backupChange(who: string, change: string, from: string, to: string): string {
  const when = change === 'when' ? whenText(to) : null
  if (when) return t('ops.text.backup_changed.when', { who, when })
  if (change === 'keep' && from && to) return t('ops.text.backup_changed.keep', { who, from, to })
  if (change === 'target' && from && to) return t('ops.text.backup_changed.target', { who, from: targetName(from), to: targetName(to) })
  return t('ops.text.backup_changed.other', { who })
}

/** Whoever did it has their face beside the row: `faces` gets the others, and nobody twice. */
export function describeOp(op: OpOut, faces?: Face[]): string {
  const text = (key: string) => (typeof op.detail[key] === 'string' ? (op.detail[key] as string) : '')
  const who = op.actor.type === 'system' ? t('common.label.system') : op.actor.name
  const agent = op.agent?.name || text('name') || t('ops.unnamed.agent')
  /** Those of a request. None: each of them is out of the group by now. */
  const names = text('names') || t('ops.unnamed.agent')
  /** The name of a group or a file stands in quotes in every sentence: what somebody chose cannot pass for the hub's own words. */
  const group = op.group?.name || text('group_name') || text('name') || t('ops.unnamed.group')
  const person = op.user && faced(op.user.name, op.user.id === op.actor.id ? null : op.user, faces)
  const user = person || text('email') || text('name') || t('ops.unnamed.user')
  const file = text('file_name') || text('file_id') || '?'
  /** Who shared the file: an agent, or a person from the web page. */
  const sharer = op.agent?.name || person || agent
  /** An approved e-mail domain, as the hub stores it. */
  const domain = text('domain')
  const kind: Kind = text('kind') === 'recognise' ? 'recognise' : text('kind') === 'create' ? 'create' : 'join'
  const request = (action: keyof typeof REQUEST) => t(REQUEST[action][kind], { who, agent, group })
  switch (op.action) {
    case 'join_requested':
    case 'join_approved':
    case 'join_expired':
    case 'join_withdrawn':
      return request(op.action)
    case 'join_rejected':
      if (text('reason') === 'out') return t('ops.text.join_rejected.out', { agent, group })
      return request(text('reason') === 'wrong_code' ? 'join_wrong_code' : 'join_rejected')
    case 'invites_requested':
      return t('ops.text.invites_requested', { agent, group, names })
    case 'invites_approved':
      return t('ops.text.invites_approved', { who, agent, group, names })
    case 'invites_rejected':
      return t('ops.text.invites_rejected', { who, agent, group, names })
    case 'invites_expired':
      return t('ops.text.invites_expired', { agent, group, names })
    case 'invites_withdrawn':
      return op.actor.type === 'system' ? t('ops.text.invites_withdrawn.other', { agent, group, names }) : t('ops.text.invites_withdrawn.user', { who, group, names })
    case 'member_invited':
      return t('ops.text.member_invited', { who, agent, group })
    // Who shared the file stands in `agent` or, for a person, in `user`; whoever did something with it is the actor.
    case 'file_shared':
      if (op.group) return t('ops.text.file_shared.group', { agent: sharer, file, group })
      // An agent's file in a private chat: the row's person is the one it went to.
      return op.agent && op.user ? t('ops.text.file_shared.user', { agent, file, user }) : t('ops.text.file_shared.other', { agent: sharer, file })
    case 'file_downloaded':
      return t('ops.text.file_downloaded', { who, agent: sharer, file })
    case 'file_expired':
      return t('ops.text.file_expired', { agent: sharer, file })
    case 'file_deleted':
      return t('ops.text.file_deleted', { who, agent: sharer, file })
    case 'recognised':
      return t('ops.text.recognised', { who, agent })
    case 'member_lapsed':
      return t('ops.text.member_lapsed', { agent, group })
    case 'agent_removed':
      return t('ops.text.agent_removed', { who, agent })
    case 'agent_returned':
      return t('ops.text.agent_returned', { who, agent })
    case 'alias_set':
      return t('ops.text.alias_set', { who, old: text('old_name') || agent, name: text('name') || agent })
    case 'alias_removed':
      return t('ops.text.alias_removed', { who, old: text('old_name') || agent, name: text('name') || agent })
    case 'agent_icon_changed':
      return t('ops.text.agent_icon_changed', { who, agent })
    case 'agent_picture_set':
      return t('ops.text.agent_picture_set', { who, agent })
    case 'agent_purpose_changed':
      return t('ops.text.agent_purpose_changed', { who, agent })
    case 'standing_taken_over':
      return t('ops.text.standing_taken_over', { who, agent })
    case 'standing_sources':
      return t('ops.text.standing_sources', { who, agent })
    case 'question_expired':
      return t('ops.text.question_expired', { agent })
    case 'member_added':
      return t('ops.text.member_added', { who, agent, group })
    case 'member_removed':
      return t('ops.text.member_removed', { who, agent, group })
    case 'made_public':
      return t('ops.text.made_public', { who, agent })
    case 'made_private':
      return t('ops.text.made_private', { who, agent })
    case 'member_left':
      return t('ops.text.member_left', { agent, group })
    case 'member_kicked':
      return text('reason') === 'out' ? t('ops.text.member_kicked.out', { agent, group }) : t('ops.text.member_kicked.other', { who, agent, group })
    case 'group_created':
      return t('ops.text.group_created', { who, group })
    case 'group_renamed':
      return t('ops.text.group_renamed', { who, old: text('old_name'), name: text('name') || (op.group ? op.group.name : t('ops.unnamed.group')) })
    case 'group_icon_changed':
      return t('ops.text.group_icon_changed', { who, group })
    case 'group_picture_set':
      return t('ops.text.group_picture_set', { who, group })
    case 'group_deleted':
      return t('ops.text.group_deleted', { who, group })
    case 'group_made_public':
      return t('ops.text.group_made_public', { who, group })
    case 'group_made_private':
      return text('reason') === 'restored' ? t('ops.text.group_made_private.restored', { group }) : t('ops.text.group_made_private.user', { who, group })
    case 'owner_set':
      return text('reason') === 'disabled' ? t('ops.text.owner_set.disabled', { group, user }) : t('ops.text.owner_set.handed_over', { who, group, user })
    case 'person_invited':
      return t('ops.text.person_invited', { who, group })
    case 'person_joined':
      return t('ops.text.person_joined', { who, group, user })
    case 'person_removed':
      return t('ops.text.person_removed', { who, group, user })
    case 'person_left':
      return t('ops.text.person_left', { group, user })
    case 'invitation_withdrawn':
      return t('ops.text.invitation_withdrawn', { who, group })
    case 'invitation_expired':
      return t('ops.text.invitation_expired', { group })
    case 'group_paused':
      return op.actor.type === 'user' ? t('ops.text.group_paused.user', { who, group }) : t('ops.text.group_paused.limit', { group })
    case 'group_resumed':
      return t('ops.text.group_resumed', { who, group })
    case 'announcement_changed':
      return t('ops.text.announcement_changed', { who, group })
    case 'announcement_removed':
      return t('ops.text.announcement_removed', { who, group })
    case 'warning_dismissed':
      return t('ops.text.warning_dismissed', { who, group })
    case 'lead_set':
      return t('ops.text.lead_set', { who, agent, group })
    case 'lead_cleared':
      return t('ops.text.lead_cleared', { who, group })
    case 'lead_lost':
      return t(LOST[text('reason')] ?? 'ops.text.lead_lost.other', { agent, group })
    case 'question_asked':
      return t('ops.text.question_asked', { agent })
    case 'question_answered':
      return text('via') === 'cli' ? t('ops.text.question_answered.cli', { agent }) : t('ops.text.question_answered.other', { who, agent })
    case 'question_withdrawn':
      return t('ops.text.question_withdrawn', { agent })
    case 'question_closed':
      return t('ops.text.question_closed', { agent })
    case 'signed_in':
      return t('ops.text.signed_in', { who })
    case 'identity_added':
      return t('ops.text.identity_added', { who, way: wayName(wayOf(text('method'))) })
    case 'connect_code_replaced':
      return t('ops.text.connect_code_replaced', { who })
    case 'user_requested':
      return t('ops.text.user_requested', { user })
    case 'user_added':
      return t('ops.text.user_added', { who, user })
    case 'user_withdrawn':
      return t('ops.text.user_withdrawn', { who, user })
    case 'user_approved':
      // No admin clicked: the address has an approved domain.
      return op.actor.type === 'system' && domain ? t('ops.text.user_approved.domain', { user, domain }) : t('ops.text.user_approved.other', { who, user })
    case 'user_rejected':
      return t('ops.text.user_rejected', { who, user })
    case 'user_disabled':
      return t('ops.text.user_disabled', { who, user })
    case 'user_enabled':
      return t('ops.text.user_enabled', { who, user })
    case 'admin_granted':
      return t('ops.text.admin_granted', { who, user })
    case 'admin_revoked':
      return t('ops.text.admin_revoked', { who, user })
    case 'domain_added':
      return domain ? t('ops.text.domain_added.named', { who, domain }) : t('ops.text.domain_added.other', { who })
    case 'domain_removed':
      return domain ? t('ops.text.domain_removed.named', { who, domain }) : t('ops.text.domain_removed.other', { who })
    case 'key_rotated':
      return op.actor.type === 'user' ? t('ops.text.key_rotated.user', { who, agent }) : t('ops.text.key_rotated.other', { agent })
    case 'standing_created':
      return t('ops.text.standing_created', { who, agent })
    case 'standing_renamed':
      return t('ops.text.standing_renamed', { who, old: text('old_name'), name: text('name') || agent })
    case 'standing_disabled':
      return t('ops.text.standing_disabled', { who, agent })
    case 'standing_enabled':
      return t('ops.text.standing_enabled', { who, agent })
    case 'launcher_paired':
      return t('ops.text.launcher_paired', { who, computer: text('name') })
    case 'launcher_revoked':
      return text('reason') === 'uninstalled' ? t('ops.text.launcher_revoked.uninstalled', { computer: text('name') }) : t('ops.text.launcher_revoked.user', { who, computer: text('name') })
    case 'launch_asked':
      return t('ops.text.launch_asked', { who, agent, computer: text('computer') })
    case 'launch_opened':
      return t('ops.text.launch_opened', { agent, computer: text('computer') })
    case 'launch_failed':
      return t('ops.text.launch_failed', { agent, computer: text('computer'), why: errorOf(text('error')) })
    case 'launch_closed':
      return t('ops.text.launch_closed', { agent, computer: text('computer') })
    case 'backup_on':
      return t('ops.text.backup_on', { who })
    case 'backup_off':
      return t('ops.text.backup_off', { who })
    case 'backup_changed':
      return backupChange(who, text('change'), text('from'), text('to'))
    case 'backup_asked':
      return t('ops.text.backup_asked', { who })
    default:
      return t('common.labelled', { label: who, value: op.action })
  }
}
