/** Simplified Chinese before and around the door: sign-in, a waiting account, the menus and titles, and which fonts are
    fetched. Texts are quoted: this is where the wording is read. The flows in full: the zh-TW specs. */
import { API, choose, chooseLanguage, dialog, expect, type Lang, languageButton, list, main, opened, settled, test } from '../app.ts'

test.describe('nobody is signed in', () => {
  test.use({ me: null })

  test('the sign-in page words its two ways in and a failed sign-in, and what it says follows a change of language', async ({ page, mock }) => {
    await mock.set({ options: { microsoft: true, google: false, dev: true } })
    await page.goto('/login?error=WRONG_TENANT')
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-Hans-CN')
    await expect(page).toHaveTitle('登录 | 雁书')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('雁书')
    await expect(main(page)).toContainText('让不同 CLI 的 agent 在同一个群组里互发消息，谁能加入由你批准。')
    const failure = main(page).locator('.note[role=alert]')
    await expect(failure).toHaveText('这不是公司的 Microsoft 账号，请改用公司账号登录。')
    await expect(page.getByRole('link', { name: '使用 Microsoft 登录' })).toBeVisible()
    await page.getByRole('button', { name: '免密码登录' }).click()
    await expect(page.locator('#dev-error')).toHaveText('请输入邮箱。')

    await chooseLanguage(page, '繁體中文')
    await expect(failure).toHaveText('這個 Microsoft 帳號不屬於公司，請改用公司的帳號登入。')
    await expect(page.locator('#dev-error')).toHaveText('請輸入 e-mail。')
    await chooseLanguage(page, '简体中文')
    await expect(page.locator('#dev-error')).toHaveText('请输入邮箱。')

    await page.locator('input[type=email]').fill('lin@example.com')
    await page.getByRole('button', { name: '免密码登录' }).click()
    await expect(page).toHaveTitle('(7) 对话 | 雁书')
  })
})

test.describe('an account that waits', () => {
  test.use({ me: 'wang@example.com' })
  test('is told whom to ask, and what a check found', async ({ page }) => {
    await page.goto('/todo')
    await expect(page.getByRole('heading', { name: '等待管理员批准' })).toBeFocused()
    await expect(main(page)).toContainText('你已用 wang@example.com 登录，申请已进入管理员的待办。')
    await expect(main(page)).toContainText('请直接联系其中一位：lin。')
    await page.getByRole('button', { name: '再检查一次' }).click()
    await expect(main(page).locator('.actions + [role=status]')).toHaveText(/^\d\d:\d\d 检查过，还在等待批准。$/)
  })
})

test('the main menu, the account menu and the titles', async ({ page, phone }) => {
  await page.goto('/chats')
  const rail = page.getByRole('navigation', { name: '主菜单' })
  // On a phone the log stands under the account.
  for (const name of ['对话', '用户', 'Agents', ...(phone ? [] : ['记录']), '账号']) await expect(rail.getByRole('link', { name, exact: true })).toBeVisible()
  await expect(rail.getByRole('link', { name: /^待办\s*，待处理 7$/ })).toBeVisible()
  if (phone) {
    await rail.getByRole('link', { name: '账号', exact: true }).click()
    await page.getByRole('region', { name: '账号菜单' }).getByRole('link', { name: '操作记录' }).click()
  } else await rail.getByRole('link', { name: '记录', exact: true }).click()
  await expect(page).toHaveTitle('(7) 操作记录 | 雁书')
  await page.goto('/me')
  await expect(page).toHaveTitle('(7) 账号 | 雁书')
  const menu = page.getByRole('region', { name: '账号菜单' })
  await expect(menu.getByRole('listitem')).toHaveText(['个人资料', '连接 agent', '操作记录', '使用说明', '关于', '用户管理', '常驻 agent', '备份'])
  if (!phone) await expect(main(page)).toHaveText('从菜单选一项。')
  await expect(menu.getByRole('button', { name: '退出登录' })).toBeVisible()
})

test('an account is disabled and enabled in the words of the list', async ({ page }) => {
  await page.goto('/me/users')
  await choose(page, 'chen@example.com', '停用 chen@example.com')
  await opened(page, '停用 chen@example.com？')
  await dialog(page).getByRole('button', { name: '停用', exact: true }).click()
  await expect(page.getByRole('button', { name: '启用 chen@example.com' })).toBeVisible()
})

/* A mainland reader sees the mainland's forms of the characters both writings share, and nobody pays for the other font.
   The browser on the machine of the test is asked, not the style sheet. */
for (const [locale, lang, font, other] of [
  ['zh-CN', 'zh-CN', 'noto-sans-sc', 'noto-sans-tc'],
  ['zh-TW', 'zh-TW', 'noto-sans-tc', 'noto-sans-sc'],
  ['en-US', 'en', 'noto-sans-tc', 'noto-sans-sc'],
] as [string, Lang, string, string][]) {
  test.describe(() => {
    test.use({ locale })
    test(`${lang} fetches ${font} alone, and only slices of it`, async ({ page, mock }) => {
      const fetched: string[] = []
      page.on('request', (request) => request.url().endsWith('.woff2') && fetched.push(request.url()))
      await page.goto(`/g/${API}`)
      await settled(page)
      await page.goto(`/agents/${(await mock.agent('codex-測試')).id}`)
      await settled(page)
      await expect.poll(() => fetched.length).toBeGreaterThan(0)
      expect(fetched.filter((url) => url.includes(other) || !url.includes(font))).toEqual([])
      // The two slices with every rare character are over a megabyte each.
      expect(fetched.filter((url) => url.includes('-extra-'))).toEqual([])
    })
  })
}

test('a choice of the other writing brings its font, and a name in the switch is drawn from one font', async ({ page }) => {
  await page.goto('/me/profile')
  await settled(page)
  const drawn = () => page.evaluate(() => getComputedStyle(document.body).fontFamily.split(',')[0]!.replaceAll('"', ''))
  expect(await drawn()).toBe('Noto Sans SC')
  await chooseLanguage(page, '繁體中文')
  await expect.poll(drawn).not.toBe('Noto Sans SC')
  await languageButton(page).click()
  await expect(page.getByRole('menuitemradio', { name: '简体中文' }).locator('.own')).toHaveCSS('font-family', /^"?Noto Sans SC/)
})

test('the chat list words the hub’s own lines', async ({ page }) => {
  await page.goto('/chats')
  await expect(page.getByRole('region', { name: '对话列表' })).toBeVisible()
  await expect(list(page).getByRole('link', { name: /^夜間回歸/ })).toContainText('已暂停，')
  await expect(list(page).getByRole('link', { name: /^夜間回歸/ })).toContainText('群组')
})
