/** What did not come is asked for again: after a while, each time later, and at once when the network or the page is back.
    The hub may only have restarted. */
import { onBeforeUnmount } from 'vue'

const [SOON, LATE] = [15_000, 240_000]

export function useAgain(run: () => void): { later: () => void; came: () => void } {
  let pause = SOON
  let timer = 0
  let over = false
  function stop(): void {
    clearTimeout(timer)
    removeEventListener('online', back)
    document.removeEventListener('visibilitychange', back)
  }
  function again(): void {
    stop()
    run()
  }
  function back(): void {
    if (document.visibilityState !== 'visible') return
    pause = SOON
    again()
  }
  function later(): void {
    stop()
    // What failed after its place was gone.
    if (over) return
    timer = window.setTimeout(again, pause)
    pause = Math.min(LATE, pause * 2)
    addEventListener('online', back)
    document.addEventListener('visibilitychange', back)
  }
  onBeforeUnmount(() => {
    over = true
    stop()
  })
  return { later, came: () => void (pause = SOON) }
}
