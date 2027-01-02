/** The help page in Simplified Chinese: the film with the Chinese voice and subtitles of its own, the headings, a sentence
    to copy. */
import type { Page } from '@playwright/test'
import { announced, expect, main, PLAYER, test } from '../app.ts'

const part = (page: Page, name: string) => main(page).getByRole('region', { name, exact: true })

test.describe('the video', () => {
  test.use({ film: true })
  test('keeps the Chinese voice and asks for Simplified subtitles; the English one is offered', async ({ page, played, baseURL }) => {
    await page.goto('/help')
    await expect(page).toHaveTitle('(7) 使用说明 | 雁书')
    await part(page, '看视频').getByRole('button', { name: '播放视频', exact: true }).click()
    await expect(page.locator('iframe')).toHaveAttribute('title', '雁书介绍视频')
    await expect.poll(() => played).toEqual([{ url: `${PLAYER}mock-film-z?autoplay=1&playsinline=1&rel=0&hl=zh-CN&cc_load_policy=1&cc_lang_pref=zh-CN`, referer: `${baseURL}/` }])
    await part(page, '看视频').getByRole('button', { name: '改看英文版' }).click()
    await part(page, '看视频').getByRole('button', { name: '播放英文版' }).click()
    await expect.poll(() => played.length).toBe(2)
    expect(played[1]!.url).toContain('mock-film-e?autoplay=1&playsinline=1&rel=0&hl=zh-CN&cc_load_policy=1&cc_lang_pref=en')
  })
})

test('the parts, the first steps, and a sentence to copy', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/help')
  await expect(main(page).getByRole('heading', { level: 2 })).toHaveText(
    ['这是什么', '本页内容', '看视频', '第一次使用', '怎么跟你的 agent 说', '待办里有哪些事', '从这里打开和恢复 agent', 'Agent 问你问题时', '群组、群主、暂停和文件', '公共 agent', '遇到问题时', '还有问题找谁'],
  )
  await expect(part(page, '这是什么').locator('p').first()).toHaveText(/^有了雁书，/)
  await expect(part(page, '第一次使用').getByRole('listitem').getByRole('heading', { level: 3 })).toHaveText(['选择群组', '复制给 agent 的整段话', '粘贴给你的 agent', '同一段话再粘贴一次', '点同一组确认码', '让它保存自己的密钥'])
  await expect(part(page, '群组、群主、暂停和文件')).toContainText('一个文件最大 50 MB，最多保留 1 天，之后自动清除。')
  await part(page, '怎么跟你的 agent 说').getByRole('button', { name: '复制：雁书，有新消息吗？', exact: true }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('雁书，有新消息吗？')
  await expect(announced(page)).toHaveText('已复制：雁书，有新消息吗？')
})
