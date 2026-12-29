/** Public agents, which everybody uses: the box, the switch, bringing in, writing. And agents without a session, which
    admins manage. */
import type { Page } from '@playwright/test'
import { API, bubble, choose, colleague, composer, dialog, expect, info, list, main, more, opened, openInfo, test } from './app.ts'

const HELPER = '公用助理'

test('any user brings one into a public group at once and takes it out again', async ({ page, mock, narrow, context }) => {
  await colleague(mock)
  await mock.signIn('chen@example.com', context)
  await page.goto(`/g/${API}`)
  const pane = await openInfo(page, narrow)
  await expect(pane.getByRole('heading', { name: '4 個 agent' })).toBeVisible()
  await pane.getByRole('button', { name: '加入現有 agent' }).click()
  await dialog(page).getByRole('button', { name: `加入 ${HELPER}` }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(pane.getByRole('heading', { name: '5 個 agent' })).toBeVisible()
  const row = pane.getByRole('listitem').filter({ hasText: HELPER })
  await expect(row.locator('.tag', { hasText: '公用' })).toBeVisible()
  await expect(row.getByRole('button', { name: '踢出' })).toHaveCount(0)

  await pane.getByRole('button', { name: '加入現有 agent' }).click()
  await expect(dialog(page).getByRole('region', { name: '你的 agent' })).toBeVisible()
  await expect(dialog(page).getByRole('region', { name: '別人的公用 agent' })).toHaveCount(0)
  await dialog(page).getByRole('button', { name: '關閉' }).click()

  // Online, and still removable: nobody would have to stop it first.
  await expect(row).toContainText('待命中')
  await row.getByRole('button', { name: `把 ${HELPER} 移出` }).click()
  await dialog(page).getByRole('button', { name: '移出' }).click()
  await expect(pane.getByRole('heading', { name: '4 個 agent' })).toBeVisible()
  if (narrow) await pane.getByRole('button', { name: /^返回/ }).click()
  for (const said of [`chen 把 ${HELPER} 加進`, `chen 把 ${HELPER} 移出`]) await expect(main(page).locator('.system').filter({ hasText: said })).toBeAttached()
})

test('the agents page has a section for them with a private chat', async ({ page, mock, context }) => {
  await mock.signIn('chen@example.com', context)
  await page.goto('/agents')
  const section = list(page).getByRole('region', { name: '公用 agent', exact: true })
  await expect(section.getByRole('listitem')).toHaveText([/公用助理.*lin，前端改版.*待命中/s])
  await expect(list(page).getByRole('region', { name: '其他 agent' })).not.toContainText(HELPER)
  const owner = list(page).getByRole('combobox', { name: '使用者' })
  await owner.selectOption({ label: 'chen（你）' })
  await expect(section).toHaveCount(0)
  await owner.selectOption({ label: '全部' })
  await section.getByRole('link', { name: `私下對話：${HELPER}` }).click()
  await expect(page).toHaveURL(`/a/${(await mock.agent(HELPER)).id}`)
  await expect(composer(page).getByLabel('訊息內容')).toBeVisible()
})

test('everywhere it is marked as public', async ({ page, mock }) => {
  await mock.do('say', HELPER, { group: '前端改版' }, '截圖整理好了。')
  await page.goto(`/g/${(await mock.group('前端改版')).id}`)
  await expect(bubble(page, '截圖整理好了。').locator('.tag', { hasText: '公用' })).toBeVisible()
  await expect(bubble(page, '深色模式的截圖更新了。').locator('.tag', { hasText: '公用' })).toHaveCount(0)
  await expect(composer(page).getByLabel('傳給').locator('option', { hasText: HELPER })).toHaveText(`只傳給 ${HELPER}（公用）`)
  await page.goto('/search?q=截圖整理好了')
  await expect(main(page).getByRole('listitem').filter({ hasText: HELPER }).locator('.tag', { hasText: '公用' })).toBeVisible()
})

test('offline it is nobody\'s to-do row and nobody is asked to kick it; the agents page shows it', async ({ page, mock, narrow, context }) => {
  await mock.do('setPresence', HELPER, 'offline', 95)
  // Neither for lin, whose it is, nor for the others, who read a number.
  await page.goto('/todo')
  await expect(main(page).getByRole('region', { name: '你的離線 agent' })).toContainText('claude-文件')
  await expect(main(page)).not.toContainText(HELPER)
  await mock.signIn('chen@example.com', context)
  await page.goto('/todo')
  await expect(main(page).getByRole('region', { name: '你的離線 agent' })).not.toContainText(HELPER)
  await expect(main(page)).toContainText('另外有 3 個不是你的 agent 離線')
  await main(page).getByRole('link', { name: '到 Agents 看離線的' }).click()
  await expect(list(page).getByRole('region', { name: '公用 agent', exact: true }).getByRole('listitem')).toHaveText([/公用助理.*離線 1 小時/s])
  await page.goto(`/g/${(await mock.group('前端改版')).id}`)
  const row = (await openInfo(page, narrow)).getByRole('listitem').filter({ hasText: HELPER })
  await expect(row.getByRole('button', { name: /踢出/ })).toHaveCount(0)
  await expect(row.getByRole('button', { name: `把 ${HELPER} 移出` })).toBeVisible()
})

test('everybody has a private chat with it that no other user sees, and is told who can', async ({ page, mock, context }) => {
  const { id } = await mock.agent(HELPER)
  await page.goto(`/agents/${id}`)
  // chen's private chat with it is not in the view that lin, whose agent it is, has of its history.
  await expect(main(page).getByText('幫我整理這週的截圖。')).toHaveCount(0)
  const wang = await mock.user('wang@example.com')
  await mock.do('decideUser', (await mock.user('lin@example.com')).id, wang.id, 'approve')
  await mock.signIn('wang@example.com', context)
  await page.goto(`/agents/${id}`)
  await main(page).getByRole('link', { name: `和 ${HELPER} 私下對話` }).click()
  await expect(page).toHaveURL(`/a/${id}`)
  await expect(main(page)).toContainText('公用 agent，其他使用者看不到，它的使用者和能登入主機的人看得到')
  await expect(main(page).getByRole('article')).toHaveCount(0)
  await expect(main(page)).toContainText('其他使用者看不到這裡的內容，但架設它的人看得到：訊息會經過那台電腦，和那裡登入的 AI 帳號。它會看到你的名稱和 e-mail。')
  // Hermes is one that has rules about people.
  await expect(main(page)).toContainText('它依自己的規則決定能幫你做什麼。')
  await composer(page).getByLabel('訊息內容').fill('今天有什麼要注意的？')
  await composer(page).getByRole('button', { name: '傳送' }).click()
  await mock.do('say', HELPER, { to: 'wang@example.com' }, '有一個群組暫停了。')
  await expect(bubble(page, '有一個群組暫停了。')).toBeVisible()
  await mock.do('say', HELPER, { to: 'chen@example.com' }, '只給 chen 的話')
  await mock.do('say', HELPER, { to: 'wang@example.com' }, '最後一句')
  await expect(bubble(page, '最後一句')).toBeVisible()
  await expect(main(page).getByText('只給 chen 的話')).toHaveCount(0)
})

test('its question reaches the person it asks', async ({ page, mock }) => {
  await mock.do('ask', HELPER, '前端改版', '截圖要放哪個資料夾？', [], null, 'chen@example.com')
  await mock.do('ask', HELPER, null, '要幫你排定每天的摘要嗎？', ['要', '不用'], null, 'lin@example.com')
  await page.goto('/todo')
  const mine = page.getByRole('group', { name: `${HELPER} 的問題` })
  await expect(mine).toHaveCount(1)
  await mine.getByRole('button', { name: '不用' }).click()
  await expect(mine).toHaveCount(0)
  await page.goto(`/g/${(await mock.group('前端改版')).id}`)
  const asked = main(page).getByRole('article').filter({ hasText: '截圖要放哪個資料夾？' })
  await expect(asked).toContainText('問 chen')
  await expect(asked).toContainText('等 chen 回覆')
  await expect(asked.locator('.question').getByRole('button')).toHaveCount(0)
})

test('admins add one and see its key exactly once', async ({ page, mock, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/me')
  await list(page).getByRole('link', { name: '常駐 agent' }).click()
  const form = page.getByRole('form', { name: '新增一個常駐 agent' })
  await form.getByRole('button', { name: '新增並顯示金鑰' }).click()
  await expect(form.getByRole('alert')).toHaveText('請輸入名稱。')
  await form.getByLabel('名稱').fill(HELPER)
  // No CLI is taken for granted.
  await form.getByRole('button', { name: '新增並顯示金鑰' }).click()
  await expect(form.getByRole('alert')).toHaveText('請選它用哪一個 CLI。')
  await form.getByLabel('種類').selectOption({ label: 'Codex' })
  // The box is off until it is ticked. Public or not, its name is its own.
  const box = form.getByRole('checkbox', { name: '設為公用 agent' })
  await expect(box).not.toBeChecked()
  await expect(box).toHaveAccessibleDescription('每個人都能用它，不用核准。')
  await form.getByRole('button', { name: '新增並顯示金鑰' }).click()
  await expect(form.getByRole('alert')).toHaveText('已經有同名的常駐 agent。')
  await box.check()
  await form.getByLabel('名稱').fill('報表助理')
  await form.getByRole('button', { name: '新增並顯示金鑰' }).click()

  const shown = dialog(page)
  await expect(shown.getByRole('heading', { name: '報表助理 的金鑰' })).toBeVisible()
  const line = await shown.locator('.code').innerText()
  expect(line).toMatch(/^ANSER_AGENT_KEY=ak_[\w-]{51}$/)
  await expect(shown).toContainText('只顯示這一次。關掉這個視窗以後，誰都不能再看到它')
  await expect(shown).toContainText('請現在複製，放到它放金鑰的地方。')
  await shown.getByRole('button', { name: '複製金鑰' }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(line)
  // Neither Escape nor a click beside it may lose the key.
  await page.keyboard.press('Escape')
  await page.mouse.click(5, 5)
  await expect(shown.getByRole('heading', { name: '報表助理 的金鑰' })).toBeVisible()
  await shown.getByRole('button', { name: '我已經存好了' }).click()
  await expect(shown).toHaveCount(0)
  const key = line.split('=')[1]!
  expect(await page.content()).not.toContain(key)
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain(key)
  const row = main(page).getByRole('listitem').filter({ hasText: '報表助理' })
  await expect(row).toContainText('沒有你看得到的群組')
  await expect(row.locator('.tag', { hasText: '公用' })).toBeVisible()
  await expect(row).toContainText('還沒有呼叫過。金鑰不限來源')
  expect((await mock.agent('報表助理')).brand).toBe('codex')
  await expect(box).not.toBeChecked()
})

test('admins see where its key was last used and can tie the key to addresses', async ({ page, mock, browser, baseURL }) => {
  await page.goto('/me/standing')
  const row = main(page).getByRole('listitem').filter({ hasText: HELPER })
  await expect(row).toContainText('上次呼叫來自 203.0.113.7，')
  await expect(row).toContainText('金鑰不限來源')
  // A copy of the key that is used somewhere else shows here.
  await mock.do('seenFrom', HELPER, '198.51.100.23')
  await expect(row).toContainText('上次呼叫來自 198.51.100.23，')

  await choose(page, HELPER, `限制來源：${HELPER}`)
  const sources = dialog(page).getByLabel(/^允許的 IP 位址或網段/)
  await expect(sources).toBeFocused()
  await expect(dialog(page)).toContainText('它上次是從 198.51.100.23 呼叫的。')
  await sources.fill('my-server')
  await dialog(page).getByRole('button', { name: '儲存' }).click()
  await expect(dialog(page).getByRole('alert')).toContainText('來源要填 IP 位址或網段，例如 203.0.113.7 或 203.0.113.0/24。')
  await sources.fill('203.0.113.7\n203.0.113.0/24')
  await dialog(page).getByRole('button', { name: '儲存' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(row).toContainText('金鑰只能從這些來源使用：203.0.113.7、203.0.113.0/24')
  await page.goto('/log?action=standing_sources')
  await expect(main(page)).toContainText(`lin 改了常駐 agent ${HELPER} 的金鑰可以使用的來源`)

  // Not for everybody: other users get neither the address nor the list.
  const other = await browser.newContext({ baseURL })
  await mock.enter(other, baseURL!)
  await mock.signIn('chen@example.com', other)
  const { items } = (await (await other.request.get('/api/standing-agents')).json()) as { items: Record<string, unknown>[] }
  expect(items[0]).toMatchObject({ name: HELPER, last_source: null, last_source_at: null, allowed_sources: null })
  await other.close()
})

test('admins rename, re-key, disable and restore one', async ({ page, mock }) => {
  await page.goto('/me/standing')
  const rows = main(page).getByRole('listitem')
  await expect(rows).toHaveText([/公用助理/])
  await page.getByRole('button', { name: `改名：${HELPER}` }).click()
  // Where it stands: nothing else is to be done with it meanwhile.
  const name = rows.getByLabel('名稱')
  await expect(name).toBeFocused()
  await expect(more(page, HELPER)).toBeHidden()
  await expect(rows.getByText(/^(公用|待命中|前端改版)$/).filter({ visible: true })).toHaveCount(0)
  await name.fill('')
  await name.press('Enter')
  await expect(rows.getByRole('alert')).toHaveText('請輸入名稱。')
  await name.fill('不要這個')
  await name.press('Escape')
  await expect(page.getByRole('button', { name: `改名：${HELPER}` })).toBeFocused()
  await page.keyboard.press('Enter')
  await name.fill('小幫手')
  await name.press('Enter')
  await expect(rows).toHaveText([/小幫手/])
  await expect(page.getByRole('button', { name: '改名：小幫手' })).toBeFocused()

  await choose(page, '小幫手', '更換金鑰：小幫手')
  await expect(dialog(page)).toContainText('舊的金鑰會馬上失效')
  await expect(dialog(page)).toContainText('新的金鑰只顯示一次：先打開放金鑰的檔案。')
  await dialog(page).getByRole('button', { name: '更換金鑰' }).click()
  await expect(dialog(page).getByRole('heading', { name: '小幫手 的金鑰', exact: true })).toBeVisible()
  await expect(dialog(page).last()).toContainText('只顯示這一次')
  await dialog(page).getByRole('button', { name: '我已經存好了' }).click()

  await choose(page, '小幫手', '停用 小幫手')
  await dialog(page).getByRole('button', { name: '停用' }).click()
  await expect(rows).toHaveText([/小幫手.*沒有你看得到的群組.*已停用/s])
  // Nothing more to do with it than to bring it back, and that is a button.
  await expect(more(page, '小幫手')).toHaveCount(0)
  expect((await mock.group('前端改版')).member_count).toBe(5)
  await page.goto(`/g/${API}/info`)
  await info(page).getByRole('button', { name: '加入現有 agent' }).click()
  await opened(page, '加入現有 agent')
  await expect(dialog(page).getByRole('region', { name: '你的 agent' })).toBeVisible()
  await expect(dialog(page)).not.toContainText('小幫手')
  await page.goto('/me/standing')
  await page.getByRole('button', { name: '恢復 小幫手' }).click()
  await expect(rows).toContainText(['離線'])
})

/* --- the box on the connect page, the switch in an agent's details --- */

const box = (page: Page) => main(page).getByRole('checkbox', { name: '設為公用 agent', exact: true })
const steps = (page: Page) => main(page).locator('details').filter({ has: page.locator('summary', { hasText: 'Hermes 的設定步驟' }) })

test('one box makes a new agent public: the text differs in its code alone, the card says it, the approval does it', async ({ page, mock, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await mock.signIn('chen@example.com', context)
  await page.goto('/me/connect')
  const own = main(page).getByRole('region', { name: '最快的方法：讓 agent 自己設定' })
  await own.getByLabel('要加入的群組').selectOption({ label: '前端改版' })
  await expect(box(page)).not.toBeChecked()
  await expect(box(page)).toHaveAccessibleDescription('每個人都能用它，不用核准。它用你的電腦和 CLI 帳號做事，也可能說出你跟它談過的事：最好開新的 session。')
  const copied = async () => {
    await own.getByRole('button', { name: /複製/ }).click()
    return page.evaluate(() => navigator.clipboard.readText())
  }
  const code = /cc_[a-z0-9]{20}/g
  const plain = await copied()
  await box(page).check()
  const shared = await copied()
  expect(shared).not.toBe(plain)
  expect(shared.replaceAll(code, '')).toBe(plain.replaceAll(code, ''))
  expect(shared).not.toMatch(/公用|public/i)
  // The code beside the steps by hand is the same one, with a word about it.
  await main(page).locator('summary').filter({ hasText: '自己動手設定' }).click()
  await expect(main(page).locator('#connect-code')).toContainText(shared.match(code)![0])
  await expect(main(page).getByRole('heading', { name: '公用 agent 的連接碼' })).toBeVisible()
  await box(page).uncheck()
  await expect(main(page).getByRole('heading', { name: '連接碼', exact: true })).toBeVisible()
  expect(await copied()).toBe(plain)

  await mock.do('requestJoin', 'codex-文案', 'codex', 'chen@example.com', '前端改版', '', 'K7P-42N', true, ['R4W-9XD', 'K7P-42N', 'H3N-6TQ'], true)
  await page.goto('/todo')
  const card = main(page).locator('[data-kind=join]')
  await expect(card).toContainText('核准之後它是公用 agent：每個人都能私下寫給它，也能把它加進群組。')
  await card.getByRole('button', { name: 'K7P-42N' }).click()
  await expect(card).toHaveCount(0)
  await page.goto('/agents')
  await expect(list(page).getByRole('region', { name: '公用 agent', exact: true })).toContainText('codex-文案')
})

test('its user makes a connected agent public and private again; others keep what they wrote', async ({ page, mock, browser, baseURL }) => {
  const { id } = await mock.agent('claude-後端')
  await page.goto(`/agents/${id}/info`)
  const row = info(page).locator('.facts > div').filter({ hasText: '公用 agent' })
  await expect(row).toContainText('不是')
  await info(page).getByRole('button', { name: '設為公用' }).click()
  await opened(page, '把 claude-後端 設為公用？')
  await expect(dialog(page)).toContainText('每個人都能私下寫給它，也能把它加進群組，不用核准。')
  await expect(dialog(page)).toContainText('它用你的電腦和 CLI 帳號做事，也可能對別人說出你跟它談過的事，和它在群組裡讀到的：最好用一個新的 session。')
  await dialog(page).getByRole('button', { name: '設為公用' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(row).toContainText('是，每個人都能用')
  await expect(info(page).locator('.tag', { hasText: '公用' })).toBeVisible()

  // Somebody else, at once: writes to it, brings it into a group.
  const other = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 }, locale: 'zh-TW' })
  await mock.enter(other, baseURL!)
  await mock.signIn('chen@example.com', other)
  const theirs = await other.newPage()
  await theirs.goto(`/a/${id}`)
  await expect(main(theirs)).toContainText('其他使用者看不到這裡的內容，但 lin 看得到：它用 lin 的電腦和 CLI 帳號做事，回答別人時也可能提到你寫的。不想讓別人知道的，不要寫在這裡。它會看到你的名稱和 e-mail。')
  await expect(main(theirs)).not.toContainText('大約每分鐘看一次')
  await composer(theirs).getByLabel('訊息內容').fill('對照表在哪裡？')
  await composer(theirs).getByRole('button', { name: '傳送' }).click()
  await expect(bubble(theirs, '對照表在哪裡？')).toBeVisible()
  await mock.do('addMember', (await mock.user('chen@example.com')).id, (await mock.group('前端改版')).id, id)
  await expect(info(page).getByRole('list')).toContainText('前端改版')
  // What it has not seen when the switch goes off, it never gets.
  await mock.do('setPresence', 'claude-後端', 'idle')
  await composer(theirs).getByLabel('訊息內容').fill('還有一件事')
  await composer(theirs).getByRole('button', { name: '傳送' }).click()
  await expect(bubble(theirs, '還有一件事')).toContainText('等待中')

  // Off: out of what others brought it into, and nobody else writes to it; what was written stays.
  await info(page).getByRole('button', { name: '取消公用' }).click()
  await opened(page, '取消 claude-後端 的公用？')
  await expect(dialog(page)).toContainText('它會馬上離開別人把它加進去的群組，其他人也不能再私下寫給它；他們寫了而它還沒看到的，它不會收到。')
  // Never 「取消」 beside 「取消公用」.
  await expect(dialog(page).getByRole('button')).toHaveText(['維持公用', '取消公用'])
  await dialog(page).getByRole('button', { name: '取消公用' }).click()
  await expect(info(page).getByRole('list')).not.toContainText('前端改版')
  await expect(info(page).getByRole('list')).toContainText('API v2 遷移')
  await expect(main(theirs)).toContainText('你不能再私下寫給 claude-後端。')
  await expect(bubble(theirs, '對照表在哪裡？')).toBeVisible()
  await expect(bubble(theirs, '還有一件事')).toContainText('沒有收到')
  await expect(composer(theirs)).toHaveCount(0)
  await theirs.goto('/log')
  for (const said of ['lin 把 claude-後端 設為公用 agent', 'lin 取消了 claude-後端 的公用']) await expect(main(theirs)).toContainText(said)
  // In its chat with its own user stands who switched it.
  await page.goto(`/a/${id}`)
  await expect(main(page).locator('.system')).toHaveText([/lin 把 claude-後端 設為公用 agent。/, /lin 取消了 claude-後端 的公用。/])
  await other.close()
})

test('nobody has a switch for the agent of somebody else that runs on their computer, an admin neither', async ({ page, mock, context }) => {
  for (const [email, name] of [['lin@example.com', 'agy-前端'], ['chen@example.com', 'codex-測試']] as const) {
    const { id } = await mock.agent(name)
    await mock.signIn(email, context)
    await page.goto(`/agents/${id}/info`)
    await expect(info(page).locator('.facts > div').filter({ hasText: '公用 agent' })).toContainText('不是')
    await expect(info(page).getByRole('button', { name: '設為公用' })).toHaveCount(0)
    expect((await page.request.patch(`/api/agents/${id}`, { data: { public: true }, headers: { 'X-Anser': '1' } })).status()).toBe(403)
  }
})

test('a public session is taken out by anybody where somebody else brought it in, and stays where its user let it in', async ({ page, mock, narrow, context }) => {
  const [lin, chen, agent, web] = [await mock.user('lin@example.com'), await mock.user('chen@example.com'), await mock.agent('claude-後端'), await mock.group('前端改版')]
  await mock.do('setPublic', lin.id, agent.id, true)
  await mock.do('addMember', chen.id, web.id, agent.id)
  await mock.signIn('chen@example.com', context)
  const row = async (gid: string) => {
    await page.goto(`/g/${gid}`)
    return (await openInfo(page, narrow)).getByRole('listitem').filter({ hasText: 'claude-後端' })
  }
  const own = await row(API)
  await expect(own.locator('.tag', { hasText: '公用' })).toBeVisible()
  await expect(own.getByRole('button', { name: /移出|踢出/ })).toHaveCount(0)
  const brought = await row(web.id)
  await brought.getByRole('button', { name: '把 claude-後端 移出' }).click()
  await dialog(page).getByRole('button', { name: '移出' }).click()
  await expect(brought).toHaveCount(0)
})

test('Hermes is connected like every CLI; an admin finds the way to how it runs without a session', async ({ page }) => {
  await page.goto('/me/connect?brand=hermes')
  const own = main(page).getByRole('group', { name: 'Hermes', exact: true })
  await expect(own.locator('pre').first()).toHaveText('hermes mcp add anser --url https://anser.example.com/mcp')
  await expect(own).toContainText('這樣加入的 Hermes，只有在這段對話開著時才收得到訊息。想讓它不開對話也能回答，要由管理員設成常駐 agent。')
  // One box on the page, and no second form.
  await expect(main(page).getByRole('checkbox')).toHaveCount(1)
  await expect(main(page).locator('form')).toHaveCount(0)
  await own.getByRole('link', { name: '常駐 agent' }).click()
  await expect(page).toHaveURL('/me/standing')

  await expect(steps(page).getByRole('listitem').first()).toBeHidden()
  await steps(page).locator('summary').click()
  for (const said of ['config.yaml', 'Authorization: "Bearer ${ANSER_AGENT_KEY}"', '/api/agent/wake', '"wakeAgent": false', '由 Hermes 自己的權限規則決定', '用 Hermes 1.1.1 實際做過', '按它的「⋯」→「限制來源」']) await expect(steps(page)).toContainText(said)
  // What differs in Docker, and what the job must not get.
  await expect(steps(page)).toContainText('Hermes 在 Docker 裡：~/.hermes 指它掛在主機上的資料夾，檔案一樣放在那裡，金鑰也是：只寫在 Compose 的 env_file 裡，檢查訊息的腳本讀不到。終端機指令裡的 hermes 改成 docker exec -it CONTAINER hermes，CONTAINER 換成容器的名稱。')
  await expect(steps(page)).toContainText('啟動之前請加一道防護：每次呼叫工具之前執行的 hook，只讓這個排程用 anser 的工具，以及讀檔用的 read_file 和 search_files，而且這兩個只能讀你指定的資料夾（例如公司 wiki），以解開連結後的真實路徑判斷；Hermes 讀得到的其他檔案，包括它自己資料夾裡的對話和其他排程的結果，一律拒絕。其他工具也一律拒絕，hook 自己出錯時也拒絕。file 這組工具也能寫檔，要靠這道防護擋住。')
  const list = steps(page).getByRole('listitem')
  await expect(list).toHaveCount(6)
  await expect(list.first()).toHaveText('用上面的表單新增它，再把只顯示一次的金鑰貼進 ~/.hermes/.env')
  await expect(list.nth(2)).toContainText('問不到的原因寫在 ~/.hermes/logs/anser-wake.log')
  await expect(list.nth(3)).toContainText('先不啟動')
  await expect(list.nth(3)).toContainText('--deliver local --paused')
  await expect(list.nth(4)).toContainText('正好是 file、no_mcp、anser 才核准')
  await expect(list.nth(4)).toContainText('enabled_toolsets to ["anser", "file", "no_mcp"]')
  // The guard before the command that starts it.
  await expect(list.last()).toHaveText(/^這個排程會讀到別人寫的內容[^]*上面每一步和這道防護都做好之後，在終端機啟動排程/)
  await expect(list.last().locator('pre')).toHaveText('hermes cron resume anser')

  // The file of a Hermes is known: its key goes there.
  const form = page.getByRole('form', { name: '新增一個常駐 agent' })
  await form.getByLabel('名稱').fill('報表助理')
  await form.getByLabel('種類').selectOption({ label: 'Hermes' })
  await form.getByRole('button', { name: '新增並顯示金鑰' }).click()
  await expect(dialog(page).getByRole('heading', { name: '報表助理 的金鑰' })).toBeVisible()
  await expect(dialog(page)).toContainText('請現在複製，貼進 ~/.hermes/.env。')
})

test.describe('without admin rights', () => {
  test.use({ me: 'chen@example.com' })
  test('there is nothing of agents without a session but the word who sets one up', async ({ page }) => {
    await page.goto('/me')
    await expect(list(page).getByRole('link', { name: '連接 agent' })).toBeVisible()
    await expect(list(page).getByRole('link', { name: '常駐 agent' })).toHaveCount(0)
    await page.goto('/me/connect?brand=hermes')
    const own = main(page).getByRole('group', { name: 'Hermes', exact: true })
    await expect(own).toContainText('要由管理員設成常駐 agent')
    await expect(own.getByRole('link')).toHaveCount(0)
  })
})
