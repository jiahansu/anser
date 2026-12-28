/** Screens of the shell: start-up, lost connection, account menu, a page that is not there. Walked by `../screens.spec.ts`. */
import { API, expect, tr } from '../app.ts'
import type { Screen } from './shared.ts'

export const screens: Screen[] = [
  { name: 'server-down', path: '/', boot: true, before: (mock) => mock.set({ down: true }) },
  { name: 'connecting', path: '/', boot: true, before: (_mock, page) => page.route('**/api/me', () => {}), after: (page) => expect(page.getByRole('status')).toHaveText(tr('shell.boot.connecting')) },
  { name: 'me', path: '/me' },
  { name: 'not-found', path: '/no/such/page' },
  { name: 'reconnecting', path: `/g/${API}`, after: async (page, mock) => {
    await mock.set({ down: true })
    await mock.do('dropStreams')
    await expect(page.getByText(tr('shell.live.reconnecting'))).toBeVisible()
  } },
]
