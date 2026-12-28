/**
 * The UI languages (doc/architecture.md section 15; the list: `languages.ts`): the vue-i18n instance, which language a
 * visit gets, and `t()`, the only way to a text a person reads or hears. Texts: `../locales/<language>/<namespace>.json`,
 * compiled when the app is built; nothing is compiled in the browser.
 */
import { computed } from 'vue'
import { createI18n } from 'vue-i18n'
import { catalogues } from './catalogues.ts'
import { LANGUAGES, LOCALES, match, SOURCE, type AppLocale, type Film } from './languages.ts'
import type { MessageKey } from './schema.ts'

export { LANGUAGES, LOCALES }
export type { AppLocale, Film, MessageKey }

const STORED = 'yanshu.locale'

// `<false>`: Composition mode, and no type derived from the messages here: `schema.ts` has the keys.
export const i18n = createI18n<false>({
  legacy: false,
  globalInjection: false,
  locale: SOURCE,
  // No fallback between the languages: a text that is missing is a defect, and it shows.
  fallbackLocale: false,
  missingWarn: false,
  fallbackWarn: false,
  messages: catalogues as never,
  missing: (_, key) => {
    // Not the handler's own argument: for `zh-TW` it is asked about `zh`, the language without its region.
    const problem = `i18n: "${key}" has no ${i18n.global.locale.value} text`
    // A unit test fails where it asked; the browser tests fail on any console error.
    if (import.meta.env.MODE === 'test') throw new Error(problem)
    console.error(problem)
    return key
  },
})

/** The language in use. */
export const locale = computed(() => i18n.global.locale.value as AppLocale)

/** Without a choice of the user: the first of the browser's languages that is one of ours; with none among them, English. */
export function detect(languages: readonly string[] = navigator.languages?.length ? navigator.languages : [navigator.language]): AppLocale {
  for (const tag of languages) {
    const found = match(String(tag))
    if (found) return found
  }
  return 'en'
}

/** What the user picked on this browser, if anything. Nothing of it goes to the server. */
export function chosen(): AppLocale | null {
  try {
    const value = localStorage.getItem(STORED)
    return LOCALES.find((item) => item === value) ?? null
  } catch {
    return null
  }
}

/** The language of this visit. */
export const preferred = (): AppLocale => chosen() ?? detect()

/** Applies at once, to everything drawn through `t()`. `remember`: the user picked it; else the browser decides again at
    the next visit. Async for its callers' sake: nothing is fetched. */
export async function setLocale(next: AppLocale, remember = false): Promise<void> {
  i18n.global.locale.value = next
  document.documentElement.lang = LANGUAGES[next].html
  // What a home screen calls the page: Android reads the manifest, iOS the title; without them, "(3) To-do | ...".
  document.querySelector('link[rel="manifest"]')?.setAttribute('href', `/site.${next}.webmanifest`)
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', t('common.app'))
  if (!remember) return
  try {
    localStorage.setItem(STORED, next)
  } catch {
    // Storage is off: the choice lasts until the page is closed.
  }
}

type Named = Record<string, unknown>

/** A text of the catalogues, in the language in use. Read while rendering, in a `computed` or in a watcher it follows a
    switch by itself. A plural is `t(key, { n })`: `n` picks the form and is the number shown. */
export function t(key: MessageKey, named: Named = {}): string {
  return (i18n.global.t as (key: string, named: Named) => string)(key, named)
}

/** The same text in English, beside the page's own: for whoever cannot read the page. */
export const inEnglish = (key: MessageKey): string => (i18n.global.t as (key: string, named: Named, options: { locale: AppLocale }) => string)(key, {}, { locale: 'en' })
const englishNames = new Intl.DisplayNames('en', { type: 'language' })
/** "Traditional Chinese": by the browser, a new language needs no text for it. */
export const nameInEnglish = (language: AppLocale): string => englishNames.of(LANGUAGES[language].spoken) ?? language

export const has = (key: string): key is MessageKey => i18n.global.te(key)

/** A text whose key ends in a code off the wire (`errors.<CODE>`, `ops.action.<action>`). Undefined when the catalogue
    has none: every caller says what is shown then. The only place where a key is put together. */
export function tCode(prefix: string, code: string, named: Named = {}): string | undefined {
  const key = `${prefix}.${code}`
  return has(key) ? t(key, named) : undefined
}

/** Several names in a row. */
export const list = (items: readonly string[]): string => items.join(t('common.listSeparator'))

/** A name somebody chose, inside a sentence of ours: quoted, so that it cannot pass for the hub's own words. */
export const quoted = (name: string): string => t('common.quoted', { name })

const collators = new Map<AppLocale, Intl.Collator>()
/** Order of names in a list, by the rules of the language in use. */
export function byName(a: string, b: string): number {
  const now = locale.value
  if (!collators.has(now)) collators.set(now, new Intl.Collator(LANGUAGES[now].collation))
  return collators.get(now)!.compare(a, b)
}
