/** Screens of the computers with a launcher, and of what one of them opens: from the list, from the to-do, from an agent. Walked by
    `../screens.spec.ts`. */
import type { Page } from '@playwright/test'
import { API, dialog, expect, main, opened, tr, type Mock } from '../app.ts'
import type { Screen } from './shared.ts'

const LIN = 'lin@example.com'
const WHY = '補測試、改說明文件和翻譯可以同時做。'
/** Two computers that are there and one that is not; from now on each step is said. `cut`: one was started again just now. */
export async function computers(mock: Mock, cut = false): Promise<string> {
  const lid = await mock.do<'launcher', string>('launcher', 'scene', LIN, cut)
  await mock.do('launcher', 'hold')
  return lid
}
export const said = (mock: Mock, name: string, state: string, facts: Record<string, string> = {}) => mock.do('launcher', 'said', name, state, facts)
/** An agent on a computer asks for three new ones, one as what nobody there knows, and for one that is closed. */
export async function asks(mock: Mock): Promise<string> {
  await computers(mock)
  return mock.do<'askToInvite', string>('askToInvite', '網站', 'API v2 遷移', ['測試', '說明文件', '翻譯'], WHY, [], { as: { 測試: 'opus 5.6 xhigh', 翻譯: 'gpt 7 high' }, closed: ['簡報'] })
}
const top = (page: Page, kind: string) => main(page).locator(`.item[data-kind=${kind}]`).evaluate((el) => el.scrollIntoView({ block: 'start' }))
export const launch = async (page: Page) => {
  await page.getByRole('button', { name: tr('agentList.connect') }).first().click()
  await page.getByRole('menuitem', { name: tr('computer.launch.open') }).click()
  await opened(page, tr('computer.launch.title'))
}
const info = (name: string): Screen['path'] => async (mock) => (await computers(mock), `/agents/${(await mock.agent(name)).id}/info`)

export const screens: Screen[] = [
  { name: 'computers-none', path: '/computers' },
  { name: 'computers', path: '/computers', before: (mock) => computers(mock) },
  { name: 'computer', path: async (mock) => `/computers/${await computers(mock)}` },
  { name: 'computer-rules', path: async (mock) => `/computers/${await computers(mock)}`, after: async (page) => {
    await main(page).locator('summary').click()
    await main(page).getByText(tr('computer.rules.version')).scrollIntoViewIfNeeded()
  } },
  { name: 'computer-waits', path: async (mock) => `/computers/${await computers(mock)}`, after: async (page, mock) => {
    await main(page).getByRole('button', { name: tr('computer.page.startAria', { name: '簡報' }) }).click()
    await expect(main(page)).toContainText(tr('computer.state.asked'))
    await said(mock, '簡報', 'open', { waits_for: 'permission' })
    await main(page).getByRole('button', { name: tr('computer.waits.permission') }).click()
  } },
  { name: 'dialog-remove-computer', path: async (mock) => `/computers/${await computers(mock)}`, after: async (page) => {
    await main(page).getByRole('button', { name: tr('computer.remove.action') }).click()
    await opened(page, tr('computer.remove.title', { name: 'MacBook-Pro' }))
  } },
  { name: 'computer-add', path: '/computers/new' },
  { name: 'computer-add-agent', path: '/computers/new', after: (page) => main(page).getByRole('tab', { name: tr('computer.setup.agent') }).click() },
  { name: 'todo-computer', path: '/todo', before: (mock) => mock.do('launcher', 'scenePair', LIN), after: (page) => top(page, 'launchers') },
  { name: 'todo-cut', path: '/todo', before: (mock) => computers(mock, true), after: (page) => top(page, 'cut_off') },
  { name: 'todo-cut-begun', path: '/todo', before: (mock) => computers(mock, true), after: async (page, mock) => {
    await main(page).getByRole('button', { name: tr('computer.cut.restoreAria', { computer: 'MacBook-Pro', n: 3 }) }).click()
    await said(mock, '網站', 'listening')
    await said(mock, '資料整理', 'failed', { error: 'FOLDER_NOT_TRUSTED' })
    await said(mock, '報表', 'open', { waits_for: 'trust' })
    await main(page).getByRole('button', { name: tr('computer.waits.trust') }).click()
    await top(page, 'cut_off')
  } },
  { name: 'todo-offline-start', path: '/todo', before: (mock) => computers(mock), after: (page) => main(page).getByRole('button', { name: tr('computer.page.startAria', { name: '簡報' }) }).scrollIntoViewIfNeeded() },
  { name: 'todo-asks', path: '/todo', before: asks, after: (page) => top(page, 'invites') },
  { name: 'dialog-open-as', path: '/todo', before: asks, after: async (page) => {
    await main(page).getByRole('button', { name: tr('todo.invites.change.title', { name: '測試' }) }).click()
    await opened(page)
    await expect(dialog(page).getByLabel(tr('computer.launch.model'))).toBeVisible()
  } },
  { name: 'todo-asks-agreed', path: '/todo', before: async (mock) => {
    await mock.do('decideInvite', (await mock.user(LIN)).id, await asks(mock), 'approve')
    await said(mock, '測試', 'open', { waits_for: 'trust' })
    await said(mock, '說明文件', 'listening')
    await said(mock, '簡報', 'sent')
  }, after: async (page) => {
    await main(page).getByRole('button', { name: tr('computer.waits.trust') }).click()
    await top(page, 'invites')
  } },
  { name: 'dialog-launch', path: `/g/${API}/info`, before: (mock) => computers(mock), after: launch },
  { name: 'dialog-launch-remote-off', path: `/g/${API}/info`, before: async (mock) => {
    await computers(mock)
    await mock.do('launcher', 'set', 'MacBook-Pro', { remote_control: false })
  }, after: launch },
  { name: 'dialog-launch-away', path: `/g/${API}/info`, before: (mock) => computers(mock), after: async (page, mock) => {
    await launch(page)
    await mock.do('launcher', 'turn', 'MacBook-Pro', { online: false })
    await expect(dialog(page).getByRole('status')).toContainText('MacBook-Pro')
    await dialog(page).getByRole('status').scrollIntoViewIfNeeded()
  } },
  { name: 'dialog-launch-no-folder', path: '/agents', before: async (mock) => {
    await mock.do('launcher', 'add', (await mock.user(LIN)).id, 'MacBook-Pro', [])
  }, after: launch },
  { name: 'agent-info-computer', path: info('網站') },
  { name: 'dialog-remove-agent-computer', path: info('網站'), after: async (page) => {
    await page.getByRole('button', { name: tr('agentInfo.remove.action') }).click()
    await opened(page, tr('removeAgent.title', { name: '網站' }))
    await expect(dialog(page)).toContainText(tr('removeAgent.closes', { computer: 'MacBook-Pro' }))
  } },
  { name: 'agent-info-computer-own', path: async (mock) => {
    await computers(mock)
    await mock.do('launcher', 'byHand', 'MacBook-Pro', '網站', 'permission')
    return `/agents/${(await mock.agent('網站')).id}/info`
  }, after: (page) => page.getByRole('button', { name: tr('computer.waits.permission') }).click() },
  { name: 'agent-info-computer-closed', path: info('簡報') },
]
