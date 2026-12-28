/** Text at 200% in English, whose words are longer. */
import { API, expect, main, settled, test } from '../app.ts'
import { announceIn, NOTICE } from '../screens/shared.ts'

test('with text at 200% the announcement breaks no word and leaves room for the chat', async ({ page, mock }) => {
  await announceIn(mock, API, NOTICE, 'claude-後端')
  await page.goto(`/g/${API}`)
  await settled(page)
  const bar = main(page).getByRole('region', { name: 'Group announcement' })
  const before = (await bar.boundingBox())!.height
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
  await expect.poll(async () => (await bar.boundingBox())!.height).toBeGreaterThan(before)
  expect((await bar.boundingBox())!.height).toBeLessThan((page.viewportSize()!.height * 2) / 3)
  for (const button of await bar.getByRole('button').all()) {
    await expect(button).toBeInViewport({ ratio: 0.99 })
    expect(await button.evaluate((it) => it.scrollHeight / parseFloat(getComputedStyle(it).lineHeight))).toBeLessThan(2.5)
  }
})
