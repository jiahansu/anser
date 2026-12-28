import { LOCALES, type AppLocale } from './languages.ts'

/** Every file of every language, in the main script: a visit in any of them needs no second request, which could fail. */
const files = import.meta.glob<Record<string, unknown>>('../locales/*/*.json', { eager: true, import: 'default' })
const of = (language: AppLocale) => Object.entries(files).flatMap(([path, texts]) => (path.startsWith(`../locales/${language}/`) ? [texts] : []))

export const catalogues = Object.fromEntries(LOCALES.map((language) => [language, Object.assign({}, ...of(language))])) as Record<AppLocale, Record<string, unknown>>
