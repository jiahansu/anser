<script setup lang="ts">
/** A new agent for a group, opened on a computer of this user. Where and as what: as it is set there, unless something else is chosen. */
import { computed, ref, watch } from 'vue'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { Brand, LaunchedAgent } from '../api/types.ts'
import { byName, t } from '../i18n/index.ts'
import { brandLook } from '../lib/brand.ts'
import { toast } from '../lib/toast.ts'
import { useChats } from '../stores/chats.ts'
import { useLaunchers } from '../stores/launchers.ts'
import { useSession } from '../stores/session.ts'
import ActionRow from './ActionRow.ts'
import AppDialog from './AppDialog.vue'
import FoldBox from './FoldBox.vue'

const open = defineModel<boolean>('open', { required: true })
/** Without one it is asked for. */
const props = defineProps<{ gid?: string }>()
const chats = useChats()
const launchers = useLaunchers()
const session = useSession()
const name = ref('')
const group = ref('')
const lid = ref('')
/** `f:` a folder that is allowed there, `a:` the one of an agent. */
const folder = ref('')
const cli = ref<Brand | ''>('')
const model = ref('')
const effort = ref('')
const remote = ref(true)
const busy = ref(false)
const error = ref('')

const computer = computed(() => launchers.open.find((one) => one.id === lid.value) ?? null)
/** Each folder once: of those with an agent the one that is in this group first. */
const folders = computed(() => {
  const at = computer.value
  if (!at) return []
  const here = (entry: LaunchedAgent) => entry.agent.groups.some(({ id }) => id === group.value)
  const named = new Map<string, { value: string; label: string }>()
  for (const { id, label } of at.settings.new === 'folders' ? at.folders : []) named.set(label, { value: `f:${id}`, label })
  for (const { agent, folder: label } of [...at.agents].sort((a, b) => Number(here(b)) - Number(here(a)) || byName(a.agent.name, b.agent.name)))
    if (label && !named.has(label)) named.set(label, { value: `a:${agent.id}`, label })
  return [...named.values()]
})
const clis = computed(() => (computer.value?.clis ?? []).filter((one) => one.new))
const chosen = computed(() => clis.value.find((one) => one.cli === cli.value))
watch(open, (now) => {
  if (!now) return
  error.value = name.value = ''
  group.value = props.gid ?? ''
  lid.value = launchers.open[0]?.id ?? ''
})
watch([open, lid, group], () => (folder.value = folders.value[0]?.value ?? ''))
watch([open, lid], () => {
  cli.value = clis.value[0]?.cli ?? ''
  remote.value = computer.value?.settings.remote_control ?? true
})
watch(cli, () => (model.value = effort.value = ''))

async function start(): Promise<void> {
  if (busy.value || !computer.value) return
  busy.value = true
  error.value = ''
  const [kind, id] = [folder.value.slice(0, 1), folder.value.slice(2)]
  try {
    await api.startAgent(lid.value, {
      group_id: group.value,
      cli: cli.value as Brand,
      name: name.value.trim(),
      ...(kind === 'a' ? { beside_agent_id: id } : { folder_id: id }),
      ...(cli.value === 'claude-code' ? { remote_control: remote.value } : {}),
      ...(model.value ? { model: model.value } : {}),
      ...(effort.value ? { effort: effort.value } : {}),
    })
    void toast(t('computer.launch.started', { name: name.value.trim(), computer: computer.value.name }))
    open.value = false
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    busy.value = false
  }
}
watch(
  () => session.me?.id,
  () => (open.value = false),
)
</script>

<template>
  <AppDialog v-model:open="open" :title="t('computer.launch.title')">
    <form class="stack" novalidate @submit.prevent="start">
      <label class="field">{{ t('common.label.name') }}<input v-model="name" class="input" autocomplete="off" maxlength="40" required /></label>
      <label v-if="!gid" class="field"
        >{{ t('connect.group.label') }}<select v-model="group" class="input">
          <option value="">{{ t('connect.group.none') }}</option>
          <option v-for="one in chats.chats?.groups ?? []" :key="one.id" :value="one.id">{{ chats.label(one) }}</option>
        </select></label
      >
      <label v-if="launchers.open.length > 1" class="field"
        >{{ t('computer.launch.computer') }}<select v-model="lid" class="input">
          <option v-for="one in launchers.open" :key="one.id" :value="one.id">{{ one.name }}</option>
        </select></label
      >
      <label v-if="folders.length" class="field"
        >{{ t('computer.launch.folder') }}<select v-model="folder" class="input">
          <option v-for="one in folders" :key="one.value" :value="one.value">{{ one.label }}</option>
        </select></label
      >
      <p v-else-if="computer" class="note">{{ t('computer.launch.noFolder', { computer: computer.name }) }}</p>
      <FoldBox :label="t('computer.launch.more')">
        <label v-if="clis.length > 1" class="field"
          >{{ t('common.label.cli') }}<select v-model="cli" class="input">
            <option v-for="one in clis" :key="one.cli" :value="one.cli">{{ brandLook(one.cli).label }}</option>
          </select></label
        >
        <div v-if="chosen && (chosen.models.length || chosen.efforts.length)" class="pair-of">
          <label v-if="chosen.models.length" class="field"
            >{{ t('computer.launch.model') }}<select v-model="model" class="input">
              <option value="">{{ t('computer.launch.asSet') }}</option>
              <option v-for="one in chosen.models" :key="one" :value="one">{{ one }}</option>
            </select></label
          >
          <label v-if="chosen.efforts.length" class="field"
            >{{ t('computer.launch.effort') }}<select v-model="effort" class="input">
              <option value="">{{ t('computer.launch.asSet') }}</option>
              <option v-for="one in chosen.efforts" :key="one" :value="one">{{ one }}</option>
            </select></label
          >
        </div>
        <label v-if="cli === 'claude-code'" class="check"><input v-model="remote" type="checkbox" />{{ t('computer.launch.remote') }}</label>
      </FoldBox>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <ActionRow decision>
        <button type="button" class="btn" @click="open = false">{{ t('common.action.cancel') }}</button>
        <button type="submit" class="btn primary" :disabled="busy || !name.trim() || !group || !folder">{{ t('computer.launch.action') }}</button>
      </ActionRow>
    </form>
  </AppDialog>
</template>

<style scoped>
.pair-of {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(9rem, 100%), 1fr));
  gap: 0.875rem;
}
</style>
