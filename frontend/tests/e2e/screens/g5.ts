/** Screens of administration and setup: profile, connecting, public agents, accounts, approved domains. Walked by `../screens.spec.ts`. */
import type { Page } from '@playwright/test'
import { dialog, expect, main, opened, tr } from '../app.ts'
import type { Screen } from './shared.ts'

/** The admins' card of approved e-mail domains on the user administration page. */
const domains = (page: Page) => main(page).getByRole('region', { name: tr('domains.heading') })
const addDomain = async (page: Page, typed: string) => {
  await domains(page).getByLabel(tr('domains.add.label')).fill(typed)
  await domains(page).getByRole('button', { name: tr('domains.add.action') }).click()
}

/** What opens a folded part of the connect page. */
const fold = (page: Page, label: 'connect.setup.show' | 'connect.byHand.label') => main(page).locator('summary').filter({ hasText: tr(label) })

export const screens: Screen[] = [
  { name: 'profile', path: '/me/profile' },
  // First sight.
  { name: 'connect', path: '/me/connect' },
  { name: 'connect-no-admin', path: '/me/connect', me: 'chen@example.com' },
  { name: 'connect-notes', path: '/me/connect', after: (page) => main(page).getByRole('link', { name: tr('connect.approve.todo') }).scrollIntoViewIfNeeded() },
  // The universal prompt with its group chosen: now it can be copied; and read whole, out of its fold.
  { name: 'connect-prompt', path: '/me/connect', after: async (page) => {
    await main(page).getByLabel(tr('connect.group.label')).selectOption({ index: 1 })
    await fold(page, 'connect.setup.show').click()
    await expect(main(page).locator('pre').first()).toBeVisible()
  } },
  { name: 'connect-by-hand', path: '/me/connect', after: async (page) => {
    await fold(page, 'connect.byHand.label').click()
    await page.getByText('Antigravity', { exact: true }).click()
  } },
  { name: 'connect-by-hand-hermes', path: '/me/connect?brand=hermes' },
  // The code by itself, just replaced: what the link of the to-do leads to.
  { name: 'connect-code', path: '/me/connect?show=code', after: async (page) => {
    await main(page).getByRole('button', { name: tr('connect.code.replaceCode') }).click()
    await opened(page, tr('connect.code.replaceTitle'))
    await dialog(page).getByRole('button', { name: tr('connect.code.replaceCode') }).click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(main(page).getByText(tr('connect.code.rejected'))).toBeVisible()
  } },
  { name: 'dialog-replace-code', path: '/me/connect?show=code', after: async (page) => {
    await main(page).getByRole('button', { name: tr('connect.code.replaceCode') }).click()
    await opened(page, tr('connect.code.replaceTitle'))
  } },
  { name: 'connect-code-failed', path: '/me/connect?show=code', before: (mock) => mock.set({ codeDown: true }), after: async (page) => {
    await main(page).getByLabel(tr('connect.group.label')).selectOption({ index: 1 })
    await main(page).locator('#connect-code').scrollIntoViewIfNeeded()
  } },
  { name: 'connect-approve', path: '/me/connect?brand=codex', after: (page) => main(page).getByText(tr('connect.approve.speak')).scrollIntoViewIfNeeded() },
  // The box, ticked, with its word at the code.
  { name: 'connect-public', path: '/me/connect?show=code', after: async (page) => {
    await main(page).getByLabel(tr('connect.group.label')).selectOption({ index: 1 })
    await main(page).getByRole('checkbox', { name: tr('connect.box.label') }).check()
  } },
  { name: 'connect-public-code', path: '/me/connect?show=code', after: async (page) => {
    await main(page).getByRole('checkbox', { name: tr('connect.box.label') }).check()
    await main(page).getByText(tr('connect.code.publicLabel')).scrollIntoViewIfNeeded()
  } },
  { name: 'connect-hermes', path: '/me/connect?brand=hermes', after: (page) => main(page).getByText(tr('connect.hermes.own')).scrollIntoViewIfNeeded() },
  // Nothing to choose from: the page says where a group is made.
  { name: 'connect-no-group', path: '/me/connect', seed: 'empty' },
  { name: 'standing', path: '/me/standing' },
  // How an agent runs without a session, for admins: the form for its key, and the steps up to its start.
  { name: 'standing-steps', path: '/me/standing', after: async (page) => {
    await main(page).locator('summary').click()
    await main(page).getByRole('group', { name: 'Hermes' }).scrollIntoViewIfNeeded()
  } },
  // The guard of the Hermes job, above the command that starts it.
  { name: 'standing-steps-end', path: '/me/standing', after: async (page) => {
    await main(page).locator('summary').click()
    await main(page).getByRole('group', { name: 'Hermes' }).locator('p').last().scrollIntoViewIfNeeded()
  } },
  { name: 'standing-forbidden', path: '/me/standing', me: 'chen@example.com' },
  { name: 'users', path: '/me/users' },
  { name: 'users-forbidden', path: '/me/users', me: 'chen@example.com' },
  { name: 'users-domains', path: '/me/users', after: (page) => domains(page).scrollIntoViewIfNeeded() },
  { name: 'users-domains-none', path: '/me/users', seed: 'empty', after: (page) => domains(page).scrollIntoViewIfNeeded() },
  { name: 'users-domain-added', path: '/me/users', after: async (page) => {
    await addDomain(page, 'example.com')
    await dialog(page).getByRole('button', { name: tr('domains.add.action') }).click()
    await expect(domains(page).getByRole('status')).toContainText(tr('domains.add.doneWithAccounts', { domain: 'example.com', n: 1 }))
    await expect(dialog(page)).toHaveCount(0)
    await domains(page).scrollIntoViewIfNeeded()
  } },
  { name: 'users-domain-refused', path: '/me/users', after: async (page) => {
    await addDomain(page, 'lin@example.com')
    // The server's refusal, in whatever words the page has for it.
    await expect(domains(page).getByRole('alert')).toHaveText(/\S/)
    await domains(page).scrollIntoViewIfNeeded()
  } },
  { name: 'users-domain-long', path: '/me/users', before: async (mock) => mock.do('addDomain', (await mock.user('lin@example.com')).id, `${'a-department-with-a-very-long-name-ab.'.repeat(5)}example.org`),
    after: (page) => domains(page).getByRole('listitem').last().scrollIntoViewIfNeeded() },
  { name: 'dialog-add-domain', path: '/me/users', after: async (page) => {
    await addDomain(page, 'example.com')
    await opened(page, tr('domains.offer.title', { domain: 'example.com' }))
  } },
  { name: 'dialog-remove-domain', path: '/me/users', after: async (page) => {
    await domains(page).getByRole('button', { name: tr('domains.remove.aria', { domain: 'tw.example.org' }) }).click()
    await opened(page, tr('domains.remove.title', { domain: 'tw.example.org' }))
  } },
  { name: 'dialog-sources', path: '/me/standing', after: async (page) => {
    await page.getByRole('button', { name: tr('standing.sources.aria', { name: '公用助理' }) }).click()
    await opened(page, tr('standing.sources.title', { name: '公用助理' }))
    await dialog(page).getByLabel(tr('standing.sources.label')).fill('203.0.113.7\n203.0.113.0/24')
  } },
  { name: 'dialog-key', path: '/me/standing', typed: ['報表助理'], after: async (page) => {
    await page.getByLabel(tr('common.label.name'), { exact: true }).fill('報表助理')
    await main(page).getByRole('combobox').selectOption('cursor')
    await page.getByRole('button', { name: tr('standing.add.action') }).click()
    await opened(page, tr('keyDialog.title', { name: '報表助理' }))
  } },
]
