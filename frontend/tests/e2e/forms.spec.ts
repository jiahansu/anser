/** Question forms (doc/architecture.md section 4): one question at a time, a review, one send; what others see; who was
    faster; what the tab keeps. Phones at the height their browser leaves. In English: `en/forms.spec.ts`. */
import type { Locator, Page } from '@playwright/test'
import type { FormAnswer, MessageOut, QuestionOut } from '../../src/api/types.ts'
import type { Asked } from '../../mock/world.ts'
import { announced, API, bubble, chooseLanguage, expect, list, main, type Mock, settled, test } from './app.ts'
import { ANSWERS, ask, askOne, ASKER, card, disclosure, enter, FORM, GROUP, HEADING, onward, realHeight, rested, walk, type Entry } from './screens/g6.ts'

test.beforeEach(({ page }) => realHeight(page))

const HERE = `/g/${API}`
/** Until the fonts are there: a click in the same moment would meet a page that still moves. */
async function visit(page: Page, path: string): Promise<void> {
  await page.goto(path)
  await settled(page)
}
const scroller = (page: Page) => main(page).locator('.scroller')
/** The question on the screen: a fieldset named by its legend. */
const question = (page: Page, no: number, total = 4) => card(page).getByRole('group', { name: new RegExp(`^第 ${no} 題，共 ${total} 題`) })
const legend = (page: Page) => card(page).locator('legend')
const review = (page: Page) => card(page).getByRole('group', { name: '送出前，檢查你的答案' })
/** What the focus goes to when the review opens. */
const title = (page: Page) => review(page).locator('p').filter({ hasText: '送出前，檢查你的答案' })
const send = (page: Page) => card(page).getByRole('button', { name: '送出答案' })
const back = (page: Page) => card(page).getByRole('button', { name: '上一題' })
/** A row of the review or of the answers, by its number. */
const row = (page: Page, no: number) => card(page).getByRole('listitem').filter({ hasText: new RegExp(`^${no}\\. `) })
/** Every request that answers a question, as it left the page. */
function sends(page: Page): unknown[] {
  const found: unknown[] = []
  page.on('request', (request) => void (/\/api\/questions\/[^/]+\/answer$/.test(request.url()) && found.push(request.postDataJSON())))
  return found
}
/** The question as the hub has it: what its agent gets. */
async function stored(page: Page, id: string): Promise<QuestionOut> {
  const { items } = (await (await page.request.get('/api/search?kind=question')).json()) as { items: MessageOut[] }
  return items.find((message) => message.question!.id === id)!.question!
}
const answers = async (page: Page, id: string) => (await stored(page, id)).answers
/** How far the top of an element is below the upper edge of the conversation. */
const below = async (page: Page, what: Locator) => (await what.boundingBox())!.y - (await scroller(page).boundingBox())!.y
/** Until what comes late is there: the message box and the badge of the lead, which can take a line of its own. */
async function complete(page: Page): Promise<void> {
  await expect(main(page).getByRole('form', { name: '傳送訊息' })).toBeVisible()
  await expect(main(page).getByRole('article').locator('header .tag.gold').first()).toBeVisible()
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}
/** Everything the live region says from now on: one text soon replaces another there. */
async function spoken(page: Page): Promise<() => Promise<string[]>> {
  await announced(page).evaluate((region) => {
    const said: string[] = []
    Object.assign(window, { said })
    new MutationObserver(() => void (region.textContent && said.push(region.textContent))).observe(region, { childList: true, characterData: true, subtree: true })
  })
  return () => page.evaluate(() => (window as unknown as { said: string[] }).said)
}

const FILLED: Entry[] = [{ picked: ['staging'] }, { picked: ['QA', '前端組'], own: '下班前就要說' }, { picked: ['不同意'], own: '先留到一月底，稽核還要看。' }, {}]

/* --- the way through --- */

test("a form in the group opens at its first line and is an agent's text inside the page's frame, never its HTML", async ({ page, mock, phone }) => {
  const written = '先部署到 <b>哪一個</b> 環境？'
  await ask(mock, FORM.with(0, { ...FORM[0]!, question: `${written}\n計畫在 https://example.com/plan` }))
  await visit(page, HERE)
  const form = card(page)
  await expect(form).toContainText('等你回覆')
  const message = main(page).getByRole('article').filter({ has: form })
  await expect(message).toContainText(/claude-後端.*問你/)
  await expect(form).toContainText(HEADING)
  // Taller than the window of a phone: begun at its first line, not at its buttons.
  await complete(page)
  const place = await below(page, message)
  expect(place).toBeGreaterThanOrEqual(-1)
  if (phone) expect(place).toBeLessThan(24)

  // Who asks, once, and tied to the card for a screen reader.
  const asker = '這是一個 agent（claude-後端）問的，不是雁書平台問的。'
  await expect(form.getByText(asker)).toHaveCount(1)
  await expect(form.getByText(asker)).toContainText('這個群組的使用者都看得到你的回覆。')
  await expect(form).toHaveAccessibleDescription(new RegExp(asker.replace(/[()]/g, '\\$&')))

  const first = question(page, 1)
  await expect(first).toHaveAccessibleName(`第 1 題，共 4 題 ${written}`)
  await expect(first).toHaveAccessibleDescription('計畫在 https://example.com/plan')
  await expect(form.locator('b')).toHaveCount(0)
  // Below the question an address can be pressed, itself alone.
  await expect(form.locator('a')).toHaveText(['https://example.com/plan'])
  await expect(first.getByRole('radio')).toHaveCount(3)
  await expect(first.getByRole('radio', { name: 'staging', exact: true })).toHaveAccessibleDescription('沒有客戶在用，可以隨時重來。')
  await expect(first.getByRole('radio').last()).toHaveAccessibleName('都不是，看我寫的')
  // Nothing is chosen for anybody.
  await expect(first.getByRole('radio', { checked: true })).toHaveCount(0)
  const field = first.getByRole('textbox', { name: '自己寫，或補充說明' })
  await expect(field).toHaveAccessibleDescription('不要在這裡寫密碼、金鑰或驗證碼。')
  await expect(field).toHaveAttribute('autocomplete', 'off')
  await expect(form.getByRole('button')).toHaveText(['下一題'])
})

test('a form is one more to do, and the lines that name it say how many questions it has', async ({ page, mock }) => {
  await visit(page, '/chats')
  await expect(page).toHaveTitle(/^\(7\) /)
  await ask(mock)
  await expect(page).toHaveTitle(/^\(8\) /)
  await expect(list(page).getByRole('link', { name: /^API v2 遷移/ })).toContainText(`${ASKER}：${HEADING}（4 題）`)
  // A single one is told by its text alone.
  await askOne(mock, '現在可以重啟嗎？', { template: 'yes_no' })
  await expect(list(page).getByRole('link', { name: /^API v2 遷移/ })).toContainText(`${ASKER}：現在可以重啟嗎？`)
  await expect(list(page)).not.toContainText('1 題')
})

test('a form that arrives in the open conversation is read out by its line and shown from its first one', async ({ page, mock, phone }) => {
  await visit(page, HERE)
  await expect(card(page, 'codex-測試')).toBeInViewport()
  const said = await spoken(page)
  await ask(mock)
  await expect.poll(said).toContain(`${ASKER}：${HEADING}（4 題）`)
  // "One more to do" says less, and never takes its place.
  await expect(page).toHaveTitle(/^\(8\) /)
  expect((await said()).at(-1)).toBe(`${ASKER}：${HEADING}（4 題）`)
  const message = main(page).getByRole('article').filter({ has: card(page) })
  await expect.poll(() => below(page, message)).toBeGreaterThanOrEqual(-1)
  if (phone) expect(await below(page, message)).toBeLessThan(24)
  await expect(message).toBeInViewport()
})

/* Placed once was not enough: the group's data bring the badge of its lead, which can take a line of its own in every
   message above, and the message box. Both came after the form was in its place on a slow machine. */
test.describe('what comes late leaves a form where the conversation opened', () => {
  /** The group's data wait until the test lets them come. */
  async function held(page: Page): Promise<() => Promise<void>> {
    let release = () => {}
    const waiting = new Promise<void>((resolve) => (release = resolve))
    await page.route(`**/api/groups/${API}`, async (route) => {
      await waiting
      await route.fallback()
    })
    return async () => {
      release()
      await complete(page)
    }
  }
  const message = (page: Page) => main(page).getByRole('article').filter({ has: card(page) })
  /** Of the form's message and of the conversation: heights, and how far the first line is from the upper edge. */
  const place = (page: Page) => message(page).evaluate((el) => {
    const [item, box] = [el.closest<HTMLElement>('.item')!, el.closest<HTMLElement>('.scroller')!]
    return { off: item.getBoundingClientRect().top - box.getBoundingClientRect().top, tall: item.offsetHeight, room: box.clientHeight }
  })
  const LONG = FORM.with(0, { ...FORM[0]!, question: `先部署到哪一個環境？\n${'兩個環境用同一份設定，只差資料庫。'.repeat(20)}` })

  test('a form that is taller than the window', async ({ page, mock }) => {
    await ask(mock, LONG)
    const come = await held(page)
    await page.goto(HERE)
    await expect(message(page)).toBeVisible()
    expect(Math.abs((await place(page)).off)).toBeLessThan(2)
    const above = () => message(page).evaluate((el) => el.closest<HTMLElement>('.item')!.offsetTop)
    const before = await above()
    await come()
    // At 320 px the badge does take a line of its own: without that this would prove nothing.
    if (page.viewportSize()!.width === 320) expect(await above()).toBeGreaterThan(before + 20)
    expect(Math.abs((await place(page)).off)).toBeLessThan(2)
    await expect(main(page).locator('.jump')).toHaveCount(0)
  })

  test('a form that was half filled in the to-do', async ({ page, mock }) => {
    await ask(mock, LONG)
    await visit(page, '/todo')
    await enter(page, { picked: ['staging'] })
    const come = await held(page)
    await main(page).getByRole('link', { name: `在對話中查看 ${ASKER} 的問題` }).click()
    await expect(message(page)).toBeInViewport()
    await expect(card(page).getByRole('radio', { name: 'staging', exact: true })).toBeChecked()
    await come()
    expect(Math.abs((await place(page)).off)).toBeLessThan(2)
  })

  test('a form that fits only until the message box is there', async ({ page, mock }) => {
    await ask(mock)
    const come = await held(page)
    await page.goto(HERE)
    await expect(message(page)).toBeVisible()
    const { tall, room } = await place(page)
    const { width, height } = page.viewportSize()!
    await page.setViewportSize({ width, height: height - room + tall + 20 })
    // Read at once: the browser has moved the conversation to its end, and the page may not have been told yet.
    expect((await place(page)).off).toBeGreaterThan(0)
    await come()
    const after = await place(page)
    expect(after.tall).toBeGreaterThan(after.room)
    expect(Math.abs(after.off)).toBeLessThan(2)
  })

  test('whoever has scrolled on is not pulled back', async ({ page, mock }) => {
    await ask(mock, LONG)
    const come = await held(page)
    await page.goto(HERE)
    await expect(message(page)).toBeVisible()
    // Told to the page before anything else comes.
    await scroller(page).evaluate((box) => new Promise((resolve) => {
      box.addEventListener('scroll', () => requestAnimationFrame(resolve), { once: true })
      box.scrollTop -= 150
    }))
    await come()
    expect((await place(page)).off).toBeGreaterThan(140)
  })

  test('what comes while the information of the group covers the conversation moves nothing', async ({ page, mock }) => {
    test.skip(page.viewportSize()!.width >= 1180, 'both have a pane there')
    await ask(mock, LONG)
    await visit(page, HERE)
    expect(Math.abs((await place(page)).off)).toBeLessThan(2)
    await main(page).getByRole('link', { name: '查看群組資料' }).click()
    await expect(card(page)).toBeHidden()
    await mock.do('say', ASKER, { group: GROUP, to: 'user' }, '我先做別的，等你回覆。')
    // The covered conversation has it.
    await expect(page.locator('.thread').getByText('我先做別的，等你回覆。')).toHaveCount(1)
    await page.getByRole('button', { name: '返回上一頁' }).click()
    await expect(main(page).locator('.jump')).toHaveText('1 則新訊息')
    expect(Math.abs((await place(page)).off)).toBeLessThan(2)
  })

  test('a form that a search leads to begins at its first line, too', async ({ page, mock }) => {
    await ask(mock, LONG)
    await visit(page, `/search?q=${encodeURIComponent('部署前確認')}`)
    const come = await held(page)
    await main(page).getByRole('list', { name: '搜尋結果' }).getByRole('link').first().click()
    await expect(message(page)).toBeInViewport()
    expect(Math.abs((await place(page)).off)).toBeLessThan(2)
    await come()
    expect(Math.abs((await place(page)).off)).toBeLessThan(2)
    await expect(main(page).locator('.jump')).toHaveCount(0)
  })
})

test('next never blocks, back brings everything back, and every step begins with its question', async ({ page, mock }) => {
  const sent = sends(page)
  await ask(mock)
  await visit(page, HERE)
  /** The focus is on the question, and the question at the upper edge, or as near as the end of the conversation lets it. */
  const begins = async (no: number) => {
    await expect(question(page, no)).toBeVisible()
    await expect(legend(page)).toBeFocused()
    await expect(legend(page)).toBeInViewport({ ratio: 1 })
    // The conversation scrolls, not the page around it: its header stays.
    expect((await main(page).locator('.pane-head').boundingBox())!.y).toBeGreaterThanOrEqual(0)
    const [top, left] = [await below(page, legend(page)), await scroller(page).evaluate((box) => box.scrollHeight - box.scrollTop - box.clientHeight)]
    expect(top < 24 || left < 2, `question ${no}: ${top} px below the edge, ${left} px left to scroll`).toBe(true)
  }
  await enter(page, { picked: ['production'], own: '只在晚上' })
  await onward(page).click()
  await begins(2)
  await expect(question(page, 2)).toHaveAccessibleDescription('可以選好幾個')
  await expect(card(page).getByRole('checkbox')).toHaveCount(4)
  // Without an answer: people want to read all of it first.
  await onward(page).click()
  await begins(3)
  await expect(question(page, 3)).toHaveAccessibleDescription('它從 11 月起沒有任何查詢。 這只是回答它的問題，不會核准平台上的任何申請。')
  await expect(card(page).getByRole('radio')).toHaveCount(3)
  for (const name of ['同意', '不同意']) await expect(card(page).getByRole('radio', { name, exact: true })).toBeVisible()
  await expect(card(page)).not.toContainText('核准這')
  await expect(card(page).getByRole('textbox', { name: '不同意的理由，或補充說明' })).toBeVisible()
  await onward(page).click()
  await begins(4)
  await expect(question(page, 4)).toHaveAccessibleName('第 4 題，共 4 題 選填 有什麼時段不能動？')
  await expect(card(page).getByRole('textbox', { name: '你的回答' })).toBeVisible()
  await expect(onward(page)).toHaveText('檢查答案')

  for (const no of [3, 2, 1]) {
    await back(page).click()
    await begins(no)
  }
  await expect(back(page)).toHaveCount(0)
  await expect(card(page).getByRole('radio', { name: 'production', exact: true })).toBeChecked()
  await expect(card(page).getByRole('textbox')).toHaveValue('只在晚上')
  expect(sent).toEqual([])
})

test('the review shows what is missing and leads there; the whole is sent once, exactly as picked', async ({ page, mock }) => {
  const sent = sends(page)
  const { id } = await ask(mock)
  await visit(page, HERE)
  await walk(page, [{ picked: ['staging'] }, {}, {}, {}])
  await expect(review(page)).toBeVisible()
  await expect(title(page)).toBeFocused()
  await expect(row(page, 1)).toContainText('staging')
  for (const no of [2, 3]) await expect(row(page, no)).toContainText('還沒回答')
  await expect(row(page, 4)).toContainText('沒有回答')
  await expect(row(page, 4)).not.toContainText('還沒回答')
  await expect(card(page)).toContainText('還沒送出：在你按「送出答案」之前，答案只留在這個分頁。')
  await expect(card(page).getByRole('alert')).toHaveCount(0)

  await send(page).click()
  await expect(card(page).getByRole('alert')).toHaveText('還有 2 題沒回答：第 2 題、第 3 題。')
  expect(sent).toEqual([])
  const reply = card(page).getByRole('button', { name: '回覆第 2 題：部署前要先通知誰？', exact: true })
  await expect(reply).toBeFocused()
  await expect(reply).toHaveText('回覆')
  await reply.click()
  await expect(legend(page)).toBeFocused()
  await enter(page, FILLED[1]!)
  // From a question that the review opened there is one way on: back to it.
  await expect(onward(page)).toHaveText('回到檢查')
  await onward(page).click()
  await expect(title(page)).toBeFocused()
  await expect(row(page, 2)).toContainText('QA、前端組')
  await expect(row(page, 2)).toContainText('下班前就要說')
  await send(page).click()
  await expect(card(page).getByRole('alert')).toHaveText('還有 1 題沒回答：第 3 題。')
  await card(page).getByRole('button', { name: '回覆第 3 題：可以順便刪掉舊的 orders_v1 表嗎？' }).click()
  await enter(page, FILLED[2]!)
  await onward(page).click()
  await expect(card(page).getByRole('button', { name: '修改第 1 題：先部署到哪一個環境？' })).toHaveText('修改')

  const said = await spoken(page)
  await send(page).click()
  await expect(card(page)).toContainText('已在平台回答')
  await expect.poll(said).toEqual(['已回覆 claude-後端'])
  await expect(card(page)).toBeFocused()
  await expect(card(page).getByRole('button')).toHaveCount(0)
  expect(sent).toEqual([{ answers: ANSWERS }])
  expect(await answers(page, id)).toEqual(ANSWERS)
  // Open in one place: the person's own message. The card keeps them behind a line.
  await expect(row(page, 1)).toBeHidden()
  const mine = main(page).getByRole('article').filter({ hasText: `回答：${HEADING}` })
  await expect(mine).toBeInViewport()
  await expect(mine.getByRole('listitem')).toHaveText([/1\. 先部署到哪一個環境？\s*staging/, /2\. 部署前要先通知誰？\s*QA、前端組\s*下班前就要說/, /3\. 可以順便刪掉舊的 orders_v1 表嗎？\s*不同意\s*先留到一月底，稽核還要看。/, /4\. 有什麼時段不能動？\s*沒有回答/])
  // Never the code that the agent gets.
  await expect(main(page)).not.toContainText('disagree')
  await disclosure(page, 'question.form.showAnswers').click()
  await expect(row(page, 3)).toContainText('不同意')
})

test('a double click passes one step, and nothing leaves unseen', async ({ page, mock }) => {
  const sent = sends(page)
  /** As a hand does it: at one place, the second click while the first has done its work already. */
  const twice = async (button: Locator) => {
    await rested(page)
    await button.scrollIntoViewIfNeeded()
    const { x, y, width, height } = (await button.boundingBox())!
    await page.mouse.click(x + width / 2, y + height / 2)
    await page.waitForTimeout(150)
    await page.mouse.click(x + width / 2, y + height / 2)
  }
  // Steps of one height: the second click meets whatever stands there after the first.
  const same: Asked[] = [1, 2, 3, 4].map((no) => ({ question: `問題 ${no}`, optional: true }))
  await ask(mock, same)
  await visit(page, HERE)
  await enter(page, { own: '好' })
  for (const no of [2, 3, 4]) {
    await twice(onward(page))
    await expect(question(page, no)).toBeVisible()
    // Long enough for a second step to show.
    await rested(page)
    await expect(question(page, no)).toBeVisible()
  }
  await twice(onward(page))
  await rested(page)
  await expect(review(page)).toBeVisible()
  await twice(card(page).getByRole('button', { name: /^修改第 4 題/ }))
  await rested(page)
  await expect(question(page, 4)).toBeVisible()
  await twice(back(page))
  await rested(page)
  await expect(question(page, 3)).toBeVisible()
  await twice(onward(page))
  await rested(page)
  await expect(review(page)).toBeVisible()
  expect(sent).toEqual([])
  await twice(send(page))
  await expect(card(page)).toContainText('已在平台回答')
  expect(sent).toHaveLength(1)
})

test('by keyboard alone, from the card to the send', async ({ page, mock }) => {
  const { id } = await ask(mock)
  await visit(page, HERE)
  await expect(question(page, 1)).toBeVisible()
  const press = async (...keys: string[]) => {
    for (const key of keys) await page.keyboard.press(key)
  }
  /** Enter on a choice is the main button; it answers again half a second after a step. */
  const enterKey = async () => {
    await rested(page)
    await press('Enter')
  }
  await card(page).focus()
  await press('Tab', 'Space')
  await expect(card(page).getByRole('radio', { name: 'staging', exact: true })).toBeChecked()
  // Arrow keys try the choices: nothing runs ahead.
  await press('ArrowDown', 'ArrowUp')
  await expect(card(page).getByRole('radio', { name: 'staging', exact: true })).toBeFocused()
  await enterKey()
  await expect(legend(page)).toBeFocused()
  await press('Tab', 'Space', 'Tab', 'Space')
  await expect(card(page).getByRole('checkbox', { checked: true })).toHaveCount(2)
  await enterKey()
  await expect(question(page, 3)).toBeVisible()
  await expect(legend(page)).toBeFocused()
  await press('Tab', 'Space', 'ArrowDown')
  await expect(card(page).getByRole('radio', { name: '不同意', exact: true })).toBeChecked()
  await press('Tab')
  await page.keyboard.type('先留著')
  // In the field Enter is a new line.
  await press('Enter')
  await page.keyboard.type('稽核還要看')
  await press('Tab')
  await expect(back(page)).toBeFocused()
  await press('Tab')
  await expect(onward(page)).toBeFocused()
  await enterKey()
  await expect(question(page, 4)).toBeVisible()
  await press('Tab', 'Tab', 'Tab')
  await enterKey()
  await expect(title(page)).toBeFocused()
  await press('Tab', 'Tab', 'Tab', 'Tab', 'Tab')
  await expect(back(page)).toBeFocused()
  await press('Tab')
  await expect(send(page)).toBeFocused()
  await enterKey()
  await expect(card(page)).toContainText('已在平台回答')
  await expect(card(page)).toBeFocused()
  expect(await answers(page, id)).toEqual([
    { picked: ['staging'], own_words: null },
    { picked: ['QA', '前端組'], own_words: null },
    { picked: ['disagree'], own_words: '先留著\n稽核還要看' },
    { picked: [], own_words: null },
  ])
})

/* --- a single question --- */

test('a single yes or no needs a choice and then the button; a condition goes along', async ({ page, mock }) => {
  const sent = sends(page)
  const { id } = await askOne(mock, '現在可以重啟測試資料庫嗎？', { template: 'yes_no' })
  await visit(page, HERE)
  const reply = card(page).getByRole('button', { name: '回覆 claude-後端' })
  await expect(card(page).getByRole('radio')).toHaveCount(3)
  // No counter, no review: one step.
  await expect(card(page)).not.toContainText('第 1 題')
  await expect(card(page).getByText('現在可以重啟測試資料庫嗎？')).toHaveCount(1)
  // The ring around the first choice does not run through the question.
  const [ask, first] = [(await card(page).locator('.ask').boundingBox())!, (await card(page).locator('.choice').first().boundingBox())!]
  expect(first.y - (ask.y + ask.height)).toBeGreaterThanOrEqual(6)
  await reply.click()
  await expect(card(page).getByRole('alert')).toHaveText('請輸入回覆，或選一個選項。')
  await expect(card(page).getByRole('textbox')).toBeFocused()
  // The last choice says that the words are the answer: without words there is none.
  await enter(page, { picked: ['都不是，看我寫的'] })
  await reply.click()
  await expect(card(page).getByRole('alert')).toHaveText('請在欄位裡寫下你的回答。')
  await expect(card(page).getByRole('textbox')).toHaveAttribute('aria-invalid', 'true')

  await enter(page, { picked: ['是'] })
  // A slip of the thumb answers nothing.
  await page.waitForTimeout(300)
  expect(sent).toEqual([])
  await enter(page, { own: '但要先通知 QA' })
  await reply.click()
  await expect(card(page)).toContainText('已在平台回答')
  await expect(card(page)).toContainText('但要先通知 QA')
  // A single answer stands open, without a line to open it.
  await expect(card(page).locator('details')).toHaveCount(0)
  expect(sent).toEqual([{ answers: [{ picked: ['yes'], own_words: '但要先通知 QA' }] }])
  expect(await answers(page, id)).toEqual([{ picked: ['yes'], own_words: '但要先通知 QA' }])
})

for (const [template, options] of [['yes_no'], ['agree_disagree'], ['pick_one', ['正式環境', '測試環境']], ['pick_several', ['正式環境', '測試環境']]] as const) {
  test(`what is typed after a refusal stays in the field and picks nothing (${template})`, async ({ page, mock }) => {
    const sent = sends(page)
    const { id } = await askOne(mock, '現在可以刪掉舊的備份嗎？', { template, ...(options && { options: [...options] }) })
    await visit(page, HERE)
    const reply = card(page).getByRole('button', { name: '回覆 claude-後端' })
    const field = card(page).getByRole('textbox')
    const NO = 'No, keep them until the audit is over'
    // Nothing chosen, then "none of these" without a word: typed on right away, with a space and Enter in it.
    for (const none of template === 'pick_several' ? [false] : [false, true]) {
      if (none) await enter(page, { picked: ['都不是，看我寫的'] })
      await reply.click()
      await expect(card(page).getByRole('alert')).toBeVisible()
      await page.keyboard.type(NO)
      await page.keyboard.press('Enter')
      await expect(field).toHaveValue(`${NO}\n`)
      await expect(card(page).locator('input:checked')).toHaveCount(none ? 1 : 0)
      expect(sent).toEqual([])
      if (!none) await field.fill('')
    }
    await field.fill(NO)
    await reply.click()
    await expect(card(page)).toContainText('已在平台回答')
    expect(await answers(page, id)).toEqual([{ picked: [], own_words: NO }])
  })
}

test('to agree or not is no approval, and the reason has a place', async ({ page, mock }) => {
  const { id } = await askOne(mock, '計畫：1. 停寫舊表 2. 複製 3. 讀取改走新表。這樣可以嗎？', { template: 'agree_disagree' })
  await visit(page, '/todo')
  const waiting = main(page).getByRole('region', { name: '等你回覆', exact: true })
  await expect(waiting.locator(card(page))).toBeVisible()
  await expect(card(page).getByRole('group')).toHaveAccessibleDescription('這只是回答它的問題，不會核准平台上的任何申請。')
  await expect(card(page)).not.toContainText(/核准(?!平台)|拒絕/)
  await enter(page, { picked: ['不同意'] })
  await card(page).getByRole('textbox', { name: '不同意的理由，或補充說明' }).fill('先留到一月底')
  // Neither of the two: then it is the answer, not a reason.
  await enter(page, { picked: ['都不是，看我寫的'] })
  await expect(card(page).getByRole('textbox', { name: '你的回答', exact: true })).toHaveValue('先留到一月底')
  await enter(page, { picked: ['不同意'] })
  await card(page).getByRole('button', { name: '回覆 claude-後端' }).click()
  await expect(waiting.getByRole('status')).toHaveText('已回覆 claude-後端。')
  // Said once.
  await expect(page.locator('.sr-only[aria-live=polite]')).not.toContainText('已回覆')
  expect(await answers(page, id)).toEqual([{ picked: ['disagree'], own_words: '先留到一月底' }])
})

test('several choices, none of them, and an answer in words', async ({ page, mock }) => {
  const sent = sends(page)
  await visit(page, HERE)
  const reply = card(page).getByRole('button', { name: '回覆 claude-後端' })
  const several = await askOne(mock, '先跑哪些檢查？', { template: 'pick_several', options: ['單元測試', '瀏覽器測試', '壓力測試'] })
  await expect(card(page).getByRole('group')).toHaveAccessibleDescription('可以選好幾個')
  // Picked in another order than asked: sent in the order asked.
  await enter(page, { picked: ['壓力測試', '單元測試'] })
  await reply.click()
  await expect(card(page)).toContainText('單元測試、壓力測試')
  expect(sent).toEqual([{ answers: [{ picked: ['單元測試', '壓力測試'], own_words: null }] }])
  expect(await answers(page, several.id)).toEqual([{ picked: ['單元測試', '壓力測試'], own_words: null }])

  const latest = () => main(page).getByRole('article').filter({ has: page.getByRole('group', { name: 'claude-後端 的問題', exact: true }) }).last()
  const one = await ask(mock, [{ question: '用哪一種方式部署？', options: [{ label: '藍綠', description: '不停機，要兩倍的記憶體。' }, { label: '原地', description: '停機兩分鐘。' }] }], '繼續之前要先決定一件事')
  await expect(latest()).toContainText('繼續之前要先決定一件事')
  await expect(latest()).not.toContainText('第 1 題')
  await latest().getByRole('radio', { name: '藍綠', exact: true }).check()
  await latest().getByRole('radio', { name: '都不是，看我寫的' }).check()
  await expect(latest().getByRole('radio', { name: '藍綠', exact: true })).not.toBeChecked()
  await latest().getByRole('textbox').fill('先問客服')
  await latest().getByRole('button', { name: '回覆 claude-後端' }).click()
  await expect(latest()).toContainText('先問客服')
  await expect(latest()).toContainText('已在平台回答')
  expect(await answers(page, one.id)).toEqual([{ picked: [], own_words: '先問客服' }])

  // A single written answer looks like a plain question: one field, one button.
  const words = await askOne(mock, '測試伺服器用哪個 port？', { template: 'short_answer' })
  await expect(latest()).toContainText('測試伺服器用哪個 port？')
  await expect(latest().getByRole('radio')).toHaveCount(0)
  await latest().getByRole('textbox').fill(' 8080 ')
  await latest().getByRole('button', { name: '回覆 claude-後端' }).click()
  await expect(latest()).toContainText('已在平台回答')
  expect(await answers(page, words.id)).toEqual([{ picked: [], own_words: '8080' }])
})

/* --- the conversation --- */

test('the conversation holds still while somebody answers, says what arrived, and marks nothing as read', async ({ page, mock }) => {
  await ask(mock)
  await visit(page, HERE)
  await walk(page, [{ picked: ['staging'] }])
  await expect(legend(page)).toBeFocused()
  // The focus moves out: what is entered is reason enough.
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  const reads: string[] = []
  page.on('request', (request) => void (request.url().endsWith('/read') && reads.push(request.url())))
  const place = () => below(page, legend(page))
  const before = await place()
  for (const n of [1, 2, 3]) await mock.do('say', 'codex-測試', { group: GROUP }, `第 ${n} 則：${'測試輸出很長。'.repeat(12)}`)
  await expect(bubble(page, '第 3 則')).toHaveCount(1)
  const jump = main(page).getByRole('button', { name: '3 則新訊息' })
  await expect(jump).toBeVisible()
  expect(Math.abs((await place()) - before)).toBeLessThan(1)
  // Another look at the tab is no look at the messages.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  const unread = async () => (await mock.group(GROUP)).unread
  await expect.poll(unread).toBeGreaterThanOrEqual(3)
  expect(reads).toEqual([])
  // A step of another height moves nothing but itself.
  await onward(page).click()
  await expect(legend(page)).toBeInViewport({ ratio: 1 })
  await expect(jump).toBeVisible()
  expect(reads).toEqual([])

  await jump.click()
  await expect(bubble(page, '第 3 則')).toBeInViewport()
  await expect(jump).toHaveCount(0)
  await expect.poll(unread).toBe(0)
})

test('an untouched form does not hold the conversation', async ({ page, mock }) => {
  await askOne(mock, '測試伺服器用哪個 port？', { template: 'yes_no' })
  await visit(page, HERE)
  await expect(card(page)).toBeInViewport()
  await scroller(page).evaluate((box) => (box.scrollTop = box.scrollHeight))
  await expect.poll(async () => (await mock.group(GROUP)).unread).toBe(0)
  for (const n of [1, 2, 3]) await mock.do('say', 'codex-測試', { group: GROUP }, `第 ${n} 則：${'測試輸出很長。'.repeat(12)}`)
  await expect(bubble(page, '第 3 則')).toBeInViewport()
  await expect(main(page).getByRole('button', { name: /新訊息/ })).toHaveCount(0)
})

/* The conversation scrolls, never the pane around it: its header has the way back and to the details of the group. */
test.describe('with large text, or in a low window', () => {
  test.skip(({ viewport }) => viewport!.width !== 1440, 'each sets a window of its own')
  for (const [width, height, text] of [[390, 664, '200%'], [320, 568, '200%'], [640, 360, '100%'], [667, 331, '100%']] as const) {
    test.describe(`${width}x${height} at ${text}`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width, height })
        // From the first moment on, as in the browser of somebody who has it set.
        await page.addInitScript((size) => {
          new MutationObserver((_, observer) => {
            if (!document.documentElement) return
            document.documentElement.style.fontSize = size
            observer.disconnect()
          }).observe(document, { childList: true })
        }, text)
      })
      const head = async (page: Page) => Math.round((await main(page).locator('.pane-head').boundingBox())!.y)

      test('a form leaves the header where it is, and nothing lies over the question', async ({ page, mock }) => {
        await ask(mock)
        await visit(page, HERE)
        // From its first line: in the smallest window that is the name of the agent.
        await expect(main(page).getByRole('article').filter({ has: card(page) })).toBeInViewport()
        expect(await page.evaluate(() => document.documentElement.style.fontSize)).toBe(text)
        expect(await head(page)).toBe(0)
        // The newest message is the one on the screen: there is no newer one to go to.
        await expect(main(page).locator('.jump')).toHaveCount(0)
        // Whoever has moved the page down to its end, by hand or on the way to the button, still sees where the next step begins.
        for (const no of [2, 3]) {
          await rested(page)
          await main(page).evaluate((pane) => (pane.scrollTop = pane.scrollHeight))
          await onward(page).click()
          await expect(question(page, no)).toBeVisible()
          await expect(legend(page)).toBeFocused()
          expect((await legend(page).boundingBox())!.y).toBeGreaterThanOrEqual(0)
          await expect(legend(page)).toBeInViewport()
        }
      })

      test('so does a message opened from the search', async ({ page }) => {
        await visit(page, '/search?q=遷移對照表在')
        await main(page).getByRole('list', { name: '搜尋結果' }).getByRole('link').click()
        await expect(main(page).locator('.item.found')).toBeFocused()
        await expect(main(page).locator('.item.found')).toBeInViewport()
        expect(await head(page)).toBe(0)
      })
    })
  }
})

/* --- what is entered stays with the tab --- */

test('half filled, it goes along from the to-do to the conversation and back, and over a reload', async ({ page, mock }) => {
  const { id } = await ask(mock)
  await visit(page, '/todo')
  await walk(page, FILLED.slice(0, 1))
  await enter(page, { picked: ['QA'], own: '下班前' })
  const same = async () => {
    await expect(question(page, 2)).toBeVisible()
    await expect(card(page).getByRole('checkbox', { name: 'QA', exact: true })).toBeChecked()
    await expect(card(page).getByRole('checkbox', { checked: true })).toHaveCount(1)
    await expect(card(page).getByRole('textbox')).toHaveValue('下班前')
  }
  await main(page).getByRole('link', { name: '在對話中查看 claude-後端 的問題' }).click()
  await expect(page).toHaveURL(HERE)
  await same()
  await page.goBack()
  await expect(page).toHaveURL('/todo')
  await same()
  // A phone drops a tab that is out of sight; the person comes back to where they were.
  await page.reload()
  await same()
  await visit(page, HERE)
  await same()
  await back(page).click()
  await expect(card(page).getByRole('radio', { name: 'staging', exact: true })).toBeChecked()
  await walk(page, [{}, {}, FILLED[2]!, {}])
  await send(page).click()
  await expect(card(page)).toContainText('已在平台回答')
  expect((await answers(page, id))![1]).toEqual({ picked: ['QA'], own_words: '下班前' })

  await visit(page, '/todo')
  await expect(main(page)).toContainText('7 件事等你處理')
  await expect(card(page)).toHaveCount(0)
  await visit(page, HERE)
  await page.reload()
  await expect(card(page)).toContainText('已在平台回答')
  await expect(card(page).getByRole('alert')).toHaveCount(0)
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain('下班前')
})

test('what is half filled comes back after the session is renewed, and for nobody else', async ({ page, mock }) => {
  await ask(mock)
  await visit(page, HERE)
  await walk(page, FILLED.slice(0, 1))
  await enter(page, { own: '下班前' })
  const renewed = () => page.waitForRequest((request) => request.url().includes('/api/auth/microsoft/start?') && request.url().includes('silent=1'))
  let left = renewed()
  await mock.do('endSessions')
  await left
  await expect(question(page, 2)).toBeVisible()
  await expect(card(page).getByRole('textbox')).toHaveValue('下班前')

  await page.evaluate(() => sessionStorage.removeItem('anser.silent_tried'))
  await mock.set({ microsoft: { who: 'chen@example.com', error: '', alive: true } })
  left = renewed()
  await mock.do('endSessions')
  await left
  await expect(card(page)).toContainText('等 lin 回覆')
  await expect(card(page).getByRole('textbox')).toHaveCount(0)
  expect(await page.evaluate(() => JSON.stringify({ ...sessionStorage }))).not.toContain('下班前')
})

test('the language changes half way: the choices of the hub change their words, what is entered stays', async ({ page, mock }) => {
  const { id } = await ask(mock)
  await visit(page, HERE)
  await walk(page, FILLED.slice(0, 2))
  await enter(page, FILLED[2]!)
  const choose = async (name: '繁體中文' | 'English') => {
    await visit(page, '/me/profile')
    await chooseLanguage(page, name)
    await expect(page.locator('html')).toHaveAttribute('lang', name === 'English' ? 'en' : 'zh-Hant-TW')
    await visit(page, HERE)
  }
  await choose('English')
  const english = page.getByRole('group', { name: 'claude-後端’s question', exact: true })
  await expect(english.getByRole('group', { name: /^Question 3 of 4/ })).toBeVisible()
  await expect(english.getByRole('radio', { name: 'Disagree', exact: true })).toBeChecked()
  await expect(english.getByRole('textbox')).toHaveValue('先留到一月底，稽核還要看。')
  await english.getByRole('button', { name: 'Next' }).click()
  await english.getByRole('button', { name: 'Review answers' }).click()
  await english.getByRole('button', { name: 'Send answers' }).click()
  await expect(english).toContainText('Answered on the web')
  expect(await answers(page, id)).toEqual(ANSWERS)
  await choose('繁體中文')
  await expect(main(page).getByRole('article').filter({ hasText: `回答：${HEADING}` })).toContainText('不同意')
})

/* --- somebody or something else was faster --- */

const REPORTED: FormAnswer[] = [{ picked: ['production'], own_words: '先用就好' }, { picked: [], own_words: 'A 或 B 都可以' }, { picked: ['agree'], own_words: null }, { picked: [], own_words: null }]

for (const place of ['to-do', 'conversation'] as const) {
  test(`the terminal answers while the form is half filled (${place})`, async ({ page, mock, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const { id } = await ask(mock)
    await visit(page, place === 'to-do' ? '/todo' : HERE)
    await walk(page, FILLED.slice(0, 1))
    await enter(page, FILLED[1]!)
    await mock.do('settleFormInCli', id, REPORTED)
    const notice = card(page).getByRole('alert')
    await expect(notice).toContainText('這個問題剛剛已在 CLI 回答。你寫的內容沒有送出。')
    // Everything entered, as text to take along.
    for (const said of ['1. 先部署到哪一個環境？', 'staging', '2. 部署前要先通知誰？', 'QA、前端組', '下班前就要說']) await expect(notice).toContainText(said)
    await expect(notice).not.toContainText('orders_v1')
    await notice.getByRole('button', { name: /^複製/ }).click()
    await expect(notice.getByRole('button', { name: /^已複製/ })).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('1. 先部署到哪一個環境？\nstaging\n2. 部署前要先通知誰？\nQA、前端組\n下班前就要說')
    // What counts is open right below.
    await expect(card(page)).toContainText('claude-後端 回報的 CLI 回答')
    await expect(row(page, 1)).toContainText('production')
    await expect(row(page, 1)).toContainText('先用就好')
    await expect(row(page, 1)).not.toContainText('選項')
    // Words that name letters stand beside what the letters meant.
    await expect(row(page, 2)).toContainText('A 或 B 都可以')
    await expect(row(page, 2)).toContainText(/選項：A\) QA、B\) 前端組、C\) 客服、D\) 每一位/)
    await expect(row(page, 4)).toContainText('沒有回答')
    await expect(card(page).getByRole('radio')).toHaveCount(0)
    // Said once: the card says how it ended, so the line of the to-do does not.
    if (place === 'to-do') await expect(main(page).getByRole('region', { name: '等你回覆', exact: true }).getByRole('status')).toHaveCount(0)

    await notice.getByRole('button', { name: '知道了' }).click()
    await expect(notice).toHaveCount(0)
    if (place === 'conversation') {
      await expect(card(page)).toBeFocused()
      await page.reload()
    } else await visit(page, HERE)
    await expect(card(page)).toContainText('已在 CLI 回答')
    await expect(card(page).getByRole('alert')).toHaveCount(0)
    await expect(row(page, 1)).toBeVisible()
  })
}

/* The to-do reads how a question ended by itself: not from the conversation, which may stand far away from it. */
for (const [where, away] of [
  ['six hundred messages further on', async (page: Page, mock: Mock) => {
    await ask(mock)
    await mock.do('flood', 'codex-測試', GROUP, 600)
    await visit(page, '/todo')
  }],
  ['with the conversation left at a search hit', async (page: Page, mock: Mock) => {
    await mock.do('flood', 'codex-測試', GROUP, 60)
    await ask(mock)
    await visit(page, '/todo')
    await page.getByRole('navigation', { name: '主選單' }).getByRole('link', { name: '對話' }).click()
    await list(page).getByLabel('搜尋群組、agent 或訊息').fill('第 3 則舊訊息')
    await list(page).getByRole('button', { name: /^在訊息中搜尋/ }).click()
    await main(page).getByRole('list', { name: '搜尋結果' }).getByRole('link').click()
    await expect(main(page).locator('.item.found')).toBeFocused()
    await expect(main(page)).toContainText('這裡是較早的訊息，後面還有更新的。')
    // Not over a reload: what the page has loaded is what stands in the way.
    while (new URL(page.url()).pathname !== '/todo') await page.goBack()
  }],
] as const) {
  test(`the to-do says how a half-filled form ended, ${where}`, async ({ page, mock }) => {
    await away(page, mock)
    await walk(page, FILLED.slice(0, 1))
    const { items } = (await (await mock.get('/api/questions')).json()) as { items: QuestionOut[] }
    await mock.do('settleFormInCli', items.find((item) => item.text === HEADING)!.id, REPORTED)
    await expect(card(page).getByRole('alert')).toContainText('這個問題剛剛已在 CLI 回答。你寫的內容沒有送出。')
    await expect(card(page)).toContainText('claude-後端 回報的 CLI 回答')
    await expect(row(page, 1)).toContainText('先用就好')
  })
}

test('how it ended cannot be read: the to-do says that it ended, and makes nothing up', async ({ page, mock }) => {
  const { id } = await ask(mock)
  await visit(page, '/todo')
  await walk(page, FILLED.slice(0, 1))
  await page.route(`**/api/questions/${id}`, (route) => route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: '' } } }))
  await mock.do('settleFormInCli', id, REPORTED)
  const notice = card(page).getByRole('alert')
  await expect(notice).toContainText('這個問題已經結束了。你寫的內容沒有送出。')
  await expect(notice).toContainText('staging')
  await expect(card(page).locator('.tag')).toHaveText('已經結束')
  await expect(card(page)).not.toContainText('已停用')
  await notice.getByRole('button', { name: '知道了' }).click()
  await expect(card(page).getByRole('radio')).toHaveCount(0)
  await expect(card(page).locator('.tag')).toHaveText('已經結束')
})

test('a form nobody has begun just turns when the terminal answers', async ({ page, mock }) => {
  const { id } = await ask(mock)
  await visit(page, HERE)
  await card(page).getByRole('radio').first().focus()
  await mock.do('settleFormInCli', id, REPORTED)
  await expect(card(page)).toContainText('已在 CLI 回答')
  await expect(card(page).getByRole('alert')).toHaveCount(0)
  await expect(announced(page)).toHaveText('claude-後端 的問題：已在 CLI 回答')
  // The control that had the focus is gone: the card takes it, not the page.
  await expect(card(page)).toBeFocused()
})

test('an answer sent a moment too late is refused without a stream, and nothing is swallowed', async ({ page, mock }) => {
  await page.route('**/api/events', (route) => route.abort())
  const { id } = await ask(mock)
  await visit(page, HERE)
  await walk(page, FILLED)
  await mock.do('settleFormInCli', id, REPORTED)
  await send(page).click()
  const notice = card(page).getByRole('alert')
  await expect(notice).toContainText('這個問題已經結束了。你寫的內容沒有送出。')
  await expect(notice).toContainText('先留到一月底，稽核還要看。')
  await expect(row(page, 1)).toContainText('production')
  await expect(card(page)).toContainText('已在 CLI 回答')
})

for (const [how, end, said, state] of [
  ['expires', (mock: Mock, id: string) => mock.do('expireQuestion', id), '這個問題放太久，已經逾期。你寫的內容沒有送出。', '已逾期，沒有人回答'],
  ['is withdrawn', (mock: Mock, id: string) => mock.do('settleInCli', id, null), '它剛剛撤回了這個問題。你寫的內容沒有送出。', '已撤回'],
] as const) {
  test(`a half-filled form that ${how} says so and keeps what was entered`, async ({ page, mock }) => {
    const { id } = await ask(mock)
    await visit(page, HERE)
    await walk(page, FILLED.slice(0, 1))
    await end(mock, id)
    const notice = card(page).getByRole('alert')
    await expect(notice).toContainText(said)
    await expect(notice).toContainText('staging')
    await notice.getByRole('button', { name: '知道了' }).click()
    await expect(card(page)).toContainText(state)
    // Still readable, behind a line.
    await expect(row(page, 1)).toBeHidden()
    await disclosure(page, 'question.form.showQuestions').click()
    await expect(row(page, 1)).toContainText('A) staging、B) production')
  })
}

test('ended while the tab was gone: the notice and the entries stand there when it comes back', async ({ page, mock }) => {
  const { id } = await ask(mock)
  await visit(page, HERE)
  await walk(page, FILLED.slice(0, 1))
  await visit(page, '/me/profile')
  await mock.do('settleFormInCli', id, REPORTED)
  await visit(page, HERE)
  await expect(card(page).getByRole('alert')).toContainText('你寫的內容沒有送出。')
  await expect(card(page).getByRole('alert')).toContainText('staging')
})

test('of two tabs the first one to send counts, and the other keeps its own entries', async ({ page, mock, context }) => {
  const { id } = await ask(mock)
  await visit(page, HERE)
  const second = await context.newPage()
  await visit(second, HERE)
  await walk(page, FILLED)
  await walk(second, [{ picked: ['production'], own: '從第二個分頁' }])
  await send(page).click()
  await expect(card(page)).toContainText('已在平台回答')
  const notice = card(second).getByRole('alert')
  await expect(notice).toContainText('這個問題剛剛已在平台回答。你寫的內容沒有送出。')
  await expect(notice).toContainText('從第二個分頁')
  await expect(row(second, 1)).toContainText('staging')
  expect(await answers(page, id)).toEqual(ANSWERS)
  const { items } = (await (await page.request.get(`/api/groups/${API}/messages`)).json()) as { items: MessageOut[] }
  expect(items.filter((message) => message.kind === 'answer')).toHaveLength(1)
  await second.close()
})

test.describe('the answer arrived and its reply was lost', () => {
  /** Nothing says "not sent" about what the hub has. */
  const arrived = async (page: Page, name: string) => {
    await expect(card(page, name)).toContainText('已在平台回答')
    await expect(announced(page)).toHaveText(`已回覆 ${name}`)
    await expect(card(page, name).getByRole('alert')).toHaveCount(0)
  }

  test('the hint tells of it', async ({ page, mock }) => {
    const { id } = await ask(mock)
    await visit(page, HERE)
    await walk(page, FILLED)
    await mock.set({ loseReply: true })
    await send(page).click()
    await arrived(page, ASKER)
    expect(await answers(page, id)).toEqual(ANSWERS)
  })

  test('a second try finds it, without a stream', async ({ page, mock }) => {
    await page.route('**/api/events', (route) => route.abort())
    await ask(mock)
    await visit(page, HERE)
    await walk(page, FILLED)
    await mock.set({ loseReply: true })
    await send(page).click()
    await expect(card(page).getByRole('alert')).toHaveText(/\S/)
    await expect(row(page, 2)).toContainText('下班前就要說')
    await mock.set({ loseReply: false })
    await send(page).click()
    await arrived(page, ASKER)
  })

  test('the same for a plain question', async ({ page, mock }) => {
    await page.route('**/api/events', (route) => route.abort())
    await visit(page, HERE)
    const plain = card(page, 'codex-測試')
    await plain.locator('input').fill('擋下')
    await mock.set({ loseReply: true })
    const reply = plain.getByRole('button', { name: '回覆 codex-測試' })
    await reply.click()
    await expect(plain.getByRole('alert')).toHaveText(/\S/)
    await mock.set({ loseReply: false })
    await reply.click()
    await arrived(page, 'codex-測試')
    await expect(plain).toContainText('擋下')
  })
})

test('a send that fails or is too long keeps everything', async ({ page, mock }) => {
  const { id } = await ask(mock)
  await visit(page, HERE)
  await walk(page, FILLED)
  await mock.set({ down: true })
  await send(page).click()
  await expect(card(page).getByRole('alert')).toContainText('服務暫時無法使用')
  await expect(row(page, 3)).toContainText('先留到一月底，稽核還要看。')
  await mock.set({ down: false })
  await card(page).getByRole('button', { name: /^修改第 4 題/ }).click()
  // Each fits by itself; all together are over the 7,000 bytes of a form.
  await enter(page, { own: '字'.repeat(2400) })
  await onward(page).click()
  await send(page).click()
  await expect(card(page).getByRole('alert')).toHaveText('所有答案加起來太長了，所以沒有送出。請寫短一點。')
  await expect(row(page, 3)).toContainText('先留到一月底，稽核還要看。')
  expect((await stored(page, id)).status).toBe('open')
  await card(page).getByRole('button', { name: /^修改第 4 題/ }).click()
  await expect(card(page).getByRole('textbox')).toHaveValue('字'.repeat(2400))
  await enter(page, { own: '' })
  await onward(page).click()
  await send(page).click()
  await expect(card(page)).toContainText('已在平台回答')
  expect(await answers(page, id)).toEqual(ANSWERS)
})

test('what the page never sends is refused, and the form stays open; an ended one says that first', async ({ page, mock, isMobile, narrow }) => {
  test.skip(!!isMobile || narrow, 'no page is drawn: once is enough')
  const { id } = await ask(mock)
  const plain = await mock.do<'ask', { id: string }>('ask', ASKER, GROUP, '可以嗎？')
  const post = async (data: unknown, to = id) => {
    const response = await page.request.post(`/api/questions/${to}/answer`, { data, headers: { 'X-Anser': '1' } })
    if (response.ok()) return response.status()
    const { error } = (await response.json()) as { error: { code: string; field?: string; limit?: number; status?: string; answer?: string | null } }
    return [response.status(), error.code, error.field ?? error.status, error.limit ?? error.answer].filter((fact) => fact !== undefined)
  }
  const wrong = [422, 'INVALID_INPUT', 'answers']
  const but = (n: number, answer: Partial<FormAnswer>) => ({ answers: ANSWERS.with(n, { ...ANSWERS[n]!, ...answer }) })
  expect(await post(but(1, { picked: [], own_words: '  ' }))).toEqual(wrong)
  expect(await post({ answers: ANSWERS.slice(1) })).toEqual(wrong)
  expect(await post(but(1, { picked: ['QA', 'nowhere'] }))).toEqual(wrong)
  expect(await post(but(0, { picked: ['staging', 'production'] }))).toEqual(wrong)
  expect(await post({ answers: [{ picked: 'staging' }] })).toEqual(wrong)
  expect(await post({ text: 'staging' })).toEqual(wrong)
  expect(await post(ANSWERS)).toEqual([422, 'INVALID_INPUT', 'text'])
  expect(await post({ text: 'staging', answers: ANSWERS })).toEqual([422, 'INVALID_INPUT', 'text'])
  expect(await post({ answers: ANSWERS }, plain.id)).toEqual([422, 'INVALID_INPUT', 'text'])
  expect(await post(but(3, { own_words: 'x'.repeat(7001) }))).toEqual([422, 'TOO_LONG', 'answers', 7000])
  expect(await post(but(3, { own_words: `ak_2345abcd${'x'.repeat(43)}` }))).toEqual([422, 'SECRET_IN_MESSAGE'])
  expect((await stored(page, id)).status).toBe('open')
  expect(await post({ answers: ANSWERS })).toBe(204)
  expect(await post({ answers: [] })).toEqual([409, 'QUESTION_CLOSED', 'answered', null])
})

/* --- others, and afterwards --- */

test.describe('a colleague', () => {
  test.use({ me: 'chen@example.com' })
  test('reads the questions and their choices, and has nothing to answer with', async ({ page, mock }) => {
    const { id } = await ask(mock)
    await visit(page, HERE)
    await expect(card(page)).toContainText('等 lin 回覆')
    await expect(main(page).getByRole('article').filter({ has: card(page) })).toContainText('問 lin')
    await expect(row(page, 1)).toBeHidden()
    await expect(card(page)).not.toContainText('這是一個 agent')
    const more = disclosure(page, 'question.form.showQuestions')
    expect((await more.boundingBox())!.height).toBeGreaterThanOrEqual(43.9)
    await more.click()
    await expect(row(page, 1)).toContainText('A) staging、B) production')
    await expect(row(page, 3)).toContainText('A) 同意、B) 不同意')
    for (const role of ['radio', 'checkbox', 'textbox', 'button'] as const) await expect(card(page).getByRole(role)).toHaveCount(0)
    const refused = await page.request.post(`/api/questions/${id}/answer`, { data: { answers: ANSWERS }, headers: { 'X-Anser': '1' } })
    expect(refused.status()).toBe(404)
    expect((await stored(page, id)).status).toBe('open')
  })
})

test('the search shows an answered form in the words of the page, and the list says what was answered', async ({ page, mock }) => {
  const { id } = await ask(mock)
  await mock.do('answer', (await mock.user('lin@example.com')).id, id, ANSWERS)
  await visit(page, '/chats')
  await expect(list(page).getByRole('link', { name: /^API v2 遷移/ })).toContainText(`回答了「${HEADING}」`)
  await visit(page, '/search?q=稽核')
  await expect(main(page)).toContainText('不同意')
  await expect(main(page)).toContainText('先留到一月底，稽核還要看。')
  await expect(main(page)).not.toContainText('disagree')
  // A word of the second question finds the one that asks.
  await visit(page, '/search?q=舊版後台')
  await expect(main(page)).toContainText('部署前要先通知誰？')
})

test('the search finds an answer from the terminal at its question, and shows it there', async ({ page, mock }) => {
  const { id } = await ask(mock)
  await mock.do('settleFormInCli', id, REPORTED)
  const plain = await mock.do<'ask', { id: string }>('ask', 'codex-測試', GROUP, '測試伺服器用哪個 port？')
  await mock.do('settleInCli', plain.id, '8443 behind the proxy')
  const hits = main(page).getByRole('list', { name: '搜尋結果' }).getByRole('listitem')
  await visit(page, '/search?q=8443')
  await expect(hits).toHaveCount(1)
  await expect(hits).toContainText('測試伺服器用哪個 port？ codex-測試 回報的 CLI 回答 8443 behind the proxy')
  await expect(hits.locator('mark')).toHaveText('8443')
  await visit(page, '/search?q=先用就好')
  await expect(hits).toHaveCount(1)
  await expect(hits.locator('mark')).toHaveText('先用就好')
  // The hub's own choice by the word on the screen.
  await visit(page, '/search?q=同意&kind=question')
  await expect(hits).toHaveCount(1)
  await expect(hits.locator('mark')).toHaveText('同意')
})

/* --- a real phone --- */

test('on a phone the way on is in the window after every step, or a hand\'s breadth below it', async ({ page, mock, phone, isMobile }) => {
  test.skip(!phone || page.viewportSize()!.width < 360, 'measured at the 390 x 664 of a phone')
  expect(isMobile).toBe(true)
  await ask(mock)
  await visit(page, '/todo')
  await main(page).getByRole('link', { name: '在對話中查看 claude-後端 的問題' }).tap()
  await card(page).getByText('staging', { exact: true }).tap()
  await expect(card(page).getByRole('radio', { name: 'staging', exact: true })).toBeChecked()
  /** How far the main button ends below the window. */
  const beyond = async () => {
    const [button, box] = [(await onward(page).boundingBox())!, (await scroller(page).boundingBox())!]
    return button.y + button.height - (box.y + box.height)
  }
  const over: number[] = []
  for (const no of [2, 3, 4]) {
    await onward(page).tap()
    await expect(question(page, no)).toBeVisible()
    over.push(await beyond())
    if (no === 2) await card(page).getByText('QA', { exact: true }).tap()
    if (no === 3) await card(page).getByText('同意', { exact: true }).tap()
  }
  expect(over.map((px, n) => px <= (n ? 0 : 60)), `below the window: ${over.map(Math.round).join(', ')} px`).toEqual([true, true, true])

  // The keyboard takes 300 px: the field in use stays in view.
  const field = card(page).getByRole('textbox')
  await field.tap()
  await page.setViewportSize({ width: 390, height: 364 })
  await page.keyboard.type('週五下午')
  await expect(field).toBeInViewport({ ratio: 0.9 })
  await page.setViewportSize({ width: 390, height: 664 })

  // The arrow of the header leads back to the to-do, where the form is as it was.
  await main(page).getByRole('button', { name: /^返回/ }).tap()
  await expect(page).toHaveURL('/todo')
  await expect(question(page, 4)).toBeVisible()
  await expect(card(page).getByRole('textbox')).toHaveValue('週五下午')
  await onward(page).tap()
  await send(page).tap()
  await expect(main(page).getByRole('status').filter({ hasText: '已回覆 claude-後端。' })).toBeVisible()
})
