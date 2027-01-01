/** The shell in English (doc/architecture.md section 15): start-up, the two menus, titles, and what the wording core says
    about refusals, system messages, dates and counts. The English texts are quoted: this spec is the proof of them, as
    the zh-TW specs are of theirs. Names of groups and agents stay as the scene has them. */
import type { Page } from '@playwright/test'
import { announced, API, chooseLanguage, expect, list, main, stopClock, test } from '../app.ts'

const rail = (page: Page) => page.getByRole('navigation', { name: 'Main menu' })

test.describe('nobody is signed in', () => {
  test.use({ me: null })

  test('a slow first answer is no error, and an unreachable server can be retried', async ({ page, mock }) => {
    let answer = () => {}
    await page.route('**/api/me', async (route) => {
      await new Promise<void>((resolve) => (answer = resolve))
      await route.fallback()
    })
    await mock.set({ down: true })
    await stopClock(page)
    await page.goto('/todo')
    await expect(page.getByRole('heading', { name: 'Anser' })).toBeVisible()
    await expect(page.getByRole('status')).toHaveText('Connecting…')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page).toHaveTitle('Anser')
    answer()
    await expect(page.getByRole('alert')).toHaveText('Cannot reach the server. Retrying automatically. If this goes on, check your network.')
    await page.unroute('**/api/me')
    await mock.set({ down: false })
    await page.getByRole('button', { name: 'Try again' }).click()
    // The sign-in page: the title is the router's.
    await expect(page).toHaveTitle('Sign in | Anser')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Anser')
    await expect(page.getByRole('alert')).toHaveCount(0)
  })
})

test('the main menu and the titles are English, the count with them', async ({ page, mock, phone }) => {
  await page.goto('/chats')
  // The bar of a phone has no room for these three: they are in the account menu.
  await expect(rail(page).getByRole('link')).toHaveCount(phone ? 5 : 8)
  for (const name of ['Log', 'Help', 'About']) await expect(rail(page).getByRole('link', { name, exact: true })).toBeVisible({ visible: !phone })
  for (const name of ['Chats', 'People', 'Agents', 'Account']) await expect(rail(page).getByRole('link', { name, exact: true })).toBeVisible()
  // The number is seen, the sentence around it is heard.
  await expect(rail(page).getByRole('link', { name: /^To-do\s*, 7 waiting$/ })).toBeVisible()
  await expect(rail(page).locator('.count')).toHaveText('7')
  await expect(rail(page).getByRole('link', { name: 'Chats', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page).toHaveTitle('(7) Chats | Anser')
  if (!phone) await expect(main(page)).toHaveText('Pick a chat from the list, or create a new group.')

  await rail(page).getByRole('link', { name: 'Agents', exact: true }).click()
  await expect(page).toHaveTitle('(7) Agents | Anser')
  if (!phone) await expect(main(page)).toHaveText('Pick an agent from the list to see its messages in the groups you can see.')
  await rail(page).getByRole('link', { name: 'People', exact: true }).click()
  await expect(page).toHaveTitle('(7) People | Anser')
  if (!phone) await expect(main(page)).toHaveText('Pick a person to write to in private.')
  if (phone) await rail(page).getByRole('link', { name: 'Account', exact: true }).click()
  await (phone ? list(page) : rail(page)).getByRole('link', { name: phone ? 'Activity log' : 'Log', exact: true }).click()
  await expect(page).toHaveTitle('(7) Activity log | Anser')
  if (phone) await main(page).getByRole('button', { name: 'Back' }).click()
  await rail(page).getByRole('link', { name: /^To-do/ }).click()
  await expect(page).toHaveTitle('(7) To-do | Anser')

  // A page about one group or agent is called by its name.
  await page.goto(`/g/${API}`)
  await expect(page).toHaveTitle('(7) API v2 遷移 | Anser')
  await page.goto(`/agents/${(await mock.agent('codex-測試')).id}`)
  await expect(page).toHaveTitle('(7) All of codex-測試’s messages | Anser')
  await page.goto('/search')
  await expect(page).toHaveTitle('(7) Search messages | Anser')

  // One more thing to do is said aloud, with its number.
  await page.goto('/me')
  await expect(page).toHaveTitle('(7) Account | Anser')
  if (!phone) await expect(main(page)).toHaveText('Pick an item from the menu.')
  await mock.do('ask', 'claude-後端', null, '可以重啟測試資料庫嗎？')
  await expect(page).toHaveTitle(/^\(8\) /)
  await expect(announced(page)).toHaveText('The to-do list now has 8 items')
  await expect(rail(page).getByRole('link', { name: /^To-do\s*, 8 waiting$/ })).toBeVisible()
})

test('the account menu names its pages, more of them for an admin, and a failed sign-out is said in the language in use', async ({ page, phone }) => {
  // Where there is room, the menu stands beside the profile page.
  await page.goto(phone ? '/me' : '/me/profile')
  const menu = page.getByRole('region', { name: 'Account menu' })
  await expect(menu.getByRole('heading', { name: 'Account', exact: true })).toBeVisible()
  await expect(menu.getByRole('listitem')).toHaveText(['Profile', 'Connect an agent', 'Activity log', 'Help', 'About', 'Users', 'Always-on agents', 'Backup'])

  await page.route('**/api/auth/logout', (route) => route.fulfill({ status: 503, headers: { 'Retry-After': '10' }, json: { error: { code: 'UNAVAILABLE', message: 'The hub cannot be reached for a moment.' } } }))
  await menu.getByRole('button', { name: 'Sign out' }).click()
  // From the page's own catalogue, not the sentence that came with the refusal.
  await expect(menu.getByRole('alert')).toHaveText('The service is temporarily unavailable. Try again later.')
  if (phone) return
  // The profile page beside the menu holds the switch: the line that is on the screen follows it.
  await chooseLanguage(page, '繁體中文')
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-Hant-TW')
  await expect(page.getByRole('region', { name: '帳號選單' }).getByRole('alert')).toHaveText('服務暫時無法使用，請稍後再試。')
  await expect(page).toHaveTitle('(7) 個人資料 | 雁書')
})

test.describe('somebody who is no admin', () => {
  test.use({ me: 'chen@example.com' })
  test('finds five pages in the account menu', async ({ page }) => {
    await page.goto('/me')
    await expect(page.getByRole('region', { name: 'Account menu' }).getByRole('listitem')).toHaveText(['Profile', 'Connect an agent', 'Activity log', 'Help', 'About'])
  })
})

test('a page that is not there says so and leads back', async ({ page }) => {
  await page.goto('/no/such/page')
  await expect(main(page).getByRole('heading', { name: 'Page not found' })).toBeVisible()
  await expect(main(page)).toContainText('The address may be mistyped, or this page no longer exists.')
  await expect(page).toHaveTitle('(7) Page not found | Anser')
  await main(page).getByRole('link', { name: 'Go to chats' }).click()
  await expect(page).toHaveURL(/\/chats$/)
})

test('the chat list words senders, system messages, dates and empty groups in English', async ({ page, mock }) => {
  await page.goto('/chats')
  const entry = (name: string) => list(page).getByRole('link').filter({ has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) })
  // A sender before what was written; a system message from its event, not from the text that came with it.
  await expect(entry('前端改版')).toContainText('chen: 先合併間距的修改')
  await expect(entry('每週發版')).toContainText('claude-文件 was offline for too long. There is no lead now: choose a new one.')
  await expect(entry('夜間回歸')).toContainText('The agents sent each other 200 messages within an hour, so the group was paused automatically.')
  await expect(entry('實驗沙盒')).toContainText('No agents yet')
  // 84 minutes old: the time, or the word when midnight lies between (the word itself: format.en.test.ts).
  await expect(entry('夜間回歸').locator('.tiny.sub')).toHaveText(/^(Yesterday|\d{2}:\d{2})$/)
  // Older than a week: month and day, no year while it is this one.
  await expect(entry('codex-舊版').locator('.tiny.sub')).toHaveText(/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}(, \d{4})?$/)
  // What I wrote is mine in English too, and the to-do entry says what waits first.
  await page.request.post(`/api/groups/${API}/messages`, { data: { text: '明天再部署。' }, headers: { 'X-Anser': '1' } })
  await expect(entry('API v2 遷移')).toContainText('You: 明天再部署。')
  await expect(list(page).getByRole('link').first()).toContainText('codex-效能 wants to join “API v2 遷移”')
  await mock.do('say', 'agy-前端', { group: '前端改版' }, '間距也合併了。')
  await expect(entry('前端改版')).toContainText('agy-前端: 間距也合併了。')
})

test('new messages in the open conversation are spoken in English', async ({ page, mock }) => {
  await page.goto(`/g/${API}`)
  await expect(main(page).getByRole('heading', { name: 'API v2 遷移' })).toBeVisible()
  await mock.do('say', 'agy-前端', { group: 'API v2 遷移' }, '結帳頁已改用整數。')
  await expect(announced(page)).toContainText('agy-前端: 結帳頁已改用整數。')
})

test('a lost connection is told while the page reconnects', async ({ page, mock }) => {
  await page.goto('/chats')
  await expect(rail(page)).toBeVisible()
  await mock.set({ down: true })
  await mock.do('dropStreams')
  await expect(page.getByRole('status').filter({ hasText: 'Connection lost. Reconnecting. What you see may be out of date.' })).toBeVisible()
  await mock.set({ down: false })
  await expect(page.getByText('Connection lost')).toHaveCount(0, { timeout: 10_000 })
})

test('a sixth tab of one account is told in English why it does not update', async ({ page, context }) => {
  // Five streams per user: one more is refused, and "reconnecting" would never come true.
  const tabs = await Promise.all(Array.from({ length: 5 }, () => context.newPage()))
  for (const tab of tabs) {
    // Its stream first: the question below takes a place too, and a tab that finds none waits longer each time.
    const stream = tab.waitForResponse((response) => response.url().endsWith('/api/events') && response.ok())
    await tab.goto('/me')
    await stream
    await expect(tab.getByRole('region', { name: 'Account menu' })).toBeVisible()
  }
  await expect.poll(async () => (await page.request.get('/api/events', { timeout: 2000 }).catch(() => null))?.status()).toBe(429)
  await page.goto('/chats')
  await expect(page.getByRole('status').filter({ hasText: 'This account has too many tabs open, so this one will not update by itself for now. Close the tabs you do not need and it will catch up.' })).toBeVisible()
  await expect(page.getByText('Connection lost')).toHaveCount(0)
  await Promise.all(tabs.map((tab) => tab.close()))
  await expect(page.getByText('too many tabs open')).toHaveCount(0, { timeout: 10_000 })
})

test('notices outside the page are English: what waits, never a code', async ({ page, mock }) => {
  await page.addInitScript(() => {
    const raised: { title: string; body?: string }[] = []
    class Fake {
      static permission: NotificationPermission = 'granted'
      static requestPermission = async () => 'granted' as const
      onclick: (() => void) | null = null
      constructor(title: string, options: NotificationOptions = {}) {
        raised.push({ title, body: options.body })
      }
      close(): void {}
    }
    Object.assign(window, { raised, Notification: Fake })
    // The user's choice on this device, made earlier; and nobody looks at the page.
    localStorage.setItem('anser.notify', '1')
    document.hasFocus = () => false
  })
  await page.goto('/chats')
  await expect(rail(page)).toBeVisible()
  await expect(page).toHaveTitle(/^\(7\) /)
  await mock.do('ask', 'codex-測試', null, '要先跑哪一組？')
  await mock.do('requestJoin', 'gemini-文件', 'gemini', 'lin@example.com', null, '文件整理', 'W8W-8W8')
  await mock.do('pause', API, null)
  const raised = async () => (await page.evaluate(() => (window as unknown as { raised: { title: string; body?: string }[] }).raised)).sort((a, b) => a.title.localeCompare(b.title, 'en'))
  await expect.poll(raised).toEqual(
    [
      { title: 'codex-測試 asks you', body: '要先跑哪一組？' },
      { title: 'An agent is waiting for your approval', body: 'gemini-文件 wants to create and join “文件整理”' },
      { title: '“API v2 遷移” is paused', body: 'Group paused automatically: its agents reached the hourly limit of messages to each other. Somebody has to confirm before it resumes.' },
    ].sort((a, b) => a.title.localeCompare(b.title, 'en')),
  )
})
