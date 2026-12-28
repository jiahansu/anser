/**
 * The UI languages (doc/architecture.md section 15): the catalogues against each other, every message through vue-i18n,
 * templates, styles and scripts against raw text, calls against the values of their messages, the keys against their
 * uses, the lists of `types.ts` against the catalogues, and the rule that picks a language.
 * `npm run build` runs this file too: what it holds, the image holds.
 */
import { parse } from '@vue/compiler-sfc'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, watchEffect } from 'vue'
import { I18nT } from 'vue-i18n'
import { BACKUP_PROBLEMS, CONNECT_STEPS, ERROR_CODES, EVENT_REASONS, FIXED_CHOICES, SYSTEM_EVENTS } from '../../src/api/types.ts'
import { byName, chosen, detect, has, i18n, list, locale, LOCALES, preferred, quoted, setLocale, t, tCode, type AppLocale, type MessageKey } from '../../src/i18n/index.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const SCRIPT = join(ROOT, 'scripts/check-i18n.mjs')
// As in the script.
const CJK = /[\u2E80-\u303F\u3040-\u30FF\u3100-\u312F\u31A0-\u31BF\u3400-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]|[\uD840-\uD87F][\uDC00-\uDFFF]/
const LETTER = /\p{L}/u

/* --- the catalogues as files --- */

type Tree = { [key: string]: string | Tree }
function leaves(tree: Tree, prefix = '', out = new Map<string, string>()): Map<string, string> {
  for (const [key, child] of Object.entries(tree)) {
    if (typeof child === 'string') out.set(`${prefix}${key}`, child)
    else leaves(child, `${prefix}${key}.`, out)
  }
  return out
}
function catalogue(language: AppLocale): { files: string[]; texts: Map<string, string> } {
  const dir = join(ROOT, 'src/locales', language)
  const files = readdirSync(dir).sort()
  const texts = new Map<string, string>()
  for (const file of files) for (const [key, text] of leaves(JSON.parse(readFileSync(join(dir, file), 'utf8')) as Tree)) texts.set(key, text)
  return { files, texts }
}
const CATALOGUES = Object.fromEntries(LOCALES.map((language) => [language, catalogue(language)])) as Record<AppLocale, ReturnType<typeof catalogue>>
const { 'zh-TW': zh, 'zh-CN': cn, en } = CATALOGUES
/** The same of every language, beside its name. */
const each = <T>(read: (texts: Map<string, string>, language: AppLocale) => T): [AppLocale, T][] => LOCALES.map((language) => [language, read(CATALOGUES[language].texts, language)])
const every = <T>(value: T): [AppLocale, T][] => LOCALES.map((language) => [language, value])
/** A message without its literals `{'@'}`. */
const bare = (text: string) => text.replace(/\{'[^']*'\}/g, '')
const values = (text: string) => [...new Set([...bare(text).matchAll(/\{\s*([A-Za-z_]\w*|\d+)\s*\}/g)].map((match) => match[1]!))].sort()
const forms = (text: string) => bare(text).split('|').length

describe('the catalogues', () => {
  it('are those of the list, and no folder is left over', () => {
    expect(readdirSync(join(ROOT, 'src/locales')).sort()).toEqual([...LOCALES].sort())
  })

  it('hold the same files, one namespace each', () => {
    for (const language of LOCALES) {
      expect([language, CATALOGUES[language].files]).toEqual([language, zh.files])
      for (const file of zh.files) expect([file, Object.keys(JSON.parse(readFileSync(join(ROOT, 'src/locales', language, file), 'utf8')) as Tree)]).toEqual([file, [file.replace('.json', '')]])
    }
  })

  it('hold the same keys, none of them empty', () => {
    expect(each((texts) => [...texts.keys()].sort())).toEqual(every([...zh.texts.keys()].sort()))
    expect(each((texts) => [...texts].filter(([, text]) => !text.trim()).map(([key]) => key))).toEqual(every([]))
  })

  it('take the same values in every language', () => {
    expect(each((texts) => [...zh.texts].filter(([key, text]) => String(values(text)) !== String(values(texts.get(key) ?? ''))).map(([key]) => key))).toEqual(every([]))
  })

  it('have one form in Chinese and at most three in English, none empty', () => {
    for (const { texts } of [zh, cn]) expect([...texts].filter(([, text]) => forms(text) !== 1).map(([key]) => key)).toEqual([])
    const wrong = [...en.texts].filter(([, text]) => forms(text) > 3 || bare(text).split('|').some((form) => !form.trim())).map(([key]) => key)
    expect(wrong).toEqual([])
  })

  it('keep Chinese out of the English texts, the names of the languages and of the product apart', () => {
    expect([...en.texts].filter(([key, text]) => CJK.test(text) && !key.startsWith('language.name.')).map(([key]) => key)).toEqual(['help.what.agents', 'login.name'])
    for (const key of ['help.what.agents', 'login.name']) expect(en.texts.get(key)!.replace('Yanshu (雁書)', '')).not.toMatch(CJK)
  })

  it('name each language in its own words, whatever language the page is in', () => {
    const names = { 'zh-TW': '繁體中文', 'zh-CN': '简体中文', en: 'English' }
    expect(each((texts) => Object.fromEntries(LOCALES.map((language) => [language, texts.get(`language.name.${language}`)])))).toEqual(every(names))
  })

  it('call the product by its name in each language, and by both where people meet it first', () => {
    expect(each((texts) => [texts.get('common.app'), texts.get('login.name')])).toEqual([
      ['zh-TW', ['雁書', '雁書（Yanshu）']],
      ['zh-CN', ['雁书', '雁书（Yanshu）']],
      ['en', ['Yanshu', 'Yanshu (雁書)']],
    ])
    // The first sentence of the help, and of the text that is pasted to an agent. No other Chinese text has the Latin name.
    expect(zh.texts.get('help.what.agents')).toMatch(/^有了雁書（Yanshu），/)
    expect(cn.texts.get('help.what.agents')).toMatch(/^有了雁书（Yanshu），/)
    expect(en.texts.get('help.what.agents')).toMatch(/^Yanshu \(雁書\) lets /)
    for (const { texts } of [zh, cn]) expect([...texts].filter(([, text]) => text.includes('Yanshu')).map(([key]) => key).sort()).toEqual(['connect.prompt.head', 'errors.CSRF', 'help.what.agents', 'login.name'])
  })

  it('carry no markup, and nothing vue-i18n would take for syntax', () => {
    const wrong = (text: string) => /<\/?[a-z][^>]*>/i.test(text) || /@(?![.:])/.test(bare(text)) || /[{}]/.test(bare(text).replace(/\{\s*([A-Za-z_]\w*|\d+)\s*\}/g, ''))
    expect(each((texts) => [...texts].filter(([, text]) => wrong(text)).map(([key]) => key))).toEqual(every([]))
  })
})

describe('every message', () => {
  /** A number picks the plural form; every other value is a word that must come out again. */
  const sample = (text: string, n: number) => Object.fromEntries(values(text).map((name) => [name, name === 'n' || name === 'count' ? n : `<${name}>`]))

  it.each(LOCALES)('renders in %s with nothing left to fill in', async (language) => {
    await setLocale(language)
    const { texts } = CATALOGUES[language]
    const wrong: string[] = []
    for (const [key, text] of texts) {
      const shown = [0, 1, 2, 5].map((n) => t(key as MessageKey, sample(text, n)))
      const names = values(text).filter((name) => name !== 'n' && name !== 'count')
      if (shown.some((line) => !line.trim() || /[{}]|@[.:]/.test(line))) wrong.push(`${key}: ${shown.join(' / ')}`)
      // A value that no form shows was lost on the way.
      else if (names.some((name) => !shown.some((line) => line.includes(`<${name}>`)))) wrong.push(`${key} drops a value: ${shown.join(' / ')}`)
    }
    expect(wrong).toEqual([])
    expect(texts.size).toBeGreaterThan(0)
  })

  it('takes markup through slots, in the order of each language', async () => {
    const shown = async (language: AppLocale) => {
      await setLocale(language)
      const root = document.createElement('div')
      const app = createApp({ render: () => h(I18nT, { keypath: 'common.labelled', tag: 'p', scope: 'global' }, { label: () => h('strong', '小幫手'), value: () => h('code', '.env') }) }).use(i18n)
      app.mount(root)
      const html = root.innerHTML
      app.unmount()
      return html
    }
    const chinese = '<p><strong>小幫手</strong>：<code>.env</code></p>'
    expect([await shown('zh-TW'), await shown('zh-CN'), await shown('en')]).toEqual([chinese, chinese, '<p><strong>小幫手</strong>: <code>.env</code></p>'])
  })

  it('keeps the space a text starts or ends with', async () => {
    await setLocale('en')
    expect([t('common.youSuffix'), list(['a', 'b', 'c']), quoted('Ann')]).toEqual([' (you)', 'a, b, c', '“Ann”'])
    await setLocale('zh-TW')
    expect([t('common.youSuffix'), list(['a', 'b', 'c']), quoted('Ann')]).toEqual(['（你）', 'a、b、c', '「Ann」'])
    await setLocale('zh-CN')
    expect([t('common.youSuffix'), list(['a', 'b', 'c']), quoted('Ann')]).toEqual(['（你）', 'a、b、c', '“Ann”'])
  })
})

/* --- the sources: scripts, and the templates with their expressions --- */

/** A node of the Vue compiler's template tree: 1 element, 2 text, 5 interpolation, 9 `v-if` chain; a prop is 6 (plain
    attribute) or 7 (directive). */
interface Node {
  type: number
  tag?: string
  content?: string | { content: string }
  children?: Node[]
  branches?: Node[]
  props?: { type: number; name: string; value?: { content: string }; exp?: { content: string }; arg?: { content: string } }[]
  loc: { start: { line: number } }
}
/** One file of `src`: its TypeScript (a module, or the script blocks of a component), its template and its styles. */
interface Source {
  where: string
  scripts: ts.SourceFile[]
  template: Node[]
  styles: string[]
}
const typescript = (code: string) => ts.createSourceFile('x.ts', code, ts.ScriptTarget.Latest, true)

function read(path: string): Source {
  const text = readFileSync(path, 'utf8')
  const where = relative(ROOT, path)
  if (path.endsWith('.css')) return { where, scripts: [], template: [], styles: [text] }
  if (!path.endsWith('.vue')) return { where, scripts: [typescript(text)], template: [], styles: [] }
  const { script, scriptSetup, template, styles } = parse(text, { filename: path }).descriptor
  const blocks = [script, scriptSetup].flatMap((block) => (block ? [typescript(block.content)] : []))
  return { where, scripts: blocks, template: ((template?.ast as unknown as Node | undefined)?.children ?? []) as Node[], styles: styles.map((style) => style.content) }
}
function files(dir: string, kinds: RegExp, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (name !== 'locales') files(path, kinds, out)
    } else if (kinds.test(name)) out.push(path)
  }
  return out
}
const SOURCES = files(join(ROOT, 'src'), /\.(ts|vue|css)$/).map(read)

/** The expression of a directive that ends up on the page, as code that can be read alone. Nothing for a handler, a
    condition or a slot's parameters: what they hold is not shown. */
function shown(prop: NonNullable<Node['props']>[number]): string | null {
  if (prop.type !== 7 || !prop.exp?.content) return null
  if (prop.name === 'for') return prop.exp.content.replace(/^.*?\s(?:in|of)\s/, '')
  return ['bind', 'text', 'html'].includes(prop.name) ? prop.exp.content : null
}
/** Every piece of code a template holds: what is shown, and conditions and handlers as well. */
function expressions(nodes: Node[], out: ts.SourceFile[] = []): ts.SourceFile[] {
  for (const node of nodes) {
    for (const prop of node.type === 1 ? (node.props ?? []) : []) {
      if (prop.type !== 7 || !prop.exp?.content || prop.name === 'slot') continue
      // A handler may be several statements; everything else is one expression.
      out.push(typescript(prop.name === 'on' ? prop.exp.content : `(${shown(prop) ?? prop.exp.content})`))
    }
    if (node.type === 5) out.push(typescript(`(${(node.content as { content: string }).content})`))
    expressions([...(node.children ?? []), ...(node.branches ?? [])], out)
  }
  return out
}
/** All TypeScript of a file: its scripts, and the code of its template. */
const code = (source: Source): ts.SourceFile[] => [...source.scripts, ...expressions(source.template)]
const calls = (node: ts.Node, ...names: string[]): node is ts.CallExpression => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && names.includes(node.expression.text)
/** The words of a literal; of a template literal, its fixed parts. Null: no literal. */
const literal = (node: ts.Node): string | null =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : ts.isTemplateExpression(node) ? [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(' ') : null

/* --- templates and styles --- */

/** Attributes whose value is never a text a person reads or hears. Every other attribute, and so every prop of a
    component of ours, is taken for text: one that is none is added here. */
const NOT_TEXT = new Set(
  'accept allow class decoding draggable id step style type name rel role tag is key ref keypath scope to href target context value autocomplete autocapitalize inputmode enterkeyhint spellcheck thread-key controlslist preload d fill stroke stroke-linecap stroke-linejoin aria-hidden aria-live aria-current aria-disabled aria-invalid aria-describedby aria-labelledby as translate lang aria-haspopup popover popovertarget'.split(
    ' ',
  ),
)
/** An `<input>` that is a button: its `value` is its label. */
const BUTTONS = ['submit', 'reset', 'button']
/** Names, not texts: the same in every language. The product's own is none of them: it is `common.app`. */
const NAMES = new Set(['Microsoft'])
/** Inside these the content is code or data. */
const CODE_TAGS = new Set(['pre', 'code'])

/** Literals of a template expression that would be shown as they are: not a key of `t()`, not compared with, not a path. */
function rawLiterals(expression: string): string[] {
  const found: string[] = []
  const file = typescript(`(${expression})`)
  const visit = (node: ts.Node): void => {
    if (calls(node, 't', 'tCode', 'has')) {
      // The key is no text; the named values may hold one.
      node.arguments.slice(1).forEach(visit)
      return
    }
    if (ts.isBinaryExpression(node) && /^[!=]==?$/.test(node.operatorToken.getText(file))) return
    if (ts.isPropertyAssignment(node)) return visit(node.initializer)
    if (ts.isElementAccessExpression(node)) return visit(node.expression)
    const text = literal(node)
    if (text !== null && LETTER.test(text) && !/^[/#]/.test(text) && !NAMES.has(text.trim())) found.push(text.trim())
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

/** Raw text of one component's template, as `where: text`. */
function rawText({ where, template }: Source): string[] {
  const found: string[] = []
  const say = (node: Node, text: string) => found.push(`${where}:${node.loc.start.line}: ${text}`)
  const visit = (node: Node, inCode: boolean): void => {
    if (node.type === 1) {
      const button = node.tag === 'input' && node.props?.some((prop) => prop.type === 6 && prop.name === 'type' && BUTTONS.includes(prop.value?.content ?? ''))
      const text = (name: string) => !(NOT_TEXT.has(name) || name.startsWith('data-')) || (name === 'value' && button)
      for (const prop of node.props ?? []) {
        // A sentence with markup inside names its key as plain text, which no type holds against the catalogue.
        if (prop.type === 6 && prop.name === 'keypath' && !zh.texts.has(prop.value?.content ?? '')) say(node, `keypath="${prop.value?.content}" is no key`)
        if (prop.type === 6 && text(prop.name) && prop.value && LETTER.test(prop.value.content) && !NAMES.has(prop.value.content.trim())) say(node, `${prop.name}="${prop.value.content}"`)
        const attribute = prop.type === 7 && prop.name === 'bind' ? (prop.arg?.content ?? 'v-bind') : `v-${prop.name}`
        const expression = shown(prop)
        if (expression !== null && text(attribute)) for (const words of rawLiterals(expression)) say(node, `${attribute.startsWith('v-') ? attribute : `:${attribute}`} holds '${words}'`)
      }
      for (const child of node.children ?? []) visit(child, inCode || CODE_TAGS.has(node.tag!))
    } else if (node.type === 2) {
      const text = String(node.content).replace(/\s+/g, ' ').trim()
      if (!inCode && LETTER.test(text) && !NAMES.has(text)) say(node, text)
    } else if (node.type === 5) {
      if (!inCode) for (const text of rawLiterals((node.content as { content: string }).content)) say(node, `{{ }} holds '${text}'`)
    } else for (const child of [...(node.children ?? []), ...(node.branches ?? [])]) visit(child, inCode)
  }
  for (const node of template) visit(node, false)
  return found
}
/** Text that a style sheet puts on the page. */
const styledText = ({ where, styles }: Source): string[] =>
  styles.flatMap((style) => [...style.matchAll(/content\s*:\s*(['"])(.*?)\1/g)].filter((match) => LETTER.test(match[2]!)).map((match) => `${where}: content: '${match[2]}'`))

/** `<I18nT>` whose slots are not the values of its message. A count may come through `:plural` instead of a slot. */
function slotFaults({ where, template }: Source): string[] {
  const found: string[] = []
  const visit = (node: Node): void => {
    const keypath = node.tag === 'I18nT' ? node.props?.find((prop) => prop.type === 6 && prop.name === 'keypath')?.value?.content : undefined
    if (keypath && zh.texts.has(keypath)) {
      const given = (node.children ?? []).flatMap((child) => (child.tag === 'template' ? [child.props?.find((prop) => prop.type === 7 && prop.name === 'slot')?.arg?.content ?? ''] : [])).sort()
      const plural = node.props?.some((prop) => prop.type === 7 && prop.arg?.content === 'plural')
      const needed = values(zh.texts.get(keypath)!).filter((name) => !(plural && name === 'n' && !given.includes(name)))
      if (String(needed) !== String(given)) found.push(`${where}:${node.loc.start.line}: <I18nT keypath="${keypath}"> has the slots [${given}], its message takes [${needed}]`)
    }
    for (const child of [...(node.children ?? []), ...(node.branches ?? [])]) visit(child)
  }
  template.forEach(visit)
  return found
}

const COMPONENTS = SOURCES.filter(({ where }) => where.endsWith('.vue'))

describe('templates', () => {
  it('hold no raw text: what a person reads comes from the catalogues', () => {
    expect(COMPONENTS.flatMap(rawText)).toEqual([])
    expect(COMPONENTS.length).toBeGreaterThan(40)
  })

  it('give a sentence with markup the slots its message names', () => {
    expect(COMPONENTS.flatMap(slotFaults)).toEqual([])
  })

  it('are styled without text: a style sheet puts no word on the page', () => {
    expect(SOURCES.flatMap(styledText)).toEqual([])
  })

  it('are told apart from text by the reader of this test', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yanshu-i18n-'))
    const file = join(dir, 'Probe.vue')
    writeFileSync(
      file,
      `<template>
  <p>Yanshu</p>
  <p>{{ t('common.loading') }} {{ done ? 'Done' : t('common.all') }} {{ state === 'open' ? t('common.you') : '' }}</p>
  <input placeholder="Search" :aria-label="\`Name of \${agent}\`" :title="t('common.all')" />
  <PaneHeader title="Microsoft" :back="{ to: '/me', label: 'Back' }" />
  <pre>claude mcp add</pre><code>.env</code>
  <p v-if="x">{{ count }} / {{ total }}</p>
  <I18nT keypath="common.labelled" tag="p" scope="global"><template #label><strong>{{ name }}</strong></template></I18nT>
  <I18nT keypath="common.nothing" tag="p" scope="global" />
  <section class="card" role="region" data-kind="Card" aria-labelledby="t" aria-roledescription="Account card" aria-valuetext="Half way"></section>
  <p v-text="'Saved changes'"></p>
  <p v-for="word in ['Fonts', 'Icons']" :key="word" :class="{ on: word === 'Fonts' }">{{ word }}</p>
  <input type="text" autocomplete="name" value="lin" v-bind="{ placeholder: 'Your name' }" @input="say('Typed')" />
  <PaneHeader caption="Your profile" :title="t('common.all')" :to="{ name: 'profile' }" />
  <input type="reset" class="btn" value="Reset" />
  <I18nT keypath="common.labelled" tag="p" scope="global"><template #label>{{ a }}</template><template #valu>{{ b }}</template></I18nT>
</template>
<style scoped>
.badge::before { content: ''; }
.badge.new::after { content: 'New'; }
</style>`,
    )
    const probe = read(file)
    rmSync(dir, { recursive: true })
    const lines = (found: string[]) => found.map((line) => line.replace(/^.*Probe\.vue:/, ''))
    expect(lines(rawText(probe))).toEqual([
      '2: Yanshu',
      "3: {{ }} holds 'Done'",
      '4: placeholder="Search"',
      "4: :aria-label holds 'Name of'",
      "5: :back holds 'Back'",
      '9: keypath="common.nothing" is no key',
      // An attribute this test was never told about is text until it is listed as none.
      '10: aria-roledescription="Account card"',
      '10: aria-valuetext="Half way"',
      "11: v-text holds 'Saved changes'",
      "12: v-for holds 'Fonts'",
      "12: v-for holds 'Icons'",
      "13: v-bind holds 'Your name'",
      '14: caption="Your profile"',
      '15: value="Reset"',
    ])
    expect(lines(slotFaults(probe))).toEqual(['8: <I18nT keypath="common.labelled"> has the slots [label], its message takes [label,value]', '16: <I18nT keypath="common.labelled"> has the slots [label,valu], its message takes [label,value]'])
    expect(lines(styledText(probe))).toEqual([" content: 'New'"])
  })
})

/* --- scripts --- */

/** Literals of scripts that read like text and are none: names of products, what a CLI prints, a line for the console, the value of an attribute. */
const NOT_OURS = new Set([...NAMES, 'Claude Code', 'Antigravity', 'Codex', 'Hermes', 'Gemini CLI', 'Cursor', 'GitHub Copilot', '0 plugin MCP servers', 'docker exec -it CONTAINER hermes', 'docker compose up -d', 'deploy/remote.sh status', 'deploy/remote.sh restore', 'deploy/remote.sh backup target', 'i18n: " " has no   text', 'Files', 'noopener noreferrer'])
/** Two words, or one word written as a label is. */
const READS_AS_TEXT = (text: string) => /[A-Za-z]{2,} [A-Za-z]{2,}/.test(text) || /^[A-Z][a-z]{3,}$/.test(text)

/** Literals of a script that read like a text for a person: a script is not read by the template check, and
    `toast('Saved')` would be English on a Chinese page. Not a key, not compared with, not markup or a selector. */
function scriptText({ where, scripts }: Source): string[] {
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return
    if (calls(node, 't', 'tCode', 'has')) return node.arguments.slice(1).forEach(visit)
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.InKeyword].includes(node.operatorToken.kind)) return
    if (ts.isCaseClause(node)) return node.statements.forEach(visit)
    const text = literal(node)
    if (text !== null && READS_AS_TEXT(text) && !/^[<.#/]/.test(text) && !NOT_OURS.has(text)) found.push(`${where}: '${text}'`)
    ts.forEachChild(node, visit)
  }
  scripts.forEach(visit)
  return found
}

/** Where the page would show what the server sent as it came, or word something in the machine's language. */
function unworded(source: Source): string[] {
  const found: string[] = []
  const say = (node: ts.Node, text: string) => found.push(`${source.where}: ${text}: ${node.getText().replace(/\s+/g, ' ').slice(0, 60)}`)
  const bare = (node: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) ? bare(node.expression) : node)
  const holds = (node: ts.Node, test: (inner: ts.Node) => boolean): boolean => test(node) || ts.forEachChild(node, (child) => holds(child, test)) === true
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node)) {
      const [owner, name] = [bare(node.expression), node.name.text]
      // A refusal is worded from its code (`errorText`); only the client and the wording itself read the sentence.
      if (name === 'message' && ts.isIdentifier(owner) && ['error', 'reason', 'failure', 'err', 'e'].includes(owner.text) && !['src/api/client.ts', 'src/i18n/errors.ts'].includes(source.where)) say(node, "the server's sentence of a refusal")
      if (/^toLocale(Date|Time)?String$/.test(name) || name === 'localeCompare') say(node, "the machine's language, not the page's")
    }
    if (ts.isNewExpression(node) && /^Intl\.\w+$/.test(node.expression.getText()) && !node.arguments?.length) say(node, "the machine's language, not the page's")
    // A system message is worded from its event (`eventText`), which itself falls back to the stored sentence.
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) {
      const stored = (side: ts.Expression) => ts.isPropertyAccessExpression(bare(side)) && (bare(side) as ts.PropertyAccessExpression).name.text === 'text'
      const worded = (side: ts.Expression) => holds(side, (inner) => calls(inner, 'eventText'))
      if ((stored(node.left) && worded(node.right)) || (worded(node.left) && stored(node.right))) say(node, 'the stored sentence of a system message')
    }
    ts.forEachChild(node, visit)
  }
  code(source).forEach(visit)
  return found
}

/** `t('key', { … })` whose values are not the ones its message takes: the sentence would be shown with a hole. Read
    where the key is written out and the values are an object without a spread. */
function valueFaults(source: Source, counted = { calls: 0 }): string[] {
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    const [key, named] = calls(node, 't') ? node.arguments : []
    const text = key && ts.isStringLiteral(key) ? zh.texts.get(key.text) : undefined
    if (text !== undefined && (!named || (ts.isObjectLiteralExpression(named) && !named.properties.some(ts.isSpreadAssignment)))) {
      counted.calls++
      const given = (named && ts.isObjectLiteralExpression(named) ? named.properties.map((property) => (property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : '?')) : []).sort()
      if (String(given) !== String(values(text))) found.push(`${source.where}: t('${(key as ts.StringLiteral).text}') passes [${given}], its message takes [${values(text)}]`)
    }
    ts.forEachChild(node, visit)
  }
  code(source).forEach(visit)
  return found
}

describe('scripts', () => {
  const scripted = (where: string, script: string, template = ''): Source => ({ where, scripts: [typescript(script)], template: template ? (parse(`<template>${template}</template>`).descriptor.template!.ast as unknown as Node).children! : [], styles: [] })

  it('hold no text of their own: what a person reads comes from the catalogues', () => {
    expect(SOURCES.flatMap(scriptText)).toEqual([])
    const probe = scripted(
      'Probe.ts',
      `import { toast } from '../lib/toast.ts'
       const HINT = 'Shown to everyone'
       void toast('Saved')
       error.value = errorText(reason) || 'Could not send the message'
       export const savedNote = (name: string) => \`Saved as \${name}\`
       if (event.key !== 'Enter' && 'Notification' in window) document.querySelector('.main .composer textarea')
       const label = t('common.all', { name: 'Microsoft' }) + tCode('errors', 'Unknown code')
       switch (kind) { case 'Some kind': break }`,
    )
    expect(scriptText(probe)).toEqual(["Probe.ts: 'Shown to everyone'", "Probe.ts: 'Saved'", "Probe.ts: 'Could not send the message'", "Probe.ts: 'Saved as  '", "Probe.ts: 'Unknown code'"])
  })

  it('never show the sentence of the server as it came, nor anything in the language of the machine', () => {
    expect(SOURCES.flatMap(unworded)).toEqual([])
    const probe = scripted(
      'src/pages/Probe.vue',
      `error.value = (reason as Error).message || errorText(reason)
       const line = props.message.text + drafts.message(key) + failure!.message
       const when = new Date(iso).toLocaleDateString() + n.toLocaleString() + new Intl.NumberFormat().format(n)
       names.sort((a, b) => a.localeCompare(b))
       const fine = new Intl.Collator(tag).compare(a, b) + (message.text || '')`,
      `<p>{{ message.text || eventText(message) }}</p><p :title="message.kind === 'system' ? eventText(message) ?? message.text : message.text">{{ error.message }}</p>`,
    )
    expect(unworded(probe).map((line) => line.replace('src/pages/Probe.vue: ', ''))).toEqual([
      "the server's sentence of a refusal: (reason as Error).message",
      "the server's sentence of a refusal: failure!.message",
      "the machine's language, not the page's: new Date(iso).toLocaleDateString",
      "the machine's language, not the page's: n.toLocaleString",
      "the machine's language, not the page's: new Intl.NumberFormat()",
      "the machine's language, not the page's: a.localeCompare",
      'the stored sentence of a system message: message.text || eventText(message)',
      'the stored sentence of a system message: eventText(message) ?? message.text',
      "the server's sentence of a refusal: error.message",
    ])
    // The client that makes a refusal, and the wording that falls back to it, are where the sentence is read.
    expect(unworded({ ...probe, where: 'src/api/client.ts', template: [] }).filter((line) => line.includes('refusal'))).toEqual([])
  })

  it('pass a message the values it takes, no other and no fewer', () => {
    const counted = { calls: 0 }
    expect(SOURCES.flatMap((source) => valueFaults(source, counted))).toEqual([])
    expect(counted.calls).toBeGreaterThan(700)
    const probe = scripted(
      'Probe.vue',
      `t('common.labelled', { label, valu: value }); t('common.labelled'); t('common.loading', { name }); t('common.labelled', { label, value }); t('common.labelled', { ...event, label }); t(key, { anything })`,
      `<p :title="t('common.quoted')">{{ t('common.quoted', { name }) }} {{ t('common.quoted', { nam: name }) }}</p>`,
    )
    expect(valueFaults(probe)).toEqual([
      "Probe.vue: t('common.labelled') passes [label,valu], its message takes [label,value]",
      "Probe.vue: t('common.labelled') passes [], its message takes [label,value]",
      "Probe.vue: t('common.loading') passes [name], its message takes []",
      "Probe.vue: t('common.quoted') passes [], its message takes [name]",
      "Probe.vue: t('common.quoted') passes [nam], its message takes [name]",
    ])
  })
})

/* --- keys and their uses --- */

describe('the keys', () => {
  /** Every literal of the code, comments apart: a key that only a comment still names is not used. */
  const words: string[] = []
  /** The fixed start of each template literal that goes on with a value: `ops.text.` of `ops.text.${action}`. */
  const starts: string[] = []
  /** Families whose last part is a code off the wire: `tCode('errors', code)`. */
  const coded: string[] = []
  const casts: string[] = []
  for (const source of SOURCES) {
    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) words.push(node.text)
      if (ts.isTemplateExpression(node)) starts.push(node.head.text)
      if (calls(node, 'tCode') && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) coded.push(node.arguments[0].text)
      if (ts.isAsExpression(node) && node.type.getText() === 'MessageKey' && !source.where.startsWith('src/i18n/')) casts.push(`${source.where}: ${node.getText()}`)
      ts.forEachChild(node, visit)
    }
    code(source).forEach(visit)
    const keypaths = (node: Node): void => {
      for (const prop of node.props ?? []) if (prop.type === 6 && prop.name === 'keypath' && prop.value) words.push(prop.value.content)
      for (const child of [...(node.children ?? []), ...(node.branches ?? [])]) keypaths(child)
    }
    source.template.forEach(keypaths)
  }
  const family = (key: string) => key.slice(0, key.lastIndexOf('.'))
  const KEYS = [...zh.texts.keys()]
  /** A key written out: an argument of `t()`, a `keypath`, an entry of a table of keys. */
  const written = new Set(words.filter((text) => /^[A-Za-z][\w-]*(?:\.[\w-]+)+$/.test(text)))
  /** Keys put together by a template literal, as the start they share. */
  const composed = starts.filter((start) => start.endsWith('.') && KEYS.some((key) => key.startsWith(start))).map((start) => start.slice(0, -1))
  const families = new Set([...coded, ...composed])

  it('are all used: none is left behind in the catalogues', () => {
    expect(KEYS.filter((key) => !written.has(key) && !families.has(family(key)))).toEqual([])
    expect(written.size).toBeGreaterThan(500)
  })

  it('of a family exist: a code is looked up where the catalogue has texts', () => {
    expect([...families].filter((prefix) => !KEYS.some((key) => family(key) === prefix))).toEqual([])
    expect(families.size).toBeGreaterThan(5)
  })

  it('of a refusal are those of a code the server sends: none is left behind when a code goes', () => {
    const codes: readonly string[] = [...ERROR_CODES, 'NETWORK', 'UNREADABLE', 'fallback']
    expect(KEYS.filter((key) => key.startsWith('errors.') && !codes.includes(key.split('.')[1]!))).toEqual([])
  })

  // A code this page does not know would be shown as a raw key: `tCode()` asks first, and its caller says what shows.
  it('are put together from a code off the wire by tCode() only, and no cast makes a key of a string', () => {
    // The one start that is no code: the languages, a list of the page itself.
    expect(composed).toEqual(['language.name'])
    expect(casts).toEqual([])
  })

  /** The same words for two different things: each stays a key of its own. Everything else that reads the same in both
      languages is one key, in `common` when two parts of the app say it. */
  const APART = [
    // The tab with its menu; a card of the profile page.
    ['common.label.account', 'common.page.account'],
    // An icon of a group; a block of code in a message.
    ['groupIcon.icon.code', 'messages.code.name'],
    // The field a person answers in; a kind of message in the search.
    ['question.answerLabel', 'search.kind.answer'],
  ]

  it('say nothing twice', () => {
    const said = new Map<string, string[]>()
    for (const [key, text] of zh.texts) {
      const both = `${text}\n${en.texts.get(key)}`
      said.set(both, [...(said.get(both) ?? []), key])
    }
    const twice = [...said.values()].filter((keys) => keys.length > 1).map((keys) => keys.sort())
    expect(twice).toEqual(APART)
  })
})

/* --- the lists of types.ts --- */

/** One text, or one per variant: `key` itself, or every `key.<variant>`. */
const worded = (texts: Map<string, string>, key: string, variants: readonly string[] = []) =>
  variants.length ? variants.every((variant) => texts.has(`${key}.${variant}`)) : texts.has(key) || texts.has(`${key}.other`)

describe('every code the server sends', () => {
  /** A system message is worded by its type, and by its reason where the type has several: the table both sides hold.
      A `join_rejected` without a reason has the text `other`. */
  const REASONS: Partial<Record<(typeof SYSTEM_EVENTS)[number], readonly string[]>> = { ...EVENT_REASONS, join_rejected: [...EVENT_REASONS.join_rejected, 'other'] }

  it('has a text for a refusal: errors.<CODE>, or errors.<CODE>.other beside its variants', () => {
    expect(each((texts) => ERROR_CODES.filter((code) => !worded(texts, `errors.${code}`)))).toEqual(every([]))
    // The page's own: no answer at all, and an answer without a code it knows.
    expect(each((texts) => ['errors.NETWORK', 'errors.UNREADABLE', 'errors.fallback'].filter((key) => !texts.has(key)))).toEqual(every([]))
  })

  it('has a text for a system message: events.<type>, or events.<type>.<reason>', () => {
    expect(each((texts) => SYSTEM_EVENTS.filter((type) => !worded(texts, `events.${type}`, REASONS[type])))).toEqual(every([]))
  })

  it("has a text for one of the hub's own choices in a question form: question.fixed.<code>", () => {
    expect(each((texts) => Object.values(FIXED_CHOICES).flat().filter((code) => !texts.has(`question.fixed.${code}`)))).toEqual(every([]))
  })

  it('has a text for a backup that failed: backup.problem.<code>, and one for a code of a newer host', () => {
    expect(each((texts) => [...BACKUP_PROBLEMS, 'other'].filter((code) => !texts.has(`backup.problem.${code}`)))).toEqual(every([]))
  })

  it('has a title for a setup step: connect.step.<kind>', () => {
    expect(each((texts) => CONNECT_STEPS.filter((kind) => !texts.has(`connect.step.${kind}`)))).toEqual(every([]))
  })
})

/* --- which language, and what a switch does --- */

describe('the language of a visit', () => {
  it.each([
    [['zh-TW'], 'zh-TW'],
    [['zh-Hant-TW', 'en'], 'zh-TW'],
    [['zh-HK'], 'zh-TW'],
    [['zh-MO'], 'zh-TW'],
    [['zh-Hant'], 'zh-TW'],
    [['zh_TW'], 'zh-TW'],
    [['zh-CN'], 'zh-CN'],
    [['zh-SG'], 'zh-CN'],
    [['zh-MY'], 'zh-CN'],
    [['zh-Hans'], 'zh-CN'],
    [['zh-Hans-CN', 'zh-TW'], 'zh-CN'],
    [['zh_CN'], 'zh-CN'],
    // The script decides before the region.
    [['zh-Hans-HK'], 'zh-CN'],
    [['zh-Hant-CN'], 'zh-TW'],
    // Neither script nor region: Simplified, as the Unicode standard has it. A region that says nothing about the writing: the same.
    [['zh'], 'zh-CN'],
    [['ZH', 'en'], 'zh-CN'],
    [['zh-US'], 'zh-CN'],
    [['en-US'], 'en'],
    [['EN-gb', 'zh-TW'], 'en'],
    [['ja-JP'], 'en'],
    [['fr', 'de'], 'en'],
    [[], 'en'],
    // Chinese by a tag of its own: Cantonese, Mandarin, Taiwanese, Shanghainese.
    [['yue-Hant-HK', 'en'], 'zh-TW'],
    [['yue'], 'zh-TW'],
    [['yue-CN'], 'zh-CN'],
    [['zh-yue'], 'zh-TW'],
    [['cmn-Hant-TW'], 'zh-TW'],
    [['cmn-Hans-CN'], 'zh-CN'],
    [['nan-TW', 'ja'], 'zh-TW'],
    [['zh-min-nan'], 'zh-TW'],
    [['wuu'], 'zh-CN'],
    // No table of ours has a word that every object has.
    [['constructor', 'zh-constructor'], 'zh-CN'],
    // Not the first language, the first that is one of ours.
    [['ja', 'zh-TW', 'en'], 'zh-TW'],
    [['ja', 'zh-CN', 'zh-TW', 'en'], 'zh-CN'],
    [['ja', 'en-US', 'zh-TW'], 'en'],
  ] as const)('a browser that says %j gets %s', (languages, expected) => {
    expect(detect(languages)).toBe(expected)
  })

  it('follows the browser until the user picks, and the pick from then on', async () => {
    // jsdom says en-US.
    expect([chosen(), preferred()]).toEqual([null, 'en'])
    await setLocale('zh-TW')
    expect([chosen(), localStorage.getItem('yanshu.locale')]).toEqual([null, null])
    await setLocale('zh-TW', true)
    expect([chosen(), preferred()]).toEqual(['zh-TW', 'zh-TW'])
    await setLocale('zh-CN', true)
    expect([chosen(), preferred()]).toEqual(['zh-CN', 'zh-CN'])
    await setLocale('en', true)
    expect([chosen(), preferred()]).toEqual(['en', 'en'])
    localStorage.setItem('yanshu.locale', 'fr')
    expect([chosen(), preferred()]).toEqual([null, 'en'])
  })

  it('survives a browser without storage', async () => {
    const denied = () => {
      throw new Error('denied')
    }
    vi.stubGlobal('localStorage', { getItem: denied, setItem: denied, removeItem: denied })
    try {
      expect(chosen()).toBeNull()
      await setLocale('en', true)
      expect([locale.value, preferred()]).toEqual(['en', 'en'])
    } finally {
      vi.unstubAllGlobals()
    }
    expect(localStorage.getItem('yanshu.locale')).toBeNull()
  })

  it('changes texts, the lang attribute and whatever watches a text at once, with no fallback to the other language', async () => {
    const titles: string[] = []
    const stop = watchEffect(() => titles.push(`${t('common.page.todo')} | ${t('common.app')}`))
    expect([locale.value, document.documentElement.lang, t('common.loading')]).toEqual(['zh-TW', 'zh-Hant-TW', '讀取中…'])
    await setLocale('en')
    await nextTick()
    expect([locale.value, document.documentElement.lang, t('common.loading')]).toEqual(['en', 'en', 'Loading…'])
    await setLocale('zh-CN')
    await nextTick()
    expect([locale.value, document.documentElement.lang, t('common.loading')]).toEqual(['zh-CN', 'zh-Hans-CN', '加载中…'])
    await setLocale('zh-TW')
    await nextTick()
    stop()
    expect(titles).toEqual(['待辦 | 雁書', 'To-do | Yanshu', '待办 | 雁书', '待辦 | 雁書'])
    expect(i18n.global.fallbackLocale.value).toBe(false)
  })

  it('fails loudly on a key that is missing, and says so quietly when asked first', () => {
    expect(() => t('common.nothing' as MessageKey)).toThrow('"common.nothing" has no zh-TW text')
    i18n.global.locale.value = 'zh-CN'
    expect(() => t('common.nothing' as MessageKey)).toThrow('"common.nothing" has no zh-CN text')
    i18n.global.locale.value = 'zh-TW'
    expect([has('common.loading'), has('common.nothing'), has('common.action')]).toEqual([true, false, false])
    expect([tCode('common.action', 'retry'), tCode('common.action', 'NO_SUCH_CODE'), tCode('language.name', 'zh-TW')]).toEqual(['再試一次', undefined, '繁體中文'])
  })

  it('sorts names by the rules of the language in use', async () => {
    const names = ['b', 'A', '小幫手', 'a', '前端']
    expect([...names].sort(byName)).toEqual([...names].sort(new Intl.Collator('zh-Hant').compare))
    // By strokes, and by pinyin: ding, yi.
    expect(['丁', '一'].sort(byName)).toEqual(['一', '丁'])
    await setLocale('zh-CN')
    expect(['一', '丁'].sort(byName)).toEqual(['丁', '一'])
    await setLocale('en')
    expect([...names].sort(byName)).toEqual([...names].sort(new Intl.Collator('en').compare))
  })
})

/* --- the script of the build --- */

// Each starts the script several times, also while an image is built on a host that is busy.
describe('scripts/check-i18n.mjs', { timeout: 60_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'yanshu-check-'))
  afterAll(() => rmSync(dir, { recursive: true }))
  const run = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' })
    return { status, lines: `${stdout}${stderr}`.trim().split('\n') }
  }
  /** A frontend of two components and one namespace. */
  function tree(name: string, files: Record<string, string>): string {
    const root = join(dir, name)
    const all = {
      'index.html': '<html lang="zh-Hant-TW"><head><title>雁書（Yanshu）</title></head><body><noscript>請開啟 JavaScript。 <span lang="en">Turn on JavaScript.</span></noscript></body></html>',
      'src/Good.vue': "<template><p>{{ t('demo.hello', { name }) }}</p></template>",
      'src/pages/Other.vue': "<template><p>{{ t('demo.count', { n }) }}</p></template>",
      'src/locales/zh-TW/demo.json': JSON.stringify({ demo: { hello: '{name}，你好', count: '{n} 件' } }),
      'src/locales/zh-CN/demo.json': JSON.stringify({ demo: { hello: '{name}，你好', count: '{n} 件' } }),
      'src/locales/en/demo.json': JSON.stringify({ demo: { hello: 'Hello, {name}', count: '{n} thing | {n} things' } }),
      ...files,
    }
    for (const [path, text] of Object.entries(all)) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    return root
  }

  it('passes a clean tree', () => {
    expect(run(tree('clean', {}))).toEqual({ status: 0, lines: ['check-i18n: 2 keys in 3 languages, no Chinese text outside src/locales'] })
  })

  it('finds Chinese outside the catalogues, a comment included, and looks only where it is told to', () => {
    const root = tree('chinese', {
      'src/Good.vue': '<template><p>你好</p></template>',
      'src/pages/Other.vue': '<script setup lang="ts">\n// 之後再改\n</script>',
      'index.html': '<html><body><p>你好</p></body></html>',
      // Not a way round: the same characters as escapes, a kind of file the app does not have yet, other scripts.
      'src/lib/escaped.ts': "export const LATER = '\\u4e4b\\u5f8c'\n",
      'src/lib/extra.js': "export const YESTERDAY = '昨天'\n",
      'src/lib/sounds.mts': "export const SPOKEN = 'ㄅㄆㄇ' + 'ひらがな' + '𠮷'\n",
      'src/lib/space.ts': "export const SPACE = '\\u00A0'\n",
    })
    const all = run(root)
    expect(all.status).toBe(1)
    expect(all.lines.slice(0, 6)).toEqual([
      'src/Good.vue:1: Chinese text outside src/locales: <template><p>你好</p></template>',
      "src/lib/escaped.ts:1: Chinese text as an escape outside src/locales: export const LATER = '\\u4e4b\\u5f8c'",
      "src/lib/extra.js:1: Chinese text outside src/locales: export const YESTERDAY = '昨天'",
      "src/lib/sounds.mts:1: Chinese text outside src/locales: export const SPOKEN = 'ㄅㄆㄇ' + 'ひらがな' + '𠮷'",
      'src/pages/Other.vue:2: Chinese text outside src/locales: // 之後再改',
      'index.html:1: Chinese text in index.html outside <noscript> and the name in <title>: <html><body><p>你好</p></body></html>',
    ])
    // An escape that is no Chinese character stays.
    expect(all.lines.at(-1)).toBe('check-i18n: 6 finding(s)')
    expect(run(root, '--only=src/pages/').lines).toEqual(['src/pages/Other.vue:2: Chinese text outside src/locales: // 之後再改', '', 'check-i18n: 1 finding(s)'])
    expect(run(root, '--only=src/Good.vue,index.html').lines).toHaveLength(4)
    expect(run(root, '--catalogues')).toEqual({ status: 0, lines: ['check-i18n: 2 keys in 3 languages, source files not looked at'] })
    writeFileSync(join(root, 'groups.json'), JSON.stringify({ G9: { files: ['src/pages/'] } }))
    expect(run(root, `--manifest=${join(root, 'groups.json')}`, '--group=G9').lines).toHaveLength(3)
  })

  it('finds what differs between the languages and what vue-i18n would misread', () => {
    const more = {
      zh: { many: '{n} 個', left: 'Not translated yet', token: 'E-mail', entity: '魚和薯條', style: '別這樣', wide: '甲、乙', marks: '「好」…' },
      en: { many: '{n} things', left: 'Not translated yet', token: 'Email', entity: 'Fish &amp; chips', style: `Don't "do" it!`, wide: 'a · b', marks: '“Fine”… it’s ‘so’' },
    }
    const root = tree('uneven', {
      'src/locales/zh-CN/demo.json': JSON.stringify({ demo: { hello: '{name}，你好', count: '{n} 件', left: 'Not translated yet' } }),
      'src/locales/zh-TW/demo.json': JSON.stringify({ demo: { hello: '{name}，你好', count: '{n} 件 | {n} 件', only: '只有中文', mail: '寄到 lin@example.com', html: '<b>粗體</b>', ...more.zh } }),
      'src/locales/en/demo.json': JSON.stringify({ demo: { hello: 'Hello, {user}', count: '{n} thing | {n} things', extra: 'English only', mail: "Send to lin{'@'}example.com", html: '半形 text', blank: ' ', ...more.en } }),
      'src/locales/en/other.json': JSON.stringify({ wrong: {} }),
    })
    const { status, lines } = run(root, '--catalogues')
    expect(status).toBe(1)
    const said = (part: string) => lines.filter((line) => line.includes(part)).length
    expect([
      said("'demo.count' has 2 plural forms; zh-TW takes 1"),
      said("'demo.mail' holds a bare @"),
      said("'demo.html' holds HTML"),
      said("'demo.html' holds Chinese text in en"),
      said("'demo.blank' is empty"),
      said("its one top-level key must be 'other', found: wrong"),
      said('the file exists in en, not in zh-TW'),
      said("'demo.only' has no en text"),
      said("'demo.only' has no zh-CN text"),
      said("'demo.extra' exists in en, not in zh-TW"),
      said("'demo.hello' takes other values than zh-TW: -{name} +{user}"),
    ]).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1])
    // What reads well in a review and is wrong on the page.
    expect([
      // "1 things".
      said("'demo.many' names a count and has one form"),
      // English left in the Chinese file; one word, as `E-mail`, is a name.
      said("'demo.left' holds no Chinese text in zh-TW"),
      said("'demo.left' holds no Chinese text in zh-CN"),
      said("'demo.token' holds"),
      said("'demo.entity' holds an HTML entity"),
      // The English style (doc/ui/glossary.md); a character outside the marks of the Latin face is drawn a full character wide.
      said("'demo.style' holds a straight quote, three dots or an exclamation mark"),
      said("'demo.wide' holds '·'"),
      said("'demo.marks' holds"),
    ]).toEqual([1, 1, 1, 0, 1, 1, 1, 0])
  })

  it('finds a Chinese text in the other writing: its characters, its quotation marks, its words', () => {
    const demo = (texts: Record<string, string>) => JSON.stringify({ demo: { hello: '{name}，你好', count: '{n} 件', ...texts } })
    const root = tree('writing', {
      'src/locales/zh-TW/demo.json': demo({ a: '刪除這個群组', b: '群主、台灣、后面', c: '按“好”', d: '「好」' }),
      'src/locales/zh-CN/demo.json': demo({ a: '删除這個群组', b: '群主、台湾、后面', c: '点“好”', d: '点「好」，有新讯息' }),
      'src/locales/en/demo.json': JSON.stringify({ demo: { hello: 'Hello, {name}', count: '{n} thing | {n} things', a: 'a', b: 'b', c: 'c', d: 'd' } }),
    })
    // What both write alike is no fault in either (group owner, the short form of Taiwan's name, "behind" as a family name).
    expect(run(root, '--catalogues')).toEqual({
      status: 1,
      lines: [
        "src/locales/zh-TW/demo.json: 'demo.a' holds 组, not written in zh-TW: 刪除這個群组",
        "src/locales/zh-TW/demo.json: 'demo.c' holds the quotation marks of the other writing: zh-TW has 「 」",
        "src/locales/zh-CN/demo.json: 'demo.a' holds 這 個, not written in zh-CN: 删除這個群组",
        "src/locales/zh-CN/demo.json: 'demo.d' holds the quotation marks of the other writing: zh-CN has “ ”",
        "src/locales/zh-CN/demo.json: 'demo.d' says 讯息: zh-CN says 消息",
        '',
        'check-i18n: 5 finding(s)',
      ],
    })
  })

  // The image that builds the app has no git.
  it.skipIf(spawnSync('git', ['--version']).status !== 0)('lists what is still to be worded: no text, and a text that changed in one language alone', () => {
    const root = tree('todo', {})
    const git = (...args: string[]) => expect(spawnSync('git', ['-C', root, '-c', 'user.name=a', '-c', 'user.email=a@example.com', '-c', 'core.hooksPath=none', ...args], { encoding: 'utf8' }).status).toBe(0)
    git('init', '-q')
    git('add', '.')
    git('commit', '-qm', 'before')
    expect(run(root, '--todo=HEAD', '--catalogues').lines[0]).toBe('check-i18n: nothing is left to be worded')
    writeFileSync(join(root, 'src/locales/zh-TW/demo.json'), JSON.stringify({ demo: { hello: '{name}，早安', count: '{n} 件', bye: '再見' } }))
    const { status, lines } = run(root, '--todo=HEAD', '--catalogues')
    expect(status).toBe(1)
    expect(lines.slice(0, 7)).toEqual([
      "'demo.hello': changed in zh-TW, not in zh-CN, en",
      '    zh-TW was: "{name}，你好"',
      '    zh-TW: "{name}，早安"',
      '    zh-CN: "{name}，你好"',
      '    en: "Hello, {name}"',
      "'demo.bye': no text in zh-CN, en",
      '    zh-TW: "再見"',
    ])
    // Without a commit only what has no text, which the check itself calls a fault.
    expect(run(root, '--todo', '--catalogues').lines.slice(0, 2)).toEqual(["'demo.bye': no text in zh-CN, en", '    zh-TW: "再見"'])
  })

  it('passes the catalogues of this project', () => {
    expect(run('--catalogues').status).toBe(0)
  })

  // `npm run build` and `npm test` run it as well, before anything else; the build then runs this whole file.
  it('finds no Chinese text anywhere in src', () => {
    expect(run()).toMatchObject({ status: 0 })
  })
})
