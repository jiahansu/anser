/** A picture of one's own for a group: chosen, cut by finger, mouse and keyboard, sent small and bare, seen everywhere. */
import type { Page, Request } from '@playwright/test'
import { API, colleague, dialog, expect, info, list, main, openInfo, test } from './app.ts'
import { BLUE, colour, media } from './attached.ts'
import { colors, cutter, cutting, middle, photo, quarters } from './pictures.ts'

// Playwright's recorder fetches a `blob:` picture that could not be shown, which the page's policy blocks: a console error
// that is not the page's.
test.use({ trace: 'off' })

const NAME = 'API v2 遷移'
/** Is the page built with a decoder for HEIC (heic.spec.ts)? */
const decoder = process.env.HEIC_DECODER === '1'
/** The writes to groups as they leave. */
function writes(page: Page): Request[] {
  const sent: Request[] = []
  page.on('request', (request) => request.method() !== 'GET' && /\/api\/groups(\/[^/]+(\/picture)?)?$/.test(request.url()) && sent.push(request))
  return sent
}
/** Names of the tags in a PNG's `eXIf`; none without one. */
function tagged(png: Buffer): string[] {
  const at = png.indexOf('eXIf') + 4
  if (at < 4) return []
  const names: string[] = []
  const read = (from: number) => {
    for (let n = 0; n < png.readUInt16BE(from); n++) {
      const entry = from + 2 + 12 * n
      const tag = png.readUInt16BE(entry)
      if (tag === 0x8769) read(at + png.readUInt32BE(entry + 8))
      else names.push(tag.toString(16))
    }
  }
  expect(png.subarray(at, at + 4).toString('latin1')).toBe('MM\0*')
  read(at + png.readUInt32BE(at + 4))
  return names
}
async function changing(page: Page, narrow: boolean) {
  await page.goto(`/g/${API}`)
  const pane = await openInfo(page, narrow, '查看群組資料')
  await pane.getByRole('button', { name: '換圖示' }).click()
  await expect(dialog(page).getByRole('heading', { name: '換圖示' })).toBeVisible()
  return pane
}

test('a photo of a phone leaves as a small upright square, without the place it was taken at', async ({ page, narrow, mock, browserName }) => {
  const sent = writes(page)
  const pane = await changing(page, narrow)
  const chosen = await photo(page)
  expect(chosen.buffer.includes('SecretPlace')).toBe(true)
  const button = dialog(page).getByRole('button', { name: '上傳圖片' })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()])
  // The kinds that make a phone convert its own (HEIC) before it hands it over. Named itself only where our decoder reads it.
  const itself = !decoder || browserName === 'webkit'
  expect(await chooser.element().getAttribute('accept')).toBe(`image/png,image/jpeg,image/webp${itself ? '' : ',image/heic,.heic,.heif'}`)
  await chooser.setFiles(chosen)
  await expect(cutter(page).getByRole('heading', { name: '調整圖片' })).toBeVisible()
  // The preview in the two sizes of the page, on the tile's own rounded corners.
  const tiles = cutter(page).locator('.tiles canvas')
  expect(await tiles.evaluateAll((all) => all.map((one) => [one.getBoundingClientRect().width, parseFloat(getComputedStyle(one).borderRadius).toFixed(1)]))).toEqual([[46, '14.0'], [36, '10.9']])
  expect(await colors(tiles.first())).toEqual(['red', 'green', 'blue', 'yellow'])
  await cutter(page).getByRole('button', { name: '儲存' }).click()
  await expect(page.getByText('圖片已更換')).toBeVisible()
  await expect(dialog(page)).toHaveCount(0)
  // Safari gives a button no focus for a click, so none comes back; for the keyboard it does (below).
  if (browserName !== 'webkit') await expect(pane.getByRole('button', { name: '換圖示' })).toBeFocused()

  expect(sent.map((request) => `${request.method()} ${new URL(request.url()).pathname}`)).toEqual([`PUT /api/groups/${API}/picture`])
  expect(await sent[0]!.headerValue('content-type')).toBe('image/png')
  // The mock keeps the bytes as they came; Playwright does not see the body of a Blob.
  const body = await (await mock.get((await mock.group(NAME)).picture!)).body()
  expect([body.subarray(1, 4).toString(), body.readUInt32BE(16), body.readUInt32BE(20)]).toEqual(['PNG', 256, 256])
  expect(body.length).toBeLessThan(320 * 1024)
  for (const trace of ['SecretPlace', 'Exif', 'IMG_0042', 'iCCP']) expect(body.includes(trace)).toBe(false)
  // WebKit writes an `eXIf` of its own: colour space, width and height, nothing of the photo.
  expect(tagged(body)).toEqual(browserName === 'webkit' ? ['a001', 'a002', 'a003'] : [])

  const worn = pane.locator('.facts .avatar.group img')
  await expect(worn).toHaveJSProperty('naturalWidth', 256)
  expect(await colors(worn)).toEqual(['red', 'green', 'blue', 'yellow'])
  // A decoration: the name beside it says which group it is.
  await expect(worn).toHaveAttribute('alt', '')
  await expect(pane.locator('.facts .avatar.group')).toHaveAttribute('aria-hidden', 'true')
})

test('a HEIC is cut like every other where the page can read it, and refused where it cannot', async ({ page, narrow, mock, browserName }) => {
  const asked: string[] = []
  page.on('request', (request) => /libheif|heic/.test(request.url()) && asked.push(request.url()))
  await changing(page, narrow)
  const field = dialog(page).locator('input[type=file]')
  const refused = dialog(page).getByRole('alert').filter({ hasText: '這張圖片無法使用' })
  const HEIC = media('photo.heic')
  if (!decoder && browserName !== 'webkit') {
    await field.setInputFiles({ name: 'IMG_1.HEIC', mimeType: 'image/heic', buffer: HEIC })
    await expect(refused).toBeVisible()
    return expect(asked).toEqual([])
  }
  await field.setInputFiles({ name: 'half.heic', mimeType: 'image/heic', buffer: Buffer.concat([HEIC.subarray(0, 28), Buffer.alloc(1508, 7)]) })
  await expect(refused).toBeVisible()
  // A system that does not know the kind gives another, or none.
  await cutting(page, { name: 'IMG_1.HEIC', mimeType: decoder ? 'application/octet-stream' : '', buffer: HEIC })
  await expect(refused).toHaveCount(0)
  // Stored lying, blue above and seen upright.
  const seen = await colour(cutter(page).locator('.frame canvas'))
  expect(Math.max(...seen!.map((value, at) => Math.abs(value - BLUE[at]!)))).toBeLessThan(8)
  await cutter(page).getByRole('button', { name: '儲存' }).click()
  await expect(page.getByText('圖片已更換')).toBeVisible()
  const body = await (await mock.get((await mock.group(NAME)).picture!)).body()
  expect([body.subarray(1, 4).toString(), body.readUInt32BE(16), body.readUInt32BE(20)]).toEqual(['PNG', 256, 256])
  for (const trace of ['Anser Test Camera', 'Exif', 'iCCP']) expect(body.includes(trace)).toBe(false)
})

test('the mouse pushes the picture, the wheel enlarges it at the pointer, a click brings a place to the middle', async ({ page, narrow, isMobile, browserName }) => {
  test.skip(browserName === 'webkit' && isMobile, 'Playwright has no wheel in mobile WebKit')
  await changing(page, narrow)
  await cutting(page)
  const frame = cutter(page).getByRole('application', { name: '圖片範圍' })
  const box = (await frame.boundingBox())!
  const at = (x: number, y: number) => [box.x + box.width * x, box.y + box.height * y] as const
  await page.mouse.move(...at(0.75, 0.25))
  await page.mouse.wheel(0, -600)
  await expect.poll(() => middle(page)).toBe('green')
  // Pushed to the right: what lies left of it comes.
  await page.mouse.move(...at(0.2, 0.5))
  await page.mouse.down()
  await page.mouse.move(...at(0.6, 0.5), { steps: 4 })
  await page.mouse.move(...at(0.98, 0.5), { steps: 4 })
  await page.mouse.up()
  await expect.poll(() => middle(page)).toBe('red')
  await page.mouse.move(...at(0.5, 0.5))
  await page.mouse.wheel(0, 2000)
  await expect.poll(() => colors(cutter(page).locator('.frame canvas'))).toEqual(['red', 'green', 'blue', 'yellow'])
  await page.mouse.click(...at(0.7, 0.9))
  // At the edge there is nothing more to move. Closer first, and the same click does it.
  for (let n = 0; n < 5; n++) await cutter(page).getByRole('button', { name: '放大' }).click()
  for (const spot of [at(0.95, 0.95), at(0.95, 0.95)]) await page.mouse.click(...spot)
  await expect.poll(() => middle(page)).toBe('yellow')
})

test('two fingers enlarge and push, one finger pushes', async ({ page, narrow, hasTouch, browserName }) => {
  test.skip(!hasTouch, 'no touch here')
  test.skip(browserName === 'webkit', 'Playwright moves fingers in Chromium only (CDP); tried by hand')
  await changing(page, narrow)
  await cutting(page)
  const frame = cutter(page).getByRole('application')
  const box = (await frame.boundingBox())!
  const session = await page.context().newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...points: [number, number][]) =>
    session.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x: box.x + box.width * x, y: box.y + box.height * y, id })) })
  const slider = cutter(page).getByRole('slider', { name: '縮放' })
  const before = Number(await slider.inputValue())
  await touch('touchStart', [0.7, 0.7], [0.8, 0.8])
  for (const apart of [0.1, 0.2, 0.3]) await touch('touchMove', [0.7 - apart / 2, 0.7 - apart / 2], [0.8 + apart / 2, 0.8 + apart / 2])
  await touch('touchEnd')
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(before + 20)
  await expect.poll(() => middle(page)).toBe('yellow')
  for (let n = 0; n < 2; n++) {
    await touch('touchStart', [0.1, 0.1])
    for (const x of [0.3, 0.5, 0.7, 0.95]) await touch('touchMove', [x, 0.1])
    await touch('touchEnd')
  }
  await expect.poll(() => middle(page)).toBe('blue')
  // The page behind did not move, and no tap was read into it.
  expect((await frame.boundingBox())!.y).toBeCloseTo(box.y, 0)
})

test('with the keyboard alone, from the button to the saved picture', async ({ page, narrow, mock, browserName }) => {
  // Safari's Tab goes from field to field only, unless its user sets it; with Option it stops at buttons too.
  const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
  // From now on Playwright catches the choosers: asked for together with the key, it may come too late.
  page.on('filechooser', () => {})
  await page.goto(`/g/${API}`)
  const pane = await openInfo(page, narrow, '查看群組資料')
  await pane.getByRole('button', { name: '換圖示' }).focus()
  await page.keyboard.press('Enter')
  await expect(dialog(page).getByRole('heading', { name: '換圖示' })).toBeFocused()
  await page.keyboard.press(tab)
  await expect(dialog(page).getByRole('button', { name: '上傳圖片' })).toBeFocused()
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Enter')])
  await chooser.setFiles(quarters())
  const frame = cutter(page).getByRole('application', { name: '圖片範圍' })
  await expect(frame).toBeFocused()
  // Told to who hears the page; nobody has to read it.
  await expect(frame).toHaveAccessibleDescription('方向鍵移動，+ 和 - 縮放。')
  await expect(cutter(page).getByText('方向鍵')).toBeHidden()
  for (let n = 0; n < 5; n++) await page.keyboard.press('+')
  for (let n = 0; n < 6; n++) await page.keyboard.press('ArrowLeft')
  for (let n = 0; n < 6; n++) await page.keyboard.press('ArrowUp')
  await expect.poll(() => middle(page)).toBe('yellow')
  await page.keyboard.press(tab)
  await expect(cutter(page).getByRole('button', { name: '縮小' })).toBeFocused()
  await page.keyboard.press(tab)
  const slider = cutter(page).getByRole('slider', { name: '縮放' })
  await expect(slider).toBeFocused()
  await expect(slider).toHaveAttribute('aria-valuetext', '201%')
  await page.keyboard.press('Home')
  // 1200 x 900: the whole width is in the square at three quarters of the size.
  await expect(slider).toHaveAttribute('aria-valuetext', '75%')
  await expect.poll(() => colors(cutter(page).locator('.frame canvas'), [[0.5, 0.05], [0.25, 0.25], [0.5, 0.95]])).toEqual(['white', 'red', 'white'])
  for (let n = 0; n < 3; n++) await page.keyboard.press(tab)
  await expect(cutter(page).getByRole('button', { name: '儲存' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog(page)).toHaveCount(0)
  await expect(pane.getByRole('button', { name: '換圖示' })).toBeFocused()
  expect((await mock.group(NAME)).picture).toMatch(new RegExp(`^/api/groups/${API}/pictures/[0-9a-f]{32}$`))
})

test('what became of the keys and buttons is said, for whoever does not see it', async ({ page, narrow }) => {
  await changing(page, narrow)
  await cutting(page)
  const says = cutter(page).getByRole('status')
  await expect(says).toHaveText('')
  const frame = cutter(page).getByRole('application')
  await frame.press('ArrowLeft')
  await expect(says).toHaveText('縮放 100%，顯示圖片的中間')
  for (let n = 0; n < 4; n++) await frame.press('+')
  for (let n = 0; n < 9; n++) await frame.press('ArrowRight')
  for (let n = 0; n < 5; n++) await frame.press('ArrowDown')
  await expect(says).toHaveText('縮放 175%，顯示圖片的左上角')
  // The same sentence again is a new one: it goes away first.
  await says.evaluate((at) => {
    const texts: (string | null)[] = []
    new MutationObserver(() => {
      texts.push(at.textContent)
      at.setAttribute('data-heard', JSON.stringify(texts))
    }).observe(at, { childList: true, characterData: true, subtree: true })
  })
  await frame.press('ArrowLeft')
  await expect(says).toHaveAttribute('data-heard', JSON.stringify(['', '縮放 175%，顯示圖片的左上角']))
  for (let n = 0; n < 9; n++) await frame.press('ArrowRight')
  await expect(says).toHaveText(/^已經到邊緣。 ?縮放 175%，顯示圖片的左上角$/)
  await cutter(page).getByRole('button', { name: '縮小' }).click()
  await expect(says).toHaveText('縮放 140%，顯示圖片的左上角')
  for (let n = 0; n < 3; n++) await cutter(page).getByRole('button', { name: '縮小' }).click()
  await expect(says).toHaveText('縮放 75%，顯示整張圖片')
  await cutter(page).getByRole('button', { name: '縮小' }).click()
  await expect(says).toHaveText(/^已經縮到最小。 ?縮放 75%，顯示整張圖片$/)
  for (let n = 0; n < 12; n++) await cutter(page).getByRole('button', { name: '放大' }).click()
  await expect(says).toHaveText(/^已經放到最大。/)
  // The slider says its value itself.
  await cutter(page).getByRole('slider').press('Home')
  await page.waitForTimeout(600)
  await expect(says).toHaveText(/^已經放到最大。/)
})

test('left without saving: one dialog back, nothing sent, and the same file can be chosen again', async ({ page, narrow }) => {
  const sent = writes(page)
  await changing(page, narrow)
  for (const leave of [() => cutter(page).getByRole('button', { name: '取消' }).click(), () => page.keyboard.press('Escape')]) {
    await cutting(page)
    await leave()
    await expect(cutter(page)).toHaveCount(0)
    await expect(dialog(page).getByRole('heading', { name: '換圖示' })).toBeVisible()
    await expect(dialog(page).getByRole('radio')).toHaveCount(33)
    await expect(dialog(page).getByRole('radio', { name: '分支' })).toBeChecked()
  }
  expect(sent).toEqual([])
})

test('what is no picture is said beside the button, in plain words, and nothing is sent', async ({ page, narrow }) => {
  const sent = writes(page)
  await changing(page, narrow)
  const says = dialog(page).getByRole('alert').filter({ hasText: '這張圖片無法使用，請換一張 JPEG、PNG 或 WebP 圖片。' })
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="90"><rect width="90" height="90"/></svg>'
  for (const [name, mimeType, body] of [['logo.svg', 'image/svg+xml', svg], ['moving.gif', 'image/gif', 'GIF89a'], ['report.pdf', 'application/pdf', '%PDF-1.7'], ['broken.jpg', 'image/jpeg', 'no picture'], ['IMG_1.HEIC', 'image/heic', 'ftypheic']] as const) {
    await dialog(page).locator('input[type=file]').setInputFiles({ name, mimeType, buffer: Buffer.from(body) })
    await expect(says).toBeVisible()
    // One that can be used takes the sentence away.
    await cutting(page)
    await cutter(page).getByRole('button', { name: '取消' }).click()
    await expect(cutter(page)).toHaveCount(0)
    await expect(says).toHaveCount(0)
  }
  expect(sent).toEqual([])
})

/** A browser that alters what is read from a canvas, each value by up to `most`. What is on the screen stays right. */
const altering = (page: Page, most: number) =>
  page.addInitScript((far) => {
    const plain = CanvasRenderingContext2D.prototype.getImageData
    CanvasRenderingContext2D.prototype.getImageData = function (...where: Parameters<typeof plain>) {
      const found = plain.apply(this, where)
      for (let at = 0; at < found.data.length; at++) found.data[at]! += (at % 2 ? 1 : -1) * (at % (far + 1))
      return found
    }
  }, most)

test('a browser that gives out noise in place of the picture: said at once, and nothing is sent', async ({ page, narrow }) => {
  const sent = writes(page)
  await altering(page, 90)
  await changing(page, narrow)
  await dialog(page).locator('input[type=file]').setInputFiles(quarters())
  await expect(dialog(page).getByRole('alert')).toHaveText('這個瀏覽器的隱私設定會改掉圖片，請換一個瀏覽器上傳。')
  await expect(cutter(page)).toHaveCount(0)
  expect(sent).toEqual([])
})

test('a browser that alters a step or two, which nobody sees, is let through', async ({ page, narrow }) => {
  await altering(page, 3)
  await changing(page, narrow)
  await cutting(page)
  await cutter(page).getByRole('button', { name: '儲存' }).click()
  await expect(page.getByText('圖片已更換')).toBeVisible()
})

test('the hub refuses: said where the picture is cut, and the cut is still there for the next try', async ({ page, narrow, mock }) => {
  await changing(page, narrow)
  await mock.set({ picturesLeft: 0 })
  await cutting(page)
  await cutter(page).getByRole('button', { name: '放大' }).click()
  await cutter(page).getByRole('button', { name: '儲存' }).click()
  await expect(cutter(page).getByRole('alert')).toHaveText('次數太多了，請等 30 分鐘再試。')
  await expect(cutter(page).getByRole('slider')).toHaveAttribute('aria-valuetext', '125%')
  await mock.set({ picturesLeft: 1 })
  await cutter(page).getByRole('button', { name: '儲存' }).click()
  await expect(dialog(page)).toHaveCount(0)
  expect((await mock.group(NAME)).picture).toBeTruthy()
})

test('a picture that is worn is one more choice; back to the letters, and what the log says of both', async ({ page, narrow, mock }) => {
  await mock.do('wearPicture', await colleague(mock), NAME)
  const address = (await mock.group(NAME)).picture!
  const sent = writes(page)
  const pane = await changing(page, narrow)
  await expect(dialog(page).getByRole('radio')).toHaveCount(34)
  await expect(dialog(page).getByRole('radio', { name: '上傳的圖片' })).toBeChecked()
  // Looked at and left alone, or only another colour behind it: it stays.
  await dialog(page).getByTitle('白色').click()
  await dialog(page).getByRole('button', { name: '儲存' }).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await mock.group(NAME)).toMatchObject({ picture: address, color: 'white' })
  await pane.getByRole('button', { name: '換圖示' }).click()
  await dialog(page).getByTitle('用名稱的字').click()
  await dialog(page).getByRole('button', { name: '儲存' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(pane.locator('.facts .avatar.group')).toHaveText('API')
  await expect(pane.locator('.facts .avatar.group img')).toHaveCount(0)
  expect(sent.map((request) => request.postData())).toEqual(['{"color":"white"}', '{"icon":null}'])
  expect((await mock.get(address)).status()).toBe(404)
  await page.goto('/log?action=group_picture_set')
  await expect(main(page).getByText(`chen 為「${NAME}」上傳了圖片`)).toHaveCount(1)
  // Not by a new load: WebKit makes an error of the page out of what that cuts off, here a module Ionic asks for when the page rests.
  await main(page).getByRole('combobox', { name: '動作' }).selectOption('group_icon_changed')
  await expect(main(page).getByText(`lin 更換了「${NAME}」的圖示`)).toHaveCount(2)
})

test('the picture that a colleague has uploaded meanwhile is chosen: it is worn already, so nothing is sent', async ({ page, narrow, mock }) => {
  const sent = writes(page)
  const pane = await changing(page, narrow)
  const chen = await colleague(mock)
  await mock.do('wearPicture', chen, NAME)
  const address = (await mock.group(NAME)).picture!
  await dialog(page).getByTitle('上傳的圖片').click()
  await dialog(page).getByRole('button', { name: '儲存' }).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(sent).toEqual([])
  // With another colour: only that.
  await mock.do('setLook', chen, API, { icon: 'moon' })
  await expect(pane.locator('.facts .avatar.group path')).toHaveCount(1)
  await pane.getByRole('button', { name: '換圖示' }).click()
  await mock.do('wearPicture', chen, NAME)
  await dialog(page).getByTitle('上傳的圖片').click()
  await dialog(page).getByTitle('白色').click()
  await dialog(page).getByRole('button', { name: '儲存' }).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(sent.map((request) => request.postData())).toEqual(['{"color":"white"}'])
  expect(await mock.group(NAME)).toMatchObject({ picture: address, icon: null, color: 'white' })
})

test('a new group gets its picture with its name: the group first, then the picture', async ({ page, mock }) => {
  const sent = writes(page)
  await page.goto('/chats')
  await page.getByRole('button', { name: '建立群組' }).click()
  await dialog(page).getByLabel('群組名稱').fill('山上基地台')
  await dialog(page).getByRole('button', { name: '選圖示' }).click()
  await dialog(page).getByTitle('深灰', { exact: true }).click()
  await cutting(page)
  await cutter(page).getByRole('button', { name: '使用這張圖片' }).click()
  await expect(cutter(page)).toHaveCount(0)
  expect(sent).toEqual([])
  // Beside "choose an icon", and as one more choice: another icon can be tried and the picture taken again.
  const shown = dialog(page).locator('.row .avatar.group img')
  await expect(shown).toHaveJSProperty('naturalWidth', 256)
  await expect(dialog(page).getByRole('radio', { name: '上傳的圖片' })).toBeChecked()
  await dialog(page).getByTitle('火箭').click()
  await expect(shown).toHaveCount(0)
  await dialog(page).getByTitle('上傳的圖片').click()
  await dialog(page).getByRole('button', { name: '建立', exact: true }).click()
  await expect(main(page).getByRole('heading', { name: '山上基地台' })).toBeFocused()
  await expect(main(page).locator('.pane-head .avatar.group img')).toHaveCount(1)
  const made = await mock.group('山上基地台')
  expect(sent.map((request) => `${request.method()} ${new URL(request.url()).pathname}`)).toEqual(['POST /api/groups', `PUT /api/groups/${made.id}/picture`])
  expect(sent[0]!.postData()).toBe('{"name":"山上基地台","color":"graphite"}')
  expect(made).toMatchObject({ icon: null, color: 'graphite' })
})

test('a picture that does not get through leaves a group with letters, says so, and makes no second group', async ({ page, mock }) => {
  const sent = writes(page)
  await mock.set({ picturesLeft: 0 })
  await page.goto('/chats')
  await page.getByRole('button', { name: '建立群組' }).click()
  await dialog(page).getByLabel('群組名稱').fill('山上基地台')
  await dialog(page).getByRole('button', { name: '選圖示' }).click()
  await cutting(page)
  await cutter(page).getByRole('button', { name: '使用這張圖片' }).click()
  await expect(cutter(page)).toHaveCount(0)
  await dialog(page).getByRole('button', { name: '建立', exact: true }).click()
  await expect(page.getByText('群組已建立，但圖片沒有存進去。次數太多了，請等 30 分鐘再試。')).toBeVisible()
  await expect(main(page).getByRole('heading', { name: '山上基地台' })).toBeFocused()
  expect(sent.filter((request) => request.method() === 'POST')).toHaveLength(1)
  expect(await mock.group('山上基地台')).toMatchObject({ icon: null, picture: null })
})

const pictures = (at: import('@playwright/test').Locator) => at.locator('.avatar.group img')
const loaded = (at: import('@playwright/test').Locator) => expect.poll(() => pictures(at).evaluateAll((all) => all.map((one) => (one as HTMLImageElement).naturalWidth)))

test('a colleague\u2019s picture comes and goes at once, wherever the group stands as a tile', async ({ page, narrow, phone, mock }) => {
  const chen = await colleague(mock)
  await page.goto(phone ? '/chats' : `/g/${API}`)
  const row = list(page).getByRole('link', { name: new RegExp(NAME) })
  await expect(row.locator('.avatar.group path')).toHaveCount(1)
  await mock.do('wearPicture', chen, NAME)
  await loaded(row).toEqual([256])
  const first = await pictures(row).getAttribute('src')
  if (!phone) await loaded(main(page).locator('.pane-head')).toEqual([256])
  // Another one: another address, so nobody keeps the old one from a cache.
  await mock.do('wearPicture', chen, NAME, 'quarters')
  await expect.poll(() => pictures(row).getAttribute('src')).not.toBe(first)
  await loaded(row).toEqual([256])
  await mock.do('pause', API, chen)
  // By the links, not by a new load: see the two kinds of the log above.
  const pages = page.getByRole('navigation')
  await pages.getByRole('link', { name: '待辦' }).click()
  await loaded(main(page)).toEqual([256])
  await pages.getByRole('link', { name: 'Agents' }).click()
  await list(page).getByText('claude-後端', { exact: true }).click()
  if (narrow) await main(page).getByRole('link', { name: /資料/ }).click()
  await loaded(info(page)).toEqual([256])
  await mock.do('setLook', chen, API, { icon: null })
  await expect(pictures(info(page))).toHaveCount(0)
})

test('a picture that does not come: the letters stand there, and the next one is tried', async ({ page, phone, mock }) => {
  test.skip(phone, 'one tile is enough')
  const chen = await colleague(mock)
  await mock.do('wearPicture', chen, NAME)
  const address = (await mock.group(NAME)).picture!
  await page.route(`**${address}`, (route) => route.fulfill({ status: 500, body: '' }))
  await page.goto(`/g/${API}`)
  const mark = main(page).locator('.pane-head .avatar.group')
  await expect(mark.locator('img')).toHaveCount(0)
  await expect(mark).toHaveText('API')
  await mock.do('wearPicture', chen, NAME, 'quarters')
  await expect(mark.locator('img')).toHaveJSProperty('naturalWidth', 256)
})

test('a picture that does not come once is asked for again: after a while, later each time, and at once when the network or the page is back', async ({ page, phone, mock }) => {
  test.skip(phone, 'one tile is enough')
  await mock.do('wearPicture', await colleague(mock), NAME)
  const address = (await mock.group(NAME)).picture!
  let [asked, away] = [0, true]
  await page.route(`**${address}`, (route) => {
    asked++
    return away ? route.fulfill({ status: 503, body: '' }) : route.continue()
  })
  await page.clock.install()
  await page.goto(`/g/${API}`)
  const mark = main(page).locator('.pane-head .avatar.group')
  await expect(mark).toHaveText('API')
  // One tile in the list, one in the head; a browser may ask once for both.
  const each = async () => {
    const before = asked
    return async (what: string, more: boolean) => {
      if (more) await expect.poll(() => asked > before, what).toBe(true)
      await page.waitForTimeout(200)
      expect(asked > before, what).toBe(more)
      await expect(mark.locator('img')).toHaveCount(0)
    }
  }
  await page.waitForTimeout(300)
  let since = await each()
  await page.clock.fastForward(10_000)
  await since('not yet', false)
  await page.clock.fastForward(6_000)
  await since('after a quarter of a minute', true)
  since = await each()
  await page.clock.fastForward(20_000)
  await since('the second time it waits longer', false)
  await page.clock.fastForward(12_000)
  await since('and asks again', true)
  for (const back of [() => window.dispatchEvent(new Event('online')), () => document.dispatchEvent(new Event('visibilitychange'))]) {
    since = await each()
    await page.evaluate(back)
    await since('at once', true)
  }
  away = false
  await page.clock.fastForward(16_000)
  await expect(mark.locator('img')).toHaveJSProperty('naturalWidth', 256)
  await expect(list(page).getByRole('link', { name: new RegExp(NAME) }).locator('.avatar.group img')).toHaveJSProperty('naturalWidth', 256)
  const enough = asked
  await page.clock.fastForward(600_000)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await page.waitForTimeout(200)
  expect(asked, 'what is there is not asked for again').toBe(enough)
})

test('a wide logo with clear parts: whole, on white', async ({ page, narrow }) => {
  await changing(page, narrow)
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    ;[canvas.width, canvas.height] = [600, 200]
    const context = canvas.getContext('2d')!
    context.fillStyle = '#1e3cdc'
    context.fillRect(0, 0, 200, 200)
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  await cutting(page, { name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') })
  await cutter(page).getByRole('slider').press('Home')
  await expect.poll(() => colors(cutter(page).locator('.frame canvas'), [[0.15, 0.5], [0.5, 0.5], [0.85, 0.5], [0.15, 0.1]])).toEqual(['blue', 'white', 'white', 'white'])
})

/** Whether every corner and side of the square can be seen and touched: nothing lies over it, and it is not cut off. */
const wholeFrame = (page: Page) =>
  cutter(page).locator('.frame').evaluate((frame) => {
    const { left, top, right, bottom } = frame.getBoundingClientRect()
    const [x, y] = [(left + right) / 2, (top + bottom) / 2]
    const places = [[left + 8, top + 2], [x, top + 2], [right - 8, top + 2], [left + 2, y], [x, y], [right - 2, y], [left + 8, bottom - 2], [x, bottom - 2], [right - 8, bottom - 2]] as const
    return places.every(([across, down]) => frame.contains(document.elementFromPoint(across, down)))
  })

for (const [width, height] of [[320, 568], [375, 553], [390, 664], [568, 320], [667, 375], [640, 450], [1280, 480]] as const)
  test(`a small or low window, ${width} x ${height}: the whole square, the slider and the buttons are in sight together`, async ({ page, narrow }) => {
    await changing(page, narrow)
    await page.setViewportSize({ width, height })
    await cutting(page)
    expect(await wholeFrame(page)).toBe(true)
    // Nor had anything to be scrolled away for it.
    await expect(cutter(page).getByRole('heading')).toBeInViewport({ ratio: 1 })
    expect((await cutter(page).locator('.frame').boundingBox())!.width).toBeGreaterThan(height < 350 ? 140 : 190)
    for (const part of [cutter(page).getByRole('slider'), ...['縮小', '放大', '取消', '儲存'].map((name) => cutter(page).getByRole('button', { name }))]) {
      await expect(part).toBeInViewport({ ratio: 1 })
      expect(await part.evaluate((at) => {
        const box = at.getBoundingClientRect()
        return [box.top + 2, box.bottom - 2].every((y) => at.contains(document.elementFromPoint(box.left + box.width / 2, y)))
      })).toBe(true)
    }
  })

for (const [width, height] of [[320, 568], [360, 640], [390, 844]] as const)
  test(`large text, ${width} x ${height}: the whole square is in sight, everything else can be reached and stays inside`, async ({ page, narrow }) => {
    await changing(page, narrow)
    await page.setViewportSize({ width, height })
    await cutting(page)
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
    await expect.poll(() => wholeFrame(page)).toBe(true)
    const beyond = () =>
      cutter(page).locator('.cutter').evaluate((all) => {
        const box = all.getBoundingClientRect()
        return [...all.querySelectorAll('canvas, button, input, span')].filter((one) => one.getBoundingClientRect().left < box.left - 1 || one.getBoundingClientRect().right > box.right + 1).map((one) => one.outerHTML.slice(0, 80))
      })
    await expect.poll(beyond).toEqual([])
    for (const name of ['放大', '取消', '儲存']) {
      await cutter(page).getByRole('button', { name }).focus()
      // Not 1: at this size its edges fall between two pixels.
      await expect(cutter(page).getByRole('button', { name })).toBeInViewport({ ratio: 0.98 })
    }
  })

test('in forced colours the picture is still there', async ({ page, phone, mock }) => {
  await page.emulateMedia({ forcedColors: 'active' })
  await mock.do('wearPicture', await colleague(mock), NAME, 'quarters')
  await page.goto(phone ? '/chats' : `/g/${API}`)
  const tile = pictures(list(page).getByRole('link', { name: new RegExp(NAME) }))
  await expect(tile).toBeVisible()
  await expect(tile).toHaveJSProperty('naturalWidth', 256)
  expect(await colors(tile)).toEqual(['red', 'green', 'blue', 'yellow'])
})
