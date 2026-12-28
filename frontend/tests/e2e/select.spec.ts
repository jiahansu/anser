/** On a phone, too, what was written can be marked with a long press, and nothing else happens; what is pressed cannot. */
import type { Locator, Page } from '@playwright/test'
import { API, bubble, expect, main, settled, test } from './app.ts'
import { announceIn } from './screens/shared.ts'

const TEXT = '直接消失。遷移對照表在 docs/orders-v2.md。'
const markable = (at: Locator) => at.evaluate((el) => getComputedStyle(el).userSelect || getComputedStyle(el).webkitUserSelect)
const marked = (page: Page) => page.evaluate(() => getSelection()!.toString())

test.beforeEach(({ narrow }) => test.skip(!narrow, 'a mouse marks text anywhere'))

test('messages, the announcement, questions and answers can be marked; buttons, lists and headers cannot', async ({ page, mock }) => {
  await announceIn(mock, API)
  await page.goto(`/g/${API}`)
  await settled(page)
  const question = main(page).locator('.question').last()
  for (const text of [bubble(page, TEXT).locator('.text'), main(page).locator('.announcement .text'), question.locator('.message-text').first()]) expect(await markable(text)).toBe('text')
  for (const other of [question.getByRole('button').first(), bubble(page, TEXT).locator('footer'), bubble(page, TEXT).locator('header'), main(page).locator('.pane-head')]) expect(await markable(other)).not.toBe('text')
  await page.goto('/chats')
  await settled(page)
  expect(await markable(page.getByRole('link', { name: /API v2 遷移/ }).first())).not.toBe('text')
})

test('a long press marks a word and opens nothing; a finger that moves scrolls as before', async ({ page, mock }) => {
  test.skip(process.platform === 'linux', 'there the headless Chromium makes no gesture of a touch, neither a long press nor a scroll')
  for (let n = 0; n < 12; n++) await mock.do('say', 'claude-後端', { group: 'API v2 遷移' }, `Line ${n} of the report`)
  await page.goto(`/g/${API}`)
  await settled(page)
  const touch = await page.context().newCDPSession(page)
  const text = bubble(page, 'Line 11 of the report').locator('.text')
  const box = (await text.boundingBox())!
  const [x, y] = [box.x + 12, box.y + box.height / 2]
  const { pathname } = new URL(page.url())
  await touch.send('Input.synthesizeTapGesture', { x, y, duration: 900, gestureSourceType: 'touch' })
  await expect.poll(() => marked(page)).toBe('Line')
  await expect(page.locator('ion-modal:visible, [popover]:popover-open')).toHaveCount(0)
  expect(new URL(page.url()).pathname).toBe(pathname)

  const at = () => main(page).locator('.scroller').evaluate((el) => el.scrollTop)
  const before = await at()
  await touch.send('Input.synthesizeScrollGesture', { x, y: y - 100, yDistance: 200, gestureSourceType: 'touch' })
  await expect.poll(at).toBeLessThan(before - 100)
})
