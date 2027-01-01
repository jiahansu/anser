/** What did not come is asked for again, as long as its place is there. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import { useAgain } from '../../src/lib/again.ts'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('asks each time later, and no more once its place is gone, also where it fails after that', () => {
  const run = vi.fn(() => later())
  let later = () => {}
  const app = createApp({ setup: () => (({ later } = useAgain(run)), () => null) })
  app.mount(document.createElement('div'))
  later()
  vi.advanceTimersByTime(15_000 + 30_000)
  expect(run).toHaveBeenCalledTimes(2)
  app.unmount()
  later()
  vi.advanceTimersByTime(3_600_000)
  dispatchEvent(new Event('online'))
  expect(run).toHaveBeenCalledTimes(2)
})
