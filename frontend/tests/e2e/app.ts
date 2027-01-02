import AxeBuilder from '@axe-core/playwright'
import { test as base, expect, type APIRequestContext, type BrowserContext, type Locator, type Page, type Request } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { createI18n } from 'vue-i18n'
import type { AgentOut, GroupOut, UserOut } from '../../src/api/types.ts'
import { LANGUAGES, LOCALES, match, SOURCE, type AppLocale } from '../../src/i18n/languages.ts'
import type { MessageKey } from '../../src/i18n/schema.ts'
import { parse, plain } from '../../src/lib/markdown.ts'
import type { World } from '../../mock/world.ts'
import { uneven } from './buttons.ts'

/* --- the languages --- */

export type Lang = AppLocale
/** The app's own catalogues, read as files and worded by vue-i18n as the page does it. */
function catalogue(lang: Lang): Record<string, unknown> {
  const dir = new URL(`../../src/locales/${lang}/`, import.meta.url)
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'))
  return Object.assign({}, ...files.map((name) => JSON.parse(readFileSync(new URL(name, dir), 'utf8')) as Record<string, unknown>))
}
const texts = createI18n({
  legacy: false,
  locale: SOURCE,
  fallbackLocale: false,
  missingWarn: false,
  fallbackWarn: false,
  messages: Object.fromEntries(LOCALES.map((lang) => [lang, catalogue(lang)])) as never,
  missing: (_, key) => {
    throw new Error(`tr: the catalogues have no '${key}'`)
  },
}).global as unknown as { locale: { value: Lang }; t: (key: string, named: Record<string, unknown>) => string }
/** Of the test that runs now: set by the fixture `lang`. A worker runs one test at a time. */
let language: Lang = SOURCE

/** A text of the catalogues in a given language. */
export function trIn(lang: Lang, key: MessageKey, named: Record<string, unknown> = {}): string {
  texts.locale.value = lang
  return texts.t(key, named)
}
/** A text of the catalogues in the language of the test's browser: to find an element by, where a step only has to
    bring a screen about. A test that is about a wording quotes it instead. */
export const tr = (key: MessageKey, named: Record<string, unknown> = {}): string => trIn(language, key, named)
/** The "⋯" of one entry of a list. */
export const more = (page: Page, entry: string) => page.getByRole('button', { name: tr('common.action.more', { name: entry }), exact: true })
/** What it holds, open or not. */
export const offered = (page: Page, entry: string) =>
  page.locator('.more').filter({ has: more(page, entry) }).locator('[role=menuitem]').evaluateAll((items) => items.map((item) => item.ariaLabel))
/** Chooses from it: `item` is the whole name, with the entry in it. */
export async function choose(page: Page, entry: string, item: string): Promise<void> {
  await more(page, entry).click()
  await page.getByRole('menuitem', { name: item, exact: true }).click()
}

/** What the API sent to a page, for `checkScreen`: data may stand on a screen in whatever writing it came. */
const sent = new WeakMap<Page, { data: Set<string>; reading: Promise<void>[] }>()
const HAN = /[\u3400-\u9FFF\uF900-\uFAFF]/
function collect(value: unknown, into: Set<string>): void {
  if (typeof value === 'string') {
    // As it came, and as a line without its marks shows it.
    if (HAN.test(value)) into.add(value).add(plain(parse(value)))
  } else if (Array.isArray(value)) {
    for (const item of value) collect(item, into)
  } else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) collect(child, into)
  }
}

type Methods = { [K in keyof World]: World[K] extends (...args: never[]) => unknown ? K : never }[keyof World]

/** Plays the server's side and the agents' side of this test's own World. */
export class Mock {
  readonly world = randomUUID()
  readonly #context: BrowserContext
  readonly #request: APIRequestContext
  constructor(context: BrowserContext) {
    this.#context = context
    this.#request = context.request
  }
  /** Lets another browser into the same World. */
  async enter(context: BrowserContext, url: string): Promise<void> {
    await context.addCookies([{ name: 'mock_world', value: this.world, url }])
  }
  async #post<T>(path: string, data: unknown): Promise<T> {
    const response = await this.#request.post(path, { data, headers: { 'X-Anser': '1' } })
    expect(response.ok(), `${path}: ${response.status()}`).toBe(true)
    const text = await response.text()
    return (text ? JSON.parse(text) : null) as T
  }
  get = (path: string) => this.#request.get(path)
  fresh = (data: Record<string, unknown> = {}) => this.#post('/__mock/new', data)
  set = (fields: Record<string, unknown>) => this.#post('/__mock/set', fields)
  do<K extends Methods, T = unknown>(method: K, ...args: unknown[]): Promise<T> {
    return this.#post<T>('/__mock/do', { method, args })
  }
  signIn = (email = 'lin@example.com', context = this.#context) =>
    context.request.post('/api/auth/dev', { data: { email }, headers: { 'X-Anser': '1' } }).then((response) => expect(response.ok()).toBe(true))
  async #item<T extends { name: string }>(path: string, name: string): Promise<T> {
    const { items } = (await (await this.#request.get(path)).json()) as { items: T[] }
    return items.find((item) => item.name === name)!
  }
  group = (name: string) => this.#item<GroupOut>('/api/groups', name)
  agent = (name: string) => this.#item<AgentOut>('/api/agents', name)
  async user(email: string): Promise<UserOut> {
    const { items } = (await (await this.#request.get('/api/admin/users')).json()) as { items: UserOut[] }
    return items.find((item) => item.email === email)!
  }
}

export const API = 'g-7qk2m9xd4tfa'

/** YouTube's player: the one other host the page may ask, and only after a press on play. */
export const PLAYER = 'https://www.youtube-nocookie.com/embed/'
/** One request to it. */
export interface Played {
  url: string
  referer: string | null
}
/** Answers in its place: nothing of a test leaves this machine (`playwright.config.ts` also takes every name away). Like
    YouTube it refuses a site that does not say who it is. `lang` and a title: axe looks into frames. */
async function filmStandIn(page: Page, site: string, played: Played[], problems: string[]): Promise<void> {
  await page.route(`${PLAYER}**`, async (route) => {
    const [url, referer] = [route.request().url(), await route.request().headerValue('referer')]
    played.push({ url, referer })
    if (referer !== `${site}/`) problems.push(`the player was told "${referer}", not the site's address alone: YouTube answers with error 153, or learns the page`)
    const says = referer ? 'Stand-in for the player of YouTube' : 'Error 153'
    await route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><title>film</title><body style="margin:0;height:100vh;display:grid;place-items:center;background:#111;color:#fff;font:1rem sans-serif"><p>${says}</p></body></html>`,
    })
  })
}

interface Fixtures {
  mock: Mock
  me: string | null
  seed: string
  narrow: boolean
  phone: boolean
  lang: Lang
  film: boolean
  played: Played[]
}
export const test = base.extend<Fixtures>({
  /** The language the page takes from this browser. */
  lang: [
    async ({ locale }, use) => {
      language = match(locale ?? '') ?? 'en'
      await use(language)
    },
    { auto: true },
  ],
  /** Who is signed in when the test starts; null for nobody. */
  me: ['lin@example.com', { option: true }],
  seed: ['full', { option: true }],
  /** The test plays a video: the player is answered by a stand-in. Without this a request to it fails the test. */
  film: [false, { option: true }],
  /** What was asked of the player. */
  played: async ({}, use) => use([]),
  /** One pane at a time. */
  phone: async ({ viewport }, use) => use(viewport!.width < 760),
  /** The info pane replaces the conversation. */
  narrow: async ({ viewport }, use) => use(viewport!.width < 1180),
  mock: [
    async ({ context, baseURL, me, seed }, use) => {
      const mock = new Mock(context)
      await mock.enter(context, baseURL!)
      await mock.fresh({ seed })
      if (me) await mock.signIn(me)
      await use(mock)
    },
    { auto: true },
  ],
  page: async ({ page, baseURL, film, played, browserName }, use) => {
    const problems: string[] = []
    if (film) await filmStandIn(page, baseURL!, played, problems)
    page.on('pageerror', (error) => {
      // WebKit reports it when an observer changes a size it watches; the rest is delivered with the next frame.
      if (browserName === 'webkit' && error.message === 'ResizeObserver loop completed with undelivered notifications.') return
      // And when a page is left while Ionic still fetches its helpers. A script that is really missing is told below.
      if (browserName === 'webkit' && error.message.endsWith('Importing a module script failed.')) return
      problems.push(String(error.stack ?? error))
    })
    const script = (request: Request) => new URL(request.url()).pathname.startsWith('/assets/') && request.url().endsWith('.js')
    page.on('response', (response) => void (script(response.request()) && !response.ok() && response.status() !== 304 && problems.push(`script: ${response.status()} ${response.url()}`)))
    page.on('requestfailed', (request) => {
      const why = request.failure()?.errorText ?? ''
      if (script(request) && !/cancelled|ERR_ABORTED/.test(why)) problems.push(`script: ${why} ${request.url()}`)
    })
    page.on('console', (message) => {
      // Failed requests are part of some tests; WebKit does not know a word of the viewport that it can do without;
      // everything else (Vue warnings, the CSP) is a defect.
      if (['error', 'warning'].includes(message.type()) && !/^(Failed to load resource|Viewport argument key "interactive-widget" not recognized)/.test(message.text())) problems.push(message.text())
    })
    page.on('request', (request) => {
      if (film && request.url().startsWith(PLAYER)) return
      if (!/^(data|blob):/.test(request.url()) && !request.url().startsWith(baseURL!)) problems.push(`outside request: ${request.url()}`)
    })
    const store = { data: new Set<string>(), reading: [] as Promise<void>[] }
    sent.set(page, store)
    page.on('response', (response) => {
      if (!response.url().includes('/api/') || !(response.headers()['content-type'] ?? '').includes('json')) return
      // A body that is gone with its page has nothing to tell.
      store.reading.push(response.json().then((body: unknown) => collect(body, store.data), () => {}))
    })
    await use(page)
    expect(problems).toEqual([])
  },
})
export { expect }

/** What the page copies can be read back. WebKit knows no such permission: a stand-in there. */
export async function openClipboard(context: BrowserContext, browserName: string): Promise<void> {
  if (browserName !== 'webkit') return context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await context.addInitScript(() => {
    let kept = ''
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => void (kept = text), readText: async () => kept } })
  })
}

export const list = (page: Page) => page.locator('.pane.list')
export const main = (page: Page) => page.locator('main')
export const info = (page: Page) => page.locator('.pane.info')
export const bubble = (page: Page, text: string | RegExp): Locator => main(page).locator('article').filter({ hasText: text })
/** `name`: the form's name where the page is not in zh-TW. */
export const composer = (page: Page, name = '傳送訊息') => page.getByRole('form', { name })
/** Ionic keeps the dialog role on a shadow-DOM wrapper; its content is slotted, so it is found through the host. */
export const dialog = (page: Page) => page.locator('ion-modal:visible')
/** chen's id, once this group is public: in a private one only its owner changes anything. */
export async function colleague(mock: Mock, name = 'API v2 遷移'): Promise<string> {
  await mock.do('open', name)
  return (await mock.do<'userByEmail', { id: string }>('userByEmail', 'chen@example.com')).id
}
/** What can be done with a message, opened as a hand does it: the right mouse button, or a finger that stays where it is. */
export async function messageMenu(page: Page, message: Locator, phone: boolean): Promise<Locator> {
  const [menu, on] = [page.locator('.message-menu'), message.locator('time').last()]
  await on.scrollIntoViewIfNeeded()
  if (phone) {
    const box = (await on.boundingBox())!
    const finger = { pointerType: 'touch', isPrimary: true, clientX: box.x + 4, clientY: box.y + 4 }
    await on.dispatchEvent('pointerdown', finger)
    await expect(menu).toBeVisible()
    await on.dispatchEvent('pointerup', finger)
  } else await on.click({ button: 'right' })
  await expect(menu).toBeVisible()
  return menu
}
export const announced = (page: Page) => page.locator('[aria-live=polite]').last()

/** `link`: the name of the link to the info pane where the page is not in zh-TW. */
export async function openInfo(page: Page, narrow: boolean, link: string | RegExp = /^查看/): Promise<Locator> {
  if (narrow) await main(page).getByRole('link', { name: link }).click()
  await expect(info(page)).toBeVisible()
  return info(page)
}

/** Ionic fades dialogs in; colours are only final afterwards. `title`: also waits for that heading. */
export async function opened(page: Page, title?: string | RegExp): Promise<void> {
  await expect(dialog(page).getByRole('heading', title === undefined ? {} : { name: title })).toBeVisible()
  await page.waitForFunction(() => {
    const parts = document.querySelector('ion-modal:not(.overlay-hidden)')?.shadowRoot
    return parts && parts.getAnimations().every((animation) => animation.playState !== 'running') && getComputedStyle(parts.querySelector('.modal-wrapper')!).opacity === '1'
  })
}

const LOADING = new RegExp(LOCALES.map((lang) => trIn(lang, 'common.loading').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'))
/** Loaded: in any language, so that a part of the page that is not moved to the catalogues yet is waited for too.
    `boot`: the start-up card is the screen that is meant; else it is waited out, or it would be measured for the screen. */
export async function settled(page: Page, { boot = false } = {}): Promise<void> {
  await page.waitForLoadState('load')
  await expect(page.locator('#app > *')).not.toHaveCount(0)
  if (!boot) await expect(page.locator('main.boot')).toHaveCount(0)
  await expect(page.getByText(LOADING).locator('visible=true')).toHaveCount(0)
  await page.evaluate(() => document.fonts.ready)
}

/** No hint of the server reaches the page: what changes elsewhere it learns only by asking. Before it is opened. */
export const deaf = (page: Page) => page.route('**/api/events*', (route) => route.abort())
/** Has read all that it asks for by itself at the start, some of it twice: a deaf page then stays as it is, on a slow machine too. */
export const atRest = (page: Page) => page.waitForLoadState('networkidle')

/** The page's own clock stands from here on, also when it is loaded again: what a page tries again by itself after some seconds it
    tries when the test moves `page.clock`, and never, on a slow machine, before the test has pressed the button for it. */
export async function stopClock(page: Page): Promise<void> {
  await page.clock.install()
  // Ahead by more than a slow machine needs to get here: a clock does not go back.
  await page.clock.pauseAt(Date.now() + 60_000)
}

/** The button that opens the list of the languages, whatever language the page is in. */
export const languageButton = (page: Page) => main(page).locator('.language > [aria-haspopup=menu]')
export async function chooseLanguage(page: Page, name: string): Promise<void> {
  await languageButton(page).click()
  await page.getByRole('menuitemradio', { name }).click()
}

/** From now on the server has another page than the one that is open. Opened itself, it is the same again. */
export const updated = (page: Page) =>
  page.route('**/', async (route) => {
    if (route.request().isNavigationRequest()) return route.fallback()
    const answer = await route.fetch()
    await route.fulfill({ response: answer, body: (await answer.text()).replace(/(<script type="module"[^>]*src=")[^"]+/, '$1/assets/index-another.js') })
  })

/** WCAG 2.2 AA by axe, plus what axe does not measure: sideways scrolling, 44 px targets, a select that cuts its choice,
    the same at 200% text, the language the page declares, and in every language but zh-TW, which the scene is in, that no
    text of ours is left in another one. `typed`: Chinese that the test itself put on the screen. */
export async function checkScreen(page: Page, typed: string[] = []): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(violations.map(({ id, help, nodes }) => ({ id, help, nodes: nodes.map((node) => `${node.target.join(' ')} ${node.failureSummary}`) }))).toEqual([])
  expect(await page.evaluate(() => document.documentElement.lang)).toBe(LANGUAGES[language].html)
  expect(await page.evaluate(measure, true)).toEqual([])
  expect(await page.evaluate(uneven)).toEqual([])
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  expect(await page.evaluate(measure, false)).toEqual([])
  expect(await page.evaluate(uneven), 'at 200% text').toEqual([])
  await page.evaluate(() => (document.documentElement.style.fontSize = ''))
  if (language !== SOURCE) expect(await untranslated(page, typed)).toEqual([])
}

/** Characters used in Traditional writing only. */
const TRADITIONAL = (JSON.parse(readFileSync(new URL('../../scripts/writing.json', import.meta.url), 'utf8')) as { traditional: string }).traditional

/** What no text of ours holds in the page's language (Chinese in English; a Traditional character in Simplified) and is
    neither data nor a language's own name: a text that was not moved, or not translated.
    The scene is Chinese on purpose (a Taipei team's groups under an English page), so data is told apart by where it
    came from: a run of Chinese characters that stands in some answer of the API, or that the test typed. */
export async function untranslated(page: Page, typed: string[], lang: Lang = language): Promise<string[]> {
  const store = sent.get(page)!
  await Promise.all(store.reading)
  const known = [...store.data, ...typed, ...LOCALES.map((item) => trIn('en', `language.name.${item}`))].join('\n')
  return page.evaluate(([data, foreign]) => {
    const found = new Set<string>()
    const check = (text: string, where: string) => {
      for (const run of text.match(/[\u3400-\u9FFF\uF900-\uFAFF]+/g) ?? [])
        if (new RegExp(foreign).test(run) && !data.includes(run)) found.add(`Chinese text that is no data (${where}): ${text.replace(/\s+/g, ' ').trim().slice(0, 80)}`)
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement
      if (!parent || parent.closest('script, style, noscript') || !parent.getClientRects().length) continue
      check(node.textContent ?? '', 'text')
    }
    for (const el of document.querySelectorAll('[aria-label], [aria-description], [title], [placeholder], [alt]'))
      for (const name of ['aria-label', 'aria-description', 'title', 'placeholder', 'alt']) check(el.getAttribute(name) ?? '', name)
    return [...found]
  }, [known, lang === 'zh-CN' ? `[${TRADITIONAL}]` : '.'] as const)
}

function measure(targets: boolean): string[] {
  const found: string[] = []
  const name = (el: Element) => `${el.tagName.toLowerCase()}.${el.className} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}"`
  const shown = (el: Element) => el.checkVisibility() && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'
  const width = document.documentElement.clientWidth
  for (const el of document.querySelectorAll('.app, .pane, .pane-body, .card, .dialog-body, .composer, .scroller, .bubble, .message-text, .said')) {
    // A deliberately hidden label adds nothing to the scroll width of a box that does not clip.
    // The tint of a code at the end of a full line stands 8 px over the text at most.
    if (shown(el) && el.scrollWidth > el.clientWidth + (el.matches('.message-text, .said') ? 8 : 1)) found.push(`scrolls sideways (${el.scrollWidth} > ${el.clientWidth}): ${name(el)}`)
  }
  for (const el of document.querySelectorAll('button, a, input, select, textarea, strong, h1, h2, h3, label, p, time')) {
    // What scrolls in a message of its own accord may leave the window; an address in the middle of a text has the height of its line.
    if (!shown(el) || el.closest('.sr-only, .skip, .message-text :is(pre, .table)')) continue
    const box = el.getBoundingClientRect()
    if (box.right > width + 1 || box.left < -1) found.push(`outside the window (${Math.round(box.left)} to ${Math.round(box.right)}): ${name(el)}`)
    if (!targets || !el.matches('button, a:not(.message-text a), input, select, textarea')) continue
    const target = (el.matches('input[type=checkbox], input[type=radio]') ? (el.closest('label') ?? el) : el).getBoundingClientRect()
    if (target.width && (target.width < 43.9 || target.height < 43.9)) found.push(`target ${Math.round(target.width)}x${Math.round(target.height)}: ${name(el)}`)
  }
  // A closed select ends a choice it has no room for in an ellipsis and overflows nothing: two choices then read the same.
  for (const el of targets ? document.querySelectorAll('select') : []) {
    if (!shown(el)) continue
    const style = getComputedStyle(el)
    const ruler = document.createElement('span')
    ruler.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${style.font};letter-spacing:${style.letterSpacing}`
    ruler.textContent = el.selectedOptions[0]?.text ?? ''
    document.body.append(ruler)
    const [needs, room] = [ruler.getBoundingClientRect().width, el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)]
    ruler.remove()
    if (needs > room + 0.5) found.push(`select cuts its choice (${Math.round(needs)} > ${Math.round(room)}): "${ruler.textContent}"`)
  }
  // Speech input goes by what is seen: a control named otherwise must still hold its visible text, unbroken.
  const plain = (text: string) => text.replace(/\s+/g, ' ').trim()
  for (const el of targets ? document.querySelectorAll<HTMLElement>('button[aria-label], a[aria-label]') : []) {
    const [seen, label] = [plain(el.innerText), plain(el.getAttribute('aria-label')!)]
    if (shown(el) && seen && !label.includes(seen)) found.push(`named "${label}" but shows "${seen}": ${name(el)}`)
  }
  return found
}
