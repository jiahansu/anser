import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { ApiError } from '../api/client.ts'
import { LiveConnection } from '../api/events.ts'
import type { Hint } from '../api/types.ts'
import { endMissed, endPicture } from '../lib/faces.ts'
import { outdated } from '../lib/release.ts'
import { useChats } from './chats.ts'
import { useDirectory } from './directory.ts'
import { useLaunchers } from './launchers.ts'
import { useSession } from './session.ts'
import { useThreads, type ThreadKey } from './threads.ts'

/** May the message that a hint is about stand in this thread? A hint that names no place is about all of them. */
function concerns({ group_id: group, agent_id: agent, person_id: person }: Hint, key: ThreadKey): boolean {
  const id = key.slice(2)
  if (person) return key === `p:${person}`
  if (!group && !agent) return true
  switch (key[0]) {
    case 'g':
      return id === group
    // A group broadcast also belongs to the history of every member.
    case 'h':
      return !!group || id === agent
    default:
      return !group && key === `d:${agent}`
  }
}

const quiet = (promise: Promise<unknown>) => void promise.catch(() => {})

/** Turns hints from /api/events into refetches of what is on screen or already loaded. */
export const useLive = defineStore('live', () => {
  const connected = ref(true)
  /** Refused because too many tabs of this account are open. */
  const crowded = ref(false)
  /** The server has a newer page than this tab. */
  const newer = ref(false)
  /** Goes up when the accounts may have changed: they have no hint of their own but for a picture, the admins get `todo` for them. */
  const accountHints = ref(0)
  const session = useSession()
  const chats = useChats()
  const threads = useThreads()
  const directory = useDirectory()
  const launchers = useLaunchers()

  function refreshThreads(match: (key: ThreadKey) => boolean): void {
    for (const [key, state] of threads.threads) if ((state.loaded || threads.starting.has(key)) && match(key)) quiet(threads.refresh(key))
  }

  function refreshGroups(id?: string): void {
    directory.reloadGroups(id).forEach(quiet)
  }

  function refreshAgents(id?: string): void {
    directory.reloadAgents(id).forEach(quiet)
  }

  /** Not seen by this user, and the hub says what they wear all the same: to an administrator. Not asked for again at every hint. */
  const worn = new Set<string>()
  watch(
    () => [session.me?.id, session.me?.is_admin],
    () => worn.clear(),
  )
  /** Of an agent that this user does not see any more, what it wears goes from its messages too: only the hub knows, for it is in
      no list then. */
  async function refreshLooks(gid?: string, aid?: string): Promise<void> {
    if (aid) worn.delete(aid)
    await Promise.allSettled([...directory.reloadGroups(gid), ...directory.reloadAgents(aid)])
    for (const id of threads.dressed()) {
      if (directory.agent(id) || worn.has(id)) continue
      const reason: unknown = await directory.loadAgent(id).catch((error: unknown) => error)
      if (directory.agent(id)) continue
      await threads.refreshLook(id)
      if (reason instanceof ApiError && reason.status === 404 && threads.dressed().has(id)) worn.add(id)
    }
  }

  function refreshPeople(id?: string): void {
    directory.reloadPeople(id).forEach(quiet)
  }

  /** The details of groups say it too. A read mark comes as the same hint, and changes nothing there. */
  async function refreshWritable(id: string): Promise<void> {
    const chat = () => chats.chats?.people.find(({ person }) => person.id === id)
    if (chat()) await chats.load()
    const now = chat()
    for (const [gid, group] of directory.groups) {
      const shown = group.owner?.id === id ? group.owner_writable : group.people?.find((person) => person.id === id)?.writable
      if (shown !== undefined && shown !== (now && !now.disabled)) refreshGroups(gid)
    }
  }

  function handle(hint: Hint): void {
    // Everything but /me answers 403 until the account is active.
    if (hint.type !== 'me' && !session.active) return
    switch (hint.type) {
      case 'chats':
        quiet(chats.load())
        break
      case 'message':
        quiet(chats.load())
        refreshThreads((key) => concerns(hint, key))
        // Not a new one, but one that changed far back, where the refresh above does not look.
        if (hint.id) quiet(threads.refreshMessage(hint.id, true))
        break
      case 'group':
        quiet(chats.load())
        quiet(chats.loadTodo())
        quiet(refreshLooks(hint.group_id ?? hint.id))
        break
      case 'agent':
        quiet(chats.load())
        quiet(chats.loadTodo())
        quiet(refreshLooks(hint.group_id, hint.agent_id ?? hint.id))
        if (launchers.knows(hint.agent_id ?? hint.id)) quiet(launchers.load())
        break
      case 'join':
        quiet(chats.loadTodo())
        break
      case 'launcher':
        if (launchers.all) quiet(launchers.load())
        break
      case 'todo':
        accountHints.value++
        quiet(chats.loadTodo())
        break
      case 'question':
        quiet(chats.loadTodo())
        threads.refreshQuestion(hint.id)
        break
      case 'me':
        quiet(session.load())
        break
      case 'person':
        // Read by them, or an account that can be written to from now on, or no more.
        if (hint.person_id) quiet(refreshWritable(hint.person_id))
        refreshPeople(hint.person_id)
        break
      case 'face':
        if (hint.id) endPicture(hint.id)
        refreshAll()
        quiet(threads.refreshFaces(hint.id ? [hint.id] : []))
        break
    }
  }

  async function missedFaces(): Promise<void> {
    const gone = await endMissed()
    if (gone.length) await threads.refreshFaces(gone)
  }

  function refreshAll(): void {
    if (!session.active) return
    quiet(chats.load())
    quiet(chats.loadTodo())
    refreshThreads(() => true)
    refreshGroups()
    refreshAgents()
    refreshPeople()
    // The "public" mark of an agent that is only referred to comes from this list.
    if (!directory.agents) quiet(directory.loadAgents())
    if (launchers.all) quiet(launchers.load())
  }

  let opened = false
  /** An update restarts the server: only then can the page have changed. */
  async function compare(): Promise<void> {
    if (opened && !newer.value) newer.value = await outdated()
    opened = true
  }

  const connection = new LiveConnection({
    onHint: handle,
    onOpen: () => {
      void compare()
      quiet(session.load())
      refreshAll()
      // Hints were missed while the stream was away.
      accountHints.value++
      quiet(missedFaces())
    },
    onState: (state) => {
      connected.value = state
      if (state) crowded.value = false
    },
    onCrowded: () => (crowded.value = true),
    onUnauthorized: () => session.signedOut(),
  })
  const wake = () => {
    if (document.visibilityState === 'visible') connection.kick()
  }

  // An admin approved the account while this page was open.
  watch(
    () => session.active,
    (active) => active && refreshAll(),
  )

  function start(): void {
    connection.start()
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', wake)
  }

  function stop(): void {
    connection.stop()
    connected.value = true
    crowded.value = false
    window.removeEventListener('online', wake)
    document.removeEventListener('visibilitychange', wake)
  }

  return { connected, crowded, newer, accountHints, handle, start, stop }
})
