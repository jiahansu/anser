/** Who sees a group: its people, invitations, what only its owner may do, and a group that is lost while it is open. */
import type { Browser, Page } from '@playwright/test'
import { announced, API, bubble, checkScreen, choose, composer, dialog, expect, info, list, main, type Mock, more, offered, opened, openInfo, settled, test } from './app.ts'
import { announceIn } from './screens/shared.ts'
import { colleagues, hideFromChen, inviting, outsider, people } from './screens/people.ts'

const GROUP = 'API v2 遷移'
const HIDDEN = '找不到這個群組。可能已經刪除，或你不在群組裡。'
const id = async (mock: Mock, name: string) => (await mock.do<'userByEmail', { id: string }>('userByEmail', `${name}@example.com`)).id
const row = (page: Page, name: string) => people(page).getByRole('listitem').filter({ hasText: name })
const person = async (page: Page, name: string, action: string) => {
  await more(page, name).click()
  await page.getByRole('menuitem', { name: action, exact: true }).click()
}
/** The same World in the browser of somebody else. */
async function as(name: string, mock: Mock, browser: Browser, baseURL: string, viewport: { width: number; height: number }): Promise<Page> {
  const context = await browser.newContext({ baseURL, locale: 'zh-TW', viewport })
  await mock.enter(context, baseURL)
  await mock.signIn(`${name}@example.com`, context)
  return context.newPage()
}

test('the owner invites by two characters or by a whole address, and takes an invitation back', async ({ page, mock }) => {
  await colleagues(mock)
  await page.goto(`/g/${API}/info`)
  await expect(people(page).getByRole('heading')).toHaveText('2 個人')
  await expect(row(page, 'lin')).toContainText('擁有者')
  await inviting(page)
  const field = dialog(page).getByLabel('名稱或 e-mail')
  await expect(field).toBeFocused()
  await field.fill('h')
  await expect(dialog(page).getByRole('listitem')).toHaveCount(0)
  await field.fill('hs')
  await dialog(page).getByRole('button', { name: '邀請 hsu', exact: true }).click()
  await opened(page, '已邀請 hsu')
  await expect(dialog(page).getByRole('heading')).toBeFocused()
  await expect(dialog(page)).toContainText('雁書不會寄信。')
  await expect(dialog(page)).toContainText(`/g/${API}`)
  await dialog(page).getByRole('button', { name: '再邀請一位' }).click()
  await expect(field).toBeFocused()

  // Somebody inside is said to be, an unknown name is not guessed at.
  await field.fill('chen')
  await expect(dialog(page).getByRole('status')).toHaveText('chen 已經在群組裡。')
  await field.fill('nobody')
  await expect(dialog(page).getByRole('status')).toHaveText('找不到。要邀請還沒開始使用雁書的人，請輸入完整的 e-mail。')
  // An account that waits, a disabled one and an address nobody has: the same words.
  for (const address of ['wang@example.com', 'former@example.com', 'new@example.com']) {
    await field.fill(address)
    await expect(dialog(page).getByRole('listitem')).toHaveText(new RegExp(`^${address}\\s*還沒開始使用雁書$`))
    await expect(dialog(page).getByRole('listitem').getByRole('button')).toHaveAccessibleName(`邀請 ${address}`)
  }
  await dialog(page).getByRole('button', { name: '邀請 new@example.com' }).click()
  await dialog(page).getByRole('button', { name: '完成' }).click()
  await expect(dialog(page)).toHaveCount(0)

  await expect(people(page).getByRole('heading')).toHaveText('3 個人')
  await expect(row(page, 'new@example.com')).toContainText('還沒開始使用雁書')
  await person(page, 'new@example.com', '取消邀請：new@example.com')
  await expect(row(page, 'new@example.com')).toHaveCount(0)
  await expect(people(page).getByRole('heading')).toBeFocused()
  await expect(main(page).locator('.system').last()).toHaveText(/lin 邀請 hsu 加入了群組。/)
})

test('handing the group over is asked first, and then the buttons are gone', async ({ page, mock, narrow }) => {
  await page.goto(`/g/${API}`)
  await openInfo(page, narrow)
  await person(page, 'chen', '把 chen 設為擁有者')
  await opened(page, '把群組交給 chen？')
  await expect(dialog(page)).toContainText('你還在群組裡，但不能再做這些事，也不能自己收回。')
  await dialog(page).getByRole('button', { name: '取消' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(more(page, 'chen')).toBeFocused()
  expect((await mock.group(GROUP)).owner?.name).toBe('lin')

  await person(page, 'chen', '把 chen 設為擁有者')
  await dialog(page).getByRole('button', { name: '設為擁有者' }).click()
  await expect(row(page, 'chen')).toContainText('擁有者')
  await expect(people(page).getByRole('heading')).toBeFocused()
  await expect(announced(page)).toHaveText('擁有者現在是 chen')
  for (const gone of [/^邀請同事/, /^暫停群組/, /^刪除群組/, /改名/]) await expect(info(page).getByRole('button', { name: gone })).toHaveCount(0)
  await expect(people(page).getByRole('button', { name: /^更多動作/ })).toHaveCount(0)
  await expect(people(page).getByRole('button', { name: '離開群組' })).toBeVisible()
  if (narrow) await info(page).getByRole('button', { name: /^返回/ }).click()
  await expect(main(page).locator('.system').last()).toHaveText(/lin 把群組交給 chen：擁有者現在是 chen。/)
})

test('somebody removed loses the open group at once, with what they were writing left to copy', async ({ page, mock, browser, baseURL, viewport, phone }) => {
  const theirs = await as('chen', mock, browser, baseURL!, viewport!)
  await theirs.goto(`/g/${API}`)
  await composer(theirs).getByLabel('訊息內容').fill('結帳頁我來改。')
  await page.goto(`/g/${API}/info`)
  await person(page, 'chen', '把 chen 移出')
  await opened(page, `把 chen 移出「${GROUP}」？`)
  await expect(dialog(page)).toContainText('chen 會馬上看不到這個群組。已經看過或下載的，收不回來。')
  await expect(dialog(page)).toContainText('一起離開的 agent：agy-前端。')
  await dialog(page).getByRole('button', { name: '移出' }).click()
  await expect(people(page).getByRole('heading')).toHaveText('1 個人')
  await expect(info(page).getByRole('link', { name: /agy-前端/ })).toHaveCount(0)

  await expect(main(theirs).getByRole('alert')).toHaveText(HIDDEN)
  await expect(main(theirs)).toContainText('結帳頁我來改。')
  await expect(main(theirs).getByRole('button', { name: '複製還沒傳出的文字' })).toBeVisible()
  await expect(main(theirs).locator('article')).toHaveCount(0)
  await expect(main(theirs).getByRole('heading', { name: '群組' })).toBeFocused()
  if (!phone) await expect(list(theirs).getByRole('link', { name: new RegExp(`^${GROUP}`) })).toHaveCount(0)
  await main(theirs).getByRole('link', { name: '回到對話列表' }).click()
  await expect(list(theirs).getByRole('link', { name: new RegExp(`^${GROUP}`) })).toHaveCount(0)
  // Shown this once.
  await theirs.goto(`/g/${API}`)
  await expect(main(theirs).getByRole('alert')).toHaveText(HIDDEN)
  await expect(main(theirs)).not.toContainText('結帳頁我來改。')

  // Asked in again: the page that is still open shows the group without a reload.
  await mock.do('invite', await id(mock, 'lin'), API, 'chen@example.com')
  await expect(bubble(theirs, '合約測試')).toBeVisible()
  await theirs.context().close()
})

test('a group lost under an open dialog leaves nothing over the page', async ({ page, mock, browser, baseURL, viewport, narrow }) => {
  const theirs = await as('chen', mock, browser, baseURL!, viewport!)
  await theirs.goto(`/g/${API}/info`)
  await people(theirs).getByRole('button', { name: '離開群組' }).click()
  await opened(theirs, `離開「${GROUP}」？`)
  await dialog(theirs).getByRole('button', { name: '取消' }).click()
  await openInfo(theirs, false)
  await choose(theirs, 'agy-前端', '把 agy-前端 踢出')
  await opened(theirs)
  await mock.do('removePerson', await id(mock, 'lin'), API, await id(mock, 'chen'))
  await expect(dialog(theirs)).toHaveCount(0)
  if (narrow) await info(theirs).getByRole('button', { name: /^返回/ }).click()
  // By role: hidden from a screen reader it would not be found.
  await expect(main(theirs).getByRole('alert')).toHaveText(HIDDEN)
  await main(theirs).getByRole('link', { name: '回到對話列表' }).click()
  await expect(theirs).toHaveURL('/chats')
  await theirs.context().close()
  await page.goto('/chats')
})

test.describe('as somebody in a group of a colleague', () => {
  test.use({ me: 'chen@example.com' })

  test('what only the owner may do is not there, what everybody may do is', async ({ page, mock, narrow }) => {
    await mock.signIn()
    await announceIn(mock, API, '週五上線。')
    await mock.signIn('chen@example.com')
    await page.goto(`/g/${API}`)
    // The announcement to read, without a way to change it.
    await expect(main(page).getByRole('region', { name: '群組公告' })).toContainText('週五上線。')
    await expect(main(page).getByRole('button', { name: /公告/ })).toHaveCount(0)
    await composer(page).getByLabel('訊息內容').fill('結帳頁我來改。')
    await composer(page).getByRole('button', { name: '廣播' }).click()
    await expect(bubble(page, '結帳頁我來改。')).toContainText('你')

    const pane = await openInfo(page, narrow)
    await expect(people(page).getByRole('heading')).toHaveText('2 個人')
    await expect(row(page, 'lin')).toContainText('擁有者')
    await expect(pane).toContainText('群主，代表擁有者協調')
    await expect(pane.getByRole('combobox')).toHaveCount(0)
    await expect(pane.getByRole('checkbox')).toHaveCount(0)
    // All the buttons there are: to copy, to leave, to add one's own agents, and what can be done with an agent.
    await expect(pane.getByRole('button').filter({ visible: true })).toHaveCount(await pane.getByRole('button', { name: /^(返回|複製|離開群組|加入現有 agent|更多動作：(claude-後端|codex-測試|agy-前端)$)/ }).filter({ visible: true }).count())
    expect(await offered(page, 'agy-前端')).toContain('把 agy-前端 踢出')
    // Nothing with an offline agent of somebody else.
    expect(await offered(page, 'claude-文件')).toEqual([])
    await expect(pane.getByRole('link', { name: '連接新 agent' })).toBeVisible()
    await expect(pane.locator('.foot')).toHaveCount(0)

    // The hub keeps the rule too.
    const refused = await page.request.patch(`/api/groups/${API}`, { data: { name: 'X' }, headers: { 'X-Anser': '1' } })
    expect(refused.status()).toBe(403)
  })

  test('only one\'s own agent can be brought in, public or not', async ({ page }) => {
    await page.goto(`/g/${API}/info`)
    await info(page).getByRole('button', { name: '加入現有 agent' }).click()
    await opened(page, '加入現有 agent')
    await expect(dialog(page).getByRole('region')).toHaveCount(1)
    await expect(dialog(page).getByRole('region', { name: '你的 agent' }).getByRole('listitem').filter({ hasText: 'opencode-重構' })).toHaveCount(1)
    await expect(dialog(page)).not.toContainText('公用助理')
    await dialog(page).getByRole('button', { name: /opencode-重構/ }).click()
    await expect(info(page).locator('.who', { hasText: 'opencode-重構' })).toBeVisible()
  })

  test('a paused group says whom to ask, and is no to-do of somebody who cannot settle it', async ({ page, mock }) => {
    await page.goto(`/g/${(await mock.group('夜間回歸')).id}`)
    const paused = main(page).getByRole('region', { name: '群組已暫停' })
    await expect(paused).toContainText('群組已自動暫停')
    await expect(paused).toContainText('請擁有者（lin）恢復。')
    await expect(paused).not.toContainText('確認繼續')
    await expect(paused.getByRole('button')).toHaveCount(0)
    await page.goto('/todo')
    await expect(main(page)).toContainText('1 件事等你處理')
    await expect(main(page).getByRole('region', { name: '要有人決定的群組' })).toHaveCount(0)
  })

  test('leaving is asked first, names the agents that go too, and ends in the list', async ({ page, mock }) => {
    await page.goto(`/g/${API}/info`)
    await people(page).getByRole('button', { name: '離開群組' }).click()
    await opened(page, `離開「${GROUP}」？`)
    await expect(dialog(page)).toContainText('想再進來，要請擁有者邀請你。')
    await expect(dialog(page)).toContainText('一起離開的 agent：agy-前端。')
    await dialog(page).getByRole('button', { name: '離開群組' }).click()
    await expect(page).toHaveURL('/chats')
    await expect(announced(page)).toHaveText(`已離開「${GROUP}」`)
    await expect(list(page).getByRole('link', { name: new RegExp(`^${GROUP}`) })).toHaveCount(0)
    await expect(list(page).getByRole('link', { name: /資料標註/ })).toBeVisible()
    expect(await mock.group(GROUP)).toBeUndefined()
    // The tab does not lead back to it.
    await page.goto(`/g/${API}`)
    await expect(main(page).getByRole('alert')).toHaveText(HIDDEN)
    await settled(page)
    await checkScreen(page)
  })

  test('the heading that gets the focus by itself has a ring only for who moves with Tab', async ({ page, mock, hasTouch }) => {
    const field = composer(page).getByLabel('訊息內容')
    const heading = main(page).getByRole('heading', { name: '群組', exact: true })
    const [lin, chen] = [await id(mock, 'lin'), await id(mock, 'chen')]
    await page.goto(`/g/${API}`)
    // Typing counts as the keyboard for `:focus-visible`.
    await (hasTouch ? field.tap() : field.click())
    await page.keyboard.type('refunds')
    await mock.do('removePerson', lin, API, chen)
    await expect(heading).toBeFocused()
    expect(await heading.evaluate((el) => [el.matches(':focus-visible'), getComputedStyle(el).outlineStyle])).toEqual([true, 'none'])

    await mock.do('invite', lin, API, 'chen@example.com')
    await expect(bubble(page, '合約測試')).toBeVisible()
    await field.focus()
    await page.keyboard.press('Shift+Tab')
    await mock.do('removePerson', lin, API, chen)
    await expect(heading).toBeFocused()
    await expect(heading).toHaveCSS('outline-style', 'solid')
    await expect(heading).toHaveCSS('outline-width', '2px')
  })

  test('a chat with an agent that is out of sight stays to be read, and nothing else', async ({ page, mock }) => {
    await hideFromChen(mock)
    await page.goto('/chats')
    await list(page).getByRole('link', { name: /codex-測試/ }).click()
    await expect(bubble(page, '目前 12 個，都在 tests/refunds。')).toBeVisible()
    await expect(main(page)).toContainText('只能看：你看不到這個 agent 了')
    await expect(main(page)).toContainText('你和 codex-測試 已經沒有共同的群組，不能再傳訊息給它。')
    await expect(composer(page)).toHaveCount(0)
    await expect(main(page).getByRole('link', { name: '查看 agent 資料' })).toHaveCount(0)
    await expect(main(page).getByRole('alert')).toHaveCount(0)
  })
})

test('a public group is marked and everybody\'s; back to private it says who stays', async ({ page, mock, browser, baseURL, viewport, narrow, phone }) => {
  await colleagues(mock)
  const theirs = await as('wu', mock, browser, baseURL!, viewport!)
  await theirs.goto('/chats')
  await expect(list(theirs).getByRole('link', { name: /前端改版/ })).toContainText('公開')
  await expect(list(theirs).getByRole('link', { name: new RegExp(`^${GROUP}`) })).toHaveCount(0)

  await page.goto(`/g/${API}`)
  await openInfo(page, narrow)
  const box = people(page).getByRole('checkbox', { name: '公開群組' })
  await expect(box).not.toBeChecked()
  await box.click()
  await opened(page, `公開「${GROUP}」？`)
  await expect(dialog(page)).toContainText('都會看得到所有訊息和檔案，包括以前的')
  // Not ticked before it is so.
  await expect(box).not.toBeChecked()
  await dialog(page).getByRole('button', { name: '公開', exact: true }).click()
  await expect(box).toBeChecked()
  await expect(people(page).getByRole('heading')).toHaveText('所有人都看得到')
  await expect(people(page).getByRole('listitem')).toHaveText([/^lin（你）/, /^chen/])
  await expect(people(page)).toContainText('群組裡有 2 個人，改回私人時會留下。')
  await expect(people(page).getByRole('button', { name: '邀請同事' })).toHaveCount(0)
  if (!phone) await expect(list(page).getByRole('link', { name: new RegExp(`^${GROUP}`) })).toContainText('公開')

  // Everybody changes it, but whose it is and whether it is there stays with its owner.
  await list(theirs).getByRole('link', { name: new RegExp(`^${GROUP}`) }).click()
  await openInfo(theirs, narrow)
  await expect(info(theirs).getByRole('button', { name: '暫停群組' })).toBeVisible()
  await expect(info(theirs).getByRole('button', { name: '寫公告' })).toBeVisible()
  await expect(info(theirs).getByRole('button', { name: '刪除群組' })).toHaveCount(0)
  await expect(info(theirs).getByRole('button', { name: '離開群組' })).toHaveCount(0)
  // Who is on the list is told to the owner alone.
  await expect(people(theirs).getByRole('listitem')).toHaveText([/^lin擁有者/])
  await expect(people(theirs)).not.toContainText('改回私人')
  for (const role of ['checkbox', 'button'] as const) await expect(people(theirs).getByRole(role)).toHaveCount(0)

  await box.click()
  await opened(page, `把「${GROUP}」改回私人？`)
  await expect(dialog(page)).toContainText('之後只有這 2 個人看得到：')
  await expect(dialog(page).getByRole('listitem')).toHaveText([/^lin（你）/, /^chen/])
  await expect(dialog(page)).toContainText('其他人的 agent 會離開。')
  await expect(dialog(page)).not.toContainText('公用 agent 會留下')
  await dialog(page).getByRole('button', { name: '改回私人' }).click()
  await expect(box).not.toBeChecked()
  await expect(people(page).getByRole('heading')).toHaveText('2 個人')
  if (narrow) await info(theirs).getByRole('button', { name: /^返回/ }).click()
  await expect(main(theirs).getByRole('alert')).toHaveText(HIDDEN)
  await theirs.context().close()
})

test('the owner alone sees who is still invited to a public group, and takes that back before making it private', async ({ page, mock, browser, baseURL, viewport }) => {
  await colleagues(mock)
  const [lin, wu] = [await id(mock, 'lin'), await id(mock, 'wu')]
  await mock.do('setGroupPublic', lin, API, true)
  await mock.do('removePerson', lin, API, await id(mock, 'chen'))
  for (const name of ['dora', 'emil']) await mock.do('invite', lin, API, `${name}@example.com`)
  await page.goto(`/g/${API}/info`)
  const [card, rows, count] = [people(page), people(page).getByRole('listitem'), people(page).getByText('改回私人時會留下')]
  await expect(rows).toHaveText([/^lin（你）擁有者/, /^dora@example\.com還沒開始使用雁書/, /^emil@example\.com還沒開始使用雁書/])
  // Who is not there yet is not counted: lin is alone.
  await expect(count).toHaveCount(0)
  await mock.do('sendFromUser', wu, { group: API }, '我也看一下。')
  await expect(rows).toHaveCount(4)
  await expect(count).toHaveText('群組裡有 2 個人，改回私人時會留下。')
  const theirs = await as('wu', mock, browser, baseURL!, viewport!)
  await theirs.goto(`/g/${API}/info`)
  await expect(people(theirs).getByRole('listitem')).toHaveText([/^lin擁有者/])

  await person(page, 'dora@example.com', '取消邀請：dora@example.com')
  await expect(rows).toHaveText([/^lin/, /^wu/, /^emil@example\.com/])
  await card.getByRole('checkbox', { name: '公開群組' }).click()
  await opened(page, `把「${GROUP}」改回私人？`)
  const names = dialog(page).getByRole('listitem')
  await expect(names.filter({ hasText: 'emil@example.com' })).toBeVisible()
  await expect(names.filter({ hasText: 'dora@example.com' })).toHaveCount(0)
  // Taken back in another window: the open question follows.
  await mock.do('withdrawInvitation', lin, API, (await mock.do<'groupDetail', { invited: { id: string }[] }>('groupDetail', API, lin)).invited[0]!.id)
  await expect(dialog(page)).not.toContainText('已邀請的人')
  await expect(names.filter({ hasText: 'emil@example.com' })).toHaveCount(0)
  await dialog(page).getByRole('button', { name: '改回私人' }).click()
  await expect(page.locator('ion-toast').last()).toContainText('群組已改回私人')
  await expect(rows).toHaveText([/^lin/, /^wu/])
  await theirs.context().close()
})

test('a public agent of an outsider: its user will read along, and that is said', async ({ page, mock }) => {
  await colleagues(mock)
  await outsider(mock)
  await page.goto(`/g/${API}/info`)
  await info(page).getByRole('button', { name: '加入現有 agent' }).click()
  await opened(page, '加入現有 agent')
  await expect(dialog(page).getByRole('listitem').filter({ hasText: 'codex-翻譯' })).toContainText('tsai 不在群組裡。加入後，tsai 也看得到這個群組的訊息，包括以前的。')
  await expect(dialog(page).getByRole('listitem').filter({ hasText: '公用助理' })).not.toContainText('不在群組裡')
})

test('made private again, a public agent of somebody outside stays, and it is said who reads along', async ({ page, mock }) => {
  await colleagues(mock)
  await outsider(mock)
  const { id: lin } = await mock.user('lin@example.com')
  await mock.do('addMember', lin, API, (await mock.agent('codex-翻譯')).id)
  await mock.do('setGroupPublic', lin, API, true)
  // Its user has no place in the list, but in what the agent reads.
  const hsu = await id(mock, 'hsu')
  await mock.do('addMember', lin, API, (await mock.do<'addStanding', { id: string }>('addStanding', hsu, '報表助理', 'hermes', true)).id)
  await mock.do('sendFromUser', hsu, { group: API }, '報表每天早上更新。')
  await mock.do('decideUser', lin, hsu, 'disable')
  // Off the list, so this one's agent leaves, public or not: it is not named.
  await mock.do('setPublic', await id(mock, 'chen'), (await mock.agent('agy-前端')).id, true)
  await mock.do('removePerson', lin, API, await id(mock, 'chen'))
  await page.goto(`/g/${API}/info`)
  const box = people(page).getByRole('checkbox', { name: '公開群組' })
  await box.click()
  await opened(page, `把「${GROUP}」改回私人？`)
  await expect(dialog(page)).toContainText('公用 agent 會留下，它的使用者也看得到群組內容：')
  // Those of people inside need no word.
  await expect(dialog(page).getByRole('listitem')).toHaveText([/^lin（你）/, /^codex-翻譯（tsai） tsai@example\.com$/, /^報表助理（hsu） hsu@example\.com$/])
  await dialog(page).getByRole('button', { name: '改回私人' }).click()
  await expect(box).not.toBeChecked()
  await expect(info(page).locator('.who', { hasText: 'codex-翻譯' })).toBeVisible()
  await expect(info(page).getByRole('link', { name: /agy-前端/ })).toHaveCount(0)
  await expect(people(page).getByRole('heading')).toHaveText('1 個人')
})

test('private since a backup was restored: nobody did it, in the conversation and in the log', async ({ page, mock }) => {
  await colleagues(mock)
  await outsider(mock)
  const { id: lin } = await mock.user('lin@example.com')
  await mock.do('addMember', lin, API, (await mock.agent('codex-翻譯')).id)
  await mock.do('setGroupPublic', lin, API, true)
  await mock.do('restored', API)
  await page.goto(`/g/${API}`)
  // Nobody was asked about the agents of outsiders.
  await expect(main(page).locator('.system').nth(-2)).toContainText(`codex-翻譯 的使用者不在「${GROUP}」裡了，它也離開了。`)
  await expect(main(page).locator('.system').last()).toContainText('還原備份之後，群組改回私人：只有群組裡的人看得到。')
  await page.goto('/log?action=group_made_private')
  await expect(main(page).getByRole('listitem').first()).toContainText(`還原備份之後，「${GROUP}」改回私人`)
})

test('a new group is its owner\'s alone, and says how to get others in', async ({ page, narrow }) => {
  await page.goto('/chats')
  await list(page).getByRole('button', { name: '建立群組' }).click()
  await opened(page, '建立群組')
  await expect(dialog(page)).toContainText('建立後只有你看得到，再邀請別人。')
  await dialog(page).getByLabel('群組名稱').fill('新產品')
  await dialog(page).getByRole('button', { name: '建立', exact: true }).click()
  await main(page).getByRole('button', { name: '邀請同事' }).click()
  await opened(page, '邀請同事加入「新產品」')
  await dialog(page).getByLabel('名稱或 e-mail').fill('chen')
  await dialog(page).getByRole('button', { name: '邀請 chen', exact: true }).click()
  await dialog(page).getByRole('button', { name: '完成' }).click()
  await expect(main(page).locator('.system').last()).toHaveText(/lin 邀請 chen 加入了群組。/)
  if (!narrow) await expect(people(page).getByRole('heading')).toHaveText('2 個人')
})

test('more than five people fold away', async ({ page, mock }) => {
  await colleagues(mock, ['wu', 'tsai', 'hsu', 'liu'])
  await page.goto(`/g/${API}/info`)
  await expect(people(page).getByRole('heading')).toHaveText('6 個人')
  await expect(people(page).getByRole('listitem').filter({ visible: true })).toHaveCount(5)
  await people(page).getByText('另外 1 個人').click()
  await expect(people(page).getByRole('listitem').filter({ visible: true })).toHaveCount(6)
  // Still open after somebody left.
  await mock.do('removePerson', await id(mock, 'lin'), API, await id(mock, 'wu'))
  await expect(people(page).getByRole('heading')).toHaveText('5 個人')
  await expect(people(page).getByText(/另外/)).toHaveCount(0)
})
