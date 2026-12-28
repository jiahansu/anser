/** The connect code of the signed-in user, as ConnectPage shows it: read, renewed by itself, replaced (doc/architecture.md
    section 8, "The connect code on the page"). State of that page alone: never a store, storage, a URL, the title, a
    notification or a log. */
import { computed, onScopeDispose, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue'
import { api } from '../api/index.ts'
import type { ConnectCodeOut } from '../api/types.ts'
import { useSession } from '../stores/session.ts'
import { coalesce } from './coalesce.ts'

/** Seconds until a failed read is tried again; the last one from then on. */
const RETRY = [5, 15, 60]
/** A page that comes back says so by several events at once. */
const WAKE_EVERY_MS = 5000
/** What a timer can hold; a longer one would fire at once. */
const LONGEST_MS = 2 ** 31 - 1

export interface ConnectCode {
  /** Empty while there is none that is the newest: then no text carries one, and nothing is copied. */
  code: ComputedRef<string>
  /** Until when the hub takes it. */
  until: ComputedRef<string>
  /** Why the last read failed, until one succeeds: a try in between does not take the reason away. */
  failure: Ref<unknown>
  read(): Promise<void>
  /** False: one is under way already. Throws what the server refused with. */
  replace(): Promise<boolean>
}

/** The page starts it with the first `read()`; from then on it keeps itself fresh while the page is there.
    `forPublic`: the box for a public agent is ticked, which another code tells the hub. Both come with every answer. */
export function useConnectCode(forPublic: () => boolean = () => false): ConnectCode {
  const session = useSession()
  const held = shallowRef<ConnectCodeOut | null>(null)
  const newest = ref(false)
  const failure = shallowRef<unknown>(null)
  /** By the page's clock, counted from an answer: a wrong clock changes nothing. */
  let dueAt = 0
  let readAt = -Infinity
  let due: ReturnType<typeof setTimeout> | undefined
  let again: ReturnType<typeof setTimeout> | undefined
  let tries = 0
  /** Of the newest request: the answer to an earlier one is dropped. */
  let turn = 0
  let replacing = false
  /** A read was asked for while the code was being replaced. */
  let missed = false
  let gone = false

  function outdated(): void {
    newest.value = false
    failure.value = null
  }

  function take(answer: ConnectCodeOut): void {
    if (gone) return
    held.value = answer
    newest.value = true
    failure.value = null
    tries = 0
    clearTimeout(again)
    clearTimeout(due)
    const left = answer.renew_after * 1000
    dueAt = Date.now() + left
    due = setTimeout(renew, Math.min(left, LONGEST_MS))
  }

  const read = coalesce(async () => {
    if (gone) return
    if (replacing) {
      missed = true
      return
    }
    clearTimeout(again)
    readAt = performance.now()
    const mine = ++turn
    try {
      const answer = await api.connectCode()
      if (mine === turn) take(answer)
    } catch (reason) {
      if (gone || mine !== turn) return
      failure.value = reason
      again = setTimeout(read, RETRY[Math.min(tries++, RETRY.length - 1)]! * 1000)
    }
  })

  function renew(): void {
    outdated()
    void read()
  }

  async function replace(): Promise<boolean> {
    if (replacing) return false
    replacing = true
    // From here on the code at hand may be dead, and a read under way may still bring it.
    turn++
    outdated()
    try {
      take(await api.replaceConnectCode())
      return true
    } catch (reason) {
      // Whether it was replaced is not known: an answer can be lost on its way.
      missed = true
      throw reason
    } finally {
      replacing = false
      if (missed) void read()
      missed = false
    }
  }

  function wake(): void {
    if (document.visibilityState !== 'visible') return
    // A tab that slept: its timers did too.
    if (newest.value && Date.now() >= dueAt) renew()
    else if (performance.now() - readAt >= WAKE_EVERY_MS) void read()
  }

  // Replaced or ended elsewhere: a `me` hint has loaded the account again.
  watch(
    () => session.me,
    () => session.active && void read(),
  )
  document.addEventListener('visibilitychange', wake)
  for (const event of ['focus', 'pageshow', 'online']) window.addEventListener(event, wake)
  onScopeDispose(() => {
    gone = true
    clearTimeout(due)
    clearTimeout(again)
    document.removeEventListener('visibilitychange', wake)
    for (const event of ['focus', 'pageshow', 'online']) window.removeEventListener(event, wake)
  })

  return {
    code: computed(() => (!newest.value || !held.value ? '' : forPublic() ? held.value.public_connect_code : held.value.connect_code)),
    until: computed(() => held.value?.expires_at ?? ''),
    failure,
    read,
    replace,
  }
}
