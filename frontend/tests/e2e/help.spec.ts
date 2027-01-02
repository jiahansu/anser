/** The help page (doc/architecture.md section 16): the two ways to it, its video, its parts and their addresses, what it
    takes from the hub. The player is answered by the stand-in of `app.ts`, which also reads the header YouTube asks for. */
import type { Locator, Page } from '@playwright/test'
import { announced, expect, info, list, main, openInfo, PLAYER, settled, test } from './app.ts'
import { onlyOther } from './screens/g7.ts'

const HEADINGS = ['這是什麼', '這一頁有什麼', '看影片', '第一次使用', '怎麼跟你的 agent 說', '待辦會請你做什麼', '從這裡開啟和恢復 agent', 'Agent 問你問題時', '群組、群主、暫停和檔案', '公用 agent', '不順利的時候', '還有問題，問誰']
const rail = (page: Page) => page.getByRole('navigation', { name: '主選單' })
const contents = (page: Page) => page.getByRole('navigation', { name: '這一頁有什麼' })
const part = (page: Page, name: string) => main(page).getByRole('region', { name, exact: true })
const film = (page: Page) => part(page, '看影片')
const frame = (page: Page) => page.locator('iframe')
const button = (page: Page, name: string) => film(page).getByRole('button', { name, exact: true })
/** What the first icon in it draws. */
const picture = (place: Locator) => place.evaluate((el) => (el.matches('svg') ? el : el.querySelector('svg.icon')!).querySelector('path')!.getAttribute('d'))
/** How far a heading stands below the upper edge of the pane that scrolls. */
const below = (page: Page, id: string) => page.evaluate((id) => Math.round(document.getElementById(id)!.getBoundingClientRect().top - document.querySelector('main .pane-body')!.getBoundingClientRect().top), id)
/** A link led to this part: seen at the upper edge, and the focus is there. */
async function led(page: Page, id: string): Promise<void> {
  await expect(page.locator(`#${id}`)).toBeFocused()
  await expect.poll(() => below(page, id)).toBeLessThan(60)
  expect(await below(page, id)).toBeGreaterThanOrEqual(0)
}

test('the menus lead to it: the main menu where there is room, the account menu everywhere', async ({ page, phone }) => {
  await page.goto('/me')
  const entry = list(page).getByRole('link', { name: '使用說明', exact: true })
  await expect(entry).toBeVisible()
  await expect(rail(page).getByRole('link', { name: '使用說明', exact: true })).toBeVisible({ visible: !phone })
  if (phone) {
    // Five tabs in one row, as before.
    const tabs = await rail(page).getByRole('link').evaluateAll((all) => all.map((tab) => [tab.getBoundingClientRect().top, tab.textContent!.trim()]))
    expect(tabs).toHaveLength(5)
    expect(new Set(tabs.map(([top]) => top)).size).toBe(1)
    await entry.click()
    await expect(rail(page)).toBeHidden()
  } else {
    const names = await rail(page).getByRole('link').allInnerTexts()
    expect(names.slice(-3)).toEqual(['使用說明', '關於', '帳號'])
    await rail(page).getByRole('link', { name: '使用說明', exact: true }).click()
    await expect(rail(page).locator('[aria-current=page]')).toHaveText('使用說明')
    await expect(list(page)).toHaveCount(0)
  }
  await expect(page).toHaveURL(/\/help$/)
  await expect(page).toHaveTitle('(7) 使用說明 | 雁書')
  await expect(main(page).getByRole('heading', { level: 1 })).toHaveText('使用說明')
  await expect(main(page).getByRole('heading', { level: 1 })).toBeFocused()
  await expect(main(page).getByRole('heading', { level: 2 })).toHaveText(HEADINGS)
  // Where people meet the product: its name in the first sentence, and at the end where it comes from.
  await expect(part(page, '這是什麼').locator('p').first()).toHaveText(/^有了雁書，/)
  await expect(part(page, '這是什麼').locator('p').last()).toHaveText('「雁書」是書信的意思，出自蘇武的故事：一隻雁的腳上繫著信，帶來他還活著的消息。')

  // Jumps on the page are no steps of the way back.
  await contents(page).getByRole('link', { name: '第一次使用' }).click()
  await led(page, 'start')
  await expect(page).toHaveURL(/\/help#start$/)
  await contents(page).getByRole('link', { name: '不順利的時候' }).click()
  await led(page, 'trouble')
  await expect(page).toHaveURL(/\/help#trouble$/)
  if (phone) await main(page).getByRole('button', { name: '返回' }).click()
  else await page.goBack()
  await expect(page).toHaveURL(/\/me$/)
  if (phone) await expect(entry).toBeFocused()
})

test('each part of the contents leads to its own, again after the reader has scrolled away', async ({ page }) => {
  await page.goto('/help')
  await settled(page)
  const links = contents(page).getByRole('link')
  await expect(links).toHaveText(HEADINGS.slice(2))
  // The addresses people pass on: never renamed.
  expect(await links.evaluateAll((all) => all.map((link) => link.getAttribute('href')))).toEqual(['film', 'start', 'speak', 'todo', 'computers', 'questions', 'groups', 'public', 'trouble', 'ask'].map((id) => `/help#${id}`))
  const groups = links.filter({ hasText: '群組、群主' })
  await groups.click()
  await led(page, 'groups')
  await main(page).locator('.pane-body').evaluate((pane) => pane.scrollTo(0, 0))
  await groups.click()
  await led(page, 'groups')
})

test.describe('in a window lower than the contents', () => {
  test.skip(({ viewport }) => viewport!.width < 1000, 'they stand at the side of a wide window only')
  test('their last link can still be seen and reached, wherever the page stands', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 560 })
    await page.goto('/help')
    await settled(page)
    await main(page).locator('.pane-body').evaluate((pane) => pane.scrollTo(0, 2000))
    const last = contents(page).getByRole('link', { name: '還有問題，問誰' })
    await last.focus()
    await expect(last).toBeInViewport({ ratio: 1 })
    await last.press('Enter')
    await expect(page.locator('#ask')).toBeFocused()
  })
})

test('the first steps name what stands in the terminal, and each leads to its page', async ({ page }) => {
  await page.goto('/help')
  const steps = part(page, '第一次使用').getByRole('listitem')
  await expect(steps.getByRole('heading', { level: 3 })).toHaveText(['選一個群組', '複製要貼給 agent 的整段話', '貼給你的 agent', '同一段話再貼一次', '按下同一組確認碼', '讓它存下自己的金鑰'])
  await expect(steps.nth(1)).toContainText('在跑 agent 的那台電腦上打開「連接 agent」，選好群組，按群組下面的「複製」。')
  await expect(steps.nth(4)).toContainText('用手機按也可以')
  await expect(steps.nth(2)).toContainText('Claude Code 是在同一個 session 輸入 /reload-plugins，畫面寫「0 plugin MCP servers」是正常的')
  await expect(steps.nth(3)).toContainText('它可能先問你能不能用 anser 的工具')
  for (const [step, name, path] of [[0, '打開「對話」', '/chats'], [1, '打開「連接 agent」', '/me/connect'], [4, '打開「待辦」', '/todo']] as const) {
    await steps.nth(step).getByRole('link', { name }).click()
    await expect(page).toHaveURL(path)
    await page.goBack()
    await expect(page).toHaveURL('/help')
  }
  await expect(steps.getByRole('link')).toHaveCount(3)
})

test('the troubles about the connect code lead to its row, and "group details" to where they are', async ({ page, narrow }) => {
  const trouble = (title: string) => part(page, '不順利的時候').getByRole('listitem').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
  for (const title of ['Agent 說弄丟了金鑰，跟你要連接碼', '「待辦」出現你沒有叫它加入的 agent']) {
    await page.goto('/help')
    await trouble(title).getByRole('link', { name: '打開「連接 agent」' }).click()
    await expect(page).toHaveURL('/me/connect?show=code')
    await expect(page.locator('#connect-code')).toBeFocused()
  }
  await page.goto('/help')
  await expect(part(page, '不順利的時候').getByRole('heading', { level: 3 })).toHaveCount(12)
  const where = main(page).getByRole('link', { name: '「群組資料」在哪裡' })
  await expect(where).toHaveCount(2)
  for (const link of [where.first(), where.last()]) {
    await link.click()
    await led(page, 'groups')
  }
  // As that part says: at the right, or behind the icon that the sentence shows.
  await expect(part(page, '群組、群主、暫停和檔案')).toContainText('「群組資料」在對話的右邊；視窗比較窄或用手機時，按對話右上角的「查看群組資料」。')
  const shown = await picture(part(page, '群組、群主、暫停和檔案').locator('p').filter({ hasText: '「群組資料」在對話的右邊' }))
  await page.goto('/g/g-7qk2m9xd4tfa')
  await expect(info(page)).toBeVisible({ visible: !narrow })
  if (narrow) expect(await picture(main(page).getByRole('link', { name: '查看群組資料' }))).toBe(shown)
  await openInfo(page, narrow)
  await expect(info(page).getByRole('heading', { name: '群組資料' })).toBeVisible()
})

test('what it says of the private chat holds on every width: with a public agent and with an own one', async ({ page }) => {
  await page.goto('/help')
  const part = (title: string) => main(page).getByRole('region', { name: title, exact: true })
  await expect(part('公用 agent')).toContainText('想單獨問它，在「Agents」的列表，按它名字旁邊的「私訊」。')
  const item = part('群組、群主、暫停和檔案').getByRole('listitem').filter({ has: page.getByRole('heading', { name: '私下對話', exact: true }) })
  await expect(item).toContainText('在「Agents」的列表，按你的 agent 旁邊的「私訊」。其他使用者看不到；能登入主機或備份那台機器的人看得到。和別人的 agent 私下對話，它的使用者也看得到。')
  await expect(part('公用 agent')).toContainText('你私下寫給它的，其他使用者看不到，但它的使用者看得到，它回答別人時也可能提到。不想讓別人知道的，不要寫給它。')
  const shown = await picture(item)
  expect(await picture(part('公用 agent').locator('p').filter({ hasText: '想單獨問它' }).locator('.icon').last())).toBe(shown)
  await item.getByRole('link', { name: '打開「Agents」' }).click()
  const beside = list(page).getByRole('listitem').filter({ hasText: '公用助理' }).getByRole('link', { name: '私訊 公用助理' })
  expect(await picture(beside)).toBe(shown)
  await beside.click()
  await expect(main(page).locator('.pane-head')).toContainText('公用助理')
  await expect(page).toHaveURL(/\/a\/a-/)

  await page.goto('/agents')
  const own = list(page).getByRole('link', { name: '私訊 claude-後端' })
  expect(await picture(own)).toBe(shown)
  await own.click()
  await expect(main(page).locator('.pane-head')).toContainText('只有你和能登入主機的人看得到')
})

test('about your picture: only where there can be one, with the way to the button', async ({ page, mock }) => {
  const item = part(page, '群組、群主、暫停和檔案').getByRole('listitem').filter({ has: page.getByRole('heading', { name: '你的大頭照', exact: true }) })
  await page.goto('/help')
  await expect(part(page, '群組、群主、暫停和檔案')).toBeVisible()
  await expect(item).toHaveCount(0)
  await mock.set({ profilePictures: true })
  await page.reload()
  await expect(item).toContainText('不同意也能照常登入')
  await item.getByRole('link', { name: '打開「個人資料」' }).click()
  await expect(page).toHaveURL('/me/profile')
  await expect(main(page).getByRole('region', { name: '大頭照' })).toBeVisible()
})

test('a sentence is copied as it stands', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/help')
  await part(page, '怎麼跟你的 agent 說').getByRole('button', { name: '複製：雁書群主：登入頁做完了，測試都過。', exact: true }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('雁書群主：登入頁做完了，測試都過。')
  await expect(announced(page)).toHaveText('已複製：雁書群主：登入頁做完了，測試都過。')
})

test('what the hub says: which public agents there are, how large a file may be; no name of an admin', async ({ page, mock }) => {
  const lin = (await mock.user('lin@example.com')).id
  await mock.do('setAdmin', lin, (await mock.user('chen@example.com')).id, true)
  await mock.do('addStanding', lin, '小幫手', 'hermes', true)
  const gone = await mock.do<'addStanding', { id: string }>('addStanding', lin, '停掉的', 'hermes', true)
  await mock.do('updateStanding', lin, gone.id, { disabled: true })
  await page.goto('/help')
  await expect(part(page, '還有問題，問誰').locator('p')).toHaveText(['先問帶你來用的同事。帳號和網站本身的問題，請找管理員。', '告訴對方是哪個群組、哪個 agent、大約什麼時候。不要附上連接碼或金鑰。'])
  await expect(main(page)).not.toContainText('chen')
  await expect(part(page, '公用 agent')).toContainText('現在有：公用助理、小幫手。')
  await expect(part(page, '群組、群主、暫停和檔案')).toContainText('一個檔案最大 50 MB，最多保留 1 天，之後自動清除。')
  // The hub's numbers, not the page's.
  await page.route('**/api/help', async (route) => route.fulfill({ json: { ...((await (await route.fetch()).json()) as object), file_max_mb: 20, file_ttl_hours: 72 } }))
  await page.reload()
  await expect(part(page, '群組、群主、暫停和檔案')).toContainText('一個檔案最大 20 MB，最多保留 3 天，之後自動清除。')
})

test.describe('the video', () => {
  test.use({ film: true })

  test('nothing is asked of YouTube before the press; then one frame, told who the site is and nothing more', async ({ page, played, baseURL }) => {
    await page.goto('/help')
    await settled(page)
    await expect(film(page)).toContainText('影片用大約三分鐘，把整個過程示範一次')
    await expect(film(page)).toContainText('影片放在 YouTube。你按下播放之前，這一頁不會連到 YouTube。')
    await expect(film(page).getByRole('link', { name: '到 YouTube 看（開新分頁）' })).toHaveAttribute('href', 'https://youtu.be/mock-film-z')
    await expect(frame(page)).toHaveCount(0)
    expect(played).toEqual([])
    // No picture, script or early connection of another host stands in the page either.
    expect(await page.evaluate(() => [...document.querySelectorAll('[src], link[href]')].map((el) => (el as HTMLImageElement).src || (el as HTMLLinkElement).href).filter((url) => !url.startsWith(location.origin) && !url.startsWith('data:')))).toEqual([])

    await button(page, '播放影片').press('Enter')
    await expect(page.frameLocator('iframe').getByText('Stand-in for the player of YouTube')).toBeVisible()
    await expect(frame(page)).toHaveCount(1)
    // The pressed button is gone: the player has the keys, and a name.
    await expect(frame(page)).toBeFocused()
    await expect(frame(page)).toHaveAttribute('title', '雁書介紹影片')
    expect(played).toEqual([{ url: `${PLAYER}mock-film-z?autoplay=1&playsinline=1&rel=0&hl=zh-TW&cc_load_policy=1&cc_lang_pref=zh-TW`, referer: `${baseURL}/` }])
    // The least YouTube's terms allow.
    const size = (await frame(page).boundingBox())!
    expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(200)
    await expect(film(page)).toContainText('看不到影片？你的網路可能擋住了 YouTube：換一個網路再試，或直接看下面的說明，每一步都有寫。')
    await expect(film(page)).not.toContainText('你按下播放之前')
  })

  test('the other language is offered, stops what plays, and starts with a press of its own', async ({ page, played }) => {
    await page.goto('/help')
    await button(page, '播放影片').click()
    await expect(frame(page)).toHaveCount(1)
    await button(page, '改看英文版').click()
    await expect(frame(page)).toHaveCount(0)
    await expect(button(page, '改看中文版')).toBeFocused()
    await expect(film(page).getByRole('link')).toHaveAttribute('href', 'https://youtu.be/mock-film-e')
    expect(played).toHaveLength(1)
    await button(page, '播放英文版').click()
    await expect(frame(page)).toHaveAttribute('title', '雁書介紹影片，英文版')
    await expect.poll(() => played.length).toBe(2)
    // The player's own words stay in the page's language, the subtitles are the film's.
    const asked = new URL(played[1]!.url)
    expect([asked.pathname, asked.searchParams.get('hl'), asked.searchParams.get('cc_load_policy'), asked.searchParams.get('cc_lang_pref')]).toEqual(['/embed/mock-film-e', 'zh-TW', '1', 'en'])
    await button(page, '改看中文版').click()
    await expect(button(page, '播放影片')).toBeVisible()
  })

  test('with one video only the page shows that one and says so', async ({ page, mock, played }) => {
    await onlyOther(mock, page)
    await page.goto('/help')
    await expect(film(page)).toContainText('目前只有英文版。')
    await expect(film(page).getByRole('button')).toHaveText(['播放英文版'])
    await button(page, '播放英文版').click()
    await expect.poll(() => played.map(({ url }) => new URL(url).pathname)).toEqual(['/embed/mock-film-e'])
    await mock.set({ filmZh: 'mock-film-z', filmEn: null })
    await page.reload()
    await expect(film(page).getByRole('button')).toHaveText(['播放影片'])
    await expect(film(page)).not.toContainText('目前只有')
  })
})

test('without a video the page says so and stands whole', async ({ page, mock }) => {
  await mock.set({ filmZh: null, filmEn: null })
  await page.goto('/help')
  await expect(film(page)).toHaveText('看影片影片還沒放上來。下面的說明把每一步都寫了。')
  await expect(film(page).getByRole('button')).toHaveCount(0)
  await expect(film(page).getByRole('link')).toHaveCount(0)
  await expect(main(page).getByRole('heading', { level: 2 })).toHaveText(HEADINGS)
})

test('without an answer of the hub every other part stands, and a second try brings the video', async ({ page, mock }) => {
  await mock.set({ helpDown: true })
  await page.goto('/help')
  await expect(film(page).getByRole('alert')).toHaveText('現在讀不到影片。下面的說明把每一步都寫了。')
  await expect(main(page).getByRole('heading', { level: 2 })).toHaveText(HEADINGS)
  // What only the hub knows is left out, without a hole in a sentence.
  await expect(part(page, '群組、群主、暫停和檔案')).not.toContainText('一個檔案最大')
  const retry = button(page, '再試一次')
  // Refused before the hub is back: else a slow machine lets this try through, and there is no button left for the second.
  const refused = page.waitForResponse('**/api/help')
  await retry.click()
  expect((await refused).status()).toBe(503)
  await expect(retry).toBeFocused()
  await mock.set({ helpDown: false })
  await retry.click()
  await expect(button(page, '播放影片')).toBeVisible()
  await led(page, 'film')
})

test('a link to a part opens it there, also where the browser does not hold the place by itself', async ({ page }) => {
  // As in Safari with a quick answer: what arrives above the part pushes it down.
  await page.addInitScript(() => addEventListener('DOMContentLoaded', () => document.head.append(Object.assign(document.createElement('style'), { textContent: '* { overflow-anchor: none !important }' }))))
  let answer = () => {}
  await page.route('**/api/help', async (route) => {
    await new Promise<void>((resolve) => (answer = resolve))
    await route.continue()
  })
  await page.goto('/help#trouble')
  await led(page, 'trouble')
  const early = await main(page).locator('.pane-body').evaluate((pane) => pane.scrollHeight)
  answer()
  await expect(button(page, '播放影片')).toBeVisible()
  expect(await main(page).locator('.pane-body').evaluate((pane) => pane.scrollHeight)).toBeGreaterThan(early + 200)
  await led(page, 'trouble')

  // Whoever has scrolled on is not pulled back.
  await page.reload()
  await led(page, 'trouble')
  await main(page).locator('.pane-body').evaluate((pane) => pane.scrollTo(0, 0))
  answer()
  await expect(button(page, '播放影片')).toBeVisible()
  expect(await main(page).locator('.pane-body').evaluate((pane) => pane.scrollTop)).toBe(0)
})

test('the policy lets no other frame in: not another host, not another page of the player\'s', async ({ context }) => {
  // A page of its own: a refusal is an error in the console, which fails a test everywhere else.
  const page = await context.newPage()
  await page.goto('/help')
  const refused = await page.evaluate(async () => {
    const seen: string[] = []
    addEventListener('securitypolicyviolation', (event) => seen.push(`${event.violatedDirective} ${event.blockedURI}`))
    for (const src of ['https://www.youtube.com/embed/x', 'https://www.youtube-nocookie.com/watch?v=x', 'https://www.youtube-nocookie.com/live_chat?v=x', '/help']) document.body.append(Object.assign(document.createElement('iframe'), { src }))
    await new Promise((done) => setTimeout(done, 500))
    return seen
  })
  expect(refused.map((one) => one.replace(/http:\/\/127.*$/, 'self'))).toEqual(['frame-src https://www.youtube.com', 'frame-src https://www.youtube-nocookie.com', 'frame-src https://www.youtube-nocookie.com', 'frame-src self'])
  await page.close()
})

test.describe('for signed-in people only', () => {
  test.use({ me: null })
  test('the sign-in page does not name it, and an address passed on survives the sign-in', async ({ page }) => {
    await page.goto('/help#trouble')
    await expect(page).toHaveURL('/login?next=/help%23trouble')
    await expect(page.getByRole('link', { name: '使用 Microsoft 登入' })).toBeVisible()
    await expect(page.getByText('使用說明')).toHaveCount(0)
    expect((await page.request.get('/api/help')).status()).toBe(401)
    await page.getByRole('link', { name: '使用 Microsoft 登入' }).click()
    await expect(page).toHaveURL('/help#trouble')
    await led(page, 'trouble')
  })
})

test.describe('an account that waits', () => {
  test.use({ me: 'wang@example.com' })
  test('sees its waiting page there, and nothing of the help', async ({ page }) => {
    await page.goto('/help')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('等待管理員核准')
    await expect(page.getByText('使用說明')).toHaveCount(0)
    expect((await page.request.get('/api/help')).status()).toBe(403)
  })
})
