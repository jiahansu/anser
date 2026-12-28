/** The icon of a group: chosen when it is created and later, by mouse, touch and keyboard; seen wherever the group is. */
import { API, dialog, expect, info, list, main, openInfo, test } from './app.ts'
import { groupPath } from './screens/shared.ts'

const drawn = (at: import('@playwright/test').Locator) => at.locator('.avatar.group path')

test('a new group gets the icon and the colour chosen with its name, and letters without a choice', async ({ page, mock }) => {
  await page.goto('/chats')
  await page.getByRole('button', { name: '建立群組' }).click()
  await dialog(page).getByLabel('群組名稱').fill('客服機器人')
  const choose = dialog(page).getByRole('button', { name: '選圖示' })
  await expect(choose).toHaveAttribute('aria-expanded', 'false')
  await expect(dialog(page).getByRole('radio')).toHaveCount(0)
  await choose.click()
  await expect(choose).toHaveAttribute('aria-expanded', 'true')
  await expect(dialog(page).getByRole('radio', { name: '用名稱的字' })).toBeChecked()
  await expect(dialog(page).getByRole('radio', { name: '淺灰藍' })).toBeChecked()
  await dialog(page).getByTitle('深灰', { exact: true }).click()
  await dialog(page).getByTitle('燒瓶').click()
  await dialog(page).getByRole('button', { name: '建立', exact: true }).click()
  await expect(main(page).getByRole('heading', { name: '客服機器人' })).toBeFocused()
  await expect(drawn(main(page).locator('.pane-head'))).toHaveCount(1)
  expect(await mock.group('客服機器人')).toMatchObject({ icon: 'flask', color: 'graphite' })
})

test('a creation without a choice sends the name and nothing else: the version before this one takes it', async ({ page }) => {
  const sent: string[] = []
  page.on('request', (request) => request.method() === 'POST' && request.url().endsWith('/api/groups') && sent.push(request.postData() ?? ''))
  await page.goto('/chats')
  await page.getByRole('button', { name: '建立群組' }).click()
  await dialog(page).getByLabel('群組名稱').fill('客服機器人')
  // Opened, looked at and left alone is no choice.
  await dialog(page).getByRole('button', { name: '選圖示' }).click()
  await dialog(page).getByRole('button', { name: '建立', exact: true }).click()
  await expect(main(page).getByRole('heading', { name: '客服機器人' })).toBeFocused()
  expect(sent).toEqual(['{"name":"客服機器人"}'])
})

test('in the creation dialog Enter takes the choice and folds the picker; Enter in the name creates', async ({ page, mock }) => {
  await page.goto('/chats')
  await page.getByRole('button', { name: '建立群組' }).click()
  const choose = dialog(page).getByRole('button', { name: '選圖示' })
  // Before the dialog has faded in: the focus is not taken back.
  await dialog(page).getByLabel('群組名稱').fill('客服機器人')
  await page.keyboard.press('Tab')
  await expect(choose).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await expect(dialog(page).getByRole('button', { name: '上傳圖片' })).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Tab')
  await expect(dialog(page).getByRole('radio', { name: '用名稱的字' })).toBeFocused()
  for (let n = 0; n < 5; n++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(choose).toBeFocused()
  await expect(choose).toHaveAttribute('aria-expanded', 'false')
  await expect(dialog(page).getByRole('heading', { name: '建立群組' })).toBeVisible()
  await dialog(page).getByLabel('群組名稱').press('Enter')
  await expect(main(page).getByRole('heading', { name: '客服機器人' })).toBeFocused()
  expect(await mock.group('客服機器人')).toMatchObject({ icon: 'flask', color: 'graphite' })
})

for (const [width, height] of [[375, 553], [320, 640]] as const)
  test(`a short phone, ${width} x ${height}: the buttons stay in sight, and a missing name is said beside its field`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.goto('/chats')
    await page.getByRole('button', { name: '建立群組' }).click()
    await dialog(page).getByRole('button', { name: '選圖示' }).click()
    const create = dialog(page).getByRole('button', { name: '建立', exact: true })
    await expect(create).toBeInViewport({ ratio: 1 })
    // Every choice can be brought above the bar of buttons.
    for (const name of ['大樓', '旗子']) {
      await dialog(page).getByRole('radio', { name }).focus()
      const [choice, bar] = [await dialog(page).getByRole('radio', { name }).boundingBox(), await dialog(page).locator('.dialog-foot').boundingBox()]
      expect(choice!.y + choice!.height).toBeLessThanOrEqual(bar!.y)
    }
    await dialog(page).getByTitle('旗子').click()
    await create.click()
    const field = dialog(page).getByLabel('群組名稱')
    await expect(field).toBeFocused()
    await expect(field).toBeInViewport({ ratio: 1 })
    await expect(dialog(page).getByText('請輸入群組名稱。')).toBeInViewport({ ratio: 1 })
    await expect(create).toBeInViewport({ ratio: 1 })
  })

for (const [width, height] of [[320, 568], [390, 844]] as const)
  test(`large text, ${width} x ${height}: no button and no name is broken up into characters`, async ({ page, mock }) => {
    const lines = (at: import('@playwright/test').Locator) =>
      at.evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        return new Set([...range.getClientRects()].filter((box) => box.width).map((box) => Math.round(box.top))).size
      })
    await page.setViewportSize({ width, height })
    await page.goto('/chats')
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
    await page.getByRole('button', { name: '建立群組' }).click()
    const choose = dialog(page).getByRole('button', { name: '選圖示' })
    await choose.click()
    await expect.poll(() => lines(choose)).toBe(1)
    expect(await lines(dialog(page).getByRole('button', { name: '上傳圖片' }))).toBe(1)
    await page.goto(await groupPath('夜間回歸')(mock) + '/info')
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
    await info(page).getByRole('button', { name: '換圖示' }).click()
    await expect.poll(() => lines(dialog(page).getByRole('button', { name: '上傳圖片' }))).toBe(1)
    expect(await lines(dialog(page).getByText('夜間回歸'))).toBe(1)
  })

test('a name that the hub refuses is said beside its field too, and the choice stays', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/chats')
  await page.getByRole('button', { name: '建立群組' }).click()
  await dialog(page).getByLabel('群組名稱').fill('「"測試"」')
  await dialog(page).getByRole('button', { name: '選圖示' }).click()
  await dialog(page).getByTitle('旗子').click()
  await dialog(page).getByRole('button', { name: '建立', exact: true }).click()
  await expect(dialog(page).getByRole('alert')).toContainText('這個名稱不能用')
  await expect(dialog(page).getByLabel('群組名稱')).toBeFocused()
  await expect(dialog(page).getByRole('alert')).toBeInViewport({ ratio: 1 })
  await expect(dialog(page).getByRole('radio', { name: '旗子' })).toBeChecked()
})

test('every choice is one thing for a screen reader, as large as what is seen', async ({ page, narrow }) => {
  await page.goto(`/g/${API}`)
  const pane = await openInfo(page, narrow, '查看群組資料與成員')
  await pane.getByRole('button', { name: '換圖示' }).click()
  await expect(dialog(page).getByRole('radio')).toHaveCount(33)
  // Named for who does not see them; nothing on the screen says what the tiles show anyway.
  await expect(dialog(page).getByRole('radiogroup', { name: '顏色' }).getByRole('radio')).toHaveCount(4)
  await expect(dialog(page).getByRole('radiogroup', { name: '圖示' }).getByRole('radio')).toHaveCount(29)
  const boxes = await dialog(page).getByRole('radio').evaluateAll((all) => all.map((one) => one.getBoundingClientRect()).map(({ width, height }) => Math.min(width, height)))
  expect(Math.min(...boxes)).toBeGreaterThanOrEqual(44)
  // Also where a finger explores: the middle and a corner of a choice are the radio itself.
  const hit = await dialog(page).locator('.choice').evaluateAll((all) =>
    all.slice(0, 10).flatMap((one) => {
      const { x, y, width, height } = one.getBoundingClientRect()
      return [document.elementFromPoint(x + width / 2, y + height / 2)?.tagName, document.elementFromPoint(x + 6, y + 6)?.tagName]
    }),
  )
  expect(new Set(hit)).toEqual(new Set(['INPUT']))
  // The browser's own tree, in which a tooltip or a hidden text would be one more thing to pass.
  const session = await page.context().newCDPSession(page)
  const { nodes } = await session.send('Accessibility.getFullAXTree')
  for (const name of ['淺灰藍', '白色', '用名稱的字', '火箭', '旗子'])
    expect(nodes.filter((node) => !node.ignored && node.name?.value === name).map((node) => [node.role?.value, node.description?.value])).toEqual([['radio', undefined]])
})

/** The letters of every tile in sight: on how many lines, how far beyond the tile. */
const letters = (page: import('@playwright/test').Page) =>
  page.locator('.avatar.group').evaluateAll((all) =>
    all.filter((tile) => tile.textContent && tile.getClientRects().length).map((tile) => {
      const range = document.createRange()
      range.selectNodeContents(tile)
      const [text, box] = [range.getBoundingClientRect(), tile.getBoundingClientRect()]
      return { side: box.width, lines: range.getClientRects().length, over: Math.max(0, box.left - text.left, text.right - box.right) }
    }),
  )

test('letters keep to one line inside every tile, head, details, dialog and picker', async ({ page, narrow, mock }) => {
  const chen = (await mock.user('chen@example.com')).id
  await mock.do('setLook', chen, API, { icon: null })
  for (const name of ['mmWave 雷達', 'WWW 官網', '毫米波']) {
    await mock.do('rename', chen, API, name)
    await page.goto(`/g/${API}`)
    await expect(main(page).getByRole('heading', { name })).toBeVisible()
    const seen = await letters(page)
    const pane = await openInfo(page, narrow, '查看群組資料與成員')
    await pane.getByRole('button', { name: '換圖示' }).click()
    await expect(dialog(page).getByRole('radio')).toHaveCount(33)
    seen.push(...(await letters(page)))
    expect(seen.map((tile) => tile.side)).toEqual(expect.arrayContaining([36, 46]))
    expect(seen.filter((tile) => tile.lines !== 1 || tile.over)).toEqual([])
  }
})

test('the head gives a long name the room of the tile on the narrowest phone', async ({ page }) => {
  await page.goto(`/g/${API}`)
  const mark = main(page).locator('.pane-head .avatar.group')
  await expect(main(page).getByRole('heading', { name: 'API v2 遷移' })).toBeVisible()
  await expect(mark).toBeVisible({ visible: (page.viewportSize()?.width ?? 0) >= 360 })
})

test('with the keyboard alone: one stop per set, arrows inside, one request, focus back on the button', async ({ page, narrow, mock }) => {
  const sent: string[] = []
  page.on('request', (request) => request.method() === 'PATCH' && sent.push(request.postData() ?? ''))
  await page.goto(`/g/${API}`)
  const pane = await openInfo(page, narrow, '查看群組資料與成員')
  await pane.getByRole('button', { name: '換圖示' }).focus()
  await page.keyboard.press('Enter')
  await expect(dialog(page).getByRole('heading', { name: '換圖示' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dialog(page).getByRole('button', { name: '上傳圖片' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dialog(page).getByRole('radio', { name: '深藍', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dialog(page).getByRole('radio', { name: '分支' })).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(dialog(page).getByRole('radio', { name: '燒瓶' })).toBeChecked()
  await page.keyboard.press('Enter')
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.getByText('圖示已更換')).toBeVisible()
  await expect(pane.getByRole('button', { name: '換圖示' })).toBeFocused()
  // The colour was not touched, so it is not sent.
  expect(sent).toEqual(['{"icon":"flask"}'])
  expect(await mock.group('API v2 遷移')).toMatchObject({ icon: 'flask', color: 'navy' })
})

test('back to the letters; nothing changed sends nothing; no message in the group, one row in the log', async ({ page, narrow, mock }) => {
  const sent: string[] = []
  page.on('request', (request) => request.method() === 'PATCH' && sent.push(request.postData() ?? ''))
  await page.goto(`/g/${API}`)
  const pane = await openInfo(page, narrow, '查看群組資料與成員')
  await pane.getByRole('button', { name: '換圖示' }).click()
  await dialog(page).getByRole('button', { name: '儲存' }).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(sent).toEqual([])
  await pane.getByRole('button', { name: '換圖示' }).click()
  await dialog(page).getByTitle('用名稱的字').click()
  await dialog(page).getByRole('button', { name: '儲存' }).click()
  await expect(pane.locator('.facts .avatar.group')).toHaveText('API')
  expect(sent).toEqual(['{"icon":null}'])
  await page.goto('/log?action=group_icon_changed')
  await expect(main(page).getByText('lin 更換了「API v2 遷移」的圖示')).toHaveCount(1)
  const { items } = (await (await mock.get(`/api/groups/${API}/messages`)).json()) as { items: { kind: string; event: { type: string } }[] }
  expect(items.length).toBeGreaterThan(5)
  expect(items.filter((item) => item.kind === 'system').map((item) => item.event.type)).toEqual(['lead_set'])
})

test('a colleague\u2019s choice shows at once, and what this page did not touch stays theirs', async ({ page, narrow, mock }) => {
  const chen = (await mock.user('chen@example.com')).id
  await page.goto(`/g/${API}`)
  const pane = await openInfo(page, narrow, '查看群組資料與成員')
  await pane.getByRole('button', { name: '換圖示' }).click()
  await mock.do('setLook', chen, API, { icon: 'chip' })
  await expect.poll(() => pane.locator('.facts .avatar.group path').getAttribute('d')).toContain('M7 7h10v10H7z')
  await dialog(page).getByTitle('深灰').click()
  await dialog(page).getByRole('button', { name: '儲存' }).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await mock.group('API v2 遷移')).toMatchObject({ icon: 'chip', color: 'graphite' })
})

test('an icon of a later version: the letters stand there, nothing is marked, and it stays', async ({ page, narrow, mock }) => {
  await mock.do('wearLater', 'API v2 遷移')
  await page.goto(`/g/${API}`)
  const pane = await openInfo(page, narrow, '查看群組資料與成員')
  await expect(pane.locator('.facts .avatar.group')).toHaveText('API')
  await pane.getByRole('button', { name: '換圖示' }).click()
  await expect(dialog(page).locator('input:checked')).toHaveCount(0)
  await dialog(page).getByTitle('白色').click()
  await dialog(page).getByRole('button', { name: '儲存' }).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await mock.group('API v2 遷移')).toMatchObject({ icon: 'whale', color: 'white' })
})

test('wherever the group stands as a tile', async ({ page, narrow }) => {
  await page.goto('/chats')
  await expect(drawn(list(page).getByRole('link', { name: /API v2 遷移/ }))).toHaveCount(1)
  await page.goto('/todo')
  await expect(drawn(main(page))).toHaveCount(2)
  await page.goto('/agents')
  await list(page).getByText('claude-後端', { exact: true }).click()
  if (narrow) await main(page).getByRole('link', { name: /資料/ }).click()
  await expect(drawn(info(page))).toHaveCount(2)
})
