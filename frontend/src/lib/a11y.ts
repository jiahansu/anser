import { ref } from 'vue'

/** Text of the polite live region in App.vue. */
export const announcement = ref('')

let clearTimer: ReturnType<typeof setTimeout> | undefined
export function announce(text: string): void {
  // A repeated text must change the node to be read again.
  announcement.value = announcement.value === text ? `${text}\u00A0` : text
  clearTimeout(clearTimer)
  clearTimer = setTimeout(() => (announcement.value = ''), 8000)
}

/** `<html data-keys>`: whoever sits here moves with Tab. `:focus-visible` alone does not say so: it holds for everybody who
    typed a word before a script moved the focus. */
export function watchKeys(): void {
  const { documentElement: page } = document
  const early = { capture: true, passive: true }
  addEventListener('keydown', ({ key }) => void (key === 'Tab' && page.toggleAttribute('data-keys', true)), early)
  addEventListener('pointerdown', () => void page.toggleAttribute('data-keys', false), early)
}

/** Brings an element to the upper edge of the pane that scrolls it, or to the middle: there only what fits, or its first
    lines would stand above the pane. `scrollIntoView` also moves what stands around that pane: with large text or in a low
    window the page's header leaves the screen. */
export function scrollInPane(el: HTMLElement, to: 'start' | 'center' = 'start'): void {
  const pane = el.closest<HTMLElement>('.pane-body')
  if (!pane) return
  const [own, box] = [el.getBoundingClientRect(), pane.getBoundingClientRect()]
  pane.scrollTop += own.top - box.top - (to === 'center' && own.height < pane.clientHeight ? (pane.clientHeight - own.height) / 2 : parseFloat(getComputedStyle(el).scrollMarginTop) || 0)
}

export const isVisible = (el: Element | null): el is HTMLElement => el instanceof HTMLElement && el.getClientRects().length > 0
