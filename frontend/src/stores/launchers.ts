import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { api } from '../api/index.ts'
import type { LauncherOut } from '../api/types.ts'
import { coalesce } from '../lib/coalesce.ts'

/** The caller's computers that have a launcher. */
export const useLaunchers = defineStore('launchers', () => {
  const all = ref<LauncherOut[] | null>(null)
  const load = coalesce(async () => void (all.value = (await api.launchers()).items))
  const byId = (id: string) => all.value?.find((one) => one.id === id) ?? null
  /** Where a new agent can be opened now. */
  const open = computed(() => (all.value ?? []).filter((one) => one.online && one.settings.new !== 'no' && one.clis.some((cli) => cli.new)))
  /** The computer that is there and knows this agent, and how. */
  function holder(aid: string) {
    for (const launcher of all.value ?? []) {
      const entry = launcher.agents.find(({ agent }) => agent.id === aid)
      if (entry && launcher.online) return { launcher, entry }
    }
    return null
  }
  return { all, load, byId, open, holder }
})
