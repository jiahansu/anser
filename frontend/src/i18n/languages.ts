/**
 * THE list of the UI languages, in the order the switch shows them: what differs between them and is no text. Everything
 * else follows from it: the catalogues that are loaded, the switch, the types, `scripts/check-i18n.mjs`, the tests.
 * It imports nothing: the check script reads it before anything is compiled.
 */
interface Language {
  /** `<html lang>`. */
  html: string
  /** Of the language's own name, whatever language the page is in. */
  spoken: string
  /** Order of names in a list: strokes, pinyin, letters. */
  collation: string
  /** How `Intl` writes a number. */
  numbers: string
  /** Which writing its texts are in: held by the check script, letter by letter. */
  script: 'traditional' | 'simplified' | 'latin'
  /** The video of the help page whose voice its readers understand. */
  film: Film
}
/** The videos there are, by their voice. */
export type Film = 'zh' | 'en'

const languages = {
  'zh-TW': { html: 'zh-Hant-TW', spoken: 'zh-Hant', collation: 'zh-Hant', numbers: 'zh-TW', script: 'traditional', film: 'zh' },
  'zh-CN': { html: 'zh-Hans-CN', spoken: 'zh-Hans', collation: 'zh-Hans', numbers: 'zh-CN', script: 'simplified', film: 'zh' },
  en: { html: 'en', spoken: 'en', collation: 'en', numbers: 'en-US', script: 'latin', film: 'en' },
} as const satisfies Record<string, Language>

export type AppLocale = keyof typeof languages
export const LANGUAGES: Record<AppLocale, Language> = languages
export const LOCALES = Object.keys(languages) as AppLocale[]
/** The one whose files are the type of every key. */
export const SOURCE: AppLocale = 'zh-TW'

/** Chinese by any of its language tags, and the writing meant where the tag names neither script nor region. `zh` alone is
    Simplified by the Unicode standard (CLDR, likely subtags), and browsers in Taiwan and Hong Kong name their region.
    Cantonese, Taiwanese and Hakka are written in Traditional characters where they are a browser's language. */
const CHINESE: Record<string, AppLocale> = {
  ...{ zh: 'zh-CN', cmn: 'zh-CN', wuu: 'zh-CN', gan: 'zh-CN', hsn: 'zh-CN', cdo: 'zh-CN', lzh: 'zh-CN' },
  ...{ yue: 'zh-TW', nan: 'zh-TW', hak: 'zh-TW' },
}
const SCRIPTS: Record<string, AppLocale> = { hant: 'zh-TW', hans: 'zh-CN' }
const REGIONS: Record<string, AppLocale> = { tw: 'zh-TW', hk: 'zh-TW', mo: 'zh-TW', cn: 'zh-CN', sg: 'zh-CN', my: 'zh-CN' }

/** The UI language for one language tag of a browser; null: none of ours. The script decides before the region. */
export function match(tag: string): AppLocale | null {
  const [primary = '', ...rest] = tag.toLowerCase().split(/[-_]/)
  if (primary === 'en') return 'en'
  if (!Object.hasOwn(CHINESE, primary)) return null
  const named = (table: Record<string, AppLocale>) => rest.map((part) => (Object.hasOwn(table, part) ? table[part] : undefined)).find(Boolean)
  // `zh-yue-HK`: a kind of Chinese may stand behind `zh`.
  return named(SCRIPTS) ?? named(REGIONS) ?? named(CHINESE) ?? CHINESE[primary]!
}
