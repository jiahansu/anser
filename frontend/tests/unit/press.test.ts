/** What counts as a long press and as a right click on a message (`lib/press.ts`), with the events a browser sends in its order. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, ref, type App } from 'vue'
import { usePress } from '../../src/lib/press.ts'

let app: App
let root: HTMLElement
let taps: string[]
let free = ''
const open = vi.fn((row: HTMLElement, _opener: HTMLElement, _spot: object, _held: boolean) => row.dataset.id !== 'mute')
const INNER = '<div class="bubble"><button class="opener"></button><p class="words">words</p><a href="#x">link</a><img alt=""><textarea></textarea><button class="tap">tap</button></div>'
const the = (what: string, id = 'one') => root.querySelector<HTMLElement>(`[data-id="${id}"] ${what}`)!

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  taps = []
  free = ''
  open.mockClear()
  root = document.body.appendChild(document.createElement('div'))
  app = createApp({
    setup() {
      const area = ref<HTMLElement>()
      usePress(area, open, () => free)
      return () => h('div', { ref: area, class: 'pane-body', innerHTML: ['one', 'two', 'mute'].map((id) => `<div data-id="${id}">${INNER}</div>`).join('') })
    },
  })
  app.mount(root)
  root.addEventListener('click', (event) => taps.push((event.target as HTMLElement).className))
})
afterEach(() => {
  app.unmount()
  root.remove()
  vi.useRealTimers()
})

function send(type: string, at: Element, over: Record<string, unknown> = {}): Event {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 100, clientY: 200, ...over })
  // jsdom has no pointer events.
  Object.assign(event, { pointerType: over.pointerType ?? 'touch', isPrimary: over.isPrimary ?? true })
  at.dispatchEvent(event)
  return event
}
const calls = () => open.mock.calls.map(([row, , , held]) => [row.dataset.id, held])

describe('a finger on a message', () => {
  it('that stays for half a second opens the menu beside it; lifting it is no tap', () => {
    send('pointerdown', the('.tap'))
    vi.advanceTimersByTime(499)
    expect(calls()).toEqual([])
    vi.advanceTimersByTime(1)
    expect(calls()).toEqual([['one', true]])
    expect(open.mock.calls[0]![2]).toEqual({ left: 76, top: 176, bottom: 224 })
    send('pointerup', the('.tap'))
    expect(send('click', the('.tap')).defaultPrevented).toBe(true)
    expect(taps).toEqual([])
    // The next one is a tap again, also when the browser made none of the first.
    send('click', the('.tap'))
    expect(taps).toEqual(['tap'])
  })
  it('that made no tap of the long press leaves the next tap alone', () => {
    send('pointerdown', the('.words'))
    vi.advanceTimersByTime(600)
    send('pointerup', the('.words'))
    vi.advanceTimersByTime(400)
    send('click', the('.tap'))
    expect(taps).toEqual(['tap'])
  })
  it('that moves, is lifted or is taken by a scroll opens nothing; one that trembles does', () => {
    const ends: [string, Record<string, unknown>][] = [['pointermove', { clientY: 211 }], ['pointerup', {}], ['pointercancel', {}]]
    for (const [type, over] of ends) {
      send('pointerdown', the('.words'))
      send(type, the('.words'), over)
      vi.advanceTimersByTime(2000)
    }
    expect(calls()).toEqual([])
    send('pointerdown', the('.words'))
    send('pointermove', the('.words'), { clientX: 106, clientY: 207 })
    vi.advanceTimersByTime(500)
    expect(calls()).toEqual([['one', true]])
  })
  it('on a link or a field, with a second finger, or where the text was given to the system, is not ours', () => {
    free = 'two'
    for (const [at, over] of [[the('a'), {}], [the('textarea'), {}], [the('.words'), { isPrimary: false }], [the('.words', 'two'), {}]] as const) {
      send('pointerdown', at, over)
      expect(send('selectstart', at).defaultPrevented).toBe(false)
      vi.advanceTimersByTime(1000)
      send('pointerup', at)
    }
    expect(calls()).toEqual([])
  })
  it('marks nothing meanwhile, and the menu that Android asks for is the same one, opened once', () => {
    send('pointerdown', the('.words'))
    expect(send('selectstart', the('.words')).defaultPrevented).toBe(true)
    vi.advanceTimersByTime(450)
    expect(send('contextmenu', the('.words')).defaultPrevented).toBe(true)
    vi.advanceTimersByTime(500)
    expect(calls()).toEqual([['one', true]])
    // After it was lifted nothing opens late.
    send('pointerup', the('.words'))
    send('contextmenu', the('.words'))
    expect(calls()).toHaveLength(1)
  })
})

describe('a mouse on a message', () => {
  const mouse = { pointerType: 'mouse' }
  const right = (at: Element, over = {}) => {
    send('pointerdown', at, { ...mouse, ...over })
    return send('contextmenu', at, { ...mouse, ...over }).defaultPrevented
  }
  it('opens ours with its right button, at the pointer, and never by staying', () => {
    expect(right(the('.words', 'two'))).toBe(true)
    expect(open.mock.calls[0]!.slice(2)).toEqual([{ left: 100, top: 200, bottom: 200 }, false])
    send('pointerdown', the('.words'), mouse)
    vi.advanceTimersByTime(2000)
    expect(calls()).toEqual([['two', false]])
  })
  it('of which there may also be a finger: then the menu has the entry for one', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    right(the('.words'))
    expect(calls()).toEqual([['one', true]])
  })
  it('is what a pen is with its side button', () => {
    const side = { pointerType: 'pen', button: 2 }
    send('pointerdown', the('.words'), side)
    vi.advanceTimersByTime(1000)
    expect(calls()).toEqual([])
    send('pointerup', the('.words'), side)
    expect(send('contextmenu', the('.words'), side).defaultPrevented).toBe(true)
    expect(open.mock.calls[0]!.slice(2)).toEqual([{ left: 100, top: 200, bottom: 200 }, false])
  })
  it('leaves the browser its own: over a link, a picture, a field, with Shift, and where there is nothing to do', () => {
    expect([the('a'), the('img'), the('textarea'), the('.words', 'mute'), root].map((at) => right(at))).toEqual([false, false, false, false, false])
    expect(right(the('.words'), { shiftKey: true })).toBe(false)
    expect(calls()).toEqual([['mute', false]])
  })
  it('leaves selected text its menu, by what was selected before the button went down', () => {
    const range = { getClientRects: () => [{ left: 90, right: 120, top: 190, bottom: 210 }] }
    const removeAllRanges = vi.fn()
    let isCollapsed = false
    vi.stubGlobal('getSelection', () => ({ isCollapsed, rangeCount: 1, getRangeAt: () => range, removeAllRanges }))
    expect(right(the('.words'))).toBe(false)
    expect(right(the('.words'), { clientX: 300 })).toBe(true)
    // A Mac selects the word under the pointer first: that selection is not kept.
    isCollapsed = true
    send('pointerdown', the('.words'), mouse)
    isCollapsed = false
    expect(send('contextmenu', the('.words'), mouse).defaultPrevented).toBe(true)
    expect(removeAllRanges).toHaveBeenCalledTimes(2)
    vi.unstubAllGlobals()
  })
})

it('the hidden button opens it for a key and for a screen reader, at the message', () => {
  send('click', the('.opener'))
  expect(calls()).toEqual([['one', false]])
  expect(taps).toEqual(['opener'])
})
