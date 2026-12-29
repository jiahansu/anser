/** The help page names buttons and pages of the app in quotation marks, and what stands in the terminal: a label or a
    command that is renamed would leave it behind. */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import facts from '../../mock/connect.json'
import { IN_TERMINAL } from '../../src/i18n/connect.ts'

/** Quoted, and no label of the page: what a person says or sees in the terminal, the plus of an icon, and the values. */
const SPOKEN = new Set([
  ...['雁書', '雁書，有新訊息嗎？', '雁書，加入 XX 群組', '確認碼：XXX-XXX', '一律允許', '不再詢問'],
  ...['雁书', '雁书，有新消息吗？', '雁书，加入 XX 群组', '确认码：XXX-XXX', '始终允许', '不再询问'],
  ...['anser', 'anser, are there new messages?', 'anser, join the group XX', 'anser, tell everyone …', 'anser, ask claude-frontend …', 'Approval code: XXX-XXX', 'always', 'don’t ask again'],
  ...['＋', '+'],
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
