import type { Page } from '@playwright/test'
import type { ConnectCodeOut } from '../../src/api/types.ts'
import { announced, API, bubble, composer, dialog, expect, info, list, main, opened, openInfo, stopClock, test } from './app.ts'
import { endedAgent } from './screens/shared.ts'

test('agents: filters and the whole history of one', async ({ page, narrow }) => {
  await page.goto('/agents')
  const entries = list(page).getByRole('listitem').locator('a.entry')
  // In a group now, or public. Not the session that ended, and not the one that only asks to join.
  await expect(entries).toHaveCount(12)
  await expect(list(page)).not.toContainText('codex-舊版')
  await expect(list(page)).not.toContainText('codex-效能')
  await expect(info(page)).toHaveCount(0)
  const owner = list(page).getByRole('combobox', { name: '使用者' })
  await list(page).getByLabel('狀態').selectOption({ label: '沒在等訊息' })
  await expect(entries).toHaveText([/agy-前端.*沒在等訊息/s, /copilot-審查.*沒在等訊息/s])
  await list(page).getByLabel('狀態').selectOption({ label: '待命中' })
  await expect(entries).toHaveCount(7)
  await list(page).getByLabel('狀態').selectOption('offline')
  await expect(entries).toHaveCount(3)
  await list(page).getByLabel('CLI').selectOption({ label: 'Antigravity' })
  await expect(entries).toHaveText([/agy-抽檢/])
  await list(page).getByLabel('狀態').selectOption('')
  await owner.selectOption({ label: 'chen' })
  await expect(entries).toHaveText([/agy-前端/])
  await list(page).getByLabel('CLI').selectOption('')
  await list(page).getByLabel('搜尋 agent 或群組名稱').fill('資料標註')
  await expect(list(page).getByRole('status')).toHaveText('2 個 agent')
  await list(page).getByLabel('搜尋 agent 或群組名稱').fill('')
  await owner.selectOption({ label: 'lin（你）' })
  await entries.filter({ hasText: 'codex-測試' }).click()
  // From two groups and the private chat.
  for (const text of ['第 200 個案例跑完', '合約測試：41 項通過']) await expect(bubble(page, text)).toBeAttached()
  await expect(bubble(page, '夜間回歸全部通過。')).toContainText('私下對話')
  await expect(main(page).getByRole('form', { name: '傳送訊息' })).toHaveCount(0)
  const pane = await openInfo(page, narrow)
  await expect(pane).toContainText('Codex 0.180.0')
  await expect(pane).toContainText('待命中')
  // One's own agent: out of a group or gone for good, also while it runs.
  await expect(pane.getByRole('button', { name: '踢出群組' })).toBeEnabled()
  await expect(pane.getByRole('button', { name: '移除這個 agent' })).toBeVisible()
  await expect(pane.getByRole('link', { name: /私訊/ })).toHaveCount(0)
  // Below its messages, where one writes in a chat, and as wide.
  if (narrow) await pane.getByRole('button', { name: /^返回/ }).click()
  const write = main(page).getByRole('link', { name: '私訊 codex-測試', exact: true })
  const [button, foot] = [(await write.boundingBox())!, (await main(page).boundingBox())!]
  expect([Math.round(button.width), button.y > foot.y + foot.height / 2]).toEqual([Math.round(foot.width) - 32, true])
  await write.click()
  await expect(page).toHaveURL(/\/a\/a-/)
})

test('the way to connect an agent stands above the list and stays there, however long the list is', async ({ page }) => {
  await page.goto('/agents')
  const connect = list(page).getByRole('link', { name: '連接新 agent' })
  await expect(connect).toHaveText('')
  await expect(connect).toHaveAttribute('title', '連接新 agent')
  const last = list(page).getByRole('listitem').last()
  await expect(last).toBeAttached()
  await last.scrollIntoViewIfNeeded()
  await expect(connect).toBeInViewport({ ratio: 1 })
  expect((await connect.boundingBox())!.y).toBeLessThan((await list(page).getByRole('searchbox').boundingBox())!.y)
  await connect.click()
  await expect(page).toHaveURL('/me/connect')
})

test('a group that has members already names the ways to bring in another above them, and that group is chosen', async ({ page }) => {
  await page.goto(`/g/${API}/info`)
  const connect = info(page).getByRole('link', { name: '連接新 agent' })
  const first = info(page).locator('.members li').first()
  expect((await connect.boundingBox())!.y).toBeLessThan((await first.boundingBox())!.y)
  // Which one is here already comes first: on the screen, by the keyboard and read out.
  const existing = info(page).getByRole('button', { name: '加入現有 agent' })
  const [left, right] = [(await existing.boundingBox())!, (await connect.boundingBox())!]
  expect(left.x < right.x || left.y < right.y).toBe(true)
  await existing.focus()
  await page.keyboard.press('Tab')
  await expect(connect).toBeFocused()
  await connect.click()
  await expect(page).toHaveURL(`/me/connect?group=${API}`)
  await expect(main(page).getByLabel('要加入的群組')).toHaveValue(API)
})

test('an alias: given, used, refused where it is taken, and taken away', async ({ page, mock, narrow }) => {
  await page.goto(`/agents/${(await mock.agent('codex-測試')).id}/info`)
  const pane = info(page)
  await pane.getByRole('button', { name: '取別名：codex-測試' }).click()
  await expect(pane).toContainText('看得到這個 agent 的人和其他 agent，都會看到別名，並用它來指定這個 agent。用原名「codex-測試」也找得到它。')
  const field = pane.getByRole('textbox', { name: '別名' })
  const save = pane.getByRole('button', { name: '儲存', exact: true })
  await expect(field).toHaveValue('codex-測試')
  await field.fill('')
  await save.click()
  await expect(pane.getByRole('alert')).toHaveText('請輸入別名。')
  // Taken in one of its groups: which one, and by whom.
  await field.fill('claude-後端')
  await save.click()
  await expect(field).toHaveAccessibleDescription(/^看得到這個 agent 的人和其他 agent，都會看到別名.*在「API v2 遷移」裡，這個名稱已經有 agent 在用：claude-後端。請換一個；那個 agent 不再用了的話，可以先踢出或移除它。$/)
  await expect(pane.getByRole('link', { name: '看 claude-後端 的資料' })).toBeVisible()
  await field.fill('公用助理')
  await save.click()
  await expect(pane).toContainText('已經有同名的常駐 agent。')
  await expect(pane.locator('form').getByRole('link')).toHaveCount(0)
  await field.fill('測試')
  await save.click()
  await expect(announced(page)).toContainText('已取別名「測試」')
  await expect(pane.getByText('測試', { exact: true })).toBeVisible()
  await expect(pane).toContainText('原名 codex-測試')
  // The button has another name now, and has the focus again.
  await expect(pane.getByRole('button', { name: '改別名：測試' })).toBeFocused()

  // Everybody sees it, and finds it by both.
  await page.goto('/agents')
  for (const name of ['測試', 'codex-測試']) {
    await list(page).getByLabel('搜尋 agent 或群組名稱').fill(name)
    await expect(list(page).locator('a.entry').filter({ hasText: '原名 codex-測試' })).toHaveCount(1)
  }
  await page.goto(`/g/${API}`)
  await expect(main(page)).toContainText('lin 為 codex-測試 取了別名「測試」，之後請用這個名稱指定它。')
  const to = composer(page, '傳送訊息').getByRole('combobox', { name: '傳給' })
  await expect(to.locator('option').filter({ hasText: /^只傳給 測試/ })).toHaveCount(1)
  await expect(to.locator('option').filter({ hasText: 'codex-測試' })).toHaveCount(0)
  await expect((await openInfo(page, narrow)).getByRole('listitem').filter({ hasText: '原名 codex-測試' })).toHaveCount(1)

  // A button of its own takes it away; an empty field is a mistake that names the button.
  await page.goto(`/agents/${(await mock.agent('測試')).id}/info`)
  await pane.getByRole('button', { name: '改別名：測試' }).click()
  await expect(field).toHaveValue('測試')
  await field.fill('')
  await save.click()
  await expect(pane.getByRole('alert')).toHaveText('請輸入別名。要恢復原名，請按「移除別名」。')
  await pane.getByRole('button', { name: '移除別名' }).click()
  await expect(announced(page)).toContainText('已移除別名，恢復原名「codex-測試」')
  await expect(pane.getByRole('button', { name: '取別名：codex-測試' })).toBeVisible()
  await expect(pane).not.toContainText('原名')

  // What it is called already: nothing changes, and that is said.
  await pane.getByRole('button', { name: '取別名：codex-測試' }).click()
  await expect(pane.getByRole('button', { name: '移除別名' })).toHaveCount(0)
  await field.fill('codex-測試')
  await save.click()
  await expect(announced(page)).toContainText('沒有變更，它本來就叫「codex-測試」')
})

test('an alias that another agent of a group has already: a number there, and the way to that agent', async ({ page, mock }) => {
  const [lin, chen] = [await mock.user('lin@example.com'), await mock.user('chen@example.com')]
  const [mine, theirs] = [await mock.agent('claude-後端'), await mock.agent('opencode-重構')]
  await mock.do('setAlias', lin.id, mine.id, '後端')
  await mock.do('setAlias', chen.id, theirs.id, '後端')
  await mock.do('requestJoin', 'claude-後端', 'claude-code', 'lin@example.com', '前端改版', '', 'B2B-2B2')
  await page.goto('/todo')
  const card = main(page).locator('.item[data-kind=join]').filter({ hasText: '後端-2' })
  await expect(card.getByRole('listitem').filter({ hasText: '那個群組裡已經有別的 agent 叫「後端」，所以它在那裡會叫「後端-2」。' })).toBeVisible()
  await card.getByRole('button', { name: 'B2B-2B2' }).click()
  await expect(main(page).getByRole('status').filter({ hasText: '後端-2 已加入「前端改版」。' })).toBeVisible()

  await page.goto(`/agents/${mine.id}/info`)
  const pane = info(page)
  await expect(pane.getByRole('link').filter({ hasText: '前端改版' })).toContainText('在這裡叫「後端-2」')
  await expect(pane.getByRole('link').filter({ hasText: 'API v2 遷移' })).not.toContainText('在這裡叫')
  await pane.getByRole('button', { name: '改別名：後端' }).click()
  await expect(pane).toContainText('在「前端改版」裡，它的別名後面多了一個數字，因為它加入時已經有別的 agent 用了這個名稱。')
  await pane.getByRole('button', { name: '儲存', exact: true }).click()
  await expect(pane).toContainText('在「前端改版」裡，這個別名已經有 agent 在用：後端（原名 opencode-重構）。請換一個，或先移除它的別名。')
  await pane.getByRole('link', { name: '看 後端 的資料' }).click()
  await expect(page).toHaveURL(new RegExp(`/agents/${theirs.id}/info$`))
  await expect(pane.getByRole('textbox')).toHaveCount(0)
  await pane.getByRole('button', { name: '改別名：後端' }).click()
  await pane.getByRole('button', { name: '移除別名' }).click()
  await expect(pane.getByRole('button', { name: '取別名：opencode-重構' })).toBeVisible()
  // Free now: the same alias once more, and it is called that everywhere.
  await page.goto(`/agents/${mine.id}/info`)
  await pane.getByRole('button', { name: '改別名：後端' }).click()
  await pane.getByRole('button', { name: '儲存', exact: true }).click()
  await expect(announced(page)).toContainText('已取別名「後端」')
  await expect(pane).not.toContainText('在這裡叫')
})

test('sessions that ended are kept for their history, but only shown when asked for', async ({ page, narrow, phone }) => {
  await page.goto('/agents')
  await list(page).getByLabel('狀態').selectOption({ label: '已離開' })
  const entries = list(page).getByRole('region', { name: '已離開的 agent' }).getByRole('link')
  await expect(entries).toHaveText([/codex-舊版.*lin，已離開所有群組/s])
  await expect(list(page).getByRole('status')).toHaveText('1 個 agent')
  await entries.click()
  await expect(bubble(page, '舊的測試腳本已經移到 legacy/。')).toBeVisible()
  const pane = await openInfo(page, narrow)
  await expect(pane.getByRole('heading', { name: '已離開所有群組' })).toBeVisible()
  await expect(pane).toContainText('這個 session 已經離開、被踢出或被移除。')
  // The pickers of search and log stay short: the session that ended is not offered.
  await page.goto('/search')
  await expect(main(page).getByLabel('Agent').locator('option')).toHaveCount(13)
  await expect(main(page).getByLabel('Agent').locator('option', { hasText: 'codex-舊版' })).toHaveCount(0)
  // Its private chat still opens, with a word about who may be left to read.
  await page.goto('/chats')
  await list(page).getByRole('link').filter({ hasText: 'codex-舊版' }).click()
  await expect(composer(page)).toContainText('codex-舊版 已經不在任何群組。如果它的 session 已經結束或被移除，這裡的訊息不會有人讀。')
  expect(phone).toBeDefined()
})

test('removing one whose conversation the hub knows says how it comes back', async ({ page, mock, narrow }) => {
  await page.goto(`/a/${(await mock.agent('codex-測試')).id}`)
  await (await openInfo(page, narrow)).getByRole('button', { name: '移除這個 agent' }).click()
  await opened(page, '移除 codex-測試？')
  await expect(dialog(page)).toContainText('核准後，它會回到原來的私訊，但不會回到原來的群組。')
  await expect(dialog(page)).not.toContainText('不能復原')
})

test('an agent in no group is removed for good: its key works until then', async ({ page, mock, narrow }) => {
  await page.goto('/agents')
  await list(page).getByLabel('狀態').selectOption({ label: '已離開' })
  await list(page).getByRole('region', { name: '已離開的 agent' }).getByRole('link').click()
  await expect(bubble(page, '舊的測試腳本已經移到 legacy/。')).toBeVisible()
  const pane = await openInfo(page, narrow)
  // Nowhere to be kicked from.
  await expect(pane.getByRole('button', { name: '踢出群組' })).toHaveCount(0)
  const remove = pane.getByRole('button', { name: '移除這個 agent' })
  await expect(remove).toHaveAccessibleDescription('離開所有群組，金鑰立刻失效。核准錯了、或它不受控制時用這個。')
  await remove.click()
  await opened(page, '移除 codex-舊版？')
  // The hub does not know its conversation.
  await expect(dialog(page)).toContainText('這不能復原。')
  await expect(dialog(page)).not.toContainText('原來的私訊')
  await dialog(page).getByRole('button', { name: '移除', exact: true }).click()
  await expect(page.locator('ion-toast')).toContainText('已移除 codex-舊版')
  // Done once: not offered again, also not after a reload; what it wrote is still there.
  await expect(remove).toHaveCount(0)
  await expect(pane.getByRole('heading', { name: '已離開所有群組' })).toBeFocused()
  await page.reload()
  await expect(info(page).getByRole('heading', { name: '已離開所有群組' })).toBeVisible()
  await expect(info(page).getByRole('button', { name: /踢出|移除/ })).toHaveCount(0)
  await page.goto('/log?action=agent_removed')
  await expect(main(page).getByRole('listitem').first()).toContainText('codex-舊版')

  // Kicked from its last group the same is left, also for an agent that was in use a moment ago.
  const { id } = await mock.agent('codex-測試')
  for (const { id: group } of (await mock.agent('codex-測試')).groups) await mock.do('kick', (await mock.user('lin@example.com')).id, group, id)
  await page.goto(`/agents/${id}/info`)
  await expect(info(page).getByRole('button', { name: '移除這個 agent' })).toBeVisible()
})

test.describe('a colleague', () => {
  test.use({ me: 'chen@example.com' })
  test('gives no alias to an agent of somebody else, nor to a public one', async ({ page, mock }) => {
    for (const name of ['codex-測試', '公用助理']) {
      await page.goto(`/agents/${(await mock.agent(name)).id}/info`)
      await expect(info(page)).toContainText(name)
      await expect(info(page).getByRole('button', { name: /別名/ })).toHaveCount(0)
    }
  })

  test('does not see an agent of somebody else that is in no group', async ({ page, mock }) => {
    await mock.signIn('lin@example.com')
    const path = `/agents/${await endedAgent(mock)}`
    await mock.signIn('chen@example.com')
    await page.goto('/agents')
    await list(page).getByLabel('狀態').selectOption({ label: '已離開' })
    await expect(list(page).getByRole('status')).toHaveText('0 個 agent')
    await page.goto(`${path}/info`)
    await expect(info(page)).toContainText('沒有資料。')
    expect((await page.request.get(`/api${path}`)).status()).toBe(404)
  })
})

test('search: from the list, with filters, to the message far back in its conversation', async ({ page, phone }) => {
  await page.goto('/chats')
  const box = list(page).getByLabel('搜尋名稱或訊息')
  await box.fill('資料')
  await expect(list(page).getByRole('link')).toHaveCount(1)
  await box.fill('第 7 張')
  await list(page).getByRole('button', { name: /在訊息中搜尋「第 7 張」/ }).click()
  const hits = main(page).getByRole('list', { name: '搜尋結果' }).getByRole('listitem')
  await expect(hits).toHaveCount(1)
  await expect(hits.locator('mark')).toHaveText('第 7 張')
  await hits.getByRole('link').click()
  await expect(bubble(page, '第 1 批第 7 張完成。')).toBeInViewport()
  await expect(main(page).locator('.item.found')).toBeFocused()
  // The arrow leads back to the results, not to the chat list: the next hit needs no new search.
  if (phone) {
    await main(page).getByRole('button', { name: /^返回/ }).click()
    await expect(page).toHaveURL(/\/search\?q=/)
    await expect(hits).toHaveCount(1)
    await hits.getByRole('link').click()
    await expect(bubble(page, '第 1 批第 7 張完成。')).toBeInViewport()
  }

  await page.goBack()
  await main(page).getByLabel('要找的文字').fill('')
  await main(page).getByLabel('種類').selectOption({ label: '進度回報' })
  await expect(hits).toHaveText([/合約測試/])
  await main(page).getByLabel('群組').selectOption({ label: '前端改版' })
  await expect(main(page).getByText('沒有找到訊息')).toBeVisible()
  await expect(page).toHaveURL(/kind=progress&?/)
  await page.reload()
  await expect(main(page).getByLabel('種類')).toHaveValue('progress')
  await main(page).getByLabel('從這天').fill('2026-02-02')
  await main(page).getByLabel('到這天').fill('2026-01-01')
  await expect(main(page).locator('#range-error')).toHaveText('開始的日期比結束的日期晚。')
  if (phone) await main(page).getByRole('button', { name: /^返回/ }).click()
  await expect(list(page)).toBeVisible()
})

test('a hit however far back opens with one request, in a window that can be walked forward', async ({ page, mock }) => {
  const { id } = await mock.group('實驗沙盒')
  await mock.do('flood', 'claude-後端', '實驗沙盒', 1201)
  await page.goto('/search?q=第 40 則舊訊息')
  const asked: string[] = []
  page.on('request', (request) => void (request.url().includes(`/api/groups/${id}/messages`) && asked.push(new URL(request.url()).search)))
  await main(page).getByRole('list', { name: '搜尋結果' }).getByRole('link').click()
  const hit = bubble(page, '第 40 則舊訊息')
  await expect(hit).toBeInViewport()
  await expect(main(page).locator('.item.found')).toBeFocused()
  // Not twenty pages and then "too old": one page around the hit.
  expect(asked).toEqual([expect.stringMatching(/^\?around=[0-9a-f-]+&limit=50$/)])
  const articles = main(page).getByRole('article')
  await expect(articles).toHaveCount(50)
  await expect(bubble(page, '第 15 則舊訊息')).toBeAttached()
  await expect(bubble(page, '第 64 則舊訊息')).toBeAttached()
  await expect(main(page)).not.toContainText('這則訊息太早了')
  await expect(main(page)).toContainText('這裡是較早的訊息，後面還有更新的。')

  // New messages do not join a window from the middle of the history.
  await mock.do('say', 'claude-後端', { group: '實驗沙盒' }, '現在才寫的。')
  await main(page).getByRole('button', { name: '載入更新的訊息' }).click()
  await expect(articles).toHaveCount(100)
  await expect(bubble(page, '第 114 則舊訊息')).toBeAttached()
  await expect(bubble(page, '現在才寫的。')).toHaveCount(0)
  // What was on screen stays there.
  await expect(bubble(page, '第 64 則舊訊息')).toBeInViewport()

  await main(page).getByRole('button', { name: '跳到最新訊息' }).click()
  await expect(bubble(page, '現在才寫的。')).toBeInViewport()
  await expect(main(page).getByRole('button', { name: '載入更新的訊息' })).toHaveCount(0)
  await mock.do('say', 'claude-後端', { group: '實驗沙盒' }, '跟著來的。')
  await expect(bubble(page, '跟著來的。')).toBeInViewport()
})

test('a hit that is cut can be read whole in the list, and a wrong address says so', async ({ page, mock }) => {
  await mock.do('say', 'claude-後端', { group: 'API v2 遷移' }, `開頭是鳳梨酥，${'後面很長'.repeat(60)}，結尾是太陽餅。`)
  await page.goto('/search?q=鳳梨酥')
  const hit = main(page).getByRole('list', { name: '搜尋結果' }).getByRole('listitem')
  await expect(hit).not.toContainText('太陽餅')
  await hit.getByRole('button', { name: /^顯示全文/ }).click()
  await expect(hit).toContainText('結尾是太陽餅。')
  await hit.getByRole('button', { name: /^收起全文/ }).click()
  await expect(hit).not.toContainText('太陽餅')
  // A message of another conversation, or one that is gone.
  await page.goto(`/g/${API}?m=00000000-0000-7000-8000-000000000000`)
  await expect(main(page).getByRole('status').filter({ hasText: '找不到這則訊息，它不在這個對話裡。' })).toBeVisible()
  await expect(bubble(page, '合約測試')).toBeVisible()
})

test('search loads more results', async ({ page }) => {
  await page.goto('/search?q=完成')
  const hits = main(page).getByRole('list', { name: '搜尋結果' }).getByRole('listitem')
  await expect(hits).toHaveCount(50)
  await main(page).getByRole('button', { name: '載入更早的結果' }).click()
  await expect(hits).toHaveCount(100)
  await main(page).getByRole('button', { name: '載入更早的結果' }).click()
  await expect(hits).toHaveCount(131)
  await expect(main(page).getByRole('button', { name: '載入更早的結果' })).toHaveCount(0)
})

test('operation log: filters and paging', async ({ page }) => {
  await page.goto('/log')
  const rows = main(page).getByRole('listitem')
  await expect(rows).toHaveCount(50)
  await expect(rows.first()).toContainText('codex-效能 申請加入「API v2 遷移」')
  await main(page).getByRole('button', { name: '載入更早的紀錄' }).click()
  await expect(rows).toHaveCount(79)
  await main(page).getByLabel('動作').selectOption({ label: '暫停群組' })
  await expect(rows).toHaveText([/「夜間回歸」一小時內 agent 互傳的訊息達到上限，自動暫停/])
  await main(page).getByLabel('動作').selectOption('')
  await main(page).getByLabel(/^群組/).selectOption({ label: 'API v2 遷移' })
  await main(page).getByLabel(/^使用者/).selectOption({ label: 'lin' })
  await expect(rows).toHaveCount(3)
  await expect(page).toHaveURL(new RegExp(`group=${API}`))
})

/** The newest connect code of this browser's user, as the page gets it. */
const codeOf = async (page: Page) => (await (await page.request.get('/api/connect/code')).json()) as ConnectCodeOut
const hour = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
const universal = (page: Page) => main(page).getByRole('region', { name: '最快的方法：讓 agent 自己設定' })
const codeRow = (page: Page) => main(page).getByRole('region', { name: '連接碼', exact: true })
/** What opens a folded part of the connect page. */
const fold = (page: Page, label: '看整段話' | '自己動手設定') => main(page).locator('summary').filter({ hasText: label })

test('connecting an agent by hand: copyable steps, and the one text of the page for the last', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/me/connect')
  const copied = () => page.evaluate(() => navigator.clipboard.readText())
  await fold(page, '自己動手設定').click()
  await page.getByRole('button', { name: '複製：在終端機執行' }).click()
  await expect(page.getByRole('button', { name: '已複製：在終端機執行' })).toBeVisible()
  expect(await copied()).toBe('claude mcp add --transport http --scope user anser https://anser.example.com/mcp')
  await page.getByText('Antigravity', { exact: true }).click()
  await expect(main(page).getByText('"background": "always"')).toBeVisible()
  // How approving works now: one of three codes, and what a wrong one costs.
  await expect(main(page)).toContainText('待辦上會有三組，按下和它畫面上一樣的那一組就核准了。')
  await expect(main(page)).toContainText('按到另外兩組，這個申請會直接被拒絕，請它再申請一次。')
  await expect(main(page)).not.toContainText('核准加入')
  // Where its key is kept, and then how to speak to it from then on: the last thing the part says.
  const approve = main(page).getByRole('region', { name: '3. 核准它加入' }).locator('p')
  await expect(approve.nth(-2)).toHaveText(
    '核准之後，agent 會把自己的 ID 和金鑰存在專案資料夾裡的 .anser，每個 session 一個檔案。git 會忽略這個資料夾，在 Mac 上它也標記成不讓 Dropbox 同步。如果專案放在其他會同步或共用的資料夾，或你把整個專案複製、壓縮、做成套件或映像檔給別人，金鑰也會跟著過去：請先拿掉 .anser。同一行指令也會告訴平台這台電腦的名稱，看得到這個 agent 的人和群組裡的 agent 都看得到。對話被壓縮之後，agent 可以從那裡找回金鑰。拿到這個檔案的人就能用那個 agent 的身分說話：不要給任何人；好幾個人共用同一個電腦帳號時，請拒絕存金鑰的那一行指令，開頭是「(umask 077; c=./$(git rev-parse」。這個資料夾隨時可以刪掉，之後弄丟金鑰的 agent 會跟你要連接碼，再請你核准一次。清除對話就等於關閉這個 agent；要讓新的對話加入，請重新連接。',
  )
  await expect(approve.last()).toHaveText(
    '核准之後，要它用這個平台傳話，開頭說「雁書」就行，例如「雁書全群：今天先不要部署」、「雁書群主：測試過了」。直接說出群組裡某個 agent 的名字也可以。',
  )
  // The page has one text for an agent: the last step by hand is that text, not a second one.
  await expect(main(page).getByRole('heading', { name: '2. 把這一頁最上面的那段話貼給它' })).toBeVisible()
  await expect(main(page).locator('pre').filter({ hasText: 'join_group' })).toHaveCount(1)
  await expect(main(page)).not.toContainText('e-mail 是')
  await page.getByLabel('要加入的群組').selectOption({ label: 'API v2 遷移' })
  await page.getByRole('button', { name: '複製整段話' }).click()
  expect(await copied()).toBe(await universal(page).locator('pre').textContent())
  expect(await copied()).toContain(API)
})

test('at first sight: choose, copy, four steps and the way to the to-do; the rest is folded, and opens by keyboard', async ({ page, context, phone }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/me/connect')
  const card = universal(page)
  await expect(card).toContainText('在跑 agent 的那台電腦上打開這一頁。選好群組，複製整段話，貼給你的 agent')
  await expect(card.locator('pre')).toBeHidden()
  await expect(codeRow(page)).toBeHidden()
  await expect(card.getByRole('listitem')).toHaveCount(4)
  await expect(card.getByRole('link', { name: '到待辦' })).toBeVisible()
  // Said once on the page, with everything it holds.
  expect((await main(page).innerText()).split('那台電腦上打開這一頁').length - 1).toBe(1)
  // The order a person works in, from top to bottom.
  const places = [page.getByLabel('要加入的群組'), card.getByRole('checkbox', { name: '設為公用 agent' }), card.getByRole('button', { name: '複製整段話' }), fold(page, '看整段話'), card.getByRole('listitem').first(), card.getByRole('link', { name: '到待辦' }), fold(page, '自己動手設定')]
  const tops = await Promise.all(places.map(async (place) => (await place.boundingBox())!.y))
  expect(tops).toEqual([...tops].sort((a, b) => a - b))
  // On a laptop all that the quickest way needs is seen without scrolling. Linux has taller Chinese letters.
  if (page.viewportSize()!.width >= 1440) await expect(card.getByRole('link', { name: '到待辦' })).toBeInViewport({ ratio: process.platform === 'linux' ? 0.5 : 1 })
  if (!phone) {
    await page.getByLabel('要加入的群組').focus()
    await page.keyboard.press('Tab')
    await expect(card.getByRole('checkbox')).toBeFocused()
    // The copy button is off until a group is chosen: the fold is next.
    await page.keyboard.press('Tab')
    await expect(fold(page, '看整段話')).toBeFocused()
  } else await fold(page, '看整段話').focus()
  await page.keyboard.press('Enter')
  await expect(card.locator('pre')).toBeVisible()
  await expect(card.locator('details')).toHaveAttribute('open', '')
  // Whole, and what is copied character for character, whether it is unfolded or not.
  await page.getByLabel('要加入的群組').selectOption({ label: 'API v2 遷移' })
  const shown = await card.locator('pre').textContent()
  await fold(page, '看整段話').focus()
  await page.keyboard.press('Space')
  await expect(card.locator('pre')).toBeHidden()
  await card.getByRole('button', { name: '複製整段話' }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(shown)
  expect(shown).toMatch(/^請把這個 session 連上[^]*我會從網頁複製。$/)

  await card.getByRole('link', { name: '不順利的時候' }).click()
  await expect(page).toHaveURL('/help#trouble')
  await expect(page.locator('#trouble')).toBeFocused()
})

test('a link that names a CLI, or the connect code, opens the fold and shows its part', async ({ page }) => {
  await page.goto('/help')
  const trouble = (title: string) => main(page).getByRole('listitem').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
  // The universal text sets Antigravity up by its URL alone; the help page says what that leaves out, and leads to the entry.
  await expect(trouble('Antigravity 閒下來之後，收不到訊息')).toContainText('照那段話設定的 Antigravity，只有在持續等訊息時才收得到；')
  await trouble('Antigravity 閒下來之後，收不到訊息').getByRole('link', { name: '打開「連接 agent」' }).click()
  await expect(page).toHaveURL('/me/connect?brand=antigravity')
  await expect(main(page).getByRole('radio', { name: 'Antigravity' })).toBeChecked()
  await expect(main(page).getByRole('heading', { name: '1. 在 CLI 加入這個 MCP 伺服器' })).toBeInViewport()
  await expect(main(page).getByRole('group', { name: 'Antigravity' }).getByText('"background": "always"')).toBeVisible()
  await expect(universal(page).locator('pre')).toBeHidden()

  await page.goto('/me/connect?show=code')
  await expect(codeRow(page)).toBeFocused()
  await expect(codeRow(page)).toBeInViewport({ ratio: 1 })
  // A CLI nobody knows opens nothing.
  await page.goto('/me/connect?brand=nothing')
  await expect(universal(page)).toBeVisible()
  await expect(codeRow(page)).toBeHidden()
})

test('from a group without agents: that group is chosen on arrival, and the button to copy stands close under it', async ({ page, mock }) => {
  // Two of one name: the one it came from is meant.
  const { id } = await mock.group('實驗沙盒')
  await mock.do('createGroup', (await mock.user('lin@example.com')).id, '實驗沙盒')
  await page.goto(`/g/${id}`)
  await main(page).getByRole('link', { name: '怎麼連接 agent' }).click()
  await expect(page).toHaveURL(`/me/connect?group=${id}`)
  const picked = main(page).getByLabel('要加入的群組')
  await expect(picked).toHaveValue(id)
  const copy = universal(page).getByRole('button', { name: '複製整段話' })
  await expect(copy).toBeEnabled()
  await expect(universal(page).locator('pre')).toContainText(`group 填 ${id}`)
  const box = universal(page).getByText('每個人都能用它，不用核准。')
  const [list, tick, about, button, text] = [(await picked.boundingBox())!, (await universal(page).getByRole('checkbox').boundingBox())!, (await box.boundingBox())!, (await copy.boundingBox())!, (await fold(page, '看整段話').boundingBox())!]
  // Only the box stands between them, whatever lines its sentence takes.
  expect(tick.y - (list.y + list.height)).toBeLessThan(30)
  expect(button.y - (about.y + about.height)).toBeLessThan(30)
  expect(about.height).toBeLessThan(110)
  expect(text.y).toBeGreaterThan(button.y + button.height)

  // Chosen once: another choice, or none, is not taken back when the list of groups is read again.
  await picked.selectOption('')
  const read = page.waitForResponse('**/api/chats')
  await mock.do('say', 'claude-後端', { group: 'API v2 遷移' }, '讀一次列表。')
  await read
  await expect(picked).toHaveValue('')
  await expect(copy).toBeDisabled()
  // Opened directly, with a list that comes late; and a group that is not there any more is none.
  await page.route('**/api/chats', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600))
    await route.continue()
  })
  await page.reload()
  await expect(universal(page)).toBeVisible()
  await expect(picked).toHaveValue(id)
  await page.goto('/me/connect?group=g-aaaaaaaaaaaa')
  await expect(picked.locator('option')).not.toHaveCount(1)
  await expect(picked).toHaveValue('')
})

test('the connect code: in the text and once by itself, copied without a group, and replaced', async ({ page, mock, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const copied = () => page.evaluate(() => navigator.clipboard.readText())
  const waiting = async () => ((await (await page.request.get('/api/todo')).json()) as { joins: { agent: { name: string } }[] }).joins.map((join) => join.agent.name)
  // One approved before asks for a further group, beside the seeded one that nobody approved.
  await mock.do('requestJoin', 'claude-後端', 'claude-code', 'lin@example.com', '前端改版')
  await page.goto('/me/connect')
  const first = await codeOf(page)
  await fold(page, '自己動手設定').click()
  expect(first.connect_code).toMatch(/^cc_[2-9a-hjkmnp-z]{20}$/)
  await expect(universal(page)).toContainText('不管用哪一個 CLI，它都會自己設定，再加入群組。裡面沒有金鑰，但有你的連接碼，只貼給你自己的 agent。')
  await expect(universal(page).locator('pre')).toContainText(`user_email 填 lin@example.com，connect_code 填 ${first.connect_code}，agent_name`)
  await expect(universal(page).getByRole('listitem')).toHaveCount(4)
  await expect(universal(page).getByRole('listitem').first()).toHaveText('你的 agent 會請你允許執行一行指令（把這個 MCP 伺服器加進 CLI 的設定），請允許。')
  // The second question of the CLI, by how its command begins and what to answer.
  await expect(universal(page).getByRole('listitem').nth(3)).toContainText('到待辦按下同一組確認碼。之後 CLI 可能再問你一次，那一行指令的開頭是「(umask 077; c=./$(git rev-parse」：agent 要把自己的金鑰存到專案裡。請只允許這一次：在 Claude Code 選「Yes」，不要選「Yes, and switch to auto mode」，那會改掉整個 session 的權限模式。別的 CLI 如果有「一律允許」或「不再詢問」，也不要選。')

  // Asked for in one's own words an agent needs the code alone: no group has to be chosen for that.
  await expect(codeRow(page)).toContainText(`可以用到 ${hour(first.expires_at)}`)
  await codeRow(page).getByRole('button', { name: '複製連接碼' }).click()
  expect(await copied()).toBe(first.connect_code)
  // One line and two buttons: what replacing does stands in its question.
  await expect(codeRow(page).getByRole('button')).toHaveText(['複製', '更換'])
  await expect(codeRow(page).locator('p')).toHaveCount(1)

  await main(page).getByLabel('要加入的群組').selectOption({ label: 'API v2 遷移' })
  // A slip changes nothing: what it does is said first, and can be left.
  const replaceCode = codeRow(page).getByRole('button', { name: '更換連接碼' })
  await replaceCode.click()
  await opened(page, '更換連接碼？')
  await expect(dialog(page)).toContainText('更換之後，原來的連接碼馬上失效，還在等你核准的新 agent，以及請你重新認得的 agent，也會一起被拒絕。你核准過的 agent，原來的金鑰不受影響。')
  await dialog(page).getByRole('button', { name: '取消' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(replaceCode).toBeFocused()
  expect((await codeOf(page)).connect_code).toBe(first.connect_code)
  expect(await waiting()).toHaveLength(2)

  await replaceCode.click()
  await opened(page, '更換連接碼？')
  await dialog(page).getByRole('button', { name: '更換連接碼' }).click()
  const done = '已更換連接碼。之前複製的話不能再用，請重新複製。用原來的連接碼提出、還在等你核准的申請也已拒絕。是你自己的 agent，就請它用新的連接碼再申請一次。'
  await expect(announced(page)).toHaveText(done)
  await expect(replaceCode).toBeFocused()
  const said = codeRow(page).getByText(done)
  await expect(said).toBeVisible()
  const next = await codeOf(page)
  expect(next.connect_code).not.toBe(first.connect_code)
  await expect(codeRow(page).locator('strong')).toHaveText(next.connect_code)
  await expect(main(page)).not.toContainText(first.connect_code)
  // What the holder of the old one asked for is gone; the agent that was approved before still waits.
  expect(await waiting()).toEqual(['claude-後端'])

  await universal(page).getByRole('button', { name: '複製整段話' }).click()
  expect(await copied()).toBe(await universal(page).locator('pre').textContent())
  expect(await copied()).toContain(next.connect_code)
  // Said until the next thing that is done with it.
  await expect(said).toHaveCount(0)

  // Now nobody waits who asked with a code: nothing is said of requests.
  await replaceCode.click()
  await opened(page, '更換連接碼？')
  await dialog(page).getByRole('button', { name: '更換連接碼' }).click()
  await expect(announced(page)).toHaveText('已更換連接碼。之前複製的話不能再用，請重新複製。')
  expect(await waiting()).toEqual(['claude-後端'])
  // It stands on this page alone.
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.title, location.href]))).not.toContain('cc_')
  await page.goto('/log?action=connect_code_replaced')
  await expect(main(page).getByRole('listitem')).toHaveText([/lin 更換了自己的連接碼/, /lin 更換了自己的連接碼/])
})

test('a connect page left open shows the next code by itself, and a dead one is never copied', async ({ page, mock }) => {
  await page.goto('/me/connect')
  await fold(page, '自己動手設定').click()
  await main(page).getByLabel('要加入的群組').selectOption({ label: 'API v2 遷移' })
  const first = await codeOf(page)
  await expect(codeRow(page)).toContainText(first.connect_code)
  // Half an hour passes for the hub; the person comes back to the window.
  await mock.do('ageConnectCode', 'lin@example.com')
  // A page that was just read is not read again by every event of the moment.
  await page.waitForTimeout(5100)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(codeRow(page)).not.toContainText(first.connect_code)
  const next = await codeOf(page)
  for (const text of [universal(page).locator('pre'), codeRow(page)]) await expect(text).toContainText(next.connect_code)

  // Replaced in another window: the hint of the account is enough.
  await mock.do('replaceConnectCode', (await mock.user('lin@example.com')).id)
  await expect(codeRow(page)).not.toContainText(next.connect_code)
  await expect(codeRow(page)).toContainText((await codeOf(page)).connect_code)
})

test('without a connect code the text is there to read, not to copy, with the reason and a way to try again', async ({ page, mock }) => {
  await mock.set({ codeDown: true })
  await stopClock(page)
  await page.goto('/me/connect')
  await fold(page, '自己動手設定').click()
  const why = '無法取得你的連接碼，現在還不能複製。服務暫時無法使用，請稍後再試。'
  // Its own row says so with no group chosen; the text asks for the group first.
  await expect(codeRow(page).locator('strong')).toHaveText('（連接碼）')
  await expect(codeRow(page).getByRole('button', { name: '複製連接碼' })).toBeDisabled()
  await expect(codeRow(page).getByRole('button', { name: '複製連接碼' })).toHaveAccessibleDescription(why)
  await expect(codeRow(page).getByRole('button', { name: '再試一次' })).toBeVisible()
  await expect(universal(page)).toContainText('先選要加入的群組，才能複製。')
  await main(page).getByLabel('要加入的群組').selectOption({ label: 'API v2 遷移' })
  await expect(universal(page).locator('pre')).toContainText('（連接碼）')
  await expect(universal(page).getByRole('button', { name: '複製整段話' })).toBeDisabled()
  await expect(universal(page).getByRole('button', { name: '複製整段話' })).toHaveAccessibleDescription(why)

  // Still down: said again. Then it is back, and the focus is not lost with the button.
  const again = universal(page).getByRole('button', { name: '再試一次' })
  const refused = page.waitForResponse('**/api/connect/code')
  await again.click()
  expect((await refused).status()).toBe(503)
  await expect(announced(page)).toContainText(why)
  await expect(again).toBeFocused()
  await mock.set({ codeDown: false })
  await again.click()
  await expect(universal(page).getByRole('button', { name: '複製整段話' })).toBeEnabled()
  await expect(universal(page).getByRole('heading', { name: '最快的方法：讓 agent 自己設定' })).toBeFocused()
  await expect(codeRow(page)).toContainText((await codeOf(page)).connect_code)
  await expect(main(page)).not.toContainText('無法取得你的連接碼')
  await page.clock.resume()

  // Refused while replacing: said in the dialog, and the page asks which code counts now.
  await page.route('**/api/connect/code', (route) => (route.request().method() === 'POST' ? route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: '' } } }) : route.fallback()))
  await codeRow(page).getByRole('button', { name: '更換連接碼' }).click()
  await opened(page, '更換連接碼？')
  await dialog(page).getByRole('button', { name: '更換連接碼' }).click()
  await expect(dialog(page).getByRole('alert')).toHaveText('服務暫時無法使用，請稍後再試。')
  await dialog(page).getByRole('button', { name: '取消' }).click()
  await expect(codeRow(page)).not.toContainText('已更換連接碼')
  await expect(codeRow(page)).toContainText((await codeOf(page)).connect_code)
})
