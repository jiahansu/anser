/** The three ways to the menu of a message (`MessageMenu.vue`): the right mouse button, a long press of the finger, and its
    hidden button, which is for keys and screen readers. Not where the browser has a menu of its own that one may want: a link, a
    field, what is being answered; for the mouse also a picture and selected text, and with Shift anything. */
import { onBeforeUnmount, onMounted, type Ref } from 'vue'
import type { Spot } from './menu.ts'

const HOLD = 500
/** A finger is never quite still. */
const SLACK = 10
const OWN = 'a, input, textarea, select, video, audio, form, .options'
const DRAWN = 'img, canvas'

/** `byHand`: text can only be marked with a finger. False: nothing opened. */
type Open = (row: HTMLElement, opener: HTMLElement, spot: Spot, byHand: boolean) => boolean

export const onTouch = () => matchMedia('(pointer: coarse)').matches

/** `apart`: the row whose text is being selected by hand: there a long press is the system's. */
export function usePress(area: Ref<HTMLElement | undefined>, open: Open, apart: () => string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let start = { x: 0, y: 0 }
  /** The finger is down, and nothing says yet that it scrolls. */
  let pressing = false
  /** It opened the menu: what follows when it is lifted is no tap. */
  let held = false
  let touched = false
  let selected = false

  function stop(): void {
    clearTimeout(timer)
    timer = undefined
    pressing = false
  }
  const hit = (target: EventTarget | null, but: string) => (target instanceof Element && !target.closest(but) ? target.closest('.bubble')?.closest<HTMLElement>('[data-id]') : null)
  const openerOf = (row: Element) => row.querySelector<HTMLElement>('.opener')
  function at(row: HTMLElement, spot: Spot, byHand: boolean): boolean {
    const opener = openerOf(row)
    return !!opener && open(row, opener, spot, byHand)
  }

  /** Before the browser reacts: on a Mac a right click selects the word under it first. */
  function inSelection({ clientX: x, clientY: y }: PointerEvent): boolean {
    const all = getSelection()
    if (!all || all.isCollapsed || !all.rangeCount) return false
    return [...all.getRangeAt(0).getClientRects()].some((box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)
  }

  function onDown(event: PointerEvent): void {
    stop()
    held = false
    // With its side button a pen means what a mouse does with the right one.
    touched = event.pointerType !== 'mouse' && event.button !== 2
    selected = inSelection(event)
    if (!touched || !event.isPrimary) return
    const row = hit(event.target, OWN)
    if (!row || row.dataset.id === apart()) return
    pressing = true
    start = { x: event.clientX, y: event.clientY }
    timer = setTimeout(() => hold(row), HOLD)
  }
  function hold(row: HTMLElement): void {
    if (held || !pressing) return
    const { x, y } = start
    // Beside the finger, not under it.
    held = at(row, { left: x - 24, top: y - 24, bottom: y + 24 }, true)
  }
  const onMove = ({ clientX, clientY }: PointerEvent) => void (timer && Math.hypot(clientX - start.x, clientY - start.y) > SLACK && stop())
  function onUp(): void {
    stop()
    // The tap that a browser makes of it comes at once.
    if (held) setTimeout(() => (held = false), 400)
  }

  function onMenu(event: MouseEvent): void {
    const [own, had] = [event.target instanceof Element && event.target.matches('.opener'), selected]
    selected = false
    if (own) {
      event.preventDefault()
      return byKey(event.target as HTMLElement)
    }
    if (event.shiftKey) return
    const row = hit(event.target, touched ? OWN : `${OWN}, ${DRAWN}`)
    if (!row || row.dataset.id === apart()) return
    // Android says so itself, before or after the time is up.
    if (touched) {
      event.preventDefault()
      return hold(row)
    }
    if (had || !at(row, { left: event.clientX, top: event.clientY, bottom: event.clientY }, onTouch())) return
    event.preventDefault()
    getSelection()?.removeAllRanges()
  }

  /** Under the first line of the message, or of what is seen of it. */
  function byKey(opener: HTMLElement): void {
    const row = opener.closest<HTMLElement>('[data-id]')!
    const [box, pane] = [opener.closest('.bubble')!.getBoundingClientRect(), opener.closest('.pane-body')!.getBoundingClientRect()]
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
    const top = Math.max(box.top, pane.top)
    at(row, { left: box.left + rem, top, bottom: top + 2 * rem }, onTouch())
  }
  function onClick(event: MouseEvent): void {
    const { target } = event
    if (held) {
      held = false
      event.preventDefault()
      event.stopPropagation()
    } else if (target instanceof HTMLElement && target.matches('.opener')) byKey(target)
  }
  /** The system's own selection by a long press. Where the finger is the only pointer, `MessageBubble.vue` forbids it by style. */
  const onSelect = (event: Event) => void (pressing && event.preventDefault())

  const ways = { pointerdown: onDown, pointermove: onMove, pointerup: onUp, pointercancel: onUp, contextmenu: onMenu, click: onClick, selectstart: onSelect }
  onMounted(() => {
    for (const [name, way] of Object.entries(ways)) area.value?.addEventListener(name, way as (event: Event) => void, true)
  })
  onBeforeUnmount(stop)
}
