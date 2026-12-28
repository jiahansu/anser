/** What the lists of screens share: the shape of an entry, and paths that are found through the mock. */
import type { Page } from '@playwright/test'
import { info, tr, type Mock } from '../app.ts'

export interface Screen {
  name: string
  path?: string | ((mock: Mock) => Promise<string>)
  before?: (mock: Mock, page: Page) => Promise<unknown>
  after?: (page: Page, mock: Mock, narrow: boolean) => Promise<unknown>
  me?: string | null
  seed?: string
  /** Chinese that the steps themselves put on the screen: in English it is no text of ours that was left behind. */
  typed?: string[]
  /** A video is played on it, by the stand-in of `../app.ts`. */
  film?: boolean
  /** The start-up card is this screen; every other screen waits until it is gone. */
  boot?: boolean
}
/** What a group says of itself, by the signed-in user; an agent's own with `agent`. */
export const NOTICE = '這裡把訂單 API 從 v1 遷到 v2，1 月 8 日（五）上線。\n\n怎麼合作\n- 改 schema 以前先在這裡說，等群主回覆。\n- 各自只改自己的目錄，共用型別在 packages/types。\n- 測試全部通過才合併。\n\n對照表：docs/orders-v2.md'
export async function announceIn(mock: Mock, gid: string, text = NOTICE, agent?: string): Promise<void> {
  const { announcement } = (await (await mock.get(`/api/groups/${gid}`)).json()) as { announcement: { id: string } | null }
  const from = agent ? { type: 'agent', id: (await mock.agent(agent)).id, name: agent } : { type: 'user', id: (await mock.user('lin@example.com')).id, name: 'lin' }
  await mock.do('announce', from, gid, text, announcement?.id ?? null)
}
export const groupPath = (name: string, rest = '') => async (mock: Mock) => `/g/${(await mock.group(name)).id}${rest}`
/** A session in no group any more: listed only when asked for. */
export async function endedAgent(mock: Mock): Promise<string> {
  const { items } = (await (await mock.get('/api/agents?ended=true')).json()) as { items: { id: string; ended: boolean }[] }
  return items.find((agent) => agent.ended)!.id
}
export async function firstMessage(mock: Mock, text: string): Promise<string> {
  const { items } = (await (await mock.get(`/api/search?q=${encodeURIComponent(text)}`)).json()) as { items: { id: string }[] }
  return items.at(-1)!.id
}
/** The fold with where an agent runs, opened and read. */
export async function whereItRuns(page: Page): Promise<void> {
  await info(page).getByText(tr('agentInfo.connection.title'), { exact: true }).click()
  await info(page).locator('details.fold p').last().scrollIntoViewIfNeeded()
}
export const agentPath = (name: string, start: string, rest = '') => async (mock: Mock) => `${start}/${(await mock.agent(name)).id}${rest}`
