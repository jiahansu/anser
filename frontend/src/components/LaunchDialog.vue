<script setup lang="ts">
/** A new agent for a group, opened on a computer of this user. Where and as what: as it is set there, unless something else is chosen. */
import { computed, reactive, ref, watch } from 'vue'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { Brand, LaunchedAgent } from '../api/types.ts'
import { byName, list, t } from '../i18n/index.ts'
import { allowLine, cliName, noNewThere } from '../lib/launch.ts'
import { toast } from '../lib/toast.ts'
import { useChats } from '../stores/chats.ts'
import { useLaunchers } from '../stores/launchers.ts'
import { useSession } from '../stores/session.ts'
import ActionRow from './ActionRow.ts'
import AppDialog from './AppDialog.vue'
import CopyButton from './CopyButton.vue'
import FoldBox from './FoldBox.vue'
import ModelFields from './ModelFields.vue'
import RemoteCheck from './RemoteCheck.vue'

const open = defineModel<boolean>('open', { required: true })
/** Without one it is asked for. */
const props = defineProps<{ gid?: string }>()
const chats = useChats()
const launchers = useLaunchers()
const session = useSession()
const name = ref('')
const group = ref('')
const lid = ref('')
/** Chosen by hand: what is chosen after it, and news of the computer, leave it as it is. */
const picked = reactive(new Set<'computer' | 'cli' | 'model' | 'folder' | 'remote'>())
const folder = ref('')
const cli = ref<Brand | ''>('')
const model = ref('')
const effort = ref('')
const remote = ref(true)
const busy = ref(false)
const error = ref('')

const computer = computed(() => launchers.byId(lid.value))
/** It went away, or opens no more, while this window is open: said beside the button, and nothing that was chosen is lost. */
const why = computed(() => computer.value && noNewThere(computer.value))
const isHere = ({ agent }: LaunchedAgent) => agent.groups.some(({ id }) => id === group.value)
/** Each folder once, by its id: first those where an agent is open or was cut off, of this group before others; of one that is closed only an
    allowed one. Two that are called alike say whose they are. */
const folders = computed(() => {
  const at = computer.value
  const used = new Map<string, { value: string; label: string; beside: string; names: string[] }>()
  for (const entry of [...(at?.agents ?? [])].sort((a, b) => Number(isHere(b)) - Number(isHere(a)) || byName(a.agent.name, b.agent.name))) {
    if (!entry.folder || !['open', 'cut'].includes(entry.state)) continue
    const value = entry.folder_id ?? entry.agent.id
    const there = used.get(value)
    if (there) there.names.push(entry.agent.name)
    else used.set(value, { value, label: entry.folder, beside: entry.agent.id, names: [entry.agent.name] })
  }
  const labels = [...used.values()].map(({ label }) => label)
  return {
    used: [...used.values()].map((one) => ({ ...one, label: labels.filter((label) => label === one.label).length > 1 ? t('computer.launch.folderOf', { folder: one.label, names: list(one.names) }) : one.label })),
    allowed: at?.settings.new === 'folders' ? at.folders.filter(({ id }) => !used.has(id)).map(({ id, label }) => ({ value: id, label })) : [],
  }
})
const all = computed(() => [...folders.value.used, ...folders.value.allowed])
const allowed = computed(() => allowLine())
const clis = computed(() => computer.value?.clis ?? [])
const chosen = computed(() => clis.value.find((one) => one.cli === cli.value))
watch(open, (now) => {
  if (!now) return
  error.value = name.value = model.value = effort.value = ''
  group.value = props.gid ?? ''
  picked.clear()
})
watch([open, group], () => {
  if (!open.value || picked.size) return
  const most = [...launchers.open].sort((a, b) => b.agents.filter(isHere).length - a.agents.filter(isHere).length)
  lid.value = most[0]?.id ?? ''
})
watch([open, lid, group, all], ([, at, of], [before, wasAt, wasOf]) => {
  if (!open.value) return
  const anew = !before || at !== wasAt
  if (anew) picked.delete('folder')
  const there = all.value.some(({ value }) => value === folder.value)
  if (there && !anew && (picked.has('folder') || of === wasOf)) return
  // What was chosen is allowed no more: no other one is taken for it.
  folder.value = picked.has('folder') ? '' : (all.value[0]?.value ?? '')
})
watch([open, lid, clis], ([, at], [before, wasAt]) => {
  if (before && at === wasAt && cli.value) return
  if (!before || !chosen.value?.new) cli.value = clis.value.find((one) => one.new)?.cli ?? ''
})
watch([open, () => computer.value?.settings.remote_control], () => !picked.has('remote') && (remote.value = computer.value?.settings.remote_control ?? true))

const ready = computed(() => !!computer.value && !why.value && !!chosen.value?.new && !!name.value.trim() && !!group.value && !!folder.value)
async function start(): Promise<void> {
  if (busy.value || !ready.value || !computer.value) return
  busy.value = true
  error.value = ''
  const beside = folders.value.used.find(({ value }) => value === folder.value)?.beside
  try {
    await api.startAgent(lid.value, {
      group_id: group.value,
      cli: cli.value as Brand,
      name: name.value.trim(),
      ...(beside ? { beside_agent_id: beside } : { folder_id: folder.value }),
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
      <label class="field"
        >{{ t('computer.launch.computer') }}<select v-model="lid" class="input" @change="picked.add('computer')">
          <option v-for="one in launchers.all ?? []" :key="one.id" :value="one.id" :disabled="!!noNewThere(one)">{{ noNewThere(one) && one.id !== lid ? t('computer.launch.cannot', { computer: one.name, why: noNewThere(one)! }) : one.name }}</option>
        </select></label
      >
      <label v-if="clis.length" class="field"
        >{{ t('common.label.cli') }}<select v-model="cli" class="input" @change="picked.add('cli')">
          <option v-for="one in clis" :key="one.cli" :value="one.cli" :disabled="!one.new">{{ cliName(one) }}</option>
        </select></label
      >
      <ModelFields v-model:model="model" v-model:effort="effort" :cli="chosen" @change="picked.add('model')" />
      <div class="stack tight">
        <label v-if="all.length" class="field"
          >{{ t('computer.launch.folder') }}<select v-model="folder" class="input" @change="picked.add('folder')">
            <optgroup v-if="folders.used.length" :label="t('computer.launch.used')">
              <option v-for="one in folders.used" :key="one.value" :value="one.value">{{ one.label }}</option>
            </optgroup>
            <optgroup v-if="folders.allowed.length" :label="t('computer.rules.folders')">
              <option v-for="one in folders.allowed" :key="one.value" :value="one.value">{{ one.label }}</option>
            </optgroup>
          </select></label
        >
        <p v-if="all.length && computer?.more_folders" class="small">{{ t('computer.launch.moreFolders') }}</p>
        <component :is="all.length ? FoldBox : 'div'" v-if="computer" v-bind="all.length ? { label: t('computer.launch.missing') } : {}">
          <p :class="all.length ? 'small' : 'note'">{{ all.length ? t('computer.launch.allow') : t('computer.launch.noFolder', { computer: computer.name }) }}</p>
          <div class="beside told">
            <code class="code grow">{{ allowed }}</code>
            <CopyButton small :text="allowed" :what="t('computer.answer.copy')" />
          </div>
        </component>
      </div>
      <label v-if="!gid" class="field"
        >{{ t('connect.group.label') }}<select v-model="group" class="input">
          <option value="">{{ t('connect.group.none') }}</option>
          <option v-for="one in chats.chats?.groups ?? []" :key="one.id" :value="one.id">{{ chats.label(one) }}</option>
        </select></label
      >
      <label class="field">{{ t('common.label.name') }}<input v-model="name" class="input" autocomplete="off" maxlength="40" required /></label>
      <RemoteCheck v-if="cli === 'claude-code'" v-model="remote" :computer="computer" @change="picked.add('remote')" />
      <p class="small why" role="status">{{ why && computer ? t('computer.launch.cannot', { computer: computer.name, why }) : '' }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <ActionRow decision>
        <button type="button" class="btn" @click="open = false">{{ t('common.action.cancel') }}</button>
        <button type="submit" class="btn primary" :disabled="busy || !ready">{{ t('computer.launch.action') }}</button>
      </ActionRow>
    </form>
  </AppDialog>
</template>

<style scoped>
.why:empty {
  display: none;
}
.tight {
  gap: 0.375rem;
}
.code {
  padding-inline: 0.625rem;
  font-size: 0.8125rem;
}
</style>
