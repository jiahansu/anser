/** Text at 200%: what must stay whole and reachable. Every screen is measured at that size in `screens.spec.ts`. */
import { API, composer, expect, main, settled, test } from './app.ts'
import { announceIn, groupPath, NOTICE } from './screens/shared.ts'

test('with text at 200% each code stays on one line and everything can still be reached', async ({ page, mock }) => {
  const enlarge = () => page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
  await page.goto('/todo')
  await expect(main(page).getByText('K7P-42M')).toBeVisible()
  await enlarge()
  // They are there to be compared with a terminal: whole, on one line, inside their buttons, none on top of another.
  const codes = ['R4W-9XD', 'K7P-42M', 'H3N-6TQ']
  const measured = await main(page)
    .locator('.join-code')
    .evaluateAll((spans) =>
      spans.map((el) => {
        const [own, button] = [el.getBoundingClientRect(), el.closest('button')!.getBoundingClientRect()]
        return {
          text: el.textContent,
          lines: Math.round(own.height / parseFloat(getComputedStyle(el).lineHeight)),
          inside: own.left >= button.left && own.right <= button.right,
          tall: button.height >= 44,
          box: [button.left, button.top, button.right, button.bottom],
        }
      }),
    )
  expect(measured.map(({ box: _, ...rest }) => rest)).toEqual(codes.map((text) => ({ text, lines: 1, inside: true, tall: true })))
  const apart = ([l1, t1, r1, b1]: number[], [l2, t2, r2, b2]: number[]) => b1! <= t2! || b2! <= t1! || r1! <= l2! || r2! <= l1!
  const boxes = measured.map(({ box }) => box)
  expect([apart(boxes[0]!, boxes[1]!), apart(boxes[1]!, boxes[2]!), apart(boxes[0]!, boxes[2]!)]).toEqual([true, true, true])
  for (const text of codes) {
    const button = main(page).getByRole('button', { name: text })
    await button.scrollIntoViewIfNeeded()
    await expect(button).toBeInViewport({ ratio: 0.99 })
  }

  await page.goto(`/g/${API}`)
  await settled(page)
  await enlarge()
  const send = composer(page).getByRole('button', { name: '廣播' })
  await send.scrollIntoViewIfNeeded()
  await expect(send).toBeInViewport({ ratio: 1 })

  // The tallest case: the notice of a paused group above the messages.
  await page.goto(await groupPath('夜間回歸')(mock))
  await settled(page)
  await enlarge()
  const confirm = main(page).getByRole('button', { name: '確認繼續' })
  await confirm.scrollIntoViewIfNeeded()
  await expect(confirm).toBeInViewport({ ratio: 0.99 })
  // By hand: a script could also scroll what a user cannot.
  await confirm.hover()
  await page.mouse.wheel(0, 5000)
  await expect(send).toBeInViewport({ ratio: 0.99 })
  const messages = main(page).locator('.scroller')
  await messages.scrollIntoViewIfNeeded()
  expect((await messages.boundingBox())!.height).toBeGreaterThan(100)
})

test('with text at 200% the announcement leaves room for the chat', async ({ page, mock }) => {
  // The longest line above the text: an agent's name and whose it is.
  await announceIn(mock, API, NOTICE, 'claude-後端')
  await page.goto(`/g/${API}`)
  await settled(page)
  const bar = main(page).getByRole('region', { name: '群組公告' })
  const before = (await bar.boundingBox())!.height
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
  await expect.poll(async () => (await bar.boundingBox())!.height).toBeGreaterThan(before)
  const window = page.viewportSize()!.height
  expect((await bar.boundingBox())!.height).toBeLessThan(window / 2)
  // No word of the line is broken into letters: it takes three lines at most.
  const lines = await bar.locator('.head').evaluate((head) => head.getBoundingClientRect().height / parseFloat(getComputedStyle(head).lineHeight))
  expect(lines).toBeLessThan(3.5)
  for (const name of ['展開公告', '編輯公告']) await expect(bar.getByRole('button', { name })).toBeInViewport({ ratio: 0.99 })
})

test('with text at 200% an open announcement in a paused group takes nothing out of reach', async ({ page, mock }) => {
  const path = await groupPath('夜間回歸')(mock)
  await announceIn(mock, path.split('/')[2]!, NOTICE, 'codex-測試')
  await page.goto(path)
  await settled(page)
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
  const bar = main(page).getByRole('region', { name: '群組公告' })
  await bar.getByRole('button', { name: '展開公告' }).click()
  const [confirm, edit, send] = [main(page).getByRole('button', { name: '確認繼續' }), bar.getByRole('button', { name: '編輯公告' }), composer(page).getByRole('button', { name: '廣播' })]
  for (const button of [confirm, edit]) {
    await button.scrollIntoViewIfNeeded()
    await expect(button).toBeInViewport({ ratio: 0.99 })
  }
  // By hand: a script could also scroll what a user cannot.
  await edit.hover()
  await page.mouse.wheel(0, 5000)
  await expect(send).toBeInViewport({ ratio: 0.99 })
  // Both at one moment: the page may scroll still.
  const [height, over] = await composer(page).evaluate((box) => {
    const chat = box.parentElement!.querySelector('.scroller')!.getBoundingClientRect()
    return [chat.height, chat.bottom - box.getBoundingClientRect().top]
  })
  expect(height).toBeGreaterThan(100)
  expect(over).toBeLessThanOrEqual(1)
})
