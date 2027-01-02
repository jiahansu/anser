/** Letting this computer in: its key is made here, the user proves themselves with the connect code, and presses on the page. Until they have answered
 * all questions that key lies beside the one that the launcher works with. */
import { existsSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { computer, FRESH, system } from './home.mjs'
import { Hub, Refused } from './hub.mjs'
import { makeKey } from './key.mjs'

/** What the user is told is not for them to guess at: `word` is the hub's or one of these. */
export class NotLetIn extends Error {
  /** @param {string} word */
  constructor(word) {
    super(word)
    this.word = word
  }
}

/** A setup that was broken off may have come so far already. @param {import('./home.mjs').Home} home @returns {Promise<string | null>} the account */
export async function begun(home) {
  if (!existsSync(home.path(FRESH))) return null
  const { status, account } = await new Hub(home.hub, home.key(FRESH)).pairing().catch((error) => {
    if (!(error instanceof Refused)) throw error
    return { status: error.word, account: undefined }
  })
  return status === 'active' ? (account ?? '') : null
}

/**
 * @param {import('./home.mjs').Home} home
 * @param {{code: string, version: string, show: (approval: string) => void, until?: AbortSignal, every?: number}} how `show`: the code to press
 * @returns {Promise<string>} the account whose agents may be opened here
 */
export async function pair(home, { code, version, show, until, every = 3000 }) {
  // One that is there is kept: the same key is the same launcher, whatever broke off the last time. A dead one is not.
  if (!existsSync(home.path(FRESH))) home.keepKey(makeKey(), FRESH)
  const who = { connect_code: code, computer: computer(), system: await system(), version }
  let hub = new Hub(home.hub, home.key(FRESH), until)
  let answer
  try {
    answer = await hub.pair(who)
  } catch (error) {
    if (!(error instanceof Refused)) throw error
    if (error.kind !== 'revoked') throw new NotLetIn(error.word)
    home.keepKey(makeKey(), FRESH)
    hub = new Hub(home.hub, home.key(FRESH), until)
    answer = await hub.pair(who).catch((second) => {
      throw second instanceof Refused ? new NotLetIn(second.word) : second
    })
  }
  if (answer.approval_code) show(answer.approval_code)
  for (;;) {
    /** @type {{status: string, account?: string}} */
    let now = { status: 'pending' }
    let wait = every
    try {
      now = await hub.pairing()
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      if (error.kind !== 'again') throw new NotLetIn(error.word)
      wait = Math.max(every, error.after ?? 0)
    }
    if (now.status === 'active') return now.account ?? ''
    if (now.status !== 'pending') throw new NotLetIn(now.status.toUpperCase())
    await sleep(wait, undefined, { signal: until })
  }
}
