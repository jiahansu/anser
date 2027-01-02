<script setup lang="ts">
/** How one new agent is opened that another agent asked for: by whom, and as what. Kept on the card; it counts with the press there. */
import { computed, ref, watch } from 'vue'
import type { Brand, InviteChange, InvitedRun, LauncherCli, LauncherOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { brandLook } from '../lib/brand.ts'
import { cliName } from '../lib/launch.ts'
import ActionRow from './ActionRow.ts'
import AppDialog from './AppDialog.vue'
import ModelFields from './ModelFields.vue'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ name: string; asker: string; id: string; run: InvitedRun; computer: LauncherOut; change?: InviteChange }>()
const emit = defineEmits<{ chosen: [change: InviteChange] }>()
const by = ref<'launcher' | 'agent'>('launcher')
const cli = ref<Brand | ''>('')
const model = ref('')
const effort = ref('')
const remote = ref(true)
const clis = computed(() => props.computer.clis)
const chosen = computed(() => clis.value.find((one) => one.cli === cli.value))
/** The agent opens any that is there. */
const able = (one: LauncherCli) => one.new || by.value === 'agent'
const asSet = () => (model.value = effort.value = '')
watch(by, () => {
  if (chosen.value && able(chosen.value)) return
  cli.value = clis.value.find(able)?.cli ?? ''
  asSet()
})
watch(
  open,
  (now) => {
    if (!now) return
    const was = props.change ?? props.run
    by.value = (props.change ? props.change.by_agent : props.run.state === 'handed') ? 'agent' : 'launcher'
    cli.value = was.cli ?? props.run.cli ?? ''
    model.value = was.model ?? ''
    effort.value = was.effort ?? ''
    remote.value = was.remote_control ?? props.computer.settings.remote_control
  },
  { immediate: true },
)
function choose(): void {
  const as = { model: model.value || null, effort: effort.value || null }
  const remoteToo = cli.value === 'claude-code' && by.value === 'launcher'
  emit('chosen', { invite_id: props.id, by_agent: by.value === 'agent', ...(cli.value ? { cli: cli.value } : {}), ...as, ...(remoteToo ? { remote_control: remote.value } : {}) })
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
      <label class="field"
        >{{ t('common.label.cli') }}<select v-model="cli" class="input" @change="asSet">
          <option v-for="one in clis" :key="one.cli" :value="one.cli" :disabled="!able(one)">{{ able(one) ? brandLook(one.cli).label : cliName(one) }}</option>
        </select></label
      >
      <ModelFields v-model:model="model" v-model:effort="effort" :cli="chosen" />
      <label v-if="by === 'launcher' && cli === 'claude-code'" class="check"><input v-model="remote" type="checkbox" />{{ t('computer.launch.remote') }}</label>
      <ActionRow decision>
        <button type="button" class="btn" @click="open = false">{{ t('common.action.cancel') }}</button>
        <button type="submit" class="btn primary">{{ t('common.action.save') }}</button>
      </ActionRow>
    </form>
  </AppDialog>
</template>
