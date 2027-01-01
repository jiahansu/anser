/** After something has moved under the finger, the second tap of a double one must not reach what stands there now. */
import { onBeforeUnmount, ref } from 'vue'

export const REST_MS = 500

export function useRest() {
  const resting = ref(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  onBeforeUnmount(() => clearTimeout(timer))
  function rest(): void {
    resting.value = true
    clearTimeout(timer)
    timer = setTimeout(() => (resting.value = false), REST_MS)
  }
  return { resting, rest }
}
