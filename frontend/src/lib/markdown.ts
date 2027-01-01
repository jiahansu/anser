/** A message as the page draws it: common Markdown as a tree of our own kinds, never HTML. What is no mark by the rules of
    doc/markdown.md stays as it was typed; a text without marks is one block with the very same text. */

/** `name`: never made here, see `lib/mentions.ts`. */
export type Inline = string | { is: 'bold' | 'italic'; kids: Inline[] } | { is: 'code'; text: string } | { is: 'name'; text: string; mine: boolean } | { is: 'link'; to: string; label: Inline[] }
export interface Item {
  /** As typed: `3.`, `1)`; a bullet for `-` and `*`. */
  mark: string
  /** An empty line stood before it. */
  apart: boolean
  blocks: Block[]
}
export type Block =
  | { is: 'text'; kids: Inline[] }
  | { is: 'head'; level: number; kids: Inline[] }
  | { is: 'list'; ordered: boolean; items: Item[] }
  | { is: 'quote'; blocks: Block[] }
  | { is: 'code'; info: string; text: string }
  | { is: 'table'; align: ('' | 'center' | 'end')[]; rows: Inline[][][] }
  | { is: 'rule' }

const DEPTH = 5
/** Braces: characters by number, no text of ours (`check-i18n`). */
const CJK = /[\u{2e80}-\u{30ff}\u{3100}-\u{31ff}\u{3400}-\u{9fff}\u{ac00}-\u{d7af}\u{f900}-\u{faff}\u{fe30}-\u{fe4f}\u{ff00}-\u{ffef}\u{20000}-\u{323af}\u{2018}-\u{201d}\u{2026}\u{2014}]/u
const CJK_MARK = /[\u{3000}-\u{303f}\u{ff01}-\u{ff0f}\u{ff1a}-\u{ff20}\u{ff3b}-\u{ff40}\u{ff5b}-\u{ff65}\u{fe30}-\u{fe4f}\u{2018}-\u{201d}\u{2026}\u{2014}]/u
const WORD = /[\p{L}\p{N}_]/u
const latin = (char: string) => WORD.test(char) && !CJK.test(char)
const blank = (char: string) => !char || /\s/.test(char)

/* --- addresses --- */

const ADDRESS = /https?:\/\/[!#$%&'()*+,\-./0-9:;=?@A-Z[\]_a-z~]*/iy
const LIKE_ASCII = /[\u{ff0d}-\u{ff19}\u{ff21}-\u{ff3a}\u{ff41}-\u{ff5a}\u{30fb}\u{ff61}\u{ff65}]/u
const HOST = /^https?:\/\/([a-z0-9._-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?(?=[/?#]|$)/i
/** Paths of this hub that act or answer once, not pages; also as `//files`, `/%66iles`, `/g/..%2ffiles`. */
function ours(url: URL, own: string): boolean {
  if (url.hostname.replace(/\.$/, '') !== own) return false
  try {
    const path: string[] = []
    for (const part of decodeURIComponent(url.pathname).split(/[/\\]+/)) {
      if (part === '..') path.pop()
      else if (part && part !== '.') path.push(part)
    }
    return /^(?:files|api|mcp)$/i.test(path[0] ?? '')
  } catch {
    return true
  }
}

/** The address that begins at `at`, up to where it ends in running text; null: none that may be pressed. */
function address(text: string, at: number, own: string, inBrackets = false): string | null {
  ADDRESS.lastIndex = at
  let found = ADDRESS.exec(text)?.[0] ?? ''
  // 'https://…' in code; two joined by a comma.
  if (text[at - 1] === "'" && found.includes("'")) found = found.slice(0, found.indexOf("'"))
  const second = found.search(/[,;]https?:\/\//i)
  if (second > 0) found = found.slice(0, second)
  let depth = 0
  for (let k = 0; k < found.length; k++) {
    const char = found[k]!
    if (char === '(' || char === '[') depth++
    else if ((char === ')' || char === ']') && --depth < 0) found = found.slice(0, k)
  }
  const next = String.fromCodePoint(text.codePointAt(at + found.length) ?? 32)
  const letter = next > '\u007f' && !CJK_MARK.test(next) && /[\p{L}\p{M}\p{N}\p{C}]/u.test(next)
  // Cut in the middle it would lead somewhere else than it says.
  if (letter && (!CJK.test(next) || /^https?:\/\/[^/?#]*\.$/i.test(found))) return null
  // Behind a bare host what is drawn like a dot, a dash, a slash or a letter: read on, it is another host.
  if (/^https?:\/\/[^/?#]*$/i.test(found) && next > '\u007f' && !blank(next) && (LIKE_ASCII.test(next) || !(CJK.test(next) || CJK_MARK.test(next)))) return null
  // `/users/{id}/posts`, `/users/<id>`: a pattern, not a place.
  if (next === '{' || (next === '<' && /[/=_\-.:&?#]$/.test(found) && /^<\w/.test(text.slice(at + found.length)))) return null
  let end = found.length
  while (!inBrackets && ".,;:!?'*".includes(found[end - 1]!)) end--
  found = found.slice(0, end)
  const host = HOST.exec(found)?.[1]
  if (!host) return null
  let url: URL
  try {
    url = new URL(found)
  } catch {
    return null
  }
  // `0x7f.1` is another name of 127.0.0.1: only what says where it goes.
  if (url.hostname !== host.toLowerCase() || ours(url, own)) return null
  return found
}

/* --- inside a line --- */

const BEFORE = /[([{:;,>|]/
const AFTER = /[)\]}"':;,.!?<|]/
/** Beside these a star is a path, or spoken of: "**". */
const NO_MARK = /[/\\]|^(?:""|''|\(\)|\[\]|\u{201c}\u{201d}|\u{2018}\u{2019}|\u{300c}\u{300d}|\u{300e}\u{300f}|\u{ff08}\u{ff09})$/u
/** No bold text begins, or ends, with these. */
const ENDS = /[\u{ff0c}\u{3002}\u{3001}\u{ff1b}\u{ff1a}\u{ff01}\u{ff1f}\u{ff09}\u{300d}\u{300f}\u{3011}\u{300b},;!?)]/u
const BEGINS = /[\u{ff08}\u{300c}\u{300e}\u{3010}\u{300a}(]/u
const TOKEN = /\\[*`[\\]|\*+|`+|!?\[|https?:\/\//gi

interface Star {
  run: number
  at: number
  prev: string
  next: string
}
type Token = Inline | Star

/** A single star right behind one begins a pattern [pattern-quoted]. */
const QUOTE_OPENS = /[\u{300c}\u{300e}\u{201c}\u{2018}]/u
/** One star. */
const opens = ({ prev, next }: Star) => !blank(next) && !NO_MARK.test(prev + next) && (blank(prev) || BEFORE.test(prev) || (CJK_MARK.test(prev) && !QUOTE_OPENS.test(prev))) && (WORD.test(next) || CJK.test(next) || /[([{"'`$]/.test(next))
const closes = ({ prev, next }: Star) => !blank(prev) && !NO_MARK.test(prev + next) && (blank(next) || AFTER.test(next) || CJK_MARK.test(next))

/* Two or three stars: the pairs that leave the fewest marks loose. Between two letters, a power or a bold word in Chinese, no
   mark says by itself what it is [bold-beside-latin, bold-power]. Each costs what it asks one to believe. */
const NEVER = Infinity
const LOOSE = 3
/** `x**2`: nobody misses a pair. */
const between = ({ prev, next }: Star) => latin(prev) && latin(next)
function opening({ run, at, prev, next }: Star, text: string): number {
  // '**cache**', ="**cache**": a value for a program.
  if (blank(next) || prev === "'" || (prev === '"' && text[at - 2] === '=')) return NEVER
  // **A**/**B**
  if (NO_MARK.test((prev === '/' && text.slice(at - 3, at - 1) === '**' ? '' : prev) + next)) return NEVER
  if ((latin(prev) || /[)\]}]/.test(prev)) && !CJK.test(next)) return run === 2 && latin(prev) && latin(next) && !/\d\d/.test(prev + next) ? 1 : NEVER
  return ENDS.test(next) ? 2 : 0
}
function closing(from: Star, { at, prev, next }: Star, text: string): number {
  if (blank(prev) || NO_MARK.test(prev + (next === '/' && !/["']/.test(from.prev) ? '' : next))) return NEVER
  const said = text.slice(from.at + from.run, at)
  if (between(from) && said.includes('\n')) return NEVER
  // **API**s
  if (latin(next) && !CJK.test(prev)) return /\d/.test(next) || !/^[\p{L}\p{N}.%-]{1,40}$/u.test(said) ? NEVER : 2
  return BEGINS.test(prev) ? 2 : 0
}
/** Which of them open, true, and which close, false. */
function pairs(stars: Star[], text: string): Map<Star, boolean> {
  const loose = stars.map((star) => (between(star) ? 1 : LOOSE))
  /** The cheapest reading of the first so many, and where its last pair opens. */
  const least = [0]
  const from: number[] = []
  stars.forEach((star, k) => {
    least.push(least[k]! + loose[k]!)
    from.push(-1)
    for (let j = k - 1, inside = 0; j >= 0 && k - j < 9; inside += loose[j--]!) {
      const open = opening(stars[j]!, text)
      if (open === NEVER) continue
      const sum = least[j]! + open + inside + closing(stars[j]!, star, text)
      if (sum < least[k + 1]!) [least[k + 1], from[k]] = [sum, j]
    }
  })
  const found = new Map<Star, boolean>()
  for (let k = stars.length - 1; k >= 0; k--) {
    const j = from[k]!
    if (j < 0) continue
    found.set(stars[k]!, false).set(stars[j]!, true)
    k = j
  }
  return found
}

/** One paragraph. `links` off: inside a label. */
function inline(text: string, own: string, links = true): Inline[] {
  const tokens: Token[] = []
  let done = 0
  const partner = new Map<number, number>()
  if (links && text.includes('](')) {
    const stack: number[] = []
    for (let k = 0; k < text.length; k++) {
      if (text[k] === '\\') k++
      else if (text[k] === '[') stack.push(k)
      else if (text[k] === ']' && stack.length) partner.set(stack.pop()!, k)
    }
  }
  /** No run of so many backticks up to this place. */
  const none = new Map<number, number>()
  /** `[label](https://a.example/` and on in Chinese: its beginning alone leads elsewhere. */
  let cut = -1
  const say = (to: number) => {
    if (to > done) tokens.push(text.slice(done, to))
  }
  TOKEN.lastIndex = 0
  for (let hit = TOKEN.exec(text); hit; hit = TOKEN.exec(text)) {
    const [what, at] = [hit[0], hit.index]
    let end = at + what.length
    if (what[0] === '\\') continue
    if (what[0] === '`') {
      if ((none.get(what.length) ?? -1) > at) continue
      const stop = text.indexOf('\n', end) < 0 ? text.length : text.indexOf('\n', end)
      let close = -1
      for (let k = text.indexOf('`', end); k >= 0 && k < stop; ) {
        let n = k
        while (text[n] === '`') n++
        if (n - k === what.length) {
          // "it`s", or a loose one with a space behind it: no code begins there.
          if (!latin(text[at - 1] ?? '') && !(text[end] === ' ' && text[k - 1] !== ' ')) close = k
          break
        }
        k = text.indexOf('`', n)
      }
      if (close < 0) {
        none.set(what.length, stop)
        continue
      }
      say(at)
      const code = text.slice(end, close)
      tokens.push({ is: 'code', text: /^ .*\S.* $/.test(code) ? code.slice(1, -1) : code })
      done = TOKEN.lastIndex = close + what.length
    } else if (what[0] === '*') {
      if (what.length > 3) continue
      say(at)
      tokens.push({ run: what.length, at, prev: text[at - 1] ?? '', next: text[end] ?? '' })
      done = end
    } else if (what.endsWith('[')) {
      const close = partner.get(end - 1)
      if (close === undefined || text[close + 1] !== '(') continue
      ADDRESS.lastIndex = close + 2
      const most = ADDRESS.exec(text)?.[0]
      if (!most) continue
      const next = text[close + 2 + most.length] ?? ''
      if (CJK.test(next) && !CJK_MARK.test(next)) cut = close + 2
      const to = address(text, close + 2, own, true)
      const label = text.slice(end, close)
      if (!to || text[close + 2 + to.length] !== ')') continue
      const same = label === to
      if (!same && /https?:\/\//i.test(label)) continue
      say(at)
      tokens.push({ is: 'link', to, label: same ? [] : inline(label, own, false) })
      end = close + to.length + 3
      done = TOKEN.lastIndex = end
    } else if (links && !latin(text[at - 1] ?? '')) {
      const to = at === cut ? null : address(text, at, own)
      if (!to) {
        // Past it: what stands behind an `@` is no address of its own.
        ADDRESS.lastIndex = at
        TOKEN.lastIndex = at + (ADDRESS.exec(text)?.[0].length ?? what.length)
        continue
      }
      say(at)
      tokens.push({ is: 'link', to, label: [] })
      done = TOKEN.lastIndex = at + to.length
    }
  }
  say(text.length)
  return grow(tokens, text)
}

function add(kids: Inline[], more: Inline[]): void {
  for (const kid of more) {
    if (typeof kid === 'string' && typeof kids.at(-1) === 'string') kids[kids.length - 1] += kid
    else kids.push(kid)
  }
}
function grow(tokens: Token[], text: string): Inline[] {
  const bold = pairs(tokens.filter((token): token is Star => typeof token === 'object' && 'run' in token && token.run > 1), text)
  interface Open {
    mark: '' | '*' | '**'
    at: number
    kids: Inline[]
  }
  const stack: Open[] = [{ mark: '', at: 0, kids: [] }]
  const open = (mark: '*' | '**', at: number) => stack.push({ mark, at, kids: [] })
  const shut = () => {
    const { mark, kids } = stack.pop()!
    stack.at(-1)!.kids.push({ is: mark === '*' ? 'italic' : 'bold', kids })
  }
  /** It was none: its mark is text. */
  const drop = (mark: '*' | '**') => {
    const k = stack.findIndex((one) => one.mark === mark)
    if (k > 0) add(stack[k - 1]!.kids, [mark, ...stack.splice(k, 1)[0]!.kids])
  }
  for (const token of tokens) {
    const said = (kid: Inline) => add(stack.at(-1)!.kids, [kid])
    if (typeof token === 'string' || !('run' in token)) {
      said(token)
      continue
    }
    const { run, at } = token
    if (run === 1) {
      const last = stack.find(({ mark }) => mark === '*')
      if (last && closes(token)) {
        if (text.slice(last.at, at).includes('\n')) drop('*')
        else if (last === stack.at(-1)) {
          shut()
          continue
        }
      }
      if (opens(token)) {
        drop('*')
        open('*', at)
      } else said('*')
    } else if (bold.get(token)) {
      open('**', at)
      if (run === 3) {
        drop('*')
        open('*', at)
      }
    } else if (bold.has(token) && run === 2) {
      if (stack.at(-1)!.mark === '*') drop('*')
      if (stack.at(-1)!.mark === '**') shut()
      else said('**')
    } else if (bold.has(token) && stack.length === 3 && !text.slice(stack[1]!.at, at).includes('\n')) {
      shut()
      shut()
    } else {
      if (bold.has(token)) drop('**')
      said('*'.repeat(run))
    }
  }
  drop('*')
  drop('**')
  return stack[0]!.kids
}

/** Several paragraphs: no mark reaches over an empty line, an italic one not over the end of its line. */
function words(text: string, own: string): Inline[] {
  const kids: Inline[] = []
  for (const part of text.split(/(\n(?:[^\S\n]*\n)+)/)) add(kids, inline(part, own))
  return kids
}

/** Beside other blocks one empty line is the gap between two of them; several were meant. */
function paragraphs(kids: Inline[]): Block[] {
  const found: Inline[][] = [[]]
  for (const kid of kids) {
    if (typeof kid !== 'string') found.at(-1)!.push(kid)
    else
      for (const part of kid.split(/(\n(?:[^\S\n]*\n)+)/)) {
        if (/^\n[^\S\n]*\n$/.test(part)) found.push([])
        else if (part) add(found.at(-1)!, [part])
      }
  }
  return found.map((kids) => ({ is: 'text', kids }))
}

/* --- lines --- */

const FENCE = /^\s*(`{3,}|~{3,})([^`]*)$/
const ITEM = /^( *)([-*]|\d{1,3}[.)])([ \t]+)(?![-*][ \t])(?=\S)/
/** One without a text, between others. */
const EMPTY_ITEM = /^( *)([-*]|\d{1,3}[.)])()\s*$/
const HEAD = /^(#{1,6}) +(?=\S)/
const QUOTE = /^>(?!>)/
const RULE = /^(?:---|\*\*\*|___|\* \* \*)\s*$/
const DELIMITER = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/

/** Fences by their first line: where each one ends. */
function fences(lines: string[]): Map<number, number> {
  const found = new Map<number, number>()
  /** A fence of so many marks that nothing below closes. */
  const never: Record<string, number> = {}
  for (let i = 0; i < lines.length; i++) {
    const [, mark, info] = FENCE.exec(lines[i]!) ?? []
    if (!mark) continue
    const kind = mark[0]!
    let end = -1
    if (mark.length < (never[kind] ?? Infinity)) {
      for (let k = i + 1; k < lines.length && end < 0; k++) {
        const line = lines[k]!.trim()
        if (line.length >= mark.length && line[0] === kind && line === kind.repeat(line.length)) end = k
      }
      if (end < 0) never[kind] = mark.length
    }
    // Cut off in the middle, as in a message of several parts: only a named language says that it is code.
    if (end < 0 && kind === '`' && /^[\w+#.-]+$/.test(info!.trim())) end = lines.length
    if (end < 0) continue
    found.set(i, end)
    i = end
  }
  return found
}

/** Lines between two empty ones that are a diff, YAML or a comment of code: a dash there is no bullet. */
function raw(lines: string[], fenced: Map<number, number>): boolean[] {
  const out = new Array<boolean>(lines.length).fill(false)
  for (let i = 0; i < lines.length; i++) {
    let [plus, minus, code, keys] = [false, false, false, 0]
    const from = i
    for (; i < lines.length && lines[i]!.trim(); i++) {
      if (fenced.has(i)) {
        i = fenced.get(i)!
        continue
      }
      const line = lines[i]!
      if (line[0] === '+') plus = true
      else if (line[0] === '-') minus = true
      if (/^(?:@@ |< |\/\*)/.test(line)) code = true
      const key = ITEM.test(line) ? null : /^\s*[a-z_][\w.-]*:(?: |$)/.exec(line)
      // `ports:` over dashes further in, or one key under another.
      if (key && (++keys > 1 || (key[0].length === line.length && indent(lines[i + 1] ?? '') > indent(line) && ITEM.test(lines[i + 1]!)))) code = true
    }
    if (code || (plus && minus)) out.fill(true, from, i)
  }
  return out
}

function cells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, '').replace(/(^|[^\\])\|$/, '$1')
  return inner.split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll('\\|', '|'))
}
const indent = (line: string) => line.length - line.trimStart().length
/** Tabs in front as four spaces each. */
const spaced = (line: string) => line.replace(/^[ \t]+/, (front) => front.replaceAll('\t', '    '))

function blocks(lines: string[], own: string, depth: number, nested: boolean): Block[] {
  const out: Block[] = []
  let from = 0
  const text = (to: number) => {
    let [a, b] = [from, to]
    // Beside another block its margin stands for the empty lines.
    if (out.length) while (a < b && !lines[a]!.trim()) a++
    if (to < lines.length) while (b > a && !lines[b - 1]!.trim()) b--
    if (b > a) out.push({ is: 'text', kids: words(lines.slice(a, b).join('\n'), own) })
  }
  if (depth > DEPTH) {
    text(lines.length)
    return out
  }
  const fenced = fences(lines)
  const kept = raw(lines, fenced)
  const empty = (k: number) => !lines[k]?.trim()
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!
    const start = i
    let block: Block | null = null
    let match: RegExpExecArray | null
    if (fenced.has(i)) {
      const end = fenced.get(i)!
      const pad = indent(line)
      // At the head of the block stands our button: only the name of a language beside it, more is a text above it.
      const [, info, more] = /^([\w+#.-]{1,20}(?=\s|$))?\s*(.*)$/.exec(FENCE.exec(line)![2]!.trim())!
      text(start)
      if (more) out.push({ is: 'text', kids: words(more, own) })
      from = start
      block = { is: 'code', info: info ?? '', text: lines.slice(i + 1, end).map((one) => one.slice(Math.min(pad, indent(one)))).join('\n') }
      i = end + 1
    } else if (kept[i]) i++
    else if ((match = HEAD.exec(line)) && (match[1]!.length > 1 || (empty(i - 1) && empty(i + 1) && lines.some((one, k) => k !== i && one.trim())))) {
      block = { is: 'head', level: match[1]!.length, kids: inline(line.slice(match[0].length), own) }
      i++
    } else if (RULE.test(line) && empty(i - 1) && empty(i + 1)) {
      block = { is: 'rule' }
      i++
    } else if (line.includes('|') && DELIMITER.test((lines[i + 1] ?? '').trim()) && lines[i + 1]!.includes('|') && cells(line).length === cells(lines[i + 1]!).length) {
      const align = cells(lines[i + 1]!).map((cell) => (/^:.*:$/.test(cell) ? 'center' : cell.endsWith(':') ? 'end' : ''))
      const rows = [cells(line)]
      for (i += 2; i < lines.length && lines[i]!.includes('|'); i++) rows.push(cells(lines[i]!))
      // Rows are filled up to the widest: one of 3,000 bars over 1,000 of a single one would be millions of cells.
      const room = lines.slice(start, i).reduce((sum, one) => sum + one.length, 0)
      if (rows.length * Math.max(...rows.map((row) => row.length)) <= room) block = { is: 'table', align, rows: rows.map((row) => row.map((cell) => inline(cell.replace(/(`+)[^`]*\1|<br\s*\/?>/gi, (all, tick) => (tick ? all : '\n')), own))) }
    } else if (/^> {1,2}\S/.test(line)) {
      while (i < lines.length && QUOTE.test(lines[i]!)) i++
      // "> 50 MB", a scale: more than.
      if (lines.slice(start, i).some((one) => !/^> \d(?!\d*[.)] )/.test(one))) block = { is: 'quote', blocks: blocks(lines.slice(start, i).map((one) => one.replace(/^> ?/, '')), own, depth + 1, false) }
    } else if ((match = ITEM.exec(line))) {
      const ordered = match[2]!.length > 1
      const base = match[1]!.length
      const items: { mark: string; apart: boolean; lines: string[]; wide: number }[] = []
      let gap = false
      let end = i
      for (; i < lines.length; i++) {
        if (empty(i)) {
          gap = true
          continue
        }
        const line = spaced(lines[i]!)
        const item = kept[i] ? null : (ITEM.exec(line) ?? (items.length && ITEM.test(spaced(lines[i + 1] ?? '')) ? EMPTY_ITEM.exec(line) : null))
        const deep = indent(line)
        if (item && deep < base + 2 && item[2]!.length > 1 === ordered) items.push({ mark: ordered ? item[2]! : '•', apart: gap, lines: [line.slice(item[0].length)], wide: item[0].length })
        else if (deep >= base + 2 && items.length && !(kept[i] && gap)) {
          const last = items.at(-1)!
          if (gap) last.lines.push('')
          last.lines.push(line)
          // Of the lines of a code only what stands in front of its first one, too.
          const front = lines[i]!.slice(0, indent(lines[i]!))
          for (const stop = Math.min(fenced.get(i) ?? i, lines.length - 1); i < stop; ) {
            const one = lines[++i]!
            last.lines.push(one.startsWith(front) ? spaced(front) + one.slice(front.length) : one)
          }
        } else break
        gap = false
        end = i + 1
      }
      i = end
      // One alone may be a minus or the star of a note: only a dash with something that leads to it.
      if (nested || ordered || items.length > 1 || items[0]!.lines.slice(1).some((one) => ITEM.test(one)) || (match[2] === '-' && /(?:^\s*|[:\u{ff1a}]\s*|\*\*\s*)$/u.test(start === from ? '' : lines[start - 1]!)))
        block = {
          is: 'list',
          ordered,
          items: items.map(({ mark, apart, lines: [first, ...rest], wide }) => {
            const least = Math.min(...rest.map((one) => (one.trim() ? indent(one) : Infinity)))
            const pad = least > wide + 3 ? wide : least
            return { mark, apart, blocks: blocks([first!, ...rest.map((one) => one.slice(Math.min(pad, indent(one))))], own, depth + 1, true) }
          }),
        }
    } else i++
    if (!block) continue
    text(start)
    out.push(block)
    from = i
  }
  text(lines.length)
  return out.length > 1 || depth ? out.flatMap((block) => (block.is === 'text' ? paragraphs(block.kids) : [block])) : out
}

/** `own`: the host name of this site. */
export function parse(text: string, own = globalThis.location?.hostname ?? ''): Block[] {
  if (!/[*`|]|https?:\/\/|^[^\S\n]*(?:[-#>]|\d+[.)]|~~~|___)/im.test(text)) return [{ is: 'text', kids: [text] }]
  return blocks(text.split('\n'), own, 0, false)
}

/* --- as text --- */

/** A label stands without its address. */
export const flat = (kids: Inline[]): string => kids.map((kid) => (typeof kid === 'string' ? kid : 'text' in kid ? kid.text : kid.is === 'link' ? (kid.label.length ? flat(kid.label) : kid.to) : flat(kid.kids))).join('')
/** What a message says, without its marks: for one line in a list, a notice, a title. */
export function plain(tree: Block[]): string {
  return tree
    .map((block): string => {
      switch (block.is) {
        case 'text':
        case 'head':
          return flat(block.kids)
        case 'code':
          return block.text
        case 'quote':
          return plain(block.blocks)
        case 'list':
          return block.items.map((item) => `${item.mark} ${plain(item.blocks)}`).join('\n')
        case 'table':
          return block.rows.map((row) => row.map(flat).join(' ')).join('\n')
        case 'rule':
          return ''
      }
    })
    .join('\n')
}

const pressed = (kids: Inline[]): boolean => kids.some((kid) => typeof kid !== 'string' && (kid.is === 'link' || ('kids' in kid && pressed(kid.kids))))
/** There is more to it than `plain` says: an address to press, a block of code, a table. */
export const holdsMore = (tree: Block[]): boolean =>
  tree.some(
    (block) =>
      block.is === 'code' ||
      block.is === 'table' ||
      ('kids' in block && pressed(block.kids)) ||
      ('blocks' in block && holdsMore(block.blocks)) ||
      ('items' in block && block.items.some((item) => holdsMore(item.blocks))),
  )
