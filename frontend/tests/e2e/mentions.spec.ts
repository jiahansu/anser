/** "@": the list of names, its keys, what is sent, where a name is marked, and who is told. */
import type { Browser, Page } from '@playwright/test'
import { API, bubble, composer, expect, list, main, messageMenu, type Mock, settled, test } from './app.ts'
import { called as named, CALL, together } from './screens/mentions.ts'

const field = (page: Page) => main(page).getByLabel('訊息內容', { exact: true })
const names = (page: Page) => page.getByRole('listbox', { name: '可以提到的名字' })
const option = (page: Page, name: string | RegExp) => names(page).getByRole('option', { name })
const chosen = (page: Page) => names(page).getByRole('option', { selected: true })
const send = (page: Page) => composer(page).getByRole('button', { name: '廣播' }).click()
async function as(name: string, mock: Mock, browser: Browser, baseURL: string): Promise<Page> {
  const context = await browser.newContext({ baseURL, locale: 'zh-TW', viewport: { width: 1280, height: 800 } })
  await mock.enter(context, baseURL)
  await mock.signIn(`${name}@example.com`, context)
  return context.newPage()
}

test('the keys: down, up, Enter picks and sends nothing, Escape closes the list alone', async ({ page }) => {
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('請 @')
  await expect(names(page)).toBeVisible()
  await expect(field(page)).toBeFocused()
  const all = await names(page).getByRole('option').count()
  expect(all).toBeGreaterThan(3)
  // Oneself is not in it.
  await expect(option(page, /lin@example\.com/)).toHaveCount(0)
  await expect(field(page)).toHaveAttribute('aria-activedescendant', (await names(page).getByRole('option').first().getAttribute('id'))!)
  await field(page).press('ArrowDown')
  await expect(names(page).getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true')
  await field(page).press('ArrowUp')
  await field(page).press('ArrowUp')
  await expect(names(page).getByRole('option').nth(all - 1)).toHaveAttribute('aria-selected', 'true')

  await field(page).pressSequentially('chen')
  await expect(chosen(page)).toContainText('chen@example.com')
  await field(page).press('Enter')
  await expect(names(page)).toBeHidden()
  await expect(field(page)).toHaveValue('請 @chen ')
  await field(page).pressSequentially('看 @')
  await expect(names(page)).toBeVisible()
  await field(page).press('Escape')
  await expect(names(page)).toBeHidden()
  await field(page).pressSequentially('c')
  await expect(names(page)).toBeHidden()
  await expect(field(page)).toHaveValue('請 @chen 看 @c')
})

test('no list in an address, nor when nobody fits; then Enter sends', async ({ page, phone }) => {
  await page.goto(`/g/${API}`)
  for (const text of ['ann@example.com', 'https://example.com/@chen']) {
    await field(page).fill('')
    await field(page).pressSequentially(text)
    await expect(names(page)).toBeHidden()
  }
  await field(page).fill('')
  await field(page).pressSequentially('@zzz')
  await expect(names(page)).toBeHidden()
  if (phone) await send(page)
  else await field(page).press('Enter')
  await expect(bubble(page, '@zzz')).toBeVisible()
  await expect(bubble(page, '@zzz').locator('.name')).toHaveCount(0)
})

test('an input method at work keeps its keys', async ({ page, browserName, phone }) => {
  test.skip(browserName !== 'chromium' || phone, 'a composition is made through the protocol of Chromium')
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('@')
  await expect(names(page)).toBeVisible()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: 'ㄔㄣ', selectionStart: 2, selectionEnd: 2 })
  await expect(names(page)).toBeVisible()
  const sent: string[] = []
  page.on('request', (request) => request.method() === 'POST' && sent.push(request.url()))
  await field(page).dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true })
  await expect(names(page)).toBeVisible()
  await cdp.send('Input.insertText', { text: 'chen' })
  await expect(chosen(page)).toContainText('chen@example.com')
  expect(sent).toEqual([])

  // The word ends as it stood there in the making: nobody is called so, and the list goes.
  await field(page).fill('')
  await field(page).pressSequentially('@')
  await expect(names(page)).toBeVisible()
  await cdp.send('Input.imeSetComposition', { text: '大家', selectionStart: 2, selectionEnd: 2 })
  await expect(names(page)).toBeVisible()
  await cdp.send('Input.insertText', { text: '大家' })
  await expect(names(page)).toBeHidden()
  await field(page).press('Enter')
  await expect(bubble(page, '@大家')).toBeVisible()
})

test('one put in front of two of one name leaves both as they were', async ({ page, mock }) => {
  await named(mock, 'chen')
  const [chen, wu, agent] = await Promise.all([mock.user('chen@example.com'), mock.user('wu@example.com'), mock.agent('chen')])
  await page.goto(`/g/${API}`)
  for (const [typed, whose] of [['@che', /chen 你的 agent/], ['@che', /chen@example\.com/]] as const) {
    await field(page).pressSequentially(typed)
    await option(page, whose).click()
  }
  await expect(field(page)).toHaveValue('@chen @chen ')
  await field(page).press('Home')
  await field(page).pressSequentially('@wu@example.com')
  await option(page, /wu@example\.com/).click()
  await expect(field(page)).toHaveValue('@wu @chen @chen ')
  const request = page.waitForRequest((one) => one.method() === 'POST' && one.url().endsWith('/messages'))
  await send(page)
  expect((await request).postDataJSON().mentions).toEqual([wu!.id, agent.id, chen!.id])
  // Also one of the same name, directly before it.
  await field(page).pressSequentially('@che')
  await option(page, /chen@example\.com/).click()
  await field(page).press('Home')
  await field(page).pressSequentially('@che')
  await option(page, /chen 你的 agent/).click()
  await expect(field(page)).toHaveValue('@chen @chen ')
  const next = page.waitForRequest((one) => one.method() === 'POST' && one.url().endsWith('/messages'))
  await send(page)
  expect((await next).postDataJSON().mentions).toEqual([agent.id, chen!.id])
})

test('closed with Escape in one message, the list opens in the next', async ({ page }) => {
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('@')
  await expect(names(page)).toBeVisible()
  await field(page).press('Escape')
  await field(page).pressSequentially('5 pm?')
  await send(page)
  await expect(field(page)).toHaveValue('')
  await field(page).pressSequentially('@')
  await expect(names(page)).toBeVisible()
})

test('a press picks; whose name is deleted again is not called; the list leaves the box free', async ({ page, mock, browser, baseURL }) => {
  await named(mock)
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('@')
  await expect(names(page)).toBeVisible()
  const [over, box] = [(await names(page).boundingBox())!, (await field(page).boundingBox())!]
  expect(over.y + over.height).toBeLessThanOrEqual(box.y)
  expect(over.y).toBeGreaterThanOrEqual(0)
  await option(page, /wu@example\.com/).click()
  await expect(field(page)).toBeFocused()
  await field(page).pressSequentially('and @che')
  await option(page, /chen@example\.com/).click()
  await expect(field(page)).toHaveValue('@wu and @chen ')
  await field(page).fill('@chen 交給你')
  const request = page.waitForRequest((one) => one.method() === 'POST' && one.url().endsWith('/messages'))
  await send(page)
  const { id } = await mock.user('chen@example.com')
  expect((await request).postDataJSON()).toMatchObject({ text: '@chen 交給你', mentions: [id] })
  const mark = bubble(page, '交給你').locator('.name')
  await expect(mark).toHaveText('@chen')
  await expect(mark).toHaveJSProperty('tagName', 'SPAN')

  const other = await as('chen', mock, browser, baseURL!)
  await other.goto('/chats')
  const entry = list(other).getByRole('link', { name: /^API v2/ })
  await expect(entry.getByText('有人提到你')).toBeVisible()
  await entry.click()
  await expect(bubble(other, '交給你').locator('mark.name')).toHaveText('@chen')
  await expect(list(other).getByText('有人提到你')).toHaveCount(0)
  await other.goto('/chats')
  await expect(list(other).getByText('有人提到你')).toHaveCount(0)
  await other.context().close()
})

test('marks in a name are letters, and copied it is plain text', async ({ page, mock }) => {
  await named(mock, 'codex *beta* `2`')
  await page.goto(`/g/${API}`)
  const mine = bubble(page, CALL)
  await expect(mine.locator('mark.name')).toHaveText('@lin')
  await expect(mine.locator('em, strong').filter({ hasText: 'beta' })).toHaveCount(0)
  await expect(mine.locator('span.name')).toHaveText('@codex *beta* `2`')
})

test('in a private chat: who is in a group of both, and of them who was picked', async ({ page, mock, phone }) => {
  const path = await together(mock)
  const [wu, agent] = await Promise.all([mock.user('wu@example.com'), mock.agent('codex-測試')])
  await page.goto(path)
  await field(page).pressSequentially('@')
  await expect(names(page)).toBeVisible()
  for (const nobody of [/lin@example\.com/, /hsu@example\.com/, /huang@example\.com/]) await expect(option(page, nobody)).toHaveCount(0)
  await option(page, /wu@example\.com/).click()
  await field(page).pressSequentially('問過 @codex')
  await option(page, 'codex-測試').click()
  await expect(field(page)).toHaveValue('@wu 問過 @codex-測試 ')
  // It is there still after a look into another chat.
  if (!phone) {
    await list(page).getByRole('link', { name: /^API v2/ }).click()
    await expect(field(page)).toHaveValue('')
    await list(page).getByRole('link', { name: /^hsu/ }).click()
    await expect(field(page)).toHaveValue('@wu 問過 @codex-測試 ')
  }
  const request = page.waitForRequest((one) => one.method() === 'POST' && one.url().endsWith('/direct'))
  await composer(page).getByRole('button', { name: '傳送' }).click()
  expect((await request).postDataJSON()).toMatchObject({ mentions: [wu!.id, agent.id] })
  await expect(bubble(page, '問過').locator('.name')).toHaveText(['@wu', '@codex-測試'])
})

test('in a private chat the groups of both stand first; one that is called like an agent is told apart', async ({ page, mock }) => {
  const path = await together(mock)
  const [hers, agent, lin] = [await mock.group('API v2 遷移'), await mock.agent('codex-測試'), await mock.user('lin@example.com')]
  await page.goto(path)
  await field(page).pressSequentially('@')
  await expect(names(page).getByRole('option').first()).toContainText('群組')
  await expect(option(page, 'API v2 遷移 群組')).toHaveCount(1)
  // One that the other is not in.
  await expect(option(page, '資料標註 群組')).toHaveCount(0)
  await field(page).pressSequentially('api')
  await option(page, 'API v2 遷移 群組').click()
  await expect(field(page)).toHaveValue('@API v2 遷移 ')
  await mock.do('setAlias', lin!.id, agent.id, 'API v2 遷移')
  await field(page).pressSequentially('裡的 @api')
  await expect(names(page).getByRole('option')).toHaveCount(2)
  await option(page, /^Codex/).click()
  await field(page).pressSequentially('說好了')
  const request = page.waitForRequest((one) => one.method() === 'POST' && one.url().endsWith('/direct'))
  await composer(page).getByRole('button', { name: '傳送' }).click()
  expect((await request).postDataJSON().mentions).toEqual([hers.id, agent.id])
  const marks = bubble(page, '說好了').locator('.name')
  await expect(marks).toHaveText(['@API v2 遷移', '@API v2 遷移'])
  await expect(marks.and(page.locator('mark'))).toHaveCount(0)

  // In the group itself there is none to call.
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('@')
  await expect(names(page)).toBeVisible()
  await expect(names(page).getByText('群組', { exact: true })).toHaveCount(0)
})

test('in a private chat the other one is not offered, also where a public group of both lets everybody be called', async ({ page, mock }) => {
  const path = await together(mock)
  const { id } = await mock.user('hsu@example.com')
  await mock.do('sendFromUser', id, { group: (await mock.group('前端改版')).id }, '我也在這裡。')
  await page.goto(path)
  await field(page).pressSequentially('@')
  await expect(option(page, /tsai@example\.com/)).toHaveCount(1)
  await field(page).pressSequentially('hsu')
  await expect(option(page, /hsu@example\.com/)).toHaveCount(0)
})

test('of two who are called the same the one picked last is sent, also after something was undone', async ({ page, mock, phone }) => {
  test.skip(phone, 'keys of a computer')
  await named(mock, 'chen')
  const { id } = await mock.user('chen@example.com')
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('@che')
  await option(page, /^Codex/).click()
  await field(page).pressSequentially('看一下')
  for (let k = 0; k < 4; k++) await field(page).press('ArrowLeft')
  await field(page).press('Backspace')
  await field(page).pressSequentially('@che')
  await option(page, /chen@example\.com/).click()
  const text = await field(page).inputValue()
  await field(page).press('End')
  await field(page).pressSequentially('x')
  await field(page).press('ControlOrMeta+z')
  await expect(field(page)).toHaveValue(text)
  const request = page.waitForRequest((one) => one.method() === 'POST' && one.url().endsWith('/messages'))
  await send(page)
  expect((await request).postDataJSON().mentions).toEqual([id])
})

test('in a private chat with an agent too, and without a group of both there is no list', async ({ page, mock }) => {
  await together(mock)
  const agent = await mock.agent('codex-測試')
  await page.goto(`/a/${agent.id}`)
  await field(page).pressSequentially('@')
  await expect(option(page, /wu@example\.com/)).toBeVisible()
  await expect(option(page, 'codex-測試')).toHaveCount(0)
  const { id } = await mock.user('huang@example.com')
  await page.goto(`/p/${id}`)
  const asked = page.waitForResponse((one) => one.url().endsWith('/direct/names'))
  await field(page).pressSequentially('@')
  expect(await (await asked).json()).toEqual({ groups: [], agents: [], people: [], everybody: false })
  await expect(names(page)).toBeHidden()
})

test('undone, a text has its names again, also of two who are called the same', async ({ page, mock, phone }) => {
  test.skip(phone, 'keys of a computer')
  await named(mock, 'chen')
  const { id } = await mock.user('chen@example.com')
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('@che')
  await option(page, /chen@example\.com/).click()
  await field(page).pressSequentially('看一下')
  const before = await field(page).inputValue()
  await field(page).press('ControlOrMeta+a')
  await field(page).press('Backspace')
  await expect(field(page)).toHaveValue('')
  await field(page).press('ControlOrMeta+z')
  await expect(field(page)).toHaveValue(before)
  const request = page.waitForRequest((one) => one.method() === 'POST' && one.url().endsWith('/messages'))
  await send(page)
  expect((await request).postDataJSON().mentions).toEqual([id])
})

/* --- the names while they are written --- */

const called = (page: Page) => composer(page).locator('.marks .called')
/** How far the names of the layer lie from those of the box, in dots: each drawn alone in black, and laid over the other where it
    fits best. */
async function shift(page: Page): Promise<number[]> {
  await field(page).scrollIntoViewIfNeeded()
  const area = (await field(page).boundingBox())!
  // Without the caret and the ring around the box.
  await field(page).evaluate((el) => el.blur())
  const drawn = async (style: string) => {
    const tag = await page.addStyleTag({ content: `.composer .attach { visibility: hidden } ${style}` })
    const shot = (await page.screenshot({ clip: area, animations: 'disabled' })).toString('base64')
    await tag.evaluate((el) => (el as Element).remove())
    return shot
  }
  const own = await drawn('.composer .marks { visibility: hidden !important } .composer textarea { color: #000 !important }')
  const layer = await drawn('.composer textarea { color: transparent !important } .composer .called { color: #000 !important; background: none !important }')
  const boxes = await called(page).evaluateAll((spans, { x, y, height }) => spans.flatMap((el) => [...el.getClientRects()].map((r) => [r.left - x, r.top - y, r.right - x, r.bottom - y]).filter(([, top, , bottom]) => top! > 4 && bottom! < height - 4)), area)
  return page.evaluate(
    async ([own, layer, boxes, width]) => {
      const ink = async (shot: string) => {
        const image = await createImageBitmap(new Blob([Uint8Array.from(atob(shot), (sign) => sign.charCodeAt(0))]))
        const canvas = new OffscreenCanvas(image.width, image.height)
        const context = canvas.getContext('2d')!
        context.drawImage(image, 0, 0)
        const { data } = context.getImageData(0, 0, image.width, image.height)
        return { by: image.width / width, at: (x: number, y: number) => 255 - (data[(y * image.width + x) * 4]! + data[(y * image.width + x) * 4 + 1]! + data[(y * image.width + x) * 4 + 2]!) / 3 }
      }
      const [a, b] = [await ink(own), await ink(layer)]
      let best = { off: Infinity, by: [NaN, NaN], seen: 0 }
      for (let dx = -3; dx <= 3; dx++)
        for (let dy = -3; dy <= 3; dy++) {
          let [off, seen] = [0, 0]
          for (const [left, top, right, bottom] of boxes as number[][])
            for (let y = Math.ceil(top! * a.by); y < bottom! * a.by - 1; y++)
              for (let x = Math.ceil(left! * a.by) + 3; x < right! * a.by - 3; x++) {
                off += Math.abs(a.at(x + dx, y + dy) - b.at(x, y))
                seen += b.at(x, y)
              }
          if (off < best.off) best = { off, by: [dx, dy], seen }
        }
      // Nothing was drawn, or something else.
      return best.seen < 5000 || best.off > best.seen * 0.6 ? [NaN, best.off, best.seen] : best.by
    },
    [own, layer, boxes, area.width] as const,
  )
}

test('names picked from the list are coloured where they stand, also in a long text, with large text, a file and a reply', async ({ page, mock, browserName, phone }) => {
  // WebKit sets a word inside a long line at a part of a dot.
  const lies = async () => expect((await shift(page)).every((dots) => Math.abs(dots) <= Number(browserName === 'webkit'))).toBe(true)
  await named(mock, 'Ann 測試 @home')
  await page.goto(`/g/${API}`)
  // By hand it is no name.
  await field(page).pressSequentially('@chen ')
  await field(page).press('Escape')
  await expect(called(page)).toHaveCount(0)
  await field(page).fill('')
  await field(page).pressSequentially('麻煩 @ann')
  await option(page, /^Codex/).click()
  await field(page).pressSequentially('和 @che')
  await option(page, /chen@example\.com/).click()
  await expect(called(page)).toHaveText(['@Ann 測試 @home', '@chen'])
  await expect(composer(page).locator('.marks')).toHaveAttribute('aria-hidden', 'true')
  await lies()

  await field(page).pressSequentially('看一下 supercalifragilisticexpialidocious-and-a-word-that-no-line-holds 再說，'.repeat(14))
  await field(page).pressSequentially('@che')
  await option(page, /chen@example\.com/).click()
  await expect(called(page)).toHaveCount(3)
  await expect(composer(page).locator('.marks')).not.toHaveClass(/off/)
  expect(await field(page).evaluate((el) => ((el.scrollTop = el.scrollHeight), el.scrollHeight > el.clientHeight && el.scrollTop > 0))).toBe(true)
  await settled(page)
  await lies()
  await field(page).evaluate((el) => (el.scrollTop = 0))
  await settled(page)
  await lies()

  await (await messageMenu(page, bubble(page, '今天 17:00 前').first(), phone)).getByRole('menuitem', { name: '回覆', exact: true }).click()
  await expect(composer(page).locator('.reply')).toBeVisible()
  await composer(page).locator('input[type=file]').setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('x') })
  await expect(composer(page).getByText('a.txt')).toBeVisible()
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
  await settled(page)
  await field(page).evaluate((el) => (el.scrollTop = 0))
  await settled(page)
  await lies()
})

test('the text field keeps the size of its text, and the layer has it too', async ({ page }) => {
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('@che')
  await option(page, /chen@example\.com/).click()
  const set = (el: Element) => {
    const { fontSize, fontFamily, fontWeight, lineHeight, letterSpacing, wordBreak, overflowWrap, whiteSpace, textAlign } = getComputedStyle(el)
    return { fontSize, fontFamily, fontWeight, lineHeight, letterSpacing, wordBreak, overflowWrap, whiteSpace, textAlign }
  }
  const own = await field(page).evaluate(set)
  // Below 16 px Safari on an iPhone enlarges the page at a tap.
  expect([own.fontSize, own.lineHeight]).toEqual(['16px', '24px'])
  expect(await field(page).evaluate((el) => getComputedStyle(el).color === getComputedStyle(document.body).color)).toBe(true)
  expect((await field(page).boundingBox())!.height).toBe(48)
  expect(await composer(page).locator('.marks .words').first().evaluate(set)).toEqual(own)
  expect(await called(page).evaluate(set)).toEqual(own)
})

test('the colour of a name can be read, and goes where the system has its own colours', async ({ page, browserName }) => {
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('@che')
  await option(page, /chen@example\.com/).click()
  const [blue, tint] = await called(page).evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor].map((color) => color.match(/[\d.]+/g)!.map(Number)))
  const over = [0, 1, 2].map((k) => tint![k]! * tint![3]! + 255 * (1 - tint![3]!))
  const light = (rgb: number[]) => [0.2126, 0.7152, 0.0722].reduce((sum, part, k) => sum + part * ((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))(rgb[k]! / 255), 0)
  expect((light(over) + 0.05) / (light(blue!) + 0.05)).toBeGreaterThan(4.5)
  // Selected, the words have the system's colours: the box alone shows them then.
  const layer = composer(page).locator('.marks')
  await field(page).press('ControlOrMeta+a')
  await expect(layer).toBeHidden()
  await field(page).press('ArrowRight')
  await expect(layer).toBeVisible()
  await field(page).press('ControlOrMeta+a')
  await field(page).evaluate((el) => el.blur())
  await expect(layer).toBeVisible()
  test.skip(browserName !== 'chromium', 'only there the page can be shown in the colours of the system')
  await page.emulateMedia({ forcedColors: 'active' })
  await expect(composer(page).locator('.marks')).toBeHidden()
  await expect(field(page)).toHaveValue('@chen ')
})

test('one key takes the whole name, undone it is back and still picked, done again it is gone', async ({ page, mock }) => {
  const agent = await mock.agent('codex-測試')
  await named(mock, 'Ann 測試 @home')
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('請 @ann')
  await option(page, /^Codex/).click()
  const whole = '請 @Ann 測試 @home'
  await field(page).press('Backspace')
  await expect(field(page)).toHaveValue(whole)
  await field(page).press('Backspace')
  await expect(field(page)).toHaveValue('請 ')
  await expect(called(page)).toHaveCount(0)
  await field(page).press('ControlOrMeta+z')
  await expect(field(page)).toHaveValue(whole)
  await expect(called(page)).toHaveText(['@Ann 測試 @home'])
  await field(page).press('ControlOrMeta+Shift+z')
  await expect(field(page)).toHaveValue('請 ')
  await field(page).press('ControlOrMeta+z')
  await expect(field(page)).toHaveValue(whole)

  // From before it, and from the middle with both keys.
  const caret = (at: number) => field(page).evaluate((el, k) => (el as HTMLTextAreaElement).setSelectionRange(k, k), at)
  for (const [at, key] of [[2, 'Delete'], [6, 'Delete'], [6, 'Backspace']] as const) {
    await caret(at)
    await field(page).press(key)
    await expect(field(page)).toHaveValue('請 ')
    await field(page).press('ControlOrMeta+z')
    await expect(field(page)).toHaveValue(whole)
  }
  // Beside it a key takes a letter as ever.
  await caret(2)
  await field(page).press('Backspace')
  await expect(field(page)).toHaveValue('請@Ann 測試 @home')
  await field(page).press('ControlOrMeta+z')
  await expect(field(page)).toHaveValue(whole)
  const request = page.waitForRequest((one) => one.method() === 'POST' && one.url().endsWith('/messages'))
  await send(page)
  expect((await request).postDataJSON()).toMatchObject({ text: whole, mentions: [agent.id] })
})

test('undone, a name stands behind the caret: the next letter goes after it', async ({ page }) => {
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('請 @che')
  await option(page, /chen@example\.com/).click()
  await field(page).press('Backspace')
  await field(page).press('Backspace')
  await expect(field(page)).toHaveValue('請 ')
  await field(page).press('ControlOrMeta+z')
  await expect(called(page)).toHaveText(['@chen'])
  await field(page).pressSequentially('，看')
  await expect(field(page)).toHaveValue('請 @chen，看')
  await expect(called(page)).toHaveText(['@chen'])
})

test('a pick can be undone and done again, and nothing stands there twice', async ({ page }) => {
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('hello ')
  await field(page).pressSequentially('@che')
  await option(page, /chen@example\.com/).click()
  await field(page).pressSequentially('world')
  const whole = 'hello @chen world'
  await expect(field(page)).toHaveValue(whole)
  for (let n = 1; n < 8; n++) {
    for (let k = 0; k < n; k++) await field(page).press('ControlOrMeta+z')
    expect(whole.startsWith((await field(page).inputValue()).replace(/@c?h?e?$/, ''))).toBe(true)
    for (let k = 0; k < n; k++) await field(page).press('ControlOrMeta+Shift+z')
    await expect(field(page)).toHaveValue(whole)
  }
  await expect(called(page)).toHaveText(['@chen'])
})

test('undo and redo go over what was sent, and nothing stands there twice', async ({ page }) => {
  const sent: string[] = []
  page.on('request', (one) => one.method() === 'POST' && one.url().endsWith('/messages') && sent.push(one.postDataJSON().text))
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('first @che')
  await option(page, /chen@example\.com/).click()
  await field(page).pressSequentially('words')
  await send(page)
  await expect(field(page)).toHaveValue('')
  await field(page).pressSequentially('next')
  const first = 'first @chen words'
  const seen: string[] = []
  const press = async (key: string) => {
    await field(page).press(key)
    seen.push(await field(page).inputValue())
  }
  while (seen.at(-1) !== first && seen.length < 9) await press('ControlOrMeta+z')
  expect(seen.at(-1)).toBe(first)
  // As it was sent, the name still picked, and the next letter goes behind it.
  await expect(called(page)).toHaveText(['@chen'])
  expect(await field(page).evaluate((el) => [(el as HTMLTextAreaElement).selectionStart, (el as HTMLTextAreaElement).selectionEnd])).toEqual([first.length, first.length])
  // Chromium does not do again what was typed into an empty field, by plain keys neither.
  for (let n = 1; n < 6; n++) {
    for (let k = 0; k < n; k++) await press('ControlOrMeta+Shift+z')
    for (let k = 0; k < n; k++) await press('ControlOrMeta+z')
  }
  expect(seen.filter((now) => !'next'.startsWith(now) && !first.startsWith(now.replace(/@c?h?e?$/, '')))).toEqual([])
  await field(page).press('ControlOrMeta+a')
  await field(page).pressSequentially('last')
  await send(page)
  await expect(field(page)).toHaveValue('')
  expect(sent).toEqual([first, 'last'])
})

test('a refused message is put back in front, the caret stays where one writes, and undo and redo go over it', async ({ page }) => {
  await page.goto(`/g/${API}`)
  let refuse = () => {}
  const held = new Promise<void>((done) => (refuse = done))
  await page.route('**/api/groups/*/messages', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    await held
    await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"UNAVAILABLE","message":"-"}}' })
  })
  await field(page).pressSequentially('first')
  await send(page)
  await field(page).pressSequentially('next')
  await field(page).press('ArrowLeft')
  refuse()
  await expect(field(page)).toHaveValue('first\nnext')
  await field(page).pressSequentially('X')
  const whole = 'first\nnexXt'
  await expect(field(page)).toHaveValue(whole)
  const seen: string[] = []
  for (const key of ['z', 'z', 'z', 'z', 'z', 'z', 'Shift+z', 'Shift+z', 'Shift+z', 'Shift+z', 'z', 'z']) {
    await field(page).press(`ControlOrMeta+${key}`)
    seen.push(await field(page).inputValue())
  }
  expect(seen[0]).toBe('first\nnext')
  // Never one of them twice.
  expect(seen.filter((now) => now.split('first').length > 2 || now.split('next').length > 2)).toEqual([])
})

test('picked at the end of a line, the name has its blank there; a key for a whole word stays in its line', async ({ page }) => {
  await page.goto(`/g/${API}`)
  await field(page).fill('first \n\nlast')
  const caret = (at: number) => field(page).evaluate((el, k) => (el as HTMLTextAreaElement).setSelectionRange(k, k), at)
  await caret(6)
  await field(page).pressSequentially('@che')
  await option(page, /chen@example\.com/).click()
  await field(page).pressSequentially('look')
  await expect(field(page)).toHaveValue('first @chen look\n\nlast')
  for (let n = 0; n < 5; n++) await field(page).press('Backspace')
  await expect(field(page)).toHaveValue('first @chen\n\nlast')
  // What the key does there itself is not the same in every browser; it is what it does beside any other word.
  const word = process.platform === 'darwin' ? 'Alt+Backspace' : 'Control+Backspace'
  const at = async (words: string) => {
    await field(page).fill(words)
    await caret(words.length)
    await field(page).press(word)
    return field(page).inputValue()
  }
  const plain = await at('first @zhen\n\n')
  expect(await at('first @chen\n\n')).toBe(plain.replace('zhen', 'chen'))
})

test('a message with a name that was refused is back with it, and the name is still picked', async ({ page, mock }) => {
  const { id } = await mock.user('chen@example.com')
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('@che')
  await option(page, /chen@example\.com/).click()
  await field(page).pressSequentially('one')
  await mock.set({ down: true })
  await send(page)
  await expect(composer(page).getByRole('alert')).toBeVisible()
  await expect(field(page)).toHaveValue('@chen one')
  await expect(called(page)).toHaveText(['@chen'])
  await mock.set({ down: false })
  const request = page.waitForRequest((one) => one.method() === 'POST' && one.url().endsWith('/messages'))
  await send(page)
  expect((await request).postDataJSON()).toMatchObject({ text: '@chen one', mentions: [id] })
})

test('of a part that is selected only that goes, and the rest is no name any more', async ({ page }) => {
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('@che')
  await option(page, /chen@example\.com/).click()
  await field(page).evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(3, 5))
  await field(page).press('Backspace')
  await expect(field(page)).toHaveValue('@ch ')
  await expect(called(page)).toHaveCount(0)
})

test('two names close to each other, and two of one name: the key takes the one on its side', async ({ page, mock }) => {
  const [agent, person] = [await mock.agent('codex-測試'), await mock.user('chen@example.com')]
  await named(mock, 'chen')
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('@che')
  await option(page, /^Codex/).click()
  await field(page).pressSequentially('@che')
  await option(page, /chen@example\.com/).click()
  await expect(called(page)).toHaveCount(2)
  const caret = (at: number) => field(page).evaluate((el, k) => (el as HTMLTextAreaElement).setSelectionRange(k, k), at)
  const asks = async () => {
    const request = page.waitForRequest((one) => one.method() === 'POST' && one.url().endsWith('/messages'))
    await send(page)
    await expect(field(page)).toHaveValue('')
    return (await request).postDataJSON().mentions
  }
  // The first goes: the second stays who it is.
  await caret(5)
  await field(page).press('Backspace')
  await expect(field(page)).toHaveValue(' @chen ')
  await field(page).press('ControlOrMeta+z')
  await expect(called(page)).toHaveCount(2)
  await field(page).press('ControlOrMeta+Shift+z')
  await expect(field(page)).toHaveValue(' @chen ')
  expect(await asks()).toEqual([person.id])

  // Without a blank between, as names of Chinese can stand.
  await mock.do('setAlias', (await mock.user('lin@example.com')).id, agent.id, '測試')
  await page.reload()
  await field(page).pressSequentially('@測')
  await option(page, /^Codex/).click()
  await field(page).press('Backspace')
  await field(page).pressSequentially('@che')
  await option(page, /chen@example\.com/).click()
  await expect(called(page)).toHaveText(['@測試', '@chen'])
  await caret(3)
  await field(page).press('Delete')
  await expect(field(page)).toHaveValue('@測試 ')
  await caret(3)
  await field(page).press('Backspace')
  await expect(field(page)).toHaveValue(' ')
})

test('a draft that came over a renewal has its colours, and a key takes a name of it', async ({ page, mock }) => {
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('問 @che')
  await option(page, /chen@example\.com/).click()
  const renewed = page.waitForRequest((one) => one.url().includes('/api/auth/microsoft/start?'))
  await mock.do('endSessions')
  await renewed
  await expect(called(page)).toHaveText(['@chen'])
  await field(page).press('End')
  await field(page).press('Backspace')
  await field(page).press('Backspace')
  await expect(field(page)).toHaveValue('問 ')
})

test('beside a name an input method writes and takes its own letters; a keyboard that takes up a word that stands there loses the name', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'a composition is made through the protocol of Chromium')
  await page.goto(`/g/${API}`)
  await field(page).pressSequentially('@che')
  await option(page, /chen@example\.com/).click()
  const cdp = await page.context().newCDPSession(page)
  const compose = (text: string, over: object = {}) => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length, ...over })
  await compose('ㄎ')
  await compose('ㄎㄢ')
  await expect(field(page)).toHaveValue('@chen ㄎㄢ')
  await expect(called(page)).toHaveText(['@chen'])
  await compose('ㄎ')
  await expect(field(page)).toHaveValue('@chen ㄎ')
  await compose('')
  await expect(field(page)).toHaveValue('@chen ')
  await compose('ㄎ')
  await cdp.send('Input.insertText', { text: '看' })
  await expect(field(page)).toHaveValue('@chen 看')
  await expect(called(page)).toHaveText(['@chen'])

  // As on Android: behind the name the keyboard has "chen" in the making again, without its last letter.
  await field(page).press('Backspace')
  await field(page).press('Backspace')
  await expect(field(page)).toHaveValue('@chen')
  await compose('che', { replacementStart: 1, replacementEnd: 5 })
  await expect(field(page)).toHaveValue('')

  // A shorter word of the keyboard in its place is the word that was meant.
  await compose('')
  await field(page).pressSequentially('@che')
  await option(page, /chen@example\.com/).click()
  await field(page).press('Backspace')
  await compose('ch', { replacementStart: 1, replacementEnd: 5 })
  await expect(field(page)).toHaveValue('@ch')
})
