/** A row of actions without room: jsdom lays nothing out, so the widths are given here. */
import { beforeEach, expect, it, vi } from 'vitest'
import { createApp, createCommentVNode, h, nextTick, reactive } from 'vue'
import ActionRow from '../../src/components/ActionRow.ts'

/** What a label needs, and what the row can give in all. */
let [label, room] = [80, 300]
let resized: (width?: number) => void = () => {}
let wide = 0
const said = (root: Element) => [...root.querySelectorAll('button')].map((el) => el.textContent)

beforeEach(() => {
  ;[label, room] = [80, 300]
  document.body.innerHTML = ''
  vi.stubGlobal('ResizeObserver', class {
    constructor(run: () => void) {
      resized = (width = wide + 1) => {
        wide = width
        run()
      }
    }
    observe() {}
    disconnect() {}
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => room)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('actions')) return { width: wide, height: 44 } as DOMRect
    const row = this.parentElement!
    const columns = row.classList.contains('under') ? 1 : row.classList.contains('pairs') ? 2 : row.children.length
    return { width: row.classList.contains('measured') ? label : room / columns } as DOMRect
  })
})

/** Three buttons as a dialog has them, the first behind a `v-if`. */
function row(props: { decision?: boolean }) {
  const state = reactive({ away: true })
  const root = document.body.appendChild(document.createElement('div'))
  createApp({ render: () => h(ActionRow, props, () => [state.away ? h('button', 'away') : createCommentVNode('v-if'), h('button', 'back'), h('button', 'go')]) }).mount(root)
  return { root, state }
}

it('puts a decision under each other from the action on, and back, with the same buttons and the focus in place', async () => {
  const { root } = row({ decision: true })
  const [away, back, go] = root.querySelectorAll('button')
  expect([said(root), root.querySelector('.under')]).toEqual([['away', 'back', 'go'], null])
  back!.focus()
  label = 101
  resized()
  await nextTick()
  await nextTick()
  expect(said(root)).toEqual(['go', 'back', 'away'])
  expect([...root.querySelectorAll('button')]).toEqual([go, back, away])
  expect([document.activeElement, root.firstElementChild!.className]).toEqual([back, 'actions under'])
  label = 100
  resized()
  await nextTick()
  await nextTick()
  expect([said(root), document.activeElement, root.firstElementChild!.className]).toEqual([['away', 'back', 'go'], back, 'actions'])
})

it('takes less than a pixel for rounding', async () => {
  const { root } = row({ decision: true })
  resized(300)
  label = 101
  resized(300.8)
  await nextTick()
  await nextTick()
  expect(root.querySelector('.under')).toBeNull()
  resized(301)
  await nextTick()
  await nextTick()
  expect(root.querySelector('.under')).not.toBeNull()
})

it('leaves the focus where somebody else has put it meanwhile', async () => {
  const { root } = row({ decision: true })
  const field = document.body.appendChild(document.createElement('input'))
  root.querySelector('button')!.focus()
  label = 101
  resized()
  field.focus()
  await nextTick()
  await nextTick()
  expect([said(root), document.activeElement]).toEqual([['go', 'back', 'away'], field])
})

it('keeps the order of what is no decision', async () => {
  label = 101
  const { root } = row({})
  await nextTick()
  await nextTick()
  expect([said(root), root.firstElementChild!.className]).toEqual([['away', 'back', 'go'], 'actions under'])
})

it('keeps its buttons when one before them goes away', async () => {
  const { root, state } = row({ decision: true })
  const [, back, go] = root.querySelectorAll('button')
  go!.focus()
  state.away = false
  await nextTick()
  expect([...root.querySelectorAll('button')]).toEqual([back, go])
  expect(document.activeElement).toBe(go)
})

it('puts four of one entry two by two before under each other, and never three', async () => {
  const looks = async (n: number, need: number) => {
    label = need
    const root = document.body.appendChild(document.createElement('div'))
    createApp({ render: () => h(ActionRow, { pairs: true }, () => Array.from({ length: n }, (_, k) => h('button', String(k)))) }).mount(root)
    await nextTick()
    await nextTick()
    return root.firstElementChild!.className.trim()
  }
  expect([await looks(4, 75), await looks(4, 76), await looks(4, 150), await looks(4, 151)]).toEqual(['actions', 'actions pairs', 'actions pairs', 'actions under'])
  expect([await looks(3, 101), await looks(2, 150), await looks(2, 151)]).toEqual(['actions under', 'actions', 'actions under'])
})
