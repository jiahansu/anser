/** Screens of the help page (every state of its video, a link to one part) and of the page "About". Walked by `../screens.spec.ts`. */
import type { Page } from '@playwright/test'
import { expect, main, tr, type Mock } from '../app.ts'
import type { Screen } from './shared.ts'

/** Leaves the hub with the video of the other language alone. */
export const onlyOther = async (mock: Mock, page: Page) => mock.set((await page.evaluate(() => navigator.language)).startsWith('zh') ? { filmZh: null } : { filmEn: null })
const press = (page: Page, key: 'help.film.play.own' | 'help.film.switch.other') => main(page).getByRole('button', { name: tr(key), exact: true }).click()

export const screens: Screen[] = [
  { name: 'help', path: '/help', before: (mock) => mock.set({ profilePictures: true }), after: (page) => expect(main(page).getByRole('heading', { name: tr('help.groups.picture.title'), exact: true })).toBeAttached() },
  { name: 'help-playing', path: '/help', film: true, after: async (page) => {
    await press(page, 'help.film.play.own')
    await expect(page.frameLocator('iframe').getByText('Stand-in')).toBeVisible()
    await main(page).locator('iframe').scrollIntoViewIfNeeded()
  } },
  { name: 'help-other-film', path: '/help', after: async (page) => {
    await press(page, 'help.film.switch.other')
    await expect(main(page).getByRole('button', { name: tr('help.film.play.other'), exact: true })).toBeVisible()
  } },
  { name: 'help-only-other', path: '/help', before: onlyOther, after: (page) => expect(main(page).getByText(tr('help.film.onlyOther'))).toBeVisible() },
  { name: 'help-no-film', path: '/help', before: (mock) => mock.set({ filmZh: null, filmEn: null }), after: (page) => expect(main(page).getByText(tr('help.film.none'))).toBeVisible() },
  { name: 'help-failed', path: '/help', before: (mock) => mock.set({ helpDown: true }), after: (page) => expect(main(page).getByRole('alert')).toHaveText(tr('help.film.failed')) },
  { name: 'help-part', path: '/help#trouble' },
  { name: 'about', path: '/about' },
]
