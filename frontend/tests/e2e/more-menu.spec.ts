/** The menu behind "⋯" (components/MoreMenu.vue, lib/menu.ts): keyboard, focus, place. What its entries do: account.spec.ts and
    standing.spec.ts. */
import type { Page } from '@playwright/test'
import { choose, dialog, expect, main, more, settled, test } from './app.ts'

const CHEN = 'chen@example.com'
const menu = (page: Page) => page.getByRole('menu', { name: `更多動作：${CHEN}` })
const entries = (page: Page) => menu(page).getByRole('menuitem')

test('by keyboard: opened, gone through, left, and the focus is on its button again', async ({ page }) => {
  await page.goto('/me/users')
  await settled(page)
  const button = more(page, CHEN)
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  await expect(entries(page)).toHaveCount(0)
  await button.focus()
  await page.keyboard.press('ArrowDown')
  await expect(entries(page)).toHaveText(['設為管理員', '停用'])
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  const [first, last] = [entries(page).first(), entries(page).last()]
  await expect(first).toBeFocused()
  for (const [key, at] of [['ArrowDown', last], ['ArrowDown', first], ['ArrowUp', last], ['Home', first], ['End', last]] as const) {
    await page.keyboard.press(key)
    await expect(at).toBeFocused()
  }
  await page.keyboard.press('Escape')
  await expect(menu(page)).toBeHidden()
  await expect(button).toBeFocused()
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('Enter')
  await expect(first).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(menu(page)).toBeHidden()
  await expect(more(page, 'lin@example.com')).toBeFocused()
})

test('a press beside it closes it and does nothing else; a dialog out of it gives the focus back to its button', async ({ page }) => {
  await page.goto('/me/users')
  await settled(page)
  await more(page, CHEN).click()
  await expect(entries(page)).toHaveCount(2)
  await main(page).getByRole('heading', { name: '帳號', exact: true }).click()
  await expect(menu(page)).toBeHidden()
  await choose(page, CHEN, `停用 ${CHEN}`)
  await expect(menu(page)).toBeHidden()
  await dialog(page).getByRole('button', { name: '取消' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(more(page, CHEN)).toBeFocused()
})

test('it opens where there is room, whole and in view', async ({ page }) => {
  await page.goto('/me/users')
  await settled(page)
  const button = more(page, CHEN)
  for (const [block, below] of [['start', true], ['end', false]] as const) {
    await button.evaluate((el, block) => el.scrollIntoView({ block }), block)
    // The list may be too short to bring it to that edge.
    const [at, height] = [(await button.boundingBox())!, page.viewportSize()!.height]
    await button.press('Enter')
    await expect(entries(page).first()).toBeFocused()
    const [box, width] = [(await menu(page).boundingBox())!, page.viewportSize()!.width]
    expect(Math.abs(box.x + box.width - (at.x + at.width))).toBeLessThanOrEqual(1)
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.y + box.height).toBeLessThanOrEqual(height)
    // Never over its own button.
    expect(box.y >= at.y + at.height || box.y + box.height <= at.y).toBe(true)
    if (below || height - at.y - at.height < 6 * 16) expect(box.y > at.y).toBe(below)
    await page.keyboard.press('Escape')
    await expect(menu(page)).toBeHidden()
  }
})
