/** Videos and sounds that somebody sent, played in the conversation (doc/architecture.md, section 13). */
import type { Locator, Page } from '@playwright/test'
import { API, composer, expect, main, type Mock, test } from './app.ts'
import { choose, media } from './attached.ts'

const GROUP = { group: 'API v2 遷移' }
const card = (page: Page, name: string): Locator => main(page).getByRole('group', { name: `檔案 ${name}`, exact: true })
const start = (page: Page, name: string) => card(page, name).getByRole('button', { name: `播放 ${name}` })
const player = (page: Page, name: string) => card(page, name).locator('video, audio')
const share = (mock: Mock, name: string, file: string, play = {}) => mock.do<'shareBytes', { id: string }>('shareBytes', 'agy-前端', GROUP, name, media(file).toString('base64'), '', play)
/** Every part that is asked for. */
function parts(page: Page): string[] {
  const asked: string[] = []
  page.on('request', (request) => request.url().endsWith('/play') && asked.push(request.headers().range ?? 'all of it'))
  return asked
}
const plays = (one: Locator) => expect.poll(() => one.evaluate((el: HTMLMediaElement) => !el.paused && el.currentTime > 0)).toBe(true)
/** Goes to a moment and waits until the video has this colour there: `seeked` can come before the new picture can be drawn. */
async function shows(one: Locator, seconds: number, colour: 'blue' | 'gold'): Promise<void> {
  await one.evaluate(async (el: HTMLVideoElement, seconds) => {
    el.pause()
    await new Promise((done) => {
      el.addEventListener('seeked', done, { once: true })
      el.currentTime = seconds
    })
  }, seconds)
  const seen = () =>
    one.evaluate((el: HTMLVideoElement) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 })
      canvas.getContext('2d')!.drawImage(el, 0, 0, 1, 1)
      const [red, , blue] = canvas.getContext('2d')!.getImageData(0, 0, 1, 1).data
      return red! > blue! ? 'gold' : 'blue'
    })
  await expect.poll(seen, `at ${seconds} s`).toBe(colour)
}

test.beforeEach(async ({ page }) => {
  await page.goto(`/g/${API}`)
  await expect(composer(page)).toBeVisible()
})

test('a video: nothing is fetched before the press; then it plays in its place, seeks, and is no download', async ({ page, mock }) => {
  const asked = parts(page)
  await share(mock, 'demo.webm', 'vp8.webm', { seconds: 4 })
  await expect(card(page, 'demo.webm')).toContainText(/0:04，9 KB，/)
  await expect(card(page, 'demo.webm').getByRole('link', { name: '下載 demo.webm' })).toBeVisible()
  await start(page, 'demo.webm').scrollIntoViewIfNeeded()
  await expect(player(page, 'demo.webm')).toHaveCount(0)
  const before = await card(page, 'demo.webm').boundingBox()
  expect(asked).toEqual([])

  await start(page, 'demo.webm').press('Enter')
  const video = player(page, 'demo.webm')
  await plays(video)
  // The keys go on in the player, which has a name.
  await expect(video).toBeFocused()
  await expect(video).toHaveAccessibleName('demo.webm')
  await expect(video).toHaveJSProperty('controls', true)
  expect(asked[0]).toBe('bytes=0-')
  expect((await card(page, 'demo.webm').boundingBox())!.height).toBe(before!.height)
  await shows(video, 0.5, 'blue')
  await shows(video, 3.2, 'gold')
  await shows(video, 1, 'blue')
  await video.press('Space')
  await plays(video)

  // A new message leaves it alone.
  await mock.do('say', 'agy-前端', GROUP, '看完再說。')
  await expect(main(page)).toContainText('看完再說。')
  expect(await video.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeGreaterThan(0)
  await page.goto('/log?action=file_downloaded')
  await expect(main(page)).toContainText('沒有')
})

test('what plays stays in view while others write; paused, the conversation goes on to the newest', async ({ page, mock }) => {
  await share(mock, 'demo.webm', 'vp8.webm', { seconds: 4 })
  await start(page, 'demo.webm').click()
  const video = player(page, 'demo.webm')
  await video.evaluate((el: HTMLVideoElement) => (el.loop = true))
  await plays(video)
  for (let n = 1; n <= 8; n++) await mock.do('say', 'codex-測試', GROUP, `第 ${n} 則。`)
  await expect(main(page).getByRole('button', { name: '8 則新訊息' })).toBeVisible()
  await expect(video).toBeInViewport({ ratio: 0.9 })
  await video.evaluate((el: HTMLVideoElement) => el.pause())
  await main(page).getByRole('button', { name: '8 則新訊息' }).click()
  await mock.do('say', 'codex-測試', GROUP, '最後一則。')
  await expect(main(page).getByText('最後一則。')).toBeInViewport()
})

for (const file of ['h264.mp4', 'h264.mov', 'h264.mkv'])
  test(`${file} plays`, async ({ page, mock }) => {
    await share(mock, file, file)
    await start(page, file).click()
    await plays(player(page, file))
    await shows(player(page, file), 3, 'gold')
  })

test('a sound: the controls at once, no byte before play; one at a time is heard', async ({ page, mock }) => {
  const asked = parts(page)
  const kinds = ['sound.mp3', 'sound.m4a', 'sound.ogg', 'sound.wav', 'sound.flac']
  for (const file of kinds) await share(mock, file, file, { seconds: file === 'sound.mp3' ? 3723 : null })
  await expect(card(page, 'sound.mp3')).toContainText('1:02:03，4.2 KB')
  for (const file of kinds) await expect(player(page, file)).toHaveAccessibleName(file)
  await player(page, 'sound.mp3').scrollIntoViewIfNeeded()
  expect(asked).toEqual([])
  for (const [n, file] of kinds.entries()) {
    await player(page, file).focus()
    await page.keyboard.press('Space')
    await plays(player(page, file))
    expect(asked.length).toBeGreaterThan(n)
    if (n) await expect(player(page, kinds[n - 1]!)).toHaveJSProperty('paused', true)
  }
})

test('what this browser does not play says so and is there to download', async ({ page, mock }) => {
  const asked = parts(page)
  // Known before anybody presses: HEVC by its codecs, and a container no browser opens.
  await share(mock, 'film.mp4', 'hevc.mp4', { type: 'video/mp4; codecs="hvc1.1.6.L60.B0"', seconds: 4 })
  await share(mock, 'old.avi', 'mpeg4.avi')
  for (const name of ['film.mp4', 'old.avi']) {
    await expect(card(page, name)).toContainText('這個瀏覽器無法播放，請下載。')
    await expect(card(page, name).getByRole('link', { name: `下載 ${name}` })).toBeVisible()
    await expect(start(page, name)).toHaveCount(0)
  }
  expect(asked).toEqual([])
  // Only seen when it plays: a sound without its picture, which is no error to the browser; and bytes that are no video.
  await share(mock, 'surprise.mp4', 'hevc.mp4')
  await mock.do('shareBytes', 'agy-前端', GROUP, 'broken.mp4', Buffer.concat([media('h264.mp4').subarray(0, 40), Buffer.alloc(4000, 7)]).toString('base64'))
  for (const name of ['surprise.mp4', 'broken.mp4']) {
    await start(page, name).click()
    await expect(card(page, name).getByRole('alert')).toHaveText('這個瀏覽器無法播放，請下載。')
    await expect(player(page, name)).toHaveCount(0)
    await expect(card(page, name)).toBeFocused()
  }
})

test('one that does not come says why, and starts at the second press', async ({ page, mock }) => {
  await share(mock, 'demo.webm', 'vp8.webm')
  await page.route('**/play', (route) => route.abort())
  await start(page, 'demo.webm').click()
  await expect(card(page, 'demo.webm').getByRole('alert')).toHaveText('連不上伺服器，請檢查網路後再試一次。')
  await expect(card(page, 'demo.webm')).toBeFocused()
  await page.unroute('**/play')
  await start(page, 'demo.webm').click()
  await plays(player(page, 'demo.webm'))
  await expect(card(page, 'demo.webm').getByRole('alert')).toHaveCount(0)
})

test('its time runs out, or somebody deletes it, while it plays', async ({ page, mock }) => {
  const [first, second] = [await share(mock, 'short.webm', 'vp8.webm'), await share(mock, 'long.webm', 'vp8.webm')]
  await start(page, 'short.webm').click()
  await plays(player(page, 'short.webm'))
  await mock.do('expireFile', first.id)
  await expect(card(page, 'short.webm')).toContainText('已過期，檔案已清除')
  await expect(player(page, 'short.webm')).toHaveCount(0)
  // The keys do not fall out of the page with it.
  await expect(card(page, 'short.webm')).toBeFocused()

  await start(page, 'long.webm').click()
  await plays(player(page, 'long.webm'))
  await mock.do('deleteFile', (await mock.user('chen@example.com')).id, second.id)
  await expect(card(page, 'long.webm')).toContainText('已由 chen 刪除')
  await expect(player(page, 'long.webm')).toHaveCount(0)
})

test('a video that a person attaches plays for everybody', async ({ page }) => {
  await choose(composer(page), { name: '示範.mp4', mimeType: 'video/mp4', buffer: media('h264.mp4') })
  await composer(page).getByRole('button', { name: '廣播' }).click()
  await start(page, '示範.mp4').click()
  await plays(player(page, '示範.mp4'))
})
