/** People's pictures (doc/architecture.md section 13): asked for with a click on the page of the account, gone with another, and
    seen wherever a person's name or "you" stands. */
import type { Locator, Page } from '@playwright/test'
import { announced, API, bubble, checkScreen, composer, dialog, expect, list, main, openInfo, settled, test, type Mock } from './app.ts'
import { inviting } from './screens/people.ts'

const card = (page: Page) => page.getByRole('region', { name: '大頭照' })
const use = (page: Page, way: string) => card(page).getByRole('button', { name: `使用 ${way} 的大頭照` })
const none = (page: Page) => card(page).getByRole('button', { name: '不顯示' })
const said = (page: Page) => card(page).locator('.said')
/** Whose face it is: the address of the picture. */
const src = async (mock: Mock, email: string) => (await mock.user(email)).picture!
async function dressed(mock: Mock): Promise<{ lin: string; chen: string }> {
  await mock.set({ profilePictures: true })
  await mock.do('wearFace', 'lin@example.com', 0)
  await mock.do('wearFace', 'chen@example.com', 1)
  return { lin: await src(mock, 'lin@example.com'), chen: await src(mock, 'chen@example.com') }
}
/** The faces in a part of the page, in order; '' for a letter. */
const faces = (part: Locator) => part.locator('.avatar.user').evaluateAll((all) => all.map((one) => one.querySelector('img')?.getAttribute('src') ?? ''))
/** Each stands on the line of its name, and is loaded. */
async function inLine(part: Locator): Promise<void> {
  for (const face of await part.locator('.avatar.user > img').all()) await expect(face).toHaveJSProperty('naturalWidth', 240)
  for (const face of await part.locator('.faced > .avatar').all()) {
    const [off, side, wide] = await face.evaluate((one) => {
      const range = document.createRange()
      range.selectNodeContents(one.nextSibling?.textContent ? one.nextSibling : one.parentElement!.nextSibling!)
      const [a, b] = [one.getBoundingClientRect(), range.getClientRects()[0]!]
      return [Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2), a.height, a.width]
    })
    expect(off).toBeLessThan(3)
    expect(side).toBe(wide)
  }
}

const go = (page: Page, name: string) => page.getByRole('navigation', { name: '主選單' }).getByRole('link', { name }).click()
/** Where one pane fills the window, the menu is a step back. */
async function toMenu(page: Page): Promise<void> {
  const back = main(page).locator('.pane-head').getByRole('button', { name: /^返回/ })
  if (await back.isVisible()) await back.click()
}
async function toProfile(page: Page): Promise<void> {
  await toMenu(page)
  await go(page, '帳號')
  await page.getByRole('link', { name: '個人資料' }).click()
}
async function toGroup(page: Page): Promise<void> {
  await toMenu(page)
  await go(page, '對話')
  await page.locator(`a[href="/g/${API}"]`).first().click()
}

test('a picture comes with a click on the page of the account, and is gone with another', async ({ page, mock }) => {
  await page.goto('/me/profile')
  await settled(page)
  // Not switched on: nothing of it is seen.
  await expect(card(page)).toHaveCount(0)
  await mock.set({ profilePictures: true })
  await page.reload()
  await expect(card(page).locator('.avatar')).toHaveAttribute('data-letter', 'L')
  await expect(card(page)).toContainText('照片會存在這個平台和它的備份裡，登入時會更新，最多每週一次。')
  await expect(none(page)).toHaveCount(0)
  await checkScreen(page)

  await use(page, 'Microsoft 365').click()
  await expect(said(page)).toHaveText('已經換成新的大頭照。')
  await expect(page).toHaveURL(/\/me\/profile$/)
  const address = await src(mock, 'lin@example.com')
  await expect(card(page).locator('.avatar img')).toHaveAttribute('src', address)
  await expect(card(page).locator('.avatar img')).toHaveJSProperty('naturalWidth', 240)
  // The way it is from is asked again by itself.
  await expect(use(page, 'Microsoft 365')).toHaveCount(0)
  await checkScreen(page)

  await none(page).click()
  await expect(said(page)).toHaveText('照片已經刪除，現在顯示名字的第一個字。')
  // The button went with it: the keyboard goes on from the heading, and it is read out.
  await expect(card(page).getByRole('heading')).toBeFocused()
  await expect(announced(page)).toContainText('照片已經刪除')
  await expect(card(page).locator('.avatar img')).toHaveCount(0)
  await expect(use(page, 'Microsoft 365')).toBeVisible()
  expect((await mock.get(address)).status()).toBe(404)
})

test('a picture whose way is closed can still be deleted, and the page says so', async ({ page, mock }) => {
  await mock.set({ profilePictures: true })
  await mock.do('wearFace', 'lin@example.com', 0)
  await mock.set({ profilePictures: false })
  await page.goto('/me/profile')
  await expect(card(page).locator('.avatar img')).toBeVisible()
  await expect(card(page).getByRole('button')).toHaveText(['不顯示'])
  await none(page).click()
  await expect(said(page)).toHaveText('照片已經刪除，現在顯示名字的第一個字。')
  await expect(card(page).getByRole('heading')).toBeFocused()
  await page.reload()
  await settled(page)
  await expect(main(page)).toContainText('lin@example.com')
  await expect(card(page)).toHaveCount(0)
})

test('with two ways the picture is from the one that was pressed', async ({ page, mock }) => {
  await mock.set({ profilePictures: true, options: { microsoft: true, google: true, dev: true } })
  await mock.set({ google: { who: 'lin@example.com', error: '', alive: true, sure: true } })
  await page.goto('/api/auth/google/start?next=/me/profile')
  await settled(page)
  await expect(use(page, 'Microsoft 365')).toBeVisible()
  await checkScreen(page)
  await use(page, 'Google').click()
  await expect(said(page)).toHaveText('已經換成新的大頭照。')
  await expect(use(page, 'Google')).toHaveCount(0)
  const first = await src(mock, 'lin@example.com')
  await use(page, 'Microsoft 365').click()
  await expect(use(page, 'Google')).toBeVisible()
  await expect(card(page).locator('.avatar img')).not.toHaveAttribute('src', first)
})

for (const [how, said] of [
  ['refused', '你沒有同意讓平台讀取照片，所以沒有改變。'],
  ['none', '你的 Microsoft 365 帳號沒有照片。'],
  ['other', '你選的是另一個 Microsoft 365 帳號。請用你登入這裡的那一個。'],
  ['failed', '現在拿不到 Microsoft 365 的照片，請稍後再試。'],
] as const)
  test(`a visit that brings no picture says why: ${how}`, async ({ page, mock }) => {
    await mock.set({ profilePictures: true, visitEnds: how })
    await page.goto('/me/profile')
    await use(page, 'Microsoft 365').click()
    await expect(card(page).getByRole('alert')).toHaveText(said)
    await expect(page).toHaveURL(/\/me\/profile$/)
    await expect(card(page).locator('.avatar img')).toHaveCount(0)
    // Said once: a page that is loaded again does not repeat it.
    await page.reload()
    await expect(use(page, 'Microsoft 365')).toBeVisible()
    await expect(card(page).locator('[role=alert]')).toBeEmpty()
  })

test('what was being typed is still there after the visit', async ({ page, mock }) => {
  await mock.set({ profilePictures: true })
  await page.goto(`/g/${API}`)
  await composer(page).getByRole('textbox').fill('寫到一半的話')
  await composer(page).locator('input[type=file]').setInputFiles({ name: '草稿.txt', mimeType: 'text/plain', buffer: Buffer.from('x') })
  // By the page's own links: a page that is loaded from new has forgotten it anyway.
  await toProfile(page)
  await page.getByRole('textbox', { name: '顯示名稱' }).fill('林小')
  await use(page, 'Microsoft 365').click()
  await expect(said(page)).toHaveText('已經換成新的大頭照。')
  await expect(page.getByRole('textbox', { name: '顯示名稱' })).toHaveValue('林小')
  await toGroup(page)
  await expect(composer(page).getByRole('textbox')).toHaveValue('寫到一半的話')
  // A file cannot come along; its name does.
  await expect(composer(page)).toContainText('草稿.txt')
})

/** Pressed, and the provider's page does not come. */
async function leaves(page: Page): Promise<void> {
  await page.route('**/me/profile?picture=*', (route) => route.fulfill({ status: 204 }))
  await Promise.all([page.waitForRequest('**/me/profile?picture=*'), use(page, 'Microsoft 365').click()])
}

test('the browser’s own Back from the visit brings the page as it was left', async ({ page, mock }) => {
  await mock.set({ profilePictures: true, visitEnds: 'none' })
  await page.goto('/me/profile')
  await page.getByRole('textbox', { name: '顯示名稱' }).fill('林小')
  await leaves(page)
  // A browser that kept the page shows it again without loading it: these are the events of that.
  const loaded = page.waitForEvent('load')
  await page.evaluate(() => ['pagehide', 'pageshow'].forEach((type) => dispatchEvent(new PageTransitionEvent(type, { persisted: true }))))
  await loaded
  await expect(use(page, 'Microsoft 365')).toBeEnabled()
  await expect(page.getByRole('textbox', { name: '顯示名稱' })).toHaveValue('林小')
})

test('a page that stays, or is refused, can be used as before', async ({ page, mock }) => {
  await page.clock.install()
  await mock.set({ profilePictures: true, visitEnds: 'none' })
  await page.goto(`/g/${API}`)
  await composer(page).getByRole('textbox').fill('寫到一半的話')
  await toProfile(page)
  // As when the browser asks about a file on its way, and the person stays.
  await leaves(page)
  // It may still be leaving: a second visit would end the first.
  await expect(use(page, 'Microsoft 365')).toBeDisabled()
  await page.clock.fastForward(10_000)
  await expect(use(page, 'Microsoft 365')).toBeEnabled()
  await page.unroute('**/me/profile?picture=*')
  await page.route('**/api/me/picture', (route) => route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'Later.', retry_after: 60 } }) }))
  await use(page, 'Microsoft 365').click()
  await expect(card(page).getByRole('alert')).not.toBeEmpty()
  await expect(use(page, 'Microsoft 365')).toBeEnabled()
  await toGroup(page)
  await expect(composer(page).getByRole('textbox')).toHaveValue('寫到一半的話')
  await page.reload()
  await expect(composer(page).getByRole('textbox')).toHaveValue('')
})

test('faces stand at every name in a conversation, and no word is read twice', async ({ page, mock, narrow }) => {
  const { lin, chen } = await dressed(mock)
  await mock.do('say', 'agy-前端', { group: 'API v2 遷移' }, '等 refunds 通過就部署。')
  await mock.do('ask', 'agy-前端', 'API v2 遷移', '要不要一起更新付款說明頁？', ['要', '先不要'], undefined, 'chen@example.com')
  await mock.do('system', API, 'person_joined', { by: 'lin', person: 'wang' })
  await page.goto(`/g/${API}`)
  await composer(page).getByRole('textbox').fill('可以，先上測試環境。')
  await composer(page).getByRole('button', { name: '廣播' }).click()
  const own = bubble(page, '可以，先上測試環境。')
  await expect(own).toBeVisible()
  await settled(page)

  // An agent's bubble: its user's face on the corner of its brand. The brand is read out, the face is not.
  const from = bubble(page, '等 refunds 通過就部署。')
  expect(await faces(from)).toEqual([chen])
  await expect(from.locator('.held > .corner')).toHaveAttribute('aria-hidden', 'true')
  const [mark, corner] = [(await from.locator('.held > .avatar').first().boundingBox())!, (await from.locator('.held > .corner').boundingBox())!]
  expect([corner.x + corner.width - mark.x - mark.width, corner.y + corner.height - mark.y - mark.height].map(Math.round)).toEqual([5, 4])

  expect(await faces(own)).toEqual([lin])
  const asked = bubble(page, '要不要一起更新付款說明頁？')
  expect(await faces(asked)).toEqual([chen, chen, chen])
  await expect(asked.locator('header')).toContainText('問 chen')
  await expect(asked.locator('.state')).toHaveText('等 chen 回覆')
  const joined = main(page).locator('.system').filter({ hasText: 'wang' })
  expect(await faces(joined)).toEqual([lin, ''])
  await expect(joined.locator('.faced').first()).toHaveText('lin')
  for (const part of [own, asked, joined]) await inLine(part)

  const pane = await openInfo(page, narrow, '查看群組資料')
  await settled(page)
  expect((await faces(pane.locator('.people'))).sort()).toEqual([chen, lin].sort())
  await expect(pane.locator('.held > .corner img').first()).toBeVisible()
  await checkScreen(page)
})

test('the lists, the log and the pages with people have them too', async ({ page, mock }) => {
  const { lin, chen } = await dressed(mock)
  await mock.do('system', API, 'person_joined', { by: 'lin', person: 'chen' })
  await page.goto('/chats')
  await settled(page)
  const entry = list(page).getByRole('link', { name: /API v2 遷移/ })
  expect(await faces(entry)).toEqual([lin, chen])
  await inLine(entry)
  await checkScreen(page)

  await page.goto('/agents')
  await settled(page)
  // One's own ones too: here they stand among those of others.
  expect(new Set(await faces(list(page)))).toEqual(new Set([lin, chen]))
  await page.goto('/log')
  await settled(page)
  const row = main(page).locator('li').filter({ hasText: '設為' }).first()
  expect(await faces(row)).toEqual([lin])
  await checkScreen(page)

  await page.goto('/search?kind=system&q=lin')
  await settled(page)
  const hit = main(page).locator('.hits li').filter({ hasText: 'chen' }).first()
  expect(await faces(hit)).toEqual([lin, chen])
  await expect(hit.locator('mark')).toHaveText('lin')
  await inLine(hit)
  await checkScreen(page)

  const { id } = await mock.agent('agy-前端')
  for (const address of [`/agents/${id}`, `/a/${id}`]) {
    await page.goto(address)
    await settled(page)
    const head = main(page).locator('.pane-head')
    await expect(head).toContainText('chen')
    expect(await faces(head)).toEqual([chen])
    await inLine(head)
  }

  await page.goto('/me/users')
  await settled(page)
  expect(await faces(main(page).locator('li').filter({ hasText: 'chen@example.com' }))).toEqual([chen])
  expect(await faces(main(page).locator('li').filter({ hasText: 'wang@example.com' }))).toEqual([''])
})

test('a private chat shows nobody on the agent’s corner: there is only one it can be', async ({ page, mock }) => {
  await dressed(mock)
  const { id } = await mock.agent('claude-後端')
  await page.goto(`/a/${id}`)
  await settled(page)
  await expect(main(page).locator('article').first()).toBeVisible()
  await expect(main(page).locator('.corner')).toHaveCount(0)
})

test('a picture that does not come leaves the letter', async ({ page, mock }) => {
  await dressed(mock)
  await page.route('**/api/pictures/*', (route) => route.fulfill({ status: 404, body: '' }))
  await page.goto('/me')
  const face = page.locator('.head .avatar.user')
  await expect(face).toHaveAttribute('data-letter', 'L')
  await expect(face.locator('img')).toHaveCount(0)
})

test('another picture reaches open pages, and one that is gone leaves them at once', async ({ page, mock }) => {
  const { lin } = await dressed(mock)
  await mock.do('say', 'agy-前端', { group: 'API v2 遷移' }, '等 refunds 通過就部署。')
  await page.goto(`/g/${API}`)
  await composer(page).getByRole('textbox').fill('可以，先上測試環境。')
  await composer(page).getByRole('button', { name: '廣播' }).click()
  const [own, from] = [bubble(page, '可以，先上測試環境。'), bubble(page, '等 refunds 通過就部署。')]
  await expect.poll(() => faces(own)).toEqual([lin])
  await mock.do('wearFace', 'chen@example.com', 4)
  const chen = await src(mock, 'chen@example.com')
  await expect.poll(() => faces(from)).toEqual([chen])
  await expect(from.locator('.corner img')).toHaveJSProperty('naturalWidth', 240)
  // Hidden in another tab.
  await mock.do('dropPicture', await mock.user('lin@example.com'))
  await expect.poll(() => faces(own)).toEqual([''])
  await toMenu(page)
  await expect.poll(() => faces(list(page).locator(`a[href="/g/${API}"]`).first())).toEqual([''])
})

test('one that is gone leaves also what is not read again', async ({ page, mock }) => {
  const { chen } = await dressed(mock)
  await page.goto('/log')
  await settled(page)
  const held = main(page).locator(`img[src="${chen}"]`)
  await expect(held.first()).toBeVisible()
  await mock.do('dropPicture', await mock.user('chen@example.com'))
  await expect(held).toHaveCount(0)
})

for (const path of ['/log', '/search?kind=system&q=chen'])
  test(`one that went while the connection was lost is gone too: ${path}`, async ({ page, mock }) => {
    const { chen } = await dressed(mock)
    await mock.do('system', API, 'person_joined', { by: 'lin', person: 'chen' })
    const owner = await mock.user('chen@example.com')
    await page.goto(path)
    await settled(page)
    const held = main(page).locator(`img[src="${chen}"]`)
    await expect(held.first()).toHaveJSProperty('naturalWidth', 240)
    await mock.set({ down: true })
    await mock.do('dropStreams')
    await expect(page.getByText('連線中斷，正在重新連線')).toBeVisible()
    await mock.do('dropPicture', owner)
    await mock.set({ down: false })
    await expect(held).toHaveCount(0, { timeout: 10_000 })
  })

test('far back in a conversation the one that came while the connection was lost is there', async ({ page, mock }) => {
  const { chen } = await dressed(mock)
  await mock.do('say', 'agy-前端', { group: 'API v2 遷移' }, '很早以前的話', new Date(Date.now() - 11 * 3_600_000).toISOString())
  await mock.do('flood', 'claude-後端', 'API v2 遷移', 70, 0)
  await page.goto(`/g/${API}`)
  const early = bubble(page, '很早以前的話')
  await expect(async () => {
    await main(page).locator('.scroller').press('Home')
    await expect(early).toHaveCount(1, { timeout: 500 })
  }).toPass()
  await early.scrollIntoViewIfNeeded()
  await expect(early.locator('.corner img')).toHaveAttribute('src', chen)
  await expect(early.locator('.corner img')).toHaveJSProperty('naturalWidth', 240)
  await mock.set({ down: true })
  await mock.do('dropStreams')
  await expect(page.getByText('連線中斷，正在重新連線')).toBeVisible()
  await mock.do('wearFace', 'chen@example.com', 4)
  await mock.set({ down: false })
  const now = async () => (await mock.user('chen@example.com')).picture!
  await expect(early.locator('.corner img')).toHaveAttribute('src', await now(), { timeout: 10_000 })
})

test('another picture leaves a long list of accounts where it was', async ({ page, mock }) => {
  const { chen } = await dressed(mock)
  for (let i = 0; i < 100; i++) await mock.do('addUser', `p${i}@example.com`, '', 'active')
  await page.goto('/me/users')
  await main(page).getByRole('button', { name: '載入更多帳號' }).click()
  const row = main(page).locator('li').filter({ hasText: 'chen@example.com' })
  await expect(row.locator('img')).toHaveAttribute('src', chen)
  let asked = 0
  page.on('request', (request) => void (asked += Number(request.url().includes('/admin/users'))))
  // What a change of a picture does read again.
  const read = page.waitForResponse('**/api/chats')
  await mock.do('wearFace', 'chen@example.com', 4)
  await read
  await expect(row.locator('.avatar.user')).toHaveAttribute('data-letter', 'C')
  await expect(row.locator('img')).toHaveCount(0)
  expect(asked).toBe(0)
})

test('a name that is read from the right keeps the order of its words', async ({ page, mock }) => {
  await mock.do('addUser', 'm@example.com', 'محمد علي', 'active')
  await mock.do('system', API, 'person_joined', { by: 'lin', person: 'محمد علي' })
  await page.goto(`/g/${API}`)
  const line = main(page).locator('.system').filter({ hasText: 'محمد' })
  await expect(line).toBeVisible()
  const [first, second] = await line.evaluate((one) => {
    const texts = document.createTreeWalker(one, NodeFilter.SHOW_TEXT)
    const left = (word: string) => {
      for (texts.currentNode = one; texts.nextNode(); ) {
        const at = texts.currentNode.textContent!.indexOf(word)
        if (at < 0) continue
        const range = document.createRange()
        range.setStart(texts.currentNode, at)
        range.setEnd(texts.currentNode, at + word.length)
        return range.getBoundingClientRect().left
      }
      return NaN
    }
    return [left('محمد'), left('علي')]
  })
  expect(first).toBeGreaterThan(second!)
})

test('whoever is in the group already is said to be with their face', async ({ page, mock }) => {
  const { chen } = await dressed(mock)
  await page.goto(`/g/${API}/info`)
  await inviting(page, 'chen')
  const said = dialog(page).getByRole('status')
  await expect(said).toHaveText('chen 已經在群組裡。')
  expect(await faces(said)).toEqual([chen])
})
