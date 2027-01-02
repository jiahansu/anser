/** What an agent is for (`PurposeInPlace.vue`): its own user writes it in the agent's details; the lists show it, the search finds
    it, and where there is none nobody else sees a place for it. */
import type { Page } from '@playwright/test'
import { API, expect, info, list, test } from './app.ts'

const MINE = 'codex-測試'
const WORDS = '補測試，也看測試為什麼失敗'
const pencil = (page: Page) => info(page).getByRole('button', { name: /^改用途說明：/ })
const field = (page: Page) => info(page).getByRole('textbox', { name: '用途說明' })
const row = (page: Page) => list(page).getByRole('listitem').filter({ hasText: MINE })

test('its user writes it, every list shows it in one line, and it can be cleared', async ({ page, mock }) => {
  const sent: unknown[] = []
  page.on('request', (request) => void (request.method() === 'PATCH' && sent.push(request.postDataJSON())))
  const { id } = await mock.agent(MINE)
  await page.goto(`/agents/${id}/info`)
  await expect(pencil(page)).toHaveText('還沒寫')
  await pencil(page).click()
  await expect(field(page)).toBeFocused()
  await field(page).fill('不要這個')
  await page.keyboard.press('Escape')
  await expect(pencil(page)).toBeFocused()
  await expect(pencil(page)).toHaveText('還沒寫')
  await pencil(page).click()
  await expect(field(page)).toHaveValue('')
  await field(page).fill(WORDS)
  // Enter of an input method takes a character, and does not save.
  await field(page).evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })))
  expect(sent).toEqual([])
  await page.keyboard.press('Enter')
  await expect(pencil(page)).toHaveText(WORDS)
  await expect(pencil(page)).toBeFocused()

  await page.goto('/agents')
  await expect(row(page)).toContainText(WORDS)
  await list(page).getByRole('searchbox').fill('為什麼失敗')
  await expect(list(page).locator('.entry')).toHaveCount(1)
  await expect(row(page)).toHaveCount(1)
  await page.goto(`/g/${API}/info`)
  await expect(info(page).getByRole('listitem').filter({ hasText: MINE })).toContainText(WORDS)

  await page.goto(`/agents/${id}/info`)
  await pencil(page).click()
  await field(page).fill('')
  await info(page).getByRole('button', { name: '儲存' }).click()
  await expect(pencil(page)).toHaveText('還沒寫')
  expect(sent).toEqual([{ purpose: WORDS }, { purpose: null }])
})

test('at most 200 characters, and what was typed stays', async ({ page, mock }) => {
  await page.goto(`/agents/${(await mock.agent(MINE)).id}/info`)
  await pencil(page).click()
  await field(page).fill('測'.repeat(201))
  await expect(info(page).getByRole('alert')).toHaveText('用途說明太長了，最多 200 個字。')
  await page.keyboard.press('Enter')
  await expect(field(page)).toHaveValue('測'.repeat(201))
  // An emoji is one.
  await field(page).fill('😀'.repeat(200))
  await expect(info(page).getByRole('alert')).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(pencil(page)).toHaveText('😀'.repeat(200))
})

test.describe('a colleague', () => {
  test.use({ me: 'chen@example.com' })
  test('reads it, sees nothing where there is none, and cannot write it', async ({ page, mock }) => {
    const { id, owner } = await mock.agent(MINE)
    await page.goto(`/agents/${id}/info`)
    await expect(info(page).locator('.facts')).toContainText('Agent ID')
    await expect(info(page).getByText('用途說明')).toHaveCount(0)
    await mock.do('setPurpose', owner.id, id, WORDS)
    // On the open page too.
    await expect(info(page).getByText(WORDS)).toBeVisible()
    await expect(info(page).getByText('用途說明')).toBeVisible()
    await expect(pencil(page)).toHaveCount(0)
  })
})
