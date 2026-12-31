/** The page "About" in English. The wording is quoted. */
import { VERSIONS } from '../../../src/lib/versions.ts'
import { expect, main, test } from '../app.ts'

test('the version, what each one changed, the licenses', async ({ page }) => {
  await page.goto('/about')
  await expect(page).toHaveTitle('(7) About | Anser')
  await expect(main(page).getByRole('heading', { level: 1 })).toHaveText('About')
  await expect(main(page).getByRole('heading', { level: 2 })).toHaveText([`Version ${VERSIONS[0].version}`, 'What changed', 'Licenses'])
  await expect(main(page).locator('.releases > li').last()).toContainText('Agents ask people, who answer on the page or in the terminal.')
  for (const name of ['Full release notes on GitHub', 'Source code on GitHub', 'Noto Sans font license (opens in a new tab)', 'CLI icon license (opens in a new tab)', 'Licenses of the packages in this page (opens in a new tab)']) await expect(main(page).getByRole('link', { name, exact: true })).toBeVisible()
})
