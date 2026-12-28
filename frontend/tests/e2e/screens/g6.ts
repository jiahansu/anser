/** Screens of question forms: every kind of step, the review, each way it ends, the to-do. Walked by `../screens.spec.ts`;
    what the agents ask here and the ways through it also serve `../forms.spec.ts` and `../en/forms.spec.ts`. */
import type { Locator, Page } from '@playwright/test'
import type { FormAnswer } from '../../../src/api/types.ts'
import type { Asked } from '../../../mock/world.ts'
import { API, expect, main, tr, type Mock } from '../app.ts'
import { agentPath, type Screen, WIDE, WRITTEN } from './shared.ts'

export const ASKER = 'claude-後端'
export const GROUP = 'API v2 遷移'
export const HEADING = '部署前確認：下面四件事決定我怎麼做。'
export const WHOM = ['QA', '前端組', '客服', '每一位在 2026 年 12 月之後還登入過舊版後台的使用者和他們的主管']
/** One question of every kind; the last one may stay empty. */
export const FORM: Asked[] = [
  {
    question: '先部署到哪一個環境？\n兩個環境用同一份設定，只差資料庫。',
    options: [
      { label: 'staging', description: '沒有客戶在用，可以隨時重來。' },
      { label: 'production', description: '會停機大約兩分鐘，客戶看得到。' },
    ],
  },
  { question: '部署前要先通知誰？', template: 'pick_several', options: WHOM },
  { question: '可以順便刪掉舊的 orders_v1 表嗎？\n它從 11 月起沒有任何查詢。', template: 'agree_disagree' },
  { question: '有什麼時段不能動？', template: 'short_answer', optional: true },
]

/** What a phone's browser leaves of its screen; the other widths stay as they are. */
export async function realHeight(page: Page): Promise<void> {
  const { width } = page.viewportSize()!
  if (width < 760) await page.setViewportSize({ width, height: width < 360 ? 568 : 664 })
}
/** `group`: null for the private chat. */
export const ask = (mock: Mock, form: Asked[] = FORM, text = HEADING, group: string | null = GROUP) => mock.do<'askForm', { id: string }>('askForm', ASKER, group, text, form)
/** A question of its own, from a template. */
export const askOne = (mock: Mock, text: string, form: Omit<Asked, 'question'>, group: string | null = GROUP) => ask(mock, [{ question: null, ...form }], text, group)
export const card = (page: Page, name = ASKER): Locator => page.getByRole('group', { name: tr('question.label', { name }), exact: true })

/** The way on from a question, whatever it is called there. */
export const onward = (page: Page): Locator =>
  card(page).getByRole('button', { name: new RegExp(`^(${[tr('question.form.next'), tr('question.form.review'), tr('question.form.toReview')].join('|')})$`) })
/** After a step the form takes no click for a moment. A click of the test would wait too, but scroll while it does. */
export const rested = (page: Page) => expect(card(page).locator('button[type=submit]')).not.toHaveAttribute('aria-disabled', 'true')
export interface Entry {
  /** Choices as the page words them. */
  picked?: string[]
  own?: string
}
/** Enters what is given for the question on the screen. */
export async function enter(page: Page, { picked = [], own }: Entry): Promise<void> {
  await rested(page)
  for (const name of picked) await card(page).getByRole('radio', { name, exact: true }).or(card(page).getByRole('checkbox', { name, exact: true })).check()
  if (own !== undefined) await card(page).getByRole('textbox').fill(own)
}
/** Through the questions from the first one on, an entry for each, up to the question or the review behind them. */
export async function walk(page: Page, entries: Entry[]): Promise<void> {
  for (const entry of entries) {
    await enter(page, entry)
    await onward(page).click()
  }
  await rested(page)
}
/** The disclosure of the questions or of the answers, by its line. */
export const disclosure = (page: Page, key: 'question.form.showQuestions' | 'question.form.showAnswers', n = 4): Locator => card(page).getByText(tr(key, { n }), { exact: true })

const REASON = '先留到一月底，稽核還要看。'
const TELL = '下班前就要說'
const filled = (): Entry[] => [
  { picked: ['staging'] },
  { picked: ['QA', '前端組'], own: TELL },
  { picked: [tr('question.fixed.disagree')], own: REASON },
  {},
]
export const ANSWERS: FormAnswer[] = [
  { picked: ['staging'], own_words: null },
  { picked: ['QA', '前端組'], own_words: TELL },
  { picked: ['disagree'], own_words: REASON },
  { picked: [], own_words: null },
]
const answer = async (mock: Mock, id: string) => mock.do('answer', (await mock.user('lin@example.com')).id, id, ANSWERS)

/** Texts at every limit of the hub: 80 characters of a choice, 200 of its description, close to 5,000 bytes in all. */
const FULL = 'Everyone who signed in to the old console after December 2026, and their manager'
const PATH = `services/${'orders-v2-reconciliation/'.repeat(4)}`.slice(0, 77) + '.py'
const ABOUT = `${'這個方案要多花大約兩天，但是之後不必再改一次設定。'.repeat(8)}`.slice(0, 200)
const LIMITS: Asked[] = [
  { question: `Which way shall I take from here?\n${'Each of them has been tried on a copy of the data. '.repeat(4)}`, options: ['A', 'B', 'C', 'D', 'E', 'F'].map((letter, n) => ({ label: `${letter} ${FULL.slice(2)}`, description: n > 3 ? null : ABOUT })) },
  { question: 'Which files may I change?', template: 'pick_several', options: [PATH, ...[1, 2, 3, 4, 5].map((n) => `${n} ${PATH.slice(2)}`)] },
  { question: `May I delete ${PATH}?`, template: 'agree_disagree' },
  { question: 'Which team?', template: 'pick_one', options: ['A', 'B', 'C'], optional: true },
  { question: 'Tonight?', template: 'yes_no' },
  { question: `${'Tell me everything that I have to know before I begin. '.repeat(17)}`.trim(), template: 'short_answer', optional: true },
]
const SAID = `${PATH}\n${'先不要動這一段，等稽核看完再說。'.repeat(12)}`

const inGroup = { path: `/g/${API}` }
const form = (name: string, rest: Omit<Screen, 'name'>): Screen => ({
  name,
  ...rest,
  before: async (mock, page) => {
    await realHeight(page)
    await rest.before?.(mock, page)
  },
})
/** Asked before the page opens, then as far as the entries go. */
const step = (name: string, entries: () => Entry[], last?: () => Entry, asked: Asked[] = FORM): Screen =>
  form(name, { ...inGroup, typed: [REASON, TELL, SAID, ABOUT], before: (mock) => ask(mock, asked), after: async (page) => {
    await walk(page, entries())
    if (last) await enter(page, last())
  } })
const inTodo = (name: string, asked: (mock: Mock) => Promise<unknown>): Screen => form(name, { path: '/todo', before: asked, after: (page) => card(page).scrollIntoViewIfNeeded() })

export const screens: Screen[] = [
  step('form-first', () => []),
  // A choice as long as one may be, picked.
  step('form-several', () => filled().slice(0, 1), () => ({ picked: [FULL] }), FORM.with(1, { ...FORM[1]!, options: ['QA', '前端組', '客服', FULL] })),
  step('form-agree', () => filled().slice(0, 2), () => filled()[2]!),
  step('form-text', () => filled().slice(0, 3)),
  // Refused for want of words: said under the field that waits for them.
  form('form-none-refused', { ...inGroup, before: (mock) => askOne(mock, '現在可以重啟測試資料庫嗎？', { template: 'agree_disagree' }), after: async (page) => {
    await enter(page, { picked: [tr('question.form.none')] })
    await card(page).locator('button[type=submit]').click()
    await expect(card(page).getByRole('alert')).toHaveText(tr('question.form.write'))
  } }),
  form('form-review-missing', { ...inGroup, before: (mock) => ask(mock), after: async (page) => {
    await walk(page, [{ picked: ['staging'] }, {}, {}, {}])
    await card(page).getByRole('button', { name: tr('question.form.send') }).click()
    await expect(card(page).getByRole('alert')).toBeVisible()
  } }),
  step('form-review', filled),
  form('form-answered', { ...inGroup, before: async (mock) => answer(mock, (await ask(mock)).id), after: async (page) => {
    await disclosure(page, 'question.form.showAnswers').click()
    await disclosure(page, 'question.form.showAnswers').scrollIntoViewIfNeeded()
  } }),
  form('form-answered-private', { path: agentPath(ASKER, '/a'), before: async (mock) => answer(mock, (await ask(mock, FORM, HEADING, null)).id), after: async (page) => {
    await disclosure(page, 'question.form.showAnswers').click()
    await main(page).getByRole('article').last().scrollIntoViewIfNeeded()
  } }),
  // Reported in words that name two letters: the choices stand beside them.
  form('form-answered-cli', { ...inGroup, before: async (mock) => mock.do('settleFormInCli', (await ask(mock)).id, ANSWERS.with(0, { picked: [], own_words: 'B 或 A 都可以，你決定' })), after: (page) => expect(card(page).getByText('B 或 A 都可以，你決定')).toBeVisible() }),
  form('form-colleague', { ...inGroup, me: 'chen@example.com', before: (mock) => ask(mock), after: (page) => disclosure(page, 'question.form.showQuestions').click() }),
  form('form-withdrawn', { ...inGroup, before: async (mock) => mock.do('settleInCli', (await ask(mock)).id, null), after: (page) => expect(disclosure(page, 'question.form.showQuestions')).toBeVisible() }),
  form('form-overtaken', { path: '/todo', typed: [REASON, TELL], before: (mock) => ask(mock), after: async (page, mock) => {
    await walk(page, filled().slice(0, 3))
    const { items } = (await (await mock.get('/api/questions')).json()) as { items: { id: string; agent: { name: string } }[] }
    await mock.do('settleFormInCli', items.find(({ agent }) => agent.name === ASKER)!.id, ANSWERS.with(0, { picked: ['production'], own_words: null }))
    await expect(card(page).getByRole('alert')).toBeVisible()
    await card(page).getByRole('alert').scrollIntoViewIfNeeded()
  } }),
  // How it ended could not be read.
  form('form-ended-unclear', { path: '/todo', typed: [REASON, TELL], before: async (mock, page) => {
    await ask(mock)
    await page.route(/\/api\/questions\/q-[^/]+$/, (route) => route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: '' } } }))
  }, after: async (page, mock) => {
    await walk(page, filled().slice(0, 1))
    const { items } = (await (await mock.get('/api/questions')).json()) as { items: { id: string; agent: { name: string } }[] }
    await mock.do('settleInCli', items.find(({ agent }) => agent.name === ASKER)!.id, null)
    await expect(card(page).getByRole('alert')).toContainText(tr('question.overtaken.other'))
    await card(page).getByRole('alert').scrollIntoViewIfNeeded()
  } }),
  inTodo('todo-form', (mock) => ask(mock)),
  inTodo('todo-form-agree', (mock) => askOne(mock, '計畫：1. 停寫舊表 2. 複製 3. 讀取改走新表。這樣可以嗎？', { template: 'agree_disagree' })),
  inTodo('todo-form-yes-no', (mock) => askOne(mock, '現在可以重啟測試資料庫嗎？', { template: 'yes_no' }, null)),
  // What explains a question, with every mark: of a form, of a single one, and one that begins with the table.
  form('form-written', { ...inGroup, before: (mock) => ask(mock, [{ ...FORM[0]!, question: `先部署到哪一個環境？\n${WRITTEN}` }, ...FORM.slice(1)], WRITTEN) }),
  inTodo('todo-form-written', (mock) => askOne(mock, `這樣**可以**嗎？\n${WRITTEN}`, { template: 'yes_no' })),
  inTodo('todo-form-wide', (mock) => askOne(mock, WIDE, { template: 'agree_disagree' }, null)),
  step('form-limits', () => [], () => ({ picked: [`A ${FULL.slice(2)}`], own: SAID }), LIMITS),
  step('form-limits-review', () => [
    { picked: [`A ${FULL.slice(2)}`], own: SAID },
    { picked: [PATH, `1 ${PATH.slice(2)}`] },
    { picked: [tr('question.fixed.disagree')], own: SAID },
    {},
    { picked: [tr('question.fixed.yes')] },
    { own: SAID },
  ], undefined, LIMITS),
]
