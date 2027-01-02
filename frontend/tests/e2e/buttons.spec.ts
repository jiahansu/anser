/** The rules for buttons on whole screens: `checkScreen`, in `screens.spec.ts`. Here: each rule once on a fault that is made
    here, or a later change could blind it unnoticed; and what a picture of a screen at rest does not show. */
import type { Page } from '@playwright/test'
import type { AgentOut } from '../../src/api/types.ts'
import { announced, API, expect, info, main, settled, test } from './app.ts'
import { uneven } from './buttons.ts'

const css = (rule: string) => `* { animation: none !important } ${rule}`

test.describe('the measure', () => {
  test.skip(({ viewport }) => viewport?.width !== 1440, 'one width is enough for a fault made here')

  for (const [fault, path, rule, seen] of [
    ['a short button alone at the left', '/me/profile', '.card .btn { align-self: flex-start; width: auto }', /alone on the line, 0 px from the left/],
    ['a short button in the middle', '/me/profile', '.card .btn { align-self: center; width: auto }', /alone on the line, (\d+) px from the left and \1 px/],
    ['buttons beside values, each as wide as its label', '/todo', '.has-acts > .btn { justify-self: end }', /not one column/],
    ['a row that shares unequally', '/todo', '.actions { grid-auto-columns: auto }', /unequal widths side by side/],
    ['actions of a list that share unequally', '/me/users', '.has-acts > .actions { grid-template-columns: 2fr 1fr }', /unequal widths in a row/],
    ['two beside each other and one below', '/todo', '.actions { display: flex; flex-wrap: wrap } .actions > * { flex: 1 1 45% }', /some side by side, some under each other/],
    ['the way back at the right', '/todo', '.actions { direction: rtl }', /read in another order than seen/],
    ['a lower button', '/me/profile', '.btn { min-height: 2.25rem; padding-block: 0 }', /height 2\.25rem, not 2\.75/],
    ['a higher one in a row', '/todo', '.actions .btn { min-height: 4.5rem }', /height 4\.5rem, not 2\.75/],
    ['a round one', '/me/profile', '.card .btn { border-radius: 1.375rem }', /another look, radius 22px/],
    ['a thin label', '/me/profile', '.card .btn { font-weight: 400 }', /another look, .*weight 400/],
    ['more room beside a label', `/g/${API}/info`, '.facts .btn { padding-inline: 2.5rem }', /more than 0\.5rem beside the label/],
    ['a row without distances', '/todo', '.actions { gap: 0 }', /0px and 0px between/],
    // The button short at the left, its hint or a link at its right.
    ['a short button with its hint beside it', '/me/connect', '.act { flex-direction: row; align-items: center } .act > .btn { flex: none }', /words at the right of "複製/],
    ['the same in the to-do', '/todo', '.act.decline { flex-direction: row; align-items: center } .act.decline > .btn { flex: 0 1 7rem }', /words at the right of "拒絕"/],
    ['the buttons at the left of their values', '/me/users', '.rows { direction: rtl }', /words at the right of "/],
    ['a column that stops before the edge', '/me/users', '.has-acts > .actions { margin-right: 4rem }', /beside a value, 64 px from the right edge/],
    ['an icon at the left of what it copies', `/g/${API}/info`, '.value { direction: rtl }', /words at the right of "複製群組 ID"/],
    ['an icon away from what it copies', `/g/${API}/info`, '.value { justify-content: space-between }', /"複製群組 ID" \d+ px behind its value/],
    ['a "⋯" that is not at the edge of its row', '/me/users', '.more { margin-right: 1rem }', /"更多動作：chen@example.com" opens the rest of its row, 16 px from the edge/],
    ['a column in the middle of the card', '/me/users', '.rows { grid-template-columns: minmax(0, 18rem) auto 1fr !important }', /px from the right edge/],
    // What stands without a word.
    ['an icon at the left of its sentence', `/g/${API}/info`, '.foot .told { direction: rtl }', /words at the right of "暫停群組"/],
    ['an icon that stops before the edge', `/g/${API}/info`, '.people .told > .icon-only { margin-right: 2rem }', /"邀請同事" beside a value, 32 px from the right edge/],
    ['buttons of two rows that end at two places', `/g/${API}/info`, '.members li:first-child > .btn { margin-right: 1.5rem }', /not one column: .*"私訊"/],
    ['a button of a row that is not at the edge', `/g/${API}/info`, '.members .row > .btn { margin-right: 1.5rem }', /"私訊" beside a value, 24 px from the right edge/],
    ['an icon alone at the left', `/g/${API}/info`, '.members .row { display: flex !important; flex-wrap: wrap } .members .row > .who { flex-basis: 100% } .members .row > .more { margin-top: 0 !important } .members .row > .btn { display: none }', /"更多動作：claude-後端" alone on the line, 0 px from the left and [1-9]\d+ px from the right/],
    ['the actions of a person at the left, below the name', `/g/${API}/info`, '.people .row > .grow { flex-basis: 100% !important } .people .acts-more { margin: 0 auto 0 0 !important }', /"私訊", "更多動作：chen" alone on the line, .* and [1-9]\d* px from the right/],
    ['an icon too small for a finger', `/g/${API}/info`, '.people .told > .icon-only { width: 1.75rem }', /an icon of 28 × 44 px: "邀請同事"/],
    ['a button whose picture is gone', `/g/${API}/info`, '.people .told .icon { display: none }', /an empty button: "邀請同事"/],
    ['a button across the window', `/g/g-nosuchgroup0`, '.column { max-width: none } .main .card .btn { width: 70rem }', /wider than any card/],
  ] as const)
    test(`sees ${fault}`, async ({ page }) => {
      await page.goto(path)
      await settled(page)
      expect(await page.evaluate(uneven)).toEqual([])
      await page.addStyleTag({ content: css(rule) })
      expect((await page.evaluate(uneven)).join('\n')).toMatch(seen)
    })

  test('sees a text link beside a button, a second main action and a button without the shared look', async ({ page }) => {
    await page.goto('/me/profile')
    await settled(page)
    await main(page)
      .locator('form.card .btn')
      .evaluate((button) => {
        button.insertAdjacentHTML('afterend', '<p style="display:flex"><a href="/help" class="link-btn">A</a><button type="button" class="btn">B</button></p>')
        button.insertAdjacentHTML('afterend', '<button type="button" class="btn primary">C</button><button type="button">D</button>')
      })
    const found = (await page.evaluate(uneven)).join('\n')
    expect(found).toMatch(/a text link beside a button: "A", "B"/)
    expect(found).toMatch(/more than one main action: .*"C"/)
    expect(found).toMatch(/a button without the shared look: "D"/)
  })

  for (const [fault, html, seen] of [
    ['a link in a line of its own element', '<div style="display:flex;gap:1rem"><button type="button" class="btn">A</button><p><a href="/help" class="link-btn">B</a></p></div>', [/words at the right of "A"/, /only a link beside "A"/]],
    ['a link at its left', '<div style="display:flex;gap:1rem"><p style="flex:1"><a href="/help">B</a></p><button type="button" class="btn">A</button></div>', [/only a link beside "A"/]],
    ['a button behind a sentence', '<p>B <button type="button" class="btn">A</button></p>', [/"A" beside a value, \d+ px from the right edge/]],
    ['a link drawn as a button', '<a href="/help" style="padding:0.75rem 2rem;border:1px solid">A</a>', [/a link drawn as a button of its own: "A"/]],
    ['filled red on a page', '<button type="button" class="btn danger solid">A</button>', [/filled red outside a dialog: "A"/]],
  ] as const)
    test(`sees ${fault}`, async ({ page }) => {
      await page.goto('/me/profile')
      await settled(page)
      await main(page).locator('form.card .btn').evaluate((button, more) => button.insertAdjacentHTML('afterend', more), html)
      const found = (await page.evaluate(uneven)).join('\n')
      for (const one of seen) expect(found).toMatch(one)
    })

  test('sees an icon without a tooltip, and one whose tooltip says something else', async ({ page }) => {
    await page.goto(`/g/${API}/info`)
    await settled(page)
    await info(page).getByRole('button', { name: '邀請同事' }).evaluate((button) => button.removeAttribute('title'))
    await info(page).getByRole('button', { name: '暫停群組' }).evaluate((button: HTMLElement) => (button.title = '暫停'))
    const found = (await page.evaluate(uneven)).join('\n')
    expect(found).toMatch(/an icon named "邀請同事" with the tooltip ""/)
    expect(found).toMatch(/an icon named "暫停群組" with the tooltip "暫停"/)
  })

  test('sees a dangerous action that is not the last', async ({ page }) => {
    await page.goto('/todo')
    await settled(page)
    await main(page).locator('.actions:has(> .danger)').first().evaluate((row) => row.querySelector('.danger')!.nextElementSibling!.classList.remove('danger'))
    expect((await page.evaluate(uneven)).join('\n')).toMatch(/the dangerous one is not the last: "踢出"/)
  })
})

for (const locale of ['zh-TW', 'zh-CN', 'en-US'])
  test.describe(() => {
    test.use({ locale })
    test(`the name of an agent takes one line beside the buttons of its row, in ${locale}`, async ({ page, mock, viewport }) => {
      await mock.do('join', API, await mock.do<'addAgent', AgentOut>('addAgent', 'claude-backend', 'claude-code', 'lin@example.com', 'listening'))
      await page.goto(`/g/${API}/info`)
      await expect(info(page).locator('.members')).toContainText('claude-backend')
      for (const width of viewport!.width === 1440 ? [1440, 1280] : [viewport!.width]) {
        await page.setViewportSize({ width, height: viewport!.height })
        await settled(page)
        const rows = await info(page)
          .locator('.members li')
          .evaluateAll((all) =>
            all.map((row) => {
              const [name, line, state] = ['.name > strong', '.line', '.presence'].map((part) => row.querySelector(part)!.getBoundingClientRect()) as [DOMRect, DOMRect, DOMRect]
              const middle = (rect?: DOMRect) => rect && Math.round(rect.top + rect.height / 2)
              const [more, chat] = ['.more > .btn', ':scope > .btn'].map((part) => row.querySelector(part)?.getBoundingClientRect())
              const lines = (rect: DOMRect, part: string) => Math.round(rect.height / parseFloat(getComputedStyle(row.querySelector(part)!).lineHeight))
              return {
                name: row.querySelector('strong')!.textContent,
                lines: [lines(name, '.name > strong'), lines(line, '.line')],
                level: [!more || Math.abs(middle(more)! - middle(name)!) <= 1, !chat || Math.abs(middle(chat)! - middle(state)!) <= 1],
                chat: !!chat,
                // Of the words alone, but for the edge above and below.
                spare: Math.round(row.getBoundingClientRect().height - (state.bottom - row.querySelector('.name')!.getBoundingClientRect().top) - 20),
              }
            }),
          )
        expect(rows.map((row) => row.name)).toEqual(expect.arrayContaining(['claude-後端', 'claude-backend']))
        expect([width, rows.filter((row) => row.lines.some((n) => n !== 1) || row.level.includes(false) || (!row.chat && row.spare > 1))]).toEqual([width, []])
        expect(new Set(rows.map((row) => row.chat))).toEqual(new Set([true, false]))
      }
    })
  })

test('without room the action comes first, for the eye, the keyboard and a screen reader, and the focus stays where it was', async ({ page }) => {
  // At both widths the info pane has the screen for itself.
  await page.setViewportSize({ width: 480, height: 800 })
  await page.goto(`/g/${API}/info`)
  await settled(page)
  await page.addStyleTag({ content: '.facts .btn { letter-spacing: 0.75em }' })
  await info(page).getByRole('button', { name: '改名：API v2 遷移' }).click()
  const form = info(page).locator('form').first()
  const [cancel, save] = [form.getByRole('button', { name: '取消' }), form.getByRole('button', { name: '儲存' })]
  const order = () => form.locator('.actions .btn').allInnerTexts()
  const at = async () => [(await cancel.boundingBox())!, (await save.boundingBox())!] as const
  const [left, right] = await at()
  expect([left.y === right.y, left.x < right.x, await order()]).toEqual([true, true, ['取消', '儲存']])
  await cancel.focus()
  await page.setViewportSize({ width: 200, height: 800 })
  await expect.poll(order).toEqual(['儲存', '取消'])
  const [lower, upper] = await at()
  expect([upper.y < lower.y, upper.x === lower.x, upper.width === lower.width]).toEqual([true, true, true])
  await expect(cancel).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(save).toBeFocused()
})

const refuse = (page: Page) =>
  page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('refused'))
    document.execCommand = () => false
  })

test('a pressed copy button says so without moving anything', async ({ page, context, narrow }) => {
  if (!narrow) await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/help')
  await settled(page)
  const all = main(page).getByRole('button', { name: /^(已|未)?複製：/ })
  const widths = () => all.evaluateAll((buttons) => buttons.map((el) => el.getBoundingClientRect().width))
  const before = await widths()
  expect(before.length).toBeGreaterThan(1)
  await all.first().click()
  await expect(all.first()).toHaveAccessibleName(/^已複製：/)
  expect(await widths()).toEqual(before)
  // Nor when the browser refuses.
  await refuse(page)
  await all.first().click()
  await expect(all.first()).toHaveAccessibleName(/^未複製：/)
  expect(await widths()).toEqual(before)
})

test('an icon that copies: right behind the value, a tick once it is done, in words when it failed', async ({ page, context, narrow }) => {
  if (!narrow) await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto(`/g/${API}/info`)
  await settled(page)
  const icon = info(page).locator('.value .btn')
  const drawn = () => icon.locator('path').getAttribute('d')
  const [before, place] = [await drawn(), await icon.boundingBox()]
  await expect(icon).toHaveAccessibleName('複製群組 ID')
  await icon.click()
  await expect(icon).toHaveAccessibleName('已複製群組 ID')
  await expect(announced(page)).toHaveText('已複製群組 ID')
  expect([await drawn() === before, await icon.boundingBox()]).toEqual([false, place])
  await refuse(page)
  await icon.click()
  await expect(icon).toHaveAccessibleName('未複製群組 ID')
  await expect(page.locator('ion-toast')).toContainText('未複製群組 ID')
})

test('the second tap of a double one reaches nobody else in the accounts', async ({ page, hasTouch }) => {
  const writes: string[] = []
  page.on('request', (request) => void (request.method() !== 'GET' && request.url().includes('/api/admin/') && writes.push(new URL(request.url()).pathname.split('/').at(-1)!)))
  await page.goto('/me/users')
  await settled(page)
  const enable = main(page).getByRole('button', { name: '恢復 former@example.com' })
  await enable.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const { x, y, width, height } = (await enable.boundingBox())!
  // A button of the row that moves here.
  const press = () => (hasTouch ? page.touchscreen.tap(x + width / 5, y + height / 2) : page.mouse.click(x + width / 5, y + height / 2))
  await press()
  await expect(enable).toHaveCount(0)
  await press()
  await expect(main(page).locator('.rows.resting')).toHaveCount(0)
  expect(writes).toEqual(['enable'])
  await expect(page.locator('ion-modal:visible')).toHaveCount(0)
})

test('what takes an alias away at once stands apart from "cancel"', async ({ page, mock }) => {
  const { id } = await mock.agent('codex-測試')
  await mock.do('setAlias', (await mock.user('lin@example.com')).id, id, '測試')
  await page.goto(`/agents/${id}/info`)
  await settled(page)
  await info(page).getByRole('button', { name: '改別名：測試' }).click()
  const at = async (name: string) => (await info(page).getByRole('button', { name }).boundingBox())!
  const [away, cancel, save] = [await at('移除別名'), await at('取消'), await at('儲存')]
  expect(away.y - (cancel.y + cancel.height)).toBeGreaterThanOrEqual(14)
  expect([away.x, away.width]).toEqual([cancel.x, save.x + save.width - cancel.x])
})
