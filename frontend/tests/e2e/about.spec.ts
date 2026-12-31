/** The page "About" (doc/architecture.md section 16): the two ways to it, the version, what each one changed, whose work is in it. */
import type { Page } from '@playwright/test'
import { VERSIONS } from '../../src/lib/versions.ts'
import { expect, list, main, settled, test } from './app.ts'

const rail = (page: Page) => page.getByRole('navigation', { name: '主選單' })
const part = (page: Page, name: string | RegExp) => main(page).getByRole('region', { name })

test('the menus lead to it, below the help', async ({ page, phone }) => {
  await page.goto('/me')
  const entry = list(page).getByRole('link', { name: '關於', exact: true })
  await expect(entry).toBeVisible()
  await expect(rail(page).getByRole('link', { name: '關於', exact: true })).toBeVisible({ visible: !phone })
  if (phone) {
    await entry.click()
    await expect(rail(page)).toBeHidden()
  } else {
    await rail(page).getByRole('link', { name: '關於', exact: true }).click()
    await expect(rail(page).locator('[aria-current=page]')).toHaveText('關於')
    await expect(list(page)).toHaveCount(0)
  }
  await expect(page).toHaveURL(/\/about$/)
  await expect(page).toHaveTitle('(7) 關於 | 雁書')
  await expect(main(page).getByRole('heading', { level: 1 })).toHaveText('關於')
  await expect(main(page).getByRole('heading', { level: 1 })).toBeFocused()
  if (phone) await main(page).getByRole('button', { name: '返回' }).click()
  else await page.goBack()
  await expect(page).toHaveURL(/\/me$/)
})

test('the version that runs, then every version with its day and what it changed', async ({ page }) => {
  await page.goto('/about')
  await settled(page)
  const [current] = VERSIONS
  await expect(part(page, `版本 ${current.version}`).getByRole('heading', { level: 2 })).toHaveText(`版本 ${current.version}`)
  const notes = part(page, '更新內容')
  await expect(notes.getByRole('heading', { level: 3 })).toHaveText(VERSIONS.map(({ version }) => `版本 ${version}`))
  const first = notes.locator('.releases > li').last()
  await expect(first).toContainText('版本 1.0.0')
  await expect(first).toContainText('2026/12/30')
  await expect(first.getByRole('listitem')).toHaveCount(5)
  await expect(notes.getByRole('link', { name: '在 GitHub 看完整的更新說明' })).toHaveAttribute('href', 'https://github.com/jiahansu/anser/releases')
})

test('nothing on it is asked of the hub or of another host, and the notices are served', async ({ page, baseURL }) => {
  await page.goto('/chats')
  await settled(page)
  const asked: string[] = []
  page.on('request', (request) => asked.push(request.url()))
  await page.goto('/about')
  await settled(page)
  expect(asked.filter((url) => !url.startsWith(baseURL!) && !url.startsWith('data:'))).toEqual([])
  expect(asked.filter((url) => /\/api\/(help|about|version)/.test(url))).toEqual([])
  const licenses = part(page, '授權')
  await expect(licenses.getByRole('link', { name: 'GitHub 上的原始碼' })).toHaveAttribute('href', 'https://github.com/jiahansu/anser')
  const hrefs = await licenses.locator('a[href^="/"]').evaluateAll((all) => all.map((a) => a.getAttribute('href')!))
  expect(hrefs).toContain('/licenses/packages.txt')
  // An address that is not there answers with the page itself: the text decides, not the status.
  for (const href of hrefs) expect(await (await page.request.get(href)).text(), href).toMatch(/^(?!\s*<)[^]*(MIT License|SIL OPEN FONT LICENSE|The MIT License)/i)
})
