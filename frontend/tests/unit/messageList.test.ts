/** Where a conversation stands while somebody answers a form in it. jsdom lays nothing out: heights are set here, and the
    scroll and resize events a browser would send are sent by hand, in its order (scroll, then resize). */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import type { MessageOut } from '../../src/api/types.ts'
import MessageList from '../../src/components/MessageList.vue'
import { i18n } from '../../src/i18n/index.ts'
import { newDraft } from '../../src/lib/forms.ts'
import { useDrafts } from '../../src/stores/drafts.ts'
import { useThreads } from '../../src/stores/threads.ts'
import { fakeFetch, formQuestion, message, question } from './samples.ts'

const WINDOW = 400
const LINE = 100
/** Of the message with the question; a step may change it. */
let tall = 600
let room = WINDOW
/** Of every other message: a badge that comes late can take a line of its own there. */
let line = LINE
/** The information of the group stands in its place: `display: none`, all measures are 0, the browser keeps its position. */
let covered = false
const observers: (() => void)[] = []
const resized = () => observers.forEach((run) => run())
let app: App | undefined
let root: HTMLElement
const seen: string[] = []

const height = (item: Element) => (covered ? 0 : item.querySelector('.question') ? tall : line)
const items = () => [...root.querySelectorAll('.item')]
const scroller = () => root.querySelector<HTMLElement>('.scroller')!
const top = (item: Element) => items().slice(0, items().indexOf(item)).reduce((sum, one) => sum + height(one), 0)
const total = () => items().reduce((sum, one) => sum + height(one), 0)

beforeEach(() => {
  setActivePinia(createPinia())
  tall = 600
  room = WINDOW
  line = LINE
  covered = false
  seen.length = 0
  observers.length = 0
  root = document.body.appendChild(document.createElement('div'))
  vi.stubGlobal('ResizeObserver', class {
    readonly #run: () => void
    constructor(run: () => void) {
      this.#run = run
      observers.push(run)
    }
    observe() {}
    disconnect() {
      observers.splice(observers.indexOf(this.#run), 1)
    }
  })
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  const is = (el: Element, name: string) => el.classList.contains(name)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return is(this, 'scroller') && !covered ? room : 0
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return is(this, 'item') ? height(this) : 0
  })
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    return is(this, 'scroller') ? total() : 0
  })
  let at = 0
  vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) {
    return is(this, 'scroller') && !covered ? at : 0
  })
  vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, value: number) {
    if (is(this, 'scroller') && !covered) at = Math.max(0, Math.min(value, total() - room))
  })
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(() => (covered ? [] : [{}]) as unknown as DOMRectList)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const item = this.closest('.item')
    const [from, size] = covered ? [0, 0] : item ? [top(item) - at, height(item)] : [0, room]
    return { top: from, bottom: from + size, height: size } as DOMRect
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
/** What the button to the newest message says; it shows an arrow, and a number once there are new ones. */
const jump = () => root.querySelector('.jump')?.getAttribute('aria-label') ?? null
/** How far the end is below the window. */
const left = () => total() - scroller().scrollTop - room
const form = (over = {}) => message({ kind: 'question', question: question({ form: [formQuestion({ options: ['a', 'b'] }), formQuestion()], ...over }) })

/** Five short messages, then what `last` makes: the newest. */
async function open(last: () => MessageOut, found?: 'last' | 'third', after?: () => MessageOut): Promise<void> {
  const all = [...Array.from({ length: 5 }, () => message()), last()]
  const target = found && all.at(found === 'last' ? -1 : 2)!.id
  if (after) all.push(after())
  fakeFetch({ 'GET /groups/g-1/messages': () => ({ items: [...all].reverse(), next: null, later: null }) })
  app = createApp({ render: () => h(MessageList, { threadKey: 'g:g-1', name: 'Release', context: 'group', target, onSeen: (one: MessageOut) => void seen.push(one.id) }) }).use(i18n)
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

it('calls nothing new when the newest message went away with its group', async () => {
  await open(message, undefined, () => message({ group: { id: 'g-2', name: 'Lost' } }))
  await scrolled()
  scroller().scrollTop = 0
  await scrolled()
  expect(jump()).toBe('最新訊息')
  useThreads().lose('g-2')
  await new Promise((resolve) => setTimeout(resolve, 5))
  expect([items().length, jump()]).toEqual([6, '最新訊息'])
})

it('stays at the first line of that form when what comes late changes the heights', async () => {
  await open(form)
  await scrolled()
  // The badge of the lead in every message above, and the message box.
  line = 130
  room = 300
  resized()
  await scrolled()
  expect([scroller().scrollTop, jump(), seen]).toEqual([650, null, []])
  // A message behind it is counted, not gone to.
  await arrive(message())
  resized()
  expect([scroller().scrollTop, jump()]).toEqual([650, '1 則新訊息'])
})

it('moves nothing when that form is settled elsewhere', async () => {
  let asked!: MessageOut
  await open(() => (asked = form()))
  await arrive({ ...asked, question: { ...asked.question!, status: 'answered', can_answer: false } })
  expect(root.querySelector('.form')).toBeNull()
  resized()
  await nextTick()
  // Its answers open below: there is something to go to now.
  expect([scroller().scrollTop, left(), jump()]).toEqual([500, 200, '最新訊息'])
})

it('keeps the end again once that form is settled and all of it is in view', async () => {
  let asked!: MessageOut
  await open(() => (asked = form()))
  await arrive({ ...asked, question: { ...asked.question!, status: 'answered', can_answer: false } })
  // What the browser does with a card that got shorter.
  tall = 150
  scroller().scrollTop = 500
  await scrolled()
  resized()
  expect(left()).toBe(0)
  room = 200
  resized()
  await nextTick()
  expect([left(), jump()]).toEqual([0, null])
})

it('says that there is more when a form that counted as at the end grows with its answers', async () => {
  tall = 430
  let asked!: MessageOut
  await open(() => (asked = form()))
  await arrive({ ...asked, question: { ...asked.question!, status: 'answered', can_answer: false } })
  tall = 800
  resized()
  await nextTick()
  expect([scroller().scrollTop, jump()]).toEqual([500, '最新訊息'])
})

it('finds the place of a form again that was half filled on an earlier visit', async () => {
  let asked!: MessageOut
  await open(() => {
    asked = form()
    const draft = newDraft(asked.question!.form!)
    draft.answers[0]!.picked = ['a']
    useDrafts().forms.set(asked.question!.id, draft)
    return asked
  })
  expect(root.querySelector('.form')!.matches('[data-begun]')).toBe(true)
  line = 130
  resized()
  expect(scroller().scrollTop).toBe(650)
})

it('leaves whoever answers without a pointer or a key where they go afterwards', async () => {
  await open(form)
  await pick()
  tall = 650
  resized()
  scroller().scrollTop = 50
  await scrolled()
  await arrive(message())
  resized()
  expect(scroller().scrollTop).toBe(50)
})

it('reads what a higher window brings into view, and takes the button away for that reason only', async () => {
  await open(form)
  await arrive(message())
  resized()
  await nextTick()
  expect([jump(), seen]).toEqual(['1 則新訊息', []])
  room = 680
  resized()
  await nextTick()
  expect([left(), jump(), seen.length]).toEqual([20, null, 1])
})

it('goes to the first line of a form that fits only until the message box is there', async () => {
  room = 700
  await open(form)
  expect(left()).toBe(0)
  room = 400
  resized()
  await scrolled()
  expect([scroller().scrollTop, left(), jump()]).toEqual([500, 200, null])
})

it('does not take it for the reader when the browser moves the end along', async () => {
  await open(form)
  // A window so high that nothing is left below, then the message box.
  room = 700
  scroller().scrollTop = 500
  resized()
  await scrolled()
  expect([scroller().scrollTop, left()]).toEqual([400, 0])
  room = 400
  resized()
  expect(scroller().scrollTop).toBe(500)
  // Both in one frame: only the scroll is told, and only when the heights are others again.
  scroller().scrollTop = 460
  line = 110
  await scrolled()
  resized()
  expect(scroller().scrollTop).toBe(550)
})

it('does not slide to the end of a form that is a little taller than the window', async () => {
  tall = 430
  await open(form)
  resized()
  await scrolled()
  expect([scroller().scrollTop, left()]).toEqual([500, 30])
})

it.each(['pointerdown', 'keydown'])('leaves the place to the reader from the first %s on', async (act) => {
  room = 700
  await open(form)
  document.dispatchEvent(new Event(act))
  // The keyboard of a phone, or a message box that grows with what is written: the end stays in view.
  room = 400
  resized()
  expect(left()).toBe(0)
})

it('does not pull back whoever has scrolled away', async () => {
  await open(form)
  scroller().scrollTop = 420
  await scrolled()
  line = 130
  resized()
  expect(scroller().scrollTop).toBe(420)
})

it('opens a search hit in the middle, and one that is taller than the window at its first line', async () => {
  await open(form, 'third')
  expect(scroller().scrollTop).toBe(50)
  app!.unmount()
  setActivePinia(createPinia())
  await open(form, 'last')
  expect([scroller().scrollTop, jump()]).toEqual([500, null])
  line = 130
  resized()
  expect(scroller().scrollTop).toBe(650)
})

it('offers the way to the newest message from a search hit, unless that is the newest and a form', async () => {
  // A question to somebody else: as tall, without a form here.
  await open(() => form({ can_answer: false }), 'last')
  expect(jump()).toBe('最新訊息')
  room = 340
  resized()
  await nextTick()
  expect([scroller().scrollTop, jump()]).toEqual([500, '最新訊息'])
})

it('offers it from an older form, too', async () => {
  await open(form, 'last', message)
  resized()
  await nextTick()
  expect([scroller().scrollTop, jump()]).toEqual([500, '最新訊息'])
})

/** On a narrow page: to the information of the group, and back by its arrow or by the browser's own way. */
const cover = () => {
  covered = true
  resized()
}
const uncover = async (tapped: boolean) => {
  if (tapped) document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  covered = false
  resized()
  await nextTick()
}
describe.each([['its arrow', true], ['the browser', false]])('covered by the information of the group, and back by %s', (_, tapped) => {
  it('stands where it stood, and tells of what came', async () => {
    await open(form)
    cover()
    await arrive(message())
    await uncover(tapped)
    expect([scroller().scrollTop, jump(), seen]).toEqual([500, '1 則新訊息', []])
  })

  it('stands at a form that was begun, too', async () => {
    await open(form)
    await pick()
    cover()
    await arrive(message())
    await uncover(tapped)
    expect([scroller().scrollTop, jump(), seen]).toEqual([500, '1 則新訊息', []])
  })

  it('stands where somebody reads further up', async () => {
    await open(message)
    await scrolled()
    scroller().scrollTop = 20
    await scrolled()
    seen.length = 0
    cover()
    await arrive(message())
    await uncover(tapped)
    expect([scroller().scrollTop, jump(), seen]).toEqual([20, '1 則新訊息', []])
  })

  it('shows a form that came meanwhile from its first line', async () => {
    await open(message)
    seen.length = 0
    cover()
    await arrive(form())
    await uncover(tapped)
    expect([scroller().scrollTop, left(), jump(), seen]).toEqual([600, 200, null, []])
  })

  it('goes on at the end if it stood there', async () => {
    await open(message)
    cover()
    await arrive(message())
    await uncover(tapped)
    expect([left(), jump()]).toEqual([0, null])
  })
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
