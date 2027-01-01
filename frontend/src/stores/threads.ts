import { defineStore } from 'pinia'
import { reactive, watch } from 'vue'
import { ApiError, errorText } from '../api/client.ts'
import { api, type Cursor } from '../api/index.ts'
import type { MessageOut, MessagePage } from '../api/types.ts'
import { locale } from '../i18n/index.ts'
import { coalesce } from '../lib/coalesce.ts'
import { current, onSight } from '../lib/lost.ts'

/** `g:` a group, `d:` the private chat with an agent, `p:` the one with a person, `h:` everything one agent sent or received. */
export type ThreadKey = `${'g' | 'd' | 'p' | 'h'}:${string}`

export interface Thread {
  /** Oldest first, whatever order the server uses. */
  items: MessageOut[]
  /** Cursor for older messages. */
  next: string | null
  /** Cursor for newer messages. Set: a window around a search hit, which new messages do not join. Null: up to the newest. */
  later: string | null
  /** The message a window was opened around. */
  anchor: string
  loaded: boolean
  loadingOlder: boolean
  loadingNewer: boolean
  error: string
}

/** Pages to follow back after a disconnect before giving up on closing the gap. */
const MAX_CATCH_UP = 10
/** What the server gives at once: a refresh reads that many of the newest messages again. */
const PAGE = 50

function ask(key: ThreadKey, cursor: Cursor = {}): Promise<MessagePage> {
  const id = key.slice(2)
  switch (key[0]) {
    case 'g':
      return api.groupMessages(id, cursor)
    case 'd':
      return api.direct(id, cursor)
    case 'p':
      return api.personMessages(id, cursor)
    default:
      return api.agentMessages(id, cursor)
  }
}
const fetchPage = (key: ThreadKey, cursor?: Cursor): Promise<MessagePage> => current(() => ask(key, cursor))

const later = (one: MessageOut, other: MessageOut) => Date.parse(one.created_at) > Date.parse(other.created_at)

export function mergeMessages(old: MessageOut[], fresh: MessageOut[]): MessageOut[] {
  const byId = new Map(old.map((message) => [message.id, message]))
  for (const message of fresh) byId.set(message.id, message)
  // Ids are UUIDv7: they break ties in time order.
  return [...byId.values()].sort(
    (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
}

export const useThreads = defineStore('threads', () => {
  const threads = reactive(new Map<ThreadKey, Thread>())
  /** What a thread's `error` words: kept, so that the sentence follows a change of language. */
  const failures = new Map<ThreadKey, unknown>()
  watch(
    locale,
    () => {
      for (const [key, state] of threads) if (state.error) state.error = errorText(failures.get(key))
    },
    { flush: 'sync' },
  )
  const refreshers = new Map<ThreadKey, () => Promise<void>>()
  /** Loading their newest page for the first time: its answer may be older than a hint that comes meanwhile. */
  const starting = new Set<ThreadKey>()
  const moving = new Map<string, Promise<void>>()
  const arrivals = new Set<(key: ThreadKey, messages: MessageOut[]) => void>()
  /** Question to reach on the next refresh, when it sits further back than the newest page. */
  const wanted = new Map<ThreadKey, string>()
  /** Read from scratch at the next load, as far back as they are shown. */
  const stale = new Set<ThreadKey>()
  onSight(() => {
    for (const [key, state] of threads) {
      // Only in these two can messages of more than one place stand.
      if (/^[gp]:/.test(key) || !(state.loaded || starting.has(key))) continue
      stale.add(key)
      void refresh(key).catch(() => {})
    }
  })

  function thread(key: ThreadKey): Thread {
    let found = threads.get(key)
    if (!found) {
      threads.set(key, { items: [], next: null, later: null, anchor: '', loaded: false, loadingOlder: false, loadingNewer: false, error: '' })
      found = threads.get(key)!
    }
    return found
  }

  function show(state: Thread, page: MessagePage, anchor = ''): void {
    Object.assign(state, { items: mergeMessages([], page.items), next: page.next, later: page.later, anchor, loaded: true, error: '' })
  }

  async function load(key: ThreadKey): Promise<void> {
    const anew = stale.delete(key)
    try {
      await read(key, anew)
    } catch (error) {
      if (anew) stale.add(key)
      throw error
    }
  }

  async function read(key: ThreadKey, anew: boolean): Promise<void> {
    const state = thread(key)
    if (state.loaded && state.later) {
      // The message it was opened at may be out of sight.
      if (anew) return around(key, state.anchor).catch((reason) => (reason instanceof ApiError && reason.status === 404 ? latest(key) : Promise.reject(reason)))
      // A window: only what is in it can have changed (receipts, the state of a question).
      const page = await fetchPage(key, { around: state.anchor })
      const shown = new Set(state.items.map((message) => message.id))
      state.items = mergeMessages(state.items, page.items.filter((message) => shown.has(message.id)))
      return
    }
    const known = new Set(state.items.map((message) => message.id))
    const [oldest, newest] = [state.items[0], state.items.at(-1)]
    const question = wanted.get(key)
    wanted.delete(key)
    let fresh: MessageOut[] = []
    let cursor: string | null = null
    let joined = false
    if (!state.loaded) starting.add(key)
    try {
      // As one: of a group lost between two pages, the first has messages.
      await current(async () => {
        fresh = []
        cursor = null
        for (let page = 0; page < MAX_CATCH_UP; page++) {
          const result = await ask(key, { before: cursor })
          fresh.push(...result.items)
          cursor = result.next
          joined = !anew && fresh.some((message) => known.has(message.id))
          const enough = joined || !state.loaded || (anew && (!oldest || fresh.some((message) => !later(message, oldest))))
          const found = !question || fresh.some((m) => m.kind === 'question' && m.question?.id === question)
          if ((found && enough) || !cursor || !result.items.length) break
        }
      })
    } catch (error) {
      if (!state.loaded && threads.get(key) === state) {
        failures.set(key, error)
        state.error = errorText(error)
      }
      throw error
    } finally {
      starting.delete(key)
    }
    // Forgotten meanwhile, or gone to a message far back: the newest page has no place in that window.
    if (threads.get(key) !== state || state.later) return
    const first = !state.loaded
    if (joined) {
      state.items = mergeMessages(state.items, fresh)
    } else {
      // Sent while it was read.
      state.items = mergeMessages(anew ? state.items.filter((message) => !known.has(message.id)) : [], fresh)
      state.next = cursor
    }
    state.loaded = true
    state.error = ''
    if (!first) {
      // What a group brings along that has come into sight is no news.
      const added = state.items.filter((message) => !known.has(message.id) && !(anew && newest && later(newest, message)))
      if (added.length) for (const listener of arrivals) listener(key, added)
    }
  }

  function refresh(key: ThreadKey): Promise<void> {
    let run = refreshers.get(key)
    if (!run) refreshers.set(key, (run = coalesce(() => load(key))))
    return run()
  }

  /** A question changed: refresh every loaded thread that shows it. */
  function refreshQuestion(id: string | undefined): void {
    for (const [key, state] of threads) {
      if (!state.loaded || (id && !state.items.some((message) => message.question?.id === id))) continue
      if (id) wanted.set(key, id)
      void refresh(key).catch(() => {})
    }
  }

  /** A message that changed where it stands (its file was deleted): read again in every loaded thread that shows it,
      however far back. `stale`: only where an ordinary refresh does not reach it. */
  async function refreshMessage(id: string, stale = false): Promise<void> {
    const shows = [...threads].filter(([, state]) => {
      const at = state.loaded ? state.items.findIndex((message) => message.id === id) : -1
      return at >= 0 && (!stale || !!state.later || state.items.length - at > PAGE)
    })
    await Promise.all(shows.map(([key, state]) => patch(key, state, id)))
  }

  /** The page around a message, for what is shown of it. Gives the ids that were read. */
  async function patch(key: ThreadKey, state: Thread, id: string): Promise<Set<string>> {
    const page = await fetchPage(key, { around: id })
    const shown = new Set(state.items.map((message) => message.id))
    state.items = mergeMessages(state.items, page.items.filter((message) => shown.has(message.id)))
    return new Set(page.items.map((message) => message.id))
  }

  /** Read again where an ordinary refresh does not reach them, or `all`. Not the whole thread: the reader keeps the place. */
  async function refreshFar(changed: (message: MessageOut) => boolean, all = false): Promise<void> {
    await Promise.all(
      [...threads].map(async ([key, state]) => {
        const far = state.loaded ? (all || state.later ? state.items : state.items.slice(0, -PAGE)) : []
        const due = new Set(far.filter(changed).map(({ id }) => id))
        for (const id of due) for (const read of await patch(key, state, id)) due.delete(read)
      }),
    )
  }
  /** Who may delete the files of a group has changed. */
  const refreshFiles = (gid: string) => refreshFar(({ group, file }) => group?.id === gid && file?.state === 'ready')
  /** People have other pictures than those named, or, none named, somebody has their first. */
  const refreshFaces = (before: string[]) =>
    refreshFar((message) => {
      const text = JSON.stringify(message)
      return !before.length || before.some((name) => text.includes(`/${name}"`))
    })

  /** The agents that wear something beside what they wrote. */
  const dressed = () => new Set([...threads.values()].flatMap(({ items }) => items.flatMap(({ sender }) => (sender.type === 'agent' && sender.id && sender.look ? sender.id : []))))
  const refreshLook = (aid: string) => refreshFar(({ sender }) => sender.id === aid && !!sender.look, true)

  /** The state of a file changed. */
  async function refreshFile(fid: string): Promise<void> {
    const ids = new Set([...threads.values()].flatMap((state) => state.items.filter((message) => message.file?.id === fid).map((message) => message.id)))
    await Promise.all([...ids].map((id) => refreshMessage(id)))
  }

  /** One step at a time per thread and direction; callers during it share it. */
  function step(key: ThreadKey, flag: 'loadingOlder' | 'loadingNewer', run: (state: Thread) => Promise<void>): Promise<void> {
    const state = thread(key)
    const id = `${flag}:${key}`
    let going = moving.get(id)
    if (!going) {
      state[flag] = true
      going = run(state).finally(() => {
        state[flag] = false
        moving.delete(id)
      })
      moving.set(id, going)
    }
    return going
  }

  /** One page further back. */
  function older(key: ThreadKey): Promise<void> {
    const cursor = thread(key).next
    if (!cursor) return Promise.resolve()
    return step(key, 'loadingOlder', async (state) => {
      const page = await fetchPage(key, { before: cursor })
      // Read from scratch meanwhile.
      if (state.next !== cursor) return
      state.items = mergeMessages(page.items, state.items)
      state.next = page.next
    })
  }

  /** One page forward, out of a window; at its end the thread follows new messages again. */
  function newer(key: ThreadKey): Promise<void> {
    const cursor = thread(key).later
    if (!cursor) return Promise.resolve()
    return step(key, 'loadingNewer', async (state) => {
      const page = await fetchPage(key, { after: cursor })
      if (state.later !== cursor) return
      state.items = mergeMessages(state.items, page.items)
      state.later = page.later
    })
  }

  /** The page around one message, in place of what was loaded: for a search hit however far back. */
  async function around(key: ThreadKey, id: string): Promise<void> {
    show(thread(key), await fetchPage(key, { around: id }), id)
  }

  /** Leave a window for the newest page. */
  async function latest(key: ThreadKey): Promise<void> {
    show(thread(key), await fetchPage(key))
  }

  function add(key: ThreadKey, message: MessageOut | undefined): void {
    const state = thread(key)
    // Sent from inside a window: go where the message is.
    if (state.loaded && state.later) void latest(key).catch(() => {})
    else if (message?.id && state.loaded) state.items = mergeMessages(state.items, [message])
    else void refresh(key).catch(() => {})
  }

  function onArrival(listener: (key: ThreadKey, messages: MessageOut[]) => void): () => void {
    arrivals.add(listener)
    return () => arrivals.delete(listener)
  }

  const shows = (gid: string) => threads.has(`g:${gid}`) || [...threads.values()].some(({ items }) => items.some(({ group }) => group?.id === gid))
  /** Only `forgetGroup` calls this. */
  function lose(gid: string): void {
    const key: ThreadKey = `g:${gid}`
    threads.delete(key)
    for (const held of [refreshers, failures, wanted, stale]) held.delete(key)
    for (const id of moving.keys()) if (id.endsWith(`:${key}`)) moving.delete(id)
    for (const state of threads.values()) if (state.items.some(({ group }) => group?.id === gid)) state.items = state.items.filter(({ group }) => group?.id !== gid)
  }

  function reset(): void {
    threads.clear()
    refreshers.clear()
    starting.clear()
    failures.clear()
    moving.clear()
    wanted.clear()
    stale.clear()
  }

  return { threads, starting, thread, refresh, refreshQuestion, refreshMessage, refreshFile, refreshFiles, refreshFaces, dressed, refreshLook, older, newer, around, latest, add, onArrival, shows, lose, reset }
})
