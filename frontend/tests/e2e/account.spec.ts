import type { Page } from '@playwright/test'
import { announced, API, choose, composer, dialog, expect, list, main, type Mock, more, stopClock, test } from './app.ts'

const uid = async (mock: Mock, name: string) => (await mock.do<'userByEmail', { id: string }>('userByEmail', `${name}@example.com`)).id

test.describe('signed out', () => {
  test.use({ me: null })

  test('Microsoft sign-in returns to the page that was asked for', async ({ page }) => {
    await page.goto(`/g/${API}`)
    await expect(page).toHaveURL(`/login?next=/g/${API}`)
    await page.getByRole('link', { name: '使用 Microsoft 登入' }).click()
    await expect(page).toHaveURL(`/g/${API}`)
    await expect(main(page).getByRole('heading', { name: 'API v2 遷移' })).toBeVisible()
  })

  test('a failed Microsoft sign-in says why', async ({ page, mock }) => {
    await mock.set({ microsoft: { who: '', error: 'WRONG_TENANT', alive: true } })
    await page.goto('/login')
    await page.getByRole('link', { name: '使用 Microsoft 登入' }).click()
    await expect(page.getByRole('alert')).toContainText('不屬於公司')
  })

  test('the development sign-in shows only when the server offers it', async ({ page, mock, phone }) => {
    await mock.set({ options: { microsoft: true, google: false, dev: false } })
    await page.goto('/login')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('雁書')
    await expect(page.getByRole('link', { name: '使用 Microsoft 登入' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '開發環境登入' })).toHaveCount(0)

    await mock.set({ options: { microsoft: false, google: false, dev: true } })
    await page.reload()
    await expect(page.getByRole('link', { name: '使用 Microsoft 登入' })).toHaveCount(0)
    await page.getByRole('button', { name: '不用密碼登入' }).click()
    await expect(page.locator('#dev-error')).toHaveText('請輸入 e-mail。')
    await page.getByLabel('E-mail').fill('lin@example.com')
    await page.getByRole('button', { name: '不用密碼登入' }).click()
    await expect(page).toHaveURL('/chats')
    await expect(list(page)).toBeVisible()
    if (!phone) await expect(main(page)).toContainText('從列表選一個對話')
  })

  test('a slow first answer is no error: the page says that it is connecting', async ({ page }) => {
    let answer = () => {}
    await page.route('**/api/me', async (route) => {
      await new Promise<void>((resolve) => (answer = resolve))
      await route.fallback()
    })
    await page.goto('/todo')
    await expect(page.getByRole('status')).toHaveText('正在連線…')
    // Nothing has failed, so nothing is announced as an error and there is nothing to retry.
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '再試一次' })).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText('連不上伺服器')
    answer()
    await expect(page.getByRole('link', { name: '使用 Microsoft 登入' })).toBeVisible()
  })

  test('an unreachable server at the start can be retried', async ({ page, mock }) => {
    await mock.set({ down: true })
    await stopClock(page)
    await page.goto('/todo')
    await expect(page.getByRole('alert')).toContainText('連不上伺服器')
    await mock.set({ down: false })
    await page.getByRole('button', { name: '再試一次' }).click()
    await expect(page.getByRole('link', { name: '使用 Microsoft 登入' })).toBeVisible()
  })

  test('a page left open through a restart of the server comes back by itself', async ({ page, mock }) => {
    await page.clock.install()
    await mock.set({ down: true })
    await page.goto('/')
    await expect(page.getByRole('alert')).toContainText('會自動重試')
    await page.clock.runFor(11_000)
    await expect(page.getByRole('alert')).toBeVisible()
    await mock.set({ down: false })
    await page.clock.runFor(11_000)
    await expect(page.getByRole('link', { name: '使用 Microsoft 登入' })).toBeVisible()
  })
})

test.describe('a new account', () => {
  test.use({ me: 'newcomer@example.com' })

  test('waits, and moves on by itself once an admin approves it in the to-do', async ({ page, mock, browser, baseURL, viewport }) => {
    const { id: open } = await mock.do<'groupNamed', { id: string }>('groupNamed', '前端改版')
    await page.goto(`/g/${open}`)
    await expect(page.getByRole('heading', { name: '等待管理員核准' })).toBeFocused()
    await expect(page.getByText('newcomer@example.com')).toBeVisible()
    // Nobody is told about a new account, so the page says so and whom to ask.
    await expect(page.locator('main')).toContainText('系統不會另外通知管理員，他們打開網站才會看到。請自己告訴其中一位：lin。')
    await expect(page.getByRole('navigation')).toHaveCount(0)
    await page.getByRole('button', { name: '再檢查一次' }).click()
    await expect(page.getByRole('status')).toContainText('還在等待核准')

    const admin = await browser.newContext({ baseURL: baseURL!, viewport: viewport! })
    await mock.enter(admin, baseURL!)
    await mock.signIn('lin@example.com', admin)
    const desk = await admin.newPage()
    await desk.goto('/todo')
    await desk.getByRole('button', { name: '核准帳號 newcomer@example.com' }).click()
    await expect(desk.getByText('已核准 newcomer@example.com，對方現在可以使用。')).toBeVisible()
    await admin.close()

    // The whole screen changed without a click: say so, and put the focus on the new page.
    await expect(main(page).getByRole('heading', { name: '前端改版' })).toBeFocused()
    await expect(announced(page)).toHaveText('帳號已核准，已進入系統。')
    await expect(page).toHaveURL(`/g/${open}`)
  })
})

test('a rejected account can still be approved later', async ({ page, mock, context }) => {
  const admin = await mock.user('lin@example.com')
  const intern = await mock.user('intern@example.com')
  await mock.signIn('intern@example.com', context)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '申請沒有通過' })).toBeVisible()
  await mock.do('decideUser', admin.id, intern.id, 'approve')
  await expect(list(page)).toBeVisible()
})

test('disabling an account stops it at once, enabling brings it back to the same page', async ({ page, mock }) => {
  const [admin, chen] = [await mock.user('lin@example.com'), await mock.user('chen@example.com')]
  await mock.signIn('chen@example.com')
  await page.goto(`/g/${API}`)
  await expect(main(page).getByRole('heading', { name: 'API v2 遷移' })).toBeVisible()
  // Disabling ends the web sessions; Microsoft lets the same person in again, and the account stops them.
  await mock.set({ microsoft: { who: 'chen@example.com', error: '', alive: true } })
  await mock.do('decideUser', admin.id, chen.id, 'disable')
  await expect(page.getByRole('heading', { name: '帳號已停用' })).toBeFocused()
  await expect(page).toHaveURL(`/g/${API}`)
  await mock.do('decideUser', admin.id, chen.id, 'enable')
  await expect(main(page).getByRole('heading', { name: 'API v2 遷移' })).toBeFocused()
  await expect(announced(page)).toHaveText('帳號已核准，已進入系統。')
})

test('a session that ran out is renewed through Microsoft without a click', async ({ page, mock }) => {
  await page.goto('/agents')
  await expect(list(page).getByText('claude-後端')).toBeVisible()
  const { id } = await mock.agent('claude-後端')
  const visited: string[] = []
  page.on('framenavigated', (frame) => void visited.push(new URL(frame.url()).pathname))
  // The 24 hours are over; the Microsoft account is still signed in. The open page notices by itself.
  const renewed = page.waitForRequest((request) => request.url().includes('/api/auth/microsoft/start?next=%2Fagents&silent=1'))
  await mock.do('endSessions')
  await renewed
  // Back on the same page with a new session, and the sign-in page was never shown.
  await list(page).locator('.entry', { hasText: 'claude-後端' }).click()
  await expect(main(page).getByRole('heading', { name: 'claude-後端' })).toBeVisible()
  await expect(page).toHaveURL(`/agents/${id}`)
  expect(visited).toContain('/agents')
  expect(visited).not.toContain('/login')
  expect((await page.request.get('/api/me')).status()).toBe(200)
})

test('what was being typed is still there after the renewal, for the same account only', async ({ page, mock }) => {
  const text = composer(page).getByLabel('訊息內容')
  await page.goto(`/g/${API}`)
  await text.fill('還沒寫完的一句話')
  await composer(page).getByLabel('傳給').selectOption({ label: '只傳給 claude-文件（離線）' })
  // The 24 hours are over while the text stands in the box: the page leaves for Microsoft and comes back by itself.
  let renewed = page.waitForRequest((request) => request.url().includes('/api/auth/microsoft/start?') && request.url().includes('silent=1'))
  await mock.do('endSessions')
  await renewed
  await expect(text).toHaveValue('還沒寫完的一句話')
  await expect(composer(page).getByLabel('傳給')).toHaveValue(/^a-/)
  expect(await page.evaluate(() => [sessionStorage.getItem('anser.drafts'), localStorage.getItem('anser.drafts')])).toEqual([null, null])
  // Somebody else comes back from Microsoft in this tab: the text is not theirs to see, and it is gone.
  // The page tries a silent sign-in once a minute at most: let that minute be over.
  await page.evaluate(() => sessionStorage.removeItem('anser.silent_tried'))
  await mock.set({ microsoft: { who: 'chen@example.com', error: '', alive: true } })
  renewed = page.waitForRequest((request) => request.url().includes('/api/auth/microsoft/start?') && request.url().includes('silent=1'))
  await mock.do('endSessions')
  await renewed
  await expect(main(page).getByRole('heading', { name: 'API v2 遷移' })).toBeVisible()
  await expect(text).toHaveValue('')
  expect(await page.evaluate(() => sessionStorage.getItem('anser.drafts'))).toBeNull()
})

test('when Microsoft wants a click, the sign-in page says that the session ran out and leads back', async ({ page, mock }) => {
  await page.goto('/agents')
  const { id } = await mock.agent('claude-後端')
  // IT disabled the Microsoft account, or the user signed out there.
  await mock.set({ microsoft: { who: 'lin@example.com', error: '', alive: false } })
  await list(page).locator('.entry', { hasText: 'claude-後端' }).click()
  await expect(main(page).getByRole('heading', { name: 'claude-後端' })).toBeVisible()
  await mock.do('endSessions')
  await expect(page).toHaveURL(`/login?error=LOGIN_REQUIRED&by=microsoft&next=%2Fagents%2F${id}`)
  await expect(page.getByRole('status').filter({ hasText: '登入已經過期，請重新登入。' })).toBeVisible()
  // No error happened, and the page does not try again by itself.
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.reload()
  await expect(page).toHaveURL(/\/login\?error=LOGIN_REQUIRED/)
  await mock.set({ microsoft: { who: 'lin@example.com', error: '', alive: true } })
  await page.getByRole('link', { name: '使用 Microsoft 登入' }).click()
  await expect(main(page).getByRole('heading', { name: 'claude-後端' })).toBeVisible()
})

test('disabling a user takes the agents, requests and questions of that user along', async ({ page, mock }) => {
  const [admin, chen] = [await mock.user('lin@example.com'), await mock.user('chen@example.com')]
  await mock.do('ask', 'agy-前端', 'API v2 遷移', '結帳頁要一起改嗎？')
  await page.goto('/me/users')
  await choose(page, 'chen@example.com', '停用 chen@example.com')
  await expect(dialog(page)).toContainText('他的 agent 會離開所有群組，他的群組會交給在裡面最久的人，等他核准的申請會取消，問他的問題也會結束。')
  await expect(dialog(page)).toContainText('這些不會自動回來')
  await dialog(page).getByRole('button', { name: '停用' }).click()
  await expect(main(page).getByRole('listitem').filter({ hasText: 'chen@example.com' })).toContainText('已停用')
  expect((await mock.group('API v2 遷移')).member_count).toBe(3)
  expect((await mock.group('前端改版')).member_count).toBe(1)
  await page.goto(`/g/${API}`)
  await expect(main(page).locator('.system').last()).toContainText('agy-前端 的使用者帳號已停用，它已不在「API v2 遷移」。')
  await expect(page.getByRole('group', { name: 'agy-前端 的問題' })).toContainText('已結束，不需要回答了')
  expect([admin.id, chen.id].every(Boolean)).toBe(true)
})

test('name and sign-out', async ({ page }) => {
  await page.goto('/me')
  await list(page).getByRole('link', { name: '個人資料' }).click()
  await page.getByLabel(/顯示名稱/).fill('  ')
  await page.getByRole('button', { name: '儲存' }).click()
  await expect(page.locator('#name-error')).toHaveText('請輸入顯示名稱。')
  await page.getByLabel(/顯示名稱/).fill('Lin L.')
  await page.getByRole('button', { name: '儲存' }).click()
  await expect(page.getByText('已儲存。')).toBeVisible()
  await page.goto('/me')
  await expect(list(page).getByText('Lin L.')).toBeVisible()
  await page.getByRole('button', { name: '登出' }).click()
  await expect(page).toHaveURL('/login')
  await page.goto('/todo')
  await expect(page).toHaveURL('/login?next=/todo')
})

test('whoever signed out stays out, also when an answer from before comes after it', async ({ page, mock }) => {
  await page.goto('/me')
  const button = page.getByRole('button', { name: '登出' })
  await expect(button).toBeVisible()
  let [asked, free] = [0, () => {}]
  const gate = new Promise<void>((resolve) => (free = resolve))
  await page.route('**/api/me', async (route) => {
    if (asked++) return route.continue()
    const answer = await route.fetch()
    await gate
    await route.fulfill({ response: answer })
  })
  // The page asks again who it is.
  await mock.do('hint', 'me')
  await expect.poll(() => asked).toBe(1)
  await button.click()
  await expect(page).toHaveURL('/login')
  const came = page.waitForResponse('**/api/me')
  free()
  await came
  await page.goto('/todo')
  await expect(page).toHaveURL('/login?next=/todo')
  expect((await page.request.get('/api/me')).status()).toBe(401)
})

test('admins manage accounts', async ({ page }) => {
  await page.goto('/me/users')
  const row = (email: string) => main(page).getByRole('listitem').filter({ hasText: email })
  await expect(row('wang@example.com')).toContainText('等待核准')
  await page.getByRole('button', { name: '核准 wang@example.com' }).click()
  await expect(row('wang@example.com')).toContainText('可以使用')
  await choose(page, 'lin@example.com', '停用 lin@example.com')
  await dialog(page).getByRole('button', { name: '停用' }).click()
  await expect(dialog(page).getByRole('alert')).toContainText('最後一位管理員')
  await dialog(page).getByRole('button', { name: '取消' }).click()
  await choose(page, 'lin@example.com', '取消管理員：lin@example.com')
  await expect(row('lin@example.com').getByRole('alert')).toContainText('最後一位管理員')
  await choose(page, 'chen@example.com', '設為管理員：chen@example.com')
  await expect(row('chen@example.com').locator('.tag', { hasText: '管理員' })).toBeVisible()
  await choose(page, 'chen@example.com', '停用 chen@example.com')
  await dialog(page).getByRole('button', { name: '停用' }).click()
  await expect(row('chen@example.com')).toContainText('已停用')
  await page.getByRole('button', { name: '恢復 chen@example.com' }).click()
  await expect(row('chen@example.com')).toContainText('可以使用')

  const form = page.getByRole('form', { name: '預先核准一個 e-mail' })
  await form.getByLabel('E-mail').fill('nobody')
  await form.getByRole('button', { name: '預先核准' }).click()
  await expect(form.getByRole('alert')).toHaveText('請輸入完整的 e-mail。')
  await form.getByLabel('E-mail').fill('sun@example.com')
  await form.getByLabel('設為管理員').check()
  await form.getByRole('button', { name: '預先核准' }).click()
  await expect(form.getByRole('status')).toContainText('sun@example.com 已預先核准')
  await expect(row('sun@example.com').locator('.tag', { hasText: '管理員' })).toBeVisible()
})

test.describe('a prepared account that nobody used', () => {
  const EMAIL = 'sun@example.com'
  const row = (page: Page, email = EMAIL) => main(page).getByRole('listitem').filter({ hasText: email })
  const heading = (page: Page) => main(page).getByRole('heading', { name: '帳號', exact: true })
  const prepare = async (page: Page) => {
    await page.goto('/me/users')
    const form = page.getByRole('form', { name: '預先核准一個 e-mail' })
    await form.getByLabel('E-mail').fill(EMAIL)
    await form.getByRole('button', { name: '預先核准' }).click()
    await expect(row(page)).toContainText('還沒有登入過')
  }
  const withdraw = async (page: Page) => {
    await choose(page, EMAIL, `收回 ${EMAIL} 的預先核准`)
    await expect(dialog(page)).toContainText('這個帳號會刪除。對方之後還是可以自己登入申請。')
    await dialog(page).getByRole('button', { name: '收回' }).click()
  }

  test('is withdrawn, also after it was disabled, and the log says so', async ({ page }) => {
    await prepare(page)
    await expect(main(page)).toContainText(`${EMAIL} 已預先核准`)
    await withdraw(page)
    await expect(row(page)).toHaveCount(0)
    await expect(heading(page)).toBeFocused()
    await expect(main(page)).not.toContainText(`${EMAIL} 已預先核准`)
    await prepare(page)
    await choose(page, EMAIL, `停用 ${EMAIL}`)
    await dialog(page).getByRole('button', { name: '停用' }).click()
    await expect(row(page)).toContainText('已停用')
    await more(page, EMAIL).click()
    await expect(page.getByRole('menuitem')).toHaveText(['收回'])
    await page.keyboard.press('Escape')
    await withdraw(page)
    await expect(row(page)).toHaveCount(0)
    await page.goto('/log')
    await expect(main(page)).toContainText(`lin 收回 ${EMAIL} 的預先核准`)
    await expect(main(page)).toContainText(`lin 預先核准 ${EMAIL}`)
  })

  test('at an approved domain it is said that the person gets in at once', async ({ page, mock }) => {
    await mock.do('addDomain', await uid(mock, 'lin'), 'example.com')
    await prepare(page)
    await choose(page, EMAIL, `收回 ${EMAIL} 的預先核准`)
    await expect(dialog(page)).toContainText('example.com 是免核准的網域，所以對方之後登入就能直接使用。要擋住對方，請停用帳號，不要收回。')
    await expect(dialog(page)).not.toContainText('申請')
  })

  test('gone meanwhile, by another administrator: said, and the keyboard goes on at the list', async ({ page, mock }) => {
    await prepare(page)
    await choose(page, EMAIL, `收回 ${EMAIL} 的預先核准`)
    await mock.do('withdrawUser', await uid(mock, 'lin'), await uid(mock, 'sun'))
    await dialog(page).getByRole('button', { name: '收回' }).click()
    await expect(dialog(page).getByRole('alert')).toHaveText('找不到這個帳號。')
    await expect(row(page)).toHaveCount(0)
    await dialog(page).getByRole('button', { name: '取消' }).click()
    await expect(heading(page)).toBeFocused()
  })

  test('is no longer one: nothing to withdraw, and who has just come is told of', async ({ page, mock }) => {
    await prepare(page)
    await choose(page, EMAIL, `收回 ${EMAIL} 的預先核准`)
    await mock.do('signIn', EMAIL)
    await dialog(page).getByRole('button', { name: '收回' }).click()
    await expect(dialog(page).getByRole('alert')).toHaveText('已經有人用這個帳號登入過，或有訊息給他，所以不能收回。停用帳號，對方就不能使用。')
    await dialog(page).getByRole('button', { name: '取消' }).click()
    for (const email of [EMAIL, 'chen@example.com']) {
      await more(page, email).click()
      await expect(page.getByRole('menuitem')).toHaveText(['設為管理員', '停用'])
      await page.keyboard.press('Escape')
    }
    await expect(more(page, 'former@example.com')).toHaveCount(0)
  })
})

test.describe('without admin rights', () => {
  test.use({ me: 'chen@example.com' })
  test('there is no user administration and no account to approve', async ({ page }) => {
    await page.goto('/me')
    await expect(list(page).getByRole('link', { name: '連接 agent' })).toBeVisible()
    await expect(list(page).getByRole('link', { name: '使用者管理' })).toHaveCount(0)
    await page.goto('/todo')
    await expect(main(page).getByRole('heading', { name: '你的離線 agent' })).toBeVisible()
    // Not the admins' names either: that is for an account that waits.
    await expect(main(page).getByRole('heading', { name: '等你核准的帳號' })).toHaveCount(0)
  })
})
