/** Screens of the door and the to-do: sign-in, account states, requests, questions, agent data. Walked by `../screens.spec.ts`. */
import type { Page } from '@playwright/test'
import { API, expect, info, main, opened, tr, type Mock } from '../app.ts'
import { agentPath, endedAgent, whereItRuns, type Screen } from './shared.ts'

/** The agent whose row in the to-do opens the kick and the remove dialog. */
const OFFLINE = 'claude-文件'
/** A code of the seeded request that is not the agent's. */
const wrongCode = (page: Page) => main(page).getByRole('button', { name: 'R4W-9XD' })

/** What it is for: one that fills its line in every list, and a short one. */
const PURPOSE = '補測試，也看測試為什麼失敗；訂單 API 的改動先找它看過，再合併。資料庫遷移和部署不歸它管，請找別的 agent，急的時候直接寫給我。'
const meant: Screen['before'] = async (mock) => {
  for (const [name, purpose] of [['codex-測試', PURPOSE], ['claude-後端', '訂單 API']] as const) {
    const { id, owner } = await mock.agent(name)
    await mock.do('setPurpose', owner.id, id, purpose)
  }
}
const alias = (agent: string, name: string): Screen['before'] => async (mock) => mock.do('setAlias', (await mock.user('lin@example.com')).id, (await mock.agent(agent)).id, name)

/** An agent wants to bring in others, one of a long name. */
const wanted = (mock: Mock) => mock.do('askToInvite', 'codex-測試', 'API v2 遷移', ['測試', '說明文件-給前端和後端都看得懂的那一份', 'docs-review'], '補測試、改說明文件和看一次文件可以同時做，分給幾個 agent，今天就能完成。', ['Month-end', '月結-每個月的最後一天整理給大家看的那一份'])
const agreed = async (mock: Mock) => {
  await mock.do('decideInvite', (await mock.user('lin@example.com')).id, await wanted(mock), 'approve')
  await mock.do('comeInvited', '測試')
}
const numbered = (joined: boolean): Screen['before'] => async (mock, page) => {
  const lin = (await mock.user('lin@example.com')).id
  await alias('claude-後端', '後端')!(mock, page)
  await mock.do('setAlias', (await mock.user('chen@example.com')).id, (await mock.agent('opencode-重構')).id, '後端')
  const { id } = await mock.do<'requestJoin', { id: string }>('requestJoin', 'claude-後端', 'claude-code', 'lin@example.com', '前端改版', '', 'B2B-2B2')
  if (joined) await mock.do('decideJoin', lin, id, true, 'B2B-2B2')
}

/** Google beside Microsoft: an account with both ways, and one that Google does not vouch for. */
const both: Screen['before'] = async (mock) => {
  await mock.set({ options: { microsoft: true, google: true, dev: false }, google: { who: '', error: '', alive: true, sure: false } })
  await mock.do('signIn', 'lin@example.com', 'google')
  await mock.do('signIn', 'somebody.with.a.long.name@example.com', 'google')
}

export const screens: Screen[] = [
  { name: 'login', path: '/login', me: null },
  { name: 'login-failed', path: '/login?error=WRONG_TENANT', me: null },
  { name: 'login-expired', path: '/login?error=LOGIN_REQUIRED&next=%2Ftodo', me: null },
  { name: 'login-not-configured', path: '/login', me: null, before: (mock) => mock.set({ options: { microsoft: false, google: false, dev: false } }) },
  { name: 'login-both', path: '/login', me: null, before: both },
  { name: 'login-as-before', path: '/login?error=SIGN_IN_AS_BEFORE&by=google&way=microsoft', me: null, before: both },
  { name: 'users-both-ways', path: '/me/users', before: both },
  { name: 'profile-both-ways', path: '/me/profile', before: both },
  { name: 'todo-unconfirmed', path: '/todo', before: both, after: (page) => main(page).getByText(tr('users.unconfirmed')).scrollIntoViewIfNeeded() },
  { name: 'account-pending', path: '/', me: 'wang@example.com' },
  { name: 'account-rejected', path: '/', me: 'intern@example.com' },
  { name: 'account-disabled', path: '/', me: 'former@example.com' },
  { name: 'questions-settled', path: `/g/${API}`, before: async (mock) => {
    const first = await mock.do<'ask', { id: string }>('ask', 'codex-測試', 'API v2 遷移', '要重跑全部的合約測試嗎？')
    await mock.do('settleInCli', first.id, '只跑 refunds')
    const second = await mock.do<'ask', { id: string }>('ask', 'claude-後端', 'API v2 遷移', '舊欄位可以提前移除嗎？', ['可以', '不行'])
    await mock.do('settleInCli', second.id, null)
    const third = await mock.do<'ask', { id: string }>('ask', 'claude-後端', 'API v2 遷移', '遷移對照表要放在哪裡？')
    await mock.do('answer', (await mock.user('lin@example.com')).id, third.id, '放 docs/')
    await mock.do('ask', 'agy-前端', 'API v2 遷移', '結帳頁要一起改嗎？', ['要', '先不要'])
  } },
  { name: 'direct-info', path: agentPath('claude-後端', '/a', '/info') },
  { name: 'agent-info-public', path: agentPath('公用助理', '/agents', '/info') },
  { name: 'agent-info-ended', path: async (mock) => `/agents/${await endedAgent(mock)}/info` },
  { name: 'todo', path: '/todo' },
  { name: 'todo-end', path: '/todo', after: (page) => main(page).locator('.scroller').evaluate((el) => (el.scrollTop = el.scrollHeight)) },
  { name: 'todo-joins', path: '/todo', before: async (mock) => {
    await mock.do('requestJoin', 'codex-效能-2', 'codex', 'lin@example.com', 'API v2 遷移', '', 'R4T-9WX', false)
    await mock.do('requestJoin', 'claude-後端', 'claude-code', 'lin@example.com', null, '文件整理', 'B2B-2B2', null)
    await mock.do('requestRecognise', 'codex-測試', 'M3N-7QP')
  } },
  { name: 'todo-joins-end', path: '/todo', before: async (mock) => {
    await mock.do('requestJoin', 'codex-效能-2', 'codex', 'lin@example.com', 'API v2 遷移', '', 'R4T-9WX', false)
    await mock.do('requestRecognise', 'codex-測試', 'M3N-7QP')
  }, after: (page) => page.locator('.item[data-kind=recognise]').scrollIntoViewIfNeeded() },
  { name: 'todo-invites', path: '/todo', before: async (mock) => void (await wanted(mock)), after: (page) => page.locator('.item[data-kind=invites]').scrollIntoViewIfNeeded() },
  { name: 'todo-invites-agreed', path: '/todo', before: agreed, after: (page) => page.locator('.item[data-kind=invites]').scrollIntoViewIfNeeded() },
  { name: 'todo-invites-unread', path: '/todo', before: async (mock, page) => {
    await agreed(mock)
    await page.route('**/lines/*', (route) => route.abort())
  }, after: async (page) => {
    await expect(page.locator('.item[data-kind=invites]').getByRole('alert').first()).toBeVisible()
    await page.locator('.item[data-kind=invites]').scrollIntoViewIfNeeded()
  } },
  { name: 'todo-invites-over', path: '/todo', before: agreed, after: async (page, mock) => {
    await expect(page.locator('.item[data-kind=invites]')).toBeVisible()
    await mock.do('stopInvites', 'codex-測試', 'expired')
    await main(page).getByRole('button', { name: tr('todo.invites.gotItAria', { name: 'codex-測試' }) }).scrollIntoViewIfNeeded()
  } },
  { name: 'agent-info-invited', path: async (mock) => (await agreed(mock), `/agents/${(await mock.agent('測試')).id}/info`) },
  { name: 'todo-join-wrong-code', path: '/todo', after: async (page) => {
    await wrongCode(page).click()
    await expect(main(page).getByRole('alert')).toContainText(tr('todo.wrongCode.strong'))
  } },
  // The longest result line: what was let in, and what its terminal may ask now.
  { name: 'todo-recognised', path: '/todo', before: (mock) => mock.do('requestRecognise', 'claude-後端', 'M3N-7QP'), after: async (page) => {
    await main(page).getByRole('button', { name: 'M3N-7QP' }).click()
    await expect(main(page).getByRole('status').filter({ hasText: tr('todo.joins.goSave') })).toBeVisible()
  } },
  { name: 'todo-join-rejected', path: '/todo', after: async (page) => {
    await main(page).getByRole('button', { name: tr('todo.joins.rejectAria', { name: 'codex-效能' }) }).click()
    await expect(main(page).getByRole('link', { name: tr('todo.joins.strangerLink') })).toBeVisible()
  } },
  { name: 'todo-warnings', path: '/todo', before: (mock) => mock.do('setWarnings', [{ kind: 'backup_old', at: new Date(Date.now() - 40 * 3_600_000).toISOString() }, { kind: 'signin_secret', at: new Date(Date.now() + 9 * 86_400_000).toISOString() }]),
    after: (page) => page.getByRole('heading', { name: tr('todo.warnings.title') }).scrollIntoViewIfNeeded() },
  { name: 'todo-lead-offline', path: '/todo', before: (mock) => mock.do('setPresence', 'claude-後端', 'offline', 301), after: (page) => page.getByText(tr('groupInfo.lead.offline', { name: 'claude-後端' })).scrollIntoViewIfNeeded() },
  { name: 'todo-not-admin', path: '/todo', me: 'chen@example.com' },
  { name: 'todo-empty', path: '/todo', seed: 'empty' },
  { name: 'agent-info', path: agentPath('codex-測試', '/agents', '/info') },
  // The longest values there are, and every reason for a value that is not known.
  { name: 'agent-info-open', path: agentPath('claude-後端', '/agents', '/info'), before: (mock) => mock.do('runsAt', 'claude-後端', { host: 'ip-10-204-117-38.ap-northeast-1.compute.internal', lastSource: '2001:db8:85a3:8d3:1319:8a2e:370:7348' }), after: whereItRuns },
  { name: 'agent-info-unknown', path: agentPath('codex-測試', '/agents', '/info'), before: (mock) => mock.do('runsAt', 'codex-測試', { session: null, host: null }), after: whereItRuns },
  { name: 'agent-info-forgotten', path: agentPath('codex-測試', '/agents', '/info'), before: (mock) => mock.do('runsAt', 'codex-測試', { session: null, host: null, lastSource: null }), after: whereItRuns },
  { name: 'agent-info-of-another', path: agentPath('gemini-翻譯', '/agents', '/info'), after: whereItRuns },
  { name: 'agent-info-public-open', path: agentPath('公用助理', '/agents', '/info'), before: (mock) => mock.do('runsAt', '公用助理', { host: null }), after: whereItRuns },
  { name: 'agent-info-colleague', path: agentPath('codex-測試', '/agents', '/info'), me: 'chen@example.com' },
  { name: 'agent-info-colleague-unnamed', path: agentPath('codex-測試', '/agents', '/info'), me: 'chen@example.com', before: (mock) => mock.do('runsAt', 'codex-測試', { host: null }) },
  { name: 'agent-info-alias', path: agentPath('後端', '/agents', '/info'), before: alias('claude-後端', '後端') },
  { name: 'agents-alias', path: '/agents', before: alias('claude-後端', '後端') },
  { name: 'group-alias', path: `/g/${API}`, before: alias('claude-後端', '後端') },
  { name: 'group-info-alias', path: `/g/${API}/info`, before: alias('claude-後端', '後端') },
  { name: 'agent-info-purpose', path: agentPath('codex-測試', '/agents', '/info'), before: meant, typed: [PURPOSE] },
  { name: 'agent-info-purpose-colleague', path: agentPath('codex-測試', '/agents', '/info'), me: 'chen@example.com', before: meant, typed: [PURPOSE] },
  { name: 'agent-info-purpose-edit', path: agentPath('codex-測試', '/agents', '/info'), before: meant, typed: [PURPOSE], after: async (page) => {
    await page.getByRole('button', { name: tr('agentInfo.purpose.changeAria', { text: PURPOSE }) }).click()
    await info(page).getByRole('textbox', { name: tr('agentInfo.purpose.label') }).fill(PURPOSE.repeat(4))
    await expect(info(page)).toContainText(tr('errors.INVALID_INPUT.purpose'))
  } },
  { name: 'agents-purpose', path: '/agents', before: meant, typed: [PURPOSE, '訂單 API'] },
  { name: 'group-info-purpose', path: `/g/${API}/info`, before: meant, typed: [PURPOSE, '訂單 API'] },
  { name: 'agent-info-alias-edit', path: agentPath('codex-測試', '/agents', '/info'), after: async (page) => {
    await page.getByRole('button', { name: tr('agentInfo.alias.addAria', { name: 'codex-測試' }) }).click()
    await expect(info(page).getByRole('textbox', { name: tr('agentInfo.alias.label') })).toBeFocused()
  } },
  { name: 'agent-info-alias-taken', path: agentPath('後端', '/agents', '/info'), before: alias('claude-後端', '後端'), after: async (page) => {
    await page.getByRole('button', { name: tr('agentInfo.alias.changeAria', { name: '後端' }) }).click()
    await info(page).getByRole('textbox', { name: tr('agentInfo.alias.label') }).fill('codex-測試')
    await info(page).getByRole('button', { name: tr('common.action.save'), exact: true }).click()
    await expect(info(page)).toContainText(tr('errors.NAME_TAKEN.remove', { group: 'API v2 遷移', who: 'codex-測試' }))
  } },
  // Two of one alias: in the group that the second one joins it has a number.
  { name: 'todo-join-numbered', path: '/todo', before: numbered(false), after: (page) => page.locator('.item[data-kind=join]').last().scrollIntoViewIfNeeded() },
  { name: 'agent-info-numbered', path: agentPath('後端', '/agents', '/info'), before: numbered(true) },
  { name: 'agent-info-alias-numbered', path: agentPath('後端', '/agents', '/info'), before: numbered(true), after: async (page) => {
    await page.getByRole('button', { name: tr('agentInfo.alias.changeAria', { name: '後端' }) }).click()
    await info(page).getByRole('button', { name: tr('common.action.save'), exact: true }).click()
    await expect(info(page).getByRole('link', { name: tr('agentInfo.alias.holder', { name: '後端' }) })).toBeVisible()
  } },
  { name: 'dialog-remove-agent', path: '/todo', after: async (page) => {
    await page.getByRole('button', { name: tr('common.action.removeOne', { name: OFFLINE }) }).click()
    await opened(page, tr('removeAgent.title', { name: OFFLINE }))
  } },
  { name: 'dialog-kick', path: '/todo', after: async (page) => {
    await page.getByRole('button', { name: tr('common.action.kickOne', { name: OFFLINE }) }).click()
    await opened(page, tr('kick.title', { name: OFFLINE }))
  } },
]
