/** The hub, as the launcher reaches it: outgoing calls only, each with the launcher's key. What an answer means: contract, section 17. */

export const PROTOCOL = 1
const HELD_MS = 45_000

/** The hub did not take a call. `kind`: "revoked" ends the asking, nothing else does; "again" soon; "seldom" up to every ten minutes. */
export class Refused extends Error {
  /** @param {'revoked' | 'again' | 'seldom' | 'no'} kind @param {string} word @param {{close?: boolean, after?: number, status?: number}} [more] */
  constructor(kind, word, { close = false, after, status } = {}) {
    super(word)
    this.kind = kind
    this.word = word
    this.close = close
    this.after = after
    this.status = status
  }
}

/** @param {string} text @returns {string} the address without a slash at its end; only https, but for a hub on this very computer */
export function address(text) {
  const url = new URL(text.trim())
  const here = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && here)) throw new Error('The address of a hub begins with https://')
  if (url.username || url.password || url.search || url.hash) throw new Error('Only the address of the hub, nothing behind it')
  return url.origin + url.pathname.replace(/\/+$/, '')
}

export class Hub {
  /** @param {string} base @param {string} key @param {AbortSignal} [until] ends every call */
  constructor(base, key, until) {
    this.base = address(base)
    this.key = key
    this.until = until
  }

  /** @param {string} method @param {string} route @param {unknown} [body] @param {number} [timeout] @returns {Promise<any>} */
  async call(method, route, body, timeout = 30_000) {
    const limit = AbortSignal.timeout(timeout)
    let response, answer
    try {
      response = await fetch(`${this.base}/api/agent/launcher/${route}`, {
        method,
        // The key goes to this address and to no other.
        redirect: 'error',
        headers: { Authorization: `Bearer ${this.key}`, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: this.until ? AbortSignal.any([limit, this.until]) : limit
      })
      const text = await response.text()
      answer = response.ok && !text ? {} : parse(text)
    } catch {
      throw new Refused('again', 'NO_CONNECTION')
    }
    if (response.ok) {
      if (answer && typeof answer === 'object') return answer
      throw new Refused('again', 'NOT_A_HUB')
    }
    const { status } = response
    const word = typeof answer?.error?.code === 'string' ? answer.error.code : ''
    if (status === 401 && word === 'LAUNCHER_REVOKED') throw new Refused('revoked', word, { close: answer.error.close === true || answer.close === true, status })
    if (status === 429 || status >= 500) {
      const wait = Number(response.headers.get('retry-after'))
      throw new Refused('again', word || `HTTP_${status}`, { status, after: Number.isFinite(wait) && wait > 0 ? Math.min(wait, 3600) * 1000 : undefined })
    }
    if ([401, 403, 404, 409].includes(status)) throw new Refused('seldom', word || (status === 404 ? 'NO_LAUNCHERS_HERE' : `HTTP_${status}`), { status })
    throw new Refused('no', word || `HTTP_${status}`, { status })
  }

  /** @param {{connect_code: string, computer: string, system: {os: string, version: string}, version: string}} who
   * @returns {Promise<{status: string, approval_code?: string}>} */
  pair(who) {
    return this.call('POST', 'pair', { protocol: PROTOCOL, ...who })
  }

  /** @returns {Promise<{status: string, account?: string}>} */
  pairing() {
    return this.call('GET', 'pair')
  }

  /** Its own key is dead after this. */
  leave() {
    return this.call('DELETE', 'pair')
  }

  /** @param {string | null} list @param {string | null} [find] their marks */
  poll(list, find = null) {
    return this.call('POST', 'poll', { protocol: PROTOCOL, list, find }, HELD_MS + 20_000)
  }

  /** @param {Record<string, unknown>} state */
  report(state) {
    return this.call('POST', 'report', { protocol: PROTOCOL, ...state })
  }
}

/** @param {string} text @returns {any} */
function parse(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** How long to wait after a refusal: longer each time, at random, so that not all come back at once when a hub does. */
export class Patience {
  #round = 0
  /** @param {() => number} [chance] @param {number} [pace] less than 1 only in tests */
  constructor(chance = Math.random, pace = 1) {
    this.chance = chance
    this.pace = pace
  }

  /** @param {Refused} refused */
  next({ kind, after }) {
    const [least, most] = kind === 'again' ? [1000, 60_000] : [10_000, 600_000]
    const limit = Math.min(most, least * 2 ** this.#round)
    this.#round = Math.min(this.#round + 1, 12)
    return Math.max(after ?? 0, (limit / 2 + (this.chance() * limit) / 2) * this.pace)
  }

  over() {
    this.#round = 0
  }
}
