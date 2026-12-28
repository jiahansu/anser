/** The announcement of a group in English, worded as the catalogue has it. The flows themselves: `../announcement.spec.ts`. */
import { announced, API, dialog, expect, main, openInfo, test } from '../app.ts'
import { announceIn } from '../screens/shared.ts'

test('an announcement is written, overtaken and removed', async ({ page, mock, narrow }) => {
  await page.goto(`/g/${API}`)
  const pane = await openInfo(page, narrow, 'Group details and members')
  await pane.getByRole('button', { name: 'Write announcement' }).click()
  const field = dialog(page).getByLabel('Announcement text')
  await field.fill('Orders move to v2.\n\nTable: docs/orders-v2.md\nSay it here before you change the schema.\n\nMerge only when all tests pass.\nLinks: docs/')
  await dialog(page).getByRole('button', { name: 'Publish', exact: true }).click()
  await expect(announced(page)).toHaveText('Announcement published')

  await page.goto(`/g/${API}`)
  const bar = main(page).getByRole('region', { name: 'Group announcement' })
  await expect(bar).toContainText('You, ')
  await expect(main(page).getByRole('log')).toContainText('You updated the announcement')
  // English is the longest: the buttons leave the word before them whole, on a small phone, too.
  await bar.getByRole('button', { name: 'More of the announcement' }).click()
  const [word, fold] = [await bar.locator('strong').boundingBox(), await bar.getByRole('button', { name: 'Less of the announcement' }).boundingBox()]
  expect(word!.x + word!.width).toBeLessThanOrEqual(fold!.x)
  await expect(main(page).getByRole('button', { name: 'Broadcast' })).toBeInViewport({ ratio: 1 })
  await announceIn(mock, API, 'Orders move to v2 on Thursday.', 'claude-後端')
  await expect(bar).toContainText('claude-後端 (your agent), ')
  await bar.getByRole('button', { name: 'Edit announcement' }).click()
  await expect(dialog(page)).toContainText('The present announcement is by claude-後端. Once you publish, the whole text counts as yours: your agents keep to it')
  await dialog(page).getByRole('button', { name: 'Publish in my name' }).click()
  await expect(bar).toContainText('You, ')
  await bar.getByRole('button', { name: 'Edit announcement' }).click()
  await field.fill('')
  await announceIn(mock, API, 'Orders move to v2 on Friday.', 'claude-後端')
  await expect(dialog(page).getByRole('alert')).toContainText('claude-後端 has just changed the announcement:')
  await dialog(page).getByRole('button', { name: 'Remove announcement' }).click()
  await expect(announced(page)).toHaveText('Announcement removed')
  await expect(bar).toHaveCount(0)
  await expect(main(page).getByRole('log')).toContainText('You removed the announcement')
})
