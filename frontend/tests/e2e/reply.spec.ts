/** A reply to one certain message: what is answered stands over the message box, then above the message that was sent. */
import type { Page } from '@playwright/test'
import type { MessagePage } from '../../src/api/types.ts'
import { API, bubble, composer, expect, main, messageMenu, type Mock, settled, test } from './app.ts'
import { choose, plain } from './attached.ts'

const REPORT = '合約測試：41 項通過，2 項失敗，都在 refunds。'
const PERSON = '今天 17:00 前先不要部署到正式環境。'
const box = (page: Page) => composer(page).getByLabel('訊息內容')
const to = (page: Page) => composer(page).getByLabel('傳給')
const line = (page: Page) => composer(page).locator('.reply')
const send = (page: Page) => composer(page).locator('button.send')
const chosen = (page: Page) => to(page).evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]!.text)
const newest = async (mock: Mock, path = `/api/groups/${API}/messages`) => ((await (await mock.get(path)).json()) as MessagePage).items[0]!
async function reply(page: Page, text: string, phone: boolean): Promise<void> {
  await (await messageMenu(page, bubble(page, text).first(), phone)).getByRole('menuitem', { name: '回覆', exact: true }).click()
  await expect(line(page)).toBeVisible()
  await expect(box(page)).toBeFocused()
}

test.beforeEach(async ({ page }) => {
  await page.goto(`/g/${API}`)
  await settled(page)
})

test('to an agent: it goes to that agent alone, and afterwards the box is for everyone again', async ({ page, mock, phone }) => {
  const everyone = await chosen(page)
  await reply(page, REPORT, phone)
  await expect(line(page)).toHaveText(`回覆 codex-測試：${REPORT}`)
  expect(await chosen(page)).toBe('只傳給 codex-測試')
  await box(page).fill('先跳過 refunds。')
  await send(page).click()
  await expect(line(page)).toHaveCount(0)
  await expect(box(page)).toHaveValue('')
  expect(await chosen(page)).toBe(everyone)
  const sent = await newest(mock)
  expect([sent.text, sent.to?.name, sent.reply_to?.text, sent.reply_to?.sender.name]).toEqual(['先跳過 refunds。', 'codex-測試', REPORT, 'codex-測試'])

  const quote = bubble(page, '先跳過 refunds。').getByRole('button', { name: /^回覆的訊息：/ })
  await expect(quote).toContainText('codex-測試')
  await expect(quote).toContainText(REPORT)
  await quote.click()
  // The original, not the reply that quotes it.
  await expect(main(page).locator('.item.found')).toHaveAttribute('data-id', sent.reply_to!.id)
  await expect(bubble(page, REPORT).first()).toBeInViewport()
})

test('the cross and Escape give it up: what was written stays, whom it is for is as before', async ({ page, phone }) => {
  const everyone = await chosen(page)
  await box(page).fill('half a sentence')
  await reply(page, REPORT, phone)
  await expect(box(page)).toHaveValue('half a sentence')
  await line(page).getByRole('button', { name: '取消回覆' }).click()
  await expect(line(page)).toHaveCount(0)
  expect([await chosen(page), await box(page).inputValue()]).toEqual([everyone, 'half a sentence'])

  await reply(page, REPORT, phone)
  await page.keyboard.press('Escape')
  await expect(line(page)).toHaveCount(0)
  await expect(box(page)).toBeFocused()
  expect([await chosen(page), await box(page).inputValue()]).toEqual([everyone, 'half a sentence'])
})

test('Escape that ends the choice of an input method does not give it up', async ({ page, phone }) => {
  await reply(page, REPORT, phone)
  // Safari has closed the composition by then; what is left of it is the key code.
  await box(page).evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true, cancelable: true })))
  await expect(line(page)).toBeVisible()
})

test('chosen while the last one is on its way: that is the next reply', async ({ page, mock, phone }) => {
  await reply(page, REPORT, phone)
  await box(page).fill('first')
  let go = () => {}
  const held = new Promise<void>((resolve) => (go = resolve))
  await page.route('**/api/groups/*/messages', async (route) => {
    if (route.request().method() === 'POST') await held
    await route.fallback()
  })
  await send(page).click()
  await (await messageMenu(page, bubble(page, PERSON).first(), phone)).getByRole('menuitem', { name: '回覆', exact: true }).click()
  await expect(line(page)).toContainText(PERSON)
  go()
  await expect(box(page)).toHaveValue('')
  await expect(line(page)).toContainText(PERSON)
  expect((await newest(mock)).reply_to?.text).toBe(REPORT)
})

test('whom it is for can be changed, and stays then', async ({ page, mock, phone }) => {
  await reply(page, REPORT, phone)
  const claude = (await mock.agent('claude-後端')).id
  await to(page).selectOption(claude)
  await expect(line(page)).toBeVisible()
  await box(page).fill('看一下 codex 的結果。')
  await send(page).click()
  await expect(line(page)).toHaveCount(0)
  const sent = await newest(mock)
  expect([sent.to?.name, sent.reply_to?.sender.name]).toEqual(['claude-後端', 'codex-測試'])
  await expect(to(page)).toHaveValue(claude)
})

test('to a person: whom it is for stays; another reply takes the place of the first', async ({ page, mock, phone }) => {
  const everyone = await chosen(page)
  await reply(page, REPORT, phone)
  await reply(page, PERSON, phone)
  await expect(line(page)).toHaveCount(1)
  await expect(line(page)).toContainText(PERSON)
  expect(await chosen(page)).toBe(everyone)
  await box(page).fill('17:00 到了。')
  await send(page).click()
  await expect(line(page)).toHaveCount(0)
  const sent = await newest(mock)
  expect([sent.audience, sent.reply_to?.text]).toEqual(['group', PERSON])
})

test('an agent that is no longer here: to whom it was before', async ({ page, mock, phone }) => {
  await mock.do('setPresence', 'codex-測試', 'offline', 60)
  await mock.do('kick', (await mock.user('lin@example.com')).id, API, (await mock.agent('codex-測試')).id)
  await expect(to(page).locator('option', { hasText: 'codex-測試' })).toHaveCount(0)
  const everyone = await chosen(page)
  await reply(page, REPORT, phone)
  expect(await chosen(page)).toBe(everyone)
})

test('refused: all of it is still there; in another chat it does not stand', async ({ page, mock, phone }) => {
  await reply(page, REPORT, phone)
  await box(page).fill('first try')
  await page.route('**/api/groups/*/messages', (route) => (route.request().method() === 'POST' ? route.fulfill({ status: 500, json: {} }) : route.fallback()))
  await send(page).click()
  await expect(composer(page).getByRole('alert')).toBeVisible()
  await expect(line(page)).toContainText(REPORT)
  await expect(box(page)).toHaveValue('first try')
  await page.unroute('**/api/groups/*/messages')
  await page.goto(`/g/${(await mock.group('前端改版')).id}`)
  await expect(line(page)).toHaveCount(0)
})

test('files are the reply, too: the first of them with the text', async ({ page, mock, phone }) => {
  await reply(page, REPORT, phone)
  await choose(composer(page), plain('one.txt', 20), plain('two.txt', 20))
  await box(page).fill('兩份紀錄。')
  await send(page).click()
  await expect(line(page)).toHaveCount(0)
  const { items } = (await (await mock.get(`/api/groups/${API}/messages`)).json()) as MessagePage
  expect(items.slice(0, 2).map((one) => [one.file?.name, one.reply_to?.text])).toEqual([['two.txt', undefined], ['one.txt', REPORT]])
})

test('in a private chat', async ({ page, mock, phone }) => {
  const { id } = await mock.agent('claude-後端')
  await page.goto(`/a/${id}`)
  await settled(page)
  await reply(page, 'refunds-plan.pdf', phone)
  await expect(line(page)).toContainText('refunds-plan.pdf')
  await box(page).fill('照這個計畫。')
  await send(page).click()
  await expect(bubble(page, '照這個計畫。').getByRole('button', { name: /^回覆的訊息：/ })).toContainText('refunds-plan.pdf')
  expect((await newest(mock, `/api/agents/${id}/direct`)).reply_to?.file).toEqual({ name: 'refunds-plan.pdf' })
})

test('the original may be far back: a press on the quote loads the page around it', async ({ page, mock }) => {
  const me = (await mock.user('lin@example.com')).id
  const old = await mock.do<'say', { id: string }>('say', 'claude-後端', { group: 'API v2 遷移' }, 'The very first word.', '2025-01-01T00:00:00Z')
  // More than a page of them since.
  for (let n = 0; n < 60; n++) await mock.do('say', 'claude-後端', { group: 'API v2 遷移' }, `Line ${n}`)
  await mock.do('sendFromUser', me, { group: API }, 'About that one.', old.id)
  await page.reload()
  await settled(page)
  const original = main(page).locator(`.item[data-id="${old.id}"]`)
  await expect(original).toHaveCount(0)
  await bubble(page, 'About that one.').getByRole('button', { name: /^回覆的訊息：/ }).click()
  await expect(original).toBeInViewport()
  await expect(original).toHaveClass(/found/)
})

test('an open question is answered in its card, never by a reply beside it', async ({ page, phone }) => {
  const menu = await messageMenu(page, bubble(page, 'refunds 的負數金額是否合法？'), phone)
  await expect(menu.getByRole('menuitem', { name: '回覆', exact: true })).toHaveCount(0)
})
