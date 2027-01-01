/** A name that is changed where it stands (`NameInPlace.vue`): what opens, saves and leaves it, by pointer, keyboard and touch. */
import type { Page } from '@playwright/test'
import { API, dialog, expect, info, test } from './app.ts'

const NAME = 'API v2 遷移'
const name = (page: Page, now = NAME) => info(page).getByRole('button', { name: `改名：${now}`, exact: true })
const field = (page: Page) => info(page).getByRole('textbox', { name: '群組名稱' })
/** Every change that the page asks for. */
function changes(page: Page): string[] {
  const sent: string[] = []
  page.on('request', (request) => void (request.method() === 'PATCH' && sent.push(request.postData() ?? '')))
  return sent
}

test('a press makes the name a field; Enter saves it, and the focus is on the new name', async ({ page }) => {
  const sent = changes(page)
  await page.goto(`/g/${API}/info`)
  await expect(name(page)).toHaveText(NAME)
  await name(page).click()
  await expect(field(page)).toBeFocused()
  // Marked whole: typing replaces it.
  expect(await field(page).evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart!, el.selectionEnd!))).toBe(NAME)
  await expect(field(page)).toHaveAccessibleDescription('群組 ID 不變；agent 會收到改名的通知。')
  await page.keyboard.type('API v3 遷移')
  expect(sent).toEqual([])
  await page.keyboard.press('Enter')
  await expect(name(page, 'API v3 遷移')).toBeFocused()
  await expect(field(page)).toHaveCount(0)
  expect(sent.map((body) => JSON.parse(body) as unknown)).toEqual([{ name: 'API v3 遷移' }])
})

test('Esc and Cancel leave the name as it was, and leaving the field does nothing', async ({ page }) => {
  const sent = changes(page)
  await page.goto(`/g/${API}/info`)
  // By keyboard alone.
  await name(page).focus()
  await page.keyboard.press('Enter')
  await field(page).fill('別的名稱')
  await page.keyboard.press('Escape')
  await expect(name(page)).toBeFocused()

  await name(page).click()
  await expect(field(page)).toHaveValue(NAME)
  await field(page).fill('別的名稱')
  // Somewhere else: what was typed waits, and nobody has been told of it.
  await info(page).getByRole('heading', { name: '4 個 agent' }).click()
  await expect(field(page)).toHaveValue('別的名稱')
  // Esc of an input method ends what is composed there, not the change.
  await field(page).evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })))
  await expect(field(page)).toHaveValue('別的名稱')
  await info(page).getByRole('button', { name: '取消' }).click()
  await expect(name(page)).toBeFocused()
  expect(sent).toEqual([])
})

test('a name that cannot be used is refused beside its field, and what was typed stays', async ({ page }) => {
  await page.goto(`/g/${API}/info`)
  await name(page).click()
  await field(page).fill('  ')
  await page.keyboard.press('Enter')
  await expect(info(page).getByRole('alert')).toHaveText('請輸入群組名稱。')
  await expect(field(page)).toBeFocused()
  await field(page).fill('測\u200b試')
  await info(page).getByRole('button', { name: '儲存' }).click()
  await expect(info(page).getByRole('alert')).toContainText('名稱裡有看不見的字元')
  await expect(field(page)).toHaveValue('測\u200b試')
  await expect(field(page)).toBeFocused()
})

test('a change that was begun does not follow to another group', async ({ page, mock }) => {
  await page.goto(`/g/${API}/info`)
  await name(page).click()
  await field(page).fill('別的名稱')
  const { id } = await mock.group('實驗沙盒')
  await page.evaluate((to) => {
    history.pushState(history.state, '', to)
    dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
  }, `/g/${id}/info`)
  await expect(name(page, '實驗沙盒')).toBeVisible()
  await expect(field(page)).toHaveCount(0)
})

test('the tile opens the choice of icons, and somebody else’s agent has a name without a pencil', async ({ page, mock }) => {
  await page.goto(`/g/${API}/info`)
  const tile = info(page).getByRole('button', { name: '換圖示' })
  await tile.click()
  await expect(dialog(page).getByRole('heading', { name: '換圖示' })).toBeVisible()
  await dialog(page).getByRole('button', { name: '取消' }).click()
  await expect(tile).toBeFocused()

  await page.context().request.post('/api/auth/dev', { data: { email: 'chen@example.com' }, headers: { 'X-Anser': '1' } })
  await page.goto(`/agents/${(await mock.agent('codex-測試')).id}/info`)
  await expect(info(page).getByText('codex-測試', { exact: true })).toBeVisible()
  await expect(info(page).getByRole('button', { name: /別名/ })).toHaveCount(0)
})
