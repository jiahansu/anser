/** "@" in a group: the list of names, its keys, what is sent, where a name is marked, and who is told. */
import type { Browser, Page } from '@playwright/test'
import { API, bubble, composer, expect, list, main, type Mock, test } from './app.ts'
import { called, CALL } from './screens/mentions.ts'

const field = (page: Page) => main(page).getByLabel('訊息內容', { exact: true })
const names = (page: Page) => page.getByRole('listbox', { name: '可以提到的 agent 和使用者' })
const option = (page: Page, name: string | RegExp) => names(page).getByRole('option', { name })
const chosen = (page: Page) => names(page).getByRole('option', { selected: true })
const send = (page: Page) => composer(page).getByRole('button', { name: '廣播' }).click()
async function as(name: string, mock: Mock, browser: Browser, baseURL: string): Promise<Page> {
  const context = await browser.newContext({ baseURL, locale: 'zh-TW', viewport: { width: 1280, height: 800 } })
  await mock.enter(context, baseURL)
  await mock.signIn(`${name}@example.com`, context)
  return context.newPage()
}

test('the keys: down, up, Enter picks and sends nothing, Escape closes the list alone', async ({ page }) => {
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('請 @')
  await expect(names(page)).toBeVisible()
  await expect(field(page)).toBeFocused()
  const all = await names(page).getByRole('option').count()
  expect(all).toBeGreaterThan(3)
  // Oneself is not in it.
  await expect(option(page, /lin@example\.com/)).toHaveCount(0)
  await expect(field(page)).toHaveAttribute('aria-activedescendant', (await names(page).getByRole('option').first().getAttribute('id'))!)
  await field(page).press('ArrowDown')
  await expect(names(page).getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true')
  await field(page).press('ArrowUp')
  await field(page).press('ArrowUp')
  await expect(names(page).getByRole('option').nth(all - 1)).toHaveAttribute('aria-selected', 'true')

  await field(page).pressSequentially('chen')
  await expect(chosen(page)).toContainText('chen@example.com')
  await field(page).press('Enter')
  await expect(names(page)).toBeHidden()
  await expect(field(page)).toHaveValue('請 @chen ')
  await field(page).pressSequentially('看 @')
  await expect(names(page)).toBeVisible()
  await field(page).press('Escape')
  await expect(names(page)).toBeHidden()
  await field(page).pressSequentially('c')
  await expect(names(page)).toBeHidden()
  await expect(field(page)).toHaveValue('請 @chen 看 @c')
})

test('no list in an address, nor when nobody fits; then Enter sends', async ({ page, phone }) => {
  await page.goto(`/g/${API}`)
  for (const text of ['ann@example.com', 'https://example.com/@chen']) {
    await field(page).fill('')
    await field(page).pressSequentially(text)
    await expect(names(page)).toBeHidden()
  }
  await field(page).fill('')
  await field(page).pressSequentially('@zzz')
  await expect(names(page)).toBeHidden()
  if (phone) await send(page)
  else await field(page).press('Enter')
  await expect(bubble(page, '@zzz')).toBeVisible()
  await expect(bubble(page, '@zzz').locator('.name')).toHaveCount(0)
})

test('an input method at work keeps its keys', async ({ page, browserName, phone }) => {
  test.skip(browserName !== 'chromium' || phone, 'a composition is made through the protocol of Chromium')
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('@')
  await expect(names(page)).toBeVisible()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: 'ㄔㄣ', selectionStart: 2, selectionEnd: 2 })
  await expect(names(page)).toBeVisible()
  const sent: string[] = []
  page.on('request', (request) => request.method() === 'POST' && sent.push(request.url()))
  await field(page).dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true })
  await expect(names(page)).toBeVisible()
  await cdp.send('Input.insertText', { text: 'chen' })
  await expect(chosen(page)).toContainText('chen@example.com')
  expect(sent).toEqual([])

  // The word ends as it stood there in the making: nobody is called so, and the list goes.
  await field(page).fill('')
  await field(page).pressSequentially('@')
  await expect(names(page)).toBeVisible()
  await cdp.send('Input.imeSetComposition', { text: '大家', selectionStart: 2, selectionEnd: 2 })
  await expect(names(page)).toBeVisible()
  await cdp.send('Input.insertText', { text: '大家' })
  await expect(names(page)).toBeHidden()
  await field(page).press('Enter')
  await expect(bubble(page, '@大家')).toBeVisible()
})

test('one put in front of two of one name leaves both as they were', async ({ page, mock }) => {
  await called(mock, 'chen')
  const [chen, wu, agent] = await Promise.all([mock.user('chen@example.com'), mock.user('wu@example.com'), mock.agent('chen')])
  await page.goto(`/g/${API}`)
  for (const [typed, whose] of [['@che', /chen 你的 agent/], ['@che', /chen@example\.com/]] as const) {
    await field(page).pressSequentially(typed)
    await option(page, whose).click()
  }
  await expect(field(page)).toHaveValue('@chen @chen ')
  await field(page).press('Home')
  await field(page).pressSequentially('@wu@example.com')
  await option(page, /wu@example\.com/).click()
  await expect(field(page)).toHaveValue('@wu @chen @chen ')
  const request = page.waitForRequest((one) => one.method() === 'POST' && one.url().endsWith('/messages'))
  await send(page)
  expect((await request).postDataJSON().mentions).toEqual([wu!.id, agent.id, chen!.id])
})

test('closed with Escape in one message, the list opens in the next', async ({ page }) => {
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('@')
  await expect(names(page)).toBeVisible()
  await field(page).press('Escape')
  await field(page).pressSequentially('5 pm?')
  await send(page)
  await expect(field(page)).toHaveValue('')
  await field(page).pressSequentially('@')
  await expect(names(page)).toBeVisible()
})

test('a press picks; whose name is deleted again is not called; the list leaves the box free', async ({ page, mock, browser, baseURL }) => {
  await called(mock)
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('@')
  await expect(names(page)).toBeVisible()
  const [over, box] = [(await names(page).boundingBox())!, (await field(page).boundingBox())!]
  expect(over.y + over.height).toBeLessThanOrEqual(box.y)
  expect(over.y).toBeGreaterThanOrEqual(0)
  await option(page, /wu@example\.com/).click()
  await expect(field(page)).toBeFocused()
  await field(page).pressSequentially('and @che')
  await option(page, /chen@example\.com/).click()
  await expect(field(page)).toHaveValue('@wu and @chen ')
  await field(page).fill('@chen 交給你')
  const request = page.waitForRequest((one) => one.method() === 'POST' && one.url().endsWith('/messages'))
  await send(page)
  const { id } = await mock.user('chen@example.com')
  expect((await request).postDataJSON()).toMatchObject({ text: '@chen 交給你', mentions: [id] })
  const mark = bubble(page, '交給你').locator('.name')
  await expect(mark).toHaveText('@chen')
  await expect(mark).toHaveJSProperty('tagName', 'SPAN')

  const other = await as('chen', mock, browser, baseURL!)
  await other.goto('/chats')
  const entry = list(other).getByRole('link', { name: /^API v2/ })
  await expect(entry.getByText('有人提到你')).toBeVisible()
  await entry.click()
  await expect(bubble(other, '交給你').locator('mark.name')).toHaveText('@chen')
  await expect(list(other).getByText('有人提到你')).toHaveCount(0)
  await other.goto('/chats')
  await expect(list(other).getByText('有人提到你')).toHaveCount(0)
  await other.context().close()
})

test('marks in a name are letters, and copied it is plain text', async ({ page, mock }) => {
  await called(mock, 'codex *beta* `2`')
  await page.goto(`/g/${API}`)
  const mine = bubble(page, CALL)
  await expect(mine.locator('mark.name')).toHaveText('@lin')
  await expect(mine.locator('em, strong').filter({ hasText: 'beta' })).toHaveCount(0)
  await expect(mine.locator('span.name')).toHaveText('@codex *beta* `2`')
})

test('not in a private chat', async ({ page, mock }) => {
  const { id } = await mock.user('chen@example.com')
  await mock.do('signIn', 'chen@example.com')
  await page.goto(`/p/${id}`)
  await field(page).pressSequentially('@')
  await expect(names(page)).toHaveCount(0)
})
