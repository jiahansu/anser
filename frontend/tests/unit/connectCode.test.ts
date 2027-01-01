/** The connect code as its page keeps it (doc/architecture.md section 8): read again when the hub has a newer one, never
    given out once it is an old one, whatever the browser's clock says; the events, the retries and the replacement. */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type EffectScope } from 'vue'
import type { ConnectCodeOut, MeOut } from '../../src/api/types.ts'
import { useConnectCode, type ConnectCode } from '../../src/lib/connectCode.ts'
import { useSession } from '../../src/stores/session.ts'
import { fakeFetch, Reply } from './samples.ts'

const HALF_HOUR = 1800
const GET = 'GET /connect/code'
const POST = 'POST /connect/code'
const me = (over: Partial<MeOut> = {}): MeOut => ({ id: 'u-1', email: 'lin@example.com', display_name: 'lin', status: 'active', is_admin: false, created_at: '2026-01-01T00:00:00Z', last_login_at: null, ways: [], unconfirmed: false, withdrawable: false, picture: null, picture_from: null, picture_ways: [], news_seen: null, admins: null, ...over })
const answer = (n: number, renew_after = HALF_HOUR): ConnectCodeOut => ({ connect_code: `cc_k7q4m2x9bx6ttn7de3n${n}`, public_connect_code: `cc_k7q4m2x9pub1jcw2kr3${n}`, expires_at: `2026-01-01T0${n}:00:00Z`, renew_after })
const down = () => new Reply(503, { error: { code: 'UNAVAILABLE', message: 'Restarting.' } })
/** Answered when the test says so. */
function held<T>() {
  let give!: (value: T) => void
  const promise = new Promise<T>((resolve) => (give = resolve))
  return { promise, give }
}

let scope: EffectScope
let visible: DocumentVisibilityState
/** What the server answers next; the calls it got. */
const server = { next: (() => answer(1)) as () => unknown, swap: (() => answer(9)) as () => unknown, calls: [] as string[] }
const passes = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000)
const happens = (event: string) => (event === 'visibilitychange' ? document : window).dispatchEvent(new Event(event))
/** The clock moves while no timer runs: a laptop with its lid closed. */
const sleeps = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000)

async function open(): Promise<ConnectCode> {
  const code = scope.run(useConnectCode)!
  void code.read()
  await passes(0)
  return code
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-01-01T00:00:00Z') })
  setActivePinia(createPinia())
  useSession().me = me()
  scope = effectScope()
  visible = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible)
  let n = 0
  Object.assign(server, { next: () => answer(++n), swap: () => answer(9) })
  server.calls = fakeFetch({ [GET]: () => server.next(), [POST]: () => server.swap() }).calls
})
afterEach(() => {
  scope.stop()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('the connect code of the page', () => {
  it('is another one while the box for a public agent is ticked, without asking again', async () => {
    const ticked = ref(false)
    const code = scope.run(() => useConnectCode(() => ticked.value))!
    void code.read()
    await passes(0)
    const own = code.code.value
    ticked.value = true
    expect([own, code.code.value, server.calls]).toEqual([answer(1).connect_code, answer(1).public_connect_code, [GET]])
    ticked.value = false
    expect(code.code.value).toBe(own)
  })

  it('is there once the hub has given it, with the time it works until', async () => {
    const { promise, give } = held<unknown>()
    server.next = () => promise
    const code = await open()
    expect([code.code.value, code.failure.value]).toEqual(['', null])
    give(answer(1))
    await passes(0)
    expect([code.code.value, code.until.value]).toEqual([answer(1).connect_code, answer(1).expires_at])
  })

  it('is given out until the hub has a newer one, then not until that one is here', async () => {
    const code = await open()
    await passes(HALF_HOUR - 1)
    expect([code.code.value, server.calls]).toEqual([answer(1).connect_code, [GET]])
    const { promise, give } = held<unknown>()
    server.next = () => promise
    await passes(1)
    expect([code.code.value, server.calls]).toEqual(['', [GET, GET]])
    give(answer(2))
    await passes(0)
    expect(code.code.value).toBe(answer(2).connect_code)
    // And so on, for as long as the page is open.
    server.next = () => answer(3)
    await passes(HALF_HOUR)
    expect([code.code.value, server.calls.length]).toEqual([answer(3).connect_code, 3])
  })

  it.each([-3600, 3600])('goes by the time since the answer: a browser clock that is %i seconds off changes nothing', async (off) => {
    vi.setSystemTime(Date.now() + off * 1000)
    const code = await open()
    happens('focus')
    await passes(HALF_HOUR - 1)
    expect([code.code.value, server.calls.length]).toEqual([answer(1).connect_code, 1])
    await passes(1)
    expect([code.code.value, server.calls.length]).toEqual([answer(2).connect_code, 2])
  })

  it('does not ask without a pause when the hub names a time longer than a timer can hold', async () => {
    server.next = () => answer(1, 40 * 86_400)
    await open()
    await passes(86_400)
    expect(server.calls).toEqual([GET])
  })

  it.each(['visibilitychange', 'focus', 'pageshow', 'online'])('of a tab that slept past its time is gone at once on %s, and read again once for all events of the moment', async (event) => {
    const code = await open()
    sleeps(HALF_HOUR + 60)
    const { promise, give } = held<unknown>()
    server.next = () => promise
    happens(event)
    expect(code.code.value).toBe('')
    for (const other of ['visibilitychange', 'focus', 'pageshow', 'online']) happens(other)
    give(answer(2))
    await passes(0)
    expect([code.code.value, server.calls]).toEqual([answer(2).connect_code, [GET, GET]])
  })

  it('is looked at again when the page comes back in time, at most every five seconds, and stays there meanwhile', async () => {
    const code = await open()
    happens('focus')
    await passes(4)
    happens('focus')
    expect(server.calls).toHaveLength(1)
    await passes(1)
    const { promise, give } = held<unknown>()
    server.next = () => promise
    happens('focus')
    expect([code.code.value, server.calls.length]).toEqual([answer(1).connect_code, 2])
    give(answer(2))
    await passes(0)
    expect(code.code.value).toBe(answer(2).connect_code)
  })

  it('is not asked for by a page nobody sees', async () => {
    await open()
    sleeps(HALF_HOUR + 60)
    visible = 'hidden'
    happens('visibilitychange')
    happens('online')
    await passes(0)
    expect(server.calls).toEqual([GET])
  })

  it('is read again when the account was loaded again, and not for an account that is gone', async () => {
    const code = await open()
    useSession().me = me()
    await nextTick()
    await passes(0)
    expect([code.code.value, server.calls.length]).toEqual([answer(2).connect_code, 2])
    useSession().me = null
    await nextTick()
    await passes(0)
    expect(server.calls).toHaveLength(2)
  })

  it('that could not be read is tried again after 5, 15 and 60 seconds, then every 60, and the reason stays until one comes', async () => {
    server.next = down
    const code = await open()
    expect([code.code.value, code.failure.value]).toEqual(['', expect.objectContaining({ status: 503, code: 'UNAVAILABLE' })])
    for (const [n, wait] of [5, 15, 60, 60, 60].entries()) {
      await passes(wait - 1)
      expect([wait, server.calls.length]).toEqual([wait, n + 1])
      await passes(1)
      expect([wait, server.calls.length, code.failure.value !== null]).toEqual([wait, n + 2, true])
    }
    server.next = () => answer(4)
    await passes(60)
    expect([code.code.value, code.failure.value]).toEqual([answer(4).connect_code, null])
    // It starts from the front the next time.
    server.next = down
    const before = server.calls.length
    await passes(HALF_HOUR)
    expect([code.code.value, server.calls.length]).toEqual(['', before + 1])
    await passes(5)
    expect(server.calls).toHaveLength(before + 2)
  })

  it('that is still the newest is given out though a look at it failed, and no longer than that', async () => {
    const code = await open()
    await passes(HALF_HOUR - 10)
    server.next = down
    happens('focus')
    await passes(0)
    expect([code.code.value, code.failure.value !== null]).toEqual([answer(1).connect_code, true])
    await passes(10)
    expect(code.code.value).toBe('')
  })
})

describe('replacing the connect code', () => {
  it('gives the new one, and not the dead one while the hub is asked', async () => {
    const code = await open()
    const { promise, give } = held<unknown>()
    server.swap = () => promise
    const done = code.replace()
    expect(code.code.value).toBe('')
    // A second press has nothing to add.
    expect(await code.replace()).toBe(false)
    give(answer(9))
    expect(await done).toBe(true)
    expect([code.code.value, server.calls]).toEqual([answer(9).connect_code, [GET, POST]])
    // Its time counts from its own answer.
    server.next = () => answer(8)
    await passes(HALF_HOUR)
    expect(code.code.value).toBe(answer(8).connect_code)
  })

  it('is not undone by a read that was under way before it', async () => {
    const code = await open()
    await passes(5)
    const { promise, give } = held<unknown>()
    server.next = () => promise
    happens('focus')
    expect(await code.replace()).toBe(true)
    give(answer(1))
    await passes(0)
    expect(code.code.value).toBe(answer(9).connect_code)
  })

  it('asks once more after it when the account changed meanwhile: another page may have replaced it too', async () => {
    const code = await open()
    const { promise, give } = held<unknown>()
    server.swap = () => promise
    const done = code.replace()
    useSession().me = me()
    await nextTick()
    await passes(0)
    expect(server.calls).toEqual([GET, POST])
    server.next = () => answer(7)
    give(answer(9))
    await done
    await passes(0)
    expect([code.code.value, server.calls]).toEqual([answer(7).connect_code, [GET, POST, GET]])
  })

  it('that failed may have happened: the code at hand is not given out before the hub has said which it is', async () => {
    const code = await open()
    server.swap = down
    const { promise, give } = held<unknown>()
    server.next = () => promise
    await expect(code.replace()).rejects.toMatchObject({ code: 'UNAVAILABLE' })
    expect([code.code.value, server.calls]).toEqual(['', [GET, POST, GET]])
    give(answer(1))
    await passes(0)
    expect(code.code.value).toBe(answer(1).connect_code)
  })
})

describe('a page that was left', () => {
  it('asks for nothing any more: no timer, no event, no late answer', async () => {
    const code = await open()
    await passes(5)
    const { promise, give } = held<unknown>()
    server.next = () => promise
    happens('focus')
    scope.stop()
    give(answer(2))
    await passes(0)
    sleeps(HALF_HOUR)
    for (const event of ['visibilitychange', 'focus', 'pageshow', 'online']) happens(event)
    await code.read()
    await passes(2 * HALF_HOUR)
    expect(server.calls).toEqual([GET, GET])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('leaves the code nowhere: not in a store, the storage or the title', async () => {
    const code = await open()
    await code.replace()
    const kept = JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.title, location.href, useSession().$state])
    expect(kept).not.toContain('cc_')
  })
})
