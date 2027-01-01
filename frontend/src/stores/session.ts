import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { ApiError } from '../api/client.ts'
import { api, signInStart } from '../api/index.ts'
import type { MeOut, SignInWay } from '../api/types.ts'
import { coalesce } from '../lib/coalesce.ts'
import { wayOf } from '../lib/ways.ts'

/** This browser was signed in and did not sign out by hand: no secret, only "a silent sign-in is worth a try", and by which
    way. */
const WAS_HERE = 'anser.was_signed_in'
/** The button that was pressed: the way of the next session, if there is one. */
const PRESSED = 'anser.sign_in_way'
const TRIED = 'anser.silent_tried'
const TRY_EVERY_MS = 60_000

function stored(store: 'localStorage' | 'sessionStorage', key: string, value?: string | null): string | null {
  // Storage can be switched off; then every sign-in simply takes a click.
  try {
    if (value === undefined) return window[store].getItem(key)
    if (value === null) window[store].removeItem(key)
    else window[store].setItem(key, value)
  } catch {
    // Nothing to do.
  }
  return null
}

/** By which of its ways this browser signed in: the button pressed last, or what it was before. */
function wayHere(ways: SignInWay[]): SignInWay {
  const guesses = [stored('sessionStorage', PRESSED), stored('localStorage', WAS_HERE)].filter(Boolean).map(wayOf)
  return guesses.find((way) => ways.includes(way)) ?? ways[0] ?? 'microsoft'
}

/** The one way out of the page, apart from links. */
export const browser = {
  go(url: string): void {
    window.location.assign(url)
  },
}

export const useSession = defineStore('session', () => {
  const me = ref<MeOut | null>(null)
  /** False until the server has answered once, whatever the answer. */
  const known = ref(false)
  /** The last try to reach the server failed. */
  const unreachable = ref(false)
  /** The user signed out with the button: no way back in without a click. */
  const byHand = ref(false)
  /** On the way there and back; the page says so instead of standing empty. */
  const renewing = ref<SignInWay | null>(null)
  /** The page leaves, or is about to, and comes right back, signed in: what was being typed comes along. */
  const visiting = ref(false)
  const active = computed(() => me.value?.status === 'active')

  /** Sign-outs by hand in this tab. */
  let outs = 0

  const load = coalesce(async () => {
    const [before, here] = [outs, stored('localStorage', WAS_HERE)]
    try {
      const answer = await api.me()
      // Asked before a sign-out by hand, here or in another tab, and come after it: taken for news, it would undo it.
      const late = outs !== before || (here && !stored('localStorage', WAS_HERE))
      me.value = late ? null : answer
      if (!late) {
        byHand.value = false
        stored('localStorage', WAS_HERE, wayHere(answer.ways))
        stored('sessionStorage', PRESSED, null)
      }
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) {
        unreachable.value = true
        throw error
      }
      me.value = null
    }
    unreachable.value = false
    known.value = true
  })

  function signedOut(): void {
    me.value = null
    known.value = true
  }

  async function logout(): Promise<void> {
    await api.logout()
    outs++
    stored('localStorage', WAS_HERE, null)
    byHand.value = true
    signedOut()
  }

  async function rename(name: string): Promise<void> {
    await api.updateMe(name)
    await load()
  }

  async function fetchPicture(way: SignInWay): Promise<void> {
    const { to } = await api.askForPicture(way)
    visiting.value = true
    browser.go(to)
  }

  async function dropPicture(): Promise<void> {
    await api.dropPicture()
    await load()
  }

  /**
   * Section 9: a session ends after a day and comes back without a click, by the way it was made, while that account is alive.
   * True: the page is leaving for it. False: show the sign-in page.
   */
  async function renew(next: string): Promise<boolean> {
    const here = stored('localStorage', WAS_HERE)
    if (!here) return false
    const way = wayOf(here)
    // Once in a while only: a sign-in that works and a session that does not must not go round in circles.
    if (Date.now() - Number(stored('sessionStorage', TRIED) ?? 0) < TRY_EVERY_MS) return false
    const options = await api.authOptions().catch(() => null)
    if (!options?.[way]) return false
    stored('sessionStorage', TRIED, String(Date.now()))
    renewing.value = way
    browser.go(signInStart(way, safeNext(next), true))
    return true
  }

  const pressed = (way: SignInWay) => void stored('sessionStorage', PRESSED, way)

  return { me, known, unreachable, byHand, renewing, visiting, active, dropPicture, fetchPicture, load, logout, pressed, rename, renew, signedOut }
})

/** Only a path of this app; anything else could send the user to another site after sign-in. */
export function safeNext(next: unknown): string {
  return typeof next === 'string' && /^\/(?![/\\])/.test(next) && !/^\/(login|api)\b/.test(next) ? next : '/'
}
