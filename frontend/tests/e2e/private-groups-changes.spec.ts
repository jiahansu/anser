/** What stays right on the page while a group changes hands, is made private or goes out of sight: open dialogs, filters,
    choices and words that were true a moment ago. */
import type { Page } from '@playwright/test'
import { API, bubble, composer, dialog, expect, info, list, main, type Mock, more, opened, openInfo, tr, test } from './app.ts'
import { announceIn } from './screens/shared.ts'
import { colleagues, hideFromChen, inviting, outsider, people } from './screens/people.ts'

const GROUP = 'API v2 遷移'
const uid = async (mock: Mock, name: string) => (await mock.do<'userByEmail', { id: string }>('userByEmail', `${name}@example.com`)).id
const gid = async (mock: Mock, name: string) => (await mock.do<'groupNamed', { id: string }>('groupNamed', name)).id
const remove = async (mock: Mock, name: string, group = API) => mock.do('removePerson', await uid(mock, 'lin'), group, await uid(mock, name))
const handOver = async (mock: Mock, from: string, to: string) => mock.do('handOver', await uid(mock, from), API, await uid(mock, to))
const toast = (page: Page) => page.locator('ion-toast')
/** Nothing of what happens elsewhere reaches the page: a phone that has just woken up. */
const deaf = (page: Page) => page.route('**/api/events*', (route) => route.abort())

test('a dialog goes with the group it was opened for, and never acts on the next one', async ({ page, mock, narrow }) => {
  test.skip(narrow, 'the details of a group stand beside the conversation on a wide window only')
  const other = await gid(mock, '資料標註')
  await page.goto(`/g/${other}`)
  await list(page).getByRole('link', { name: new RegExp(`^${GROUP}`) }).click()
  await expect(info(page)).toContainText(API)
  await people(page).getByRole('checkbox', { name: '公開群組' }).click()
  await opened(page, `公開「${GROUP}」？`)
  await page.goBack()
  await expect(page).toHaveURL(`/g/${other}`)
  await expect(info(page)).toContainText(other)
  await expect(dialog(page)).toHaveCount(0)
  expect([(await mock.group(GROUP)).public, (await mock.group('資料標註')).public]).toEqual([false, false])
})

test.describe('the owner of a public group', () => {
  test.use({ me: 'chen@example.com' })

  test('sees everybody who will stay before making it private, also who wrote a moment ago', async ({ page, mock }) => {
    await colleagues(mock)
    const open = await gid(mock, '前端改版')
    await page.goto(`/g/${open}/info`)
    const box = people(page).getByRole('checkbox', { name: '公開群組' })
    await expect(box).toBeChecked()
    await mock.do('sendFromUser', await uid(mock, 'wu'), { group: open }, '我也看一下。')
    await box.click()
    await opened(page, '把「前端改版」改回私人？')
    await expect(dialog(page).getByRole('listitem').filter({ hasText: 'wu@example.com' })).toBeVisible()
    await dialog(page).getByRole('button', { name: '取消' }).click()
    await expect(dialog(page)).toHaveCount(0)

    // Who stays could not be read: that is said, and nothing is asked.
    await page.route(`**/api/groups/${open}`, (route) => route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'x' } } }))
    await box.click()
    await expect(people(page).getByRole('alert')).not.toBeEmpty()
    await expect(dialog(page)).toHaveCount(0)
  })
})

test('a refusal is said although the button went away with the right', async ({ page, mock }) => {
  await deaf(page)
  await page.goto(`/g/${API}/info`)
  await expect(info(page).getByRole('button', { name: '暫停群組' })).toBeVisible()
  await handOver(mock, 'lin', 'chen')
  await info(page).getByRole('button', { name: '暫停群組' }).click()
  await expect(toast(page)).toContainText(tr('errors.FORBIDDEN'))
  await expect(info(page).getByRole('button', { name: '暫停群組' })).toHaveCount(0)
  await expect(info(page).locator('.pane-head h2')).toBeFocused()

  await handOver(mock, 'chen', 'lin')
  await page.reload()
  await info(page).getByRole('combobox').selectOption({ label: 'codex-測試' })
  await handOver(mock, 'lin', 'chen')
  await info(page).getByRole('button', { name: '發布群主' }).click()
  await expect(toast(page)).toContainText(tr('errors.FORBIDDEN'))
  await expect(info(page).getByRole('combobox')).toHaveCount(0)
})

test('an announcement that is being written is not lost with the right to publish it', async ({ page, mock, narrow }) => {
  await announceIn(mock, API, '週五上線。')
  await page.goto(`/g/${API}`)
  await main(page).getByRole('button', { name: '編輯公告' }).click()
  await opened(page, '編輯公告')
  const field = dialog(page).getByRole('textbox')
  await field.fill('改到下週一上線。')
  await handOver(mock, 'lin', 'chen')
  // The page knows, and the words are still there.
  await expect(main(page).getByRole('button', { name: '編輯公告', includeHidden: true })).toHaveCount(0)
  await expect(field).toHaveValue('改到下週一上線。')
  await dialog(page).getByRole('button', { name: '發布' }).click()
  await expect(dialog(page).getByRole('alert')).toHaveText(tr('errors.FORBIDDEN'))
  await expect(field).toHaveValue('改到下週一上線。')
  await dialog(page).getByRole('button', { name: '取消' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(main(page).locator('.pane-head h2')).toBeFocused()
  // Given up: it does not open by itself at the next visit.
  await openInfo(page, narrow)
  await page.goto('/todo')
  await page.goto(`/g/${API}`)
  await expect(main(page).getByRole('region', { name: '群組公告' })).toContainText('週五上線。')
  await expect(dialog(page)).toHaveCount(0)
})

test('what needs the owner closes when somebody else is the owner', async ({ page, mock }) => {
  await page.goto(`/g/${API}/info`)
  await people(page).getByRole('checkbox', { name: '公開群組' }).click()
  await opened(page, `公開「${GROUP}」？`)
  await handOver(mock, 'lin', 'chen')
  await expect(dialog(page)).toHaveCount(0)
  await expect(people(page).getByRole('checkbox')).toHaveCount(0)
})

test('after a slow answer the focus is on the heading, not lost with the row', async ({ page, mock }) => {
  await colleagues(mock, ['wu'])
  await page.goto(`/g/${API}/info`)
  await more(page, 'wu').click()
  await page.getByRole('menuitem', { name: '把 wu 移出', exact: true }).click()
  await opened(page, `把 wu 移出「${GROUP}」？`)
  await page.route(`**/api/groups/${API}`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1200))
    await route.continue()
  })
  await dialog(page).getByRole('button', { name: '移出' }).click()
  await expect(people(page).getByRole('heading')).toHaveText('2 個人')
  await expect(dialog(page)).toHaveCount(0)
  await expect(people(page).getByRole('heading')).toBeFocused()
})

test('inviting: nobody who uses Anser is called a stranger, and a search that failed is tried again', async ({ page, mock }) => {
  await colleagues(mock)
  await page.goto(`/g/${API}/info`)
  await inviting(page)
  const field = dialog(page).getByLabel('名稱或 e-mail')
  const rows = dialog(page).getByRole('listitem')
  await field.fill('lin@example.com')
  await expect(dialog(page).getByRole('status')).toHaveText('你已經在群組裡。')
  await expect(rows).toHaveCount(0)
  // An address that only happens to be part of another one can still be invited.
  await field.fill('u@example.com')
  await expect(rows.filter({ hasText: '還沒開始使用雁書' })).toHaveText(/^u@example\.com/)
  await expect(rows.filter({ hasText: 'wu@example.com' })).toBeVisible()

  // Found by the address that this person signs in with: the hub names the other one.
  const wu = { id: await uid(mock, 'wu'), name: 'wu', email: 'wu@example.com' }
  await page.route('**/api/people?*', (route) => route.fulfill({ json: { items: [wu], next: null } }))
  await field.fill('a.wu@example.org')
  await expect(rows).toHaveText([/^wu/])
  await page.unroute('**/api/people?*')

  await page.route('**/api/people?*', (route) => route.abort())
  await field.fill('hsu')
  await expect(dialog(page).getByRole('alert')).not.toBeEmpty()
  await page.unroute('**/api/people?*')
  await dialog(page).getByRole('button', { name: '再試一次' }).click()
  await expect(rows).toHaveText([/^hsu/])
  await expect(dialog(page).getByRole('alert')).toHaveCount(0)
  await expect(field).toBeFocused()
})

test('the details of an agent say where it can be brought in, and claim no group that is not seen', async ({ page, mock }) => {
  await colleagues(mock)
  await outsider(mock)
  const { id } = await mock.agent('codex-翻譯')
  await page.goto(`/agents/${id}/info`)
  await expect(info(page).getByRole('heading', { name: '沒有你看得到的群組' })).toBeVisible()
  await expect(info(page)).not.toContainText('0 個群組')
  await expect(info(page)).toContainText('要加進或移出群組，請到那個群組的資料。')
})

test('the connect page lets go of a group that was lost', async ({ page, mock }) => {
  await mock.signIn('chen@example.com')
  await page.goto(`/me/connect?group=${API}`)
  const picked = main(page).getByRole('combobox').filter({ has: page.locator(`option[value="${API}"]`) })
  await expect(picked).toHaveValue(API)
  await expect(main(page).getByText(tr('connect.setup.needGroup'))).toHaveCount(0)
  await remove(mock, 'chen')
  await expect(main(page).locator(`option[value="${API}"]`)).toHaveCount(0)
  await expect(main(page).getByText(tr('connect.setup.needGroup'))).toBeVisible()
})

test.describe('as somebody who is taken out', () => {
  test.use({ me: 'chen@example.com' })

  test('a public agent of one\'s own that is inside already leaves nothing to add', async ({ page, mock }) => {
    await mock.do('setPublic', await uid(mock, 'chen'), (await mock.agent('opencode-重構')).id, true)
    await page.goto(`/g/${API}/info`)
    await info(page).getByRole('button', { name: '加入公用 agent' }).click()
    await opened(page, '加入公用 agent')
    await dialog(page).getByRole('button', { name: /opencode-重構/ }).click()
    await expect(info(page).getByRole('link', { name: /opencode-重構/ })).toBeVisible()
    await expect(info(page).getByRole('button', { name: '加入公用 agent' })).toHaveCount(0)
    await expect(info(page).getByRole('heading', { name: /個 agent$/ })).toBeFocused()
  })

  test('the pages of an agent that goes out of sight say so, and its chat keeps its name in the tab', async ({ page, mock }) => {
    const lead = await mock.agent('claude-後端')
    await page.goto(`/agents/${lead.id}`)
    await expect(main(page).getByRole('heading', { name: 'claude-後端' })).toBeVisible()
    await mock.signIn()
    await hideFromChen(mock)
    await mock.signIn('chen@example.com')
    await expect(main(page).getByRole('alert')).toHaveText(tr('errors.AGENT_NOT_FOUND'))
    await expect(main(page)).not.toContainText('載入中')
    await expect(main(page).locator('article')).toHaveCount(0)

    await page.goto('/chats')
    await list(page).getByRole('link', { name: /codex-測試/ }).click()
    await expect(page).toHaveTitle(/codex-測試/)
  })

  test('the lead that this user could write to goes out of sight: said, not loading for ever', async ({ page, mock }) => {
    const lead = await mock.agent('claude-後端')
    await handOver(mock, 'lin', 'chen')
    await page.goto(`/a/${lead.id}`)
    await expect(composer(page)).toBeVisible()
    await mock.signIn()
    for (const { id, public: open } of ((await (await mock.get('/api/groups')).json()) as { items: { id: string; public: boolean }[] }).items)
      if (!open && id !== API) await remove(mock, 'chen', id)
    await mock.signIn('chen@example.com')
    await handOver(mock, 'chen', 'lin')
    await remove(mock, 'chen')
    await expect(main(page).getByRole('alert')).toHaveText(tr('errors.AGENT_NOT_FOUND'))
  })

  test('the filter of a search and of the log lets go of a lost group', async ({ page, mock }) => {
    await page.goto(`/search?q=${encodeURIComponent('的')}&group=${API}`)
    const hits = main(page).getByRole('list', { name: '搜尋結果' }).getByRole('listitem')
    await expect(hits.first()).toContainText(GROUP)
    await remove(mock, 'chen')
    await expect(page).toHaveURL(/\/search\?q=[^&]+$/)
    await expect(main(page).getByRole('combobox', { name: '群組' })).toHaveValue('')
    await expect(hits.first()).toBeVisible()
    await expect(hits.filter({ hasText: GROUP })).toHaveCount(0)

    const other = await gid(mock, '資料標註')
    await page.goto(`/log?group=${other}`)
    await expect(main(page).getByRole('combobox', { name: '群組' })).toHaveValue(other)
    await remove(mock, 'chen', other)
    await expect(page).toHaveURL('/log')
    await expect(main(page).getByRole('combobox', { name: '群組' })).toHaveValue('')
    await expect(main(page).getByRole('alert')).toHaveCount(0)
  })

  test('taken out by mistake and asked in again: what was not sent stands where it was written', async ({ page, mock }) => {
    await page.goto(`/g/${API}`)
    await composer(page).getByLabel('訊息內容').fill('結帳頁我來改。')
    await remove(mock, 'chen')
    await expect(main(page)).toContainText('結帳頁我來改。')
    await mock.do('invite', await uid(mock, 'lin'), API, 'chen@example.com')
    await expect(bubble(page, '合約測試')).toBeVisible()
    await expect(composer(page).getByLabel('訊息內容')).toHaveValue('結帳頁我來改。')
  })
})
