/** Screens of who sees a group: its people for the owner and for the others, invitations, what is asked before, and a group
    that is not there. Walked by `../screens.spec.ts`. */
import type { Locator, Page } from '@playwright/test'
import { API, dialog, expect, info, list, main, type Mock, more, opened, tr } from '../app.ts'
import { VERSIONS } from '../../../src/lib/versions.ts'
import { groupPath, type Screen } from './shared.ts'

const GROUP = 'API v2 遷移'
/** Public, and chen's. */
const WEB = '前端改版'
const lin = async (mock: Mock) => (await mock.user('lin@example.com')).id
/** Colleagues with an account; the first ones are taken in. */
export async function colleagues(mock: Mock, inside: string[] = []): Promise<void> {
  for (const name of ['wu', 'tsai', 'hsu', 'liu', 'huang', 'kuo']) await mock.do('addUser', `${name}@example.com`, name, 'active')
  for (const name of inside) await mock.do('invite', await lin(mock), API, `${name}@example.com`)
}
/** The same with a first sign-in behind them: whoever can be written to in private. */
export async function writing(mock: Mock, inside: string[] = []): Promise<void> {
  await colleagues(mock, inside)
  for (const name of ['wu', 'tsai', 'hsu', 'liu', 'huang', 'kuo']) await mock.do('signIn', `${name}@example.com`)
}
/** A private chat between lin and hsu, the end of it unread by lin; what lin wrote is read by hsu. */
export async function lunch(mock: Mock): Promise<{ me: string; hsu: string }> {
  await writing(mock)
  const [me, hsu] = await Promise.all(['lin', 'hsu'].map(async (name) => (await mock.do<'userByEmail', { id: string }>('userByEmail', `${name}@example.com`)).id)) as [string, string]
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  await mock.do('sendToPerson', hsu, me, '下午的示範你會在嗎？', null, null, at(42))
  const { id } = await mock.do<'sendToPerson', { id: string }>('sendToPerson', me, hsu, '會，我三點到。投影片放在 docs/demo.md。', null, null, at(40))
  await mock.do('readPerson', hsu, me, id)
  await mock.do('readPerson', me, hsu, id)
  await mock.do('sendToPerson', hsu, me, '好，我先看一遍。', null, null, at(5))
  return { me, hsu }
}
const chat = async (mock: Mock) => `/p/${(await mock.do<'userByEmail', { id: string }>('userByEmail', 'hsu@example.com')).id}`

/** Two people write in the public group, so its owner has them on the list. */
async function known(mock: Mock): Promise<void> {
  await colleagues(mock)
  const { id: group } = await mock.group(WEB)
  for (const name of ['lin', 'wu']) await mock.do('sendFromUser', (await mock.do<'userByEmail', { id: string }>('userByEmail', `${name}@example.com`)).id, { group }, '深色模式我也看一下。')
}
/** A public agent whose user is not in the group. */
export async function outsider(mock: Mock): Promise<void> {
  const codes = ['T5V-8KD', 'B2B-2B2', 'R4T-9WX']
  const [code] = codes
  const join = await mock.do<'requestJoin', { id: string }>('requestJoin', 'codex-翻譯', 'codex', 'tsai@example.com', null, '翻譯', code, true, codes, true)
  await mock.do('decideJoin', (await mock.do<'userByEmail', { id: string }>('userByEmail', 'tsai@example.com')).id, join.id, true, code)
}
/** Not seen by chen from now on; at the end of its private chat there is a message. Looked up by lin, but chen is signed in again
    before anything changes: an open page asks anew at each change, as whoever is signed in then. */
export async function hideFromChen(mock: Mock): Promise<void> {
  await mock.signIn()
  const [me, agent] = [await lin(mock), (await mock.agent('codex-測試')).id]
  const chen = await mock.do<'userByEmail', { id: string }>('userByEmail', 'chen@example.com')
  const { items: groups } = (await (await mock.get('/api/groups')).json()) as { items: { id: string; public: boolean }[] }
  await mock.signIn('chen@example.com')
  await mock.do('setPublic', me, agent, true)
  await mock.do('sendFromUser', chen.id, { agent }, 'refunds 的測試有哪些？')
  await mock.do('say', 'codex-測試', { to: 'chen@example.com' }, '目前 12 個，都在 tests/refunds。')
  await mock.do('setPublic', me, agent, false)
  for (const group of groups) if (!group.public) await mock.do('removePerson', me, group.id, chen.id)
}

export const people = (page: Page): Locator => info(page).getByRole('region', { name: tr('people.aria') })
/** One of the two actions behind the "⋯" of a person. */
const act = (person: string, action: 'give' | 'remove', title: string): Screen['after'] => async (page) => {
  await more(page, person).click()
  await page.getByRole('menuitem', { name: tr(`people.${action}.aria`, { name: person }), exact: true }).click()
  await opened(page, title)
}
export const inviting = async (page: Page, typed = '') => {
  await people(page).getByRole('button', { name: tr('common.action.inviteColleague') }).click()
  await opened(page, tr('invite.title', { group: GROUP }))
  if (typed) await dialog(page).getByLabel(tr('invite.field')).fill(typed)
}
const invite = (page: Page, name: string) => dialog(page).getByRole('button', { name: tr('invite.aria', { name }), exact: true })

export const screens: Screen[] = [
  { name: 'people-many', path: `/g/${API}/info`, before: async (mock) => {
    await colleagues(mock, ['wu', 'tsai', 'hsu', 'liu', 'huang'])
    await mock.do('invite', await lin(mock), API, 'new.colleague@example.com')
  }, after: (page) => people(page).getByText(tr('people.others', { n: 3 })).click() },
  { name: 'people-menu', path: `/g/${API}/info`, before: (mock) => colleagues(mock, ['wu']), after: async (page) => {
    await more(page, 'chen').click()
    await expect(page.getByRole('menuitem')).toHaveCount(2)
  } },
  { name: 'group-public-owner', path: groupPath(WEB, '/info'), me: 'chen@example.com', before: known },
  { name: 'group-public-others', path: groupPath(WEB, '/info') },
  { name: 'dialog-invite', path: `/g/${API}/info`, before: (mock) => colleagues(mock), after: async (page) => {
    await inviting(page, 'hs')
    await expect(invite(page, 'hsu')).toBeVisible()
  } },
  { name: 'dialog-invite-email', path: `/g/${API}/info`, before: (mock) => colleagues(mock), after: async (page) => {
    await inviting(page, 'new.colleague@example.com')
    await expect(invite(page, 'new.colleague@example.com')).toBeVisible()
  } },
  { name: 'dialog-invite-inside', path: `/g/${API}/info`, after: async (page) => {
    await inviting(page, 'chen')
    await expect(dialog(page).getByRole('status')).toContainText('chen')
  } },
  { name: 'dialog-invite-done', path: `/g/${API}/info`, before: (mock) => colleagues(mock), after: async (page) => {
    await inviting(page, 'hsu')
    await invite(page, 'hsu').click()
    await opened(page, tr('invite.done.title', { name: 'hsu' }))
  } },
  { name: 'dialog-hand-over', path: `/g/${API}/info`, after: (page, mock, narrow) => act('chen', 'give', tr('people.give.title', { name: 'chen' }))!(page, mock, narrow) },
  { name: 'dialog-remove-person', path: `/g/${API}/info`, after: (page, mock, narrow) => act('chen', 'remove', tr('people.remove.title', { name: 'chen', group: GROUP }))!(page, mock, narrow) },
  { name: 'dialog-hand-over-public', path: groupPath(WEB, '/info'), me: 'chen@example.com', before: known, after: (page, mock, narrow) => act('wu', 'give', tr('people.give.title', { name: 'wu' }))!(page, mock, narrow) },
  { name: 'dialog-remove-person-public', path: groupPath(WEB, '/info'), me: 'chen@example.com', before: known, after: (page, mock, narrow) => act('wu', 'remove', tr('people.remove.title', { name: 'wu', group: WEB }))!(page, mock, narrow) },
  { name: 'dialog-make-public', path: `/g/${API}/info`, after: async (page) => {
    await people(page).getByRole('checkbox').click()
    await opened(page, tr('people.public.title', { group: GROUP }))
  } },
  { name: 'dialog-make-private', path: `/g/${API}/info`, before: async (mock) => {
    await colleagues(mock, ['wu', 'hsu'])
    await outsider(mock)
    await mock.do('addMember', await lin(mock), API, (await mock.agent('codex-翻譯')).id)
    await mock.do('setGroupPublic', await lin(mock), API, true)
  }, after: async (page) => {
    await people(page).getByRole('checkbox').click()
    await opened(page, tr('people.private.title', { group: GROUP }))
  } },
  { name: 'dialog-make-private-invited', path: groupPath(WEB, '/info'), me: 'chen@example.com', before: async (mock) => {
    await known(mock)
    const chen = await mock.do<'userByEmail', { id: string }>('userByEmail', 'chen@example.com')
    for (const email of ['dora@example.com', 'maximiliane.oberhuber-lindenthal@subsidiary.example.com']) await mock.do('invite', chen.id, (await mock.group(WEB)).id, email)
  }, after: async (page) => {
    await people(page).getByRole('checkbox').click()
    await opened(page, tr('people.private.title', { group: WEB }))
  } },
  { name: 'dialog-make-private-more', path: groupPath(WEB, '/info'), me: 'chen@example.com', before: known, after: async (page, mock) => {
    await people(page).getByRole('checkbox').click()
    await opened(page, tr('people.private.title', { group: WEB }))
    await mock.do('sendFromUser', (await mock.do<'userByEmail', { id: string }>('userByEmail', 'tsai@example.com')).id, { group: (await mock.group(WEB)).id }, '深色模式我也看一下。')
    await dialog(page).getByRole('button', { name: tr('people.private.action') }).click()
    await expect(dialog(page).getByRole('alert')).toHaveText(tr('errors.MORE_WOULD_STAY', { names: 'tsai' }))
  } },
  { name: 'dialog-leave', path: `/g/${API}/info`, me: 'chen@example.com', after: async (page) => {
    await people(page).getByRole('button', { name: tr('people.leave.action') }).click()
    await opened(page, tr('people.leave.title', { group: GROUP }))
  } },
  { name: 'dialog-add-outsider', path: `/g/${API}/info`, before: async (mock) => {
    await colleagues(mock)
    await outsider(mock)
  }, after: async (page) => {
    await info(page).getByRole('button', { name: tr('addAgent.title') }).click()
    await opened(page, tr('addAgent.title'))
    await expect(dialog(page).getByText(tr('addAgent.outsider', { name: 'tsai' }))).toBeVisible()
  } },
  { name: 'group-paused-others', path: groupPath('夜間回歸'), me: 'chen@example.com' },
  { name: 'group-others-writing', path: `/g/${API}`, me: 'chen@example.com', before: async (mock) => {
    const chen = await mock.do<'userByEmail', { id: string }>('userByEmail', 'chen@example.com')
    await mock.do('sendFromUser', chen.id, { group: API }, '結帳頁我來改，今天下班前會好。')
  } },
  { name: 'group-people-events', path: `/g/${API}`, before: async (mock) => {
    await colleagues(mock, ['wu', 'tsai'])
    await mock.do('removePerson', await lin(mock), API, (await mock.user('wu@example.com')).id)
    await mock.do('setGroupPublic', await lin(mock), API, true)
    await mock.do('makePrivate', await lin(mock), API)
    await mock.do('handOver', await lin(mock), API, (await mock.user('tsai@example.com')).id)
  } },
  { name: 'group-missing-unsent', path: `/g/${API}`, me: 'chen@example.com', typed: ['結帳頁我來改，今天下班前會好。'], after: async (page, mock) => {
    await main(page).getByRole('textbox', { name: tr('composer.text'), exact: true }).fill('結帳頁我來改，今天下班前會好。')
    const [owner, chen] = await Promise.all(['lin', 'chen'].map((name) => mock.do<'userByEmail', { id: string }>('userByEmail', `${name}@example.com`)))
    await mock.do('removePerson', owner!.id, API, chen!.id)
    await expect(main(page).getByText(tr('group.unsent'))).toBeVisible()
  } },
  { name: 'people-list', path: '/people', before: (mock) => writing(mock) },
  { name: 'people-list-none', path: '/people', before: (mock) => writing(mock), after: async (page) => {
    await list(page).getByRole('searchbox').fill('zz')
    await expect(list(page).getByText(tr('person.list.none'))).toBeVisible()
  } },
  { name: 'person', path: chat, before: async (mock) => void (await lunch(mock)) },
  { name: 'person-empty', path: chat, before: (mock) => writing(mock) },
  { name: 'person-disabled', path: chat, before: async (mock) => {
    const { me, hsu } = await lunch(mock)
    await mock.do('decideUser', me, hsu, 'disable')
  } },
  { name: 'chats-people', path: '/chats', before: async (mock) => void (await lunch(mock)) },
  { name: 'chats-people-twins', path: '/chats', typed: ['明天換我報告。'], before: async (mock) => {
    const { me } = await lunch(mock)
    await mock.do('sendToPerson', (await mock.do<'addUser', { id: string }>('addUser', 'hsu@example.org', 'hsu', 'active')).id, me, '明天換我報告。')
  } },
  { name: 'chats-search-people', path: '/chats', before: (mock) => writing(mock), after: async (page) => {
    await list(page).getByRole('searchbox').fill('hs')
    await expect(list(page).getByRole('link', { name: /hsu/ })).toBeVisible()
  } },
  { name: 'group-people-chat', path: `/g/${API}/info`, before: async (mock) => {
    await mock.do('addUser', 'maximiliane.oberhuber-lindenthal@subsidiary.example.com', 'Maximiliane Oberhuber-Lindenthal', 'active')
    await mock.do('signIn', 'maximiliane.oberhuber-lindenthal@subsidiary.example.com')
    await mock.do('invite', await lin(mock), API, 'maximiliane.oberhuber-lindenthal@subsidiary.example.com')
  } },
  { name: 'news-one', path: '/chats', before: (mock) => mock.do('setNewsSeen', 'lin@example.com', VERSIONS[1]!.version), after: (page) => opened(page, tr('about.notes.heading')) },
  { name: 'news-several', path: '/chats', before: (mock) => mock.do('setNewsSeen', 'lin@example.com', '1.0.0'), after: (page) => opened(page, tr('about.notes.heading')) },
  { name: 'direct-hidden', path: '/chats', before: hideFromChen, after: async (page) => {
    await list(page).getByRole('link', { name: 'codex-測試' }).click()
    await expect(main(page).getByText(tr('direct.hidden', { name: 'codex-測試' }))).toBeVisible()
  } },
]
