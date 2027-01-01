/** What an agent is seen by: chosen in its details by its user alone, shown wherever the agent stands, also on open pages. The
    cutting itself: `group-picture.spec.ts`. */
import type { Page } from '@playwright/test'
import { API, bubble, dialog, expect, info, list, main, test } from './app.ts'
import { colors, cutter, cutting } from './pictures.ts'

// See `group-picture.spec.ts`.
test.use({ trace: 'off' })

const MINE = 'codex-測試'
const sheet = async (page: Page, id: string) => {
  await page.goto(`/agents/${id}/info`)
  await info(page).getByRole('button', { name: '更換頭像' }).click()
  await expect(dialog(page).getByRole('heading', { name: '更換頭像' })).toBeFocused()
}
const save = async (page: Page) => {
  await dialog(page).getByRole('button', { name: '儲存' }).click()
  await expect(dialog(page)).toHaveCount(0)
}

test('an icon, a picture, and back to the mark of the CLI', async ({ page, mock }) => {
  const sent: string[] = []
  page.on('request', (request) => void (request.method() !== 'GET' && /\/api\/agents\//.test(request.url()) && sent.push(`${request.method()} ${new URL(request.url()).pathname} ${request.headers()['content-type'] === 'image/png' ? 'picture' : request.postData()}`)))
  const { id } = await mock.agent(MINE)
  const shown = info(page).locator('.facts .top .avatar')
  await sheet(page, id)
  await expect(dialog(page).getByRole('radio', { name: 'CLI 圖示' })).toBeChecked()
  // Round, as the agent itself, and nothing in it is read beside the name of the choice.
  expect(await dialog(page).locator('.choice .avatar').evaluateAll((all) => all.every((one) => getComputedStyle(one).borderRadius === '50%' && one.getAttribute('aria-hidden') === 'true'))).toBe(true)
  // The mark has its own colour.
  const navy = dialog(page).getByRole('radio', { name: '深藍' })
  await expect(navy).toBeDisabled()
  await expect(dialog(page).getByRole('radiogroup', { name: '顏色' }).locator('.on')).toHaveCount(0)
  await dialog(page).getByTitle('火箭').click()
  await expect(dialog(page).getByRole('radio', { name: '淺灰藍' })).toBeChecked()
  await dialog(page).getByTitle('深藍').click()
  await expect(navy).toBeChecked()
  await save(page)
  await expect(page.getByText('頭像已更換')).toBeVisible()
  await expect(shown.locator('path')).toHaveCount(1)
  // Which CLI it is: read out as before, and written below.
  await expect(shown).toHaveAccessibleName('Codex')
  await expect(info(page).locator('.facts')).toContainText('Codex 0.180.0')

  await info(page).getByRole('button', { name: '更換頭像' }).click()
  await cutting(page)
  expect(await cutter(page).locator('.tiles canvas').evaluateAll((all) => all.map((one) => getComputedStyle(one).borderRadius))).toEqual(['50%', '50%'])
  await cutter(page).getByRole('button', { name: '儲存' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(shown.locator('img')).toHaveJSProperty('naturalWidth', 256)
  expect(await colors(shown.locator('img'))).toEqual(['red', 'green', 'blue', 'yellow'])

  await info(page).getByRole('button', { name: '更換頭像' }).click()
  await expect(dialog(page).getByRole('radio', { name: '上傳的圖片' })).toBeChecked()
  await expect(navy).toBeDisabled()
  await dialog(page).getByTitle('CLI 圖示').click()
  await save(page)
  await expect(shown.locator('.mark svg')).toHaveCount(1)
  await expect(shown.locator('img')).toHaveCount(0)
  expect(sent).toEqual([`PATCH /api/agents/${id} {"icon":"rocket","color":"navy"}`, `PUT /api/agents/${id}/picture picture`, `PATCH /api/agents/${id} {"icon":null}`])
  await page.goto('/log?action=agent_picture_set')
  await expect(main(page).getByText(`lin 為 ${MINE} 上傳了圖片`)).toHaveCount(1)
})

test('an open page follows: the chat, the lists and what it wrote before', async ({ page, mock }) => {
  await page.goto(`/g/${API}`)
  const said = bubble(page, MINE).filter({ has: page.locator('.avatar') }).first().or(main(page).locator('article:has(.avatar[aria-label=Codex])').first()).first()
  await expect(said.locator('.mark svg').first()).toBeVisible()
  await mock.do('dressAgent', MINE, 'hills')
  await expect(main(page).locator('article .avatar.agent[aria-label=Codex] img').first()).toHaveJSProperty('naturalWidth', 256)
  // Every one of its messages that is on the page.
  await expect(main(page).locator('article .avatar.agent[aria-label=Codex]:not(:has(img))')).toHaveCount(0)
})

test('only its own user has the button, administrators have none', async ({ page, mock }) => {
  for (const [name, button] of [[MINE, 1], ['gemini-翻譯', 0], ['公用助理', 1]] as const) {
    const agent = await mock.agent(name)
    await page.goto(`/agents/${agent.id}/info`)
    await expect(info(page).locator('.facts')).toContainText(agent.id)
    await expect(info(page).getByRole('button', { name: '更換頭像' })).toHaveCount(button)
  }
})

test('in the list of agents its user stays at the corner', async ({ page, mock }) => {
  await mock.do('dressAgent', MINE, 'hills')
  await page.goto('/agents')
  const row = list(page).getByRole('listitem').filter({ hasText: MINE })
  await expect(row.locator('.held > .avatar.agent img')).toHaveCount(1)
  await expect(row.locator('.held > .corner.user')).toHaveCount(1)
})
