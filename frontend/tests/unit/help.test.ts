/** The help page names buttons and pages of the app in quotation marks, and what stands in the terminal: a label or a
    command that is renamed would leave it behind. A button that is an icon is shown as that icon beside its name. */
import { globSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { createApp } from 'vue'
import facts from '../../mock/connect.json'
import IconText, { BUTTONS } from '../../src/components/IconText.vue'
import { IN_TERMINAL } from '../../src/i18n/connect.ts'
import { i18n, LOCALES, setLocale, t, type MessageKey } from '../../src/i18n/index.ts'

/** Quoted, and no label of the page: what a person says or sees in the terminal, and the values. */
const SPOKEN = new Set([
  ...['雁書', '雁書，有新訊息嗎？', '雁書，加入 XX 群組', '確認碼：XXX-XXX', '一律允許', '不再詢問'],
  ...['雁书', '雁书，有新消息吗？', '雁书，加入 XX 群组', '确认码：XXX-XXX', '始终允许', '不再询问'],
  ...['anser', 'anser, are there new messages?', 'anser, join the group XX', 'anser, tell everyone …', 'anser, ask claude-frontend …', 'Approval code: XXX-XXX', 'always', 'don’t ask again'],
  ...['(umask 077; c=./$(git rev-parse', 'Yes', 'Yes, and switch to auto mode', '{line}', '{page}', '{text}'],
])

const texts = (tree: object): string[] => Object.values(tree).flatMap((value: string | object) => (typeof value === 'string' ? [value] : texts(value)))
/** As files: the build turns the messages into something else. */
function catalogue(language: string): { help: string[]; others: Set<string> } {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '../../src/locales', language)
  const read = (name: string) => texts(JSON.parse(readFileSync(join(dir, name), 'utf8')) as object)
  return { help: read('help.json'), others: new Set(readdirSync(dir).filter((name) => name !== 'help.json').flatMap(read)) }
}

it.each([
  ['zh-TW', /「([^」]+)」/g],
  ['zh-CN', /“([^”]+)”/g],
  ['en', /“([^”]+)”/g],
] as const)('every label the help page quotes in %s is a text of the app', (language, marks) => {
  const { help, others } = catalogue(language)
  const quoted = help.flatMap((text) => [...text.matchAll(marks)].map((match) => match[1]!))
  expect(quoted.filter((label) => !others.has(label) && !SPOKEN.has(label))).toEqual([])
  expect(quoted.length).toBeGreaterThan(30)
})

it('the server and the reload command in the first steps are the ones the hub gives', () => {
  const { reload_command, name } = facts.items.find((item) => item.reload_command)!
  expect([IN_TERMINAL.server, IN_TERMINAL.name, IN_TERMINAL.command]).toEqual([facts.server, name, reload_command])
})

/* --- buttons that are an icon alone --- */

const SRC = join(dirname(fileURLToPath(import.meta.url)), '../../src')
const templates = globSync('**/*.vue', { cwd: SRC }).map((name) => readFileSync(join(SRC, name), 'utf8').split('</script>').at(-1)!)
const keysIn = (code: string) => [...code.matchAll(/\bt\('([\w.]+)'/g)].map((match) => match[1] as MessageKey)
const tags = templates.flatMap((code) => code.match(/<IconButton\b[^]*?\/>/g) ?? [])
/** The one that has its word beside the picture (`ChatButton.vue`). */
const worded = { icons: ['chats'], says: ['common.action.chat'] as MessageKey[] }
/** Each icon with what its buttons say; one tag may hold two of both. */
const drawn = tags.map((tag): { icons: string[]; says: MessageKey[] } => ({ icons: (/\s:?icon="([^"]+)"/.exec(tag)?.[1] ?? '').match(/\w+/g) ?? [], says: keysIn(/:label="([^"]+)"/.exec(tag)?.[1] ?? '') }))
/** The pencil on an avatar. */
const pencils = templates.flatMap((code) => code.match(/<button\b[^>]*class="dress"[^]*?<\/button>/g) ?? []).map((tag) => ({ icons: [/<AppIcon name="(\w+)"/.exec(tag)![1]!], says: keysIn(/:aria-label="([^"]+)"/.exec(tag)![1]!) }))

it.each(LOCALES)('an icon in a sentence is the one its button shows, named as that button is, in %s', async (language) => {
  await setLocale(language)
  expect(tags.length).toBeGreaterThan(40)
  const wrong = Object.entries(BUTTONS).filter(([icon, name]) => ![...drawn, ...pencils, worded].some(({ icons, says }) => icons.includes(icon) && says.some((key) => t(key, { name: 'X' }).includes(t(name)))))
  expect(wrong).toEqual([])
})

it('every icon that a sentence can show is shown by one, and in a sentence no name of such a button stands without it', async () => {
  const unseen = new Set(drawn.flatMap(({ says }) => says))
  // Also a word somewhere: such a button can be found by it.
  for (const code of templates) for (const key of keysIn(code.replace(/<IconButton\b[^]*?\/>/g, '').replace(/\s:(?:aria-label|title)="[^"]*"/g, ''))) unseen.delete(key)
  expect(unseen.size).toBeGreaterThan(15)
  for (const language of LOCALES) {
    const { help, others } = catalogue(language)
    const said = [...help, ...others]
    expect(Object.keys(BUTTONS).filter((icon) => !said.some((text) => text.includes(`{${icon}}`)))).toEqual([])
    await setLocale(language)
    const names = new Set([...unseen].map((key) => t(key, { name: 'X' })))
    expect(said.filter((text) => [...text.matchAll(/[「“]([^」”]+)[」”]/g)].some((match) => names.has(match[1]!)))).toEqual([])
  }
})

it('a sentence with icons reads as one with their names in quotation marks', async () => {
  const read = async (language: (typeof LOCALES)[number]) => {
    await setLocale(language)
    const root = document.createElement('div')
    const app = createApp(IconText, { keypath: 'help.groups.more.text' }).use(i18n)
    app.mount(root)
    const [said, icons] = [root.textContent, root.querySelectorAll('p svg[aria-hidden=true]').length]
    app.unmount()
    return [said, icons]
  }
  expect(await read('zh-TW')).toEqual(['已經連接過的，不用再貼一次那段話。在那個群組的「群組資料」按「加入現有 agent」，或在它的「Agent 資料」按「加入群組」：你自己的 agent 會馬上加入，不用核准。', 2])
  expect(await read('zh-CN')).toEqual(['已经连接过的，不用再粘贴一次那段话。在那个群组的“群组资料”点“添加现有 agent”，或在它的“Agent 资料”点“加入群组”：你自己的 agent 会马上加入，不用批准。', 2])
  expect(await read('en')).toEqual(['One that is connected already does not need the text again. Tap “Add an existing agent” under “Group details” of that group, or “Add to a group” in its agent details: your own agent joins right away, without approval.', 2])
})
