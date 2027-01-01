import { describe, expect, it } from 'vitest'
import type { Mention } from '../../src/api/types.ts'
import { mentionNotices, preview } from '../../src/lib/format.ts'
import { plain, type Block, type Inline } from '../../src/lib/markdown.ts'
import { asking, drawn, follow, idsOf, places, said, withPick } from '../../src/lib/mentions.ts'
import rule from './mention_samples.json'
import { group, message, user } from './samples.ts'

const agent = (name: string, id = `a-${name}`): Mention => ({ type: 'agent', id, name })
const human = (name: string, id = `u-${name}`): Mention => ({ type: 'user', id, name })
/** With « » around what is taken for a name. */
function shown(text: string, mentions: Mention[]): string {
  let out = ''
  let done = 0
  for (const { at, end } of places(text, mentions)) {
    out += `${text.slice(done, at)}«${text.slice(at, end)}»`
    done = end
  }
  return out + text.slice(done)
}
const whom = (text: string, mentions: Mention[]) => places(text, mentions).map(({ index }) => mentions[index]!.id)

describe('what counts as a name', () => {
  it.each(rule as [string, string, string][])('%s in %j, as the hub has it', (name, text, marked) => {
    expect(shown(text, [agent(name)])).toBe(marked)
    expect(said(text, name) >= 0).toBe(marked.includes('«'))
  })
  it('the longer one first', () => {
    const both = [agent('Ann'), agent('Ann Lee')]
    expect(shown('@Ann Lee and @Ann', both)).toBe('«@Ann Lee» and «@Ann»')
    expect(whom('@Ann Lee and @Ann', both)).toEqual(['a-Ann Lee', 'a-Ann'])
  })
  it('a longer one of the group is not the one that was picked', () => {
    const text = '@Ann Lee and @Ann'
    expect(places(text, [agent('Ann')], ['Ann', 'Ann Lee'])).toEqual([{ at: 13, end: 17, index: 0 }])
    expect(idsOf('@Ann Lee look', [agent('Ann')], ['Ann', 'Ann Lee'])).toEqual([])
  })
  it('none in an address', () => {
    expect(shown('https://example.com/@Ann and @Ann, www.example.com/@Ann', [agent('Ann')])).toBe('https://example.com/@Ann and «@Ann», www.example.com/@Ann')
  })
  it('two with one name: in the order of the text, and the last one for what is left', () => {
    const two = [human('Ann'), agent('Ann')]
    expect(whom('@Ann, @Ann', two)).toEqual(['u-Ann', 'a-Ann'])
    expect(whom('@Ann, @Ann, @Ann', two)).toEqual(['u-Ann', 'a-Ann', 'a-Ann'])
  })
})

describe('while it is written', () => {
  it('asks behind an @ that begins a word, and not in an address', () => {
    const at = (text: string) => asking(text, text.length, [])
    expect(at('@')).toEqual({ at: 0, query: '' })
    expect(at('ask @an')).toEqual({ at: 4, query: 'an' })
    expect(at('請@陳')).toEqual({ at: 1, query: '陳' })
    expect(at('請\u{ff20}陳')).toEqual({ at: 1, query: '陳' })
    expect(at('@Ann Lee')).toEqual({ at: 0, query: 'Ann Lee' })
    for (const text of ['', 'ann', 'ann@exa', 'a_@b', '@ ann', '@ann\n', 'https://example.com/@an', 'www.example.com/@an', `@${'x'.repeat(61)}`]) expect(at(text)).toBeNull()
    // An address as a whole, and a name with the sign in it.
    expect(at('ask @ann@example.com')).toEqual({ at: 4, query: 'ann@example.com' })
    expect(at('ask @web@home')).toEqual({ at: 4, query: 'web@home' })
    for (const none of ['ann@web@home', 'ask ann@web@home', '@ann lee@example.com']) expect(at(none)).toBeNull()
  })
  it('looks at what is before the caret only', () => {
    expect(asking('@an and more', 3, [])).toEqual({ at: 0, query: 'an' })
    expect(asking('@an', 0, [])).toBeNull()
  })
  it('does not ask again about a name that was picked', () => {
    expect(asking('@Ann ', 5, [agent('Ann')])).toBeNull()
    expect(asking('@Ann @', 6, [agent('Ann')])).toEqual({ at: 5, query: '' })
  })
  it('asks about a longer name that begins with one that was picked', () => {
    const at = (text: string) => asking(text, text.length, [agent('claude'), agent('Ann')], ['claude', 'claude-2', 'Ann', 'Ann Lee'])
    for (const text of ['@claude', '@claude ', '@Ann', '@Ann ', '@Ann x', '@Ann please']) expect(at(text), text).toBeNull()
    for (const text of ['@claude-', '@claude-2', '@Ann l', '@Ann Lee']) expect(at(text), text).toEqual({ at: 0, query: text.slice(1) })
  })
  it('asks about a longer name that only the hub may have, where the page has not all of them', () => {
    const at = (text: string) => asking(text, text.length, [agent('Wang')], ['Wang'], true)
    expect([at('@Wang Li'), at('@Wang '), at('@Wang')]).toEqual([{ at: 0, query: 'Wang Li' }, null, null])
  })
  it('asks on behind an @ that is in a name', () => {
    const at = (text: string, picks = [] as ReturnType<typeof agent>[]) => asking(text, text.length, picks, ['team', 'team @web', 'ops@gpu1', 'ops@gpu2', 'web'])
    expect([at('@team @'), at('@team @w'), at('go @ops@gpu2')]).toEqual([{ at: 0, query: 'team @' }, { at: 0, query: 'team @w' }, { at: 3, query: 'ops@gpu2' }])
    // No such name: another one begins.
    expect([at('@web @'), at('@team @o'), at('@team\n@')]).toEqual([{ at: 5, query: '' }, { at: 6, query: 'o' }, { at: 6, query: '' }])
    expect(at('@team @web @', [agent('team @web')])).toEqual({ at: 11, query: '' })
  })
  it('sends whose name is still in the text, each once, in its order', () => {
    const picks = [agent('a'), agent('b'), agent('c')]
    expect(idsOf('@b then @a and @b', picks)).toEqual(['a-b', 'a-a'])
    expect(idsOf('nobody', picks)).toEqual([])
  })
  it('two with one name: as often as the text has them', () => {
    const two = [human('Ann'), agent('Ann')]
    expect(idsOf('@Ann @Ann', two)).toEqual(['u-Ann', 'a-Ann'])
    expect(idsOf('@Ann', [human('Ann'), human('Ann')])).toEqual(['u-Ann'])
  })
  it('one that is put before another of its name comes before it', () => {
    const picks = withPick([human('Ann')], agent('Ann'), ' @Ann', 0)
    expect(idsOf('@Ann @Ann', picks)).toEqual(['a-Ann', 'u-Ann'])
    expect(idsOf('@Ann @Ann', withPick([human('Ann')], agent('Ann'), '@Ann ', 5))).toEqual(['u-Ann', 'a-Ann'])
    // As the message box calls it for "@an@Ann ": without what was typed of the new one.
    expect(withPick([human('Ann')], agent('Ann'), ' @Ann ', 0)).toEqual([agent('Ann'), human('Ann')])
  })
  it('of two with one name the one that is deleted goes', () => {
    const two = [human('Ann'), agent('Ann')]
    expect(follow('@Ann @Ann', ' @Ann', two, [], 0)).toEqual([agent('Ann')])
    expect(follow('@Ann @Ann', '@Ann ', two, [], 5)).toEqual([human('Ann')])
    expect(follow('@Ann @Ann', '@Ann @Ann!', two, [], 10)).toEqual(two)
    expect(follow('@Ann @Ann', 'so @Ann @Ann', two, [], 3)).toEqual(two)
    // Only one of them was picked: it goes too, where another could be meant.
    expect(follow('@Ann ', '@An', [human('Ann')], ['Ann', 'Ann'], 3)).toEqual([])
    expect(follow('@Ann ', '@An', [human('Ann')], ['Ann', 'Bo'], 3)).toEqual([human('Ann')])
  })
  it('one picked by mistake is not sent for the one of the same name picked after it', () => {
    expect(idsOf('@Ann ', withPick([human('Ann')], agent('Ann'), '@An', 0))).toEqual(['a-Ann'])
    expect(withPick([agent('Bo'), human('Ann')], agent('Ann'), '@Ann @', 5)).toEqual([agent('Bo'), human('Ann'), agent('Ann')])
  })
})

describe('where it is read', () => {
  const names = (tree: Block[]) => {
    const all: (Inline & object)[] = []
    const walk = (kids: Inline[]) => {
      for (const kid of kids) {
        if (typeof kid === 'string') continue
        all.push(kid)
        if ('kids' in kid) walk(kid.kids)
      }
    }
    for (const block of tree) if ('kids' in block) walk(block.kids)
    return all
  }
  it('marks are marks around a name and letters in it', () => {
    const odd = agent('*fast* `one`')
    expect(names(drawn('**ask** @*fast* `one` *now*', [odd]))).toEqual([
      { is: 'bold', kids: ['ask'] },
      { is: 'name', text: '@*fast* `one`', mine: false },
      { is: 'italic', kids: ['now'] },
    ])
    expect(names(drawn('**@a_b_c and @_x_**', [agent('a_b_c'), agent('_x_')]))[0]).toEqual({
      is: 'bold',
      kids: [{ is: 'name', text: '@a_b_c', mine: false }, ' and ', { is: 'name', text: '@_x_', mine: false }],
    })
  })
  it('in code it is what it is there', () => {
    expect(names(drawn('`@Ann`', [agent('Ann')]))).toEqual([{ is: 'code', text: '@Ann' }])
    expect(plain(drawn('```\n@Ann\n```', [agent('Ann')]))).toBe('@Ann')
  })
  it('says which one is the reader', () => {
    expect(names(drawn('@Ann @Bo', [human('Ann'), human('Bo')], 'u-Bo'))).toEqual([
      { is: 'name', text: '@Ann', mine: false },
      { is: 'name', text: '@Bo', mine: true },
    ])
  })
  it('the text is the same as before', () => {
    for (const text of ['@Ann', 'a \u{e000} @Ann \u{e001}', '- @Ann\n- b', '> @Ann\n\n| a | b |\n|---|---|\n| @Ann | c |', 'x [@Ann](https://example.com/) y'])
      expect(plain(drawn(text, [agent('Ann')]))).toBe(plain(drawn(text, [])))
  })
  it('nobody who was not picked', () => {
    expect(names(drawn('@Ann', []))).toEqual([])
  })
  it('a line of the list keeps the marks of a name', () => {
    expect(preview(message({ text: 'ask @*fast* *now*', mentions: [agent('*fast*')], sender: user('u-9', 'Bo') }))).toContain('ask @*fast* now')
  })
  it('one notice for a group in which somebody is called', () => {
    const named = message({ text: '@lin look', mentions: [human('lin')], sender: user('u-9', 'Bo') })
    const told = mentionNotices([group('g-1', { mentioned: named }), group('g-2')])
    expect([...told]).toEqual([[`mention:${named.id}`, { title: 'Bo 在「g-1」提到你', body: '@lin look', to: '/g/g-1', group: 'g-1' }]])
  })
})
