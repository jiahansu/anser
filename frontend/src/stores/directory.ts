import { defineStore } from 'pinia'
import { computed, reactive, ref, watch } from 'vue'
import { ApiError, errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { AgentDetail, AgentOut, GroupDetail, StandingOut, UserRef } from '../api/types.ts'
import { byName, locale } from '../i18n/index.ts'
import { coalesce } from '../lib/coalesce.ts'
import { useChats } from './chats.ts'

/** Agents and groups by id. The lists are complete, so filtering needs no request. */
export const useDirectory = defineStore('directory', () => {
  /** In a group now, the public ones, and those without a session. */
  const agents = ref<AgentOut[] | null>(null)
  /** The ended ones too; read only when somebody asks for them. */
  const everyone = ref<AgentOut[] | null>(null)
  /** Groups that were opened, deleted ones included. */
  const groups = reactive(new Map<string, GroupDetail>())
  /** Those that run without a session, the disabled ones too: for the page that manages them. */
  const standing = ref<StandingOut[] | null>(null)
  /** Read one by one. Only these say where an agent runs. */
  const single = reactive(new Map<string, AgentDetail>())
  const loaders = new Map<string, () => Promise<void>>()
  /** Why `g:<id>` or `a:<id>` could not be read, for panes that only show it. */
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
    agents.value = (await api.agents()).items
  })
  const loadEveryone = coalesce(async () => {
    everyone.value = (await api.agents(true)).items
  })
  const loadStanding = coalesce(async () => {
    standing.value = (await api.standing()).items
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

  const loadGroup = (id: string) => once(`g:${id}`, async () => void groups.set(id, await api.group(id)), () => groups.delete(id))
  const loadAgent = (id: string) => once(`a:${id}`, async () => void single.set(id, await api.agent(id)), () => single.delete(id))

  const listed = computed(
    () => new Map([...[...groups.values()].flatMap((group) => group.members), ...(everyone.value ?? []), ...(agents.value ?? [])].map((item) => [item.id, item])),
  )
  const agent = (id: string): (AgentOut & Partial<AgentDetail>) | undefined => single.get(id) ?? listed.value.get(id)
  /** As it is now: `said`, by a message or not at all, may be old. */
  const isPublic = (id: string | null | undefined, said = false) => (id ? agent(id)?.public : undefined) ?? said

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

  function reset(): void {
    agents.value = null
    everyone.value = null
    standing.value = null
    groups.clear()
    single.clear()
    loaders.clear()
    failures.clear()
    reasons.clear()
  }

  return { agents, everyone, groups, standing, single, failures, owners, agent, isPublic, setPaused, agentChanged, loadAgents, loadEveryone, loadStanding, loadGroup, loadAgent, reset }
})
