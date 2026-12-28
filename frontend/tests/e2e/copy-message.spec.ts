/** Every message has a small icon behind its time that copies what was written, as it was written. */
import type { Page } from '@playwright/test'
import { announced, API, bubble, expect, main, settled, test } from './app.ts'
import { askOne } from './screens/g6.ts'
import { WRITTEN } from './screens/shared.ts'

const GROUP = { group: 'API v2 遷移' }
const NAME = { name: '複製訊息', exact: true }
const copied = (page: Page) => page.evaluate(() => navigator.clipboard.readText())
const last = (page: Page) => main(page).locator('article').last()

test.beforeEach(({ context }) => context.grantPermissions(['clipboard-read', 'clipboard-write']))

test('copies the text with its marks, lists and line breaks, and nothing around it', async ({ page, mock }) => {
  await mock.do('say', 'claude-後端', GROUP, WRITTEN)
  await page.goto(`/g/${API}`)
  await last(page).getByRole('button', NAME).click()
  await expect(last(page).getByRole('button', { name: '已複製訊息' })).toBeVisible()
  await expect(announced(page)).toHaveText('已複製訊息')
  expect(await copied(page)).toBe(WRITTEN)
  // Afterwards it is there for the next time.
  await expect(last(page).getByRole('button', NAME)).toBeVisible({ timeout: 6000 })
})

test('stands behind the time of everybody’s messages without a pointer over it, and of none that the hub wrote', async ({ page }) => {
  await page.goto(`/g/${API}`)
  await settled(page)
  const own = bubble(page, '今天 17:00 前先不要部署到正式環境。')
  const theirs = bubble(page, '直接消失。遷移對照表在 docs/orders-v2.md。')
  for (const one of [own, theirs]) {
    await one.scrollIntoViewIfNeeded()
    const [icon, time] = [one.getByRole('button', NAME), one.locator('time')]
    await expect(icon).toBeVisible()
    expect(await icon.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1)
    const [a, b] = [(await icon.boundingBox())!, (await time.boundingBox())!]
    expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThan(2)
    expect(a.x).toBeGreaterThan(b.x)
    expect(Math.min(a.width, a.height)).toBeGreaterThanOrEqual(44)
    // The line is as high as it was without it.
    expect((await one.locator('footer').boundingBox())!.height).toBeLessThan(b.height + 2)
  }
  await own.getByRole('button', NAME).click()
  // Pressed, with the pointer still over it: nothing under it is covered.
  await expect(own.locator('footer .btn')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect.poll(() => copied(page)).toBe('今天 17:00 前先不要部署到正式環境。')
  await expect(main(page).locator('.system').first()).toBeAttached()
  await expect(main(page).locator('.system').getByRole('button')).toHaveCount(0)
})

test('in a private chat, and of a file its note; a file without one has nothing to copy', async ({ page, mock }) => {
  await page.goto(`/a/${(await mock.agent('claude-後端')).id}`)
  await bubble(page, 'refunds-plan.pdf').getByRole('button', NAME).click()
  await expect.poll(() => copied(page)).toBe('refunds 的處理計畫。')
  await page.goto(`/g/${API}`)
  await bubble(page, 'refunds-cases.csv').scrollIntoViewIfNeeded()
  await expect(bubble(page, 'refunds-cases.csv').locator('time')).toBeVisible()
  await expect(bubble(page, 'refunds-cases.csv').getByRole('button', NAME)).toHaveCount(0)
})

test('of a question what is asked and all there is to choose from', async ({ page, mock }) => {
  await page.goto(`/g/${API}`)
  await bubble(page, 'refunds 的負數金額是否合法？').getByRole('button', NAME).click()
  await expect.poll(() => copied(page)).toBe('refunds 的負數金額是否合法？\n\n- 合法，退款用負數\n- 不合法，一律擋下')
  await askOne(mock, '先處理**哪一個**？', { template: 'pick_one', options: [{ label: '訂單', description: '兩項失敗' }, { label: 'refunds' }] }, 'API v2 遷移')
  await bubble(page, '先處理').getByRole('button', NAME).click()
  await expect.poll(() => copied(page)).toBe('先處理**哪一個**？\n\nA) 訂單：兩項失敗\nB) refunds')
})

test('one stop for the Tab key: from the message box to the newest, with the arrows to the others', async ({ page, phone }) => {
  test.skip(phone, 'no keys')
  await page.goto(`/g/${API}`)
  await settled(page)
  const all = main(page).locator('article').getByRole('button', NAME)
  const n = await all.count()
  expect(n).toBeGreaterThan(5)
  await expect(main(page).locator('article footer .btn[tabindex="0"]')).toHaveCount(1)
  await all.last().focus()
  await page.keyboard.press('ArrowUp')
  await expect(all.nth(n - 2)).toBeFocused()
  await expect(all.nth(n - 2)).toHaveAttribute('tabindex', '0')
  await page.keyboard.press('Home')
  await expect(all.first()).toBeFocused()
  await expect(all.first()).toBeInViewport()
  await page.keyboard.press('ArrowUp')
  await expect(all.first()).toBeFocused()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(announced(page)).toHaveText('已複製訊息')
  await expect(main(page).locator('article footer .btn[tabindex="0"]')).toHaveCount(1)
})

test('what stands above it can still be pressed: a link in the last line, the answer of a question', async ({ page, mock }) => {
  await mock.do('say', 'claude-後端', GROUP, `表在這裡：\n${'字'.repeat(60)} https://docs.example.com/orders-v2`)
  await page.goto(`/g/${API}`)
  await settled(page)
  const hit = await last(page).evaluate((bubble) => {
    const link = [...bubble.querySelector('a')!.getClientRects()].at(-1)!
    return [0.1, 0.5, 0.9].map((part) => document.elementFromPoint(link.right - 2, link.top + link.height * part)?.closest('a, button')?.tagName)
  })
  expect(hit).toEqual(['A', 'A', 'A'])
  const covered = await bubble(page, 'refunds 的負數金額是否合法？').evaluate((card) => {
    const icon = card.querySelector('footer .btn')!.getBoundingClientRect()
    return [...card.querySelectorAll('.question button, .question textarea')].some((el) => el.getBoundingClientRect().bottom > icon.top + 1)
  })
  expect(covered).toBe(false)
})
