/** The backup page in English: from how it stands to a change, a question, a refusal and a backup by hand. The same flows
    in zh-TW, in full: `../backup.spec.ts`. */
import type { Page } from '@playwright/test'
import { announced, dialog, expect, list, main, opened, test } from '../app.ts'

const PATH = '/me/backup'
const card = (page: Page, name: string) => main(page).getByRole('region', { name, exact: true })
const form = (page: Page) => main(page).getByRole('form', { name: 'Settings' })
const save = (page: Page) => form(page).getByRole('button', { name: 'Save' }).click()

test('the state, a change with its rows in the log, and what is refused', async ({ page, phone }) => {
  await page.goto(phone ? '/me' : PATH)
  if (phone) await list(page).getByRole('link', { name: 'Backup' }).click()
  await expect(card(page, 'Status').locator('dl')).toHaveText(/Last good\s*\w{3} \d+, \d{4}, 03:30\s*Next\s*\w{3} \d+, \d{4}, 03:30\s*Last test\s*\w{3} \d+, \d{4}, 03:37, passed/)
  await expect(card(page, 'Backups you have').getByRole('listitem').first()).toHaveText(/03:30\s*48 MB\s*1\.4 MB new$/)
  await expect(card(page, 'Recent runs').getByRole('listitem').first()).toHaveText(/Succeeded\s*Scheduled backup, 3 minutes$/)
  await expect(card(page, 'Destinations').getByRole('listitem').first()).toHaveText(/nas\s*In use\s*812 GB free\s*\/srv\/backup\s*Stored on backup@nas\.example\.com:\/volume1\/yanshu\s*6 backups, not encrypted/)

  await form(page).getByLabel('Backups to keep').fill('61')
  await save(page)
  await expect(form(page).getByRole('alert')).toHaveText('The number of backups to keep must be within the limits.')
  await form(page).getByLabel('Backups to keep').fill('6')
  await form(page).getByLabel('How often').selectOption({ label: 'Every few hours' })
  await form(page).getByLabel('Interval').selectOption({ label: '12 hours' })
  await form(page).getByLabel('Counted from').fill('01:15')
  await save(page)
  await expect(form(page).getByRole('status')).toHaveText('Saved. Takes effect within a minute.')
  await page.goto('/log')
  const rows = main(page).getByRole('listitem')
  await expect(rows.nth(0)).toContainText('lin changed the number of backups to keep from 5 to 6')
  await expect(rows.nth(1)).toContainText('lin changed the backup time to every 12 hours, counted from 01:15')
})

test('switching off and going back to the disk of the database are asked first, and then warned about', async ({ page }) => {
  await page.goto(PATH)
  await form(page).getByRole('checkbox', { name: 'Scheduled backup' }).uncheck()
  await form(page).getByLabel('Destination').selectOption({ label: 'This host' })
  await save(page)
  await opened(page, 'Turn off scheduled backup?')
  await dialog(page).getByRole('button', { name: 'Turn off' }).click()
  await opened(page, 'Switch to a destination on the same disk?')
  await dialog(page).getByRole('button', { name: 'Switch anyway' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(card(page, 'Status').locator('.note p')).toHaveText(['Scheduled backup is off.', 'The backups are on the same disk as the database: if it breaks, both are lost. You can switch to “nas”.'])
  await page.goto('/todo')
  await expect(main(page).locator('[data-kind=backup_off]')).toContainText('Scheduled backup was turned off on')
  await expect(main(page).locator('[data-kind=backup_same_disk]')).toContainText('Switch back on the Backup page.')
})

test('a backup by hand that fails, and a host that is silent', async ({ page, mock }) => {
  await page.clock.install()
  await page.goto(PATH)
  const state = card(page, 'Status')
  await state.getByRole('button', { name: 'Back up now' }).click()
  await expect(state.getByRole('status')).toHaveText('Backup requested. The host starts it within a minute.')
  await mock.do('backupStart')
  await page.clock.fastForward(5000)
  await expect(state.getByRole('status')).toHaveText('A backup is running.')
  await mock.do('backupFinish', 'no_room', { detail: 'No space left on device' })
  await page.clock.fastForward(5000)
  await expect(announced(page)).toHaveText('Requested by lin: Failed')
  await expect(state.locator('.note')).toContainText('did not succeed. There is not enough room at the destination. All earlier backups are still there.')
  const top = card(page, 'Recent runs').getByRole('listitem').first()
  await top.getByText('Technical details').click()
  await expect(top.locator('pre')).toHaveText('No space left on device')

  await mock.do('backupSilent', 125)
  await page.clock.fastForward(60_000)
  await expect(state.locator('.note')).toContainText('No sign of life from the host for 2 hours, so there are no backups now.')
  await state.getByRole('button', { name: 'Back up now' }).click()
  await expect(state.getByRole('alert')).toHaveText('The backup job on the host gives no sign of life, so a backup would not start. Ask whoever runs the host to check it first.')
})

test.describe('no administrator', () => {
  test.use({ me: 'chen@example.com' })
  test('is told so', async ({ page }) => {
    await page.goto(PATH)
    await expect(main(page)).toContainText('Only admins can see the backup.')
  })
})
