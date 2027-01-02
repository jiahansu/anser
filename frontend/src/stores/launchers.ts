import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { api } from '../api/index.ts'
import type { LauncherOut } from '../api/types.ts'
import { coalesce } from '../lib/coalesce.ts'
import { noNewThere } from '../lib/launch.ts'

/** The caller's computers that have a launcher. */
export const useLaunchers = defineStore('launchers', () => {
  const all = ref<LauncherOut[] | null>(null)
  /** Of another account than before: an answer on its way is not for this one. */
  let account = 0
  const load = coalesce(async () => {
    const asked = account
    const { items } = await api.launchers()
    if (asked === account) all.value = items
  })
  function reset(): void {
    account++
    all.value = null
  }
  const byId = (id: string) => all.value?.find((one) => one.id === id) ?? null
  /** Where a new agent can be opened now. */
  const open = computed(() => (all.value ?? []).filter((one) => !noNewThere(one)))
  /** The computer that is there and knows this agent, and how. */
  function holder(aid: string) {
    for (const launcher of all.value ?? []) {
      const entry = launcher.agents.find(({ agent }) => agent.id === aid)
      if (entry && launcher.online) return { launcher, entry }
    }
    return null
  }
  /** It stands on one of them, with its presence. */
  const knows = (aid?: string | null) => !!aid && !!all.value?.some(({ agents }) => agents.some(({ agent }) => agent.id === aid))
  return { all, load, reset, byId, open, holder, knows }
})
