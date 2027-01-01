/** The menu behind "⋯" (components/MoreMenu.vue, lib/menu.ts): keyboard, focus, place. What its entries do: account.spec.ts and
    standing.spec.ts. */
import type { Page } from '@playwright/test'
import { API, choose, dialog, expect, main, more, openInfo, settled, test } from './app.ts'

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

test('in a list that sorts itself no row moves while a menu is open, and the focus is never lost', async ({ page, mock, narrow }) => {
  await page.goto(`/g/${API}`)
  const rows = (await openInfo(page, narrow)).locator('.members > li')
  const row = (name: string) => rows.filter({ hasText: name })
  const [AGY, CODEX] = ['agy-前端', 'codex-測試']
  const order = (...names: string[]) => expect(rows).toHaveText(names.map((name) => new RegExp(name)))
  const entry = (name: string) => page.getByRole('menuitem', { name, exact: true })
  const [write, kick] = [entry(`在群組裡傳訊息給 ${AGY}`), entry(`把 ${AGY} 踢出`)]
  await order('claude-後端', CODEX, AGY, 'claude-文件')

  // Another one goes below it, then it goes up itself: both only once the menu is closed.
  await more(page, AGY).click()
  await expect(write).toBeFocused()
  await mock.do('setPresence', CODEX, 'idle')
  await expect(row(CODEX)).toContainText('沒在等訊息')
  await order('claude-後端', CODEX, AGY, 'claude-文件')
  await expect(write).toBeFocused()
  await mock.do('setPresence', AGY, 'listening')
  await expect(row(AGY)).toContainText('待命中')
  await expect(write).toBeFocused()
  await page.keyboard.press('Escape')
  await order('claude-後端', AGY, CODEX, 'claude-文件')
  await expect(more(page, AGY)).toBeFocused()

  // Without a menu the rows move at once, with the focus.
  await mock.do('setPresence', AGY, 'idle')
  await mock.do('setPresence', CODEX, 'listening')
  await order('claude-後端', CODEX, AGY, 'claude-文件')
  await expect(more(page, AGY)).toBeFocused()

  // What can be done changes: the entry with the focus goes, the next one has it.
  await page.keyboard.press('Enter')
  await expect(write).toBeFocused()
  await mock.do('setPresence', AGY, 'offline')
  await expect(write).toHaveCount(0)
  await expect(kick).toBeFocused()

  // Gone with its menu open: the others are in order again.
  await mock.do('kick', (await mock.user('lin@example.com')).id, API, (await mock.agent(AGY)).id)
  await expect(rows).toHaveCount(3)
  await mock.do('setPresence', CODEX, 'offline')
  await order('claude-後端', 'claude-文件', CODEX)
})

test('a tap that arrives a moment after the menu is closed reaches the agent that stood there', async ({ page, mock, narrow }) => {
  await page.goto(`/g/${API}`)
  const rows = (await openInfo(page, narrow)).locator('.members > li')
  await more(page, 'agy-前端').click()
  await expect(page.getByRole('menuitem', { name: '把 agy-前端 踢出', exact: true })).toBeVisible()
  // It goes below that one once the menu is closed.
  await mock.do('setPresence', 'codex-測試', 'idle')
  await expect(rows.nth(1)).toContainText('沒在等訊息')
  // As a phone does it: the finger goes up and the menu closes, then comes the click. A test's tap is both at once.
  await more(page, 'codex-測試').evaluate(async (button) => {
    const { x, y, width, height } = button.getBoundingClientRect()
    document.querySelector<HTMLElement>('[popover]:popover-open')!.hidePopover()
    await new Promise((resolve) => setTimeout(resolve, 100))
    document.elementFromPoint(x + width / 2, y + height / 2)!.closest('button')!.click()
  })
  await expect(page.getByRole('menuitem', { name: '把 codex-測試 踢出', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(rows.nth(1)).toContainText('agy-前端')
})

test('from one menu straight to another: that one stays open', async ({ page, mock, narrow, isMobile }) => {
  await page.goto(`/g/${API}`)
  const rows = (await openInfo(page, narrow)).locator('.members > li')
  await more(page, 'claude-文件').click()
  await mock.do('setPresence', 'codex-測試', 'idle')
  await expect(rows.nth(1)).toContainText('沒在等訊息')
  // Above the open menu, which covers what is below its button.
  await more(page, 'agy-前端')[isMobile ? 'tap' : 'click']()
  await expect(page.getByRole('menuitem', { name: '把 agy-前端 踢出', exact: true })).toBeVisible()
  await expect(more(page, 'agy-前端')).toHaveAttribute('aria-expanded', 'true')
  await expect(rows.nth(1)).toContainText('codex-測試')
})
