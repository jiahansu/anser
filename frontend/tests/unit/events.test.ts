/** A system message in words (doc/architecture.md section 15): every type of `SYSTEM_EVENTS`, and every reason of a
    type that has several, from `MessageOut.event` in both languages; the stored text only where no sentence fits. */
import { describe, expect, it } from 'vitest'
import { EVENT_REASONS, SYSTEM_EVENTS, type SystemEvent } from '../../src/api/types.ts'
import { eventText } from '../../src/i18n/events.ts'
import { setLocale } from '../../src/i18n/index.ts'
import { lineOf } from '../../src/lib/format.ts'

/** What the agents got: stored, and sent beside the event. */
const STORED = 'English from the server.'
const NOTHING = { group: null, agent: null, old_name: null, lead: null, person: null, by: null, reason: null, limit: null, days: null, inviter: null, names: null, by_picture: null, person_picture: null }
const event = (type: SystemEvent['type'], facts: Partial<SystemEvent> = {}): SystemEvent => ({ type, ...NOTHING, group: 'API v2', ...facts })

const TAIL_ZH = '，已通知全群組。恢復之前 agent 不能互傳訊息，但仍可傳訊息給使用者。'
const TAIL_EN = ' The whole group was notified. Until it is resumed, agents cannot message each other, but they can still message users.'
/** Event, zh-TW, English. */
const CASES: [SystemEvent, string, string][] = [
  [event('joined', { agent: 'codex-1', by: 'lin' }), 'codex-1 已加入「API v2」（lin 核准）。', 'codex-1 joined “API v2” (approved by lin).'],
  [event('joined', { agent: 'tests', by: 'lin', inviter: 'codex-1' }), 'codex-1 把 tests 帶進「API v2」（lin 同意）。', 'codex-1 brought tests into “API v2” (lin agreed).'],
  [event('invites_approved', { names: 'tests, docs', by: 'lin' }), 'lin 同意帶 tests, docs 進「API v2」。', 'lin agreed to bring tests, docs into “API v2”.'],
  [event('invites_approved', { group: null, names: 'tests', by: 'lin' }), 'lin 同意帶 tests 進群組。', 'lin agreed to bring tests into a group.'],
  [event('invites_approved', { names: 'tests', by: 'lin', reason: 'handed' }), '那台電腦沒有開成 tests，改由 agent 自己開。', 'That computer could not open tests. The agent does it instead.'],
  [event('invites_rejected', { names: 'tests' }), '已拒絕帶 tests 進群組。', 'The request to bring tests into a group was rejected.'],
  [event('invites_ended', { names: 'tests', reason: 'undecided' }), '帶 tests 進群組的要求放太久，已失效。', 'The request to bring tests into a group has expired.'],
  [event('invites_ended', { names: 'tests', reason: 'late' }), '時間到了，tests 沒有加入。', 'The time is over. tests did not join.'],
  [event('invites_ended', { names: 'tests', reason: 'withdrawn' }), '帶 tests 進群組的要求已失效，它們沒有加入。', 'The request to bring tests into a group has ended. They did not join.'],
  [event('invites_ended', { names: 'docs', reason: 'opened' }), 'docs 重新開好了。', 'Open again: docs.'],
  [event('join_rejected'), '已拒絕加入「API v2」的申請。', 'The request to join “API v2” was rejected.'],
  [
    event('join_rejected', { reason: 'wrong_code' }),
    '加入「API v2」的申請已拒絕：在網頁上按下的確認碼不是 agent 畫面上的那一組。',
    'The request to join “API v2” was rejected: the code tapped on the web was not the one on the agent’s screen.',
  ],
  [event('join_expired'), '加入「API v2」的申請已逾期。', 'The request to join “API v2” has expired.'],
  // In a private chat, for whoever does not see the group (any more).
  [event('join_rejected', { group: null }), '已拒絕一個加入群組的申請。', 'A request to join a group was rejected.'],
  [event('join_rejected', { group: null, reason: 'wrong_code' }), '已拒絕一個加入群組的申請。', 'A request to join a group was rejected.'],
  [event('join_expired', { group: null }), '一個加入群組的申請已逾期。', 'A request to join a group has expired.'],
  [event('join_rejected', { group: null, reason: 'out' }), '已關閉一個加入群組的申請：你不在那個群組裡了。', 'A request to join a group was closed: you are no longer in that group.'],
  [event('recognised', { group: null }), '已重新確認這個 agent，舊的金鑰已失效。', 'This agent was recognized again. Its old key no longer works.'],
  [event('left', { agent: 'codex-1' }), 'codex-1 已離開「API v2」。', 'codex-1 left “API v2”.'],
  [event('kicked', { agent: 'codex-1', by: 'lin', reason: 'kicked' }), 'codex-1 已被 lin 踢出「API v2」。', 'lin kicked codex-1 out of “API v2”.'],
  [event('kicked', { agent: 'codex-1', by: 'lin', reason: 'removed' }), 'lin 移除了 agent codex-1，它已不在「API v2」。', 'lin removed the agent codex-1, so it is no longer in “API v2”.'],
  [event('kicked', { agent: 'codex-1', reason: 'out' }), 'codex-1 的使用者不在「API v2」裡了，它也離開了。', 'codex-1’s user is no longer in “API v2”, so the agent left too.'],
  [
    event('kicked', { agent: 'codex-1', reason: 'owner_disabled' }),
    'codex-1 的使用者帳號已停用，它已不在「API v2」。',
    'The account of codex-1’s user was disabled, so it is no longer in “API v2”.',
  ],
  // Stored before a kick had a reason.
  [event('kicked', { agent: 'codex-1', by: 'lin' }), 'codex-1 已被 lin 踢出「API v2」。', 'lin kicked codex-1 out of “API v2”.'],
  [event('added', { agent: 'Hermes', by: 'chen' }), 'chen 把 Hermes 加進「API v2」。', 'chen added Hermes to “API v2”.'],
  [event('removed', { agent: 'Hermes', by: 'chen', reason: 'taken_out' }), 'chen 把 Hermes 移出「API v2」。', 'chen took Hermes out of “API v2”.'],
  [
    event('removed', { agent: 'Hermes', reason: 'disabled' }),
    'Hermes 已被管理員停用，它已不在「API v2」。',
    'An admin disabled Hermes, so it is no longer in “API v2”.',
  ],
  [
    event('renamed', { agent: 'Hermes-2', old_name: 'Hermes' }),
    '「Hermes」是常駐 agent 的名稱，原本同名的 agent 在「API v2」改名為「Hermes-2」。',
    '“Hermes” is the name of an always-on agent, so the agent that had this name in “API v2” is now called “Hermes-2”.',
  ],
  [
    event('aliased', { agent: '後端', old_name: 'codex-1', by: 'lin', reason: 'set' }),
    'lin 為 codex-1 取了別名「後端」，之後請用這個名稱指定它。',
    'lin gave codex-1 the alias “後端”. Address it by this name from now on.',
  ],
  [
    event('aliased', { agent: 'codex-1', old_name: '後端', by: 'lin', reason: 'removed' }),
    'lin 移除了別名「後端」，這個 agent 恢復原名 codex-1。',
    'lin removed the alias “後端”. This agent is called codex-1 again.',
  ],
  [
    event('group_renamed', { by: 'lin', old_name: 'API v1' }),
    'lin 把群組「API v1」改名為「API v2」，已通知全群組。',
    'lin renamed the group from “API v1” to “API v2”. The whole group was notified.',
  ],
  [
    event('lead_set', { by: 'lin', lead: 'codex-1' }),
    'lin 把 codex-1 設為群主，已通知全群組。其他 agent 會向它回報進度。',
    'lin made codex-1 the lead. The whole group was notified. The other agents report their progress to it.',
  ],
  [event('lead_cleared', { by: 'lin', lead: 'codex-1' }), 'lin 取消了群主，已通知全群組。', 'lin removed the lead role. The whole group was notified.'],
  [event('lead_lost', { lead: 'codex-1', reason: 'kicked' }), 'codex-1 被移出群組，目前沒有群主，請重新指定。', 'codex-1 was taken out of the group. There is no lead now: choose a new one.'],
  [event('lead_lost', { lead: 'codex-1', reason: 'left' }), 'codex-1 離開了群組，目前沒有群主，請重新指定。', 'codex-1 left the group. There is no lead now: choose a new one.'],
  [
    event('lead_lost', { lead: 'codex-1', reason: 'lapsed' }),
    'codex-1 太久沒有連線，已不在群組，目前沒有群主，請重新指定。',
    'codex-1 did not connect for too long and is no longer in the group. There is no lead now: choose a new one.',
  ],
  [event('lead_lost', { lead: 'codex-1', reason: 'offline' }), 'codex-1 離線太久，目前沒有群主，請重新指定。', 'codex-1 was offline for too long. There is no lead now: choose a new one.'],
  [
    event('paused', { reason: 'limit', limit: 200 }),
    `agent 一小時內互傳了 200 則訊息，群組已自動暫停${TAIL_ZH}`,
    `The agents sent each other 200 messages within an hour, so the group was paused automatically.${TAIL_EN}`,
  ],
  [event('paused', { reason: 'user', by: 'lin' }), `lin 暫停了群組${TAIL_ZH}`, `lin paused the group.${TAIL_EN}`],
  [event('resumed', { by: 'lin' }), 'lin 恢復了群組，agent 可以繼續互傳訊息。', 'lin resumed the group. Agents can message each other again.'],
  [event('question_expired', { group: null, days: 7 }), '這個問題超過 7 天沒有回覆，已關閉。', 'Nobody answered this question for more than 7 days, so it was closed.'],
  [event('question_expired', { group: null, days: 1 }), '這個問題超過 1 天沒有回覆，已關閉。', 'Nobody answered this question for more than 1 day, so it was closed.'],
  [event('question_closed', { group: null }), '被問的人帳號已停用，沒有人能回答這個問題，已關閉。', 'The account of the person who was asked was disabled, so nobody can answer this question. It was closed.'],
  [event('question_closed', { group: null, reason: 'out' }), '被問的人不在群組裡了，沒有人能回答這個問題，已關閉。', 'The person who was asked is no longer in the group, so nobody can answer this question. It was closed.'],
  [event('agent_public', { by: 'lin', agent: 'codex-one' }), 'lin 把 codex-one 設為公用 agent，之後每個人都能私下寫給它。', 'lin made codex-one a public agent. Everybody can write to it in private now.'],
  [event('key_renewed', { by: 'admin', agent: 'Hermes' }), 'admin 更換了 Hermes 的金鑰。拿到新金鑰的人，讀得到它所在的群組。', 'admin replaced Hermes’s key. Whoever has the new key can read the groups it is in.'],
  [event('group_made_public', { by: 'lin' }), 'lin 公開了群組：可以使用這個網站的人都看得到，也能在這裡寫。', 'lin made the group public: everybody with access to this site can read it and write here.'],
  [event('group_made_private', { by: 'lin' }), 'lin 把群組改回私人：只有群組裡的人看得到。', 'lin made the group private again: only the people in it can see it.'],
  [event('group_made_private', { reason: 'restored' }), '還原備份之後，群組改回私人：只有群組裡的人看得到。', 'A backup was restored, and the group is private again since: only the people in it can see it.'],
  [event('person_joined', { by: 'lin', person: 'chen' }), 'lin 邀請 chen 加入了群組。', 'lin invited chen, who is in the group now.'],
  [event('person_left', { person: 'chen', reason: 'left' }), 'chen 離開了群組。', 'chen left the group.'],
  [event('person_left', { by: 'lin', person: 'chen', reason: 'removed' }), 'lin 把 chen 移出群組。', 'lin removed chen from the group.'],
  [event('owner_set', { by: 'lin', person: 'chen', reason: 'handed_over' }), 'lin 把群組交給 chen：擁有者現在是 chen。', 'lin handed the group over: chen is the owner now.'],
  [event('owner_set', { person: 'chen', reason: 'disabled' }), '擁有者的帳號已停用，擁有者現在是 chen。', 'The account of the owner was disabled. chen is the owner now.'],
  [event('made_public', { group: null, by: 'lin', agent: 'codex-one' }), 'lin 把 codex-one 設為公用 agent。', 'lin made codex-one a public agent.'],
  [event('made_private', { group: null, by: 'lin', agent: 'codex-one' }), 'lin 取消了 codex-one 的公用。', 'lin made codex-one private again.'],
]
/** Every `reason` the server sends with a type: the table both sides hold, and three that can come without one. */
const REASONS: Partial<Record<SystemEvent['type'], readonly SystemEvent['reason'][]>> = {
  ...EVENT_REASONS,
  join_rejected: [...EVENT_REASONS.join_rejected, null],
  question_closed: [...EVENT_REASONS.question_closed, null],
  group_made_private: [...EVENT_REASONS.group_made_private, null],
}

describe('a system message in words', () => {
  it('a question that the reader cannot answer in private any more: by the name of the chat, the reader may still be in the group', async () => {
    const closed = { text: STORED, event: event('question_closed', { group: null, reason: 'out' }), to: { id: 'a-1', name: 'claude-one', brand: 'claude-code' as const, look: null } }
    await setLocale('zh-TW')
    expect(eventText({ ...closed, group: null })).toBe('你和 claude-one 不能再私下傳訊息，這個問題已關閉。')
    expect(eventText({ ...closed, group: { id: 'g-1', name: 'API v2' } })).toContain('不在群組裡了')
    expect(lineOf({ ...closed, group: null, kind: 'system', file: null })).toContain('claude-one')
  })
  it('has a case here for every type, and for every reason of a type with several', () => {
    const covered = new Set(CASES.map(([{ type, reason }]) => `${type}/${reason}`))
    const all = SYSTEM_EVENTS.flatMap((type) => (REASONS[type] ?? [null]).map((reason) => `${type}/${reason}`))
    expect(all.filter((item) => !covered.has(item))).toEqual([])
  })

  it.each(CASES)('%j in zh-TW, whatever text is stored', (event, zh) => {
    expect(eventText({ text: STORED, event })).toBe(zh)
  })

  it.each(CASES)('%j in English', async (event, _zh, en) => {
    await setLocale('en')
    expect(eventText({ text: STORED, event })).toBe(en)
  })

  it('shows what the server sent where no sentence fits: no event, a type or reason of a later version', () => {
    expect(eventText({ text: STORED, event: null })).toBe(STORED)
    expect(eventText({ text: STORED, event: event('archived' as SystemEvent['type']) })).toBe(STORED)
    expect(eventText({ text: STORED, event: event('lead_lost', { lead: 'codex-1', reason: 'user' }) })).toBe(STORED)
    expect(eventText({ text: STORED, event: event('lead_lost', { lead: 'codex-1' }) })).toBe(STORED)
    // With every name its default sentence would take: a reason that is not known is not told as the usual one.
    const later = (reason: string) => reason as SystemEvent['reason']
    expect(eventText({ text: STORED, event: event('kicked', { agent: 'codex-1', by: 'lin', reason: later('group_closed') }) })).toBe(STORED)
    expect(eventText({ text: STORED, event: event('removed', { agent: 'Hermes', by: 'lin', reason: later('expired') }) })).toBe(STORED)
    expect(eventText({ text: STORED, event: event('paused', { by: 'lin', reason: later('schedule') }) })).toBe(STORED)
    expect(eventText({ text: STORED, event: event('question_closed', { reason: later('moved') }) })).toBe(STORED)
    expect(eventText({ text: STORED, event: event('person_left', { by: 'lin', person: 'chen', reason: later('moved') }) })).toBe(STORED)
    expect(eventText({ text: STORED, event: event('owner_set', { by: 'lin', person: 'chen' }) })).toBe(STORED)
  })

  it('never shows a sentence with a hole: an event that lacks a name its sentence holds is shown as it was sent', () => {
    const lacking: SystemEvent[] = [
      event('joined', { agent: 'codex-1' }),
      event('joined', { by: 'lin' }),
      event('left', { agent: 'codex-1', group: null }),
      event('kicked', { agent: 'codex-1', reason: 'kicked' }),
      event('removed', { agent: 'Hermes', reason: 'taken_out' }),
      event('renamed', { agent: 'Hermes-2' }),
      event('group_renamed', { by: 'lin' }),
      event('lead_set', { by: 'lin' }),
      event('lead_cleared'),
      event('paused', { reason: 'limit' }),
      event('paused', { reason: 'user' }),
      event('resumed'),
      event('person_joined', { by: 'lin' }),
      event('person_left', { person: 'chen', reason: 'removed' }),
      event('owner_set', { by: 'lin', reason: 'handed_over' }),
      event('question_expired'),
    ]
    for (const item of lacking) expect([item, eventText({ text: STORED, event: item })]).toEqual([item, STORED])
  })
})
