<script setup lang="ts">
/** Removal (section 2): out of every group at once, and the key dies. For the agent's own user and for admins, online or not. */
import { ref, watch } from 'vue'
import { api } from '../api/index.ts'
import type { GroupRef } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { toast } from '../lib/toast.ts'
import { useDirectory } from '../stores/directory.ts'
import ConfirmDialog from './ConfirmDialog.vue'

export interface RemoveTarget {
  id: string
  name: string
  groups: GroupRef[]
  /** The hub knows its conversation: only then it is the same agent that comes back. */
  linked: boolean
}
const target = defineModel<RemoveTarget | null>('target', { required: true })
const emit = defineEmits<{ done: [] }>()
const directory = useDirectory()
const open = ref(false)
/** Keeps the words while the dialog closes. */
const shown = ref<RemoveTarget | null>(null)
watch(target, (now) => {
  if (now) shown.value = now
  open.value = !!now
})
watch(open, (now) => {
  if (!now) target.value = null
})

async function run(): Promise<void> {
  const agent = shown.value
  if (!agent) return
  try {
    await api.removeAgent(agent.id)
    void toast(t('removeAgent.done', { name: agent.name }))
  } finally {
    await directory.agentChanged(agent)
  }
}
</script>

<template>
  <ConfirmDialog v-model:open="open" :title="t('removeAgent.title', { name: shown?.name ?? '' })" :action="t('common.action.remove')" danger :run="run" @done="emit('done')">
    <p>{{ t('removeAgent.effect') }}</p>
    <p>{{ t(shown?.linked ? 'removeAgent.returns' : 'removeAgent.final') }}</p>
  </ConfirmDialog>
</template>
