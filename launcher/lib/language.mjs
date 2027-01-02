/** The language of what is said at a terminal: as its user set it here, else as their system is. The log, `--json` and the hub get English. */
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, writeJson } from './files.mjs'
import { root } from './home.mjs'
import { ask } from './processes.mjs'
import en from './words-en.mjs'
import zhCN from './words-zh-CN.mjs'
import zhTW from './words-zh-TW.mjs'

/** @typedef {keyof typeof LANGUAGES} Language */
export const LANGUAGES = { 'zh-TW': zhTW, 'zh-CN': zhCN, en }

/** @type {Record<keyof typeof en, string>} */
let words = en

/** @param {keyof typeof en} key @param {Record<string, unknown>} [values] @returns {string} */
export const t = (key, values = {}) => words[key].replace(/\{(\w+)\}/g, (all, name) => (values[name] === undefined ? all : String(values[name])))

/** @param {string} key @returns {key is keyof typeof en} */
export const isSaid = (key) => Object.hasOwn(en, key)

/** @param {unknown} text @returns {text is Language} */
export const isLanguage = (text) => typeof text === 'string' && Object.hasOwn(LANGUAGES, text)

/** @param {string} name of a locale, as `zh_TW.UTF-8` or `zh-Hant-HK` @returns {Language} */
export function languageOf(name) {
  const [first, ...more] = name.toLowerCase().replace(/[.@].*$/, '').split(/[-_]/)
  if (first !== 'zh') return 'en'
  if (more.includes('hans')) return 'zh-CN'
  return more.some((one) => ['hant', 'tw', 'hk', 'mo'].includes(one)) ? 'zh-TW' : 'zh-CN'
}

/** What the system speaks. English too where Chinese would not be readable: another charset, the bare console of Linux, and on Windows whatever is
 * no terminal, for its shells read that in the letters of the console.
 * @param {{env?: NodeJS.ProcessEnv, platform?: string, atTerminal?: boolean, locale?: string, defaults?: () => Promise<string>}} [of] @returns {Promise<Language>} */
export async function detected({
  env = process.env, platform = process.platform, atTerminal = Boolean(process.stdout.isTTY), locale = Intl.DateTimeFormat().resolvedOptions().locale,
  defaults = async () => (await ask('/usr/bin/defaults', ['read', '-g', 'AppleLanguages'], { timeout: 3000 })).out
} = {}) {
  if (platform === 'win32') return atTerminal ? languageOf(locale) : 'en'
  const named = env.LC_ALL || env.LC_MESSAGES || env.LANG
  if (env.TERM === 'linux') return 'en'
  if (named) return /\.(?!utf-?8(@|$))/i.test(named) ? 'en' : languageOf(named)
  return platform === 'darwin' ? languageOf(/^\s+"?([\w-]+)"?,?$/m.exec(await defaults())?.[1] ?? '') : 'en'
}

const note = () => join(root(), 'language.json')
/** @param {Language | 'auto'} language */
export const keepLanguage = (language) => (language === 'auto' ? rmSync(note(), { force: true }) : writeJson(note(), { language }))

/** For what is called from here. */
export const spoken = () => Object.keys(LANGUAGES).find((one) => LANGUAGES[/** @type {Language} */ (one)] === words)

/** From here on. The first that names one: this call, what called this, what was set here. @param {unknown[]} named @returns {Promise<Language>} */
export async function speak(...named) {
  const wanted = [...named, process.env.ANSER_LAUNCHER_LANGUAGE].find((one) => one === 'auto' || isLanguage(one)) ?? readJson(note(), { language: 'auto' }).language
  const language = isLanguage(wanted) ? wanted : await detected()
  words = LANGUAGES[language]
  return language
}

const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/gu
/** Cells of a terminal. @param {string} text */
export const widthOf = (text) => [...text].length + (text.match(WIDE)?.length ?? 0)
/** @param {string} text @param {number} width */
export const pad = (text, width) => text + ' '.repeat(Math.max(0, width - widthOf(text)))
