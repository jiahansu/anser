/** `@name` in what a person writes in a group: picked from a list and sent as ids, so nobody is guessed from a text; marked where it
    is read. No text. */
import type { Mention } from '../api/types.ts'
import { parse, type Block, type Inline } from './markdown.ts'

/** From U+2E80 on scripts are written without blanks: a name may stand close to them. */
const letter = (char: string | undefined) => !!char && char < '\u{2e80}' && /[\p{L}\p{N}_]/u.test(char)

/** Behind the name its word is not over: "@Annabel", and "@Ann-2", as the hub itself calls the next one. */
const goesOn = (name: string, text: string, end: number) => (letter(name.at(-1)) && letter(text[end])) || (text[end] === '-' && letter(text[end + 1]))

/** Where the text says `@name`, from `start` on; -1: nowhere. The hub has the same rule (`services/mentions.py`); both are held
    against tests/unit/mention_samples.json. */
export function said(text: string, name: string, start = 0): number {
  for (let at = text.indexOf(`@${name}`, start); at >= 0; at = text.indexOf(`@${name}`, at + 1)) {
    const end = at + 1 + name.length
    if (!letter(text[at - 1]) && !goesOn(name, text, end)) return at
  }
  return -1
}

export interface Place {
  at: number
  end: number
  /** Which one of the mentions. */
  index: number
}
const ADDRESS = /(?:https?:\/\/|www\.)[!-~]*/gi
/** Every `@name` of the text. Of two with one name the first in the list is the first in the text; "@Ann Lee" is not Ann. `known`:
    the names of all who can be called, where the page has them. */
export function places(text: string, mentions: readonly Mention[], known: readonly string[] = []): Place[] {
  const covered = new Set<number>()
  const cover = (from: number, to: number) => {
    for (let k = from; k < to; k++) covered.add(k)
  }
  for (const { 0: address, index } of text.matchAll(ADDRESS)) cover(index, index + address.length)
  const found: (Omit<Place, 'index'> & { name: string })[] = []
  const own = new Set(mentions.map((one) => one.name))
  for (const name of [...new Set([...own, ...known])].sort((a, b) => b.length - a.length))
    for (let at = said(text, name); at >= 0; at = said(text, name, at + 1)) {
      const end = at + 1 + name.length
      if (covered.has(at) || covered.has(end - 1)) continue
      cover(at, end)
      if (own.has(name)) found.push({ at, end, name })
    }
  const turn = new Map<string, number>()
  return found
    .sort((a, b) => a.at - b.at)
    .map(({ at, end, name }) => {
      const own = mentions.flatMap((one, index) => (one.name === name ? index : []))
      const k = turn.get(name) ?? 0
      turn.set(name, k + 1)
      return { at, end, index: own[Math.min(k, own.length - 1)]! }
    })
}

/* --- while it is written --- */

/** Names that two have: of those picked, or of all who can be called. */
function shared(picks: readonly Mention[], known: readonly string[] = []): Set<string> {
  const twice = (name: string) => known.indexOf(name) !== known.lastIndexOf(name)
  return new Set(picks.filter(({ id, name }) => twice(name) || picks.some((one) => one.name === name && one.id !== id)).map(({ name }) => name))
}

/** The ids to send: each once; those of one name as often as the text has them, for their order says which is which. */
export function idsOf(text: string, picks: readonly Mention[], known: readonly string[] = []): string[] {
  const twins = shared(picks)
  const ids: string[] = []
  for (const { index } of places(text, picks, known)) {
    const { id, name } = picks[index]!
    if (twins.has(name) || !ids.includes(id)) ids.push(id)
  }
  return ids
}

/** `one` is put into the text at `at`. Another of its name whose place is gone goes, or it would be taken for `one`. */
export function withPick(picks: readonly Mention[], one: Mention, text: string, at: number): Mention[] {
  const there = places(text, picks)
  const next = there.find((place) => place.at >= at && picks[place.index]!.name === one.name)
  const index = next?.index ?? picks.length
  const kept = (from: number, to?: number) => picks.slice(from, to).filter(({ name }, k) => name !== one.name || there.some((place) => place.index === from + k))
  return [...kept(0, index), one, ...kept(index)]
}

/** Of two with one name the one whose place was deleted goes, or the other would be taken for it. `caret`: where the change ended. */
export function follow(before: string, after: string, picks: Mention[], known: readonly string[] = [], caret = after.length): Mention[] {
  const twins = shared(picks, known)
  if (!twins.size) return picks
  let back = 0
  while (back < Math.min(after.length - caret, before.length) && before.at(-1 - back) === after.at(-1 - back)) back++
  let front = 0
  while (front < Math.min(before.length, after.length) - back && before[front] === after[front]) front++
  const [gone, kept] = [new Set<number>(), new Set<number>()]
  for (const { at, end, index } of places(before, picks)) (end > front && at < before.length - back ? gone : kept).add(index)
  return picks.filter(({ name }, index) => !twins.has(name) || !gone.has(index) || kept.has(index))
}

/** The name that a deletion at the caret begins with, or stands in: all of it goes. Names that stand close to each other: the one on
    the side of the key. */
export const struck = (names: readonly Place[], caret: number, ahead: boolean): Place | undefined =>
  names.find(({ at, end }) => (ahead ? at <= caret && caret < end : at < caret && caret <= end))

/** The `@` before the caret behind which a name is being typed, and what there is of it; a name or an address may hold another `@`.
    Null: none, also in an address and in a name that stands there already, unless a longer one begins with what was typed on: one of
    `known`, or where these are not all (`more`) perhaps one that the hub has. */
export function asking(text: string, caret: number, picks: readonly Mention[], known: readonly string[] = [], more = false): { at: number; query: string } | null {
  if (!caret) return null
  const last = (from: number) => (from < 0 ? -1 : Math.max(text.lastIndexOf('@', from), text.lastIndexOf('\u{ff20}', from)))
  let at = last(caret - 1)
  if (at > 0 && letter(text[at - 1]) && !/\s/.test(text.slice(last(at - 1) + 1, at))) at = last(at - 1)
  const begun = (query: string) => known.some((name) => name.toLowerCase().startsWith(query.toLowerCase()))
  for (let from = last(at - 1); from >= 0 && caret - from <= 61; from = last(from - 1)) if (!letter(text[from - 1]) && begun(text.slice(from + 1, caret))) at = from
  const query = text.slice(at + 1, caret)
  if (at < 0 || query.length > 60 || /^\s|\n/.test(query) || letter(text[at - 1])) return null
  if (/(?:https?:\/\/|www\.)[!-~]*$/i.test(text.slice(0, at))) return null
  const there = places(text, picks, known).find((place) => at >= place.at && at < place.end)
  const longer = () => !!text.slice(there!.end, caret).trim() && (more || begun(query))
  return !there || longer() ? { at, query } : null
}

/* --- where it is read --- */

/** In the place of each name while the rest is read as Markdown: one sign that is no mark and that nobody types. Those that somebody
    did type are put aside the same way. */
const SIGN = /[\u{e000}-\u{f8ff}]/gu
function back(tree: Block[], held: Inline[]): Block[] {
  const of = (sign: string) => held[sign.charCodeAt(0) - 0xe000] ?? sign
  const whole = (text: string) =>
    text.replace(SIGN, (sign) => {
      const one = of(sign)
      return typeof one === 'string' ? one : 'text' in one ? one.text : sign
    })
  const kids = (all: Inline[]): Inline[] =>
    all.flatMap((kid): Inline[] => {
      if (typeof kid === 'string') return kid.split(/([\u{e000}-\u{f8ff}])/u).flatMap((part) => (!part ? [] : /^[\u{e000}-\u{f8ff}]$/u.test(part) ? [of(part)] : [part]))
      if (kid.is === 'link') return [{ ...kid, label: kids(kid.label) }]
      return ['kids' in kid ? { ...kid, kids: kids(kid.kids) } : { ...kid, text: whole(kid.text) }]
    })
  return tree.map((block): Block => {
    switch (block.is) {
      case 'text':
      case 'head':
        return { ...block, kids: kids(block.kids) }
      case 'list':
        return { ...block, items: block.items.map((item) => ({ ...item, blocks: back(item.blocks, held) })) }
      case 'quote':
        return { ...block, blocks: back(block.blocks, held) }
      case 'code':
        return { ...block, text: whole(block.text) }
      case 'table':
        return { ...block, rows: block.rows.map((row) => row.map(kids)) }
      case 'rule':
        return block
    }
  })
}
/** `parse`, with the names marked: what stands in one is no Markdown. `me`: whose own name is marked more. */
export function drawn(text: string, mentions: readonly Mention[] = [], me?: string): Block[] {
  const found = mentions.length ? places(text, mentions) : []
  if (!found.length) return parse(text)
  const held: Inline[] = []
  const hold = (one: Inline) => String.fromCharCode(0xe000 + held.push(one) - 1)
  let out = ''
  let done = 0
  for (const { at, end, index } of found) {
    out += text.slice(done, at).replace(SIGN, hold) + hold({ is: 'name', text: text.slice(at, end), mine: !!me && mentions[index]!.id === me })
    done = end
  }
  return back(parse(out + text.slice(done).replace(SIGN, hold)), held)
}
