/** HEIC pictures (doc/architecture.md, section 13, "HEIC"). The page is built with a decoder for them (HEIC_DECODER=1) or, as by
    default, without one: each run holds the tests of its own page. */
import type { Locator, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { announced, API, bubble, checkScreen, composer, dialog, expect, main, opened, test } from './app.ts'
import { BLUE, choose, colour, media, picture } from './attached.ts'

const decoder = process.env.HEIC_DECODER === '1'
/** A phone's photo: stored lying in six tiles, to be turned upright, 700 x 1200 then; Display P3; a place and a camera. */
const PHOTO = media('photo.heic')
const photo = (name = 'IMG_0001.HEIC', mimeType = 'image/heic') => ({ name, mimeType, buffer: PHOTO })

const tray = (page: Page) => composer(page).getByRole('list', { name: '附上的檔案' })
const text = (page: Page) => composer(page).getByLabel('訊息內容')
const send = (page: Page) => composer(page).getByRole('button', { name: '廣播' })
const card = (page: Page, name: string): Locator => main(page).getByRole('group', { name: `檔案 ${name}`, exact: true })
const preview = (page: Page, name: string) => card(page, name).getByRole('button', { name: `放大 ${name}` })
const canvas = (page: Page, name: string) => preview(page, name).locator('canvas')
async function saved(page: Page, name: string): Promise<Buffer> {
  const [download] = await Promise.all([page.waitForEvent('download'), card(page, name).getByRole('link', { name: `下載 ${name}` }).click()])
  return readFile(await download.path())
}
const size = (drawn: Locator) => drawn.evaluate((el: HTMLCanvasElement) => [el.width, el.height])
/** JPEG and the display's own colours cost a step or two; without its profile the blue would be 13 steps off. */
const blue = (drawn: Locator) => expect.poll(async () => Math.max(...((await colour(drawn)) ?? [999]).map((value, at) => Math.abs(value - BLUE[at]!)))).toBeLessThan(8)

/** What the page asked for that has to do with HEIC, and every address that was not there. */
let asked: string[]
let missing: string[]
test.beforeEach(async ({ page }) => {
  asked = []
  missing = []
  page.on('request', (request) => /libheif|heic/.test(request.url()) && asked.push(request.url().replace(/^.*\/([a-z.]+)-.*(\.\w+)$/, '$1$2')))
  page.on('response', (response) => response.status() === 404 && missing.push(response.url()))
  await page.goto(`/g/${API}`)
  await expect(send(page)).toBeVisible()
})
test.afterEach(() => expect(missing).toEqual([]))

test.describe('with the decoder', () => {
  test.skip(!decoder, 'the page is built without it: HEIC_DECODER=1 npx playwright test heic')

  test('a photo from a phone becomes a JPEG that everybody can open: upright, in its colours, without its place', async ({ page, browserName }) => {
    expect(PHOTO.includes('Yanshu Test Camera') && PHOTO.includes('Exif')).toBe(true)
    await choose(composer(page), picture('plan.png'))
    await expect(tray(page).locator('canvas')).toHaveCount(1)
    // Nobody pays for the decoder who needs none.
    expect(asked).toEqual([])
    await choose(composer(page), photo())
    await expect(tray(page).getByRole('listitem')).toHaveText([/^plan\.png/, /^IMG_0001\.jpg[\d.]+ KB$/])
    await blue(tray(page).locator('canvas').nth(1))
    expect(asked.sort()).toEqual(browserName === 'webkit' ? ['heic.worker.js'] : ['heic.worker.js', 'libheif.js', 'libheif.wasm'])
    await text(page).fill('現場的照片。')
    await send(page).click()
    await expect(announced(page)).toHaveText('已廣播')
    await blue(canvas(page, 'IMG_0001.jpg'))
    expect(await size(canvas(page, 'IMG_0001.jpg'))).toEqual([611, 1047])

    const sent = await saved(page, 'IMG_0001.jpg')
    expect(sent.subarray(0, 3).toString('hex')).toBe('ffd8ff')
    expect(sent.includes('Yanshu Test Camera') || sent.includes('GPS')).toBe(false)
    if (browserName !== 'webkit') expect(sent.includes('Exif')).toBe(false)
    await preview(page, 'IMG_0001.jpg').click()
    await opened(page, 'IMG_0001.jpg')
    const large = dialog(page).getByRole('img', { name: 'IMG_0001.jpg' })
    await blue(large)
    expect(await size(large)).toEqual([700, 1200])
  })

  test('one that an agent shared is seen, small and large; the download stays the file it is', async ({ page, mock }) => {
    await mock.do('shareBytes', 'agy-前端', { group: 'API v2 遷移' }, 'site.heic', PHOTO.toString('base64'), '現場。')
    await blue(canvas(page, 'site.heic'))
    expect((await saved(page, 'site.heic')).equals(PHOTO)).toBe(true)
    await preview(page, 'site.heic').click()
    await opened(page, 'site.heic')
    const large = dialog(page).getByRole('img', { name: 'site.heic' })
    await blue(large)
    expect(await size(large)).toEqual([700, 1200])
    // Turned once, kept for both.
    expect(asked.filter((name) => name === 'heic.worker.js')).toHaveLength(1)
  })

  test('it is known by its bytes, not by its name; what is transparent becomes white', async ({ page }) => {
    await choose(composer(page), photo('photo.jpg', 'image/jpeg'), { name: 'window', mimeType: '', buffer: media('clear.heic') }, picture('photo-2.jpg'))
    await expect(tray(page).getByRole('listitem')).toHaveText([/^photo\.jpg[\d.]+ KB$/, /^window\.jpg/, /^photo-2\.jpg/])
    await expect(tray(page).locator('canvas')).toHaveCount(3)
    // Read once: a second time Chrome has something to say about it.
    const window = tray(page).locator('canvas').nth(1)
    await expect.poll(() => window.evaluate((el: HTMLCanvasElement) => el.width)).toBeGreaterThan(2)
    const [corner, middle] = await window.evaluate((el: HTMLCanvasElement) => {
      const { data } = el.getContext('2d')!.getImageData(0, 0, el.width, el.height)
      const at = (x: number, y: number) => [...data.slice((y * el.width + x) * 4, (y * el.width + x) * 4 + 3)]
      return [at(2, 2), at(el.width >> 1, el.height >> 2)]
    })
    expect(corner).toEqual([255, 255, 255])
    expect(Math.max(...middle!.map((value, at) => Math.abs(value - BLUE[at]!)))).toBeLessThan(8)
  })

  test('a name that is taken by then gets a number', async ({ page }) => {
    await choose(composer(page), photo('a.heic'), photo('a.jpg', 'image/jpeg'), photo('a.HEIF'))
    await expect(tray(page).getByRole('listitem')).toHaveText([/^a-2\.jpg/, /^a\.jpg/, /^a-3\.jpg/])
  })

  test('sent before it is a JPEG: it waits, says so, can be stopped, and only the JPEG travels', async ({ page, browserName }) => {
    test.skip(browserName === 'webkit', 'nothing to hold up: it fetches no decoder')
    let go = () => {}
    const held = new Promise<void>((resolve) => (go = resolve))
    await page.route('**/libheif-*.wasm', async (route) => (await held, route.fallback()))
    const puts: string[] = []
    page.on('request', (request) => request.method() === 'PUT' && puts.push(request.url()))
    await choose(composer(page), photo())
    await expect(tray(page).getByRole('listitem')).toHaveText('IMG_0001.HEIC正在轉成 JPEG…')
    await checkScreen(page)
    await text(page).fill('現場的照片。')
    await send(page).click()
    await composer(page).getByRole('button', { name: '取消' }).click()
    await expect(announced(page)).toHaveText('已停止上傳')
    await expect(tray(page)).toContainText('正在轉成 JPEG…')
    await expect(text(page)).toHaveValue('現場的照片。')

    await send(page).click()
    await expect(composer(page).getByRole('progressbar', { name: '上傳進度' })).toHaveAttribute('aria-valuenow', '0')
    expect(puts).toEqual([])
    go()
    await blue(canvas(page, 'IMG_0001.jpg'))
    await expect(bubble(page, 'IMG_0001.jpg')).toContainText('現場的照片。')
    expect(puts).toHaveLength(1)
  })

  test('one that cannot be read stays a file, for the person who sends it and for everybody', async ({ page, mock, browserName }) => {
    // Safari draws what is there of half a picture.
    const cut = browserName === 'webkit' ? Buffer.concat([PHOTO.subarray(0, 28), Buffer.alloc(1508, 7)]) : PHOTO.subarray(0, 1536)
    await mock.do('shareBytes', 'agy-前端', { group: 'API v2 遷移' }, 'half.heic', cut.toString('base64'))
    await expect(card(page, 'half.heic').locator('.icon').first()).toBeVisible()
    await expect(preview(page, 'half.heic')).toHaveCount(0)
    await choose(composer(page), { ...photo('cut.heic'), buffer: cut }, photo('whole.heic'))
    await expect(tray(page).getByRole('listitem')).toHaveText([/^cut\.heic1\.5 KB$/, /^whole\.jpg/])
    await expect(tray(page).locator('canvas')).toHaveCount(1)
    await expect(composer(page).getByRole('alert')).toHaveCount(0)
    await send(page).click()
    await expect(announced(page)).toHaveText('已廣播')
    expect((await saved(page, 'cut.heic')).equals(cut)).toBe(true)
  })

  test('its worker alone may run WebAssembly, and has no network; the license is on the site', async ({ page }) => {
    const policies = new Map<string, string>()
    page.on('response', (response) => policies.set(response.url().replace(/^.*\/([a-z.]+)-.*(\.\w+)$/, '$1$2'), response.headers()['content-security-policy'] ?? ''))
    await page.reload()
    await choose(composer(page), photo())
    await blue(tray(page).locator('canvas'))
    expect(policies.get('heic.worker.js')).toBe("default-src 'none'; script-src 'self' 'wasm-unsafe-eval'")
    expect([...policies].filter(([name, policy]) => name !== 'heic.worker.js' && !name.startsWith('blob:') && /unsafe-eval/.test(policy))).toEqual([])
    await page.goto('/me/profile')
    const link = main(page).getByRole('link', { name: 'HEIC 解碼器授權（開新分頁）' })
    const said = await (await page.request.get((await link.getAttribute('href'))!)).text()
    for (const part of ['libheif 1.23.7', 'libde265 1.1.3', 'GNU LESSER GENERAL PUBLIC LICENSE', 'GNU GENERAL PUBLIC LICENSE', 'releases/download/v1.23.7/libheif-1.23.7.tar.gz', 'emcmake cmake -S libheif-']) expect(said).toContain(part)
  })
})

test.describe('without it', () => {
  test.skip(decoder, 'the page is built with it')

  test('a browser that reads HEIC itself still makes a JPEG of it; in every other it stays a file, and nothing is asked for', async ({ page, mock, browserName }) => {
    const itself = browserName === 'webkit'
    await mock.do('shareBytes', 'agy-前端', { group: 'API v2 遷移' }, 'site.heic', PHOTO.toString('base64'), '現場。')
    await expect(card(page, 'site.heic')).toContainText('3 KB')
    await choose(composer(page), photo())
    await expect(tray(page).getByRole('listitem')).toHaveText(itself ? /^IMG_0001\.jpg/ : /^IMG_0001\.HEIC3 KB$/)
    const name = itself ? 'IMG_0001.jpg' : 'IMG_0001.HEIC'
    await send(page).click()
    await expect(announced(page)).toHaveText('已廣播')
    if (itself) for (const seen of ['site.heic', name]) await blue(canvas(page, seen))
    else {
      for (const file of ['site.heic', name]) {
        await expect(card(page, file).locator('.icon').first()).toBeVisible()
        await expect(preview(page, file)).toHaveCount(0)
        expect((await saved(page, file)).equals(PHOTO)).toBe(true)
      }
      await expect(main(page).getByRole('alert')).toHaveCount(0)
    }
    expect(asked.filter((file) => file !== 'heic.worker.js' || !itself)).toEqual([])
    await page.goto('/me/profile')
    await expect(main(page).getByRole('link', { name: /CLI 圖示授權/ })).toBeVisible()
    await expect(main(page).getByRole('link', { name: /HEIC/ })).toHaveCount(0)
  })
})
