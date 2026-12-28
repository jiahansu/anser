/** Screens of the regular backups. Walked by `../screens.spec.ts`. */
import type { Page } from '@playwright/test'
import type { BackupOut, BackupTarget } from '../../../src/api/types.ts'
import { expect, main, opened, tr, type Mock } from '../app.ts'
import type { MessageKey } from '../../../src/i18n/schema.ts'
import type { Screen } from './shared.ts'

const path = '/me/backup'
const card = (page: Page, heading: MessageKey) => main(page).getByRole('region', { name: tr(heading), exact: true })
const form = (page: Page) => main(page).getByRole('form', { name: tr('backup.settings.heading') })
const see = (heading: MessageKey) => (page: Page) => card(page, heading).scrollIntoViewIfNeeded()
const unfold = (page: Page, heading: MessageKey, label: MessageKey) => card(page, heading).locator('summary').filter({ hasText: tr(label) }).first().click()
const targets = async (mock: Mock) => ((await (await mock.get('/api/admin/backup')).json()) as BackupOut).targets
/** The two places of the scene, the one in use changed first. */
const change = async (mock: Mock, nas: Partial<BackupTarget>, ...more: BackupTarget[]) => {
  const [first, ...rest] = await targets(mock)
  await mock.do('backupHost', { targets: [{ ...first, ...nas }, ...rest, ...more] })
}
const save = (page: Page) => form(page).getByRole('button', { name: tr('common.action.save') }).click()
const pick = (page: Page, label: MessageKey, value: string) => form(page).getByLabel(tr(label)).selectOption(value)

/** A public key as the host tells it. */
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleExampleExampleExampleExampleExampleExa yanshu-backup'

export const screens: Screen[] = [
  { name: 'backup', path },
  { name: 'backup-forbidden', path, me: 'chen@example.com' },
  { name: 'backup-settings', path, after: (page) => form(page).scrollIntoViewIfNeeded() },
  // Every field that a period brings, and the notes: a month without the day, another zone than the browser's.
  { name: 'backup-monthly', path, before: (mock) => mock.do('backupHost', { offset: '+00:00' }), after: async (page) => {
    await pick(page, 'backup.settings.every', 'month')
    await pick(page, 'backup.settings.monthday', '31')
  } },
  { name: 'backup-hourly', path, after: (page) => pick(page, 'backup.settings.every', 'hours') },
  { name: 'backup-saved', path, after: async (page) => {
    await pick(page, 'backup.settings.every', 'week')
    await save(page)
    await expect(form(page).getByRole('status')).toHaveText(tr('backup.settings.taking'))
  } },
  { name: 'backup-refused', path, after: async (page) => {
    await form(page).getByLabel(tr('backup.settings.keep'), { exact: true }).fill('4')
    await save(page)
    await expect(form(page).getByRole('alert')).toHaveText(/\S/)
  } },
  // Straight after the installation: nothing but the host's own disk.
  { name: 'backup-new', path, seed: 'empty' },
  { name: 'backup-never', path, seed: 'empty', before: (mock) => mock.do('backupHost', { seen_at: null, targets: [] }) },
  { name: 'backup-running', path, before: async (mock) => {
    await mock.do('backUpNow', (await mock.user('lin@example.com')).id)
    await mock.do('backupStart')
  }, after: async (page) => {
    await main(page).getByRole('button', { name: tr('backup.now') }).click()
    await expect(card(page, 'backup.state.heading').getByRole('alert')).toHaveText(tr('errors.BACKUP_RUNNING'))
  } },
  { name: 'backup-off', path, before: async (mock) => mock.do('updateBackup', (await mock.user('lin@example.com')).id, { enabled: false }) },
  { name: 'backup-silent', path, before: (mock) => mock.do('backupSilent', 95) },
  // Away since last night: one copy waits on the host.
  { name: 'backup-waiting', path, before: async (mock) => {
    await mock.do('backupStart')
    await mock.do('backupFinish', 'target_away', { detail: 'ssh: connect to host nas.example.com port 22: Operation timed out' })
    await mock.do('backupHost', { waiting_at: new Date().toISOString() })
  } },
  { name: 'backup-failed', path, before: async (mock) => {
    await mock.do('backupStart')
    await mock.do('backupFinish', 'host_changed', { detail: 'Host key verification failed. nas.example.com: the key is SHA256:0123456789abcdefghijklmnopqrstuvwxyzABCDEFG, not the one that was confirmed.' })
  }, after: async (page) => {
    await unfold(page, 'backup.runs.heading', 'backup.runs.technical')
    await card(page, 'backup.runs.heading').scrollIntoViewIfNeeded()
  } },
  { name: 'backup-test-failed', path, before: async (mock) => {
    const { runs } = (await (await mock.get('/api/admin/backup')).json()) as BackupOut
    const at = new Date().toISOString()
    await mock.do('backupHost', { last_test: { at, result: 'failed' }, runs: [{ ...runs[0], id: 'test', kind: 'test', state: 'failed', started_at: at, problem: 'test_failed' }, ...runs] })
    const [first] = await targets(mock)
    await change(mock, { generations: first!.generations.map((item, n) => (n ? item : { ...item, trial: 'failed' })) })
  } },
  { name: 'backup-kept', path, after: see('backup.kept.heading') },
  { name: 'backup-kept-damaged', path, before: async (mock) => {
    const [first] = await targets(mock)
    await change(mock, { generations: first!.generations.map((item, n) => (n === 2 ? { ...item, damaged: true } : item)) })
  }, after: async (page) => {
    await unfold(page, 'backup.kept.heading', 'backup.kept.restore')
    await see('backup.kept.heading')(page)
  } },
  { name: 'backup-runs', path, before: async (mock) => {
    await mock.do('backupStart')
    await mock.do('backupFinish', null, { mended: 4 })
  }, after: async (page) => {
    await unfold(page, 'backup.runs.heading', 'backup.runs.earlier')
    await see('backup.runs.heading')(page)
  } },
  { name: 'backup-targets', path, after: async (page) => {
    await unfold(page, 'backup.target.heading', 'backup.target.change')
    await card(page, 'backup.target.heading').getByRole('button').scrollIntoViewIfNeeded()
  } },
  // Another machine with its key, a long place, encryption, one for restoring only.
  { name: 'backup-targets-many', path, before: async (mock) => {
    const [first, here] = await targets(mock)
    const long = 'backup@storage-taipei-research-and-development.example.org:/volume1/research-and-development/archives/yanshu'
    await change(mock, { place: '/srv/research-and-development/archives/yanshu', mounted_from: long },
      { ...first!, name: 'office', kind: 'ssh', place: long, mounted_from: null, encrypted_to: 'age1qyqszqgpqyq', hard_links: false, free: 3 * 1024 ** 3, key: { public: KEY, limited: false }, generations: [] },
      { ...here!, name: 'old-host', kind: 'folder', place: '/srv/old', usable: false, same_disk: null })
  }, after: async (page) => {
    await unfold(page, 'backup.target.heading', 'backup.target.publicKey')
    await see('backup.target.heading')(page)
  } },
  { name: 'dialog-backup-off', path, after: async (page) => {
    await form(page).getByRole('checkbox').uncheck()
    await save(page)
    await opened(page, tr('backup.turnOff.title'))
  } },
  { name: 'dialog-backup-fewer', path, before: async (mock) => {
    const { settings } = (await (await mock.get('/api/admin/backup')).json()) as BackupOut
    const [first] = await targets(mock)
    await mock.do('backupHost', { settings: { ...settings, keep: 7 } })
    await change(mock, { generations: [...first!.generations, ...first!.generations.filter((item) => item.kind === 'scheduled').slice(0, 2).map((item, n) => ({ ...item, name: `old${n}` }))] })
  }, after: async (page) => {
    await form(page).getByLabel(tr('backup.settings.keep'), { exact: true }).fill('5')
    await save(page)
    await opened(page, tr('backup.fewer.title', { n: 5 }))
  } },
  { name: 'dialog-backup-nearer', path, after: async (page) => {
    await pick(page, 'backup.settings.target', 'here')
    await save(page)
    await opened(page, tr('backup.nearer.title'))
  } },
  // The better place is there, and not in use.
  { name: 'backup-same-disk', path, before: async (mock) => mock.do('updateBackup', (await mock.user('lin@example.com')).id, { target: 'here' }) },
  { name: 'log-backup', path: '/log?action=backup_changed', before: async (mock) => mock.do('updateBackup', (await mock.user('lin@example.com')).id, { every: 'week', keep: 9, target: 'here' }) },
  { name: 'todo-backup', path: '/todo', before: async (mock) => {
    await mock.do('updateBackup', (await mock.user('lin@example.com')).id, { enabled: false, target: 'here' })
    await mock.do('backupHost', { last_test: { at: new Date().toISOString(), result: 'failed' } })
  }, after: (page) => page.getByRole('heading', { name: tr('todo.warnings.title') }).scrollIntoViewIfNeeded() },
]
