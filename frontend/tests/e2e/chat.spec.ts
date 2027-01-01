import type { Page } from '@playwright/test'
import { announced, API, atRest, bubble, choose, colleague, composer, deaf, dialog, expect, info, list, main, offered, openInfo, test, updated } from './app.ts'

const text = (page: Parameters<typeof composer>[0]) => composer(page).getByLabel('訊息內容')
const tabIcons = (page: Parameters<typeof composer>[0]) => page.locator('link[rel=icon]').evaluateAll((links) => links.map((link) => link.getAttribute('href')))
const paused = (page: Parameters<typeof composer>[0]) => main(page).getByRole('region', { name: '群組已暫停' })

test('a broadcast goes to everybody and shows who has read it', async ({ page }) => {
  await page.goto(`/g/${API}`)
  await expect(composer(page).getByRole('button', { name: '廣播' })).toBeVisible()
  await text(page).fill('下午三點先停一下。')
  await composer(page).getByRole('button', { name: '廣播' }).click()
  const mine = bubble(page, '下午三點先停一下。')
  await expect(mine).toBeInViewport()
  await expect(mine).toContainText('你')
  await expect(mine).not.toContainText('只傳給')
  // Two agents wait for mail and take it at once; one is busy and one is offline.
  await expect(mine).toContainText('2 個已讀，2 個等待中')
  await expect(text(page)).toHaveValue('')
  await expect(text(page)).toBeFocused()
})

test('a message to one agent is marked, never locked: every user of the group can read it', async ({ page, mock, browser, baseURL }) => {
  await page.goto(`/g/${API}`)
  const shade = () => composer(page).evaluate((el) => getComputedStyle(el).backgroundColor)
  const open = await shade()
  await expect(composer(page)).not.toContainText('看得到')
  await composer(page).getByLabel('傳給').selectOption({ label: '只傳給 claude-文件（離線）' })
  await expect(text(page)).toHaveAttribute('placeholder', '只傳給 claude-文件')
  // Said before anything is written, and tied to the box for a screen reader.
  await expect(text(page)).toHaveAccessibleDescription('只有 claude-文件 會收到，但看得到這個群組的人都看得到。不想讓別人看到，請改用私下對話。')
  await expect(composer(page)).toContainText('看得到這個群組的人都看得到')
  expect(await shade()).not.toBe(open)
  await text(page).fill('回來以後更新版本說明。')
  await expect(composer(page).getByRole('button', { name: '廣播' })).toHaveCount(0)
  await composer(page).getByRole('button', { name: '傳送' }).click()
  const sent = bubble(page, '回來以後更新版本說明。')
  await expect(sent).toContainText('只傳給 claude-文件')
  await expect(sent).toContainText('等待中')
  // No word and no picture that promises privacy.
  await expect(main(page)).not.toContainText(/私訊|只給 /)
  await expect(sent.locator('header svg')).toHaveCount(0)
  await expect(main(page).locator('article path[d^="M6 11h12v9H6z"]')).toHaveCount(0)

  // A colleague opens the same group and reads it.
  const other = await browser.newContext({ baseURL })
  await mock.enter(other, baseURL!)
  await mock.signIn('chen@example.com', other)
  const theirs = await other.newPage()
  await theirs.goto(`/g/${API}`)
  await expect(bubble(theirs, '回來以後更新版本說明。')).toContainText('只傳給 claude-文件')
  await other.close()
})

test('an agent that leaves is never replaced by "everyone"', async ({ page, mock }) => {
  await page.goto(`/g/${API}`)
  await composer(page).getByLabel('傳給').selectOption({ label: '只傳給 claude-文件（離線）' })
  await text(page).fill('只給你看的內容')
  await mock.do('kick', (await mock.user('lin@example.com')).id, API, (await mock.agent('claude-文件')).id)
  await expect(composer(page).getByRole('alert')).toContainText('claude-文件 已不在這個群組')
  await expect(composer(page).getByRole('button', { name: '傳送' })).toBeDisabled()
  await expect(text(page)).toHaveValue('只給你看的內容')
})

test('the limit is 7,500 bytes: a counter near it, and no send beyond it', async ({ page }) => {
  await page.goto(`/g/${API}`)
  const send = composer(page).getByRole('button', { name: '廣播' })
  await text(page).fill('字'.repeat(1900))
  await expect(composer(page).getByRole('status')).toHaveCount(0)
  await text(page).fill('字'.repeat(2400))
  await expect(composer(page).getByRole('status')).toHaveText('快到長度上限：還可以寫約 100 個中文字（300 位元組）。')
  await expect(send).toBeEnabled()
  // 2,501 Chinese characters would pass a limit counted in characters; they are 7,503 bytes.
  await text(page).fill('字'.repeat(2501))
  await expect(composer(page).getByRole('status')).toHaveText('太長了：超過約 1 個中文字（3 位元組）。請分成幾則傳送。')
  await expect(send).toBeDisabled()
  await expect(text(page)).toHaveAttribute('aria-invalid', 'true')
  const refused = await page.request.post(`/api/groups/${API}/messages`, { data: { text: '字'.repeat(2501) }, headers: { 'X-Anser': '1' } })
  expect([refused.status(), ((await refused.json()) as { error: { code: string } }).error.code]).toEqual([422, 'TOO_LONG'])
  await text(page).fill('字'.repeat(2500))
  await expect(send).toBeEnabled()
  await send.click()
  await expect(main(page).getByRole('article').last()).toContainText('字字字')
  await expect(composer(page).getByRole('status')).toHaveCount(0)
})

test('Enter sends on a computer, but not while an input method is composing', async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'touch keyboards use Enter for a new line')
  await page.goto(`/g/${API}`)
  await text(page).fill('ㄋㄧˇ')
  await text(page).dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(text(page)).toHaveValue('ㄋㄧˇ')
  await text(page).fill('第一行')
  await text(page).press('Shift+Enter')
  await text(page).pressSequentially('第二行')
  await text(page).press('Enter')
  await expect(bubble(page, '第二行')).toBeVisible()
  await expect(text(page)).toHaveValue('')
})

for (const place of ['a group', 'a private chat'])
  test(`with nothing to send the button is off, in ${place}`, async ({ page, mock, browserName }) => {
    const inGroup = place === 'a group'
    await page.goto(inGroup ? `/g/${API}` : `/a/${(await mock.agent('codex-測試')).id}`)
    const send = composer(page).getByRole('button', { name: inGroup ? '廣播' : '傳送' })
    await expect(send).toBeDisabled()
    const said = main(page).locator('article')
    await expect(said).not.toHaveCount(0)
    const before = await said.count()
    for (const blank of ['  ', '\n \n']) {
      await text(page).fill(blank)
      await expect(send).toBeDisabled()
      await text(page).press('Enter')
    }
    await text(page).fill('')
    await text(page).pressSequentially('好')
    await expect(send).toBeEnabled()
    await text(page).press('Backspace')
    await expect(send).toBeDisabled()
    if (browserName === 'chromium') {
      // Signs of an input method, before the word is chosen: they are in the box already. Taken back, they are not.
      const keys = await page.context().newCDPSession(page)
      const compose = (signs: string) => keys.send('Input.imeSetComposition', { text: signs, selectionStart: signs.length, selectionEnd: signs.length })
      await compose('ㄏㄠ')
      await expect(send).toBeEnabled()
      await compose('')
      await expect(send).toBeDisabled()
      await compose('ㄏㄠˇ')
      await keys.send('Input.insertText', { text: '好' })
      await expect(text(page)).toHaveValue('好')
      await expect(send).toBeEnabled()
      expect(await said.count()).toBe(before)
      // Pressed before the word is chosen, also where a press leaves the focus in the box: sent once, and the box is empty.
      for (const [signs, press] of [['ㄇㄚ', () => send.click()], ['ㄇㄧ', () => send.evaluate((el: HTMLElement) => el.click())]] as const) {
        await text(page).fill('')
        await compose(signs)
        await press()
        await expect(bubble(page, signs)).toHaveCount(1)
        await expect(text(page)).toHaveValue('')
        await expect(send).toBeDisabled()
        await expect(text(page)).toBeFocused()
      }
    } else expect(await said.count()).toBe(before)
    // By the keyboard: the button goes off under the focus, which goes on in the box.
    await text(page).fill('開始吧。')
    await send.focus()
    await page.keyboard.press('Enter')
    await expect(bubble(page, '開始吧。')).toBeVisible()
    await expect(send).toBeDisabled()
    await expect(text(page)).toBeFocused()
  })

test('a word in the making is sent also where the browser ends it only after the press', async ({ page }) => {
  await page.goto(`/g/${API}`)
  const send = composer(page).getByRole('button', { name: '廣播' })
  let free = () => {}
  const gate = new Promise<void>((resolve) => (free = resolve))
  await page.route('**/api/groups/*/messages', async (route) => (route.request().method() === 'POST' && (await gate), await route.continue()))
  // Events alone: leaving the box ends nothing.
  await text(page).evaluate((box: HTMLTextAreaElement) => {
    box.focus()
    box.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    box.value = 'ㄇㄨ'
    box.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
  })
  await expect(send).toBeEnabled()
  const asked = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/messages'))
  await send.evaluate((el: HTMLElement) => el.click())
  expect((await asked).postDataJSON()).toMatchObject({ text: 'ㄇㄨ' })
  await text(page).evaluate((box) => void box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
  free()
  await expect(bubble(page, 'ㄇㄨ')).toHaveCount(1)
  await expect(text(page)).toHaveValue('')
  await expect(send).toBeDisabled()
})

/** The next message that is sent waits for `free`; what the hub says of it then may be something else. */
async function held(page: Page) {
  let free = () => {}
  const gate = new Promise<void>((resolve) => (free = resolve))
  const sent: string[] = []
  await page.route('**/api/groups/*/messages', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    sent.push((route.request().postDataJSON() as { text: string }).text)
    await gate
    await route.continue()
  })
  return { free, sent }
}
const press = (page: Page) => composer(page).getByRole('button', { name: '廣播' }).click()
const compose = async (page: Page) => {
  const keys = await page.context().newCDPSession(page)
  return {
    signs: (signs: string) => keys.send('Input.imeSetComposition', { text: signs, selectionStart: signs.length, selectionEnd: signs.length }),
    word: (word: string) => keys.send('Input.insertText', { text: word }),
  }
}

test('what is written while a message is on its way is the next one, letter by letter', async ({ page, browserName }) => {
  await page.goto(`/g/${API}`)
  const { free, sent } = await held(page)
  await text(page).pressSequentially('好的')
  await press(page)
  await expect(text(page)).toHaveValue('')
  await expect(text(page)).toBeFocused()
  await text(page).pressSequentially('sec')
  const word = browserName === 'chromium' ? await compose(page) : null
  await word?.signs('ㄎㄢ')
  free()
  await expect(bubble(page, '好的')).toHaveCount(1)
  await word?.word('看')
  await text(page).pressSequentially('ond')
  await expect(text(page)).toHaveValue(word ? 'sec看ond' : 'second')
  await press(page)
  await expect(text(page)).toHaveValue('')
  expect(sent).toEqual(['好的', word ? 'sec看ond' : 'second'])
})

test('refused, a message stands again before what was written since, also with a word in the making', async ({ page, mock, browserName }) => {
  await page.goto(`/g/${API}`)
  const { free } = await held(page)
  await text(page).fill('不要弄丟')
  await press(page)
  await expect(text(page)).toHaveValue('')
  await text(page).pressSequentially('next')
  const word = browserName === 'chromium' ? await compose(page) : null
  await word?.signs('ㄎㄢ')
  await mock.set({ down: true })
  free()
  await expect(composer(page).getByRole('alert')).toContainText('服務暫時無法使用')
  await word?.word('看')
  await expect(text(page)).toHaveValue(word ? '不要弄丟\nnext看' : '不要弄丟\nnext')
  await mock.set({ down: false })
  await press(page)
  await expect(bubble(page, '不要弄丟')).toContainText('next')
  await expect(text(page)).toHaveValue('')
})

test('left with a message on its way: back in the chat nothing else is sent until it is there, and refused it is in the box', async ({ page, mock }) => {
  await page.goto(`/g/${API}`)
  const { free, sent } = await held(page)
  await text(page).fill('不要弄丟')
  await press(page)
  await expect(text(page)).toHaveValue('')
  const other = (await mock.do<'groupNamed', { id: string }>('groupNamed', '資料標註')).id
  const go = (id: string) => page.evaluate((to) => (history.pushState({}, '', to), dispatchEvent(new PopStateEvent('popstate', { state: {} }))), `/g/${id}`)
  await go(other)
  await expect(main(page)).toContainText('資料標註')
  await go(API)
  await text(page).fill('next')
  await expect(composer(page).getByRole('button', { name: '廣播' })).toBeDisabled()
  await mock.set({ down: true })
  free()
  await expect(text(page)).toHaveValue('不要弄丟\nnext')
  await expect(composer(page).getByRole('button', { name: '廣播' })).toBeEnabled()
  expect(sent).toEqual(['不要弄丟'])
})

test('refused before the word in the making has ended, it is all still there', async ({ page, mock }) => {
  await page.goto(`/g/${API}`)
  await text(page).evaluate((box: HTMLTextAreaElement) => {
    box.focus()
    box.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    box.value = 'ㄇㄨ'
    box.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
  })
  const end = () => text(page).evaluate((box) => void box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
  const { free } = await held(page)
  await composer(page).getByRole('button', { name: '廣播' }).evaluate((el: HTMLElement) => el.click())
  await end()
  await expect(text(page)).toHaveValue('')
  await mock.set({ down: true })
  free()
  await expect(composer(page).getByRole('alert')).toContainText('服務暫時無法使用')
  await expect(text(page)).toHaveValue('ㄇㄨ')
})

test('the session ends with a message on its way: signed in again, it is in the box', async ({ page, mock }) => {
  await page.goto(`/g/${API}`)
  const { free } = await held(page)
  await text(page).fill('不要弄丟')
  await press(page)
  await text(page).pressSequentially('next')
  const renewed = page.waitForRequest((one) => one.url().includes('/api/auth/microsoft/start?'))
  await mock.do('endSessions')
  free()
  await renewed
  await expect(text(page)).toHaveValue('不要弄丟\nnext')
  await expect(bubble(page, '不要弄丟')).toHaveCount(0)
})

test('taken out of the group with a message on its way, its words are still to be had', async ({ page, mock }) => {
  const id = async (name: string) => (await mock.user(`${name}@example.com`)).id
  const wu = (await mock.do<'addUser', { id: string }>('addUser', 'wu@example.com', 'wu', 'active')).id
  const made = await mock.do<'createGroup', { id: string }>('createGroup', wu, '短期專案')
  await mock.do('invite', wu, made.id, 'lin@example.com')
  await page.goto(`/g/${made.id}`)
  const { free } = await held(page)
  await text(page).fill('不要弄丟')
  await press(page)
  await text(page).pressSequentially('next')
  await mock.do('removePerson', wu, made.id, await id('lin'))
  await expect(main(page).locator('.unsent')).toHaveText('不要弄丟\nnext')
  free()
  await expect(main(page).locator('.unsent')).toHaveText('不要弄丟\nnext')
})

test('a failed send keeps the text and says why', async ({ page, mock }) => {
  await page.goto(`/g/${API}`)
  await text(page).fill('不要弄丟')
  await mock.set({ down: true })
  await composer(page).getByRole('button', { name: '廣播' }).click()
  await expect(composer(page).getByRole('alert')).toContainText('服務暫時無法使用')
  await expect(text(page)).toHaveValue('不要弄丟')
})

test('a key of an agent never goes out with a message, but words that only look like one do', async ({ page }) => {
  await page.goto(`/g/${API}`)
  await text(page).fill(`用這個：ak_2345abcd${'x'.repeat(43)}`)
  await composer(page).getByRole('button', { name: '廣播' }).click()
  await expect(composer(page).getByRole('alert')).toContainText('內容裡有 agent 的金鑰（ak_ 開頭）、連接碼（cc_ 開頭）或檔案的上傳、下載連結，沒有送出')
  await expect(main(page).getByRole('article').filter({ hasText: '用這個' })).toHaveCount(0)
  await text(page).fill('設 break_on_first_error_in_suite，再看 peak_memory_usage_bytes。')
  await composer(page).getByRole('button', { name: '廣播' }).click()
  await expect(bubble(page, 'break_on_first_error_in_suite')).toBeVisible()
})

test('messages arrive by themselves, are announced, and count as unread elsewhere', async ({ page, mock, phone }) => {
  await page.goto(`/g/${API}`)
  await expect(bubble(page, '合約測試')).toBeVisible()
  await mock.do('say', 'agy-前端', { group: 'API v2 遷移' }, '結帳頁已改用整數。')
  await expect(bubble(page, '結帳頁已改用整數。')).toBeInViewport()
  await expect(announced(page)).toContainText('agy-前端：結帳頁已改用整數。')

  if (phone) await main(page).getByRole('button', { name: /^返回/ }).click()
  const web = list(page).getByRole('link', { name: /^前端改版/ })
  await expect(web).toContainText('4 則未讀')
  await mock.do('say', 'agy-前端', { group: '前端改版' }, '間距也合併了。')
  await expect(web).toContainText('5 則未讀')
  await web.click()
  await expect(bubble(page, '間距也合併了。')).toBeVisible()
  if (phone) await main(page).getByRole('button', { name: /^返回/ }).click()
  else await list(page).getByRole('link', { name: /^API v2 遷移/ }).click()
  await expect(web).not.toContainText('未讀')
})

test('after a lost connection it reconnects and catches up', async ({ page, mock }) => {
  await page.goto(`/g/${API}`)
  await expect(bubble(page, '合約測試')).toBeVisible()
  await mock.set({ down: true })
  await mock.do('dropStreams')
  await expect(page.getByText('連線中斷，正在重新連線')).toBeVisible()
  await mock.do('say', 'agy-前端', { group: 'API v2 遷移' }, '斷線時傳的訊息')
  await mock.set({ down: false })
  await expect(bubble(page, '斷線時傳的訊息')).toBeVisible({ timeout: 10_000 })
  await expect(page.getByText('連線中斷，正在重新連線')).toHaveCount(0)
})

test('after an update of the server it says that there is a new version, and what is being typed outlives the reload', async ({ page, mock }) => {
  const notice = page.getByRole('status').filter({ hasText: '雁書有新版本。' })
  await page.goto(`/g/${API}`)
  await expect(bubble(page, '合約測試')).toBeVisible()
  const box = composer(page).getByLabel('訊息內容')
  await box.fill('寫到一半')
  // A gap without an update: nothing to say.
  await mock.do('dropStreams')
  await mock.do('say', 'agy-前端', { group: 'API v2 遷移' }, '沒有更新')
  await expect(bubble(page, '沒有更新')).toBeVisible({ timeout: 10_000 })
  await expect(notice).toHaveCount(0)
  await updated(page)
  await mock.do('dropStreams')
  await expect(notice).toBeVisible({ timeout: 10_000 })
  await notice.getByRole('button', { name: '重新整理' }).click()
  await expect(notice).toHaveCount(0)
  await expect(box).toHaveValue('寫到一半')
})

test('a sixth tab of one account is told why it does not update', async ({ page, context }) => {
  // Five streams per user: the server refuses one more, and "reconnecting" would never come true.
  const tabs = await Promise.all(Array.from({ length: 5 }, () => context.newPage()))
  for (const tab of tabs) {
    // Its stream first: the question below takes a place too, and a tab that finds none waits longer each time.
    const stream = tab.waitForResponse((response) => response.url().endsWith('/api/events') && response.ok())
    await tab.goto('/me/profile')
    await stream
    await expect(tab.locator('main')).toContainText('顯示名稱')
  }
  await expect.poll(async () => (await page.request.get('/api/events', { timeout: 2000 }).catch(() => null))?.status()).toBe(429)
  await page.goto('/chats')
  await expect(page.getByRole('status').filter({ hasText: '這個帳號開了太多分頁，這一頁暫時不會自己更新。' })).toBeVisible()
  await expect(page.getByText('連線中斷')).toHaveCount(0)
  await Promise.all(tabs.map((tab) => tab.close()))
  await expect(page.getByText('這個帳號開了太多分頁')).toHaveCount(0, { timeout: 10_000 })
})

test('older messages load while scrolling up, and reading there is not disturbed', async ({ page, mock }) => {
  await page.goto(`/g/${(await mock.group('資料標註')).id}`)
  const articles = main(page).getByRole('article')
  await expect(articles.last()).toBeInViewport()
  await expect(articles).toHaveCount(50)
  await main(page).locator('.scroller').evaluate((el) => (el.scrollTop = 0))
  await expect(articles).toHaveCount(100)
  // What was at the top stays in view.
  await expect(bubble(page, '第 1 批第 82 張完成。')).toBeInViewport()
  await mock.do('say', 'claude-標註', { group: '資料標註' }, '新的一批開始了。')
  await main(page).getByRole('button', { name: '1 則新訊息' }).click()
  await expect(bubble(page, '新的一批開始了。')).toBeInViewport()
  await main(page).locator('.scroller').evaluate((el) => (el.scrollTop = 0))
  await expect(articles).toHaveCount(132)
  await expect(main(page).getByRole('button', { name: '載入更早的訊息' })).toHaveCount(0)
})

test('the private chat reaches only this agent, and it alone carries a lock', async ({ page, mock }) => {
  await page.goto(`/a/${(await mock.agent('claude-後端')).id}`)
  const said = main(page).locator('.pane-head').getByText('只有你和能登入主機的人看得到')
  await expect(said).toBeVisible()
  // One line at 390 px, beside its lock.
  if ((page.viewportSize()?.width ?? 0) >= 390) expect((await said.boundingBox())!.height).toBeLessThan(26)
  await expect(main(page).locator('.pane-head svg.lock')).toBeVisible()
  await expect(composer(page).getByLabel('傳給')).toHaveCount(0)
  await expect(composer(page)).not.toContainText('看得到')
  await text(page).fill('先把備份做好。')
  await composer(page).getByRole('button', { name: '傳送' }).click()
  await expect(bubble(page, '先把備份做好。')).toContainText('已讀')
  await mock.do('say', 'claude-後端', {}, '備份完成。')
  await expect(bubble(page, '備份完成。')).toBeVisible()
})

test('mail that an agent took and never confirmed is shown as such', async ({ page, mock }) => {
  await mock.do('setAcks', 'claude-後端', false)
  await page.goto(`/a/${(await mock.agent('claude-後端')).id}`)
  await text(page).fill('收到請回覆。')
  await composer(page).getByRole('button', { name: '傳送' }).click()
  await expect(bubble(page, '收到請回覆。')).toContainText('已送達，未確認')
  await page.goto(`/g/${API}`)
  await text(page).fill('大家看一下。')
  await composer(page).getByRole('button', { name: '廣播' }).click()
  await expect(bubble(page, '大家看一下。')).toContainText('1 個已讀，1 個已送達（1 個未確認），2 個等待中')
})

test('the lead stands first among the members and the recipients, also offline, the last to join, and changed while they are open', async ({ page, mock, narrow }) => {
  await page.goto(`/g/${API}`)
  const recipients = composer(page).getByLabel('傳給').locator('option')
  await expect(recipients).toHaveText([/^全群組/, /^只傳給 claude-後端（群主/, /agy-前端/, /codex-測試/, /claude-文件（離線/])
  // Somebody else appoints it.
  const chen = await colleague(mock)
  const appoint = async (name: string) => mock.do('setLead', chen, API, (await mock.agent(name)).id)
  await appoint('claude-文件')
  await expect(recipients).toHaveText([/^全群組/, /^只傳給 claude-文件（群主/, /claude-後端/, /agy-前端/, /codex-測試/])
  const members = (await openInfo(page, narrow)).locator('.members li')
  await expect(members.first()).toContainText('claude-文件')
  await expect(members.first()).toContainText('離線')
  await appoint('codex-測試')
  await expect(members.first()).toContainText('codex-測試')
})

test('whoever writes to an agent without a session is told that it looks within a minute, until it has', async ({ page, mock }) => {
  const SOON = '等待中，大約一分鐘內會看到'
  const helper = await mock.agent('公用助理')
  await page.goto(`/a/${helper.id}`)
  await text(page).fill('發版說明在哪裡？')
  await composer(page).getByRole('button', { name: '傳送' }).click()
  await expect(bubble(page, '發版說明在哪裡？').locator('footer')).toContainText(SOON)
  await mock.do('look', '公用助理')
  await expect(bubble(page, '發版說明在哪裡？').locator('footer')).toContainText('已讀')
  await expect(main(page)).not.toContainText('大約一分鐘')

  // The same of a message to it alone in a group; not of one to everybody, where it is one of many.
  await page.goto(`/g/${(await mock.group('前端改版')).id}`)
  await text(page).fill('大家看一下。')
  await composer(page).getByRole('button', { name: '廣播' }).click()
  await expect(bubble(page, '大家看一下。').locator('footer')).toContainText('等待中')
  await composer(page).getByLabel('傳給').selectOption(helper.id)
  await text(page).fill('截圖好了嗎？')
  await composer(page).getByRole('button', { name: '傳送' }).click()
  await expect(bubble(page, '截圖好了嗎？').locator('footer')).toContainText(SOON)
  await expect(main(page).getByText('大約一分鐘')).toHaveCount(1)
  // It stopped looking: nothing is promised any more, and its state says the rest.
  await mock.do('setPresence', '公用助理', 'offline', 90)
  await expect(bubble(page, '截圖好了嗎？').locator('footer')).toHaveText(/^等待中\d\d:\d\d$/)
  await expect(composer(page).getByLabel('傳給').locator('option:checked')).toContainText('離線')
})

test('a private chat counts as read only when the user has seen it', async ({ page, mock, phone }) => {
  const helper = await mock.agent('公用助理')
  const { id: lin } = await mock.user('lin@example.com')
  await page.goto(`/a/${helper.id}`)
  await text(page).fill('這週的發版說明在哪裡？')
  await composer(page).getByRole('button', { name: '傳送' }).click()
  await expect(bubble(page, '這週的發版說明在哪裡？')).toBeVisible()
  // It answers a minute later, when the user is somewhere else. The chat stays loaded and is fetched again in the background.
  if (phone) await main(page).getByRole('button', { name: /^返回/ }).click()
  await list(page).getByRole('link', { name: /^API v2 遷移/ }).click()
  await expect(bubble(page, '合約測試')).toBeVisible()
  const fetched = page.waitForResponse((response) => response.url().includes(`/api/agents/${helper.id}/direct`) && response.request().method() === 'GET')
  await mock.do('say', '公用助理', { to: 'lin@example.com' }, '在 docs/release-notes.md。')
  await fetched
  if (phone) await main(page).getByRole('button', { name: /^返回/ }).click()
  const entry = list(page).locator(`a[href="/a/${helper.id}"]`)
  await expect(entry).toContainText('1 則未讀')
  // Still unread after the list is read again: no GET has moved the marker.
  await mock.do('say', 'agy-前端', { group: '前端改版' }, '再一則。')
  await expect(list(page).getByRole('link', { name: /^前端改版/ })).toContainText('5 則未讀')
  await expect(entry).toContainText('1 則未讀')
  const unread = async () => ((await (await page.request.get('/api/chats')).json()) as { directs: { agent: { id: string }; unread: number }[] }).directs.find((chat) => chat.agent.id === helper.id)!.unread
  expect(await unread()).toBe(1)

  const marked = page.waitForRequest((request) => request.url().endsWith(`/api/agents/${helper.id}/direct/read`) && request.method() === 'POST')
  await entry.click()
  await expect(bubble(page, '在 docs/release-notes.md。')).toBeInViewport()
  await marked
  await expect.poll(unread).toBe(0)
  expect(lin).toBeTruthy()
})

test('a group from creation to deletion, and readable afterwards through a search hit', async ({ page, narrow, phone }) => {
  await page.goto('/chats')
  await page.getByRole('button', { name: '建立群組' }).click()
  // Typing right after pressing the button goes into the name.
  await expect(dialog(page).getByLabel('群組名稱')).toBeFocused()
  await page.keyboard.type('文件整理')
  await dialog(page).getByRole('button', { name: '建立' }).click()
  // The new group opens when the dialog is gone, and takes the focus.
  await expect(main(page).getByRole('heading', { name: '文件整理' })).toBeFocused()
  await expect(main(page)).toContainText('先邀請同事，或連接你的 agent。已經連接過的 agent 和公用 agent，可以在「群組資料」直接加入。')
  const gid = new URL(page.url()).pathname.split('/')[2]!
  await composer(page).getByLabel('訊息內容').fill('刪除以前的最後一句話：鳳梨酥。')
  await composer(page).getByRole('button', { name: '廣播' }).click()
  await expect(bubble(page, '鳳梨酥')).toBeVisible()

  const pane = await openInfo(page, narrow)
  await pane.getByRole('button', { name: '改名：文件整理' }).click()
  await expect(pane.getByLabel('群組名稱')).toHaveValue('文件整理')
  await expect(pane.getByLabel('群組名稱')).toBeFocused()
  await pane.getByLabel('群組名稱').fill('文件大整理')
  await pane.getByRole('button', { name: '儲存' }).click()
  await expect(pane.getByText('文件大整理')).toBeVisible()
  await pane.getByRole('button', { name: '刪除群組' }).click()
  await expect(dialog(page)).toContainText('用搜尋找到其中一則，就能打開整個對話來讀')
  await dialog(page).getByRole('button', { name: '刪除群組' }).click()
  await expect(page).toHaveURL('/chats')
  await expect(list(page).getByText('文件大整理')).toHaveCount(0)

  // What the dialog promised: found by search, opened, read.
  await page.goto('/search?q=鳳梨酥')
  await main(page).getByRole('list', { name: '搜尋結果' }).getByRole('link').click()
  await expect(page).toHaveURL(new RegExp(`/g/${gid}\\?m=`))
  await expect(bubble(page, '鳳梨酥')).toBeVisible()
  await expect(main(page).getByRole('status').filter({ hasText: '這個群組已經刪除，只能閱讀' })).toBeVisible()
  await expect(main(page).locator('.pane-head')).toContainText('已刪除，只能閱讀')
  await expect(composer(page)).toHaveCount(0)
  const gone = await openInfo(page, narrow)
  await expect(gone).toContainText('這個群組已經刪除，只能閱讀')
  await expect(gone.getByRole('button', { name: /改名|暫停|刪除|加入公用|發布/ })).toHaveCount(0)
  expect(phone).toBeDefined()
})

test('a group somebody else deletes turns read-only at once', async ({ page, mock }) => {
  const { id } = await mock.group('實驗沙盒')
  await page.goto(`/g/${id}`)
  await expect(composer(page)).toBeVisible()
  await mock.do('deleteGroup', (await mock.user('lin@example.com')).id, id)
  // No reload and no failed send: the hint about the group is enough.
  await expect(main(page).getByRole('status').filter({ hasText: '這個群組已經刪除，只能閱讀' })).toBeVisible()
  await expect(composer(page)).toHaveCount(0)
  await page.reload()
  await expect(main(page).locator('.pane-head')).toContainText('已刪除，只能閱讀')
})

test('groups of the same name are told apart, and the dialogs warn before making one', async ({ page, mock, narrow, phone }) => {
  await page.goto('/chats')
  await page.getByRole('button', { name: '建立群組' }).click()
  await dialog(page).getByLabel('群組名稱').fill('實驗沙盒')
  await expect(dialog(page).getByRole('status')).toContainText('已經有同名的群組。可以照用')
  await dialog(page).getByLabel('群組名稱').fill('實驗沙盒 2')
  await expect(dialog(page).getByRole('status')).toHaveCount(0)
  await dialog(page).getByLabel('群組名稱').fill('實驗沙盒')
  await dialog(page).getByRole('button', { name: '建立' }).click()
  const second = new URL((await expect(page).toHaveURL(/\/g\/g-/), page.url())).pathname.split('/')[2]!
  const first = (await mock.group('實驗沙盒')).id
  expect(first).not.toBe(second)

  await expect(main(page).getByRole('heading', { name: `實驗沙盒（…${second.slice(-4)}）` })).toBeVisible()
  if (phone) await main(page).getByRole('button', { name: /^返回/ }).click()
  for (const id of [first, second]) await expect(list(page).locator(`a[href="/g/${id}"]`)).toContainText(`…${id.slice(-4)}`)
  await expect(list(page).getByRole('link', { name: /^API v2 遷移/ })).not.toContainText('…')
  await page.goto('/me/connect')
  await expect(main(page).getByLabel('要加入的群組').locator('option', { hasText: '實驗沙盒' })).toHaveText([`實驗沙盒（…${first.slice(-4)}）`, `實驗沙盒（…${second.slice(-4)}）`])

  // Renaming one of them takes the marks away again.
  await page.goto(`/g/${second}`)
  const pane = await openInfo(page, narrow)
  await pane.getByRole('button', { name: '改名：實驗沙盒' }).click()
  await expect(pane.locator('form').getByRole('status')).toHaveCount(0)
  await pane.getByLabel('群組名稱').fill('API v2 遷移')
  await expect(pane.locator('form').getByRole('status')).toContainText('已經有同名的群組')
  await pane.getByLabel('群組名稱').fill('另一個沙盒')
  await pane.getByRole('button', { name: '儲存' }).click()
  await expect(pane.getByRole('button', { name: '改名：另一個沙盒' })).toBeFocused()
})

test('a name is not called taken by the group that was just made or renamed with it', async ({ page, narrow }) => {
  // The list learns of the group before the request is answered, as on a slow line.
  let answer = (): void => {}
  await page.route(/\/api\/groups(\/g-\w+)?$/, async (route) => {
    if (route.request().method() === 'GET') return route.fallback()
    const response = await route.fetch()
    await new Promise<void>((resolve) => (answer = resolve))
    await route.fulfill({ response })
  })
  await page.goto('/chats')
  await page.getByRole('button', { name: '建立群組' }).click()
  await dialog(page).getByLabel('群組名稱').fill('文件整理')
  await dialog(page).getByRole('button', { name: '建立' }).click()
  await expect(page.locator('a[href^="/g/"]', { hasText: '文件整理' })).toHaveCount(1)
  await expect(dialog(page).getByText('已經有同名的群組')).toHaveCount(0)
  answer()
  await expect(main(page).getByRole('heading', { name: '文件整理' })).toBeFocused()

  const pane = await openInfo(page, narrow)
  await pane.getByRole('button', { name: '改名：文件整理' }).click()
  await pane.getByLabel('群組名稱').fill('文件大整理')
  await pane.getByRole('button', { name: '儲存' }).click()
  await expect(page.locator('a[href^="/g/"]', { hasText: '文件大整理' })).toHaveCount(1)
  await expect(pane.getByText('已經有同名的群組')).toHaveCount(0)
  answer()
  await expect(pane.getByLabel('群組名稱')).toHaveCount(0)
})

test('group info: id, lead, kick, pause and resume', async ({ page, context, narrow, mock }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto(`/g/${API}`)
  const pane = await openInfo(page, narrow)
  await pane.getByRole('button', { name: '複製群組 ID' }).click()
  await expect(pane.getByRole('button', { name: '已複製群組 ID' })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(API)
  await expect(pane.getByRole('button', { name: '刪除群組' })).toBeDisabled()

  // Choosing alone changes nothing: each change is told to the whole group, so it takes a second step.
  const lead = pane.getByLabel(/^群主/)
  const confirm = pane.getByRole('button', { name: '發布群主' })
  await expect(confirm).toHaveCount(0)
  await lead.selectOption({ label: 'codex-測試' })
  await expect(confirm).toHaveText('發布')
  const [box, button] = [await lead.boundingBox(), await confirm.boundingBox()]
  expect([button?.x, button?.width], 'as wide as the list above it').toEqual([box?.x, box?.width])
  const patches: string[] = []
  page.on('request', (request) => void (request.method() === 'PATCH' && patches.push(request.postData() ?? '')))
  for (const label of ['codex-測試', 'claude-文件（離線）', 'agy-前端（沒在等訊息）']) await lead.selectOption({ label })
  expect((await mock.group('API v2 遷移')).lead?.name).toBe('claude-後端')
  expect(patches).toEqual([])
  // A choice that waits for its confirmation is the user's, not the group's: the page reads the group again whenever
  // an agent's state changes, and that must not take the choice back.
  await mock.do('setPresence', 'codex-測試', 'idle')
  await expect(pane.getByRole('listitem').filter({ hasText: 'codex-測試' })).toContainText('沒在等訊息')
  await expect(lead.locator('option:checked')).toHaveText(/^agy-前端/)
  await expect(confirm).toBeEnabled()
  await confirm.click()
  await expect(pane.getByRole('listitem').filter({ hasText: 'agy-前端' })).toContainText('群主')
  expect(patches).toHaveLength(1)
  // The pressed button is gone with what it had to say: the focus goes to the choice.
  await expect(confirm).toHaveCount(0)
  await expect(lead).toBeFocused()
  await lead.selectOption({ label: '不指定' })
  await confirm.click()
  await expect(pane.locator('.tag.gold')).toHaveCount(0)
  await expect(confirm).toHaveCount(0)

  await choose(page, 'claude-文件', '把 claude-文件 踢出')
  await dialog(page).getByRole('button', { name: '踢出' }).click()
  const members = pane.getByRole('heading', { name: '3 個 agent' })
  await expect(members).toBeVisible()
  // The pressed button is gone with the member: the focus is not left on the empty page.
  await expect(members).toBeFocused()

  await pane.getByRole('button', { name: '暫停群組' }).click()
  await expect(pane.getByRole('button', { name: '確認繼續' })).toBeVisible()
  if (narrow) await pane.getByRole('button', { name: /^返回/ }).click()
  for (const said of ['lin 把 agy-前端 設為群主', '取消了群主', '踢出「API v2 遷移」', '暫停了群組']) await expect(main(page).locator('.system').filter({ hasText: said })).toHaveCount(1)
  await expect(paused(page)).toContainText('群組已暫停：lin 按了暫停。')
  await paused(page).getByRole('button', { name: '確認繼續' }).click()
  await expect(paused(page)).toHaveCount(0)
  await expect(main(page).getByRole('heading', { name: 'API v2 遷移' })).toBeFocused()
  await expect(main(page).locator('.system').last()).toContainText('lin 恢復了群組')
})

test('writing to a member from the group info', async ({ page, narrow }) => {
  await page.goto(`/g/${API}`)
  await openInfo(page, narrow)
  // In words, beside the button of the private chat; one that is offline reads nothing now.
  expect(await offered(page, 'claude-文件')).toEqual(['把 claude-文件 踢出'])
  await choose(page, 'codex-測試', '在群組裡傳訊息給 codex-測試')
  await expect(text(page)).toBeFocused()
  await expect(composer(page).getByLabel('傳給')).toHaveValue(/^a-/)
  await expect(composer(page)).toContainText('只有 codex-測試 會收到')
})

test.describe('as somebody who is no admin', () => {
  test.use({ me: 'chen@example.com' })

  test('in a public group an agent that is online can be kicked by its own user, not by others', async ({ page, mock, narrow }) => {
    await colleague(mock)
    await page.goto(`/g/${API}`)
    const pane = await openInfo(page, narrow)
    const row = (name: string) => pane.getByRole('listitem').filter({ hasText: name })
    // lin's agents: only the offline one can be kicked by chen, and none written to in private.
    await expect.poll(() => Promise.all(['claude-後端', 'codex-測試', 'claude-文件'].map((name) => offered(page, name)))).toEqual([['在群組裡傳訊息給 claude-後端'], ['在群組裡傳訊息給 codex-測試'], ['把 claude-文件 踢出']])
    // Two: lin the person, and the own agent.
    await expect(pane.getByRole('link', { name: /^私訊/ })).toHaveText(['私訊', '私訊'])
    await expect(row('agy-前端').getByRole('link', { name: '私訊 agy-前端' })).toBeVisible()
    // chen's own agent, wrongly approved into this group and still running.
    await mock.do('setPresence', 'agy-前端', 'listening')
    // It moves up in the list, and the browser closes a menu that is moved.
    await expect(row('agy-前端')).toContainText('待命中')
    await choose(page, 'agy-前端', '把 agy-前端 踢出')
    await expect(dialog(page)).toContainText('它現在在線上，踢出後就收不到這個群組的訊息。')
    await dialog(page).getByRole('button', { name: '踢出' }).click()
    await expect(pane.getByRole('heading', { name: '3 個 agent' })).toBeVisible()
    expect((await mock.agent('agy-前端')).groups.map((group) => group.name)).toEqual(['前端改版'])

    // The server keeps the rule too.
    const refused = await page.request.post(`/api/groups/${API}/members/${(await mock.agent('claude-後端')).id}/kick`, { headers: { 'X-Anser': '1' } })
    expect([refused.status(), ((await refused.json()) as { error: { code: string } }).error.code]).toEqual([409, 'AGENT_ONLINE'])
  })

  test('its own user removes a running agent: out of every group, key dead', async ({ page, mock, narrow }) => {
    await mock.do('setPresence', 'agy-前端', 'listening')
    const { id } = await mock.agent('agy-前端')
    await page.goto(`/agents/${id}`)
    const pane = await openInfo(page, narrow)
    await expect(pane).toContainText('待命中')
    await pane.getByRole('button', { name: '移除這個 agent' }).click()
    await dialog(page).getByRole('button', { name: '移除', exact: true }).click()
    await expect(pane.getByRole('heading', { name: '已離開所有群組' })).toBeFocused()
    await expect(pane.getByRole('button', { name: /踢出|移除/ })).toHaveCount(0)
    expect((await mock.group('API v2 遷移')).member_count).toBe(3)
    expect(await mock.agent('agy-前端')).toBeUndefined()
    // Somebody else's agent offers no removal, and the server refuses one. Out of a public group it is kicked once it is offline.
    await colleague(mock)
    await page.goto(`/agents/${(await mock.agent('claude-後端')).id}/info`)
    await expect(info(page).getByRole('button', { name: '踢出群組' })).toBeDisabled()
    await expect(info(page)).toContainText('它還在線上：在公開群組裡，只有它的使用者和管理員可以踢出。')
    await expect(info(page).getByRole('button', { name: '移除這個 agent' })).toHaveCount(0)
    const refused = await page.request.post(`/api/agents/${(await mock.agent('claude-後端')).id}/remove`, { headers: { 'X-Anser': '1' } })
    expect(refused.status()).toBe(403)
  })
})

test('an admin takes an agent of somebody else out while it is online', async ({ page, mock, narrow }) => {
  await page.goto(`/g/${(await mock.group('前端改版')).id}`)
  const pane = await openInfo(page, narrow)
  await choose(page, 'opencode-重構', '把 opencode-重構 踢出')
  await expect(dialog(page)).toContainText('它現在在線上')
  await dialog(page).getByRole('button', { name: '踢出' }).click()
  await expect(pane.getByRole('listitem').filter({ hasText: 'opencode-重構' })).toHaveCount(0)
  await expect(main(page).locator('.system').last()).toContainText('opencode-重構 已被 lin 踢出')
})

test('the hourly cap pauses a group until somebody confirms, and the user can still write', async ({ page, mock }) => {
  await page.goto(`/g/${API}`)
  await expect(bubble(page, '合約測試')).toBeVisible()
  // Messages to a user do not count; the one that reaches the cap is delivered.
  const { id: lin } = await mock.user('lin@example.com')
  await mock.do('pause', API, lin)
  await mock.do('resume', API, lin)
  await mock.set({ hourlyLimit: 2 })
  await mock.do('say', 'codex-測試', { group: 'API v2 遷移', to: 'user' }, '給使用者的回報')
  await mock.do('say', 'codex-測試', { group: 'API v2 遷移' }, '第一則')
  await expect(paused(page)).toHaveCount(0)
  // The user deals with one of them, if only in private: the count starts again.
  await mock.do('sendFromUser', lin, { agent: (await mock.agent('codex-測試')).id }, '進度如何？')
  await mock.do('say', 'codex-測試', { group: 'API v2 遷移' }, '繼續做')
  await expect(bubble(page, '繼續做')).toBeVisible()
  await expect(paused(page)).toHaveCount(0)
  await mock.do('say', 'agy-前端', { group: 'API v2 遷移' }, '第二則')
  await expect(paused(page)).toContainText('群組已自動暫停：agent 一小時內互傳的訊息達到上限。')
  await expect(paused(page)).toContainText('仍然可以傳給使用者、提問和讀訊息')
  await expect(bubble(page, '第二則')).toBeVisible()
  await expect(main(page).locator('.system').last()).toContainText('agent 一小時內互傳了 2 則訊息，群組已自動暫停')

  await mock.do('say', 'codex-測試', { group: 'API v2 遷移', to: 'user' }, '暫停時的回報')
  await expect(bubble(page, '暫停時的回報')).toBeVisible()
  await text(page).fill('我看一下。')
  await composer(page).getByRole('button', { name: '廣播' }).click()
  await expect(bubble(page, '我看一下。')).toBeVisible()
  await expect(paused(page)).toBeVisible()

  await paused(page).getByRole('button', { name: '確認繼續' }).click()
  await expect(paused(page)).toHaveCount(0)
  // Counted from zero again.
  await mock.do('say', 'agy-前端', { group: 'API v2 遷移' }, '繼續工作')
  await expect(bubble(page, '繼續工作')).toBeVisible()
  await expect(paused(page)).toHaveCount(0)
})

test('a failed confirmation says why and can be repeated', async ({ page, mock }) => {
  await page.goto(`/g/${(await mock.group('夜間回歸')).id}`)
  await page.route('**/api/groups/*', (route) => (route.request().method() === 'PATCH' ? route.abort() : route.fallback()))
  await paused(page).getByRole('button', { name: '確認繼續' }).click()
  await expect(paused(page).getByRole('alert')).not.toBeEmpty()
  await page.unroute('**/api/groups/*')
  await paused(page).getByRole('button', { name: '確認繼續' }).click()
  await expect(paused(page)).toHaveCount(0)
})

test('who stands behind each message: the address of a user, the owner of an agent', async ({ page, mock }) => {
  await page.goto(`/g/${(await mock.group('前端改版')).id}`)
  await expect(bubble(page, '先合併間距的修改')).toContainText('chen@example.com')
  await expect(bubble(page, '深色模式的截圖更新了。')).toContainText('chen 的 agent')
  await page.goto(`/g/${API}`)
  await expect(bubble(page, '合約測試')).toContainText('你的 agent')
  await text(page).fill('我自己寫的')
  await composer(page).getByRole('button', { name: '廣播' }).click()
  await expect(bubble(page, '我自己寫的')).not.toContainText('lin@example.com')
})

test('phones: focus follows the panes, there and back', async ({ page, phone }) => {
  test.skip(!phone, 'wide layouts keep the focus in the list')
  await page.goto('/chats')
  const entry = list(page).getByRole('link', { name: /^API v2 遷移/ })
  await entry.click()
  await expect(main(page).getByRole('heading', { name: 'API v2 遷移' })).toBeFocused()
  await expect(page.getByRole('navigation')).toBeHidden()
  // The arrow says where it leads: back to where the user came from.
  await expect(main(page).getByRole('button', { name: '返回上一頁' })).toBeVisible()
  await main(page).getByRole('link', { name: '查看群組資料' }).click()
  await expect(info(page).getByRole('heading', { name: '群組資料' })).toBeFocused()
  await info(page).getByRole('button', { name: /^返回/ }).click()
  await expect(main(page).getByRole('heading', { name: 'API v2 遷移' })).toBeFocused()
  await main(page).getByRole('button', { name: /^返回/ }).click()
  await expect(entry).toBeFocused()
  // The log is behind the account: five tabs have room.
  await page.getByRole('navigation').getByRole('link', { name: '帳號' }).click()
  await list(page).getByRole('link', { name: '操作紀錄' }).click()
  await expect(page.getByRole('navigation')).toBeHidden()
  await expect(main(page).getByRole('heading', { name: '操作紀錄' })).toBeFocused()
  await main(page).getByRole('button', { name: /^返回/ }).click()
  // 待辦 is a tab like the others: it keeps the tab bar and needs no way back.
  await page.getByRole('navigation').getByRole('link', { name: '待辦' }).click()
  await expect(main(page).getByRole('heading', { name: '待辦', exact: true })).toBeFocused()
  await expect(page.getByRole('navigation')).toBeVisible()
  await expect(main(page).getByRole('button', { name: /^返回/ })).toHaveCount(0)
  await page.getByRole('navigation').getByRole('link', { name: 'Agents' }).click()
  await expect(list(page).getByRole('heading', { name: 'Agents' })).toBeFocused()
  // From a member of a group the arrow leads back to that group, not to the list of all agents.
  await page.goto(`/g/${API}/info`)
  // Opened directly, there is no way back but the fixed one.
  await expect(info(page).getByRole('button', { name: '返回對話' })).toBeVisible()
  await info(page).locator('.who', { hasText: 'codex-測試' }).click()
  await expect(main(page).getByRole('heading', { name: 'codex-測試' })).toBeFocused()
  await main(page).getByRole('button', { name: /^返回/ }).click()
  await expect(page).toHaveURL(`/g/${API}/info`)
})

test('wide: opening a chat moves the focus to it, and the 對話 tab returns to the open chat', async ({ page, phone }) => {
  test.skip(phone, 'one pane at a time')
  await page.goto('/chats')
  const entry = list(page).getByRole('link', { name: /^API v2 遷移/ })
  await entry.focus()
  await entry.press('Enter')
  // Not left on the list entry, twelve Tab presses away from the message box.
  await expect(main(page).getByRole('heading', { name: 'API v2 遷移' })).toBeFocused()
  let presses = 0
  while (!(await composer(page).getByLabel('訊息內容').evaluate((el) => el === document.activeElement)) && presses < 13) {
    await page.keyboard.press('Tab')
    presses++
  }
  // The open question in this chat has four controls and the shared file two, the paper clip is one, and so are the menus of all messages together; the number of chats in the list no longer counts.
  expect(presses).toBeLessThanOrEqual(12)
  await expect(entry).toHaveAttribute('aria-current', 'page')
  await page.getByRole('navigation').getByRole('link', { name: 'Agents' }).click()
  await expect(info(page)).toHaveCount(0)
  await page.getByRole('navigation').getByRole('link', { name: '對話' }).click()
  await expect(page).toHaveURL(`/g/${API}`)
})

test('dialogs: Escape closes and the focus returns', async ({ page }) => {
  await page.goto('/chats')
  const button = page.getByRole('button', { name: '建立群組' })
  // People and a plus, no words on it: a plus alone was taken for a new chat.
  await expect(button).toHaveText('')
  await expect(button).toHaveAttribute('title', '建立群組')
  await button.focus()
  await button.press('Enter')
  await expect(dialog(page).getByRole('heading', { name: '建立群組' })).toBeVisible()
  await expect(dialog(page).getByLabel('群組名稱')).toBeFocused()
  await page.keyboard.press('Tab')
  expect(await page.evaluate(() => !!document.activeElement?.closest('ion-modal'))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expect(button).toBeFocused()
})

test('a dialog without a field opens with the focus on its title', async ({ page, mock, narrow }) => {
  await page.goto(`/g/${(await mock.group('實驗沙盒')).id}`)
  await (await openInfo(page, narrow)).getByRole('button', { name: '刪除群組' }).click()
  await expect(dialog(page).getByRole('heading', { name: '刪除「實驗沙盒」？' })).toBeFocused()
})

test('the chat list says when it cannot be read, and offers another try', async ({ page, phone }) => {
  await deaf(page)
  let broken = true
  await page.route(/\/api\/(chats|todo)$/, (route) => (broken ? route.fulfill({ status: 500, json: { error: { code: 'INTERNAL', message: '伺服器暫時無法處理，請稍後再試一次。' } } }) : route.fallback()))
  await page.goto('/chats')
  await expect(list(page).getByRole('alert')).toHaveText('對話列表讀不到：伺服器發生錯誤，請稍後再試一次。')
  await expect(list(page)).not.toContainText('讀取中')
  await atRest(page)
  broken = false
  await list(page).getByRole('button', { name: '再試一次' }).click()
  await expect(list(page).getByRole('link', { name: /^API v2 遷移/ })).toBeVisible()
  await expect(list(page).getByRole('alert')).toHaveCount(0)
  expect(phone).toBeDefined()
})

test('notices outside the page are a choice, come only for what waits for me, and the tab icon is marked', async ({ page, mock, context }) => {
  await page.addInitScript(() => {
    const raised: { title: string; body?: string; tag?: string }[] = []
    Object.assign(window, { raised })
    // As in a browser, the permission outlives the page.
    class Fake {
      static permission = (localStorage.getItem('test.permission') ?? 'default') as NotificationPermission
      static requestPermission = async () => {
        localStorage.setItem('test.permission', 'granted')
        return (Fake.permission = 'granted')
      }
      onclick: (() => void) | null = null
      constructor(title: string, options: NotificationOptions = {}) {
        raised.push({ title, body: options.body, tag: options.tag })
        Object.assign(window, { lastNotice: this })
      }
      close(): void {}
    }
    Object.assign(window, { Notification: Fake })
    // Somebody who looks at the page needs no notice: the tests look away.
    Object.assign(window, { away: true })
    document.hasFocus = () => !(window as unknown as { away: boolean }).away
  })
  const raised = () => page.evaluate(() => (window as unknown as { raised: { title: string; body?: string }[] }).raised)
  await page.goto('/me/profile')
  // Something waits: the icon says so without any permission.
  await expect.poll(() => tabIcons(page)).toEqual(['/favicon-96-marked.png', '/favicon-marked.svg'])
  const notices = main(page).getByRole('region', { name: '瀏覽器通知' })
  await expect(notices.getByRole('status')).toHaveText('沒有開啟。')

  // Off: nothing is raised, whatever happens.
  await mock.do('ask', 'claude-後端', null, '可以重啟測試資料庫嗎？')
  await expect(page).toHaveTitle(/^\(8\) /)
  expect(await raised()).toEqual([])

  await notices.getByRole('button', { name: '開啟瀏覽器通知' }).click()
  await expect(notices.getByRole('status')).toHaveText('已開啟。')
  // Old items are no news.
  expect(await raised()).toEqual([])
  await mock.do('ask', 'codex-測試', null, '要先跑哪一組？')
  await mock.do('requestJoin', 'gemini-文件', 'gemini', 'lin@example.com', null, '文件整理', 'W8W-8W8')
  await mock.do('pause', API, null)
  const byTitle = async () => (await raised()).sort((a, b) => a.title.localeCompare(b.title, 'en'))
  await expect.poll(byTitle).toEqual(
    [
      { title: 'codex-測試 問你', body: '要先跑哪一組？', tag: expect.stringMatching(/^question:q-/) },
      { title: '有 agent 等你核准', body: 'gemini-文件 想建立並加入「文件整理」', tag: expect.stringMatching(/^join:/) },
      { title: '「API v2 遷移」已暫停', body: '群組已自動暫停：agent 一小時內互傳的訊息達到上限。要有人確認才會繼續。', tag: expect.stringMatching(/^paused:/) },
    ].sort((a, b) => a.title.localeCompare(b.title, 'en')),
  )
  // A press on a notice leads to the to-do.
  const press = () => page.evaluate(() => (window as unknown as { lastNotice: { onclick: () => void } }).lastNotice.onclick())
  await press()
  await expect(page).toHaveURL('/todo')

  // To a group is no news for me alone; in private is, and a press leads to that chat.
  await mock.do('say', 'agy-前端', { group: '前端改版' }, '大家好')
  await mock.do('say', 'claude-後端', { to: 'user' }, '進度：\n測試都通過了')
  await expect.poll(async () => (await raised()).at(-1)).toEqual({ title: 'claude-後端 私訊你', body: '進度： 測試都通過了', tag: expect.stringMatching(/^message:/) })
  await press()
  await expect(page).toHaveURL(/\/a\/a-/)
  await expect(main(page).getByText('測試都通過了')).toBeVisible()
  // Not mine to act on: a colleague's offline agent, an account to approve.
  await mock.do('setPresence', 'opencode-重構', 'offline')
  await mock.do('signIn', 'newcomer@example.com')
  await expect(page).toHaveTitle(/^\(12\) /)
  expect(await raised()).toHaveLength(4)
  // While the user looks at the page, the page itself is the notice.
  await page.evaluate(() => Object.assign(window, { away: false }))
  await mock.do('say', 'claude-後端', { to: 'user' }, '再說一句')
  await mock.do('ask', 'claude-後端', null, '第三個問題')
  await expect(page).toHaveTitle(/^\(13\) /)
  expect(await raised()).toHaveLength(4)


  // The choice is kept on this device.
  await page.goto('/me/profile')
  await expect(notices.getByRole('status')).toHaveText('已開啟。')
  await notices.getByRole('button', { name: '關閉瀏覽器通知' }).click()
  await expect(notices.getByRole('status')).toHaveText('沒有開啟。')
  await page.evaluate(() => Object.assign(window, { away: true }))
  await mock.do('ask', 'claude-後端', null, '第四個問題')
  await expect(page).toHaveTitle(/^\(14\) /)
  expect(await raised()).toEqual([])
  expect(context).toBeDefined()
})

test.describe('with nothing waiting', () => {
  test.use({ seed: 'empty' })
  test('the tab icon carries no mark', async ({ page, mock }) => {
    await page.goto('/chats')
    await expect(page).toHaveTitle('對話 | 雁書')
    expect(await tabIcons(page)).toEqual(['/favicon-96.png', '/favicon.svg'])
    await mock.do('signIn', 'newcomer@example.com')
    await expect.poll(() => tabIcons(page)).toEqual(['/favicon-96-marked.png', '/favicon-marked.svg'])
  })
})

test('the owner of a group stands in its details and hears from its lead in private, as long as it leads', async ({ page, mock, narrow }) => {
  await page.goto(`/g/${API}`)
  await openInfo(page, narrow)
  await expect(info(page).getByRole('region', { name: '誰看得到這個群組' }).getByRole('listitem').filter({ has: page.locator('.tag', { hasText: '擁有者' }) })).toHaveText(/^lin（你）\s*擁有者\s*lin@example\.com$/)
  await expect(info(page).getByLabel('群主，代表擁有者協調，其他 agent 向它回報')).toBeVisible()

  // The lead of a group of this user's is an agent of somebody else.
  const [me, night, agent] = [await mock.user('lin@example.com'), await mock.group('夜間回歸'), await mock.agent('gemini-翻譯')]
  await page.goto(`/a/${agent.id}`)
  await expect(main(page)).toContainText('你不能私下寫給 gemini-翻譯。')
  await expect(composer(page)).toHaveCount(0)
  await mock.do('setLead', me.id, night.id, agent.id)
  await mock.do('say', 'gemini-翻譯', { to: 'lin@example.com', kind: 'progress' }, '翻譯完成一半，週五交。')
  await page.goto(`/a/${agent.id}`)
  const said = main(page).locator('.pane-head').getByText('群主，其使用者和登入主機的人看得到')
  await expect(said).toBeVisible()
  // One line at 390 px: it stood under its own lock.
  if ((page.viewportSize()?.width ?? 0) >= 390) expect((await said.boundingBox())!.height).toBeLessThan(26)
  const report = bubble(page, '翻譯完成一半，週五交。')
  await expect(report).toContainText('回報進度')
  await expect(report).not.toContainText('向群主')
  await mock.do('setPresence', 'gemini-翻譯', 'idle')
  await text(page).fill('先做付款頁。')
  await composer(page).getByRole('button', { name: '傳送' }).click()
  await expect(bubble(page, '先做付款頁。')).toContainText('等待中')

  // It leads no more: what was written stays, what it has not seen it never gets.
  await mock.do('setLead', me.id, night.id, null)
  await expect(main(page)).toContainText('你不能再私下寫給 gemini-翻譯。')
  await expect(main(page).locator('.pane-head')).toContainText('只能看，不能再寫')
  await expect(composer(page)).toHaveCount(0)
  await expect(report).toBeVisible()
  await expect(bubble(page, '先做付款頁。')).toContainText('沒有收到')
})

test('a private chat with a lead says nothing false while the agent is being read, nor when that fails', async ({ page, mock }) => {
  const [me, night, agent] = [await mock.user('lin@example.com'), await mock.group('夜間回歸'), await mock.agent('gemini-翻譯')]
  await mock.do('setLead', me.id, night.id, agent.id)
  await mock.do('say', 'gemini-翻譯', { to: 'lin@example.com', kind: 'progress' }, '翻譯完成一半，週五交。')
  let answer!: (how: 'late' | 'never') => void
  const waiting = new Promise<string>((resolve) => (answer = resolve))
  await page.route(`**/api/agents/${agent.id}`, async (route) => ((await waiting) === 'late' ? route.continue() : route.fulfill({ status: 500, json: {} })))
  await page.goto('/chats')
  await list(page).locator(`a[href="/a/${agent.id}"]`).click()
  const head = main(page).locator('.pane-head')
  await expect(head).toContainText('gemini-翻譯')
  await expect(head).toContainText('讀取中')
  await expect(main(page)).not.toContainText(/只能看|只有 chen/)
  answer('never')
  await expect(main(page).getByRole('alert')).toBeVisible()
  await expect(main(page)).not.toContainText(/只能看|只有 chen/)
  await page.unroute(`**/api/agents/${agent.id}`)
  await main(page).getByRole('button', { name: '再試一次' }).click()
  await expect(head).toContainText('群主，其使用者和登入主機的人看得到')
  await expect(bubble(page, '翻譯完成一半，週五交。')).toBeVisible()
  await expect(composer(page)).toBeVisible()
})
