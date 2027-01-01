/** Pictures and files that a person sends from the page (doc/architecture.md, section 13, "From the web page"). */
import type { Locator, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { announced, API, bubble, composer, dialog, expect, list, main, opened, test } from './app.ts'
import { black, BLUE, choose, colour, drag, media, paste, picture, plain, png } from './attached.ts'

const tray = (page: Page) => composer(page).getByRole('list', { name: '附上的檔案' })
const text = (page: Page) => composer(page).getByLabel('訊息內容')
const send = (page: Page) => composer(page).getByRole('button', { name: '廣播' })
const card = (page: Page, name: string): Locator => main(page).getByRole('group', { name: `檔案 ${name}`, exact: true })
const preview = (page: Page, name: string) => card(page, name).getByRole('button', { name: `放大 ${name}` })
/** The messages of a group as an agent or another person gets them, oldest first. */
const messages = async (page: Page, path = `/api/groups/${API}/messages`) =>
  ((await (await page.request.get(path)).json()) as { items: { kind: string; text: string; mine: boolean; audience: string; to: { name: string } | null; file: { id: string; name: string } | null }[] }).items.reverse()
/** Every upload of the page, by the file's size. */
function uploads(page: Page): number[] {
  const seen: number[] = []
  page.on('request', (request) => request.method() === 'PUT' && seen.push(Number(request.headers()['content-length'] ?? request.postDataBuffer()?.length ?? 0)))
  return seen
}

test.beforeEach(async ({ page }) => {
  await page.goto(`/g/${API}`)
  await expect(send(page)).toBeVisible()
})

test('a picture and a file go out with one text: seen before, one message each after, the words with the first', async ({ page, isMobile }) => {
  const shot = picture('錯誤畫面.png')
  // The system's own picker: any file, several at once.
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), composer(page).getByRole('button', { name: '附加檔案' }).click()])
  expect(picker.isMultiple()).toBe(true)
  await expect(composer(page).locator('input[type=file]')).not.toHaveAttribute('accept')
  await picker.setFiles([shot, plain('refunds.csv', 3000, 'text/csv')])
  await expect(tray(page).getByRole('listitem')).toHaveText([/^錯誤畫面\.png\d+ 位元組$/, /^refunds\.csv2\.9 KB$/])
  await expect(announced(page)).toHaveText('已附上 2 個檔案')
  // A small look at the picture; a sign for the other one.
  await expect.poll(() => colour(tray(page).locator('canvas'))).toEqual(BLUE)
  await expect(tray(page).locator('canvas')).toHaveCount(1)
  // On a computer the words come next; a phone keeps its keyboard down.
  if (isMobile) await expect(text(page)).not.toBeFocused()
  else await expect(text(page)).toBeFocused()

  await text(page).fill('這個畫面對不上報表。')
  await send(page).click()
  await expect(tray(page)).toHaveCount(0)
  await expect(announced(page)).toHaveText('已廣播')
  await expect(text(page)).toHaveValue('')
  await expect(card(page, 'refunds.csv')).toBeInViewport()
  const sent = (await messages(page)).slice(-2)
  expect(sent.map(({ kind, text, mine, audience, file }) => [kind, file?.name, text, mine, audience])).toEqual([
    ['file', '錯誤畫面.png', '這個畫面對不上報表。', true, 'group'],
    ['file', 'refunds.csv', '', true, 'group'],
  ])

  // As every shared file: how long it stays, download, and delete for the person who sent it.
  await expect(bubble(page, 'refunds.csv').locator('header')).toHaveText('你')
  await expect(card(page, 'refunds.csv')).toContainText('2.9 KB，')
  await expect(card(page, 'refunds.csv').getByRole('button', { name: '刪除 refunds.csv' })).toBeVisible()
  const [download] = await Promise.all([page.waitForEvent('download'), card(page, '錯誤畫面.png').getByRole('link', { name: '下載 錯誤畫面.png' }).click()])
  expect((await readFile(await download.path())).equals(shot.buffer)).toBe(true)
  // The picture itself stands in the conversation.
  await preview(page, '錯誤畫面.png').scrollIntoViewIfNeeded()
  await expect.poll(() => colour(preview(page, '錯誤畫面.png').locator('canvas'))).toEqual(BLUE)
})

test('a file alone needs no words, also in a private chat, where it stays between the two', async ({ page, mock, browser, baseURL }) => {
  const backend = await mock.agent('claude-後端')
  await page.goto(`/a/${backend.id}`)
  await choose(composer(page), plain('notes.txt'))
  await expect(tray(page)).toContainText('notes.txt')
  await composer(page).getByRole('button', { name: '傳送' }).click()
  await expect(card(page, 'notes.txt')).toBeInViewport()
  await expect(announced(page)).toHaveText('已傳給 claude-後端')
  const last = (await messages(page, `/api/agents/${backend.id}/direct`)).at(-1)!
  expect([last.kind, last.text, last.file?.name]).toEqual(['file', '', 'notes.txt'])

  const other = await browser.newContext({ baseURL })
  await mock.enter(other, baseURL!)
  await mock.signIn('chen@example.com', other)
  expect((await other.request.get(`/api/files/${last.file!.id}`)).status()).toBe(404)
  await other.close()
  // The log says that a file was sent, not what it is called.
  await page.goto('/log?action=file_shared')
  const row = main(page).getByRole('listitem').first()
  await expect(row).toContainText(`lin 分享檔案「${last.file!.id}」`)
  await expect(main(page)).not.toContainText('notes.txt')
})

test('what was attached can be taken out again, and Enter sends the rest', async ({ page, isMobile }) => {
  const asked: string[] = []
  page.on('request', (request) => request.method() !== 'GET' && asked.push(`${request.method()} ${new URL(request.url()).pathname}`))
  await choose(composer(page), plain('a.txt'), plain('b.txt'), plain('c.txt'))
  const remove = (name: string) => tray(page).getByRole('button', { name: `移除 ${name}` })
  // The keyboard goes on to the next one, and at the end to the text.
  await remove('b.txt').press('Enter')
  await expect(remove('c.txt')).toBeFocused()
  await remove('c.txt').press('Enter')
  await expect(remove('a.txt')).toBeFocused()
  await remove('a.txt').press('Enter')
  await expect(tray(page)).toHaveCount(0)
  await expect(text(page)).toBeFocused()
  // Nothing left the device yet. Nothing attached and nothing written: nothing to send.
  await expect(send(page)).toBeDisabled()
  if (!isMobile) await text(page).press('Enter')
  expect(asked.filter((line) => !line.endsWith('/read'))).toEqual([])

  await choose(composer(page), plain('a.txt'))
  await expect(tray(page)).toContainText('a.txt')
  if (isMobile) await send(page).click()
  else await text(page).press('Enter')
  await expect(card(page, 'a.txt')).toBeVisible()
})

test('a screenshot is pasted, and a copied table stays text', async ({ page }) => {
  // Every screenshot has the same name.
  expect(await paste(text(page), [picture('image.png')])).toBe(true)
  await expect(tray(page).getByRole('listitem')).toHaveCount(1)
  expect(await paste(text(page), [picture('image.png')], { 'text/html': '<img src="x">' })).toBe(true)
  await expect(tray(page).getByRole('listitem')).toContainText(['image.png', 'image-2.png'])
  // A spreadsheet puts a picture of the cells beside their text.
  expect(await paste(text(page), [picture('image.png')], { 'text/html': '<table>…</table>', 'text/plain': '1\t2' })).toBe(false)
  expect(await paste(text(page), [], { 'text/plain': 'only words' })).toBe(false)
  await expect(tray(page).getByRole('listitem')).toHaveCount(2)
})

test('files are dropped on the conversation; beside it a drop does nothing', async ({ page, phone }) => {
  const conversation = main(page).locator('.scroller')
  const sign = main(page).getByText('放開就附上')
  expect(await drag(page, 'dragover', conversation, [plain('a.txt')])).toBe(true)
  await expect(sign).toBeVisible()
  // Out of the window again.
  await drag(page, 'dragleave', conversation, [plain('a.txt')])
  await expect(sign).toHaveCount(0)
  await drag(page, 'dragover', conversation, [plain('a.txt')])
  expect(await drag(page, 'drop', conversation, [plain('a.txt'), picture('b.png')])).toBe(true)
  await expect(sign).toHaveCount(0)
  await expect(tray(page).getByRole('listitem')).toContainText(['a.txt', 'b.png'])
  if (phone) return
  // The browser would leave this page to show the file.
  expect(await drag(page, 'dragover', list(page), [plain('c.txt')])).toBe(true)
  await expect(sign).toHaveCount(0)
  expect(await drag(page, 'drop', list(page), [plain('c.txt')])).toBe(true)
  await expect(tray(page).getByRole('listitem')).toHaveCount(2)
})

test('sent in the moment after a paste: the picture goes along, and a refused one holds the words back', async ({ page }) => {
  const before = (await messages(page)).length
  // The limits of the server take their time.
  await page.route('**/api/help', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    await route.fulfill({ json: { ...((await (await route.fetch()).json()) as object), file_max_mb: 1 } })
  })
  await text(page).fill('看這張圖。')
  await paste(text(page), [picture('image.png')])
  await send(page).click()
  await send(page).click()
  await expect(card(page, 'image.png')).toBeVisible()
  await expect(text(page)).toHaveValue('')
  expect((await messages(page)).slice(before).map(({ text, file }) => [file?.name, text])).toEqual([['image.png', '看這張圖。']])

  await page.reload()
  await text(page).fill('還有這個。')
  await paste(text(page), [plain('big.zip', 1024 * 1024 + 1)])
  await send(page).click()
  await expect(composer(page).getByRole('alert')).toHaveText('超過 1 MB，沒有附上：big.zip')
  await expect(text(page)).toHaveValue('還有這個。')
  expect(await messages(page)).toHaveLength(before + 1)
})

test('a word in the making goes with a file when the button is pressed, one begun after Enter does not', async ({ page, browserName, isMobile }) => {
  test.skip(browserName !== 'chromium', 'only there a test can compose')
  const keys = await page.context().newCDPSession(page)
  const compose = (signs: string) => keys.send('Input.imeSetComposition', { text: signs, selectionStart: signs.length, selectionEnd: signs.length })
  const last = async () => (await messages(page)).slice(-1).map(({ text, file }) => [file?.name, text])
  await paste(text(page), [picture('first.png')])
  await expect(tray(page)).toContainText('first.png')
  await text(page).focus()
  await compose('ㄇㄧ')
  // A press that leaves the focus in the box, as on an iPhone: the keyboard stays.
  await send(page).evaluate((el: HTMLElement) => el.click())
  await expect(card(page, 'first.png')).toBeVisible()
  expect(await last()).toEqual([['first.png', 'ㄇㄧ']])
  await expect(text(page)).toHaveValue('')
  await expect(text(page)).toBeFocused()

  if (isMobile) return // Enter is a new line there
  await page.reload()
  let free = () => {}
  const gate = new Promise<void>((resolve) => (free = resolve))
  await page.route('**/api/help', async (route) => (await gate, await route.continue()))
  await paste(text(page), [picture('second.png')])
  await text(page).press('Enter')
  await compose('ㄋㄧ')
  free()
  await expect(card(page, 'second.png')).toBeVisible()
  expect(await last()).toEqual([['second.png', '']])
  await keys.send('Input.insertText', { text: '你' })
  await expect(text(page)).toHaveValue('你')
})

test('the button to send is on as soon as a file was chosen, and off when it is taken out again', async ({ page }) => {
  await expect(send(page)).toBeDisabled()
  let free = () => {}
  const gate = new Promise<void>((resolve) => (free = resolve))
  await page.route('**/api/help', async (route) => (await gate, await route.continue()))
  await paste(text(page), [picture('first.png')])
  // Not in the box yet.
  await expect(tray(page)).toHaveCount(0)
  await expect(send(page)).toBeEnabled()
  free()
  await expect(tray(page)).toContainText('first.png')
  await expect(send(page)).toBeEnabled()
  await tray(page).getByRole('button', { name: '移除 first.png' }).click()
  await expect(tray(page)).toHaveCount(0)
  await expect(send(page)).toBeDisabled()
  // Refused: nothing came into the box.
  await paste(text(page), [{ ...plain('empty.txt'), buffer: Buffer.alloc(0) }])
  await expect(composer(page).getByRole('alert')).toContainText('empty.txt')
  await expect(send(page)).toBeDisabled()
})

test('an upload shows how far it is and can be stopped: nothing is sent, nothing is lost', async ({ page, mock }) => {
  await mock.set({ uploadStall: 6 * 1024 * 1024 })
  const before = (await messages(page)).length
  await choose(composer(page), plain('film.bin', 24 * 1024 * 1024))
  await text(page).fill('給你看。')
  await send(page).click()
  const bar = composer(page).getByRole('progressbar', { name: '上傳進度' })
  await expect.poll(async () => Number(await bar.getAttribute('aria-valuenow'))).toBeGreaterThan(20)
  expect(Number(await bar.getAttribute('aria-valuenow'))).toBeLessThan(100)
  await expect(composer(page)).toContainText(/\d+%/)
  // What is on its way is not changed under it.
  await expect(send(page)).toBeDisabled()
  await expect(composer(page).getByLabel('傳給')).toBeDisabled()
  await expect(composer(page).getByRole('button', { name: '附加檔案' })).toBeDisabled()
  await expect(text(page)).not.toBeEditable()
  await expect(tray(page).getByRole('button')).toHaveCount(0)

  await composer(page).getByRole('button', { name: '取消' }).click()
  await expect(bar).toHaveCount(0)
  await expect(announced(page)).toHaveText('已停止上傳')
  await expect(composer(page).getByRole('alert')).toHaveCount(0)
  await expect(tray(page)).toContainText('film.bin')
  await expect(text(page)).toHaveValue('給你看。')
  expect(await messages(page)).toHaveLength(before)

  await mock.set({ uploadStall: null })
  await send(page).click()
  await expect(card(page, 'film.bin')).toBeVisible()
  await expect(bubble(page, 'film.bin')).toContainText('給你看。')
})

test('with several files the button to send stays in view: before, on the way and after a failure', async ({ page, mock }) => {
  await choose(composer(page), picture('錯誤畫面.png'), plain('refunds-report-2026-12.xlsx', 24 * 1024 * 1024), picture('IMG_4021.png'))
  await text(page).fill('結帳頁在這裡會出錯，報表在附件。')
  await expect(tray(page).getByRole('listitem')).toHaveCount(3)
  await expect(send(page)).toBeInViewport({ ratio: 1 })
  await mock.set({ uploadStall: 6 * 1024 * 1024 })
  await send(page).click()
  await expect(composer(page).getByRole('button', { name: '取消' })).toBeInViewport({ ratio: 1 })
  await expect(send(page)).toBeInViewport({ ratio: 1 })
  await composer(page).getByRole('button', { name: '取消' }).click()
  await page.route('**/files/up/**', (route) => route.abort())
  await send(page).click()
  await expect(composer(page).getByRole('alert')).toContainText('連不上伺服器')
  await expect(composer(page).getByRole('alert')).toBeInViewport({ ratio: 1 })
  await expect(send(page)).toBeInViewport({ ratio: 1 })
})

test('it stays in view also for one agent, below a hint, a refusal and a failure', async ({ page, isMobile }) => {
  const to = composer(page).getByLabel('傳給')
  await to.selectOption(await to.locator('option').filter({ hasText: 'codex-測試' }).getAttribute('value'))
  const button = composer(page).getByRole('button', { name: '傳送' })
  await text(page).fill('結帳頁在這裡會出錯，報表在附件，請先看第一張圖。')
  await choose(composer(page), picture('錯誤畫面.png'), plain('refunds.xlsx'))
  await expect(tray(page).getByRole('listitem')).toHaveCount(2)
  await expect(button).toBeInViewport({ ratio: 0.99 })
  await choose(composer(page), ...Array.from({ length: 10 }, (_, n) => plain(`${n}.txt`)))
  await expect(composer(page).getByRole('alert')).toHaveText('一次最多 10 個檔案，沒有附上：8.txt、9.txt')
  await expect(button).toBeInViewport({ ratio: 0.99 })
  await page.route('**/api/files', (route) => route.abort())
  await button.click()
  await expect(composer(page).getByRole('alert')).toContainText('連不上伺服器')
  await expect(button).toBeInViewport({ ratio: 0.99 })
  if (!isMobile) return
  // A phone on its side.
  await page.setViewportSize({ width: 844, height: 390 })
  await expect(button).toBeInViewport({ ratio: 0.99 })
})

test('with text at 200% an attached file still has a name', async ({ page }) => {
  await choose(composer(page), picture('錯誤畫面.png'))
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
  const name = tray(page).getByText('錯誤畫面.png')
  await name.scrollIntoViewIfNeeded()
  // Four of its characters, on one line.
  await expect.poll(async () => (await name.boundingBox())!.width).toBeGreaterThan(4 * 28)
  expect((await tray(page).getByRole('listitem').boundingBox())!.height).toBeLessThan(150)
})

test('after a failure a second press sends only what is missing, and the words go out once', async ({ page }) => {
  const sizes = uploads(page)
  const before = (await messages(page)).length
  await choose(composer(page), plain('a.txt', 1000), plain('b.txt', 2000))
  await text(page).fill('兩個檔案。')
  let broken = true
  await page.route('**/files/up/**', (route) => (broken && route.request().postDataBuffer()?.length === 2000 ? route.abort() : route.continue()))
  await send(page).click()
  await expect(composer(page).getByRole('alert')).toHaveText('b.txt：連不上伺服器，請檢查網路後再試一次。')
  await expect(text(page)).toHaveValue('兩個檔案。')
  await expect(tray(page).getByRole('listitem')).toHaveCount(2)
  expect(await messages(page)).toHaveLength(before)

  broken = false
  await send(page).click()
  await expect(tray(page)).toHaveCount(0)
  await expect(composer(page).getByRole('alert')).toHaveCount(0)
  expect(sizes).toEqual([1000, 2000, 2000])
  expect((await messages(page)).slice(before).map(({ text, file }) => [file?.name, text])).toEqual([['a.txt', '兩個檔案。'], ['b.txt', '']])
})

test('a sent message whose answer got lost is not sent twice', async ({ page, mock }) => {
  const before = (await messages(page)).length
  await mock.set({ loseSent: true })
  await choose(composer(page), plain('once.txt'))
  await text(page).fill('只傳一次。')
  await send(page).click()
  // The conversation tells the truth: it is there, so nothing waits in the box and nothing failed.
  await expect(card(page, 'once.txt')).toBeVisible()
  await expect(tray(page)).toHaveCount(0)
  await expect(text(page)).toHaveValue('')
  await expect(composer(page).getByRole('alert')).toHaveCount(0)
  expect(await messages(page)).toHaveLength(before + 1)
})

test('what the hub held too long is brought again without a word', async ({ page, mock }) => {
  const sizes = uploads(page)
  await choose(composer(page), plain('late.txt', 1500))
  let first = true
  await page.route(`**/api/groups/${API}/files`, async (route) => {
    if (first) await mock.do('forgetUploads')
    first = false
    await route.continue()
  })
  await send(page).click()
  await expect(card(page, 'late.txt')).toBeVisible()
  expect(sizes).toEqual([1500, 1500])
})

test('what cannot be sent is said when it is attached, with the limits of the server', async ({ page }) => {
  await page.route('**/api/help', async (route) => route.fulfill({ json: { ...((await (await route.fetch()).json()) as object), file_max_mb: 1, files_per_message: 3 } }))
  await choose(composer(page), plain('big.zip', 1024 * 1024 + 1), plain('empty.txt', 0), plain('ok.txt'))
  const alerts = composer(page).getByRole('alert')
  await expect(alerts).toHaveText(['檔案是空的，沒有附上：empty.txt', '超過 1 MB，沒有附上：big.zip'])
  await expect(tray(page).getByRole('listitem')).toHaveCount(1)
  await choose(composer(page), plain('2.txt'), plain('3.txt'), plain('4.txt'))
  await expect(alerts).toHaveText(['一次最多 3 個檔案，沒有附上：4.txt'])
  await expect(tray(page).getByRole('listitem')).toHaveCount(3)
})

test('the hub refuses what looks like a key before a byte of anything has travelled', async ({ page }) => {
  const sizes = uploads(page)
  await choose(composer(page), plain('a.txt'), plain('server.pem'))
  await send(page).click()
  await expect(composer(page).getByRole('alert')).toHaveText('server.pem：這個檔名看起來是密碼、金鑰或憑證，不能傳送。')
  expect(sizes).toEqual([])
  await tray(page).getByRole('button', { name: '移除 server.pem' }).click()
  await expect(composer(page).getByRole('alert')).toHaveCount(0)
  await send(page).click()
  await expect(card(page, 'a.txt')).toBeVisible()
})

test('an upload goes on while another chat is open, and a failure is told there too', async ({ page, mock, phone }) => {
  const away = async (name: RegExp) => {
    if (phone) await main(page).getByRole('button', { name: /^返回/ }).click()
    await list(page).getByRole('link', { name }).click()
  }
  await mock.set({ uploadStall: 1024 * 1024 })
  await choose(composer(page), plain('first.bin', 12 * 1024 * 1024))
  await send(page).click()
  await expect(composer(page).getByRole('progressbar')).toBeVisible()
  await away(/^前端改版/)
  await expect(composer(page).getByRole('progressbar')).toHaveCount(0)
  await text(page).fill('這裡照樣能寫。')
  await mock.set({ uploadStall: null })
  await expect.poll(async () => (await messages(page)).at(-1)?.file?.name).toBe('first.bin')
  await expect(text(page)).toHaveValue('這裡照樣能寫。')
  await away(/^API v2 遷移/)
  await expect(card(page, 'first.bin')).toBeVisible()
  await expect(tray(page)).toHaveCount(0)

  let let_go = () => {}
  const held = new Promise<void>((resolve) => (let_go = resolve))
  await page.route('**/files/up/**', async (route) => {
    await held
    await route.abort()
  })
  await choose(composer(page), plain('second.txt'))
  await send(page).click()
  await expect(composer(page).getByRole('progressbar')).toBeVisible()
  await away(/^前端改版/)
  let_go()
  await expect(page.locator('ion-toast')).toContainText('傳給「API v2 遷移」的檔案沒有傳出去')
  await away(/^API v2 遷移/)
  // Everything waits there as it was, with the reason.
  await expect(composer(page).getByRole('alert')).toHaveText('second.txt：連不上伺服器，請檢查網路後再試一次。')
  await expect(tray(page)).toContainText('second.txt')
})

test('another chat before the files are in the box: they wait where they were, and the page says so', async ({ page, phone }) => {
  await page.route('**/api/help', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.continue()
  })
  const before = (await messages(page)).length
  await text(page).fill('看這張圖。')
  await paste(text(page), [picture('image.png')])
  await send(page).click()
  if (phone) await main(page).getByRole('button', { name: /^返回/ }).click()
  await list(page).getByRole('link', { name: /^前端改版/ }).click()
  await expect(page.locator('ion-toast')).toContainText('傳給「API v2 遷移」的檔案沒有傳出去')
  expect(await messages(page)).toHaveLength(before)
  if (phone) await main(page).getByRole('button', { name: /^返回/ }).click()
  await list(page).getByRole('link', { name: /^API v2 遷移/ }).click()
  await expect(tray(page)).toContainText('image.png')
  await expect(text(page)).toHaveValue('看這張圖。')
})

test('a file for one agent goes to that one, and in a paused group a person still sends', async ({ page, mock }) => {
  const to = composer(page).getByLabel('傳給')
  await to.selectOption(await to.locator('option').filter({ hasText: 'codex-測試' }).getAttribute('value'))
  await choose(composer(page), plain('cases.json'))
  await composer(page).getByRole('button', { name: '傳送' }).click()
  await expect(bubble(page, 'cases.json').locator('header')).toContainText('只傳給 codex-測試')
  const last = (await messages(page)).at(-1)!
  expect([last.audience, last.to?.name, last.file?.name]).toEqual(['direct', 'codex-測試', 'cases.json'])

  await page.goto(`/g/${(await mock.group('夜間回歸')).id}`)
  await expect(main(page)).toContainText('群組已自動暫停')
  await choose(composer(page), plain('why.txt'))
  await send(page).click()
  await expect(card(page, 'why.txt')).toBeVisible()
  await expect(main(page)).toContainText('群組已自動暫停')
})

test('a picture opens large, and its look is no download', async ({ page, mock }) => {
  await mock.do('shareBytes', 'agy-前端', { group: 'API v2 遷移' }, 'checkout.png', png(1600, 900).toString('base64'), '結帳頁。')
  await expect(preview(page, 'checkout.png')).toBeVisible()
  await expect.poll(() => colour(preview(page, 'checkout.png').locator('canvas'))).toEqual(BLUE)
  await preview(page, 'checkout.png').click()
  await opened(page, 'checkout.png')
  const large = dialog(page).getByRole('img', { name: 'checkout.png' })
  await expect.poll(() => colour(large)).toEqual(BLUE)
  await expect(dialog(page).getByRole('link', { name: '下載 checkout.png' })).toBeVisible()
  // A cross at the top right closes it; no button stands below the picture.
  const cross = dialog(page).getByRole('button', { name: '關閉' })
  const [at, around] = await Promise.all([cross.boundingBox(), dialog(page).locator('.dialog-body').boundingBox()])
  expect(around!.x + around!.width - (at!.x + at!.width)).toBeLessThan(16)
  expect(at!.y - around!.y).toBeLessThan(16)
  expect(Math.min(at!.width, at!.height)).toBeGreaterThanOrEqual(44)
  const lowest = await dialog(page).locator('.btn').evaluateAll((all) => Math.max(...all.map((el) => el.getBoundingClientRect().bottom)))
  expect(lowest).toBeLessThanOrEqual((await large.boundingBox())!.y)
  await cross.click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(preview(page, 'checkout.png')).toBeFocused()
  await page.goto('/log?action=file_downloaded')
  await expect(main(page)).toContainText('沒有')
  await expect(main(page)).not.toContainText('checkout.png')
})

test('enlarged it takes the whole width of a phone; a whole page is as wide as it is and scrolls', async ({ page, mock, phone }) => {
  const share = (name: string, bytes: Buffer) => mock.do('shareBytes', 'agy-前端', { group: 'API v2 遷移' }, name, bytes.toString('base64'))
  const large = async (name: string) => {
    await preview(page, name).scrollIntoViewIfNeeded()
    await expect.poll(() => colour(preview(page, name).locator('canvas'))).toEqual(BLUE)
    await preview(page, name).click()
    await opened(page, name)
    const shown = dialog(page).getByRole('img', { name })
    await expect.poll(() => colour(shown)).toEqual(BLUE)
    return shown
  }
  const close = dialog(page).getByRole('button', { name: '關閉' })
  const window = page.viewportSize()!
  await share('wide.png', png(1920, 1080))
  const wide = (await (await large('wide.png')).boundingBox())!
  if (phone) expect(wide.width).toBeCloseTo(window.width, 0)
  else expect(wide.width).toBeGreaterThan(Math.min(900, window.width - 80))
  expect(wide.width / wide.height).toBeCloseTo(16 / 9, 1)
  await close.click()
  await expect(dialog(page)).toHaveCount(0)
  await share('page.png', png(1280, 9000))
  const whole = (await (await large('page.png')).boundingBox())!
  expect(whole.width).toBeGreaterThan(Math.min(700, window.width - 80))
  expect(whole.height).toBeGreaterThan(2 * window.height)
  await expect(close).toBeInViewport({ ratio: 1 })
  // Nothing of it shows above the buttons.
  const above = () => dialog(page).locator('.dialog-head').evaluate((el) => el.getBoundingClientRect().top - el.closest('.dialog-body')!.getBoundingClientRect().top)
  // By the keyboard, too: once the dialog has the focus, a moment after it is seen. A slow browser may miss a key of that moment: pressed again.
  await expect(dialog(page).getByRole('heading', { name: 'page.png' })).toBeFocused()
  await expect(async () => {
    await page.keyboard.press('End')
    await expect.poll(async () => (await dialog(page).getByRole('img', { name: 'page.png' }).boundingBox())!.y, { timeout: 2000 }).toBeLessThan(-window.height / 2)
  }).toPass({ timeout: 15_000 })
  expect(Math.abs(await above())).toBeLessThan(1)
  await expect(close).toBeInViewport({ ratio: 1 })
})

test('a large picture is seen in its own size too, at the point that was pressed; a small one has no such button', async ({ page, mock }) => {
  const share = (name: string, bytes: Buffer) => mock.do('shareBytes', 'agy-前端', { group: 'API v2 遷移' }, name, bytes.toString('base64'))
  const enlarge = async (name: string) => {
    await preview(page, name).scrollIntoViewIfNeeded()
    await expect.poll(() => colour(preview(page, name).locator('canvas'))).toEqual(BLUE)
    await preview(page, name).click()
    await opened(page, name)
    const shown = dialog(page).getByRole('img', { name })
    await expect.poll(() => colour(shown)).toEqual(BLUE)
    return shown
  }
  const [actual, fit, close] = ['原始大小', '符合視窗', '關閉'].map((name) => dialog(page).getByRole('button', { name })) as [Locator, Locator, Locator]
  await share('screen.png', png(3090, 3894))
  const shown = await enlarge('screen.png')
  const fitted = (await shown.boundingBox())!
  await actual.click()
  await expect.poll(async () => (await shown.boundingBox())!.width).toBeCloseTo(3090, 0)
  const frame = dialog(page).getByRole('group', { name: 'screen.png' })
  const window = page.viewportSize()!
  const box = (await frame.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(window.width)
  await expect(close).toBeInViewport({ ratio: 1 })
  // By the keyboard, too.
  await frame.focus()
  const left = await frame.evaluate((el) => el.scrollLeft)
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => frame.evaluate((el) => el.scrollLeft)).toBeGreaterThan(left)
  await fit.click()
  await expect.poll(async () => (await shown.boundingBox())!.width).toBeCloseTo(fitted.width, 0)
  // A press on the picture does the same, and what was pressed is in the middle.
  await shown.click({ position: { x: fitted.width * 0.75, y: Math.min(fitted.height, box.height) * 0.5 } })
  await expect(fit).toBeVisible()
  const middle = await frame.evaluate((el) => (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth)
  expect(middle).toBeCloseTo(0.75, 1)
  await close.click()
  await expect(dialog(page)).toHaveCount(0)
  await share('small.png', png(240, 180))
  await enlarge('small.png')
  await expect(close).toBeVisible()
  await expect(actual).toHaveCount(0)
})

test('a preview that did not come is there when the network is back, without a jump', async ({ page, mock }) => {
  const { id } = await mock.do<'shareBytes', { id: string }>('shareBytes', 'agy-前端', { group: 'API v2 遷移' }, 'first.png', png().toString('base64'))
  await expect.poll(() => colour(preview(page, 'first.png').locator('canvas'))).toEqual(BLUE)
  let asked = 0
  let refuse = () => {}
  const held = new Promise<void>((resolve) => (refuse = resolve))
  await page.route(`**/api/files/${id}/picture`, async (route) => {
    if (++asked === 1) return route.fulfill({ status: 503 })
    await held
    await route.abort()
  })
  await page.reload()
  await expect.poll(() => asked).toBe(1)
  const height = (await card(page, 'first.png').boundingBox())!.height
  // Said until it is heard: asked is not yet refused, and only then the page listens. While it is asking it does not: one more, no matter how often.
  const back = () => page.evaluate(() => dispatchEvent(new Event('online')))
  await expect.poll(async () => (await back(), asked)).toBe(2)
  const lost = page.waitForEvent('requestfailed', (request) => request.url().endsWith(`/api/files/${id}/picture`))
  refuse()
  await lost
  await expect(preview(page, 'first.png')).toBeVisible()
  await page.unroute(`**/api/files/${id}/picture`)
  await expect.poll(async () => (await back(), colour(preview(page, 'first.png').locator('canvas')))).toEqual(BLUE)
  expect((await card(page, 'first.png').boundingBox())!.height).toBe(height)
})

test('a small file with millions of pixels is not drawn, and an animation is marked as one', async ({ page, mock }) => {
  const share = (name: string, bytes: Buffer) => mock.do('shareBytes', 'agy-前端', { group: 'API v2 遷移' }, name, bytes.toString('base64'))
  // 8,100 x 8,100: 262 MB once decoded, by 8 KB.
  const huge = black(8100)
  expect(huge.length).toBeLessThan(10_000)
  await share('huge.png', huge)
  await expect(card(page, 'huge.png')).toContainText('KB')
  await expect(preview(page, 'huge.png')).toHaveCount(0)
  await expect(card(page, 'huge.png').getByRole('link', { name: '下載 huge.png' })).toBeVisible()
  // As many as a large camera's, still drawn.
  await share('photo.png', black(7000))
  await expect.poll(() => colour(preview(page, 'photo.png').locator('canvas'))).toEqual([0, 0, 0])
  await share('demo.gif', media('picture.gif'))
  await expect(preview(page, 'demo.gif')).toBeVisible()
  await expect(card(page, 'demo.gif').getByText('GIF', { exact: true })).toBeVisible()
  await expect(card(page, 'photo.png').getByText('GIF', { exact: true })).toHaveCount(0)
})

test('only a real picture is shown as one, whatever a file calls itself, and none that is gone', async ({ page, mock }) => {
  const asked: string[] = []
  page.on('request', (request) => request.url().endsWith('/picture') && asked.push(request.url()))
  const share = (name: string, bytes: Buffer | string) => mock.do<'shareBytes', { id: string }>('shareBytes', 'agy-前端', { group: 'API v2 遷移' }, name, Buffer.from(bytes).toString('base64'))
  await share('drawing.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>document.title="taken"</script></svg>')
  await share('page.png', '<!doctype html><script>document.title="taken"</script>')
  await expect(card(page, 'page.png')).toBeVisible()
  await expect(main(page).getByRole('button', { name: /^放大/ })).toHaveCount(0)
  expect(asked).toEqual([])
  // Begins like one and is none: name and size remain.
  await share('broken.png', png().subarray(0, 60))
  await expect(card(page, 'broken.png')).toBeVisible()
  await expect(preview(page, 'broken.png')).toHaveCount(0)
  expect(asked).toHaveLength(1)

  const { id } = await share('gone.png', png())
  await expect(preview(page, 'gone.png')).toBeVisible()
  await mock.do('expireFile', id)
  await expect(card(page, 'gone.png')).toContainText('已過期，檔案已清除')
  await expect(preview(page, 'gone.png')).toHaveCount(0)
  await expect(page).toHaveTitle(/API v2 遷移/)
})

test('the person who sent it deletes it, and everybody loses the picture', async ({ page, mock, browser, baseURL }) => {
  const other = await browser.newContext({ baseURL, locale: 'zh-TW' })
  await mock.enter(other, baseURL!)
  await mock.signIn('chen@example.com', other)
  const theirs = await other.newPage()
  await theirs.goto(`/g/${API}`)
  await choose(composer(theirs), picture('mine.png'))
  await send(theirs).click()
  await expect(preview(page, 'mine.png')).toBeVisible()
  await expect(bubble(page, 'mine.png').locator('header')).toContainText('chen')
  await card(theirs, 'mine.png').getByRole('button', { name: '刪除 mine.png' }).click()
  await dialog(theirs).getByRole('button', { name: '刪除', exact: true }).click()
  await expect(card(theirs, 'mine.png')).toContainText('已由 chen 刪除')
  await expect(preview(page, 'mine.png')).toHaveCount(0)
  await expect(card(page, 'mine.png')).toContainText('已由 chen 刪除')
  await other.close()
})

test('after the renewal of the session the words are back and the files are asked for again', async ({ page, mock }) => {
  await choose(composer(page), plain('report.pdf'), picture('shot.png'))
  await text(page).fill('報表和畫面。')
  await expect(tray(page).getByRole('listitem')).toHaveCount(2)
  const renewed = page.waitForRequest((request) => request.url().includes('/api/auth/microsoft/start?') && request.url().includes('silent=1'))
  await mock.do('endSessions')
  await renewed
  await expect(text(page)).toHaveValue('報表和畫面。')
  await expect(composer(page)).toContainText('請重新附上這些檔案：report.pdf、shot.png')
  await choose(composer(page), plain('report.pdf'))
  await expect(composer(page)).not.toContainText('請重新附上')
})
