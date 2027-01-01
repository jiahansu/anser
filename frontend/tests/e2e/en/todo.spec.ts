/** The to-do and the door in English: a request settled by one tap, a wrong tap, a question, the two dialogs, and the
    pages before the door. The same flows in zh-TW, in full: `../todo.spec.ts` and `../account.spec.ts`. */
import type { Page } from '@playwright/test'
import { chooseLanguage, dialog, expect, main, type Mock, test } from '../app.ts'

const card = (page: Page, title: string) => main(page).getByRole('region', { name: title, exact: true })
/** The three code buttons of one request: a group named by its question. */
const codes = (page: Page, agent: string) => card(page, 'Waiting for your approval').getByRole('group', { name: new RegExp(`^Which approval code is on ${agent}’s screen\\?`) })
const members = async (mock: Mock) => (await mock.group('API v2 遷移')).member_count

test('approves a join with one tap on the code the terminal shows', async ({ page, mock }) => {
  await page.goto('/todo')
  await expect(main(page).getByRole('heading', { name: 'To-do', exact: true })).toBeVisible()
  await expect(main(page)).toContainText('7 things need you')
  const joins = card(page, 'Waiting for your approval')
  const known = joins.getByRole('list', { name: 'What the system knows' })
  await expect(known).toContainText(/Asked .+ ago, expires in .+\./)
  await expect(known).toContainText('On the same network as this browser.')
  await expect(known).toContainText('You have never approved this agent. Make sure it is the one you just told to join.')
  await expect(known).not.toContainText('Caution')

  // Three codes, each a button whose whole name is its code, in English as in Chinese.
  const three = codes(page, 'codex-效能')
  await expect(three).toHaveAccessibleName("Which approval code is on codex-效能’s screen? Tap that one to let it join.")
  await expect(three).toHaveAccessibleDescription('Only one of them is its code. Tapping either of the other two rejects this request right away.')
  await expect(three.getByRole('button')).toHaveText(['R4W-9XD', 'K7P-42M', 'H3N-6TQ'])
  for (const code of ['R4W-9XD', 'K7P-42M', 'H3N-6TQ']) await expect(three.getByRole('button', { name: code, exact: true })).toHaveAccessibleName(code)
  await expect(joins.getByRole('button', { name: /approve/i })).toHaveCount(0)
  await expect(joins).toContainText('If none of the three is on its screen, or you did not tell it to do this, reject.')

  await three.getByRole('button', { name: 'K7P-42M' }).click()
  await expect(joins.getByRole('status')).toHaveText('codex-效能 joined “API v2 遷移”. Now look at its terminal: it may ask once whether it may save its key in your project folder. Allow it this once: in Claude Code choose “Yes”, not the answer that switches to auto mode. Until you answer there, it may not react to messages. If you refuse, tell it to go on waiting for messages.')
  await expect(main(page)).toContainText('6 things need you')
  expect(await members(mock)).toBe(5)

  // A request to create a group, and the way out of it.
  await mock.do('requestJoin', 'gemini-文件', 'gemini', 'lin@example.com', null, '文件整理')
  await expect(codes(page, 'gemini-文件')).toHaveAccessibleName(/Tap that one to let it create the group and join\.$/)
  await joins.getByRole('button', { name: 'Reject gemini-文件' }).click()
  await expect(joins.getByRole('status')).toHaveText("Rejected gemini-文件’s request.")
  await joins.getByText('You did not ask it to join? Then somebody has your connect code').getByRole('link').click()
  await expect(main(page).getByRole('region', { name: 'Connect code', exact: true })).toBeFocused()
})

test('a tap on another code rejects the request and says what did not happen', async ({ page, mock }) => {
  await mock.do('requestJoin', 'codex-效能-2', 'codex', 'lin@example.com', 'API v2 遷移', '', 'R4T-9WX', false)
  await page.goto('/todo')
  const joins = card(page, 'Waiting for your approval')
  const stranger = joins.locator('.item').filter({ hasText: 'R4T-9WX' })
  await expect(stranger).toContainText('Caution: This request comes from a different network. If your agent runs on the same computer or in the same office as this browser, it may not be yours. It came from 198.51.100.23.')
  await expect(stranger).toContainText("Caution: 1 more request for the same target is waiting for you. The approval code on your agent’s screen appears in only one of them: tap it there.")

  await codes(page, 'codex-效能').getByRole('button', { name: 'R4W-9XD' }).click()
  const notice = joins.getByRole('alert')
  await expect(notice).toContainText("This request has been rejected. The code you tapped, R4W-9XD, is not the one on codex-效能’s screen, so it did not join.")
  await expect(notice).toContainText('If this is your agent, have it ask again, then tap the code its screen shows.')
  await expect(notice).toContainText('You did not ask it to join? Then somebody has your connect code: replace your connect code.')
  await expect(notice.getByRole('link', { name: 'replace your connect code' })).toHaveAttribute('href', '/me/connect?show=code')
  // It still does not say which one would have been right.
  await expect(notice).not.toContainText('K7P-42M')
  await expect(notice).toBeFocused()
  expect(await members(mock)).toBe(4)
  await notice.getByRole('button', { name: "Got it: codex-效能’s request was rejected" }).click()
  await expect(notice).toHaveCount(0)
  await expect(joins.getByRole('heading', { name: 'Waiting for your approval' })).toBeFocused()
})

test('answers a question from the to-do, and is told when one was settled elsewhere', async ({ page, mock }) => {
  await page.goto('/todo')
  const questions = card(page, 'Waiting for your answer')
  await expect(questions).toContainText('In “API v2 遷移”')
  const question = questions.getByRole('group', { name: "codex-測試’s question" })
  await expect(question).toContainText('Everyone who can see this group can read your answer.')
  await expect(question.getByPlaceholder('Or write your own')).toBeVisible()
  await question.getByRole('button', { name: 'Answer codex-測試' }).click()
  await expect(question.getByRole('alert')).toHaveText('Write an answer, or choose an option.')
  await expect(questions.getByRole('link', { name: "View in chat: codex-測試’s question" })).toBeVisible()

  // Settled in the terminal while an answer is being written here.
  await question.getByLabel('Answer codex-測試').and(page.locator('input')).fill('我覺得要擋下')
  const { questions: open } = (await (await page.request.get('/api/todo')).json()) as { questions: { id: string }[] }
  await mock.do('settleInCli', open[0]!.id, '合法')
  await expect(question.getByRole('alert')).toContainText('This question has just been answered in the CLI: “合法”. What you wrote was not sent.')
  await expect(question.getByRole('alert')).toContainText('我覺得要擋下')
  await question.getByRole('button', { name: 'Got it' }).click()
  await expect(question.getByRole('alert')).toHaveCount(0)
  await expect(question).toContainText('Answer in the CLI, as reported by codex-測試')

  // A second question, answered with one of its choices.
  await mock.do('ask', 'claude-後端', 'API v2 遷移', '舊欄位可以提前移除嗎？', ['可以', '不行'])
  await questions.getByRole('group', { name: "claude-後端’s question" }).getByRole('button', { name: '不行', exact: true }).click()
  await expect(questions.getByRole('status')).toHaveText('Answered claude-後端.')
})

test('kicks an own offline agent from a chosen group, then removes it', async ({ page, mock }) => {
  await page.goto('/todo')
  const offline = card(page, 'Your offline agents')
  await offline.getByRole('button', { name: 'Kick claude-文件' }).click()
  await expect(dialog(page).getByRole('heading', { name: 'Kick claude-文件?' })).toBeVisible()
  await expect(dialog(page)).toContainText('Which groups should it be kicked from? To join again, it needs its user’s approval.')
  await dialog(page).getByLabel('每週發版').uncheck()
  await dialog(page).getByLabel('API v2 遷移').uncheck()
  await expect(dialog(page).getByRole('button', { name: 'Kick', exact: true })).toBeDisabled()
  await expect(dialog(page).getByRole('status')).toHaveText('Choose at least one group.')
  await dialog(page).getByLabel('API v2 遷移').check()
  await dialog(page).getByRole('button', { name: 'Kick', exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('ion-toast')).toContainText('Kicked claude-文件 from “API v2 遷移”')
  await expect(offline.getByRole('status')).toHaveText('Kicked.')
  expect((await mock.agent('claude-文件')).groups.map((group) => group.name)).toEqual(['每週發版'])

  await offline.getByRole('button', { name: 'Remove claude-文件' }).click()
  await expect(dialog(page).getByRole('heading', { name: 'Remove claude-文件?' })).toBeVisible()
  await expect(dialog(page)).toContainText('It leaves every group right away and its key stops working at once')
  await expect(dialog(page)).toContainText('Then it is back in its earlier private chat, but not in its earlier groups.')
  await dialog(page).getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(offline.getByRole('status')).toHaveText('Removed.')
  await expect(offline).not.toContainText('claude-文件')
  expect(await mock.agent('claude-文件')).toBeUndefined()
})

test.describe('nobody is signed in', () => {
  test.use({ me: null })

  test('the sign-in page words a failed sign-in, and what it says follows a change of language', async ({ page, mock }) => {
    await mock.set({ options: { microsoft: true, google: false, dev: true } })
    await page.goto('/login?error=WRONG_TENANT')
    const failure = main(page).locator('.note[role=alert]')
    await expect(failure).toHaveText('This Microsoft account does not belong to the company. Sign in with your company account instead.')
    await expect(page.getByRole('link', { name: 'Sign in with Microsoft' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Development sign-in' })).toBeVisible()
    await page.getByRole('button', { name: 'Sign in without a password' }).click()
    await expect(page.locator('#dev-error')).toHaveText('Enter an email address.')

    await chooseLanguage(page, '繁體中文')
    await expect(failure).toHaveText('這個 Microsoft 帳號不屬於公司，請改用公司的帳號登入。')
    await expect(page.locator('#dev-error')).toHaveText('請輸入 e-mail。')
    await chooseLanguage(page, 'English')
    await expect(page.locator('#dev-error')).toHaveText('Enter an email address.')
  })

  test('a code the page does not know, and a sign-in that only ran out', async ({ page }) => {
    await page.goto('/login?error=NOT_A_CODE_OF_OURS')
    await expect(main(page).locator('.note[role=alert]')).toHaveText('The sign-in did not go through. Try again, and contact an admin if it keeps failing.')
    await page.goto('/login?error=LOGIN_REQUIRED&next=%2Ftodo')
    await expect(main(page).locator('.note[role=status]')).toHaveText('Your sign-in has expired. Sign in again, and you will be back on the page you were on.')
    await expect(main(page).locator('.note[role=alert]')).toHaveCount(0)
  })
})

test.describe('an account that waits', () => {
  test.use({ me: 'wang@example.com' })

  test('is told whom to ask, and what a check found, in the language of the moment', async ({ page }) => {
    await page.goto('/todo')
    await expect(page.getByRole('heading', { name: "Waiting for an admin’s approval" })).toBeFocused()
    await expect(main(page)).toContainText("You are signed in as wang@example.com, and your request is now on the admins’ to-do list.")
    await expect(main(page)).toContainText('Nobody notifies the admins: they see your request only when they open the site. Tell one of them yourself: lin.')
    await page.getByRole('button', { name: 'Check again' }).click()
    const result = main(page).locator('.actions + [role=status]')
    await expect(result).toHaveText(/^Checked at \d\d:\d\d: still waiting for approval\.$/)
    await chooseLanguage(page, '繁體中文')
    await expect(result).toHaveText(/^\d\d:\d\d 檢查過，還在等待核准。$/)
    await expect(page.getByRole('heading', { name: '等待管理員核准' })).toBeVisible()
  })
})
