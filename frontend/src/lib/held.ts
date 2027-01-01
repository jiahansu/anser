/** Lists that sort themselves while somebody uses them. */
import { onBeforeUnmount, onBeforeUpdate, onUpdated, ref, type Ref } from 'vue'
import { REST_MS } from './rest.ts'

/** Whose menu is open: until it is closed nobody moves (`stay`). A finger may close it before its tap arrives, so the rows stay a
    moment longer: else the tap reaches another one. */
export function useHeld() {
  const held = ref<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  onBeforeUnmount(() => clearTimeout(timer))
  function hold(id: string, on: boolean): void {
    if (!on && held.value !== id) return
    clearTimeout(timer)
    if (on) held.value = id
    else timer = setTimeout(() => (held.value = undefined), REST_MS)
  }
  return { held, hold }
}

/** `now` in the order of `before`. Who comes meanwhile stands last. */
export function stay<T extends { id: string }>(now: T[], before: T[]): T[] {
  const at = new Map(before.map(({ id }, n) => [id, n]))
  return [...now].sort((a, b) => (at.get(a.id) ?? at.size) - (at.get(b.id) ?? at.size))
}

/** The browser takes the focus from a row that is moved: it gets it back. `rows`: the element around them, in this component. */
export function useKeptFocus(rows: Ref<HTMLElement | null | undefined>): void {
  let focused: HTMLElement | undefined
  onBeforeUpdate(() => void (focused = rows.value?.contains(document.activeElement) ? (document.activeElement as HTMLElement) : undefined))
  onUpdated(() => void (focused?.isConnected && document.activeElement === document.body && focused.focus({ preventScroll: true })))
}
