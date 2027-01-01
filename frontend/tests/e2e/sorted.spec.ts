/** Lists that sort themselves while somebody uses them (lib/held.ts): the focus stays with its entry, and no row moves while a menu
    in the list is open. The list of a group's agents: more-menu.spec.ts. */
import { expect, list, main, more, settled, test } from './app.ts'

test('a chat that goes up keeps the focus', async ({ page, mock }) => {
  await page.goto('/chats')
  await settled(page)
  const rows = list(page).locator('.entries > li')
  const entry = rows.filter({ hasText: '每週發版' }).getByRole('link')
  await expect(rows.nth(1)).not.toContainText('每週發版')
  await entry.focus()
  await mock.do('sendFromUser', (await mock.user('chen@example.com')).id, { group: (await mock.group('每週發版')).id }, '下週三發版')
  // Below the to-do.
  await expect(rows.nth(1)).toContainText('下週三發版')
  await expect(entry).toBeFocused()
})

test('an agent that goes up keeps the focus', async ({ page, mock }) => {
  await page.goto('/agents')
  await settled(page)
  const rows = list(page).getByRole('region').last().getByRole('listitem')
  const entry = rows.filter({ hasText: 'claude-文件' }).getByRole('link').first()
  await expect(rows.first()).not.toContainText('claude-文件')
  const before = await rows.allInnerTexts()
  await entry.focus()
  await mock.do('setPresence', 'claude-文件', 'listening')
  await expect.poll(async () => (await rows.allInnerTexts()).findIndex((text) => text.includes('claude-文件'))).toBeLessThan(before.findIndex((text) => text.includes('claude-文件')))
  await expect(entry).toBeFocused()
})

test('accounts: an open menu can be pressed while the list rests after the change of another admin', async ({ page, mock }) => {
  const me = (await mock.user('lin@example.com')).id
  await mock.do('addUser', 'anna@example.com', 'anna', 'active')
  const uma = ((await mock.do('addUser', 'uma@example.com', 'uma', 'pending')) as { id: string }).id
  await page.goto('/me/users')
  await settled(page)
  await more(page, 'anna@example.com').click()
  const entry = page.getByRole('menu', { name: '更多動作：anna@example.com' }).getByRole('menuitem').first()
  await expect(entry).toBeFocused()
  const box = (await entry.boundingBox())!
  // What a press there would reach, at the moment the rest begins.
  await page.evaluate(([x, y]) => {
    const rows = document.querySelector('.rows.many')!
    const reached = new Promise<string>((tell) => new MutationObserver(() => void (rows.classList.contains('resting') && tell(document.elementFromPoint(x!, y!)?.getAttribute('role') ?? ''))).observe(rows, { attributes: true }))
    Object.assign(window, { reached })
  }, [box.x + box.width / 2, box.y + box.height / 2])
  await mock.do('decideUser', me, uma, 'approve')
  expect(await page.evaluate(() => (window as unknown as { reached: Promise<string> }).reached)).toBe('menuitem')
})

test('accounts: whoever has the focus keeps it, and nobody moves while a menu is open', async ({ page, mock }) => {
  const me = (await mock.user('lin@example.com')).id
  const id = async (name: string, status: string) => ((await mock.do('addUser', `${name}@example.com`, name, status)) as { id: string }).id
  const [anna, uma] = [await id('anna', 'active'), await id('uma', 'pending')]
  await page.goto('/me/users')
  await settled(page)
  const rows = main(page).locator('.rows.many > li')
  const names = async () => (await rows.locator('.small.muted').allInnerTexts()).filter((text) => text.includes('@')).map((text) => text.split('@')[0])
  const order = await names()
  expect(order.indexOf('uma')).toBeLessThan(order.indexOf('anna'))

  // Another administrator lets one in who stood above: nobody moves before the menu is closed.
  await more(page, 'anna@example.com').click()
  const menu = page.getByRole('menu', { name: '更多動作：anna@example.com' })
  await expect(menu.getByRole('menuitem').first()).toBeFocused()
  await mock.do('decideUser', me, uma, 'approve')
  await expect(rows.nth(order.indexOf('uma'))).not.toContainText('等待核准')
  expect(await names()).toEqual(order)
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await names()).indexOf('uma')).toBeGreaterThan((await names()).indexOf('anna'))
  await expect(more(page, 'anna@example.com')).toBeFocused()

  // The row that has the focus is the one that moves.
  const row = page.locator(`#user-${anna}`)
  await row.focus()
  await mock.do('decideUser', me, anna, 'disable')
  await mock.do('addUser', 'yeh@example.com', 'yeh')
  await mock.do('hint', 'todo')
  await expect(row).toContainText('已停用')
  await expect.poll(async () => (await names()).indexOf('anna')).toBeGreaterThan((await names()).indexOf('uma'))
  await expect(row).toBeFocused()
})
