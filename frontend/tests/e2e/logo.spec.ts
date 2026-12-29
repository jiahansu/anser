/** The product's logo, and an installation's own above it, wherever they stand, in every language; the icon and the name of a
    phone's home screen (doc/architecture.md, section 12). */
import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { chooseLanguage, expect, test } from './app.ts'

const PLACES = [
  { place: 'the sign-in page', path: '/login', me: null, 'zh-TW': '雁書', 'zh-CN': '雁书', en: 'Anser' },
  { place: 'the chat list', path: '/chats', me: 'lin@example.com', 'zh-TW': '雁書', 'zh-CN': '雁书', en: 'Anser' },
  { place: 'the waiting page', path: '/', me: 'wang@example.com', 'zh-TW': '雁書', 'zh-CN': '雁书', en: 'Anser' },
  { place: 'the page of a rejected account', path: '/', me: 'intern@example.com', 'zh-TW': '雁書', 'zh-CN': '雁书', en: 'Anser' },
  { place: 'the page of a disabled account', path: '/', me: 'former@example.com', 'zh-TW': '雁書', 'zh-CN': '雁书', en: 'Anser' },
] as const

/** What an installation mounts over `public/brand/`: here a stand-in at the proportions of a usual logo. */
const OWN = { name: 'Example Ltd.', logo: 'example.svg', width: 192 }
async function ownLogo(page: Page): Promise<void> {
  await page.route('**/brand/brand.json', (route) => route.fulfill({ json: OWN }))
  await page.route('**/brand/example.svg', (route) =>
    route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="768" height="193"><rect width="768" height="193" fill="#246"/></svg>' }),
  )
}

const drawn = (page: Page) =>
  page.evaluate(() => {
    const box = (selector: string) => {
      const { left, right, top, bottom, width, height } = document.querySelector(selector)!.getBoundingClientRect()
      return { left, right, top, bottom, width, height }
    }
    const image = (selector: string) => {
      const img = document.querySelector<HTMLImageElement>(selector)!
      return { ...box(selector), loaded: img.complete && img.naturalWidth > 0, natural: img.naturalWidth / img.naturalHeight }
    }
    const name = document.querySelector('.product > span')!
    const text = [...name.childNodes].find((node) => node.textContent)!
    /** The name in one line. */
    const whole = [...text.textContent!.matchAll(/雁[書书]|Anser/g)].every(({ 0: part, index }) => {
      const range = document.createRange()
      range.setStart(text, index)
      range.setEnd(text, index + part.length)
      return range.getClientRects().length === 1
    })
    return {
      own: image('img.logo'),
      mark: image('.product > img'),
      name: { ...box('.product > span'), lines: Math.round(name.getBoundingClientRect().height / parseFloat(getComputedStyle(name).lineHeight)), whole },
      width: document.documentElement.clientWidth,
    }
  })

for (const lang of ['zh-TW', 'zh-CN', 'en'] as const) {
  for (const { place, path, me, [lang]: name } of PLACES) {
    test.describe(() => {
      test.use({ me, locale: lang === 'en' ? 'en-US' : lang })
      test(`${place} in ${lang}: an own logo whole and clear, the product's mark beside its name`, async ({ page }) => {
        await ownLogo(page)
        await page.goto(path)
        const product = page.locator('.product')
        await expect(product).toBeVisible()
        await expect(product).toHaveText(name)
        // The mark is decoration: the name is read once, and the only picture with a name is the installation's.
        await expect(product.getByRole('img')).toHaveCount(0)
        await expect(page.getByRole('img', { name: OWN.name })).toBeVisible()
        if (path !== '/') await expect(page.getByRole('heading', { level: 1 })).toHaveAccessibleName(name)

        await expect.poll(async () => { const { own, mark } = await drawn(page); return own.loaded && mark.loaded }).toBe(true)
        const usual = await drawn(page)
        await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
        for (const { own, mark, name: text, width } of [usual, await drawn(page)]) {
          // As wide as asked for, never stretched or cut off, nothing close to it.
          expect(own.width).toBe(OWN.width)
          expect(Math.abs(own.width / own.height - own.natural)).toBeLessThan(0.02)
          expect(own.left).toBeGreaterThanOrEqual(0)
          expect(own.right).toBeLessThanOrEqual(width)
          expect(Math.min(mark.top, text.top) - own.bottom).toBeGreaterThanOrEqual(own.height / 2 - 0.5)
          expect(Math.abs(mark.width / mark.height - 1)).toBeLessThan(0.02)
          expect(Math.max(mark.right, text.right)).toBeLessThanOrEqual(width)
          expect(text.whole).toBe(true)
        }
        // Side by side, the name in one line.
        expect(usual.name.lines).toBe(1)
        expect(usual.name.left).toBeGreaterThan(usual.mark.right)
        expect(Math.abs(usual.name.top + usual.name.bottom - usual.mark.top - usual.mark.bottom)).toBeLessThan(4)
      })
    })
  }
}

test.describe(() => {
  test.use({ me: null })
  test('an own logo has its room before its picture is here: nothing moves when it comes', async ({ page }) => {
    await ownLogo(page)
    await page.route('**/brand/brand.json', (route) => route.fulfill({ json: { ...OWN, height: 48 } }))
    let show = () => {}
    const asked = new Promise<void>((resolve) => (show = resolve))
    await page.route('**/brand/example.svg', async (route) => (await asked, route.fallback()))
    await page.goto('/login', { waitUntil: 'commit' })
    const name = page.getByRole('heading', { level: 1 })
    // The form comes with an answer of its own, and the letters of the font: what moves then is not the logo's doing.
    await expect(page.locator('form.dev')).toBeVisible()
    await expect(page.locator('img.logo')).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    const before = (await name.boundingBox())!
    expect((await drawn(page)).own.loaded).toBe(false)
    show()
    await expect.poll(async () => (await drawn(page)).own.loaded).toBe(true)
    expect(Math.abs((await name.boundingBox())!.y - before.y)).toBeLessThan(1)
  })
})

test("as it comes, no logo but the product's stands there", async ({ page }) => {
  const answered = page.waitForResponse('**/brand/brand.json')
  await page.goto('/chats')
  expect(await (await answered).json()).toEqual({})
  await expect(page.locator('.product > img')).toBeVisible()
  await expect(page.locator('img.logo')).toHaveCount(0)
})

test('a brand folder with something else in it leaves the page without that logo, not broken', async ({ page }) => {
  for (const body of ['not json', '{"name": "Example Ltd.", "logo": "../api/me", "width": 48}', '{"name": "Example Ltd.", "logo": "logo.svg"}', '{"logo": "logo.svg", "width": 48}']) {
    await page.route('**/brand/brand.json', (route) => route.fulfill({ contentType: 'application/json', body }))
    const answered = page.waitForResponse('**/brand/brand.json')
    await page.goto('/chats')
    await answered
    await expect(page.locator('.product')).toBeVisible()
    await expect(page.locator('img.logo')).toHaveCount(0)
  }
})

test('both logos keep a white ground where high contrast paints the page black', async ({ page }) => {
  await ownLogo(page)
  await page.emulateMedia({ forcedColors: 'active', colorScheme: 'dark' })
  await page.goto('/chats')
  await expect(page.locator('.product')).toBeVisible()
  for (const logo of ['img.logo', '.product > img']) await expect(page.locator(logo)).toHaveCSS('background-color', 'rgb(255, 255, 255)')
})

test.describe(() => {
  test.use({ me: null })
  test("a phone's home screen gets the approved icon, and the name in the language of the page", async ({ page }) => {
    await page.goto('/login')
    const browser = await page.context().newCDPSession(page)
    for (const [name, language] of [['雁書'], ['雁书', '简体中文'], ['Anser', 'English']] as const) {
      if (language) await chooseLanguage(page, language)
      await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute('content', name)
      // As the browser itself reads it, under the CSP.
      const { errors, data } = await browser.send('Page.getAppManifest')
      expect(errors).toEqual([])
      expect(JSON.parse(data!)).toMatchObject({ name, start_url: '/', display: 'browser', icons: [{ src: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }] })
    }

    const tile = readFileSync(new URL('../../../doc/ui/brand/anser/tile-app.svg', import.meta.url)).toString('base64')
    const icon = await page.evaluate(async (approved) => {
      const { href } = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')!
      const pixels = async (src: string) => {
        const img = new Image()
        img.src = src
        await img.decode()
        const canvas = Object.assign(document.createElement('canvas'), { width: 180, height: 180 })
        const context = canvas.getContext('2d')!
        context.drawImage(img, 0, 0, 180, 180)
        return { size: [img.naturalWidth, img.naturalHeight], data: context.getImageData(0, 0, 180, 180).data }
      }
      const [own, drawing] = [await pixels(href), await pixels(`data:image/svg+xml;base64,${approved}`)]
      return {
        type: (await fetch(href)).headers.get('content-type'),
        size: own.size,
        // iOS paints what is transparent black.
        opaque: own.data.every((value, index) => index % 4 !== 3 || value === 255),
        differing: own.data.filter((value, index) => Math.abs(value - drawing.data[index]!) > 48).length,
      }
    }, tile)
    const { differing, ...rest } = icon
    expect(rest).toEqual({ type: 'image/png', size: [180, 180], opaque: true })
    // Two programs smooth an edge differently; the mark drawn 1% smaller gives 1,778.
    expect(differing).toBeLessThan(50)
  })

  test('the tab has its icon as a PNG too, plain and marked: Safari before 26 draws no SVG there', async ({ page }) => {
    await page.goto('/login')
    for (const [icon, tile] of [['favicon-96.png', 'tile.svg'], ['favicon-96-marked.png', 'tile-marked.svg']] as const) {
      const approved = readFileSync(new URL(`../../../doc/ui/brand/anser/${tile}`, import.meta.url)).toString('base64')
      const { size, differing } = await page.evaluate(async (sources) => {
        const [own, drawing] = await Promise.all(sources.map(async (src) => {
          const img = Object.assign(new Image(96, 96), { src })
          await img.decode()
          const context = Object.assign(document.createElement('canvas'), { width: 96, height: 96 }).getContext('2d')!
          context.drawImage(img, 0, 0, 96, 96)
          return { size: [img.naturalWidth, img.naturalHeight], data: context.getImageData(0, 0, 96, 96).data }
        }))
        return { size: own!.size, differing: own!.data.filter((value, index) => Math.abs(value - drawing!.data[index]!) > 48).length }
      }, [`/${icon}`, `data:image/svg+xml;base64,${approved}`])
      expect(size).toEqual([96, 96])
      expect(differing, icon).toBeLessThan(50)
    }
  })
})
