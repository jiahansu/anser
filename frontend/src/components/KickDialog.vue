<script setup lang="ts">
/** Membership is per group, so an agent in several groups is kicked from the ones picked here. */
import { computed, ref, watch } from 'vue'
import { api } from '../api/index.ts'
import type { GroupRef } from '../api/types.ts'
import { list, quoted, t } from '../i18n/index.ts'
import { toast } from '../lib/toast.ts'
import { useChats } from '../stores/chats.ts'
import { useDirectory } from '../stores/directory.ts'
import ConfirmDialog from './ConfirmDialog.vue'

export interface KickTarget {
  id: string
  name: string
  groups: GroupRef[]
  /** Not offline: only its own user and admins get this far. */
  online?: boolean
}
const target = defineModel<KickTarget | null>('target', { required: true })
/** The button that opened the dialog is gone with the member: the caller says where the focus goes. */
const emit = defineEmits<{ done: [] }>()
const directory = useDirectory()
const chats = useChats()
const open = ref(false)
const shown = ref<KickTarget | null>(null)
const picked = ref<string[]>([])
watch(target, (now) => {
  if (now) {
    shown.value = now
    picked.value = now.groups.map((group) => group.id)
  }
  open.value = !!now
})
watch(open, (now) => {
  if (!now) target.value = null
})
/** What a kick means: for the one group it is in, or as the question which of several; an agent that is online loses more. */
const effect = computed(() => {
  const agent = shown.value
  if (!agent) return ''
  if (agent.groups.length !== 1) return agent.online ? t('kick.severalOnline') : t('kick.several')
  const group = chats.label(agent.groups[0]!)
  return agent.online ? t('kick.oneOnline', { group }) : t('kick.one', { group })
})

async function run(): Promise<void> {
  const agent = shown.value
  if (!agent || !picked.value.length) return
  const left: string[] = []
  try {
    for (const gid of [...picked.value]) {
      await api.kick(gid, agent.id)
      picked.value = picked.value.filter((id) => id !== gid)
      left.push(chats.label(agent.groups.find((group) => group.id === gid)!))
    }
  } finally {
    if (left.length) void toast(t('kick.done', { name: agent.name, groups: list(left.map(quoted)) }))
    await directory.agentChanged(agent)
  }
}
</script>

<template>
  <ConfirmDialog v-model:open="open" :title="t('kick.title', { name: shown?.name ?? '' })" :action="t('common.action.kick')" danger :blocked="!picked.length" :run="run" @done="emit('done')">
    <template v-if="shown">
      <p v-if="shown.groups.length === 1">{{ effect }}</p>
      <fieldset v-else>
        <legend>{{ effect }}</legend>
        <label v-for="group in shown.groups" :key="group.id" class="check"
          ><input v-model="picked" type="checkbox" :value="group.id" />{{ chats.label(group) }}</label
        >
        <p v-if="!picked.length" class="small muted" role="status">{{ t('kick.none') }}</p>
      </fieldset>
    </template>
  </ConfirmDialog>
</template>

<style scoped>
fieldset {
  margin: 0;
  padding: 0;
  border: 0;
}
legend {
  padding: 0 0 0.375rem;
}
</style>
