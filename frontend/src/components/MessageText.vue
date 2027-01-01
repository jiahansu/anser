<script lang="ts">
/** What somebody wrote, drawn: the tree of `lib/markdown.ts` as elements, never a string of HTML. Only an address itself can be
    pressed, in full as it was typed: so it is read before the press, also where nothing hovers. */
import { computed, defineComponent, h, withDirectives, type Directive, type PropType, type VNode, type VNodeChild } from 'vue'
import type { Mention } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { visible } from '../lib/announcement.ts'
import { flat, type Block, type Inline, type Item } from '../lib/markdown.ts'
import { drawn } from '../lib/mentions.ts'
import CopyButton from './CopyButton.vue'

/** Scrolls in itself, `value` is its name. Only while it is wider than its place it is a stop for the Tab key, and `data-more`
    says that there is something at the right: a table can end there as if it were whole. */
const names = new WeakMap<Element, string>()
let sizes: ResizeObserver | undefined
function fit(box: HTMLElement): void {
  const over = box.scrollWidth - box.clientWidth
  const wide = over > 1
  box.toggleAttribute('data-more', over - box.scrollLeft > 1)
  for (const [name, value] of Object.entries({ tabindex: '0', role: 'group', 'aria-label': names.get(box) ?? '' }))
    if (wide) box.setAttribute(name, value)
    else box.removeAttribute(name)
}
const vWide: Directive<HTMLElement, string> = {
  mounted(box, { value }) {
    names.set(box, value)
    sizes ??= new ResizeObserver((entries) => new Set(entries.map(({ target }) => (names.has(target) ? target : target.parentElement!) as HTMLElement)).forEach(fit))
    sizes.observe(box)
    sizes.observe(box.firstElementChild!)
    box.addEventListener('scroll', () => fit(box), { passive: true })
  },
  updated(box, { value, oldValue }) {
    if (value === oldValue) return
    names.set(box, value)
    fit(box)
  },
  beforeUnmount(box) {
    sizes?.unobserve(box)
    sizes?.unobserve(box.firstElementChild!)
  },
}

/** A new tab, and it is not told where the press came from. */
const link = (to: string): VNode => h('a', { href: to, target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer', dir: 'ltr' }, to)
const inline = (kids: Inline[]): VNodeChild[] =>
  kids.map((kid) => {
    if (typeof kid === 'string') return kid
    // Without the blanks at its ends: tinted, they would draw a button around a word.
    if (kid.is === 'code') return h('code', { dir: 'ltr' }, visible(kid.text).trim() || kid.text)
    if (kid.is === 'link') return kid.label.length ? [h('bdi', inline(kid.label)), ' (', link(kid.to), ')'] : link(kid.to)
    if (kid.is === 'name') return h(kid.mine ? 'mark' : 'span', { class: 'name' }, kid.text)
    return h(kid.is === 'bold' ? 'strong' : 'em', inline(kid.kids))
  })

/** The mark stands in the line of the text: copied they stay on one line. */
function entry({ mark, apart, blocks }: Item): VNode {
  const [first, ...rest] = blocks
  const lead = h('span', { class: 'mark' }, `${mark} `)
  const said = first && 'kids' in first
  return h('li', { class: { apart } }, [h('div', { class: said && head(first) }, said ? [lead, ...inline(first.kids)] : [lead]), ...(said || !first ? rest : blocks).map(block)])
}
/** No heading for a screen reader: the outline of the page stays its own. */
const head = (it: Block) => (it.is === 'head' ? ['head', { big: it.level < 3 }] : undefined)

/** Up to eight characters, in em: so far a column shrinks before its table scrolls. */
const least = (cell: Inline[] = []) => [...flat(cell).slice(0, 16)].reduce((sum, char) => Math.min(8, sum + (char > '\u2e7f' ? 1 : 0.6)), 0)

/** So wide a gap that what follows it could stand unseen at the right: such a code wraps. */
const GAP = /(?:\t|[^\S\n]{8}){3}[^\S\n]*\S/

function block(it: Block): VNode {
  switch (it.is) {
    case 'text':
    case 'head':
      return h('p', { class: head(it) }, inline(it.kids))
    case 'list':
      // By the characters of the longest number; a bullet of the app's font is a full character wide.
      return h(it.ordered ? 'ol' : 'ul', { role: 'list', style: { '--wide': it.ordered ? `calc(${Math.max(...it.items.map(({ mark }) => mark.length))}ch + 0.125em)` : '1.35em' } }, it.items.map(entry))
    case 'quote':
      return h('blockquote', it.blocks.map(block))
    case 'code': {
      // What is copied is what is seen: nothing invisible, no line break at the end, which would run it.
      const text = visible(it.text).trimEnd()
      return h('div', { class: 'program' }, [
        h('div', { class: ['top', 'beside'] }, [h('span', { class: ['grow', 'small'] }, it.info || t('messages.code.name')), h(CopyButton, { class: 'plain', text, what: t('messages.code.what') })]),
        withDirectives(h('pre', { dir: 'ltr', class: { gaps: GAP.test(text) } }, h('code', text)), [[vWide, t('messages.code.name')]]),
      ])
    }
    case 'table': {
      const wide = Math.max(...it.rows.map((row) => row.length))
      const columns = Array.from({ length: wide }, (_, k) => k)
      const cell = (cells: Inline[][], k: number, tag: string, more = {}) => h(tag, { class: it.align[k] || undefined, ...more }, inline(cells[k] ?? []))
      const [first, ...rest] = it.rows
      const heads = columns.map((k) => cell(first!, k, 'th', { scope: 'col', style: { minWidth: `${Math.max(...it.rows.map((row) => least(row[k])))}em` } }))
      const table = h('table', [h('thead', h('tr', heads)), h('tbody', rest.map((row) => h('tr', columns.map((k) => cell(row, k, 'td')))))])
      return withDirectives(h('div', { class: 'table' }, table), [[vWide, t('messages.table')]])
    }
    case 'rule':
      return h('hr')
  }
}

export default defineComponent({
  props: {
    text: { type: String, default: '' },
    /** Who is called by name in it, and who reads it. */
    mentions: { type: Array as PropType<Mention[]>, default: undefined },
    me: { type: String, default: undefined },
    /** Instead: a line that is read already, to stand among words of ours. */
    line: { type: Array as PropType<Inline[]>, default: undefined },
  },
  setup(props) {
    const tree = computed(() => drawn(props.text, props.mentions, props.me))
    return () => (props.line ? h('span', { class: ['message-text', 'line'] }, inline(props.line)) : h('div', { class: 'message-text' }, tree.value.map(block)))
  },
})
</script>

<style scoped>
/* `--text-*`: a dark bubble brings its own colors. */
.message-text,
blockquote,
li {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.message-text,
blockquote {
  gap: 0.5rem;
}
.message-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  unicode-bidi: isolate;
  /* Accents heaped on a letter do not reach the message above. */
  overflow-y: clip;
  overflow-clip-margin: 0.25rem;
}
.message-text.line {
  display: block;
}
.head {
  font-weight: 700;
}
.head.big {
  font-size: 1.0625em;
}
:not(li) > .head:not(:first-child) {
  margin-top: 0.25rem;
}
ul,
ol {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  --indent: var(--wide);
  padding-inline-start: var(--indent);
}
/* On a small phone at 200% text a second indent would leave no room for one character. */
li > :is(ul, ol) {
  --indent: clamp(0px, 100vw - 14rem, var(--wide));
}
li {
  gap: 0.25rem;
}
li > p + p {
  margin-top: 0.25rem;
}
.apart {
  margin-top: 0.375rem;
}
/* Right-aligned in the indent of its list. */
.mark {
  display: inline-block;
  box-sizing: border-box;
  width: var(--wide);
  margin-inline-start: calc(-1 * var(--indent));
  padding-inline-end: 0.125em;
  text-align: end;
  white-space: pre;
}
/* Thinner than the bars of the page itself: an answer, a question that is answered. */
blockquote {
  margin: 0;
  padding-inline-start: 0.75rem;
  border-inline-start: 1px solid var(--edge);
  color: var(--text-quiet, var(--muted));
}
a,
a:hover {
  color: var(--text-link, var(--blue));
  unicode-bidi: isolate;
}
:is(a, .table):focus-visible {
  outline-color: var(--text-link, var(--blue));
}
/* One's own stands out without its color too: bold, and a line below it. */
.name {
  padding: 0 0.1875em;
  border-radius: 4px;
  background: var(--text-code, var(--tile));
  color: var(--text-link, var(--navy));
  font-weight: 600;
  unicode-bidi: isolate;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}
mark.name {
  background: var(--gold-bright);
  color: var(--navy);
  font-weight: 700;
  text-decoration: underline 2px;
  text-underline-offset: 0.1875em;
}
/* At the end of a full line the padding stands in that of the bubble. */
code {
  padding: 0 0.25em;
  border-radius: 3px;
  background: var(--text-code, var(--tint));
  font-family: ui-monospace, 'SF Mono', Menlo, Consolas, var(--font), monospace;
  font-size: 0.875em;
  unicode-bidi: isolate;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}
/* The same light box in every bubble. */
.program {
  border: 1px solid var(--tile);
  border-radius: 8px;
  background: var(--tint);
  color: var(--ink);
}
/* Not close under the sender's name. */
.message-text > .program:first-child {
  margin-top: 0.25rem;
}
/* The label of the button ends where the code does. A message that is selected and copied has the code alone. */
.top {
  -webkit-user-select: none;
  user-select: none;
  padding-inline: 0.875rem 0.3125rem;
  border-bottom: 1px solid var(--tile);
}
.top > .grow {
  flex-basis: 4rem;
  color: var(--muted);
}
pre {
  margin: 0;
  border-radius: 0 0 7px 7px;
  padding: 0.5rem 0.875rem 0.625rem;
  overflow-x: auto;
  white-space: pre;
  overflow-wrap: normal;
}
pre.gaps {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
pre.gaps code {
  width: auto;
}
pre:focus-visible {
  outline-offset: -3px;
}
pre code {
  display: block;
  width: max-content;
  min-width: 100%;
  padding: 0;
  background: none;
}
.table {
  overflow-x: auto;
}
/* There is more at the right: seen beside empty cells and blanks, too. */
[data-more] {
  background: linear-gradient(to left, color-mix(in srgb, currentcolor 18%, transparent), transparent 1rem);
}
@media (forced-colors: active) {
  [data-more] {
    border-inline-end: 3px double;
  }
}
/* Lines between the rows only: a cell with four edges would look like a button. */
table {
  border-collapse: collapse;
}
/* A path or a name breaks last. */
th,
td {
  max-width: 20rem;
  overflow-wrap: break-word;
  padding: 0.25rem 1rem 0.25rem 0;
  border-bottom: 1px solid var(--text-line, var(--line));
  text-align: start;
  vertical-align: top;
}
/* The end of an address must not stand unseen at the right. */
:is(th, td) a {
  overflow-wrap: anywhere;
}
:is(th, td):last-child {
  padding-inline-end: 0;
}
tbody tr:last-child td {
  border-bottom: 0;
}
th {
  border-bottom: 2px solid var(--text-quiet, var(--muted));
}
.end {
  text-align: end;
}
.center {
  text-align: center;
}
/* Short: across the bubble it would look like the end of the message. */
hr {
  width: min(4rem, 100%);
  margin: 0.25rem 0;
  border: 0;
  border-top: 1px solid var(--text-line, var(--line));
}
</style>
