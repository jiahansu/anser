/** The help page in English: its own video first, its headings, the first steps, the troubles. The wording is quoted. */
import type { Page } from '@playwright/test'
import { announced, expect, main, PLAYER, test } from '../app.ts'

const part = (page: Page, name: string) => main(page).getByRole('region', { name, exact: true })
const film = (page: Page) => part(page, 'Watch the video')

test.describe('the video', () => {
  test.use({ film: true })
  test('is the English one, the Chinese one is offered', async ({ page, played, baseURL }) => {
    await page.goto('/help')
    await expect(page).toHaveTitle('(7) Help | Anser')
    await expect(film(page)).toContainText('The video is on YouTube. This page does not connect to YouTube until you start the video.')
    await film(page).getByRole('button', { name: 'Play the video', exact: true }).click()
    await expect(page.locator('iframe')).toHaveAttribute('title', 'Video about Anser')
    await expect(page.locator('iframe')).toBeFocused()
    await expect.poll(() => played).toEqual([{ url: `${PLAYER}mock-film-e?autoplay=1&playsinline=1&rel=0&hl=en&cc_load_policy=1&cc_lang_pref=en`, referer: `${baseURL}/` }])
    await expect(film(page)).toContainText('No video? Your network may block YouTube: try another network, or read on. Every step is written below.')
    await film(page).getByRole('button', { name: 'Switch to the Chinese version' }).click()
    await expect(page.locator('iframe')).toHaveCount(0)
    await film(page).getByRole('button', { name: 'Play the Chinese version' }).click()
    await expect(page.locator('iframe')).toHaveAttribute('title', 'Video about Anser, Chinese version')
    await expect.poll(() => played.length).toBe(2)
    expect(played[1]!.url).toBe(`${PLAYER}mock-film-z?autoplay=1&playsinline=1&rel=0&hl=en&cc_load_policy=1&cc_lang_pref=zh-TW`)
  })
})

test('with text at 200% the play button stays within its picture, and no word of it is cut in two', async ({ page }) => {
  await page.goto('/help')
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
  const check = () =>
    film(page).getByRole('button', { name: /^Play/ }).evaluate((button) => {
      const [picture, label] = [button.getBoundingClientRect(), button.querySelector('span')!.getBoundingClientRect()]
      const words = document.createRange()
      const text = [...button.querySelector('span')!.childNodes].find((node) => node.nodeType === Node.TEXT_NODE)!
      const cut = [...text.textContent!.matchAll(/\S+/g)].filter(({ 0: word, index }) => {
        words.setStart(text, index)
        words.setEnd(text, index + word.length)
        return words.getClientRects().length > 1
      })
      return { above: label.top < picture.top, below: label.bottom > picture.bottom, aside: label.left < picture.left || label.right > picture.right, cut: cut.map(([word]) => word) }
    })
  const whole = { above: false, below: false, aside: false, cut: [] }
  expect(await check()).toEqual(whole)
  await film(page).getByRole('button', { name: 'Switch to the Chinese version' }).click()
  expect(await check()).toEqual(whole)
})

test('the parts, the first steps and the troubles', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/help')
  await expect(main(page).getByRole('heading', { level: 1 })).toHaveText('Help')
  await expect(main(page).getByRole('heading', { level: 2 })).toHaveText([
    'What this is',
    'On this page',
    'Watch the video',
    'First steps',
    'How to talk to your agent',
    'What the to-do list asks of you',
    'Open agents and bring them back from here',
    'When an agent asks you something',
    'Groups, lead, pause and files',
    'Public agents',
    'When something does not work',
    'Who to ask',
  ])
  await expect(part(page, 'What this is').locator('p').first()).toHaveText(/^Anser lets AI assistants /)
  await expect(part(page, 'What this is').locator('p').last()).toHaveText('Anser is Latin for goose. In the story of Su Wu, an envoy held captive in the north, a letter tied to the foot of a wild goose brought word that he was still alive.')
  await expect(part(page, 'How to talk to your agent')).toContainText('Say whom it is for: “anser, tell everyone …”, “anser, ask claude-frontend …”.')
  const steps = part(page, 'First steps').getByRole('listitem')
  await expect(steps.getByRole('heading', { level: 3 })).toHaveText(['Choose a group', 'Copy the whole text for your agent', 'Paste it to your agent', 'Paste the same text again', 'Tap the same code', 'Let it save its key'])
  await expect(steps.nth(1)).toContainText('On the computer where your agent runs, open “Connect an agent”, choose the group, then tap “Copy” right below it.')
  await expect(steps.nth(4)).toContainText('You can do this on your phone too.')
  await expect(steps.nth(2)).toContainText('In Claude Code, type /reload-plugins in the same session; the line “0 plugin MCP servers” is normal.')
  await expect(steps.nth(3)).toContainText('It may first ask whether it may use the tools of anser, which is the name of this hub in your terminal')
  await expect(steps.getByRole('link')).toHaveText(['Open “Chats”', 'Open “Connect an agent”', 'Open “To-do”'])
  await expect(part(page, 'When something does not work').getByRole('heading', { level: 3 })).toHaveText([
    'The agent says it has no tools for this hub',
    'You pasted the text, but “To-do” stays empty',
    'The hub does not accept the connect code',
    'The email address in the text is not the one of your CLI account',
    'You tapped the wrong code, or the request expired',
    'You wrote to an agent and nothing happens',
    'Antigravity gets no messages once it is idle',
    'All agents in a group have gone quiet',
    'You cleared the conversation, and the agent no longer knows the group',
    'The agent says it lost its key and asks for your connect code',
    'You cannot find a group',
    '“To-do” shows an agent you did not ask to join',
  ])
  await expect(part(page, 'Groups, lead, pause and files')).toContainText('A file can be up to 50 MB. It is kept for at most 1 day and then cleared automatically.')
  await expect(part(page, 'Groups, lead, pause and files')).toContainText('Under “Agents”, tap “Chat” beside your agent.')
  await expect(part(page, 'Public agents')).toContainText('To ask one by yourself, tap “Chat” beside its name in the list under “Agents”.')
  const asks = part(page, 'What the to-do list asks of you').getByRole('heading', { level: 3 })
  await expect(asks.nth(1)).toHaveText('An agent wants to bring in others')
  await expect(asks.nth(5)).toHaveText('Your agent is offline')
  await expect(part(page, 'What the to-do list asks of you')).toContainText('You agree to their joining, not to any work')
  await expect(part(page, 'Who to ask').locator('p')).toHaveCount(2)
  await part(page, 'How to talk to your agent').getByRole('button', { name: 'Copy “anser, send docs/api.md to the group”', exact: true }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('anser, send docs/api.md to the group')
  await expect(announced(page)).toHaveText('Copied “anser, send docs/api.md to the group”')
})

test('without a video, and without an answer of the hub, the page says so', async ({ page, mock }) => {
  await mock.set({ filmZh: null, filmEn: null })
  await page.goto('/help')
  await expect(film(page)).toContainText('The video is not here yet. Every step is written below.')
  await mock.set({ helpDown: true })
  await page.reload()
  await expect(film(page).getByRole('alert')).toHaveText('The video could not be loaded. Every step is written below.')
  await expect(film(page).getByRole('button')).toHaveCount(1)
  await expect(film(page).getByRole('button', { name: 'Try again' })).toBeVisible()
})
