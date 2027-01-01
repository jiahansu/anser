import type { Page } from '@playwright/test'
import { announced, API, atRest, bubble, deaf, dialog, expect, info, list, main, test, type Mock } from './app.ts'
import { askOne } from './screens/g6.ts'

const card = (page: Parameters<typeof main>[0], title: string) => main(page).getByRole('region', { name: title, exact: true })
/** The three code buttons of one request: a group named by its question, which says whose codes they are and what a tap does. */
const codes = (page: Page, agent: string) => card(page, '等你核准').getByRole('group', { name: new RegExp(`^${agent} 的畫面上是哪一組確認碼？`) })
const pending = async (page: Page) => ((await (await page.request.get('/api/todo')).json()) as { joins: { id: string; codes: string[]; agent: { name: string } }[] }).joins
/** One of the two codes of a request that are not the agent's. */
const decoy = async (page: Page, agent: string, real: string) => (await pending(page)).find((join) => join.agent.name === agent)!.codes.find((code) => code !== real)!
const members = async (mock: Mock) => (await mock.group('API v2 遷移')).member_count
/** Said once an agent got a new key: its terminal may ask whether it may save it. */
const SAVE = '現在看一下它的終端機：它可能會問你一次，能不能把金鑰存到專案的資料夾。請只允許這一次：在 Claude Code 選「Yes」，不要選換成 auto mode 的那一項。你在那裡回答之前，它可能不會回應訊息。你拒絕的話，請叫它繼續等訊息。'

test('the number on the tab stands on one line, whole, with two and with three digits', async ({ page, mock }) => {
  await page.goto('/todo')
  const badge = page.getByRole('navigation', { name: '主選單' }).locator('.badge')
  await expect(badge).toHaveText('7')
  const room = await badge.evaluate((el) => el.clientHeight)
  /** The lines its digits stand on. */
  const lines = () => badge.evaluate((el) => {
    const digits = document.createRange()
    digits.selectNodeContents(el)
    return new Set([...digits.getClientRects()].map(({ top }) => Math.round(top))).size
  })
  for (const [count, more] of [['12', 5], ['100', 88]] as const) {
    for (let n = 0; n < more; n++) await askOne(mock, `第 ${n + 1} 件`, { template: 'yes_no' })
    await expect(badge).toHaveText(count)
    expect([await lines(), await badge.evaluate((el) => el.clientHeight)], count).toEqual([1, room])
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
    expect(await lines(), `${count} at 200% text`).toBe(1)
    await page.evaluate(() => (document.documentElement.style.fontSize = ''))
  }
  // The tab beside it is the current one: it paints over nothing of the number, and no edge cuts it.
  await page.getByRole('navigation', { name: '主選單' }).getByRole('link', { name: 'Agents' }).click()
  await expect(page).toHaveURL(/\/agents/)
  const seen = () => badge.evaluate((el) => {
    const [own, rail] = [el.getBoundingClientRect(), el.closest('nav')!.getBoundingClientRect()]
    return [document.elementFromPoint(own.right - 3, own.top + own.height / 2) === el, own.right <= rail.right]
  })
  expect(await seen()).toEqual([true, true])
})

test('approves a join with one tap on the code the terminal shows', async ({ page, mock, phone }) => {
  await page.goto('/todo')
  await expect(info(page)).toHaveCount(0)
  await expect(main(page)).toContainText('7 件事等你處理')
  const joins = card(page, '等你核准')
  // What the hub knows, apart from what the requester claims.
  const known = joins.getByRole('list', { name: '系統知道的事' })
  await expect(known).toContainText(/1 分鐘前提出，2\d 分鐘後失效。/)
  await expect(known).toContainText('和你這個瀏覽器在同一個網路。')
  await expect(known).toContainText('你沒有核准過這個 agent。請確認是你剛剛叫它加入的。')
  await expect(known).not.toContainText('注意')

  // Three codes, each a button whose whole name is its code; nothing on the page says which one is the agent's.
  const three = codes(page, 'codex-效能')
  await expect(three).toHaveAccessibleName('codex-效能 的畫面上是哪一組確認碼？按下那一組，就核准它加入。')
  await expect(three).toHaveAccessibleDescription('只有一組是它的。按到另外兩組，這個申請會直接被拒絕。')
  await expect(three.getByRole('button')).toHaveText(['R4W-9XD', 'K7P-42M', 'H3N-6TQ'])
  for (const code of ['R4W-9XD', 'K7P-42M', 'H3N-6TQ']) await expect(three.getByRole('button', { name: code, exact: true })).toHaveAccessibleName(code)
  // No approve button beside them: the tap on the right code is the approval.
  await expect(joins.getByRole('button', { name: /核准/ })).toHaveCount(0)
  // The order belongs to the request: a second look shows the same one.
  await page.reload()
  await expect(three.getByRole('button')).toHaveText(['R4W-9XD', 'K7P-42M', 'H3N-6TQ'])

  await three.getByRole('button', { name: 'K7P-42M' }).click()
  await expect(joins.getByRole('status')).toHaveText(`codex-效能 已加入「API v2 遷移」。${SAVE}`)
  await expect(main(page)).toContainText('6 件事等你處理')
  expect(await members(mock)).toBe(5)

  await mock.do('requestJoin', 'gemini-文件', 'gemini', 'lin@example.com', null, '文件整理')
  await expect(joins).toContainText('Gemini CLI，想建立並加入「文件整理」')
  await expect(codes(page, 'gemini-文件')).toHaveAccessibleName(/按下那一組，就核准它建立群組並加入。$/)
  await expect(codes(page, 'gemini-文件').getByRole('button')).toHaveCount(3)
  await expect(announced(page)).toHaveText('待辦增加為 7 件')
  await expect(joins).toContainText('三組都不是它畫面上的，或不是你叫它做的，就按拒絕。')
  // The card says nothing about connect codes: what is decided here is whose the three codes are.
  await expect(joins).not.toContainText('連接碼')
  await joins.getByRole('button', { name: '拒絕 gemini-文件' }).click()
  await expect(joins.getByRole('status')).toHaveText('已拒絕 gemini-文件 的申請。')
  await expect(joins).toContainText('不是你叫它加入的？那就是有人拿到了你的連接碼：請更換連接碼。')
  if (phone) await page.getByRole('navigation', { name: '主選單' }).getByRole('link', { name: '對話' }).click()
  await expect(list(page).getByText('文件整理')).toHaveCount(0)
})

test('a tap on another code rejects the request, says why, and lets nobody in', async ({ page, mock }) => {
  await page.goto('/todo')
  const joins = card(page, '等你核准')
  await codes(page, 'codex-效能').getByRole('button', { name: 'R4W-9XD' }).click()

  const notice = joins.getByRole('alert')
  await expect(notice).toContainText('這個申請已經被拒絕。你按的 R4W-9XD 不是 codex-效能 畫面上的確認碼，所以它沒有加入。')
  await expect(notice).toContainText('如果這是你的 agent，請它再申請一次，然後按它畫面上顯示的那一組。不是你叫它加入的？那就是有人拿到了你的連接碼：請更換連接碼。')
  // It still does not say which one would have been right.
  await expect(notice).not.toContainText('K7P-42M')
  await expect(notice).toBeFocused()
  await expect(codes(page, 'codex-效能')).toHaveCount(0)
  await expect(main(page)).toContainText('6 件事等你處理')
  expect([await members(mock), await pending(page)]).toEqual([4, []])

  // It stays until it was read, also when the list is fetched again.
  await mock.do('setPresence', 'claude-後端', 'idle')
  await expect(notice).toBeVisible()
  await notice.getByRole('button', { name: '知道了' }).click()
  await expect(notice).toHaveCount(0)
  await expect(main(page).getByRole('heading', { name: '待辦' })).toBeFocused()

  // The agent may ask again, and the right tap then lets it in.
  await mock.do('requestJoin', 'codex-效能', 'codex', 'lin@example.com', 'API v2 遷移', '', 'T5V-8KD')
  await codes(page, 'codex-效能').getByRole('button', { name: 'T5V-8KD' }).click()
  await expect(joins.getByRole('status')).toHaveText(`codex-效能 已加入「API v2 遷移」。${SAVE}`)
  expect(await members(mock)).toBe(5)

  await page.goto('/log?action=join_rejected')
  await expect(main(page)).toContainText('lin 按了不是 codex-效能 畫面上的確認碼，加入「API v2 遷移」的申請因此被拒絕')
})

test('a request of a stranger leads to where the connect code is replaced, after the decision and not after others', async ({ page, mock }) => {
  await mock.do('requestJoin', 'claude-後端', 'claude-code', 'lin@example.com', '前端改版', '', 'B2B-2B2')
  await mock.do('requestJoin', 'codex-陌生', 'codex', 'lin@example.com', 'API v2 遷移', '', 'R4T-9WX', false)
  await page.goto('/todo')
  const joins = card(page, '等你核准')
  const stranger = joins.getByText('不是你叫它加入的？')
  await joins.getByRole('button', { name: '拒絕 codex-陌生' }).click()
  await expect(joins.getByRole('status')).toHaveText('已拒絕 codex-陌生 的申請。')
  await expect(stranger).toBeVisible()
  // A link inside a sentence is a whole target and leaves the lines where they are.
  const [lines, height] = await stranger.evaluate((el) => {
    const text = document.createRange()
    text.selectNodeContents(el)
    // One box per piece of a line, the link's with its padding: a line is where they have their middle.
    const middles = new Set([...text.getClientRects()].map(({ top, bottom }) => Math.round((top + bottom) / 8)))
    return [middles.size, el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)] as const
  })
  expect(Math.abs(lines - height), `${lines} lines, as high as ${height}`).toBeLessThan(0.1)
  expect((await stranger.getByRole('link').boundingBox())!.height).toBeGreaterThanOrEqual(43.9)
  // Gone with the next action; an agent approved before needed no code to ask.
  await joins.getByRole('button', { name: '拒絕 claude-後端' }).click()
  await expect(joins.getByRole('status')).toHaveText('已拒絕 claude-後端 的申請。')
  await expect(stranger).toHaveCount(0)

  await codes(page, 'codex-效能').getByRole('button', { name: 'R4W-9XD' }).click()
  await joins.getByRole('alert').getByRole('link', { name: '更換連接碼' }).click()
  await expect(page).toHaveURL('/me/connect?show=code')
  const row = main(page).getByRole('region', { name: '連接碼', exact: true })
  await expect(row).toBeFocused()
  await expect(row).toBeInViewport({ ratio: 1 })
  await expect(row.getByRole('button', { name: '更換連接碼' })).toBeInViewport({ ratio: 1 })
})

test('the codes work from the keyboard, and the focus is never lost', async ({ page, mock }) => {
  await mock.do('requestRecognise', 'claude-後端', 'M3N-7QP')
  await page.goto('/todo')
  const joins = card(page, '等你核准')
  const first = codes(page, 'codex-效能').getByRole('button').first()
  await first.focus()
  // Three stops in the order shown, then the way out.
  for (const name of ['K7P-42M', 'H3N-6TQ', '拒絕 codex-效能']) {
    await page.keyboard.press('Tab')
    await expect(joins.getByRole('button', { name, exact: true })).toBeFocused()
  }
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(codes(page, 'codex-效能').getByRole('button', { name: 'K7P-42M' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(joins.getByRole('status')).toHaveText(`codex-效能 已加入「API v2 遷移」。${SAVE}`)
  // The pressed button is gone with its card: the heading of the list takes over.
  await expect(joins.getByRole('heading', { name: '等你核准' })).toBeFocused()

  // Space on a wrong one: the notice takes the focus, and its button gives it on.
  const wrong = await decoy(page, 'claude-後端', 'M3N-7QP')
  await codes(page, 'claude-後端').getByRole('button', { name: wrong }).focus()
  await page.keyboard.press('Space')
  await expect(joins.getByRole('alert')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(joins.getByRole('button', { name: '知道了：claude-後端 的申請已經被拒絕' })).toBeFocused()
  await page.keyboard.press('Enter')
  // Nothing is left in this list: the page itself takes over.
  await expect(main(page).getByRole('heading', { name: '待辦' })).toBeFocused()
})

test('a join card warns about another network, several requests for one group, and knows an agent approved before', async ({ page, mock }) => {
  // An outsider who knows the address, the e-mail and the group asks under a familiar name, from somewhere else.
  await mock.do('requestJoin', 'codex-效能-2', 'codex', 'lin@example.com', 'API v2 遷移', '', 'R4T-9WX', false)
  // An agent that is already in another group asks for one more.
  await mock.do('requestJoin', 'claude-後端', 'claude-code', 'lin@example.com', '前端改版', '', 'B2B-2B2', null)
  await page.goto('/todo')
  const joins = card(page, '等你核准')
  const item = (code: string) => joins.locator('.item').filter({ hasText: code })

  await expect(item('R4T-9WX')).toContainText('注意：來自不同的網路。如果你的 agent 和這個瀏覽器在同一台電腦或同一個辦公室，這個申請可能不是你的。')
  for (const code of ['R4T-9WX', 'K7P-42M']) await expect(item(code)).toContainText('注意：同一個目標還有 1 個申請在等你。你的 agent 畫面上的確認碼只會出現在其中一個申請裡，請在那一個上面按。')
  // Each request has codes of its own: the code on the terminal is on one card only.
  const all = (await pending(page)).flatMap((join) => join.codes)
  expect(new Set(all).size).toBe(9)
  await expect(item('K7P-42M')).toContainText('和你這個瀏覽器在同一個網路。')

  await expect(item('B2B-2B2')).toContainText('你以前核准過這個 agent。')
  await expect(item('B2B-2B2')).toContainText('無法比對它和你這個瀏覽器是不是在同一個網路。')
  await expect(item('B2B-2B2')).not.toContainText('注意')

  // Rejecting the stranger takes the warning off the real one.
  await joins.getByRole('button', { name: '拒絕 codex-效能-2' }).click()
  await expect(item('K7P-42M')).not.toContainText('注意')

  // One approved before keeps the key it has: nothing to look for in its terminal.
  await codes(page, 'claude-後端').getByRole('button', { name: 'B2B-2B2' }).click()
  await expect(joins.getByRole('status')).toHaveText('claude-後端 已加入「前端改版」。')
})

test('an agent that lost its key is recognised again only by its user', async ({ page, mock }) => {
  await mock.do('requestRecognise', 'claude-後端', 'M3N-7QP')
  await page.goto('/todo')
  const joins = card(page, '等你核准')
  const item = joins.locator('.item[data-kind=recognise]')
  await expect(item).toContainText('Claude Code，想重新確認身分')
  await expect(item).toContainText('它說弄丟了自己的金鑰，例如對話被壓縮。')
  await expect(item).toContainText('不是你叫它這麼做的，就按拒絕')
  await expect(item).not.toContainText('你沒有核准過')
  await expect(codes(page, 'claude-後端')).toHaveAccessibleName('claude-後端 的畫面上是哪一組確認碼？按下那一組，就核准它重新確認身分。')
  await codes(page, 'claude-後端').getByRole('button', { name: 'M3N-7QP' }).click()
  await expect(joins.getByRole('status')).toHaveText(`claude-後端 已重新確認身分，舊的金鑰失效了。${SAVE}`)
  await expect(item).toHaveCount(0)
  // It stays what it was: same agent, same groups.
  expect((await mock.agent('claude-後端')).groups.map((group) => group.name)).toEqual(['API v2 遷移', '每週發版'])
  await page.goto('/log?action=recognised')
  await expect(main(page)).toContainText('lin 核准 claude-後端 重新確認身分，舊的金鑰失效')
})

test('a wrong code on a "recognise again" request changes nothing', async ({ page, mock }) => {
  await mock.do('requestRecognise', 'claude-後端', 'M3N-7QP')
  await page.goto('/todo')
  await codes(page, 'claude-後端').getByRole('button', { name: await decoy(page, 'claude-後端', 'M3N-7QP') }).click()
  const notice = card(page, '等你核准').getByRole('alert')
  await expect(notice).toContainText('不是 claude-後端 畫面上的確認碼，所以它沒有拿到新的金鑰，什麼都沒有改變。')
  // That only a holder of the connect code can have asked is not said here: open (doc/decisions.md).
  await expect(notice).toContainText('請它再申請一次，然後按它畫面上顯示的那一組。不是你的 agent，就不用再做什麼。')
  await expect(notice.getByRole('link')).toHaveCount(0)
  expect((await mock.agent('claude-後端')).groups.map((group) => group.name)).toEqual(['API v2 遷移', '每週發版'])
  // The other request on the page is untouched.
  await expect(codes(page, 'codex-效能').getByRole('button')).toHaveCount(3)
  await page.goto('/log?action=join_rejected')
  await expect(main(page)).toContainText('lin 按了不是 claude-後端 畫面上的確認碼，重新確認身分的申請因此被拒絕')
})

test.describe('an agent that wants to bring in others', () => {
  const WHY = '補測試和改說明文件可以同時做。'
  const ask = (mock: Mock, names = ['測試', '說明文件'], running: string[] = []) => mock.do('askToInvite', 'codex-測試', 'API v2 遷移', names, WHY, running)
  const invites = (page: Page) => card(page, '等你核准').locator('.item[data-kind=invites]')
  /** Agreed to, or over: nothing there waits for the user. */
  const coming = (page: Page) => card(page, '帶進來的 agent')

  test('one press agrees to all of them; the card then says who came, and goes with the last one', async ({ page, mock }) => {
    await page.goto('/todo')
    await expect(main(page)).toContainText('7 件事等你處理')
    await ask(mock)
    await expect(main(page)).toContainText('8 件事等你處理')
    const item = invites(page)
    await expect(item).toContainText('Codex，想帶 2 個 agent 進「API v2 遷移」')
    await expect(item.getByRole('list', { name: '會用 tmux 新開的' }).getByRole('listitem')).toHaveText(['測試', '說明文件'])
    await expect(item).toContainText(WHY)
    await expect(item.getByRole('list', { name: '系統知道的事' })).toContainText(/1 分鐘前提出，2\d 分鐘後失效。/)
    await expect(item).toContainText(/同意後，它們直接加入群組。新的會開在 .+ 上。/)
    await expect(item).not.toContainText('已開啟的')

    // Decided for: words, no signs. It no longer counts and says what is left to do.
    await expect(item.getByRole('button')).toHaveText(['拒絕', '同意'])
    await item.getByRole('button', { name: '同意 codex-測試 帶進 agent' }).click()
    await expect(item).toHaveCount(0)
    const agreed = coming(page).locator('.item')
    await expect(agreed).toBeFocused()
    await expect(agreed).toContainText('還沒有加入，還剩 15 分鐘。')
    await expect(agreed).toContainText('新的終端機問你權限時，請你自己回答。codex-測試 會告訴你怎麼打開它們。')
    await expect(agreed).not.toContainText(WHY)
    await expect(agreed.getByRole('button')).toHaveText(['收回'])
    await expect(main(page)).toContainText('7 件事等你處理')

    await mock.do('comeInvited', '測試')
    await expect(agreed).toContainText('2 個裡加入了 1 個，還剩 15 分鐘。')
    await expect(agreed.getByRole('listitem')).toHaveText(['測試已加入', '說明文件'])
    await mock.do('comeInvited', '說明文件')
    await expect(agreed).toHaveCount(0)
    await expect(coming(page).getByRole('status')).toHaveText('測試、說明文件 已加入「API v2 遷移」。')
  })

  test('one that is open already: told apart before the press, its line to copy after it, for as long as it is good', async ({ page, mock }) => {
    await ask(mock, ['測試'], ['月結', '周邊'])
    await page.goto('/todo')
    const item = invites(page)
    await expect(item.getByRole('list', { name: '已開啟的' }).getByRole('listitem')).toHaveText(['月結', '周邊'])
    await expect(item.getByRole('list', { name: '會用 tmux 新開的' }).getByRole('listitem')).toHaveText(['測試'])
    await expect(item.getByRole('button')).toHaveText(['拒絕', '同意'])
    await item.getByRole('button', { name: /^同意/ }).click()
    const agreed = coming(page).locator('.item')
    await expect(agreed).toContainText('codex-測試 會傳給那個對話；傳不到時，按「複製」貼過去。')
    await expect(agreed.getByRole('button')).toHaveText(['複製', '複製', '收回'])
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => void (document.title = text) } }))
    await agreed.getByRole('button', { name: '複製給「周邊」的那一行' }).click()
    await expect(page).toHaveTitle(/agent_name 周邊, connect_code ic_/)
    await expect(agreed.getByRole('button', { name: '已複製給「周邊」的那一行' })).toBeVisible()

    await mock.do('comeInvited', '周邊')
    await expect(agreed.getByRole('list', { name: '已開啟的' }).getByRole('listitem')).toContainText(['月結', '周邊已加入'])
    await expect(agreed.getByRole('button', { name: /^複製/ })).toHaveCount(1)
    // The button just pressed is gone with it.
    await expect(agreed).toBeFocused()
    await mock.do('comeInvited', '測試')
    await expect(agreed).not.toContainText('新的終端機')
    await mock.do('stopInvites', 'codex-測試', 'expired')
    await expect(coming(page).getByRole('alert')).toContainText('時間到了，月結 沒有加入。')
    await expect(coming(page).getByRole('button')).toHaveText(['知道了'])
  })

  test('a line that did not come is asked for again; alone, one that is open opens nothing', async ({ page, mock }) => {
    const id = await ask(mock, [], ['月結'])
    await page.goto('/todo')
    await expect(invites(page)).toContainText('同意後，它們直接加入群組。')
    await expect(invites(page)).not.toContainText('tmux')
    await expect(invites(page)).not.toContainText('開在')
    await page.route('**/lines/*', (route) => route.abort())
    await invites(page).getByRole('button', { name: /^同意/ }).click()
    const copy = coming(page).getByRole('button', { name: '複製給「月結」的那一行' })
    await expect(coming(page).getByRole('alert')).toHaveText('連不上伺服器，請檢查網路後再試一次。')
    await expect(copy).toHaveCount(0)
    const again = coming(page).getByRole('button', { name: '再試一次' })
    await again.focus()
    await again.press('Enter')
    await expect(again).toBeFocused()
    await page.unroute('**/lines/*')
    await again.press('Enter')
    await expect(copy).toBeEnabled()
    await expect(coming(page).getByRole('alert')).toHaveCount(0)
    await expect(coming(page).locator('.item')).toBeFocused()
    expect(JSON.stringify(await (await mock.get('/api/todo')).json())).toContain(id)
    expect(JSON.stringify(await (await mock.get('/api/todo')).json())).not.toContain('ic_')
    // All have come: with the card goes the button that had the focus.
    await copy.focus()
    await mock.do('comeInvited', '月結')
    await expect(copy).toHaveCount(0)
    await expect(main(page).getByRole('heading', { level: 2 })).toBeFocused()
  })

  test('refused, or taken back while one has come: the rest cannot come', async ({ page, mock }) => {
    await ask(mock)
    await page.goto('/todo')
    const status = card(page, '等你核准').getByRole('status')
    await invites(page).getByRole('button', { name: '拒絕 codex-測試 帶進 agent' }).click()
    await expect(invites(page)).toHaveCount(0)
    await expect(status).toHaveText('已拒絕 codex-測試 的要求。')

    await ask(mock)
    await invites(page).getByRole('button', { name: '同意 codex-測試 帶進 agent' }).click()
    await expect(status).toHaveCount(0)
    await mock.do('comeInvited', '測試')
    await coming(page).getByRole('button', { name: '收回：還沒加入的不能再加入（codex-測試）' }).click()
    await expect(coming(page).locator('.item')).toHaveCount(0)
    await expect(coming(page).getByRole('status')).toHaveText('已收回，還沒加入的不能再加入。')
    // Both are in the log.
    await page.goto('/log')
    await expect(main(page)).toContainText('lin 收回同意，說明文件 不能再加入「API v2 遷移」')
    await expect(main(page)).toContainText('lin 拒絕 codex-測試 帶 測試, 說明文件 進「API v2 遷移」')
  })

  test('one that ends while the page shows it says why, until it is read', async ({ page, mock }) => {
    await ask(mock)
    await page.goto('/todo')
    await expect(invites(page)).toHaveCount(1)
    await mock.do('stopInvites', 'codex-測試', 'expired')
    const said = coming(page).getByRole('alert')
    await expect(said).toContainText('這個要求放太久，已失效。還需要的話，請 codex-測試 再問一次。')
    await said.getByRole('button', { name: '知道了：codex-測試 的要求已結束' }).click()
    await expect(said).toHaveCount(0)
    await expect(coming(page)).toHaveCount(0)
    await expect(main(page).getByRole('heading', { name: '待辦' })).toBeFocused()

    await ask(mock)
    await invites(page).getByRole('button', { name: /^同意/ }).click()
    await expect(coming(page)).toContainText('還沒有加入')
    await mock.do('comeInvited', '測試')
    await expect(coming(page)).toContainText('2 個裡加入了 1 個')
    await mock.do('stopInvites', 'codex-測試', 'expired')
    await expect(said).toContainText('時間到了，說明文件 沒有加入。')
    await page.reload()
    await expect(codes(page, 'codex-效能')).toBeVisible()
    await expect(said).toHaveCount(0)
  })

  test('ended elsewhere before the press: the page says so', async ({ page, mock }) => {
    const id = await ask(mock)
    await deaf(page)
    await page.goto('/todo')
    await expect(invites(page)).toHaveCount(1)
    await atRest(page)
    await mock.do('decideInvite', (await mock.user('lin@example.com')).id, id, 'reject')
    await invites(page).getByRole('button', { name: /^同意/ }).click()
    await expect(invites(page)).toHaveCount(0)
    await expect(card(page, '等你核准').getByRole('status')).toHaveText('這個申請已經拒絕過了。')
  })

  test('the group and the details of the new agent say who brought it in', async ({ page, mock }) => {
    const id = await ask(mock, ['測試'])
    await mock.do('decideInvite', (await mock.user('lin@example.com')).id, id, 'approve')
    await mock.do('comeInvited', '測試')
    await page.goto(`/g/${(await mock.group('API v2 遷移')).id}`)
    await expect(main(page)).toContainText('codex-測試 把 測試 帶進「API v2 遷移」（lin 同意）。')
    await page.goto(`/agents/${(await mock.agent('測試')).id}/info`)
    await expect(info(page)).toContainText('帶它進來的 agent')
    await info(page).getByRole('link', { name: 'codex-測試', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/agents/${(await mock.agent('codex-測試')).id}`))
  })
})

test('a join somebody else settled first is explained', async ({ page, mock }) => {
  await deaf(page)
  await page.goto('/todo')
  const joins = card(page, '等你核准')
  await expect(joins).toContainText('K7P-42M')
  await atRest(page)
  const id = (await pending(page))[0]!.id
  await mock.do('decideJoin', (await mock.user('lin@example.com')).id, id, false)
  await joins.getByRole('button', { name: 'K7P-42M' }).click()
  await expect(page.getByRole('button', { name: 'K7P-42M' })).toHaveCount(0)
  await expect(joins.getByRole('status')).toHaveText('這個申請已經拒絕過了。')
  // Not a wrong tap: no rejection is claimed.
  await expect(joins.getByRole('alert')).toHaveCount(0)
})

test('approves and rejects accounts', async ({ page, mock }) => {
  await page.goto('/todo')
  const users = card(page, '等你核准的帳號')
  await users.getByRole('button', { name: '拒絕帳號 wang@example.com' }).click()
  await expect(users.getByRole('status')).toContainText('已拒絕 wang@example.com')
  expect((await mock.user('wang@example.com')).status).toBe('rejected')
})

test('kicks an own offline agent from the chosen groups, and never reports a kick that did not happen', async ({ page, mock }) => {
  await page.goto('/todo')
  const offline = card(page, '你的離線 agent')
  await offline.getByRole('button', { name: '把 claude-文件 踢出' }).click()
  // Nothing ticked: nothing to do, and no "done".
  await dialog(page).getByLabel('每週發版').uncheck()
  await dialog(page).getByLabel('API v2 遷移').uncheck()
  await expect(dialog(page).getByRole('button', { name: '踢出' })).toBeDisabled()
  await expect(dialog(page).getByRole('status')).toHaveText('請至少選一個群組。')
  expect((await mock.agent('claude-文件')).groups).toHaveLength(2)

  await dialog(page).getByLabel('API v2 遷移').check()
  await dialog(page).getByRole('button', { name: '踢出' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('ion-toast')).toContainText('已把 claude-文件 踢出「API v2 遷移」')
  expect((await mock.agent('claude-文件')).groups.map((group) => group.name)).toEqual(['每週發版'])
  // The button that was pressed is still there, or its heading takes the focus: never the empty page.
  await expect(offline.getByRole('heading')).toBeFocused()
})

test('removes an own agent for good: every group at once', async ({ page, mock }) => {
  await page.goto('/todo')
  const offline = card(page, '你的離線 agent')
  await offline.getByRole('button', { name: '移除 claude-文件' }).click()
  await expect(dialog(page)).toContainText('它會馬上離開所有群組，金鑰也立刻失效')
  await expect(dialog(page)).toContainText('核准後，它會回到原來的私訊，但不會回到原來的群組。')
  await dialog(page).getByRole('button', { name: '移除', exact: true }).click()
  await expect(offline).not.toContainText('claude-文件')
  await expect(offline.getByRole('status')).toHaveText('已移除。')
  await expect(offline.getByRole('heading')).toBeFocused()
  const all = (await (await page.request.get('/api/agents?ended=true')).json()) as { items: { name: string; ended: boolean; groups: unknown[] }[] }
  expect(all.items.find((agent) => agent.name === 'claude-文件')).toMatchObject({ ended: true, groups: [] })
  expect(await mock.agent('claude-文件')).toBeUndefined()
})

test('removing one whose conversation the hub does not know cannot be undone, and says so', async ({ page, mock }) => {
  await mock.do('runsAt', 'claude-文件', { linked: false })
  await page.goto('/todo')
  await card(page, '你的離線 agent').getByRole('button', { name: '移除 claude-文件' }).click()
  await expect(dialog(page)).toContainText('這不能復原。同一個 session 要再用，必須重新申請加入，由你重新核准。')
  await expect(dialog(page)).not.toContainText('原來的私訊')
})

test('a removed agent asks to come back: the card says so, and its private chat goes on', async ({ page, mock }) => {
  const { id } = await mock.agent('claude-文件')
  await mock.do('removeAgent', (await mock.agent('claude-文件')).owner.id, id)
  await page.goto(`/a/${id}`)
  await expect(main(page)).toContainText('claude-文件 已經不在任何群組。')
  await mock.do('requestReturn', 'claude-文件', 'API v2 遷移', 'B2B-2B2')
  await page.goto('/todo')
  const known = main(page).locator('.item[data-kind=join]').filter({ hasText: 'claude-文件' }).getByRole('list', { name: '系統知道的事' })
  await expect(known).toContainText('這個 agent 之前被移除過。核准後，它會回到原來的私訊。')
  await expect(known).not.toContainText('核准過這個 agent')
  await codes(page, 'claude-文件').getByRole('button', { name: 'B2B-2B2' }).click()
  await expect(card(page, '等你核准').getByRole('status')).toHaveText(`claude-文件 已加入「API v2 遷移」。${SAVE}`)
  await page.goto(`/a/${id}`)
  await expect(main(page)).not.toContainText('已經不在任何群組')
  await main(page).getByRole('textbox').fill('歡迎回來')
  await main(page).getByRole('button', { name: '傳送' }).click()
  await expect(bubble(page, '歡迎回來')).toBeVisible()
  await page.goto(`/log?agent=${id}`)
  await expect(main(page)).toContainText('lin 重新核准之前移除的 claude-文件：回到原來的私訊，換新的金鑰')
})

test.describe('the to-do is one\'s own', () => {
  test.use({ me: 'chen@example.com' })

  test('other people\'s offline agents are a number, not rows with a kick button', async ({ page, mock }) => {
    await page.goto('/todo')
    const offline = card(page, '你的離線 agent')
    // chen's own, offline for 50 minutes; lin's two are only counted.
    await expect(offline).toContainText('cursor-樣式')
    await expect(offline).toContainText('離線 50 分鐘')
    for (const theirs of ['claude-文件', 'agy-抽檢']) await expect(offline).not.toContainText(theirs)
    await expect(main(page)).toContainText('另外有 2 個不是你的 agent 離線，不算在你的待辦裡。')
    await expect(main(page)).toContainText('1 件事等你處理')

    // A colleague's agent works for an hour without a call: no row here, no new count, nothing read out.
    await mock.do('setPresence', 'codex-測試', 'offline', 61)
    await expect(main(page)).toContainText('另外有 3 個不是你的 agent 離線')
    await expect(main(page)).toContainText('1 件事等你處理')
    await expect(page).toHaveTitle(/^\(1\) /)
    await expect(announced(page)).toHaveText('')

    await main(page).getByRole('link', { name: '到 Agents 看離線的' }).click()
    await expect(page).toHaveURL(/\/agents\?presence=offline$/)
    await expect(list(page).getByLabel('狀態')).toHaveValue('offline')
    await expect(list(page).getByRole('link', { name: /codex-測試/ })).toBeVisible()
    await expect(list(page).getByRole('link', { name: /claude-後端/ })).toHaveCount(0)
  })

  test('an agent that is busy and not waiting is not offline', async ({ page, mock }) => {
    // Four minutes without a call, in the middle of a build.
    await mock.do('setPresence', 'opencode-重構', 'idle', 4)
    await page.goto('/todo')
    await expect(card(page, '你的離線 agent')).not.toContainText('opencode-重構')
    await page.goto(`/g/${(await mock.group('前端改版')).id}/info`)
    const member = info(page).getByRole('listitem').filter({ hasText: 'opencode-重構' })
    await expect(member).toContainText('沒在等訊息')
    await expect(member).not.toContainText('離線')
  })
})

test('a lead that is away is a to-do after five hours, with a way to change it', async ({ page, mock }) => {
  await page.goto('/todo')
  const groups = card(page, '要有人決定的群組')
  await expect(groups).not.toContainText('API v2 遷移')
  await mock.do('setPresence', 'claude-後端', 'offline', 299)
  const item = groups.locator('form').filter({ hasText: 'API v2 遷移' })
  await page.goto(`/g/${(await mock.group('API v2 遷移')).id}/info`)
  await expect(info(page).getByRole('listitem').filter({ hasText: 'claude-後端' })).toContainText('離線')
  await page.goto('/todo')
  await expect(card(page, '你的離線 agent')).not.toContainText('claude-後端')
  await expect(item).toHaveCount(0)
  await mock.do('setPresence', 'claude-後端', 'offline', 301)
  await expect(item).toContainText('群主 claude-後端 離線了。離線太久會自動取消群主，可以先換一個。')
  // The lead itself is no choice for a new lead.
  await expect(item.getByLabel('新的群主').locator('option')).toHaveText(['請選擇', '不指定群主', /agy-前端/, /codex-測試/, /claude-文件/])
  await item.getByLabel('新的群主').selectOption({ label: 'codex-測試' })
  await item.getByRole('button', { name: '發布「API v2 遷移」的群主' }).click()
  await expect(groups.getByRole('status')).toHaveText('codex-測試 已成為「API v2 遷移」的群主，並通知全群組。')
  await expect(item).toHaveCount(0)
})

test('admins are warned about an old backup and a sign-in secret that ends soon; others are not', async ({ page, mock, browser, baseURL }) => {
  const soon = new Date(Date.now() + 12 * 86_400_000 + 3_600_000).toISOString()
  await page.goto('/todo')
  await expect(main(page)).toContainText('7 件事等你處理')
  await mock.do('setWarnings', [
    { kind: 'backup_old', at: new Date(Date.now() - 30 * 3_600_000).toISOString() },
    { kind: 'signin_secret', at: soon },
  ])
  const warnings = card(page, '系統警示，只有管理員看得到')
  await expect(warnings.locator('[data-kind=backup_old]')).toContainText(/^資料庫備份已經 1 天沒有成功，上次是 .*。請到「備份」頁面看原因。$/)
  await expect(warnings.locator('[data-kind=signin_secret]')).toContainText('Microsoft 登入的用戶端密碼或憑證再 12 天到期')
  await expect(main(page)).toContainText('9 件事等你處理')

  const other = await browser.newContext({ baseURL })
  await mock.enter(other, baseURL!)
  await mock.signIn('chen@example.com', other)
  const theirs = await other.newPage()
  await theirs.goto('/todo')
  await expect(main(theirs)).toContainText('件事等你處理')
  await expect(main(theirs)).not.toContainText('系統警示')
  await other.close()
})

test('groups: confirm to go on, pick a lead', async ({ page, mock }) => {
  await page.goto('/todo')
  const groups = card(page, '要有人決定的群組')
  await expect(groups).toContainText('群組已自動暫停：agent 一小時內互傳的訊息達到上限。')
  await expect(groups).toContainText('Agent 不能互傳訊息，但仍可傳給使用者和提問。')
  await groups.getByRole('button', { name: '確認繼續：「夜間回歸」' }).click()
  await expect(groups.getByRole('status')).toHaveText('「夜間回歸」已恢復，並通知全群組。')
  await expect(groups.getByRole('heading')).toBeFocused()
  expect((await mock.group('夜間回歸')).paused).toBe(false)

  await groups.getByRole('button', { name: '發布「每週發版」的群主' }).click()
  await expect(groups.getByRole('alert')).toContainText('請先選一個 agent')
  await groups.getByLabel('新的群主').selectOption({ label: 'claude-後端' })
  await groups.getByRole('button', { name: '發布「每週發版」的群主' }).click()
  await expect(groups.getByRole('status')).toContainText('claude-後端 已成為「每週發版」的群主')
  expect((await mock.group('每週發版')).lead?.name).toBe('claude-後端')

  await expect(groups.getByRole('button')).toHaveCount(0)
})

test('answers a question from the to-do with a choice', async ({ page }) => {
  await page.goto('/todo')
  const questions = card(page, '等你回覆')
  await expect(questions).toContainText('在「API v2 遷移」')
  await questions.getByRole('button', { name: '合法，退款用負數', exact: true }).click()
  await expect(questions.getByRole('status')).toHaveText('已回覆 codex-測試。')
  // Said once: the line above is the announcement, the page's own live region adds no second one.
  await expect(page.locator('.sr-only[aria-live=polite]')).not.toContainText('已回覆')
  await page.goto(`/g/${API}`)
  const asked = main(page).getByRole('article').filter({ has: page.getByRole('group', { name: 'codex-測試 的問題' }) })
  await expect(asked).toContainText('已在平台回答')
  await expect(asked).toContainText('合法，退款用負數')
  await expect(asked.locator('.question').getByRole('button')).toHaveCount(0)
  await expect(bubble(page, '回答：refunds 的負數金額是否合法？')).toContainText('只傳給 codex-測試')
})

test('a tap on a choice takes the words along that stand in the field', async ({ page }) => {
  await page.goto(`/g/${API}`)
  const question = page.getByRole('group', { name: 'codex-測試 的問題' })
  // Said once, under what is asked: who asks, who can read the answer, what does not belong into it.
  await expect(question).toContainText('這是一個 agent（codex-測試）問的，不是雁書平台問的。')
  await expect(question).toContainText('不要在這裡寫密碼、金鑰或驗證碼。')
  await question.locator('input').fill('  但要記錄原因 ')
  await question.getByRole('button', { name: '合法，退款用負數', exact: true }).click()
  await expect(question).toContainText('已在平台回答')
  const { items } = (await (await page.request.get(`/api/groups/${API}/messages`)).json()) as { items: { kind: string; text: string }[] }
  expect(items.find(({ kind }) => kind === 'answer')!.text).toBe('合法，退款用負數\n但要記錄原因')
  expect(await question.getByText('但要記錄原因').innerText()).toBe('合法，退款用負數\n但要記錄原因')
})

test('answers in the conversation with own words', async ({ page }) => {
  await page.goto(`/g/${API}`)
  const question = page.getByRole('group', { name: 'codex-測試 的問題' })
  await expect(question).toContainText('等你回覆')
  // Asked in a group: the answer is no secret either.
  await expect(question).toContainText('這個群組的使用者都看得到你的回覆。')
  await question.getByRole('button', { name: '回覆 codex-測試' }).click()
  await expect(question.getByRole('alert')).toContainText('請輸入回覆')
  // The same 7,500 bytes as a message: 2,501 Chinese characters are too many.
  await question.getByLabel('回覆 codex-測試').and(page.locator('input')).fill('字'.repeat(2501))
  await question.getByRole('button', { name: '回覆 codex-測試' }).click()
  await expect(question.getByRole('alert')).toContainText('太長了：超過約 1 個中文字')
  await question.getByLabel('回覆 codex-測試').and(page.locator('input')).fill('合法，但要記錄原因')
  await question.getByRole('button', { name: '回覆 codex-測試' }).click()
  await expect(question).toContainText('已在平台回答')
  await expect(question).toContainText('合法，但要記錄原因')
  await expect(question).toBeFocused()
  await expect(bubble(page, '回答：refunds')).toContainText('已讀')
})

for (const place of ['to-do', 'conversation'] as const) {
  test(`a question settled in the CLI while typing (${place})`, async ({ page, mock }) => {
    await page.goto(place === 'to-do' ? '/todo' : `/g/${API}`)
    const question = page.getByRole('group', { name: 'codex-測試 的問題' })
    await question.locator('input').fill('我覺得要擋下')
    const { questions } = (await (await page.request.get('/api/todo')).json()) as { questions: { id: string }[] }
    await mock.do('settleInCli', questions[0]!.id, '合法')
    await expect(question.getByRole('alert')).toContainText('這個問題剛剛已在 CLI 回答：「合法」。你寫的內容沒有送出。')
    await expect(question.getByRole('alert')).toContainText('我覺得要擋下')
    await expect(question.locator('input')).toHaveCount(0)
    await question.getByRole('button', { name: '知道了' }).click()
    await expect(question.getByRole('alert')).toHaveCount(0)
    await expect(question).toContainText('已在 CLI 回答')
    await expect(question).toContainText('codex-測試 回報的 CLI 回答')
  })
}

test('an answer that lost the race is not swallowed', async ({ page, mock }) => {
  // No hints: the page still believes that the question is open.
  await deaf(page)
  await page.goto(`/g/${API}`)
  const question = page.getByRole('group', { name: 'codex-測試 的問題' })
  await question.locator('input').fill('擋下')
  await atRest(page)
  const { questions } = (await (await page.request.get('/api/todo')).json()) as { questions: { id: string }[] }
  await mock.do('settleInCli', questions[0]!.id, '合法')
  await question.getByRole('button', { name: '回覆 codex-測試' }).click()
  await expect(question.getByRole('alert')).toContainText(/已在 CLI 回答：「合法」。你寫的內容沒有送出。擋下/)
  await expect(question).toContainText('已在 CLI 回答')
})

test('a withdrawn question says so', async ({ page, mock }) => {
  await page.goto(`/g/${API}`)
  const asked = await mock.do<'ask', { id: string }>('ask', 'claude-後端', 'API v2 遷移', '可以刪掉舊欄位嗎？')
  const question = page.getByRole('group', { name: 'claude-後端 的問題' })
  await expect(question).toContainText('等你回覆')
  await mock.do('settleInCli', asked.id, null)
  await expect(question).toContainText('已撤回')
  await expect(question.locator('input')).toHaveCount(0)
})

test('a question nobody answered in time says so', async ({ page, mock }) => {
  await page.goto('/todo')
  const { questions } = (await (await page.request.get('/api/todo')).json()) as { questions: { id: string }[] }
  await mock.do('expireQuestion', questions[0]!.id)
  await expect(card(page, '等你回覆').getByRole('status')).toHaveText('codex-測試 的問題已逾期，沒有人回答。')
  await page.goto(`/g/${API}`)
  await expect(page.getByRole('group', { name: 'codex-測試 的問題' })).toContainText('已逾期，沒有人回答')
})

test.describe('somebody else', () => {
  test.use({ me: 'chen@example.com' })
  test("sees a colleague's question, whom it waits for, but cannot answer it", async ({ page }) => {
    await page.goto(`/g/${API}`)
    const question = page.getByRole('group', { name: 'codex-測試 的問題' })
    await expect(question).toContainText('等 lin 回覆')
    await expect(question.getByRole('button')).toHaveCount(0)
  })
})
