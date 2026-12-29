/** What can be done with a message stands in one menu: the right mouse button, a long press, Enter. No icon at the messages. */
import type { Locator, Page } from '@playwright/test'
import { announced, API, bubble, composer, expect, main, messageMenu, settled, test } from './app.ts'
import { askOne } from './screens/g6.ts'
import { WRITTEN } from './screens/shared.ts'

const GROUP = { group: 'API v2 遷移' }
const THEIRS = '直接消失。遷移對照表在 docs/orders-v2.md。'
const copied = (page: Page) => page.evaluate(() => navigator.clipboard.readText())
const last = (page: Page) => main(page).locator('article').last()
const choices = (menu: Locator) => menu.getByRole('menuitem')
const open = (page: Page) => page.locator('.message-menu:popover-open')
async function copy(page: Page, message: Locator, phone: boolean): Promise<string> {
  await page.evaluate(() => navigator.clipboard.writeText(''))
  await (await messageMenu(page, message, phone)).getByRole('menuitem', { name: '複製', exact: true }).click()
  await expect(open(page)).toHaveCount(0)
  await expect.poll(() => copied(page)).not.toBe('')
  return copied(page)
}

test.beforeEach(({ context }) => context.grantPermissions(['clipboard-read', 'clipboard-write']))

test('reply and copy, for a finger also select; nothing stands at the messages themselves', async ({ page, phone }) => {
  await page.goto(`/g/${API}`)
  await settled(page)
  for (const text of ['今天 17:00 前先不要部署到正式環境。', THEIRS]) {
    const menu = await messageMenu(page, bubble(page, text), phone)
    await expect(choices(menu)).toHaveText(phone ? ['回覆', '複製', '選取文字'] : ['回覆', '複製'])
    // It is seen which message is meant.
    await expect(main(page).locator('.bubble.opened')).toHaveCount(1)
    for (const one of await choices(menu).all()) expect((await one.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await expect(menu).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Escape')
    await expect(open(page)).toHaveCount(0)
    await expect(main(page).locator('.bubble.opened')).toHaveCount(0)
  }
  await expect(main(page).locator('article footer button')).toHaveCount(0)
  await expect(main(page).locator('.system').first()).toBeAttached()
  await expect(main(page).locator('.system').getByRole('button')).toHaveCount(0)
})

test('copies the text with its marks, lists and line breaks, and nothing around it', async ({ page, mock, phone }) => {
  await mock.do('say', 'claude-後端', GROUP, WRITTEN)
  await page.goto(`/g/${API}`)
  expect(await copy(page, last(page), phone)).toBe(WRITTEN)
  await expect(page.locator('ion-toast')).toContainText('已複製訊息')
})

test('in a private chat, and of a file its note; a file without one has nothing to copy', async ({ page, mock, phone }) => {
  await page.goto(`/a/${(await mock.agent('claude-後端')).id}`)
  expect(await copy(page, bubble(page, 'refunds-plan.pdf'), phone)).toBe('refunds 的處理計畫。')
  await page.goto(`/g/${API}`)
  await expect(choices(await messageMenu(page, bubble(page, 'refunds-cases.csv'), phone))).toHaveText(['回覆'])
})

test('of a question what is asked and all there is to choose from; while it waits it is answered in its card', async ({ page, mock, phone }) => {
  await page.goto(`/g/${API}`)
  const question = bubble(page, 'refunds 的負數金額是否合法？')
  await expect(choices(await messageMenu(page, question, phone))).toHaveText(phone ? ['複製', '選取文字'] : ['複製'])
  await page.keyboard.press('Escape')
  expect(await copy(page, question, phone)).toBe('refunds 的負數金額是否合法？\n\n- 合法，退款用負數\n- 不合法，一律擋下')
  await askOne(mock, '先處理**哪一個**？', { template: 'pick_one', options: [{ label: '訂單', description: '兩項失敗' }, { label: 'refunds' }] }, 'API v2 遷移')
  expect(await copy(page, bubble(page, '先處理'), phone)).toBe('先處理**哪一個**？\n\nA) 訂單：兩項失敗\nB) refunds')
  await question.getByRole('button', { name: '合法，退款用負數', exact: true }).click()
  await expect(question.first()).toContainText('已在平台回答')
  await expect(choices(await messageMenu(page, question.first(), phone)).first()).toHaveText('回覆')
})

test('where nothing can be written there is no reply: a deleted group, the history of an agent', async ({ page, mock, phone }) => {
  const [{ id }, me] = [await mock.group('每週發版'), (await mock.user('lin@example.com')).id]
  await mock.do('say', 'claude-文件', { group: '每週發版' }, 'Released.')
  for (const name of ['claude-文件', 'claude-後端']) await mock.do('kick', me, id, (await mock.agent(name)).id)
  await mock.do('deleteGroup', me, id)
  await page.goto(`/g/${id}`)
  await expect(choices(await messageMenu(page, bubble(page, 'Released.'), phone))).toHaveText(phone ? ['複製', '選取文字'] : ['複製'])
  await page.goto(`/agents/${(await mock.agent('codex-測試')).id}`)
  await settled(page)
  await expect(choices(await messageMenu(page, main(page).locator('article').filter({ hasText: '合約測試：41 項通過' }).first(), phone))).toHaveText(phone ? ['複製', '選取文字'] : ['複製'])
})

test('it goes with a press beside it, with the wheel, and with the next one', async ({ page, phone }) => {
  await page.goto(`/g/${API}`)
  await settled(page)
  await messageMenu(page, bubble(page, THEIRS), phone)
  await messageMenu(page, last(page), phone)
  await expect(open(page)).toHaveCount(1)
  await expect(main(page).locator('.bubble.opened')).toHaveCount(1)
  if (!phone) {
    await page.mouse.wheel(0, -20)
    await expect(open(page)).toHaveCount(0)
    await messageMenu(page, bubble(page, THEIRS), phone)
  }
  await composer(page).getByLabel('訊息內容').click()
  await expect(open(page)).toHaveCount(0)
  await expect(composer(page).getByLabel('訊息內容')).toBeFocused()
})

test('with a mouse a link, selected text and a field keep the menu of the browser', async ({ page, mock, phone }) => {
  test.skip(phone, 'a finger has a long press instead')
  await mock.do('say', 'claude-後端', GROUP, '表在 https://docs.example.com/orders-v2 這裡。')
  await page.goto(`/g/${API}`)
  await settled(page)
  await page.evaluate(() => addEventListener('contextmenu', (event) => ((window as unknown as { ours: boolean }).ours = event.defaultPrevented)))
  const ours = () => page.evaluate(() => (window as unknown as { ours: boolean }).ours)
  await last(page).getByRole('link').click({ button: 'right' })
  expect([await ours(), await open(page).count()]).toEqual([false, 0])
  await page.keyboard.press('Escape')
  await bubble(page, THEIRS).locator('.text').dblclick({ position: { x: 20, y: 12 } })
  const word = await page.evaluate(() => getSelection()!.toString())
  expect(word).not.toBe('')
  await bubble(page, THEIRS).locator('.text').click({ button: 'right', position: { x: 20, y: 12 } })
  expect([await ours(), await open(page).count(), await page.evaluate(() => getSelection()!.toString())]).toEqual([false, 0, word])
  await page.keyboard.press('Escape')
  // Beside the selection the message is meant, and its menu opens.
  await messageMenu(page, bubble(page, THEIRS), phone)
  expect(await ours()).toBe(true)
})

test('one stop for the Tab key: from the message box to the newest, with the arrows to the others', async ({ page, phone }) => {
  test.skip(phone, 'no keys')
  await page.goto(`/g/${API}`)
  await settled(page)
  const all = main(page).locator('article').getByRole('button', { name: '訊息選單' })
  const n = await all.count()
  expect(n).toBeGreaterThan(5)
  await expect(main(page).locator('article .opener[tabindex="0"]')).toHaveCount(1)
  await all.last().focus()
  await page.keyboard.press('ArrowUp')
  await expect(all.nth(n - 2)).toBeFocused()
  await expect(all.nth(n - 2)).toHaveAttribute('tabindex', '0')
  await page.keyboard.press('Home')
  await expect(all.first()).toBeFocused()
  // The button is not drawn: the message shows that it has the focus.
  const card = main(page).locator('article .bubble').filter({ has: page.locator(':focus') })
  await expect(card).toBeInViewport()
  expect(await card.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none')
  await page.keyboard.press('ArrowUp')
  await expect(all.first()).toBeFocused()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(choices(open(page)).first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Escape')
  await expect(open(page)).toHaveCount(0)
  await expect(all.last()).toBeFocused()
  await expect(main(page).locator('article .opener[tabindex="0"]')).toHaveCount(1)
})

test('left with the Tab key it is gone: the next Escape is for something else', async ({ page, phone }) => {
  test.skip(phone, 'no keys')
  await page.goto(`/g/${API}`)
  await settled(page)
  await (await messageMenu(page, bubble(page, THEIRS), phone)).getByRole('menuitem', { name: '回覆', exact: true }).click()
  await expect(choices(await messageMenu(page, last(page), phone)).first()).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(open(page)).toHaveCount(0)
  await composer(page).getByLabel('訊息內容').focus()
  await page.keyboard.press('Escape')
  await expect(composer(page).locator('.reply')).toHaveCount(0)
})

test('what the menu did is said to a screen reader', async ({ page, phone }) => {
  await page.goto(`/g/${API}`)
  await copy(page, bubble(page, THEIRS), phone)
  await expect(page.locator('ion-toast').or(announced(page)).filter({ hasText: '已複製訊息' }).first()).toBeAttached()
})
