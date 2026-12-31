/** What stays right on the page while a group changes hands, is made private or goes out of sight: open dialogs, filters,
    choices and words that were true a moment ago. */
import type { Page } from '@playwright/test'
import { API, atRest, bubble, composer, deaf, dialog, expect, info, list, main, type Mock, more, opened, openInfo, tr, test } from './app.ts'
import { announceIn } from './screens/shared.ts'
import { colleagues, hideFromChen, inviting, outsider, people } from './screens/people.ts'

const GROUP = 'API v2 遷移'
/** Public, and chen's. */
const WEB = '前端改版'
const uid = async (mock: Mock, name: string) => (await mock.do<'userByEmail', { id: string }>('userByEmail', `${name}@example.com`)).id
const gid = async (mock: Mock, name: string) => (await mock.do<'groupNamed', { id: string }>('groupNamed', name)).id
const remove = async (mock: Mock, name: string, group = API) => mock.do('removePerson', await uid(mock, 'lin'), group, await uid(mock, name))
const handOver = async (mock: Mock, from: string, to: string) => mock.do('handOver', await uid(mock, from), API, await uid(mock, to))
const choose = async (page: Page, name: string, action: string) => {
  await more(page, name).click()
  await page.getByRole('menuitem', { name: action, exact: true }).click()
}
const toast = (page: Page) => page.locator('ion-toast')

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
    const open = await gid(mock, WEB)
    await page.goto(`/g/${open}/info`)
    const box = people(page).getByRole('checkbox', { name: '公開群組' })
    await expect(box).toBeChecked()
    await mock.do('sendFromUser', await uid(mock, 'wu'), { group: open }, '我也看一下。')
    await box.click()
    await opened(page, `把「${WEB}」改回私人？`)
    await expect(dialog(page).getByRole('listitem').filter({ hasText: 'wu@example.com' })).toBeVisible()
    await dialog(page).getByRole('button', { name: '取消' }).click()
    await expect(dialog(page)).toHaveCount(0)

    // Who stays could not be read: that is said, and nothing is asked.
    await page.route(`**/api/groups/${open}`, (route) => route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'x' } } }))
    await box.click()
    await expect(people(page).getByRole('alert')).not.toBeEmpty()
    await expect(dialog(page)).toHaveCount(0)
  })

  for (const heard of [true, false]) {
    test(`keeps nobody in it whom the open question did not name, whether the page ${heard ? 'heard' : 'has not heard'} of them`, async ({ page, mock }) => {
      await colleagues(mock)
      await outsider(mock)
      const [open, chen] = [await gid(mock, WEB), await uid(mock, 'chen')]
      if (!heard) await deaf(page)
      await page.goto(`/g/${open}/info`)
      await people(page).getByRole('checkbox', { name: '公開群組' }).click()
      await opened(page, `把「${WEB}」改回私人？`)
      const [names, confirm] = [dialog(page).getByRole('listitem'), dialog(page).getByRole('button', { name: '改回私人' })]
      const wu = names.filter({ hasText: 'wu@example.com' })
      await expect(wu).toHaveCount(0)
      await mock.do('sendFromUser', await uid(mock, 'wu'), { group: open }, '我也看一下。')
      await mock.do('addMember', chen, open, (await mock.agent('codex-翻譯')).id)
      // A name that comes into the list may go unread, too.
      if (heard) await expect(wu).toBeVisible()

      await confirm.click()
      await expect(dialog(page).getByRole('alert')).toHaveText('還沒改回私人：改回後 wu、tsai 也看得到這個群組。請再看一次名單。')
      await expect(wu).toBeVisible()
      await expect(names.filter({ hasText: 'codex-翻譯（tsai）' })).toBeVisible()
      expect((await mock.group(WEB)).public).toBe(true)

      // Fewer by now: what was read of them is enough.
      await mock.do('removePerson', chen, open, await uid(mock, 'wu'))
      await confirm.click()
      await expect(toast(page)).toContainText('群組已改回私人')
      await expect(dialog(page)).toHaveCount(0)
      expect((await mock.group(WEB)).public).toBe(false)
    })
  }

  test('names an address that is still invited, and one that waits since the question', async ({ page, mock }) => {
    await colleagues(mock)
    const [open, chen, lin] = [await gid(mock, WEB), await uid(mock, 'chen'), await uid(mock, 'lin')]
    const box = people(page).getByRole('checkbox', { name: '公開群組' })
    const waits = dialog(page).getByText('已邀請的人，登入後也看得到，包括以前的訊息：')
    await page.goto(`/g/${open}/info`)
    await box.click()
    await opened(page, `把「${WEB}」改回私人？`)
    // Nobody is invited: nothing is said of it.
    await expect(waits).toHaveCount(0)
    await dialog(page).getByRole('button', { name: '取消' }).click()

    await mock.do('invite', chen, open, 'dora@example.com')
    // Prepared and never used; disabled, it is on no list.
    await mock.do('invite', chen, open, (await mock.do<'addUser', { email: string }>('addUser', 'pia@example.com', 'pia', 'active')).email)
    await mock.do('decideUser', lin, await uid(mock, 'pia'), 'disable')
    await box.click()
    await opened(page, `把「${WEB}」改回私人？`)
    await expect(waits).toBeVisible()
    const names = dialog(page).getByRole('listitem')
    await expect(names.filter({ hasText: 'dora@example.com' })).toBeVisible()
    await expect(names.filter({ hasText: 'pia@example.com' })).toHaveCount(0)
    await mock.do('withdrawUser', lin, await uid(mock, 'pia'))
    await dialog(page).getByRole('button', { name: '改回私人' }).click()
    await expect(dialog(page).getByRole('alert')).toHaveText('還沒改回私人：改回後 pia@example.com 也看得到這個群組。請再看一次名單。')
    await expect(names.filter({ hasText: 'pia@example.com' })).toBeVisible()
    expect((await mock.group(WEB)).public).toBe(true)
    await dialog(page).getByRole('button', { name: '改回私人' }).click()
    await expect(toast(page)).toContainText('群組已改回私人')
    await expect(people(page).getByRole('listitem').filter({ hasText: '還沒開始使用雁書' })).toHaveCount(2)
  })

  for (const shown of [true, false]) {
    test(`who went off the open list and is back is new again, ${shown ? 'shown' : 'not shown'} there by then`, async ({ page, mock }) => {
      await colleagues(mock)
      await outsider(mock)
      const [open, chen, wu, { id: agent }] = [await gid(mock, WEB), await uid(mock, 'chen'), await uid(mock, 'wu'), await mock.agent('codex-翻譯')]
      const comes = async () => {
        await mock.do('sendFromUser', wu, { group: open }, '我也看一下。')
        await mock.do('addMember', chen, open, agent)
      }
      await comes()
      let silent = false
      const answers: Promise<unknown>[] = []
      if (!shown)
        await page.route(`**/api/groups/${open}`, (route) => {
          if (route.request().method() !== 'GET') return route.fallback()
          if (silent) return route.abort()
          answers.push(route.request().response())
          return route.fallback()
        })
      await page.goto(`/g/${open}/info`)
      await people(page).getByRole('checkbox', { name: '公開群組' }).click()
      await opened(page, `把「${WEB}」改回私人？`)
      const both = dialog(page).getByRole('listitem').filter({ hasText: /wu@example|codex-翻譯（tsai）/ })
      await expect(both).toHaveCount(2)
      await mock.do('removePerson', chen, open, wu)
      await mock.do('removeMember', chen, open, agent)
      await expect(both).toHaveCount(0)

      // The page asks, and has no answer yet when the button is pressed; what it asked before is answered before they come.
      silent = true
      await Promise.all(answers)
      await comes()
      if (shown) await expect(both).toHaveCount(2)
      const confirm = dialog(page).getByRole('button', { name: '改回私人' })
      await confirm.click()
      await expect(dialog(page).getByRole('alert')).toContainText('改回後 wu、tsai 也看得到')
      expect((await mock.group(WEB)).public).toBe(true)
      if (!shown) return expect(both).toHaveCount(0)

      await confirm.click()
      await expect(toast(page)).toContainText('群組已改回私人')
      expect((await mock.group(WEB)).public).toBe(false)
    })
  }

  test('pressing the box twice asks once, and whoever comes after the question is no less new', async ({ page, mock }) => {
    await colleagues(mock)
    const open = await gid(mock, WEB)
    await deaf(page)
    await page.goto(`/g/${open}/info`)
    const box = people(page).getByRole('checkbox', { name: '公開群組' })
    await expect(box).toBeChecked()
    await atRest(page)
    // The first answer comes only after the second press.
    let [asked, answer] = [0, () => {}]
    const pressed = new Promise<void>((resolve) => (answer = resolve))
    await page.route(`**/api/groups/${open}`, async (route) => {
      if (route.request().method() === 'GET' && ++asked === 1) await pressed
      await route.fallback()
    })
    await box.click()
    await expect.poll(() => asked).toBe(1)
    await box.click()
    answer()
    await opened(page, `把「${WEB}」改回私人？`)
    await atRest(page)
    expect(asked).toBe(1)
    await mock.do('sendFromUser', await uid(mock, 'wu'), { group: open }, '我也看一下。')
    await dialog(page).getByRole('button', { name: '改回私人' }).click()
    await expect(dialog(page).getByRole('alert')).toContainText('改回後 wu 也看得到')
    await dialog(page).getByRole('button', { name: '取消' }).click()
    await expect(dialog(page)).toHaveCount(0)
    expect((await mock.group(WEB)).public).toBe(true)
  })

  test('takes people off its list and hands it over; before, it is said what that means in a public one', async ({ page, mock }) => {
    await colleagues(mock)
    const [open, lin] = [await gid(mock, WEB), await uid(mock, 'lin')]
    const writes = (name: string) => uid(mock, name).then((user) => mock.do('sendFromUser', user, { group: open }, '我也看一下。'))
    await mock.do('addMember', lin, open, (await mock.agent('claude-後端')).id)
    await writes('wu')
    await page.goto(`/g/${open}/info`)
    const [card, rows] = [people(page), people(page).getByRole('listitem')]
    await expect(rows).toHaveCount(3)
    await expect(rows.first()).toHaveText(/^chen（你）擁有者/)
    await expect(card).toContainText('群組裡有 3 個人，改回私人時會留下。')
    await expect(rows.first().getByRole('button')).toHaveCount(0)

    await choose(page, 'lin', '把 lin 移出')
    await opened(page, `把 lin 移出「${WEB}」？`)
    await expect(dialog(page)).toContainText('群組是公開的，所以 lin 還是看得到，agent 也會留下。')
    await expect(dialog(page)).not.toContainText('一起離開的 agent')
    await dialog(page).getByRole('button', { name: '移出' }).click()
    await expect(toast(page)).toContainText('lin 已不在群組裡')
    await expect(rows).toHaveCount(2)
    await expect(card.getByRole('heading')).toBeFocused()
    await expect(info(page).locator('.who', { hasText: 'claude-後端' })).toBeVisible()

    // Back by writing there, as the question said.
    await writes('lin')
    await expect(rows).toHaveCount(3)
    await expect(card).toContainText('群組裡有 3 個人，改回私人時會留下。')

    await choose(page, 'wu', '把 wu 設為擁有者')
    await opened(page, '把群組交給 wu？')
    await expect(dialog(page)).toContainText('之後只有 wu 能移出人、換擁有者、改回私人和刪除群組。')
    await dialog(page).getByRole('button', { name: '設為擁有者' }).click()
    await expect(toast(page).last()).toContainText('擁有者現在是 wu')
    await expect(rows).toHaveText([/^wu擁有者/])
    await expect(card).not.toContainText('改回私人')
    for (const role of ['checkbox', 'button'] as const) await expect(card.getByRole(role)).toHaveCount(0)
    await expect(card.getByRole('heading')).toBeFocused()
  })

  test('a question about somebody ends when the group turns private meanwhile: it would say something else', async ({ page, mock }) => {
    await colleagues(mock)
    const open = await gid(mock, WEB)
    await mock.do('sendFromUser', await uid(mock, 'wu'), { group: open }, '我也看一下。')
    await page.goto(`/g/${open}/info`)
    await choose(page, 'wu', '把 wu 移出')
    await opened(page, `把 wu 移出「${WEB}」？`)
    await mock.do('makePrivate', await uid(mock, 'chen'), open)
    await expect(dialog(page)).toHaveCount(0)
    await choose(page, 'wu', '把 wu 移出')
    await expect(dialog(page)).toContainText('wu 會馬上看不到這個群組。')
  })

  test('a page that missed it asks what holds now', async ({ page, mock }) => {
    await colleagues(mock)
    const open = await gid(mock, WEB)
    await mock.do('sendFromUser', await uid(mock, 'wu'), { group: open }, '我也看一下。')
    await deaf(page)
    await page.goto(`/g/${open}/info`)
    await expect(people(page).getByRole('listitem').filter({ hasText: 'wu' })).toBeVisible()
    await atRest(page)
    await mock.do('makePrivate', await uid(mock, 'chen'), open)
    await choose(page, 'wu', '把 wu 移出')
    await expect(dialog(page)).toContainText('wu 會馬上看不到這個群組。')
    await dialog(page).getByRole('button', { name: '取消' }).click()
    // Gone meanwhile: nothing to ask.
    await mock.do('removePerson', await uid(mock, 'chen'), open, await uid(mock, 'wu'))
    await choose(page, 'wu', '把 wu 設為擁有者')
    await expect(people(page).getByRole('listitem').filter({ hasText: 'wu' })).toHaveCount(0)
    await expect(dialog(page)).toHaveCount(0)
  })
})

test('a refusal is said although the button went away with the right', async ({ page, mock }) => {
  await deaf(page)
  await page.goto(`/g/${API}/info`)
  await expect(info(page).getByRole('button', { name: '暫停群組' })).toBeVisible()
  await atRest(page)
  await handOver(mock, 'lin', 'chen')
  await info(page).getByRole('button', { name: '暫停群組' }).click()
  await expect(toast(page)).toContainText(tr('errors.FORBIDDEN'))
  await expect(info(page).getByRole('button', { name: '暫停群組' })).toHaveCount(0)
  await expect(info(page).locator('.pane-head h2')).toBeFocused()

  await handOver(mock, 'chen', 'lin')
  await page.reload()
  await info(page).getByRole('combobox').selectOption({ label: 'codex-測試' })
  await atRest(page)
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

  test('the pages of an agent that goes out of sight say so, and its chat keeps its name in the tab', async ({ page, mock }) => {
    const lead = await mock.agent('claude-後端')
    await page.goto(`/agents/${lead.id}`)
    await expect(main(page).getByRole('heading', { name: 'claude-後端' })).toBeVisible()
    await hideFromChen(mock)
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
