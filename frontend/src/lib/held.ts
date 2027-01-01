/** Whose menu is open in a list that sorts itself: until it is closed nobody moves. A finger may close it before its tap arrives, so
    the rows stay a moment longer: else the tap reaches another one. */
import { onBeforeUnmount, ref } from 'vue'
import { REST_MS } from './rest.ts'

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
