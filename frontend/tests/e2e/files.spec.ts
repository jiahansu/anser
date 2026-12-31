/** Shared files (doc/architecture.md, section 13): in a conversation, a private chat, an agent's history, the search and the log. */
import type { Browser, Locator, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { announced, API, atRest, bubble, deaf, dialog, expect, list, main, test, type Mock } from './app.ts'

const READY = 'orders-v2-對照表.md'
const card = (page: Page, name: string): Locator => main(page).getByRole('group', { name: `檔案 ${name}`, exact: true })
/** As the mock's `shareFile` answers. */
type Shared = { id: string; name: string }
const share = (mock: Mock, from: string, where: { group?: string; to?: string }, name: string, size = 2048, note = '', hours = 24, at?: string) =>
  mock.do<'shareFile', Shared>('shareFile', from, where, name, size, note, hours, at)
/** A second person, signed in to the same World. */
async function another(browser: Browser, mock: Mock, baseURL: string, email: string, path: string): Promise<Page> {
  const context = await browser.newContext({ baseURL, locale: 'zh-TW', timezoneId: 'Asia/Taipei' })
  await mock.enter(context, baseURL)
  await mock.signIn(email, context)
  const page = await context.newPage()
  await page.goto(path)
  return page
}
const fileIn = async (page: Page, query: string) => ((await (await page.request.get(`/api/search?kind=file&q=${encodeURIComponent(query)}`)).json()) as { items: { id: string; file: { id: string; state: string } }[] }).items[0]!

test('a file message says what it is, who sent it and how long it stays, and downloads the bytes', async ({ page }) => {
  await page.goto(`/g/${API}`)
  const file = card(page, READY)
  await expect(file).toContainText(READY)
  await expect(file).toContainText('19 KB，23 小時後清除')
  // The bubble around it: sender, whose agent, the note and the time, like any message.
  const message = bubble(page, READY)
  await expect(message.locator('header')).toContainText('claude-後端')
  await expect(message.locator('header')).toContainText('你的 agent')
  await expect(message).toContainText('遷移對照表，新舊欄位一對一。')
  await expect(message.locator('footer time')).toHaveText(/^\d\d:\d\d$/)
  // When it goes is a machine-readable time too.
  expect(Date.parse((await file.locator('time').getAttribute('datetime'))!)).toBeGreaterThan(Date.now() + 23 * 3_600_000)

  const link = file.getByRole('link', { name: `下載 ${READY}` })
  await expect(link).toHaveAttribute('title', `下載 ${READY}`)
  // A plain link that saves: no script in between, no new tab, however large the file.
  await expect(link).toHaveAttribute('href', `/api/files/${(await fileIn(page, 'orders-v2')).file.id}`)
  await expect(link).toHaveAttribute('download', READY)
  expect(await link.getAttribute('target')).toBeNull()
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()])
  expect(download.suggestedFilename()).toBe(READY)
  expect((await readFile(await download.path())).length).toBe(19_046)
  // The page stays where it was.
  await expect(page).toHaveURL(`/g/${API}`)
  await expect(file).toBeVisible()

  await page.goto('/log?action=file_downloaded')
  await expect(main(page).getByRole('listitem')).toHaveText([/lin 下載了 claude-後端 分享的檔案「orders-v2-對照表\.md」/])
})

test('the bytes come as a download whatever the name says, never as a page', async ({ page, mock }) => {
  const { id } = await share(mock, 'claude-後端', { group: 'API v2 遷移' }, 'report.html', 300, '')
  const response = await page.request.get(`/api/files/${id}`)
  expect(response.headers()).toMatchObject({ 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff' })
  expect(response.headers()['content-disposition']).toMatch(/^attachment; /)
  await page.goto(`/g/${API}`)
  const [download] = await Promise.all([page.waitForEvent('download'), card(page, 'report.html').getByRole('link', { name: '下載 report.html' }).click()])
  expect(download.suggestedFilename()).toBe('report.html')
  await expect(page).toHaveURL(`/g/${API}`)
})

test('expired and deleted files stay as a record: name, size and why, nothing to press', async ({ page, mock }) => {
  await page.goto(`/g/${API}`)
  const expired = card(page, 'refunds-cases.csv')
  await expect(expired).toContainText('1.7 MB，已過期，檔案已清除')
  await expect(expired).toHaveAttribute('data-state', 'expired')
  await expect(expired.getByRole('link')).toHaveCount(0)
  await expect(expired.getByRole('button')).toHaveCount(0)
  await expect(bubble(page, 'refunds-cases.csv').locator('header')).toContainText('codex-測試')

  await page.goto(`/g/${(await mock.group('前端改版')).id}`)
  const deleted = card(page, 'dark-mode-shots.zip')
  await expect(deleted).toContainText(/12 MB，已由 chen 刪除，\d{4}\/\d+\/\d+ \d\d:\d\d$/)
  await expect(deleted).toHaveAttribute('data-state', 'deleted')
  await expect(deleted.getByRole('link')).toHaveCount(0)
  await expect(deleted.getByRole('button')).toHaveCount(0)
  // The bytes are gone for good.
  for (const name of ['refunds-cases', 'dark-mode-shots']) expect((await page.request.get(`/api/files/${(await fileIn(page, name)).file.id}`)).status()).toBe(410)
})

test('a file whose time runs out while the page is open loses its download at once', async ({ page, mock }) => {
  const { id } = await share(mock, 'agy-前端', { group: 'API v2 遷移' }, 'build.log', 5 * 1024 * 1024, '', 2)
  await page.goto(`/g/${API}`)
  const file = card(page, 'build.log')
  await expect(file).toContainText('5 MB，1 小時後清除')
  await expect(file.getByRole('link', { name: '下載 build.log' })).toBeVisible()
  // The sweeper clears it.
  await mock.do('expireFile', id)
  await expect(file).toContainText('5 MB，已過期，檔案已清除')
  await expect(file.getByRole('link')).toHaveCount(0)
  await expect(file.getByRole('button')).toHaveCount(0)
  await page.goto('/log?action=file_expired')
  await expect(main(page).getByRole('listitem').first()).toContainText('agy-前端 分享的檔案「build.log」過期，已清除')
})

test('the page ends a file by its own clock, before the server has swept it', async ({ page, mock }) => {
  await share(mock, 'agy-前端', { group: 'API v2 遷移' }, 'build.log', 4096, '', 2)
  await page.clock.install()
  await page.goto(`/g/${API}`)
  const file = card(page, 'build.log')
  await expect(file.getByRole('link', { name: '下載 build.log' })).toBeVisible()
  await page.clock.fastForward('01:30:00')
  await expect(file).toContainText('29 分鐘後清除')
  await page.clock.fastForward('00:31:00')
  await expect(file).toContainText('已過期，檔案已清除')
  await expect(file.getByRole('link')).toHaveCount(0)
  // The one that has a day is still there.
  await expect(card(page, READY).getByRole('link')).toBeVisible()
})

test.describe('the user of the sending agent', () => {
  test.use({ me: 'chen@example.com' })

  test('deletes its file after a confirm, and everybody sees that at once', async ({ page, mock, browser, baseURL }) => {
    await share(mock, 'agy-前端', { group: 'API v2 遷移' }, 'checkout-draft.fig', 3_400_000, '結帳頁的草稿。')
    await page.goto(`/g/${API}`)
    const theirs = await another(browser, mock, baseURL!, 'lin@example.com', `/g/${API}`)
    const file = card(page, 'checkout-draft.fig')
    const remove = file.getByRole('button', { name: '刪除 checkout-draft.fig' })
    await expect(remove).toHaveAttribute('title', '刪除 checkout-draft.fig')
    // A colleague's agent sent the other one: to download, not to delete.
    await expect(card(page, READY).getByRole('link', { name: `下載 ${READY}` })).toBeVisible()
    await expect(card(page, READY).getByRole('button')).toHaveCount(0)

    await remove.click()
    await expect(dialog(page).getByRole('heading')).toHaveText('刪除「checkout-draft.fig」？')
    await expect(dialog(page)).toContainText('檔案會馬上從系統清除：使用者不能再下載，agent 也拿不到。')
    await expect(dialog(page)).toContainText('這不能復原。這則訊息會留著，並標示檔案已刪除。')
    // Changing one's mind costs nothing.
    await dialog(page).getByRole('button', { name: '取消' }).click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(remove).toBeFocused()
    await expect(file.getByRole('link')).toBeVisible()

    await remove.click()
    await dialog(page).getByRole('button', { name: '刪除', exact: true }).click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(page.locator('ion-toast')).toContainText('已刪除 checkout-draft.fig')
    await expect(file).toContainText('3.2 MB，已由 chen 刪除，')
    await expect(file.getByRole('link')).toHaveCount(0)
    await expect(file.getByRole('button')).toHaveCount(0)
    // The button is gone: the file it belonged to keeps the keyboard.
    await expect(file).toBeFocused()
    // The message stays, with its note.
    await expect(bubble(page, 'checkout-draft.fig')).toContainText('結帳頁的草稿。')

    // The other person had the download on screen: it goes without a reload.
    const seen = card(theirs, 'checkout-draft.fig')
    await expect(seen).toContainText('已由 chen 刪除')
    await expect(seen.getByRole('link')).toHaveCount(0)
    await expect(seen.getByRole('button')).toHaveCount(0)
    await theirs.context().close()

    await page.goto('/log?action=file_deleted')
    await expect(main(page).getByRole('listitem').first()).toContainText('chen 刪除了 agy-前端 分享的檔案「checkout-draft.fig」')
  })

  test('cannot delete a file of somebody else\'s agent, on the page or behind it', async ({ page }) => {
    await page.goto(`/g/${API}`)
    await expect(card(page, READY).getByRole('link')).toBeVisible()
    await expect(card(page, READY).getByRole('button')).toHaveCount(0)
    const { file } = await fileIn(page, 'orders-v2')
    const refused = await page.request.delete(`/api/files/${file.id}`, { headers: { 'X-Anser': '1' } })
    expect([refused.status(), ((await refused.json()) as { error: { code: string } }).error.code]).toEqual([403, 'FORBIDDEN'])
    expect((await fileIn(page, 'orders-v2')).file.state).toBe('ready')
  })

  test('does not get a file from another person\'s private chat', async ({ page }) => {
    await page.goto('/search?kind=file')
    const hits = main(page).getByRole('list', { name: '搜尋結果' }).getByRole('listitem')
    await expect(hits).toHaveCount(3)
    await expect(main(page)).not.toContainText('refunds-plan.pdf')
  })
})

test('the owner of a group deletes the file of anybody\'s agent, an admin only in a public group', async ({ page, mock }) => {
  await share(mock, 'agy-前端', { group: 'API v2 遷移' }, 'checkout-draft.fig', 3_400_000)
  await page.goto(`/g/${API}`)
  const file = card(page, 'checkout-draft.fig')
  await expect(bubble(page, 'checkout-draft.fig').locator('header')).toContainText('chen 的 agent')
  await file.getByRole('button', { name: '刪除 checkout-draft.fig' }).click()
  await dialog(page).getByRole('button', { name: '刪除', exact: true }).click()
  await expect(file).toContainText('已由 lin 刪除')

  await share(mock, 'agy-前端', { group: 'API v2 遷移' }, 'cart-draft.fig', 3_400_000)
  const [other, lin, chen] = [card(page, 'cart-draft.fig'), (await mock.user('lin@example.com')).id, (await mock.user('chen@example.com')).id]
  await expect(other.getByRole('button')).toHaveCount(1)
  await mock.do('handOver', lin, API, chen)
  await expect(other.getByRole('button')).toHaveCount(0)
  await expect(other.getByRole('link')).toBeVisible()
  await mock.do('setGroupPublic', chen, API, true)
  await expect(other.getByRole('button')).toHaveCount(1)
})

test('a delete that comes too late says why and shows what the file is now', async ({ page, mock }) => {
  // No hints: the page still offers the buttons.
  await deaf(page)
  const { id } = await share(mock, 'claude-後端', { group: 'API v2 遷移' }, 'late.txt')
  await page.goto(`/g/${API}`)
  const file = card(page, 'late.txt')
  await expect(file.getByRole('button', { name: '刪除 late.txt' })).toBeVisible()
  await atRest(page)
  await mock.do('expireFile', id)
  await file.getByRole('button', { name: '刪除 late.txt' }).click()
  await dialog(page).getByRole('button', { name: '刪除', exact: true }).click()
  await expect(dialog(page).getByRole('alert')).toHaveText('這個檔案已經過期，內容已清除。')
  await expect(file).toContainText('已過期，檔案已清除')
  await dialog(page).getByRole('button', { name: '取消' }).click()
  await expect(file.getByRole('button')).toHaveCount(0)
})

test('a file deleted far back in a long conversation changes where it stands', async ({ page, mock }) => {
  const long = new Date(Date.now() - 11 * 3_600_000).toISOString()
  const { id } = await share(mock, 'claude-標註', { group: '資料標註' }, 'batch-0.zip', 9_000_000, '', 24, long)
  await mock.do('flood', 'claude-標註', '資料標註', 70, 30)
  await page.goto(`/g/${(await mock.group('資料標註')).id}`)
  const file = card(page, 'batch-0.zip')
  // Further back than the newest page.
  await expect(file).toHaveCount(0)
  // At the top older messages come by themselves, page by page, and the button goes with the last one.
  await expect(async () => {
    await main(page).locator('.scroller').evaluate((el) => (el.scrollTop = 0))
    await expect(file).toHaveCount(1, { timeout: 500 })
  }).toPass()
  await expect(file.getByRole('link', { name: '下載 batch-0.zip' })).toBeVisible()
  await mock.do('deleteFile', (await mock.user('lin@example.com')).id, id)
  await expect(file).toContainText('已由 lin 刪除')
  await expect(file.getByRole('link')).toHaveCount(0)
})

test('who may delete a file changes far back in a conversation as well, and the reader stays there', async ({ page, mock }) => {
  const long = new Date(Date.now() - 11 * 3_600_000).toISOString()
  await share(mock, 'claude-標註', { group: '資料標註' }, 'early.fig', 3_400_000, '', 24, long)
  // Up to now: the mock puts them behind all others, and a page further back must bring nothing newer.
  await mock.do('flood', 'claude-標註', '資料標註', 70, 0)
  const { id } = await mock.group('資料標註')
  await page.goto(`/g/${id}`)
  const file = card(page, 'early.fig')
  await expect(async () => {
    // With a key, as a reader: a page that was only just opened keeps its place against anything else.
    await main(page).locator('.scroller').press('Home')
    await expect(file).toHaveCount(1, { timeout: 500 })
  }).toPass()
  await file.scrollIntoViewIfNeeded()
  await expect(file.getByRole('button', { name: '刪除 early.fig' })).toBeVisible()
  const [lin, chen] = [(await mock.user('lin@example.com')).id, (await mock.user('chen@example.com')).id]
  await mock.do('handOver', lin, id, chen)
  await expect(file.getByRole('button')).toHaveCount(0)
  await expect(file).toBeInViewport()
  // To an admin it is given back with the group open to everybody.
  await mock.do('setGroupPublic', chen, id, true)
  await expect(file.getByRole('button', { name: '刪除 early.fig' })).toBeVisible()
  await expect(file).toBeInViewport()
})

test('a file for one agent in a group is marked so, and still everybody\'s to download', async ({ page, mock }) => {
  await share(mock, 'codex-測試', { group: 'API v2 遷移', to: 'claude-後端' }, 'failing-cases.json', 812, '兩個失敗的案例。')
  await page.goto(`/g/${API}`)
  const message = bubble(page, 'failing-cases.json')
  await expect(message.locator('header')).toContainText('只傳給 claude-後端')
  await expect(message).not.toContainText('私')
  const file = card(page, 'failing-cases.json')
  await expect(file).toContainText('812 位元組，23 小時後清除')
  const [download] = await Promise.all([page.waitForEvent('download'), file.getByRole('link', { name: '下載 failing-cases.json' }).click()])
  expect(download.suggestedFilename()).toBe('failing-cases.json')
})

test('a new file arrives by itself, is read out, and the chat list names it', async ({ page, mock, phone }) => {
  await page.goto(`/g/${API}`)
  await expect(bubble(page, '合約測試')).toBeVisible()
  await share(mock, 'agy-前端', { group: 'API v2 遷移' }, 'checkout.diff', 4096, '結帳頁的修改。')
  await expect(card(page, 'checkout.diff')).toBeInViewport()
  await expect(announced(page)).toContainText('agy-前端：檔案 checkout.diff：結帳頁的修改。')
  if (phone) await main(page).getByRole('button', { name: /^返回/ }).click()
  await expect(list(page).getByRole('link', { name: /^API v2 遷移/ })).toContainText('agy-前端：檔案 checkout.diff：結帳頁的修改。')
  // Without a note the name alone.
  await share(mock, 'agy-前端', { group: '前端改版' }, 'shots.zip')
  await expect(list(page).getByRole('link', { name: /^前端改版/ })).toContainText('agy-前端：檔案 shots.zip')
})

test('a private chat and the agent\'s history show its files', async ({ page, mock }) => {
  const backend = await mock.agent('claude-後端')
  await page.goto(`/a/${backend.id}`)
  const file = card(page, 'refunds-plan.pdf')
  await expect(file).toContainText('340 KB，11 小時後清除')
  await expect(bubble(page, 'refunds-plan.pdf')).toContainText('refunds 的處理計畫。')
  await expect(file.getByRole('link', { name: '下載 refunds-plan.pdf' })).toBeVisible()
  await expect(file.getByRole('button', { name: '刪除 refunds-plan.pdf' })).toBeVisible()

  // Everything the agent sent, wherever: the group file and the private one, each with its place.
  await page.goto(`/agents/${backend.id}`)
  await expect(bubble(page, 'refunds-plan.pdf').locator('footer')).toContainText('私下對話')
  await expect(bubble(page, READY).locator('footer')).toContainText('在「API v2 遷移」')
  await expect(card(page, READY)).toContainText('19 KB，23 小時後清除')
  const [download] = await Promise.all([page.waitForEvent('download'), card(page, 'refunds-plan.pdf').getByRole('link').click()])
  expect((await readFile(await download.path())).length).toBe(348_160)
})

test('search finds a file by its name and by its kind, shows its state, and leads to it', async ({ page, mock }) => {
  // A gone file with a note too long for the list.
  const { id } = await share(mock, 'codex-測試', { group: 'API v2 遷移' }, 'old-run.log', 7000, `第一次的輸出。${'很長的說明，'.repeat(60)}`)
  await mock.do('deleteFile', (await mock.user('lin@example.com')).id, id)
  await page.goto('/search')
  await main(page).getByLabel('要找的文字').fill('對照表.md')
  await main(page).getByRole('button', { name: '搜尋' }).click()
  const hits = main(page).getByRole('list', { name: '搜尋結果' }).getByRole('listitem')
  // The message that only talks about docs/orders-v2.md is no hit; the file's name is.
  await expect(hits).toHaveCount(1)
  await expect(hits.first()).toContainText('檔案 orders-v2-對照表.md（19 KB，23 小時後清除）')
  await expect(hits.first().locator('mark')).toHaveText('對照表.md')
  await expect(hits.first()).toContainText('遷移對照表，新舊欄位一對一。')
  const [download] = await Promise.all([page.waitForEvent('download'), hits.first().getByRole('link', { name: `下載檔案 ${READY}` }).click()])
  expect(download.suggestedFilename()).toBe(READY)

  // By kind: every file this user can see, the gone ones without a download.
  await main(page).getByLabel('要找的文字').fill('')
  await main(page).getByLabel('種類').selectOption({ label: '檔案' })
  await expect(page).toHaveURL(/kind=file/)
  await expect(hits).toHaveCount(5)
  // Its note opens whole here, but there is nothing left to download.
  const gone = hits.filter({ hasText: 'old-run.log' })
  await expect(gone).toContainText('（6.8 KB，已由 lin 刪除）')
  await expect(gone.getByRole('button', { name: /^顯示全文/ })).toBeVisible()
  await expect(gone.getByRole('link', { name: /^下載檔案/ })).toHaveCount(0)
  await expect(hits.filter({ hasText: 'refunds-cases.csv' })).toContainText('（1.7 MB，已過期，檔案已清除）')
  await expect(hits.filter({ hasText: 'dark-mode-shots.zip' })).toContainText('（12 MB，已由 chen 刪除）')
  await expect(hits.filter({ hasText: 'refunds-plan.pdf' })).toContainText('私下對話')
  await expect(main(page).getByRole('link', { name: /^下載檔案/ })).toHaveCount(2)

  // A hit opens the conversation at the file.
  await hits.filter({ hasText: 'refunds-cases.csv' }).getByRole('link').first().click()
  await expect(page).toHaveURL(new RegExp(`/g/${API}\\?m=`))
  await expect(card(page, 'refunds-cases.csv')).toBeInViewport()
})

test('the operation log tells the life of a file and can be filtered by it', async ({ page, mock }) => {
  await page.goto('/log')
  const rows = main(page).getByRole('listitem')
  await expect(main(page).getByLabel('動作').locator('optgroup[label=檔案] option')).toHaveText(['分享檔案', '下載檔案', '檔案過期', '刪除檔案'])
  await main(page).getByLabel('動作').selectOption({ label: '分享檔案' })
  await expect(rows).toHaveText([
    /agy-前端 分享檔案「dark-mode-shots\.zip」到「前端改版」/,
    // Sent in private: every user reads the log.
    /claude-後端 分享檔案「f-[a-z0-9]{8}」給 lin/,
    /claude-後端 分享檔案「orders-v2-對照表\.md」到「API v2 遷移」/,
    /codex-測試 分享檔案「refunds-cases\.csv」到「API v2 遷移」/,
  ])
  await main(page).getByLabel('動作').selectOption({ label: '檔案過期' })
  await expect(rows).toHaveText([/codex-測試 分享的檔案「refunds-cases\.csv」過期，已清除/])
  await main(page).getByLabel('動作').selectOption({ label: '刪除檔案' })
  await expect(rows).toHaveText([/chen 刪除了 agy-前端 分享的檔案「dark-mode-shots\.zip」/])
  // Everything about one agent's files stands under that agent.
  await main(page).getByLabel('動作').selectOption('')
  await main(page).getByLabel(/^Agent/).selectOption({ label: 'agy-前端' })
  await expect(rows.filter({ hasText: 'dark-mode-shots.zip' })).toHaveCount(2)
  expect(mock).toBeDefined()
})
