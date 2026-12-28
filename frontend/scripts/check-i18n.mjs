// UI text lives in src/locales only, and every language of src/i18n/languages.ts holds the same keys (doc/architecture.md
// section 15). Also held: plural forms, no markup, entity or stray syntax in a message, English left in a Chinese file, the
// marks of the English style (doc/ui/glossary.md), and in Chinese the characters, the quotation marks
// and the words of the other writing (doc/glossary_zh-CN.md). Exit 1 with one line per finding.
//
//   node scripts/check-i18n.mjs [frontend dir]              the catalogues, and no Chinese anywhere else in src
//   node scripts/check-i18n.mjs --only=<paths>              the catalogues, and no Chinese in these files alone
//   node scripts/check-i18n.mjs --manifest=<json> --group=<name>   the same, the paths being <json>[<name>].files
//   node scripts/check-i18n.mjs --catalogues                the catalogues alone
//   node scripts/check-i18n.mjs --todo[=<commit>]           what is still to be worded, each with its texts in the languages
//                                                           that have it: keys without a text; with a commit also keys whose
//                                                           text changed since then in one language and not in another
//
// <paths>: comma-separated, relative to the frontend directory; one that ends in "/" is a whole folder.
// The directory defaults to the one above this file's. No dependencies: it runs before anything is compiled.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LANGUAGES, LOCALES, SOURCE } from '../src/i18n/languages.ts'

const args = process.argv.slice(2)
const option = (name) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
const here = dirname(fileURLToPath(import.meta.url))
const root = args.find((arg) => !arg.startsWith('--')) ?? join(here, '..')
const cataloguesOnly = args.includes('--catalogues')
let only = option('only')?.split(',').filter(Boolean)
if (option('manifest')) {
  const group = JSON.parse(readFileSync(option('manifest'), 'utf8'))[option('group') ?? '']
  if (!group) throw new Error(`check-i18n: no group '${option('group')}' in ${option('manifest')}`)
  only = group.files
}

const isChinese = (locale) => LANGUAGES[locale].script !== 'latin'
/** Plural forms a message may have: Chinese has one, English `one | other` or `zero | one | other`. */
const FORMS = Object.fromEntries(LOCALES.map((locale) => [locale, isChinese(locale) ? [1] : [1, 2, 3]]))
/** What a text in one writing of Chinese never holds: characters used in the other one only, and its quotation marks. */
const WRITING = JSON.parse(readFileSync(join(here, 'writing.json'), 'utf8'))
const NOT_OURS = {
  traditional: { letters: new Set(WRITING.simplified), quotes: /[\u2018\u2019\u201C\u201D]/, own: '\u300C \u300D' },
  simplified: { letters: new Set(WRITING.traditional), quotes: /[\u300C-\u300F]/, own: '\u201C \u201D' },
}
/** Words and turns of Taiwan that a mere conversion of the characters leaves in a Simplified text, and the mainland's. */
const WORDS = {
  simplified: {
    讯息: '消息', 使用者: '用户', 登入: '登录', 登出: '退出登录', 档案: '文件', 影片: '视频', 伺服器: '服务器', 设定: '设置 / 配置', 网路: '网络', 连结: '链接',
    预设: '默认', 资料夹: '文件夹', 资料库: '数据库', 终端机: '终端', 贴上: '粘贴', 视窗: '窗口', 帐号: '账号', 帐户: '账户', 核准: '批准',
    滑鼠: '鼠标', 程式: '程序 / 代码', 资讯: '信息', 专案: '项目', 支援: '支持', 透过: '通过', 介面: '界面', 搜寻: '搜索', 储存: '保存', 建立: '创建', 字元: '字符', 位元组: '字节',
    重新整理: '刷新', 回覆: '回复', 连线: '连接', 线上: '在线', 金钥: '密钥', 网域: '域名', 公用: '公共', 逾期: '过期', 略过: '忽略', 推播: '推送', 排程: '定时任务', 软体: '软件', 硬体: '硬件',
    标头: '请求头', 分页: '标签页', 外挂: '插件', 家目录: '主目录', 装置: '设备', 字型: '字体', 载入: '加载', 自订: '自定义', 呼叫: '调用', 私下对话: '私聊', 回报: '汇报', 萤幕: '屏幕',
    图示: '图标', 身分: '身份', 位址: '地址', 传送: '发送', 检视: '查看', 剪贴簿: '剪贴板', 叫醒: '唤醒', 末四码: '后四位',
    纪录: '记录', 联络: '联系', 选单: '菜单', 送出: '发出 / 提交', 栏位: '字段 / 输入框', 警示: '警告', 读取中: '加载中', 取别名: '设置别名', 著: '着', 'e-mail': '邮箱', 'E-mail': '邮箱',
    全群组: '全群', 画面: '界面, of an agent: 它显示的', '的话，': '如果 …', 看得到: '能看到', 指名: '直接发给', 句点: '点号', 就算: '即使', 别家: '其他', 好几: '多 / 几',
    放太久: '太久没有处理 / 太久没有回答', 一阵子: '一段时间', 存下: '保存', 互相发: '互发', 被退出登录: '被强制退出', '照它': '按它',
  },
}
/** English messages with a count that read the same for one and for many. */
const INVARIANT = new Set([
  'search.found.more',
  'shell.nav.waiting',
  'status.receipt.count.read',
  'status.receipt.count.delivered',
  'status.receipt.count.deliveredUnconfirmed',
  'status.receipt.count.waiting',
  'users.countOrMore',
])
/** Ideographs of every block, radicals, CJK punctuation, kana, Bopomofo and full-width forms. */
const CJK = /[\u2E80-\u303F\u3040-\u30FF\u3100-\u312F\u31A0-\u31BF\u3400-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]|[\uD840-\uD87F][\uDC00-\uDFFF]/
/** The same characters written as an escape, which the pattern above cannot see. */
const CJK_ESCAPED = /\\u(2e[89a-f]|2f|30|31|3[4-9a-f]|[4-9][0-9a-f]|f9|fa|ff)[0-9a-f]{2}/i
/** Files of src that hold no text. Everything else is read: a new kind of source file is not a way round. */
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot|mp4|webm|pdf)$/i
/** The names of the languages, each in its own words whatever language the page is in. */
const NAME_OF_LANGUAGE = 'language.name.'
/** The product's Chinese name, and the English messages that show it beside the Latin one: where people meet the product first. */
const NAME = '\u96C1\u66F8'
const NAMED_IN_BOTH = new Set(['login.name', 'help.what.agents'])
/** Chinese messages of several Latin words and no Chinese character on purpose; any other was left untranslated. */
const LATIN_IN_ZH = new Set(['agentInfo.copyWhat', 'agentInfo.connection.session', 'agentInfo.connection.copySession'])
/** English outside ASCII: the typographic marks, which `theme/app.css` gives a Latin face. Any other character would be
    drawn a full character wide by the app's font. */
const MARKS = '\u2018\u2019\u201C\u201D\u2026'
const NOT_ENGLISH = new RegExp(`[^\\n\\x20-\\x7E${MARKS}]`)
/** What the English style replaces by those marks, or does without: straight quotes, three dots, an exclamation mark. */
const NOT_STYLE = /['"!]|\.\.\./
/** The universal prompt is read by agents, in the wording that was tried with them: plain ASCII quotes and all. */
const AS_TRIED = 'connect.prompt.'
/** Keys whose named values differ between the languages on purpose. `key: [names only one language uses]`. */
const UNEVEN = {}

const findings = []
const posix = (path) => relative(root, path).split(sep).join('/')
const say = (file, line, text) => findings.push(`${posix(file)}${line ? `:${line}` : ''}: ${text}`)

function walk(dir, out = []) {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else out.push(path)
  }
  return out
}

/* --- 1. No Chinese outside the catalogues, comments included --- */

const src = join(root, 'src')
const localesDir = join(src, 'locales')
const asked = (path) => !only || only.some((entry) => (entry.endsWith('/') ? posix(path).startsWith(entry) : posix(path) === entry))
if (!cataloguesOnly) {
  for (const path of walk(src)) {
    if (BINARY.test(path) || path.endsWith('.DS_Store') || path.startsWith(localesDir + sep) || !asked(path)) continue
    readFileSync(path, 'utf8')
      .split('\n')
      .forEach((text, index) => {
        if (CJK.test(text)) say(path, index + 1, `Chinese text outside src/locales: ${text.trim().slice(0, 80)}`)
        else if (CJK_ESCAPED.test(text)) say(path, index + 1, `Chinese text as an escape outside src/locales: ${text.trim().slice(0, 80)}`)
      })
  }
  const page = join(root, 'index.html')
  if (existsSync(page) && asked(page)) {
    // <noscript> cannot be translated by a script: it holds every language. The title until the app runs: both names.
    readFileSync(page, 'utf8')
      .replace(`<title>${NAME}\uFF08Yanshu\uFF09</title>`, '')
      .replace(/<noscript>[\s\S]*?<\/noscript>/g, (part) => part.replace(/[^\n]/g, ' '))
      .split('\n')
      .forEach((text, index) => {
        if (CJK.test(text)) say(page, index + 1, `Chinese text in index.html outside <noscript> and the name in <title>: ${text.trim().slice(0, 80)}`)
      })
  }
}

/* --- 2. The catalogues: one file per namespace, the same in every language --- */

function leaves(value, prefix, out, file) {
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (typeof child === 'string') out.set(path, child)
    else if (child && typeof child === 'object' && !Array.isArray(child)) leaves(child, path, out, file)
    else say(file, 0, `'${path}' is neither a text nor a group of texts`)
  }
  return out
}

/** A message without its literals `{'@'}`. */
const bare = (text) => text.replace(/\{'[^']*'\}/g, '')
/** Named and list values of a message. */
const values = (text) => new Set([...bare(text).matchAll(/\{\s*([A-Za-z_][\w]*|\d+)\s*\}/g)].map((match) => match[1]))
/** Plural forms: `|` outside a literal. */
const forms = (text) => bare(text).split('|').length

const catalogues = {}
const files = {}
for (const locale of LOCALES) {
  const dir = join(localesDir, locale)
  catalogues[locale] = new Map()
  files[locale] = []
  if (!existsSync(dir)) {
    say(dir, 0, 'the catalogue is missing')
    continue
  }
  for (const name of readdirSync(dir).sort()) {
    const file = join(dir, name)
    if (!name.endsWith('.json')) {
      say(file, 0, 'only .json files belong in a catalogue')
      continue
    }
    files[locale].push(name)
    let data
    try {
      data = JSON.parse(readFileSync(file, 'utf8'))
    } catch (error) {
      say(file, 0, `not JSON: ${error.message}`)
      continue
    }
    const namespace = name.slice(0, -5)
    const tops = Object.keys(data)
    if (tops.length !== 1 || tops[0] !== namespace) say(file, 0, `its one top-level key must be '${namespace}', found: ${tops.join(', ') || 'none'}`)
    for (const [key, message] of leaves(data, '', new Map(), file)) {
      if (catalogues[locale].has(key)) say(file, 0, `'${key}' is defined twice`)
      catalogues[locale].set(key, { text: message, file })
      const text = !isChinese(locale) && NAMED_IN_BOTH.has(key) ? message.replace(NAME, '') : message
      if (!text.trim()) say(file, 0, `'${key}' is empty`)
      if (/<\/?[a-z][^>]*>/i.test(text)) say(file, 0, `'${key}' holds HTML: use <I18nT> with slots`)
      // A message is shown as text: an entity would be read letter by letter.
      if (/&(#\d+|#x[0-9a-f]+|[a-z]+);/i.test(text)) say(file, 0, `'${key}' holds an HTML entity: write the character itself`)
      const named = key.startsWith(NAME_OF_LANGUAGE)
      if (!isChinese(locale) && CJK.test(text) && !named) say(file, 0, `'${key}' holds Chinese text in ${locale}: ${text.slice(0, 60)}`)
      if (isChinese(locale) && !CJK.test(text) && /[A-Za-z]{2,} [A-Za-z]{2,}/.test(bare(text)) && !LATIN_IN_ZH.has(key))
        say(file, 0, `'${key}' holds no Chinese text in ${locale}: ${text.slice(0, 60)}`)
      const { script } = LANGUAGES[locale]
      if (isChinese(locale) && !named) {
        const [other, words] = [NOT_OURS[script], Object.entries(WORDS[script] ?? {})]
        const letters = [...new Set(text)].filter((letter) => other.letters.has(letter))
        if (letters.length) say(file, 0, `'${key}' holds ${letters.join(' ')}, not written in ${locale}: ${text.slice(0, 60)}`)
        if (other.quotes.test(text)) say(file, 0, `'${key}' holds the quotation marks of the other writing: ${locale} has ${other.own}`)
        for (const [word, ours] of words) if (text.includes(word)) say(file, 0, `'${key}' says ${word}: ${locale} says ${ours}`)
      }
      if (locale === 'en' && !key.startsWith(AS_TRIED) && !named) {
        const odd = NOT_ENGLISH.exec(bare(text))
        if (odd) say(file, 0, `'${key}' holds '${odd[0]}': English texts keep to ASCII and the marks ${[...MARKS].join(' ')}`)
        if (NOT_STYLE.test(bare(text))) say(file, 0, `'${key}' holds a straight quote, three dots or an exclamation mark: the English style has ${[...MARKS].join(' ')} and no exclamation`)
      }
      // What a person typed or the server sent is a value, never part of a message: it may hold any of these.
      if (/@(?![.:])/.test(bare(text))) say(file, 0, `'${key}' holds a bare @: write {'@'}, or pass the address as a value`)
      if (/[{}]/.test(bare(text).replace(/\{\s*([A-Za-z_][\w]*|\d+)\s*\}/g, ''))) say(file, 0, `'${key}' holds a brace that is no value: write {'{'} and {'}'}`)
      const count = forms(text)
      if (!FORMS[locale].includes(count)) say(file, 0, `'${key}' has ${count} plural forms; ${locale} takes ${FORMS[locale].join(' or ')}. A real bar is {'|'}`)
      if (count > 1 && bare(text).split('|').some((form) => !form.trim())) say(file, 0, `'${key}' has an empty plural form`)
      if (locale === 'en' && count === 1 && (values(text).has('n') || values(text).has('count')) && !INVARIANT.has(key))
        say(file, 0, `'${key}' names a count and has one form: write 'one | other', or list the key as invariant`)
    }
  }
}

const source = catalogues[SOURCE]
for (const locale of LOCALES.filter((name) => name !== SOURCE)) {
  const other = catalogues[locale]
  for (const name of files[SOURCE]) if (!files[locale].includes(name)) say(join(localesDir, locale, name), 0, `the file is missing: ${SOURCE} has it`)
  for (const name of files[locale]) if (!files[SOURCE].includes(name)) say(join(localesDir, locale, name), 0, `the file exists in ${locale}, not in ${SOURCE}`)
  for (const [key, { file }] of source) {
    if (!other.has(key)) say(file, 0, `'${key}' has no ${locale} text`)
  }
  for (const [key, { text, file }] of other) {
    const origin = source.get(key)
    if (!origin) {
      say(file, 0, `'${key}' exists in ${locale}, not in ${SOURCE}`)
      continue
    }
    const [a, b] = [values(origin.text), values(text)]
    const uneven = new Set(UNEVEN[key] ?? [])
    const lost = [...a].filter((name) => !b.has(name) && !uneven.has(name))
    const added = [...b].filter((name) => !a.has(name) && !uneven.has(name))
    if (lost.length || added.length) say(file, 0, `'${key}' takes other values than ${SOURCE}: ${[...lost.map((name) => `-{${name}}`), ...added.map((name) => `+{${name}}`)].join(' ')}`)
  }
}

/* --- 3. What is still to be worded, for the one who words it --- */

const since = option('todo')
if (args.includes('--todo') || since) {
  /** The catalogues as they were at that commit. */
  const before = Object.fromEntries(LOCALES.map((locale) => [locale, new Map()]))
  for (const locale of since ? LOCALES : [])
    for (const name of files[SOURCE]) {
      const { status, stdout, error } = spawnSync('git', ['-C', join(localesDir, SOURCE), 'show', `${since}:./../${locale}/${name}`], { encoding: 'utf8' })
      if (error) throw error
      if (status === 0) for (const [key, text] of leaves(JSON.parse(stdout), '', new Map(), name)) before[locale].set(key, text)
    }
  if (since && !before[SOURCE].size) throw new Error(`check-i18n: no ${SOURCE} texts at '${since}'`)
  const open = []
  for (const key of new Set(LOCALES.flatMap((locale) => [...catalogues[locale].keys()]))) {
    const now = Object.fromEntries(LOCALES.map((locale) => [locale, catalogues[locale].get(key)?.text]))
    const missing = LOCALES.filter((locale) => now[locale] === undefined)
    const changed = LOCALES.filter((locale) => before[locale].has(key) && now[locale] !== undefined && before[locale].get(key) !== now[locale])
    const kept = changed.length ? LOCALES.filter((locale) => before[locale].has(key) && before[locale].get(key) === now[locale]) : []
    if (!missing.length && !kept.length) continue
    open.push(`'${key}': ${[missing.length && `no text in ${missing.join(', ')}`, kept.length && `changed in ${changed.join(', ')}, not in ${kept.join(', ')}`].filter(Boolean).join('; ')}`)
    for (const locale of changed) open.push(`    ${locale} was: ${JSON.stringify(before[locale].get(key))}`)
    for (const locale of LOCALES) if (now[locale] !== undefined) open.push(`    ${locale}: ${JSON.stringify(now[locale])}`)
  }
  console.log(open.length ? open.join('\n') : 'check-i18n: nothing is left to be worded')
}

if (findings.length) {
  console.error(findings.join('\n'))
  console.error(`\ncheck-i18n: ${findings.length} finding(s)`)
  // Not process.exit(): into a pipe it would cut the list short.
  process.exitCode = 1
} else {
  const scope = cataloguesOnly ? 'source files not looked at' : only ? `no Chinese text in the ${only.length} path(s) asked for` : 'no Chinese text outside src/locales'
  console.log(`check-i18n: ${source.size} keys in ${LOCALES.length} languages, ${scope}`)
}
