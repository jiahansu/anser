/** Where an agent runs, in its details: its computer's name for everybody; address and session for its own user and admins,
    folded; a colleague finds nothing about those there. */
import type { Page } from '@playwright/test'
import { announced, expect, info, main, test, type Mock } from './app.ts'

const fold = (page: Page) => info(page).locator('details')
const summary = (page: Page) => fold(page).locator('summary')
/** One of the two facts in it, by its label. */
const fact = (page: Page, label: string) => fold(page).locator('.fact').filter({ hasText: label })
/** The row of the computer's name, which stands open. */
const computer = (page: Page) => info(page).locator('.facts > div').filter({ hasText: '主機名稱' })
const visit = async (page: Page, mock: Mock, name: string) => page.goto(`/agents/${(await mock.agent(name)).id}/info`)

test('its own user opens it, copies what is copied, and finds the next agent closed', async ({ page, mock, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await visit(page, mock, 'claude-後端')
  await expect(computer(page)).toHaveText('主機名稱，由它的電腦回報，沒有查證lin-macbook-pro.local')
  await expect(computer(page).getByRole('button')).toHaveCount(0)
  await expect(summary(page)).toHaveText('連線資訊')
  await expect(info(page).getByText('203.0.113.24')).toBeHidden()
  // With the keyboard, too.
  await summary(page).focus()
  await page.keyboard.press('Enter')
  await expect(fold(page).locator('.fact > .tiny:first-child')).toHaveText(['連入 IP，最後一次呼叫的來源', 'Session ID'])
  await expect(fact(page, 'Session ID')).toContainText('3f6c1d2e-8a47-4b19-9e53-7c0d5a2b8f14')
  await expect(fact(page, 'Session ID')).toContainText('agent 自己填的，平台沒有查證。清除對話（/clear）之後，可能還是前一個對話的。要在別的地方接續這個對話，請先關掉它的終端機。')
  await expect(fold(page)).toContainText('只有你和管理員看得到。')
  for (const [name, value] of [['複製 Session ID', '3f6c1d2e-8a47-4b19-9e53-7c0d5a2b8f14'], ['複製 IP', '203.0.113.24']] as const) {
    await fold(page).getByRole('button', { name, exact: true }).click()
    await expect(announced(page)).toHaveText(name.replace('複製', '已複製'))
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(value)
  }

  // Another agent, on the same page.
  const { id } = await mock.agent('codex-測試')
  await page.evaluate((to) => {
    history.pushState(history.state, '', to)
    dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
  }, `/agents/${id}/info`)
  await expect(info(page)).toContainText('codex-測試')
  await expect(computer(page)).toContainText('build-01')
  await expect(fold(page)).not.toHaveAttribute('open')
})

test('opening it reads the agent again, and so does every minute after that', async ({ page, mock }) => {
  await page.clock.install()
  await visit(page, mock, 'codex-測試')
  await expect(summary(page)).toBeVisible()
  // No hint tells of a move.
  await mock.do('runsAt', 'codex-測試', { lastSource: '198.51.100.7' })
  await summary(page).click()
  await expect(fact(page, '連入 IP')).toContainText('198.51.100.7')
  await mock.do('runsAt', 'codex-測試', { lastSource: '2001:db8::7', session: null })
  await page.clock.runFor(61_000)
  await expect(fact(page, '連入 IP')).toContainText('2001:db8::7')
  await expect(fact(page, 'Session ID')).toContainText('不知道')
  await expect(fact(page, 'Session ID')).toContainText('平台還沒有可以顯示的 ID，它下一次呼叫時可能會有。')
})

test('what a computer calls itself is text', async ({ page, mock }) => {
  await mock.do('runsAt', 'codex-測試', { host: '<img src=x onerror=alert(1)>' })
  await visit(page, mock, 'codex-測試')
  await expect(computer(page)).toContainText('<img src=x onerror=alert(1)>')
  await expect(computer(page).locator('img')).toHaveCount(0)
})

test('an admin sees it of every agent; one without a session has a computer and an address', async ({ page, mock }) => {
  await visit(page, mock, 'agy-前端')
  await expect(computer(page)).toContainText('DESKTOP-9F3K2A1')
  await summary(page).click()
  await expect(fold(page)).toContainText('只有它的使用者和管理員看得到。')
  await visit(page, mock, '公用助理')
  await expect(computer(page)).toContainText('hermes-01')
  await summary(page).click()
  await expect(fact(page, 'Session ID')).toHaveCount(0)
  await expect(fact(page, '連入 IP')).toContainText('203.0.113.7')
})

test('its own user reads why there is no name', async ({ page, mock }) => {
  await mock.do('runsAt', 'codex-測試', { host: null })
  await visit(page, mock, 'codex-測試')
  await expect(computer(page)).toHaveText('主機名稱不知道 Agent 存金鑰檔時會回報。')
})

test('a removed agent keeps no session id', async ({ page, mock }) => {
  const [{ id }, lin] = [await mock.agent('codex-測試'), await mock.user('lin@example.com')]
  await mock.do('removeAgent', lin.id, id)
  await page.goto(`/agents/${id}/info`)
  await summary(page).click()
  await expect(fact(page, 'Session ID')).toContainText('這個 agent 已經被移除，平台不再保留。')
  await expect(computer(page)).toContainText('build-01')
})

test.describe('a colleague', () => {
  test.use({ me: 'chen@example.com' })
  test('reads the name of its computer, and not a word about the rest', async ({ page, mock }) => {
    const { id, owner } = await mock.agent('codex-測試')
    await mock.do('setPublic', owner.id, id, true)
    for (const [name, host] of [['claude-後端', 'lin-macbook-pro.local'], ['codex-測試', 'build-01'], ['公用助理', 'hermes-01']] as const) {
      // Of this agent: the page before may still get an answer, and takes its body along.
      const { id: shown } = await mock.agent(name)
      const answer = page.waitForResponse((response) => response.url().endsWith(`/api/agents/${shown}`))
      await page.goto(`/agents/${shown}/info`)
      expect((await (await answer).json()) as unknown).toMatchObject({ host_name: host, connection: null })
      await expect(computer(page)).toHaveText(`主機名稱，由它的電腦回報，沒有查證${host}`)
      await expect(fold(page)).toHaveCount(0)
      for (const word of ['連線資訊', 'Session ID', '連入 IP']) await expect(info(page)).not.toContainText(word)
    }
    // Nothing to say, no row.
    await mock.do('runsAt', 'codex-測試', { host: null })
    const again = page.waitForResponse((response) => response.url().endsWith(`/api/agents/${id}`))
    await visit(page, mock, 'codex-測試')
    await again
    await expect(info(page)).toContainText('公用 agent')
    await expect(info(page)).not.toContainText('主機名稱')
    // Of an agent of their own they see it.
    await visit(page, mock, 'agy-前端')
    await expect(summary(page)).toBeVisible()
  })
})

test('closed, it leaves "Remove this agent" in view, also with ten groups', async ({ page, mock }) => {
  const { width } = page.viewportSize()!
  test.skip(width !== 1440 && width !== 390, 'lower windows never had room for it')
  const agent = await mock.agent('codex-測試')
  for (let n = 1; n <= 8; n++) await mock.do('join', (await mock.do<'addGroup', { id: string }>('addGroup', `第 ${n} 個群組`)).id, agent)
  await visit(page, mock, 'codex-測試')
  await expect(info(page).getByRole('heading', { name: '10 個群組' })).toBeVisible()
  await expect(info(page).getByRole('button', { name: '移除這個 agent' })).toBeInViewport({ ratio: 1 })
  await summary(page).click()
  await expect(fold(page)).toContainText('只有你和管理員看得到。')
  // Nor does the reason why there is no name.
  await mock.do('runsAt', 'codex-測試', { host: null })
  await page.reload()
  await expect(computer(page)).toContainText('Agent 存金鑰檔時會回報。')
  await expect(info(page).getByRole('button', { name: '移除這個 agent' })).toBeInViewport({ ratio: 1 })
})

test('the card of a request names the address it came from, unless that is this network', async ({ page, mock }) => {
  await mock.do('requestJoin', 'codex-效能-2', 'codex', 'lin@example.com', 'API v2 遷移', '', 'R4T-9WX', false)
  // By IPv6 while the browser has IPv4: no warning, but not without a word either.
  await mock.do('requestJoin', 'claude-後端', 'claude-code', 'lin@example.com', '前端改版', '', 'B2B-2B2', null)
  await page.goto('/todo')
  const items = main(page).locator('.item')
  await expect(items.filter({ hasText: 'B2B-2B2' })).toContainText('無法比對它和你這個瀏覽器是不是在同一個網路。申請來自 2001:db8:1:2::7。')
  await expect(items.filter({ hasText: 'R4T-9WX' })).toContainText('這個申請可能不是你的。申請來自 198.51.100.23。')
  await expect(items.filter({ hasText: 'K7P-42M' })).not.toContainText('申請來自')
})
