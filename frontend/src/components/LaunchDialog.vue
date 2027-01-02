<script setup lang="ts">
/** A new agent for a group, opened on a computer of this user. Where and as what: as it is set there, unless something else is chosen. */
import { computed, ref, watch } from 'vue'
import { errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import { NEW_WHY, type Brand, type LaunchedAgent, type LauncherCli } from '../api/types.ts'
import { byName, list, t, tCode } from '../i18n/index.ts'
import { brandLook } from '../lib/brand.ts'
import { allowLine, noNewThere } from '../lib/launch.ts'
import { toast } from '../lib/toast.ts'
import { useChats } from '../stores/chats.ts'
import { useLaunchers } from '../stores/launchers.ts'
import { useSession } from '../stores/session.ts'
import ActionRow from './ActionRow.ts'
import AppDialog from './AppDialog.vue'
import CopyButton from './CopyButton.vue'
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
/** Chosen by hand: another group does not change it. */
const picked = ref(false)
/** `f:` a folder that is allowed there, `a:` the one of an agent. */
const folder = ref('')
const cli = ref<Brand | ''>('')
const model = ref('')
const effort = ref('')
const remote = ref(true)
const busy = ref(false)
const error = ref('')

const computer = computed(() => launchers.open.find((one) => one.id === lid.value) ?? null)
const isHere = ({ agent }: LaunchedAgent) => agent.groups.some(({ id }) => id === group.value)
/** Each folder once, by its id: first those with an agent, of this group before others. Two that are called alike say whose they are. */
const folders = computed(() => {
  const at = computer.value
  const used = new Map<string, { value: string; label: string; names: string[] }>()
  for (const entry of [...(at?.agents ?? [])].sort((a, b) => Number(isHere(b)) - Number(isHere(a)) || byName(a.agent.name, b.agent.name))) {
    if (!entry.folder) continue
    const key = entry.folder_id ?? entry.agent.id
    const there = used.get(key)
    if (there) there.names.push(entry.agent.name)
    else used.set(key, { value: `a:${entry.agent.id}`, label: entry.folder, names: [entry.agent.name] })
  }
  const labels = [...used.values()].map(({ label }) => label)
  return {
    used: [...used.values()].map((one) => ({ value: one.value, label: labels.filter((label) => label === one.label).length > 1 ? t('computer.launch.folderOf', { folder: one.label, names: list(one.names) }) : one.label })),
    allowed: at?.settings.new === 'folders' ? at.folders.filter(({ id }) => !used.has(id)).map(({ id, label }) => ({ value: `f:${id}`, label })) : [],
  }
})
const allowed = computed(() => allowLine())
const clis = computed(() => computer.value?.clis ?? [])
const chosen = computed(() => clis.value.find((one) => one.cli === cli.value))
const models = computed(() => ({ newer: chosen.value?.models.filter(({ older }) => !older) ?? [], older: chosen.value?.models.filter(({ older }) => older) ?? [] }))
const efforts = computed(() => (model.value ? chosen.value?.models.find(({ id }) => id === model.value)?.efforts : chosen.value?.default_efforts) ?? [])
/** One that is there and opens no new ones says why. */
const cliName = (one: LauncherCli) => {
  const label = brandLook(one.cli).label
  return one.new ? label : t('computer.launch.cannot', { computer: label, why: tCode('computer.newWhy', NEW_WHY.find((why) => why === one.new_why) ?? 'not_supported')! })
}
watch(open, (now) => {
  if (!now) return
  error.value = name.value = ''
  group.value = props.gid ?? ''
  picked.value = false
})
watch([open, group], () => {
  if (!open.value || picked.value) return
  const most = [...launchers.open].sort((a, b) => b.agents.filter(isHere).length - a.agents.filter(isHere).length)
  lid.value = most[0]?.id ?? ''
})
watch([open, lid, group], () => (folder.value = [...folders.value.used, ...folders.value.allowed][0]?.value ?? ''))
watch([open, lid], () => {
  cli.value = clis.value.find((one) => one.new)?.cli ?? ''
  remote.value = computer.value?.settings.remote_control ?? true
})
watch([open, lid, cli], () => (model.value = effort.value = ''))
watch(efforts, (now) => now.includes(effort.value) || (effort.value = ''))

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
      <label class="field"
        >{{ t('computer.launch.computer') }}<select v-model="lid" class="input" @change="picked = true">
          <option v-for="one in launchers.all ?? []" :key="one.id" :value="one.id" :disabled="!!noNewThere(one)">{{ noNewThere(one) ? t('computer.launch.cannot', { computer: one.name, why: noNewThere(one)! }) : one.name }}</option>
        </select></label
      >
      <label v-if="clis.length" class="field"
        >{{ t('common.label.cli') }}<select v-model="cli" class="input">
          <option v-for="one in clis" :key="one.cli" :value="one.cli" :disabled="!one.new">{{ cliName(one) }}</option>
        </select></label
      >
      <div v-if="chosen?.models.length || efforts.length" class="pair-of">
        <label v-if="chosen?.models.length" class="field"
          >{{ t('computer.launch.model') }}<select v-model="model" class="input">
            <option value="">{{ t('computer.launch.asSet') }}</option>
            <option v-for="one in models.newer" :key="one.id" :value="one.id">{{ one.label }}</option>
            <optgroup v-if="models.older.length" :label="t('computer.launch.older')">
              <option v-for="one in models.older" :key="one.id" :value="one.id">{{ one.label }}</option>
            </optgroup>
          </select></label
        >
        <label v-if="efforts.length" class="field"
          >{{ t('computer.launch.effort') }}<select v-model="effort" class="input">
            <option value="">{{ t('computer.launch.asSet') }}</option>
            <option v-for="one in efforts" :key="one" :value="one">{{ one }}</option>
          </select></label
        >
      </div>
      <div class="stack tight">
        <label v-if="folder" class="field"
          >{{ t('computer.launch.folder') }}<select v-model="folder" class="input">
            <optgroup v-if="folders.used.length" :label="t('computer.launch.used')">
              <option v-for="one in folders.used" :key="one.value" :value="one.value">{{ one.label }}</option>
            </optgroup>
            <optgroup v-if="folders.allowed.length" :label="t('computer.rules.folders')">
              <option v-for="one in folders.allowed" :key="one.value" :value="one.value">{{ one.label }}</option>
            </optgroup>
          </select></label
        >
        <p v-if="folder && computer?.more_folders" class="small">{{ t('computer.launch.moreFolders') }}</p>
        <component :is="folder ? FoldBox : 'div'" v-if="computer" v-bind="folder ? { label: t('computer.launch.missing') } : {}">
          <p :class="folder ? 'small' : 'note'">{{ folder ? t('computer.launch.allow') : t('computer.launch.noFolder', { computer: computer.name }) }}</p>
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
      <label v-if="cli === 'claude-code'" class="check"><input v-model="remote" type="checkbox" />{{ t('computer.launch.remote') }}</label>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <ActionRow decision>
        <button type="button" class="btn" @click="open = false">{{ t('common.action.cancel') }}</button>
        <button type="submit" class="btn primary" :disabled="busy || !name.trim() || !group || !folder">{{ t('computer.launch.action') }}</button>
      </ActionRow>
    </form>
  </AppDialog>
</template>

<style scoped>
.tight {
  gap: 0.375rem;
}
.code {
  padding-inline: 0.625rem;
  font-size: 0.8125rem;
}
.pair-of {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(9rem, 100%), 1fr));
  gap: 0.875rem;
}
</style>
