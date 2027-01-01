/** What counts as the same name when somebody looks for one. */
import { expect, it } from 'vitest'
import { seed } from '../../mock/seed.ts'
import { sought } from '../../src/lib/sought.ts'

it('takes the apostrophes and quotation marks of a phone for those of a computer', () => {
  const same = (...texts: string[]) => expect(new Set(texts.map(sought)).size).toBe(1)
  same("Ann's web", 'ann\u2019s web', ' ANN\u2018S web ', 'Ann\u02bcs web', 'Ann\uff07s web', 'ann`s web')
  same('the "fast" one', 'the \u201cFast\u201d one', 'the \uff02fast\uff02 one')
  expect(sought('\u300c設計\u300d')).not.toBe(sought('"設計"'))
})

it('the mock says what is wrong with a name', () => {
  const world = seed()
  const { id: aid, owner: me } = world.agents.find((agent) => agent.kind === 'session' && agent.approved && !agent.removed)!
  const why = (name: string) => {
    try {
      world.setAlias(me, aid, name)
    } catch (reason) {
      return (reason as { extra: { why?: string } }).extra.why
    }
    return null
  }
  const wrong = { ' ': 'empty', ['x'.repeat(41)]: 'long', 'a\u200db': 'unseen', 全群: 'reserved', '@all': 'reserved', 'to x@example.com': 'address', "'a-abcd2345'": 'id' }
  expect(Object.keys(wrong).map(why)).toEqual(Object.values(wrong))
  const right = ["Ann's web", '\u300c設計\u300d', 'web @ home', '\u{1f468}\u200d\u{1f4bb} web', '\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}', '\u2764\ufe0f\u200d\u{1f525}']
  expect(right.map(why)).toEqual(right.map(() => null))
})
