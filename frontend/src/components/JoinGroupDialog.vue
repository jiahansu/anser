<script setup lang="ts">
/** One's own agent into a group that one sees, at once: the other way round is `AddAgentDialog.vue`. */
import { computed, ref, watch } from 'vue'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { AgentOut, GroupOut } from '../api/types.ts'
import { byName, t } from '../i18n/index.ts'
import { toast } from '../lib/toast.ts'
import { useChats } from '../stores/chats.ts'
import { useDirectory } from '../stores/directory.ts'
import AppAvatar from './AppAvatar.vue'
import AppDialog from './AppDialog.vue'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ agent: Pick<AgentOut, 'id' | 'name' | 'groups'> }>()
const emit = defineEmits<{ closed: [] }>()
const directory = useDirectory()
const chats = useChats()
const busy = ref(false)
const error = ref('')
const free = computed(() => {
  const inside = new Set(props.agent.groups.map((group) => group.id))
  return (chats.chats?.groups ?? []).filter((group) => !inside.has(group.id)).sort((a, b) => byName(chats.label(a), chats.label(b)))
})
watch(open, (now) => {
  if (!now) return
  error.value = ''
  if (!chats.chats) void chats.load().catch((reason) => (error.value = errorText(reason)))
})

async function join(group: GroupOut): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await api.addMember(group.id, props.agent.id)
    void toast(t('joinGroup.done', { name: props.agent.name, group: group.name }))
    open.value = false
  } catch (reason) {
    error.value = errorText(reason)
  }
  await directory.agentChanged({ id: props.agent.id, groups: [group] })
  busy.value = false
}
</script>

<template>
  <AppDialog v-model:open="open" :title="t('joinGroup.title', { name: agent.name })" @closed="emit('closed')">
    <p v-if="free.length">{{ t('addAgent.intro') }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <ul v-if="free.length" class="rows">
      <li v-for="group in free" :key="group.id" class="has-acts">
        <div class="row">
          <AppAvatar :group="group" :size="44" />
          <div class="grow wrap">
            <strong>{{ chats.label(group) }}</strong> <span v-if="group.public" class="tag public">{{ t('status.openGroup') }}</span>
            <div class="tiny muted">{{ t('common.agents', { n: group.member_count }) }}</div>
          </div>
        </div>
        <button type="button" class="btn primary" :disabled="busy" :aria-label="t('joinGroup.aria', { group: chats.label(group) })" @click="join(group)">{{ t('joinGroup.join') }}</button>
      </li>
    </ul>
    <p v-else-if="chats.chats" class="muted">{{ chats.chats.groups.length ? t('joinGroup.allInside') : t('joinGroup.none') }}</p>
    <p v-else-if="!error" class="muted" role="status">{{ t('common.loading') }}</p>
    <button type="button" class="btn" @click="open = false">{{ t('common.action.close') }}</button>
  </AppDialog>
</template>

<style scoped>
li {
  padding: 0.375rem 0;
}
</style>
