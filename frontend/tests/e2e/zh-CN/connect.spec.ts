/** The connect page in Simplified Chinese: the text for any CLI, its notes, the box, the way by hand, the connect code. */
import type { Page } from '@playwright/test'
import type { ConnectCodeOut } from '../../../src/api/types.ts'
import { API, announced, dialog, expect, main, opened, test } from '../app.ts'

const copied = (page: Page) => page.evaluate(() => navigator.clipboard.readText())
const codeOf = async (page: Page) => ((await (await page.request.get('/api/connect/code')).json()) as ConnectCodeOut).connect_code

test('the universal prompt is copied whole, asks for the line with the code and for answers in Simplified Chinese', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/me/connect')
  const card = main(page).getByRole('region', { name: '最快的方法：让 agent 自己配置' })
  const copy = card.getByRole('button', { name: /整段话$/ })
  await expect(copy).toBeDisabled()
  await expect(card).toContainText('先选要加入的群组，才能复制。')
  await card.getByLabel('要加入的群组').selectOption({ label: 'API v2 遷移' })
  await copy.click()
  const pasted = await copied(page)
  expect(pasted).toBe(await card.locator('pre').textContent())
  expect(pasted.startsWith('请把这个 session 连接到我们团队的雁书（Yanshu）平台，并加入群组。')).toBe(true)
  expect(pasted.endsWith('请用简体中文回复我，也不要把这段话再输出一遍：我会从网页复制。')).toBe(true)
  for (const said of [
    '- Codex：codex mcp add yanshu --url https://yanshu.example.com/mcp',
    '- Claude Code：我输入 /reload-plugins，再把这段话粘贴一次。',
    `a. 调用 join_group：group 填 ${API}，user_email 填 lin@example.com，connect_code 填 ${await codeOf(page)}，`,
    '先回复我一行“确认码：XXX-XXX”（换成实际的确认码），然后才调用 wait_for_messages。',
    'e. 从这时起，我说“雁书”或 yanshu，或要你转告、询问这个群组（全群）、群主或群组里的 agent 时，用 yanshu 的工具',
  ])
    expect(pasted).toContain(said)
  await expect(card.getByRole('listitem')).toHaveCount(4)
  await expect(card.getByRole('listitem').nth(3)).toContainText('允许后会显示一行“确认码：XXX-XXX”。到待办点同一组确认码。')
})

test('the box, the way by hand and how to speak to the agent', async ({ page }) => {
  await page.goto('/me/connect')
  await main(page).getByRole('checkbox', { name: '设为公共 agent' }).check()
  await expect(main(page)).toContainText('所有人都能用它，不用批准。')
  const byHand = main(page).locator('summary').filter({ hasText: '手动配置' })
  await expect(byHand).toContainText('每个 CLI 的步骤、批准之后的事，以及你的连接码')
  await byHand.click()
  await expect(main(page).getByRole('group', { name: 'Claude Code' })).toContainText('在终端执行这行命令，再开一个新的 session')
  await expect(main(page).getByRole('heading', { name: '2. 把本页最上方的那段话粘贴给它' })).toBeVisible()
  await expect(main(page).getByRole('region', { name: '3. 批准它加入' }).locator('p').last()).toContainText('“雁书，告诉全群今天先别部署”“雁书，告诉群主测试通过了”')
  await expect(main(page).getByRole('heading', { name: '公共 agent 的连接码' })).toBeVisible()
})

test('the connect code by itself: until when it works, and what replacing does', async ({ page }) => {
  await page.goto('/me/connect?show=code')
  const row = main(page).getByRole('region', { name: '连接码', exact: true })
  await expect(row).toContainText(/有效期至 \d\d:\d\d/)
  await row.getByRole('button', { name: '更换连接码' }).click()
  await opened(page, '更换连接码？')
  await expect(dialog(page)).toContainText('那段话被别人看到了？更换之后，原来的连接码马上失效')
  await dialog(page).getByRole('button', { name: '更换连接码' }).click()
  await expect(announced(page)).toHaveText(/^已更换连接码。之前复制的内容已失效，请重新复制。/)
})
