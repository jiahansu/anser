/** People who write to each other in private: where one finds them, the chat, who sees it; and the dialog after an update. */
import type { Browser, Page } from '@playwright/test'
import { VERSIONS } from '../../src/lib/versions.ts'
import { API, bubble, composer, dialog, expect, info, list, main, messageMenu, type Mock, opened, settled, test } from './app.ts'
import { lunch, people, writing } from './screens/people.ts'

const rail = (page: Page) => page.getByRole('navigation', { name: '主選單' })
const field = (page: Page) => main(page).getByRole('textbox', { name: '訊息內容', exact: true })
/** The same World in the browser of somebody else. */
async function as(name: string, mock: Mock, browser: Browser, baseURL: string): Promise<Page> {
  const context = await browser.newContext({ baseURL, locale: 'zh-TW', viewport: { width: 1280, height: 800 } })
  await mock.enter(context, baseURL)
  await mock.signIn(`${name}@example.com`, context)
  return context.newPage()
}

test('from the main menu to a person, and what both write arrives at once', async ({ page, mock, browser, baseURL, phone }) => {
  await writing(mock)
  await page.goto('/chats')
  await rail(page).getByRole('link', { name: '使用者', exact: true }).click()
  await expect(list(page).getByRole('heading', { level: 1, name: '使用者' })).toBeFocused()
  // Nobody who never signed in, no account that waits or is disabled, and not oneself.
  await expect(list(page).getByRole('listitem')).toHaveCount(7)
  await expect(list(page).getByRole('status')).toHaveText('7 位使用者')
  await list(page).getByRole('searchbox').fill('hsu')
  await expect(list(page).getByRole('listitem')).toHaveCount(1)
  // A press anywhere on the row.
  await list(page).getByText('hsu@example.com').click({ position: { x: 4, y: 4 }, force: true })
  await expect(main(page).getByRole('heading', { level: 2, name: 'hsu' })).toBeFocused()
  await expect(main(page).getByText('只有你們兩人和能登入主機或拿到備份的人看得到')).toBeVisible()
  await expect(main(page).locator('header').getByText('hsu@example.com')).toBeVisible()
  await field(page).fill('下午的示範你會在嗎？')
  await composer(page).getByRole('button', { name: '傳送' }).click()
  await expect(bubble(page, '下午的示範你會在嗎？')).toBeVisible()
  await expect(bubble(page, '下午的示範你會在嗎？')).not.toContainText('已讀')

  const other = await as('hsu', mock, browser, baseURL!)
  await other.goto('/chats')
  const entry = list(other).getByRole('link', { name: /^lin/ })
  await expect(entry).toContainText('下午的示範你會在嗎？')
  await expect(entry).toContainText('1')
  await entry.click()
  await expect(bubble(page, '下午的示範你會在嗎？')).toContainText('已讀')
  await field(other).fill('會，我三點到。')
  await composer(other).getByRole('button', { name: '傳送' }).click()
  await expect(bubble(page, '會，我三點到。')).toBeVisible()
  await other.context().close()

  if (phone) await main(page).getByRole('button', { name: /^返回/ }).click()
  else await rail(page).getByRole('link', { name: /^對話/ }).click()
  await page.goto('/chats')
  await expect(list(page).getByRole('link', { name: /^hsu/ })).toContainText('會，我三點到。')
})

test('the chat is for the two alone: by its address nobody else gets in', async ({ page, mock }) => {
  const { hsu } = await lunch(mock)
  await mock.signIn('chen@example.com')
  await page.goto('/chats')
  await settled(page)
  await expect(list(page).getByRole('link', { name: /^(hsu|lin)/ })).toHaveCount(0)
  // The same address is chen's own chat with hsu, and that is empty.
  await page.goto(`/p/${hsu}`)
  await expect(main(page).getByRole('heading', { level: 2, name: 'hsu' })).toBeVisible()
  await expect(main(page).getByText('下午的示範你會在嗎？')).toHaveCount(0)
  await page.goto('/p/u-nobody')
  await expect(main(page).getByRole('alert')).toContainText('找不到這個帳號。')
})

test('an answer, a file and a search lead back into it', async ({ page, mock, phone }) => {
  const { hsu } = await lunch(mock)
  await page.goto(`/p/${hsu}`)
  await (await messageMenu(page, bubble(page, '好，我先看一遍。'), phone)).getByRole('menuitem', { name: '回覆', exact: true }).click()
  await main(page).locator('input[type=file]').first().setInputFiles({ name: 'demo.md', mimeType: 'text/markdown', buffer: Buffer.from('# demo') })
  await field(page).fill('這是最新版。')
  await composer(page).getByRole('button', { name: '傳送' }).click()
  await expect(main(page).getByText('demo.md', { exact: true })).toBeVisible()
  await expect(bubble(page, '這是最新版。')).toContainText('好，我先看一遍。')
  await page.goto('/search?q=' + encodeURIComponent('最新版'))
  const hit = main(page).getByRole('link', { name: /最新版/ })
  await expect(hit).toHaveCount(1)
  await hit.click()
  await expect(page).toHaveURL(new RegExp(`/p/${hsu}\\?m=`))
})

test('a disabled account: what was written stays, and nothing more can be sent', async ({ page, mock }) => {
  const { me, hsu } = await lunch(mock)
  await page.goto(`/p/${hsu}`)
  await expect(field(page)).toBeVisible()
  await mock.do('decideUser', me, hsu, 'disable')
  await expect(main(page).getByText('hsu 的帳號已停用，不能再傳訊息。')).toBeVisible()
  await expect(field(page)).toHaveCount(0)
  await expect(bubble(page, '好，我先看一遍。')).toBeVisible()
})

test('in the details of a group: beside everybody who can be written to', async ({ page, mock }) => {
  await writing(mock)
  await mock.do('addUser', 'never@example.com', 'never', 'active')
  const me = (await mock.user('lin@example.com')).id
  for (const name of ['hsu', 'never']) await mock.do('invite', me, API, `${name}@example.com`)
  await page.goto(`/g/${API}/info`)
  await expect(people(page).getByRole('link')).toHaveCount(2)
  await expect(people(page).getByRole('link', { name: '私訊 chen' })).toBeVisible()
  await people(page).getByRole('link', { name: '私訊 hsu' }).click()
  await expect(main(page).getByRole('heading', { level: 2, name: 'hsu' })).toBeVisible()
  await expect(info(page)).toHaveCount(0)
})

test('after an update what is new is said once, and closed by its cross or Escape alone', async ({ page, mock }) => {
  const [current, before] = VERSIONS
  await mock.do('setNewsSeen', 'lin@example.com', before!.version)
  await page.goto('/chats')
  await opened(page, '更新內容')
  await expect(dialog(page).getByRole('heading', { level: 3 })).toHaveText([`版本 ${current.version}`])
  await expect(dialog(page).getByRole('heading', { level: 2 })).toBeFocused()
  await page.mouse.click(3, 3)
  await page.waitForTimeout(400)
  await expect(dialog(page).getByRole('heading', { level: 2 })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('body')).not.toBeFocused()
  await page.reload()
  await settled(page)
  await expect(dialog(page)).toHaveCount(0)
  // Another browser of the same account.
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await settled(page)
  await expect(dialog(page)).toHaveCount(0)
})

test('what is new waits for no reader: nothing below it is read, and it comes again until it is closed', async ({ page, mock }) => {
  const { me, hsu } = await lunch(mock)
  await mock.do('setNewsSeen', 'lin@example.com', '1.0.0')
  await page.goto(`/p/${hsu}`)
  await opened(page, '更新內容')
  await page.reload()
  await opened(page, '更新內容')
  const marks: string[] = []
  page.on('request', (request) => request.url().endsWith('/direct/read') && marks.push(request.url()))
  await mock.do('sendToPerson', hsu, me, '你看到了嗎？')
  await expect(bubble(page, '你看到了嗎？')).toBeAttached()
  await page.waitForTimeout(400)
  expect(marks).toEqual([])
  await page.keyboard.press('Escape')
  await expect.poll(() => marks.length).toBe(1)
})

test('Escape closes the dialog on top alone', async ({ page, mock }) => {
  await mock.do('setNewsSeen', 'lin@example.com', '1.0.0')
  await page.goto(`/g/${API}/info`)
  await opened(page, '更新內容')
  // As a draft that was kept opens it by itself.
  await info(page).getByRole('button', { name: '寫公告' }).evaluate((button: HTMLElement) => button.click())
  await expect(page.locator('ion-modal.show-modal')).toHaveCount(2)
  await page.waitForTimeout(400)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  await expect(page.getByRole('heading', { level: 2, name: '更新內容', includeHidden: true })).toBeAttached()
})

test('nobody is told what is new before they are in', async ({ page, mock }) => {
  await mock.do('setNewsSeen', 'wang@example.com', '1.0.0')
  await mock.signIn('wang@example.com')
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '等待管理員核准' })).toBeVisible()
  await page.waitForTimeout(400)
  await expect(dialog(page)).toHaveCount(0)
})

test('two people of one name: their addresses tell them apart', async ({ page, mock }) => {
  const { me } = await lunch(mock)
  const other = await mock.do<'addUser', { id: string }>('addUser', 'hsu@example.org', 'hsu', 'active')
  await mock.do('sendToPerson', other.id, me, '我是另一個 hsu。')
  await page.goto('/chats')
  await expect(list(page).getByRole('link', { name: /^hsu/ })).toHaveCount(2)
  for (const address of ['hsu@example.com', 'hsu@example.org']) await expect(list(page).getByRole('link', { name: /^hsu/ }).filter({ hasText: address })).toHaveCount(1)
})

test('every version that was missed is in it; a new account has seen them all', async ({ page, mock }) => {
  await mock.do('setNewsSeen', 'lin@example.com', '1.0.0')
  await page.goto('/chats')
  await opened(page, '更新內容')
  await expect(dialog(page).getByRole('heading', { level: 3 })).toHaveText(VERSIONS.slice(0, -1).map(({ version }) => `版本 ${version}`))
  await dialog(page).getByRole('button', { name: '關閉' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await mock.do('setNewsSeen', 'chen@example.com', null)
  await mock.signIn('chen@example.com')
  await page.goto('/chats')
  await settled(page)
  await expect(dialog(page)).toHaveCount(0)
})
