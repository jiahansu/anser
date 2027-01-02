/** The operation log in English: the filter, a sentence for every action and each of its variants, and that both follow
    a switch of the language. The zh-TW wording is held by `lib.test.ts`. */
import { beforeEach, describe, expect, it } from 'vitest'
import { has, setLocale } from '../../src/i18n/index.ts'
import { ACTION_GROUPS, describeOp } from '../../src/lib/ops.ts'
import { op, person, sender, SYSTEM } from './samples.ts'

const one = { id: 'a', name: 'one', brand: 'codex' as const, look: null }
const wang = person('u-3', 'wang')
const CJK = /[\u3000-\u303F\u3400-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/
const offered = () => ACTION_GROUPS.flatMap(({ actions }) => Object.keys(actions))

beforeEach(() => setLocale('en'))

describe('the filter of the operation log in English', () => {
  it('names its headings and every action, none of them by its code', () => {
    expect(ACTION_GROUPS.map(({ label }) => label)).toEqual(['Membership', 'Groups', 'Questions', 'Files', 'Accounts', 'Always-on agents', 'Computers', 'Backup'])
    expect(ACTION_GROUPS.find(({ label }) => label === 'Files')!.actions).toEqual({ file_shared: 'File shared', file_downloaded: 'File downloaded', file_expired: 'File expired', file_deleted: 'File deleted' })
    expect(ACTION_GROUPS.find(({ label }) => label === 'Accounts')!.actions).toMatchObject({ connect_code_replaced: 'Connect code replaced', domain_added: 'Domain added', domain_removed: 'Domain removed' })
    // American spelling in what a person reads; the code keeps its own.
    expect(ACTION_GROUPS[0]!.actions).toMatchObject({ recognised: 'Recognized again', member_kicked: 'Kicked' })
    const labels = ACTION_GROUPS.flatMap(({ actions }) => Object.entries(actions))
    expect(labels.filter(([action, label]) => label === action || CJK.test(label) || !label.trim())).toEqual([])
    expect(new Set(labels.map(([, label]) => label)).size).toBe(labels.length)
  })

  it('has a label for every action in both languages', async () => {
    const actions = offered()
    expect(actions).toHaveLength(87)
    expect(actions.filter((action) => !has(`ops.action.${action}`))).toEqual([])
    await setLocale('zh-TW')
    expect(actions.filter((action) => !has(`ops.action.${action}`))).toEqual([])
  })

  it('follows a switch of the language, as a list that is drawn from it does', async () => {
    const group = ACTION_GROUPS[1]!
    expect([group.label, group.actions.group_paused]).toEqual(['Groups', 'Group paused'])
    await setLocale('zh-TW')
    expect([group.label, group.actions.group_paused]).toEqual(['群組', '暫停群組'])
  })
})

describe('the operation log in English', () => {
  it('has a sentence for every action it offers, whoever did it and whatever the row carries', () => {
    const actors = [undefined, sender({ name: 'two' }), SYSTEM]
    const details = [{}, { kind: 'create', group_name: 'New' }, { kind: 'recognise', reason: 'wrong_code' }, { reason: 'out' }, { reason: 'disabled', name: 'wang' }, { reason: 'lapsed', via: 'cli', domain: 'example.org', old_name: 'A', name: 'B', file_name: 'report.pdf' }]
    const wrong: string[] = []
    for (const action of offered())
      for (const actor of actors)
        for (const detail of details)
          for (const bare of [false, true]) {
            const row = op({ action, ...(actor ? { actor } : {}), detail, ...(bare ? { group: null } : { agent: one, user: wang }) })
            const line = describeOp(row)
            if (!line.trim() || CJK.test(line) || /[{}]|undefined|null/.test(line) || line.includes(action)) wrong.push(`${action}: ${line}`)
          }
    expect(wrong).toEqual([])
    expect(describeOp(op({ action: 'brand_new' }))).toBe('lin: brand_new')
  })

  it('words a request by its kind: to join, to create and join, to be recognized again', () => {
    const asked = (action: string, kind: string, more = {}) => describeOp(op({ action, agent: one, detail: { kind, ...more } }))
    expect(['join', 'create', 'recognise'].map((kind) => asked('join_requested', kind))).toEqual([
      'one asked to join “Group”',
      'one asked to create and join “Group”',
      'one asked to be recognized again',
    ])
    expect(['join', 'create', 'recognise'].map((kind) => asked('join_approved', kind))).toEqual([
      'lin approved one’s request to join “Group”',
      'lin approved one’s request to create and join “Group”',
      'lin approved one’s request to be recognized again',
    ])
    expect(['join', 'create', 'recognise'].map((kind) => asked('join_rejected', kind))).toEqual([
      'lin rejected one’s request to join “Group”',
      'lin rejected one’s request to create and join “Group”',
      'lin rejected one’s request to be recognized again',
    ])
    expect(['join', 'create', 'recognise'].map((kind) => asked('join_rejected', kind, { reason: 'wrong_code' }))).toEqual([
      'lin tapped a code that was not the one on one’s screen, so its request to join “Group” was rejected',
      'lin tapped a code that was not the one on one’s screen, so its request to create and join “Group” was rejected',
      'lin tapped a code that was not the one on one’s screen, so its request to be recognized again was rejected',
    ])
    expect(['join', 'create', 'recognise'].map((kind) => asked('join_expired', kind))).toEqual([
      'one’s request to join “Group” expired',
      'one’s request to create and join “Group” expired',
      'one’s request to be recognized again expired',
    ])
    expect(['join', 'create', 'recognise'].map((kind) => asked('join_withdrawn', kind))).toEqual([
      'one withdrew its request to join “Group”',
      'one withdrew its request to create and join “Group”',
      'one withdrew its request to be recognized again',
    ])
    // A group that does not exist yet is named by the request; a row without a kind is a plain join.
    expect(describeOp(op({ action: 'join_requested', group: null, agent: one, detail: { kind: 'create', group_name: 'New' } }))).toBe('one asked to create and join “New”')
    expect(describeOp(op({ action: 'join_approved', agent: one }))).toBe('lin approved one’s request to join “Group”')
    expect(describeOp(op({ action: 'recognised', group: null, agent: one }))).toBe('lin recognized one again; its old key no longer works')
  })

  it('words groups, leads, questions and keys, with the hub named as the system', () => {
    expect(describeOp(op({ action: 'group_paused', actor: SYSTEM, detail: { reason: 'limit' } }))).toBe('“Group” was paused automatically: its agents reached the limit of messages to each other within an hour')
    expect(describeOp(op({ action: 'group_paused' }))).toBe('lin paused “Group”')
    expect(describeOp(op({ action: 'group_renamed', detail: { old_name: 'A', name: 'B' } }))).toBe('lin renamed “A” to “B”')
    expect(describeOp(op({ action: 'lead_set', agent: one }))).toBe('lin made one the lead of “Group”')
    expect(['kicked', 'left', 'lapsed', 'offline', 'something_new'].map((reason) => describeOp(op({ action: 'lead_lost', actor: SYSTEM, agent: one, detail: { reason } })))).toEqual([
      '“Group” has no lead now: one was taken out of the group',
      '“Group” has no lead now: one left the group',
      '“Group” has no lead now: one had not connected for too long',
      '“Group” has no lead now: one was offline for too long',
      '“Group” has no lead now: one is gone',
    ])
    expect(describeOp(op({ action: 'question_answered', agent: one, detail: { via: 'cli' } }))).toBe('one’s question was answered in the CLI')
    expect(describeOp(op({ action: 'question_answered', agent: one, detail: { via: 'web' } }))).toBe('lin answered one’s question')
    expect(describeOp(op({ action: 'key_rotated', agent: one }))).toBe('lin replaced one’s key')
    expect(describeOp(op({ action: 'key_rotated', actor: sender({ name: 'one' }), agent: one }))).toBe('one has a new key')
    expect(describeOp(op({ action: 'agent_removed', group: null, agent: one }))).toBe('lin removed one: it left every group and its key no longer works')
    expect(describeOp(op({ action: 'agent_returned', group: null, agent: one }))).toBe('lin approved one again after it was removed: it is back in its earlier private chat, with a new key')
    expect(describeOp(op({ action: 'member_removed', agent: one }))).toBe('lin took one out of “Group”')
    expect(describeOp(op({ action: 'member_lapsed', actor: SYSTEM, agent: one }))).toBe('one was away too long and is no longer in “Group”')
    expect(describeOp(op({ action: 'member_kicked', agent: one }))).toBe('lin kicked one out of “Group”')
    expect(describeOp(op({ action: 'user_approved', actor: SYSTEM, group: null, user: wang }))).toBe('System approved wang’s account')
  })

  it('words who comes into a group and goes, and who sees and owns it', () => {
    expect(['group_made_public', 'group_made_private', 'person_invited', 'invitation_withdrawn'].map((action) => describeOp(op({ action })))).toEqual([
      'lin made “Group” public',
      'lin made “Group” private again',
      'lin invited somebody to “Group”',
      'lin canceled an invitation to “Group”',
    ])
    expect(describeOp(op({ action: 'group_made_private', actor: SYSTEM, detail: { reason: 'restored' } }))).toBe('“Group” is private again since a backup was restored')
    expect(describeOp(op({ action: 'invitation_expired', actor: SYSTEM }))).toBe('An invitation to “Group” expired')
    expect(['person_joined', 'person_removed', 'person_left'].map((action) => describeOp(op({ action, user: wang })))).toEqual(['lin let wang into “Group”', 'lin removed wang from “Group”', 'wang left “Group”'])
    expect(describeOp(op({ action: 'owner_set', user: wang, detail: { name: 'wang', reason: 'handed_over' } }))).toBe('lin handed “Group” over to wang')
    expect(describeOp(op({ action: 'owner_set', actor: SYSTEM, user: wang, detail: { name: 'wang', reason: 'disabled' } }))).toBe('wang is the owner of “Group” now: the account of the owner before was disabled')
    // Agents and requests go with their user: nobody kicked them.
    expect(describeOp(op({ action: 'member_kicked', actor: SYSTEM, agent: one, detail: { reason: 'out' } }))).toBe('one is no longer in “Group”: its user is not in the group anymore')
    expect(describeOp(op({ action: 'join_rejected', actor: SYSTEM, agent: one, detail: { kind: 'join', reason: 'out' } }))).toBe('one’s request to join “Group” was closed: its user is no longer in the group')
  })

  it('words what happens to a shared file, with its name in quotes', () => {
    const detail = { file_id: 'f-23456789', file_name: 'report.pdf' }
    const shared = { actor: sender({ name: 'one' }), agent: one, detail }
    expect(describeOp(op({ action: 'file_shared', ...shared }))).toBe('one shared the file “report.pdf” in “Group”')
    expect(describeOp(op({ action: 'file_shared', ...shared, group: null, user: person('u-1', 'lin') }))).toBe('one shared the file “report.pdf” with lin')
    expect(describeOp(op({ action: 'file_shared', ...shared, group: null }))).toBe('one shared the file “report.pdf”')
    expect(describeOp(op({ action: 'file_downloaded', agent: one, detail }))).toBe('lin downloaded the file “report.pdf” that one shared')
    expect(describeOp(op({ action: 'file_downloaded', actor: sender({ id: 'a-2', name: 'two' }), agent: one, detail }))).toBe('two downloaded the file “report.pdf” that one shared')
    expect(describeOp(op({ action: 'file_expired', actor: SYSTEM, agent: one, detail }))).toBe('The file “report.pdf” that one shared expired and was cleared')
    // From the web page: the row has the person who sent it and no agent; from a private chat no name of the file either.
    const theirs = { agent: null, user: person('u-1', 'lin') }
    expect(describeOp(op({ action: 'file_shared', ...shared, ...theirs }))).toBe('lin shared the file “report.pdf” in “Group”')
    expect(describeOp(op({ action: 'file_shared', group: null, ...theirs, detail: { file_id: 'f-23456789' } }))).toBe('lin shared the file “f-23456789”')
    expect(describeOp(op({ action: 'file_downloaded', actor: sender({ id: 'a-2', name: 'two' }), ...theirs, detail }))).toBe('two downloaded the file “report.pdf” that lin shared')
    expect(describeOp(op({ action: 'file_deleted', agent: one, detail: { file_id: 'f-23456789' } }))).toBe('lin deleted the file “f-23456789” that one shared')
  })

  it('words accounts and approved domains, an automatic approval apart from an admin\'s', () => {
    expect(describeOp(op({ action: 'domain_added', group: null, detail: { domain: 'tw.example.org' } }))).toBe('lin added the approved domain tw.example.org')
    expect(describeOp(op({ action: 'domain_removed', group: null, detail: { domain: 'tw.example.org' } }))).toBe('lin removed the approved domain tw.example.org')
    expect(describeOp(op({ action: 'domain_added', group: null }))).toBe('lin added an approved domain')
    expect(describeOp(op({ action: 'user_approved', actor: SYSTEM, group: null, user: wang, detail: { domain: 'example.org' } }))).toBe('wang’s account was approved automatically: example.org is an approved domain')
    expect(describeOp(op({ action: 'user_approved', group: null, user: wang, detail: { domain: 'example.org' } }))).toBe('lin approved wang’s account')
    expect(describeOp(op({ action: 'admin_granted', group: null, user: wang }))).toBe('lin made wang an admin')
    expect(describeOp(op({ action: 'user_requested', actor: SYSTEM, group: null, detail: { email: 'new@example.com' } }))).toBe('new@example.com asked for an account')
    expect(describeOp(op({ action: 'connect_code_replaced', group: null, user: person('u-1', 'lin') }))).toBe('lin replaced their connect code')
  })

  it('puts a name in as it is, whatever characters it holds, and stands in for one that is missing', () => {
    // Characters that are syntax inside a message of the catalogue are plain text in a value.
    const odd = 'a {b} | c@d'
    expect(describeOp(op({ action: 'group_created', group: { id: 'g-9', name: odd } }))).toBe(`lin created “${odd}”`)
    expect(describeOp(op({ action: 'file_shared', group: null, agent: { ...one, name: odd }, detail: { file_name: odd } }))).toBe(`${odd} shared the file “${odd}”`)
    expect(describeOp(op({ action: 'lead_set', group: null }))).toBe('lin made an agent the lead of “a group”')
    expect(describeOp(op({ action: 'user_disabled', group: null }))).toBe('lin disabled a user’s account')
    expect(describeOp(op({ action: 'file_deleted', agent: one }))).toBe('lin deleted the file “?” that one shared')
  })

  it('follows a switch of the language for the same row', async () => {
    const row = op({ action: 'member_added', agent: one })
    expect(describeOp(row)).toBe('lin added one to “Group”')
    await setLocale('zh-TW')
    expect(describeOp(row)).toBe('lin 把 one 加進「Group」')
  })
})
