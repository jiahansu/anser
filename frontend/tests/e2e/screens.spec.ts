/** Every screen at every width: axe, sideways scrolling, target size, selects that cut their choice, uneven buttons
    (`buttons.ts`), 200% text; in English also that nothing of ours is left in Chinese. In zh-CN the screens of `SIMPLIFIED`
    alone: its texts are as long as those in zh-TW. SHOTS=<dir> also saves a picture of each. The screens: one list per part
    of the app, `screens/`. */
import { checkScreen, expect, main, settled, test, tr } from './app.ts'
import { screens as backup } from './screens/backup.ts'
import { screens as computers } from './screens/computers.ts'
import { uneven } from './buttons.ts'
import { screens as shell } from './screens/g1.ts'
import { screens as records } from './screens/g2.ts'
import { screens as door } from './screens/g3.ts'
import { screens as conversations } from './screens/g4.ts'
import { screens as administration } from './screens/g5.ts'
import { screens as forms } from './screens/g6.ts'
import { screens as help } from './screens/g7.ts'
import { screens as buttons } from './screens/buttons.ts'
import { screens as people } from './screens/people.ts'
import { screens as looks } from './screens/looks.ts'
import { screens as mentions } from './screens/mentions.ts'

const SCREENS = [...shell, ...records, ...door, ...conversations, ...administration, ...forms, ...help, ...backup, ...people, ...looks, ...mentions, ...computers, ...buttons]

/** One of each kind of page, and the longest texts. */
const SIMPLIFIED = new Set([
  ...['login', 'login-failed', 'account-pending', 'chats', 'group', 'group-start', 'group-info', 'group-written', 'group-paused', 'group-message-menu', 'group-reply', 'group-replied', 'group-attached', 'group-file-picture', 'group-video', 'group-announcement-open', 'direct-public', 'direct-lead', 'agents', 'agent-info', 'agent-info-open', 'agent-info-unknown', 'agent-info-forgotten', 'agent-info-colleague', 'agent-info-public'],
  ...['todo', 'todo-joins', 'todo-join-wrong-code', 'todo-warnings', 'dialog-create-group', 'dialog-kick', 'dialog-group-icon', 'dialog-picture', 'dialog-announcement-by-agent', 'dialog-announcement-overtaken', 'search-results', 'log'],
  ...['profile', 'connect', 'connect-prompt', 'connect-code', 'connect-notes', 'connect-hermes', 'connect-approve', 'connect-by-hand', 'connect-public', 'standing', 'standing-steps', 'users', 'help', 'help-playing', 'about'],
  ...['people-many', 'group-public-owner', 'dialog-invite-email', 'dialog-invite-done', 'dialog-hand-over', 'dialog-remove-person-public', 'dialog-make-private', 'dialog-leave', 'group-paused-others', 'group-people-events', 'group-missing-unsent', 'people-list', 'person', 'person-disabled', 'group-people-chat', 'news-several', 'dialog-avatar', 'group-mention-list', 'chats-mentioned'],
  ...['backup', 'backup-settings', 'backup-failed', 'backup-targets', 'dialog-backup-off', 'dialog-backup-fewer', 'todo-backup', 'log-backup'],
  ...['computer', 'computer-waits', 'computer-add-agent', 'todo-computer', 'todo-cut-begun', 'todo-asks', 'dialog-open-as', 'dialog-launch', 'dialog-launch-no-folder', 'agent-info-computer'],
])

test('every screen has a name of its own', () => {
  const names = SCREENS.map(({ name }) => name)
  expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([])
  expect([...SIMPLIFIED].filter((name) => !names.includes(name))).toEqual([])
})

// The walk's own measures: each once on a fault that is made here, or a later change could blind it unnoticed.
test('the walk waits for the screen, not for the start-up card that stands before it', async ({ page }) => {
  await page.route('**/api/me', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1200))
    await route.continue()
  })
  await page.goto('/todo')
  await settled(page)
  // Counted at once: an expectation that waits would hide what `settled` did not wait for.
  expect([await page.locator('main.boot').count(), await page.getByRole('region', { name: tr('todo.region') }).count()]).toEqual([0, 1])
})

test('the walk sees a select that cuts its choice short', async ({ page }) => {
  await page.goto('/log?action=standing_disabled')
  await settled(page)
  await checkScreen(page)
  await main(page).locator('select').first().evaluate((select) => (select.style.width = '9rem'))
  await expect(checkScreen(page)).rejects.toThrow(/select cuts its choice \(\d+ > \d+\)/)
})

for (const { name, path = '/', before, after, me = 'lin@example.com', seed = 'full', typed, boot, film = false } of SCREENS) {
  test.describe(() => {
    test.use({ me, seed, film })
    test(name, { tag: SIMPLIFIED.has(name) ? '@cn' : [] }, async ({ page, mock, narrow }, testInfo) => {
      await before?.(mock, page)
      await page.goto(typeof path === 'string' ? path : await path(mock))
      await settled(page, { boot })
      await after?.(page, mock, narrow)
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}-${testInfo.project.name}.png` })
      await checkScreen(page, typed)
      // Between and beyond the widths of the projects, where a row just has room or just has none.
      const { width, height } = page.viewportSize()!
      if (width === 1440)
        for (const other of [1920, 1024, 600]) {
          await page.setViewportSize({ width: other, height })
          await page.evaluate(() => new Promise((resolve) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 50)))
          expect(await page.evaluate(uneven), `at ${other} px`).toEqual([])
        }
    })
  })
}
