/** Agents that are connected already join at once: from the group's details, and one's own from its own details. */
import type { Page } from '@playwright/test'
import { API, colleague, dialog, expect, info, main, offered, opened, openInfo, test } from './app.ts'
import { agentPath, endedAgent } from './screens/shared.ts'

const TITLE = '加入現有 agent'
const mine = (page: Page) => dialog(page).getByRole('region', { name: '你的 agent' })
const others = (page: Page) => dialog(page).getByRole('region', { name: '別人的公用 agent' })
const toast = (page: Page) => page.locator('ion-toast')
async function adding(page: Page): Promise<void> {
  await info(page).getByRole('button', { name: TITLE }).click()
  await opened(page, TITLE)
}

test.describe('from the group', () => {
  test.use({ me: 'chen@example.com' })

  test('one\'s own agents and public ones of others stand apart, the offline ones folded', async ({ page, mock, narrow }) => {
    await mock.do('setPublic', await colleague(mock), (await mock.agent('自製腳本')).id, true)
    await page.goto(`/g/${API}`)
    const pane = await openInfo(page, narrow)
    await adding(page)
    await expect(dialog(page)).toContainText('Agent 會馬上加入，不用核准，也讀得到以前的訊息。')
    // Who can answer first; where each one is, for sessions are often called alike. Not agy-前端, which is here already.
    await expect(mine(page).locator('> ul > li')).toHaveText([/自製腳本.*公用.*前端改版.*待命中/s, /claude-標註.*Claude Code，資料標註.*待命中/s, /gemini-翻譯.*資料標註、夜間回歸.*待命中/s, /opencode-重構/, /copilot-審查.*沒在等訊息/s])
    const old = mine(page).getByText('離線的，1 個')
    await expect(dialog(page).getByText('cursor-樣式')).toBeHidden()
    await old.click()
    await expect(dialog(page).getByText('cursor-樣式')).toBeVisible()
    await expect(others(page).getByRole('listitem')).toHaveText([/公用助理.*，lin.*待命中/s])
    await expect(others(page)).toContainText('它會收到通知，上面有你的名稱和 e-mail。')

    await mine(page).getByRole('button', { name: '加入 opencode-重構' }).click()
    await expect(toast(page)).toContainText('已把 opencode-重構 加進群組')
    await expect(dialog(page)).toHaveCount(0)
    const row = pane.getByRole('listitem').filter({ hasText: 'opencode-重構' })
    // Its own user let it in: it is kicked like every agent of theirs, not taken out.
    await expect(row).toBeVisible()
    expect(await offered(page, 'opencode-重構')).toContain('把 opencode-重構 踢出')
    await expect(row.locator('.tag', { hasText: '公用' })).toHaveCount(0)
    await adding(page)
    await expect(mine(page)).toBeVisible()
    await expect(dialog(page)).not.toContainText('opencode-重構')
  })

  test('a row stays where it is while agents come online and go, for a press adds at once', async ({ page, mock }) => {
    await page.goto(`/g/${API}/info`)
    await adding(page)
    const row = (name: string) => mine(page).getByRole('listitem').filter({ hasText: name })
    const names = ['自製腳本', 'claude-標註', 'gemini-翻譯', 'opencode-重構', 'copilot-審查']
    await expect(mine(page).getByRole('listitem').locator('strong')).toHaveText(names)
    await mock.do('setPresence', 'copilot-審查', 'listening')
    await mock.do('setPresence', '自製腳本', 'offline')
    await expect(row('copilot-審查')).toContainText('待命中')
    await expect(row('自製腳本')).toContainText('離線')
    await expect(mine(page).getByRole('listitem').locator('strong')).toHaveText(names)
  })

  test('the group goes meanwhile, deleted or out of sight: so does the dialog, and it does not come back by itself', async ({ page, mock }) => {
    const idOf = async (email: string) => (await mock.do<'userByEmail', { id: string }>('userByEmail', email)).id
    const [lin, chen, lab] = [await idOf('lin@example.com'), await idOf('chen@example.com'), (await mock.group('實驗沙盒')).id]
    await page.goto(`/g/${lab}/info`)
    await adding(page)
    await expect(mine(page)).toBeVisible()
    await mock.do('deleteGroup', lin, lab)
    await expect(dialog(page)).toHaveCount(0)
    await page.goto(`/g/${API}/info`)
    await adding(page)
    await expect(mine(page)).toBeVisible()
    await mock.do('removePerson', lin, API, chen)
    await expect(dialog(page)).toHaveCount(0)
    await mock.do('invite', lin, API, 'chen@example.com')
    await expect(info(page).getByRole('button', { name: TITLE })).toBeVisible()
    await expect(dialog(page)).toHaveCount(0)
  })

  test('nobody is offered an agent of somebody else that is not public', async ({ page, mock }) => {
    await page.goto(`/g/${(await mock.group('前端改版')).id}/info`)
    await adding(page)
    await expect(mine(page)).toBeVisible()
    for (const name of ['claude-後端', 'codex-測試', 'claude-文件']) await expect(dialog(page)).not.toContainText(name)
    const { id } = await mock.agent('codex-測試')
    expect((await page.request.post(`/api/groups/${(await mock.group('前端改版')).id}/members`, { data: { agent_id: id }, headers: { 'X-Anser': '1' } })).status()).toBe(409)
  })
})

test('with offline ones alone the list is open, also a session that is in no group any more', async ({ page, mock }) => {
  await mock.do('addMember', (await mock.user('lin@example.com')).id, API, (await mock.agent('公用助理')).id)
  await page.goto(`/g/${API}/info`)
  await adding(page)
  await expect(mine(page).getByText('離線的，2 個')).toBeVisible()
  await expect(mine(page).getByRole('listitem')).toHaveText([/agy-抽檢.*資料標註/s, /codex-舊版.*已離開所有群組/s])
  await mine(page).getByRole('button', { name: '加入 codex-舊版' }).click()
  await expect(info(page).locator('.who', { hasText: 'codex-舊版' })).toBeVisible()
})

test('nothing to add: that is said, and where to begin', async ({ page, mock }) => {
  await mock.do('addUser', 'wu@example.com', 'wu', 'active')
  await mock.signIn('wu@example.com')
  await mock.do('invite', (await mock.do<'userByEmail', { id: string }>('userByEmail', 'lin@example.com')).id, API, 'wu@example.com')
  await page.goto(`/g/${API}/info`)
  await adding(page)
  await expect(dialog(page)).toContainText('還沒有你能加入的 agent。請先連接一個。')
})

test.describe('from the agent', () => {
  test('its own user picks a group, and it is in at once', async ({ page, mock }) => {
    await page.goto(await agentPath('codex-測試', '/agents', '/info')(mock))
    await expect(info(page).getByRole('heading', { name: '2 個群組' })).toBeVisible()
    await info(page).getByRole('button', { name: '加入群組' }).click()
    await opened(page, '把 codex-測試 加進群組')
    // Every group that lin sees and it is not in.
    await expect(dialog(page).getByRole('listitem')).toHaveCount(4)
    for (const name of ['API v2 遷移', '夜間回歸']) await expect(dialog(page).getByRole('listitem').filter({ hasText: name })).toHaveCount(0)
    await expect(dialog(page).getByRole('listitem').filter({ hasText: '前端改版' })).toHaveText(/公開.*6 個 agent/s)
    await dialog(page).getByRole('button', { name: '加入 每週發版' }).click()
    await expect(toast(page)).toContainText('已把 codex-測試 加進「每週發版」')
    await expect(dialog(page)).toHaveCount(0)
    await expect(info(page).getByRole('heading', { name: '3 個群組' })).toBeVisible()
    await expect(info(page).getByRole('link', { name: /每週發版/ })).toBeVisible()
    await page.goto(`/g/${(await mock.group('每週發版')).id}`)
    await expect(main(page).locator('.system').filter({ hasText: 'lin 把 codex-測試 加進' })).toBeAttached()
  })

  test('a session that is out of every group comes back this way; a removed one does not', async ({ page, mock }) => {
    const id = await endedAgent(mock)
    await page.goto(`/agents/${id}/info`)
    await info(page).getByRole('button', { name: '加入群組' }).click()
    await opened(page)
    await dialog(page).getByRole('button', { name: '加入 實驗沙盒' }).click()
    await expect(info(page).getByRole('heading', { name: '1 個群組' })).toBeVisible()
    await mock.do('removeAgent', (await mock.user('lin@example.com')).id, id)
    await expect(info(page).getByRole('heading', { name: '已離開所有群組' })).toBeVisible()
    await expect(info(page).getByRole('button', { name: '加入群組' })).toHaveCount(0)
  })

  test('it is removed meanwhile: the dialog goes', async ({ page, mock }) => {
    await page.goto(await agentPath('codex-測試', '/agents', '/info')(mock))
    await info(page).getByRole('button', { name: '加入群組' }).click()
    await opened(page)
    await mock.do('removeAgent', (await mock.user('lin@example.com')).id, (await mock.agent('codex-測試')).id)
    await expect(dialog(page)).toHaveCount(0)
    await expect(info(page).getByRole('button', { name: '加入群組' })).toHaveCount(0)
  })

  test('the groups could not be read: that is said, not that there are none', async ({ page, mock }) => {
    await page.route('**/api/chats', (route) => route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: '' } } }))
    await page.goto(await agentPath('codex-測試', '/agents', '/info')(mock))
    await info(page).getByRole('button', { name: '加入群組' }).click()
    await opened(page)
    await expect(dialog(page).getByRole('alert')).toBeVisible()
    await expect(dialog(page)).not.toContainText('你還沒有群組')
    await page.unroute('**/api/chats')
    await dialog(page).getByRole('button', { name: '關閉' }).click()
    await expect(dialog(page)).toHaveCount(0)
    await info(page).getByRole('button', { name: '加入群組' }).click()
    await expect(dialog(page).getByRole('button', { name: '加入 每週發版' })).toBeVisible()
  })

  test('nobody but its own user has the button, an admin neither', async ({ page, mock }) => {
    for (const name of ['agy-前端', 'claude-標註']) {
      await page.goto(await agentPath(name, '/agents', '/info')(mock))
      await expect(info(page).getByText(name).first()).toBeVisible()
      await expect(info(page).getByRole('button', { name: '加入群組' })).toHaveCount(0)
    }
  })
})
