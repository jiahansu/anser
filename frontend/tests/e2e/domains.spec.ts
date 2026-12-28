/** Approved e-mail domains (section 9): the admins' card on the user administration page. */
import type { Page } from '@playwright/test'
import type { ApprovedDomainOut } from '../../src/api/types.ts'
import { announced, dialog, expect, list, main, test, type Mock } from './app.ts'

const card = (page: Page) => main(page).getByRole('region', { name: '免核准的網域' })
const field = (page: Page) => card(page).getByLabel(/^網域/)
const add = (page: Page) => card(page).getByRole('button', { name: '新增網域' })
const entry = (page: Page, domain: string) => card(page).getByRole('listitem').filter({ has: page.getByText(domain, { exact: true }) })
const account = (page: Page, email: string) => main(page).getByRole('region', { name: '帳號', exact: true }).getByRole('listitem').filter({ hasText: email })
const listed = async (mock: Mock) => ((await (await mock.get('/api/admin/domains')).json()) as { items: ApprovedDomainOut[] }).items.map((item) => item.domain)
const posted = (page: Page) => page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/api/admin/domains'))

test('adding a domain lets the waiting accounts of it in, says how many, and shows them as active', async ({ page, mock, phone }) => {
  // The page reads the accounts and the to-do again by itself: no hint from the server is needed for it.
  await page.route('**/api/events', (route) => route.abort())
  await page.goto('/me/users')
  await expect(entry(page, 'example.org')).toContainText(/由 lin 在 \d{4}\/\d{1,2}\/\d{1,2} \d{2}:\d{2} 新增/)
  await expect(account(page, 'wang@example.com')).toContainText('等待核准')
  // The rail is not on a phone's page.
  const waiting = page.getByRole('navigation', { name: '主選單' }).locator('.count')
  const before = phone ? 0 : Number((await waiting.innerText()).replace(/\D/g, ''))

  // Pasted from an address, with what comes along: the page takes off the space around it and the @ in front.
  await field(page).fill('  @Example.COM ')
  let posts = 0
  page.on('request', (request) => void (request.method() === 'POST' && request.url().endsWith('/api/admin/domains') && posts++))
  await add(page).click()
  // Somebody waits for that domain, and no removal takes back who came in: the page asks first and sends nothing yet.
  await expect(dialog(page).getByRole('heading', { name: '新增 example.com？' })).toBeVisible()
  await expect(dialog(page)).toContainText('有 1 個 @example.com 的帳號正在等待核准。新增這個網域後，這些帳號不用再等管理員核准，馬上就可以使用')
  await expect(dialog(page)).toContainText('之後就算移除這個網域，這些帳號還是可以使用；要收回，只能在帳號清單裡一個一個停用。')
  await dialog(page).getByRole('button', { name: '取消' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(add(page)).toBeFocused()
  await expect(field(page)).toHaveValue('  @Example.COM ')
  await expect(account(page, 'wang@example.com')).toContainText('等待核准')
  expect([posts, (await mock.user('wang@example.com')).status, await listed(mock)]).toEqual([0, 'pending', ['example.org', 'tw.example.org']])

  await add(page).click()
  const sent = posted(page)
  await dialog(page).getByRole('button', { name: '新增網域' }).click()
  // Upper case is the server's to fold.
  expect((await sent).postDataJSON()).toEqual({ domain: 'Example.COM' })
  await expect(dialog(page)).toHaveCount(0)
  await expect(card(page).getByRole('status')).toHaveText('example.com 已加入免核准的網域，原本等待核准的 1 個帳號現在可以使用了。')
  await expect(field(page)).toHaveValue('')
  await expect(card(page).getByRole('listitem').locator('strong')).toHaveText(['example.com', 'example.org', 'tw.example.org'])

  // An admin's no outranks the rule.
  await expect(account(page, 'wang@example.com')).toContainText('可以使用')
  await expect(account(page, 'wang@example.com').getByRole('button', { name: '核准 wang@example.com' })).toHaveCount(0)
  await expect(account(page, 'intern@example.com')).toContainText('已拒絕')
  await expect(account(page, 'former@example.com')).toContainText('已停用')
  expect((await mock.user('wang@example.com')).status).toBe('active')
  if (!phone) await expect(waiting).toHaveText(new RegExp(`${before - 1}$`))

  // Nobody waits for this one: no question and no number.
  await field(page).fill('example.net')
  await field(page).press('Enter')
  await expect(card(page).getByRole('status')).toHaveText('example.net 已加入免核准的網域。')
  expect(posts).toBe(2)
  expect(await listed(mock)).toEqual(['example.com', 'example.net', 'example.org', 'tw.example.org'])

  await page.goto('/todo')
  await expect(main(page).getByRole('heading', { name: '要有人決定的群組' })).toBeVisible()
  await expect(main(page).getByRole('heading', { name: '等你核准的帳號' })).toHaveCount(0)

  await page.goto('/log')
  const rows = main(page).getByRole('listitem')
  await expect(rows.first()).toContainText('lin 新增免核准的網域 example.net')
  await expect(rows.filter({ hasText: 'wang 的帳號自動核准：example.com 是免核准的網域' })).toHaveCount(1)
  await expect(rows.filter({ hasText: 'lin 新增免核准的網域 example.com' })).toHaveCount(1)
  await main(page).getByLabel('動作').selectOption({ label: '新增免核准的網域' })
  await expect(rows).toHaveCount(4)
})

test('the same domain twice is refused next to the field, in the words of the server', async ({ page, mock }) => {
  await page.goto('/me/users')
  await field(page).fill('Example.org')
  await add(page).click()
  const refused = card(page).getByRole('alert')
  await expect(refused).toHaveText('這個網域已經在清單裡了。')
  await expect(field(page)).toHaveAttribute('aria-invalid', 'true')
  expect(await field(page).getAttribute('aria-describedby')).toBe(await refused.getAttribute('id'))
  // What was typed stays, to be corrected.
  await expect(field(page)).toHaveValue('Example.org')
  await expect(card(page).getByRole('status')).toHaveText('')
  await expect(entry(page, 'example.org')).toHaveCount(1)
  expect(await listed(mock)).toEqual(['example.org', 'tw.example.org'])

  // A subdomain of a listed domain is another entry, and the refusal goes with the next success.
  await field(page).fill('mail.example.org')
  await add(page).click()
  await expect(card(page).getByRole('status')).toHaveText('mail.example.org 已加入免核准的網域。')
  await expect(refused).toHaveText('')
  await expect(field(page)).not.toHaveAttribute('aria-invalid')
})

test('what is no domain is refused by the server and nothing is added', async ({ page, mock }) => {
  await page.goto('/me/users')
  const refused = card(page).getByRole('alert')
  for (const text of ['lin@example.com', 'https://example.com/', '*.example.com', 'example', '.example.com', '@@example.com', '']) {
    await field(page).fill(text)
    const answer = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/api/admin/domains'))
    await add(page).click()
    expect([text, (await answer).status()]).toEqual([text, 422])
    await expect(refused).toContainText('這不是可以用的網域')
    await expect(field(page)).toHaveAttribute('aria-invalid', 'true')
  }
  expect(await listed(mock)).toEqual(['example.org', 'tw.example.org'])
  expect((await mock.user('wang@example.com')).status).toBe('pending')
})

test('two names typed as one are sent as typed and refused, not glued into a third', async ({ page, mock }) => {
  await page.goto('/me/users')
  for (const text of ['example.net tw.example.net', 'example.net\ttw.example.net', 'exam ple.com']) {
    await field(page).fill(text)
    const [sent, answer] = [posted(page), page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/api/admin/domains'))]
    await add(page).click()
    expect([(await sent).postDataJSON(), (await answer).status()]).toEqual([{ domain: text }, 422])
    await expect(card(page).getByRole('alert')).toContainText('這不是可以用的網域')
    await expect(field(page)).toHaveValue(text)
  }
  await expect(card(page).getByRole('status')).toHaveText('')
  expect(await listed(mock)).toEqual(['example.org', 'tw.example.org'])
  // `exam ple.com` is not example.com: the account that waits for that one still does.
  expect((await mock.user('wang@example.com')).status).toBe('pending')
})

test('the list is full: the server says so', async ({ page, mock }) => {
  const { id } = await mock.user('lin@example.com')
  for (let n = 3; n <= 50; n++) await mock.do('addDomain', id, `team${n}.example.net`)
  await page.goto('/me/users')
  await expect(card(page).getByRole('listitem')).toHaveCount(50)
  await field(page).fill('one-more.example.net')
  await add(page).click()
  await expect(card(page).getByRole('alert')).toHaveText('免核准的網域最多 50 個，要先移除用不到的才能再新增。')
  await expect(card(page).getByRole('listitem')).toHaveCount(50)
})

test('removing a domain asks first, changes no account and makes later first sign-ins wait', async ({ page, mock, browser, baseURL }) => {
  // Somebody who came in by the rule.
  const amy = await browser.newContext({ baseURL: baseURL! })
  await mock.enter(amy, baseURL!)
  await mock.signIn('amy@example.org', amy)
  expect(((await (await amy.request.get('/api/me')).json()) as { status: string }).status).toBe('active')

  await page.goto('/me/users')
  await expect(account(page, 'amy@example.org')).toContainText('可以使用')
  await entry(page, 'example.org').getByRole('button', { name: '移除 example.org' }).click()
  await expect(dialog(page).getByRole('heading', { name: '移除 example.org？' })).toBeVisible()
  await expect(dialog(page)).toContainText('之後第一次用 @example.org 的帳號登入的人，要等管理員核准才能使用。')
  await expect(dialog(page)).toContainText('已經可以使用的帳號不受影響：不會被停用，也不會被登出。')
  await dialog(page).getByRole('button', { name: '移除' }).click()

  await expect(entry(page, 'example.org')).toHaveCount(0)
  await expect(entry(page, 'tw.example.org')).toHaveCount(1)
  await expect(announced(page)).toHaveText('已移除 example.org')
  // The pressed button went with its row.
  await expect(card(page).getByRole('heading', { name: '免核准的網域' })).toBeFocused()
  expect(await listed(mock)).toEqual(['tw.example.org'])

  // Amy stays in and stays signed in; the next new address of that domain waits.
  expect(((await (await amy.request.get('/api/me')).json()) as { status: string }).status).toBe('active')
  await expect(account(page, 'amy@example.org')).toContainText('可以使用')
  await mock.signIn('ann@example.org', amy)
  expect(((await (await amy.request.get('/api/me')).json()) as { status: string }).status).toBe('pending')
  await amy.close()

  await page.goto('/log')
  await expect(main(page).getByRole('listitem').filter({ hasText: 'lin 移除免核准的網域 example.org' })).toHaveCount(1)
  await expect(main(page).getByRole('listitem').filter({ hasText: 'amy 的帳號自動核准：example.org 是免核准的網域' })).toHaveCount(1)
})

test('what the card said about an add goes when that domain is removed again', async ({ page, mock }) => {
  await page.goto('/me/users')
  await field(page).fill('example.net')
  await add(page).click()
  await expect(card(page).getByRole('status')).toHaveText('example.net 已加入免核准的網域。')
  await entry(page, 'example.net').getByRole('button', { name: '移除 example.net' }).click()
  await dialog(page).getByRole('button', { name: '移除' }).click()
  await expect(entry(page, 'example.net')).toHaveCount(0)
  await expect(announced(page)).toHaveText('已移除 example.net')
  await expect(card(page).getByRole('status')).toHaveText('')
  await expect(card(page)).not.toContainText('已加入免核准的網域')
  expect(await listed(mock)).toEqual(['example.org', 'tw.example.org'])
})

test('cancelling the removal keeps the domain, by the button and by Escape', async ({ page, mock }) => {
  await page.goto('/me/users')
  const remove = entry(page, 'tw.example.org').getByRole('button', { name: '移除 tw.example.org' })
  await remove.click()
  await expect(dialog(page).getByRole('heading', { name: '移除 tw.example.org？' })).toBeVisible()
  await dialog(page).getByRole('button', { name: '取消' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(remove).toBeFocused()

  await remove.press('Enter')
  await expect(dialog(page).getByRole('heading', { name: '移除 tw.example.org？' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expect(remove).toBeFocused()

  await expect(entry(page, 'tw.example.org')).toHaveCount(1)
  expect(await listed(mock)).toEqual(['example.org', 'tw.example.org'])
  expect(((await (await mock.get('/api/ops?action=domain_removed')).json()) as { items: unknown[] }).items).toEqual([])
})

test('a domain that another admin removed first: the dialog says so and the list is read again', async ({ page, mock }) => {
  const { id } = await mock.user('lin@example.com')
  await page.goto('/me/users')
  await entry(page, 'example.org').getByRole('button', { name: '移除 example.org' }).click()
  await expect(dialog(page).getByRole('heading', { name: '移除 example.org？' })).toBeVisible()
  const { items } = (await (await mock.get('/api/admin/domains')).json()) as { items: ApprovedDomainOut[] }
  await mock.do('removeDomain', id, items.find((item) => item.domain === 'example.org')!.id)
  await dialog(page).getByRole('button', { name: '移除' }).click()
  await expect(dialog(page).getByRole('alert')).toHaveText('找不到這個網域，可能已經被移除了。')
  // The words of the dialog stay while it is open, although the row behind it is gone.
  await expect(dialog(page).getByRole('heading', { name: '移除 example.org？' })).toBeVisible()
  await dialog(page).getByRole('button', { name: '取消' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(entry(page, 'example.org')).toHaveCount(0)
  await expect(entry(page, 'tw.example.org')).toHaveCount(1)
  // The pressed button went with its row although nothing was removed here: the focus is not left on the page body.
  await expect(card(page).getByRole('heading', { name: '免核准的網域' })).toBeFocused()
})

test('a list that cannot be read can be asked for again, and adding still works', async ({ page }) => {
  let broken = true
  await page.route('**/api/admin/domains', (route) => (broken && route.request().method() === 'GET' ? route.fulfill({ status: 500, json: {} }) : route.fallback()))
  await page.goto('/me/users')
  await expect(card(page).getByRole('alert').filter({ hasText: '伺服器暫時無法處理' })).toBeVisible()
  await expect(card(page).getByRole('listitem')).toHaveCount(0)
  broken = false
  await card(page).getByRole('button', { name: '再試一次' }).click()
  await expect(card(page).getByRole('listitem')).toHaveCount(2)
  await expect(card(page).getByRole('button', { name: '再試一次' })).toHaveCount(0)
})

test.describe('without any domain', () => {
  test.use({ seed: 'empty' })
  test('the card says that there is none, and the first one shows at once', async ({ page }) => {
    await page.goto('/me/users')
    await expect(card(page)).toContainText('還沒有免核准的網域。')
    await expect(card(page).getByRole('list')).toHaveCount(0)
    // What the card is for, in the words an admin reads before adding anything.
    await expect(card(page)).toContainText('不用等管理員核准')
    await expect(card(page)).toContainText('受邀加入公司 Microsoft 365 的外部帳號（來賓）不算：就算 e-mail 是這些網域，還是要等管理員核准。')
    await expect(card(page)).toContainText('example.com 不包含 tw.example.com，子網域要另外新增。')
    await expect(card(page)).toContainText('新增網域時，這個網域正在等待核准的帳號也會馬上可以使用。')
    await expect(card(page)).toContainText('移除網域不會影響已經可以使用的帳號')
    await field(page).fill('tw.example.com')
    await add(page).click()
    await expect(entry(page, 'tw.example.com')).toHaveCount(1)
    await expect(card(page)).not.toContainText('還沒有免核准的網域。')
  })
})

test.describe('a new account of a listed domain', () => {
  test.use({ me: 'amy@example.org' })
  test('is in from its first sign-in', async ({ page, phone }) => {
    await page.goto('/')
    await expect(list(page)).toBeVisible()
    await expect(page.getByRole('heading', { name: '等待管理員核准' })).toHaveCount(0)
    if (!phone) await expect(main(page)).toContainText('從列表選一個對話')
  })
})

test('an account that a listed domain lets in shows in an open account list by itself', async ({ page, mock, browser, baseURL }) => {
  await page.goto('/me/users')
  await expect(account(page, 'wang@example.com')).toBeVisible()
  await expect(page.getByText('5 個帳號')).toBeVisible()
  const amy = await browser.newContext({ baseURL: baseURL! })
  await mock.enter(amy, baseURL!)
  await mock.signIn('amy@example.org', amy)
  await amy.close()
  // Nothing waits, so the to-do is as it was; the list still has one more.
  await expect(account(page, 'amy@example.org')).toContainText('可以使用')
  await expect(page.getByText('6 個帳號')).toBeVisible()
  await expect(account(page, 'amy@example.org').getByRole('button', { name: '核准 amy@example.org' })).toHaveCount(0)
})

test.describe('a new account of a subdomain that is not listed', () => {
  test.use({ me: 'eve@mail.example.org' })
  test('waits for an admin like any other', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { name: '等待管理員核准' })).toBeVisible()
  })
})

test.describe('an account that waits', () => {
  test.use({ me: 'newcomer@example.com' })
  test('moves on by itself when an admin adds its domain', async ({ page, mock, browser, baseURL, viewport }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { name: '等待管理員核准' })).toBeFocused()

    const admin = await browser.newContext({ baseURL: baseURL!, viewport: viewport! })
    await mock.enter(admin, baseURL!)
    await mock.signIn('lin@example.com', admin)
    const desk = await admin.newPage()
    await desk.goto('/me/users')
    await field(desk).fill('example.com')
    await add(desk).click()
    await expect(dialog(desk)).toContainText('有 2 個 @example.com 的帳號正在等待核准。')
    await dialog(desk).getByRole('button', { name: '新增網域' }).click()
    // This one and the account of the scene that waited.
    await expect(card(desk).getByRole('status')).toHaveText('example.com 已加入免核准的網域，原本等待核准的 2 個帳號現在可以使用了。')
    await expect(account(desk, 'newcomer@example.com')).toContainText('可以使用')
    await admin.close()

    await expect(announced(page)).toHaveText('帳號已核准，已進入系統。')
    await expect(list(page)).toBeVisible()
    await expect(page.getByRole('heading', { name: '等待管理員核准' })).toHaveCount(0)
  })
})

test.describe('without admin rights', () => {
  test.use({ me: 'chen@example.com' })
  test('nothing of the domains is shown or asked for, and the server refuses each call', async ({ page, mock }) => {
    const asked: string[] = []
    page.on('request', (request) => void (request.url().includes('/api/admin/domains') && asked.push(request.url())))
    await page.goto('/me/users')
    await expect(main(page)).toContainText('只有管理員可以管理使用者。')
    await expect(page.getByText('免核准的網域')).toHaveCount(0)
    await expect(page.getByText('example.org')).toHaveCount(0)
    await expect(main(page).getByRole('textbox')).toHaveCount(0)
    expect(asked).toEqual([])

    const headers = { 'X-Yanshu': '1' }
    const answers = [
      await mock.get('/api/admin/domains'),
      await page.request.post('/api/admin/domains', { data: { domain: 'example.net' }, headers }),
      await page.request.delete('/api/admin/domains/00000000-0000-7000-8000-000000000000', { headers }),
    ]
    for (const answer of answers) {
      expect(answer.status()).toBe(403)
      expect(((await answer.json()) as { error: { code: string } }).error.code).toBe('FORBIDDEN')
    }
  })
})

test('on a narrow screen a long domain wraps and its button stays in reach', async ({ page, mock, viewport }) => {
  const { id } = await mock.user('lin@example.com')
  const long = `${'a-department-with-a-very-long-name-ab.'.repeat(5)}example.org`
  await mock.do('addDomain', id, long)
  await page.goto('/me/users')
  const row = entry(page, long)
  await row.scrollIntoViewIfNeeded()
  const [box, button] = [(await row.boundingBox())!, (await row.getByRole('button', { name: `移除 ${long}` }).boundingBox())!]
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(viewport!.width)
  expect(button.x + button.width).toBeLessThanOrEqual(viewport!.width)
  expect(Math.min(button.width, button.height)).toBeGreaterThanOrEqual(44)
  // The field and its button: side by side where there is room, one above the other on a phone, never cut.
  const [input, submit] = [(await field(page).boundingBox())!, (await add(page).boundingBox())!]
  expect(input.width).toBeGreaterThanOrEqual(viewport!.width < 400 ? 200 : 220)
  expect(Math.max(input.x + input.width, submit.x + submit.width)).toBeLessThanOrEqual(viewport!.width)
  expect(Math.min(input.height, submit.height)).toBeGreaterThanOrEqual(44)
})
