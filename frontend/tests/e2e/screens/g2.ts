/** Screens of records: an agent's history, the search, the operation log. Walked by `../screens.spec.ts`. */
import { expect, main, tr } from '../app.ts'
import { agentPath, type Screen, WRITTEN } from './shared.ts'

type Join = { id: string; kind: string }

export const screens: Screen[] = [
  { name: 'agent', path: agentPath('codex-測試', '/agents') },
  { name: 'search', path: '/search' },
  { name: 'search-results', path: '/search?q=refunds' },
  { name: 'search-nothing', path: '/search?q=xyzzy' },
  { name: 'search-files', path: '/search?kind=file' },
  { name: 'search-file-name', path: '/search?q=orders-v2' },
  { name: 'search-system', path: '/search?kind=system' },
  // A hit longer than the list shows, opened whole.
  { name: 'search-whole', path: '/search?q=pineapple', before: (mock) => mock.do('say', 'claude-後端', { group: 'API v2 遷移' }, `Pineapple cake first, ${'then a long way to go, '.repeat(30)}sun cake last.`), after: async (page) => {
    await main(page).getByRole('button', { name: tr('search.whole.show') }).click()
    await expect(main(page).getByRole('button', { name: tr('search.whole.hide') })).toBeVisible()
  } },
  { name: 'search-written', path: '/search?q=orders-v2', before: (mock) => mock.do('say', 'claude-後端', { group: 'API v2 遷移' }, WRITTEN) },
  { name: 'log', path: '/log' },
  { name: 'log-nothing', path: '/log?action=user_disabled' },
  { name: 'log-files', path: '/log?action=file_shared' },
  { name: 'log-domains', path: '/log?action=domain_added' },
  // One of six actions that begin with the same words: the closed filter must show which.
  { name: 'log-standing', path: '/log?action=standing_disabled' },
  // The longest rows: requests of the three kinds, one of them rejected by another code than the agent's.
  { name: 'log-requests', path: '/log', before: async (mock, page) => {
    const me = (await mock.user('lin@example.com')).id
    const waiting = async () => ((await (await mock.get('/api/joins?status=pending')).json()) as { items: Join[] }).items
    // The server rejects the request and says so: its answer is a refusal.
    for (const join of await waiting()) expect((await page.request.post(`/api/joins/${join.id}/approve`, { data: { code: 'R4W-9XD' }, headers: { 'X-Yanshu': '1' } })).status()).toBe(409)
    await mock.do('requestJoin', 'claude-後端', 'claude-code', 'lin@example.com', null, '文件整理', 'B2B-2B2', null)
    await mock.do('requestRecognise', 'codex-測試', 'M3N-7QP')
    for (const join of await waiting()) await mock.do('decideJoin', me, join.id, join.kind === 'recognise', 'M3N-7QP')
  } },
]
