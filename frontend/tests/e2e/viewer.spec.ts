/** A picture over the whole window (doc/architecture.md, section 13): fitted, nearer, moved, and after the window has changed. */
import type { Locator, Page } from '@playwright/test'
import { API, type Mock, dialog, expect, main, opened, test } from './app.ts'
import { BLUE, colour, png } from './attached.ts'

const frame = (page: Page) => dialog(page).locator('.frame')
const close = (page: Page) => dialog(page).getByRole('button', { name: '關閉' })
const button = (page: Page, name: '放大' | '縮小') => dialog(page).getByRole('button', { name, exact: true })
const box = async (at: Locator) => (await at.boundingBox())!
/** Shared, and opened from the conversation. */
async function large(page: Page, mock: Mock, name: string, width: number, height: number): Promise<Locator> {
  await mock.do('shareBytes', 'agy-前端', { group: 'API v2 遷移' }, name, png(width, height).toString('base64'))
  const preview = main(page).getByRole('button', { name: `放大 ${name}` })
  await preview.scrollIntoViewIfNeeded()
  await expect.poll(() => colour(preview.locator('canvas'))).toEqual(BLUE)
  await preview.click()
  const shown = dialog(page).getByRole('img', { name })
  await expect.poll(() => colour(shown)).toEqual(BLUE)
  await opened(page, name)
  return shown
}
/** In the middle of the window below the bar, all of it, touching two edges. */
async function fills(page: Page, shown: Locator, ratio: number): Promise<void> {
  await expect(async () => {
    const [picture, room] = [await box(shown), await box(frame(page))]
    expect(Math.max(picture.width / room.width, picture.height / room.height)).toBeGreaterThan(0.995)
    expect([picture.width <= room.width, picture.height <= room.height]).toEqual([true, true])
    expect(Math.abs(picture.x + picture.width / 2 - room.x - room.width / 2)).toBeLessThan(1.5)
    expect(Math.abs(picture.y + picture.height / 2 - room.y - room.height / 2)).toBeLessThan(1.5)
    expect(picture.width / picture.height / ratio).toBeCloseTo(1, 1)
    expect(await frame(page).evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight])).toEqual([0, 0])
  }).toPass({ timeout: 5000 })
}
/** Which part of the picture is in the middle of the frame. */
const inMiddle = (page: Page) => frame(page).evaluate((el) => {
  const [room, picture] = [el.getBoundingClientRect(), el.querySelector('canvas')!.getBoundingClientRect()]
  return [(room.left + room.width / 2 - picture.left) / picture.width, (room.top + room.height / 2 - picture.top) / picture.height].map((part) => Math.round(part * 100) / 100)
})

test.beforeEach(async ({ page }) => page.goto(`/g/${API}`).then(() => {}))

test('a wide picture fills the window, and after the window has changed again', async ({ page, mock }) => {
  const shown = await large(page, mock, 'wide.png', 3200, 800)
  const window = page.viewportSize()!
  const around = await box(frame(page))
  expect([around.x, around.width, Math.round(around.y + around.height)]).toEqual([0, window.width, window.height])
  // The bar: one line, the cross at its end.
  expect(around.y).toBeLessThan(64)
  const cross = await box(close(page))
  expect(window.width - cross.x - cross.width).toBeLessThan(16)
  await fills(page, shown, 4)
  await page.setViewportSize({ width: window.height, height: window.width })
  await fills(page, shown, 4)
  await page.setViewportSize({ width: 500, height: 320 })
  await fills(page, shown, 4)
})

test('a press brings it nearer at that point, the next one all of it', async ({ page, mock }) => {
  const shown = await large(page, mock, 'wide.png', 3200, 800)
  const whole = await box(shown)
  await shown.click({ position: { x: whole.width * 0.7, y: whole.height / 2 } })
  await expect.poll(async () => (await box(shown)).width).toBe(3200)
  await expect(button(page, '縮小')).toBeVisible()
  expect((await inMiddle(page))[0]).toBeCloseTo(0.7, 1)
  await page.mouse.click(page.viewportSize()!.width / 2, page.viewportSize()!.height / 2)
  await fills(page, shown, 4)
  // By the button: its middle.
  await button(page, '放大').click()
  await expect.poll(async () => (await box(shown)).width).toBe(3200)
  expect(await inMiddle(page)).toEqual([0.5, 0.5])
  await button(page, '縮小').click()
  await fills(page, shown, 4)
})

test('moved by the mouse, and letting go is no press; the wheel and the keys move it too', async ({ page, mock, phone }) => {
  test.skip(phone, 'a mouse')
  const shown = await large(page, mock, 'wide.png', 3200, 2400)
  await button(page, '放大').click()
  await expect.poll(async () => (await box(shown)).width).toBe(3200)
  const at = () => frame(page).evaluate((el) => [el.scrollLeft, el.scrollTop] as const)
  const [left, top] = await at()
  const { width, height } = page.viewportSize()!
  await page.mouse.move(width / 2, height / 2)
  await page.mouse.down()
  await page.mouse.move(width / 2 - 60, height / 2 - 40, { steps: 4 })
  await page.mouse.move(width / 2 - 120, height / 2 - 90, { steps: 4 })
  await page.mouse.up()
  expect(await at()).toEqual([left + 120, top + 90])
  await expect(button(page, '縮小')).toBeVisible()
  await page.mouse.wheel(0, 200)
  await expect.poll(async () => (await at())[1]).toBe(top + 290)
  await page.keyboard.press('ArrowLeft')
  await expect.poll(async () => (await at())[0]).toBeLessThan(left + 120)
  await page.keyboard.press('Home')
  await expect.poll(async () => (await at())[1]).toBe(0)
  // Nobody reaches the page behind it.
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expect(main(page).getByRole('button', { name: '放大 wide.png' })).toBeFocused()
})

test('a drag over all of it is no press, and one that nobody saw end moves nothing', async ({ page, mock, phone }) => {
  test.skip(phone, 'a mouse')
  const shown = await large(page, mock, 'wide.png', 3200, 2400)
  const { width, height } = page.viewportSize()!
  const [x, y] = [width / 2, height / 2]
  const at = () => frame(page).evaluate((el) => [el.scrollLeft, el.scrollTop])
  await page.mouse.move(x - 60, y)
  await page.mouse.down()
  await page.mouse.move(x + 60, y, { steps: 4 })
  await page.mouse.up()
  await fills(page, shown, 4 / 3)
  await shown.click()
  await expect.poll(async () => (await box(shown)).width).toBe(3200)
  const before = await at()
  // Ctrl and a press: the menu of a Mac.
  await shown.dispatchEvent('pointerdown', { pointerType: 'mouse', button: 0, buttons: 1, ctrlKey: true, clientX: x, clientY: y })
  await page.mouse.move(x - 90, y - 90, { steps: 3 })
  expect(await at()).toEqual(before)
  // Let go outside before it had moved far enough.
  await shown.dispatchEvent('pointerdown', { pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: y })
  await page.mouse.move(x, y, { steps: 3 })
  expect(await at()).toEqual(before)
  await expect(frame(page)).not.toHaveClass(/moving/)
})

test('no bar where the window is no whole number of pixels wide, and no white before the picture is drawn again', async ({ page, mock }) => {
  await page.addStyleTag({ content: 'ion-modal.dialog.whole { --width: calc(100% - 0.34px) !important }' })
  const shown = await large(page, mock, 'wide.png', 3200, 800)
  await fills(page, shown, 4)
  await close(page).click()
  await expect(dialog(page)).toHaveCount(0)
  await main(page).getByRole('button', { name: '放大 wide.png' }).click()
  const first = await shown.evaluate((el: HTMLCanvasElement) => [el.width, el.getBoundingClientRect().width])
  expect(first[0]! > 1 || first[1]! <= 300).toBe(true)
  await fills(page, shown, 4)
})

test('a small picture grows to twice its size, and a press still brings it nearer', async ({ page, mock }) => {
  const shown = await large(page, mock, 'small.png', 120, 90)
  const room = await box(frame(page))
  expect((await box(shown)).width).toBe(240)
  expect(await inMiddle(page)).toEqual([0.5, 0.5])
  await shown.click()
  await expect.poll(async () => (await box(shown)).width).toBe(480)
  if (room.width >= 480) expect(await inMiddle(page)).toEqual([0.5, 0.5])
})

test('a whole page is as wide as the window and scrolls down, also by a key that is pressed at once', async ({ page, mock }) => {
  const shown = await large(page, mock, 'page.png', 1280, 9000)
  const [picture, room] = [await box(shown), await box(frame(page))]
  // Less the room of a bar, where the system has one.
  expect(room.width - picture.width).toBeLessThan(20)
  expect(Math.abs(picture.y - room.y)).toBeLessThan(1)
  expect(await frame(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await page.keyboard.press('End')
  await expect.poll(async () => Math.round((await box(shown)).y + (await box(shown)).height)).toBe(Math.round(room.y + room.height))
  await expect(close(page)).toBeInViewport({ ratio: 1 })
  // A narrow one stays readable on a wide screen.
  await close(page).click()
  await expect(dialog(page)).toHaveCount(0)
  const narrow = await large(page, mock, 'strip.png', 300, 3000)
  expect((await box(narrow)).width).toBe(Math.min(600, Math.floor(await frame(page).evaluate((el) => el.clientWidth))))
})

test('two fingers bring it nearer and back, one moves it', async ({ page, mock, phone }) => {
  test.skip(!phone, 'fingers')
  const shown = await large(page, mock, 'wide.png', 1600, 1200)
  const whole = await box(shown)
  const [x, y] = [whole.x + whole.width / 2, whole.y + whole.height / 2]
  const screen = await page.context().newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...xs: number[]) => screen.send('Input.dispatchTouchEvent', { type, touchPoints: xs.map((at, id) => ({ x: at, y, id })) })
  const spread = async (from: number, to: number) => {
    await touch('touchStart', x - from, x + from)
    for (let n = 1; n <= 5; n++) await touch('touchMove', ...[-1, 1].map((side) => x + side * (from + ((to - from) * n) / 5)))
    await touch('touchEnd')
  }
  await spread(20, 60)
  await expect.poll(async () => Math.round(((await box(shown)).width / whole.width) * 10)).toBe(30)
  expect(await inMiddle(page)).toEqual([0.5, 0.5])
  await expect(button(page, '縮小')).toBeVisible()
  // Not the page itself.
  expect(await page.evaluate(() => visualViewport!.scale)).toBe(1)
  const before = await frame(page).evaluate((el) => el.scrollLeft)
  await touch('touchStart', x + 60)
  for (let n = 1; n <= 6; n++) await touch('touchMove', x + 60 - 20 * n)
  await touch('touchEnd')
  await expect.poll(() => frame(page).evaluate((el) => el.scrollLeft)).toBeGreaterThan(before + 50)
  await spread(100, 20)
  await fills(page, shown, 4 / 3)
  await expect(button(page, '放大')).toBeVisible()
})
