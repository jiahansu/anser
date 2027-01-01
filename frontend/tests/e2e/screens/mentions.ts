/** Screens of "@" in a group: the list of names, and a message that calls the reader. Walked by `../screens.spec.ts`. */
import { API, bubble, expect, list, main, type Mock, settled, tr } from '../app.ts'
import { writing } from './people.ts'
import type { Screen } from './shared.ts'

export const CALL = '麻煩和'
/** chen calls lin, and an agent: `odd` is a name full of marks that it gets first. */
export async function called(mock: Mock, odd = ''): Promise<void> {
  await writing(mock, ['wu', 'tsai', 'hsu'])
  const [chen, lin] = await Promise.all(['chen', 'lin'].map((name) => mock.user(`${name}@example.com`)))
  const agent = await mock.agent('codex-測試')
  if (odd) await mock.do('setAlias', lin!.id, agent.id, odd)
  await mock.do('sendFromUser', chen!.id, { group: API }, `@lin ${CALL} @${odd || agent.name} 確認退款的測試，**今天**要合併。`, null, null, [lin!.id, agent.id])
}

const typed = ['麻煩和', '確認退款的測試，', '今天', '要合併。']

export const screens: Screen[] = [
  { name: 'group-mention-list', path: `/g/${API}`, before: (mock) => called(mock), typed, after: async (page) => {
    const box = main(page).getByLabel(tr('composer.text'), { exact: true })
    await box.pressSequentially('@')
    await expect(page.getByRole('listbox', { name: tr('composer.mention.aria') })).toBeVisible()
  } },
  { name: 'group-mentioned', path: `/g/${API}`, before: (mock) => called(mock), after: (page) => expect(bubble(page, CALL).locator('mark')).toBeVisible(), typed },
  { name: 'chats-mentioned', path: '/chats', before: (mock) => called(mock), typed, after: async (page) => {
    await settled(page)
    await expect(list(page).getByText(tr('chatList.mentioned'))).toBeVisible()
  } },
]
