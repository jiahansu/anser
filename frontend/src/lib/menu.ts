/** A button and the menu it opens (`LanguageSwitch.vue`, `MoreMenu.vue`): the browser's popover, which Esc and a press beside it
    close. Under the button, or above it where there is more room; arrows, Home and End go through it, Tab goes on from the
    button. The menu of a message (`MessageMenu.vue`) stands at a spot instead. Looks: `.pop-menu` and `.option` in
    `theme/app.css`. */
import { onBeforeUnmount, onUpdated, ref, type Ref } from 'vue'

interface Options {
  /** How many entries there are, one line each. */
  count: () => number
  /** The entry that has the focus first. */
  at?: () => number
  /** As wide as its words, with its right edge under the button's; else as wide as the button. */
  end?: boolean
  /** Where it stands, if not at the button: as wide as its words, inside the window. */
  spot?: () => Spot
}
export type Spot = Pick<DOMRect, 'left' | 'top' | 'bottom'>

export function useMenu(button: Ref<HTMLElement | undefined>, menu: Ref<HTMLElement | undefined>, { count, at = () => 0, end = false, spot }: Options) {
  const open = ref(false)

  /** Never higher than the room there is. */
  function place(): void {
    const { clientHeight, clientWidth } = document.documentElement
    const own = button.value?.getBoundingClientRect()
    const box = spot?.() ?? own!
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
    const [above, below] = [box.top - rem, clientHeight - box.bottom - rem]
    const down = below >= Math.min(above, (count() * 2.75 + 0.75) * rem)
    Object.assign(menu.value!.style, {
      ...(spot
        ? { left: `${Math.max(rem / 2, Math.min(box.left, clientWidth - menu.value!.offsetWidth - rem / 2))}px` }
        : end
          ? { right: `${clientWidth - own!.right}px`, maxWidth: `${own!.right - rem / 2}px` }
          : { left: `${own!.left}px`, width: `${own!.width}px` }),
      top: down ? `${box.bottom + rem / 4}px` : 'auto',
      bottom: down ? 'auto' : `${clientHeight - box.top + rem / 4}px`,
      maxHeight: `${down ? below : above}px`,
    })
  }
  function follow(on: boolean): void {
    const act = on ? window.addEventListener : window.removeEventListener
    act('resize', place)
    act('scroll', place, true)
  }
  onBeforeUnmount(() => follow(false))

  const entries = () => [...menu.value!.querySelectorAll<HTMLElement>('.option')]
  const onBefore = (event: Event) => void ((event as ToggleEvent).newState === 'open' && place())
  function onToggle(event: Event): void {
    open.value = (event as ToggleEvent).newState === 'open'
    follow(open.value)
    if (open.value) entries()[at()]?.focus()
  }
  // The entry with the focus is gone: what can be done changed meanwhile.
  onUpdated(() => void (open.value && document.activeElement === document.body && entries()[0]?.focus()))
  function onKey(event: KeyboardEvent): void {
    const all = entries()
    const now = all.indexOf(document.activeElement as HTMLElement)
    const next = { ArrowDown: (now + 1) % all.length, ArrowUp: (now - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[event.key]
    // The focus goes back to the button, and on from there.
    if (event.key === 'Tab') close()
    if (next === undefined) return
    event.preventDefault()
    all[next]!.focus()
  }
  function show(): void {
    menu.value!.showPopover()
    // Only now it has a width.
    if (spot) place()
  }
  /** Safari gives a pressed button no focus, so the browser would not bring it back there. */
  function close(): void {
    menu.value!.hidePopover()
    button.value?.focus({ preventScroll: true })
  }
  return { open, show, close, onBefore, onToggle, onKey }
}
