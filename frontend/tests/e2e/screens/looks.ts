/** Screens with agents that wear what their users chose. Walked by `../screens.spec.ts`. */
import type { Page } from '@playwright/test'
import { API, dialog, expect, info, opened, tr, type Mock } from '../app.ts'
import { cutting, photo } from '../pictures.ts'
import { agentPath, type Screen } from './shared.ts'

/** Pictures, icons on each tile, and some that keep the mark of their CLI. */
export const dressed = async (mock: Mock): Promise<void> => {
  await mock.do('dressAgent', 'claude-後端', 'hills')
  await mock.do('dressAgent', 'codex-測試', 'flask', 'navy')
  await mock.do('dressAgent', 'claude-文件', 'book', 'white')
  await mock.do('dressAgent', 'claude-標註', 'quarters')
  await mock.do('dressAgent', 'opencode-重構', 'wrench', 'graphite')
}
const changing = async (page: Page) => {
  await info(page).getByRole('button', { name: tr('groupIcon.agent.change') }).click()
  await opened(page, tr('groupIcon.agent.change'))
}
const own = agentPath('claude-後端', '/agents', '/info')

export const screens: Screen[] = [
  { name: 'chats-dressed', path: '/chats', before: dressed },
  { name: 'agents-dressed', path: '/agents', before: dressed },
  { name: 'group-dressed', path: `/g/${API}`, before: dressed },
  { name: 'group-info-dressed', path: `/g/${API}/info`, before: dressed },
  { name: 'agent-info-dressed', path: own, before: dressed },
  { name: 'agent-info-dressed-colleague', path: own, before: dressed, me: 'chen@example.com' },
  { name: 'dialog-avatar', path: own, after: changing },
  { name: 'dialog-avatar-icon', path: agentPath('codex-測試', '/agents', '/info'), before: dressed, after: changing },
  { name: 'dialog-avatar-own', path: own, before: dressed, after: async (page) => {
    await changing(page)
    await expect(dialog(page).getByRole('radio', { name: tr('groupIcon.picture.own') })).toBeChecked()
  } },
  { name: 'dialog-avatar-picture', path: own, after: async (page) => {
    await changing(page)
    await cutting(page, await photo(page))
  } },
]
