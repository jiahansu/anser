/** Where a conversation stands while somebody answers a form in it. jsdom lays nothing out: heights are set here, and the
    scroll and resize events a browser would send are sent by hand, in its order (scroll, then resize). */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import type { MessageOut } from '../../src/api/types.ts'
import MessageList from '../../src/components/MessageList.vue'
import { i18n } from '../../src/i18n/index.ts'
import { useThreads } from '../../src/stores/threads.ts'
import { fakeFetch, formQuestion, message, question } from './samples.ts'

const WINDOW = 400
const LINE = 100
/** Of the message with the form; a step may change it. */
let tall = 600
let room = WINDOW
const observers: (() => void)[] = []
const resized = () => observers.forEach((run) => run())
let app: App | undefined
let root: HTMLElement
const seen: string[] = []

const height = (item: Element) => (item.querySelector('.question') ? tall : LINE)
const items = () => [...root.querySelectorAll('.item')]
const scroller = () => root.querySelector<HTMLElement>('.scroller')!
const top = (item: Element) => items().slice(0, items().indexOf(item)).reduce((sum, one) => sum + height(one), 0)
const total = () => items().reduce((sum, one) => sum + height(one), 0)

beforeEach(() => {
  setActivePinia(createPinia())
  tall = 600
  room = WINDOW
  seen.length = 0
  observers.length = 0
  root = document.body.appendChild(document.createElement('div'))
  vi.stubGlobal('ResizeObserver', class {
    constructor(run: () => void) {
      observers.push(run)
    }
    observe() {}
    disconnect() {}
  })
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  const is = (el: Element, name: string) => el.classList.contains(name)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return is(this, 'scroller') ? room : 0
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return is(this, 'item') ? height(this) : 0
  })
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    return is(this, 'scroller') ? total() : 0
  })
  let at = 0
  vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) {
    return is(this, 'scroller') ? at : 0
  })
  vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, value: number) {
    if (is(this, 'scroller')) at = Math.max(0, Math.min(value, total() - room))
  })
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const item = this.closest('.item')
    const [from, size] = item ? [top(item) - at, height(item)] : [0, room]
    return { top: from, bottom: from + size } as DOMRect
  })
  Element.prototype.scrollIntoView = function (this: Element) {
    const item = this.closest('.item')
    if (item) scroller().scrollTop = top(item)
  }
})
afterEach(() => {
  app?.unmount()
  root.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const scrolled = async () => {
  scroller().dispatchEvent(new Event('scroll'))
  await nextTick()
}
const arrive = async (...messages: MessageOut[]) => {
  for (const one of messages) useThreads().add('g:g-1', one)
  await nextTick()
  await nextTick()
}
const jump = () => root.querySelector('.jump')?.textContent.trim() ?? null
/** How far the end is below the window. */
const left = () => total() - scroller().scrollTop - room
const form = (over = {}) => message({ kind: 'question', question: question({ form: [formQuestion({ options: ['a', 'b'] }), formQuestion()], ...over }) })

/** Five short messages, then what `last` makes: the newest. */
async function open(last: () => MessageOut): Promise<void> {
  const all = [...Array.from({ length: 5 }, () => message()), last()]
  fakeFetch({ 'GET /groups/g-1/messages': () => ({ items: [...all].reverse(), next: null, later: null }) })
  app = createApp({ render: () => h(MessageList, { threadKey: 'g:g-1', name: 'Release', context: 'group', onSeen: (one: MessageOut) => void seen.push(one.id) }) }).use(i18n)
  app.mount(root)
  await new Promise((resolve) => setTimeout(resolve, 5))
}
const pick = async () => {
  root.querySelector<HTMLInputElement>('.choice input')!.click()
  await nextTick()
}

it('opens at the first line of a form that is taller than the window, and offers no way to an end that is no news', async () => {
  await open(form)
  expect([scroller().scrollTop, left(), jump(), seen]).toEqual([500, 200, null, []])
  // Somebody reads down to the buttons: still nothing to go to, and at the end it is read.
  scroller().scrollTop = 600
  await scrolled()
  expect([jump(), seen.length]).toEqual([null, 0])
  scroller().scrollTop = 700
  await scrolled()
  expect([jump(), seen.length]).toEqual([null, 1])
  // Up again and away from it, by hand: now there is a way back.
  scroller().scrollTop = 0
  await scrolled()
  expect(jump()).toBe('最新訊息')
})

it('opens at the end when the form fits, or is not for this reader', async () => {
  tall = 300
  await open(form)
  expect([left(), seen.length]).toEqual([0, 1])
  app!.unmount()
  tall = 600
  setActivePinia(createPinia())
  await open(() => form({ can_answer: false }))
  expect(left()).toBe(0)
})

it('holds still while a form is begun: counts what arrives, reads nothing, and says so', async () => {
  tall = 300
  await open(form)
  await pick()
  seen.length = 0
  const at = scroller().scrollTop
  await arrive(message(), message())
  resized()
  await nextTick()
  expect([scroller().scrollTop, jump(), seen]).toEqual([at, '2 則新訊息', []])
  // Its own answer brings the end into view, and what arrived with it.
  await arrive(message({ mine: true }))
  expect([left(), jump(), seen.length]).toEqual([0, null, 1])
})

it('is left alone by a step of another height, and shows no button for it', async () => {
  tall = 300
  await open(form)
  await scrolled()
  await pick()
  tall = 700
  // The step begins at its question: upwards from where the end was.
  scroller().scrollTop -= 40
  await scrolled()
  resized()
  await nextTick()
  expect([scroller().scrollTop, left(), jump()]).toEqual([360, 440, null])
  // Away from the form there is a way back.
  scroller().scrollTop = 50
  await scrolled()
  expect(jump()).toBe('最新訊息')
})

it('follows the talk past a form nobody has touched', async () => {
  tall = 300
  await open(form)
  await arrive(message())
  expect([left(), jump()]).toEqual([0, null])
})

it('knows that it is at the end before the scroll that led there is reported', async () => {
  await open(form)
  expect(left()).toBe(200)
  scroller().scrollTop = 10_000
  await arrive(message())
  expect([left(), jump()]).toEqual([0, null])
})

it('keeps the field in use in view when the keyboard takes room', async () => {
  await open(form)
  resized()
  const field = root.querySelector('textarea')!
  const shown: Element[] = []
  Element.prototype.scrollIntoView = function () {
    shown.push(this)
  }
  field.focus()
  resized()
  expect(shown).toEqual([])
  room = 150
  resized()
  expect(shown).toEqual([field])
})
