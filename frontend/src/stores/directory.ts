import { defineStore } from 'pinia'
import { computed, reactive, ref, watch } from 'vue'
import { ApiError, errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { AgentDetail, AgentLook, AgentOut, GroupDetail, PersonDetail, StandingOut, UserRef } from '../api/types.ts'
import { byName, locale } from '../i18n/index.ts'
import { coalesce, type Coalesced } from '../lib/coalesce.ts'
import { current } from '../lib/lost.ts'
import { useChats } from './chats.ts'
import { useDrafts } from './drafts.ts'
import { forgetGroup } from './forget.ts'

/** Agents and groups by id. The lists are complete, so filtering needs no request. */
export const useDirectory = defineStore('directory', () => {
  /** In a group now, the public ones, and those without a session. */
  const agents = ref<AgentOut[] | null>(null)
  /** The ended ones too; read only when somebody asks for them. */
  const everyone = ref<AgentOut[] | null>(null)
  /** Groups that were opened, deleted ones included. */
  const groups = reactive(new Map<string, GroupDetail>())
  /** Asked for and not there for this user: never was, or not any more. */
  const lost = reactive(new Set<string>())
  /** Those that run without a session, the disabled ones too: for the page that manages them. */
  const standing = ref<StandingOut[] | null>(null)
  /** Read one by one. Only these say where an agent runs. */
  const single = reactive(new Map<string, AgentDetail>())
  /** Those this user can write to in private, as many as the hub gives at once (`lib/people.ts`). */
  const people = ref<UserRef[] | null>(null)
  /** Whom a search found: where the list is not all of them, others. */
  const met = reactive(new Map<string, UserRef>())
  /** Read one by one: the other person of an open chat. */
  const persons = reactive(new Map<string, PersonDetail>())
  const loaders = new Map<string, Coalesced>()
  /** Why `g:<id>`, `a:<id>` or `p:<id>` could not be read, for panes that only show it. */
  const failures = reactive(new Map<string, string>())
  /** What each of them words: kept, so that the sentences follow a change of language. */
  const reasons = new Map<string, unknown>()
  watch(
    locale,
    () => {
      for (const key of failures.keys()) failures.set(key, errorText(reasons.get(key)))
    },
    { flush: 'sync' },
  )

  const loadAgents = coalesce(async () => {
    agents.value = (await current(() => api.agents())).items
  })
  const loadEveryone = coalesce(async () => {
    everyone.value = (await current(() => api.agents(true))).items
  })
  const loadStanding = coalesce(async () => {
    standing.value = (await current(() => api.standing())).items
  })

  function once(key: string, run: () => Promise<void>, gone: () => void): Promise<void> {
    let loader = loaders.get(key)
    if (!loader) {
      loader = coalesce(async () => {
        try {
          await run()
          failures.delete(key)
          reasons.delete(key)
        } catch (reason) {
          // Not there any more: nothing stale may stay on screen.
          if (reason instanceof ApiError && reason.status === 404) gone()
          reasons.set(key, reason)
          failures.set(key, errorText(reason))
          throw reason
        }
      })
      loaders.set(key, loader)
    }
    return loader()
  }

  /** The ids in `known`, and those that are being read, the first time too: of these a hint would be missed. */
  const reached = (kind: 'g:' | 'a:' | 'p:', known: string[]): string[] => {
    const first = [...loaders].filter(([key, load]) => key.startsWith(kind) && load.busy()).map(([key]) => key.slice(kind.length))
    return [...new Set([...known, ...first])]
  }

  async function readGroup(id: string): Promise<void> {
    groups.set(id, await current(() => api.group(id)))
    if (lost.delete(id)) useDrafts().regain(id)
  }
  const loadGroup = (id: string) => once(`g:${id}`, () => readGroup(id), () => forgetGroup(id))
  /** The groups that were opened, or of those only `id`. A lost one too: this user may have been let in (again). */
  const reloadGroups = (id?: string): Promise<void>[] => reached('g:', [...groups.keys(), ...lost]).filter((key) => !id || key === id).map(loadGroup)
  const loadAgent = (id: string) => once(`a:${id}`, async () => void single.set(id, await current(() => api.agent(id))), () => single.delete(id))
  /** Every list that was read, and the agents read one by one, or of those only `id`. */
  const reloadAgents = (id?: string): Promise<void>[] => [
    ...(agents.value || loadAgents.busy() ? [loadAgents()] : []),
    ...(everyone.value || loadEveryone.busy() ? [loadEveryone()] : []),
    ...(standing.value || loadStanding.busy() ? [loadStanding()] : []),
    ...reached('a:', [...single.keys()]).filter((key) => !id || key === id).map(loadAgent),
  ]

  const loadPeople = coalesce(async () => {
    people.value = (await api.writablePeople('')).items
  })
  const loadPerson = (id: string) => once(`p:${id}`, async () => void persons.set(id, await api.person(id)), () => persons.delete(id))
  /** The list if it was read, and the people read one by one, or of those only `id`. Also whom the hub did not give: they may
      be there now. */
  const reloadPeople = (id?: string): Promise<void>[] => [
    ...(people.value || loadPeople.busy() ? [loadPeople()] : []),
    ...reached('p:', [...persons.keys(), ...[...failures.keys()].filter((key) => key.startsWith('p:')).map((key) => key.slice(2))]).filter((key) => !id || key === id).map(loadPerson),
  ]

  const listed = computed(
    () => new Map([...[...groups.values()].flatMap((group) => group.members), ...(everyone.value ?? []), ...(agents.value ?? [])].map((item) => [item.id, item])),
  )
  const agent = (id: string): (AgentOut & Partial<AgentDetail>) | undefined => single.get(id) ?? listed.value.get(id)
  /** As it is now: `said`, by a message or not at all, may be old. */
  const isPublic = (id: string | null | undefined, said = false) => (id ? agent(id)?.public : undefined) ?? said
  /** The same of what it is seen by. */
  const worn = (one: { id: string | null; look: AgentLook | null }): AgentLook | null => ((one.id && agent(one.id)) || one).look

  const owners = computed<UserRef[]>(() => {
    const byId = new Map([...(everyone.value ?? []), ...(agents.value ?? [])].map((item) => [item.owner.id, item.owner] as const))
    return [...byId.values()].sort((a, b) => byName(a.name, b.name))
  })

  /** False is the user's confirmation; it also restarts the count of the hourly cap. */
  async function setPaused(id: string, paused: boolean): Promise<void> {
    try {
      await api.updateGroup(id, { paused })
    } finally {
      await Promise.allSettled([loadGroup(id), useChats().load(), useChats().loadTodo()])
    }
  }

  /** After a kick, a removal or the switch "public": everything that showed the agent. */
  async function agentChanged(target: { id: string; groups: { id: string }[] }): Promise<void> {
    const chats = useChats()
    const shown = target.groups.filter((group) => groups.has(group.id)).map((group) => loadGroup(group.id))
    await Promise.allSettled([chats.loadTodo(), chats.load(), agents.value ? loadAgents() : null, everyone.value ? loadEveryone() : null, standing.value ? loadStanding() : null, loadAgent(target.id), ...shown])
  }

  /** Only `forgetGroup` calls this. */
  function lose(gid: string): void {
    lost.add(gid)
    groups.delete(gid)
    const shown = [...(agents.value ?? []), ...(everyone.value ?? []), ...(standing.value ?? []), ...single.values(), ...[...groups.values()].flatMap(({ members }) => members)]
    for (const item of shown) item.groups = item.groups.filter((group) => group.id !== gid)
  }

  function reset(): void {
    agents.value = null
    everyone.value = null
    standing.value = null
    people.value = null
    met.clear()
    groups.clear()
    lost.clear()
    single.clear()
    persons.clear()
    loaders.clear()
    failures.clear()
    reasons.clear()
  }

  return { agents, everyone, groups, lost, standing, single, people, met, persons, failures, owners, agent, isPublic, worn, setPaused, agentChanged, loadAgents, loadEveryone, loadStanding, loadGroup, reloadGroups, loadAgent, reloadAgents, loadPeople, loadPerson, reloadPeople, lose, reset }
})
