<script setup lang="ts">
/** How one new agent is opened that another agent asked for: by whom, and as what. Kept on the card; it counts with the press there. */
import { computed, ref, watch } from 'vue'
import type { InviteChange, InvitedRun, LauncherOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import ActionRow from './ActionRow.ts'
import AppDialog from './AppDialog.vue'
import ModelFields from './ModelFields.vue'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ name: string; asker: string; id: string; run: InvitedRun; computer: LauncherOut; change?: InviteChange }>()
const emit = defineEmits<{ chosen: [change: InviteChange] }>()
const by = ref<'launcher' | 'agent'>('launcher')
const model = ref('')
const effort = ref('')
const remote = ref(true)
const cli = computed(() => props.computer.clis.find((one) => one.cli === props.run.cli))
watch(
  open,
  (now) => {
    if (!now) return
    const was = props.change ?? props.run
    by.value = (props.change ? props.change.by_agent : props.run.state === 'handed') ? 'agent' : 'launcher'
    model.value = was.model ?? ''
    effort.value = was.effort ?? ''
    remote.value = was.remote_control ?? props.computer.settings.remote_control
  },
  { immediate: true },
)
function choose(): void {
  const as = { model: model.value || null, effort: effort.value || null }
  const remoteToo = props.run.cli === 'claude-code' && by.value === 'launcher'
  emit('chosen', { invite_id: props.id, by_agent: by.value === 'agent', ...as, ...(remoteToo ? { remote_control: remote.value } : {}) })
  open.value = false
}
</script>

<template>
  <AppDialog v-model:open="open" :title="t('todo.invites.change.title', { name })">
    <form class="stack" novalidate @submit.prevent="choose">
      <label class="field"
        >{{ t('todo.invites.change.by') }}<select v-model="by" class="input">
          <option value="launcher">{{ computer.name }}</option>
          <option value="agent">{{ t('todo.invites.change.agent', { name: asker }) }}</option>
        </select></label
      >
      <ModelFields v-model:model="model" v-model:effort="effort" :cli="cli" />
      <label v-if="by === 'launcher' && run.cli === 'claude-code'" class="check"><input v-model="remote" type="checkbox" />{{ t('computer.launch.remote') }}</label>
      <ActionRow decision>
        <button type="button" class="btn" @click="open = false">{{ t('common.action.cancel') }}</button>
        <button type="submit" class="btn primary">{{ t('common.action.save') }}</button>
      </ActionRow>
    </form>
  </AppDialog>
</template>
