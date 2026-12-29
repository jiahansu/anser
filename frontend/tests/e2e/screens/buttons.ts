/** Screens for the sake of their buttons: states with one that no other list reaches. Walked by `../screens.spec.ts` and
    `../buttons.spec.ts`. */
import type { Page } from '@playwright/test'
import { API, choose, expect, info, main, more, opened, tr, updated, type Mock } from '../app.ts'
import { askOne, card } from './g6.ts'
import { agentPath, groupPath, type Screen } from './shared.ts'

/** One route of the API answers with an error; the rest of the page stands. */
const failing = (path: RegExp) => (_mock: Mock, page: Page) => page.route(path, (route) => route.fulfill({ status: 500, json: {} }))
const failed = (name: string, path: Screen['path'], api: RegExp): Screen => ({ name: `failed-${name}`, path, before: failing(api) })
const failedLater = (name: string, path: string, api: RegExp): Screen => ({ ...failed(name, '/me', api), after: async (page) => {
  await page.goto(path)
  await expect(main(page).getByRole('alert')).toBeVisible()
} })
const press = (page: Page, name: string) => page.getByRole('button', { name }).click()
const ENDING = 'claude-後端'
const HELPER = '公用助理'
const PLAIN = 'refunds 的舊資料要怎麼處理？'

export const screens: Screen[] = [
  { name: 'new-version', path: `/g/${API}`, after: async (page, mock) => {
    await updated(page)
    await mock.do('dropStreams')
    await expect(page.getByText(tr('shell.live.newer'))).toBeVisible({ timeout: 10_000 })
  } },
  failed('agents', '/agents', /\/api\/agents(\?|$)/),
  failed('agent', agentPath('codex-測試', '/agents'), /\/api\/agents\/[^/?]+$/),
  failed('direct', agentPath('claude-後端', '/a'), /\/api\/agents\/[^/?]+$/),
  failed('messages', `/g/${API}`, /\/api\/groups\/[^/]+\/messages/),
  failed('log', '/log', /\/api\/ops/),
  failed('search', '/search?q=refunds', /\/api\/search/),
  failed('users', '/me/users', /\/api\/admin\/(users|domains)/),
  failed('standing', '/me/standing', /\/api\/standing-agents/),
  failed('connect', '/me/connect', /\/api\/connect$/),
  { ...failed('login', '/login', /\/api\/auth\/options/), me: null },
  ...[{ name: 'login-languages', path: '/login', me: null }, { name: 'profile-languages', path: '/me/profile' }].map((screen): Screen => ({ ...screen, after: async (page) => {
    await main(page).locator('[aria-haspopup=menu]').click()
    await expect(main(page).getByRole('menu')).toBeVisible()
  } })),
  // Their titles say "Loading" beside the error, which the walk would wait for: opened from another page.
  failedLater('group', `/g/${API}`, /\/api\/groups\/[^/?]+$/),
  failedLater('todo', '/todo', /\/api\/todo$/),
  { name: 'log-end', path: '/log', after: async (page) => {
    await main(page).getByRole('button', { name: tr('log.more') }).scrollIntoViewIfNeeded()
  } },
  { name: 'search-end', path: '/search?q=%E6%89%B9', after: async (page) => {
    await main(page).getByRole('button', { name: tr('search.more') }).scrollIntoViewIfNeeded()
  } },
  { name: 'users-more', path: '/me/users', before: (_mock, page) => page.route(/\/api\/admin\/users$/, async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { items: { id: string }[] }
    await route.fulfill({ response, json: { ...body, next: body.items.at(-1)!.id } })
  }), after: (page) => main(page).getByRole('button', { name: tr('users.list.more') }).scrollIntoViewIfNeeded() },
  { name: 'group-older', path: groupPath('資料標註'), before: failing(/before=/), after: async (page) => {
    await main(page).locator('.scroller').evaluate((el) => (el.scrollTop = 0))
    await expect(main(page).getByRole('alert')).toBeVisible()
  } },
  { name: 'standing-disabled', path: '/me/standing', before: async (mock) => {
    const me = (await mock.user('lin@example.com')).id
    await mock.do('addStanding', me, '報表助理', 'hermes')
    const { items } = (await (await mock.get('/api/standing-agents')).json()) as { items: { id: string; name: string }[] }
    await mock.do('updateStanding', me, items.find((agent) => agent.name === '報表助理')!.id, { disabled: true })
  } },
  // Choices to press at once: as many as there may be, and one that no row has room for.
  { name: 'question-four', path: `/g/${API}`, before: (mock) => mock.do('ask', ENDING, 'API v2 遷移', PLAIN, ['保留', '搬走', '刪掉', '先問客服']) },
  { name: 'question-long', path: `/g/${API}`, before: (mock) => mock.do('ask', ENDING, 'API v2 遷移', PLAIN, ['保留在原來的表，加一個欄位說明它們是舊資料', '搬到封存庫', '刪掉']) },
  { name: 'todo-question-four', path: '/todo', before: (mock) => mock.do('ask', ENDING, 'API v2 遷移', PLAIN, ['保留', '搬走', '刪掉', '先問客服']), after: (page) => card(page).scrollIntoViewIfNeeded() },
  // Its own words were on the way when the terminal answered.
  { name: 'question-overtaken', path: '/todo', typed: ['搬到封存庫就好'], before: (mock) => mock.do('ask', ENDING, 'API v2 遷移', PLAIN), after: async (page, mock) => {
    await card(page).getByRole('textbox').fill('搬到封存庫就好')
    const { items } = (await (await mock.get('/api/questions')).json()) as { items: { id: string; agent: { name: string } }[] }
    await mock.do('settleInCli', items.find(({ agent }) => agent.name === ENDING)!.id, '刪掉')
    await expect(card(page).getByRole('alert')).toBeVisible()
  } },
  { name: 'form-colleague-open', path: '/todo', before: (mock) => askOne(mock, '現在可以重啟測試資料庫嗎？', { template: 'agree_disagree' }), after: (page) => card(page).scrollIntoViewIfNeeded() },
  // Typed where it stands, with the warning that takes the most room; and a lead that waits to be published.
  { name: 'group-info-rename', path: `/g/${API}/info`, after: async (page) => {
    await info(page).getByRole('button', { name: tr('common.action.renameOne', { name: 'API v2 遷移' }) }).click()
    await info(page).getByLabel(tr('group.name.label')).fill('實驗沙盒')
    await expect(info(page).getByText(tr('group.name.taken'))).toBeVisible()
  } },
  { name: 'group-info-lead-chosen', path: `/g/${API}/info`, after: async (page) => {
    await info(page).getByRole('combobox').selectOption({ index: 2 })
    await expect(info(page).getByRole('button', { name: tr('groupInfo.lead.publishAria') })).toBeVisible()
  } },
  { name: 'dialog-take-out', path: groupPath('前端改版', '/info'), after: async (page) => {
    await info(page).getByRole('button', { name: tr('groupInfo.takeOut.aria', { name: HELPER }) }).click()
    await opened(page, tr('groupInfo.takeOut.title', { name: HELPER }))
  } },
  { name: 'dialog-disable-user', path: '/me/users', after: async (page) => {
    await choose(page, 'chen@example.com', tr('users.disable.aria', { email: 'chen@example.com' }))
    await opened(page, tr('users.disable.title', { email: 'chen@example.com' }))
  } },
  { name: 'users-menu-unused', path: '/me/users', before: (mock) => mock.do('addUser', 'sun@example.com', 'sun', 'active'), after: async (page) => {
    await more(page, 'sun@example.com').click()
    await expect(page.getByRole('menuitem').first()).toBeFocused()
  } },
  { name: 'dialog-withdraw-user', path: '/me/users', before: (mock) => mock.do('addUser', 'sun@example.com', 'sun', 'active'), after: async (page) => {
    await choose(page, 'sun@example.com', tr('users.withdraw.aria', { email: 'sun@example.com' }))
    await opened(page, tr('users.withdraw.title', { email: 'sun@example.com' }))
  } },
  { name: 'standing-rename', path: '/me/standing', after: async (page) => {
    await press(page, tr('common.action.renameOne', { name: HELPER }))
    await expect(main(page).getByRole('textbox', { name: tr('common.label.name'), exact: true }).first()).toBeFocused()
  } },
  { name: 'standing-more', path: '/me/standing', after: async (page) => {
    await more(page, HELPER).click()
    await expect(page.getByRole('menuitem').first()).toBeFocused()
  } },
  { name: 'users-menu', path: '/me/users', after: async (page) => {
    await more(page, 'chen@example.com').click()
    await expect(page.getByRole('menuitem').first()).toBeFocused()
  } },
  { name: 'dialog-rotate-key', path: '/me/standing', after: async (page) => {
    await choose(page, HELPER, tr('standing.rotate.aria', { name: HELPER }))
    await opened(page, tr('standing.rotate.title', { name: HELPER }))
  } },
  { name: 'dialog-disable-standing', path: '/me/standing', after: async (page) => {
    await choose(page, HELPER, tr('standing.disable.aria', { name: HELPER }))
    await opened(page, tr('standing.disable.title', { name: HELPER }))
  } },
]
