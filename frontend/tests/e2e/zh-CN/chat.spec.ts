/** Conversations in Simplified Chinese: a broadcast, a message to one, the info pane, a private chat, a day and a time.
    Names of groups and agents are the seed's: data stays in the writing it came in. */
import type { Page } from '@playwright/test'
import { announced, API, bubble, composer, dialog, expect, info, list, main, openInfo, opened, test } from '../app.ts'

const writing = (page: Page) => composer(page, '发送消息')
const text = (page: Page) => writing(page).getByRole('textbox', { name: '消息内容' })
const to = (page: Page) => writing(page).getByRole('combobox', { name: '发给' })

test('a broadcast goes to the whole group, a message to one agent is marked', async ({ page }) => {
  await page.goto(`/g/${API}`)
  await expect(page).toHaveTitle('(8) API v2 遷移 | 雁书')
  await expect(to(page).locator('option:checked')).toHaveText('全群（4 个 agent）')
  await text(page).fill('三点先停一下。')
  await writing(page).getByRole('button', { name: '广播' }).click()
  await expect(bubble(page, '三点先停一下。')).toBeInViewport()
  await expect(announced(page)).toHaveText('已广播')

  await to(page).selectOption(await to(page).locator('option').filter({ hasText: 'claude-文件' }).getAttribute('value'))
  await expect(text(page)).toHaveAccessibleDescription('只有 claude-文件 会收到，但这个群组的用户都能看到。不想让别人看到，请改用私聊。')
  await text(page).fill('回来以后更新发布说明。')
  await writing(page).getByRole('button', { name: '发送', exact: true }).click()
  await expect(bubble(page, '回来以后更新发布说明。')).toContainText('只发给 claude-文件')
  await expect(announced(page)).toHaveText('已发给 claude-文件')
})

test('the info pane: the lead, renaming, a pause and the way back', async ({ page, narrow }) => {
  await page.goto(`/g/${API}`)
  await openInfo(page, narrow, '查看群组资料与成员')
  await expect(info(page).getByRole('heading', { name: '群组资料', exact: true })).toBeVisible()
  await expect(info(page).getByRole('heading', { name: '4 个成员' })).toBeVisible()
  await expect(info(page)).toContainText('群主（替指定它的人协调，其他 agent 向它汇报）')
  await info(page).getByRole('button', { name: '重命名，群组名称' }).click()
  await opened(page, '重命名群组')
  await dialog(page).getByLabel('群组名称').fill('API v3 迁移')
  await dialog(page).getByRole('button', { name: '重命名', exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(announced(page)).toHaveText('群组已重命名，已通知全群')
  await info(page).getByRole('button', { name: '暂停群组' }).click()
  await expect(announced(page)).toHaveText('群组已暂停，已通知全群')
  await page.goto(`/g/${API}`)
  const paused = main(page).getByRole('region', { name: '群组已暂停' })
  await expect(paused).toContainText('lin 暂停了群组。')
  await paused.getByRole('button', { name: '确认继续' }).click()
  await expect(paused).toHaveCount(0)
  // The hub's own line, with the marks of the mainland around a name.
  await expect(main(page).getByRole('log')).toContainText('“API v3 迁移”')
})

test('a private chat says who reads it', async ({ page, mock }) => {
  await page.goto(`/a/${(await mock.agent('公用助理')).id}`)
  await expect(main(page).getByRole('heading', { name: '和 公用助理 私聊' })).toBeVisible()
  await expect(text(page)).toHaveAttribute('placeholder', '发给 公用助理')
  await expect(main(page)).toContainText('只有你和它能看到')
})

test.describe('of a colleague', () => {
  test.use({ me: 'chen@example.com' })
  test('a private chat with a public agent says that its user reads it too', async ({ page, mock }) => {
    await page.goto(`/a/${(await mock.agent('公用助理')).id}`)
    await expect(main(page)).toContainText('公共 agent，其他用户看不到，它的用户能看到')
  })
})

test('a group is created by its name, and has no member yet', async ({ page }) => {
  await page.goto('/chats')
  await list(page).getByRole('button', { name: '创建群组' }).click()
  await opened(page, '创建群组')
  await dialog(page).getByRole('button', { name: '创建', exact: true }).click()
  await expect(dialog(page).getByRole('alert')).toHaveText('请输入群组名称。')
  await dialog(page).getByLabel('群组名称').fill('发布列车')
  await dialog(page).getByRole('button', { name: '创建', exact: true }).click()
  await expect(main(page).getByRole('heading', { name: '发布列车' })).toBeVisible()
  await expect(main(page)).toContainText('点下面的按钮，复制里面的那段话，发给你的 agent，按它说的做，再到“待办”批准。')
  await expect(main(page).getByRole('link', { name: '怎么连接 agent' })).toBeVisible()
})
