/** Formatted messages in English: the few words of ours that stand in them. */
import { API, bubble, expect, main, messageMenu, test } from '../app.ts'
import { WIDE } from '../screens/shared.ts'

test('a block of code and a table have English names', async ({ page, mock, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await mock.do('say', 'claude-後端', { group: 'API v2 遷移' }, `Run \`npm test\` **twice**:\n\n${WIDE}`)
  await page.goto(`/g/${API}`)
  const last = main(page).locator('article').last()
  await expect(last.locator('strong').filter({ hasText: 'twice' })).toHaveText('twice')
  await expect(last.locator('.top')).toContainText('Code')
  await expect(last.getByRole('group', { name: 'Code' })).toBeVisible()
  await expect(last.getByRole('group', { name: 'Table' })).toBeVisible()
  await last.getByRole('button', { name: 'Copy code' }).click()
  await expect(last.getByRole('button', { name: 'Copied code' })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^curl -sS -X POST .*-300}'$/)
})

test('the menu of a message is in English, and so are the hub’s own choices in what it copies', async ({ page, mock, context, phone }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await mock.do('askForm', 'claude-後端', 'API v2 遷移', 'Restart the test database?', [{ question: null, template: 'yes_no' }])
  await page.goto(`/g/${API}`)
  const menu = await messageMenu(page, bubble(page, 'Restart the test database?'), phone)
  await menu.getByRole('menuitem', { name: 'Copy', exact: true }).click()
  await expect(page.locator('ion-toast')).toContainText('Copied the message')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Restart the test database?\n\nA) Yes\nB) No')
})
