/** A question form in English: from the first look to the answer, what is missing, and a race that was lost. The same
    flows in zh-TW, in full: `../forms.spec.ts`. The codes of the hub's own choices are the same in every language. */
import type { Page } from '@playwright/test'
import type { FormAnswer, MessageOut } from '../../../src/api/types.ts'
import type { Asked } from '../../../mock/world.ts'
import { announced, API, expect, list, main, settled, test } from '../app.ts'
import { ask, askOne, realHeight } from '../screens/g6.ts'

test.beforeEach(({ page }) => realHeight(page))

/** Until the fonts are there: a click in the same moment would meet a page that still moves. */
async function visit(page: Page, path: string): Promise<void> {
  await page.goto(path)
  await settled(page)
}

const HEADING = 'Before I deploy 1.4'
const FORM: Asked[] = [
  { question: 'Which database?', options: [{ label: 'PostgreSQL', description: 'Runs here already.' }, 'SQLite'] },
  { question: 'Which checks first?', template: 'pick_several', options: ['Unit', 'Browser'] },
  { question: 'Deploy tonight?', template: 'yes_no' },
]
const card = (page: Page) => page.getByRole('group', { name: 'claude-後端’s question', exact: true })
const step = (page: Page, no: number, total = 3) => card(page).getByRole('group', { name: new RegExp(`^Question ${no} of ${total} `) })
const press = (page: Page, name: string) => card(page).getByRole('button', { name, exact: true }).click()
async function answers(page: Page, id: string): Promise<FormAnswer[] | null> {
  const { items } = (await (await page.request.get('/api/search?kind=question')).json()) as { items: MessageOut[] }
  return items.find((message) => message.question!.id === id)!.question!.answers
}

test('a form from the first look to the answer', async ({ page, mock }) => {
  await visit(page, '/chats')
  const { id } = await ask(mock, FORM, HEADING)
  await expect(list(page).getByRole('link', { name: /^API v2 遷移/ })).toContainText('Before I deploy 1.4 (3 questions)')
  await visit(page, `/g/${API}`)
  await expect(card(page)).toContainText('An agent, claude-後端, asks this, not Anser. Everyone who can see this group can read your answer.')
  await expect(step(page, 1)).toHaveAccessibleName('Question 1 of 3 Which database?')
  await expect(step(page, 1).getByRole('radio').last()).toHaveAccessibleName('None of these: see what I write')
  const field = card(page).getByRole('textbox', { name: 'Your own answer, or a note' })
  await expect(field).toHaveAccessibleDescription('Do not write passwords, keys or sign-in codes here.')
  await card(page).getByRole('radio', { name: 'SQLite', exact: true }).check()
  await field.fill('but only for now')
  await press(page, 'Next')
  await expect(step(page, 2)).toHaveAccessibleDescription('Choose any that apply')
  await press(page, 'Next')
  await card(page).getByRole('radio', { name: 'Yes', exact: true }).check()
  await press(page, 'Review answers')

  const review = card(page).getByRole('group', { name: 'Check your answers before you send them' })
  await expect(review.getByRole('listitem')).toHaveText([/1\. Which database\?\s*SQLite\s*but only for now/, /2\. Which checks first\?\s*Not answered yet/, /3\. Deploy tonight\?\s*Yes/])
  await expect(card(page)).toContainText('Not sent yet: until you choose “Send answers”, your answers stay in this tab only.')
  await press(page, 'Send answers')
  await expect(card(page).getByRole('alert')).toHaveText('1 question still needs an answer: question 2.')
  await press(page, 'Answer question 2: Which checks first?')
  for (const name of ['Browser', 'Unit']) await card(page).getByRole('checkbox', { name, exact: true }).check()
  await press(page, 'Back to review')
  await expect(card(page).getByRole('button', { name: 'Change question 1: Which database?' })).toHaveAttribute('title', 'Change question 1: Which database?')
  await press(page, 'Send answers')
  await expect(card(page)).toContainText('Answered on the web')
  await expect(announced(page)).toHaveText('Answered claude-後端')
  expect(await answers(page, id)).toEqual([
    { picked: ['SQLite'], own_words: 'but only for now' },
    { picked: ['Unit', 'Browser'], own_words: null },
    { picked: ['yes'], own_words: null },
  ])
  const mine = main(page).getByRole('article').filter({ hasText: 'Answer to: Before I deploy 1.4' })
  await expect(mine.getByRole('listitem').nth(1)).toHaveText(/Unit, Browser/)
  await expect(mine.getByRole('listitem').nth(2)).toHaveText(/Yes/)
  await card(page).getByText('Show 3 answers', { exact: true }).click()
  await expect(card(page).getByRole('listitem').first()).toContainText('SQLite')
  await visit(page, '/chats')
  await expect(list(page).getByRole('link', { name: /^API v2 遷移/ })).toContainText('Answered “Before I deploy 1.4”')
})

test('two missing answers are named in one sentence', async ({ page, mock }) => {
  await ask(mock, FORM, HEADING)
  await visit(page, `/g/${API}`)
  for (const name of ['Next', 'Next', 'Review answers', 'Send answers']) await press(page, name)
  await expect(card(page).getByRole('alert')).toHaveText('3 questions still need an answer: question 1, question 2, question 3.')
})

test('to agree approves nothing on the page, and the agent gets the code', async ({ page, mock }) => {
  const { id } = await askOne(mock, 'Plan: 1. freeze the old table. 2. copy it. 3. switch the readers over. Is that all right?', { template: 'agree_disagree' })
  await visit(page, '/todo')
  await expect(card(page)).toContainText('This only answers its question. It does not approve any request on Anser.')
  await card(page).getByRole('radio', { name: 'Disagree', exact: true }).check()
  await card(page).getByRole('textbox', { name: 'Why you disagree, or a note' }).fill('Keep it until the end of January.')
  await press(page, 'Answer claude-後端')
  await expect(main(page).getByRole('status').filter({ hasText: 'Answered claude-後端.' })).toBeVisible()
  expect(await answers(page, id)).toEqual([{ picked: ['disagree'], own_words: 'Keep it until the end of January.' }])
})

test('the terminal answers while the form is half filled', async ({ page, mock }) => {
  const { id } = await ask(mock, FORM, HEADING)
  await visit(page, '/todo')
  await card(page).getByRole('radio', { name: 'PostgreSQL', exact: true }).check()
  await press(page, 'Next')
  await mock.do('settleFormInCli', id, [
    { picked: [], own_words: 'B or A, you decide' },
    { picked: ['Unit'], own_words: null },
    { picked: ['no'], own_words: null },
  ])
  const notice = card(page).getByRole('alert')
  await expect(notice).toContainText('This question has just been answered in the CLI. What you wrote was not sent.')
  await expect(notice).toContainText('PostgreSQL')
  await expect(card(page)).toContainText('Answer in the CLI, as reported by claude-後端')
  await expect(card(page).getByRole('listitem').first()).toContainText('B or A, you decide')
  await expect(card(page).getByRole('listitem').first()).toContainText('A) PostgreSQL, B) SQLite')
  await expect(card(page).getByRole('listitem').last()).toContainText('No')
  await notice.getByRole('button', { name: 'Got it' }).click()
  await expect(notice).toHaveCount(0)
})
