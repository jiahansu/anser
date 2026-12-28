/** A system message in words (doc/architecture.md section 15): every type of `SYSTEM_EVENTS`, and every reason of a
    type that has several, from `MessageOut.event` in both languages; the stored text only where no sentence fits. */
import { describe, expect, it } from 'vitest'
import { EVENT_REASONS, SYSTEM_EVENTS, type SystemEvent } from '../../src/api/types.ts'
import { eventText } from '../../src/i18n/events.ts'
import { setLocale } from '../../src/i18n/index.ts'

/** What the agents got: stored, and sent beside the event. */
const STORED = 'English from the server.'
const NOTHING = { group: null, agent: null, old_name: null, lead: null, by: null, reason: null, limit: null, days: null }
const event = (type: SystemEvent['type'], facts: Partial<SystemEvent> = {}): SystemEvent => ({ type, ...NOTHING, group: 'API v2', ...facts })

const TAIL_ZH = '，已通知全群組。恢復之前 agent 不能互傳訊息，但仍可傳訊息給使用者。'
const TAIL_EN = ' The whole group was notified. Until it is resumed, agents cannot message each other, but they can still message users.'
/** Event, zh-TW, English. */
const CASES: [SystemEvent, string, string][] = [
  [event('joined', { agent: 'codex-1', by: 'lin' }), 'codex-1 已加入「API v2」（lin 核准）。', 'codex-1 joined “API v2” (approved by lin).'],
  [event('join_rejected'), '已拒絕加入「API v2」的申請。', 'The request to join “API v2” was rejected.'],
  [
    event('join_rejected', { reason: 'wrong_code' }),
    '加入「API v2」的申請已拒絕：在網頁上按下的確認碼不是 agent 畫面上的那一組。',
    'The request to join “API v2” was rejected: the code tapped on the web was not the one on the agent’s screen.',
  ],
  [event('join_expired'), '加入「API v2」的申請已逾期。', 'The request to join “API v2” has expired.'],
  [event('recognised', { group: null }), '已重新確認這個 agent，舊的金鑰已失效。', 'This agent was recognized again. Its old key no longer works.'],
  [event('left', { agent: 'codex-1' }), 'codex-1 已離開「API v2」。', 'codex-1 left “API v2”.'],
  [event('kicked', { agent: 'codex-1', by: 'lin', reason: 'kicked' }), 'codex-1 已被 lin 踢出「API v2」。', 'lin kicked codex-1 out of “API v2”.'],
  [event('kicked', { agent: 'codex-1', by: 'lin', reason: 'removed' }), 'lin 移除了 agent codex-1，它已不在「API v2」。', 'lin removed the agent codex-1, so it is no longer in “API v2”.'],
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
  [event('made_public', { group: null, by: 'lin', agent: 'codex-one' }), 'lin 把 codex-one 設為公用 agent。', 'lin made codex-one a public agent.'],
  [event('made_private', { group: null, by: 'lin', agent: 'codex-one' }), 'lin 取消了 codex-one 的公用。', 'lin made codex-one private again.'],
]
/** Every `reason` the server sends with a type: the table both sides hold, and a `join_rejected` without one. */
const REASONS: Partial<Record<SystemEvent['type'], readonly SystemEvent['reason'][]>> = { ...EVENT_REASONS, join_rejected: [...EVENT_REASONS.join_rejected, null] }

describe('a system message in words', () => {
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
      event('question_expired'),
    ]
    for (const item of lacking) expect([item, eventText({ text: STORED, event: item })]).toEqual([item, STORED])
  })
})
