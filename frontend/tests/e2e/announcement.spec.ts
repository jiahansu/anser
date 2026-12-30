import { announced, API, bubble, colleague, composer, dialog, expect, list, main, openInfo, test } from './app.ts'
import { announceIn, groupPath, NOTICE } from './screens/shared.ts'

const bar = (page: Parameters<typeof main>[0]) => main(page).getByRole('region', { name: '群組公告' })
const field = (page: Parameters<typeof main>[0]) => dialog(page).getByLabel('公告內容')
/** Each one, without the lists that its text may hold. */
const versionsIn = (page: Parameters<typeof main>[0]) => dialog(page).locator('details > ul > li').locator('visible=true')
const publish = (page: Parameters<typeof main>[0]) => dialog(page).getByRole('button', { name: '發布', exact: true })
/** The one place that says it is where somebody writes. */
const BINDS = '你的 agent 會照著做，別人的 agent 只當參考'

test('an announcement is written, stands above the chat, is changed and removed', async ({ page, mock, narrow, browser, baseURL }) => {
  await page.goto(`/g/${API}`)
  await expect(bar(page)).toHaveCount(0)
  const pane = await openInfo(page, narrow)
  await pane.getByRole('button', { name: '寫公告' }).click()
  await expect(field(page)).toBeFocused()
  await expect(publish(page)).toBeDisabled()
  await expect(dialog(page).getByText('先前的版本')).toHaveCount(0)
  await field(page).fill(NOTICE)
  await expect(dialog(page).getByText('還可以寫')).toHaveCount(0)
  await publish(page).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(announced(page)).toHaveText('公告已發布')
  // Now it stands above the conversation and nowhere else; the button that opened the dialog is gone with it.
  await expect(pane).not.toContainText('公告')
  await expect(pane.getByRole('heading', { name: '群組資料' })).toBeFocused()

  await page.goto(`/g/${API}`)
  await expect(bar(page)).toContainText('你，')
  await bar(page).getByRole('button', { name: '展開公告' }).click()
  await expect(bar(page).getByRole('button', { name: '收起公告' })).toHaveAttribute('aria-expanded', 'true')
  const last = bar(page).getByText('對照表：docs/orders-v2.md')
  await bar(page).locator('.text').evaluate((it) => it.scrollTo(0, it.scrollHeight))
  await expect(last).toBeInViewport()
  // However long it is: who reads it can still write.
  await expect(composer(page).getByRole('button', { name: '廣播' })).toBeInViewport({ ratio: 1 })
  await expect(main(page).getByRole('log')).toContainText('你 更新了公告')

  // A colleague sees it at once, changes it, and this page follows without a reload.
  const other = await browser.newContext({ baseURL })
  await mock.enter(other, baseURL!)
  await mock.signIn('chen@example.com', other)
  await colleague(mock)
  const theirs = await other.newPage()
  await theirs.goto(`/g/${API}`)
  await bar(theirs).getByRole('button', { name: '編輯公告' }).click()
  await field(theirs).fill('改到 1 月 9 日上線。')
  await publish(theirs).click()
  await expect(bar(page)).toContainText('改到 1 月 9 日上線。')
  await expect(bar(page).getByRole('button', { name: /展開|收起/ })).toHaveCount(0)
  await other.close()

  // The careless overwrite is undone: the earlier version is still there.
  await bar(page).getByRole('button', { name: '編輯公告' }).click()
  await dialog(page).getByText('先前的版本').click()
  await dialog(page).getByRole('button', { name: /^用這段文字，你，/ }).click()
  await expect(field(page)).toHaveValue(NOTICE)
  await publish(page).click()
  await expect(bar(page)).toContainText('這裡把訂單 API 從 v1 遷到 v2')

  await bar(page).getByRole('button', { name: '編輯公告' }).click()
  await field(page).fill('')
  await dialog(page).getByRole('button', { name: '移除公告' }).click()
  await expect(announced(page)).toHaveText('公告已移除')
  await expect(bar(page)).toHaveCount(0)
  // The button that opened the dialog is gone with it.
  await expect(main(page).getByRole('heading', { name: 'API v2 遷移' })).toBeFocused()
  await expect(main(page).getByRole('log')).toContainText('你 移除了公告')
  // What was removed can be had back.
  await (await openInfo(page, narrow)).getByRole('button', { name: '寫公告' }).click()
  await dialog(page).getByText('先前的版本').click()
  await expect(dialog(page).getByRole('listitem').first()).toContainText('移除了公告')
  await dialog(page).getByRole('button', { name: /^用這段文字，你，/ }).first().click()
  await expect(field(page)).toHaveValue(NOTICE)
})

test('what somebody else wrote is taken over as it stands, and only the dialog says whose agents keep to it', async ({ page, mock, narrow }) => {
  await announceIn(mock, API)
  await page.goto(`/g/${API}`)
  await bar(page).getByRole('button', { name: '展開公告' }).click()
  await expect(page.getByText(BINDS)).toHaveCount(0)
  await bar(page).getByRole('button', { name: '編輯公告' }).click()
  await expect(dialog(page)).toContainText(`${BINDS}。`)
  await expect(dialog(page)).not.toContainText('現在的公告是')
  await expect(publish(page)).toBeDisabled()
  // Longer than the field: it is read from the beginning.
  expect(await field(page).evaluate((it: HTMLTextAreaElement) => [it.scrollHeight > it.clientHeight, it.scrollTop])).toEqual([true, 0])
  await dialog(page).getByRole('button', { name: '取消' }).click()

  // Its own agent added a line on its order: no agent keeps to any of it now.
  await announceIn(mock, API, `${NOTICE}\n\n連結：docs/`, 'claude-後端')
  await expect(bar(page)).toContainText('claude-後端（你的 agent），')
  await bar(page).getByRole('button', { name: '編輯公告' }).click()
  await expect(field(page)).toHaveAccessibleDescription(/現在的公告是 claude-後端 寫的。發布後整段算你寫的：你的 agent 會照著做/)
  await dialog(page).getByRole('button', { name: '以我的名義發布' }).click()
  await expect(announced(page)).toHaveText('公告已發布')
  await expect(bar(page)).toContainText('你，')
  await expect(await openInfo(page, narrow)).not.toContainText(BINDS)
})

test('nobody sees it, so it is not in it', async ({ page, mock }) => {
  await page.goto(`/g/${API}`)
  await announceIn(mock, API, '1 月 8 日上線')
  await bar(page).getByRole('button', { name: '編輯公告' }).click()
  // Pasted together with a word: the same text, so there is nothing to publish.
  await field(page).fill('1 月\u200b 8 日上線\u{e0067}\u{e006f}')
  await expect(publish(page)).toBeDisabled()
  await field(page).fill('\u200b\u2800\ufeff')
  await expect(dialog(page).getByRole('button', { name: '移除公告' })).toBeEnabled()
  await field(page).fill('1 月 9 日\u202e上線\n\n\n\n\n先跑測試')
  await publish(page).click()
  await expect(announced(page)).toHaveText('公告已發布')
  const { announcement } = (await (await mock.get(`/api/groups/${API}`)).json()) as { announcement: { text: string } }
  expect(announcement.text).toBe('1 月 9 日上線\n\n先跑測試')
})

test('what happens while the group is read for the first time is not missed', async ({ page, mock }) => {
  let begun = () => {}
  const reading = new Promise<void>((resolve) => (begun = resolve))
  let answer = () => {}
  const held = new Promise<void>((resolve) => (answer = resolve))
  let reads = 0
  await page.route(`**/api/groups/${API}`, async (route) => {
    const response = await route.fetch()
    if (reads++ === 0) {
      begun()
      await held
    }
    await route.fulfill({ response })
  })
  const live = page.waitForResponse('**/api/events*')
  await page.goto(`/g/${API}`)
  await Promise.all([reading, live])
  await announceIn(mock, API, '1 月 8 日上線')
  await mock.do('pause', API, (await mock.user('lin@example.com')).id)
  // The hints are there before the answer is.
  await expect(main(page).getByRole('log')).toContainText('更新了公告')
  answer()
  await expect(bar(page)).toContainText('1 月 8 日上線')
  await expect(main(page).getByRole('region', { name: '群組已暫停' })).toBeVisible()
})

test('a good version is found again behind any number of others', async ({ page, mock }) => {
  test.slow()
  await announceIn(mock, API, '第零版')
  await announceIn(mock, API)
  for (let n = 1; n <= 60; n++) await announceIn(mock, API, `第 ${n} 次改`, 'claude-後端')
  await page.goto(`/g/${API}`)
  await bar(page).getByRole('button', { name: '編輯公告' }).click()
  await dialog(page).getByText('先前的版本').click()
  // The last one that a person wrote comes first; without it the newest ones, and all others on request.
  const versions = versionsIn(page)
  await expect(versions.first()).toContainText('最近一次由人寫的版本')
  await expect(versions.first()).toContainText('對照表：docs/orders-v2.md')
  await expect(versions.nth(1)).toContainText('第 59 次改')
  await expect(versions).toHaveCount(61)
  await expect(dialog(page).getByRole('button', { name: '載入更早的版本' })).toHaveCount(0)
  await versions.first().getByRole('button', { name: /^用這段文字/ }).click()
  await expect(field(page)).toHaveValue(NOTICE)
  // The list is folded again: what publishes it is not behind sixty others.
  await expect(versions).toHaveCount(0)
  await expect(publish(page)).toBeInViewport({ ratio: 1 })
  await publish(page).click()
  await expect(bar(page)).toContainText('這裡把訂單 API 從 v1 遷到 v2')
})

test('earlier versions are loaded page by page', async ({ page, mock }) => {
  test.slow()
  for (let n = 1; n <= 53; n++) await announceIn(mock, API, `第 ${n} 版`)
  await page.goto(`/g/${API}`)
  await bar(page).getByRole('button', { name: '編輯公告' }).click()
  await dialog(page).getByText('先前的版本').click()
  const versions = versionsIn(page)
  await expect(versions.first()).toContainText('第 52 版')
  await expect(versions).toHaveCount(50)
  await dialog(page).getByRole('button', { name: '載入更早的版本' }).click()
  await expect(versions).toHaveCount(52)
  await expect(versions.last()).toContainText('第 1 版')
})

test('a screen reader hears of the length when it matters, not at every key', async ({ page, mock }) => {
  await announceIn(mock, API)
  await page.goto(`/g/${API}`)
  await bar(page).getByRole('button', { name: '編輯公告' }).click()
  const spoken = dialog(page).getByRole('status')
  await page.evaluate(() => {
    const heard: string[] = []
    Object.assign(window, { heard })
    const region = document.querySelector('ion-modal [role=status]')!
    new MutationObserver(() => heard.push(region.textContent)).observe(region, { childList: true, characterData: true, subtree: true })
  })
  const heard = () => page.evaluate(() => (window as unknown as { heard: string[] }).heard)
  await field(page).pressSequentially('hello there')
  await page.waitForTimeout(1300)
  expect(await heard()).toEqual([])
  // It is said in characters like the ones written, whatever room they take, and only when little is left.
  await field(page).fill('字'.repeat(399))
  await expect(dialog(page).getByText('還可以寫')).toHaveCount(0)
  await field(page).fill('字'.repeat(501))
  await expect(spoken).toHaveText('太長了，要再刪約 1 個字。')
  await expect(field(page)).toHaveAccessibleDescription(/太長了，要再刪約 1 個字。$/)
  await expect(publish(page)).toBeDisabled()
  await field(page).fill('字'.repeat(450))
  await expect(spoken).toHaveText('還可以寫約 50 個字。')
  expect(await heard()).toHaveLength(2)
  await field(page).fill('a'.repeat(1400))
  await expect(spoken).toHaveText('還可以寫約 100 個字。')
})

test('nobody replaces an announcement unread', async ({ page, mock }) => {
  await announceIn(mock, API)
  await page.goto(`/g/${API}`)
  await bar(page).getByRole('button', { name: '編輯公告' }).click()
  await field(page).fill('我的版本')
  await announceIn(mock, API, 'agent 的新版本', 'claude-後端')
  const alert = dialog(page).getByRole('alert')
  await expect(alert).toContainText('claude-後端 剛改了公告：')
  await expect(alert).toContainText('agent 的新版本')
  await expect(field(page)).toHaveValue('我的版本')
  await dialog(page).getByRole('button', { name: '用我的取代' }).click()
  await expect(bar(page)).toContainText('我的版本')
})

test('while nothing is typed, the dialog goes along with a newer version', async ({ page, mock }) => {
  await announceIn(mock, API)
  await page.goto(`/g/${API}`)
  await bar(page).getByRole('button', { name: '編輯公告' }).click()
  await expect(field(page)).toHaveValue(NOTICE)
  const alert = dialog(page).getByRole('alert')
  await announceIn(mock, API, 'agent 的新版本', 'claude-後端')
  await expect(field(page)).toHaveValue('agent 的新版本')
  // Said once: the text itself is in the field.
  await expect(alert).toHaveText('claude-後端 剛改了公告：')
  await expect(dialog(page).getByRole('button', { name: '用我的取代' })).toHaveCount(0)
  await expect(dialog(page).getByRole('button', { name: '以我的名義發布' })).toBeEnabled()
  await announceIn(mock, API, '', 'claude-後端')
  await expect(field(page)).toHaveValue('')
  await expect(alert).toHaveText('公告剛被移除了。')
  await expect(dialog(page).getByText('先前的版本')).toBeVisible()
  await announceIn(mock, API, '第三版')
  await expect(field(page)).toHaveValue('第三版')
  // Nothing of one's own would be lost.
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expect(bar(page)).toContainText('第三版')
})

test('Back takes an open dialog along', async ({ page, mock }) => {
  await announceIn(mock, API)
  await page.goto('/chats')
  const enter = () => list(page).getByRole('link', { name: /^API v2 遷移/ }).click()
  await enter()
  await bar(page).getByRole('button', { name: '編輯公告' }).click()
  await expect(field(page)).toBeFocused()
  await page.goBack()
  await expect(page).toHaveURL(/\/chats$/)
  // No dead dialog over the page, and nothing of it left: no shade, no page that a screen reader is kept out of.
  await expect(page.locator('ion-app > ion-modal')).toHaveCount(0)
  await expect(page.locator('[aria-hidden=true] main, main[aria-hidden=true], body.backdrop-no-scroll')).toHaveCount(0)
  await enter()
  await expect(bar(page)).toBeVisible()
  await expect(dialog(page)).toHaveCount(0)
  // Nor when it was still on its way in.
  await bar(page).getByRole('button', { name: '編輯公告' }).click({ noWaitAfter: true })
  await page.goBack()
  await expect(page).toHaveURL(/\/chats$/)
  await expect(page.locator('ion-app > ion-modal')).toHaveCount(0)
  await enter()
  // What was changed is there again.
  await bar(page).getByRole('button', { name: '編輯公告' }).click()
  await field(page).fill('寫到一半')
  await page.goBack()
  await expect(page.locator('ion-app > ion-modal')).toHaveCount(0)
  await enter()
  await expect(field(page)).toHaveValue('寫到一半')
  await dialog(page).getByRole('button', { name: '取消' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(bar(page)).toContainText('這裡把訂單 API')
})

test('in a paused group the open announcement leaves the message box in the window', async ({ page, mock }) => {
  const path = await groupPath('夜間回歸')(mock)
  await announceIn(mock, path.split('/')[2]!)
  // A usual long name: on a small phone the choice of the receiver takes a line of its own.
  await mock.do('setAlias', (await mock.user('lin@example.com')).id, (await mock.agent('codex-測試')).id, 'codex-夜間回歸測試-第二台機器')
  await page.goto(path)
  const send = composer(page).getByRole('button', { name: '廣播' })
  await expect(bar(page)).toBeVisible()
  await expect(send).toBeInViewport({ ratio: 1 })
  await bar(page).getByRole('button', { name: '展開公告' }).click()
  await expect(send).toBeInViewport({ ratio: 1 })
  // The chat between the two neither: it scrolls in its own place.
  const [chat, box] = [await main(page).locator('.scroller').boundingBox(), await composer(page).boundingBox()]
  expect(chat!.y + chat!.height).toBeLessThanOrEqual(box!.y + 1)
  expect(await main(page).evaluate((pane) => pane.scrollHeight - pane.clientHeight)).toBeLessThanOrEqual(1)
})

test('what was begun is kept until it is given up on purpose', async ({ page, mock }) => {
  await announceIn(mock, API)
  await page.goto(`/g/${API}`)
  await bar(page).getByRole('button', { name: '編輯公告' }).click()
  await field(page).fill('寫到一半')
  // Only leaving on purpose throws it away: the dialog does not close at a touch beside it.
  await page.mouse.click(5, 5)
  await expect(field(page)).toHaveValue('寫到一半')
  // The session is renewed: the page leaves for Microsoft and comes back.
  const renewed = page.waitForRequest((request) => request.url().includes('/api/auth/microsoft/start?') && request.url().includes('silent=1'))
  await mock.do('endSessions')
  await renewed
  await expect(field(page)).toHaveValue('寫到一半')
  await dialog(page).getByRole('button', { name: '取消' }).click()
  await bar(page).getByRole('button', { name: '編輯公告' }).click()
  await expect(field(page)).toHaveValue(NOTICE)
})

test('the line in the chat shows what an earlier version said', async ({ page, mock }) => {
  await announceIn(mock, API, '第一版')
  await announceIn(mock, API, '第二版')
  await page.goto(`/g/${API}`)
  const first = main(page).getByRole('log').getByText('你 更新了公告').first()
  await first.click()
  await expect(main(page).getByRole('log').getByText('第一版')).toBeVisible()
  await expect(bar(page)).toContainText('第二版')
  await expect(bubble(page, '第一版')).toHaveCount(0)
})
