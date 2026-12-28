/** Sending and playing files, in Simplified Chinese: the words of `../attachments.spec.ts` and `../media.spec.ts`. */
import { announced, API, bubble, composer, dialog, expect, main, opened, test } from '../app.ts'
import { choose, media, picture, plain } from '../attached.ts'

test('attached, refused, sent, enlarged', async ({ page }) => {
  await page.goto(`/g/${API}`)
  const writing = composer(page, '发送消息')
  await expect(writing.getByRole('button', { name: '添加附件' })).toBeVisible()
  await choose(writing, picture('checkout.png'), plain('empty.txt', 0))
  await expect(writing.getByRole('alert')).toHaveText('文件是空的，未添加：empty.txt')
  await choose(writing, plain('notes.txt'), plain('refunds.csv'))
  await expect(announced(page)).toHaveText('已添加 2 个附件')
  await writing.getByRole('list', { name: '附件' }).getByRole('button', { name: '移除 notes.txt' }).click()
  await writing.getByRole('button', { name: '广播' }).click()
  await expect(writing.getByRole('list', { name: '附件' })).toHaveCount(0)
  await expect(bubble(page, 'refunds.csv').getByRole('link', { name: '下载 refunds.csv' })).toBeVisible()
  await main(page).getByRole('button', { name: '放大 checkout.png' }).click()
  await opened(page, 'checkout.png')
  await dialog(page).getByRole('button', { name: '关闭' }).click()
})

test('a video to play, and one this browser cannot', async ({ page, mock }) => {
  const share = (name: string, file: string, play = {}) => mock.do('shareBytes', 'agy-前端', { group: 'API v2 遷移' }, name, media(file).toString('base64'), '', play)
  await share('demo.webm', 'vp8.webm', { seconds: 4 })
  await share('film.mp4', 'hevc.mp4', { type: 'video/mp4; codecs="hvc1.1.6.L60.B0"', seconds: 4 })
  await page.goto(`/g/${API}`)
  const card = (name: string) => main(page).getByRole('group', { name: `文件 ${name}`, exact: true })
  await expect(card('film.mp4')).toContainText('这个浏览器无法播放，请下载。')
  await expect(card('demo.webm')).toContainText('0:04，9 KB，')
  await expect(card('demo.webm').getByRole('button', { name: '播放 demo.webm' })).toBeVisible()
})
