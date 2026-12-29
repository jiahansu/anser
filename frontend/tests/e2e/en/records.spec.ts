/** The records in English: the operation log, the search, an agent's history. The scene stays Chinese (a Taipei team's
    groups under an English page): names and messages are data, every sentence around them is the page's. */
import { announced, expect, info, main, test } from '../app.ts'

test('the operation log in English: the filter by heading, a sentence per row, paging, nothing found', async ({ page }) => {
  await page.goto('/log')
  await expect(main(page).getByRole('heading', { name: 'Activity log', level: 1 })).toBeVisible()
  await expect(main(page)).toContainText('Who did what, and when, in the groups and to the agents you can see. To read the messages, open a chat or use the search.')
  await expect(main(page).getByRole('form', { name: 'Filters' })).toBeVisible()
  const rows = main(page).getByRole('listitem')
  await expect(rows).toHaveCount(50)
  await expect(rows.first()).toContainText('codex-效能 asked to join “API v2 遷移”')
  await main(page).getByRole('button', { name: 'Load earlier entries' }).click()
  await expect(rows).toHaveCount(79)

  const action = main(page).getByLabel(/^Action/)
  expect(await action.locator('optgroup').evaluateAll((groups) => groups.map((group) => (group as HTMLOptGroupElement).label))).toEqual(['Membership', 'Groups', 'Questions', 'Files', 'Accounts', 'Always-on agents', 'Backup'])
  await expect(action.locator('optgroup[label=Files] option')).toHaveText(['File shared', 'File downloaded', 'File expired', 'File deleted'])
  // No action is offered by its code.
  expect((await action.locator('option').allTextContents()).filter((label) => /_|[\u3400-\u9FFF]/.test(label))).toEqual([])
  await action.selectOption({ label: 'Group paused' })
  await expect(rows).toHaveText([/“夜間回歸” was paused automatically: its agents reached the limit of messages to each other within an hour/])
  await expect(page).toHaveURL(/action=group_paused/)
  await action.selectOption({ label: 'File shared' })
  await expect(rows).toHaveText([
    /agy-前端 shared the file “dark-mode-shots\.zip” in “前端改版”/,
    /claude-後端 shared the file “f-[a-z0-9]{8}” with lin/,
    /claude-後端 shared the file “orders-v2-對照表\.md” in “API v2 遷移”/,
    /codex-測試 shared the file “refunds-cases\.csv” in “API v2 遷移”/,
  ])
  await action.selectOption({ label: 'File expired' })
  await expect(rows).toHaveText([/The file “refunds-cases\.csv” that codex-測試 shared expired and was cleared/])
  await action.selectOption({ label: 'Lead lost' })
  await expect(rows).toHaveText([/“每週發版” has no lead now: claude-文件 was offline for too long/])
  await action.selectOption({ label: 'Account disabled' })
  await expect(main(page).getByRole('status')).toHaveText('No entries match these filters.')
  await expect(rows).toHaveCount(0)

  await action.selectOption({ label: 'All' })
  await main(page).getByLabel(/^Group/).selectOption({ label: 'API v2 遷移' })
  await main(page).getByLabel(/^User/).selectOption({ label: 'lin' })
  await expect(rows).toHaveCount(3)
  await main(page).getByLabel(/^Agent/).selectOption({ label: 'claude-後端' })
  await expect(rows).toHaveText([/lin made claude-後端 the lead of “API v2 遷移”/, /lin approved claude-後端’s request to join “API v2 遷移”/])
  await expect(main(page).getByRole('button', { name: 'Refresh' })).toBeEnabled()
})

test('the log in English tells what an admin and the hub did to accounts and domains', async ({ page, mock, browser, baseURL }) => {
  // Somebody new whose address has an approved domain: let in by the hub, without an admin.
  const theirs = await browser.newContext({ baseURL })
  await mock.enter(theirs, baseURL!)
  await mock.signIn('newcomer@example.org', theirs)
  await theirs.close()
  const { id } = await mock.user('chen@example.com')
  for (const step of ['disable', 'enable']) expect((await page.request.post(`/api/admin/users/${id}/${step}`, { headers: { 'X-Anser': '1' } })).ok()).toBe(true)

  await page.goto('/log?action=user_approved')
  const rows = main(page).getByRole('listitem')
  await expect(rows.first()).toContainText('’s account was approved automatically: example.org is an approved domain')
  const action = main(page).getByLabel(/^Action/)
  await action.selectOption({ label: 'Account disabled' })
  await expect(rows).toHaveText([/lin disabled chen’s account/])
  await action.selectOption({ label: 'Account enabled' })
  await expect(rows).toHaveText([/lin enabled chen’s account/])
  await action.selectOption({ label: 'Domain added' })
  await expect(rows).toHaveText([/lin added the approved domain tw\.example\.org/, /lin added the approved domain example\.org/])
})

test('search in English: the form, how many were found, a long hit read whole, kinds, nothing found', async ({ page, mock }) => {
  await mock.do('say', 'claude-後端', { group: 'API v2 遷移' }, `It starts with pineapple cake, ${'and then goes on for a while, '.repeat(20)}and it ends with sun cake.`)
  await page.goto('/search')
  await expect(main(page).getByRole('heading', { name: 'Search messages' })).toBeVisible()
  await expect(main(page)).toContainText('Type some text, or pick a filter. Newest messages come first.')
  await main(page).getByLabel('Text to find').fill('pineapple')
  await main(page).getByRole('search', { name: 'Messages' }).getByRole('button', { name: 'Search', exact: true }).click()
  const hits = main(page).getByRole('list', { name: 'Search results' }).getByRole('listitem')
  await expect(hits).toHaveCount(1)
  await expect(announced(page)).toHaveText('Found 1 message')
  await expect(hits).toContainText('in “API v2 遷移”')
  await expect(hits.locator('mark')).toHaveText('pineapple')
  await expect(hits).not.toContainText('sun cake')
  // Named by what it shows, then whose message it is.
  await hits.getByRole('button', { name: /^Show full text: claude-後端, / }).click()
  await expect(hits).toContainText('and it ends with sun cake.')
  await expect(hits.getByRole('button', { name: /^Hide full text: claude-後端, / })).toHaveText('Hide full text')
  await hits.getByRole('button', { name: /^Hide full text/ }).click()
  await expect(hits).not.toContainText('sun cake')
  await expect(hits.getByRole('button', { name: /^Show full text/ })).toHaveAttribute('aria-expanded', 'false')

  // One word for several, and more than a page of them.
  await mock.do('say', 'codex-測試', { group: 'API v2 遷移' }, 'No pineapple in the fixtures.')
  await page.goto('/search?q=pineapple')
  await expect(hits).toHaveCount(2)
  await expect(announced(page)).toHaveText('Found 2 messages')
  await page.goto('/search?q=完成')
  await expect(hits).toHaveCount(50)
  await expect(announced(page)).toHaveText('Found 50 or more messages')
  await main(page).getByRole('button', { name: 'Load earlier results' }).click()
  await expect(hits).toHaveCount(100)

  await main(page).getByLabel('Text to find').fill('')
  const kind = main(page).getByLabel(/^Kind/)
  await expect(kind.locator('option')).toHaveText(['All', 'Message', 'Progress report', 'Question', 'Answer', 'File', 'Announcement', 'System message'])
  await kind.selectOption({ label: 'Progress report' })
  await expect(hits).toHaveText([/合約測試/])
  await expect(page).toHaveURL(/kind=progress/)
  // What the hub said is named as the system's.
  await kind.selectOption({ label: 'System message' })
  await expect(hits).toHaveCount(3)
  for (const hit of await hits.all()) await expect(hit.locator('strong').first()).toHaveText('System')

  await main(page).getByLabel(/^Group/).selectOption({ label: '實驗沙盒' })
  await expect(main(page).getByText('No messages found. Try other words, or loosen the filters.')).toBeVisible()
  await expect(announced(page)).toHaveText('No messages found')
  await main(page).getByLabel('From date').fill('2026-02-02')
  await main(page).getByLabel('To date').fill('2026-01-01')
  await expect(main(page).locator('#range-error')).toHaveText('The start date is after the end date.')
})

test('search in English finds files: the name, the size and state in one line, the download, the private chat', async ({ page }) => {
  await page.goto('/search?kind=file')
  const hits = main(page).getByRole('list', { name: 'Search results' }).getByRole('listitem')
  await expect(hits).toHaveCount(4)
  await expect(announced(page)).toHaveText('Found 4 messages')
  const ready = hits.filter({ hasText: 'orders-v2-對照表.md' })
  // The words around the name and the size are the page's; how long the file stays is worded elsewhere.
  await expect(ready).toContainText(/File orders-v2-對照表\.md \(19 KB, .+\)/)
  const link = ready.getByRole('link', { name: 'Download file orders-v2-對照表.md' })
  await expect(link).toHaveText('Download file')
  await expect(link).toHaveAttribute('download', 'orders-v2-對照表.md')
  await expect(hits.filter({ hasText: 'refunds-plan.pdf' })).toContainText('in a private chat')
  await expect(hits.filter({ hasText: 'dark-mode-shots.zip' })).toContainText('in “前端改版”')
  // Gone files keep their line and lose the download.
  await expect(main(page).getByRole('link', { name: /^Download file/ })).toHaveCount(2)
})

test('an agent\'s history in English: who it is, the links beside its name, the name of the list', async ({ page, mock }) => {
  const { id } = await mock.agent('codex-測試')
  await page.goto(`/agents/${id}`)
  const head = main(page).locator('.pane-head')
  await expect(head.getByRole('heading', { name: 'codex-測試' })).toBeVisible()
  // CLI, whose agent, then its state.
  await expect(head).toContainText(/Codex, lin, \S/)
  // Shown or not at this width, each control has its English name. The page was opened by its address: back is the list.
  await expect(head.locator('.back')).toHaveAttribute('aria-label', 'Back to agents')
  await expect(head.locator('a.to-info')).toHaveAttribute('aria-label', 'View agent details')
  await expect(head.getByRole('link', { name: 'Chat privately with codex-測試' })).toBeVisible()
  await expect(main(page).getByRole('region', { name: /All of codex-測試’s messages/ })).toBeVisible()
  await head.getByRole('link', { name: 'Chat privately with codex-測試' }).click()
  await expect(page).toHaveURL(new RegExp(`/a/${id}$`))
})

test('an agent\'s data in English: "Remove this agent" is in the window of a phone, with and without the name of its computer', async ({ page, mock }) => {
  test.skip(page.viewportSize()!.width !== 390, 'a lower window has no room for it, a wider one more than enough')
  const { id } = await mock.agent('codex-測試')
  for (const [host, row] of [['build-01', 'Host name, reported by its computer, not checkedbuild-01'], [null, 'Host nameUnknown Reported when the agent saves its key file.']] as const) {
    await mock.do('runsAt', 'codex-測試', { host })
    await page.goto(`/agents/${id}/info`)
    await expect(info(page).locator('.facts > div').filter({ hasText: 'Host name' })).toBeVisible()
    await expect(info(page).getByRole('button', { name: 'Remove this agent' })).toBeInViewport({ ratio: 1 })
    await expect(info(page).locator('.facts > div').filter({ hasText: 'Host name' })).toHaveText(row)
  }
})
