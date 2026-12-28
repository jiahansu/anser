/** Playing a video, in English: the words of `../media.spec.ts`. */
import { API, expect, main, test } from '../app.ts'
import { media } from '../attached.ts'

test('played, and not to be played here', async ({ page, mock }) => {
  const share = (name: string, file: string, play = {}) => mock.do('shareBytes', 'agy-前端', { group: 'API v2 遷移' }, name, media(file).toString('base64'), '', play)
  await share('demo.webm', 'vp8.webm', { seconds: 4 })
  await share('film.mp4', 'hevc.mp4', { type: 'video/mp4; codecs="hvc1.1.6.L60.B0"', seconds: 4 })
  await page.goto(`/g/${API}`)
  const card = (name: string) => main(page).getByRole('group', { name: `File ${name}`, exact: true })
  await expect(card('film.mp4')).toContainText('This browser cannot play it. Please download it.')
  await expect(card('demo.webm')).toContainText('0:04, 9 KB, ')
  await card('demo.webm').getByRole('button', { name: 'Play demo.webm' }).click()
  await expect.poll(() => card('demo.webm').locator('video').evaluate((el: HTMLVideoElement) => el.currentTime)).toBeGreaterThan(0)
})
