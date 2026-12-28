/** The languages (doc/architecture.md section 15): which one a browser gets, the menu on its three pages, and what a
    choice does. Each part sets the browser's language itself, whatever the project says. */
import { announced, chooseLanguage, expect, languageButton, list, main, settled, test, trIn, untranslated, type Lang } from './app.ts'
import type { Page } from '@playwright/test'

const HTML_LANG = { 'zh-TW': 'zh-Hant-TW', 'zh-CN': 'zh-Hans-CN', en: 'en' }
const NAMES = { 'zh-TW': '繁體中文', 'zh-CN': '简体中文', en: 'English' }
/** Of a name, whatever language the page is in. */
const SPOKEN = { 'zh-TW': 'zh-Hant', 'zh-CN': 'zh-Hans', en: 'en' }
const stored = (page: Page) => page.evaluate(() => localStorage.getItem('yanshu.locale'))
const IN_ENGLISH = { 'zh-TW': 'Traditional Chinese', 'zh-CN': 'Simplified Chinese', en: 'English' }
const LANGS = ['zh-TW', 'zh-CN', 'en'] as const
const menu = (page: Page) => page.getByRole('menu')
const option = (page: Page, lang: Lang) => page.getByRole('menuitemradio', { name: NAMES[lang] })
/** The page is in `lang`: its declared language, and the button says so, in that language and in English. */
async function shows(page: Page, lang: Lang): Promise<void> {
  await expect(page.locator('html')).toHaveAttribute('lang', HTML_LANG[lang])
  await expect(languageButton(page)).toHaveAccessibleName(`${{ 'zh-TW': '語言 Language', 'zh-CN': '语言 Language', en: 'Language' }[lang]} ${NAMES[lang]}`)
  await expect(languageButton(page).locator('.now')).toHaveAttribute('lang', SPOKEN[lang])
  await expect(languageButton(page)).toHaveAttribute('aria-expanded', 'false')
  await expect(menu(page)).toHaveCount(0)
}

test.describe('nobody is signed in', () => {
  test.use({ me: null })

  for (const [locale, lang] of [
    ['zh-TW', 'zh-TW'],
    ['zh-HK', 'zh-TW'],
    ['zh-CN', 'zh-CN'],
    ['zh-SG', 'zh-CN'],
    ['zh', 'zh-CN'],
    ['en-US', 'en'],
    ['en-GB', 'en'],
    ['ja-JP', 'en'],
  ] as const) {
    test.describe(() => {
      test.use({ locale })
      test(`a browser in ${locale} gets ${lang}, and nothing is stored by the visit`, async ({ page }) => {
        await page.goto('/login')
        await shows(page, lang)
        expect(await stored(page)).toBeNull()
      })
    })
  }

  test.describe(() => {
    test.use({ locale: 'ja-JP' })
    test('the first of the browser\'s languages that is Chinese or English decides, not the first one', async ({ page }) => {
      await page.addInitScript(() => Object.defineProperty(navigator, 'languages', { get: () => ['ja', 'zh-TW', 'en'] }))
      await page.goto('/login')
      await shows(page, 'zh-TW')
    })
  })

  test.describe(() => {
    test.use({ locale: 'zh-TW' })

    test('the switch on the sign-in page changes the page in place, says so, and the choice outlives a reload', async ({ page, context }) => {
      await page.goto('/login')
      await shows(page, 'zh-TW')
      await page.evaluate(() => ((window as unknown as { same: boolean }).same = true))
      await chooseLanguage(page, 'English')
      await shows(page, 'en')
      await expect(announced(page)).toHaveText(trIn('en', 'language.changed'))
      await expect(languageButton(page)).toBeFocused()
      // No reload did it.
      expect(await page.evaluate(() => (window as unknown as { same?: boolean }).same)).toBe(true)
      expect(await stored(page)).toBe('en')

      await page.reload()
      await shows(page, 'en')
      // Another tab of this browser.
      const second = await context.newPage()
      await second.goto('/login')
      await shows(second, 'en')
      await second.close()

      await chooseLanguage(page, '繁體中文')
      await shows(page, 'zh-TW')
      await expect(announced(page)).toHaveText(trIn('zh-TW', 'language.changed'))
      expect(await stored(page)).toBe('zh-TW')

      // Without the stored choice the browser decides again.
      await page.evaluate(() => localStorage.clear())
      await page.reload()
      await shows(page, 'zh-TW')
      expect(await stored(page)).toBeNull()
    })

    test('the menu names each language in its own words and in English, and marks the one in use', async ({ page }) => {
      await page.goto('/login')
      await languageButton(page).click()
      await expect(languageButton(page)).toHaveAttribute('aria-expanded', 'true')
      await expect(menu(page)).toHaveAccessibleName('語言')
      await expect(menu(page).getByRole('menuitemradio')).toHaveCount(LANGS.length)
      for (const lang of LANGS) {
        await expect(option(page, lang)).toHaveAccessibleName(lang === 'en' ? 'English' : `${NAMES[lang]} ${IN_ENGLISH[lang]}`)
        await expect(option(page, lang)).toHaveAttribute('aria-checked', String(lang === 'zh-TW'))
        // For a reader of that language, and for a screen reader's voice.
        await expect(option(page, lang).locator('.own')).toHaveAttribute('lang', SPOKEN[lang])
      }
      // The button again, or a press beside it: closed, nothing chosen.
      await languageButton(page).click()
      await expect(menu(page)).toHaveCount(0)
      await languageButton(page).click()
      await page.getByRole('heading', { level: 1 }).click()
      await shows(page, 'zh-TW')
      expect(await stored(page)).toBeNull()
    })

    test('the menu works from the keyboard, and choosing the language in use changes nothing but remembers it', async ({ page }) => {
      await page.goto('/login')
      await languageButton(page).focus()
      await page.keyboard.press('Enter')
      await expect(option(page, 'zh-TW')).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(languageButton(page)).toBeFocused()
      await shows(page, 'zh-TW')
      expect(await stored(page)).toBeNull()

      await page.keyboard.press('ArrowDown')
      await expect(option(page, 'zh-TW')).toBeFocused()
      await page.keyboard.press('Enter')
      await shows(page, 'zh-TW')
      await expect(announced(page)).toHaveText('')
      expect(await stored(page)).toBe('zh-TW')

      await page.keyboard.press('Space')
      await expect(option(page, 'zh-TW')).toBeFocused()
      for (const [key, lang] of [['ArrowUp', 'en'], ['ArrowDown', 'zh-TW'], ['ArrowDown', 'zh-CN'], ['End', 'en'], ['Home', 'zh-TW']] as const) {
        await page.keyboard.press(key)
        await expect(option(page, lang)).toBeFocused()
      }
      // Tab leaves the menu and closes it.
      await page.keyboard.press('Shift+Tab')
      await expect(menu(page)).toHaveCount(0)
      await languageButton(page).focus()
      await page.keyboard.press('Enter')
      await expect(option(page, 'zh-TW')).toBeFocused()
      await page.keyboard.press('End')
      await page.keyboard.press('Space')
      await shows(page, 'en')
      await expect(languageButton(page)).toBeFocused()
    })

    test('a stored choice beats the browser, and one that is no language of ours is ignored', async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('yanshu.locale', 'en'))
      await page.goto('/login')
      await shows(page, 'en')
      await page.addInitScript(() => localStorage.setItem('yanshu.locale', 'fr'))
      await page.reload()
      await shows(page, 'zh-TW')
    })

    test('from one writing of Chinese to the other and back: the page, its title, what is said, what is kept', async ({ page }) => {
      await page.goto('/login')
      await chooseLanguage(page, '简体中文')
      await shows(page, 'zh-CN')
      await expect(announced(page)).toHaveText('界面语言已改为简体中文。')
      await expect(page).toHaveTitle('登录 | 雁书')
      expect(await stored(page)).toBe('zh-CN')
      expect(await untranslated(page, [], 'zh-CN')).toEqual([])
      await page.reload()
      await shows(page, 'zh-CN')
      await chooseLanguage(page, '繁體中文')
      await shows(page, 'zh-TW')
      await expect(page).toHaveTitle('登入 | 雁書')
    })

    // However low the window and however large the text: inside the window, beside its button, every language to be reached.
    test('the menu stays in the window, under its button or above it', async ({ page }) => {
      await page.goto('/login')
      const { width } = page.viewportSize()!
      for (const [height, size] of [[900, ''], [420, ''], [640, '200%']] as const) {
        await page.setViewportSize({ width, height })
        await page.evaluate((value) => (document.documentElement.style.fontSize = value), size)
        await languageButton(page).click()
        const [box, list] = [(await languageButton(page).boundingBox())!, (await menu(page).boundingBox())!]
        expect([list.x, list.width].map(Math.round), 'as wide as its button').toEqual([box.x, box.width].map(Math.round))
        expect([list.y >= 0, list.y + list.height <= height, list.y >= box.y + box.height || list.y + list.height <= box.y], `at ${height} px ${size}`).toEqual([true, true, true])
        // The keys go to the menu once it has the focus, a moment after it is seen.
        await expect(menu(page).locator(':focus')).toHaveCount(1)
        await page.keyboard.press('End')
        await expect(option(page, 'en')).toBeInViewport({ ratio: 0.9 })
        await page.keyboard.press('Escape')
      }
    })

    test('the title follows the switch', async ({ page }) => {
      await page.goto('/login')
      await chooseLanguage(page, 'English')
      await expect(page).toHaveTitle(/^[\x20-\x7E]+$/)
      await chooseLanguage(page, '繁體中文')
      await expect(page).not.toHaveTitle(/^[\x20-\x7E]+$/)
    })
  })

  test.describe(() => {
    test.use({ locale: 'en-US' })
    test('a refusal of the server is worded in English', async ({ page }) => {
      await page.route('**/api/auth/dev', (route) => route.fulfill({ status: 429, json: { error: { code: 'RATE_LIMITED', message: 'Too many attempts.', retry_after: 30 } } }))
      await page.goto('/login')
      await page.locator('input[type=email]').fill('lin@example.com')
      await page.locator('form button[type=submit]').click()
      const refusal = main(page).locator('form [role=alert]')
      await expect(refusal).toContainText('30')
      await expect(refusal).not.toHaveText(/[\u3400-\u9FFF]/)
      await expect(refusal).not.toHaveText('Too many attempts.')
    })
  })
})

test.describe('an account that waits', () => {
  test.use({ me: 'wang@example.com', locale: 'en-US' })
  test('can change the language on its page, a dead end otherwise', async ({ page }) => {
    await page.goto('/')
    await shows(page, 'en')
    await chooseLanguage(page, '繁體中文')
    await shows(page, 'zh-TW')
    await expect(announced(page)).toHaveText(trIn('zh-TW', 'language.changed'))
    expect(await stored(page)).toBe('zh-TW')
  })
})

test.describe('a signed-in user', () => {
  test.use({ locale: 'zh-TW' })
  test('changes the language on the profile page, and every page follows without a request to the server', async ({ page }) => {
    const requests: string[] = []
    page.on('request', (request) => requests.push(request.url()))
    await page.goto('/me/profile')
    await shows(page, 'zh-TW')
    // The live stream opens after the page is drawn, and then all is asked for once more; Ionic's own scripts come when there is time.
    await expect(async () => {
      const before = requests.length
      await page.waitForTimeout(1000)
      expect(requests.length).toBe(before)
    }).toPass()
    requests.length = 0
    await chooseLanguage(page, 'English')
    await shows(page, 'en')
    await expect(announced(page)).toHaveText(trIn('en', 'language.changed'))
    // Every catalogue is in the script: nothing is fetched, and nothing of the choice goes to the API.
    expect(requests).toEqual([])
    await page.goto('/todo')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await page.goto('/me/profile')
    await shows(page, 'en')
  })

  /** Every place the shell reaches by a click: the tabs of the rail, then each entry of the account menu. */
  async function walk(page: Page, each: (where: string) => Promise<void>): Promise<void> {
    const tabs = page.locator('nav.rail a')
    for (let index = 0; index < (await tabs.count()); index++) {
      await tabs.nth(index).click()
      await settled(page)
      await each(`tab ${index}`)
    }
    const entries = list(page).locator('a.entry')
    for (let index = (await entries.count()) - 1; index >= 0; index--) {
      // Back to the menu through its tab, wherever the last entry led.
      await tabs.last().click()
      await entries.nth(index).click()
      await settled(page)
      await each(`menu entry ${index}`)
    }
  }

  // A text worded once (in a setup script, a store, a table) instead of while rendering stays in the old language.
  for (const lang of ['en', 'zh-CN'] as const) test(`what was drawn before the switch follows it to ${lang}, without a reload`, async ({ page, phone }) => {
    test.skip(phone, 'the walk needs the rail beside the pane')
    await page.goto('/chats')
    await settled(page)
    await page.evaluate(() => ((window as unknown as { same: boolean }).same = true))
    // First in Chinese, so that whatever keeps a text has it; the walk ends on the profile page.
    await walk(page, async () => {})
    await chooseLanguage(page, NAMES[lang])
    await shows(page, lang)
    expect(await untranslated(page, [], lang), 'the page with the switch').toEqual([])
    await walk(page, async (where) => expect(await untranslated(page, [], lang), where).toEqual([]))
    expect(await page.evaluate(() => (window as unknown as { same?: boolean }).same)).toBe(true)
  })
})
