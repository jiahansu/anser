/** `busy`: a run is on its way; its answer may be older than what has been heard since. */
export type Coalesced = (() => Promise<void>) & { busy(): boolean }

/** At most one run at a time; calls during a run share one more run after it, so the last call always sees fresh data. */
export function coalesce(run: () => Promise<void>): Coalesced {
  let running: Promise<void> | null = null
  let queued: Promise<void> | null = null
  const start = (): Promise<void> => {
    running = run().finally(() => (running = null))
    return running
  }
  const load = () => {
    if (!running) return start()
    queued ??= running
      .catch(() => {})
      .then(() => {
        queued = null
        return start()
      })
    return queued
  }
  return Object.assign(load, { busy: () => !!(running || queued) })
}
