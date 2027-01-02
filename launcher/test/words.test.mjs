/** What is said at a terminal, in each language. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { detected, languageOf, LANGUAGES, pad, widthOf } from '../lib/language.mjs'

const read = (/** @type {string} */ name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')
const names = (/** @type {string} */ text, what = /\{(\w+)\}/g) => [...text.matchAll(what)].map(([, name]) => name).sort()
const CHINESE = /[\u4e00-\u9fff]/
/** Letters that only the other one has. */
const OTHER = { 'zh-TW': /[这个开关电脑网页执连设书账码装启动载终许见们会请没机]/, 'zh-CN': /[這個開關電腦網頁執連設書帳碼裝啟動載終許見們會請沒機]/ }

/** What the installer for Windows says: each message in its three languages. */
const told = (/** @type {string} */ script) => [...script.matchAll(/\(Select-Text \$Speaks ((?:'(?:[^']|'')*' ?)+)/g)].map(([, words]) => [...words.matchAll(/'((?:[^']|'')*)'/g)].map(([, one]) => one.replace(/\\u([0-9a-f]{4})/g, (_, code) => String.fromCharCode(parseInt(code, 16)))))

test('each language says the same things, with the same values in them', () => {
  const { en, ...others } = LANGUAGES
  for (const [language, words] of Object.entries(others)) {
    assert.deepEqual(Object.keys(words), Object.keys(en), language)
    for (const [key, text] of Object.entries(words)) {
      assert.deepEqual(names(text), names(en[/** @type {keyof typeof en} */ (key)]), `${language} ${key}`)
      assert.ok(text || key === 'between.sentences', `${language} ${key}`)
    }
  }
})

test('the two kinds of Chinese are not mixed, and each has the word of the page for this program', () => {
  for (const [language, other] of /** @type {const} */ ([['zh-TW', /小程式|小工具|启动器/], ['zh-CN', /小程序|小工具|啟動器/]])) {
    for (const [key, text] of Object.entries(LANGUAGES[language])) assert.ok(!OTHER[language].test(text) && !other.test(text), `${language} ${key}: ${text}`)
  }
})

test('where the agents run is called a host, as on the page', () => {
  const texts = [...Object.values(LANGUAGES).flatMap((words) => Object.values(words)), ...read('install.sh').split('\n').filter((line) => /\b(say|die) "/.test(line)), ...told(read('install.ps1')).flat()]
  for (const text of texts) assert.doesNotMatch(text, /電腦|电脑|\bcomputers?\b/i)
})

test('every text is used, and none is written beside them', () => {
  const files = ['anser-launcher.mjs', ...readdirSync(new URL('../lib', import.meta.url)).filter((name) => !name.startsWith('words-')).map((name) => `lib/${name}`)]
  const all = files.map(read).join('\n')
  for (const key of Object.keys(LANGUAGES.en)) assert.ok(all.includes(`'${key}'`) || /^(word|state|status\.(runs|stopped|revoked|resume|new))\./.test(key), key)
  for (const name of ['anser-launcher.mjs', 'lib/setup.mjs', 'lib/terminal.mjs', 'lib/install.mjs', 'lib/source.mjs', 'lib/home.mjs']) assert.doesNotMatch(read(name), /\b(say|Error|log|write|line|yes|pick)\([`'][A-Z][a-z]/, name)
})

const LOCALES = { zh_TW: 'zh-TW', 'zh_TW.UTF-8': 'zh-TW', 'zh_HK.utf8': 'zh-TW', zh_MO: 'zh-TW', 'zh_CN.UTF-8': 'zh-CN', 'zh_SG.UTF-8': 'zh-CN', zh: 'zh-CN', 'en_US.UTF-8': 'en', 'ja_JP.UTF-8': 'en', C: 'en', 'C.UTF-8': 'en', POSIX: 'en', 'zh_TW.Big5': 'en', 'zh_CN.GB18030': 'en' }
/** With nothing of whoever runs this. @param {Record<string, string>} env */
const env = (env) => ({ ...process.env, LC_ALL: '', LC_MESSAGES: '', LANG: '', TERM: 'xterm', ...env })

test('the language of the system, as each system tells it', async () => {
  for (const [name, language] of Object.entries({ 'zh-Hant-TW': 'zh-TW', 'zh-Hant': 'zh-TW', 'zh-Hans-TW': 'zh-CN', 'zh-Hans-HK': 'zh-CN', 'zh-CN': 'zh-CN', zho: 'en', '': 'en' })) assert.equal(languageOf(name), language, name)
  for (const [LANG, language] of Object.entries(LOCALES)) assert.equal(await detected({ env: { LANG }, platform: 'linux' }), language, LANG)
  assert.equal(await detected({ env: { LC_ALL: 'en_US.UTF-8', LC_MESSAGES: 'zh_TW.UTF-8', LANG: 'zh_TW.UTF-8' }, platform: 'linux' }), 'en')
  assert.equal(await detected({ env: { LC_MESSAGES: 'zh_CN.UTF-8', LANG: 'en_US.UTF-8' }, platform: 'linux' }), 'zh-CN')
  assert.equal(await detected({ env: { LANG: 'zh_TW.UTF-8', TERM: 'linux' }, platform: 'linux' }), 'en', 'a console without Chinese letters')
  assert.equal(await detected({ env: {}, platform: 'linux' }), 'en')
  const defaults = (/** @type {string} */ out) => detected({ env: {}, platform: 'darwin', defaults: async () => out })
  assert.equal(await defaults('(\n    "zh-Hant-TW",\n    "en-TW"\n)\n'), 'zh-TW')
  assert.equal(await defaults('(\n    en,\n    "zh-Hans-CN"\n)\n'), 'en')
  assert.equal(await defaults(''), 'en')
  for (const [locale, atTerminal, language] of /** @type {[string, boolean, string][]} */ ([['zh-TW', true, 'zh-TW'], ['zh-CN', true, 'zh-CN'], ['zh-TW', false, 'en'], ['de-DE', true, 'en']])) {
    assert.equal(await detected({ env: { LANG: 'de' }, platform: 'win32', atTerminal, locale }), language, `${locale} ${atTerminal}`)
  }
})

test('a Chinese letter is two cells wide', () => {
  assert.deepEqual([widthOf('ok'), widthOf('正常'), widthOf('「a」，'), widthOf('確認碼：')], [2, 4, 7, 8])
  assert.equal(pad('正常', 6), '正常  ')
})

test('the installer for Mac and Linux: three languages for each message, the right one for each system', { skip: process.platform === 'win32' && 'no sh' }, () => {
  const script = read('install.sh')
  const calls = [...script.replace('say "$@"', '').replace(/\\\n\s*/g, '').matchAll(/\b(?:die|say) ((?:"[^"]*" ?)+)/g)].map(([, words]) => [...words.matchAll(/"([^"]*)"/g)].map(([, one]) => one))
  assert.ok(calls.length > 10)
  for (const [english, traditional, simplified, ...more] of calls) {
    assert.ok(simplified && !more.length, english)
    for (const text of [traditional, simplified]) assert.deepEqual(names(text, /\$\{?(\w+)/g), names(english, /\$\{?(\w+)/g), english)
    assert.ok(!OTHER['zh-TW'].test(traditional) && !OTHER['zh-CN'].test(simplified), `${traditional}\n${simplified}`)
  }
  assert.doesNotMatch(script, /\$\w+[^\x00-\x7f]/, 'the sh of a Mac takes that letter into the name')
  const said = (/** @type {Record<string, string>} */ vars, /** @type {string[]} */ ...args) => spawnSync('sh', ['-s', '--', ...args], { input: script, encoding: 'utf8', env: env(vars) })
  const WORDS = { en: 'Not known: --odd', 'zh-TW': '沒有這個選項：--odd', 'zh-CN': '没有这个选项：--odd' }
  for (const [LANG, language] of Object.entries(LOCALES)) assert.equal(said({ LANG }, '--odd').stderr.trim(), WORDS[/** @type {keyof typeof WORDS} */ (language)], LANG)
  for (const how of [['--language', 'zh-CN'], ['--language=zh-CN']]) assert.equal(said({ LANG: 'zh_TW.UTF-8' }, ...how, '--odd').stderr.trim(), WORDS['zh-CN'])
  for (const how of [['--language'], ['--language', 'klingon']]) {
    const { status, stderr } = said({ LANG: 'C' }, ...how)
    assert.deepEqual([status, stderr.trim()], [1, '--language takes one of these: auto, zh-TW, zh-CN, en'])
  }
})

test('the installer for Windows: three languages for each message, and no letter that a download could garble', () => {
  const script = read('install.ps1')
  assert.doesNotMatch(script, /[^\x00-\x7f]/)
  const calls = told(script)
  assert.ok(calls.length > 10)
  assert.equal(calls.length, script.match(/\(Select-Text /g)?.length)
  for (const [english, traditional, simplified] of calls) {
    for (const text of [traditional, simplified]) {
      assert.match(text, CHINESE, english)
      assert.deepEqual(names(text), names(english), english)
      assert.ok(!text.includes('\\'), text)
    }
    assert.ok(!OTHER['zh-TW'].test(traditional) && !OTHER['zh-CN'].test(simplified), `${traditional}\n${simplified}`)
  }
  assert.doesNotMatch(script, /throw ['"]/)
})
