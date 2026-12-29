/** The to-do in Simplified Chinese: the right code, a wrong one, a question, a form. In full: `../todo.spec.ts`. */
import type { Page } from '@playwright/test'
import { expect, main, test } from '../app.ts'

const card = (page: Page, title: string) => main(page).getByRole('region', { name: title, exact: true })
const codes = (page: Page, agent: string) => card(page, '等你批准').getByRole('group', { name: new RegExp(`^${agent} 显示的是哪一组确认码？`) })

test('approves a join with one tap on the code the terminal shows', async ({ page }) => {
  await page.goto('/todo')
  await expect(main(page)).toContainText('7 件事等你处理')
  const joins = card(page, '等你批准')
  await expect(joins.getByRole('list', { name: '系统知道的情况' })).toContainText(/前提交，.+后失效。/)
  await expect(codes(page, 'codex-效能')).toHaveAccessibleName('codex-效能 显示的是哪一组确认码？点同一组，就批准它加入。')
  await codes(page, 'codex-效能').getByRole('button', { name: 'K7P-42M' }).click()
  await expect(joins.getByRole('status')).toContainText('codex-效能 已加入“API v2 遷移”。现在看一下它的终端：它可能会问你一次，能不能把密钥保存到项目文件夹。')
  await expect(main(page)).toContainText('6 件事等你处理')
})

test('a tap on another code rejects the request and says what did not happen', async ({ page }) => {
  await page.goto('/todo')
  await codes(page, 'codex-效能').getByRole('button', { name: 'R4W-9XD' }).click()
  const notice = card(page, '等你批准').getByRole('alert')
  await expect(notice).toContainText('这个申请已经被拒绝。你点的 R4W-9XD 不是 codex-效能 显示的确认码，所以它没有加入。')
  await expect(notice.getByRole('link', { name: '更换连接码' })).toHaveAttribute('href', '/me/connect?show=code')
})

test('answers a question from the to-do', async ({ page, mock }) => {
  await mock.do('ask', 'claude-後端', 'API v2 遷移', '旧字段可以提前移除吗？', ['可以', '不行'])
  await page.goto('/todo')
  const questions = card(page, '等你回复')
  await questions.getByRole('group', { name: 'claude-後端 的问题' }).getByRole('button', { name: '不行', exact: true }).click()
  await expect(questions.getByRole('status')).toHaveText('已回复 claude-後端。')
})

test('takes out an own offline agent for good', async ({ page }) => {
  await page.goto('/todo')
  const offline = card(page, '你的 agent 离线了')
  await offline.getByRole('button', { name: '移除 claude-文件' }).click()
  const dialog = page.locator('ion-modal:visible')
  await expect(dialog.getByRole('heading', { name: '移除 claude-文件？' })).toBeVisible()
  await dialog.getByRole('button', { name: '移除', exact: true }).click()
  await expect(offline.getByRole('status')).toHaveText('已移除。')
})
