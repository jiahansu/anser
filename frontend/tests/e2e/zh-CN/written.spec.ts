/** Formatted messages in Simplified Chinese: the few words of ours that stand in them. */
import { API, expect, main, test } from '../app.ts'
import { WIDE } from '../screens/shared.ts'

test('a block of code and a table have Simplified names', async ({ page, mock }) => {
  await mock.do('say', 'claude-後端', { group: 'API v2 遷移' }, WIDE)
  await page.goto(`/g/${API}`)
  const last = main(page).locator('article').last()
  await expect(last.locator('.top')).toContainText('代码')
  await expect(last.getByRole('group', { name: '代码' })).toBeVisible()
  await expect(last.getByRole('group', { name: '表格' })).toBeVisible()
  await expect(last.getByRole('button', { name: '复制代码' })).toBeVisible()
})
